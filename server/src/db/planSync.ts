import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import type {
  ArticleGoal,
  ArticlePlatform,
  ContentLink,
  ContentStatus,
  ContentType,
  ReelFormat,
  TgPostRole,
  ThreadsFormat,
  ThreadsGoal,
} from "@studio/shared";
import type { StudioDb } from "./database.js";

const VALID_TYPES = new Set<ContentType>(["tg", "reel", "article", "threads"]);
const VALID_STATUSES = new Set<ContentStatus>([
  "idea",
  "script",
  "draft",
  "filmed",
  "edited",
  "moderation",
  "scheduled",
  "published",
]);
const VALID_ROLES = new Set<TgPostRole>(["for_you", "diary"]);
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
const DATE_RE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/;

interface RawPlanLink {
  label?: unknown;
  url?: unknown;
}

interface RawPlanItem {
  id?: unknown;
  type?: unknown;
  title?: unknown;
  status?: unknown;
  role?: unknown;
  format?: unknown;
  platform?: unknown;
  articleGoal?: unknown;
  hubs?: unknown;
  publishMeta?: unknown;
  threadsGoal?: unknown;
  threadsFormat?: unknown;
  threadsTopicTag?: unknown;
  threadsReply?: unknown;
  date?: unknown;
  updated?: unknown;
  body?: unknown;
  notes?: unknown;
  hookTitle?: unknown;
  cheatSheet?: unknown;
  links?: unknown;
  relatedItemId?: unknown;
  reelDir?: unknown;
}

interface RawPlanTopic {
  id?: unknown;
  title?: unknown;
  emoji?: unknown;
  items?: unknown;
}

interface RawPlan {
  updated?: unknown;
  topics?: unknown;
}

interface ExistingItemRow {
  id: string;
  role: string | null;
  format: string | null;
  platform: string | null;
  article_goal: string | null;
  hubs: string;
  publish_meta_json: string;
  threads_goal: string | null;
  threads_format: string | null;
  threads_topic_tag: string;
  threads_reply: string;
  hook_title: string;
  cheat_sheet: string;
  related_item_id: string | null;
  reel_dir: string | null;
  created_at: string;
}

interface ExportTopicRow {
  id: string;
  title: string;
  emoji: string;
  sort_order: number;
}

interface ExportItemRow {
  id: string;
  topic_id: string;
  type: string;
  title: string;
  status: string;
  role: string | null;
  format: string | null;
  platform: string | null;
  article_goal: string | null;
  hubs: string;
  publish_meta_json: string;
  threads_goal: string | null;
  threads_format: string | null;
  threads_topic_tag: string;
  threads_reply: string;
  date: string | null;
  body: string;
  notes: string;
  hook_title: string;
  cheat_sheet: string;
  links_json: string;
  related_item_id: string | null;
  reel_dir: string | null;
  updated_at: string;
}

function listReelFolders(reelsDir?: string): string[] {
  if (!reelsDir || !fs.existsSync(reelsDir)) return [];
  try {
    return fs
      .readdirSync(reelsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function detectReelDir(
  itemId: string,
  type: ContentType,
  notes: string,
  rawReelDir: unknown,
  reelFolders: string[],
): string | null {
  if (typeof rawReelDir === "string" && rawReelDir.trim()) {
    return rawReelDir.trim().replace(/^reels\//, "");
  }

  const notesMatch = notes.match(/reels\/([0-9a-zA-Z_-]+)/);
  if (notesMatch && notesMatch[1]) {
    return notesMatch[1];
  }

  if (type === "reel" && reelFolders.length > 0) {
    const slug = itemId.replace(/^reel-/, "").toLowerCase();
    const exact = reelFolders.find((dir) => {
      const lower = dir.toLowerCase();
      return lower === slug || lower.endsWith(`-${slug}`);
    });
    if (exact) return exact;
  }

  return null;
}

function extractHookTitle(notes: string, rawHookTitle: unknown): string {
  if (typeof rawHookTitle === "string" && rawHookTitle.trim()) {
    return rawHookTitle.trim();
  }
  const match = notes.match(/(?:Плашка-хук|Хук на плашке)\s*:\s*[«"]([^»"]+)[»"]/i);
  if (match && match[1]) {
    return match[1].replace(/\\n/g, "\n").trim();
  }
  return "";
}

function detectRole(type: ContentType, notes: string, rawRole: unknown): TgPostRole | null {
  if (type !== "tg") return null;
  if (typeof rawRole === "string" && VALID_ROLES.has(rawRole as TgPostRole)) {
    return rawRole as TgPostRole;
  }
  if (/для вас|опорн/i.test(notes)) {
    return "for_you";
  }
  if (/дневник/i.test(notes)) {
    return "diary";
  }
  return null;
}

function detectFormat(type: ContentType, rawFormat: unknown): ReelFormat | null {
  if (type !== "reel") return null;
  if (typeof rawFormat === "string" && VALID_FORMATS.has(rawFormat as ReelFormat)) {
    return rawFormat as ReelFormat;
  }
  return null;
}

function normalizeLinks(rawLinks: unknown): ContentLink[] {
  if (!Array.isArray(rawLinks)) return [];
  const out: ContentLink[] = [];
  for (const entry of rawLinks as RawPlanLink[]) {
    if (!entry || typeof entry !== "object") continue;
    const url = typeof entry.url === "string" ? entry.url.trim() : "";
    if (!url) continue;
    const label = typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : url;
    out.push({ label, url });
  }
  return out;
}

function escapeTemplateLiteral(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\$\{/g, "\\${");
}

function formatLocalIsoWithOffset(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const tzMinutes = -date.getTimezoneOffset();
  const sign = tzMinutes >= 0 ? "+" : "-";
  const absTz = Math.abs(tzMinutes);
  const tzH = pad(Math.floor(absTz / 60));
  const tzM = pad(absTz % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${tzH}:${tzM}`;
}

export function importPlanJsIntoDb(
  studioDb: StudioDb,
  planJsPath: string,
  reelsDir?: string,
): { importedTopics: number; importedItems: number } {
  if (!fs.existsSync(planJsPath)) {
    throw new Error(`Файл plan.js не найден: ${planJsPath}`);
  }

  const code = fs.readFileSync(planJsPath, "utf8");
  const ctx: { window: { PLAN?: RawPlan } } = { window: {} };
  vm.runInNewContext(code, ctx, { timeout: 2000, filename: planJsPath });

  const plan = ctx.window.PLAN;
  if (!plan || !Array.isArray(plan.topics)) {
    throw new Error("Некорректный формат plan.js: отсутствует window.PLAN.topics");
  }

  const inferredReelsDir = reelsDir || path.resolve(path.dirname(planJsPath), "..", "reels");
  const reelFolders = listReelFolders(inferredReelsDir);
  const now = formatLocalIsoWithOffset();

  const existingStmt = studioDb.db.prepare(
    `SELECT id, role, format, platform, article_goal, hubs, publish_meta_json, threads_goal, threads_format, threads_topic_tag, threads_reply, hook_title, cheat_sheet, related_item_id, reel_dir, created_at
     FROM content_items WHERE id = ?`,
  );

  const upsertTopicStmt = studioDb.db.prepare(`
    INSERT INTO topics (id, title, emoji, sort_order)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      emoji = excluded.emoji,
      sort_order = excluded.sort_order
  `);

  const upsertItemStmt = studioDb.db.prepare(`
    INSERT INTO content_items (
      id, topic_id, type, title, status, role, format, platform, article_goal, hubs, publish_meta_json,
      threads_goal, threads_format, threads_topic_tag, threads_reply, date,
      body, notes, hook_title, cheat_sheet, links_json,
      related_item_id, reel_dir, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      topic_id = excluded.topic_id,
      type = excluded.type,
      title = excluded.title,
      status = excluded.status,
      role = excluded.role,
      format = excluded.format,
      platform = excluded.platform,
      article_goal = excluded.article_goal,
      hubs = excluded.hubs,
      publish_meta_json = excluded.publish_meta_json,
      threads_goal = excluded.threads_goal,
      threads_format = excluded.threads_format,
      threads_topic_tag = excluded.threads_topic_tag,
      threads_reply = excluded.threads_reply,
      date = excluded.date,
      body = excluded.body,
      notes = excluded.notes,
      hook_title = excluded.hook_title,
      cheat_sheet = excluded.cheat_sheet,
      links_json = excluded.links_json,
      related_item_id = excluded.related_item_id,
      reel_dir = excluded.reel_dir,
      updated_at = excluded.updated_at
  `);

  let importedTopics = 0;
  let importedItems = 0;

  studioDb.db.exec("BEGIN");
  try {
    const rawTopics = plan.topics as RawPlanTopic[];
    for (let tIndex = 0; tIndex < rawTopics.length; tIndex++) {
      const rawTopic = rawTopics[tIndex];
      if (!rawTopic || typeof rawTopic !== "object") continue;
      const topicId = typeof rawTopic.id === "string" ? rawTopic.id.trim() : "";
      const topicTitle = typeof rawTopic.title === "string" ? rawTopic.title.trim() : "";
      if (!topicId || !topicTitle) continue;
      const topicEmoji =
        typeof rawTopic.emoji === "string" && rawTopic.emoji.trim() ? rawTopic.emoji.trim() : "📁";

      upsertTopicStmt.run(topicId, topicTitle, topicEmoji, tIndex);
      importedTopics++;

      const rawItems = Array.isArray(rawTopic.items) ? (rawTopic.items as RawPlanItem[]) : [];
      for (const rawItem of rawItems) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const itemId = typeof rawItem.id === "string" ? rawItem.id.trim() : "";
        const itemTitle = typeof rawItem.title === "string" ? rawItem.title.trim() : "";
        if (!itemId || !itemTitle) continue;

        const type: ContentType =
          typeof rawItem.type === "string" && VALID_TYPES.has(rawItem.type as ContentType)
            ? (rawItem.type as ContentType)
            : itemId.startsWith("reel-")
              ? "reel"
              : itemId.startsWith("threads-")
                ? "threads"
                : itemId.startsWith("article-") || itemId.startsWith("habr-") || itemId.startsWith("vc-")
                  ? "article"
                  : "tg";

        const status: ContentStatus =
          typeof rawItem.status === "string" && VALID_STATUSES.has(rawItem.status as ContentStatus)
            ? (rawItem.status as ContentStatus)
            : "idea";

        const date =
          typeof rawItem.date === "string" && rawItem.date.trim().length > 0
            ? rawItem.date.trim()
            : null;
        const body = typeof rawItem.body === "string" ? rawItem.body : "";
        const notes = typeof rawItem.notes === "string" ? rawItem.notes : "";
        const updatedAt =
          typeof rawItem.updated === "string" && rawItem.updated.trim().length > 0
            ? rawItem.updated.trim()
            : now;
        const links = normalizeLinks(rawItem.links);

        const existing = existingStmt.get(itemId) as ExistingItemRow | undefined;

        const detectedRole = detectRole(type, notes, rawItem.role);
        const role = detectedRole ?? (existing?.role as TgPostRole | null) ?? null;

        const detectedFormat = detectFormat(type, rawItem.format);
        const format = detectedFormat ?? (existing?.format as ReelFormat | null) ?? null;

        const platform: ArticlePlatform | null =
          type === "article"
            ? (typeof rawItem.platform === "string" && VALID_PLATFORMS.has(rawItem.platform as ArticlePlatform)
                ? (rawItem.platform as ArticlePlatform)
                : (existing?.platform as ArticlePlatform | null) ??
                  (itemId.startsWith("habr-") ? "habr" : "vc"))
            : null;

        const articleGoal: ArticleGoal | null =
          type === "article"
            ? (typeof rawItem.articleGoal === "string" &&
                VALID_ARTICLE_GOALS.has(rawItem.articleGoal as ArticleGoal)
                ? (rawItem.articleGoal as ArticleGoal)
                : (existing?.article_goal as ArticleGoal | null) ?? "case")
            : null;

        const hubs =
          typeof rawItem.hubs === "string" && rawItem.hubs.trim().length > 0
            ? rawItem.hubs.trim()
            : existing?.hubs || "";

        const publishMetaJson =
          rawItem.publishMeta && typeof rawItem.publishMeta === "object"
            ? JSON.stringify(rawItem.publishMeta)
            : existing?.publish_meta_json || "";

        const threadsGoal: ThreadsGoal | null =
          type === "threads"
            ? (typeof rawItem.threadsGoal === "string" &&
                VALID_THREADS_GOALS.has(rawItem.threadsGoal as ThreadsGoal)
                ? (rawItem.threadsGoal as ThreadsGoal)
                : (existing?.threads_goal as ThreadsGoal | null) ?? "reach")
            : null;

        const threadsFormat: ThreadsFormat | null =
          type === "threads"
            ? (typeof rawItem.threadsFormat === "string" &&
                VALID_THREADS_FORMATS.has(rawItem.threadsFormat as ThreadsFormat)
                ? (rawItem.threadsFormat as ThreadsFormat)
                : (existing?.threads_format as ThreadsFormat | null) ?? "single")
            : null;

        const threadsTopicTag =
          typeof rawItem.threadsTopicTag === "string" && rawItem.threadsTopicTag.trim().length > 0
            ? rawItem.threadsTopicTag.trim()
            : existing?.threads_topic_tag || "";

        const threadsReply =
          typeof rawItem.threadsReply === "string" && rawItem.threadsReply.trim().length > 0
            ? rawItem.threadsReply
            : existing?.threads_reply || "";

        const extractedHook = extractHookTitle(notes, rawItem.hookTitle);
        const hookTitle = extractedHook || existing?.hook_title || "";

        const cheatSheet =
          typeof rawItem.cheatSheet === "string" && rawItem.cheatSheet.length > 0
            ? rawItem.cheatSheet
            : existing?.cheat_sheet || "";

        const relatedItemId =
          typeof rawItem.relatedItemId === "string" && rawItem.relatedItemId.trim()
            ? rawItem.relatedItemId.trim()
            : existing?.related_item_id ?? null;

        const detectedReelDir = detectReelDir(itemId, type, notes, rawItem.reelDir, reelFolders);
        const reelDir = detectedReelDir ?? existing?.reel_dir ?? null;

        const createdAt = existing?.created_at || updatedAt;

        upsertItemStmt.run(
          itemId,
          topicId,
          type,
          itemTitle,
          status,
          role,
          format,
          platform,
          articleGoal,
          hubs,
          publishMetaJson,
          threadsGoal,
          threadsFormat,
          threadsTopicTag,
          threadsReply,
          date,
          body,
          notes,
          hookTitle,
          cheatSheet,
          JSON.stringify(links),
          relatedItemId,
          reelDir,
          createdAt,
          updatedAt,
        );
        importedItems++;
      }
    }

    studioDb.db.exec("COMMIT");
  } catch (err) {
    studioDb.db.exec("ROLLBACK");
    throw err;
  }

  return { importedTopics, importedItems };
}

export function exportDbToPlanJs(
  studioDb: StudioDb,
  planJsPath: string,
): { ok: true; path: string; itemCount: number } {
  const topics = studioDb.db
    .prepare("SELECT id, title, emoji, sort_order FROM topics ORDER BY sort_order ASC, id ASC")
    .all() as unknown as ExportTopicRow[];

  const items = studioDb.db
    .prepare(
      `SELECT id, topic_id, type, title, status, role, format, platform, article_goal, hubs, publish_meta_json,
              threads_goal, threads_format, threads_topic_tag, threads_reply, date,
              body, notes, hook_title, cheat_sheet, links_json,
              related_item_id, reel_dir, updated_at
       FROM content_items
       WHERE COALESCE(in_plan, 1) = 1
       ORDER BY created_at ASC, id ASC`,
    )
    .all() as unknown as ExportItemRow[];

  const itemsByTopic = new Map<string, ExportItemRow[]>();
  for (const item of items) {
    const list = itemsByTopic.get(item.topic_id) || [];
    list.push(item);
    itemsByTopic.set(item.topic_id, list);
  }

  const nowIso = formatLocalIsoWithOffset();
  const lines: string[] = [
    "// Контент-план. Источник правды — этот файл; синхронизируется с Cutdeck.",
    "// Страница index.html только отображает его (+ хранит твои отметки в браузере).",
    '// Поля item: id, title, type: "reel" | "tg" | "article" | "threads", status: idea|script|draft|filmed|edited|scheduled|published,',
    '// date: "YYYY-MM-DD HH:MM" (план/факт публикации), updated: ISO, body: markdown, notes, links.',
    "window.PLAN = {",
    `  updated: ${JSON.stringify(nowIso)},`,
    "  topics: [",
  ];

  let exportedCount = 0;

  for (const topic of topics) {
    const topicItems = itemsByTopic.get(topic.id) || [];
    lines.push("    {");
    lines.push(`      id: ${JSON.stringify(topic.id)},`);
    lines.push(`      title: ${JSON.stringify(topic.title)},`);
    lines.push(`      emoji: ${JSON.stringify(topic.emoji || "📁")},`);
    lines.push("      items: [");

    for (const item of topicItems) {
      exportedCount++;
      let parsedLinks: ContentLink[] = [];
      try {
        const raw = JSON.parse(item.links_json || "[]");
        parsedLinks = normalizeLinks(raw);
      } catch {
        parsedLinks = [];
      }

      const validDate = item.date && DATE_RE.test(item.date.trim()) ? item.date.trim() : null;
      const safeUpdated = item.updated_at && item.updated_at.trim() ? item.updated_at.trim() : nowIso;
      const effectiveDate =
        validDate ??
        (item.status === "scheduled" ? `${safeUpdated.slice(0, 10)} 10:00` : null);

      lines.push("        {");
      lines.push(`          id: ${JSON.stringify(item.id)},`);
      lines.push(`          type: ${JSON.stringify(item.type)},`);
      lines.push(`          title: ${JSON.stringify(item.title)},`);
      lines.push(`          status: ${JSON.stringify(item.status)},`);
      if (item.role) {
        lines.push(`          role: ${JSON.stringify(item.role)},`);
      }
      if (item.format) {
        lines.push(`          format: ${JSON.stringify(item.format)},`);
      }
      if (item.platform) {
        lines.push(`          platform: ${JSON.stringify(item.platform)},`);
      }
      if (item.article_goal) {
        lines.push(`          articleGoal: ${JSON.stringify(item.article_goal)},`);
      }
      if (item.hubs) {
        lines.push(`          hubs: ${JSON.stringify(item.hubs)},`);
      }
      if (item.publish_meta_json) {
        try {
          const parsedMeta = JSON.parse(item.publish_meta_json);
          if (parsedMeta && typeof parsedMeta === "object") {
            lines.push(`          publishMeta: ${JSON.stringify(parsedMeta)},`);
          }
        } catch {
          // ignore malformed json
        }
      }
      if (item.threads_goal) {
        lines.push(`          threadsGoal: ${JSON.stringify(item.threads_goal)},`);
      }
      if (item.threads_format) {
        lines.push(`          threadsFormat: ${JSON.stringify(item.threads_format)},`);
      }
      if (item.threads_topic_tag) {
        lines.push(`          threadsTopicTag: ${JSON.stringify(item.threads_topic_tag)},`);
      }
      if (item.threads_reply) {
        lines.push(`          threadsReply: ${JSON.stringify(item.threads_reply)},`);
      }
      if (effectiveDate) {
        lines.push(`          date: ${JSON.stringify(effectiveDate)},`);
      }
      lines.push(`          updated: ${JSON.stringify(safeUpdated)},`);
      if (parsedLinks.length > 0) {
        const linksStr = parsedLinks
          .map((l) => `{ label: ${JSON.stringify(l.label)}, url: ${JSON.stringify(l.url)} }`)
          .join(", ");
        lines.push(`          links: [${linksStr}],`);
      }
      if (item.body) {
        lines.push(`          body: \`${escapeTemplateLiteral(item.body)}\`,`);
      } else {
        lines.push(`          body: \`\`,`);
      }
      if (item.notes) {
        lines.push(`          notes: ${JSON.stringify(item.notes)},`);
      }
      if (item.hook_title) {
        lines.push(`          hookTitle: ${JSON.stringify(item.hook_title)},`);
      }
      if (item.cheat_sheet) {
        lines.push(`          cheatSheet: \`${escapeTemplateLiteral(item.cheat_sheet)}\`,`);
      }
      if (item.related_item_id) {
        lines.push(`          relatedItemId: ${JSON.stringify(item.related_item_id)},`);
      }
      if (item.reel_dir) {
        lines.push(`          reelDir: ${JSON.stringify(item.reel_dir)},`);
      }
      lines.push("        },");
    }

    lines.push("      ],");
    lines.push("    },");
  }

  lines.push("  ],");
  lines.push("};");
  lines.push("");

  const output = lines.join("\n");
  fs.mkdirSync(path.dirname(planJsPath), { recursive: true });
  const tmpPath = `${planJsPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, output, "utf8");
  fs.renameSync(tmpPath, planJsPath);

  return { ok: true, path: planJsPath, itemCount: exportedCount };
}
