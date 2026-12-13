import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  Download,
  Eye,
  FileText,
  Film,
  FolderOpen,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Star,
  Terminal,
  Trash2,
  Upload,
  Video,
  Volume2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import {
  CONTENT_STATUS_LABELS,
  type AgentBackgroundJob,
  type ContentItem,
  type IntakeScanCandidate,
  type ReelAnalysis,
  type ReelConfig,
  type ReelEditorialSuggestion,
  type ReelJob,
  type ReelOverlay,
  type ReelOverlayMode,
  type ReelProjectDetail,
  type ReelProjectSummary,
  type ReelRevision,
  type StudioSettings,
} from "@studio/shared";

interface StudioNativeBridge {
  isElectron?: boolean;
  revealInFinder?: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  pickDirectory?: (defaultPath?: string) => Promise<string | null>;
  pickVideoFile?: (defaultPath?: string) => Promise<string | null>;
  pickVideoFiles?: (defaultPath?: string) => Promise<string[]>;
}

function getStudioNative(): StudioNativeBridge | undefined {
  return (window as unknown as { studioNative?: StudioNativeBridge }).studioNative;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      if (data.error || data.message) {
        message = data.error || data.message || message;
      }
    } catch {
      const text = await res.text().catch(() => "");
      if (text) message = text.slice(0, 300);
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 Б";
  const units = ["Б", "КБ", "МБ", "ГБ"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  return `${value.toFixed(value >= 100 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatDuration(sec?: number | null): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  const rounded = Math.max(0, Math.round(sec));
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function basename(filePath?: string | null): string {
  if (!filePath) return "";
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/");
  return parts[parts.length - 1] || filePath;
}

function cloneConfig(config?: ReelConfig | null): ReelConfig {
  if (!config) return {};
  return JSON.parse(JSON.stringify(config)) as ReelConfig;
}

function normalizePhrase(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function isPhraseMatchedInSegment(segmentText: string, dropPhrase: string): boolean {
  const normDrop = normalizePhrase(dropPhrase);
  if (!normDrop) return false;
  const normSeg = normalizePhrase(segmentText);
  return normSeg === normDrop || normSeg.includes(normDrop);
}

function sourceLocationLabel(loc: IntakeScanCandidate["sourceLocation"]): string {
  switch (loc) {
    case "downloads":
      return "Загрузки";
    case "workspace_root":
      return "Корень";
    case "reels_unmatched":
      return "Папка рилсов";
  }
}

type MediaTab = "output" | "source" | "sheet" | "cover";
type RightTab = "review" | "overlays" | "revise" | "transcript" | "config";

const SUGGESTION_KIND_META: Record<
  ReelEditorialSuggestion["kind"],
  { label: string; badgeClass: string }
> = {
  cut: {
    label: "Вырезать",
    badgeClass: "border-rose-500/35 bg-rose-500/15 text-rose-200",
  },
  screenshot: {
    label: "Скриншот",
    badgeClass: "border-amber-400/35 bg-amber-400/15 text-amber-200",
  },
  framing: {
    label: "Кадр",
    badgeClass: "border-sky-500/35 bg-sky-500/15 text-sky-200",
  },
  pacing: {
    label: "Темп",
    badgeClass: "border-violet-500/35 bg-violet-500/15 text-violet-200",
  },
  hook_tip: {
    label: "На будущее",
    badgeClass: "border-slate-500/35 bg-slate-500/15 text-slate-300",
  },
};

interface CandidateBinding {
  itemId: string;
  slug: string;
  copyMode: "move" | "copy";
}

interface JobStreamEvent {
  type: "log" | "progress" | "done" | "error";
  job: ReelJob;
  line?: string;
}

export interface MontagePageProps {
  projectId?: string;
  initialSlug?: string | null;
  embedded?: boolean;
  linkedItem?: ContentItem | null;
  backgroundJobs?: AgentBackgroundJob[];
  onRefreshPlan?: () => Promise<void>;
  onRefreshJobs?: () => Promise<void>;
  onSelectItemId?: (itemId: string | null) => void;
  onOpenItem?: (itemId: string, tab: "plan" | "tg" | "script") => void;
}

export function MontagePage({
  projectId,
  initialSlug,
  embedded = false,
  linkedItem = null,
  backgroundJobs = [],
  onRefreshPlan,
  onRefreshJobs,
  onSelectItemId,
  onOpenItem,
}: MontagePageProps) {
  // Global lists & settings
  const [projects, setProjects] = useState<ReelProjectSummary[]>([]);
  const [projectFilter, setProjectFilter] = useState<"active" | "all">("all");
  const [reelItems, setReelItems] = useState<ContentItem[]>([]);
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [loadingProjects, setLoadingProjects] = useState(true);

  // Selected project
  const [selectedSlug, setSelectedSlug] = useState<string | null>(
    embedded ? null : (initialSlug ?? null),
  );
  const [detail, setDetail] = useState<ReelProjectDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Media viewer & tabs
  const [mediaTab, setMediaTab] = useState<MediaTab>("output");
  const [rightTab, setRightTab] = useState<RightTab>("revise");
  const [mediaCacheBust, setMediaCacheBust] = useState<number>(() => Date.now());
  const [selectedSourceVideo, setSelectedSourceVideo] = useState<string>("");

  // Intake state
  const [scanningIntake, setScanningIntake] = useState(false);
  const [intakeScannedOnce, setIntakeScannedOnce] = useState(false);
  const [candidates, setCandidates] = useState<IntakeScanCandidate[]>([]);
  const [candidateBindings, setCandidateBindings] = useState<Record<string, CandidateBinding>>({});
  const [importingPath, setImportingPath] = useState<string | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [uploadTargetItemId, setUploadTargetItemId] = useState<string>(linkedItem?.id ?? "");
  const [uploadTargetSlug, setUploadTargetSlug] = useState<string>("");
  const [autoProduceOnDrop, setAutoProduceOnDrop] = useState<boolean>(true);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const linkedItemRef = useRef<ContentItem | null>(linkedItem);
  linkedItemRef.current = linkedItem;

  // AI Editor review & screenshot overlays state
  const [analyzing, setAnalyzing] = useState(false);
  const [autoProducing, setAutoProducing] = useState(false);
  const [promotingToPlan, setPromotingToPlan] = useState(false);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const [suggestionBusyId, setSuggestionBusyId] = useState<string | null>(null);
  const [suggestionModes, setSuggestionModes] = useState<Record<string, ReelOverlayMode>>({});
  const [suggestionDurations, setSuggestionDurations] = useState<Record<string, number>>({});
  const [focusedSuggestionId, setFocusedSuggestionId] = useState<string | null>(null);
  const [showAppliedSuggestions, setShowAppliedSuggestions] = useState(false);
  const [showDismissedSuggestions, setShowDismissedSuggestions] = useState(false);
  const [rebuildModalOpen, setRebuildModalOpen] = useState(false);
  const [rebuildSelectedIds, setRebuildSelectedIds] = useState<string[]>([]);
  const [rebuildSubmitting, setRebuildSubmitting] = useState(false);
  const [addingTake, setAddingTake] = useState(false);
  const [composingTakes, setComposingTakes] = useState(false);
  const [composeInstruction, setComposeInstruction] = useState("");
  const [composePrimarySource, setComposePrimarySource] = useState("");
  const [takeDragOver, setTakeDragOver] = useState(false);
  const addTakeInputRef = useRef<HTMLInputElement | null>(null);
  const suggestionFileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingSuggestionRef = useRef<ReelEditorialSuggestion | null>(null);

  // Manual overlay composer
  const [ovImageDataUrl, setOvImageDataUrl] = useState<string | null>(null);
  const [ovAtPhrase, setOvAtPhrase] = useState("");
  const [ovStartSec, setOvStartSec] = useState("");
  const [ovDuration, setOvDuration] = useState(4);
  const [ovMode, setOvMode] = useState<ReelOverlayMode>("card");
  const [ovLabel, setOvLabel] = useState("");
  const [ovHideCaptions, setOvHideCaptions] = useState(false);
  const [overlayBusy, setOverlayBusy] = useState(false);
  const overlayFileInputRef = useRef<HTMLInputElement | null>(null);
  const prevBgRunningRef = useRef<boolean>(false);

  // Editable config & hook
  const [hookTitle, setHookTitle] = useState("");
  const [localConfig, setLocalConfig] = useState<ReelConfig>({});
  const [savingConfig, setSavingConfig] = useState(false);
  const [configDirty, setConfigDirty] = useState(false);

  // Revision composer
  const [feedbackText, setFeedbackText] = useState("");
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null);
  const [autoRerender, setAutoRerender] = useState(true);
  const [revising, setRevising] = useState(false);
  const [lastAiRevision, setLastAiRevision] = useState<ReelRevision | null>(null);
  const screenshotInputRef = useRef<HTMLInputElement | null>(null);

  // Transcript drop & local fixes helpers
  const [newDropPhrase, setNewDropPhrase] = useState("");
  const [newFixFrom, setNewFixFrom] = useState("");
  const [newFixTo, setNewFixTo] = useState("");
  const [selectedTranscriptText, setSelectedTranscriptText] = useState("");

  // Job execution & streaming
  const [activeJob, setActiveJob] = useState<ReelJob | null>(null);
  const [liveLogs, setLiveLogs] = useState<string>("");
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [runningStep, setRunningStep] = useState<"transcribe" | "render" | null>(null);
  const [accepting, setAccepting] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const logsEndRef = useRef<HTMLDivElement | null>(null);

  // Notifications
  const [toast, setToast] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(null);

  const showToast = useCallback((kind: "ok" | "err" | "info", text: string) => {
    setToast({ kind, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const closeJobStream = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => closeJobStream();
  }, [closeJobStream]);

  // Keep uploadTargetItemId synced with linkedItem when embedded
  useEffect(() => {
    if (linkedItem?.id) {
      setUploadTargetItemId(linkedItem.id);
    } else if (embedded) {
      setUploadTargetItemId("");
    }
  }, [linkedItem?.id, embedded]);

  // Active background auto-produce / AI analysis / multi-take compose job for current reel
  const activeBgReelJob = useMemo<AgentBackgroundJob | null>(() => {
    if (!detail?.slug) return null;
    const matching = backgroundJobs.filter(
      (j) =>
        (j.kind === "reel_auto_produce" ||
          j.kind === "reel_analyze" ||
          j.kind === "reel_compose") &&
        (j.reelSlug === detail.slug || (detail.itemId && j.itemId === detail.itemId))
    );
    return matching.find((j) => j.status === "running") ?? matching[0] ?? null;
  }, [backgroundJobs, detail?.slug, detail?.itemId]);

  const isBgReelRunning = activeBgReelJob?.status === "running";

  // Sync initialSlug / linkedItem prop changes against known projects
  useEffect(() => {
    if (initialSlug) {
      if (!embedded || projects.some((p) => p.slug === initialSlug)) {
        setSelectedSlug(initialSlug);
        return;
      }
    }
    if (linkedItem?.id && projects.length > 0) {
      const matched = projects.find((p) => p.itemId === linkedItem.id);
      if (matched) {
        setSelectedSlug(matched.slug);
      }
    }
  }, [initialSlug, linkedItem?.id, embedded, projects]);

  // Auto-populate hookTitle from linkedItem when detail.hookTitle is empty
  useEffect(() => {
    if (!detail || !linkedItem?.hookTitle?.trim()) return;
    if (detail.hookTitle?.trim()) return;
    if (detail.itemId && detail.itemId !== linkedItem.id) return;
    if (!configDirty) {
      setHookTitle(linkedItem.hookTitle.trim());
    }
  }, [detail, linkedItem?.id, linkedItem?.hookTitle, configDirty]);

  const loadProjects = useCallback(async (preferredSlug?: string | null) => {
    setLoadingProjects(true);
    try {
      const list = await apiJson<ReelProjectSummary[]>("/api/reels");
      setProjects(list);
      const hasActive = list.some((p) => p.itemStatus !== "published");
      if (hasActive && !preferredSlug) {
        setProjectFilter("active");
      }
      setSelectedSlug((prev) => {
        const target = preferredSlug ?? prev;
        if (target && list.some((p) => p.slug === target)) {
          return target;
        }
        const linked = linkedItemRef.current;
        if (linked?.id) {
          const matchedByItem = list.find((p) => p.itemId === linked.id);
          if (matchedByItem) return matchedByItem.slug;
        }
        const firstActive = list.find((p) => p.itemStatus !== "published");
        return firstActive?.slug ?? list[0]?.slug ?? null;
      });
    } catch (error) {
      showToast("err", `Не удалось загрузить проекты Reels: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoadingProjects(false);
    }
  }, [showToast]);

  const loadMeta = useCallback(async () => {
    try {
      const [planRes, settingsRes] = await Promise.all([
        apiJson<{ items: ContentItem[] }>("/api/plan"),
        apiJson<StudioSettings>("/api/settings"),
      ]);
      setReelItems(planRes.items.filter((it) => it.type === "reel"));
      setSettings(settingsRes);
    } catch {
      // non-fatal metadata
    }
  }, []);

  const syncDetailState = useCallback((next: ReelProjectDetail, keepMediaTab = false) => {
    setDetail(next);
    const linked = linkedItemRef.current;
    const fallbackHook =
      linked && (!next.itemId || next.itemId === linked.id)
        ? linked.hookTitle ?? ""
        : "";
    setHookTitle(next.hookTitle?.trim() ? next.hookTitle : fallbackHook);
    setLocalConfig(cloneConfig(next.localConfig));
    setConfigDirty(false);
    setSelectedSourceVideo(next.activeSource ?? next.sourceVideos[0] ?? "");
    setMediaCacheBust(Date.now());

    if (!keepMediaTab) {
      if (next.hasOutput) {
        setMediaTab("output");
      } else if (next.activeSource || next.sourceVideos.length > 0) {
        setMediaTab("source");
      } else {
        setMediaTab("output");
      }
    }

    const latest = next.latestJob ?? next.jobs[0] ?? null;
    if (latest) {
      setActiveJob(latest);
      setLiveLogs(latest.logs ?? "");
    } else {
      setActiveJob(null);
      setLiveLogs("");
    }
  }, []);

  const loadProjectDetail = useCallback(
    async (slug: string, keepMediaTab = false) => {
      setLoadingDetail(true);
      try {
      const loaded = await apiJson<ReelProjectDetail>(`/api/reels/${encodeURIComponent(slug)}`);
      syncDetailState(loaded, keepMediaTab);
      if (!keepMediaTab) {
        setRightTab(loaded.analysis ? "review" : "revise");
      }
      return loaded;
      } catch (error) {
        showToast("err", `Не удалось открыть проект «${slug}»: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      } finally {
        setLoadingDetail(false);
      }
    },
    [showToast, syncDetailState]
  );

  // Stream a job via EventSource
  const attachJobStream = useCallback(
    (job: ReelJob, slugForRefresh: string) => {
      closeJobStream();
      setActiveJob(job);
      setLiveLogs(job.logs ?? "");
      if (job.status === "running" || job.status === "queued") {
        setLogsExpanded(true);
      }

      if (job.status === "success" || job.status === "error") {
        return;
      }

      const es = new EventSource(`/api/reels/jobs/${encodeURIComponent(job.id)}/stream`);
      eventSourceRef.current = es;

      const handlePayload = (raw: string) => {
        try {
          const ev = JSON.parse(raw) as JobStreamEvent;
          if (ev.job) {
            setActiveJob(ev.job);
          }
          if (ev.line) {
            setLiveLogs((prev) => (prev ? `${prev}\n${ev.line}` : ev.line ?? ""));
          } else if (ev.job?.logs) {
            setLiveLogs(ev.job.logs);
          }
          if (ev.type === "done" || ev.job?.status === "success") {
            closeJobStream();
            setRunningStep(null);
            setMediaCacheBust(Date.now());
            showToast(
              "ok",
              ev.job.step === "transcribe"
                ? "Транскрипт готов"
                : "Ролик собран"
            );
            void loadProjects(slugForRefresh);
            void loadProjectDetail(slugForRefresh, ev.job.step === "transcribe");
            if (ev.job.step === "render") {
              setMediaTab("output");
            }
          } else if (ev.type === "error" || ev.job?.status === "error") {
            closeJobStream();
            setRunningStep(null);
            showToast("err", `Ошибка сборки: ${ev.job?.error || "проверьте логи"}`);
            void loadProjects(slugForRefresh);
            void loadProjectDetail(slugForRefresh, true);
          }
        } catch {
          // ignore malformed SSE chunk
        }
      };

      es.onmessage = (event) => handlePayload(event.data);
      es.addEventListener("log", (event) => handlePayload((event as MessageEvent<string>).data));
      es.addEventListener("progress", (event) => handlePayload((event as MessageEvent<string>).data));
      es.addEventListener("done", (event) => handlePayload((event as MessageEvent<string>).data));
      es.addEventListener("error", () => {
        // Fallback: check current job state once if connection drops
        if (es.readyState === EventSource.CLOSED) {
          closeJobStream();
          void apiJson<ReelJob>(`/api/reels/jobs/${encodeURIComponent(job.id)}`)
            .then((fresh) => {
              setActiveJob(fresh);
              setLiveLogs(fresh.logs ?? "");
              if (fresh.status === "success" || fresh.status === "error") {
                setRunningStep(null);
                void loadProjects(slugForRefresh);
                void loadProjectDetail(slugForRefresh, true);
              }
            })
            .catch(() => {});
        }
      });
    },
    [closeJobStream, loadProjectDetail, loadProjects, showToast]
  );

  // Initial load
  useEffect(() => {
    void loadProjects(initialSlug);
    void loadMeta();
  }, [initialSlug, loadMeta, loadProjects]);

  // Load detail when selectedSlug changes
  useEffect(() => {
    closeJobStream();
    setLastAiRevision(null);
    setSelectedTranscriptText("");
    setRebuildModalOpen(false);
    setShowAppliedSuggestions(false);
    setShowDismissedSuggestions(false);
    setComposeInstruction("");
    setComposePrimarySource("");
    if (!selectedSlug) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    void loadProjectDetail(selectedSlug).then((loaded) => {
      if (cancelled || !loaded) return;
      const latest = loaded.latestJob ?? loaded.jobs[0];
      if (latest && (latest.status === "running" || latest.status === "queued")) {
        attachJobStream(latest, loaded.slug);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSlug, closeJobStream, loadProjectDetail, attachJobStream]);

  // Auto-scroll live console logs
  useEffect(() => {
    if (logsExpanded && logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [liveLogs, logsExpanded]);

  // Refresh detail & projects automatically when background auto-produce / AI review finishes
  useEffect(() => {
    const wasRunning = prevBgRunningRef.current;
    prevBgRunningRef.current = isBgReelRunning;
    if (wasRunning && !isBgReelRunning && detail?.slug) {
      void loadProjects(detail.slug);
      void loadProjectDetail(detail.slug, true).then((fresh) => {
        if (fresh?.analysis) {
          setRightTab("review");
        }
        if (fresh?.hasOutput) {
          setMediaTab("output");
        }
      });
      void onRefreshPlan?.();
      if (activeBgReelJob?.status === "success") {
        showToast(
          "ok",
          activeBgReelJob.kind === "reel_analyze"
            ? "Разбор ИИ готов"
            : activeBgReelJob.kind === "reel_compose"
            ? "Дубли скомпонованы и ролик собран"
            : "Авто-монтаж и разбор готовы"
        );
      } else if (activeBgReelJob?.status === "error" && activeBgReelJob.error) {
        showToast("err", activeBgReelJob.error);
      }
    }
  }, [
    isBgReelRunning,
    detail?.slug,
    activeBgReelJob?.status,
    activeBgReelJob?.kind,
    activeBgReelJob?.error,
    loadProjects,
    loadProjectDetail,
    onRefreshPlan,
    showToast,
  ]);

  // Intake actions
  const handleScanIntake = async () => {
    setScanningIntake(true);
    try {
      const res = await apiJson<{ candidates: IntakeScanCandidate[] }>("/api/reels/intake/scan");
      setCandidates(res.candidates);
      setIntakeScannedOnce(true);
      const bindings: Record<string, CandidateBinding> = {};
      for (const c of res.candidates) {
        bindings[c.filePath] = {
          itemId: c.suggestedItemId ?? linkedItemRef.current?.id ?? "",
          slug: c.suggestedSlug ?? "",
          copyMode: "move",
        };
      }
      setCandidateBindings(bindings);
      if (res.candidates.length === 0) {
        showToast("info", "Новых видеофайлов в Загрузках и корне воркспейса не найдено.");
      } else {
        showToast("ok", `Найдено видеофайлов: ${res.candidates.length}`);
      }
    } catch (error) {
      showToast("err", `Ошибка сканирования: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setScanningIntake(false);
    }
  };

  const handleImportCandidate = async (
    candidate: IntakeScanCandidate,
    forceAutoProduce = false
  ) => {
    const binding = candidateBindings[candidate.filePath] ?? {
      itemId: candidate.suggestedItemId ?? "",
      slug: candidate.suggestedSlug ?? "",
      copyMode: "move" as const,
    };
    const shouldAuto = forceAutoProduce || autoProduceOnDrop;
    setImportingPath(candidate.filePath);
    try {
      const imported = await apiJson<ReelProjectDetail>("/api/reels/intake/import", {
        method: "POST",
        body: JSON.stringify({
          filePath: candidate.filePath,
          itemId: binding.itemId || undefined,
          slug: binding.slug.trim() || undefined,
          copyMode: binding.copyMode,
          spontaneous: !binding.itemId,
          projectId,
          autoProduce: shouldAuto,
        }),
      });
      setCandidates((prev) => prev.filter((c) => c.filePath !== candidate.filePath));
      await Promise.all([loadProjects(imported.slug), onRefreshPlan?.(), onRefreshJobs?.()]);
      if (imported.itemId) onSelectItemId?.(imported.itemId);
      setSelectedSlug(imported.slug);
      syncDetailState(imported);
      showToast(
        "ok",
        shouldAuto
          ? `Видео добавлено · запущен авто-монтаж и разбор ИИ`
          : `Видео импортировано в проект «${imported.slug}»`
      );
    } catch (error) {
      showToast("err", `Не удалось импортировать файл: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setImportingPath(null);
    }
  };

  const handleUploadFiles = async (files: File[]) => {
    const validFiles = files.filter((f) => f && f.size > 0);
    if (validFiles.length === 0) return;
    setUploadingFile(true);
    try {
      const form = new FormData();
      for (const file of validFiles) {
        form.append("videos", file);
      }
      if (uploadTargetItemId) {
        form.append("itemId", uploadTargetItemId);
      } else {
        form.append("spontaneous", "true");
      }
      if (projectId) form.append("projectId", projectId);
      if (uploadTargetSlug.trim()) form.append("slug", uploadTargetSlug.trim());
      if (autoProduceOnDrop) form.append("autoProduce", "true");

      const imported = await apiJson<ReelProjectDetail>("/api/reels/intake/upload", {
        method: "POST",
        body: form,
      });
      setUploadTargetSlug("");
      await Promise.all([loadProjects(imported.slug), onRefreshPlan?.(), onRefreshJobs?.()]);
      if (imported.itemId) onSelectItemId?.(imported.itemId);
      setSelectedSlug(imported.slug);
      syncDetailState(imported);
      showToast(
        "ok",
        validFiles.length > 1
          ? autoProduceOnDrop
            ? `Загружено ${validFiles.length} дубля · запущена компоновка и монтаж`
            : `Загружено ${validFiles.length} файла в проект`
          : autoProduceOnDrop
          ? `Видео «${validFiles[0].name}» загружено · запущен авто-монтаж`
          : `Загружен файл «${validFiles[0].name}»`
      );
    } catch (error) {
      showToast("err", `Ошибка загрузки видео: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setUploadingFile(false);
    }
  };

  const handlePickDiskVideo = async () => {
    const native = getStudioNative();
    if (native?.pickVideoFiles || native?.pickVideoFile) {
      const pickedPaths = native.pickVideoFiles
        ? await native.pickVideoFiles(settings?.downloadsDir)
        : await native.pickVideoFile!(settings?.downloadsDir).then((p) => (p ? [p] : []));
      if (pickedPaths && pickedPaths.length > 0) {
        setImportingPath(pickedPaths[0]);
        try {
          const imported = await apiJson<ReelProjectDetail>("/api/reels/intake/import", {
            method: "POST",
            body: JSON.stringify({
              filePaths: pickedPaths,
              itemId: uploadTargetItemId || undefined,
              slug: uploadTargetSlug.trim() || undefined,
              copyMode: "copy",
              spontaneous: !uploadTargetItemId,
              projectId,
              autoProduce: autoProduceOnDrop,
            }),
          });
          setUploadTargetSlug("");
          await Promise.all([loadProjects(imported.slug), onRefreshPlan?.(), onRefreshJobs?.()]);
          if (imported.itemId) onSelectItemId?.(imported.itemId);
          setSelectedSlug(imported.slug);
          syncDetailState(imported);
          showToast(
            "ok",
            pickedPaths.length > 1
              ? autoProduceOnDrop
                ? `Добавлено ${pickedPaths.length} дубля · запущена компоновка и монтаж`
                : `Добавлено ${pickedPaths.length} дубля`
              : autoProduceOnDrop
              ? `Видео «${basename(pickedPaths[0])}» добавлено · запущен авто-монтаж`
              : `Видео «${basename(pickedPaths[0])}» добавлено`
          );
        } catch (error) {
          showToast("err", `Ошибка импорта: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          setImportingPath(null);
        }
        return;
      }
      return;
    }
    uploadInputRef.current?.click();
  };

  const handleDropFiles = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      void handleUploadFiles(files);
    }
  };

  const handleAddTakesUpload = async (files: File[]) => {
    if (!detail) return;
    const validFiles = files.filter((f) => f && f.size > 0);
    if (validFiles.length === 0) return;
    setAddingTake(true);
    try {
      const form = new FormData();
      for (const file of validFiles) {
        form.append("videos", file);
      }
      form.append("slug", detail.slug);
      const updated = await apiJson<ReelProjectDetail>("/api/reels/intake/upload", {
        method: "POST",
        body: form,
      });
      await loadProjects(updated.slug);
      syncDetailState(updated, true);
      setMediaCacheBust(Date.now());
      showToast(
        "ok",
        validFiles.length > 1
          ? `Добавлено ${validFiles.length} дубля · нажмите «Скомпоновать»`
          : `Дубль «${validFiles[0].name}» добавлен · нажмите «Скомпоновать»`
      );
    } catch (error) {
      showToast(
        "err",
        `Не удалось добавить дубль: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setAddingTake(false);
    }
  };

  const handleAddTakesPick = async () => {
    if (!detail) return;
    const native = getStudioNative();
    if (native?.pickVideoFiles || native?.pickVideoFile) {
      const pickedPaths = native.pickVideoFiles
        ? await native.pickVideoFiles(settings?.downloadsDir)
        : await native.pickVideoFile!(settings?.downloadsDir).then((p) => (p ? [p] : []));
      if (!pickedPaths || pickedPaths.length === 0) return;
      setAddingTake(true);
      try {
        const updated = await apiJson<ReelProjectDetail>("/api/reels/intake/import", {
          method: "POST",
          body: JSON.stringify({
            filePaths: pickedPaths,
            slug: detail.slug,
            copyMode: "copy",
          }),
        });
        await loadProjects(updated.slug);
        syncDetailState(updated, true);
        setMediaCacheBust(Date.now());
        showToast(
          "ok",
          pickedPaths.length > 1
            ? `Добавлено ${pickedPaths.length} дубля · нажмите «Скомпоновать»`
            : `Дубль «${basename(pickedPaths[0])}» добавлен · нажмите «Скомпоновать»`
        );
      } catch (error) {
        showToast(
          "err",
          `Не удалось добавить дубль: ${error instanceof Error ? error.message : String(error)}`
        );
      } finally {
        setAddingTake(false);
      }
      return;
    }
    addTakeInputRef.current?.click();
  };

  const handleComposeTakes = async (effectivePrimary?: string) => {
    if (!detail) return;
    setComposingTakes(true);
    try {
      await apiJson<{ backgroundJob: AgentBackgroundJob; detail: ReelProjectDetail }>(
        `/api/reels/${encodeURIComponent(detail.slug)}/compose`,
        {
          method: "POST",
          body: JSON.stringify({
            primarySource: effectivePrimary || composePrimarySource || undefined,
            instruction: composeInstruction.trim() || undefined,
            autoRender: true,
          }),
        }
      );
      await onRefreshJobs?.();
      showToast("info", "Компоновка дублей и сборка ролика запущены в фоне...");
    } catch (error) {
      showToast(
        "err",
        `Не удалось запустить компоновку: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setComposingTakes(false);
    }
  };

  const handleDeleteTake = async (fileName: string) => {
    if (!detail) return;
    try {
      const res = await apiJson<{ detail: ReelProjectDetail }>(
        `/api/reels/${encodeURIComponent(detail.slug)}/sources/${encodeURIComponent(fileName)}`,
        { method: "DELETE" }
      );
      await loadProjects(res.detail.slug);
      syncDetailState(res.detail, true);
      setMediaCacheBust(Date.now());
      showToast("info", `Удалён файл «${fileName}»`);
    } catch (error) {
      showToast(
        "err",
        `Не удалось удалить файл: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  // Config updates
  const updateLocalConfig = useCallback((updater: (prev: ReelConfig) => ReelConfig) => {
    setLocalConfig((prev) => updater(cloneConfig(prev)));
    setConfigDirty(true);
  }, []);

  const handleSaveConfig = async (options?: {
    overrideConfig?: ReelConfig;
    overrideHook?: string;
    silent?: boolean;
  }): Promise<ReelProjectDetail | null> => {
    if (!detail) return null;
    setSavingConfig(true);
    try {
      const next = await apiJson<ReelProjectDetail>(
        `/api/reels/${encodeURIComponent(detail.slug)}/config`,
        {
          method: "PUT",
          body: JSON.stringify({
            localConfig: options?.overrideConfig ?? localConfig,
            hookTitle: options?.overrideHook ?? hookTitle,
          }),
        }
      );
      syncDetailState(next, true);
      if (!options?.silent) {
        showToast("ok", "Настройки монтажа сохранены");
      }
      return next;
    } catch (error) {
      showToast("err", `Не удалось сохранить настройки: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRunStep = async (step: "transcribe" | "render", saveFirst = false) => {
    if (!detail) return;
    if (saveFirst && configDirty) {
      const saved = await handleSaveConfig({ silent: true });
      if (!saved) return;
    }
    setRunningStep(step);
    try {
      const res = await apiJson<{ job: ReelJob }>(
        `/api/reels/${encodeURIComponent(detail.slug)}/run`,
        {
          method: "POST",
          body: JSON.stringify({
            step,
            sourceVideo: selectedSourceVideo || undefined,
            title: hookTitle,
          }),
        }
      );
      attachJobStream(res.job, detail.slug);
      showToast(
        "info",
        step === "transcribe" ? "Запущена транскрибация..." : "Запущена сборка ролика..."
      );
    } catch (error) {
      setRunningStep(null);
      showToast("err", `Не удалось запустить задачу: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleAccept = async () => {
    if (!detail) return;
    setAccepting(true);
    try {
      const updated = await apiJson<ReelProjectDetail>(
        `/api/reels/${encodeURIComponent(detail.slug)}/accept`,
        { method: "POST" }
      );
      syncDetailState(updated, true);
      await Promise.all([loadProjects(updated.slug), onRefreshPlan?.()]);
      showToast("ok", "Ролик принят. Статус: Смонтировано");
    } catch (error) {
      showToast("err", `Ошибка при принятии: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setAccepting(false);
    }
  };

  const handlePromoteToPlan = async () => {
    if (!detail?.itemId || promotingToPlan) return;
    setPromotingToPlan(true);
    try {
      await apiJson(`/api/plan/items/${encodeURIComponent(detail.itemId)}`, {
        method: "PATCH",
        body: JSON.stringify({ inPlan: true }),
      });
      await Promise.all([
        loadProjectDetail(detail.slug, true),
        loadProjects(detail.slug),
        onRefreshPlan?.(),
      ]);
      showToast("ok", "Добавлено в План");
    } catch (error) {
      showToast("err", `Не удалось добавить в План: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setPromotingToPlan(false);
    }
  };

  const handleStartAutoProduce = async () => {
    if (!detail) return;
    setAutoProducing(true);
    try {
      await apiJson(`/api/reels/${encodeURIComponent(detail.slug)}/auto-produce`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await onRefreshJobs?.();
      showToast("info", "Запущен авто-монтаж и разбор ИИ в фоне");
    } catch (error) {
      showToast("err", `Не удалось запустить авто-монтаж: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setAutoProducing(false);
    }
  };

  const handleStartAnalyze = async () => {
    if (!detail) return;
    setAnalyzing(true);
    try {
      await apiJson(`/api/reels/${encodeURIComponent(detail.slug)}/analyze`, {
        method: "POST",
        body: JSON.stringify({ background: true }),
      });
      await onRefreshJobs?.();
      showToast("info", "ИИ-редактор анализирует текст и кадры...");
    } catch (error) {
      showToast("err", `Не удалось запустить разбор: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  const handleSuggestionAction = async (
    suggestionId: string,
    action: "apply" | "dismiss" | "reopen"
  ) => {
    if (!detail) return;
    setSuggestionBusyId(suggestionId);
    try {
      const res = await apiJson<{ analysis: ReelAnalysis; detail: ReelProjectDetail }>(
        `/api/reels/${encodeURIComponent(detail.slug)}/suggestions/${encodeURIComponent(suggestionId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ action }),
        }
      );
      syncDetailState(res.detail, true);
      if (action === "apply") {
        showToast("ok", "Совет применён · нажмите «Собрать» для обновления видео");
      } else if (action === "reopen") {
        showToast("info", "Совет возвращён");
      }
    } catch (error) {
      showToast("err", `Ошибка: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSuggestionBusyId(null);
    }
  };

  const isSuggestionAutoApplicable = (sug: ReelEditorialSuggestion): boolean => {
    if (sug.kind === "cut") return Boolean(sug.phrase?.trim());
    if (sug.kind === "framing" || sug.kind === "pacing") {
      return Boolean(sug.configPatch && Object.keys(sug.configPatch).length > 0);
    }
    return false;
  };

  const openRebuildModal = () => {
    const suggestions = detail?.analysis?.suggestions ?? [];
    const appliedIds = suggestions
      .filter((s) => s.status === "applied")
      .map((s) => s.id);
    setRebuildSelectedIds(appliedIds);
    setRebuildModalOpen(true);
  };

  const toggleRebuildSelection = (id: string) => {
    setRebuildSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleConfirmRebuild = async () => {
    if (!detail) return;
    setRebuildSubmitting(true);
    try {
      if (configDirty) {
        const saved = await handleSaveConfig({ silent: true });
        if (!saved) {
          setRebuildSubmitting(false);
          return;
        }
      }

      const suggestions = detail.analysis?.suggestions ?? [];
      const selectedSet = new Set(rebuildSelectedIds);
      const applyIds = suggestions
        .filter(
          (s) =>
            s.status === "open" &&
            isSuggestionAutoApplicable(s) &&
            selectedSet.has(s.id)
        )
        .map((s) => s.id);
      const reopenIds = suggestions
        .filter(
          (s) =>
            s.status === "applied" &&
            s.kind === "cut" &&
            !selectedSet.has(s.id)
        )
        .map((s) => s.id);

      if (applyIds.length > 0 || reopenIds.length > 0) {
        const res = await apiJson<{ analysis: ReelAnalysis; detail: ReelProjectDetail }>(
          `/api/reels/${encodeURIComponent(detail.slug)}/suggestions/batch`,
          {
            method: "POST",
            body: JSON.stringify({ applyIds, reopenIds }),
          }
        );
        syncDetailState(res.detail, true);
      }

      setRebuildModalOpen(false);
      await handleRunStep("render", false);
    } catch (error) {
      showToast(
        "err",
        `Не удалось применить правки: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setRebuildSubmitting(false);
    }
  };

  const attachScreenshotToSuggestion = async (
    suggestion: ReelEditorialSuggestion,
    imageDataUrl: string
  ) => {
    if (!detail) return;
    setSuggestionBusyId(suggestion.id);
    try {
      const mode = suggestionModes[suggestion.id] ?? suggestion.overlayMode ?? "card";
      const duration = suggestionDurations[suggestion.id] ?? suggestion.durationSec ?? 4;
      const res = await apiJson<{ overlay: ReelOverlay; detail: ReelProjectDetail }>(
        `/api/reels/${encodeURIComponent(detail.slug)}/overlays`,
        {
          method: "POST",
          body: JSON.stringify({
            imageDataUrl,
            atPhrase: suggestion.phrase ?? undefined,
            duration,
            mode,
            label: suggestion.title,
            suggestionId: suggestion.id,
          }),
        }
      );
      syncDetailState(res.detail, true);
      showToast("ok", "Скриншот добавлен · нажмите «Собрать» для обновления ролика");
    } catch (error) {
      showToast("err", `Не удалось добавить скриншот: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSuggestionBusyId(null);
    }
  };

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") resolve(reader.result);
        else reject(new Error("Не удалось прочитать изображение"));
      };
      reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
      reader.readAsDataURL(file);
    });

  const handleSuggestionPaste = async (
    e: React.ClipboardEvent,
    suggestion: ReelEditorialSuggestion
  ) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          const dataUrl = await readFileAsDataUrl(file);
          await attachScreenshotToSuggestion(suggestion, dataUrl);
          return;
        }
      }
    }
  };

  const handleAddManualOverlay = async () => {
    if (!detail) return;
    if (!ovImageDataUrl) {
      showToast("err", "Выберите изображение или вставьте скриншот через Cmd+V");
      return;
    }
    if (!ovAtPhrase.trim() && !ovStartSec.trim()) {
      showToast("err", "Укажите фразу из речи или секунду начала");
      return;
    }
    setOverlayBusy(true);
    try {
      const parsedStart = ovStartSec.trim() ? Number.parseFloat(ovStartSec) : undefined;
      const res = await apiJson<{ overlay: ReelOverlay; detail: ReelProjectDetail }>(
        `/api/reels/${encodeURIComponent(detail.slug)}/overlays`,
        {
          method: "POST",
          body: JSON.stringify({
            imageDataUrl: ovImageDataUrl,
            atPhrase: ovAtPhrase.trim() || undefined,
            startSec: parsedStart !== undefined && !Number.isNaN(parsedStart) ? parsedStart : undefined,
            duration: ovDuration,
            mode: ovMode,
            label: ovLabel.trim() || undefined,
            hideCaptions: ovHideCaptions,
          }),
        }
      );
      syncDetailState(res.detail, true);
      setOvImageDataUrl(null);
      setOvAtPhrase("");
      setOvStartSec("");
      setOvLabel("");
      showToast("ok", "Скриншот добавлен в монтаж");
    } catch (error) {
      showToast("err", `Ошибка добавления: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setOverlayBusy(false);
    }
  };

  const handleUpdateOverlay = async (
    overlayId: string,
    patch: { mode?: ReelOverlayMode; duration?: number; hideCaptions?: boolean }
  ) => {
    if (!detail) return;
    try {
      const res = await apiJson<{ overlay: ReelOverlay; detail: ReelProjectDetail }>(
        `/api/reels/${encodeURIComponent(detail.slug)}/overlays/${encodeURIComponent(overlayId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        }
      );
      syncDetailState(res.detail, true);
    } catch (error) {
      showToast("err", `Не удалось обновить вставку: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleDeleteOverlay = async (overlayId: string) => {
    if (!detail) return;
    try {
      const updated = await apiJson<ReelProjectDetail>(
        `/api/reels/${encodeURIComponent(detail.slug)}/overlays/${encodeURIComponent(overlayId)}`,
        { method: "DELETE" }
      );
      syncDetailState(updated, true);
      showToast("info", "Скриншот удалён");
    } catch (error) {
      showToast("err", `Не удалось удалить: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleRevealInFinder = async () => {
    if (!detail) return;
    const target = detail.outputVideo || detail.dirPath;
    const native = getStudioNative();
    if (native?.revealInFinder) {
      const res = await native.revealInFinder(target);
      if (!res.ok) {
        showToast("err", res.error || "Не удалось открыть в Finder");
      }
      return;
    }
    try {
      await apiJson("/api/settings/reveal", {
        method: "POST",
        body: JSON.stringify({ path: target }),
      });
    } catch (error) {
      showToast("err", `Не удалось открыть в Finder: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // Revision & clipboard screenshot paste
  const readImageFileToDataUrl = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setScreenshotDataUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleFeedbackPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          readImageFileToDataUrl(file);
          showToast("info", "Скриншот из буфера прикреплён к правке");
          return;
        }
      }
    }
  };

  const handleSubmitRevision = async () => {
    if (!detail) return;
    const trimmed = feedbackText.trim();
    if (!trimmed && !screenshotDataUrl) {
      showToast("err", "Опишите, что переделать, или вставьте скриншот (Cmd+V).");
      return;
    }
    setRevising(true);
    try {
      const res = await apiJson<{
        revision: ReelRevision;
        job?: ReelJob | null;
        detail: ReelProjectDetail;
      }>(`/api/reels/${encodeURIComponent(detail.slug)}/revise`, {
        method: "POST",
        body: JSON.stringify({
          feedbackText: trimmed || "См. прикреплённый скриншот",
          screenshotDataUrl: screenshotDataUrl ?? undefined,
          autoRerender,
        }),
      });
      setLastAiRevision(res.revision);
      setFeedbackText("");
      setScreenshotDataUrl(null);
      syncDetailState(res.detail, true);
      if (res.job) {
        setRunningStep("render");
        attachJobStream(res.job, detail.slug);
        showToast("ok", "ИИ обновил настройки и запустил пересборку");
      } else {
        showToast("ok", "Правки применены");
      }
    } catch (error) {
      showToast("err", `Ошибка переработки: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setRevising(false);
    }
  };

  // Transcript drop & fixes
  const addDropPhrase = (phrase: string) => {
    const cleaned = phrase.trim();
    if (!cleaned) return;
    const norm = normalizePhrase(cleaned);
    updateLocalConfig((prev) => {
      const current = prev.cut?.drop ?? detail?.localConfig?.cut?.drop ?? [];
      if (current.some((d) => normalizePhrase(d) === norm)) return prev;
      return {
        ...prev,
        cut: {
          ...(prev.cut ?? {}),
          drop: [...current, cleaned],
        },
      };
    });
    setNewDropPhrase("");
    setSelectedTranscriptText("");
  };

  const toggleDropSegment = (segmentText: string) => {
    const cleaned = segmentText.trim();
    if (!cleaned) return;
    updateLocalConfig((prev) => {
      const current = [...(prev.cut?.drop ?? detail?.localConfig?.cut?.drop ?? [])];
      const hasMatch = current.some((d) => isPhraseMatchedInSegment(cleaned, d));
      const nextDrop = hasMatch
        ? current.filter((d) => !isPhraseMatchedInSegment(cleaned, d))
        : [...current, cleaned];
      return {
        ...prev,
        cut: {
          ...(prev.cut ?? {}),
          drop: nextDrop,
        },
      };
    });
  };

  const removeDropPhrase = (index: number) => {
    updateLocalConfig((prev) => {
      const current = [...(prev.cut?.drop ?? detail?.localConfig?.cut?.drop ?? [])];
      current.splice(index, 1);
      return {
        ...prev,
        cut: {
          ...(prev.cut ?? {}),
          drop: current,
        },
      };
    });
  };

  const addLocalFix = () => {
    const k = newFixFrom.trim();
    const v = newFixTo.trim();
    if (!k) return;
    updateLocalConfig((prev) => ({
      ...prev,
      fixes: {
        ...(prev.fixes ?? {}),
        [k]: v,
      },
    }));
    setNewFixFrom("");
    setNewFixTo("");
  };

  const removeLocalFix = (key: string) => {
    updateLocalConfig((prev) => {
      const nextFixes = { ...(prev.fixes ?? {}) };
      delete nextFixes[key];
      return {
        ...prev,
        fixes: nextFixes,
      };
    });
  };

  // Effective config values (local override -> merged -> defaults)
  const effectiveConfig = useMemo<ReelConfig>(() => {
    const merged = detail?.mergedConfig ?? {};
    return {
      ...merged,
      ...localConfig,
      cut: { ...(merged.cut ?? {}), ...(localConfig.cut ?? {}) },
      zoom: { ...(merged.zoom ?? {}), ...(localConfig.zoom ?? {}) },
      audio: { ...(merged.audio ?? {}), ...(localConfig.audio ?? {}) },
      captions: { ...(merged.captions ?? {}), ...(localConfig.captions ?? {}) },
      cta: localConfig.cta !== undefined ? localConfig.cta : merged.cta,
    };
  }, [detail?.mergedConfig, localConfig]);

  const isJobActive =
    runningStep !== null ||
    activeJob?.status === "running" ||
    activeJob?.status === "queued";

  const activeDropList = localConfig.cut?.drop ?? detail?.localConfig?.cut?.drop ?? [];
  const activeOverlays: ReelOverlay[] = detail?.localConfig?.overlays ?? [];
  const allSuggestions = detail?.analysis?.suggestions ?? [];
  const openSuggestions = allSuggestions.filter((s) => s.status === "open");
  const appliedSuggestions = allSuggestions.filter((s) => s.status === "applied");
  const dismissedSuggestions = allSuggestions.filter((s) => s.status === "dismissed");
  const selectableOpenSuggestions = openSuggestions.filter(isSuggestionAutoApplicable);
  const openSuggestionsCount = openSuggestions.length;
  const localFixEntries = Object.entries(localConfig.fixes ?? {});

  const zoomEnabled = (effectiveConfig.zoom?.punch ?? 1.15) > 1.001;
  const ctaEnabled = Boolean(effectiveConfig.cta && effectiveConfig.cta.file);

  const outputMediaUrl = detail
    ? `/api/reels/${encodeURIComponent(detail.slug)}/media/output?t=${mediaCacheBust}`
    : "";
  const sourceMediaUrl = detail
    ? `/api/reels/${encodeURIComponent(detail.slug)}/media/source?${
        selectedSourceVideo ? `file=${encodeURIComponent(basename(selectedSourceVideo))}&` : ""
      }t=${mediaCacheBust}`
    : "";
  const sheetMediaUrl = detail
    ? `/api/reels/${encodeURIComponent(detail.slug)}/media/${
        detail.sheetImage ? "sheet" : "source_sheet"
      }?t=${mediaCacheBust}`
    : "";
  const coverMediaUrl = detail
    ? `/api/reels/${encodeURIComponent(detail.slug)}/media/cover?t=${mediaCacheBust}`
    : "";

  const durationSummary = useMemo(() => {
    const jobWithDuration =
      (activeJob && (activeJob.durationBefore || activeJob.durationAfter) ? activeJob : null) ??
      detail?.jobs.find((j) => j.durationBefore || j.durationAfter) ??
      null;
    if (!jobWithDuration) return null;
    const before = jobWithDuration.durationBefore;
    const after = jobWithDuration.durationAfter;
    if (!before && !after) return null;
    const pct =
      before && after && before > 0 ? Math.round(((before - after) / before) * 100) : null;
    return { before, after, pct };
  }, [activeJob, detail?.jobs]);

  const renderProjectStatusPill = (p: ReelProjectSummary) => {
    if (p.latestJob && (p.latestJob.status === "running" || p.latestJob.status === "queued")) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 border border-amber-400/30">
          <Loader2 className="h-3 w-3 animate-spin" />
          Рендер...
        </span>
      );
    }
    if (p.itemStatus === "edited" || p.itemStatus === "scheduled" || p.itemStatus === "published") {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 border border-emerald-500/30">
          <Check className="h-3 w-3" />
          {CONTENT_STATUS_LABELS[p.itemStatus]}
        </span>
      );
    }
    if (p.hasOutput) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/15 px-2 py-0.5 text-[11px] font-medium text-blue-300 border border-blue-500/30">
          Готов
        </span>
      );
    }
    if (p.hasTranscript) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300 border border-sky-500/30">
          Транскрипт
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-700/60 px-2 py-0.5 text-[11px] font-medium text-slate-300 border border-slate-600/50">
        Исходник
      </span>
    );
  };

  return (
    <div
      className={`h-full overflow-y-auto ${
        embedded ? "bg-[#0a101f] p-5 space-y-4 pb-10" : "bg-[#0b1222] p-6 space-y-5 pb-10"
      } text-slate-100`}
      data-testid="montage-page"
    >
      {/* Toast banner */}
      {toast && (
        <div
          data-testid="montage-toast"
          className={`fixed bottom-5 right-5 z-50 flex max-w-md items-center gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-2xl backdrop-blur-md ${
            toast.kind === "ok"
              ? "border-emerald-500/40 bg-[#0f2422]/95 text-emerald-200"
              : toast.kind === "err"
              ? "border-rose-500/40 bg-[#2a121b]/95 text-rose-200"
              : "border-blue-500/40 bg-[#131e33]/95 text-blue-200"
          }`}
        >
          {toast.kind === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : toast.kind === "err" ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          ) : (
            <Sparkles className="h-4 w-4 shrink-0 text-blue-400" />
          )}
          <span className="leading-snug">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-1 text-slate-400 hover:text-slate-100"
            aria-label="Закрыть"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* TOP INTAKE BAR (compact 1-line) */}
      <section
        data-testid="intake-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDropFiles}
        className={`rounded-2xl border px-4 py-3 transition-colors ${
          dragOver
            ? "border-amber-400 bg-amber-400/10"
            : "border-[#263656] bg-[#131e33]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400/15 text-amber-400 border border-amber-400/25">
              <Clapperboard className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold text-white">Монтаж</h1>
              <p className="text-[11.5px] text-slate-400 truncate">
                Закинь видео — соберу и дам советы редактора
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              accept="video/*,.mov,.mp4,.m4v"
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length > 0) void handleUploadFiles(files);
                e.target.value = "";
              }}
            />

            <select
              aria-label="Привязать загружаемый файл к рилсу"
              value={uploadTargetItemId}
              onChange={(e) => setUploadTargetItemId(e.target.value)}
              className="h-8.5 max-w-[190px] rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
            >
              <option value="">Без плана (быстрый)</option>
              {reelItems
                .filter((it) => it.status !== "published")
                .map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.title}
                  </option>
                ))}
            </select>

            <label
              title="Сразу расшифровать, разобрать ИИ и собрать первый ролик"
              className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 text-xs text-slate-300 cursor-pointer select-none"
            >
              <input
                type="checkbox"
                data-testid="intake-autoproduce-toggle"
                checked={autoProduceOnDrop}
                onChange={(e) => setAutoProduceOnDrop(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-amber-400"
              />
              Авто-монтаж
            </label>

            <button
              type="button"
              data-testid="intake-upload-btn"
              disabled={uploadingFile}
              onClick={() => void handlePickDiskVideo()}
              className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#263656] bg-[#0f172a] px-3 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-[#182540] disabled:opacity-50 cursor-pointer"
            >
              {uploadingFile ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5 text-slate-400" />
              )}
              С диска
            </button>

            <button
              type="button"
              data-testid="intake-scan-btn"
              disabled={scanningIntake}
              onClick={() => void handleScanIntake()}
              className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
            >
              {scanningIntake ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Файлы загружены
            </button>
          </div>
        </div>

        {/* Scanned candidates */}
        {candidates.length > 0 && (
          <div className="mt-4 space-y-2 border-t border-[#263656] pt-3" data-testid="intake-candidates-list">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-amber-300">
                Найдены новые исходники ({candidates.length})
              </span>
              <button
                type="button"
                onClick={() => setCandidates([])}
                className="text-xs text-slate-400 hover:text-slate-200"
              >
                Скрыть
              </button>
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              {candidates.map((c) => {
                const binding = candidateBindings[c.filePath] ?? {
                  itemId: c.suggestedItemId ?? "",
                  slug: c.suggestedSlug ?? "",
                  copyMode: "move" as const,
                };
                const isImporting = importingPath === c.filePath;
                return (
                  <div
                    key={c.filePath}
                    data-testid="intake-candidate-card"
                    className="flex flex-col gap-2.5 rounded-xl border border-[#263656] bg-[#0f172a] p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Video className="h-4 w-4 shrink-0 text-amber-400" />
                          <span className="truncate text-sm font-medium text-white" title={c.filePath}>
                            {c.fileName}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                          <span className="rounded bg-[#1b2944] px-1.5 py-0.5 text-slate-300">
                            {sourceLocationLabel(c.sourceLocation)}
                          </span>
                          <span>{formatBytes(c.sizeBytes)}</span>
                          <span>{formatDateTime(c.modifiedAt)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <select
                        value={binding.itemId}
                        onChange={(e) =>
                          setCandidateBindings((prev) => ({
                            ...prev,
                            [c.filePath]: { ...binding, itemId: e.target.value },
                          }))
                        }
                        className="h-8 rounded-lg border border-[#263656] bg-[#131e33] px-2 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
                      >
                        <option value="">Без плана (быстрый рилс)</option>
                        {reelItems.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.title}
                          </option>
                        ))}
                      </select>

                      <input
                        type="text"
                        placeholder="Слаг папки (необяз.)"
                        value={binding.slug}
                        onChange={(e) =>
                          setCandidateBindings((prev) => ({
                            ...prev,
                            [c.filePath]: { ...binding, slug: e.target.value },
                          }))
                        }
                        className="h-8 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex rounded-lg border border-[#263656] bg-[#131e33] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() =>
                            setCandidateBindings((prev) => ({
                              ...prev,
                              [c.filePath]: { ...binding, copyMode: "move" },
                            }))
                          }
                          className={`rounded-md px-2 py-0.5 transition ${
                            binding.copyMode === "move"
                              ? "bg-[#263656] text-white"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          Перенести
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCandidateBindings((prev) => ({
                              ...prev,
                              [c.filePath]: { ...binding, copyMode: "copy" },
                            }))
                          }
                          className={`rounded-md px-2 py-0.5 transition ${
                            binding.copyMode === "copy"
                              ? "bg-[#263656] text-white"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          Копировать
                        </button>
                      </div>

                      <button
                        type="button"
                        data-testid="intake-import-btn"
                        disabled={isImporting}
                        onClick={() => void handleImportCandidate(c)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
                      >
                        {isImporting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Plus className="h-3.5 w-3.5" />
                        )}
                        Импортировать в проект
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {intakeScannedOnce && candidates.length === 0 && (
          <div className="mt-3 flex items-center justify-between rounded-lg border border-[#263656] bg-[#0f172a] px-3 py-2 text-xs text-slate-400">
            <span>
              Новых файлов в Загрузках не найдено. Перетащите .MOV прямо сюда или выберите файл с диска.
            </span>
            <button
              type="button"
              onClick={() => setIntakeScannedOnce(false)}
              className="text-slate-500 hover:text-slate-300"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* PROJECT QUEUE STRIP */}
      <section className="rounded-2xl border border-[#263656] bg-[#131e33] p-3">
        <div className="mb-2 flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Film className="h-4 w-4 text-amber-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Проекты Reels
              </h2>
            </div>

            <div className="inline-flex rounded-lg border border-[#263656] bg-[#0f172a] p-0.5 text-[11px]">
              <button
                type="button"
                data-testid="montage-filter-active"
                onClick={() => setProjectFilter("active")}
                className={`rounded-md px-2 py-0.5 font-medium transition cursor-pointer ${
                  projectFilter === "active"
                    ? "bg-blue-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                В работе ({projects.filter((p) => p.itemStatus !== "published").length})
              </button>
              <button
                type="button"
                data-testid="montage-filter-all"
                onClick={() => setProjectFilter("all")}
                className={`rounded-md px-2 py-0.5 font-medium transition cursor-pointer ${
                  projectFilter === "all"
                    ? "bg-blue-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Все ({projects.length})
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadProjects(selectedSlug)}
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${loadingProjects ? "animate-spin" : ""}`} />
            Обновить
          </button>
        </div>

        {loadingProjects && projects.length === 0 ? (
          <div className="flex items-center gap-2 px-2 py-4 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Загружаю список проектов...
          </div>
        ) : projects.filter((p) => projectFilter === "all" || p.itemStatus !== "published").length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#263656] bg-[#0f172a] p-4 text-center text-xs text-slate-400 flex items-center justify-center gap-3">
            <span>
              {projectFilter === "active" && projects.length > 0
                ? "Нет роликов в работе — все текущие уже опубликованы."
                : "Пока нет проектов монтажа. Скиньте .MOV в Загрузки и нажмите «Файлы загружены»."}
            </span>
            {projectFilter === "active" && projects.length > 0 && (
              <button
                type="button"
                onClick={() => setProjectFilter("all")}
                className="text-amber-300 hover:text-amber-200 font-medium underline cursor-pointer"
              >
                Показать архив ({projects.length})
              </button>
            )}
          </div>
        ) : (
          <div
            data-testid="reel-projects-list"
            className="flex gap-2.5 overflow-x-auto pb-1"
          >
            {projects
              .filter((p) => projectFilter === "all" || p.itemStatus !== "published")
              .map((p) => {
              const active = p.slug === selectedSlug;
              return (
                <button
                  key={p.slug}
                  type="button"
                  data-testid={`reel-project-item-${p.slug}`}
                  onClick={() => setSelectedSlug(p.slug)}
                  className={`group flex min-w-[235px] max-w-[280px] shrink-0 items-center gap-3 rounded-xl border p-2.5 text-left transition ${
                    active
                      ? "border-amber-400/70 bg-[#1a2944] shadow-md shadow-amber-400/5"
                      : "border-[#263656] bg-[#0f172a] hover:border-slate-500/80 hover:bg-[#152238]"
                  }`}
                >
                  <div className="relative flex h-12 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#263656] bg-[#0b1222]">
                    {p.coverImage ? (
                      <img
                        src={`/api/reels/${encodeURIComponent(p.slug)}/media/cover`}
                        alt=""
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <Film className="h-4 w-4 text-slate-500" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-white">
                      {p.itemTitle || p.slug}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-slate-400">
                      {p.slug}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5">
                      {renderProjectStatusPill(p)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* MAIN 2-COLUMN STUDIO */}
      {loadingDetail && !detail ? (
        <div className="flex h-72 items-center justify-center rounded-2xl border border-[#263656] bg-[#131e33]">
          <div className="flex items-center gap-2 text-sm text-slate-300">
            <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
            Открываю проект...
          </div>
        </div>
      ) : !detail ? (
        <div className="rounded-2xl border border-[#263656] bg-[#131e33] p-10 text-center text-sm text-slate-400">
          Выберите проект Reels из ленты выше или импортируйте новый исходник.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* LEFT COLUMN: 9:16 PLAYER & VISUAL CHECK */}
          <div className="space-y-4 xl:col-span-5">
            <div className="rounded-2xl border border-[#263656] bg-[#131e33] p-4">
              {/* Media switcher */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl border border-[#263656] bg-[#0f172a] p-0.5 text-xs">
                  {(
                    [
                      { id: "output", label: "Ролик", available: detail.hasOutput },
                      { id: "source", label: "Исходник", available: detail.sourceVideos.length > 0 },
                      { id: "sheet", label: "Кадры", available: Boolean(detail.sheetImage || detail.sourceSheetImage) },
                      { id: "cover", label: "Обложка", available: Boolean(detail.coverImage) },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      data-testid={`media-tab-${t.id}`}
                      onClick={() => setMediaTab(t.id)}
                      className={`rounded-lg px-2.5 py-1 font-medium transition cursor-pointer ${
                        mediaTab === t.id
                          ? "bg-[#223454] text-white"
                          : t.available
                          ? "text-slate-300 hover:text-white"
                          : "text-slate-500 hover:text-slate-300"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {durationSummary && (
                  <span
                    data-testid="duration-summary"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300"
                  >
                    {formatDuration(durationSummary.before)} → {formatDuration(durationSummary.after)}
                    {durationSummary.pct !== null && durationSummary.pct > 0 && (
                      <span className="text-emerald-400/80">(-{durationSummary.pct}%)</span>
                    )}
                  </span>
                )}
              </div>

              {/* Multi-take manager & smart compose bar */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setTakeDragOver(true);
                }}
                onDragLeave={() => setTakeDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setTakeDragOver(false);
                  const files = Array.from(e.dataTransfer.files ?? []);
                  if (files.length > 0) void handleAddTakesUpload(files);
                }}
                className={`mb-3 rounded-xl border p-2.5 space-y-2 transition ${
                  takeDragOver
                    ? "border-amber-400 bg-amber-400/10"
                    : "border-white/[0.08] bg-[#0f172a]"
                }`}
              >
                <input
                  ref={addTakeInputRef}
                  type="file"
                  multiple
                  accept="video/*,.mov,.mp4,.m4v"
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void handleAddTakesUpload(files);
                    e.target.value = "";
                  }}
                />

                {(() => {
                  const rawTakes = detail.sourceVideos
                    .filter((v) => basename(v).toLowerCase() !== "combined.mov")
                    .sort((a, b) =>
                      basename(a).localeCompare(basename(b), undefined, { numeric: true })
                    );
                  const hasCombined = detail.sourceVideos.some(
                    (v) => basename(v).toLowerCase() === "combined.mov"
                  );
                  const composePlan = detail.localConfig?.compose;
                  const savedPrimary = composePlan?.primarySource
                    ? rawTakes.find(
                        (v) =>
                          basename(v).toLowerCase() ===
                          basename(composePlan.primarySource!).toLowerCase()
                      )
                    : undefined;
                  const activePrimary =
                    rawTakes.find(
                      (v) => basename(v).toLowerCase() === basename(composePrimarySource).toLowerCase()
                    ) ??
                    savedPrimary ??
                    rawTakes[0] ??
                    "";

                  return (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          Исходники ({rawTakes.length})
                        </span>
                        <button
                          type="button"
                          data-testid="add-reel-take-btn"
                          disabled={addingTake || isJobActive || isBgReelRunning}
                          onClick={() => void handleAddTakesPick()}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-amber-400/50 hover:text-white disabled:opacity-50 cursor-pointer"
                        >
                          {addingTake ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Plus className="h-3 w-3" />
                          )}
                          Добавить дубль
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {rawTakes.map((v) => {
                          const name = basename(v);
                          const isSelected = selectedSourceVideo === v && mediaTab === "source";
                          const isPrimary = rawTakes.length >= 2 && v === activePrimary;
                          return (
                            <div
                              key={v}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition ${
                                isPrimary
                                  ? "border-amber-400/50 bg-amber-400/12 text-amber-100"
                                  : isSelected
                                  ? "border-sky-400/50 bg-sky-500/12 text-sky-200"
                                  : "border-white/[0.08] bg-[#131e33] text-slate-300"
                              }`}
                            >
                              {rawTakes.length >= 2 && (
                                <button
                                  type="button"
                                  data-testid={`set-primary-take-${name}`}
                                  onClick={() => setComposePrimarySource(name)}
                                  className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                                    isPrimary
                                      ? "bg-amber-400/20 text-amber-300"
                                      : "text-slate-400 hover:bg-white/[0.06] hover:text-amber-300"
                                  }`}
                                  title={isPrimary ? "Основное видео" : "Сделать основным"}
                                >
                                  <Star
                                    className={`h-2.5 w-2.5 ${isPrimary ? "fill-amber-300 text-amber-300" : ""}`}
                                  />
                                  {isPrimary ? "Основное" : "Дубль"}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedSourceVideo(v);
                                  setMediaTab("source");
                                  setMediaCacheBust(Date.now());
                                }}
                                className="max-w-[130px] truncate hover:text-white cursor-pointer"
                                title={name}
                              >
                                {name}
                              </button>
                              {detail.sourceVideos.length > 1 && (
                                <button
                                  type="button"
                                  disabled={isJobActive || isBgReelRunning}
                                  onClick={() => void handleDeleteTake(name)}
                                  className="text-slate-500 hover:text-rose-300 cursor-pointer disabled:opacity-40"
                                  title="Удалить файл"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          );
                        })}

                        {hasCombined && (
                          <button
                            type="button"
                            onClick={() => {
                              const combinedFile = detail.sourceVideos.find(
                                (v) => basename(v).toLowerCase() === "combined.mov"
                              );
                              if (combinedFile) {
                                setSelectedSourceVideo(combinedFile);
                                setMediaTab("source");
                                setMediaCacheBust(Date.now());
                              }
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium cursor-pointer transition ${
                              basename(selectedSourceVideo).toLowerCase() === "combined.mov" &&
                              mediaTab === "source"
                                ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-200"
                                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:border-emerald-400/50"
                            }`}
                          >
                            <Layers className="h-3 w-3" />
                            Склейка
                          </button>
                        )}
                      </div>

                      {rawTakes.length >= 2 && (
                        <div className="pt-1.5 space-y-1.5 border-t border-white/[0.06]">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              data-testid="compose-takes-instruction"
                              value={composeInstruction}
                              onChange={(e) => setComposeInstruction(e.target.value)}
                              placeholder="Подсказка (опц.): напр., заменить начало дублем"
                              className="h-7.5 min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#131e33] px-2.5 text-[11.5px] text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                            />
                            <button
                              type="button"
                              data-testid="compose-takes-btn"
                              disabled={composingTakes || isJobActive || isBgReelRunning}
                              onClick={() => void handleComposeTakes(basename(activePrimary))}
                              className="inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-2.5 text-[11.5px] font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                            >
                              {composingTakes ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5" />
                              )}
                              Скомпоновать
                            </button>
                          </div>

                          {composePlan && composePlan.clips.length > 0 && (
                            <div
                              data-testid="compose-plan-summary"
                              className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-2 space-y-1.5"
                            >
                              <p className="text-[11px] leading-snug text-emerald-200/90">
                                {composePlan.strategy}
                              </p>
                              <div className="flex flex-wrap gap-1">
                                {composePlan.clips.map((c, idx) => (
                                  <span
                                    key={`${c.source}-${c.start}-${idx}`}
                                    title={c.reason || ""}
                                    className="rounded bg-[#0f172a] border border-white/[0.08] px-1.5 py-0.5 text-[10px] text-slate-300"
                                  >
                                    {basename(c.source)} {formatTimestamp(c.start)}–{formatTimestamp(c.end)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>

              {/* 9:16 Stage */}
              <div className="mx-auto flex aspect-[9/16] max-h-[600px] w-full items-center justify-center overflow-hidden rounded-xl border border-[#263656] bg-[#070c17]">
                {mediaTab === "output" &&
                  (detail.hasOutput ? (
                    <video
                      key={`out-${detail.slug}-${mediaCacheBust}`}
                      data-testid="reel-output-video"
                      controls
                      playsInline
                      preload="metadata"
                      src={outputMediaUrl}
                      className="h-full w-full object-contain bg-black"
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center p-6 text-center">
                      <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-400/10 text-amber-400 border border-amber-400/20">
                        <Play className="h-6 w-6" />
                      </div>
                      <p className="text-sm font-medium text-white">Ролик ещё не собран</p>
                      <p className="mt-1 max-w-xs text-xs text-slate-400">
                        Задайте плашку-хук справа и нажмите «Собрать ролик» — пайплайн вырежет паузы, почистит звук и добавит субтитры.
                      </p>
                      <button
                        type="button"
                        disabled={isJobActive}
                        onClick={() => void handleRunStep("render", true)}
                        className="mt-4 inline-flex items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
                      >
                        <Wand2 className="h-4 w-4" />
                        Собрать ролик
                      </button>
                    </div>
                  ))}

                {mediaTab === "source" &&
                  (detail.sourceVideos.length > 0 ? (
                    <video
                      key={`src-${detail.slug}-${selectedSourceVideo}-${mediaCacheBust}`}
                      data-testid="reel-source-video"
                      controls
                      playsInline
                      preload="metadata"
                      src={sourceMediaUrl}
                      className="h-full w-full object-contain bg-black"
                    />
                  ) : (
                    <div className="p-6 text-center text-xs text-slate-400">
                      В папке проекта нет исходного видеофайла.
                    </div>
                  ))}

                {mediaTab === "sheet" &&
                  (detail.sheetImage || detail.sourceSheetImage ? (
                    <img
                      key={`sheet-${detail.slug}-${mediaCacheBust}`}
                      data-testid="reel-sheet-image"
                      src={sheetMediaUrl}
                      alt="Раскадровка"
                      className="h-full w-full object-contain bg-black"
                    />
                  ) : (
                    <div className="p-6 text-center text-xs text-slate-400">
                      Кадры появятся после расшифровки или сборки.
                    </div>
                  ))}

                {mediaTab === "cover" &&
                  (detail.coverImage ? (
                    <img
                      key={`cover-${detail.slug}-${mediaCacheBust}`}
                      data-testid="reel-cover-image"
                      src={coverMediaUrl}
                      alt="Обложка ролика"
                      className="h-full w-full object-contain bg-black"
                    />
                  ) : (
                    <div className="p-6 text-center text-xs text-slate-400">
                      Обложка появится после сборки ролика.
                    </div>
                  ))}
              </div>

              {/* Render progress & logs */}
              {activeJob && (
                <div
                  data-testid="render-progress-panel"
                  className="mt-4 rounded-xl border border-[#263656] bg-[#0f172a] p-3"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-medium text-slate-200">
                      {activeJob.status === "running" || activeJob.status === "queued" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                      ) : activeJob.status === "success" ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
                      )}
                      <span>
                        {activeJob.step === "transcribe" ? "Транскрибация" : "Монтаж"}:{" "}
                        <span className="text-slate-300">
                          {activeJob.currentStage ||
                            (activeJob.status === "success"
                              ? "Готово"
                              : activeJob.status === "error"
                              ? "Ошибка"
                              : "В работе")}
                        </span>
                      </span>
                    </div>
                    <span className="font-mono text-slate-400">{Math.round(activeJob.progress ?? 0)}%</span>
                  </div>

                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#1c2b47]">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        activeJob.status === "error"
                          ? "bg-rose-500"
                          : activeJob.status === "success"
                          ? "bg-emerald-500"
                          : "bg-amber-400"
                      }`}
                      style={{ width: `${Math.min(100, Math.max(4, activeJob.progress ?? 0))}%` }}
                    />
                  </div>

                  {activeJob.error && (
                    <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-200">
                      {activeJob.error}
                    </div>
                  )}

                  <div className="mt-2 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setLogsExpanded((v) => !v)}
                      className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400 hover:text-slate-200"
                    >
                      <Terminal className="h-3.5 w-3.5" />
                      {logsExpanded ? "Скрыть лог консоли" : "Показать лог консоли"}
                      {logsExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <span className="text-[11px] text-slate-500">
                      {formatDateTime(activeJob.startedAt)}
                    </span>
                  </div>

                  {logsExpanded && (
                    <pre
                      data-testid="render-logs"
                      className="mt-2 max-h-48 overflow-auto rounded-lg border border-[#1e2d4a] bg-[#080d1a] p-2.5 font-mono text-[11px] leading-relaxed text-slate-300 whitespace-pre-wrap"
                    >
                      {liveLogs || "Ожидание вывода пайплайна..."}
                      <div ref={logsEndRef} />
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: ACTIONS, REVIEW, OVERLAYS, TRANSCRIPT & CONFIG */}
          <div className="space-y-4 xl:col-span-7">
            {/* Background autopilot status banner */}
            {isBgReelRunning && activeBgReelJob && (
              <div
                data-testid="reel-autopilot-banner"
                className="rounded-2xl border border-amber-400/35 bg-amber-400/10 p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-amber-200">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                    <span>{activeBgReelJob.stage || "Авто-монтаж в фоне..."}</span>
                  </div>
                  <span className="font-mono text-amber-300">
                    {Math.round(activeBgReelJob.progress ?? 0)}%
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-[#1a253b]">
                  <div
                    className="h-full rounded-full bg-amber-400 transition-all duration-300"
                    style={{ width: `${Math.min(100, Math.max(6, activeBgReelJob.progress ?? 0))}%` }}
                  />
                </div>
              </div>
            )}

            {/* Action header card */}
            <div className="rounded-2xl border border-[#263656] bg-[#131e33] p-4">
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <h2 className="truncate text-base font-semibold text-white">
                      {detail.itemTitle || detail.slug}
                    </h2>
                    {detail.itemId && detail.inPlan === false && (
                      <span
                        data-testid="montage-spontaneous-badge"
                        className="shrink-0 rounded-full border border-amber-400/30 bg-amber-400/12 px-2 py-0.5 text-[10.5px] font-medium text-amber-300"
                      >
                        Без плана
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {detail.itemId && detail.inPlan === false && (
                      <button
                        type="button"
                        data-testid="montage-promote-to-plan-btn"
                        disabled={promotingToPlan}
                        onClick={() => void handlePromoteToPlan()}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-400/20 disabled:opacity-50 cursor-pointer"
                      >
                        <CalendarPlus className="h-3 w-3" />
                        В план
                      </button>
                    )}
                    {detail.itemStatus && (
                      <span className="rounded-full border border-blue-500/30 bg-blue-500/15 px-2.5 py-0.5 text-[11px] font-medium text-blue-300">
                        {CONTENT_STATUS_LABELS[detail.itemStatus]}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="reel-accept-btn"
                    disabled={accepting || !detail.hasOutput}
                    onClick={() => void handleAccept()}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                  >
                    {accepting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    Принять
                  </button>

                  <button
                    type="button"
                    data-testid="reel-render-btn"
                    disabled={isJobActive || isBgReelRunning}
                    onClick={() => void handleRunStep("render", true)}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                  >
                    {runningStep === "render" || (isJobActive && activeJob?.step === "render") ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wand2 className="h-3.5 w-3.5" />
                    )}
                    Собрать
                  </button>

                  <button
                    type="button"
                    data-testid="reel-analyze-btn"
                    disabled={analyzing || autoProducing || isJobActive || isBgReelRunning}
                    onClick={() =>
                      void (detail.hasTranscript
                        ? handleStartAnalyze()
                        : handleStartAutoProduce())
                    }
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 text-xs font-medium text-amber-200 transition hover:bg-amber-400/20 disabled:opacity-50 cursor-pointer"
                  >
                    {analyzing || autoProducing || isBgReelRunning ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Zap className="h-3.5 w-3.5 text-amber-400" />
                    )}
                    {detail.hasTranscript ? "Разбор ИИ" : "Авто-монтаж"}
                  </button>

                  <button
                    type="button"
                    data-testid="reel-transcribe-btn"
                    disabled={isJobActive || isBgReelRunning}
                    onClick={() => void handleRunStep("transcribe", false)}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-[#1a2944] disabled:opacity-50 cursor-pointer"
                  >
                    {runningStep === "transcribe" ||
                    (isJobActive && activeJob?.step === "transcribe") ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileText className="h-3.5 w-3.5 text-slate-400" />
                    )}
                    Транскрипт
                  </button>

                  <div className="flex-1" />

                  <button
                    type="button"
                    title={detail.dirPath}
                    onClick={() => void handleRevealInFinder()}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 text-xs text-slate-300 transition hover:border-slate-500 hover:text-white cursor-pointer"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
                    Finder
                  </button>

                  {detail.itemId && onOpenItem && (
                    <button
                      type="button"
                      onClick={() => onOpenItem(detail.itemId!, "script")}
                      className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 text-xs text-slate-300 transition hover:border-slate-500 hover:text-white cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-blue-400" />
                      Сценарий
                    </button>
                  )}

                  {detail.hasOutput && (
                    <a
                      href={outputMediaUrl}
                      download={basename(detail.outputVideo) || `${detail.slug}_reel.mp4`}
                      className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 text-xs text-slate-300 transition hover:border-slate-500 hover:text-white"
                    >
                      <Download className="h-3.5 w-3.5 text-emerald-400" />
                      MP4
                    </a>
                  )}
                </div>

                {configDirty && (
                  <div className="text-xs text-amber-300">
                    Есть несохранённые изменения
                  </div>
                )}
              </div>
            </div>

            {/* Sub-tabs container */}
            <div className="rounded-2xl border border-[#263656] bg-[#131e33] p-4">
              <div className="mb-4 flex flex-wrap gap-1.5 border-b border-[#263656] pb-3">
                <button
                  type="button"
                  data-testid="right-tab-review"
                  onClick={() => setRightTab("review")}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    rightTab === "review"
                      ? "bg-[#223454] text-white"
                      : "text-slate-400 hover:bg-[#192742] hover:text-slate-200"
                  }`}
                >
                  <Zap className="h-3.5 w-3.5 text-amber-400" />
                  Советы ИИ
                  {openSuggestionsCount > 0 && (
                    <span className="rounded-full bg-amber-400/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                      {openSuggestionsCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  data-testid="right-tab-overlays"
                  onClick={() => setRightTab("overlays")}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    rightTab === "overlays"
                      ? "bg-[#223454] text-white"
                      : "text-slate-400 hover:bg-[#192742] hover:text-slate-200"
                  }`}
                >
                  <Layers className="h-3.5 w-3.5 text-violet-400" />
                  Скриншоты
                  {activeOverlays.length > 0 && (
                    <span className="rounded-full bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                      {activeOverlays.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  data-testid="right-tab-revise"
                  onClick={() => setRightTab("revise")}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    rightTab === "revise"
                      ? "bg-[#223454] text-white"
                      : "text-slate-400 hover:bg-[#192742] hover:text-slate-200"
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                  Правки
                </button>
                <button
                  type="button"
                  data-testid="right-tab-transcript"
                  onClick={() => setRightTab("transcript")}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    rightTab === "transcript"
                      ? "bg-[#223454] text-white"
                      : "text-slate-400 hover:bg-[#192742] hover:text-slate-200"
                  }`}
                >
                  <Scissors className="h-3.5 w-3.5 text-sky-400" />
                  Транскрипт
                  {activeDropList.length > 0 && (
                    <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-300">
                      {activeDropList.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  data-testid="right-tab-config"
                  onClick={() => setRightTab("config")}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    rightTab === "config"
                      ? "bg-[#223454] text-white"
                      : "text-slate-400 hover:bg-[#192742] hover:text-slate-200"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-emerald-400" />
                  Параметры
                </button>
              </div>

              {/* Hidden file picker for inline suggestion screenshots */}
              <input
                ref={suggestionFileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  const targetSug = pendingSuggestionRef.current;
                  e.target.value = "";
                  if (!file || !targetSug) return;
                  try {
                    const dataUrl = await readFileAsDataUrl(file);
                    await attachScreenshotToSuggestion(targetSug, dataUrl);
                  } catch {
                    showToast("err", "Не удалось прочитать файл");
                  }
                }}
              />

              {/* TAB 0: AI EDITOR REVIEW & ACTIONABLE SUGGESTIONS */}
              {rightTab === "review" && (
                <div className="space-y-4" data-testid="reel-review-panel">
                  {!detail.analysis ? (
                    <div className="rounded-xl border border-dashed border-[#263656] bg-[#0f172a] p-7 text-center space-y-3">
                      <p className="text-sm font-medium text-white">
                        Разбор редактора ещё не готов
                      </p>
                      <p className="text-xs text-slate-400 max-w-md mx-auto">
                        ИИ посмотрит расшифровку и кадры видео: поймёт идею, оценит начало, подскажет что подрезать и куда вставить скриншот.
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {detail.hasTranscript ? (
                          <button
                            type="button"
                            data-testid="reel-run-analyze-empty-btn"
                            disabled={analyzing || isBgReelRunning}
                            onClick={() => void handleStartAnalyze()}
                            className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                          >
                            {analyzing || isBgReelRunning ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Zap className="h-4 w-4" />
                            )}
                            Разобрать ролик
                          </button>
                        ) : (
                          <button
                            type="button"
                            data-testid="reel-run-autoproduce-empty-btn"
                            disabled={autoProducing || isBgReelRunning}
                            onClick={() => void handleStartAutoProduce()}
                            className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                          >
                            {autoProducing || isBgReelRunning ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Zap className="h-4 w-4" />
                            )}
                            Авто-монтаж + разбор
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* Idea Summary + IG Caption */}
                      <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                              Идея ролика
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-slate-200">
                              {detail.analysis.summary || "Краткое резюме не заполнено."}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={analyzing || isBgReelRunning}
                            onClick={() => void handleStartAnalyze()}
                            className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 py-1 text-[11px] text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-50 cursor-pointer"
                          >
                            <RefreshCw className={`h-3 w-3 ${analyzing ? "animate-spin" : ""}`} />
                            Обновить
                          </button>
                        </div>

                        {detail.analysis.suggestedCaption && (
                          <div className="rounded-lg border border-white/[0.06] bg-[#131e33] p-2.5 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-medium text-slate-400">
                                Подпись для Instagram
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(detail.analysis!.suggestedCaption);
                                  setCopiedCaption(true);
                                  setTimeout(() => setCopiedCaption(false), 1800);
                                }}
                                className="inline-flex items-center gap-1 text-[11px] text-amber-300 hover:text-amber-200 cursor-pointer"
                              >
                                {copiedCaption ? (
                                  <>
                                    <Check className="h-3 w-3" />
                                    Скопировано
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    Копировать
                                  </>
                                )}
                              </button>
                            </div>
                            <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
                              {detail.analysis.suggestedCaption}
                            </p>
                          </div>
                        )}
                      </div>

                      {/* Opening Hook Assessment & Visual Frame Notes */}
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        {detail.analysis.hookAssessment && (
                          <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-3.5 space-y-1.5">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                              Начало ролика
                            </div>
                            <p className="text-xs leading-relaxed text-slate-200">
                              {detail.analysis.hookAssessment}
                            </p>
                          </div>
                        )}
                        {detail.analysis.visualNotes && (
                          <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-3.5 space-y-1.5">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                                Кадр и свет
                              </span>
                              {(detail.sheetImage || detail.sourceSheetImage) && (
                                <button
                                  type="button"
                                  onClick={() => setMediaTab("sheet")}
                                  className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                                >
                                  <Eye className="h-3 w-3" />
                                  Кадры
                                </button>
                              )}
                            </div>
                            <p className="text-xs leading-relaxed text-slate-200">
                              {detail.analysis.visualNotes}
                            </p>
                          </div>
                        )}
                      </div>

                      {/* Actionable Editorial Suggestions */}
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                            Советы редактора ({openSuggestions.length})
                          </span>
                          <button
                            type="button"
                            data-testid="reel-rebuild-with-fixes-btn"
                            disabled={isJobActive || isBgReelRunning}
                            onClick={openRebuildModal}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                          >
                            <Wand2 className="h-3.5 w-3.5" />
                            Пересобрать с правками
                          </button>
                        </div>

                        {(() => {
                          const renderSuggestionCard = (sug: ReelEditorialSuggestion) => {
                            const meta = SUGGESTION_KIND_META[sug.kind] ?? SUGGESTION_KIND_META.hook_tip;
                            const isBusy = suggestionBusyId === sug.id;
                            const isApplied = sug.status === "applied";
                            const isDismissed = sug.status === "dismissed";
                            const linkedOverlay = sug.appliedOverlayId
                              ? activeOverlays.find((o) => o.id === sug.appliedOverlayId)
                              : null;
                            const chosenMode =
                              suggestionModes[sug.id] ?? sug.overlayMode ?? "card";
                            const chosenDur =
                              suggestionDurations[sug.id] ?? sug.durationSec ?? 4;

                            return (
                              <div
                                key={sug.id}
                                data-testid={`reel-suggestion-${sug.id}`}
                                tabIndex={sug.kind === "screenshot" ? 0 : undefined}
                                onFocus={() => setFocusedSuggestionId(sug.id)}
                                onPaste={(e) => {
                                  if (sug.kind === "screenshot") {
                                    void handleSuggestionPaste(e, sug);
                                  }
                                }}
                                className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                                  isDismissed
                                    ? "border-white/[0.05] bg-[#0d1424]/50 opacity-55"
                                    : isApplied
                                    ? "border-emerald-500/35 bg-emerald-500/8"
                                    : focusedSuggestionId === sug.id && sug.kind === "screenshot"
                                    ? "border-amber-400/50 bg-[#0f172a]"
                                    : "border-[#263656] bg-[#0f172a]"
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                                    <span
                                      className={`rounded-md border px-2 py-0.5 text-[10.5px] font-semibold ${meta.badgeClass}`}
                                    >
                                      {meta.label}
                                    </span>
                                    <span className="text-xs font-semibold text-white">
                                      {sug.title}
                                    </span>
                                    {isApplied && (
                                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                                        <Check className="h-3 w-3" />
                                        Применено
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1 shrink-0">
                                    {isDismissed ? (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleSuggestionAction(sug.id, "reopen")}
                                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                        Вернуть
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleSuggestionAction(sug.id, "dismiss")}
                                        className="rounded-md p-1 text-slate-500 hover:text-slate-200 cursor-pointer"
                                        title="Скрыть совет"
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {sug.reason && (
                                  <p className="text-xs leading-relaxed text-slate-300">
                                    {sug.reason}
                                  </p>
                                )}

                                {sug.phrase && (
                                  <div className="rounded-lg border border-white/[0.06] bg-[#131e33] px-2.5 py-1.5 text-[11.5px] text-slate-300">
                                    <span className="text-slate-500">Фраза: </span>
                                    «{sug.phrase}»
                                  </div>
                                )}

                                {sug.kind === "screenshot" && sug.screenshotIdea && (
                                  <div className="text-[11.5px] text-amber-200/90">
                                    Что показать: {sug.screenshotIdea}
                                  </div>
                                )}

                                {/* Linked screenshot preview if already attached */}
                                {linkedOverlay && (
                                  <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/25 bg-[#101c2e] p-2">
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      <img
                                        src={`/api/reels/${encodeURIComponent(detail.slug)}/media/overlay?file=${encodeURIComponent(basename(linkedOverlay.file))}&t=${mediaCacheBust}`}
                                        alt=""
                                        className="h-12 w-12 rounded-md object-cover bg-black border border-white/[0.08]"
                                      />
                                      <div className="text-[11px] text-slate-300 truncate">
                                        <div className="font-medium text-emerald-300">
                                          {linkedOverlay.mode === "fullscreen" ? "На весь экран" : "Карточка"} · {linkedOverlay.duration ?? 4}с
                                        </div>
                                        <div className="text-slate-400 truncate">
                                          {linkedOverlay.at_phrase || "По таймкоду"}
                                        </div>
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteOverlay(linkedOverlay.id)}
                                      className="rounded-md p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                                      title="Убрать скриншот"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                )}

                                {/* Action bar */}
                                {!isDismissed && (
                                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                    {sug.kind === "cut" && sug.phrase && (
                                      <button
                                        type="button"
                                        data-testid={`reel-suggestion-apply-${sug.id}`}
                                        disabled={isBusy}
                                        onClick={() =>
                                          void handleSuggestionAction(
                                            sug.id,
                                            isApplied ? "reopen" : "apply"
                                          )
                                        }
                                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                                          isApplied
                                            ? "border border-white/[0.1] bg-[#131e33] text-slate-300 hover:text-white"
                                            : "bg-rose-500/20 border border-rose-500/40 text-rose-200 hover:bg-rose-500/30"
                                        }`}
                                      >
                                        {isBusy ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : isApplied ? (
                                          <RotateCcw className="h-3.5 w-3.5" />
                                        ) : (
                                          <Scissors className="h-3.5 w-3.5" />
                                        )}
                                        {isApplied ? "Вернуть фразу" : "Вырезать"}
                                      </button>
                                    )}

                                    {sug.kind === "screenshot" && !linkedOverlay && (
                                      <>
                                        <div className="inline-flex rounded-lg border border-[#263656] bg-[#131e33] p-0.5 text-[11px]">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setSuggestionModes((prev) => ({
                                                ...prev,
                                                [sug.id]: "card",
                                              }))
                                            }
                                            className={`rounded-md px-2 py-0.5 cursor-pointer ${
                                              chosenMode === "card"
                                                ? "bg-[#263656] text-white"
                                                : "text-slate-400 hover:text-slate-200"
                                            }`}
                                          >
                                            Карточка
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setSuggestionModes((prev) => ({
                                                ...prev,
                                                [sug.id]: "fullscreen",
                                              }))
                                            }
                                            className={`rounded-md px-2 py-0.5 cursor-pointer ${
                                              chosenMode === "fullscreen"
                                                ? "bg-[#263656] text-white"
                                                : "text-slate-400 hover:text-slate-200"
                                            }`}
                                          >
                                            Весь экран
                                          </button>
                                        </div>

                                        <select
                                          aria-label="Длительность показа"
                                          value={chosenDur}
                                          onChange={(e) =>
                                            setSuggestionDurations((prev) => ({
                                              ...prev,
                                              [sug.id]: Number(e.target.value),
                                            }))
                                          }
                                          className="h-7 rounded-lg border border-[#263656] bg-[#131e33] px-2 text-[11px] text-slate-200"
                                        >
                                          {[2.5, 3, 4, 5, 6].map((sec) => (
                                            <option key={sec} value={sec}>
                                              {sec} сек
                                            </option>
                                          ))}
                                        </select>

                                        <button
                                          type="button"
                                          data-testid={`reel-suggestion-screenshot-${sug.id}`}
                                          disabled={isBusy}
                                          onClick={() => {
                                            pendingSuggestionRef.current = sug;
                                            suggestionFileInputRef.current?.click();
                                          }}
                                          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400/18 border border-amber-400/40 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-400/28 disabled:opacity-50 cursor-pointer"
                                        >
                                          {isBusy ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                          ) : (
                                            <ImageIcon className="h-3.5 w-3.5" />
                                          )}
                                          Вставить скрин
                                        </button>
                                        <span className="text-[11px] text-slate-500">
                                          или кликни и Cmd+V
                                        </span>
                                      </>
                                    )}

                                    {(sug.kind === "framing" || sug.kind === "pacing") &&
                                      sug.configPatch &&
                                      Object.keys(sug.configPatch).length > 0 && (
                                        <button
                                          type="button"
                                          data-testid={`reel-suggestion-apply-${sug.id}`}
                                          disabled={isBusy || isApplied}
                                          onClick={() => void handleSuggestionAction(sug.id, "apply")}
                                          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/30 disabled:opacity-50 cursor-pointer"
                                        >
                                          {isBusy ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                          ) : (
                                            <Check className="h-3.5 w-3.5" />
                                          )}
                                          {isApplied ? "Применено" : "Применить"}
                                        </button>
                                      )}
                                  </div>
                                )}
                              </div>
                            );
                          };

                          return (
                            <>
                              {openSuggestions.length === 0 ? (
                                <div className="rounded-xl border border-dashed border-[#263656] bg-[#0f172a] p-4 text-center text-xs text-slate-400">
                                  {allSuggestions.length === 0
                                    ? "Критичных правок нет — ролик уже смотрится бодро."
                                    : "Открытых советов не осталось."}
                                </div>
                              ) : (
                                <div className="space-y-2.5">
                                  {openSuggestions.map(renderSuggestionCard)}
                                </div>
                              )}

                              {appliedSuggestions.length > 0 && (
                                <div className="pt-1">
                                  <button
                                    type="button"
                                    data-testid="toggle-applied-suggestions"
                                    onClick={() => setShowAppliedSuggestions((v) => !v)}
                                    className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300/90 hover:text-emerald-200 cursor-pointer"
                                  >
                                    {showAppliedSuggestions ? (
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    ) : (
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    )}
                                    Выполнено ({appliedSuggestions.length})
                                  </button>
                                  {showAppliedSuggestions && (
                                    <div className="mt-2 space-y-2.5">
                                      {appliedSuggestions.map(renderSuggestionCard)}
                                    </div>
                                  )}
                                </div>
                              )}

                              {dismissedSuggestions.length > 0 && (
                                <div className="pt-0.5">
                                  <button
                                    type="button"
                                    data-testid="toggle-dismissed-suggestions"
                                    onClick={() => setShowDismissedSuggestions((v) => !v)}
                                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 cursor-pointer"
                                  >
                                    {showDismissedSuggestions ? (
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    ) : (
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    )}
                                    Скрыто ({dismissedSuggestions.length})
                                  </button>
                                  {showDismissedSuggestions && (
                                    <div className="mt-2 space-y-2.5">
                                      {dismissedSuggestions.map(renderSuggestionCard)}
                                    </div>
                                  )}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* TAB 0.5: SCREENSHOT OVERLAYS MANAGER */}
              {rightTab === "overlays" && (
                <div className="space-y-4" data-testid="reel-overlays-panel">
                  {/* Add new screenshot overlay */}
                  <div
                    className="rounded-xl border border-[#263656] bg-[#0f172a] p-4 space-y-3"
                    onPaste={async (e) => {
                      const items = e.clipboardData?.items;
                      if (!items) return;
                      for (let i = 0; i < items.length; i++) {
                        if (items[i].type.startsWith("image/")) {
                          const file = items[i].getAsFile();
                          if (file) {
                            e.preventDefault();
                            setOvImageDataUrl(await readFileAsDataUrl(file));
                            showToast("info", "Скриншот вставлен из буфера");
                            return;
                          }
                        }
                      }
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white">
                        Добавить скриншот в видео
                      </span>
                      <div>
                        <input
                          ref={overlayFileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (f) setOvImageDataUrl(await readFileAsDataUrl(f));
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => overlayFileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 py-1 text-[11px] text-slate-200 hover:border-slate-500 cursor-pointer"
                        >
                          <ImageIcon className="h-3.5 w-3.5 text-amber-400" />
                          Выбрать картинку
                        </button>
                      </div>
                    </div>

                    {ovImageDataUrl ? (
                      <div className="relative inline-flex items-center gap-3 rounded-xl border border-amber-400/35 bg-[#131e33] p-2">
                        <img
                          src={ovImageDataUrl}
                          alt=""
                          className="h-20 w-auto rounded-lg object-contain bg-black"
                        />
                        <button
                          type="button"
                          onClick={() => setOvImageDataUrl(null)}
                          className="rounded-md bg-slate-900/90 p-1 text-slate-300 hover:bg-rose-500/80 hover:text-white cursor-pointer"
                          aria-label="Убрать изображение"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div
                        tabIndex={0}
                        className="rounded-xl border border-dashed border-[#2c4066] bg-[#131e33]/60 px-4 py-4 text-center text-xs text-slate-400 cursor-pointer hover:border-amber-400/50"
                        onClick={() => overlayFileInputRef.current?.click()}
                      >
                        Нажми, чтобы выбрать скриншот, или вставь из буфера (Cmd+V)
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-400">
                          На какой фразе показать
                        </label>
                        <input
                          type="text"
                          data-testid="overlay-phrase-input"
                          value={ovAtPhrase}
                          onChange={(e) => setOvAtPhrase(e.target.value)}
                          placeholder="Первые 3–5 слов из речи..."
                          className="h-8.5 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-400">
                          Или выбрать реплику
                        </label>
                        <select
                          value=""
                          onChange={(e) => {
                            if (e.target.value) setOvAtPhrase(e.target.value);
                          }}
                          className="h-8.5 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
                        >
                          <option value="">Из расшифровки...</option>
                          {(detail.transcript?.segments ?? []).map((s, i) => {
                            const txt = s.text.trim();
                            const preview = txt.split(/\s+/).slice(0, 6).join(" ");
                            return (
                              <option key={s.id ?? i} value={preview}>
                                [{formatTimestamp(s.start)}] {preview}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="inline-flex rounded-lg border border-[#263656] bg-[#131e33] p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setOvMode("card")}
                            className={`rounded-md px-2.5 py-1 cursor-pointer ${
                              ovMode === "card"
                                ? "bg-[#263656] text-white font-medium"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Карточка
                          </button>
                          <button
                            type="button"
                            onClick={() => setOvMode("fullscreen")}
                            className={`rounded-md px-2.5 py-1 cursor-pointer ${
                              ovMode === "fullscreen"
                                ? "bg-[#263656] text-white font-medium"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            На весь экран
                          </button>
                        </div>

                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
                          <span>Показ</span>
                          <input
                            type="number"
                            min={1}
                            max={15}
                            step={0.5}
                            value={ovDuration}
                            onChange={(e) => setOvDuration(Number(e.target.value) || 4)}
                            className="h-7.5 w-16 rounded-lg border border-[#263656] bg-[#131e33] px-2 text-xs text-white"
                          />
                          <span className="text-slate-400">сек</span>
                        </label>

                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
                          <span className="text-slate-400">или с</span>
                          <input
                            type="number"
                            min={0}
                            step={0.5}
                            placeholder="сек"
                            value={ovStartSec}
                            onChange={(e) => setOvStartSec(e.target.value)}
                            className="h-7.5 w-16 rounded-lg border border-[#263656] bg-[#131e33] px-2 text-xs text-white placeholder:text-slate-500"
                          />
                        </label>

                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={ovHideCaptions}
                            onChange={(e) => setOvHideCaptions(e.target.checked)}
                            className="h-3.5 w-3.5 rounded accent-amber-400"
                          />
                          Без субтитров
                        </label>
                      </div>

                      <button
                        type="button"
                        data-testid="overlay-add-btn"
                        disabled={overlayBusy || !ovImageDataUrl}
                        onClick={() => void handleAddManualOverlay()}
                        className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-45 cursor-pointer"
                      >
                        {overlayBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Plus className="h-3.5 w-3.5" />
                        )}
                        Добавить
                      </button>
                    </div>
                  </div>

                  {/* Active overlays list */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Вставки в ролике ({activeOverlays.length})
                      </span>
                      {activeOverlays.length > 0 && (
                        <button
                          type="button"
                          disabled={isJobActive || isBgReelRunning}
                          onClick={() => void handleRunStep("render", true)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400/15 border border-amber-400/35 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                        >
                          <Wand2 className="h-3 w-3" />
                          Пересобрать
                        </button>
                      )}
                    </div>

                    {activeOverlays.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[#263656] bg-[#0f172a] p-5 text-center text-xs text-slate-500">
                        Скриншотов пока нет. Добавьте выше или вставьте прямо из «Советов ИИ».
                      </div>
                    ) : (
                      activeOverlays.map((ov) => (
                        <div
                          key={ov.id}
                          data-testid={`reel-overlay-item-${ov.id}`}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#263656] bg-[#0f172a] p-3"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <img
                              src={`/api/reels/${encodeURIComponent(detail.slug)}/media/overlay?file=${encodeURIComponent(basename(ov.file))}&t=${mediaCacheBust}`}
                              alt=""
                              className="h-14 w-14 shrink-0 rounded-lg border border-white/[0.1] bg-black object-cover"
                            />
                            <div className="min-w-0 space-y-0.5">
                              <div className="truncate text-xs font-semibold text-white">
                                {ov.label || basename(ov.file)}
                              </div>
                              <div className="truncate text-[11.5px] text-slate-400">
                                {ov.at_phrase
                                  ? `Фраза: «${ov.at_phrase}»`
                                  : `С ${ov.start_sec ?? 0} сек`}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <select
                              value={ov.mode ?? "card"}
                              onChange={(e) =>
                                void handleUpdateOverlay(ov.id, {
                                  mode: e.target.value as ReelOverlayMode,
                                })
                              }
                              className="h-7.5 rounded-lg border border-[#263656] bg-[#131e33] px-2 text-[11px] text-slate-200"
                            >
                              <option value="card">Карточка</option>
                              <option value="fullscreen">Весь экран</option>
                            </select>

                            <select
                              value={ov.duration ?? 4}
                              onChange={(e) =>
                                void handleUpdateOverlay(ov.id, {
                                  duration: Number(e.target.value),
                                })
                              }
                              className="h-7.5 rounded-lg border border-[#263656] bg-[#131e33] px-2 text-[11px] text-slate-200"
                            >
                              {[2, 2.5, 3, 4, 5, 6, 8].map((sec) => (
                                <option key={sec} value={sec}>
                                  {sec} сек
                                </option>
                              ))}
                            </select>

                            <button
                              type="button"
                              onClick={() => void handleDeleteOverlay(ov.id)}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                              title="Удалить скриншот"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* TAB 1: REVISIONS & RE-RENDER */}
              {rightTab === "revise" && (
                <div className="space-y-5">
                  {/* Hook Title editor */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-3.5">
                    <div className="mb-1.5 flex items-center justify-between">
                      <label
                        htmlFor="hook-title-input"
                        className="text-xs font-semibold text-slate-200"
                      >
                        Плашка сверху (необязательно)
                      </label>
                      <span className="text-[11px] text-slate-500">
                        Оставь пустым для живого кадра без плашки
                      </span>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <textarea
                        id="hook-title-input"
                        data-testid="reel-hook-input"
                        rows={2}
                        value={hookTitle}
                        onChange={(e) => {
                          setHookTitle(e.target.value);
                          setConfigDirty(true);
                        }}
                        placeholder={"Например:\nКак я убрал рутину\nиз монтажа рилсов"}
                        className="flex-1 resize-none rounded-lg border border-[#263656] bg-[#131e33] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={savingConfig}
                        onClick={() => void handleSaveConfig()}
                        className="inline-flex items-center justify-center gap-1.5 self-end rounded-lg border border-[#263656] bg-[#192845] px-3.5 py-2 text-xs font-medium text-slate-100 transition hover:border-amber-400/60 hover:bg-[#22355a] disabled:opacity-50 sm:self-stretch"
                      >
                        {savingConfig ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="h-3.5 w-3.5 text-amber-400" />
                        )}
                        Сохранить
                      </button>
                    </div>
                  </div>

                  {/* AI Revision Composer */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="revision-feedback-input"
                        className="text-xs font-semibold text-white"
                      >
                        Что переделать. Скриншот — Cmd+V
                      </label>
                      <div>
                        <input
                          ref={screenshotInputRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) readImageFileToDataUrl(f);
                            e.target.value = "";
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => screenshotInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-slate-500 hover:text-white"
                        >
                          <ImageIcon className="h-3.5 w-3.5 text-amber-400" />
                          Прикрепить скрин
                        </button>
                      </div>
                    </div>

                    <textarea
                      id="revision-feedback-input"
                      data-testid="revision-feedback-input"
                      rows={4}
                      value={feedbackText}
                      onChange={(e) => setFeedbackText(e.target.value)}
                      onPaste={handleFeedbackPaste}
                      placeholder="Например: «Субтитры слишком высоко, опусти ниже. Замени слово Куа на QA и вырежи оговорку в конце. Можно просто вставить скрин кадра через Cmd+V»"
                      className="w-full rounded-xl border border-[#263656] bg-[#131e33] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                    />

                    {/* Clipboard screenshot preview */}
                    {screenshotDataUrl && (
                      <div
                        data-testid="revision-screenshot-preview"
                        className="relative inline-flex items-start gap-3 rounded-xl border border-amber-400/40 bg-[#131e33] p-2"
                      >
                        <img
                          src={screenshotDataUrl}
                          alt="Прикреплённый скриншот"
                          className="h-24 w-auto rounded-lg object-contain bg-black"
                        />
                        <div className="pr-6 text-xs text-slate-300">
                          <div className="font-medium text-amber-300">Скриншот прикреплён</div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            Будет передан ИИ-монтажёру вместе с комментарием
                          </div>
                        </div>
                        <button
                          type="button"
                          data-testid="revision-screenshot-remove"
                          onClick={() => setScreenshotDataUrl(null)}
                          className="absolute right-2 top-2 rounded-md bg-slate-900/90 p-1 text-slate-300 hover:bg-rose-500/80 hover:text-white"
                          aria-label="Удалить скриншот"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={autoRerender}
                          onChange={(e) => setAutoRerender(e.target.checked)}
                          className="h-4 w-4 rounded border-[#263656] bg-[#131e33] accent-amber-400"
                        />
                        Автоматически пересобрать после правок ИИ
                      </label>

                      <button
                        type="button"
                        data-testid="revision-submit-btn"
                        disabled={revising || isJobActive}
                        onClick={() => void handleSubmitRevision()}
                        className="inline-flex h-10 items-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
                      >
                        {revising ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Wand2 className="h-4 w-4" />
                        )}
                        Переделать
                      </button>
                    </div>
                  </div>

                  {/* Latest AI revision result */}
                  {lastAiRevision && (
                    <div
                      data-testid="revision-ai-summary"
                      className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-100"
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                        <Sparkles className="h-3.5 w-3.5" />
                        Что изменил ИИ
                      </div>
                      <p className="mt-1 whitespace-pre-wrap leading-relaxed">
                        {lastAiRevision.aiSummary || "Конфигурация обновлена."}
                      </p>
                      {lastAiRevision.configDiff &&
                        Object.keys(lastAiRevision.configDiff).length > 0 && (
                          <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-[#091522] p-2 font-mono text-[11px] text-emerald-200/90">
                            {JSON.stringify(lastAiRevision.configDiff, null, 2)}
                          </pre>
                        )}
                    </div>
                  )}

                  {/* Revision history */}
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                      <History className="h-3.5 w-3.5" />
                      История правок и версий ({detail.revisions.length})
                    </div>

                    {detail.revisions.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[#263656] bg-[#0f172a] px-4 py-5 text-center text-xs text-slate-500">
                        Пока правок не было. Опишите замечание выше или вставьте скриншот.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {detail.revisions.map((rev) => (
                          <div
                            key={rev.id}
                            className="rounded-xl border border-[#263656] bg-[#0f172a] p-3 text-xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="font-medium text-slate-100 whitespace-pre-wrap">
                                {rev.feedbackText}
                              </p>
                              <span className="shrink-0 text-[11px] text-slate-500">
                                {formatDateTime(rev.createdAt)}
                              </span>
                            </div>
                            {rev.screenshotPath && (
                              <div className="mt-2">
                                <img
                                  src={`/api/reels/${encodeURIComponent(detail.slug)}/media/revision?file=${encodeURIComponent(
                                    basename(rev.screenshotPath)
                                  )}`}
                                  alt="Скриншот правки"
                                  className="max-h-28 rounded-lg border border-[#263656] object-contain bg-black"
                                  loading="lazy"
                                />
                              </div>
                            )}
                            {rev.aiSummary && (
                              <div className="mt-2 rounded-lg bg-[#131e33] px-2.5 py-2 text-[11px] text-slate-300">
                                <span className="font-semibold text-amber-300">ИИ: </span>
                                {rev.aiSummary}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Past render jobs */}
                    {detail.jobs.length > 0 && (
                      <div className="pt-2">
                        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          Запуски пайплайна ({detail.jobs.length})
                        </div>
                        <div className="space-y-1.5">
                          {detail.jobs.slice(0, 8).map((j) => (
                            <div
                              key={j.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1f2e4b] bg-[#0f172a] px-3 py-2 text-xs"
                            >
                              <div className="flex items-center gap-2">
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    j.status === "success"
                                      ? "bg-emerald-400"
                                      : j.status === "error"
                                      ? "bg-rose-400"
                                      : "bg-amber-400"
                                  }`}
                                />
                                <span className="font-medium text-slate-200">
                                  {j.step === "transcribe" ? "Транскрипт" : "Сборка"}
                                </span>
                                {(j.durationBefore || j.durationAfter) && (
                                  <span className="text-slate-400">
                                    {formatDuration(j.durationBefore)} →{" "}
                                    {formatDuration(j.durationAfter)}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-3 text-[11px] text-slate-500">
                                {j.error && (
                                  <span className="max-w-[200px] truncate text-rose-400">
                                    {j.error}
                                  </span>
                                )}
                                <span>{formatDateTime(j.startedAt)}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: TRANSCRIPT & CUTS */}
              {rightTab === "transcript" && (
                <div className="space-y-5">
                  {!detail.transcript ? (
                    <div className="rounded-xl border border-dashed border-[#263656] bg-[#0f172a] p-8 text-center">
                      <p className="text-sm font-medium text-white">Транскрипт ещё не создан</p>
                      <p className="mt-1 text-xs text-slate-400">
                        Запусти расшифровку, чтобы видеть реплики и вырезать лишнее в один клик
                      </p>
                      <button
                        type="button"
                        disabled={isJobActive}
                        onClick={() => void handleRunStep("transcribe")}
                        className="mt-4 inline-flex items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                      >
                        <FileText className="h-4 w-4" />
                        Сделать транскрипт
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* Selection quick-cut bar */}
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#263656] bg-[#0f172a] px-3.5 py-2.5">
                        <span className="text-xs text-slate-300">
                          Нажми на реплику, чтобы вырезать или вернуть. Для части фразы выдели текст мышкой.
                        </span>
                        {selectedTranscriptText && (
                          <button
                            type="button"
                            onClick={() => addDropPhrase(selectedTranscriptText)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-2.5 py-1 text-xs font-medium text-rose-200 border border-rose-500/40 hover:bg-rose-500/30 cursor-pointer"
                          >
                            <Scissors className="h-3.5 w-3.5" />
                            Вырезать: «{selectedTranscriptText.slice(0, 32)}
                            {selectedTranscriptText.length > 32 ? "…" : ""}»
                          </button>
                        )}
                      </div>

                      {/* Descript-style Click-to-Strikethrough Segments list */}
                      <div
                        data-testid="transcript-segments-list"
                        className="max-h-80 space-y-1.5 overflow-y-auto pr-1"
                        onMouseUp={() => {
                          const sel = window.getSelection()?.toString().trim() ?? "";
                          if (sel.length >= 2) {
                            setSelectedTranscriptText(sel);
                          }
                        }}
                      >
                        {detail.transcript.segments.map((seg, idx) => {
                          const segText = seg.text.trim();
                          const isDropped = activeDropList.some((d) =>
                            isPhraseMatchedInSegment(segText, d)
                          );
                          return (
                            <div
                              key={seg.id ?? idx}
                              role="button"
                              tabIndex={0}
                              data-testid={`transcript-segment-${idx}`}
                              data-dropped={isDropped ? "true" : "false"}
                              title={isDropped ? "Вернуть фразу" : "Вырезать фразу"}
                              onClick={() => {
                                const sel = window.getSelection()?.toString().trim() ?? "";
                                if (sel.length >= 2 && sel !== segText) {
                                  return;
                                }
                                toggleDropSegment(segText);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  toggleDropSegment(segText);
                                }
                              }}
                              className={`group flex items-start gap-3 rounded-xl border px-3 py-2 text-xs transition cursor-pointer select-text ${
                                isDropped
                                  ? "line-through text-rose-300/60 bg-rose-500/10 border-rose-500/25 hover:bg-rose-500/15"
                                  : "border-[#223250] bg-[#0f172a] text-slate-200 hover:border-amber-400/40 hover:bg-[#142038]"
                              }`}
                            >
                              <span className="mt-0.5 shrink-0 font-mono text-[11px] text-slate-500 no-underline">
                                [{formatTimestamp(seg.start)} – {formatTimestamp(seg.end)}]
                              </span>
                              <span
                                className={`flex-1 leading-relaxed ${
                                  isDropped ? "line-through text-rose-300/60" : ""
                                }`}
                              >
                                {segText}
                              </span>
                              {isDropped ? (
                                <span className="shrink-0 rounded-md border border-rose-500/30 bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-medium text-rose-200 no-underline inline-block">
                                  Вырезано · вернуть
                                </span>
                              ) : (
                                <span className="shrink-0 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setOvAtPhrase(segText.split(/\s+/).slice(0, 5).join(" "));
                                      setRightTab("overlays");
                                    }}
                                    className="rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-200 hover:bg-amber-400/20 cursor-pointer"
                                  >
                                    + Скрин
                                  </button>
                                  <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-slate-400">
                                    Вырезать
                                  </span>
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}

                  {/* Active dropped phrases list */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-white">
                        Вырезанные фразы
                      </h3>
                      <span className="text-[11px] text-slate-400">
                        {activeDropList.length} шт.
                      </span>
                    </div>

                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newDropPhrase}
                        onChange={(e) => setNewDropPhrase(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addDropPhrase(newDropPhrase);
                          }
                        }}
                        placeholder="Фраза или дубль, которые нужно вырезать..."
                        className="h-8 flex-1 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => addDropPhrase(newDropPhrase)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#263656] bg-[#192845] px-3 text-xs font-medium text-slate-200 hover:bg-[#22355a] cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Добавить
                      </button>
                    </div>

                    {activeDropList.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {activeDropList.map((phrase, idx) => (
                          <span
                            key={`${phrase}-${idx}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-200"
                          >
                            <span>{phrase}</span>
                            <button
                              type="button"
                              onClick={() => removeDropPhrase(idx)}
                              className="text-rose-300 hover:text-white cursor-pointer"
                              aria-label="Убрать из вырезок"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Per-reel word replacements */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-3.5 space-y-2.5">
                    <h3 className="text-xs font-semibold text-white">
                      Замены слов
                    </h3>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                      <input
                        type="text"
                        value={newFixFrom}
                        onChange={(e) => setNewFixFrom(e.target.value)}
                        placeholder="Как распозналось (напр. Куа)"
                        className="h-8 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={newFixTo}
                        onChange={(e) => setNewFixTo(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addLocalFix();
                          }
                        }}
                        placeholder="Как написать (напр. QA)"
                        className="h-8 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={addLocalFix}
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-[#263656] bg-[#192845] px-3 text-xs font-medium text-slate-200 hover:bg-[#22355a]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Добавить замену
                      </button>
                    </div>

                    {localFixEntries.length > 0 && (
                      <div className="divide-y divide-[#1f2e4b] rounded-lg border border-[#263656] bg-[#131e33]">
                        {localFixEntries.map(([from, to]) => (
                          <div
                            key={from}
                            className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs"
                          >
                            <div className="flex items-center gap-2">
                              <span className="text-slate-300">{from}</span>
                              <span className="text-slate-500">→</span>
                              <span className="font-medium text-emerald-300">{to}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => removeLocalFix(from)}
                              className="text-slate-400 hover:text-rose-400"
                              aria-label="Удалить замену"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={savingConfig}
                      onClick={() => void handleSaveConfig()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#263656] bg-[#0f172a] px-4 text-xs font-medium text-slate-200 hover:bg-[#192845]"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Сохранить
                    </button>
                    <button
                      type="button"
                      disabled={savingConfig || isJobActive}
                      onClick={() => void handleRunStep("render", true)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                    >
                      <Wand2 className="h-3.5 w-3.5" />
                      Сохранить и пересобрать
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 3: MONTAGE PARAMETERS */}
              {rightTab === "config" && (
                <div className="space-y-4">
                  {/* Cut / Pacing */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-white">Темп нарезки</h3>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={effectiveConfig.cut?.clicks ?? true}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              cut: { ...(prev.cut ?? {}), clicks: e.target.checked },
                            }))
                          }
                          className="h-4 w-4 rounded accent-amber-400"
                        />
                        Вырезать цоканье
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="space-y-1 text-xs">
                        <div className="flex justify-between text-slate-300">
                          <span>Отступ</span>
                          <span className="font-mono text-amber-300">
                            {(effectiveConfig.cut?.pad ?? 0.08).toFixed(2)}s
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.03}
                          max={0.2}
                          step={0.01}
                          value={effectiveConfig.cut?.pad ?? 0.08}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              cut: { ...(prev.cut ?? {}), pad: Number(e.target.value) },
                            }))
                          }
                          className="w-full accent-amber-400"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <div className="flex justify-between text-slate-300">
                          <span>Мин. пауза</span>
                          <span className="font-mono text-amber-300">
                            {(effectiveConfig.cut?.min_silence ?? 0.3).toFixed(2)}s
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.15}
                          max={0.6}
                          step={0.01}
                          value={effectiveConfig.cut?.min_silence ?? 0.3}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              cut: { ...(prev.cut ?? {}), min_silence: Number(e.target.value) },
                            }))
                          }
                          className="w-full accent-amber-400"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <div className="flex justify-between text-slate-300">
                          <span>Порог тишины</span>
                          <span className="font-mono text-amber-300">
                            {effectiveConfig.cut?.noise_db ?? -35} dB
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-45}
                          max={-25}
                          step={1}
                          value={effectiveConfig.cut?.noise_db ?? -35}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              cut: { ...(prev.cut ?? {}), noise_db: Number(e.target.value) },
                            }))
                          }
                          className="w-full accent-amber-400"
                        />
                      </label>
                    </div>
                  </div>

                  {/* Zoom */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-white">Панчин-зум</h3>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={zoomEnabled}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              zoom: {
                                ...(prev.zoom ?? {}),
                                punch: e.target.checked ? 1.15 : 1.0,
                              },
                            }))
                          }
                          className="h-4 w-4 rounded accent-amber-400"
                        />
                        Включить панчин-зум
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="space-y-1 text-xs">
                        <div className="flex justify-between text-slate-300">
                          <span>Кратность</span>
                          <span className="font-mono text-amber-300">
                            {(effectiveConfig.zoom?.punch ?? 1.15).toFixed(2)}x
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1.0}
                          max={1.35}
                          step={0.01}
                          value={effectiveConfig.zoom?.punch ?? 1.15}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              zoom: { ...(prev.zoom ?? {}), punch: Number(e.target.value) },
                            }))
                          }
                          className="w-full accent-amber-400"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <span className="text-slate-300">Пауза смены, сек</span>
                        <input
                          type="number"
                          step={0.05}
                          min={0}
                          max={3}
                          value={effectiveConfig.zoom?.switch_on_gap ?? 0.35}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              zoom: { ...(prev.zoom ?? {}), switch_on_gap: Number(e.target.value) },
                            }))
                          }
                          className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <span className="text-slate-300">Позиция лица</span>
                        <input
                          type="number"
                          step={10}
                          min={100}
                          max={1850}
                          value={effectiveConfig.zoom?.face_y ?? 900}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              zoom: { ...(prev.zoom ?? {}), face_y: Number(e.target.value) },
                            }))
                          }
                          className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        />
                      </label>
                    </div>
                  </div>

                  {/* Audio */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Volume2 className="h-4 w-4 text-sky-400" />
                      <h3 className="text-xs font-semibold text-white">Звук и шумодав</h3>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-xs">
                        <span className="text-slate-300">Очистка голоса</span>
                        <select
                          value={effectiveConfig.audio?.enhance ?? "deepfilternet"}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              audio: {
                                ...(prev.audio ?? {}),
                                enhance: e.target.value as "deepfilternet" | "none",
                              },
                            }))
                          }
                          className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        >
                          <option value="deepfilternet">ИИ-шумодав</option>
                          <option value="none">Без шумодава</option>
                        </select>
                      </label>

                      <label className="space-y-1 text-xs">
                        <span className="text-slate-300">Сила шумодава</span>
                        <select
                          value={
                            effectiveConfig.audio?.atten_lim === null ||
                            effectiveConfig.audio?.atten_lim === undefined
                              ? "full"
                              : String(effectiveConfig.audio.atten_lim)
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            updateLocalConfig((prev) => ({
                              ...prev,
                              audio: {
                                ...(prev.audio ?? {}),
                                atten_lim: val === "full" ? null : Number(val),
                              },
                            }));
                          }}
                          className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        >
                          <option value="full">Полная сила (по умолчанию)</option>
                          <option value="12">Мягкий режим (12 дБ)</option>
                          <option value="18">Средний режим (18 дБ)</option>
                        </select>
                      </label>
                    </div>
                  </div>

                  {/* Captions */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-white">Субтитры</h3>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={effectiveConfig.captions?.uppercase ?? false}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              captions: { ...(prev.captions ?? {}), uppercase: e.target.checked },
                            }))
                          }
                          className="h-4 w-4 rounded accent-amber-400"
                        />
                        Все заглавные
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <label className="space-y-1 text-xs">
                        <span className="text-slate-300">Размер</span>
                        <input
                          type="number"
                          min={24}
                          max={120}
                          value={effectiveConfig.captions?.size ?? 64}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              captions: { ...(prev.captions ?? {}), size: Number(e.target.value) },
                            }))
                          }
                          className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <span className="text-slate-300">Высота субтитров</span>
                        <input
                          type="number"
                          step={10}
                          min={200}
                          max={1700}
                          value={effectiveConfig.captions?.center_y ?? 1300}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              captions: {
                                ...(prev.captions ?? {}),
                                center_y: Number(e.target.value),
                              },
                            }))
                          }
                          className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <span className="text-slate-300">Слов в строке</span>
                        <input
                          type="number"
                          min={1}
                          max={8}
                          value={effectiveConfig.captions?.max_words ?? 3}
                          onChange={(e) =>
                            updateLocalConfig((prev) => ({
                              ...prev,
                              captions: {
                                ...(prev.captions ?? {}),
                                max_words: Number(e.target.value),
                              },
                            }))
                          }
                          className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        />
                      </label>

                      <label className="space-y-1 text-xs">
                        <span className="text-slate-300">Цвет акцента</span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="color"
                            value={effectiveConfig.captions?.active_color ?? "#FFD54A"}
                            onChange={(e) =>
                              updateLocalConfig((prev) => ({
                                ...prev,
                                captions: {
                                  ...(prev.captions ?? {}),
                                  active_color: e.target.value,
                                },
                              }))
                            }
                            className="h-8 w-9 cursor-pointer rounded border border-[#263656] bg-[#131e33] p-0.5"
                          />
                          <input
                            type="text"
                            value={effectiveConfig.captions?.active_color ?? "#FFD54A"}
                            onChange={(e) =>
                              updateLocalConfig((prev) => ({
                                ...prev,
                                captions: {
                                  ...(prev.captions ?? {}),
                                  active_color: e.target.value,
                                },
                              }))
                            }
                            className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2 font-mono text-[11px] text-white"
                          />
                        </div>
                      </label>
                    </div>
                  </div>

                  {/* Telegram CTA Overlay */}
                  <div className="rounded-xl border border-[#263656] bg-[#0f172a] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-white">
                        Плашка Telegram
                      </h3>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={ctaEnabled}
                          onChange={(e) => {
                            if (e.target.checked) {
                              updateLocalConfig((prev) => ({
                                ...prev,
                                cta: {
                                  file:
                                    prev.cta?.file ||
                                    settings?.ctaAssetPath ||
                                    "assets/tg-cta/tg-cta.mov",
                                  at_phrase: prev.cta?.at_phrase || "подписывайся",
                                  hide_captions: prev.cta?.hide_captions ?? true,
                                },
                              }));
                            } else {
                              updateLocalConfig((prev) => ({
                                ...prev,
                                cta: null,
                              }));
                            }
                          }}
                          className="h-4 w-4 rounded accent-amber-400"
                        />
                        Включить плашку
                      </label>
                    </div>

                    {ctaEnabled && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="space-y-1 text-xs">
                          <span className="text-slate-300">Файл анимации</span>
                          <input
                            type="text"
                            value={effectiveConfig.cta?.file ?? ""}
                            onChange={(e) =>
                              updateLocalConfig((prev) => ({
                                ...prev,
                                cta: {
                                  file: e.target.value,
                                  at_phrase: prev.cta?.at_phrase ?? effectiveConfig.cta?.at_phrase ?? "",
                                  hide_captions:
                                    prev.cta?.hide_captions ?? effectiveConfig.cta?.hide_captions ?? true,
                                },
                              }))
                            }
                            className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 font-mono text-[11px] text-white focus:border-amber-400 focus:outline-none"
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="text-slate-300">Появляется на фразе</span>
                          <input
                            type="text"
                            value={effectiveConfig.cta?.at_phrase ?? ""}
                            onChange={(e) =>
                              updateLocalConfig((prev) => ({
                                ...prev,
                                cta: {
                                  file:
                                    prev.cta?.file ??
                                    effectiveConfig.cta?.file ??
                                    settings?.ctaAssetPath ??
                                    "",
                                  at_phrase: e.target.value,
                                  hide_captions:
                                    prev.cta?.hide_captions ?? effectiveConfig.cta?.hide_captions ?? true,
                                },
                              }))
                            }
                            placeholder="подписывайся на телеграм"
                            className="h-8 w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                          />
                        </label>

                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300 sm:col-span-2">
                          <input
                            type="checkbox"
                            checked={effectiveConfig.cta?.hide_captions ?? true}
                            onChange={(e) =>
                              updateLocalConfig((prev) => ({
                                ...prev,
                                cta: {
                                  file:
                                    prev.cta?.file ??
                                    effectiveConfig.cta?.file ??
                                    settings?.ctaAssetPath ??
                                    "",
                                  at_phrase: prev.cta?.at_phrase ?? effectiveConfig.cta?.at_phrase ?? "",
                                  hide_captions: e.target.checked,
                                },
                              }))
                            }
                            className="h-4 w-4 rounded accent-amber-400"
                          />
                          Скрывать субтитры во время показа плашки
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Save buttons */}
                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="save-reel-config-btn"
                      disabled={savingConfig}
                      onClick={() => void handleSaveConfig()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#263656] bg-[#0f172a] px-4 text-xs font-medium text-slate-100 transition hover:border-amber-400/60 hover:bg-[#192845] disabled:opacity-50"
                    >
                      {savingConfig ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5 text-amber-400" />
                      )}
                      Сохранить настройки
                    </button>

                    <button
                      type="button"
                      disabled={savingConfig || isJobActive}
                      onClick={() => void handleRunStep("render", true)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
                    >
                      <Wand2 className="h-3.5 w-3.5" />
                      Сохранить и пересобрать
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Rebuild with selected fixes modal */}
      {rebuildModalOpen && detail && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!rebuildSubmitting) setRebuildModalOpen(false);
          }}
        >
          <div
            data-testid="reel-rebuild-modal"
            className="w-full max-w-lg rounded-2xl border border-white/[0.1] bg-[#0f172a] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <h3 className="text-sm font-semibold text-white">Выбор правок</h3>
              <button
                type="button"
                disabled={rebuildSubmitting}
                onClick={() => setRebuildModalOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[65vh] overflow-y-auto px-5 py-4 space-y-4">
              {selectableOpenSuggestions.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Советы редактора
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const allSelectableIds = selectableOpenSuggestions.map((s) => s.id);
                        const allChecked = allSelectableIds.every((id) =>
                          rebuildSelectedIds.includes(id)
                        );
                        setRebuildSelectedIds((prev) =>
                          allChecked
                            ? prev.filter((id) => !allSelectableIds.includes(id))
                            : Array.from(new Set([...prev, ...allSelectableIds]))
                        );
                      }}
                      className="text-[11px] font-medium text-amber-300 hover:text-amber-200 cursor-pointer"
                    >
                      {selectableOpenSuggestions.every((s) =>
                        rebuildSelectedIds.includes(s.id)
                      )
                        ? "Снять все"
                        : "Выбрать все"}
                    </button>
                  </div>

                  <div className="space-y-2">
                    {selectableOpenSuggestions.map((sug) => {
                      const meta = SUGGESTION_KIND_META[sug.kind] ?? SUGGESTION_KIND_META.hook_tip;
                      const checked = rebuildSelectedIds.includes(sug.id);
                      return (
                        <label
                          key={sug.id}
                          className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition ${
                            checked
                              ? "border-amber-400/45 bg-amber-400/8"
                              : "border-white/[0.08] bg-[#131e33]/70 hover:border-white/[0.15]"
                          }`}
                        >
                          <input
                            type="checkbox"
                            data-testid={`rebuild-choice-${sug.id}`}
                            checked={checked}
                            onChange={() => toggleRebuildSelection(sug.id)}
                            className="mt-0.5 h-4 w-4 rounded accent-amber-400"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.badgeClass}`}
                              >
                                {meta.label}
                              </span>
                              <span className="text-xs font-medium text-white">
                                {sug.title}
                              </span>
                            </div>
                            {sug.phrase && (
                              <p className="text-[11px] text-slate-400 line-clamp-2">
                                «{sug.phrase}»
                              </p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {appliedSuggestions.length > 0 && (
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300/85">
                    Уже добавлено
                  </span>
                  <div className="space-y-1.5">
                    {appliedSuggestions.map((sug) => {
                      const meta = SUGGESTION_KIND_META[sug.kind] ?? SUGGESTION_KIND_META.hook_tip;
                      const canToggle = sug.kind === "cut";
                      const checked = rebuildSelectedIds.includes(sug.id);
                      return (
                        <label
                          key={sug.id}
                          className={`flex items-center gap-3 rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 ${
                            canToggle ? "cursor-pointer" : "cursor-default"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={canToggle ? checked : true}
                            disabled={!canToggle}
                            onChange={() => {
                              if (canToggle) toggleRebuildSelection(sug.id);
                            }}
                            className="h-4 w-4 rounded accent-emerald-400 disabled:opacity-70"
                          />
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs text-slate-200">
                            {sug.title}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {selectableOpenSuggestions.length === 0 && appliedSuggestions.length === 0 && (
                <p className="text-xs text-slate-300">
                  Новых советов для автоприменения нет — ролик пересоберётся с текущими настройками.
                </p>
              )}

              {(activeDropList.length > 0 || activeOverlays.length > 0 || localFixEntries.length > 0) && (
                <div className="rounded-lg border border-white/[0.06] bg-[#131e33]/60 px-3 py-2 text-[11px] text-slate-400">
                  В сборку также войдут текущие настройки:{" "}
                  {[
                    activeDropList.length > 0 ? `вырезки (${activeDropList.length})` : null,
                    activeOverlays.length > 0 ? `скриншоты (${activeOverlays.length})` : null,
                    localFixEntries.length > 0 ? `правки слов (${localFixEntries.length})` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.08] px-5 py-3">
              <button
                type="button"
                disabled={rebuildSubmitting}
                onClick={() => setRebuildModalOpen(false)}
                className="inline-flex h-8 items-center rounded-lg border border-white/[0.1] px-3 text-xs font-medium text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
              >
                Отмена
              </button>
              <button
                type="button"
                data-testid="reel-rebuild-confirm-btn"
                disabled={rebuildSubmitting || isJobActive || isBgReelRunning}
                onClick={() => void handleConfirmRebuild()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
              >
                {rebuildSubmitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" />
                )}
                {(() => {
                  const newCount = selectableOpenSuggestions.filter((s) =>
                    rebuildSelectedIds.includes(s.id)
                  ).length;
                  return newCount > 0 ? `Применить (${newCount}) и пересобрать` : "Пересобрать";
                })()}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
