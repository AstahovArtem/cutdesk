import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type {
  AgentBackgroundJob,
  ChatAttachment,
  ContentItem,
  ContentStatus,
  IntakeScanCandidate,
  ReelAnalysis,
  ReelComposeClip,
  ReelComposePlan,
  ReelConfig,
  ReelEditorialSuggestion,
  ReelJob,
  ReelOverlay,
  ReelOverlayMode,
  ReelProjectDetail,
  ReelProjectSummary,
  ReelRevision,
  ReelSuggestionKind,
  ReelSuggestionStatus,
  ReelTranscript,
} from "@studio/shared";
import { DEFAULT_PROJECT_ID } from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import type { PlanService } from "./planService.js";
import type { SettingsService } from "./settingsService.js";
import type { MemoryService } from "./memoryService.js";
import type { BackgroundAgentManager } from "./agent/backgroundTasks.js";
import {
  buildReelAnalyzePrompt,
  buildReelComposePrompt,
  buildReelRevisionPrompt,
  type ReelComposeTakeInput,
} from "./agent/prompts.js";
import type { AgentRegistry } from "./agent/provider.js";

const VIDEO_EXTS = new Set([".mov", ".mp4", ".m4v"]);
const COMBINED_MASTER_NAME = "combined.mov";
const INTAKE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const INTAKE_MAX_DOWNLOADS = 30;
const MAX_LOG_CHARS = 200_000;
const MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024;

export interface ReelJobStreamEvent {
  type: "log" | "progress" | "done" | "error";
  job: ReelJob;
  line?: string;
}

export interface ImportSourceVideoInput {
  filePath: string;
  itemId?: string;
  slug?: string;
  copyMode?: "move" | "copy";
  spontaneous?: boolean;
  projectId?: string;
  title?: string;
}

export interface AddOverlayInput {
  imageDataUrl?: string;
  tempFilePath?: string;
  originalName?: string;
  atPhrase?: string;
  toPhrase?: string;
  startSec?: number;
  duration?: number;
  mode?: ReelOverlayMode;
  label?: string;
  hideCaptions?: boolean;
  suggestionId?: string;
}

export interface UpdateOverlayInput {
  atPhrase?: string;
  toPhrase?: string;
  startSec?: number | null;
  duration?: number;
  mode?: ReelOverlayMode;
  label?: string;
  hideCaptions?: boolean;
}

export interface StartJobInput {
  step: "transcribe" | "render";
  sourceVideo?: string;
  title?: string;
  noZoom?: boolean;
}

export interface ReviseProjectInput {
  feedbackText: string;
  screenshotDataUrl?: string;
  autoRerender?: boolean;
}

export interface ResolvedMediaFile {
  filePath: string;
  mimeType: string;
  fileName: string;
}

interface ReelJobRow {
  id: string;
  item_id: string | null;
  reel_dir: string;
  source_video: string;
  step: string;
  status: string;
  progress: number;
  current_stage: string;
  title_text: string;
  output_video: string | null;
  cover_image: string | null;
  sheet_image: string | null;
  duration_before: number | null;
  duration_after: number | null;
  logs: string;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

interface ReelRevisionRow {
  id: string;
  item_id: string | null;
  reel_dir: string;
  feedback_text: string;
  screenshot_path: string | null;
  config_diff_json: string | null;
  status: string;
  ai_summary: string | null;
  job_id: string | null;
  created_at: string;
}

interface ReelAnalysisRow {
  id: string;
  reel_dir: string;
  item_id: string | null;
  summary: string;
  suggested_title: string;
  suggested_caption: string;
  hook_assessment: string;
  visual_notes: string;
  auto_fixes_json: string;
  suggestions_json: string;
  created_at: string;
  updated_at: string;
}

interface ContentItemLiteRow {
  id: string;
  type: string;
  title: string;
  status: string;
  hook_title: string;
  date: string | null;
  reel_dir: string | null;
  in_plan?: number;
}

export class ReelServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400
  ) {
    super(message);
    this.name = "ReelServiceError";
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function deepMergeConfig<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>
): T {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const existing = result[key];
    if (isPlainObject(value) && isPlainObject(existing)) {
      result[key] = deepMergeConfig(existing, value);
    } else if (Array.isArray(value)) {
      result[key] = [...value];
    } else if (isPlainObject(value)) {
      result[key] = deepMergeConfig({}, value);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

function todayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const CYR_TO_LAT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

function slugify(raw: string): string {
  const lower = raw.toLowerCase().trim();
  let transliterated = "";
  for (const ch of lower) {
    transliterated += CYR_TO_LAT[ch] ?? ch;
  }
  const cleaned = transliterated
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || `reel-${Date.now()}`;
}

function isVideoFileName(name: string): boolean {
  if (!name || name.startsWith(".")) return false;
  return VIDEO_EXTS.has(path.extname(name).toLowerCase());
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
}

function moveFileSafe(src: string, dest: string): void {
  if (path.resolve(src) === path.resolve(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EXDEV") {
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
    } else {
      throw err;
    }
  }
}

function copyFileSafe(src: string, dest: string): void {
  if (path.resolve(src) === path.resolve(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function mimeForFile(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

function parseJobRow(row: ReelJobRow): ReelJob {
  return {
    id: row.id,
    itemId: row.item_id,
    reelDir: row.reel_dir,
    sourceVideo: row.source_video,
    step: row.step === "transcribe" ? "transcribe" : "render",
    status: (row.status === "queued" ||
    row.status === "running" ||
    row.status === "success" ||
    row.status === "error"
      ? row.status
      : "error") as ReelJob["status"],
    progress: row.progress,
    currentStage: row.current_stage,
    titleText: row.title_text,
    outputVideo: row.output_video,
    coverImage: row.cover_image,
    sheetImage: row.sheet_image,
    durationBefore: row.duration_before,
    durationAfter: row.duration_after,
    logs: row.logs,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function parseRevisionRow(row: ReelRevisionRow): ReelRevision {
  let configDiff: Record<string, unknown> | null = null;
  if (row.config_diff_json) {
    try {
      const parsed = JSON.parse(row.config_diff_json);
      if (isPlainObject(parsed)) {
        configDiff = parsed;
      }
    } catch {
      configDiff = null;
    }
  }

  return {
    id: row.id,
    itemId: row.item_id,
    reelDir: row.reel_dir,
    feedbackText: row.feedback_text,
    screenshotPath: row.screenshot_path,
    configDiff,
    status: (row.status === "pending" ||
    row.status === "applied" ||
    row.status === "rendered" ||
    row.status === "error"
      ? row.status
      : "error") as ReelRevision["status"],
    aiSummary: row.ai_summary,
    jobId: row.job_id,
    createdAt: row.created_at,
  };
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Агент вернул пустой ответ");
  }

  // 1. Direct JSON parse
  try {
    const parsed = JSON.parse(trimmed);
    if (isPlainObject(parsed)) return parsed;
  } catch {
    // continue
  }

  // 2. Fenced ```json ... ``` or ``` ... ``` block
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (isPlainObject(parsed)) return parsed;
    } catch {
      // continue
    }
  }

  // 3. First balanced { ... } object
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const slice = trimmed.slice(firstBrace, lastBrace + 1);
    const parsed = JSON.parse(slice);
    if (isPlainObject(parsed)) return parsed;
  }

  throw new Error("Не удалось извлечь JSON-патч из ответа агента");
}

function parseAnalysisRow(row: ReelAnalysisRow): ReelAnalysis {
  let autoFixes: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.auto_fixes_json || "{}");
    if (isPlainObject(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string" && k.trim()) autoFixes[k] = v;
      }
    }
  } catch {
    autoFixes = {};
  }

  let suggestions: ReelEditorialSuggestion[] = [];
  try {
    const parsed = JSON.parse(row.suggestions_json || "[]");
    if (Array.isArray(parsed)) {
      suggestions = parsed as ReelEditorialSuggestion[];
    }
  } catch {
    suggestions = [];
  }

  return {
    id: row.id,
    reelDir: row.reel_dir,
    itemId: row.item_id,
    summary: row.summary || "",
    suggestedTitle: row.suggested_title || "",
    suggestedCaption: row.suggested_caption || "",
    hookAssessment: row.hook_assessment || "",
    visualNotes: row.visual_notes || "",
    autoFixes,
    suggestions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const VALID_SUGGESTION_KINDS = new Set<ReelSuggestionKind>([
  "cut",
  "screenshot",
  "framing",
  "pacing",
  "hook_tip",
]);

function normalizeSuggestions(raw: unknown): ReelEditorialSuggestion[] {
  if (!Array.isArray(raw)) return [];
  const out: ReelEditorialSuggestion[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) continue;
    const rawKind = typeof item.kind === "string" ? item.kind.trim() : "";
    const kind: ReelSuggestionKind = VALID_SUGGESTION_KINDS.has(rawKind as ReelSuggestionKind)
      ? (rawKind as ReelSuggestionKind)
      : "hook_tip";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const reason = typeof item.reason === "string" ? item.reason.trim() : "";
    if (!title && !reason) continue;

    const phrase =
      typeof item.phrase === "string" && item.phrase.trim() ? item.phrase.trim() : null;
    const screenshotIdea =
      typeof item.screenshotIdea === "string" && item.screenshotIdea.trim()
        ? item.screenshotIdea.trim()
        : null;
    const overlayMode: ReelOverlayMode | null =
      item.overlayMode === "fullscreen"
        ? "fullscreen"
        : item.overlayMode === "card" || kind === "screenshot"
          ? "card"
          : null;
    const rawDur =
      typeof item.durationSec === "number" && Number.isFinite(item.durationSec)
        ? Math.max(1, Math.min(15, item.durationSec))
        : kind === "screenshot"
          ? 4
          : null;
    const configPatch = isPlainObject(item.configPatch) ? item.configPatch : null;

    out.push({
      id:
        typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : `sug-${i + 1}-${crypto.randomBytes(2).toString("hex")}`,
      kind,
      title: title || (kind === "cut" ? "Подрезать фрагмент" : kind === "screenshot" ? "Вставить скриншот" : "Совет редактора"),
      reason,
      phrase,
      screenshotIdea,
      overlayMode,
      durationSec: rawDur,
      configPatch,
      status: "open",
      appliedOverlayId: null,
    });
  }
  return out;
}

function isPlaceholderTitle(title: string, slug: string, sourceFileName?: string | null): boolean {
  const t = title.trim().toLowerCase();
  if (!t) return true;
  if (
    t === "новый рилс" ||
    t.startsWith("быстрый рилс") ||
    t.startsWith("спонтанный рилс") ||
    /^img[\s_-]*\d+$/i.test(t) ||
    /^mov[\s_-]*\d+$/i.test(t) ||
    /^vid[\s_-]*\d+$/i.test(t) ||
    /^\d{4}-\d{2}-\d{2}-/.test(t)
  ) {
    return true;
  }
  if (sourceFileName) {
    const stem = path.parse(sourceFileName).name.toLowerCase();
    if (t === stem || slugify(t) === slugify(stem)) return true;
  }
  if (t === slug.toLowerCase()) return true;
  return false;
}

function formatTitleForReelPy(title: string): string {
  // reel.py splits lines on literal two-char "\\n"
  return title.replace(/\r\n/g, "\n").replace(/\n/g, "\\n");
}

interface SourceVideoProbe {
  codecName: string;
  width: number;
  height: number;
  rotation: number; // 0 | 90 | 180 | 270 (matches ffprobe rotation % 360)
  isHdr: boolean;
  audioCodec: string | null;
}

function normalizeRotation(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  const mod = ((Math.round(num) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

function runProcessQuiet(
  bin: string,
  args: string[],
  timeoutMs = 120_000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`${bin} timed out after ${timeoutMs}ms`));
      } else if (code !== 0) {
        reject(new Error(`${bin} exited with code ${code}: ${stderr.slice(-400)}`));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

async function probeSourceVideo(filePath: string): Promise<SourceVideoProbe | null> {
  try {
    const { stdout } = await runProcessQuiet(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name,color_transfer,width,height:stream_side_data=rotation",
        "-of",
        "json",
        filePath,
      ],
      10_000
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        color_transfer?: string;
        width?: number;
        height?: number;
        side_data_list?: Array<{ rotation?: number | string }>;
      }>;
    };
    const streams = parsed.streams ?? [];
    const vs = streams.find((s) => s.codec_type === "video");
    if (!vs) return null;
    const as = streams.find((s) => s.codec_type === "audio");
    let rotation = 0;
    for (const sd of vs.side_data_list ?? []) {
      if (sd && sd.rotation !== undefined) {
        rotation = normalizeRotation(sd.rotation);
      }
    }
    const transfer = (vs.color_transfer ?? "").toLowerCase();
    const isHdr = transfer === "arib-std-b67" || transfer === "smpte2084";
    return {
      codecName: (vs.codec_name ?? "").toLowerCase(),
      width: Number(vs.width) || 0,
      height: Number(vs.height) || 0,
      rotation,
      isHdr,
      audioCodec: as?.codec_name ? as.codec_name.toLowerCase() : null,
    };
  } catch {
    return null;
  }
}

function needsUprightPreview(info: SourceVideoProbe, filePath: string): boolean {
  if (info.rotation !== 0) return true;
  if (info.isHdr) return true;
  if (info.codecName === "hevc" && path.extname(filePath).toLowerCase() === ".mov") {
    return true;
  }
  return false;
}

function computeScaledDimensions(
  width: number,
  height: number,
  maxLongSide = 960
): { w: number; h: number } | null {
  if (width <= 0 || height <= 0) return null;
  const longSide = Math.max(width, height);
  if (longSide <= maxLongSide) {
    return {
      w: Math.max(2, Math.floor(width / 2) * 2),
      h: Math.max(2, Math.floor(height / 2) * 2),
    };
  }
  const ratio = maxLongSide / longSide;
  return {
    w: Math.max(2, Math.round((width * ratio) / 2) * 2),
    h: Math.max(2, Math.round((height * ratio) / 2) * 2),
  };
}

function resolveUniqueVideoName(dirPath: string, desiredName: string): string {
  const parsed = path.parse(desiredName);
  const ext = VIDEO_EXTS.has(parsed.ext.toLowerCase()) ? parsed.ext : ".mov";
  let base = parsed.name || "video";
  if (`${base}${ext}`.toLowerCase() === COMBINED_MASTER_NAME) {
    base = "take_combined";
  }
  let candidate = `${base}${ext}`;
  let idx = 2;
  while (fs.existsSync(path.join(dirPath, candidate))) {
    candidate = `${base}_${idx}${ext}`;
    idx += 1;
  }
  return candidate;
}

async function probeMediaDurationAndAudio(
  filePath: string
): Promise<{ durationSec: number; hasAudio: boolean }> {
  try {
    const { stdout } = await runProcessQuiet(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type:format=duration",
        "-of",
        "json",
        filePath,
      ],
      10_000
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ codec_type?: string }>;
      format?: { duration?: string | number };
    };
    const durationSec = Math.max(0, Number(parsed.format?.duration ?? 0) || 0);
    const hasAudio = (parsed.streams ?? []).some((s) => s.codec_type === "audio");
    return { durationSec, hasAudio };
  } catch {
    return { durationSec: 0, hasAudio: false };
  }
}

export class ReelService {
  private readonly jobEmitters = new Map<string, EventEmitter>();
  private readonly sourceProbeCache = new Map<string, SourceVideoProbe | null>();
  private readonly sourcePreviewInFlight = new Map<string, Promise<ResolvedMediaFile>>();

  constructor(
    private readonly studioDb: StudioDb,
    private readonly settingsService: SettingsService,
    private readonly planService: PlanService,
    private readonly agentRegistry: AgentRegistry,
    private readonly backgroundManager?: BackgroundAgentManager,
    private readonly memoryService?: MemoryService
  ) {}

  private getReelsDir(): string {
    return path.resolve(this.settingsService.getSettings().reelsDir);
  }

  private assertSafeSlug(slug: string): string {
    const trimmed = slug.trim();
    if (
      !trimmed ||
      trimmed.startsWith(".") ||
      trimmed.includes("/") ||
      trimmed.includes("\\") ||
      trimmed.includes("..") ||
      trimmed.includes("\0")
    ) {
      throw new ReelServiceError("Некорректное имя папки рилса", 400);
    }
    const reelsDir = this.getReelsDir();
    const resolved = path.resolve(reelsDir, trimmed);
    if (!resolved.startsWith(reelsDir + path.sep)) {
      throw new ReelServiceError("Недопустимый путь к папке рилса", 400);
    }
    return resolved;
  }

  private assertInsideDir(rootDir: string, candidatePath: string): string {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedCandidate = path.resolve(candidatePath);
    if (
      resolvedCandidate !== resolvedRoot &&
      !resolvedCandidate.startsWith(resolvedRoot + path.sep)
    ) {
      throw new ReelServiceError("Доступ за пределы папки проекта запрещён", 403);
    }
    return resolvedCandidate;
  }

  private loadContentItemsLite(): ContentItemLiteRow[] {
    return this.studioDb.db
      .prepare(
        `SELECT id, type, title, status, hook_title, date, reel_dir, in_plan
         FROM content_items`
      )
      .all() as unknown as ContentItemLiteRow[];
  }

  private matchItemToFolder(
    slug: string,
    dirPath: string,
    items: ContentItemLiteRow[]
  ): ContentItemLiteRow | null {
    const normalizedDir = path.resolve(dirPath);
    const reelsDir = this.getReelsDir();
    const strippedSlug = slug.replace(/^\d{4}-\d{2}-\d{2}-/, "").toLowerCase();

    // 1. Direct reel_dir match
    for (const item of items) {
      if (!item.reel_dir) continue;
      const rd = item.reel_dir.trim();
      if (
        rd === slug ||
        path.basename(rd) === slug ||
        path.resolve(reelsDir, rd) === normalizedDir ||
        path.resolve(rd) === normalizedDir
      ) {
        return item;
      }
    }

    // 2. Slug / id match (prefer reel items)
    const reelItems = items.filter((i) => i.type === "reel");
    for (const item of reelItems) {
      const idCore = item.id.replace(/^reel-/, "").toLowerCase();
      if (
        idCore === strippedSlug ||
        item.id.toLowerCase() === slug.toLowerCase() ||
        item.id.toLowerCase() === strippedSlug
      ) {
        return item;
      }
    }

    return null;
  }

  private listJobsForReel(slug: string, dirPath: string, limit = 30): ReelJob[] {
    const rows = this.studioDb.db
      .prepare(
        `SELECT * FROM reel_jobs
         WHERE reel_dir = ? OR reel_dir = ?
         ORDER BY started_at DESC
         LIMIT ?`
      )
      .all(slug, dirPath, limit) as unknown as ReelJobRow[];
    return rows.map(parseJobRow);
  }

  private listRevisionsForReel(
    slug: string,
    dirPath: string,
    limit = 50
  ): ReelRevision[] {
    const rows = this.studioDb.db
      .prepare(
        `SELECT * FROM reel_revisions
         WHERE reel_dir = ? OR reel_dir = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(slug, dirPath, limit) as unknown as ReelRevisionRow[];
    return rows.map(parseRevisionRow);
  }

  private inspectFolder(
    slug: string,
    dirPath: string,
    items: ContentItemLiteRow[],
    jobs?: ReelJob[]
  ): ReelProjectSummary {
    const matchedItem = this.matchItemToFolder(slug, dirPath, items);
    const projectJobs = jobs ?? this.listJobsForReel(slug, dirPath, 1);
    const latestJob = projectJobs[0] ?? null;

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      entries = [];
    }

    const sourceVideosWithMtime: Array<{ name: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!isVideoFileName(entry.name)) continue;
      try {
        const st = fs.statSync(path.join(dirPath, entry.name));
        sourceVideosWithMtime.push({ name: entry.name, mtimeMs: st.mtimeMs });
      } catch {
        sourceVideosWithMtime.push({ name: entry.name, mtimeMs: 0 });
      }
    }

    // Sort newest first, tie-break alphabetically
    sourceVideosWithMtime.sort(
      (a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name)
    );
    const sourceVideos = sourceVideosWithMtime.map((s) => s.name);

    const outDir = path.join(dirPath, "out");
    const workDir = path.join(dirPath, ".work");

    // Pick best activeSource
    let activeSource: string | null = null;
    if (latestJob?.sourceVideo) {
      const jobBase = path.basename(latestJob.sourceVideo);
      if (sourceVideos.includes(jobBase)) {
        activeSource = jobBase;
      }
    }
    if (!activeSource) {
      const combinedMatch = sourceVideos.find(
        (name) => name.toLowerCase() === COMBINED_MASTER_NAME
      );
      if (combinedMatch) {
        activeSource = combinedMatch;
      }
    }
    if (!activeSource) {
      // Prefer a source that already has out/<stem>_reel.mp4
      for (const name of sourceVideos) {
        const stem = path.parse(name).name;
        if (fs.existsSync(path.join(outDir, `${stem}_reel.mp4`))) {
          activeSource = name;
          break;
        }
      }
    }
    if (!activeSource) {
      // Prefer a source that has .work/<stem>/transcript.json or sdr.mov
      for (const name of sourceVideos) {
        const stem = path.parse(name).name;
        if (
          fs.existsSync(path.join(workDir, stem, "transcript.json")) ||
          fs.existsSync(path.join(workDir, stem, "sdr.mov"))
        ) {
          activeSource = name;
          break;
        }
      }
    }
    if (!activeSource && sourceVideos.length > 0) {
      activeSource = sourceVideos[0] ?? null;
    }

    const activeStem = activeSource ? path.parse(activeSource).name : null;

    const findWorkArtifact = (fileName: string): string | null => {
      if (activeStem) {
        const p = path.join(workDir, activeStem, fileName);
        if (fs.existsSync(p)) {
          return path.posix.join(".work", activeStem, fileName);
        }
      }
      if (fs.existsSync(workDir)) {
        try {
          for (const sub of fs.readdirSync(workDir, { withFileTypes: true })) {
            if (!sub.isDirectory()) continue;
            const p = path.join(workDir, sub.name, fileName);
            if (fs.existsSync(p)) {
              return path.posix.join(".work", sub.name, fileName);
            }
          }
        } catch {
          // ignore
        }
      }
      return null;
    };

    const sdrRel = findWorkArtifact("sdr.mov");
    const transcriptRel = findWorkArtifact("transcript.json");
    const sheetImage = findWorkArtifact("sheet.jpg");
    const sourceSheetImage = findWorkArtifact("source_sheet.jpg");

    // Discover output video and cover image
    let outputVideo: string | null = null;
    let coverImage: string | null = null;

    if (activeStem && fs.existsSync(path.join(outDir, `${activeStem}_reel.mp4`))) {
      outputVideo = path.posix.join("out", `${activeStem}_reel.mp4`);
    }
    if (activeStem && fs.existsSync(path.join(outDir, `${activeStem}_cover.jpg`))) {
      coverImage = path.posix.join("out", `${activeStem}_cover.jpg`);
    }

    if ((!outputVideo || !coverImage) && fs.existsSync(outDir)) {
      try {
        const outFiles = fs
          .readdirSync(outDir, { withFileTypes: true })
          .filter((e) => e.isFile() && !e.name.startsWith("."))
          .map((e) => {
            let mtimeMs = 0;
            try {
              mtimeMs = fs.statSync(path.join(outDir, e.name)).mtimeMs;
            } catch {
              // ignore
            }
            return { name: e.name, mtimeMs };
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs);

        if (!outputVideo) {
          const preferredReel =
            outFiles.find((f) => f.name.endsWith("_reel.mp4")) ??
            outFiles.find((f) => f.name.toLowerCase().endsWith(".mp4") && !f.name.includes("nosound")) ??
            outFiles.find((f) => f.name.toLowerCase().endsWith(".mp4"));
          if (preferredReel) {
            outputVideo = path.posix.join("out", preferredReel.name);
          }
        }

        if (!coverImage) {
          const preferredCover =
            outFiles.find((f) => f.name.endsWith("_cover.jpg")) ??
            outFiles.find((f) => /\.(jpe?g|png|webp)$/i.test(f.name));
          if (preferredCover) {
            coverImage = path.posix.join("out", preferredCover.name);
          }
        }
      } catch {
        // ignore
      }
    }

    let maxMtime = 0;
    try {
      maxMtime = Math.max(maxMtime, fs.statSync(dirPath).mtimeMs);
    } catch {
      // ignore
    }
    for (const s of sourceVideosWithMtime) {
      maxMtime = Math.max(maxMtime, s.mtimeMs);
    }
    const candidateFiles = [
      path.join(dirPath, "reel.json"),
      outputVideo ? path.join(dirPath, outputVideo) : null,
      coverImage ? path.join(dirPath, coverImage) : null,
    ];
    for (const f of candidateFiles) {
      if (!f) continue;
      try {
        if (fs.existsSync(f)) {
          maxMtime = Math.max(maxMtime, fs.statSync(f).mtimeMs);
        }
      } catch {
        // ignore
      }
    }
    if (latestJob?.startedAt) {
      const jt = Date.parse(latestJob.finishedAt || latestJob.startedAt);
      if (!Number.isNaN(jt)) {
        maxMtime = Math.max(maxMtime, jt);
      }
    }

    return {
      slug,
      dirPath,
      itemId: matchedItem?.id ?? null,
      itemTitle: matchedItem?.title ?? null,
      itemStatus: (matchedItem?.status as ContentStatus | undefined) ?? null,
      inPlan: matchedItem ? matchedItem.in_plan !== 0 : false,
      hookTitle: matchedItem?.hook_title ?? "",
      sourceVideos,
      activeSource,
      hasSdr: Boolean(sdrRel),
      hasTranscript: Boolean(transcriptRel),
      hasOutput: Boolean(outputVideo),
      outputVideo,
      coverImage,
      sheetImage,
      sourceSheetImage,
      latestJob,
      updatedAt: new Date(maxMtime || Date.now()).toISOString(),
    };
  }

  listProjects(): ReelProjectSummary[] {
    const reelsDir = this.getReelsDir();
    if (!fs.existsSync(reelsDir)) {
      return [];
    }

    const items = this.loadContentItemsLite();
    const entries = fs.readdirSync(reelsDir, { withFileTypes: true });
    const projects: ReelProjectSummary[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dirPath = path.join(reelsDir, entry.name);
      projects.push(this.inspectFolder(entry.name, dirPath, items));
    }

    projects.sort(
      (a, b) =>
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
        b.slug.localeCompare(a.slug)
    );
    return projects;
  }

  getProject(slug: string): ReelProjectDetail {
    const dirPath = this.assertSafeSlug(slug);
    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
      throw new ReelServiceError(`Папка рилса "${slug}" не найдена`, 404);
    }

    const items = this.loadContentItemsLite();
    const jobs = this.listJobsForReel(slug, dirPath, 30);
    const revisions = this.listRevisionsForReel(slug, dirPath, 50);
    const summary = this.inspectFolder(slug, dirPath, items, jobs);

    const settings = this.settingsService.getSettings();
    const globalConfig =
      safeReadJson<ReelConfig>(settings.reelConfigPath) ?? {};
    const localConfig =
      safeReadJson<ReelConfig>(path.join(dirPath, "reel.json")) ?? {};
    const mergedConfig = deepMergeConfig(
      globalConfig as Record<string, unknown>,
      localConfig as Record<string, unknown>
    ) as ReelConfig;

    let transcript: ReelTranscript | null = null;
    const workDir = path.join(dirPath, ".work");
    if (summary.activeSource) {
      const stem = path.parse(summary.activeSource).name;
      transcript = safeReadJson<ReelTranscript>(
        path.join(workDir, stem, "transcript.json")
      );
    }
    if (!transcript && fs.existsSync(workDir)) {
      try {
        for (const sub of fs.readdirSync(workDir, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          const candidate = safeReadJson<ReelTranscript>(
            path.join(workDir, sub.name, "transcript.json")
          );
          if (candidate) {
            transcript = candidate;
            break;
          }
        }
      } catch {
        // ignore
      }
    }

    const analysis = this.getAnalysis(slug);

    return {
      ...summary,
      globalConfig,
      localConfig,
      mergedConfig,
      transcript,
      analysis,
      jobs,
      revisions,
    };
  }

  getAnalysis(slug: string): ReelAnalysis | null {
    const row = this.studioDb.db
      .prepare("SELECT * FROM reel_analyses WHERE reel_dir = ?")
      .get(slug) as ReelAnalysisRow | undefined;
    return row ? parseAnalysisRow(row) : null;
  }

  scanIntake(): IntakeScanCandidate[] {
    const settings = this.settingsService.getSettings();
    const candidates: IntakeScanCandidate[] = [];
    const now = Date.now();

    const items = this.loadContentItemsLite();
    const candidateItems = items.filter(
      (i) =>
        i.type === "reel" &&
        (i.status === "idea" || i.status === "script" || i.status === "filmed")
    );

    const suggestForFile = (
      fileName: string
    ): { suggestedItemId: string | null; suggestedSlug: string } => {
      const stem = path.parse(fileName).name;
      const stemSlug = slugify(stem);

      for (const item of candidateItems) {
        const idCore = item.id.replace(/^reel-/, "").toLowerCase();
        if (
          idCore &&
          (stemSlug.includes(idCore) || idCore.includes(stemSlug))
        ) {
          const datePrefix =
            item.date && /^\d{4}-\d{2}-\d{2}/.test(item.date)
              ? item.date.slice(0, 10)
              : todayLocalIso();
          return {
            suggestedItemId: item.id,
            suggestedSlug: item.reel_dir || `${datePrefix}-${idCore}`,
          };
        }
      }

      // Suggest unlinked filmed/script item if present
      const unlinkedFilmed = candidateItems.find(
        (i) => i.status === "filmed" && !i.reel_dir
      );
      if (unlinkedFilmed) {
        const idCore = unlinkedFilmed.id.replace(/^reel-/, "");
        const datePrefix =
          unlinkedFilmed.date && /^\d{4}-\d{2}-\d{2}/.test(unlinkedFilmed.date)
            ? unlinkedFilmed.date.slice(0, 10)
            : todayLocalIso();
        return {
          suggestedItemId: unlinkedFilmed.id,
          suggestedSlug: `${datePrefix}-${idCore}`,
        };
      }

      return {
        suggestedItemId: null,
        suggestedSlug: `${todayLocalIso()}-${stemSlug}`,
      };
    };

    // 1. Workspace root (files dropped directly in workspace root)
    if (settings.workspaceRoot && fs.existsSync(settings.workspaceRoot)) {
      try {
        for (const entry of fs.readdirSync(settings.workspaceRoot, {
          withFileTypes: true,
        })) {
          if (!entry.isFile() || !isVideoFileName(entry.name)) continue;
          const fullPath = path.join(settings.workspaceRoot, entry.name);
          const stat = fs.statSync(fullPath);
          const suggestion = suggestForFile(entry.name);
          candidates.push({
            fileName: entry.name,
            filePath: fullPath,
            sourceLocation: "workspace_root",
            sizeBytes: stat.size,
            modifiedAt: new Date(stat.mtimeMs).toISOString(),
            ...suggestion,
          });
        }
      } catch {
        // ignore unreadable dir
      }
    }

    // 2. Downloads directory (recent 14 days, up to 30 newest files)
    if (settings.downloadsDir && fs.existsSync(settings.downloadsDir)) {
      try {
        const dlCandidates: Array<{
          fileName: string;
          filePath: string;
          sizeBytes: number;
          mtimeMs: number;
        }> = [];
        for (const entry of fs.readdirSync(settings.downloadsDir, {
          withFileTypes: true,
        })) {
          if (!entry.isFile() || !isVideoFileName(entry.name)) continue;
          const fullPath = path.join(settings.downloadsDir, entry.name);
          let stat: fs.Stats;
          try {
            stat = fs.statSync(fullPath);
          } catch {
            continue;
          }
          if (now - stat.mtimeMs > INTAKE_MAX_AGE_MS) continue;
          dlCandidates.push({
            fileName: entry.name,
            filePath: fullPath,
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs,
          });
        }
        dlCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const c of dlCandidates.slice(0, INTAKE_MAX_DOWNLOADS)) {
          const suggestion = suggestForFile(c.fileName);
          candidates.push({
            fileName: c.fileName,
            filePath: c.filePath,
            sourceLocation: "downloads",
            sizeBytes: c.sizeBytes,
            modifiedAt: new Date(c.mtimeMs).toISOString(),
            ...suggestion,
          });
        }
      } catch {
        // ignore unreadable Downloads dir
      }
    }

    candidates.sort(
      (a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt)
    );
    return candidates;
  }

  private resolveTargetSlug(
    originalName: string,
    opts: { itemId?: string; slug?: string }
  ): { targetSlug: string; linkedItem: ContentItem | null } {
    const reelsDir = this.getReelsDir();
    let linkedItem: ContentItem | null = null;

    if (opts.itemId) {
      linkedItem = this.planService.getItem(opts.itemId);
    }

    if (opts.slug && opts.slug.trim()) {
      const raw = opts.slug.trim();
      const existingCandidate = path.resolve(reelsDir, raw);
      if (
        existingCandidate.startsWith(reelsDir + path.sep) &&
        fs.existsSync(existingCandidate) &&
        fs.statSync(existingCandidate).isDirectory()
      ) {
        return { targetSlug: raw, linkedItem };
      }
      const cleaned = /^\d{4}-\d{2}-\d{2}-/.test(raw)
        ? `${raw.slice(0, 11)}${slugify(raw.slice(11))}`
        : `${todayLocalIso()}-${slugify(raw)}`;
      return { targetSlug: cleaned, linkedItem };
    }

    if (linkedItem) {
      if (linkedItem.reelDir) {
        const existingSlug = path.basename(linkedItem.reelDir.trim());
        if (existingSlug && !existingSlug.includes("..")) {
          return { targetSlug: existingSlug, linkedItem };
        }
      }
      const idCore = slugify(linkedItem.id.replace(/^reel-/, ""));
      const datePrefix =
        linkedItem.date && /^\d{4}-\d{2}-\d{2}/.test(linkedItem.date)
          ? linkedItem.date.slice(0, 10)
          : todayLocalIso();
      return { targetSlug: `${datePrefix}-${idCore}`, linkedItem };
    }

    const stem = slugify(path.parse(originalName).name);
    return { targetSlug: `${todayLocalIso()}-${stem}`, linkedItem: null };
  }

  private linkItemAfterImport(
    linkedItem: ContentItem | null,
    targetSlug: string
  ): void {
    if (!linkedItem) return;
    const nextStatus: ContentStatus | undefined =
      linkedItem.status === "idea" || linkedItem.status === "script"
        ? "filmed"
        : undefined;
    this.planService.updateItem(linkedItem.id, {
      reelDir: targetSlug,
      ...(nextStatus ? { status: nextStatus } : {}),
    });
  }

  private createSpontaneousItem(
    targetSlug: string,
    originalName: string,
    opts: { projectId?: string; title?: string }
  ): ContentItem {
    const projectId = opts.projectId?.trim() || DEFAULT_PROJECT_ID;
    const plan = this.planService.listPlan(projectId);
    const topic =
      plan.topics.find((t) => t.id === "reels") ??
      plan.topics[0] ??
      this.planService.listPlan().topics[0];
    const topicId = topic?.id ?? "general";

    const stem = path.parse(originalName).name.trim();
    const looksGeneric =
      !stem ||
      /^(img|mov|vid|video|screen|recording)[\s_-]*\d*$/i.test(stem) ||
      /^\d+$/.test(stem);
    const initialTitle =
      opts.title?.trim() ||
      (looksGeneric ? `Быстрый рилс · ${todayLocalIso().slice(5)}` : stem.replace(/[_-]+/g, " "));

    return this.planService.createItem({
      projectId,
      topicId,
      type: "reel",
      title: initialTitle,
      status: "filmed",
      reelGoal: "reach",
      format: "story",
      hookTitle: "",
      reelDir: targetSlug,
      inPlan: false,
    });
  }

  importSourceVideo(input: ImportSourceVideoInput): ReelProjectDetail {
    const srcPath = path.resolve(input.filePath);
    if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
      throw new ReelServiceError(`Файл не найден: ${input.filePath}`, 404);
    }

    const originalName = path.basename(srcPath);
    if (!isVideoFileName(originalName)) {
      throw new ReelServiceError(
        "Поддерживаются только видеофайлы .MOV, .mp4 и .m4v",
        400
      );
    }

    const { targetSlug, linkedItem } = this.resolveTargetSlug(originalName, {
      itemId: input.itemId,
      slug: input.slug,
    });
    const targetDir = this.assertSafeSlug(targetSlug);
    fs.mkdirSync(targetDir, { recursive: true });

    const targetName = resolveUniqueVideoName(targetDir, originalName);
    const destPath = path.join(targetDir, targetName);
    const settings = this.settingsService.getSettings();
    const downloadsRoot = path.resolve(settings.downloadsDir);
    const workspaceRoot = path.resolve(settings.workspaceRoot);

    const isFromDownloads = srcPath.startsWith(downloadsRoot + path.sep);
    const isFromWorkspaceRoot = path.dirname(srcPath) === workspaceRoot;

    const effectiveMode: "copy" | "move" =
      input.copyMode ??
      (isFromDownloads ? "copy" : isFromWorkspaceRoot ? "move" : "copy");

    if (effectiveMode === "move") {
      moveFileSafe(srcPath, destPath);
    } else {
      copyFileSafe(srcPath, destPath);
    }

    void this.warmSourcePreview(destPath);

    if (linkedItem) {
      this.linkItemAfterImport(linkedItem, targetSlug);
    } else if (input.spontaneous) {
      const existing = this.matchItemToFolder(
        targetSlug,
        targetDir,
        this.loadContentItemsLite()
      );
      if (!existing) {
        this.createSpontaneousItem(targetSlug, originalName, {
          projectId: input.projectId,
          title: input.title,
        });
      }
    }
    return this.getProject(targetSlug);
  }

  importUploadedVideo(
    tempFilePath: string,
    originalName: string,
    opts: {
      itemId?: string;
      slug?: string;
      spontaneous?: boolean;
      projectId?: string;
      title?: string;
    } = {}
  ): ReelProjectDetail {
    if (!fs.existsSync(tempFilePath)) {
      throw new ReelServiceError("Загруженный временный файл не найден", 400);
    }

    const safeBase = path.basename(originalName || "upload.mov").replace(/[/\\]/g, "_");
    const ext = path.extname(safeBase).toLowerCase();
    const finalName = VIDEO_EXTS.has(ext) ? safeBase : `${safeBase}.mov`;

    const { targetSlug, linkedItem } = this.resolveTargetSlug(finalName, opts);
    const targetDir = this.assertSafeSlug(targetSlug);
    fs.mkdirSync(targetDir, { recursive: true });

    const targetName = resolveUniqueVideoName(targetDir, finalName);
    const destPath = path.join(targetDir, targetName);
    moveFileSafe(tempFilePath, destPath);
    void this.warmSourcePreview(destPath);

    if (linkedItem) {
      this.linkItemAfterImport(linkedItem, targetSlug);
    } else if (opts.spontaneous) {
      const existing = this.matchItemToFolder(
        targetSlug,
        targetDir,
        this.loadContentItemsLite()
      );
      if (!existing) {
        this.createSpontaneousItem(targetSlug, targetName, {
          projectId: opts.projectId,
          title: opts.title,
        });
      }
    }
    return this.getProject(targetSlug);
  }

  importSourceVideos(input: {
    filePaths: string[];
    itemId?: string;
    slug?: string;
    copyMode?: "move" | "copy";
    spontaneous?: boolean;
    projectId?: string;
    title?: string;
  }): ReelProjectDetail {
    const cleaned = input.filePaths.map((p) => p.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      throw new ReelServiceError("Не передан ни один видеофайл", 400);
    }

    let detail = this.importSourceVideo({
      filePath: cleaned[0],
      itemId: input.itemId,
      slug: input.slug,
      copyMode: input.copyMode,
      spontaneous: input.spontaneous,
      projectId: input.projectId,
      title: input.title,
    });

    for (let i = 1; i < cleaned.length; i++) {
      detail = this.importSourceVideo({
        filePath: cleaned[i],
        slug: detail.slug,
        copyMode: input.copyMode,
        spontaneous: false,
      });
    }
    return detail;
  }

  importUploadedVideos(
    files: Array<{ tempFilePath: string; originalName: string }>,
    opts: {
      itemId?: string;
      slug?: string;
      spontaneous?: boolean;
      projectId?: string;
      title?: string;
    } = {}
  ): ReelProjectDetail {
    if (files.length === 0) {
      throw new ReelServiceError("Не передан ни один видеофайл", 400);
    }

    let detail = this.importUploadedVideo(
      files[0].tempFilePath,
      files[0].originalName,
      opts
    );

    for (let i = 1; i < files.length; i++) {
      detail = this.importUploadedVideo(
        files[i].tempFilePath,
        files[i].originalName,
        { slug: detail.slug, spontaneous: false }
      );
    }
    return detail;
  }

  deleteSourceVideo(slug: string, fileName: string): ReelProjectDetail {
    const dirPath = this.assertSafeSlug(slug);
    const safeName = path.basename(fileName.trim());
    if (!safeName || !isVideoFileName(safeName)) {
      throw new ReelServiceError("Некорректное имя видеофайла", 400);
    }
    const targetPath = this.assertInsideDir(dirPath, path.join(dirPath, safeName));
    if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      throw new ReelServiceError(`Файл "${safeName}" не найден`, 404);
    }
    fs.unlinkSync(targetPath);

    const stem = path.parse(safeName).name;
    const workStemDir = path.join(dirPath, ".work", stem);
    if (fs.existsSync(workStemDir)) {
      try {
        fs.rmSync(workStemDir, { recursive: true, force: true });
      } catch {
        // ignore cache cleanup failure
      }
    }

    if (safeName.toLowerCase() === COMBINED_MASTER_NAME) {
      const cfgPath = path.join(dirPath, "reel.json");
      const currentCfg = readJsonSafe<ReelConfig>(cfgPath, {});
      if (currentCfg.compose) {
        const nextCfg = { ...currentCfg };
        delete nextCfg.compose;
        writeJsonAtomic(cfgPath, nextCfg);
      }
    }

    return this.getProject(slug);
  }

  saveConfig(
    slug: string,
    localConfig: ReelConfig,
    hookTitle?: string
  ): ReelProjectDetail {
    const dirPath = this.assertSafeSlug(slug);
    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
      throw new ReelServiceError(`Папка рилса "${slug}" не найдена`, 404);
    }

    writeJsonAtomic(path.join(dirPath, "reel.json"), localConfig);

    if (hookTitle !== undefined) {
      const items = this.loadContentItemsLite();
      const matched = this.matchItemToFolder(slug, dirPath, items);
      if (matched) {
        this.planService.updateItem(matched.id, { hookTitle });
      }
    }

    return this.getProject(slug);
  }

  getJob(jobId: string): ReelJob | null {
    const row = this.studioDb.db
      .prepare("SELECT * FROM reel_jobs WHERE id = ?")
      .get(jobId) as ReelJobRow | undefined;
    return row ? parseJobRow(row) : null;
  }

  subscribeJob(
    jobId: string,
    listener: (ev: ReelJobStreamEvent) => void
  ): () => void {
    let emitter = this.jobEmitters.get(jobId);
    if (!emitter) {
      emitter = new EventEmitter();
      this.jobEmitters.set(jobId, emitter);
    }
    emitter.on("event", listener);
    return () => {
      emitter?.off("event", listener);
    };
  }

  private emitJobEvent(jobId: string, event: ReelJobStreamEvent): void {
    const emitter = this.jobEmitters.get(jobId);
    if (emitter) {
      emitter.emit("event", event);
    }
  }

  private persistJob(job: ReelJob): void {
    this.studioDb.db
      .prepare(
        `UPDATE reel_jobs SET
           status = ?,
           progress = ?,
           current_stage = ?,
           output_video = ?,
           cover_image = ?,
           sheet_image = ?,
           duration_before = ?,
           duration_after = ?,
           logs = ?,
           error = ?,
           finished_at = ?
         WHERE id = ?`
      )
      .run(
        job.status,
        job.progress,
        job.currentStage,
        job.outputVideo ?? null,
        job.coverImage ?? null,
        job.sheetImage ?? null,
        job.durationBefore ?? null,
        job.durationAfter ?? null,
        job.logs,
        job.error ?? null,
        job.finishedAt ?? null,
        job.id
      );
  }

  startJob(slug: string, input: StartJobInput): ReelJob {
    const detail = this.getProject(slug);
    const settings = this.settingsService.getSettings();

    const chosenSource = input.sourceVideo
      ? path.basename(input.sourceVideo)
      : detail.activeSource;

    if (!chosenSource) {
      throw new ReelServiceError(
        "В папке проекта нет исходного видео (.MOV / .mp4)",
        400
      );
    }

    const srcPath = this.assertInsideDir(
      detail.dirPath,
      path.join(detail.dirPath, chosenSource)
    );
    if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
      throw new ReelServiceError(`Исходное видео не найдено: ${chosenSource}`, 404);
    }

    if (!fs.existsSync(settings.reelScriptPath)) {
      throw new ReelServiceError(
        `Скрипт монтажа не найден: ${settings.reelScriptPath}`,
        500
      );
    }

    const step: "transcribe" | "render" =
      input.step === "transcribe" ? "transcribe" : "render";

    const effectiveTitle =
      input.title !== undefined ? input.title : detail.hookTitle ?? "";

    const args: string[] = [
      "run",
      settings.reelScriptPath,
      srcPath,
      "--step",
      step,
    ];
    if (step === "render" && effectiveTitle.trim().length > 0) {
      args.push("--title", formatTitleForReelPy(effectiveTitle.trim()));
    }
    if (input.noZoom) {
      args.push("--no-zoom");
    }

    const jobId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const job: ReelJob = {
      id: jobId,
      itemId: detail.itemId ?? null,
      reelDir: slug,
      sourceVideo: chosenSource,
      step,
      status: "running",
      progress: 5,
      currentStage:
        step === "transcribe"
          ? "Подготовка к транскрибации"
          : "Запуск монтажа",
      titleText: effectiveTitle,
      outputVideo: null,
      coverImage: null,
      sheetImage: null,
      durationBefore: null,
      durationAfter: null,
      logs: "",
      error: null,
      startedAt,
      finishedAt: null,
    };

    this.studioDb.db
      .prepare(
        `INSERT INTO reel_jobs (
           id, item_id, reel_dir, source_video, step, status, progress,
           current_stage, title_text, output_video, cover_image, sheet_image,
           duration_before, duration_after, logs, error, started_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        job.id,
        job.itemId ?? null,
        job.reelDir,
        job.sourceVideo,
        job.step,
        job.status,
        job.progress,
        job.currentStage,
        job.titleText,
        job.outputVideo ?? null,
        job.coverImage ?? null,
        job.sheetImage ?? null,
        job.durationBefore ?? null,
        job.durationAfter ?? null,
        job.logs,
        job.error ?? null,
        job.startedAt,
        job.finishedAt ?? null
      );

    if (!this.jobEmitters.has(jobId)) {
      this.jobEmitters.set(jobId, new EventEmitter());
    }

    const cwd =
      settings.workspaceRoot && fs.existsSync(settings.workspaceRoot)
        ? settings.workspaceRoot
        : process.cwd();

    const child = spawn("uv", args, {
      cwd,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const srcStem = path.parse(chosenSource).name;
    let lineBufOut = "";
    let lineBufErr = "";
    let lastPersistAt = Date.now();

    const handleLine = (rawLine: string) => {
      const line = rawLine.replace(/\r/g, "");
      if (!line.trim()) return;

      job.logs =
        job.logs.length > MAX_LOG_CHARS
          ? `${job.logs.slice(-MAX_LOG_CHARS + line.length + 1)}${line}\n`
          : `${job.logs}${line}\n`;

      const prevProgress = job.progress;
      const prevStage = job.currentStage;
      const lower = line.toLowerCase();

      // Parse cut duration: "cut: 62.3s -> 44.8s, 18 segments"
      const cutMatch = line.match(/cut:\s*([\d.]+)s\s*->\s*([\d.]+)s/i);
      if (cutMatch) {
        const before = Number.parseFloat(cutMatch[1]);
        const after = Number.parseFloat(cutMatch[2]);
        if (!Number.isNaN(before)) job.durationBefore = before;
        if (!Number.isNaN(after)) job.durationAfter = after;
      }

      if (
        lower.includes("hdr -> sdr") ||
        lower.includes("scale_vt") ||
        lower.includes("prores_ks")
      ) {
        if (job.progress < 15) {
          job.progress = 15;
          job.currentStage = "HDR → SDR конвертация";
        }
      } else if (
        lower.includes("mlx_whisper") ||
        lower.includes("transcribe") ||
        lower.includes("audio.wav")
      ) {
        if (job.progress < 35) {
          job.progress = 35;
          job.currentStage = "Распознавание речи (Whisper)";
        }
      } else if (
        lower.includes("mouth clicks") ||
        lower.includes("cut:") ||
        lower.includes("removed spans") ||
        lower.includes("drop phrase")
      ) {
        if (job.progress < 55) {
          job.progress = 55;
          job.currentStage = "Нарезка пауз и оговорок";
        }
      } else if (
        lower.includes("deepfilternet") ||
        lower.includes("denoise.py") ||
        lower.includes("audio48k.wav") ||
        lower.includes("voice_")
      ) {
        if (job.progress < 70) {
          job.progress = 70;
          job.currentStage = "Очистка голоса (DeepFilterNet3)";
        }
      } else if (
        lower.includes("caps.mov") ||
        lower.includes("caps.txt") ||
        lower.includes(".filter.txt") ||
        lower.includes("libx264") ||
        lower.includes("frame=")
      ) {
        if (job.progress < 85) {
          job.progress = 85;
          job.currentStage = "Рендер видео и субтитров";
        }
      } else if (line.startsWith("SHEET ")) {
        if (job.progress < 95) {
          job.progress = 95;
          job.currentStage = "Обложка и контакт-лист";
        }
      } else if (line.startsWith("DONE ")) {
        job.progress = 100;
        job.currentStage = "Готово";
      }

      const stageChanged =
        job.progress !== prevProgress || job.currentStage !== prevStage;
      const now = Date.now();
      if (stageChanged || now - lastPersistAt > 1500) {
        lastPersistAt = now;
        this.persistJob(job);
      }

      this.emitJobEvent(jobId, { type: "log", job: { ...job }, line });
      if (stageChanged) {
        this.emitJobEvent(jobId, { type: "progress", job: { ...job } });
      }
    };

    const feedChunk = (chunk: Buffer, isErr: boolean) => {
      const text = chunk.toString("utf8");
      if (isErr) {
        lineBufErr += text;
        const lines = lineBufErr.split(/\n|\r/);
        lineBufErr = lines.pop() ?? "";
        for (const l of lines) handleLine(l);
      } else {
        lineBufOut += text;
        const lines = lineBufOut.split(/\n|\r/);
        lineBufOut = lines.pop() ?? "";
        for (const l of lines) handleLine(l);
      }
    };

    child.stdout?.on("data", (c: Buffer) => feedChunk(c, false));
    child.stderr?.on("data", (c: Buffer) => feedChunk(c, true));

    const cleanupEmitterLater = () => {
      const t = setTimeout(() => {
        this.jobEmitters.delete(jobId);
      }, 10_000);
      t.unref();
    };

    child.on("error", (err: NodeJS.ErrnoException) => {
      job.status = "error";
      job.error =
        err.code === "ENOENT"
          ? "Утилита uv не найдена в PATH. Установите uv для запуска reel.py."
          : `Ошибка запуска процесса монтажа: ${err.message}`;
      job.finishedAt = new Date().toISOString();
      this.persistJob(job);
      this.emitJobEvent(jobId, { type: "error", job: { ...job } });
      cleanupEmitterLater();
    });

    child.on("close", (code) => {
      if (lineBufOut.trim()) handleLine(lineBufOut);
      if (lineBufErr.trim()) handleLine(lineBufErr);

      if (job.status === "error") return;

      const outVideoRel = path.posix.join("out", `${srcStem}_reel.mp4`);
      const coverRel = path.posix.join("out", `${srcStem}_cover.jpg`);
      const sheetRel = path.posix.join(".work", srcStem, "sheet.jpg");

      if (fs.existsSync(path.join(detail.dirPath, outVideoRel))) {
        job.outputVideo = outVideoRel;
      }
      if (fs.existsSync(path.join(detail.dirPath, coverRel))) {
        job.coverImage = coverRel;
      }
      if (fs.existsSync(path.join(detail.dirPath, sheetRel))) {
        job.sheetImage = sheetRel;
      }

      job.finishedAt = new Date().toISOString();

      if (code === 0) {
        job.status = "success";
        job.progress = 100;
        job.currentStage =
          step === "transcribe" ? "Транскрипт готов" : "Рендер завершён";
        this.persistJob(job);
        this.emitJobEvent(jobId, { type: "done", job: { ...job } });
      } else {
        job.status = "error";
        const lastLines = job.logs
          .trim()
          .split("\n")
          .slice(-5)
          .join("\n");
        job.error = lastLines || `Процесс завершился с кодом ${code ?? "unknown"}`;
        this.persistJob(job);
        this.emitJobEvent(jobId, { type: "error", job: { ...job } });
      }
      cleanupEmitterLater();
    });

    return job;
  }

  acceptProject(slug: string): ReelProjectDetail {
    const detail = this.getProject(slug);
    if (detail.itemId) {
      this.planService.updateItem(detail.itemId, { status: "edited" });
    }
    return this.getProject(slug);
  }

  private saveRevisionScreenshot(
    dirPath: string,
    dataUrl: string
  ): { absPath: string; relPath: string } {
    const match = dataUrl.match(
      /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i
    );
    if (!match) {
      throw new ReelServiceError(
        "Некорректный формат скриншота (ожидается data:image/png|jpeg|webp;base64,...)",
        400
      );
    }

    const extRaw = match[1].toLowerCase();
    const ext = extRaw === "jpeg" ? "jpg" : extRaw;
    const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
    if (buffer.length > MAX_SCREENSHOT_BYTES) {
      throw new ReelServiceError("Скриншот слишком большой (максимум 20 МБ)", 400);
    }

    const revDir = path.join(dirPath, ".revisions");
    fs.mkdirSync(revDir, { recursive: true });
    const fileName = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}.${ext}`;
    const absPath = path.join(revDir, fileName);
    fs.writeFileSync(absPath, buffer);
    return {
      absPath,
      relPath: path.posix.join(".revisions", fileName),
    };
  }

  async reviseProject(
    slug: string,
    input: ReviseProjectInput
  ): Promise<{
    revision: ReelRevision;
    job: ReelJob | null;
    detail: ReelProjectDetail;
  }> {
    const feedbackText = input.feedbackText?.trim();
    if (!feedbackText) {
      throw new ReelServiceError("Укажите текст правки", 400);
    }

    const detail = this.getProject(slug);
    let screenshotAbsPath: string | null = null;
    let screenshotRelPath: string | null = null;

    if (input.screenshotDataUrl) {
      const saved = this.saveRevisionScreenshot(
        detail.dirPath,
        input.screenshotDataUrl
      );
      screenshotAbsPath = saved.absPath;
      screenshotRelPath = saved.relPath;
    }

    const revisionId = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    this.studioDb.db
      .prepare(
        `INSERT INTO reel_revisions (
           id, item_id, reel_dir, feedback_text, screenshot_path,
           config_diff_json, status, ai_summary, job_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        revisionId,
        detail.itemId ?? null,
        slug,
        feedbackText,
        screenshotRelPath,
        null,
        "pending",
        null,
        null,
        createdAt
      );

    const docs = this.settingsService.getWorkspaceDocs();
    const prompt = buildReelRevisionPrompt(
      feedbackText,
      detail.localConfig,
      detail.globalConfig,
      detail.transcript,
      screenshotAbsPath,
      docs
    );

    const attachments: ChatAttachment[] = screenshotAbsPath
      ? [
          {
            kind: "image",
            path: screenshotAbsPath,
            name: path.basename(screenshotAbsPath),
          },
        ]
      : [];

    let job: ReelJob | null = null;

    try {
      const result = await this.agentRegistry.runText("montage", prompt, {
        attachments,
      });
      const parsed = extractJsonObject(result.text);

      const summary =
        typeof parsed.summary === "string" && parsed.summary.trim()
          ? parsed.summary.trim()
          : "Правки применены к reel.json";

      const hookTitle =
        typeof parsed.hookTitle === "string" ? parsed.hookTitle : undefined;

      const configPatch = isPlainObject(parsed.configPatch)
        ? parsed.configPatch
        : {};

      const mergedLocal = deepMergeConfig(
        detail.localConfig as Record<string, unknown>,
        configPatch
      ) as ReelConfig;

      writeJsonAtomic(path.join(detail.dirPath, "reel.json"), mergedLocal);

      if (hookTitle !== undefined && detail.itemId) {
        this.planService.updateItem(detail.itemId, { hookTitle });
      }

      let status: ReelRevision["status"] = "applied";

      if (input.autoRerender && detail.activeSource) {
        job = this.startJob(slug, {
          step: "render",
          title: hookTitle !== undefined ? hookTitle : undefined,
        });
        status = "rendered";
      }

      this.studioDb.db
        .prepare(
          `UPDATE reel_revisions
           SET config_diff_json = ?, status = ?, ai_summary = ?, job_id = ?
           WHERE id = ?`
        )
        .run(
          JSON.stringify(configPatch),
          status,
          summary,
          job?.id ?? null,
          revisionId
        );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.studioDb.db
        .prepare(
          `UPDATE reel_revisions
           SET status = ?, ai_summary = ?
           WHERE id = ?`
        )
        .run("error", errMsg, revisionId);
    }

    const updatedDetail = this.getProject(slug);
    const revisionRow = this.studioDb.db
      .prepare("SELECT * FROM reel_revisions WHERE id = ?")
      .get(revisionId) as unknown as ReelRevisionRow;

    return {
      revision: parseRevisionRow(revisionRow),
      job,
      detail: updatedDetail,
    };
  }

  private runJobAndWait(
    slug: string,
    input: StartJobInput,
    onProgress?: (job: ReelJob) => void
  ): Promise<ReelJob> {
    return new Promise((resolve, reject) => {
      let started: ReelJob;
      try {
        started = this.startJob(slug, input);
      } catch (err) {
        reject(err);
        return;
      }

      if (started.status === "success") {
        resolve(started);
        return;
      }
      if (started.status === "error") {
        reject(new Error(started.error || "Ошибка выполнения задачи монтажа"));
        return;
      }

      const unsub = this.subscribeJob(started.id, (ev) => {
        if (ev.job && onProgress) {
          onProgress(ev.job);
        }
        if (ev.type === "done" || ev.job?.status === "success") {
          unsub();
          resolve(ev.job);
        } else if (ev.type === "error" || ev.job?.status === "error") {
          unsub();
          reject(new Error(ev.job?.error || "Ошибка сборки ролика"));
        }
      });
    });
  }

  async analyzeProject(slug: string): Promise<{
    analysis: ReelAnalysis;
    detail: ReelProjectDetail;
  }> {
    const detail = this.getProject(slug);
    if (!detail.transcript || !detail.transcript.segments?.length) {
      throw new ReelServiceError(
        "Сначала сделайте расшифровку видео, чтобы ИИ-редактор мог его разобрать",
        400
      );
    }

    const framePaths: string[] = [];
    const attachments: ChatAttachment[] = [];
    const candidateSheets = [detail.sourceSheetImage, detail.sheetImage].filter(
      (p): p is string => Boolean(p)
    );
    for (const rel of candidateSheets) {
      const abs = this.assertInsideDir(detail.dirPath, path.join(detail.dirPath, rel));
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        framePaths.push(abs);
        attachments.push({
          kind: "image",
          path: abs,
          name: path.basename(abs),
        });
      }
    }

    const linkedItem = detail.itemId ? this.planService.getItem(detail.itemId) : null;
    const docs = this.settingsService.getWorkspaceDocs();
    if (this.memoryService) {
      const memBlock = this.memoryService.formatForPrompt(
        linkedItem?.projectId ?? DEFAULT_PROJECT_ID
      );
      if (memBlock) {
        docs.authorMemory = memBlock;
      }
    }

    const prompt = buildReelAnalyzePrompt(
      detail.transcript,
      detail.localConfig,
      detail.globalConfig,
      framePaths,
      linkedItem
        ? {
            title: linkedItem.title,
            notes: linkedItem.notes,
            hookTitle: linkedItem.hookTitle,
          }
        : undefined,
      docs
    );

    const aiRes = await this.agentRegistry.runText("montage", prompt, {
      attachments,
    });
    const parsed = extractJsonObject(aiRes.text);

    const summary = typeof parsed.summary === "string" ? parsed.summary.trim() : "";
    const suggestedTitle =
      typeof parsed.suggestedTitle === "string" ? parsed.suggestedTitle.trim() : "";
    const suggestedCaption =
      typeof parsed.suggestedCaption === "string" ? parsed.suggestedCaption.trim() : "";
    const hookAssessment =
      typeof parsed.hookAssessment === "string" ? parsed.hookAssessment.trim() : "";
    const visualNotes =
      typeof parsed.visualNotes === "string" ? parsed.visualNotes.trim() : "";

    const autoFixes: Record<string, string> = {};
    if (isPlainObject(parsed.autoFixes)) {
      for (const [k, v] of Object.entries(parsed.autoFixes)) {
        if (k.trim() && typeof v === "string" && v.trim() && k.trim() !== v.trim()) {
          autoFixes[k.trim()] = v.trim();
        }
      }
    }

    const suggestions = normalizeSuggestions(parsed.suggestions);

    // Apply clean whisper typo fixes to local reel.json without overwriting existing user fixes
    if (Object.keys(autoFixes).length > 0) {
      const nextLocal: ReelConfig = {
        ...detail.localConfig,
        fixes: {
          ...autoFixes,
          ...(detail.localConfig.fixes ?? {}),
        },
      };
      writeJsonAtomic(path.join(detail.dirPath, "reel.json"), nextLocal);
    }

    // Update linked item metadata gently (never touch hookTitle so live hook stays untouched)
    if (linkedItem) {
      const patch: Record<string, unknown> = {};
      if (
        suggestedTitle &&
        isPlaceholderTitle(linkedItem.title, slug, detail.activeSource)
      ) {
        patch.title = suggestedTitle;
      }
      if (suggestedCaption && !linkedItem.caption?.trim()) {
        patch.caption = suggestedCaption;
      }
      if (summary && !linkedItem.notes?.trim()) {
        patch.notes = summary;
      }
      const fullTranscriptText =
        detail.transcript.text?.trim() ||
        detail.transcript.segments.map((s) => s.text.trim()).join(" ").trim();
      if (fullTranscriptText && !linkedItem.body?.trim()) {
        patch.body = fullTranscriptText;
      }
      if (Object.keys(patch).length > 0) {
        this.planService.updateItem(linkedItem.id, patch);
      }
    }

    const now = new Date().toISOString();
    const existingRow = this.studioDb.db
      .prepare("SELECT id, created_at FROM reel_analyses WHERE reel_dir = ?")
      .get(slug) as { id: string; created_at: string } | undefined;

    const analysisId = existingRow?.id ?? `ran-${crypto.randomUUID().slice(0, 10)}`;
    const createdAt = existingRow?.created_at ?? now;

    this.studioDb.db
      .prepare(
        `INSERT INTO reel_analyses (
           id, reel_dir, item_id, summary, suggested_title, suggested_caption,
           hook_assessment, visual_notes, auto_fixes_json, suggestions_json,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(reel_dir) DO UPDATE SET
           item_id = excluded.item_id,
           summary = excluded.summary,
           suggested_title = excluded.suggested_title,
           suggested_caption = excluded.suggested_caption,
           hook_assessment = excluded.hook_assessment,
           visual_notes = excluded.visual_notes,
           auto_fixes_json = excluded.auto_fixes_json,
           suggestions_json = excluded.suggestions_json,
           updated_at = excluded.updated_at`
      )
      .run(
        analysisId,
        slug,
        linkedItem?.id ?? detail.itemId ?? null,
        summary,
        suggestedTitle,
        suggestedCaption,
        hookAssessment,
        visualNotes,
        JSON.stringify(autoFixes),
        JSON.stringify(suggestions),
        createdAt,
        now
      );

    const updatedDetail = this.getProject(slug);
    return {
      analysis: updatedDetail.analysis!,
      detail: updatedDetail,
    };
  }

  startAnalyzeBackground(slug: string): {
    backgroundJob: AgentBackgroundJob;
    detail: ReelProjectDetail;
  } {
    const detail = this.getProject(slug);
    if (!this.backgroundManager) {
      throw new ReelServiceError("Менеджер фоновых задач недоступен", 500);
    }

    const entry = this.backgroundManager.createJob({
      kind: "reel_analyze",
      label: `Разбор рилса: ${detail.itemTitle || slug}`,
      itemId: detail.itemId ?? null,
      reelSlug: slug,
      stage: "ИИ-редактор смотрит текст и кадры...",
    });

    void (async () => {
      try {
        this.backgroundManager?.updateJob(entry.job.id, { progress: 35 });
        const { analysis } = await this.analyzeProject(slug);
        this.backgroundManager?.updateJob(entry.job.id, {
          status: "success",
          progress: 100,
          stage: "Разбор готов",
          resultText: analysis.summary,
          finishedAt: new Date().toISOString(),
        });
      } catch (err) {
        this.backgroundManager?.updateJob(entry.job.id, {
          status: "error",
          stage: "Ошибка разбора",
          error: err instanceof Error ? err.message : String(err),
          finishedAt: new Date().toISOString(),
        });
      }
    })();

    return { backgroundJob: { ...entry.job }, detail };
  }

  startAutoProduce(
    slug: string,
    opts?: { skipRender?: boolean }
  ): {
    backgroundJob: AgentBackgroundJob;
    detail: ReelProjectDetail;
  } {
    const detail = this.getProject(slug);
    if (!detail.activeSource) {
      throw new ReelServiceError("В папке проекта нет исходного видео", 400);
    }
    if (!this.backgroundManager) {
      throw new ReelServiceError("Менеджер фоновых задач недоступен", 500);
    }

    const entry = this.backgroundManager.createJob({
      kind: "reel_auto_produce",
      label: `Авто-монтаж: ${detail.itemTitle || slug}`,
      itemId: detail.itemId ?? null,
      reelSlug: slug,
      stage: "Расшифровка и раскадровка...",
    });

    void (async () => {
      try {
        let current = this.getProject(slug);
        const rawTakes = this.listRawSourceTakes(current.dirPath);
        const hasCombined = current.sourceVideos.some(
          (v) => v.toLowerCase() === COMBINED_MASTER_NAME
        );

        // If 2+ raw takes were dropped together and not yet composed, auto-compose them first!
        if (rawTakes.length >= 2 && !hasCombined) {
          this.backgroundManager?.updateJob(entry.job.id, {
            stage: `Компоновка ${rawTakes.length} дублей...`,
            progress: 8,
          });
          await this.composeTakes(slug, {
            onProgress: (stage, pct) => {
              const mapped = 8 + Math.round((pct / 100) * 34);
              this.backgroundManager?.updateJob(entry.job.id, {
                stage,
                progress: Math.min(42, mapped),
              });
            },
          });
          current = this.getProject(slug);
          // Transcribe combined.mov so AI review sees the merged transcript & frames
          await this.runJobAndWait(
            slug,
            { step: "transcribe", sourceVideo: COMBINED_MASTER_NAME },
            (j) => {
              const mapped = 42 + Math.round((j.progress / 100) * 8);
              this.backgroundManager?.updateJob(entry.job.id, {
                stage: j.currentStage || "Расшифровка склейки...",
                progress: Math.min(50, mapped),
              });
            }
          );
        } else if (!current.hasTranscript || !current.sourceSheetImage) {
          this.backgroundManager?.updateJob(entry.job.id, {
            stage: "Расшифровка речи и раскадровка...",
            progress: 12,
          });
          await this.runJobAndWait(slug, { step: "transcribe" }, (j) => {
            const mapped = 12 + Math.round((j.progress / 100) * 30);
            this.backgroundManager?.updateJob(entry.job.id, {
              stage: j.currentStage || "Расшифровка речи...",
              progress: Math.min(42, mapped),
            });
          });
        }

        this.backgroundManager?.updateJob(entry.job.id, {
          stage: "ИИ-редактор разбирает видео и кадры...",
          progress: 52,
        });
        try {
          const { analysis } = await this.analyzeProject(slug);
          if (analysis.suggestedTitle) {
            this.backgroundManager?.updateJob(entry.job.id, {
              stage: "Советы готовы, собираю ролик...",
              progress: 62,
            });
          }
        } catch (analyzeErr) {
          // Non-fatal: continue rendering even if AI review fails, store warning in stage
          this.backgroundManager?.updateJob(entry.job.id, {
            stage: `Разбор ИИ пропущен (${analyzeErr instanceof Error ? analyzeErr.message.slice(0, 80) : "ошибка"}), собираю ролик...`,
            progress: 62,
          });
        }

        if (!opts?.skipRender) {
          current = this.getProject(slug);
          const renderSource = current.sourceVideos.find(
            (v) => v.toLowerCase() === COMBINED_MASTER_NAME
          );
          this.backgroundManager?.updateJob(entry.job.id, {
            stage: "Авто-монтаж: паузы, зумы, звук, субтитры...",
            progress: 66,
          });
          await this.runJobAndWait(
            slug,
            {
              step: "render",
              sourceVideo: renderSource || undefined,
              // Respect user's choice: never force a hook badge if hookTitle is empty
              title: current.hookTitle ?? "",
            },
            (j) => {
              const mapped = 66 + Math.round((j.progress / 100) * 32);
              this.backgroundManager?.updateJob(entry.job.id, {
                stage: j.currentStage || "Сборка ролика...",
                progress: Math.min(98, mapped),
              });
            }
          );
        }

        this.backgroundManager?.updateJob(entry.job.id, {
          status: "success",
          progress: 100,
          stage: "Готово",
          finishedAt: new Date().toISOString(),
        });
      } catch (err) {
        this.backgroundManager?.updateJob(entry.job.id, {
          status: "error",
          stage: "Ошибка авто-монтажа",
          error: err instanceof Error ? err.message : String(err),
          finishedAt: new Date().toISOString(),
        });
      }
    })();

    return { backgroundJob: { ...entry.job }, detail };
  }

  private listRawSourceTakes(dirPath: string): string[] {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return [];
    }
    const items: Array<{ name: string; birthMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!isVideoFileName(entry.name)) continue;
      if (entry.name.toLowerCase() === COMBINED_MASTER_NAME) continue;
      let birthMs = 0;
      try {
        const st = fs.statSync(path.join(dirPath, entry.name));
        birthMs = st.birthtimeMs || st.mtimeMs || 0;
      } catch {
        birthMs = 0;
      }
      items.push({ name: entry.name, birthMs });
    }
    // Chronological order (numeric filename order first if same batch, else birthtime)
    items.sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }) ||
        a.birthMs - b.birthMs
    );
    return items.map((i) => i.name);
  }

  async composeTakes(
    slug: string,
    opts?: {
      primarySource?: string;
      instruction?: string;
      onProgress?: (stage: string, progress: number) => void;
    }
  ): Promise<{ plan: ReelComposePlan; detail: ReelProjectDetail }> {
    const detail = this.getProject(slug);
    const dirPath = detail.dirPath;
    const rawTakes = this.listRawSourceTakes(dirPath);
    if (rawTakes.length < 2) {
      throw new ReelServiceError(
        "Для компоновки нужно минимум 2 видео-исходника в проекте",
        400
      );
    }

    const report = (stage: string, progress: number) => {
      opts?.onProgress?.(stage, progress);
    };

    // 1. Transcribe & convert each raw take to upright SDR if not already cached
    const takeInfos: Array<
      ReelComposeTakeInput & { mediaPath: string; hasAudio: boolean }
    > = [];

    for (let i = 0; i < rawTakes.length; i++) {
      const takeName = rawTakes[i];
      const stem = path.parse(takeName).name;
      const workStemDir = path.join(dirPath, ".work", stem);
      const sdrPath = path.join(workStemDir, "sdr.mov");
      const trPath = path.join(workStemDir, "transcript.json");

      if (!fs.existsSync(trPath)) {
        const basePct = 5 + Math.round((i / rawTakes.length) * 40);
        report(`Расшифровка дубля ${i + 1}/${rawTakes.length} (${takeName})...`, basePct);
        await this.runJobAndWait(slug, {
          step: "transcribe",
          sourceVideo: takeName,
        });
      }

      const mediaPath = fs.existsSync(sdrPath)
        ? sdrPath
        : path.join(dirPath, takeName);
      const { durationSec, hasAudio } = await probeMediaDurationAndAudio(mediaPath);
      const rawTranscript = readJsonSafe<ReelTranscript | null>(trPath, null);
      const segments = Array.isArray(rawTranscript?.segments)
        ? rawTranscript.segments.map((s) => ({
            start: Number(s.start) || 0,
            end: Number(s.end) || 0,
            text: String(s.text ?? "").trim(),
          }))
        : [];
      const fallbackDur =
        durationSec > 0
          ? durationSec
          : segments.length > 0
          ? Math.max(...segments.map((s) => s.end))
          : 0;

      takeInfos.push({
        fileName: takeName,
        durationSec: fallbackDur,
        segments,
        mediaPath,
        hasAudio,
      });
    }

    // 2. Resolve primary video (explicit choice -> longest take by duration -> first take)
    let resolvedPrimary = takeInfos[0].fileName;
    if (opts?.primarySource?.trim()) {
      const wanted = path.basename(opts.primarySource.trim()).toLowerCase();
      const matched = takeInfos.find((t) => t.fileName.toLowerCase() === wanted);
      if (matched) resolvedPrimary = matched.fileName;
    } else {
      let longest = takeInfos[0];
      for (const t of takeInfos) {
        if (t.durationSec > longest.durationSec) {
          longest = t;
        }
      }
      resolvedPrimary = longest.fileName;
    }

    const orderedTakes = [
      ...takeInfos.filter((t) => t.fileName === resolvedPrimary),
      ...takeInfos.filter((t) => t.fileName !== resolvedPrimary),
    ];

    // Ask AI Editor to build on the primary video while splicing retakes into overlapping spots
    report("ИИ-редактор сравнивает дубли с основным видео...", 52);
    const linkedItem = detail.itemId ? this.planService.getItem(detail.itemId) : null;
    const prompt = buildReelComposePrompt({
      takes: orderedTakes.map((t) => ({
        fileName: t.fileName,
        durationSec: t.durationSec,
        segments: t.segments,
      })),
      primarySource: resolvedPrimary,
      script: linkedItem?.body || linkedItem?.notes || undefined,
      instruction: opts?.instruction?.trim() || undefined,
    });

    const aiRes = await this.agentRegistry.runText("montage", prompt);
    const parsed = extractJsonObject(aiRes.text);
    const takeMap = new Map(takeInfos.map((t) => [t.fileName.toLowerCase(), t]));

    const rawClips = Array.isArray(parsed.clips) ? parsed.clips : [];
    const validClips: ReelComposeClip[] = [];

    for (const item of rawClips) {
      if (!isPlainObject(item)) continue;
      const srcStr = typeof item.source === "string" ? item.source.trim() : "";
      const matched = takeMap.get(path.basename(srcStr).toLowerCase());
      if (!matched) continue;
      const rawStart = Number(item.start);
      const rawEnd = Number(item.end);
      if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
      const maxDur = matched.durationSec > 0 ? matched.durationSec : rawEnd;
      const start = Math.max(0, Math.min(maxDur, rawStart));
      const end = Math.max(start, Math.min(maxDur, rawEnd));
      if (end - start < 0.2) continue;
      validClips.push({
        source: matched.fileName,
        start: Number(start.toFixed(3)),
        end: Number(end.toFixed(3)),
        reason: typeof item.reason === "string" ? item.reason.trim() : undefined,
      });
    }

    let strategy =
      typeof parsed.strategy === "string" && parsed.strategy.trim()
        ? parsed.strategy.trim()
        : "";

    // Safe fallback if AI didn't produce valid clips
    if (validClips.length === 0) {
      for (const t of takeInfos) {
        if (t.durationSec >= 0.2) {
          validClips.push({
            source: t.fileName,
            start: 0,
            end: Number(t.durationSec.toFixed(3)),
            reason: "Весь дубль",
          });
        }
      }
      strategy =
        strategy ||
        "Дубли объединены последовательно (ИИ не вернул точные таймкоды вырезок).";
    }

    if (validClips.length === 0) {
      throw new ReelServiceError("Не удалось определить валидные фрагменты для склейки", 400);
    }

    // 3. Splice clips with ffmpeg into combined.mov (1080x1920, 30fps, bt709, 48kHz stereo)
    report(`Склейка ${validClips.length} фрагментов в единый мастер...`, 68);
    const uniqueInputs: Array<{
      take: (typeof takeInfos)[number];
      index: number;
    }> = [];
    const inputIndexBySource = new Map<string, number>();

    for (const clip of validClips) {
      const key = clip.source.toLowerCase();
      if (!inputIndexBySource.has(key)) {
        const take = takeMap.get(key)!;
        const idx = uniqueInputs.length;
        uniqueInputs.push({ take, index: idx });
        inputIndexBySource.set(key, idx);
      }
    }

    const filterParts: string[] = [];
    const concatInputs: string[] = [];

    for (let i = 0; i < validClips.length; i++) {
      const clip = validClips[i];
      const key = clip.source.toLowerCase();
      const inIdx = inputIndexBySource.get(key)!;
      const take = takeMap.get(key)!;
      const dur = Math.max(0.2, clip.end - clip.start);

      filterParts.push(
        `[${inIdx}:v]trim=start=${clip.start.toFixed(3)}:end=${clip.end.toFixed(3)},setpts=PTS-STARTPTS,` +
          `scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,` +
          `fps=30,setsar=1,format=yuv420p[v${i}]`
      );
      if (take.hasAudio) {
        filterParts.push(
          `[${inIdx}:a]atrim=start=${clip.start.toFixed(3)}:end=${clip.end.toFixed(3)},asetpts=PTS-STARTPTS,` +
            `aresample=48000,aformat=channel_layouts=stereo[a${i}]`
        );
      } else {
        filterParts.push(
          `anullsrc=r=48000:cl=stereo,atrim=0:${dur.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`
        );
      }
      concatInputs.push(`[v${i}][a${i}]`);
    }

    filterParts.push(
      `${concatInputs.join("")}concat=n=${validClips.length}:v=1:a=1[vout][aout]`
    );

    const combinedWorkDir = path.join(dirPath, ".work", "combined");
    fs.mkdirSync(combinedWorkDir, { recursive: true });
    const filterFile = path.join(combinedWorkDir, ".compose_filter.txt");
    fs.writeFileSync(filterFile, filterParts.join(";\n"), "utf8");

    const combinedPath = path.join(dirPath, COMBINED_MASTER_NAME);
    const tmpCombined = path.join(
      combinedWorkDir,
      `.combined.${process.pid}.${Date.now()}.mov`
    );

    const inputArgs: string[] = [];
    for (const item of uniqueInputs) {
      inputArgs.push("-i", item.take.mediaPath);
    }

    const encodeAttempts: string[][] = [
      [
        "-v",
        "error",
        "-y",
        ...inputArgs,
        "-/filter_complex",
        filterFile,
        "-map",
        "[vout]",
        "-map",
        "[aout]",
        "-r",
        "30",
        "-c:v",
        "h264_videotoolbox",
        "-b:v",
        "14000k",
        "-pix_fmt",
        "yuv420p",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-colorspace",
        "bt709",
        "-c:a",
        "aac",
        "-b:a",
        "256k",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
        tmpCombined,
      ],
      [
        "-v",
        "error",
        "-y",
        ...inputArgs,
        "-/filter_complex",
        filterFile,
        "-map",
        "[vout]",
        "-map",
        "[aout]",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-crf",
        "14",
        "-preset",
        "fast",
        "-pix_fmt",
        "yuv420p",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-colorspace",
        "bt709",
        "-c:a",
        "aac",
        "-b:a",
        "256k",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
        tmpCombined,
      ],
    ];

    let spliceErr: unknown = null;
    let spliced = false;
    try {
      for (const args of encodeAttempts) {
        try {
          await runProcessQuiet("ffmpeg", args, 300_000);
          if (fs.existsSync(tmpCombined) && fs.statSync(tmpCombined).size > 0) {
            spliced = true;
            break;
          }
        } catch (err) {
          spliceErr = err;
          if (fs.existsSync(tmpCombined)) {
            try {
              fs.unlinkSync(tmpCombined);
            } catch {
              // ignore
            }
          }
        }
      }
      if (!spliced) {
        throw spliceErr ?? new Error("ffmpeg не смог склеить дубли");
      }

      fs.renameSync(tmpCombined, combinedPath);

      // Clear stale combined work artifacts and place upright SDR copy so reel.py skips make_sdr
      for (const stale of [
        "transcript.json",
        "audio.wav",
        "audio48k.wav",
        "voice_deepfilternet.wav",
        "source_sheet.jpg",
        "sheet.jpg",
        "source_preview.mp4",
        "segments.json",
        "caps.mov",
        "caps.txt",
        "title.png",
        "sdr.mov",
      ]) {
        const p = path.join(combinedWorkDir, stale);
        if (fs.existsSync(p)) {
          try {
            fs.unlinkSync(p);
          } catch {
            // ignore
          }
        }
      }
      fs.copyFileSync(combinedPath, path.join(combinedWorkDir, "sdr.mov"));
    } finally {
      if (fs.existsSync(filterFile)) {
        try {
          fs.unlinkSync(filterFile);
        } catch {
          // ignore
        }
      }
      if (fs.existsSync(tmpCombined)) {
        try {
          fs.unlinkSync(tmpCombined);
        } catch {
          // ignore
        }
      }
    }

    const plan: ReelComposePlan = {
      strategy:
        strategy ||
        `Собрано из ${rawTakes.length} дублей (${validClips.length} фрагментов).`,
      primarySource: resolvedPrimary,
      clips: validClips,
      sources: rawTakes,
      outputSource: COMBINED_MASTER_NAME,
      updatedAt: new Date().toISOString(),
    };

    const cfgPath = path.join(dirPath, "reel.json");
    const currentCfg = readJsonSafe<ReelConfig>(cfgPath, {});
    writeJsonAtomic(cfgPath, {
      ...currentCfg,
      compose: plan,
    });

    report("Мастер-склейка готова", 85);
    return { plan, detail: this.getProject(slug) };
  }

  startComposeTakes(
    slug: string,
    opts?: { primarySource?: string; instruction?: string; autoRender?: boolean }
  ): {
    backgroundJob: AgentBackgroundJob;
    detail: ReelProjectDetail;
  } {
    const detail = this.getProject(slug);
    const rawTakes = this.listRawSourceTakes(detail.dirPath);
    if (rawTakes.length < 2) {
      throw new ReelServiceError(
        "Для компоновки нужно минимум 2 видео-исходника в проекте",
        400
      );
    }
    if (!this.backgroundManager) {
      throw new ReelServiceError("Менеджер фоновых задач недоступен", 500);
    }

    const entry = this.backgroundManager.createJob({
      kind: "reel_compose",
      label: `Склейка дублей: ${detail.itemTitle || slug}`,
      itemId: detail.itemId ?? null,
      reelSlug: slug,
      stage: `Подготовка ${rawTakes.length} дублей...`,
    });

    const autoRender = opts?.autoRender !== false;

    void (async () => {
      try {
        const { plan } = await this.composeTakes(slug, {
          primarySource: opts?.primarySource,
          instruction: opts?.instruction,
          onProgress: (stage, pct) => {
            const mapped = autoRender ? Math.round((pct / 100) * 60) : Math.min(95, pct);
            this.backgroundManager?.updateJob(entry.job.id, {
              stage,
              progress: mapped,
            });
          },
        });

        if (autoRender) {
          const fresh = this.getProject(slug);
          this.backgroundManager?.updateJob(entry.job.id, {
            stage: "Сборка финального ролика из склейки...",
            progress: 64,
          });
          await this.runJobAndWait(
            slug,
            {
              step: "render",
              sourceVideo: COMBINED_MASTER_NAME,
              title: fresh.hookTitle ?? "",
            },
            (j) => {
              const mapped = 64 + Math.round((j.progress / 100) * 30);
              this.backgroundManager?.updateJob(entry.job.id, {
                stage: j.currentStage || "Рендер видео и субтитров...",
                progress: Math.min(94, mapped),
              });
            }
          );

          // Best-effort refresh AI review on the composed video
          this.backgroundManager?.updateJob(entry.job.id, {
            stage: "Обновляю разбор ИИ по новой склейке...",
            progress: 96,
          });
          try {
            await this.analyzeProject(slug);
          } catch {
            // Non-fatal
          }
        }

        this.backgroundManager?.updateJob(entry.job.id, {
          status: "success",
          progress: 100,
          stage: "Склейка готова",
          resultText: plan.strategy,
          finishedAt: new Date().toISOString(),
        });
      } catch (err) {
        this.backgroundManager?.updateJob(entry.job.id, {
          status: "error",
          stage: "Ошибка компоновки дублей",
          error: err instanceof Error ? err.message : String(err),
          finishedAt: new Date().toISOString(),
        });
      }
    })();

    return { backgroundJob: { ...entry.job }, detail };
  }

  updateSuggestion(
    slug: string,
    suggestionId: string,
    action: "apply" | "dismiss" | "reopen"
  ): { analysis: ReelAnalysis; detail: ReelProjectDetail } {
    const detail = this.getProject(slug);
    const analysis = detail.analysis;
    if (!analysis) {
      throw new ReelServiceError("Разбор ИИ для этого ролика не найден", 404);
    }

    const idx = analysis.suggestions.findIndex((s) => s.id === suggestionId);
    if (idx === -1) {
      throw new ReelServiceError("Совет не найден", 404);
    }

    const suggestion = { ...analysis.suggestions[idx] };
    let nextLocal = deepMergeConfig(
      {},
      detail.localConfig as Record<string, unknown>
    ) as ReelConfig;
    let configChanged = false;

    const normText = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");

    if (action === "apply") {
      if (suggestion.kind === "cut" && suggestion.phrase?.trim()) {
        const currentDrop = [...(nextLocal.cut?.drop ?? [])];
        const targetNorm = normText(suggestion.phrase);
        if (!currentDrop.some((d) => normText(d) === targetNorm)) {
          currentDrop.push(suggestion.phrase.trim());
          nextLocal = {
            ...nextLocal,
            cut: { ...(nextLocal.cut ?? {}), drop: currentDrop },
          };
          configChanged = true;
        }
      }
      if (suggestion.configPatch && isPlainObject(suggestion.configPatch)) {
        const safePatch = { ...suggestion.configPatch };
        delete safePatch.title; // never overwrite title style unexpectedly
        nextLocal = deepMergeConfig(
          nextLocal as Record<string, unknown>,
          safePatch
        ) as ReelConfig;
        configChanged = true;
      }
      suggestion.status = "applied";
    } else if (action === "dismiss") {
      suggestion.status = "dismissed";
    } else if (action === "reopen") {
      if (suggestion.kind === "cut" && suggestion.phrase?.trim()) {
        const currentDrop = nextLocal.cut?.drop ?? [];
        const targetNorm = normText(suggestion.phrase);
        const filtered = currentDrop.filter((d) => normText(d) !== targetNorm);
        if (filtered.length !== currentDrop.length) {
          nextLocal = {
            ...nextLocal,
            cut: { ...(nextLocal.cut ?? {}), drop: filtered },
          };
          configChanged = true;
        }
      }
      suggestion.status = "open";
    }

    if (configChanged) {
      writeJsonAtomic(path.join(detail.dirPath, "reel.json"), nextLocal);
    }

    const nextSuggestions = [...analysis.suggestions];
    nextSuggestions[idx] = suggestion;

    this.studioDb.db
      .prepare(
        "UPDATE reel_analyses SET suggestions_json = ?, updated_at = ? WHERE reel_dir = ?"
      )
      .run(JSON.stringify(nextSuggestions), new Date().toISOString(), slug);

    const updatedDetail = this.getProject(slug);
    return { analysis: updatedDetail.analysis!, detail: updatedDetail };
  }

  applySuggestionsBatch(
    slug: string,
    input: { applyIds?: string[]; reopenIds?: string[] }
  ): { analysis: ReelAnalysis; detail: ReelProjectDetail } {
    const detail = this.getProject(slug);
    const analysis = detail.analysis;
    if (!analysis) {
      throw new ReelServiceError("Разбор ИИ для этого ролика не найден", 404);
    }

    const applySet = new Set(
      Array.isArray(input.applyIds)
        ? input.applyIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : []
    );
    const reopenSet = new Set(
      Array.isArray(input.reopenIds)
        ? input.reopenIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : []
    );

    let nextLocal = deepMergeConfig(
      {},
      detail.localConfig as Record<string, unknown>
    ) as ReelConfig;
    let configChanged = false;
    let suggestionsChanged = false;

    const normText = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");

    const nextSuggestions = analysis.suggestions.map((orig) => {
      const suggestion = { ...orig };

      if (applySet.has(suggestion.id) && suggestion.status !== "applied") {
        if (suggestion.kind === "cut" && suggestion.phrase?.trim()) {
          const currentDrop = [...(nextLocal.cut?.drop ?? [])];
          const targetNorm = normText(suggestion.phrase);
          if (!currentDrop.some((d) => normText(d) === targetNorm)) {
            currentDrop.push(suggestion.phrase.trim());
            nextLocal = {
              ...nextLocal,
              cut: { ...(nextLocal.cut ?? {}), drop: currentDrop },
            };
            configChanged = true;
          }
        }
        if (suggestion.configPatch && isPlainObject(suggestion.configPatch)) {
          const safePatch = { ...suggestion.configPatch };
          delete safePatch.title;
          nextLocal = deepMergeConfig(
            nextLocal as Record<string, unknown>,
            safePatch
          ) as ReelConfig;
          configChanged = true;
        }
        suggestion.status = "applied";
        suggestionsChanged = true;
      } else if (reopenSet.has(suggestion.id) && suggestion.status !== "open") {
        if (suggestion.kind === "cut" && suggestion.phrase?.trim()) {
          const currentDrop = nextLocal.cut?.drop ?? [];
          const targetNorm = normText(suggestion.phrase);
          const filtered = currentDrop.filter((d) => normText(d) !== targetNorm);
          if (filtered.length !== currentDrop.length) {
            nextLocal = {
              ...nextLocal,
              cut: { ...(nextLocal.cut ?? {}), drop: filtered },
            };
            configChanged = true;
          }
        }
        suggestion.status = "open";
        suggestionsChanged = true;
      }

      return suggestion;
    });

    if (configChanged) {
      writeJsonAtomic(path.join(detail.dirPath, "reel.json"), nextLocal);
    }

    if (suggestionsChanged) {
      this.studioDb.db
        .prepare(
          "UPDATE reel_analyses SET suggestions_json = ?, updated_at = ? WHERE reel_dir = ?"
        )
        .run(JSON.stringify(nextSuggestions), new Date().toISOString(), slug);
    }

    const updatedDetail = this.getProject(slug);
    return { analysis: updatedDetail.analysis!, detail: updatedDetail };
  }

  private saveOverlayImage(
    dirPath: string,
    input: { imageDataUrl?: string; tempFilePath?: string; originalName?: string }
  ): { relPath: string; fileName: string } {
    const ovDir = path.join(dirPath, "overlays");
    fs.mkdirSync(ovDir, { recursive: true });
    const idPart = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

    if (input.imageDataUrl) {
      const match = input.imageDataUrl.match(
        /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i
      );
      if (!match) {
        throw new ReelServiceError(
          "Поддерживаются только изображения PNG, JPG и WebP",
          400
        );
      }
      const extRaw = match[1].toLowerCase();
      const ext = extRaw === "jpeg" ? "jpg" : extRaw;
      const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
      if (buffer.length > MAX_SCREENSHOT_BYTES) {
        throw new ReelServiceError("Изображение слишком большое (максимум 20 МБ)", 400);
      }
      const fileName = `ov-${idPart}.${ext}`;
      fs.writeFileSync(path.join(ovDir, fileName), buffer);
      return { relPath: path.posix.join("overlays", fileName), fileName };
    }

    if (input.tempFilePath && fs.existsSync(input.tempFilePath)) {
      const extRaw = path
        .extname(input.originalName || input.tempFilePath)
        .toLowerCase()
        .replace(".", "");
      const ext = ["png", "jpg", "jpeg", "webp"].includes(extRaw)
        ? extRaw === "jpeg"
          ? "jpg"
          : extRaw
        : "png";
      const fileName = `ov-${idPart}.${ext}`;
      moveFileSafe(input.tempFilePath, path.join(ovDir, fileName));
      return { relPath: path.posix.join("overlays", fileName), fileName };
    }

    throw new ReelServiceError("Не передано изображение для вставки", 400);
  }

  addOverlay(
    slug: string,
    input: AddOverlayInput
  ): { overlay: ReelOverlay; detail: ReelProjectDetail } {
    const detail = this.getProject(slug);
    const saved = this.saveOverlayImage(detail.dirPath, input);

    const overlay: ReelOverlay = {
      id: `ov-${crypto.randomUUID().slice(0, 8)}`,
      file: saved.relPath,
      ...(input.atPhrase?.trim() ? { at_phrase: input.atPhrase.trim() } : {}),
      ...(input.toPhrase?.trim() ? { to_phrase: input.toPhrase.trim() } : {}),
      ...(typeof input.startSec === "number" && Number.isFinite(input.startSec)
        ? { start_sec: Math.max(0, input.startSec) }
        : {}),
      duration:
        typeof input.duration === "number" && Number.isFinite(input.duration)
          ? Math.max(0.5, Math.min(20, input.duration))
          : 4,
      mode: input.mode === "fullscreen" ? "fullscreen" : "card",
      ...(input.label?.trim() ? { label: input.label.trim() } : {}),
      hide_captions: Boolean(input.hideCaptions),
    };

    const currentOverlays = Array.isArray(detail.localConfig.overlays)
      ? [...detail.localConfig.overlays]
      : [];
    currentOverlays.push(overlay);

    const nextLocal: ReelConfig = {
      ...detail.localConfig,
      overlays: currentOverlays,
    };
    writeJsonAtomic(path.join(detail.dirPath, "reel.json"), nextLocal);

    if (input.suggestionId && detail.analysis) {
      const nextSuggestions = detail.analysis.suggestions.map((s) =>
        s.id === input.suggestionId
          ? {
              ...s,
              status: "applied" as ReelSuggestionStatus,
              appliedOverlayId: overlay.id,
            }
          : s
      );
      this.studioDb.db
        .prepare(
          "UPDATE reel_analyses SET suggestions_json = ?, updated_at = ? WHERE reel_dir = ?"
        )
        .run(JSON.stringify(nextSuggestions), new Date().toISOString(), slug);
    }

    return { overlay, detail: this.getProject(slug) };
  }

  updateOverlay(
    slug: string,
    overlayId: string,
    patch: UpdateOverlayInput
  ): { overlay: ReelOverlay; detail: ReelProjectDetail } {
    const detail = this.getProject(slug);
    const currentOverlays = Array.isArray(detail.localConfig.overlays)
      ? [...detail.localConfig.overlays]
      : [];
    const idx = currentOverlays.findIndex((o) => o.id === overlayId);
    if (idx === -1) {
      throw new ReelServiceError("Вставка не найдена", 404);
    }

    const existing = { ...currentOverlays[idx] };
    if (patch.atPhrase !== undefined) {
      if (patch.atPhrase.trim()) existing.at_phrase = patch.atPhrase.trim();
      else delete existing.at_phrase;
    }
    if (patch.toPhrase !== undefined) {
      if (patch.toPhrase.trim()) existing.to_phrase = patch.toPhrase.trim();
      else delete existing.to_phrase;
    }
    if (patch.startSec !== undefined) {
      if (typeof patch.startSec === "number" && Number.isFinite(patch.startSec)) {
        existing.start_sec = Math.max(0, patch.startSec);
      } else {
        delete existing.start_sec;
      }
    }
    if (typeof patch.duration === "number" && Number.isFinite(patch.duration)) {
      existing.duration = Math.max(0.5, Math.min(20, patch.duration));
    }
    if (patch.mode === "card" || patch.mode === "fullscreen") {
      existing.mode = patch.mode;
    }
    if (patch.label !== undefined) {
      if (patch.label.trim()) existing.label = patch.label.trim();
      else delete existing.label;
    }
    if (patch.hideCaptions !== undefined) {
      existing.hide_captions = Boolean(patch.hideCaptions);
    }

    currentOverlays[idx] = existing;
    writeJsonAtomic(path.join(detail.dirPath, "reel.json"), {
      ...detail.localConfig,
      overlays: currentOverlays,
    });

    return { overlay: existing, detail: this.getProject(slug) };
  }

  deleteOverlay(slug: string, overlayId: string): ReelProjectDetail {
    const detail = this.getProject(slug);
    const currentOverlays = Array.isArray(detail.localConfig.overlays)
      ? [...detail.localConfig.overlays]
      : [];
    const target = currentOverlays.find((o) => o.id === overlayId);
    if (!target) {
      throw new ReelServiceError("Вставка не найдена", 404);
    }

    const filtered = currentOverlays.filter((o) => o.id !== overlayId);
    writeJsonAtomic(path.join(detail.dirPath, "reel.json"), {
      ...detail.localConfig,
      overlays: filtered,
    });

    // Clean up image file inside overlays/ safely
    try {
      const fileAbs = this.assertInsideDir(
        path.join(detail.dirPath, "overlays"),
        path.join(detail.dirPath, target.file)
      );
      if (fs.existsSync(fileAbs)) fs.unlinkSync(fileAbs);
    } catch {
      // ignore if outside overlays/ or already deleted
    }

    // Reopen any suggestion linked to this overlay
    if (detail.analysis) {
      let changed = false;
      const nextSuggestions = detail.analysis.suggestions.map((s) => {
        if (s.appliedOverlayId === overlayId) {
          changed = true;
          return { ...s, status: "open" as ReelSuggestionStatus, appliedOverlayId: null };
        }
        return s;
      });
      if (changed) {
        this.studioDb.db
          .prepare(
            "UPDATE reel_analyses SET suggestions_json = ?, updated_at = ? WHERE reel_dir = ?"
          )
          .run(JSON.stringify(nextSuggestions), new Date().toISOString(), slug);
      }
    }

    return this.getProject(slug);
  }

  resolveMediaFile(
    slug: string,
    kind: "output" | "source" | "cover" | "sheet" | "source_sheet" | "revision" | "overlay",
    fileName?: string
  ): ResolvedMediaFile {
    const detail = this.getProject(slug);
    const dirPath = detail.dirPath;

    let candidatePath: string | null = null;

    switch (kind) {
      case "output": {
        if (fileName) {
          const safeName = path.basename(fileName);
          candidatePath = path.join(dirPath, "out", safeName);
        } else if (detail.outputVideo) {
          candidatePath = path.join(dirPath, detail.outputVideo);
        }
        break;
      }
      case "source": {
        if (fileName) {
          const safeName = path.basename(fileName);
          candidatePath = path.join(dirPath, safeName);
        } else if (detail.activeSource) {
          candidatePath = path.join(dirPath, detail.activeSource);
        }
        break;
      }
      case "cover": {
        if (fileName) {
          const safeName = path.basename(fileName);
          candidatePath = path.join(dirPath, "out", safeName);
        } else if (detail.coverImage) {
          candidatePath = path.join(dirPath, detail.coverImage);
        }
        break;
      }
      case "sheet": {
        if (fileName) {
          // Allow either relative path under .work or filename inside active stem's .work dir
          const cleaned = fileName.replace(/^\/+/, "");
          if (cleaned.startsWith(".work/")) {
            candidatePath = path.join(dirPath, cleaned);
          } else if (detail.activeSource) {
            const stem = path.parse(detail.activeSource).name;
            candidatePath = path.join(
              dirPath,
              ".work",
              stem,
              path.basename(cleaned)
            );
          }
        } else if (detail.sheetImage) {
          candidatePath = path.join(dirPath, detail.sheetImage);
        }
        break;
      }
      case "source_sheet": {
        if (detail.sourceSheetImage) {
          candidatePath = path.join(dirPath, detail.sourceSheetImage);
        }
        break;
      }
      case "revision": {
        if (!fileName) {
          throw new ReelServiceError("Не указан файл скриншота ревизии", 400);
        }
        const safeName = path.basename(fileName);
        candidatePath = path.join(dirPath, ".revisions", safeName);
        break;
      }
      case "overlay": {
        if (!fileName) {
          throw new ReelServiceError("Не указан файл вставки", 400);
        }
        const safeName = path.basename(fileName);
        candidatePath = path.join(dirPath, "overlays", safeName);
        break;
      }
      default:
        throw new ReelServiceError(`Неизвестный тип медиа: ${String(kind)}`, 400);
    }

    if (!candidatePath) {
      throw new ReelServiceError("Медиафайл для этого проекта ещё не создан", 404);
    }

    const verifiedPath = this.assertInsideDir(dirPath, candidatePath);
    if (!fs.existsSync(verifiedPath) || !fs.statSync(verifiedPath).isFile()) {
      throw new ReelServiceError("Медиафайл не найден на диске", 404);
    }

    return {
      filePath: verifiedPath,
      mimeType: mimeForFile(verifiedPath),
      fileName: path.basename(verifiedPath),
    };
  }

  private async getCachedSourceProbe(
    filePath: string,
    stat: fs.Stats
  ): Promise<SourceVideoProbe | null> {
    const cacheKey = `${filePath}:${stat.size}:${stat.mtimeMs}`;
    if (this.sourceProbeCache.has(cacheKey)) {
      return this.sourceProbeCache.get(cacheKey) ?? null;
    }
    const info = await probeSourceVideo(filePath);
    if (this.sourceProbeCache.size > 200) {
      this.sourceProbeCache.clear();
    }
    this.sourceProbeCache.set(cacheKey, info);
    return info;
  }

  private async buildUprightSourcePreview(
    srcPath: string,
    previewPath: string,
    info: SourceVideoProbe
  ): Promise<void> {
    const previewDir = path.dirname(previewPath);
    fs.mkdirSync(previewDir, { recursive: true });
    const tmpPath = path.join(
      previewDir,
      `.source_preview.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.mp4`
    );

    const audioArgs =
      info.audioCodec === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "128k"];
    const turnMap: Record<number, string> = {
      0: "",
      90: ",transpose=cclock",
      180: ",hflip,vflip",
      270: ",transpose=clock",
    };
    const turn = turnMap[info.rotation] ?? "";
    const dims = computeScaledDimensions(info.width, info.height, 960);

    const attempts: string[][] = [];
    if (info.isHdr) {
      const vtScale = dims
        ? `scale_vt=w=${dims.w}:h=${dims.h}:color_matrix=bt709:color_primaries=bt709:color_transfer=bt709`
        : "scale_vt=color_matrix=bt709:color_primaries=bt709:color_transfer=bt709";
      attempts.push([
        "-v",
        "error",
        "-y",
        "-display_rotation:v:0",
        "0",
        "-noautorotate",
        "-hwaccel",
        "videotoolbox",
        "-hwaccel_output_format",
        "videotoolbox_vld",
        "-i",
        srcPath,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        `${vtScale},hwdownload,format=p010le${turn},format=yuv420p`,
        "-c:v",
        "h264_videotoolbox",
        "-b:v",
        "1800k",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-colorspace",
        "bt709",
        ...audioArgs,
        "-movflags",
        "+faststart",
        tmpPath,
      ]);
    } else {
      const sdrScale =
        "scale=w=if(gt(iw\\,ih)\\,min(960\\,iw)\\,-2):h=if(gt(iw\\,ih)\\,-2\\,min(960\\,ih)),format=yuv420p";
      attempts.push([
        "-v",
        "error",
        "-y",
        "-i",
        srcPath,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        sdrScale,
        "-c:v",
        "h264_videotoolbox",
        "-b:v",
        "1800k",
        ...audioArgs,
        "-movflags",
        "+faststart",
        tmpPath,
      ]);
    }

    // Software fallback (works even if VideoToolbox is unavailable)
    attempts.push([
      "-v",
      "error",
      "-y",
      "-i",
      srcPath,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      "scale=w=if(gt(iw\\,ih)\\,min(960\\,iw)\\,-2):h=if(gt(iw\\,ih)\\,-2\\,min(960\\,ih)),format=yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "24",
      ...audioArgs,
      "-movflags",
      "+faststart",
      tmpPath,
    ]);

    let lastErr: unknown = null;
    try {
      for (const args of attempts) {
        try {
          await runProcessQuiet("ffmpeg", args, 180_000);
          if (fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
            fs.renameSync(tmpPath, previewPath);
            return;
          }
        } catch (err) {
          lastErr = err;
          if (fs.existsSync(tmpPath)) {
            try {
              fs.unlinkSync(tmpPath);
            } catch {
              // ignore cleanup errors
            }
          }
        }
      }
      throw lastErr ?? new Error("ffmpeg failed to generate source preview");
    } finally {
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup errors
        }
      }
    }
  }

  private async resolveSourcePreviewFile(
    media: ResolvedMediaFile
  ): Promise<ResolvedMediaFile> {
    let srcStat: fs.Stats;
    try {
      srcStat = fs.statSync(media.filePath);
    } catch {
      return media;
    }

    const info = await this.getCachedSourceProbe(media.filePath, srcStat);
    if (!info || !needsUprightPreview(info, media.filePath)) {
      return media;
    }

    const stem = path.parse(media.filePath).name;
    const previewPath = path.join(
      path.dirname(media.filePath),
      ".work",
      stem,
      "source_preview.mp4"
    );

    try {
      if (fs.existsSync(previewPath)) {
        const previewStat = fs.statSync(previewPath);
        if (previewStat.size > 0 && previewStat.mtimeMs >= srcStat.mtimeMs) {
          return {
            filePath: previewPath,
            mimeType: "video/mp4",
            fileName: path.basename(previewPath),
          };
        }
      }
    } catch {
      // fall through to regenerate
    }

    const existingPromise = this.sourcePreviewInFlight.get(media.filePath);
    if (existingPromise) {
      return existingPromise;
    }

    const buildPromise = (async (): Promise<ResolvedMediaFile> => {
      try {
        await this.buildUprightSourcePreview(media.filePath, previewPath, info);
        return {
          filePath: previewPath,
          mimeType: "video/mp4",
          fileName: path.basename(previewPath),
        };
      } catch {
        // Fallback to raw source if transcoding fails
        return media;
      } finally {
        this.sourcePreviewInFlight.delete(media.filePath);
      }
    })();

    this.sourcePreviewInFlight.set(media.filePath, buildPromise);
    return buildPromise;
  }

  private async warmSourcePreview(filePath: string): Promise<void> {
    try {
      await this.resolveSourcePreviewFile({
        filePath,
        mimeType: mimeForFile(filePath),
        fileName: path.basename(filePath),
      });
    } catch {
      // Background pre-warm is best-effort
    }
  }

  async resolveMediaFileForStreaming(
    slug: string,
    kind:
      | "output"
      | "source"
      | "cover"
      | "sheet"
      | "source_sheet"
      | "revision"
      | "overlay",
    fileName?: string
  ): Promise<ResolvedMediaFile> {
    const media = this.resolveMediaFile(slug, kind, fileName);
    if (kind !== "source") {
      return media;
    }
    return this.resolveSourcePreviewFile(media);
  }
}
