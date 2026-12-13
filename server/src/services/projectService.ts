import crypto from "node:crypto";
import type {
  ArticleGoal,
  ArticlePlatform,
  Campaign,
  CampaignRole,
  CampaignStatus,
  ContentItem,
  ContentMetric,
  ContentMetricRating,
  ContentType,
  CreateCampaignInput,
  CreateProjectGoalInput,
  CreateProjectInput,
  FunnelStage,
  GoalStatus,
  Project,
  ProjectCadence,
  ProjectChannelRoles,
  ProjectGoal,
  ProjectSettings,
  ProposedCampaign,
  ProposedCampaignStep,
  ReelFormat,
  ReelGoal,
  StrategySummary,
  TgPostRole,
  ThreadsFormat,
  ThreadsGoal,
  UpdateCampaignInput,
  UpdateProjectGoalInput,
  UpdateProjectInput,
  UpsertContentMetricInput,
} from "@studio/shared";
import {
  CAMPAIGN_ROLE_LABELS,
  CHANNEL_LABELS,
  DEFAULT_PROJECT_ID,
  FUNNEL_STAGE_LABELS,
  inferFunnelStage,
} from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import type { AgentRegistryLike } from "./inboxService.js";
import type { MemoryService } from "./memoryService.js";
import type { PlanService } from "./planService.js";

const VALID_CHANNELS = new Set<ContentType>(["tg", "reel", "article", "threads"]);
const VALID_FUNNEL = new Set<FunnelStage>(["awareness", "trust", "conversion"]);
const VALID_CAMPAIGN_ROLES = new Set<CampaignRole>(["hub", "spoke"]);
const VALID_CAMPAIGN_STATUSES = new Set<CampaignStatus>([
  "draft",
  "active",
  "completed",
  "archived",
]);
const VALID_GOAL_STATUSES = new Set<GoalStatus>(["active", "achieved", "paused"]);
const VALID_RATINGS = new Set<ContentMetricRating>(["hit", "ok", "miss"]);

const CYRILLIC_MAP: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh",
  з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts",
  ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function slugify(input: string, fallback = "project"): string {
  const transliterated = input
    .toLowerCase()
    .split("")
    .map((ch) => (ch in CYRILLIC_MAP ? CYRILLIC_MAP[ch] : ch))
    .join("");
  const cleaned = transliterated
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || fallback;
}

function parseJsonObject<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as T;
    }
  } catch {
    // ignore
  }
  return fallback;
}

function parseEnabledChannels(raw: string | null | undefined): ContentType[] {
  if (!raw || !raw.trim()) return ["tg", "reel", "article", "threads"];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const filtered = parsed.filter(
        (x): x is ContentType => typeof x === "string" && VALID_CHANNELS.has(x as ContentType),
      );
      if (filtered.length > 0) return Array.from(new Set(filtered));
    }
  } catch {
    // ignore
  }
  return ["tg", "reel", "article", "threads"];
}

interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  emoji: string;
  color: string;
  description: string;
  audience: string;
  content_tilt: string;
  tone_of_voice: string;
  enabled_channels_json: string;
  channel_roles_json: string;
  cadence_json: string;
  settings_json: string;
  is_archived: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface GoalRow {
  id: string;
  project_id: string;
  title: string;
  metric_label: string;
  target_value: number;
  current_value: number;
  deadline: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

interface CampaignRow {
  id: string;
  project_id: string;
  goal_id: string | null;
  title: string;
  objective: string;
  core_message: string;
  target_cta: string;
  color: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  created_at: string;
  updated_at: string;
}

interface MetricRow {
  item_id: string;
  project_id: string;
  views: number | null;
  reactions: number | null;
  comments: number | null;
  shares: number | null;
  clicks: number | null;
  leads: number | null;
  rating: string | null;
  takeaway: string;
  recorded_at: string;
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    emoji: row.emoji || "🚀",
    color: row.color || "#f59e0b",
    description: row.description || "",
    audience: row.audience || "",
    contentTilt: row.content_tilt || "",
    toneOfVoice: row.tone_of_voice || "",
    enabledChannels: parseEnabledChannels(row.enabled_channels_json),
    channelRoles: parseJsonObject<ProjectChannelRoles>(row.channel_roles_json, {
      reel: "awareness",
      threads: "awareness",
      article: "awareness",
      tg: "trust",
    }),
    cadence: parseJsonObject<ProjectCadence>(row.cadence_json, {
      tg: { days: [1, 3, 5], time: "10:00" },
    }),
    settings: parseJsonObject<ProjectSettings>(row.settings_json, {}),
    isArchived: Boolean(row.is_archived),
    sortOrder: row.sort_order ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToGoal(row: GoalRow): ProjectGoal {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    metricLabel: row.metric_label || "",
    targetValue: Number(row.target_value ?? 0),
    currentValue: Number(row.current_value ?? 0),
    deadline: row.deadline ?? null,
    status: VALID_GOAL_STATUSES.has(row.status as GoalStatus)
      ? (row.status as GoalStatus)
      : "active",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToCampaign(row: CampaignRow): Campaign {
  return {
    id: row.id,
    projectId: row.project_id,
    goalId: row.goal_id ?? null,
    title: row.title,
    objective: row.objective || "",
    coreMessage: row.core_message || "",
    targetCta: row.target_cta || "",
    color: row.color || "#6366f1",
    status: VALID_CAMPAIGN_STATUSES.has(row.status as CampaignStatus)
      ? (row.status as CampaignStatus)
      : "active",
    startDate: row.start_date ?? null,
    endDate: row.end_date ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToMetric(row: MetricRow): ContentMetric {
  return {
    itemId: row.item_id,
    projectId: row.project_id,
    views: row.views ?? null,
    reactions: row.reactions ?? null,
    comments: row.comments ?? null,
    shares: row.shares ?? null,
    clicks: row.clicks ?? null,
    leads: row.leads ?? null,
    rating:
      row.rating && VALID_RATINGS.has(row.rating as ContentMetricRating)
        ? (row.rating as ContentMetricRating)
        : null,
    takeaway: row.takeaway || "",
    recordedAt: row.recorded_at,
  };
}

function addDaysYmd(base: Date, offsetDays: number): string {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function extractProposedCampaignFromText(
  rawText: string,
  enabledChannels: ContentType[],
): ProposedCampaign | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  const allowedSet = new Set<ContentType>(
    enabledChannels.length > 0 ? enabledChannels : ["tg", "reel", "article", "threads"],
  );
  const fallbackChannel: ContentType = enabledChannels[0] ?? "tg";

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.steps)) {
        continue;
      }
      const title =
        typeof parsed.title === "string" && parsed.title.trim()
          ? parsed.title.trim()
          : "Новая цепочка";
      const steps: ProposedCampaignStep[] = [];
      for (let i = 0; i < parsed.steps.length; i++) {
        const s = parsed.steps[i] as Record<string, unknown>;
        if (!s || typeof s !== "object") continue;
        const stepTitle = typeof s.title === "string" ? s.title.trim() : "";
        if (!stepTitle) continue;
        const rawType = typeof s.type === "string" ? s.type.trim() : "";
        const type: ContentType =
          VALID_CHANNELS.has(rawType as ContentType) && allowedSet.has(rawType as ContentType)
            ? (rawType as ContentType)
            : fallbackChannel;
        const rawFunnel = typeof s.funnelStage === "string" ? s.funnelStage.trim() : "";
        const funnelStage: FunnelStage = VALID_FUNNEL.has(rawFunnel as FunnelStage)
          ? (rawFunnel as FunnelStage)
          : i === 0
            ? "awareness"
            : i === parsed.steps.length - 1
              ? "conversion"
              : "trust";
        const rawRole = typeof s.campaignRole === "string" ? s.campaignRole.trim() : "";
        const campaignRole: CampaignRole = VALID_CAMPAIGN_ROLES.has(rawRole as CampaignRole)
          ? (rawRole as CampaignRole)
          : i === 0
            ? "hub"
            : "spoke";

        steps.push({
          order: typeof s.order === "number" && Number.isFinite(s.order) ? s.order : i + 1,
          title: stepTitle,
          type,
          funnelStage,
          campaignRole,
          topicId: typeof s.topicId === "string" ? s.topicId.trim() : undefined,
          dayOffset:
            typeof s.dayOffset === "number" && Number.isFinite(s.dayOffset)
              ? Math.max(0, Math.round(s.dayOffset))
              : i * 2,
          date: typeof s.date === "string" && s.date.trim() ? s.date.trim() : null,
          platform:
            type === "article" && (s.platform === "habr" || s.platform === "vc")
              ? (s.platform as ArticlePlatform)
              : type === "article"
                ? "vc"
                : null,
          role:
            type === "tg" && (s.role === "for_you" || s.role === "diary")
              ? (s.role as TgPostRole)
              : type === "tg"
                ? funnelStage === "awareness"
                  ? "for_you"
                  : "diary"
                : null,
          format:
            type === "reel" &&
            typeof s.format === "string" &&
            ["story", "contrast", "kitchen", "skit", "replica"].includes(s.format)
              ? (s.format as ReelFormat)
              : type === "reel"
                ? "story"
                : null,
          threadsGoal:
            type === "threads" &&
            typeof s.threadsGoal === "string" &&
            ["reach", "trust", "convert"].includes(s.threadsGoal)
              ? (s.threadsGoal as ThreadsGoal)
              : type === "threads"
                ? funnelStage === "conversion"
                  ? "convert"
                  : funnelStage === "trust"
                    ? "trust"
                    : "reach"
                : null,
          threadsFormat:
            type === "threads" &&
            typeof s.threadsFormat === "string" &&
            ["single", "chain", "take", "question", "build_in_public", "long_note"].includes(
              s.threadsFormat,
            )
              ? (s.threadsFormat as ThreadsFormat)
              : type === "threads"
                ? funnelStage === "trust"
                  ? "build_in_public"
                  : "single"
                : null,
          summary: typeof s.summary === "string" ? s.summary.trim() : "",
          hookOrDraft:
            typeof s.hookOrDraft === "string"
              ? s.hookOrDraft.trim()
              : typeof s.draftOrHook === "string"
                ? s.draftOrHook.trim()
                : "",
          cta: typeof s.cta === "string" ? s.cta.trim() : "",
        });
      }

      if (steps.length > 0) {
        return {
          title,
          objective: typeof parsed.objective === "string" ? parsed.objective.trim() : "",
          coreMessage: typeof parsed.coreMessage === "string" ? parsed.coreMessage.trim() : "",
          targetCta: typeof parsed.targetCta === "string" ? parsed.targetCta.trim() : "",
          color: typeof parsed.color === "string" && parsed.color.trim() ? parsed.color.trim() : "#6366f1",
          goalId: typeof parsed.goalId === "string" ? parsed.goalId.trim() : null,
          steps,
        };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export class ProjectService {
  constructor(
    private readonly studioDb: StudioDb,
    private readonly planService: PlanService,
    private readonly memoryService?: MemoryService,
    private readonly agentRegistry?: AgentRegistryLike,
  ) {}

  // ==================== PROJECTS ====================

  listProjects(includeArchived = false): Project[] {
    const sql = includeArchived
      ? "SELECT * FROM projects ORDER BY sort_order ASC, created_at ASC"
      : "SELECT * FROM projects WHERE is_archived = 0 ORDER BY sort_order ASC, created_at ASC";
    const rows = this.studioDb.db.prepare(sql).all() as unknown as ProjectRow[];
    return rows.map(rowToProject);
  }

  getProject(id: string): Project | null {
    const row = this.studioDb.db
      .prepare("SELECT * FROM projects WHERE id = ?")
      .get(id) as ProjectRow | undefined;
    return row ? rowToProject(row) : null;
  }

  createProject(input: CreateProjectInput): Project {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) throw httpError(400, "Название проекта обязательно");

    const baseSlug = slugify(input.slug?.trim() || name, "project");
    let slug = baseSlug;
    while (this.studioDb.db.prepare("SELECT 1 FROM projects WHERE slug = ?").get(slug)) {
      slug = `${baseSlug}-${crypto.randomBytes(2).toString("hex")}`;
    }

    const id = input.id?.trim() || `proj-${slug}`;
    if (this.studioDb.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(id)) {
      throw httpError(409, `Проект с id "${id}" уже существует`);
    }

    const enabledChannels: ContentType[] =
      Array.isArray(input.enabledChannels) && input.enabledChannels.length > 0
        ? Array.from(
            new Set(input.enabledChannels.filter((c): c is ContentType => VALID_CHANNELS.has(c))),
          )
        : ["tg", "reel", "article"];
    if (enabledChannels.length === 0) {
      throw httpError(400, "Выберите хотя бы один канал для проекта");
    }

    const channelRoles: ProjectChannelRoles = input.channelRoles ?? {
      reel: "awareness",
      article: "awareness",
      tg: "trust",
    };
    const cadence: ProjectCadence = input.cadence ?? {
      tg: { days: [1, 3, 5], time: "10:00" },
    };
    const settings: ProjectSettings = input.settings ?? {};

    const maxOrderRow = this.studioDb.db
      .prepare("SELECT COALESCE(MAX(sort_order), -1) AS m FROM projects")
      .get() as { m: number };
    const sortOrder = (maxOrderRow?.m ?? -1) + 1;
    const now = new Date().toISOString();

    this.studioDb.db
      .prepare(
        `INSERT INTO projects (
          id, slug, name, emoji, color, description, audience, content_tilt, tone_of_voice,
          enabled_channels_json, channel_roles_json, cadence_json, settings_json,
          is_archived, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .run(
        id,
        slug,
        name,
        input.emoji?.trim() || "🚀",
        input.color?.trim() || "#6366f1",
        (input.description ?? "").trim(),
        (input.audience ?? "").trim(),
        (input.contentTilt ?? "").trim(),
        (input.toneOfVoice ?? "").trim(),
        JSON.stringify(enabledChannels),
        JSON.stringify(channelRoles),
        JSON.stringify(cadence),
        JSON.stringify(settings),
        sortOrder,
        now,
        now,
      );

    // Seed starter Content Pillars (topics) so the project is immediately usable
    const pillars =
      Array.isArray(input.starterPillars) && input.starterPillars.length > 0
        ? input.starterPillars
        : [
            { title: "Экспертиза и разборы", emoji: "🧠", description: "Практический опыт и польза", targetShare: 40 },
            { title: "Продукт и кейсы", emoji: "🚀", description: "Закулисье, фичи и результаты", targetShare: 30 },
            { title: "Охват и истории", emoji: "🔥", description: "Жиза, контрасты и мнения", targetShare: 30 },
          ];
    for (const p of pillars) {
      if (!p.title?.trim()) continue;
      this.planService.createTopic({
        projectId: id,
        title: p.title.trim(),
        emoji: p.emoji?.trim() || "📁",
        description: p.description?.trim() || "",
        targetShare: typeof p.targetShare === "number" ? p.targetShare : null,
      });
    }

    return this.getProject(id)!;
  }

  updateProject(id: string, input: UpdateProjectInput): Project {
    const existing = this.getProject(id);
    if (!existing) throw httpError(404, `Проект не найден: ${id}`);

    const sets: string[] = [];
    const params: Array<string | number> = [];

    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) throw httpError(400, "Название проекта не может быть пустым");
      sets.push("name = ?");
      params.push(name);
    }
    if (input.emoji !== undefined) {
      sets.push("emoji = ?");
      params.push(input.emoji.trim() || "🚀");
    }
    if (input.color !== undefined) {
      sets.push("color = ?");
      params.push(input.color.trim() || "#6366f1");
    }
    if (input.description !== undefined) {
      sets.push("description = ?");
      params.push(input.description.trim());
    }
    if (input.audience !== undefined) {
      sets.push("audience = ?");
      params.push(input.audience.trim());
    }
    if (input.contentTilt !== undefined) {
      sets.push("content_tilt = ?");
      params.push(input.contentTilt.trim());
    }
    if (input.toneOfVoice !== undefined) {
      sets.push("tone_of_voice = ?");
      params.push(input.toneOfVoice.trim());
    }
    if (input.enabledChannels !== undefined) {
      const valid = Array.from(
        new Set(input.enabledChannels.filter((c): c is ContentType => VALID_CHANNELS.has(c))),
      );
      if (valid.length === 0) {
        throw httpError(400, "В проекте должен остаться хотя бы один канал");
      }
      sets.push("enabled_channels_json = ?");
      params.push(JSON.stringify(valid));
    }
    if (input.channelRoles !== undefined) {
      sets.push("channel_roles_json = ?");
      params.push(JSON.stringify(input.channelRoles));
    }
    if (input.cadence !== undefined) {
      sets.push("cadence_json = ?");
      params.push(JSON.stringify(input.cadence));
    }
    if (input.settings !== undefined) {
      sets.push("settings_json = ?");
      params.push(JSON.stringify({ ...existing.settings, ...input.settings }));
    }
    if (input.isArchived !== undefined) {
      sets.push("is_archived = ?");
      params.push(input.isArchived ? 1 : 0);
    }
    if (typeof input.sortOrder === "number" && Number.isFinite(input.sortOrder)) {
      sets.push("sort_order = ?");
      params.push(Math.floor(input.sortOrder));
    }

    if (sets.length > 0) {
      sets.push("updated_at = ?");
      params.push(new Date().toISOString());
      params.push(id);
      this.studioDb.db
        .prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`)
        .run(...params);
    }

    return this.getProject(id)!;
  }

  deleteProject(id: string): void {
    const active = this.listProjects(false);
    if (active.length <= 1 && active.some((p) => p.id === id)) {
      throw httpError(400, "Нельзя удалить последний активный проект");
    }
    const existing = this.getProject(id);
    if (!existing) throw httpError(404, `Проект не найден: ${id}`);

    this.studioDb.db.exec("BEGIN");
    try {
      this.studioDb.db.prepare("DELETE FROM content_metrics WHERE project_id = ?").run(id);
      this.studioDb.db.prepare("DELETE FROM campaigns WHERE project_id = ?").run(id);
      this.studioDb.db.prepare("DELETE FROM project_goals WHERE project_id = ?").run(id);
      this.studioDb.db.prepare("DELETE FROM content_items WHERE project_id = ?").run(id);
      this.studioDb.db.prepare("DELETE FROM topics WHERE project_id = ?").run(id);
      this.studioDb.db.prepare("DELETE FROM inbox_entries WHERE project_id = ?").run(id);
      this.studioDb.db
        .prepare("DELETE FROM author_memory WHERE project_id = ? AND is_global = 0")
        .run(id);
      this.studioDb.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
      this.studioDb.db.exec("COMMIT");
    } catch (err) {
      this.studioDb.db.exec("ROLLBACK");
      throw err;
    }
  }

  // ==================== GOALS ====================

  listGoals(projectId: string): ProjectGoal[] {
    const rows = this.studioDb.db
      .prepare(
        `SELECT * FROM project_goals
         WHERE project_id = ?
         ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END ASC, created_at DESC`,
      )
      .all(projectId) as unknown as GoalRow[];
    return rows.map(rowToGoal);
  }

  createGoal(projectId: string, input: CreateProjectGoalInput): ProjectGoal {
    if (!this.getProject(projectId)) throw httpError(404, `Проект не найден: ${projectId}`);
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title) throw httpError(400, "Название цели обязательно");

    const id = `goal-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const status: GoalStatus =
      input.status && VALID_GOAL_STATUSES.has(input.status) ? input.status : "active";

    this.studioDb.db
      .prepare(
        `INSERT INTO project_goals (
          id, project_id, title, metric_label, target_value, current_value, deadline, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        title,
        (input.metricLabel ?? "").trim(),
        Number.isFinite(Number(input.targetValue)) ? Number(input.targetValue) : 0,
        Number.isFinite(Number(input.currentValue)) ? Number(input.currentValue) : 0,
        input.deadline?.trim() || null,
        status,
        now,
        now,
      );

    const row = this.studioDb.db
      .prepare("SELECT * FROM project_goals WHERE id = ?")
      .get(id) as unknown as GoalRow;
    return rowToGoal(row);
  }

  updateGoal(projectId: string, goalId: string, input: UpdateProjectGoalInput): ProjectGoal {
    const existing = this.studioDb.db
      .prepare("SELECT * FROM project_goals WHERE id = ? AND project_id = ?")
      .get(goalId, projectId) as GoalRow | undefined;
    if (!existing) throw httpError(404, "Цель не найдена");

    const sets: string[] = [];
    const params: Array<string | number | null> = [];

    if (input.title !== undefined) {
      const t = input.title.trim();
      if (!t) throw httpError(400, "Название цели не может быть пустым");
      sets.push("title = ?");
      params.push(t);
    }
    if (input.metricLabel !== undefined) {
      sets.push("metric_label = ?");
      params.push(input.metricLabel.trim());
    }
    if (input.targetValue !== undefined && Number.isFinite(Number(input.targetValue))) {
      sets.push("target_value = ?");
      params.push(Number(input.targetValue));
    }
    if (input.currentValue !== undefined && Number.isFinite(Number(input.currentValue))) {
      sets.push("current_value = ?");
      params.push(Number(input.currentValue));
    }
    if (input.deadline !== undefined) {
      sets.push("deadline = ?");
      params.push(input.deadline?.trim() || null);
    }
    if (input.status !== undefined && VALID_GOAL_STATUSES.has(input.status)) {
      sets.push("status = ?");
      params.push(input.status);
    }

    if (sets.length > 0) {
      sets.push("updated_at = ?");
      params.push(new Date().toISOString());
      params.push(goalId, projectId);
      this.studioDb.db
        .prepare(`UPDATE project_goals SET ${sets.join(", ")} WHERE id = ? AND project_id = ?`)
        .run(...params);
    }

    const row = this.studioDb.db
      .prepare("SELECT * FROM project_goals WHERE id = ?")
      .get(goalId) as unknown as GoalRow;
    return rowToGoal(row);
  }

  deleteGoal(projectId: string, goalId: string): void {
    const res = this.studioDb.db
      .prepare("DELETE FROM project_goals WHERE id = ? AND project_id = ?")
      .run(goalId, projectId);
    if (Number(res.changes) === 0) throw httpError(404, "Цель не найдена");
    this.studioDb.db
      .prepare("UPDATE campaigns SET goal_id = NULL WHERE goal_id = ?")
      .run(goalId);
  }

  // ==================== CAMPAIGNS / CONTENT CHAINS ====================

  listCampaigns(projectId: string): Campaign[] {
    const rows = this.studioDb.db
      .prepare(
        `SELECT * FROM campaigns
         WHERE project_id = ?
         ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END ASC, updated_at DESC`,
      )
      .all(projectId) as unknown as CampaignRow[];
    return rows.map(rowToCampaign);
  }

  getCampaign(campaignId: string): Campaign | null {
    const row = this.studioDb.db
      .prepare("SELECT * FROM campaigns WHERE id = ?")
      .get(campaignId) as CampaignRow | undefined;
    return row ? rowToCampaign(row) : null;
  }

  createCampaign(projectId: string, input: CreateCampaignInput): Campaign {
    if (!this.getProject(projectId)) throw httpError(404, `Проект не найден: ${projectId}`);
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title) throw httpError(400, "Название цепочки обязательно");

    const id = `camp-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const status: CampaignStatus =
      input.status && VALID_CAMPAIGN_STATUSES.has(input.status) ? input.status : "active";

    this.studioDb.db
      .prepare(
        `INSERT INTO campaigns (
          id, project_id, goal_id, title, objective, core_message, target_cta, color, status,
          start_date, end_date, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        input.goalId?.trim() || null,
        title,
        (input.objective ?? "").trim(),
        (input.coreMessage ?? "").trim(),
        (input.targetCta ?? "").trim(),
        input.color?.trim() || "#6366f1",
        status,
        input.startDate?.trim() || null,
        input.endDate?.trim() || null,
        now,
        now,
      );

    return this.getCampaign(id)!;
  }

  updateCampaign(projectId: string, campaignId: string, input: UpdateCampaignInput): Campaign {
    const existing = this.studioDb.db
      .prepare("SELECT * FROM campaigns WHERE id = ? AND project_id = ?")
      .get(campaignId, projectId) as CampaignRow | undefined;
    if (!existing) throw httpError(404, "Цепочка не найдена");

    const sets: string[] = [];
    const params: Array<string | null> = [];

    if (input.title !== undefined) {
      const t = input.title.trim();
      if (!t) throw httpError(400, "Название цепочки не может быть пустым");
      sets.push("title = ?");
      params.push(t);
    }
    if (input.goalId !== undefined) {
      sets.push("goal_id = ?");
      params.push(input.goalId?.trim() || null);
    }
    if (input.objective !== undefined) {
      sets.push("objective = ?");
      params.push(input.objective.trim());
    }
    if (input.coreMessage !== undefined) {
      sets.push("core_message = ?");
      params.push(input.coreMessage.trim());
    }
    if (input.targetCta !== undefined) {
      sets.push("target_cta = ?");
      params.push(input.targetCta.trim());
    }
    if (input.color !== undefined) {
      sets.push("color = ?");
      params.push(input.color.trim() || "#6366f1");
    }
    if (input.status !== undefined && VALID_CAMPAIGN_STATUSES.has(input.status)) {
      sets.push("status = ?");
      params.push(input.status);
    }
    if (input.startDate !== undefined) {
      sets.push("start_date = ?");
      params.push(input.startDate?.trim() || null);
    }
    if (input.endDate !== undefined) {
      sets.push("end_date = ?");
      params.push(input.endDate?.trim() || null);
    }

    if (sets.length > 0) {
      sets.push("updated_at = ?");
      params.push(new Date().toISOString());
      params.push(campaignId, projectId);
      this.studioDb.db
        .prepare(`UPDATE campaigns SET ${sets.join(", ")} WHERE id = ? AND project_id = ?`)
        .run(...params);
    }

    return this.getCampaign(campaignId)!;
  }

  deleteCampaign(projectId: string, campaignId: string): void {
    const res = this.studioDb.db
      .prepare("DELETE FROM campaigns WHERE id = ? AND project_id = ?")
      .run(campaignId, projectId);
    if (Number(res.changes) === 0) throw httpError(404, "Цепочка не найдена");
    this.studioDb.db
      .prepare(
        "UPDATE content_items SET campaign_id = NULL, campaign_order = NULL, campaign_role = NULL WHERE campaign_id = ?",
      )
      .run(campaignId);
  }

  applyProposedCampaign(
    projectId: string,
    proposal: ProposedCampaign,
  ): { campaign: Campaign; items: ContentItem[] } {
    const project = this.getProject(projectId);
    if (!project) throw httpError(404, `Проект не найден: ${projectId}`);
    if (!proposal || !Array.isArray(proposal.steps) || proposal.steps.length === 0) {
      throw httpError(400, "В цепочке должен быть хотя бы один шаг");
    }

    const plan = this.planService.listPlan(projectId);
    let fallbackTopicId = plan.topics[0]?.id;
    if (!fallbackTopicId) {
      const createdTopic = this.planService.createTopic({
        projectId,
        title: "Основная тема",
        emoji: "📌",
      });
      fallbackTopicId = createdTopic.id;
    }
    const validTopicIds = new Set(plan.topics.map((t) => t.id));

    const startBase = new Date();
    startBase.setDate(startBase.getDate() + 1);
    const maxOffset = Math.max(...proposal.steps.map((s, idx) => s.dayOffset ?? idx * 2), 0);

    const campaign = this.createCampaign(projectId, {
      title: proposal.title.trim() || "Новая цепочка",
      objective: proposal.objective ?? "",
      coreMessage: proposal.coreMessage ?? "",
      targetCta: proposal.targetCta ?? "",
      color: proposal.color || "#6366f1",
      goalId: proposal.goalId ?? null,
      status: "active",
      startDate: addDaysYmd(startBase, 0),
      endDate: addDaysYmd(startBase, maxOffset),
    });

    const createdItems: ContentItem[] = [];
    const sortedSteps = [...proposal.steps].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    for (let idx = 0; idx < sortedSteps.length; idx++) {
      const step = sortedSteps[idx];
      const type: ContentType = VALID_CHANNELS.has(step.type)
        ? step.type
        : project.enabledChannels[0] ?? "tg";
      const topicId =
        step.topicId && validTopicIds.has(step.topicId) ? step.topicId : fallbackTopicId;
      const funnelStage: FunnelStage = VALID_FUNNEL.has(step.funnelStage)
        ? step.funnelStage
        : "awareness";
      const campaignRole: CampaignRole = VALID_CAMPAIGN_ROLES.has(step.campaignRole)
        ? step.campaignRole
        : idx === 0
          ? "hub"
          : "spoke";

      const dateStr =
        step.date?.trim() ||
        addDaysYmd(startBase, typeof step.dayOffset === "number" ? step.dayOffset : idx * 2);

      const tgRole: TgPostRole | null =
        type === "tg"
          ? step.role ?? (funnelStage === "awareness" ? "for_you" : "diary")
          : null;
      const reelGoal: ReelGoal | null =
        type === "reel"
          ? funnelStage === "conversion"
            ? "convert"
            : funnelStage === "trust"
              ? "trust"
              : "reach"
          : null;
      const articleGoal: ArticleGoal | null =
        type === "article"
          ? funnelStage === "conversion"
            ? "native_promo"
            : funnelStage === "trust"
              ? "case"
              : "useful"
          : null;
      const threadsGoal: ThreadsGoal | null =
        type === "threads"
          ? step.threadsGoal ??
            (funnelStage === "conversion"
              ? "convert"
              : funnelStage === "trust"
                ? "trust"
                : "reach")
          : null;
      const threadsFormat: ThreadsFormat | null =
        type === "threads"
          ? step.threadsFormat ??
            (funnelStage === "trust" ? "build_in_public" : "single")
          : null;

      const notesParts = [
        step.summary,
        step.hookOrDraft ? `Заход / тезисы:\n${step.hookOrDraft}` : "",
        step.cta ? `CTA шага: ${step.cta}` : "",
      ].filter(Boolean);

      const item = this.planService.createItem({
        projectId,
        topicId,
        campaignId: campaign.id,
        campaignOrder: idx + 1,
        campaignRole,
        funnelStage,
        type,
        title: step.title.trim() || `Шаг ${idx + 1}`,
        status: "idea",
        role: tgRole,
        reelGoal,
        format: type === "reel" ? step.format ?? "story" : null,
        platform: type === "article" ? step.platform ?? "vc" : null,
        articleGoal,
        threadsGoal,
        threadsFormat,
        date: type === "tg" && !dateStr.includes(" ") ? `${dateStr} 10:00` : dateStr,
        notes: notesParts.join("\n\n"),
        body: "",
      });
      createdItems.push(item);
    }

    return { campaign, items: createdItems };
  }

  // ==================== METRICS ====================

  listMetrics(projectId: string): ContentMetric[] {
    const rows = this.studioDb.db
      .prepare(
        `SELECT * FROM content_metrics
         WHERE project_id = ?
         ORDER BY recorded_at DESC`,
      )
      .all(projectId) as unknown as MetricRow[];
    return rows.map(rowToMetric);
  }

  upsertMetric(
    projectId: string,
    itemId: string,
    input: UpsertContentMetricInput,
  ): ContentMetric {
    const item = this.planService.getItem(itemId);
    if (!item) throw httpError(404, `Материал не найден: ${itemId}`);

    const cleanInt = (v: unknown): number | null => {
      if (v === null || v === undefined || v === "") return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
    };

    const rating: ContentMetricRating | null =
      input.rating && VALID_RATINGS.has(input.rating) ? input.rating : null;
    const now = new Date().toISOString();

    this.studioDb.db
      .prepare(
        `INSERT INTO content_metrics (
          item_id, project_id, views, reactions, comments, shares, clicks, leads, rating, takeaway, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(item_id) DO UPDATE SET
          project_id = excluded.project_id,
          views = excluded.views,
          reactions = excluded.reactions,
          comments = excluded.comments,
          shares = excluded.shares,
          clicks = excluded.clicks,
          leads = excluded.leads,
          rating = excluded.rating,
          takeaway = excluded.takeaway,
          recorded_at = excluded.recorded_at`,
      )
      .run(
        itemId,
        item.projectId || projectId,
        cleanInt(input.views),
        cleanInt(input.reactions),
        cleanInt(input.comments),
        cleanInt(input.shares),
        cleanInt(input.clicks),
        cleanInt(input.leads),
        rating,
        (input.takeaway ?? "").trim(),
        now,
      );

    const row = this.studioDb.db
      .prepare("SELECT * FROM content_metrics WHERE item_id = ?")
      .get(itemId) as unknown as MetricRow;
    return rowToMetric(row);
  }

  // ==================== STRATEGY SUMMARY & DIAGNOSTICS ====================

  getStrategySummary(projectId: string): StrategySummary {
    const project = this.getProject(projectId) ?? this.getProject(DEFAULT_PROJECT_ID);
    const pid = project?.id ?? projectId;
    const plan = this.planService.listPlan(pid);
    const campaigns = this.listCampaigns(pid);
    const metrics = this.listMetrics(pid);

    const activeItems = plan.items.filter((i) => i.status !== "published");
    const publishedItems = plan.items.filter((i) => i.status === "published");

    const funnelCounts: Record<FunnelStage, number> = {
      awareness: 0,
      trust: 0,
      conversion: 0,
    };
    const channelCounts: Record<ContentType, number> = {
      tg: 0,
      reel: 0,
      article: 0,
      threads: 0,
    };

    for (const item of activeItems) {
      funnelCounts[inferFunnelStage(item)]++;
      channelCounts[item.type]++;
    }

    const pillarStats = plan.topics.map((t) => ({
      topicId: t.id,
      title: t.title,
      emoji: t.emoji,
      targetShare: t.targetShare ?? null,
      activeCount: activeItems.filter((i) => i.topicId === t.id).length,
      publishedCount: publishedItems.filter((i) => i.topicId === t.id).length,
    }));

    const activeCampaignsCount = campaigns.filter(
      (c) => c.status === "active" || c.status === "draft",
    ).length;
    const orphanActiveItemsCount = activeItems.filter((i) => !i.campaignId).length;

    const metricsTotals = {
      trackedItems: metrics.length,
      views: metrics.reduce((acc, m) => acc + (m.views ?? 0), 0),
      reactions: metrics.reduce((acc, m) => acc + (m.reactions ?? 0), 0),
      clicks: metrics.reduce((acc, m) => acc + (m.clicks ?? 0), 0),
      leads: metrics.reduce((acc, m) => acc + (m.leads ?? 0), 0),
      hits: metrics.filter((m) => m.rating === "hit").length,
    };

    // Methodology-driven diagnostics (Pulizzi + Welsh + Simmonds)
    const hints: string[] = [];
    if (project && !project.contentTilt.trim()) {
      hints.push("Заполните уникальный угол (Content Tilt) в паспорте проекта, чтобы ИИ держал фокус.");
    }
    const totalActive = activeItems.length;
    if (totalActive >= 3) {
      if (funnelCounts.awareness === 0) {
        hints.push("Нет материалов на Охват (ToFu): добавьте верхнеуровневый Reels или статью, чтобы привлекать новую аудиторию.");
      }
      if (funnelCounts.conversion === 0) {
        hints.push("Нет шагов на Конверсию (BoFu): добавьте мягкий оффер, кейс или переход на продукт/канал.");
      } else if (funnelCounts.conversion / totalActive > 0.45) {
        hints.push("Перекос в Конверсию (>45% плана): разбавьте охватом и экспертным разбором, чтобы не выжигать аудиторию.");
      }
    }
    if (activeCampaignsCount === 0 && totalActive > 0) {
      hints.push("Материалы пока идут разрозненно: соберите первую цепочку из 3-5 шагов под конкретную цель.");
    } else if (orphanActiveItemsCount >= 4) {
      hints.push(`${orphanActiveItemsCount} карточек в работе вне цепочек — проверьте, работают ли они на цели проекта.`);
    }
    if (publishedItems.length >= 2 && metrics.length === 0) {
      hints.push("Отметьте результаты хотя бы у 2-3 вышедших материалов во вкладке «Метрики», чтобы ИИ-стратег видел, что реально заходит.");
    }

    return {
      projectId: pid,
      funnelCounts,
      channelCounts,
      pillarStats,
      activeCampaignsCount,
      orphanActiveItemsCount,
      publishedCount: publishedItems.length,
      metricsTotals,
      hints: hints.slice(0, 4),
    };
  }

  // ==================== PROMPT CONTEXT BUILDERS ====================

  formatProjectContextForPrompt(projectId: string): string {
    const project = this.getProject(projectId);
    if (!project) return "";

    const goals = this.listGoals(project.id).filter((g) => g.status === "active");
    const plan = this.planService.listPlan(project.id);
    const campaigns = this.listCampaigns(project.id).filter(
      (c) => c.status === "active" || c.status === "draft",
    );

    const lines: string[] = [
      `## Паспорт активного проекта: ${project.emoji} ${project.name}`,
    ];
    if (project.description) lines.push(`- Описание: ${project.description}`);
    if (project.audience) lines.push(`- Целевая аудитория: ${project.audience}`);
    if (project.contentTilt) lines.push(`- Уникальный угол (Content Tilt): ${project.contentTilt}`);
    if (project.toneOfVoice) lines.push(`- Тон голоса: ${project.toneOfVoice}`);
    if (project.settings.styleNotes) lines.push(`- Правила стиля проекта: ${project.settings.styleNotes}`);

    const channelsLine = project.enabledChannels
      .map((ch) => {
        const role = project.channelRoles[ch];
        return `${CHANNEL_LABELS[ch]}${role ? ` (${FUNNEL_STAGE_LABELS[role]})` : ""}`;
      })
      .join(", ");
    lines.push(`- Включённые каналы и их роли в воронке: ${channelsLine}`);

    if (goals.length > 0) {
      lines.push(
        "- Активные цели проекта:\n" +
          goals
            .map(
              (g) =>
                `  * ${g.title}: ${g.currentValue}/${g.targetValue} ${g.metricLabel}${g.deadline ? ` (до ${g.deadline})` : ""}`,
            )
            .join("\n"),
      );
    }

    if (plan.topics.length > 0) {
      lines.push(
        "- Контент-столпы (topicId):\n" +
          plan.topics
            .map(
              (t) =>
                `  * "${t.id}" — ${t.emoji} ${t.title}${t.description ? ` (${t.description})` : ""}${t.targetShare ? ` [цель ${t.targetShare}%]` : ""}`,
            )
            .join("\n"),
      );
    }

    if (campaigns.length > 0) {
      lines.push(
        "- Активные цепочки/кампании:\n" +
          campaigns
            .map(
              (c) =>
                `  * «${c.title}» — цель: ${c.objective || "не указана"}; CTA: ${c.targetCta || "—"}`,
            )
            .join("\n"),
      );
    }

    return lines.join("\n");
  }

  formatCampaignContextForItem(item: ContentItem): string {
    if (!item.campaignId) return "";
    const campaign = this.getCampaign(item.campaignId);
    if (!campaign) return "";

    const plan = this.planService.listPlan(item.projectId);
    const steps = plan.items
      .filter((i) => i.campaignId === campaign.id)
      .sort((a, b) => (a.campaignOrder ?? 999) - (b.campaignOrder ?? 999));

    const lines = [
      `## Контекст цепочки (кампании): «${campaign.title}»`,
      campaign.objective ? `- Цель цепочки: ${campaign.objective}` : "",
      campaign.coreMessage ? `- Главный тезис (Hub): ${campaign.coreMessage}` : "",
      campaign.targetCta ? `- Финальный CTA цепочки: ${campaign.targetCta}` : "",
      "- Шаги цепочки по порядку:",
      ...steps.map((s, idx) => {
        const marker = s.id === item.id ? "← ТЕКУЩИЙ ШАГ" : "";
        const roleTag = s.campaignRole ? `/${CAMPAIGN_ROLE_LABELS[s.campaignRole]}` : "";
        return `  ${s.campaignOrder ?? idx + 1}. [${CHANNEL_LABELS[s.type]} · ${FUNNEL_STAGE_LABELS[inferFunnelStage(s)]}${roleTag} · ${s.status}] ${s.title} ${marker}`.trim();
      }),
      "ВАЖНО: держи логическую связку с предыдущими и следующими шагами этой цепочки. Не повторяй дословно прошлый шаг, а развивай сюжетную дугу к целевому CTA.",
    ].filter(Boolean);

    return lines.join("\n");
  }

  // ==================== AI STRATEGIST ====================

  buildStrategistSystemContext(projectId: string): string {
    const project = this.getProject(projectId);
    if (!project) return "";
    const passport = this.formatProjectContextForPrompt(project.id);
    const summary = this.getStrategySummary(project.id);
    const memory = this.memoryService?.formatForPrompt(project.id) ?? "";
    const plan = this.planService.listPlan(project.id);
    const metrics = this.listMetrics(project.id);
    const metricsByItem = new Map(metrics.map((m) => [m.itemId, m]));

    const recentBacklog = plan.items
      .filter((i) => i.status !== "published")
      .slice(0, 25)
      .map(
        (i) =>
          `- [${CHANNEL_LABELS[i.type]} | ${FUNNEL_STAGE_LABELS[inferFunnelStage(i)]} | ${i.status}] ${i.title}`,
      )
      .join("\n");

    const recentPublishedWithMetrics = plan.items
      .filter((i) => i.status === "published")
      .slice(0, 15)
      .map((i) => {
        const m = metricsByItem.get(i.id);
        const mStr = m
          ? `просмотры=${m.views ?? "?"}, реакции=${m.reactions ?? "?"}, лиды=${m.leads ?? "?"}, оценка=${m.rating ?? "?"}${m.takeaway ? `, вывод: ${m.takeaway}` : ""}`
          : "метрики не заполнены";
        return `- [${CHANNEL_LABELS[i.type]} | ${FUNNEL_STAGE_LABELS[inferFunnelStage(i)]}] ${i.title} (${mStr})`;
      })
      .join("\n");

    return [
      "Ты — опытный контент-стратег и главред медиа (Head of Content), объединяющий методологии ТОП-3 практиков:",
      "1. Джо Пулицци (Content Inc.): аудитория и уникальный угол (Content Tilt) первичны; каналы разделены на Охват (арендованные алгоритмы), Доверие (своя база) и Конверсию (продукт).",
      "2. Джастин Уэлш (Content OS, Hub & Spoke, Content Matrix): из 1 глубокого ядра (Hub) собирается 3-5 спиц (Spokes) под разные углы без выгорания.",
      "3. Росс Симмондс (Create Once, Distribute Forever): вместо разрозненных постов строятся кампании с сюжетной дугой (Боль -> Разбор -> Доказательство/Кейс -> Оффер/CTA) и замером результатов.",
      "",
      "Стиль общения: конкретный, живой, без инфобиз-воды, без длинных тире и нейроштампов. Используй ТОЛЬКО включённые каналы проекта.",
      "",
      passport,
      memory,
      `## Текущий баланс воронки в работе: Охват=${summary.funnelCounts.awareness}, Доверие=${summary.funnelCounts.trust}, Конверсия=${summary.funnelCounts.conversion} (вне цепочек: ${summary.orphanActiveItemsCount})`,
      recentBacklog ? `## Текущий бэклог (не дублируй)\n${recentBacklog}` : "",
      recentPublishedWithMetrics ? `## Вышедшие материалы и метрики\n${recentPublishedWithMetrics}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  async proposeCampaignWithAi(
    projectId: string,
    brief: string,
    opts?: { goalId?: string | null; stepsCount?: number },
  ): Promise<{ proposal: ProposedCampaign; rawResponse: string }> {
    if (!this.agentRegistry) {
      throw httpError(500, "ИИ-движок не инициализирован");
    }
    const project = this.getProject(projectId);
    if (!project) throw httpError(404, `Проект не найден: ${projectId}`);

    const count = Math.min(8, Math.max(3, opts?.stepsCount ?? 5));
    const systemCtx = this.buildStrategistSystemContext(projectId);
    const enabledList = project.enabledChannels.join('" | "');

    const prompt = [
      "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы — весь контекст уже передан ниже. Верни ТОЛЬКО валидный JSON-объект (без пояснений до и после).",
      systemCtx,
      `## Запрос автора на сборку цепочки контента\n${brief.trim() || "Собери сбалансированную цепочку контента на ближайшие 10-14 дней под цели проекта."}`,
      `Спроектируй связную цепочку из ${count} шагов по модели Hub & Spoke (1-2 Ядра + спицы) и сюжетной дуге Охват -> Доверие -> Конверсия.`,
      `Используй ТОЛЬКО каналы проекта: "${enabledList}".`,
      "Формат ответа (строго JSON):",
      `{`,
      `  "title": "Короткое название цепочки (3-6 слов)",`,
      `  "objective": "Измеримая цель этой цепочки в 1 предложении",`,
      `  "coreMessage": "Главный тезис (единая мысль всей цепочки)",`,
      `  "targetCta": "Целевое действие в конце цепочки",`,
      `  "color": "#6366f1",`,
      `  "steps": [`,
      `    {`,
      `      "order": 1,`,
      `      "title": "Живой заголовок материала",`,
      `      "type": "${enabledList}",`,
      `      "funnelStage": "awareness" | "trust" | "conversion",`,
      `      "campaignRole": "hub" | "spoke",`,
      `      "topicId": "один из topicId столпов проекта",`,
      `      "dayOffset": 0,`,
      `      "platform": "habr" | "vc" | null,`,
      `      "role": "for_you" | "diary" | null,`,
      `      "format": "story" | "contrast" | "kitchen" | "skit" | "replica" | null,`,
      `      "threadsGoal": "reach" | "trust" | "convert" | null,`,
      `      "threadsFormat": "single" | "chain" | "take" | "question" | "build_in_public" | "long_note" | null,`,
      `      "summary": "Зачем этот шаг в цепочке и какой угол подачи (1-2 предложения)",`,
      `      "hookOrDraft": "Сильный заход / ключевые тезисы",`,
      `      "cta": "Мягкий мостик к следующему шагу или целевому действию"`,
      `    }`,
      `  ]`,
      `}`,
    ].join("\n\n");

    const res = await this.agentRegistry.runText("strategy", prompt);
    if (!res.text.trim()) {
      throw httpError(502, "ИИ вернул пустой ответ. Проверьте подключение ИИ-движка.");
    }

    const proposal = extractProposedCampaignFromText(res.text, project.enabledChannels);
    if (!proposal) {
      throw httpError(502, "Не удалось разобрать цепочку из ответа ИИ. Попробуйте уточнить задачу.");
    }
    if (opts?.goalId) {
      proposal.goalId = opts.goalId;
    }

    return { proposal, rawResponse: res.text };
  }

  async reviewMetricsWithAi(projectId: string): Promise<{ review: string }> {
    if (!this.agentRegistry) {
      throw httpError(500, "ИИ-движок не инициализирован");
    }
    const project = this.getProject(projectId);
    if (!project) throw httpError(404, `Проект не найден: ${projectId}`);

    const systemCtx = this.buildStrategistSystemContext(projectId);
    const prompt = [
      "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы — весь контекст уже передан ниже.",
      systemCtx,
      "Проведи короткую, предметную ретроспективу по проекту и метрикам вышедших материалов (как главред и контент-стратег).",
      "Структура ответа (максимум 250-350 слов, живой деловой язык без воды и длинных тире):",
      "1. Что сработало и почему (опора на реальные цифры и оценки; если цифр мало — скажи прямо).",
      "2. Где узкое место в воронке (Охват / Доверие / Конверсия) или балансе столпов.",
      "3. Конкретные 3 действия на следующий 2-недельный спринт.",
    ].join("\n\n");

    const res = await this.agentRegistry.runText("strategy", prompt);
    return { review: res.text.trim() };
  }
}
