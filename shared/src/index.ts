export type ContentType = "tg" | "reel" | "article";

export type ArticlePlatform = "habr" | "vc";

export type ArticleGoal = "useful" | "case" | "native_promo";

export type HabrFormat =
  | ""
  | "post"
  | "tutorial"
  | "analytics"
  | "report"
  | "digest"
  | "interview"
  | "faq"
  | "opinion"
  | "review"
  | "retrospective"
  | "roadmap"
  | "case";

export type HabrDifficulty = "" | "easy" | "medium" | "hard";

export type VcCommentsPolicy = "all" | "subscribers" | "plus" | "none";

export const VC_SUBSITES: ReadonlyArray<string> = [
  "Без темы",
  "AI",
  "Сервисы",
  "Маркетинг",
  "Личный опыт",
  "Деньги",
  "Разработка",
  "Трибуна",
  "Кейсы роста",
  "ChatGPT",
  "Образование",
  "Офис",
  "Техника",
  "Маркетплейсы",
  "Приёмная",
  "Право",
  "Карьера",
  "Инвестиции",
  "Крипто",
  "Транспорт",
  "Телеграм",
  "Дизайн",
  "Ритейл",
  "Мнения",
  "Офтоп",
  "Находки",
  "Будущее",
  "Что почитать",
  "Медиа",
  "SEO",
  "Соцсети",
  "Еда",
  "Истории",
  "Офлайн",
  "Вопросы",
  "Миграция",
  "Apple",
  "Видео",
  "Будни",
  "Конкурсы",
  "Midjourney",
  "Путешествия",
  "Сломалось",
];

export interface ArticlePublishMeta {
  language?: "ru" | "en";
  audience?: string;
  keywords?: string;
  pubFormat?: HabrFormat;
  difficulty?: HabrDifficulty;
  isTranslation?: boolean;
  leadText?: string;
  readMoreText?: string;
  coverHint?: string;
  vcSubsite?: string;
  vcComments?: VcCommentsPolicy;
}

export type PublisherPlatform = "vc" | "habr" | "tg" | "reels";

export interface PublisherPlatformStatus {
  platform: PublisherPlatform;
  connected: boolean;
  supported: boolean;
  profileDir: string;
}

export interface PublisherStatusResponse {
  platforms: Record<PublisherPlatform, PublisherPlatformStatus>;
  busy: boolean;
  activeMessage?: string;
}

export interface PublisherDraftResponse {
  ok: boolean;
  needsLogin?: boolean;
  draftUrl?: string;
  blocksCount?: number;
  imagesUploaded?: number;
  message: string;
}

export type MemoryCategory = "contacts" | "author" | "product" | "style" | "fact";

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  contacts: "Контакты и ссылки",
  author: "Об авторе",
  product: "Продукты и цифры",
  style: "Стиль и запреты",
  fact: "Факты",
};

export interface AuthorMemoryItem {
  id: string;
  category: MemoryCategory;
  key: string;
  value: string;
  source: "manual" | "auto";
  createdAt: string;
  updatedAt: string;
}

export interface ArticleAsset {
  id: string;
  itemId: string;
  fileName: string;
  originalName: string;
  caption: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  filePath: string;
  createdAt: string;
}

export type ContentStatus =
  | "idea"
  | "script"
  | "draft"
  | "filmed"
  | "edited"
  | "moderation"
  | "scheduled"
  | "published";

export type TgPostRole = "for_you" | "diary";

export type ReelGoal = "reach" | "trust" | "convert";

export type ReelFormat = "story" | "contrast" | "kitchen" | "skit" | "replica";

export interface ContentLink {
  label: string;
  url: string;
}

export interface Topic {
  id: string;
  title: string;
  emoji: string;
  sortOrder: number;
}

export interface ContentItem {
  id: string;
  topicId: string;
  type: ContentType;
  title: string;
  status: ContentStatus;
  role?: TgPostRole | null;
  reelGoal?: ReelGoal | null;
  format?: ReelFormat | null;
  series?: string;
  platform?: ArticlePlatform | null;
  articleGoal?: ArticleGoal | null;
  hubs?: string;
  publishMeta?: ArticlePublishMeta | null;
  date?: string | null; // "YYYY-MM-DD" or "YYYY-MM-DD HH:MM"
  body: string;
  notes: string;
  hookTitle: string;
  cheatSheet: string;
  shotNotes?: string;
  caption?: string;
  links: ContentLink[];
  relatedItemId?: string | null;
  reelDir?: string | null; // relative to reelsDir or absolute path
  createdAt: string;
  updatedAt: string;
}

export interface CreateContentItemInput {
  id?: string;
  topicId: string;
  type: ContentType;
  title: string;
  status?: ContentStatus;
  role?: TgPostRole | null;
  reelGoal?: ReelGoal | null;
  format?: ReelFormat | null;
  series?: string;
  platform?: ArticlePlatform | null;
  articleGoal?: ArticleGoal | null;
  hubs?: string;
  publishMeta?: ArticlePublishMeta | null;
  date?: string | null;
  body?: string;
  notes?: string;
  hookTitle?: string;
  cheatSheet?: string;
  shotNotes?: string;
  caption?: string;
  links?: ContentLink[];
  relatedItemId?: string | null;
  reelDir?: string | null;
}

export interface UpdateContentItemInput {
  topicId?: string;
  type?: ContentType;
  title?: string;
  status?: ContentStatus;
  role?: TgPostRole | null;
  reelGoal?: ReelGoal | null;
  format?: ReelFormat | null;
  series?: string;
  platform?: ArticlePlatform | null;
  articleGoal?: ArticleGoal | null;
  hubs?: string;
  publishMeta?: ArticlePublishMeta | null;
  date?: string | null;
  body?: string;
  notes?: string;
  hookTitle?: string;
  cheatSheet?: string;
  shotNotes?: string;
  caption?: string;
  links?: ContentLink[];
  relatedItemId?: string | null;
  reelDir?: string | null;
}

export type AiProviderId = "antigravity-cli" | "codex-cli";

export type TgPublishMode = "bot" | "mtproto";

export interface TelegramStatusResponse {
  mode: TgPublishMode;
  channel: string;
  botConfigured: boolean;
  mtprotoConfigured: boolean;
  mtprotoConnected: boolean;
  mtprotoUser?: string;
  localScheduledCount: number;
}

export interface TelegramPublishResponse {
  ok: boolean;
  mode: TgPublishMode;
  scheduled: boolean;
  serverScheduled?: boolean;
  messageId?: number;
  postUrl?: string;
  scheduledFor?: string;
  message: string;
}

export interface ScheduledTgPost {
  id: string;
  itemId: string;
  channel: string;
  text: string;
  scheduledAt: string;
  status: "pending" | "sent" | "error" | "cancelled";
  error?: string | null;
  createdAt: string;
}

export interface StudioSettings {
  workspaceRoot: string;
  reelsDir: string;
  articleAssetsDir: string;
  planJsPath: string;
  downloadsDir: string;
  ctaAssetPath: string;
  reelScriptPath: string;
  reelConfigPath: string;
  lintScriptPath: string;
  geminiMdPath: string;
  tgStylePath: string;
  articleStylePath: string;
  reelDirectorPath: string;
  reelEditorPath: string;
  aiProvider: AiProviderId;
  agyBinary: string;
  agyModel: string;
  codexBinary: string;
  codexModel: string;
  tgPublishMode: TgPublishMode;
  tgChannel: string;
  tgBotToken: string;
  tgApiId: string;
  tgApiHash: string;
  autoExportPlanJs: boolean;
}

export interface ProviderStatus {
  id: string;
  name: string;
  installed: boolean;
  binaryPath?: string;
  version?: string;
  message: string;
}

// --- Linter ---
export interface LintFinding {
  kind: "ERROR" | "WARN";
  line: number | null;
  rule: string;
  context: string;
}

export interface LintResult {
  errors: number;
  warnings: number;
  severity: number;
  verdict: "clean" | "review" | "rewrite";
  verdictText: string;
  gatePassed: boolean;
  findings: LintFinding[];
  rawOutput: string;
}

// --- Inbox ---
export interface ParsedIdea {
  title: string;
  type: ContentType;
  topicId: string;
  role?: TgPostRole | null;
  reelGoal?: ReelGoal | null;
  format?: ReelFormat | null;
  series?: string;
  platform?: ArticlePlatform | null;
  articleGoal?: ArticleGoal | null;
  hubs?: string;
  summary: string;
  draftOrHook: string;
  notes?: string;
  pairWith?: ContentType | null;
  addedItemId?: string | null;
}

export interface InboxEntry {
  id: string;
  rawText: string;
  source: "text" | "voice";
  audioPath?: string | null;
  ideas: ParsedIdea[];
  status: "new" | "processed" | "archived";
  createdAt: string;
}

// --- AI Agent Chat ---
export type ChatScope = "inbox" | "tg" | "script" | "montage" | "plan" | "article";

export interface ChatAttachment {
  kind: "image" | "file";
  path: string;
  name: string;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "system";
  content: string;
  attachments: ChatAttachment[];
  createdAt: string;
}

export interface ChatSession {
  id: string;
  itemId?: string | null;
  scope: ChatScope;
  provider: string;
  externalSessionId?: string | null;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface AgentRunLog {
  id: string;
  provider: string;
  scope: string;
  promptPreview: string;
  status: "running" | "success" | "error";
  durationMs?: number | null;
  outputPreview?: string | null;
  error?: string | null;
  createdAt: string;
}

export interface AgentStreamEvent {
  type: "start" | "delta" | "thought" | "tool" | "done" | "error";
  text?: string;
  toolName?: string;
  sessionId?: string;
  externalSessionId?: string;
  error?: string;
}

export interface PostVersion {
  id: string;
  itemId: string;
  label: string;
  body: string;
  createdAt: string;
}

export interface HookVariant {
  angle: string;
  hook: string;
  why: string;
}

export interface PipelineConfig {
  tgAutoHumanize: boolean;
  tgTargetWordsForYou: string;
  tgTargetWordsDiary: string;
  tgExtraPrompt: string;
  inboxExtraPrompt: string;
  articleAutoHumanize?: boolean;
  articleExtraPrompt?: string;
}

export interface AgentBackgroundJob {
  id: string;
  kind:
    | "chat"
    | "tg_pipeline"
    | "tg_refine"
    | "tg_hooks"
    | "reel_script_pipeline"
    | "reel_script_refine"
    | "reel_script_hooks"
    | "article_pipeline"
    | "article_refine"
    | "article_titles"
    | "article_publish_meta"
    | "article_illustrations"
    | "repurpose"
    | "inbox";
  itemId?: string | null;
  resultItemId?: string | null;
  sessionId?: string | null;
  label: string;
  status: "running" | "success" | "error" | "cancelled";
  stage: string;
  progress: number;
  partialText?: string;
  resultText?: string | null;
  hookTitle?: string | null;
  cheatSheet?: string | null;
  shotNotes?: string | null;
  caption?: string | null;
  reelGoal?: ReelGoal | null;
  series?: string | null;
  lintResult?: LintResult | null;
  hooks?: HookVariant[] | null;
  error?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

// --- Reels Montage ---
export interface ReelConfig {
  language?: string;
  whisper_model?: string;
  cut?: {
    noise_db?: number;
    min_silence?: number;
    pad?: number;
    clicks?: boolean;
    click_db?: number;
    click_quiet_db?: number;
    drop?: string[];
  };
  zoom?: {
    punch?: number;
    switch_on_gap?: number;
    face_y?: number;
    face_pos?: number;
  };
  audio?: {
    enhance?: "deepfilternet" | "none";
    atten_lim?: number | null;
  };
  audio_chain?: string;
  captions?: {
    size?: number;
    weight?: number;
    stroke?: number;
    uppercase?: boolean;
    max_words?: number;
    max_chars?: number;
    max_width?: number;
    center_y?: number;
    color?: string;
    active_color?: string;
  };
  title?: {
    size?: number;
    weight?: number;
    top?: number;
    pad_x?: number;
    pad_y?: number;
    radius?: number;
    bg?: [number, number, number, number];
    color?: string;
  };
  fixes?: Record<string, string>;
  cta?: {
    file: string;
    at_phrase: string;
    hide_captions?: boolean;
  } | null;
}

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
  probability?: number;
}

export interface TranscriptSegment {
  id?: number;
  start: number;
  end: number;
  text: string;
  words?: TranscriptWord[];
}

export interface ReelTranscript {
  text: string;
  segments: TranscriptSegment[];
}

export interface ReelProjectSummary {
  slug: string;
  dirPath: string;
  itemId?: string | null;
  itemTitle?: string | null;
  itemStatus?: ContentStatus | null;
  hookTitle?: string;
  sourceVideos: string[];
  activeSource?: string | null;
  hasSdr: boolean;
  hasTranscript: boolean;
  hasOutput: boolean;
  outputVideo?: string | null;
  coverImage?: string | null;
  sheetImage?: string | null;
  latestJob?: ReelJob | null;
  updatedAt: string;
}

export interface ReelProjectDetail extends ReelProjectSummary {
  globalConfig: ReelConfig;
  localConfig: ReelConfig;
  mergedConfig: ReelConfig;
  transcript: ReelTranscript | null;
  jobs: ReelJob[];
  revisions: ReelRevision[];
}

export interface ReelJob {
  id: string;
  itemId?: string | null;
  reelDir: string;
  sourceVideo: string;
  step: "transcribe" | "render";
  status: "queued" | "running" | "success" | "error";
  progress: number;
  currentStage: string;
  titleText: string;
  outputVideo?: string | null;
  coverImage?: string | null;
  sheetImage?: string | null;
  durationBefore?: number | null;
  durationAfter?: number | null;
  logs: string;
  error?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

export interface ReelRevision {
  id: string;
  itemId?: string | null;
  reelDir: string;
  feedbackText: string;
  screenshotPath?: string | null;
  configDiff?: Record<string, unknown> | null;
  status: "pending" | "applied" | "rendered" | "error";
  aiSummary?: string | null;
  jobId?: string | null;
  createdAt: string;
}

export interface IntakeScanCandidate {
  fileName: string;
  filePath: string;
  sourceLocation: "downloads" | "workspace_root" | "reels_unmatched";
  sizeBytes: number;
  modifiedAt: string;
  suggestedItemId?: string | null;
  suggestedSlug?: string | null;
}

export const CONTENT_STATUS_LABELS: Record<ContentStatus, string> = {
  idea: "Идея",
  script: "Сценарий",
  draft: "Черновик",
  filmed: "Снято",
  edited: "Смонтировано",
  moderation: "На модерации",
  scheduled: "В отложке",
  published: "Опубликовано",
};

export const TG_ROLE_LABELS: Record<TgPostRole, string> = {
  for_you: "Для вас (охват)",
  diary: "Дневник (для своих)",
};

export const REEL_GOAL_LABELS: Record<ReelGoal, string> = {
  reach: "Охват (60%)",
  trust: "Доверие (30%)",
  convert: "Продукт / ТГ (10%)",
};

export const REEL_GOAL_SHORT: Record<ReelGoal, string> = {
  reach: "Охват",
  trust: "Доверие",
  convert: "Продукт",
};

export const REEL_FORMAT_LABELS: Record<ReelFormat, string> = {
  story: "Байка / случай",
  contrast: "Контраст",
  kitchen: "Разбор кухни",
  skit: "Скетч / IT-жиза",
  replica: "Короткая реплика",
};

export const ARTICLE_PLATFORM_LABELS: Record<ArticlePlatform, string> = {
  habr: "Habr",
  vc: "VC.ru",
};

export const ARTICLE_GOAL_LABELS: Record<ArticleGoal, string> = {
  useful: "Польза (без рекламы)",
  case: "Кейс + нативка",
  native_promo: "Запуск / Трибуна",
};

export const ARTICLE_GOAL_SHORT: Record<ArticleGoal, string> = {
  useful: "Польза",
  case: "Кейс",
  native_promo: "Запуск",
};

export const HABR_FORMAT_LABELS: Record<HabrFormat, string> = {
  "": "Не указан",
  post: "Пост",
  tutorial: "Туториал",
  analytics: "Аналитика",
  report: "Репортаж",
  digest: "Дайджест",
  interview: "Интервью",
  faq: "FAQ",
  opinion: "Мнение",
  review: "Обзор",
  retrospective: "Ретроспектива",
  roadmap: "Роадмэп",
  case: "Кейс",
};

export const HABR_DIFFICULTY_LABELS: Record<HabrDifficulty, string> = {
  "": "Не указан",
  easy: "Простой",
  medium: "Средний",
  hard: "Сложный",
};

export const HABR_AUDIENCES: string[] = [
  "AI и ML",
  "Бэкенд-разработка",
  "Фронтенд-разработка",
  "Информационная безопасность",
  "DevOps и администрирование",
  "Менеджмент",
  "Дизайн",
  "Маркетинг",
  "Мобильная разработка",
  "Разработка игр",
  "Тестирование и QA",
  "Научпоп",
];

export const SPEECH_RATE_WPS = 2.4;
