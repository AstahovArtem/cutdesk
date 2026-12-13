import crypto from "node:crypto";
import fs from "node:fs";
import type {
  ArticleGoal,
  ArticlePlatform,
  ArticlePublishMeta,
  CampaignRole,
  ContentItem,
  ContentLink,
  ContentStatus,
  ContentType,
  CreateContentItemInput,
  FunnelStage,
  PostVersion,
  ReelFormat,
  ReelGoal,
  TgPostRole,
  ThreadsFormat,
  ThreadsGoal,
  Topic,
  UpdateContentItemInput,
} from "@studio/shared";
import { DEFAULT_PROJECT_ID, inferFunnelStage } from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import { exportDbToPlanJs, importPlanJsIntoDb } from "../db/planSync.js";
import type { SettingsService } from "./settingsService.js";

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
const VALID_REEL_GOALS = new Set<ReelGoal>(["reach", "trust", "convert"]);
const VALID_FORMATS = new Set<ReelFormat>([
  "story",
  "contrast",
  "kitchen",
  "skit",
  "replica",
]);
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
const VALID_FUNNEL_STAGES = new Set<FunnelStage>(["awareness", "trust", "conversion"]);
const VALID_CAMPAIGN_ROLES = new Set<CampaignRole>(["hub", "spoke"]);

const CYRILLIC_MAP: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh",
  з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts",
  ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

interface TopicRow {
  id: string;
  project_id: string;
  title: string;
  emoji: string;
  description: string;
  target_share: number | null;
  sort_order: number;
}

interface ContentItemRow {
  id: string;
  project_id: string;
  topic_id: string;
  campaign_id: string | null;
  campaign_order: number | null;
  campaign_role: string | null;
  funnel_stage: string | null;
  type: string;
  title: string;
  status: string;
  role: string | null;
  reel_goal: string | null;
  format: string | null;
  series: string;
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
  shot_notes: string;
  caption: string;
  links_json: string;
  related_item_id: string | null;
  reel_dir: string | null;
  in_plan?: number;
  created_at: string;
  updated_at: string;
}

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function slugify(input: string, fallback = "item"): string {
  const transliterated = input
    .toLowerCase()
    .split("")
    .map((ch) => (ch in CYRILLIC_MAP ? CYRILLIC_MAP[ch] : ch))
    .join("");
  const cleaned = transliterated
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return cleaned || fallback;
}

function parseLinks(raw: string): ContentLink[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is ContentLink => Boolean(x && typeof x.url === "string"))
      .map((x) => ({
        label: typeof x.label === "string" && x.label.trim() ? x.label.trim() : x.url.trim(),
        url: x.url.trim(),
      }));
  } catch {
    return [];
  }
}

function parsePublishMeta(raw: string | null | undefined): ArticlePublishMeta | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as ArticlePublishMeta;
  } catch {
    return null;
  }
}

function rowToTopic(row: TopicRow): Topic {
  return {
    id: row.id,
    projectId: row.project_id || DEFAULT_PROJECT_ID,
    title: row.title,
    emoji: row.emoji || "📁",
    description: row.description || "",
    targetShare: row.target_share ?? null,
    sortOrder: row.sort_order,
  };
}

function rowToItem(row: ContentItemRow): ContentItem {
  const type = row.type as ContentType;
  const role = (row.role as TgPostRole | null) ?? null;
  const reelGoal = (row.reel_goal as ReelGoal | null) ?? null;
  const articleGoal = (row.article_goal as ArticleGoal | null) ?? null;
  const threadsGoal = (row.threads_goal as ThreadsGoal | null) ?? null;
  const threadsFormat = (row.threads_format as ThreadsFormat | null) ?? null;
  const funnelStage =
    row.funnel_stage && VALID_FUNNEL_STAGES.has(row.funnel_stage as FunnelStage)
      ? (row.funnel_stage as FunnelStage)
      : inferFunnelStage({ type, role, reelGoal, articleGoal, threadsGoal });
  return {
    id: row.id,
    projectId: row.project_id || DEFAULT_PROJECT_ID,
    topicId: row.topic_id,
    campaignId: row.campaign_id ?? null,
    campaignOrder: row.campaign_order ?? null,
    campaignRole:
      row.campaign_role && VALID_CAMPAIGN_ROLES.has(row.campaign_role as CampaignRole)
        ? (row.campaign_role as CampaignRole)
        : null,
    funnelStage,
    type,
    title: row.title,
    status: row.status as ContentStatus,
    role,
    reelGoal,
    format: (row.format as ReelFormat | null) ?? null,
    series: row.series ?? "",
    platform: (row.platform as ArticlePlatform | null) ?? null,
    articleGoal,
    hubs: row.hubs ?? "",
    publishMeta: parsePublishMeta(row.publish_meta_json),
    threadsGoal,
    threadsFormat,
    threadsTopicTag: row.threads_topic_tag ?? "",
    threadsReply: row.threads_reply ?? "",
    date: row.date ?? null,
    body: row.body ?? "",
    notes: row.notes ?? "",
    hookTitle: row.hook_title ?? "",
    cheatSheet: row.cheat_sheet ?? "",
    shotNotes: row.shot_notes ?? "",
    caption: row.caption ?? "",
    links: parseLinks(row.links_json),
    relatedItemId: row.related_item_id ?? null,
    reelDir: row.reel_dir ?? null,
    inPlan: row.in_plan !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PlanService {
  private readonly disableAutoPlanExport: boolean;

  constructor(
    private readonly studioDb: StudioDb,
    private readonly settingsService: SettingsService,
    options?: { disableAutoPlanExport?: boolean },
  ) {
    this.disableAutoPlanExport = Boolean(options?.disableAutoPlanExport);
  }

  bootstrapIfEmpty(): { imported: boolean; importedTopics: number; importedItems: number } {
    const countRow = this.studioDb.db
      .prepare("SELECT COUNT(*) as cnt FROM topics")
      .get() as { cnt: number };

    if (countRow.cnt > 0) {
      return { imported: false, importedTopics: 0, importedItems: 0 };
    }

    const settings = this.settingsService.getSettings();
    if (!settings.planJsPath || !fs.existsSync(settings.planJsPath)) {
      this.studioDb.db.exec(`
        INSERT OR IGNORE INTO topics (id, title, emoji, sort_order) VALUES
          ('articles', 'Статьи · Habr и VC.ru', '📰', 0),
          ('general', 'Telegram и идеи', '✉️', 1),
          ('reels', 'Reels и видео', '🎬', 2);
      `);
      return { imported: false, importedTopics: 3, importedItems: 0 };
    }

    const res = this.importFromPlanJs();
    return { imported: true, ...res };
  }

  listPlan(projectId?: string): { topics: Topic[]; items: ContentItem[]; lastSyncedAt: string | null } {
    const scopeAll = projectId === "all";
    const resolvedProjectId = !scopeAll && projectId?.trim() ? projectId.trim() : null;

    const topicRows = resolvedProjectId
      ? (this.studioDb.db
          .prepare(
            "SELECT id, project_id, title, emoji, description, target_share, sort_order FROM topics WHERE project_id = ? ORDER BY sort_order ASC, id ASC",
          )
          .all(resolvedProjectId) as unknown as TopicRow[])
      : (this.studioDb.db
          .prepare(
            "SELECT id, project_id, title, emoji, description, target_share, sort_order FROM topics ORDER BY sort_order ASC, id ASC",
          )
          .all() as unknown as TopicRow[]);

    const itemRows = resolvedProjectId
      ? (this.studioDb.db
          .prepare(
            `SELECT id, project_id, topic_id, campaign_id, campaign_order, campaign_role, funnel_stage,
                    type, title, status, role, reel_goal, format, series, platform, article_goal, hubs, publish_meta_json,
                    threads_goal, threads_format, threads_topic_tag, threads_reply, date,
                    body, notes, hook_title, cheat_sheet, shot_notes, caption, links_json,
                    related_item_id, reel_dir, in_plan, created_at, updated_at
             FROM content_items
             WHERE project_id = ?
             ORDER BY updated_at DESC, id ASC`,
          )
          .all(resolvedProjectId) as unknown as ContentItemRow[])
      : (this.studioDb.db
          .prepare(
            `SELECT id, project_id, topic_id, campaign_id, campaign_order, campaign_role, funnel_stage,
                    type, title, status, role, reel_goal, format, series, platform, article_goal, hubs, publish_meta_json,
                    threads_goal, threads_format, threads_topic_tag, threads_reply, date,
                    body, notes, hook_title, cheat_sheet, shot_notes, caption, links_json,
                    related_item_id, reel_dir, in_plan, created_at, updated_at
             FROM content_items
             ORDER BY updated_at DESC, id ASC`,
          )
          .all() as unknown as ContentItemRow[]);

    return {
      topics: topicRows.map(rowToTopic),
      items: itemRows.map(rowToItem),
      lastSyncedAt: this.settingsService.getMeta("lastSyncedAt"),
    };
  }

  getItem(id: string): ContentItem | null {
    const row = this.studioDb.db
      .prepare(
        `SELECT id, project_id, topic_id, campaign_id, campaign_order, campaign_role, funnel_stage,
                type, title, status, role, reel_goal, format, series, platform, article_goal, hubs, publish_meta_json,
                threads_goal, threads_format, threads_topic_tag, threads_reply, date,
                body, notes, hook_title, cheat_sheet, shot_notes, caption, links_json,
                related_item_id, reel_dir, in_plan, created_at, updated_at
         FROM content_items WHERE id = ?`,
      )
      .get(id) as ContentItemRow | undefined;

    return row ? rowToItem(row) : null;
  }

  createItem(input: CreateContentItemInput): ContentItem {
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title) {
      throw httpError(400, "Поле title обязательно");
    }

    if (!VALID_TYPES.has(input.type)) {
      throw httpError(400, `Некорректный тип материала: ${String(input.type)}`);
    }

    const topicId = typeof input.topicId === "string" ? input.topicId.trim() : "";
    if (!topicId) {
      throw httpError(400, "Поле topicId обязательно");
    }
    const topicRow = this.studioDb.db
      .prepare("SELECT id, project_id FROM topics WHERE id = ?")
      .get(topicId) as { id: string; project_id: string } | undefined;
    if (!topicRow) {
      throw httpError(400, `Тема не найдена: ${topicId}`);
    }
    const projectId = input.projectId?.trim() || topicRow.project_id || DEFAULT_PROJECT_ID;

    const status: ContentStatus = input.status ?? "idea";
    if (!VALID_STATUSES.has(status)) {
      throw httpError(400, `Некорректный статус: ${String(status)}`);
    }

    const role: TgPostRole | null =
      input.role && VALID_ROLES.has(input.role) ? input.role : null;
    const reelGoal: ReelGoal | null =
      input.reelGoal && VALID_REEL_GOALS.has(input.reelGoal)
        ? input.reelGoal
        : input.type === "reel"
          ? "reach"
          : null;
    const format: ReelFormat | null =
      input.format && VALID_FORMATS.has(input.format) ? input.format : null;
    const platform: ArticlePlatform | null =
      input.platform && VALID_PLATFORMS.has(input.platform)
        ? input.platform
        : input.type === "article"
          ? "vc"
          : null;
    const articleGoal: ArticleGoal | null =
      input.articleGoal && VALID_ARTICLE_GOALS.has(input.articleGoal)
        ? input.articleGoal
        : input.type === "article"
          ? "case"
          : null;
    const hubs = (input.hubs ?? "").trim();
    const publishMetaJson =
      input.publishMeta && typeof input.publishMeta === "object"
        ? JSON.stringify(input.publishMeta)
        : "";
    const threadsGoal: ThreadsGoal | null =
      input.threadsGoal && VALID_THREADS_GOALS.has(input.threadsGoal)
        ? input.threadsGoal
        : input.type === "threads"
          ? "reach"
          : null;
    const threadsFormat: ThreadsFormat | null =
      input.threadsFormat && VALID_THREADS_FORMATS.has(input.threadsFormat)
        ? input.threadsFormat
        : input.type === "threads"
          ? "single"
          : null;
    const threadsTopicTag = (input.threadsTopicTag ?? "").trim().slice(0, 50);
    const threadsReply = input.threadsReply ?? "";

    let id = typeof input.id === "string" ? input.id.trim() : "";
    if (!id) {
      const baseSlug = `${input.type}-${slugify(title, "post")}`;
      id = baseSlug;
      let attempts = 0;
      while (this.studioDb.db.prepare("SELECT 1 FROM content_items WHERE id = ?").get(id)) {
        attempts++;
        const suffix = crypto.randomBytes(2).toString("hex");
        id = `${baseSlug}-${suffix}`;
        if (attempts > 10) {
          id = `${input.type}-${crypto.randomUUID().slice(0, 8)}`;
          break;
        }
      }
    } else {
      const duplicate = this.studioDb.db
        .prepare("SELECT 1 FROM content_items WHERE id = ?")
        .get(id);
      if (duplicate) {
        throw httpError(409, `Материал с id "${id}" уже существует`);
      }
    }

    const now = new Date().toISOString();
    const links: ContentLink[] = Array.isArray(input.links)
      ? input.links
          .filter((l) => l && typeof l.url === "string" && l.url.trim().length > 0)
          .map((l) => ({
            label: (l.label || l.url).trim(),
            url: l.url.trim(),
          }))
      : [];

    const funnelStage: FunnelStage =
      input.funnelStage && VALID_FUNNEL_STAGES.has(input.funnelStage)
        ? input.funnelStage
        : inferFunnelStage({ type: input.type, role, reelGoal, articleGoal, threadsGoal });
    const campaignId = input.campaignId ? input.campaignId.trim() : null;
    const campaignOrder =
      typeof input.campaignOrder === "number" && Number.isFinite(input.campaignOrder)
        ? Math.floor(input.campaignOrder)
        : null;
    const campaignRole: CampaignRole | null =
      input.campaignRole && VALID_CAMPAIGN_ROLES.has(input.campaignRole)
        ? input.campaignRole
        : null;

    const inPlanInt = input.inPlan === false ? 0 : 1;

    this.studioDb.db
      .prepare(
        `INSERT INTO content_items (
           id, project_id, topic_id, campaign_id, campaign_order, campaign_role, funnel_stage,
           type, title, status, role, reel_goal, format, series, platform, article_goal, hubs, publish_meta_json,
           threads_goal, threads_format, threads_topic_tag, threads_reply, date,
           body, notes, hook_title, cheat_sheet, shot_notes, caption, links_json,
           related_item_id, reel_dir, in_plan, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        topicId,
        campaignId,
        campaignOrder,
        campaignRole,
        funnelStage,
        input.type,
        title,
        status,
        role,
        reelGoal,
        format,
        (input.series ?? "").trim(),
        platform,
        articleGoal,
        hubs,
        publishMetaJson,
        threadsGoal,
        threadsFormat,
        threadsTopicTag,
        threadsReply,
        input.date ? input.date.trim() : null,
        input.body ?? "",
        input.notes ?? "",
        input.hookTitle ?? "",
        input.cheatSheet ?? "",
        input.shotNotes ?? "",
        input.caption ?? "",
        JSON.stringify(links),
        input.relatedItemId ? input.relatedItemId.trim() : null,
        input.reelDir ? input.reelDir.trim() : null,
        inPlanInt,
        now,
        now,
      );

    this.maybeAutoExport();

    const created = this.getItem(id);
    if (!created) {
      throw httpError(500, "Не удалось загрузить созданный материал");
    }
    return created;
  }

  updateItem(id: string, input: UpdateContentItemInput): ContentItem {
    const existing = this.getItem(id);
    if (!existing) {
      throw httpError(404, `Материал не найден: ${id}`);
    }

    const sets: string[] = [];
    const params: Array<string | number | null> = [];

    if (input.projectId !== undefined && input.projectId.trim()) {
      sets.push("project_id = ?");
      params.push(input.projectId.trim());
    }

    if (input.campaignId !== undefined) {
      sets.push("campaign_id = ?");
      params.push(input.campaignId ? input.campaignId.trim() : null);
    }

    if (input.campaignOrder !== undefined) {
      sets.push("campaign_order = ?");
      params.push(
        typeof input.campaignOrder === "number" && Number.isFinite(input.campaignOrder)
          ? Math.floor(input.campaignOrder)
          : null,
      );
    }

    if (input.campaignRole !== undefined) {
      sets.push("campaign_role = ?");
      params.push(
        input.campaignRole && VALID_CAMPAIGN_ROLES.has(input.campaignRole)
          ? input.campaignRole
          : null,
      );
    }

    if (input.funnelStage !== undefined) {
      sets.push("funnel_stage = ?");
      params.push(
        input.funnelStage && VALID_FUNNEL_STAGES.has(input.funnelStage)
          ? input.funnelStage
          : null,
      );
    }

    if (input.topicId !== undefined) {
      const topicId = input.topicId.trim();
      const topicExists = this.studioDb.db
        .prepare("SELECT 1 FROM topics WHERE id = ?")
        .get(topicId);
      if (!topicExists) {
        throw httpError(400, `Тема не найдена: ${topicId}`);
      }
      sets.push("topic_id = ?");
      params.push(topicId);
    }

    if (input.type !== undefined) {
      if (!VALID_TYPES.has(input.type)) {
        throw httpError(400, `Некорректный тип: ${String(input.type)}`);
      }
      sets.push("type = ?");
      params.push(input.type);
    }

    if (input.title !== undefined) {
      const title = input.title.trim();
      if (!title) {
        throw httpError(400, "Заголовок не может быть пустым");
      }
      sets.push("title = ?");
      params.push(title);
    }

    if (input.status !== undefined) {
      if (!VALID_STATUSES.has(input.status)) {
        throw httpError(400, `Некорректный статус: ${String(input.status)}`);
      }
      sets.push("status = ?");
      params.push(input.status);
    }

    if (input.role !== undefined) {
      if (input.role !== null && !VALID_ROLES.has(input.role)) {
        throw httpError(400, `Некорректная роль поста: ${String(input.role)}`);
      }
      sets.push("role = ?");
      params.push(input.role);
    }

    if (input.reelGoal !== undefined) {
      if (input.reelGoal !== null && !VALID_REEL_GOALS.has(input.reelGoal)) {
        throw httpError(400, `Некорректная роль рилса: ${String(input.reelGoal)}`);
      }
      sets.push("reel_goal = ?");
      params.push(input.reelGoal);
    }

    if (input.format !== undefined) {
      if (input.format !== null && !VALID_FORMATS.has(input.format)) {
        throw httpError(400, `Некорректный формат рилса: ${String(input.format)}`);
      }
      sets.push("format = ?");
      params.push(input.format);
    }

    if (input.series !== undefined) {
      sets.push("series = ?");
      params.push(input.series.trim());
    }

    if (input.platform !== undefined) {
      if (input.platform !== null && !VALID_PLATFORMS.has(input.platform)) {
        throw httpError(400, `Некорректная площадка статьи: ${String(input.platform)}`);
      }
      sets.push("platform = ?");
      params.push(input.platform);
    }

    if (input.articleGoal !== undefined) {
      if (input.articleGoal !== null && !VALID_ARTICLE_GOALS.has(input.articleGoal)) {
        throw httpError(400, `Некорректная цель статьи: ${String(input.articleGoal)}`);
      }
      sets.push("article_goal = ?");
      params.push(input.articleGoal);
    }

    if (input.hubs !== undefined) {
      sets.push("hubs = ?");
      params.push(input.hubs.trim());
    }

    if (input.publishMeta !== undefined) {
      sets.push("publish_meta_json = ?");
      params.push(
        input.publishMeta && typeof input.publishMeta === "object"
          ? JSON.stringify(input.publishMeta)
          : "",
      );
    }

    if (input.threadsGoal !== undefined) {
      if (input.threadsGoal !== null && !VALID_THREADS_GOALS.has(input.threadsGoal)) {
        throw httpError(400, `Некорректная цель Threads: ${String(input.threadsGoal)}`);
      }
      sets.push("threads_goal = ?");
      params.push(input.threadsGoal);
    }

    if (input.threadsFormat !== undefined) {
      if (input.threadsFormat !== null && !VALID_THREADS_FORMATS.has(input.threadsFormat)) {
        throw httpError(400, `Некорректный формат Threads: ${String(input.threadsFormat)}`);
      }
      sets.push("threads_format = ?");
      params.push(input.threadsFormat);
    }

    if (input.threadsTopicTag !== undefined) {
      sets.push("threads_topic_tag = ?");
      params.push(input.threadsTopicTag.trim().slice(0, 50));
    }

    if (input.threadsReply !== undefined) {
      sets.push("threads_reply = ?");
      params.push(input.threadsReply);
    }

    if (input.date !== undefined) {
      const normalizedDate =
        typeof input.date === "string" && input.date.trim().length > 0
          ? input.date.trim()
          : null;
      sets.push("date = ?");
      params.push(normalizedDate);
    }

    if (input.body !== undefined) {
      sets.push("body = ?");
      params.push(input.body);
    }

    if (input.notes !== undefined) {
      sets.push("notes = ?");
      params.push(input.notes);
    }

    if (input.hookTitle !== undefined) {
      sets.push("hook_title = ?");
      params.push(input.hookTitle);
    }

    if (input.cheatSheet !== undefined) {
      sets.push("cheat_sheet = ?");
      params.push(input.cheatSheet);
    }

    if (input.shotNotes !== undefined) {
      sets.push("shot_notes = ?");
      params.push(input.shotNotes);
    }

    if (input.caption !== undefined) {
      sets.push("caption = ?");
      params.push(input.caption);
    }

    if (input.links !== undefined) {
      const links: ContentLink[] = Array.isArray(input.links)
        ? input.links
            .filter((l) => l && typeof l.url === "string" && l.url.trim().length > 0)
            .map((l) => ({
              label: (l.label || l.url).trim(),
              url: l.url.trim(),
            }))
        : [];
      sets.push("links_json = ?");
      params.push(JSON.stringify(links));
    }

    if (input.relatedItemId !== undefined) {
      sets.push("related_item_id = ?");
      params.push(input.relatedItemId ? input.relatedItemId.trim() : null);
    }

    if (input.inPlan !== undefined) {
      sets.push("in_plan = ?");
      params.push(input.inPlan ? 1 : 0);
    }

    if (input.reelDir !== undefined) {
      sets.push("reel_dir = ?");
      params.push(input.reelDir ? input.reelDir.trim() : null);
    }

    if (sets.length === 0) {
      return existing;
    }

    const now = new Date().toISOString();
    sets.push("updated_at = ?");
    params.push(now);
    params.push(id);

    this.studioDb.db
      .prepare(`UPDATE content_items SET ${sets.join(", ")} WHERE id = ?`)
      .run(...params);

    this.maybeAutoExport();

    const updated = this.getItem(id);
    if (!updated) {
      throw httpError(500, "Не удалось загрузить обновлённый материал");
    }
    return updated;
  }

  deleteItem(id: string): void {
    const result = this.studioDb.db
      .prepare("DELETE FROM content_items WHERE id = ?")
      .run(id);
    if (Number(result.changes) === 0) {
      throw httpError(404, `Материал не найден: ${id}`);
    }
    this.studioDb.db
      .prepare("UPDATE content_items SET related_item_id = NULL WHERE related_item_id = ?")
      .run(id);
    this.studioDb.db
      .prepare("DELETE FROM post_versions WHERE item_id = ?")
      .run(id);
    this.studioDb.db
      .prepare("DELETE FROM article_assets WHERE item_id = ?")
      .run(id);
    this.studioDb.db
      .prepare("DELETE FROM content_metrics WHERE item_id = ?")
      .run(id);
    this.maybeAutoExport();
  }

  createTopic(input: {
    id?: string;
    projectId?: string;
    title: string;
    emoji?: string;
    description?: string;
    targetShare?: number | null;
  }): Topic {
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title) {
      throw httpError(400, "Название темы обязательно");
    }

    const projectId = input.projectId?.trim() || DEFAULT_PROJECT_ID;
    const emoji = typeof input.emoji === "string" && input.emoji.trim() ? input.emoji.trim() : "📁";
    const description = typeof input.description === "string" ? input.description.trim() : "";
    const targetShare =
      typeof input.targetShare === "number" && Number.isFinite(input.targetShare)
        ? Math.max(0, Math.min(100, Math.round(input.targetShare)))
        : null;

    let id = typeof input.id === "string" ? input.id.trim() : "";
    if (!id) {
      const base = slugify(title, "topic");
      id = projectId === DEFAULT_PROJECT_ID ? base : `${projectId}-${base}`;
      while (this.studioDb.db.prepare("SELECT 1 FROM topics WHERE id = ?").get(id)) {
        id = `${base}-${crypto.randomBytes(2).toString("hex")}`;
      }
    } else {
      const exists = this.studioDb.db.prepare("SELECT 1 FROM topics WHERE id = ?").get(id);
      if (exists) {
        throw httpError(409, `Тема с id "${id}" уже существует`);
      }
    }

    const maxOrderRow = this.studioDb.db
      .prepare("SELECT COALESCE(MAX(sort_order), -1) as max_order FROM topics WHERE project_id = ?")
      .get(projectId) as { max_order: number };
    const sortOrder = (maxOrderRow?.max_order ?? -1) + 1;

    this.studioDb.db
      .prepare(
        "INSERT INTO topics (id, project_id, title, emoji, description, target_share, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, projectId, title, emoji, description, targetShare, sortOrder);

    this.maybeAutoExport();

    return { id, projectId, title, emoji, description, targetShare, sortOrder };
  }

  updateTopic(
    id: string,
    input: {
      title?: string;
      emoji?: string;
      description?: string;
      targetShare?: number | null;
      sortOrder?: number;
    },
  ): Topic {
    const existing = this.studioDb.db
      .prepare("SELECT id, project_id, title, emoji, description, target_share, sort_order FROM topics WHERE id = ?")
      .get(id) as TopicRow | undefined;
    if (!existing) {
      throw httpError(404, `Тема не найдена: ${id}`);
    }

    const nextTitle =
      input.title !== undefined ? input.title.trim() : existing.title;
    if (!nextTitle) {
      throw httpError(400, "Название темы не может быть пустым");
    }

    const nextEmoji =
      input.emoji !== undefined && input.emoji.trim() ? input.emoji.trim() : existing.emoji;
    const nextDescription =
      input.description !== undefined ? input.description.trim() : existing.description || "";
    const nextTargetShare =
      input.targetShare !== undefined
        ? input.targetShare === null
          ? null
          : Math.max(0, Math.min(100, Math.round(input.targetShare)))
        : existing.target_share ?? null;
    const nextSortOrder =
      typeof input.sortOrder === "number" && Number.isFinite(input.sortOrder)
        ? Math.floor(input.sortOrder)
        : existing.sort_order;

    this.studioDb.db
      .prepare(
        "UPDATE topics SET title = ?, emoji = ?, description = ?, target_share = ?, sort_order = ? WHERE id = ?",
      )
      .run(nextTitle, nextEmoji, nextDescription, nextTargetShare, nextSortOrder, id);

    this.maybeAutoExport();

    return {
      id,
      projectId: existing.project_id || DEFAULT_PROJECT_ID,
      title: nextTitle,
      emoji: nextEmoji,
      description: nextDescription,
      targetShare: nextTargetShare,
      sortOrder: nextSortOrder,
    };
  }

  deleteTopic(id: string): void {
    const existing = this.studioDb.db
      .prepare("SELECT id FROM topics WHERE id = ?")
      .get(id);
    if (!existing) {
      throw httpError(404, `Тема не найдена: ${id}`);
    }

    this.studioDb.db.exec("BEGIN");
    try {
      this.studioDb.db.prepare("DELETE FROM content_items WHERE topic_id = ?").run(id);
      this.studioDb.db.prepare("DELETE FROM topics WHERE id = ?").run(id);
      this.studioDb.db.exec("COMMIT");
    } catch (err) {
      this.studioDb.db.exec("ROLLBACK");
      throw err;
    }

    this.maybeAutoExport();
  }

  importFromPlanJs(): { importedTopics: number; importedItems: number } {
    const settings = this.settingsService.getSettings();
    const result = importPlanJsIntoDb(this.studioDb, settings.planJsPath, settings.reelsDir);
    this.settingsService.setMeta("lastSyncedAt", new Date().toISOString());
    return result;
  }

  exportToPlanJs(): { ok: true; path: string; itemCount: number } {
    const settings = this.settingsService.getSettings();
    const result = exportDbToPlanJs(this.studioDb, settings.planJsPath);
    this.settingsService.setMeta("lastSyncedAt", new Date().toISOString());
    return result;
  }

  listVersions(itemId: string): PostVersion[] {
    const rows = this.studioDb.db
      .prepare(
        `SELECT id, item_id, label, body, created_at
         FROM post_versions
         WHERE item_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 30`,
      )
      .all(itemId) as Array<{
      id: string;
      item_id: string;
      label: string;
      body: string;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      label: r.label,
      body: r.body,
      createdAt: r.created_at,
    }));
  }

  saveVersion(itemId: string, label: string, body: string): PostVersion | null {
    const trimmed = body.trim();
    if (!trimmed) return null;

    const latest = this.studioDb.db
      .prepare(
        `SELECT id, body FROM post_versions
         WHERE item_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(itemId) as { id: string; body: string } | undefined;

    if (latest && latest.body.trim() === trimmed) {
      return null;
    }

    const id = `ver-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const cleanLabel = label.trim() || "Снимок";

    this.studioDb.db
      .prepare(
        `INSERT INTO post_versions (id, item_id, label, body, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, itemId, cleanLabel, body, now);

    // Prune older snapshots beyond 30 per item
    this.studioDb.db
      .prepare(
        `DELETE FROM post_versions
         WHERE item_id = ?
           AND id NOT IN (
             SELECT id FROM post_versions
             WHERE item_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT 30
           )`,
      )
      .run(itemId, itemId);

    return { id, itemId, label: cleanLabel, body, createdAt: now };
  }

  restoreVersion(itemId: string, versionId: string): { item: ContentItem; versions: PostVersion[] } {
    const existing = this.getItem(itemId);
    if (!existing) {
      throw httpError(404, `Материал не найден: ${itemId}`);
    }

    const row = this.studioDb.db
      .prepare(
        `SELECT id, body, label FROM post_versions
         WHERE id = ? AND item_id = ?`,
      )
      .get(versionId, itemId) as { id: string; body: string; label: string } | undefined;

    if (!row) {
      throw httpError(404, "Версия не найдена");
    }

    if (existing.body.trim() && existing.body.trim() !== row.body.trim()) {
      this.saveVersion(itemId, "Перед откатом", existing.body);
    }

    const updated = this.updateItem(itemId, { body: row.body });
    return { item: updated, versions: this.listVersions(itemId) };
  }

  private maybeAutoExport(): void {
    if (this.disableAutoPlanExport || process.env.STUDIO_DISABLE_PLAN_EXPORT === "1") {
      return;
    }
    const settings = this.settingsService.getSettings();
    if (!settings.autoExportPlanJs || !settings.planJsPath) {
      return;
    }
    try {
      this.exportToPlanJs();
    } catch (err) {
      console.warn(
        `[PlanService] Авто-экспорт в plan.js не удался:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}
