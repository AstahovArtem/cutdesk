import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Download,
  FileText,
  Film,
  FolderOpen,
  History,
  Image as ImageIcon,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  Video,
  Volume2,
  Wand2,
  X,
} from "lucide-react";
import {
  CONTENT_STATUS_LABELS,
  type ContentItem,
  type IntakeScanCandidate,
  type ReelConfig,
  type ReelJob,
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
type RightTab = "revise" | "transcript" | "config";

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
  initialSlug?: string | null;
  embedded?: boolean;
  linkedItem?: ContentItem | null;
  onOpenItem?: (itemId: string, tab: "plan" | "tg" | "script") => void;
}

export function MontagePage({
  initialSlug,
  embedded = false,
  linkedItem = null,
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
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const linkedItemRef = useRef<ContentItem | null>(linkedItem);
  linkedItemRef.current = linkedItem;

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
        const data = await apiJson<ReelProjectDetail>(`/api/reels/${encodeURIComponent(slug)}`);
        syncDetailState(data, keepMediaTab);
        return data;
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

  const handleImportCandidate = async (candidate: IntakeScanCandidate) => {
    const binding = candidateBindings[candidate.filePath] ?? {
      itemId: candidate.suggestedItemId ?? "",
      slug: candidate.suggestedSlug ?? "",
      copyMode: "move" as const,
    };
    setImportingPath(candidate.filePath);
    try {
      const imported = await apiJson<ReelProjectDetail>("/api/reels/intake/import", {
        method: "POST",
        body: JSON.stringify({
          filePath: candidate.filePath,
          itemId: binding.itemId || undefined,
          slug: binding.slug.trim() || undefined,
          copyMode: binding.copyMode,
        }),
      });
      setCandidates((prev) => prev.filter((c) => c.filePath !== candidate.filePath));
      await loadProjects(imported.slug);
      setSelectedSlug(imported.slug);
      syncDetailState(imported);
      showToast("ok", `Видео импортировано в проект «${imported.slug}»`);
    } catch (error) {
      showToast("err", `Не удалось импортировать файл: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setImportingPath(null);
    }
  };

  const handleUploadFile = async (file: File) => {
    setUploadingFile(true);
    try {
      const form = new FormData();
      form.append("video", file);
      if (uploadTargetItemId) form.append("itemId", uploadTargetItemId);
      if (uploadTargetSlug.trim()) form.append("slug", uploadTargetSlug.trim());

      const imported = await apiJson<ReelProjectDetail>("/api/reels/intake/upload", {
        method: "POST",
        body: form,
      });
      setUploadTargetSlug("");
      await loadProjects(imported.slug);
      setSelectedSlug(imported.slug);
      syncDetailState(imported);
      showToast("ok", `Загружен файл «${file.name}» → проект «${imported.slug}»`);
    } catch (error) {
      showToast("err", `Ошибка загрузки видео: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setUploadingFile(false);
    }
  };

  const handlePickDiskVideo = async () => {
    const native = getStudioNative();
    if (native?.pickVideoFile) {
      const picked = await native.pickVideoFile(settings?.downloadsDir);
      if (picked) {
        setImportingPath(picked);
        try {
          const imported = await apiJson<ReelProjectDetail>("/api/reels/intake/import", {
            method: "POST",
            body: JSON.stringify({
              filePath: picked,
              itemId: uploadTargetItemId || undefined,
              slug: uploadTargetSlug.trim() || undefined,
              copyMode: "copy",
            }),
          });
          setUploadTargetSlug("");
          await loadProjects(imported.slug);
          setSelectedSlug(imported.slug);
          syncDetailState(imported);
          showToast("ok", `Видео «${basename(picked)}» добавлено в проект «${imported.slug}»`);
        } catch (error) {
          showToast("err", `Ошибка импорта: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          setImportingPath(null);
        }
        return;
      }
    }
    uploadInputRef.current?.click();
  };

  const handleDropFiles = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleUploadFile(file);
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
      await loadProjects(updated.slug);
      showToast("ok", "Ролик принят. Статус: Смонтировано");
    } catch (error) {
      showToast("err", `Ошибка при принятии: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setAccepting(false);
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
    ? `/api/reels/${encodeURIComponent(detail.slug)}/media/sheet?t=${mediaCacheBust}`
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
                Перетащи видео сюда или нажми «Файлы загружены»
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={uploadInputRef}
              type="file"
              accept="video/*,.mov,.mp4,.m4v"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadFile(f);
                e.target.value = "";
              }}
            />

            <select
              aria-label="Привязать загружаемый файл к рилсу"
              value={uploadTargetItemId}
              onChange={(e) => setUploadTargetItemId(e.target.value)}
              className="h-8.5 max-w-[190px] rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
            >
              <option value="">Новый рилс (авто-слаг)</option>
              {reelItems
                .filter((it) => it.status !== "published")
                .map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.title}
                  </option>
                ))}
            </select>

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
                        <option value="">Новый проект (без привязки)</option>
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
                      { id: "sheet", label: "Кадры", available: Boolean(detail.sheetImage) },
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

              {/* Multiple source video selector when on source tab */}
              {mediaTab === "source" && detail.sourceVideos.length > 1 && (
                <div className="mb-3 flex items-center gap-2 text-xs">
                  <span className="text-slate-400">Файл исходника:</span>
                  <select
                    value={selectedSourceVideo}
                    onChange={(e) => {
                      setSelectedSourceVideo(e.target.value);
                      setMediaCacheBust(Date.now());
                    }}
                    className="flex-1 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 py-1 text-xs text-slate-200"
                  >
                    {detail.sourceVideos.map((v) => (
                      <option key={v} value={v}>
                        {basename(v)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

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
                  (detail.sheetImage ? (
                    <img
                      key={`sheet-${detail.slug}-${mediaCacheBust}`}
                      data-testid="reel-sheet-image"
                      src={sheetMediaUrl}
                      alt="Контакт-лист 6 кадров"
                      className="h-full w-full object-contain bg-black"
                    />
                  ) : (
                    <div className="p-6 text-center text-xs text-slate-400">
                      Контакт-лист появится после первой сборки ролика.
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

          {/* RIGHT COLUMN: ACTIONS, REVIEW, TRANSCRIPT & CONFIG */}
          <div className="space-y-4 xl:col-span-7">
            {/* Action header card */}
            <div className="rounded-2xl border border-[#263656] bg-[#131e33] p-4">
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="truncate text-base font-semibold text-white">
                    {detail.itemTitle || detail.slug}
                  </h2>
                  {detail.itemStatus && (
                    <span className="shrink-0 rounded-full border border-blue-500/30 bg-blue-500/15 px-2.5 py-0.5 text-[11px] font-medium text-blue-300">
                      {CONTENT_STATUS_LABELS[detail.itemStatus]}
                    </span>
                  )}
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
                    disabled={isJobActive}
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
                    data-testid="reel-transcribe-btn"
                    disabled={isJobActive}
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
              <div className="mb-4 flex gap-1.5 border-b border-[#263656] pb-3">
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
                  Параметры монтажа
                </button>
              </div>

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
                        Заголовок на экране (плашка-хук)
                      </label>
                      <span className="text-[11px] text-slate-500">
                        Перенос строки = 2 строки на плашке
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
                                <span className="shrink-0 rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-slate-400 opacity-0 transition-opacity group-hover:opacity-100">
                                  Вырезать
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
    </div>
  );
}
