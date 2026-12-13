import type {
  AgentBackgroundJob,
  AgentRunLog,
  AgentStreamEvent,
  ArticleAsset,
  ArticleGoal,
  ArticlePlatform,
  AuthorMemoryItem,
  Campaign,
  ChatAttachment,
  ChatScope,
  ChatSession,
  ContentItem,
  ContentMetric,
  CreateCampaignInput,
  CreateContentItemInput,
  CreateProjectGoalInput,
  CreateProjectInput,
  InboxEntry,
  IntakeScanCandidate,
  LintResult,
  MemoryCategory,
  ParsedIdea,
  PipelineConfig,
  PostVersion,
  Project,
  ProjectGoal,
  ProposedCampaign,
  ProviderStatus,
  PublisherDraftResponse,
  PublisherPlatform,
  PublisherStatusResponse,
  ReelConfig,
  ReelJob,
  ReelProjectDetail,
  ReelProjectSummary,
  ReelRevision,
  ScheduledTgPost,
  StrategySummary,
  StudioSettings,
  TelegramPublishResponse,
  TelegramStatusResponse,
  TgPublishMode,
  ThreadsFormat,
  ThreadsGoal,
  Topic,
  UpdateCampaignInput,
  UpdateContentItemInput,
  UpdateProjectGoalInput,
  UpdateProjectInput,
  UpsertContentMetricInput,
  VcCommentsPolicy,
} from "@studio/shared";

declare global {
  interface Window {
    studioNative?: {
      isElectron: boolean;
      revealInFinder: (targetPath: string) => Promise<void>;
      pickDirectory: (defaultPath?: string) => Promise<string | null>;
      pickVideoFile: (defaultPath?: string) => Promise<string | null>;
      readClipboardImage?: () => Promise<{
        dataUrl: string;
        width: number;
        height: number;
      } | null>;
      writeClipboardImage?: (
        filePath: string,
      ) => Promise<{ ok: boolean; error?: string }>;
      platform: string;
    };
  }
}

export interface HealthResponse {
  ok: true;
  dbPath: string;
  version: string;
}

export interface PlanResponse {
  topics: Topic[];
  items: ContentItem[];
  lastSyncedAt: string | null;
}

export interface GlobalFixesResponse {
  fixes: Record<string, string>;
  configPath: string;
}

export interface StudioDocsResponse {
  geminiMd: string;
  tgStyle: string;
  threadsStyle: string;
  articleStyle: string;
  reelDirector: string;
  reelEditor: string;
}

export interface WeeklyPlanResponse {
  ideas: ParsedIdea[];
  rawResponse: string;
}

export type AgentAction =
  | "chat"
  | "draft_tg"
  | "draft_threads"
  | "draft_article"
  | "humanize"
  | "script_interview"
  | "script_hooks"
  | "script_assemble";

export interface SendAgentMessagePayload {
  content: string;
  action?: AgentAction;
  itemContext?: Record<string, unknown>;
  attachments?: ChatAttachment[];
}

export interface ReelJobStreamEvent {
  type: "log" | "progress" | "done" | "error";
  job: ReelJob;
  line?: string;
}

export type ReelMediaKind = "output" | "source" | "cover" | "sheet" | "revision";

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (
    init?.body &&
    !(init.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, {
    ...init,
    headers,
  });

  if (!res.ok) {
    let message = `Ошибка запроса (${res.status})`;
    let details: unknown;
    try {
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const body = (await res.json()) as { error?: string; message?: string };
        message = body.error || body.message || message;
        details = body;
      } else {
        const text = await res.text();
        if (text.trim()) message = text.trim();
      }
    } catch {
      // ignore parse failure
    }
    throw new ApiError(message, res.status, details);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const api = {
  // --- Health & Settings ---
  getHealth: () => request<HealthResponse>("/api/health"),

  getSettings: () => request<StudioSettings>("/api/settings"),

  updateSettings: (patch: Partial<StudioSettings>) =>
    request<StudioSettings>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  getGlobalFixes: () =>
    request<GlobalFixesResponse>("/api/settings/global-fixes"),

  updateGlobalFixes: (fixes: Record<string, string>) =>
    request<{ fixes: Record<string, string> }>("/api/settings/global-fixes", {
      method: "PUT",
      body: JSON.stringify({ fixes }),
    }),

  getDocs: () => request<StudioDocsResponse>("/api/settings/docs"),

  updateDoc: (
    key: "geminiMd" | "tgStyle" | "threadsStyle" | "articleStyle" | "reelDirector" | "reelEditor",
    content: string,
  ) =>
    request<{ ok: true; path: string }>("/api/settings/docs", {
      method: "PUT",
      body: JSON.stringify({ key, content }),
    }),

  getPipelineConfig: () => request<PipelineConfig>("/api/settings/pipeline"),

  updatePipelineConfig: (patch: Partial<PipelineConfig>) =>
    request<PipelineConfig>("/api/settings/pipeline", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  getAgentRuns: () => request<AgentRunLog[]>("/api/settings/agent-runs"),

  revealInFinder: (targetPath: string) =>
    request<{ ok: boolean }>("/api/settings/reveal", {
      method: "POST",
      body: JSON.stringify({ path: targetPath }),
    }),

  // --- Projects, Strategy, Campaigns, Goals & Metrics ---
  getProjects: (includeArchived = false) =>
    request<Project[]>(`/api/projects${includeArchived ? "?includeArchived=1" : ""}`),

  createProject: (input: CreateProjectInput) =>
    request<Project>("/api/projects", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateProject: (id: string, patch: UpdateProjectInput) =>
    request<Project>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteProject: (id: string) =>
    request<{ ok: true }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  getStrategySummary: (projectId: string) =>
    request<StrategySummary>(
      `/api/projects/${encodeURIComponent(projectId)}/strategy-summary`,
    ),

  getProjectGoals: (projectId: string) =>
    request<ProjectGoal[]>(`/api/projects/${encodeURIComponent(projectId)}/goals`),

  createProjectGoal: (projectId: string, input: CreateProjectGoalInput) =>
    request<ProjectGoal>(`/api/projects/${encodeURIComponent(projectId)}/goals`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateProjectGoal: (projectId: string, goalId: string, patch: UpdateProjectGoalInput) =>
    request<ProjectGoal>(
      `/api/projects/${encodeURIComponent(projectId)}/goals/${encodeURIComponent(goalId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),

  deleteProjectGoal: (projectId: string, goalId: string) =>
    request<{ ok: true }>(
      `/api/projects/${encodeURIComponent(projectId)}/goals/${encodeURIComponent(goalId)}`,
      { method: "DELETE" },
    ),

  getCampaigns: (projectId: string) =>
    request<Campaign[]>(`/api/projects/${encodeURIComponent(projectId)}/campaigns`),

  createCampaign: (projectId: string, input: CreateCampaignInput) =>
    request<Campaign>(`/api/projects/${encodeURIComponent(projectId)}/campaigns`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateCampaign: (projectId: string, campaignId: string, patch: UpdateCampaignInput) =>
    request<Campaign>(
      `/api/projects/${encodeURIComponent(projectId)}/campaigns/${encodeURIComponent(campaignId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),

  deleteCampaign: (projectId: string, campaignId: string) =>
    request<{ ok: true }>(
      `/api/projects/${encodeURIComponent(projectId)}/campaigns/${encodeURIComponent(campaignId)}`,
      { method: "DELETE" },
    ),

  applyProposedCampaign: (projectId: string, proposal: ProposedCampaign) =>
    request<{ campaign: Campaign; items: ContentItem[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/campaigns/apply-proposal`,
      {
        method: "POST",
        body: JSON.stringify(proposal),
      },
    ),

  getMetrics: (projectId: string) =>
    request<ContentMetric[]>(`/api/projects/${encodeURIComponent(projectId)}/metrics`),

  upsertMetric: (projectId: string, itemId: string, input: UpsertContentMetricInput) =>
    request<ContentMetric>(
      `/api/projects/${encodeURIComponent(projectId)}/metrics/${encodeURIComponent(itemId)}`,
      {
        method: "PUT",
        body: JSON.stringify(input),
      },
    ),

  proposeCampaignWithAi: (
    projectId: string,
    payload: { brief: string; goalId?: string | null; stepsCount?: number },
  ) =>
    request<{ proposal: ProposedCampaign; rawResponse: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/strategy/propose-chain`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  reviewMetricsWithAi: (projectId: string) =>
    request<{ review: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/strategy/review-metrics`,
      { method: "POST" },
    ),

  // --- Content Plan ---
  getPlan: (projectId?: string) =>
    request<PlanResponse>(
      `/api/plan${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
    ),

  createTopic: (input: {
    id?: string;
    projectId?: string;
    title: string;
    emoji?: string;
    description?: string;
    targetShare?: number | null;
  }) =>
    request<Topic>("/api/plan/topics", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateTopic: (
    id: string,
    patch: {
      title?: string;
      emoji?: string;
      description?: string;
      targetShare?: number | null;
      sortOrder?: number;
    },
  ) =>
    request<Topic>(`/api/plan/topics/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteTopic: (id: string) =>
    request<{ ok: true }>(`/api/plan/topics/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  createItem: (input: CreateContentItemInput) =>
    request<ContentItem>("/api/plan/items", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  getItem: (id: string) =>
    request<ContentItem>(`/api/plan/items/${encodeURIComponent(id)}`),

  updateItem: (id: string, patch: UpdateContentItemInput) =>
    request<ContentItem>(`/api/plan/items/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteItem: (id: string) =>
    request<{ ok: true }>(`/api/plan/items/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  importPlanJs: () =>
    request<{ importedTopics: number; importedItems: number }>(
      "/api/plan/import-js",
      { method: "POST" },
    ),

  exportPlanJs: () =>
    request<{ ok: true; path: string; itemCount: number }>(
      "/api/plan/export-js",
      { method: "POST" },
    ),

  getPostVersions: (itemId: string) =>
    request<PostVersion[]>(
      `/api/plan/items/${encodeURIComponent(itemId)}/versions`,
    ),

  savePostVersion: (itemId: string, label: string, body?: string) =>
    request<{ version: PostVersion | null; versions: PostVersion[] }>(
      `/api/plan/items/${encodeURIComponent(itemId)}/versions`,
      {
        method: "POST",
        body: JSON.stringify({ label, body }),
      },
    ),

  restorePostVersion: (itemId: string, versionId: string) =>
    request<{ item: ContentItem; versions: PostVersion[] }>(
      `/api/plan/items/${encodeURIComponent(itemId)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: "POST" },
    ),

  // --- Anti-AI Linter ---
  checkLinter: (
    text: string,
    opts?: {
      platform?: ArticlePlatform | "threads";
      title?: string;
      threadsGoal?: ThreadsGoal | null;
      threadsFormat?: ThreadsFormat | null;
      threadsTopicTag?: string;
      threadsReply?: string;
    },
  ) =>
    request<LintResult>("/api/linter/check", {
      method: "POST",
      body: JSON.stringify({
        text,
        ...(opts?.platform ? { platform: opts.platform } : {}),
        ...(opts?.title ? { title: opts.title } : {}),
        ...(opts?.threadsGoal ? { threadsGoal: opts.threadsGoal } : {}),
        ...(opts?.threadsFormat ? { threadsFormat: opts.threadsFormat } : {}),
        ...(opts?.threadsTopicTag ? { threadsTopicTag: opts.threadsTopicTag } : {}),
        ...(opts?.threadsReply ? { threadsReply: opts.threadsReply } : {}),
      }),
    }),

  // --- Inbox & Voice ---
  getInbox: (projectId?: string) =>
    request<InboxEntry[]>(
      `/api/inbox${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
    ),

  createInboxEntry: (input: {
    projectId?: string;
    rawText: string;
    source?: "text" | "voice";
    audioPath?: string;
  }) =>
    request<InboxEntry>("/api/inbox", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  transcribeVoice: async (
    audioBlob: Blob,
    fileName = "voice.webm",
  ): Promise<{ text: string; audioPath: string }> => {
    const form = new FormData();
    form.append("audio", audioBlob, fileName);
    return request<{ text: string; audioPath: string }>(
      "/api/inbox/transcribe",
      {
        method: "POST",
        body: form,
      },
    );
  },

  analyzeInboxEntry: (id: string) =>
    request<InboxEntry>(`/api/inbox/${encodeURIComponent(id)}/analyze`, {
      method: "POST",
    }),

  promoteInboxIdea: (
    id: string,
    ideaIndex: number,
    overrides?: Partial<CreateContentItemInput>,
  ) =>
    request<{ entry: InboxEntry; item: ContentItem }>(
      `/api/inbox/${encodeURIComponent(id)}/promote`,
      {
        method: "POST",
        body: JSON.stringify({ ideaIndex, overrides }),
      },
    ),

  updateInboxEntry: (
    id: string,
    patch: {
      status?: "new" | "processed" | "archived";
      rawText?: string;
      ideas?: ParsedIdea[];
    },
  ) =>
    request<InboxEntry>(`/api/inbox/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteInboxEntry: (id: string) =>
    request<{ ok: true }>(`/api/inbox/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  promoteAllInboxIdeas: (entryId: string) =>
    request<{ entry: InboxEntry; items: ContentItem[] }>(
      `/api/inbox/${encodeURIComponent(entryId)}/promote-all`,
      { method: "POST" },
    ),

  generateWeeklyPlan: (focus?: string, projectId?: string) =>
    request<WeeklyPlanResponse>("/api/inbox/weekly-plan", {
      method: "POST",
      body: JSON.stringify({
        focus: focus?.trim() || undefined,
        projectId: projectId || undefined,
      }),
    }),

  // --- AI Agent ---
  getAgentStatus: () => request<ProviderStatus>("/api/agent/status"),

  getAgentJobs: () => request<AgentBackgroundJob[]>("/api/agent/jobs"),

  getAgentJob: (jobId: string) =>
    request<AgentBackgroundJob>(`/api/agent/jobs/${encodeURIComponent(jobId)}`),

  cancelAgentJob: (jobId: string) =>
    request<{ job: AgentBackgroundJob }>(
      `/api/agent/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: "POST" },
    ),

  getSessionActiveJob: (sessionId: string) =>
    request<{ running: boolean; job: AgentBackgroundJob | null }>(
      `/api/agent/sessions/${encodeURIComponent(sessionId)}/active`,
    ),

  runTgPipeline: (input: {
    itemId: string;
    ideaText?: string;
    title?: string;
    role?: "for_you" | "diary";
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/tg-pipeline", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runTgRefine: (input: {
    itemId: string;
    mode:
      | "shorter"
      | "livelier"
      | "stronger_hook"
      | "clean_slop"
      | "fill_clarifications"
      | "custom";
    instruction?: string;
    currentBody?: string;
    clarifications?: Array<{ question: string; answer: string }>;
    saveToMemory?: boolean;
  }) =>
    request<{ job: AgentBackgroundJob; learnedMemories?: AuthorMemoryItem[] }>(
      "/api/agent/tg-refine",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),

  runTgHooks: (input: {
    itemId: string;
    currentBody?: string;
    ideaText?: string;
    role?: "for_you" | "diary";
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/tg-hooks", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runReelScriptPipeline: (input: {
    itemId: string;
    ideaText?: string;
    title?: string;
    format?: "story" | "contrast" | "kitchen" | "skit" | "replica";
    reelGoal?: "reach" | "trust" | "convert";
    series?: string;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/reel-script-pipeline", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runReelScriptRefine: (input: {
    itemId: string;
    mode: "shorter" | "spoken" | "voice_test" | "fill_clarifications" | "custom";
    instruction?: string;
    currentBody?: string;
    clarifications?: Array<{ question: string; answer: string }>;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/reel-script-refine", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runReelScriptHooks: (input: {
    itemId: string;
    currentBody?: string;
    ideaText?: string;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/reel-script-hooks", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runThreadsPipeline: (input: {
    itemId: string;
    ideaText?: string;
    title?: string;
    threadsGoal?: ThreadsGoal;
    threadsFormat?: ThreadsFormat;
    threadsTopicTag?: string;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/threads-pipeline", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runThreadsRefine: (input: {
    itemId: string;
    mode:
      | "shorten"
      | "to_chain"
      | "livelier"
      | "discussion"
      | "less_promo"
      | "clarify"
      | "custom";
    instruction?: string;
    currentBody?: string;
    answers?: Record<string, string>;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/threads-refine", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runThreadsHooks: (input: { itemId: string; sourceText?: string }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/threads-hooks", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runThreadsReplies: (input: {
    projectId?: string;
    targetPost: string;
    goal?: string;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/threads-replies", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  repurposeItem: (
    itemId: string,
    targetType: "tg" | "reel" | "threads",
    reelGoal?: "reach" | "trust" | "convert",
    threadsGoal?: ThreadsGoal,
    threadsFormat?: ThreadsFormat,
  ) =>
    request<{ item: ContentItem; job: AgentBackgroundJob }>(
      "/api/agent/repurpose",
      {
        method: "POST",
        body: JSON.stringify({
          itemId,
          targetType,
          reelGoal,
          threadsGoal,
          threadsFormat,
        }),
      },
    ),

  testAgent: () =>
    request<{ ok: boolean; message: string; latencyMs?: number }>(
      "/api/agent/test",
      { method: "POST" },
    ),

  getAgentSessions: (scope?: ChatScope, itemId?: string, projectId?: string) => {
    const params = new URLSearchParams();
    if (scope) params.set("scope", scope);
    if (itemId) params.set("itemId", itemId);
    if (projectId) params.set("projectId", projectId);
    const qs = params.toString();
    return request<ChatSession[]>(`/api/agent/sessions${qs ? `?${qs}` : ""}`);
  },

  createAgentSession: (scope: ChatScope, itemId?: string, projectId?: string) =>
    request<ChatSession>("/api/agent/sessions", {
      method: "POST",
      body: JSON.stringify({ scope, itemId, projectId }),
    }),

  deleteAgentSession: (id: string) =>
    request<{ ok: true }>(`/api/agent/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  streamAgentMessage: async (
    sessionId: string,
    payload: SendAgentMessagePayload,
    onEvent: (event: AgentStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> => {
    const res = await fetch(
      `/api/agent/sessions/${encodeURIComponent(sessionId)}/message`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(payload),
        signal,
      },
    );

    if (!res.ok) {
      let msg = `Ошибка агента (${res.status})`;
      try {
        const errBody = (await res.json()) as { error?: string; message?: string };
        msg = errBody.error || errBody.message || msg;
      } catch {
        const text = await res.text().catch(() => "");
        if (text.trim()) msg = text.trim();
      }
      throw new ApiError(msg, res.status);
    }

    if (!res.body) {
      throw new ApiError("Сервер вернул пустой поток ответа", 500);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    const processChunk = (rawEvent: string) => {
      const lines = rawEvent.split(/\r?\n/);
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      const joined = dataLines.join("\n").trim();
      if (!joined || joined === "[DONE]") return;
      try {
        const parsed = JSON.parse(joined) as AgentStreamEvent;
        onEvent(parsed);
      } catch {
        // fallback if plain text data line
        onEvent({ type: "delta", text: joined });
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        if (part.trim()) processChunk(part);
      }
    }

    if (buffer.trim()) {
      processChunk(buffer);
    }
  },

  // --- Reels Montage ---
  getReels: () => request<ReelProjectSummary[]>("/api/reels"),

  scanReelIntake: () =>
    request<{ candidates: IntakeScanCandidate[] }>("/api/reels/intake/scan"),

  importReel: (payload: {
    filePath: string;
    itemId?: string;
    slug?: string;
    copyMode?: "move" | "copy";
  }) =>
    request<ReelProjectDetail>("/api/reels/intake/import", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  uploadReel: (
    file: File,
    options?: { itemId?: string; slug?: string },
  ): Promise<ReelProjectDetail> => {
    const form = new FormData();
    form.append("video", file);
    if (options?.itemId) form.append("itemId", options.itemId);
    if (options?.slug) form.append("slug", options.slug);
    return request<ReelProjectDetail>("/api/reels/intake/upload", {
      method: "POST",
      body: form,
    });
  },

  getReel: (slug: string) =>
    request<ReelProjectDetail>(`/api/reels/${encodeURIComponent(slug)}`),

  updateReelConfig: (
    slug: string,
    payload: { localConfig: ReelConfig; hookTitle?: string },
  ) =>
    request<ReelProjectDetail>(
      `/api/reels/${encodeURIComponent(slug)}/config`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    ),

  runReelJob: (
    slug: string,
    payload: {
      step: "transcribe" | "render";
      sourceVideo?: string;
      title?: string;
      noZoom?: boolean;
    },
  ) =>
    request<{ job: ReelJob }>(`/api/reels/${encodeURIComponent(slug)}/run`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getReelJob: (jobId: string) =>
    request<ReelJob>(`/api/reels/jobs/${encodeURIComponent(jobId)}`),

  streamReelJob: (
    jobId: string,
    onEvent: (event: ReelJobStreamEvent) => void,
    onError?: (err: Event) => void,
  ): (() => void) => {
    const es = new EventSource(
      `/api/reels/jobs/${encodeURIComponent(jobId)}/stream`,
    );

    const handleMessage = (ev: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(ev.data) as ReelJobStreamEvent;
        onEvent(parsed);
        if (parsed.type === "done" || parsed.type === "error") {
          es.close();
        }
      } catch {
        // ignore malformed frame
      }
    };

    es.onmessage = handleMessage;
    es.addEventListener("log", handleMessage as EventListener);
    es.addEventListener("progress", handleMessage as EventListener);
    es.addEventListener("done", handleMessage as EventListener);
    es.addEventListener("error", (ev) => {
      if (ev instanceof MessageEvent && ev.data) {
        handleMessage(ev);
      } else if (onError) {
        onError(ev);
      }
    });

    return () => {
      es.close();
    };
  },

  acceptReel: (slug: string) =>
    request<ReelProjectDetail>(
      `/api/reels/${encodeURIComponent(slug)}/accept`,
      { method: "POST" },
    ),

  reviseReel: (
    slug: string,
    payload: {
      feedbackText: string;
      screenshotDataUrl?: string;
      autoRerender?: boolean;
    },
  ) =>
    request<{
      revision: ReelRevision;
      job?: ReelJob | null;
      detail: ReelProjectDetail;
    }>(`/api/reels/${encodeURIComponent(slug)}/revise`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  mediaUrl: (
    slug: string,
    kind: ReelMediaKind,
    file?: string,
    cacheBust?: string | number,
  ): string => {
    const params = new URLSearchParams();
    if (file) params.set("file", file);
    if (cacheBust !== undefined && cacheBust !== "") {
      params.set("v", String(cacheBust));
    }
    const qs = params.toString();
    return `/api/reels/${encodeURIComponent(slug)}/media/${kind}${qs ? `?${qs}` : ""}`;
  },

  // --- Articles (Habr & VC.ru) ---
  getArticleAssets: (itemId: string) =>
    request<{ assets: ArticleAsset[]; assetsDir: string }>(
      `/api/articles/${encodeURIComponent(itemId)}/assets`,
    ),

  uploadArticleAssets: async (
    itemId: string,
    files: File[],
    caption?: string,
  ): Promise<{ added: ArticleAsset[]; assets: ArticleAsset[]; assetsDir: string }> => {
    const form = new FormData();
    for (const file of files) {
      form.append("files", file, file.name || "screenshot.png");
    }
    if (caption?.trim()) {
      form.append("caption", caption.trim());
    }
    return request<{ added: ArticleAsset[]; assets: ArticleAsset[]; assetsDir: string }>(
      `/api/articles/${encodeURIComponent(itemId)}/assets`,
      {
        method: "POST",
        body: form,
      },
    );
  },

  updateArticleAssetCaption: (itemId: string, assetId: string, caption: string) =>
    request<ArticleAsset>(
      `/api/articles/${encodeURIComponent(itemId)}/assets/${encodeURIComponent(assetId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ caption }),
      },
    ),

  deleteArticleAsset: (itemId: string, assetId: string) =>
    request<{ ok: true; assets: ArticleAsset[] }>(
      `/api/articles/${encodeURIComponent(itemId)}/assets/${encodeURIComponent(assetId)}`,
      { method: "DELETE" },
    ),

  openArticleAssetsFolder: (itemId: string) =>
    request<{ ok: true; assetsDir: string }>(
      `/api/articles/${encodeURIComponent(itemId)}/assets/open-folder`,
      { method: "POST" },
    ),

  runArticlePipeline: (payload: {
    itemId: string;
    ideaText?: string;
    title?: string;
    platform?: ArticlePlatform;
    articleGoal?: ArticleGoal;
    hubs?: string;
    generateIllustrations?: boolean;
    maxIllustrationRounds?: number;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/article-pipeline", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  runArticleRefine: (payload: {
    itemId: string;
    mode: "livelier" | "anti_promo" | "deeper" | "weave_assets" | "clarify" | "custom";
    instruction?: string;
    currentBody?: string;
    clarifications?: Array<{ question: string; answer: string }>;
    saveToMemory?: boolean;
  }) =>
    request<{ job: AgentBackgroundJob; learnedMemories?: AuthorMemoryItem[] }>(
      "/api/agent/article-refine",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  runArticleTitles: (payload: { itemId: string; currentBody?: string }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/article-titles", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  runArticlePublishMeta: (payload: {
    itemId: string;
    currentBody?: string;
    platform?: ArticlePlatform;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/article-publish-meta", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  runArticleIllustrations: (payload: {
    itemId: string;
    maxRounds?: number;
    maxImages?: number;
  }) =>
    request<{ job: AgentBackgroundJob }>("/api/agent/article-illustrations", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // --- Publisher (Local Playwright persistent session) ---
  getPublisherStatus: () => request<PublisherStatusResponse>("/api/publisher/status"),

  openPublisherLogin: (platform: PublisherPlatform) =>
    request<{ ok: true; url: string; message: string }>(
      `/api/publisher/${encodeURIComponent(platform)}/login`,
      { method: "POST" },
    ),

  createVcDraft: (payload: {
    itemId: string;
    subsite?: string;
    comments?: VcCommentsPolicy;
  }) =>
    request<PublisherDraftResponse>("/api/publisher/vc/draft", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // --- Author Memory ---
  getMemory: () => request<{ items: AuthorMemoryItem[] }>("/api/memory"),

  addMemory: (payload: { category: MemoryCategory; key: string; value: string }) =>
    request<{ item: AuthorMemoryItem; items: AuthorMemoryItem[] }>("/api/memory", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateMemory: (
    id: string,
    patch: { category?: MemoryCategory; key?: string; value?: string },
  ) =>
    request<{ item: AuthorMemoryItem; items: AuthorMemoryItem[] }>(
      `/api/memory/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),

  deleteMemory: (id: string) =>
    request<{ ok: true; items: AuthorMemoryItem[] }>(
      `/api/memory/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),

  // --- Telegram Autoposting (Bot API + MTProto) ---
  getTelegramStatus: () => request<TelegramStatusResponse>("/api/telegram/status"),

  testTelegramBot: (payload?: { token?: string; channel?: string }) =>
    request<{ ok: boolean; botUsername?: string; channelTitle?: string; message: string }>(
      "/api/telegram/bot/test",
      {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      },
    ),

  mtprotoSendCode: (payload: { phone: string; apiId?: string; apiHash?: string }) =>
    request<{ ok: true; message: string }>("/api/telegram/mtproto/send-code", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  mtprotoVerifyCode: (payload: { code: string; password?: string }) =>
    request<{ ok: boolean; needsPassword?: boolean; user?: string; message: string }>(
      "/api/telegram/mtproto/verify-code",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  testTelegramMtproto: (payload?: { channel?: string }) =>
    request<{ ok: boolean; user?: string; channelTitle?: string; message: string }>(
      "/api/telegram/mtproto/test",
      {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      },
    ),

  mtprotoLogout: () =>
    request<{ ok: true }>("/api/telegram/mtproto/logout", { method: "POST" }),

  publishToTelegram: (payload: {
    itemId?: string;
    text?: string;
    channel?: string;
    mode?: TgPublishMode;
    scheduleAt?: string | null;
  }) =>
    request<TelegramPublishResponse>("/api/telegram/publish", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getScheduledTgPosts: () =>
    request<{ items: ScheduledTgPost[] }>("/api/telegram/scheduled"),

  cancelScheduledTgPost: (id: string) =>
    request<{ ok: true; items: ScheduledTgPost[] }>(
      `/api/telegram/scheduled/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
};

export async function revealPath(targetPath: string): Promise<void> {
  if (window.studioNative?.revealInFinder) {
    await window.studioNative.revealInFinder(targetPath);
    return;
  }
  await api.revealInFinder(targetPath);
}
