import crypto from "node:crypto";
import type { AuthorMemoryItem, MemoryCategory } from "@studio/shared";
import { DEFAULT_PROJECT_ID, MEMORY_CATEGORY_LABELS } from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import type { AgentRegistry } from "./agent/provider.js";

interface MemoryRow {
  id: string;
  project_id: string;
  is_global: number;
  category: string;
  key: string;
  value: string;
  source: string;
  created_at: string;
  updated_at: string;
}

const VALID_CATEGORIES: ReadonlySet<MemoryCategory> = new Set([
  "contacts",
  "author",
  "product",
  "style",
  "fact",
]);

function normalizeCategory(raw: unknown): MemoryCategory {
  if (typeof raw === "string" && VALID_CATEGORIES.has(raw as MemoryCategory)) {
    return raw as MemoryCategory;
  }
  return "fact";
}

function normalizeKey(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function rowToItem(row: MemoryRow): AuthorMemoryItem {
  return {
    id: row.id,
    projectId: row.project_id || DEFAULT_PROJECT_ID,
    isGlobal: Boolean(row.is_global),
    category: normalizeCategory(row.category),
    key: row.key,
    value: row.value,
    source: row.source === "auto" ? "auto" : "manual",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function inferClarificationFact(
  question: string,
  answer: string,
): { category: MemoryCategory; key: string; value: string } | null {
  const q = question.trim();
  const a = answer.trim();
  if (!q || !a || a.length > 260) return null;
  if (/^(нет|не надо|убери|удали|пропусти|не указывать|без этого)$/i.test(a)) {
    return null;
  }

  const qLow = q.toLowerCase();
  const hasHandleOrUrl = /@[a-zA-Z0-9_]{3,}|https?:\/\/\S+|t\.me\/\S+/i.test(a);

  // Contacts & links
  if (/(тг[\s-]*канал|telegram[\s-]*канал|телеграм[\s-]*канал|ссылк\S*\s+на\s+канал|канал\s+в\s+тг)/i.test(qLow)) {
    return { category: "contacts", key: "Telegram-канал", value: a };
  }
  if (/(личн\S*\s*(тг|telegram|телеграм|аккаунт|контакт)|написать\s+в\s+личк|ник\s+в\s*(тг|telegram|телеграм)|мой\s+ник)/i.test(qLow)) {
    return { category: "contacts", key: "Личный Telegram", value: a };
  }
  if (/(инст|instagram|рилс|reels)/i.test(qLow) && (hasHandleOrUrl || /ник|аккаунт|профиль|ссылк/i.test(qLow))) {
    return { category: "contacts", key: "Instagram", value: a };
  }
  if (/(github|гитхаб|репозитор)/i.test(qLow) && hasHandleOrUrl) {
    return { category: "contacts", key: "GitHub", value: a };
  }
  if (/(сайт|домен|лендинг|url|ссылк)/i.test(qLow) || hasHandleOrUrl) {
    const cleanKey = q
      .replace(/^(укажи|укажите|добавь|добавьте|какой|какая|какие|дай|дайте|ссылка\s+на)\s+/i, "")
      .replace(/[?.!]+$/g, "")
      .trim();
    const label = cleanKey
      ? cleanKey.charAt(0).toUpperCase() + cleanKey.slice(1, 60)
      : "Ссылка / контакт";
    return { category: "contacts", key: label, value: a };
  }

  // Product / business facts
  if (/(чек|цен|стоимост|тариф|подписк|команд|продукт|сервис|клиент|оплат|выручк|бюджет)/i.test(qLow)) {
    const cleanKey = q
      .replace(/^(укажи|укажите|какой|какая|какие|сколько)\s+/i, "")
      .replace(/[?.!]+$/g, "")
      .trim();
    const label = cleanKey
      ? cleanKey.charAt(0).toUpperCase() + cleanKey.slice(1, 64)
      : "Факт о продукте";
    return { category: "product", key: label, value: a };
  }

  // Author bio / stack / role
  if (/(стек|должност|роль|професси|опыт|кем\s+работа|позиция|автор|имя)/i.test(qLow)) {
    const cleanKey = q
      .replace(/^(укажи|укажите|какой|какая|кто)\s+/i, "")
      .replace(/[?.!]+$/g, "")
      .trim();
    const label = cleanKey
      ? cleanKey.charAt(0).toUpperCase() + cleanKey.slice(1, 64)
      : "Об авторе";
    return { category: "author", key: label, value: a };
  }

  // Style / rules
  if (/(стил|запрет|не\s+упомина|тон|обращени)/i.test(qLow)) {
    const cleanKey = q.replace(/[?.!]+$/g, "").trim();
    return {
      category: "style",
      key: cleanKey.charAt(0).toUpperCase() + cleanKey.slice(1, 64),
      value: a,
    };
  }

  return null;
}

function inferFactsFromFreeText(
  text: string,
): Array<{ category: MemoryCategory; key: string; value: string }> {
  const results: Array<{ category: MemoryCategory; key: string; value: string }> = [];
  const trimmed = text.trim();
  if (!trimmed) return results;

  // Explicit "запомни: ..." / "запомни, что ..."
  const explicitMatch = trimmed.match(/запомни[,:\s]+(?:что\s+)?([^\n]{6,220})/i);
  if (explicitMatch) {
    const rawFact = explicitMatch[1].trim().replace(/[.]+$/, "");
    const colonIdx = rawFact.indexOf(":");
    if (colonIdx > 2 && colonIdx < 50) {
      const k = rawFact.slice(0, colonIdx).trim();
      const v = rawFact.slice(colonIdx + 1).trim();
      if (k && v) {
        results.push({
          category: /https?:\/\/|@|t\.me|канал|сайт|ник/i.test(rawFact) ? "contacts" : "fact",
          key: k.charAt(0).toUpperCase() + k.slice(1),
          value: v,
        });
      }
    } else if (rawFact) {
      results.push({
        category: /https?:\/\/|@|t\.me|канал|сайт|ник/i.test(rawFact) ? "contacts" : "fact",
        key: rawFact.slice(0, 48),
        value: rawFact,
      });
    }
  }

  // Explicit Telegram channel mention ("мой тг канал @..." / "канал t.me/...")
  const tgChannelMatch = trimmed.match(
    /(?:мой\s+)?(?:тг|telegram|телеграм)[\s-]*канал(?:\s*(?:—|-|:|это))?\s+(@[a-zA-Z0-9_]{3,}|https?:\/\/t\.me\/[a-zA-Z0-9_]+|t\.me\/[a-zA-Z0-9_]+)/i,
  );
  if (tgChannelMatch) {
    results.push({
      category: "contacts",
      key: "Telegram-канал",
      value: tgChannelMatch[1].trim(),
    });
  }

  // Explicit personal Telegram mention ("мой ник @..." / "мой личный тг @...")
  const personalTgMatch = trimmed.match(
    /(?:мой\s+(?:личный\s+)?(?:тг|telegram|телеграм|ник)|личк\S*\s+в\s+(?:тг|telegram|телеграм))(?:\s*(?:—|-|:|это))?\s+(@[a-zA-Z0-9_]{3,}|https?:\/\/t\.me\/[a-zA-Z0-9_]+)/i,
  );
  if (personalTgMatch) {
    results.push({
      category: "contacts",
      key: "Личный Telegram",
      value: personalTgMatch[1].trim(),
    });
  }

  // Explicit website mention ("наш сайт https://..." / "мой сайт ...")
  const siteMatch = trimmed.match(
    /(?:мой|наш)\s+сайт(?:\s*(?:—|-|:|это))?\s+(https?:\/\/[^\s,)]+|[a-z0-9-]+\.[a-z]{2,}(?:\/[^\s,)]*)?)/i,
  );
  if (siteMatch) {
    results.push({
      category: "contacts",
      key: "Сайт",
      value: siteMatch[1].trim(),
    });
  }

  return results;
}

export class MemoryService {
  constructor(
    private readonly studioDb: StudioDb,
    private readonly agentRegistry?: AgentRegistry,
  ) {}

  list(projectId?: string): AuthorMemoryItem[] {
    const pid = projectId?.trim();
    const rows =
      pid && pid !== "all"
        ? (this.studioDb.db
            .prepare(
              `SELECT id, project_id, is_global, category, key, value, source, created_at, updated_at
               FROM author_memory
               WHERE project_id = ? OR is_global = 1
               ORDER BY
                 CASE category
                   WHEN 'contacts' THEN 1
                   WHEN 'author' THEN 2
                   WHEN 'product' THEN 3
                   WHEN 'style' THEN 4
                   ELSE 5
                 END ASC,
                 updated_at DESC`,
            )
            .all(pid) as unknown as MemoryRow[])
        : (this.studioDb.db
            .prepare(
              `SELECT id, project_id, is_global, category, key, value, source, created_at, updated_at
               FROM author_memory
               ORDER BY
                 CASE category
                   WHEN 'contacts' THEN 1
                   WHEN 'author' THEN 2
                   WHEN 'product' THEN 3
                   WHEN 'style' THEN 4
                   ELSE 5
                 END ASC,
                 updated_at DESC`,
            )
            .all() as unknown as MemoryRow[]);
    return rows.map(rowToItem);
  }

  get(id: string): AuthorMemoryItem | null {
    const row = this.studioDb.db
      .prepare(
        `SELECT id, project_id, is_global, category, key, value, source, created_at, updated_at
         FROM author_memory
         WHERE id = ?`,
      )
      .get(id) as MemoryRow | undefined;
    return row ? rowToItem(row) : null;
  }

  upsert(input: {
    projectId?: string;
    isGlobal?: boolean;
    category?: MemoryCategory;
    key: string;
    value: string;
    source?: "manual" | "auto";
  }): AuthorMemoryItem {
    const key = (input.key || "").trim();
    const value = (input.value || "").trim();
    if (!key) throw httpError(400, "Укажите название факта");
    if (!value) throw httpError(400, "Укажите значение факта");

    const projectId = input.projectId?.trim() || DEFAULT_PROJECT_ID;
    const isGlobal = Boolean(input.isGlobal);
    const category = normalizeCategory(input.category);
    const source: "manual" | "auto" = input.source === "auto" ? "auto" : "manual";
    const now = new Date().toISOString();

    const existingAll = this.list(projectId);
    const normKey = normalizeKey(key);
    const duplicate = existingAll.find(
      (item) => normalizeKey(item.key) === normKey && (item.projectId === projectId || item.isGlobal === isGlobal),
    );

    if (duplicate) {
      this.studioDb.db
        .prepare(
          `UPDATE author_memory
           SET category = ?, key = ?, value = ?, source = ?, is_global = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          source === "manual" ? category : duplicate.category || category,
          source === "manual" ? key : duplicate.key,
          value,
          source === "manual" ? "manual" : duplicate.source,
          input.isGlobal !== undefined ? (isGlobal ? 1 : 0) : duplicate.isGlobal ? 1 : 0,
          now,
          duplicate.id,
        );
      return this.get(duplicate.id)!;
    }

    const id = `mem-${crypto.randomUUID().slice(0, 10)}`;
    this.studioDb.db
      .prepare(
        `INSERT INTO author_memory (id, project_id, is_global, category, key, value, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, projectId, isGlobal ? 1 : 0, category, key, value, source, now, now);

    return this.get(id)!;
  }

  update(
    id: string,
    patch: { category?: MemoryCategory; key?: string; value?: string; isGlobal?: boolean },
  ): AuthorMemoryItem {
    const existing = this.get(id);
    if (!existing) throw httpError(404, "Факт памяти не найден");

    const nextCategory =
      patch.category !== undefined ? normalizeCategory(patch.category) : existing.category;
    const nextKey = patch.key !== undefined ? patch.key.trim() : existing.key;
    const nextValue = patch.value !== undefined ? patch.value.trim() : existing.value;
    const nextGlobal = patch.isGlobal !== undefined ? patch.isGlobal : existing.isGlobal;

    if (!nextKey) throw httpError(400, "Название факта не может быть пустым");
    if (!nextValue) throw httpError(400, "Значение факта не может быть пустым");

    const now = new Date().toISOString();
    this.studioDb.db
      .prepare(
        `UPDATE author_memory
         SET category = ?, key = ?, value = ?, is_global = ?, source = 'manual', updated_at = ?
         WHERE id = ?`,
      )
      .run(nextCategory, nextKey, nextValue, nextGlobal ? 1 : 0, now, id);

    return this.get(id)!;
  }

  delete(id: string): void {
    const existing = this.get(id);
    if (!existing) throw httpError(404, "Факт памяти не найден");
    this.studioDb.db.prepare("DELETE FROM author_memory WHERE id = ?").run(id);
  }

  formatForPrompt(projectId?: string): string {
    const items = this.list(projectId);
    if (items.length === 0) return "";
    const lines = items.map(
      (m) => `- [${MEMORY_CATEGORY_LABELS[m.category]}] ${m.key}: ${m.value}`,
    );
    return [
      "## Память автора (подтверждённые факты)",
      "Используй эти факты сразу при генерации, правках и иллюстрациях. НЕ ставь `[уточнить: ...]` и НЕ переспрашивай пользователя о том, что уже есть в этой памяти.",
      ...lines,
    ].join("\n");
  }

  learnFromClarifications(
    pairs: Array<{ question: string; answer: string }>,
  ): AuthorMemoryItem[] {
    const saved: AuthorMemoryItem[] = [];
    for (const pair of pairs) {
      const inferred = inferClarificationFact(pair.question, pair.answer);
      if (inferred) {
        saved.push(
          this.upsert({
            category: inferred.category,
            key: inferred.key,
            value: inferred.value,
            source: "auto",
          }),
        );
      }
    }
    return saved;
  }

  learnFromUserMessage(text: string): AuthorMemoryItem[] {
    const inferred = inferFactsFromFreeText(text);
    return inferred.map((f) =>
      this.upsert({
        category: f.category,
        key: f.key,
        value: f.value,
        source: "auto",
      }),
    );
  }

  /**
   * Optional non-blocking AI extraction for subtle reusable long-term facts
   * that deterministic regexes did not catch. Never throws into caller flow.
   */
  extractInBackground(payload: {
    clarifications?: Array<{ question: string; answer: string }>;
    userText?: string;
  }): void {
    if (!this.agentRegistry) return;
    // Skip extra background LLM call in automated tests with mock provider
    try {
      const providerId = this.agentRegistry.getActiveProvider().id;
      if (providerId === "mock") return;
    } catch {
      return;
    }

    const existing = this.list();
    const existingSummary =
      existing.length > 0
        ? existing.map((m) => `- ${m.key}: ${m.value}`).join("\n")
        : "(пока пусто)";

    const inputParts: string[] = [];
    if (payload.clarifications && payload.clarifications.length > 0) {
      inputParts.push(
        "Ответы пользователя на уточнения:\n" +
          payload.clarifications.map((c) => `В: ${c.question}\nО: ${c.answer}`).join("\n\n"),
      );
    }
    if (payload.userText?.trim()) {
      inputParts.push(`Сообщение пользователя:\n${payload.userText.trim().slice(0, 1200)}`);
    }
    if (inputParts.length === 0) return;

    const prompt = [
      "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО валидный JSON-массив (или [] если запоминать нечего).",
      "Ты извлекаешь ТОЛЬКО долгосрочные переиспользуемые факты об авторе контента для личной памяти Cutdeck.",
      "Что СТОИТ запоминать: контакты (Telegram-канал, личный ник, сайт, GitHub, Instagram), роль/стек автора, ключевые факты о его продуктах (названия, цены/чеки, состав команды), постоянные правила стиля/запреты.",
      "Что НЕ запоминать: одноразовые детали конкретной статьи или ситуации, эмоции, временные задачи.",
      `Уже сохранено в памяти:\n${existingSummary}`,
      inputParts.join("\n\n"),
      'Формат ответа (только JSON-массив, максимум 3 элемента): [{"category":"contacts"|"author"|"product"|"style"|"fact","key":"Короткое название","value":"Точное значение"}]',
    ].join("\n\n");

    void this.agentRegistry
      .runText("plan", prompt, { isolateWorkspace: true, timeoutMs: 25_000 })
      .then((res) => {
        const cleaned = (res.text || "")
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/```$/, "")
          .trim();
        const start = cleaned.indexOf("[");
        const end = cleaned.lastIndexOf("]");
        if (start === -1 || end === -1 || end <= start) return;
        const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Array<{
          category?: MemoryCategory;
          key?: string;
          value?: string;
        }>;
        if (!Array.isArray(parsed)) return;
        for (const entry of parsed.slice(0, 3)) {
          if (typeof entry?.key === "string" && typeof entry?.value === "string") {
            const k = entry.key.trim();
            const v = entry.value.trim();
            if (k.length >= 2 && v.length >= 2 && v.length <= 240) {
              this.upsert({
                category: entry.category,
                key: k,
                value: v,
                source: "auto",
              });
            }
          }
        }
      })
      .catch(() => {
        // Silent best-effort background extraction
      });
  }
}
