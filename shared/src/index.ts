export type ContentType = "tg" | "reel" | "article" | "threads";

export type FunnelStage = "awareness" | "trust" | "conversion";

export type CampaignRole = "hub" | "spoke";

export type CampaignStatus = "draft" | "active" | "completed" | "archived";

export type GoalStatus = "active" | "achieved" | "paused";

export type ContentMetricRating = "hit" | "ok" | "miss";

export const DEFAULT_PROJECT_ID = "default";

export const FUNNEL_STAGE_LABELS: Record<FunnelStage, string> = {
  awareness: "Охват",
  trust: "Доверие",
  conversion: "Конверсия",
};

export const FUNNEL_STAGE_SHORT: Record<FunnelStage, string> = {
  awareness: "Охват",
  trust: "Доверие",
  conversion: "Конверсия",
};

export const CAMPAIGN_ROLE_LABELS: Record<CampaignRole, string> = {
  hub: "Ядро",
  spoke: "Спица",
};

export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: "Черновик",
  active: "Активна",
  completed: "Завершена",
  archived: "Архив",
};

export const CHANNEL_LABELS: Record<ContentType, string> = {
  tg: "Telegram",
  reel: "Reels",
  article: "Статьи",
  threads: "Threads",
};

export const CONTENT_METRIC_RATING_LABELS: Record<ContentMetricRating, string> = {
  hit: "Зашло",
  ok: "Норм",
  miss: "Мимо",
};

export type ProjectChannelRoles = Partial<Record<ContentType, FunnelStage>>;

export interface ProjectChannelCadence {
  days: number[]; // 1=Mon .. 7=Sun
  time?: string;  // "10:00"
}

export type ProjectCadence = Partial<Record<ContentType, ProjectChannelCadence>>;

export interface ProjectSettings {
  tgChannel?: string;
  tgBotToken?: string;
  reelsDir?: string;
  seriesPresets?: string[];
  styleNotes?: string;
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  emoji: string;
  color: string;
  description: string;
  audience: string;
  contentTilt: string;
  toneOfVoice: string;
  enabledChannels: ContentType[];
  channelRoles: ProjectChannelRoles;
  cadence: ProjectCadence;
  settings: ProjectSettings;
  isArchived: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectInput {
  id?: string;
  slug?: string;
  name: string;
  emoji?: string;
  color?: string;
  description?: string;
  audience?: string;
  contentTilt?: string;
  toneOfVoice?: string;
  enabledChannels?: ContentType[];
  channelRoles?: ProjectChannelRoles;
  cadence?: ProjectCadence;
  settings?: ProjectSettings;
  starterPillars?: Array<{ title: string; emoji?: string; description?: string; targetShare?: number }>;
}

export interface UpdateProjectInput {
  name?: string;
  emoji?: string;
  color?: string;
  description?: string;
  audience?: string;
  contentTilt?: string;
  toneOfVoice?: string;
  enabledChannels?: ContentType[];
  channelRoles?: ProjectChannelRoles;
  cadence?: ProjectCadence;
  settings?: ProjectSettings;
  isArchived?: boolean;
  sortOrder?: number;
}

export interface ProjectGoal {
  id: string;
  projectId: string;
  title: string;
  metricLabel: string;
  targetValue: number;
  currentValue: number;
  deadline?: string | null;
  status: GoalStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectGoalInput {
  title: string;
  metricLabel?: string;
  targetValue?: number;
  currentValue?: number;
  deadline?: string | null;
  status?: GoalStatus;
}

export interface UpdateProjectGoalInput {
  title?: string;
  metricLabel?: string;
  targetValue?: number;
  currentValue?: number;
  deadline?: string | null;
  status?: GoalStatus;
}

export interface Campaign {
  id: string;
  projectId: string;
  goalId?: string | null;
  title: string;
  objective: string;
  coreMessage: string;
  targetCta: string;
  color: string;
  status: CampaignStatus;
  startDate?: string | null;
  endDate?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCampaignInput {
  goalId?: string | null;
  title: string;
  objective?: string;
  coreMessage?: string;
  targetCta?: string;
  color?: string;
  status?: CampaignStatus;
  startDate?: string | null;
  endDate?: string | null;
}

export interface UpdateCampaignInput {
  goalId?: string | null;
  title?: string;
  objective?: string;
  coreMessage?: string;
  targetCta?: string;
  color?: string;
  status?: CampaignStatus;
  startDate?: string | null;
  endDate?: string | null;
}

export interface ContentMetric {
  itemId: string;
  projectId: string;
  views?: number | null;
  reactions?: number | null;
  comments?: number | null;
  shares?: number | null;
  clicks?: number | null;
  leads?: number | null;
  rating?: ContentMetricRating | null;
  takeaway: string;
  recordedAt: string;
}

export interface UpsertContentMetricInput {
  views?: number | null;
  reactions?: number | null;
  comments?: number | null;
  shares?: number | null;
  clicks?: number | null;
  leads?: number | null;
  rating?: ContentMetricRating | null;
  takeaway?: string;
}

export interface ProposedCampaignStep {
  order: number;
  title: string;
  type: ContentType;
  funnelStage: FunnelStage;
  campaignRole: CampaignRole;
  topicId?: string;
  dayOffset?: number;
  date?: string | null;
  platform?: ArticlePlatform | null;
  role?: TgPostRole | null;
  format?: ReelFormat | null;
  threadsGoal?: ThreadsGoal | null;
  threadsFormat?: ThreadsFormat | null;
  summary: string;
  hookOrDraft?: string;
  cta?: string;
}

export interface ProposedCampaign {
  title: string;
  objective: string;
  coreMessage: string;
  targetCta: string;
  color?: string;
  goalId?: string | null;
  steps: ProposedCampaignStep[];
}

export interface StrategySummary {
  projectId: string;
  funnelCounts: Record<FunnelStage, number>;
  channelCounts: Record<ContentType, number>;
  pillarStats: Array<{
    topicId: string;
    title: string;
    emoji: string;
    targetShare: number | null;
    activeCount: number;
    publishedCount: number;
  }>;
  activeCampaignsCount: number;
  orphanActiveItemsCount: number;
  publishedCount: number;
  metricsTotals: {
    trackedItems: number;
    views: number;
    reactions: number;
    clicks: number;
    leads: number;
    hits: number;
  };
  hints: string[];
}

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
  projectId: string;
  isGlobal: boolean;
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

export type ThreadsGoal = "reach" | "trust" | "convert";

export type ThreadsFormat =
  | "single"
  | "chain"
  | "take"
  | "question"
  | "build_in_public"
  | "long_note";

export interface ThreadsReplySuggestion {
  angle: string;
  reply: string;
  why: string;
}

export interface ContentLink {
  label: string;
  url: string;
}

export interface Topic {
  id: string;
  projectId: string;
  title: string;
  emoji: string;
  description?: string;
  targetShare?: number | null;
  sortOrder: number;
}

export interface ContentItem {
  id: string;
  projectId: string;
  topicId: string;
  campaignId?: string | null;
  campaignOrder?: number | null;
  campaignRole?: CampaignRole | null;
  funnelStage?: FunnelStage | null;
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
  threadsGoal?: ThreadsGoal | null;
  threadsFormat?: ThreadsFormat | null;
  threadsTopicTag?: string;
  threadsReply?: string;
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
  inPlan?: boolean; // false = spontaneous reel ("Без плана"), hidden from Plan until promoted
  createdAt: string;
  updatedAt: string;
}

export interface CreateContentItemInput {
  id?: string;
  projectId?: string;
  topicId: string;
  campaignId?: string | null;
  campaignOrder?: number | null;
  campaignRole?: CampaignRole | null;
  funnelStage?: FunnelStage | null;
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
  threadsGoal?: ThreadsGoal | null;
  threadsFormat?: ThreadsFormat | null;
  threadsTopicTag?: string;
  threadsReply?: string;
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
  inPlan?: boolean;
}

export interface UpdateContentItemInput {
  projectId?: string;
  topicId?: string;
  campaignId?: string | null;
  campaignOrder?: number | null;
  campaignRole?: CampaignRole | null;
  funnelStage?: FunnelStage | null;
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
  threadsGoal?: ThreadsGoal | null;
  threadsFormat?: ThreadsFormat | null;
  threadsTopicTag?: string;
  threadsReply?: string;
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
  inPlan?: boolean;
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
  threadsStylePath: string;
  articleStylePath: string;
  reelDirectorPath: string;
  reelEditorPath: string;
  aiProvider: AiProviderId;
  agyBinary: string;
  agyModel: string;
  agyEffort: string;
  codexBinary: string;
  codexModel: string;
  codexEffort: string;
  tgPublishMode: TgPublishMode;
  tgChannel: string;
  tgBotToken: string;
  tgApiId: string;
  tgApiHash: string;
  autoExportPlanJs: boolean;
}

export interface ProviderModelOption {
  id: string;
  label: string;
  defaultEffort?: string;
  supportedEfforts: string[];
}

export interface ProviderModelsResponse {
  provider: AiProviderId;
  models: ProviderModelOption[];
  defaultEfforts: string[];
  cliDefaultModel?: string;
  cliDefaultEffort?: string;
  source: "codex-cache" | "agy-cli" | "fallback";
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
  threadsGoal?: ThreadsGoal | null;
  threadsFormat?: ThreadsFormat | null;
  threadsTopicTag?: string;
  summary: string;
  draftOrHook: string;
  notes?: string;
  pairWith?: ContentType | null;
  addedItemId?: string | null;
}

export interface InboxEntry {
  id: string;
  projectId: string;
  rawText: string;
  source: "text" | "voice";
  audioPath?: string | null;
  ideas: ParsedIdea[];
  status: "new" | "processed" | "archived";
  createdAt: string;
}

// --- AI Agent Chat ---
export type ChatScope = "inbox" | "tg" | "threads" | "script" | "montage" | "plan" | "article" | "strategy";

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
  projectId?: string;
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
  threadsAutoHumanize?: boolean;
  threadsExtraPrompt?: string;
}

export interface AgentBackgroundJob {
  id: string;
  kind:
    | "chat"
    | "tg_pipeline"
    | "tg_refine"
    | "tg_hooks"
    | "threads_pipeline"
    | "threads_refine"
    | "threads_hooks"
    | "threads_replies"
    | "reel_script_pipeline"
    | "reel_script_refine"
    | "reel_script_hooks"
    | "reel_analyze"
    | "reel_auto_produce"
    | "reel_compose"
    | "article_pipeline"
    | "article_refine"
    | "article_titles"
    | "article_publish_meta"
    | "article_illustrations"
    | "repurpose"
    | "inbox"
    | "strategy_chain"
    | "strategy_review";
  itemId?: string | null;
  resultItemId?: string | null;
  reelSlug?: string | null;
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
  threadsTopicTag?: string | null;
  threadsReply?: string | null;
  threadsReplies?: ThreadsReplySuggestion[] | null;
  lintResult?: LintResult | null;
  hooks?: HookVariant[] | null;
  error?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

// --- Reels Montage ---
export type ReelOverlayMode = "card" | "fullscreen";

export interface ReelOverlay {
  id: string;
  file: string; // relative path inside reel folder, e.g. "overlays/ov-1.png"
  at_phrase?: string;
  to_phrase?: string;
  start_sec?: number;
  duration?: number; // seconds, default 3.5
  mode?: ReelOverlayMode;
  label?: string;
  hide_captions?: boolean;
}

export type ReelSuggestionKind = "cut" | "screenshot" | "framing" | "pacing" | "hook_tip";
export type ReelSuggestionStatus = "open" | "applied" | "dismissed";

export interface ReelEditorialSuggestion {
  id: string;
  kind: ReelSuggestionKind;
  title: string;
  reason: string;
  phrase?: string | null;
  screenshotIdea?: string | null;
  overlayMode?: ReelOverlayMode | null;
  durationSec?: number | null;
  configPatch?: Record<string, unknown> | null;
  status: ReelSuggestionStatus;
  appliedOverlayId?: string | null;
}

export interface ReelAnalysis {
  id: string;
  reelDir: string;
  itemId?: string | null;
  summary: string;
  suggestedTitle: string;
  suggestedCaption: string;
  hookAssessment: string;
  visualNotes: string;
  autoFixes: Record<string, string>;
  suggestions: ReelEditorialSuggestion[];
  createdAt: string;
  updatedAt: string;
}

export interface ReelComposeClip {
  source: string;
  start: number;
  end: number;
  reason?: string;
}

export interface ReelComposePlan {
  strategy: string;
  primarySource?: string;
  clips: ReelComposeClip[];
  sources: string[];
  outputSource: string;
  updatedAt: string;
}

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
  overlays?: ReelOverlay[];
  compose?: ReelComposePlan | null;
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
  inPlan?: boolean;
  hookTitle?: string;
  sourceVideos: string[];
  activeSource?: string | null;
  hasSdr: boolean;
  hasTranscript: boolean;
  hasOutput: boolean;
  outputVideo?: string | null;
  coverImage?: string | null;
  sheetImage?: string | null;
  sourceSheetImage?: string | null;
  latestJob?: ReelJob | null;
  updatedAt: string;
}

export interface ReelProjectDetail extends ReelProjectSummary {
  globalConfig: ReelConfig;
  localConfig: ReelConfig;
  mergedConfig: ReelConfig;
  transcript: ReelTranscript | null;
  analysis?: ReelAnalysis | null;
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

export const THREADS_GOAL_LABELS: Record<ThreadsGoal, string> = {
  reach: "Охват и дискуссия (55%)",
  trust: "Доверие и закулисье (30%)",
  convert: "Продукт / мост в ТГ (15%)",
};

export const THREADS_GOAL_SHORT: Record<ThreadsGoal, string> = {
  reach: "Охват",
  trust: "Доверие",
  convert: "Продукт",
};

export const THREADS_FORMAT_LABELS: Record<ThreadsFormat, string> = {
  single: "Пост (≤500)",
  chain: "Цепочка (тред)",
  take: "Острый тезис",
  question: "Вопрос / спор",
  build_in_public: "Закулисье",
  long_note: "Лонгрид-вложение",
};

export const THREADS_MAX_CHARS = 500;
export const THREADS_ATTACHMENT_MAX_CHARS = 10_000;
export const THREADS_TAG_MAX_CHARS = 50;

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

export const CHANNEL_STATUSES: Record<ContentType, ContentStatus[]> = {
  tg: ["idea", "draft", "scheduled", "published"],
  reel: ["idea", "script", "filmed", "edited", "scheduled", "published"],
  article: ["idea", "draft", "moderation", "scheduled", "published"],
  threads: ["idea", "draft", "scheduled", "published"],
};

export function inferFunnelStage(item: {
  type: ContentType;
  funnelStage?: FunnelStage | null;
  role?: TgPostRole | null;
  reelGoal?: ReelGoal | null;
  articleGoal?: ArticleGoal | null;
  threadsGoal?: ThreadsGoal | null;
}): FunnelStage {
  if (
    item.funnelStage === "awareness" ||
    item.funnelStage === "trust" ||
    item.funnelStage === "conversion"
  ) {
    return item.funnelStage;
  }
  if (item.type === "reel") {
    if (item.reelGoal === "convert") return "conversion";
    if (item.reelGoal === "trust") return "trust";
    return "awareness";
  }
  if (item.type === "threads") {
    if (item.threadsGoal === "convert") return "conversion";
    if (item.threadsGoal === "trust") return "trust";
    return "awareness";
  }
  if (item.type === "article") {
    if (item.articleGoal === "native_promo") return "conversion";
    if (item.articleGoal === "case") return "trust";
    return "awareness";
  }
  if (item.role === "diary") return "trust";
  return "awareness";
}

// ============================================================================
// Local UI / UX Analytics
// ============================================================================

export type UiEventType = "nav" | "click" | "shortcut";

export interface UiEventInput {
  sessionId: string;
  eventType: UiEventType;
  screen: string;
  target: string;
  label?: string;
  meta?: Record<string, unknown>;
  createdAt?: string;
}

export interface UiScreenUsage {
  screen: string;
  label: string;
  visits: number;
  clicks: number;
  total: number;
  sharePct: number;
  lastUsedAt: string | null;
}

export interface UiTargetUsage {
  screen: string;
  target: string;
  label: string;
  eventType: UiEventType;
  count: number;
  lastUsedAt: string;
}

export interface UiDailyActivity {
  day: string;
  events: number;
  clicks: number;
}

export interface UiAnalyticsSummary {
  days: number;
  totalEvents: number;
  totalClicks: number;
  totalNavs: number;
  totalShortcuts: number;
  sessionsCount: number;
  activeDays: number;
  byScreen: UiScreenUsage[];
  unusedScreens: Array<{ screen: string; label: string }>;
  topTargets: UiTargetUsage[];
  rareTargets: UiTargetUsage[];
  dailyActivity: UiDailyActivity[];
  recentEvents: Array<{
    id: number;
    eventType: UiEventType;
    screen: string;
    target: string;
    label: string;
    createdAt: string;
  }>;
}
