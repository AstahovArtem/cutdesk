import crypto from "node:crypto";
import type {
  AgentStreamEvent,
  ArticleGoal,
  ArticlePlatform,
  ChatAttachment,
  ChatScope,
  ContentItem,
  ContentType,
  CreateContentItemInput,
  InboxEntry,
  ParsedIdea,
  ProviderStatus,
  ReelFormat,
  ReelGoal,
  TgPostRole,
  ThreadsFormat,
  ThreadsGoal,
  Topic,
} from "@studio/shared";
import { DEFAULT_PROJECT_ID } from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import type { PlanService } from "./planService.js";
import type { SettingsService } from "./settingsService.js";

export interface AgentRegistryLike {
  getActiveProvider?(): { id: string; name: string };
  getStatus(): Promise<ProviderStatus>;
  testConnection(): Promise<{ ok: boolean; message: string; latencyMs?: number }>;
  runText(
    scope: ChatScope,
    prompt: string,
    opts?: { externalSessionId?: string; attachments?: ChatAttachment[] },
  ): Promise<{ text: string; externalSessionId?: string }>;
  streamTurn(
    scope: ChatScope,
    prompt: string,
    onEvent: (e: AgentStreamEvent) => void,
    opts?: { externalSessionId?: string; attachments?: ChatAttachment[] },
  ): Promise<{ text: string; externalSessionId?: string }>;
}

interface InboxRow {
  id: string;
  project_id: string;
  raw_text: string;
  source: string;
  audio_path: string | null;
  ai_result_json: string | null;
  status: string;
  created_at: string;
}

const VALID_TYPES = new Set<ContentType>(["tg", "reel", "article", "threads"]);
const VALID_ROLES = new Set<TgPostRole>(["for_you", "diary"]);
const VALID_REEL_GOALS = new Set<ReelGoal>(["reach", "trust", "convert"]);
const VALID_FORMATS = new Set<ReelFormat>(["story", "contrast", "kitchen", "skit", "replica"]);
const VALID_PLATFORMS = new Set<ArticlePlatform>(["habr", "vc"]);
const VALID_ARTICLE_GOALS = new Set<ArticleGoal>(["useful", "case", "native_promo"]);
const VALID_THREADS_GOALS = new Set<ThreadsGoal>(["reach", "trust", "convert"]);
const VALID_THREADS_FORMATS = new Set<ThreadsFormat>([
  "single",
  "chain",
  "take",
  "question",
  "build_in_public",
  "long_note",
]);
const VALID_INBOX_STATUSES = new Set<InboxEntry["status"]>(["new", "processed", "archived"]);

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function parseIdeasJson(raw: string | null): ParsedIdea[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as ParsedIdea[];
  } catch {
    return [];
  }
}

function rowToEntry(row: InboxRow): InboxEntry {
  return {
    id: row.id,
    projectId: row.project_id || DEFAULT_PROJECT_ID,
    rawText: row.raw_text,
    source: row.source === "voice" ? "voice" : "text",
    audioPath: row.audio_path ?? null,
    ideas: parseIdeasJson(row.ai_result_json),
    status: VALID_INBOX_STATUSES.has(row.status as InboxEntry["status"])
      ? (row.status as InboxEntry["status"])
      : "new",
    createdAt: row.created_at,
  };
}

function normalizeParsedIdea(
  raw: unknown,
  validTopicIds: Set<string>,
  fallbackTopicId: string,
): ParsedIdea | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  if (!title) return null;

  const type: ContentType =
    typeof obj.type === "string" && VALID_TYPES.has(obj.type as ContentType)
      ? (obj.type as ContentType)
      : "tg";

  const rawTopicId = typeof obj.topicId === "string" ? obj.topicId.trim() : "";
  const topicId = validTopicIds.has(rawTopicId) ? rawTopicId : fallbackTopicId;

  const role: TgPostRole | null =
    type === "tg" && typeof obj.role === "string" && VALID_ROLES.has(obj.role as TgPostRole)
      ? (obj.role as TgPostRole)
      : type === "tg"
        ? "diary"
        : null;

  const format: ReelFormat | null =
    type === "reel" &&
    typeof obj.format === "string" &&
    VALID_FORMATS.has(obj.format as ReelFormat)
      ? (obj.format as ReelFormat)
      : type === "reel"
        ? "story"
        : null;

  const reelGoal: ReelGoal | null =
    type === "reel" &&
    typeof obj.reelGoal === "string" &&
    VALID_REEL_GOALS.has(obj.reelGoal as ReelGoal)
      ? (obj.reelGoal as ReelGoal)
      : type === "reel"
        ? "reach"
        : null;

  const series = typeof obj.series === "string" ? obj.series.trim() : "";

  const platform: ArticlePlatform | null =
    type === "article" &&
    typeof obj.platform === "string" &&
    VALID_PLATFORMS.has(obj.platform as ArticlePlatform)
      ? (obj.platform as ArticlePlatform)
      : type === "article"
        ? "vc"
        : null;

  const articleGoal: ArticleGoal | null =
    type === "article" &&
    typeof obj.articleGoal === "string" &&
    VALID_ARTICLE_GOALS.has(obj.articleGoal as ArticleGoal)
      ? (obj.articleGoal as ArticleGoal)
      : type === "article"
        ? "case"
        : null;

  const hubs = typeof obj.hubs === "string" ? obj.hubs.trim() : "";

  const threadsGoal: ThreadsGoal | null =
    type === "threads" &&
    typeof obj.threadsGoal === "string" &&
    VALID_THREADS_GOALS.has(obj.threadsGoal as ThreadsGoal)
      ? (obj.threadsGoal as ThreadsGoal)
      : type === "threads"
        ? "reach"
        : null;

  const threadsFormat: ThreadsFormat | null =
    type === "threads" &&
    typeof obj.threadsFormat === "string" &&
    VALID_THREADS_FORMATS.has(obj.threadsFormat as ThreadsFormat)
      ? (obj.threadsFormat as ThreadsFormat)
      : type === "threads"
        ? "single"
        : null;

  const threadsTopicTag =
    typeof obj.threadsTopicTag === "string" ? obj.threadsTopicTag.trim().slice(0, 50) : "";

  const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  const draftOrHook = typeof obj.draftOrHook === "string" ? obj.draftOrHook.trim() : "";
  const notes = typeof obj.notes === "string" ? obj.notes.trim() : undefined;
  const pairWith: ContentType | null =
    typeof obj.pairWith === "string" && VALID_TYPES.has(obj.pairWith as ContentType)
      ? (obj.pairWith as ContentType)
      : null;
  const addedItemId =
    typeof obj.addedItemId === "string" && obj.addedItemId.trim()
      ? obj.addedItemId.trim()
      : null;

  return {
    title,
    type,
    topicId,
    role,
    reelGoal,
    format,
    series: series || undefined,
    platform,
    articleGoal,
    hubs: hubs || undefined,
    threadsGoal,
    threadsFormat,
    threadsTopicTag: threadsTopicTag || undefined,
    summary,
    draftOrHook,
    notes,
    pairWith,
    addedItemId,
  };
}

function tryParseJsonCandidate(candidate: string): unknown[] | null {
  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { ideas?: unknown }).ideas)) {
      return (parsed as { ideas: unknown[] }).ideas;
    }
  } catch {
    // Try next strategy
  }
  return null;
}

function extractIdeasFromAiResponse(
  responseText: string,
  rawFallbackText: string,
  topics: Topic[],
): ParsedIdea[] {
  const validTopicIds = new Set(topics.map((t) => t.id));
  const fallbackTopicId = topics[0]?.id || "work";
  const trimmed = responseText.trim();

  const candidates: string[] = [];
  if (trimmed) {
    candidates.push(trimmed);
  }

  // Extract fenced ```json ... ``` or ``` ... ``` blocks
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRegex.exec(trimmed)) !== null) {
    if (fenceMatch[1]?.trim()) {
      candidates.push(fenceMatch[1].trim());
    }
  }

  // Extract outermost JSON array [...]
  const firstBracket = trimmed.indexOf("[");
  const lastBracket = trimmed.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    candidates.push(trimmed.slice(firstBracket, lastBracket + 1));
  }

  // Extract outermost JSON object {...}
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    const arr = tryParseJsonCandidate(candidate);
    if (arr) {
      const normalized = arr
        .map((item) => normalizeParsedIdea(item, validTopicIds, fallbackTopicId))
        .filter((x): x is ParsedIdea => x !== null);
      if (normalized.length > 0) {
        return normalized;
      }
    }
  }

  // Fallback heuristic when AI returns plain markdown/text instead of JSON
  const sourceText = trimmed || rawFallbackText.trim();
  const firstLine = sourceText
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*|^\*\s*|^-\s*|\*\*/g, "").trim())
    .find(Boolean);

  return [
    {
      title: (firstLine || "Идея из входящих").slice(0, 90),
      type: "tg",
      topicId: fallbackTopicId,
      role: "diary",
      format: null,
      summary: sourceText.slice(0, 500),
      draftOrHook: rawFallbackText.trim().slice(0, 500),
      notes: "Разобрано резервным парсером (ответ ИИ был не в JSON).",
      pairWith: null,
      addedItemId: null,
    },
  ];
}

export class InboxService {
  constructor(
    private readonly studioDb: StudioDb,
    private readonly settingsService: SettingsService,
    private readonly planService: PlanService,
    private readonly agentRegistry: AgentRegistryLike,
  ) {}

  listEntries(projectId?: string): InboxEntry[] {
    const pid = projectId?.trim();
    const rows =
      pid && pid !== "all"
        ? (this.studioDb.db
            .prepare(
              `SELECT id, project_id, raw_text, source, audio_path, ai_result_json, status, created_at
               FROM inbox_entries
               WHERE project_id = ?
               ORDER BY created_at DESC`,
            )
            .all(pid) as unknown as InboxRow[])
        : (this.studioDb.db
            .prepare(
              `SELECT id, project_id, raw_text, source, audio_path, ai_result_json, status, created_at
               FROM inbox_entries
               ORDER BY created_at DESC`,
            )
            .all() as unknown as InboxRow[]);

    return rows.map(rowToEntry);
  }

  getEntry(id: string): InboxEntry | null {
    const row = this.studioDb.db
      .prepare(
        `SELECT id, project_id, raw_text, source, audio_path, ai_result_json, status, created_at
         FROM inbox_entries WHERE id = ?`,
      )
      .get(id) as InboxRow | undefined;

    return row ? rowToEntry(row) : null;
  }

  createEntry(input: {
    projectId?: string;
    rawText: string;
    source?: "text" | "voice";
    audioPath?: string | null;
  }): InboxEntry {
    const rawText = typeof input.rawText === "string" ? input.rawText.trim() : "";
    if (!rawText) {
      throw httpError(400, "Поле rawText обязательно");
    }

    const id = `inbox-${crypto.randomUUID().slice(0, 12)}`;
    const projectId = input.projectId?.trim() || DEFAULT_PROJECT_ID;
    const source = input.source === "voice" ? "voice" : "text";
    const audioPath = input.audioPath ?? null;
    const now = new Date().toISOString();

    this.studioDb.db
      .prepare(
        `INSERT INTO inbox_entries (id, project_id, raw_text, source, audio_path, ai_result_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, projectId, rawText, source, audioPath, "[]", "new", now);

    const created = this.getEntry(id);
    if (!created) {
      throw httpError(500, "Не удалось загрузить созданную запись");
    }
    return created;
  }

  updateEntry(
    id: string,
    patch: {
      status?: "new" | "processed" | "archived";
      rawText?: string;
      ideas?: ParsedIdea[];
    },
  ): InboxEntry {
    const existing = this.getEntry(id);
    if (!existing) {
      throw httpError(404, `Запись во входящих не найдена: ${id}`);
    }

    const sets: string[] = [];
    const params: Array<string> = [];

    if (patch.status !== undefined) {
      if (!VALID_INBOX_STATUSES.has(patch.status)) {
        throw httpError(400, `Некорректный статус: ${String(patch.status)}`);
      }
      sets.push("status = ?");
      params.push(patch.status);
    }

    if (patch.rawText !== undefined) {
      const trimmed = patch.rawText.trim();
      if (!trimmed) {
        throw httpError(400, "Текст записи не может быть пустым");
      }
      sets.push("raw_text = ?");
      params.push(trimmed);
    }

    if (patch.ideas !== undefined) {
      if (!Array.isArray(patch.ideas)) {
        throw httpError(400, "Поле ideas должно быть массивом");
      }
      sets.push("ai_result_json = ?");
      params.push(JSON.stringify(patch.ideas));
    }

    if (sets.length > 0) {
      params.push(id);
      this.studioDb.db
        .prepare(`UPDATE inbox_entries SET ${sets.join(", ")} WHERE id = ?`)
        .run(...params);
    }

    const updated = this.getEntry(id);
    if (!updated) {
      throw httpError(500, "Не удалось загрузить обновлённую запись");
    }
    return updated;
  }

  deleteEntry(id: string): void {
    const res = this.studioDb.db
      .prepare("DELETE FROM inbox_entries WHERE id = ?")
      .run(id);
    if (Number(res.changes) === 0) {
      throw httpError(404, `Запись во входящих не найдена: ${id}`);
    }
  }

  async analyzeEntry(id: string): Promise<InboxEntry> {
    const entry = this.getEntry(id);
    if (!entry) {
      throw httpError(404, `Запись во входящих не найдена: ${id}`);
    }

    const plan = this.planService.listPlan(entry.projectId);
    const topicsDesc = plan.topics
      .map((t) => `- "${t.id}": ${t.emoji} ${t.title}`)
      .join("\n");
    const existingTitles = plan.items
      .slice(0, 30)
      .map((it) => `- [${it.type}/${it.status}] ${it.title}`)
      .join("\n");

    const prompt = [
      "ВАЖНО: НЕ вызывай никаких инструментов и НЕ читай файлы — вся нужная информация уже передана ниже. Сразу верни JSON.",
      "Разбери сырую голосовую/текстовую заметку автора на 2–4 связанные идеи-ветки для контента (Telegram-пост, Threads, Instagram Reels и, если тема тянет на глубокий разбор или кейс, статью для Habr или VC.ru).",
      "КРИТИЧЕСКИ ВАЖНО: каждый канал играет свою роль! Telegram берёт глубину, цифры и архитектуру. Threads берёт живой разговор, острую позицию, короткий Build-in-Public или цепочку на 3–5 постов по ≤500 знаков (без прямой рекламы в лоб!). Reels берёт ОДИН острый конфликт, жизу, дилемму или визуальную демонстрацию. Статья (type=\"article\") берёт системный технический разбор (platform=\"habr\") или бизнес-кейс с экономикой (platform=\"vc\").",
      "Пиши живым языком без канцелярита, длинных тире (используй дефис -), без кликбейта и без формул вроде «не просто X, а Y».",
      "Для Telegram различай role:",
      '- "for_you": самодостаточный опорный пост-разбор под ленту Telegram «Для вас» (понятен незнакомцу).',
      '- "diary": живой апдейт-дневник для своих подписчиков.',
      "Для Instagram Reels применяй воронку роста подписчиков 60/30/10 (reelGoal):",
      '- "reach" (60% — Охват и подписки): жиза разработчика/фаундера, байка, IT-абсурд/скетч или резкий контраст, 0 продаж.',
      '- "trust" (30% — Доверие и комменты): острая тех-дилемма, спорный тезис или показ кухни (экран + лицо).',
      '- "convert" (10% — Продукт и переход в ТГ): живой показ продукта/инструмента автора с кодовым словом или мостом к посту в ТГ.',
      "Для Reels также указывай format (story | contrast | kitchen | skit | replica) и короткое название серии series (например «Стартап по вечерам», «ИИ-агенты в бою», «IT-жиза»).",
      "Для Threads (type=\"threads\") применяй воронку «продажи без продаж» 55/30/15: threadsGoal (reach = 55% Охват/дискуссия без рекламы, trust = 30% Build-in-Public/закулисье, convert = 15% продукт + мягкий мост в 1-м комменте), threadsFormat (single | chain | take | question | build_in_public | long_note) и 1 короткий threadsTopicTag (до 50 символов).",
      "",
      "Доступные topicId:",
      topicsDesc || '- "work": 🧠 Работа и мысли',
      "",
      "Недавние материалы в плане (не дублируй):",
      existingTitles || "(пока пусто)",
      "",
      "Сырая заметка:",
      entry.rawText,
      "",
      "Верни ТОЛЬКО валидный JSON-массив объектов формата ParsedIdea (без пояснений до и после JSON):",
      `[`,
      `  {`,
      `    "title": "Короткий живой заголовок",`,
      `    "type": "tg" | "reel" | "article" | "threads",`,
      `    "topicId": "один из доступных topicId",`,
      `    "role": "for_you" | "diary" | null,`,
      `    "reelGoal": "reach" | "trust" | "convert" | null,`,
      `    "format": "story" | "contrast" | "kitchen" | "skit" | "replica" | null,`,
      `    "series": "Название серии/арки (если рилс или связка)",`,
      `    "platform": "habr" | "vc" | null,`,
      `    "articleGoal": "useful" | "case" | "native_promo" | null,`,
      `    "hubs": "Хабы Habr или подсайт VC.ru (если статья)",`,
      `    "threadsGoal": "reach" | "trust" | "convert" | null,`,
      `    "threadsFormat": "single" | "chain" | "take" | "question" | "build_in_public" | "long_note" | null,`,
      `    "threadsTopicTag": "1 короткий тег Threads до 50 символов (если threads)",`,
      `    "summary": "О чём пост/рилс/статья/тред и какой угол подачи в 1-2 предложениях",`,
      `    "draftOrHook": "Первые 2-3 секунды или первая строка-крючок и ключевые тезисы",`,
      `    "notes": "Что показать в кадре / какие скриншоты приложить / какие факты уточнить",`,
      `    "pairWith": "tg" | "reel" | "article" | "threads" | null`,
      `  }`,
      `]`,
    ].join("\n");

    const result = await this.agentRegistry.runText("inbox", prompt);
    if (!result.text.trim()) {
      throw httpError(
        502,
        "ИИ-провайдер вернул пустой ответ. Проверьте подключение Antigravity CLI в Настройках.",
      );
    }
    const ideas = extractIdeasFromAiResponse(result.text, entry.rawText, plan.topics);

    const nextStatus: InboxEntry["status"] =
      entry.status === "archived" ? "archived" : "processed";

    this.studioDb.db
      .prepare("UPDATE inbox_entries SET ai_result_json = ?, status = ? WHERE id = ?")
      .run(JSON.stringify(ideas), nextStatus, id);

    const updated = this.getEntry(id);
    if (!updated) {
      throw httpError(500, "Не удалось обновить запись во входящих");
    }
    return updated;
  }

  promoteIdea(
    id: string,
    ideaIndex: number,
    overrides?: Partial<CreateContentItemInput>,
  ): { entry: InboxEntry; item: ContentItem } {
    const entry = this.getEntry(id);
    if (!entry) {
      throw httpError(404, `Запись во входящих не найдена: ${id}`);
    }

    if (
      typeof ideaIndex !== "number" ||
      !Number.isInteger(ideaIndex) ||
      ideaIndex < 0 ||
      ideaIndex >= entry.ideas.length
    ) {
      throw httpError(400, `Некорректный индекс идеи: ${String(ideaIndex)}`);
    }

    const idea = entry.ideas[ideaIndex];
    const plan = this.planService.listPlan(entry.projectId);
    const validTopicIds = new Set(plan.topics.map((t) => t.id));

    let topicId = overrides?.topicId?.trim() || idea.topicId;
    if (!validTopicIds.has(topicId)) {
      if (plan.topics.length > 0) {
        topicId = plan.topics[0].id;
      } else {
        const createdTopic = this.planService.createTopic({
          projectId: entry.projectId,
          title: "Работа и мысли",
          emoji: "🧠",
        });
        topicId = createdTopic.id;
      }
    }

    const type: ContentType = overrides?.type ?? idea.type;

    // Put rough summary + outline/hook into `notes` (Step 1: Набросок)
    // so `body` stays clean for the assembled post/script.
    const defaultTgNotes = [
      idea.summary,
      idea.draftOrHook,
      idea.notes ? `Заметки: ${idea.notes}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    // Auto-link with an already promoted sibling of the opposite type from the same inbox thought
    let autoRelatedId: string | null = overrides?.relatedItemId ?? null;
    if (!autoRelatedId) {
      const sibling = entry.ideas.find(
        (it, idx) => idx !== ideaIndex && it.addedItemId && it.type !== type,
      );
      if (sibling?.addedItemId) {
        autoRelatedId = sibling.addedItemId;
      }
    }

    const createInput: CreateContentItemInput = {
      projectId: overrides?.projectId ?? entry.projectId,
      topicId,
      type,
      title: overrides?.title ?? idea.title,
      status: overrides?.status ?? "idea",
      role:
        overrides?.role !== undefined
          ? overrides.role
          : type === "tg"
            ? (idea.role ?? null)
            : null,
      reelGoal:
        overrides?.reelGoal !== undefined
          ? overrides.reelGoal
          : type === "reel"
            ? (idea.reelGoal ?? "reach")
            : null,
      format:
        overrides?.format !== undefined
          ? overrides.format
          : type === "reel"
            ? (idea.format ?? "story")
            : null,
      series: overrides?.series ?? idea.series ?? "",
      platform:
        overrides?.platform !== undefined
          ? overrides.platform
          : type === "article"
            ? (idea.platform ?? "vc")
            : null,
      articleGoal:
        overrides?.articleGoal !== undefined
          ? overrides.articleGoal
          : type === "article"
            ? (idea.articleGoal ?? "case")
            : null,
      hubs: overrides?.hubs ?? idea.hubs ?? "",
      threadsGoal:
        overrides?.threadsGoal !== undefined
          ? overrides.threadsGoal
          : type === "threads"
            ? (idea.threadsGoal ?? "reach")
            : null,
      threadsFormat:
        overrides?.threadsFormat !== undefined
          ? overrides.threadsFormat
          : type === "threads"
            ? (idea.threadsFormat ?? "single")
            : null,
      threadsTopicTag:
        overrides?.threadsTopicTag !== undefined
          ? overrides.threadsTopicTag
          : type === "threads"
            ? (idea.threadsTopicTag ?? "")
            : "",
      date: overrides?.date ?? null,
      body:
        overrides?.body !== undefined
          ? overrides.body
          : "",
      notes:
        overrides?.notes !== undefined
          ? overrides.notes
          : defaultTgNotes,
      hookTitle: overrides?.hookTitle ?? "",
      cheatSheet: overrides?.cheatSheet ?? "",
      shotNotes: overrides?.shotNotes ?? "",
      caption: overrides?.caption ?? "",
      links: overrides?.links ?? [],
      relatedItemId: autoRelatedId,
      reelDir: overrides?.reelDir ?? null,
    };

    const item = this.planService.createItem(createInput);

    // Link back from sibling if not yet linked
    if (autoRelatedId) {
      const siblingItem = this.planService.getItem(autoRelatedId);
      if (siblingItem && !siblingItem.relatedItemId) {
        this.planService.updateItem(autoRelatedId, { relatedItemId: item.id });
      }
    }

    const updatedIdeas = entry.ideas.map((it, idx) =>
      idx === ideaIndex ? { ...it, addedItemId: item.id } : it,
    );

    const updatedEntry = this.updateEntry(id, {
      ideas: updatedIdeas,
      status: entry.status === "archived" ? "archived" : "processed",
    });

    return { entry: updatedEntry, item };
  }

  async generateWeeklyPlan(
    focus?: string,
    projectId?: string,
  ): Promise<{ ideas: ParsedIdea[]; rawResponse: string }> {
    const plan = this.planService.listPlan(projectId);
    const topicsDesc = plan.topics
      .map((t) => `- "${t.id}": ${t.emoji} ${t.title}`)
      .join("\n");

    const currentItems = plan.items
      .slice(0, 40)
      .map(
        (it) =>
          `- [${it.type} | ${it.status}${it.role ? ` | ${it.role}` : ""}${it.date ? ` | ${it.date}` : ""}] ${it.title}`,
      )
      .join("\n");

    const docs = this.settingsService.getWorkspaceDocs();
    const contextNote = docs.geminiMd
      ? `Учитывай контекст автора из GEMINI.md:\n${docs.geminiMd.slice(0, 2500)}`
      : "";

    const prompt = [
      "ВАЖНО: НЕ вызывай никаких инструментов и НЕ читай файлы — вся нужная информация уже передана ниже. Сразу верни JSON.",
      "Предложи сбалансированный контент-план на неделю для автора.",
      "Ритм: 2-4 поста в Telegram (микс: 1-2 опорных поста role=for_you + 1-2 поста дневника role=diary) и 1-2 разговорных Reels. Без обещания постить каждый день.",
      contextNote,
      focus?.trim() ? `Фокус этой недели от автора: ${focus.trim()}` : "",
      "",
      "Доступные topicId:",
      topicsDesc || '- "ai-dev": 🤖 ИИ в разработке',
      "",
      "Уже в контент-плане:",
      currentItems || "(пока пусто)",
      "",
      "Верни ТОЛЬКО валидный JSON-массив из 4-5 объектов ParsedIdea (без лишнего текста):",
      `[`,
      `  {`,
      `    "title": "Короткий живой заголовок",`,
      `    "type": "tg" | "reel",`,
      `    "topicId": "один из доступных topicId",`,
      `    "role": "for_you" | "diary" | null,`,
      `    "format": "story" | "contrast" | "kitchen" | "replica" | null,`,
      `    "summary": "Суть и почему зайдёт",`,
      `    "draftOrHook": "Первая фраза или хук",`,
      `    "notes": "Рекомендуемый день/связка с другим материалом",`,
      `    "pairWith": "tg" | "reel" | null`,
      `  }`,
      `]`,
    ]
      .filter(Boolean)
      .join("\n");

    const result = await this.agentRegistry.runText("plan", prompt);
    if (!result.text.trim()) {
      throw httpError(
        502,
        "ИИ-провайдер вернул пустой ответ. Проверьте подключение Antigravity CLI в Настройках.",
      );
    }
    const ideas = extractIdeasFromAiResponse(
      result.text,
      focus?.trim() || "Недельный контент-план",
      plan.topics,
    );

    return {
      ideas,
      rawResponse: result.text,
    };
  }
}
