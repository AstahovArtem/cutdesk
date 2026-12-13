import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentBackgroundJob,
  ContentItem,
  ContentStatus,
  HookVariant,
  PostVersion,
  ProviderStatus,
  ReelFormat,
  ReelGoal,
  ReelProjectSummary,
  Topic,
} from "@studio/shared";
import {
  CONTENT_STATUS_LABELS,
  REEL_FORMAT_LABELS,
  REEL_GOAL_LABELS,
  REEL_GOAL_SHORT,
  SPEECH_RATE_WPS,
} from "@studio/shared";
import {
  Archive,
  ArrowRight,
  CalendarPlus,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  FileText,
  Film,
  Hash,
  History,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  Save,
  Send,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api/client";
import {
  AgentChatPanel,
  type QuickAction,
} from "../components/AgentChatPanel";
import {
  ALL_STATUSES,
  FormatBadge,
  ReelGoalBadge,
  StatusBadge,
} from "../components/StatusBadge";
import { MontagePage } from "./MontagePage";

export interface ReelsPageProps {
  projectId?: string;
  topics: Topic[];
  items: ContentItem[];
  selectedItemId: string | null;
  initialStage?: "script" | "montage";
  initialSlug?: string | null;
  onSelectItemId: (id: string | null) => void;
  onRefreshPlan: () => Promise<void>;
  onOpenTgItem: (itemId: string) => void;
  providerStatus: ProviderStatus | null;
  backgroundJobs?: AgentBackgroundJob[];
  onRefreshJobs?: () => Promise<void>;
}

const REEL_FORMATS: ReelFormat[] = [
  "story",
  "contrast",
  "kitchen",
  "skit",
  "replica",
];

const REEL_GOALS: ReelGoal[] = ["reach", "trust", "convert"];

const SERIES_PRESETS = [
  "Стартап по вечерам",
  "ИИ-агенты в бою",
  "IT-жиза",
  "Свой софт за вечер",
];

const REEL_GOAL_SELECT_TINT: Record<ReelGoal, string> = {
  reach: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/15",
  trust: "border-violet-500/30 bg-violet-500/10 text-violet-200 hover:bg-violet-500/15",
  convert: "border-amber-500/30 bg-amber-500/10 text-amber-200 hover:bg-amber-500/15",
};

const SCRIPT_QUICK_ACTIONS: QuickAction[] = [
  {
    id: "script-interview",
    label: "Мини-интервью",
    prompt:
      "Проведи короткое живое интервью на 3–4 вопроса по этой идее рилса, чтобы вытащить реальные детали, цифры и живые формулировки автора.",
    action: "script_interview",
  },
  {
    id: "script-hooks",
    label: "3 захода",
    prompt:
      "Предложи 3 разных живых устных захода (первых 2–3 секунды) для этого рилса и короткие варианты плашки-хука.",
    action: "script_hooks",
  },
  {
    id: "script-assemble",
    label: "Собрать сценарий",
    prompt:
      "Собери готовый устный сценарий рилса на 30–50 секунд (~75–120 слов) в естественной разговорной речи автора, без письменных штампов.",
    action: "script_assemble",
  },
  {
    id: "script-voice-test",
    label: "Тест голосового",
    prompt:
      "Проверь текущий сценарий «тестом голосового другу»: отметь, какие фразы звучат как письменная статья или ИИ, и перепиши их так, как реально говорят вслух.",
    action: "chat",
  },
];

function countSpokenWords(text: string): number {
  const cleaned = text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[*_`#>]/g, " ")
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function extractClarifications(text: string): string[] {
  const matches: string[] = [];
  const seen = new Set<string>();
  const re = /\[уточнить:\s*([^\]]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const q = m[1].trim();
    if (q && !seen.has(q)) {
      seen.add(q);
      matches.push(q);
    }
  }
  return matches;
}

function replaceOpeningParagraph(body: string, newHook: string): string {
  const trimmed = body.trim();
  if (!trimmed) return newHook.trim();
  const paragraphs = trimmed.split(/\n\s*\n/);
  if (paragraphs.length <= 1) {
    return `${newHook.trim()}\n\n${trimmed}`;
  }
  paragraphs[0] = newHook.trim();
  return paragraphs.join("\n\n");
}

function extractFolderSlug(item: ContentItem): string | null {
  if (item.reelDir) {
    const cleaned = item.reelDir.replace(/\/+$/, "");
    const parts = cleaned.split("/");
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  if (item.id) {
    return item.id.replace(/^reel-/, "");
  }
  return null;
}

export function ReelsPage({
  projectId,
  topics,
  items,
  selectedItemId,
  initialStage,
  initialSlug,
  onSelectItemId,
  onRefreshPlan,
  onOpenTgItem,
  providerStatus,
  backgroundJobs = [],
  onRefreshJobs,
}: ReelsPageProps) {
  const reelItems = useMemo(
    () => items.filter((i) => i.type === "reel"),
    [items],
  );
  const tgItems = useMemo(
    () => items.filter((i) => i.type === "tg"),
    [items],
  );

  const [stage, setStage] = useState<"script" | "montage">(
    initialStage ?? (initialSlug ? "montage" : "script"),
  );
  const [listMode, setListMode] = useState<"active" | "published">("active");
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [ideaExpanded, setIdeaExpanded] = useState(false);
  const [reelProjects, setReelProjects] = useState<ReelProjectSummary[]>([]);
  const [quickUploading, setQuickUploading] = useState(false);
  const [promotingToPlan, setPromotingToPlan] = useState(false);
  const [railDragOver, setRailDragOver] = useState(false);
  const [mountedQuickSlug, setMountedQuickSlug] = useState<string | null>(null);
  const quickVideoInputRef = useRef<HTMLInputElement | null>(null);

  // Fetch reel folders so we can show film indicators and resolve slugs cleanly
  const loadReelProjects = useCallback(async () => {
    try {
      const list = await api.getReels();
      setReelProjects(list);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void loadReelProjects();
  }, [loadReelProjects]);

  // Sync external navigation props (initialStage / initialSlug)
  useEffect(() => {
    if (initialStage) {
      setStage(initialStage);
    } else if (initialSlug) {
      setStage("montage");
    }
  }, [initialStage, initialSlug]);

  // Auto-select matching reel item when initialSlug is passed from Plan
  const syncedInitialSlugRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialSlug || syncedInitialSlugRef.current === initialSlug) return;
    const byProject = reelProjects.find((p) => p.slug === initialSlug);
    const matchedItem =
      (byProject?.itemId
        ? reelItems.find((i) => i.id === byProject.itemId)
        : undefined) ??
      reelItems.find((i) => extractFolderSlug(i) === initialSlug);
    if (matchedItem) {
      syncedInitialSlugRef.current = initialSlug;
      if (matchedItem.id !== selectedItemId) {
        onSelectItemId(matchedItem.id);
      }
      if (matchedItem.status === "published") {
        setListMode("published");
      }
    }
  }, [initialSlug, reelProjects, reelItems, selectedItemId, onSelectItemId]);

  const activeCount = useMemo(
    () => reelItems.filter((i) => i.status !== "published").length,
    [reelItems],
  );
  const publishedCount = reelItems.length - activeCount;

  const filteredReelItems = useMemo(
    () =>
      reelItems.filter((i) =>
        listMode === "active"
          ? i.status !== "published"
          : i.status === "published",
      ),
    [reelItems, listMode],
  );

  const funnelCounts = useMemo(() => {
    let reach = 0;
    let trust = 0;
    let convert = 0;
    for (const item of filteredReelItems) {
      if (item.reelGoal === "trust") trust += 1;
      else if (item.reelGoal === "convert") convert += 1;
      else reach += 1;
    }
    return { reach, trust, convert };
  }, [filteredReelItems]);

  const selectedItem = useMemo(() => {
    if (selectedItemId) {
      const exact = reelItems.find((i) => i.id === selectedItemId);
      if (exact) return exact;
    }
    return filteredReelItems[0] ?? reelItems[0] ?? null;
  }, [selectedItemId, reelItems, filteredReelItems]);

  // Map reel items to existing video project slugs
  const projectByItemId = useMemo(() => {
    const map = new Map<string, ReelProjectSummary>();
    for (const p of reelProjects) {
      if (p.itemId) map.set(p.itemId, p);
    }
    return map;
  }, [reelProjects]);

  const projectBySlug = useMemo(() => {
    const map = new Map<string, ReelProjectSummary>();
    for (const p of reelProjects) {
      map.set(p.slug, p);
    }
    return map;
  }, [reelProjects]);

  const itemHasFootage = useCallback(
    (item: ContentItem): boolean => {
      if (item.reelDir) return true;
      if (projectByItemId.has(item.id)) return true;
      const candidateSlug = extractFolderSlug(item);
      if (candidateSlug && projectBySlug.has(candidateSlug)) return true;
      return false;
    },
    [projectByItemId, projectBySlug],
  );

  const derivedSlug = useMemo<string | null>(() => {
    if (selectedItem) {
      const linkedProject = projectByItemId.get(selectedItem.id);
      if (linkedProject) return linkedProject.slug;
      const candidate = extractFolderSlug(selectedItem);
      if (candidate && projectBySlug.has(candidate)) return candidate;
      if (selectedItem.reelDir && candidate) return candidate;
    }
    if (initialSlug) {
      return initialSlug;
    }
    return null;
  }, [selectedItem, projectByItemId, projectBySlug, initialSlug]);

  // Editor state
  const [title, setTitle] = useState("");
  const [topicId, setTopicId] = useState("");
  const [reelGoal, setReelGoal] = useState<ReelGoal>("reach");
  const [format, setFormat] = useState<ReelFormat>("story");
  const [series, setSeries] = useState("");
  const [status, setStatus] = useState<ContentStatus>("script");
  const [relatedItemId, setRelatedItemId] = useState("");
  const [ideaNotes, setIdeaNotes] = useState("");
  const [hookTitle, setHookTitle] = useState("");
  const [cheatSheet, setCheatSheet] = useState("");
  const [shotNotes, setShotNotes] = useState("");
  const [caption, setCaption] = useState("");
  const [body, setBody] = useState("");

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [captionCopied, setCaptionCopied] = useState(false);

  // Delete safety, context menu & toast
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    item: ContentItem;
    x: number;
    y: number;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(message);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Auto-clear 2-click delete confirmation after 4s
  useEffect(() => {
    if (!confirmDeleteId) return;
    const handle = window.setTimeout(() => {
      setConfirmDeleteId(null);
    }, 4000);
    return () => window.clearTimeout(handle);
  }, [confirmDeleteId]);

  // Clear delete confirmation when selection changes
  useEffect(() => {
    setConfirmDeleteId(null);
  }, [selectedItem?.id]);

  // Close context menu on outside click or Escape
  useEffect(() => {
    if (!contextMenu) return;
    const closeMenu = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
    };
  }, [contextMenu]);

  // Inline refine, hooks, clarifications, versions & repurpose
  const [customPrompt, setCustomPrompt] = useState("");
  const [clarifyAnswers, setClarifyAnswers] = useState<Record<string, string>>(
    {},
  );
  const [hookVariants, setHookVariants] = useState<HookVariant[]>([]);
  const [versions, setVersions] = useState<PostVersion[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [jobStarting, setJobStarting] = useState(false);
  const [repurposing, setRepurposing] = useState(false);
  const [jobError, setJobError] = useState<string | null>(null);

  const hydratedIdRef = useRef<string | null>(null);
  const lastAppliedJobRef = useRef<string | null>(null);

  const clarifications = useMemo(() => extractClarifications(body), [body]);

  // Background jobs for this item (script pipeline / refine / hooks / repurpose)
  const itemJobs = useMemo(() => {
    if (!selectedItem) return [];
    return backgroundJobs.filter(
      (j) =>
        j.itemId === selectedItem.id &&
        (j.kind === "reel_script_pipeline" ||
          j.kind === "reel_script_refine" ||
          j.kind === "reel_script_hooks" ||
          j.kind === "repurpose"),
    );
  }, [backgroundJobs, selectedItem]);

  const activeJob = useMemo(
    () => itemJobs.find((j) => j.status === "running") ?? null,
    [itemJobs],
  );
  const latestJob = itemJobs[0] ?? null;

  const runningItemIds = useMemo(
    () =>
      new Set(
        backgroundJobs
          .filter((j) => j.status === "running" && j.itemId)
          .map((j) => j.itemId as string),
      ),
    [backgroundJobs],
  );

  const loadVersions = useCallback(async (id: string) => {
    setLoadingVersions(true);
    try {
      const list = await api.getPostVersions(id);
      setVersions(list);
    } catch {
      setVersions([]);
    } finally {
      setLoadingVersions(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedItem) {
      hydratedIdRef.current = null;
      return;
    }
    if (hydratedIdRef.current !== selectedItem.id) {
      hydratedIdRef.current = selectedItem.id;
      setTitle(selectedItem.title);
      setTopicId(selectedItem.topicId || topics[0]?.id || "general");
      setReelGoal(selectedItem.reelGoal ?? "reach");
      setFormat(selectedItem.format ?? "story");
      setSeries(selectedItem.series ?? "");
      setStatus(selectedItem.status);
      setRelatedItemId(selectedItem.relatedItemId ?? "");
      setIdeaNotes(selectedItem.notes ?? "");
      setHookTitle(selectedItem.hookTitle ?? "");
      setCheatSheet(selectedItem.cheatSheet ?? "");
      setShotNotes(selectedItem.shotNotes ?? "");
      setCaption(selectedItem.caption ?? "");
      setBody(selectedItem.body ?? "");
      setDirty(false);
      setJobError(null);
      setHookVariants([]);
      setClarifyAnswers({});
      setCustomPrompt("");
      setIdeaExpanded(
        !selectedItem.body?.trim() || selectedItem.status === "idea",
      );
      void loadVersions(selectedItem.id);
    }
  }, [selectedItem, topics, loadVersions]);

  // Auto-apply completed background job result (pipeline / refine / hooks / repurpose)
  useEffect(() => {
    if (!latestJob || latestJob.status !== "success") return;
    if (lastAppliedJobRef.current === latestJob.id) return;
    lastAppliedJobRef.current = latestJob.id;

    if (latestJob.kind === "reel_script_hooks" && latestJob.hooks) {
      setHookVariants(latestJob.hooks);
      return;
    }

    if (latestJob.resultText) {
      setBody(latestJob.resultText);
      if (latestJob.hookTitle && latestJob.hookTitle.trim()) {
        setHookTitle(latestJob.hookTitle);
      }
      if (latestJob.cheatSheet && latestJob.cheatSheet.trim()) {
        setCheatSheet(latestJob.cheatSheet);
      }
      if (latestJob.shotNotes && latestJob.shotNotes.trim()) {
        setShotNotes(latestJob.shotNotes);
      }
      if (latestJob.caption && latestJob.caption.trim()) {
        setCaption(latestJob.caption);
      }
      if (latestJob.reelGoal) {
        setReelGoal(latestJob.reelGoal);
      }
      if (latestJob.series && latestJob.series.trim()) {
        setSeries(latestJob.series);
      }
      if (
        latestJob.kind === "reel_script_pipeline" ||
        latestJob.kind === "repurpose"
      ) {
        setIdeaExpanded(false);
        if (status === "idea") setStatus("script");
      }
      setClarifyAnswers({});
      setDirty(false);
      if (selectedItem) {
        void loadVersions(selectedItem.id);
      }
      void onRefreshPlan();
    }
  }, [latestJob, status, selectedItem, loadVersions, onRefreshPlan]);

  const handleSave = useCallback(async () => {
    if (!selectedItem) return;
    setSaving(true);
    try {
      await api.updateItem(selectedItem.id, {
        title: title.trim() || selectedItem.title,
        topicId,
        reelGoal,
        format,
        series: series.trim(),
        status,
        relatedItemId: relatedItemId || null,
        notes: ideaNotes,
        hookTitle,
        cheatSheet,
        shotNotes,
        caption,
        body,
      });
      setDirty(false);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1600);
      await onRefreshPlan();
    } finally {
      setSaving(false);
    }
  }, [
    selectedItem,
    title,
    topicId,
    reelGoal,
    format,
    series,
    status,
    relatedItemId,
    ideaNotes,
    hookTitle,
    cheatSheet,
    shotNotes,
    caption,
    body,
    onRefreshPlan,
  ]);

  // Auto-save when dirty
  useEffect(() => {
    if (!dirty || !selectedItem) return;
    const handle = window.setTimeout(() => {
      void handleSave();
    }, 1800);
    return () => window.clearTimeout(handle);
  }, [dirty, selectedItem, handleSave]);

  // Cmd+S shortcut on Stage 1
  useEffect(() => {
    if (stage !== "script") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stage, handleSave]);

  const handleCreateNewReel = async () => {
    try {
      const created = await api.createItem({
        projectId,
        title: "Новый рилс",
        type: "reel",
        topicId: topics[0]?.id || "general",
        status: "idea",
        reelGoal: "reach",
        format: "story",
        notes: "",
        body: "",
      });
      await onRefreshPlan();
      hydratedIdRef.current = null;
      setListMode("active");
      setStage("script");
      onSelectItemId(created.id);
    } catch {
      // ignore
    }
  };

  const handleQuickVideoUpload = async (files: File[]) => {
    const validFiles = files.filter((f) => f && f.size > 0);
    if (validFiles.length === 0) return;
    setQuickUploading(true);
    try {
      const form = new FormData();
      for (const file of validFiles) {
        form.append("videos", file);
      }
      form.append("spontaneous", "true");
      form.append("autoProduce", "true");
      if (projectId) form.append("projectId", projectId);

      const res = await fetch("/api/reels/intake/upload", {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      const created = (await res.json()) as { slug: string; itemId?: string | null };
      await Promise.all([onRefreshPlan(), loadReelProjects(), onRefreshJobs?.()]);
      setListMode("active");
      setMountedQuickSlug(created.slug);
      if (created.itemId) {
        hydratedIdRef.current = null;
        onSelectItemId(created.itemId);
      }
      setStage("montage");
      showToast(
        validFiles.length > 1
          ? `Загружено ${validFiles.length} дубля · запущена компоновка и монтаж`
          : "Видео добавлено · запущен авто-монтаж"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Не удалось загрузить видео");
    } finally {
      setQuickUploading(false);
    }
  };

  const handleQuickPickVideo = async () => {
    const native = (
      window as unknown as {
        studioNative?: {
          pickVideoFile?: (defaultPath?: string) => Promise<string | null>;
          pickVideoFiles?: (defaultPath?: string) => Promise<string[]>;
        };
      }
    ).studioNative;
    if (native?.pickVideoFiles || native?.pickVideoFile) {
      const pickedPaths = native.pickVideoFiles
        ? await native.pickVideoFiles()
        : await native.pickVideoFile!().then((p) => (p ? [p] : []));
      if (!pickedPaths || pickedPaths.length === 0) return;
      setQuickUploading(true);
      try {
        const res = await fetch("/api/reels/intake/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filePaths: pickedPaths,
            copyMode: "copy",
            spontaneous: true,
            autoProduce: true,
            projectId,
          }),
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errData.error || `HTTP ${res.status}`);
        }
        const created = (await res.json()) as { slug: string; itemId?: string | null };
        await Promise.all([onRefreshPlan(), loadReelProjects(), onRefreshJobs?.()]);
        setListMode("active");
        setMountedQuickSlug(created.slug);
        if (created.itemId) {
          hydratedIdRef.current = null;
          onSelectItemId(created.itemId);
        }
        setStage("montage");
        showToast(
          pickedPaths.length > 1
            ? `Добавлено ${pickedPaths.length} дубля · запущена компоновка и монтаж`
            : "Видео добавлено · запущен авто-монтаж"
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Не удалось импортировать видео");
      } finally {
        setQuickUploading(false);
      }
      return;
    }
    quickVideoInputRef.current?.click();
  };

  const handlePromoteToPlan = async (item: ContentItem) => {
    if (promotingToPlan) return;
    setPromotingToPlan(true);
    try {
      await api.updateItem(item.id, { inPlan: true });
      await onRefreshPlan();
      showToast("Добавлено в План");
    } catch {
      showToast("Не удалось добавить в План");
    } finally {
      setPromotingToPlan(false);
    }
  };

  const handleDeleteReel = useCallback(
    async (item: ContentItem) => {
      if (deletingId) return;
      const idx = filteredReelItems.findIndex((i) => i.id === item.id);
      const remaining = filteredReelItems.filter((i) => i.id !== item.id);
      const nextItem =
        idx >= 0 ? (remaining[idx] ?? remaining[idx - 1] ?? null) : (remaining[0] ?? null);

      setDeletingId(item.id);
      setConfirmDeleteId(null);
      setContextMenu(null);
      try {
        await api.deleteItem(item.id);
        await onRefreshPlan();
        if (selectedItem?.id === item.id) {
          hydratedIdRef.current = null;
          setDirty(false);
          onSelectItemId(nextItem?.id ?? null);
        }
        showToast("Удалено");
      } catch (err) {
        setJobError(
          err instanceof Error ? err.message : "Не удалось удалить",
        );
      } finally {
        setDeletingId(null);
      }
    },
    [deletingId, filteredReelItems, onRefreshPlan, selectedItem?.id, onSelectItemId, showToast],
  );

  const handleRequestDelete = useCallback(
    (item: ContentItem) => {
      if (confirmDeleteId === item.id) {
        void handleDeleteReel(item);
      } else {
        setConfirmDeleteId(item.id);
      }
    },
    [confirmDeleteId, handleDeleteReel],
  );

  const handleArchiveReel = useCallback(
    async (item: ContentItem) => {
      setContextMenu(null);
      try {
        await api.updateItem(item.id, { status: "published" });
        if (selectedItem?.id === item.id) {
          setStatus("published");
          setDirty(false);
        }
        await onRefreshPlan();
        showToast("В архиве");
      } catch (err) {
        setJobError(
          err instanceof Error ? err.message : "Не удалось переместить в архив",
        );
      }
    },
    [onRefreshPlan, selectedItem?.id, showToast],
  );

  const handleCopyCaption = async () => {
    if (!caption.trim()) return;
    try {
      await navigator.clipboard.writeText(caption);
      setCaptionCopied(true);
      showToast("Подпись скопирована");
      window.setTimeout(() => setCaptionCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleRunPipeline = async () => {
    if (!selectedItem || activeJob || jobStarting) return;
    const combinedIdea =
      status === "idea" && ideaNotes.trim() && body.trim()
        ? `${body.trim()}\n\n${ideaNotes.trim()}`
        : ideaNotes.trim() || body.trim();
    if (!combinedIdea) {
      setJobError("Добавь набросок, чтобы собрать сценарий.");
      setIdeaExpanded(true);
      return;
    }

    setJobStarting(true);
    setJobError(null);
    try {
      if (combinedIdea !== ideaNotes.trim()) {
        setIdeaNotes(combinedIdea);
      }
      await api.runReelScriptPipeline({
        itemId: selectedItem.id,
        ideaText: combinedIdea,
        title: title.trim() || selectedItem.title,
        format,
        reelGoal,
        series: series.trim() || undefined,
      });
      await onRefreshJobs?.();
    } catch (err) {
      setJobError(
        err instanceof Error ? err.message : "Не удалось запустить сборку",
      );
    } finally {
      setJobStarting(false);
    }
  };

  const handleRefine = async (
    mode:
      | "shorter"
      | "spoken"
      | "voice_test"
      | "fill_clarifications"
      | "custom",
    instruction?: string,
  ) => {
    if (!selectedItem || activeJob || jobStarting || !body.trim()) return;
    setJobStarting(true);
    setJobError(null);
    try {
      const qa =
        mode === "fill_clarifications"
          ? clarifications
              .map((q) => ({
                question: q,
                answer: (clarifyAnswers[q] || "").trim(),
              }))
              .filter((x) => x.answer.length > 0)
          : undefined;
      if (mode === "fill_clarifications" && (!qa || qa.length === 0)) {
        setJobError("Заполни хотя бы один ответ.");
        setJobStarting(false);
        return;
      }
      await api.runReelScriptRefine({
        itemId: selectedItem.id,
        mode,
        instruction,
        currentBody: body,
        clarifications: qa,
      });
      if (mode === "custom") setCustomPrompt("");
      await onRefreshJobs?.();
    } catch (err) {
      setJobError(
        err instanceof Error ? err.message : "Не удалось выполнить правку",
      );
    } finally {
      setJobStarting(false);
    }
  };

  const handleGenerateHooks = async () => {
    if (!selectedItem || activeJob || jobStarting) return;
    if (!body.trim() && !ideaNotes.trim()) return;
    setJobStarting(true);
    setJobError(null);
    try {
      await api.runReelScriptHooks({
        itemId: selectedItem.id,
        currentBody: body,
        ideaText: ideaNotes,
      });
      await onRefreshJobs?.();
    } catch (err) {
      setJobError(
        err instanceof Error ? err.message : "Не удалось подобрать заходы",
      );
    } finally {
      setJobStarting(false);
    }
  };

  const handleApplyHook = async (variant: HookVariant) => {
    if (!selectedItem) return;
    if (body.trim()) {
      await api.savePostVersion(selectedItem.id, "До смены захода", body);
    }
    const updated = replaceOpeningParagraph(body, variant.hook);
    setBody(updated);
    if (!hookTitle.trim() && variant.why.trim()) {
      setHookTitle(variant.why.trim());
    }
    setDirty(true);
    setHookVariants([]);
    await api.savePostVersion(selectedItem.id, "Новый заход", updated);
    void loadVersions(selectedItem.id);
  };

  const handleRestoreVersion = async (versionId: string) => {
    if (!selectedItem) return;
    try {
      const res = await api.restorePostVersion(selectedItem.id, versionId);
      setBody(res.item.body);
      setVersions(res.versions);
      setDirty(false);
      await onRefreshPlan();
    } catch {
      // ignore
    }
  };

  const handleRepurposeToTg = async (targetItem?: ContentItem) => {
    const item = targetItem ?? selectedItem;
    if (!item || repurposing) return;
    const isCurrent = item.id === selectedItem?.id;
    const hasContent = isCurrent
      ? Boolean(body.trim() || ideaNotes.trim())
      : Boolean(item.body?.trim() || item.notes?.trim());
    if (!hasContent) {
      setJobError("Нужен сценарий или набросок, чтобы сделать пост.");
      return;
    }
    setRepurposing(true);
    setJobError(null);
    setContextMenu(null);
    try {
      if (isCurrent && dirty) {
        await handleSave();
      }
      const res = await api.repurposeItem(item.id, "tg");
      await Promise.all([onRefreshPlan(), onRefreshJobs?.()]);
      onOpenTgItem(res.item.id);
    } catch (err) {
      setJobError(
        err instanceof Error ? err.message : "Не удалось переупаковать в пост",
      );
    } finally {
      setRepurposing(false);
    }
  };

  const handleSwitchStage = (nextStage: "script" | "montage") => {
    if (nextStage === "montage") {
      if (dirty && selectedItem) {
        void handleSave();
      }
      void loadReelProjects();
    }
    setStage(nextStage);
  };

  // Speech pacing metrics
  const wordCount = useMemo(() => countSpokenWords(body), [body]);
  const estSeconds = Math.round(wordCount / SPEECH_RATE_WPS);

  const pacingState = useMemo(() => {
    if (wordCount === 0) {
      return {
        label: "Пусто",
        barColor: "bg-slate-600",
        badgeClass: "bg-white/[0.05] text-slate-400 border-white/[0.08]",
      };
    }
    if (estSeconds > 65 || wordCount > 145) {
      return {
        label: "Длинно",
        barColor: "bg-rose-500",
        badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/35",
      };
    }
    if (estSeconds > 55) {
      return {
        label: "На грани",
        barColor: "bg-amber-400",
        badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/35",
      };
    }
    if (estSeconds >= 20) {
      return {
        label: "Отличный темп",
        barColor: "bg-emerald-400",
        badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
      };
    }
    return {
      label: "Короткий",
      barColor: "bg-sky-400",
      badgeClass: "bg-sky-500/15 text-sky-300 border-sky-500/35",
    };
  }, [wordCount, estSeconds]);

  const progressPct = Math.min(100, Math.round((estSeconds / 70) * 100));

  const itemContext = useMemo(
    () =>
      selectedItem
        ? {
            id: selectedItem.id,
            title,
            topicId,
            reelGoal,
            format,
            series,
            status,
            hookTitle,
            cheatSheet,
            shotNotes,
            caption,
            body,
            notes: ideaNotes,
            wordCount,
            estimatedSeconds: estSeconds,
          }
        : undefined,
    [
      selectedItem,
      title,
      topicId,
      reelGoal,
      format,
      series,
      status,
      hookTitle,
      cheatSheet,
      shotNotes,
      caption,
      body,
      ideaNotes,
      wordCount,
      estSeconds,
    ],
  );

  // Pass freshest hookTitle & title into embedded MontagePage immediately
  const syncedSelectedItem = useMemo<ContentItem | null>(() => {
    if (!selectedItem) return null;
    return {
      ...selectedItem,
      title: title.trim() || selectedItem.title,
      reelGoal,
      series: series.trim(),
      hookTitle,
      cheatSheet,
      shotNotes,
      caption,
    };
  }, [
    selectedItem,
    title,
    reelGoal,
    series,
    hookTitle,
    cheatSheet,
    shotNotes,
    caption,
  ]);

  return (
    <div
      data-testid="reels-page"
      className="h-full flex overflow-hidden bg-[#0a101f]"
    >
      {/* Left rail: Reels list (1:1 visual parity with TgStudioPage) */}
      <aside
        onDragOver={(e) => {
          e.preventDefault();
          setRailDragOver(true);
        }}
        onDragLeave={() => setRailDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setRailDragOver(false);
          const files = Array.from(e.dataTransfer.files ?? []);
          if (files.length > 0) void handleQuickVideoUpload(files);
        }}
        className={`w-60 shrink-0 border-r bg-[#0d1526] flex flex-col transition-colors ${
          railDragOver ? "border-amber-400 bg-amber-400/5" : "border-white/[0.07]"
        }`}
      >
        <input
          ref={quickVideoInputRef}
          type="file"
          multiple
          accept="video/*,.mov,.mp4,.m4v"
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) void handleQuickVideoUpload(files);
            e.target.value = "";
          }}
        />
        <div className="p-3 border-b border-white/[0.07] space-y-2.5">
          <div className="flex items-center justify-between gap-1.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              REELS
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="quick-reel-upload-btn"
                disabled={quickUploading}
                onClick={() => void handleQuickPickVideo()}
                title="Закинуть готовое видео без плана"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 disabled:opacity-50 cursor-pointer"
              >
                {quickUploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="h-3.5 w-3.5" />
                )}
                Видео
              </button>
              <button
                type="button"
                data-testid="script-new-reel-btn"
                onClick={() => void handleCreateNewReel()}
                title="Новый сценарий"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.09] text-slate-200 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Идея
              </button>
            </div>
          </div>

          <div
            data-testid="script-list-filter"
            className="grid grid-cols-2 rounded-lg bg-[#0a101f] border border-white/[0.07] p-0.5 text-[11px]"
          >
            <button
              type="button"
              data-testid="script-filter-active"
              onClick={() => setListMode("active")}
              className={`py-1 rounded-md font-medium transition-colors cursor-pointer ${
                listMode === "active"
                  ? "bg-[#1c2b47] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              В работе ({activeCount})
            </button>
            <button
              type="button"
              data-testid="script-filter-published"
              onClick={() => setListMode("published")}
              className={`py-1 rounded-md font-medium transition-colors cursor-pointer ${
                listMode === "published"
                  ? "bg-[#1c2b47] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Архив ({publishedCount})
            </button>
          </div>

          <div
            data-testid="reels-left-funnel"
            className="flex items-center justify-between gap-1 text-[10.5px] text-slate-400 tabular-nums whitespace-nowrap px-0.5"
          >
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0" />
              <span>
                {REEL_GOAL_SHORT.reach} {funnelCounts.reach}
              </span>
            </span>
            <span className="text-slate-600">·</span>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-violet-400 shrink-0" />
              <span>
                {REEL_GOAL_SHORT.trust} {funnelCounts.trust}
              </span>
            </span>
            <span className="text-slate-600">·</span>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0" />
              <span>
                {REEL_GOAL_SHORT.convert} {funnelCounts.convert}
              </span>
            </span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredReelItems.length === 0 ? (
            <div className="text-center py-8 px-3 text-xs text-slate-500">
              Пусто
            </div>
          ) : (
            filteredReelItems.map((item) => {
              const active = selectedItem?.id === item.id;
              const isItemRunning = runningItemIds.has(item.id);
              const hasFootage = itemHasFootage(item);
              const isConfirmingDelete = confirmDeleteId === item.id;
              const isDeleting = deletingId === item.id;
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`script-item-${item.id}`}
                  onClick={() => {
                    hydratedIdRef.current = null;
                    setMountedQuickSlug(null);
                    onSelectItemId(item.id);
                    if (item.inPlan === false) {
                      setStage("montage");
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      hydratedIdRef.current = null;
                      onSelectItemId(item.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({
                      item,
                      x: Math.min(e.clientX, window.innerWidth - 196),
                      y: Math.min(e.clientY, window.innerHeight - 216),
                    });
                  }}
                  className={`group relative w-full text-left px-2.5 py-2.5 rounded-xl border transition-all cursor-pointer space-y-1.5 outline-none focus-visible:border-amber-400/50 ${
                    active
                      ? "bg-[#16233d] border-white/[0.12]"
                      : "bg-transparent border-transparent hover:bg-white/[0.03]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="text-xs font-medium text-slate-100 line-clamp-2 leading-snug pr-1">
                      {item.title}
                    </div>
                    <div className="flex items-center gap-1 shrink-0 mt-0.5">
                      {hasFootage && !isConfirmingDelete && (
                        <Film
                          className="h-3 w-3 text-amber-400/80"
                          aria-label="Есть видео"
                        />
                      )}
                      {isItemRunning && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                      )}
                      <button
                        type="button"
                        data-testid={`reel-item-delete-${item.id}`}
                        aria-label={isConfirmingDelete ? "Подтвердить удаление" : "Удалить"}
                        disabled={isDeleting}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRequestDelete(item);
                        }}
                        className={`inline-flex items-center gap-1 rounded-md transition-all cursor-pointer ${
                          isConfirmingDelete
                            ? "opacity-100 px-1.5 py-0.5 text-[10px] font-semibold bg-rose-600 hover:bg-rose-500 text-white"
                            : "opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-slate-500 hover:text-rose-300 hover:bg-rose-500/15"
                        }`}
                      >
                        <Trash2 className="h-3 w-3 shrink-0" />
                        {isConfirmingDelete && <span>Удалить?</span>}
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <StatusBadge status={item.status} />
                    {item.inPlan === false ? (
                      <span
                        data-testid={`reel-spontaneous-badge-${item.id}`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-amber-400/12 text-amber-300 border border-amber-400/25"
                      >
                        Без плана
                      </span>
                    ) : (
                      <>
                        <ReelGoalBadge goal={item.reelGoal} />
                        <FormatBadge format={item.format} />
                      </>
                    )}
                  </div>
                  {item.series?.trim() && (
                    <div className="text-[10.5px] text-slate-400 truncate">
                      {item.series.trim()}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Unified Workspace */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Top Stage Bar */}
        <header className="shrink-0 px-5 py-2.5 border-b border-white/[0.07] bg-[#0d1526]/95 flex items-center justify-between gap-3 flex-wrap">
          <div className="inline-flex items-center rounded-xl bg-[#0a101f] border border-white/[0.08] p-0.5">
            <button
              type="button"
              data-testid="reel-stage-script"
              onClick={() => handleSwitchStage("script")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                stage === "script"
                  ? "bg-[#1c2b47] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <FileText className="h-3.5 w-3.5 text-amber-400" />
              1. Сценарий
            </button>
            <button
              type="button"
              data-testid="reel-stage-montage"
              onClick={() => handleSwitchStage("montage")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                stage === "montage"
                  ? "bg-[#1c2b47] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Clapperboard className="h-3.5 w-3.5 text-amber-400" />
              2. Монтаж
              {selectedItem && itemHasFootage(selectedItem) && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {selectedItem && selectedItem.inPlan === false && (
              <button
                type="button"
                data-testid="reel-promote-to-plan-btn"
                disabled={promotingToPlan}
                onClick={() => void handlePromoteToPlan(selectedItem)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-400/12 hover:bg-amber-400/22 text-amber-300 border border-amber-400/30 disabled:opacity-45 transition-colors cursor-pointer"
              >
                {promotingToPlan ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CalendarPlus className="h-3.5 w-3.5" />
                )}
                В план
              </button>
            )}

            {selectedItem && (
              <button
                type="button"
                data-testid="reel-repurpose-tg-btn"
                disabled={
                  repurposing || (!body.trim() && !ideaNotes.trim())
                }
                onClick={() => void handleRepurposeToTg()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 border border-sky-500/25 disabled:opacity-40 transition-colors cursor-pointer"
              >
                {repurposing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3 w-3" />
                )}
                → ТГ-пост
              </button>
            )}

            {stage === "script" && selectedItem && (
              <>
                <button
                  type="button"
                  data-testid="reel-history-toggle"
                  onClick={() => {
                    setShowHistory((v) => !v);
                    if (!showHistory) setShowAiPanel(false);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                    showHistory
                      ? "bg-[#1a2944] border-white/[0.15] text-white"
                      : "bg-transparent border-white/[0.08] text-slate-400 hover:text-white"
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  История{versions.length > 0 ? ` (${versions.length})` : ""}
                </button>

                <button
                  type="button"
                  data-testid="script-toggle-ai-btn"
                  onClick={() => {
                    setShowAiPanel((v) => !v);
                    if (!showAiPanel) setShowHistory(false);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                    showAiPanel
                      ? "bg-[#1a2944] border-white/[0.15] text-amber-300"
                      : "bg-transparent border-white/[0.08] text-slate-400 hover:text-white"
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Чат
                </button>
              </>
            )}

            {selectedItem && (
              <button
                type="button"
                data-testid="reel-delete-btn"
                aria-label={
                  confirmDeleteId === selectedItem.id
                    ? "Подтвердить удаление"
                    : "Удалить"
                }
                disabled={deletingId === selectedItem.id}
                onClick={() => handleRequestDelete(selectedItem)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer disabled:opacity-45 ${
                  confirmDeleteId === selectedItem.id
                    ? "bg-rose-600 hover:bg-rose-500 border-rose-500 text-white font-semibold"
                    : "bg-transparent border-white/[0.08] text-slate-400 hover:text-rose-300 hover:border-rose-500/35 hover:bg-rose-500/10"
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {confirmDeleteId === selectedItem.id && <span>Удалить?</span>}
              </button>
            )}
          </div>
        </header>

        {/* STAGE 1: SCRIPT STUDIO */}
        {stage === "script" ? (
          <div
            data-testid="script-page"
            className="flex-1 min-h-0 flex overflow-hidden"
          >
            <main className="flex-1 min-w-0 flex flex-col overflow-y-auto">
              {!selectedItem ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center space-y-3 p-6">
                  <p className="text-sm text-slate-400">Нет активных рилсов</p>
                  <button
                    type="button"
                    onClick={() => void handleCreateNewReel()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    Новый рилс
                  </button>
                </div>
              ) : (
                <div className="max-w-3xl w-full mx-auto px-6 py-5 space-y-4 pb-12">
                  {/* Title + Quiet Metadata Pills */}
                  <div className="space-y-2.5">
                    <input
                      data-testid="script-title-input"
                      type="text"
                      value={title}
                      onChange={(e) => {
                        setTitle(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="Название рилса..."
                      className="w-full bg-transparent text-xl font-bold tracking-tight text-white outline-none placeholder:text-slate-600"
                    />

                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <select
                        aria-label="Тема"
                        value={topicId}
                        onChange={(e) => {
                          setTopicId(e.target.value);
                          setDirty(true);
                        }}
                        className="rounded-lg bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.08] px-2.5 py-1 text-xs text-slate-200 outline-none cursor-pointer"
                      >
                        {topics.map((t) => (
                          <option
                            key={t.id}
                            value={t.id}
                            className="bg-[#0f172a]"
                          >
                            {t.emoji} {t.title}
                          </option>
                        ))}
                      </select>

                      <select
                        data-testid="reel-goal-select"
                        aria-label="Воронка"
                        value={reelGoal}
                        onChange={(e) => {
                          setReelGoal(e.target.value as ReelGoal);
                          setDirty(true);
                        }}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium outline-none cursor-pointer transition-colors ${REEL_GOAL_SELECT_TINT[reelGoal]}`}
                      >
                        {REEL_GOALS.map((g) => (
                          <option key={g} value={g} className="bg-[#0f172a] text-slate-100">
                            {REEL_GOAL_LABELS[g]}
                          </option>
                        ))}
                      </select>

                      <select
                        data-testid="script-format-select"
                        aria-label="Формат"
                        value={format}
                        onChange={(e) => {
                          setFormat(e.target.value as ReelFormat);
                          setDirty(true);
                        }}
                        className="rounded-lg bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.08] px-2.5 py-1 text-xs text-slate-200 outline-none cursor-pointer"
                      >
                        {REEL_FORMATS.map((f) => (
                          <option key={f} value={f} className="bg-[#0f172a]">
                            {REEL_FORMAT_LABELS[f]}
                          </option>
                        ))}
                      </select>

                      <input
                        data-testid="reel-series-input"
                        type="text"
                        list="reel-series-presets"
                        aria-label="Серия"
                        value={series}
                        onChange={(e) => {
                          setSeries(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="Серия..."
                        className="rounded-lg bg-white/[0.04] hover:bg-white/[0.07] focus:bg-white/[0.08] border border-white/[0.08] focus:border-amber-400/50 px-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 outline-none w-40"
                      />
                      <datalist id="reel-series-presets">
                        {SERIES_PRESETS.map((preset) => (
                          <option key={preset} value={preset} />
                        ))}
                      </datalist>

                      <select
                        aria-label="Статус"
                        value={status}
                        onChange={(e) => {
                          setStatus(e.target.value as ContentStatus);
                          setDirty(true);
                        }}
                        className="rounded-lg bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.08] px-2.5 py-1 text-xs text-slate-200 outline-none cursor-pointer"
                      >
                        {ALL_STATUSES.map((st) => (
                          <option key={st} value={st} className="bg-[#0f172a]">
                            {CONTENT_STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>

                      {tgItems.length > 0 && (
                        <select
                          aria-label="Связка с ТГ"
                          value={relatedItemId}
                          onChange={(e) => {
                            setRelatedItemId(e.target.value);
                            setDirty(true);
                          }}
                          className="rounded-lg bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.08] px-2.5 py-1 text-xs text-slate-300 outline-none max-w-[180px] cursor-pointer"
                        >
                          <option value="" className="bg-[#0f172a]">
                            Без связки
                          </option>
                          {tgItems.map((tg) => (
                            <option
                              key={tg.id}
                              value={tg.id}
                              className="bg-[#0f172a]"
                            >
                              ТГ: {tg.title}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>

                  {/* Collapsible Набросок + Primary Pipeline CTA */}
                  <section
                    data-testid="reel-idea-panel"
                    className="rounded-2xl bg-[#0f182b] border border-white/[0.08] overflow-hidden"
                  >
                    <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setIdeaExpanded((v) => !v)}
                        className="flex items-center gap-2 min-w-0 text-left cursor-pointer group"
                      >
                        {ideaExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="text-xs font-semibold text-slate-200 group-hover:text-white shrink-0">
                          Набросок
                        </span>
                        {!ideaExpanded && ideaNotes.trim() && (
                          <span className="text-xs text-slate-500 truncate">
                            {ideaNotes.trim()}
                          </span>
                        )}
                      </button>

                      {activeJob ? (
                        <button
                          type="button"
                          onClick={() =>
                            void api
                              .cancelAgentJob(activeJob.id)
                              .then(() => onRefreshJobs?.())
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/35 cursor-pointer shrink-0"
                        >
                          <Square className="h-3 w-3 fill-current" />
                          Стоп
                        </button>
                      ) : (
                        <button
                          type="button"
                          data-testid="reel-script-pipeline-btn"
                          disabled={
                            jobStarting ||
                            (!ideaNotes.trim() && !body.trim())
                          }
                          onClick={() => void handleRunPipeline()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 disabled:opacity-40 cursor-pointer shrink-0"
                        >
                          {jobStarting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Wand2 className="h-3.5 w-3.5" />
                          )}
                          Собрать сценарий
                        </button>
                      )}
                    </div>

                    {ideaExpanded && (
                      <div className="px-4 pb-3.5 pt-0.5">
                        <textarea
                          data-testid="reel-idea-notes"
                          rows={4}
                          value={ideaNotes}
                          onChange={(e) => {
                            setIdeaNotes(e.target.value);
                            setDirty(true);
                          }}
                          placeholder="Факты, история, тезисы или голосовая заметка..."
                          className="w-full rounded-xl bg-[#0a101f] border border-white/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-slate-200 placeholder:text-slate-500 outline-none focus:border-amber-400/50 resize-y"
                        />
                      </div>
                    )}

                    {activeJob && (
                      <div
                        data-testid="reel-pipeline-progress"
                        className="px-4 pb-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-[11.5px]">
                          <span className="inline-flex items-center gap-1.5 text-amber-300 font-medium">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            {activeJob.stage}
                          </span>
                          <span className="text-slate-500">В фоне</span>
                        </div>
                        <div className="h-1 rounded-full bg-white/[0.06] overflow-hidden">
                          <div
                            className="h-full bg-amber-400 rounded-full transition-all duration-500"
                            style={{
                              width: `${Math.max(15, activeJob.progress)}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {(jobError || latestJob?.status === "error") && (
                      <div className="mx-4 mb-3 rounded-lg bg-rose-500/15 border border-rose-500/35 px-3 py-2 text-xs text-rose-200">
                        {jobError || latestJob?.error}
                      </div>
                    )}
                  </section>

                  {/* Interactive [уточнить: ...] resolver */}
                  {clarifications.length > 0 && (
                    <section
                      data-testid="reel-clarifications-card"
                      className="rounded-2xl bg-amber-500/[0.06] border border-amber-400/25 p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-amber-300">
                          Уточнить факты ({clarifications.length})
                        </span>
                        <button
                          type="button"
                          data-testid="reel-fill-clarifications-btn"
                          disabled={Boolean(activeJob) || jobStarting}
                          onClick={() =>
                            void handleRefine("fill_clarifications")
                          }
                          className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 disabled:opacity-45 cursor-pointer"
                        >
                          Вшить ответы
                        </button>
                      </div>
                      <div className="space-y-2">
                        {clarifications.map((q) => (
                          <div
                            key={q}
                            className="flex flex-col sm:flex-row sm:items-center gap-1.5"
                          >
                            <span className="text-xs text-slate-300 sm:w-1/2">
                              {q}
                            </span>
                            <input
                              type="text"
                              value={clarifyAnswers[q] ?? ""}
                              onChange={(e) =>
                                setClarifyAnswers((prev) => ({
                                  ...prev,
                                  [q]: e.target.value,
                                }))
                              }
                              placeholder="Твой ответ..."
                              className="flex-1 rounded-lg bg-[#0a101f] border border-white/[0.1] px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 outline-none focus:border-amber-400/60"
                            />
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Hook Lab: 3 spoken opening hooks */}
                  {hookVariants.length > 0 && (
                    <section
                      data-testid="reel-hooks-card"
                      className="rounded-2xl bg-[#0f182b] border border-blue-500/25 p-4 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-blue-300">
                          3 захода
                        </span>
                        <button
                          type="button"
                          onClick={() => setHookVariants([])}
                          className="text-slate-500 hover:text-slate-200 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                        {hookVariants.map((h, i) => (
                          <div
                            key={i}
                            className="rounded-xl bg-[#0a101f] border border-white/[0.08] p-3 flex flex-col justify-between gap-2.5"
                          >
                            <div className="space-y-1.5">
                              <span className="inline-block text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                                {h.angle}
                              </span>
                              <p className="text-xs text-slate-100 leading-relaxed">
                                {h.hook}
                              </p>
                              {h.why && (
                                <p className="text-[11px] font-medium text-slate-400 uppercase tracking-wide">
                                  {h.why}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleApplyHook(h)}
                              className="w-full py-1.5 rounded-lg text-xs font-medium bg-[#182742] hover:bg-blue-600 text-slate-200 hover:text-white transition-colors cursor-pointer"
                            >
                              Подставить
                            </button>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Compact 1-line Speech Pacing Strip */}
                  <section
                    data-testid="script-pacing-bar"
                    className="rounded-2xl bg-[#0f182b] border border-white/[0.08] px-4 py-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-3 text-xs flex-wrap">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                          <Clock className="h-3.5 w-3.5 text-amber-400" />
                          <span data-testid="script-est-seconds">
                            ~{estSeconds} сек
                          </span>
                        </span>
                        <span
                          data-testid="script-word-count"
                          className="text-slate-300 tabular-nums"
                        >
                          Слов: <strong className="text-white">{wordCount}</strong>
                        </span>
                        <span className="text-slate-500">
                          {String(SPEECH_RATE_WPS).replace(".", ",")} слова/сек
                        </span>
                      </div>

                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${pacingState.badgeClass}`}
                      >
                        {pacingState.label}
                      </span>
                    </div>

                    <div className="relative h-1 rounded-full bg-white/[0.06] overflow-hidden">
                      <div
                        className="absolute top-0 bottom-0 bg-emerald-500/20 border-x border-emerald-500/30"
                        style={{ left: "28.5%", width: "50%" }}
                      />
                      <div
                        className={`relative h-full rounded-full transition-all duration-300 ${pacingState.barColor}`}
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  </section>

                  {/* Main Script Canvas */}
                  <section className="rounded-2xl bg-[#0f182b] border border-white/[0.08] overflow-hidden">
                    {/* Top inline AI chips */}
                    <div className="px-3.5 py-2 border-b border-white/[0.06] flex items-center justify-between gap-2 flex-wrap bg-[#0d1526]">
                      <span className="text-[11.5px] font-medium text-slate-400">
                        Сценарий
                      </span>

                      <div className="flex items-center gap-1 flex-wrap">
                        <button
                          type="button"
                          data-testid="reel-hooks-btn"
                          disabled={
                            Boolean(activeJob) ||
                            jobStarting ||
                            (!body.trim() && !ideaNotes.trim())
                          }
                          onClick={() => void handleGenerateHooks()}
                          className="px-2 py-1 rounded-md text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
                        >
                          3 захода
                        </button>
                        <button
                          type="button"
                          disabled={
                            Boolean(activeJob) || jobStarting || !body.trim()
                          }
                          onClick={() => void handleRefine("shorter")}
                          className="px-2 py-1 rounded-md text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
                        >
                          Короче
                        </button>
                        <button
                          type="button"
                          disabled={
                            Boolean(activeJob) || jobStarting || !body.trim()
                          }
                          onClick={() => void handleRefine("spoken")}
                          className="px-2 py-1 rounded-md text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
                        >
                          Разговорнее
                        </button>
                        <button
                          type="button"
                          disabled={
                            Boolean(activeJob) || jobStarting || !body.trim()
                          }
                          onClick={() => void handleRefine("voice_test")}
                          className="px-2 py-1 rounded-md text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
                        >
                          Тест голосового
                        </button>
                      </div>
                    </div>

                    {/* Clean Spacious Textarea */}
                    <textarea
                      data-testid="script-body-editor"
                      rows={12}
                      value={body}
                      onChange={(e) => {
                        setBody(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="Текст устного сценария..."
                      className="w-full bg-transparent px-5 py-4 text-[14.5px] leading-7 text-slate-100 placeholder:text-slate-600 outline-none resize-y"
                    />

                    {/* 1-line inline tweak input */}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (customPrompt.trim()) {
                          void handleRefine("custom", customPrompt.trim());
                        }
                      }}
                      className="px-4 py-2 border-t border-white/[0.05] flex items-center gap-2 bg-[#0c1424]"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-amber-400/80 shrink-0" />
                      <input
                        type="text"
                        value={customPrompt}
                        onChange={(e) => setCustomPrompt(e.target.value)}
                        disabled={Boolean(activeJob) || !body.trim()}
                        placeholder="Быстрая правка сценария... — Enter"
                        className="flex-1 bg-transparent text-xs text-slate-200 placeholder:text-slate-500 outline-none disabled:opacity-40"
                      />
                      {customPrompt.trim() && (
                        <button
                          type="submit"
                          disabled={Boolean(activeJob)}
                          className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-amber-400 text-slate-950 cursor-pointer"
                        >
                          Применить
                        </button>
                      )}
                    </form>

                    {/* Bottom Footer */}
                    <div className="px-4 py-2.5 border-t border-white/[0.07] bg-[#0d1526] flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-3 text-[11.5px] text-slate-400 tabular-nums">
                        {saving ? (
                          <span className="text-blue-400">Сохранение...</span>
                        ) : savedNotice ? (
                          <span className="text-emerald-400">Сохранено</span>
                        ) : dirty ? (
                          <span className="text-amber-300">Изменено</span>
                        ) : (
                          <span>Автосохранение</span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="script-save-btn"
                          disabled={saving}
                          onClick={() => void handleSave()}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] disabled:opacity-45 cursor-pointer"
                        >
                          <Save className="h-3.5 w-3.5" />
                          Сохранить
                        </button>

                        <button
                          type="button"
                          data-testid="script-to-montage-btn"
                          onClick={() => handleSwitchStage("montage")}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 transition-colors cursor-pointer"
                        >
                          <Clapperboard className="h-3.5 w-3.5" />
                          Снял → К монтажу
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </section>

                  {/* 2×2 Pro Production Grid: Плашка-хук, Кадр и визуал, Шпаргалка, Подпись и CTA */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                    <div className="rounded-2xl bg-[#0f182b] border border-white/[0.08] p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="reel-script-hook-input"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                          Плашка-хук
                        </label>
                        <span className="text-[10.5px] text-slate-500">
                          0–3 сек
                        </span>
                      </div>
                      <textarea
                        id="reel-script-hook-input"
                        data-testid="script-hook-input"
                        rows={2}
                        value={hookTitle}
                        onChange={(e) => {
                          setHookTitle(e.target.value);
                          setDirty(true);
                        }}
                        placeholder={"ИИ-АГЕНТЫ СОБРАЛИ\nСЕРВИС ЗА ВЕЧЕР"}
                        className="w-full rounded-xl bg-[#0a101f] border border-white/[0.08] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 outline-none focus:border-amber-400/50 resize-none"
                      />
                      {hookTitle.trim() && (
                        <div className="pt-0.5 flex justify-center">
                          <div
                            data-testid="script-hook-preview"
                            className="inline-block max-w-full rounded-lg bg-slate-950/90 border border-amber-400/40 px-3 py-1.5 text-center text-[11px] font-extrabold uppercase tracking-wide text-white whitespace-pre-line leading-tight"
                          >
                            {hookTitle.trim()}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="rounded-2xl bg-[#0f182b] border border-white/[0.08] p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="reel-shot-notes-input"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200"
                        >
                          <Camera className="h-3.5 w-3.5 text-emerald-400" />
                          Кадр и визуал
                        </label>
                        <span className="text-[10.5px] text-slate-500">
                          B-roll / старт
                        </span>
                      </div>
                      <textarea
                        id="reel-shot-notes-input"
                        data-testid="reel-shot-notes-input"
                        rows={3}
                        value={shotNotes}
                        onChange={(e) => {
                          setShotNotes(e.target.value);
                          setDirty(true);
                        }}
                        placeholder={
                          "0-3с: экран приложения или действие\n10-25с: скрин / смена ракурса"
                        }
                        className="w-full rounded-xl bg-[#0a101f] border border-white/[0.08] px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder:text-slate-600 outline-none focus:border-amber-400/50 resize-none"
                      />
                    </div>

                    <div className="rounded-2xl bg-[#0f182b] border border-white/[0.08] p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="reel-script-cheatsheet-input"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200"
                        >
                          <Smartphone className="h-3.5 w-3.5 text-blue-400" />
                          Шпаргалка
                        </label>
                        <span className="text-[10.5px] text-slate-500">
                          На телефон
                        </span>
                      </div>
                      <textarea
                        id="reel-script-cheatsheet-input"
                        data-testid="script-cheatsheet-input"
                        rows={3}
                        value={cheatSheet}
                        onChange={(e) => {
                          setCheatSheet(e.target.value);
                          setDirty(true);
                        }}
                        placeholder={
                          "1. Задача на C#\n2. Агенты на Mac\n3. Вывод"
                        }
                        className="w-full rounded-xl bg-[#0a101f] border border-white/[0.08] px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder:text-slate-600 outline-none focus:border-amber-400/50 resize-none"
                      />
                    </div>

                    <div className="rounded-2xl bg-[#0f182b] border border-white/[0.08] p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="reel-caption-input"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200"
                        >
                          <Hash className="h-3.5 w-3.5 text-violet-400" />
                          Подпись и CTA
                        </label>
                        <button
                          type="button"
                          data-testid="reel-copy-caption-btn"
                          disabled={!caption.trim()}
                          onClick={() => void handleCopyCaption()}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-35 transition-colors cursor-pointer"
                        >
                          {captionCopied ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Копировать
                        </button>
                      </div>
                      <textarea
                        id="reel-caption-input"
                        data-testid="reel-caption-input"
                        rows={3}
                        value={caption}
                        onChange={(e) => {
                          setCaption(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="Короткая подпись + «Все серии в профиле» или кодовое слово"
                        className="w-full rounded-xl bg-[#0a101f] border border-white/[0.08] px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder:text-slate-600 outline-none focus:border-amber-400/50 resize-none"
                      />
                    </div>
                  </div>
                </div>
              )}
            </main>

            {/* Right Slide-over: Version History */}
            {showHistory && selectedItem && (
              <aside
                data-testid="reel-history-panel"
                className="w-76 shrink-0 border-l border-white/[0.07] bg-[#0d1526] flex flex-col"
              >
                <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    История версий
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowHistory(false)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto p-3 space-y-2">
                  {loadingVersions ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      Загрузка...
                    </div>
                  ) : versions.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      Снимки сохраняются автоматически при сборке и правках ИИ
                    </div>
                  ) : (
                    versions.map((v) => (
                      <div
                        key={v.id}
                        className="rounded-xl bg-[#121d33] border border-white/[0.07] p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-200 truncate">
                            {v.label}
                          </span>
                          <span className="text-[10px] text-slate-500 tabular-nums shrink-0">
                            {new Date(v.createdAt).toLocaleTimeString("ru-RU", {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 line-clamp-3 leading-relaxed">
                          {v.body}
                        </p>
                        <div className="flex items-center justify-between pt-1">
                          <span className="text-[10.5px] text-slate-500">
                            {countSpokenWords(v.body)} слов
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleRestoreVersion(v.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-white/[0.06] hover:bg-blue-600 text-slate-200 hover:text-white transition-colors cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Вернуть
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </aside>
            )}

            {/* Right Slide-over: Optional AI Chat */}
            {showAiPanel && (
              <div className="w-80 shrink-0 h-full">
                <AgentChatPanel
                  scope="script"
                  itemId={selectedItem?.id}
                  itemContext={itemContext}
                  title="Чат"
                  subtitle="Работает в фоне"
                  quickActions={SCRIPT_QUICK_ACTIONS}
                  applyLabel="Вставить в сценарий"
                  onApplyText={(text) => {
                    if (selectedItem && body.trim()) {
                      void api.savePostVersion(
                        selectedItem.id,
                        "До вставки из чата",
                        body,
                      );
                    }
                    setBody(text);
                    setDirty(true);
                  }}
                  providerStatus={providerStatus}
                />
              </div>
            )}
          </div>
        ) : (
          /* STAGE 2: EMBEDDED MONTAGE */
          <div className="flex-1 min-h-0 overflow-hidden">
            <MontagePage
              embedded
              projectId={projectId}
              initialSlug={mountedQuickSlug || derivedSlug}
              linkedItem={syncedSelectedItem}
              backgroundJobs={backgroundJobs}
              onRefreshPlan={onRefreshPlan}
              onRefreshJobs={onRefreshJobs}
              onSelectItemId={(id) => {
                hydratedIdRef.current = null;
                onSelectItemId(id);
              }}
              onOpenItem={(itemId, tab) => {
                if (tab === "tg") {
                  onOpenTgItem(itemId);
                  return;
                }
                if (itemId) {
                  hydratedIdRef.current = null;
                  onSelectItemId(itemId);
                }
                setStage("script");
              }}
            />
          </div>
        )}
      </div>

      {/* Left-rail right-click context menu */}
      {contextMenu && (
        <div
          data-testid="reel-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 rounded-xl bg-[#131e33] border border-white/[0.12] shadow-2xl py-1 text-xs text-slate-200"
        >
          <button
            type="button"
            onClick={() => {
              hydratedIdRef.current = null;
              onSelectItemId(contextMenu.item.id);
              setStage("script");
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-white/[0.06] hover:text-white cursor-pointer"
          >
            <FileText className="h-3.5 w-3.5 text-amber-400" />
            Сценарий
          </button>
          <button
            type="button"
            onClick={() => {
              hydratedIdRef.current = null;
              onSelectItemId(contextMenu.item.id);
              handleSwitchStage("montage");
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-white/[0.06] hover:text-white cursor-pointer"
          >
            <Clapperboard className="h-3.5 w-3.5 text-amber-400" />
            Монтаж
          </button>
          <button
            type="button"
            disabled={repurposing}
            onClick={() => void handleRepurposeToTg(contextMenu.item)}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-white/[0.06] hover:text-sky-300 disabled:opacity-40 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5 text-sky-400" />
            → ТГ-пост
          </button>
          {contextMenu.item.status !== "published" && (
            <button
              type="button"
              onClick={() => void handleArchiveReel(contextMenu.item)}
              className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-white/[0.06] hover:text-white cursor-pointer"
            >
              <Archive className="h-3.5 w-3.5 text-slate-400" />
              В архив
            </button>
          )}
          <div className="my-1 border-t border-white/[0.08]" />
          <button
            type="button"
            onClick={() => void handleDeleteReel(contextMenu.item)}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-rose-400 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Удалить
          </button>
        </div>
      )}

      {/* Subtle status toast */}
      {toast && (
        <div
          role="status"
          data-testid="reels-toast"
          className="fixed bottom-5 right-5 z-50 rounded-xl bg-[#131e33] border border-white/[0.12] px-3.5 py-2 text-xs font-medium text-slate-100 shadow-2xl"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
