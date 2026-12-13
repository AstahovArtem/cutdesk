import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentBackgroundJob,
  ContentItem,
  ContentStatus,
  HookVariant,
  LintResult,
  PostVersion,
  ProviderStatus,
  ThreadsFormat,
  ThreadsGoal,
  ThreadsReplySuggestion,
  Topic,
} from "@studio/shared";
import {
  CONTENT_STATUS_LABELS,
  THREADS_ATTACHMENT_MAX_CHARS,
  THREADS_FORMAT_LABELS,
  THREADS_GOAL_LABELS,
  THREADS_GOAL_SHORT,
  THREADS_MAX_CHARS,
  THREADS_TAG_MAX_CHARS,
} from "@studio/shared";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  AtSign,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Copy,
  Eye,
  Hash,
  Heart,
  History,
  Loader2,
  MessageCircle,
  MessageSquare,
  Mic,
  Plus,
  Repeat2,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  SplitSquareVertical,
  Square,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { AgentChatPanel, type QuickAction } from "../components/AgentChatPanel";
import { StatusBadge } from "../components/StatusBadge";

interface ThreadsStudioPageProps {
  projectId: string;
  topics: Topic[];
  items: ContentItem[];
  selectedItemId: string | null;
  onSelectItemId: (id: string | null) => void;
  onRefreshPlan: () => Promise<void>;
  onOpenTgItem?: (itemId: string) => void;
  onOpenReelItem?: (itemId: string) => void;
  providerStatus: ProviderStatus | null;
  backgroundJobs?: AgentBackgroundJob[];
  onRefreshJobs?: () => Promise<void>;
}

const THREADS_GOALS: ThreadsGoal[] = ["reach", "trust", "convert"];
const THREADS_FORMATS: ThreadsFormat[] = [
  "single",
  "chain",
  "take",
  "question",
  "build_in_public",
  "long_note",
];

const THREADS_QUICK_ACTIONS: QuickAction[] = [
  {
    id: "thr-livelier",
    label: "Живее",
    prompt:
      "Перепиши живее и разговорнее для Threads, без длинных тире, ИИ-штампов и канцелярита, строго ≤480 символов на пост.",
    action: "humanize",
  },
  {
    id: "thr-chain",
    label: "В цепочку",
    prompt:
      "Разбей эту мысль на цепочку из 3–5 постов для Threads (разделитель ---), каждый пост строго ≤470 символов.",
    action: "draft_threads",
  },
  {
    id: "thr-debate",
    label: "Больше спора",
    prompt:
      "Заостри позицию так, чтобы пост вызвал живую дискуссию в ответах (без токсичности и engagement bait), строго ≤480 символов.",
    action: "chat",
  },
];

function countChars(text: string): number {
  return Array.from(text.trim()).length;
}

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function splitThreadsText(
  body: string,
  format?: ThreadsFormat | null,
): { posts: string[]; attachment: string | null } {
  const norm = body.replace(/\r\n/g, "\n").trim();
  if (!norm) return { posts: [], attachment: null };
  if (format === "long_note" || /\n===\n/.test(norm)) {
    const parts = norm.split(/\n===\n/);
    const intro = (parts[0] ?? "").trim();
    const attachment = parts.slice(1).join("\n===\n").trim() || null;
    return { posts: intro ? [intro] : [], attachment };
  }
  const posts = norm
    .split(/\n[ \t]*---[ \t]*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return { posts, attachment: null };
}

function extractClarifications(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /\[уточнить:\s*([^\]]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const q = m[1].trim();
    if (q && !seen.has(q)) {
      seen.add(q);
      out.push(q);
    }
  }
  return out;
}

function replaceFirstLineInThreads(body: string, hook: string): string {
  const trimmed = body.trim();
  if (!trimmed) return hook.trim();
  const paragraphs = trimmed.split(/\n\s*\n/);
  if (paragraphs.length <= 1) {
    return `${hook.trim()}\n\n${trimmed}`;
  }
  paragraphs[0] = hook.trim();
  return paragraphs.join("\n\n");
}

function computeNextThreadsSlot(items: ContentItem[]): string {
  const taken = new Set<string>();
  for (const item of items) {
    if (item.type !== "threads") continue;
    if (item.status !== "scheduled" && item.status !== "published") continue;
    const m = item.date?.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) taken.add(m[1]);
  }
  const base = new Date();
  base.setHours(0, 0, 0, 0);
  for (let offset = 0; offset <= 60; offset++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (!taken.has(ymd)) {
      return `${ymd} 10:00`;
    }
  }
  return `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, "0")}-${String(base.getDate() + 1).padStart(2, "0")} 10:00`;
}

function ThreadsFeedPreview({
  posts,
  attachment,
  topicTag,
  firstReply,
  onCopyPart,
  copiedIdx,
}: {
  posts: string[];
  attachment: string | null;
  topicTag: string;
  firstReply: string;
  onCopyPart: (text: string, key: string) => void;
  copiedIdx: string | null;
}) {
  const displayPosts = posts.length > 0 ? posts : ["Напишите текст поста, чтобы увидеть превью ленты Threads."];

  return (
    <div className="space-y-0.5 rounded-2xl bg-[#090d16] border border-white/[0.08] p-4">
      {displayPosts.map((post, idx) => {
        const len = countChars(post);
        const over = len > THREADS_MAX_CHARS;
        const hasNext = idx < displayPosts.length - 1 || Boolean(firstReply.trim());
        const key = `post-${idx}`;
        return (
          <div key={key} className="flex gap-3">
            <div className="flex flex-col items-center shrink-0">
              <div className="h-8 w-8 rounded-full bg-gradient-to-br from-slate-700 to-slate-900 border border-white/15 flex items-center justify-center text-xs font-bold text-white">
                АА
              </div>
              {hasNext && (
                <div className="w-[2px] flex-1 my-1.5 bg-white/15 rounded-full min-h-[24px]" />
              )}
            </div>
            <div className="flex-1 min-w-0 pb-4">
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[13px] font-semibold text-white">astahov</span>
                  {idx === 0 && topicTag.trim() && (
                    <span className="text-[11px] text-slate-400 truncate">
                      › {topicTag.trim()}
                    </span>
                  )}
                  <span className="text-[11px] text-slate-500">сейчас</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    className={`text-[10.5px] tabular-nums px-1.5 py-0.5 rounded ${
                      over
                        ? "bg-rose-500/20 text-rose-300"
                        : len > 460
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-white/[0.06] text-slate-400"
                    }`}
                  >
                    {len}/{THREADS_MAX_CHARS}
                  </span>
                  {posts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onCopyPart(post, key)}
                      className="p-1 rounded hover:bg-white/[0.08] text-slate-400 hover:text-white cursor-pointer"
                      title={`Копировать пост ${idx + 1}`}
                    >
                      {copiedIdx === key ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                </div>
              </div>
              <div className="text-[13.5px] leading-[1.45] text-slate-100 whitespace-pre-wrap break-words">
                {post}
              </div>
              {idx === 0 && attachment && (
                <div className="mt-2.5 rounded-xl bg-white/[0.04] border border-white/[0.09] p-3">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
                      Текстовое вложение · {countChars(attachment)}/{THREADS_ATTACHMENT_MAX_CHARS}
                    </span>
                    <button
                      type="button"
                      onClick={() => onCopyPart(attachment, "att")}
                      className="text-[11px] text-sky-300 hover:text-sky-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedIdx === "att" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      Копировать
                    </button>
                  </div>
                  <div className="text-xs text-slate-300 whitespace-pre-wrap line-clamp-6">
                    {attachment}
                  </div>
                </div>
              )}
              <div className="flex items-center gap-4 mt-2.5 text-slate-500">
                <Heart className="h-3.5 w-3.5" />
                <MessageCircle className="h-3.5 w-3.5" />
                <Repeat2 className="h-3.5 w-3.5" />
                <Send className="h-3.5 w-3.5" />
              </div>
            </div>
          </div>
        );
      })}

      {firstReply.trim() && (
        <div className="flex gap-3 pt-1">
          <div className="flex flex-col items-center shrink-0">
            <div className="h-7 w-7 rounded-full bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-[10px] font-bold text-amber-300">
              1-й
            </div>
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[11.5px] font-semibold text-amber-300">
                Первый комментарий (self-reply)
              </span>
              <div className="flex items-center gap-1.5">
                <span className="text-[10.5px] tabular-nums text-slate-400">
                  {countChars(firstReply)}/{THREADS_MAX_CHARS}
                </span>
                <button
                  type="button"
                  onClick={() => onCopyPart(firstReply, "reply")}
                  className="p-1 rounded hover:bg-white/[0.08] text-slate-400 hover:text-white cursor-pointer"
                  title="Копировать комментарий"
                >
                  {copiedIdx === "reply" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
            <div className="text-[13px] leading-[1.45] text-slate-200 whitespace-pre-wrap break-words">
              {firstReply}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ThreadsStudioPage({
  projectId,
  topics,
  items,
  selectedItemId,
  onSelectItemId,
  onRefreshPlan,
  onOpenTgItem,
  onOpenReelItem,
  providerStatus,
  backgroundJobs = [],
  onRefreshJobs,
}: ThreadsStudioPageProps) {
  const threadsItems = useMemo(
    () =>
      items
        .filter((i) => i.type === "threads")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [items],
  );

  const [showArchive, setShowArchive] = useState(false);
  const [goalFilter, setGoalFilter] = useState<"all" | ThreadsGoal>("all");

  const visibleItems = useMemo(() => {
    return threadsItems.filter((item) => {
      if (!showArchive && item.status === "published") return false;
      if (goalFilter !== "all" && (item.threadsGoal ?? "reach") !== goalFilter) {
        return false;
      }
      return true;
    });
  }, [threadsItems, showArchive, goalFilter]);

  const activeItemsStats = useMemo(() => {
    const active = threadsItems.filter((i) => i.status !== "published");
    const reach = active.filter((i) => (i.threadsGoal ?? "reach") === "reach").length;
    const trust = active.filter((i) => i.threadsGoal === "trust").length;
    const convert = active.filter((i) => i.threadsGoal === "convert").length;
    return { total: active.length, reach, trust, convert };
  }, [threadsItems]);

  const selectedItem = useMemo(
    () =>
      threadsItems.find((i) => i.id === selectedItemId) ??
      visibleItems[0] ??
      threadsItems[0] ??
      null,
    [threadsItems, visibleItems, selectedItemId],
  );

  // Editor state
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<ContentStatus>("idea");
  const [threadsGoal, setThreadsGoal] = useState<ThreadsGoal>("reach");
  const [threadsFormat, setThreadsFormat] = useState<ThreadsFormat>("single");
  const [threadsTopicTag, setThreadsTopicTag] = useState("");
  const [threadsReply, setThreadsReply] = useState("");
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const [body, setBody] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Progressive disclosure panels
  const [ideaOpen, setIdeaOpen] = useState(true);
  const [replyOpen, setReplyOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [commenterOpen, setCommenterOpen] = useState(false);
  const [repurposeOpen, setRepurposeOpen] = useState(false);
  const repurposeRef = useRef<HTMLDivElement | null>(null);

  // Lint, versions, hooks, refine, clarifications
  const [lintResult, setLintResult] = useState<LintResult | null>(null);
  const [lintLoading, setLintLoading] = useState(false);
  const [versions, setVersions] = useState<PostVersion[]>([]);
  const [hooks, setHooks] = useState<HookVariant[]>([]);
  const [customInstruction, setCustomInstruction] = useState("");
  const [clarifyAnswers, setClarifyAnswers] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Reply-First commenter state
  const [foreignPost, setForeignPost] = useState("");
  const [replyGoalHint, setReplyGoalHint] = useState("");
  const [replySuggestions, setReplySuggestions] = useState<ThreadsReplySuggestion[]>([]);
  const [repliesJobId, setRepliesJobId] = useState<string | null>(null);

  // Voice recording directly into Notes
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  const lastHandledJobRef = useRef<string | null>(null);

  const showNotice = useCallback((kind: "ok" | "err", text: string) => {
    setNotice({ kind, text });
    window.setTimeout(() => {
      setNotice((curr) => (curr?.text === text ? null : curr));
    }, 4000);
  }, []);

  // Sync editor fields when selectedItem changes
  useEffect(() => {
    if (!selectedItem) return;
    setTitle(selectedItem.title);
    setStatus(selectedItem.status);
    setThreadsGoal(selectedItem.threadsGoal ?? "reach");
    setThreadsFormat(selectedItem.threadsFormat ?? "single");
    setThreadsTopicTag(selectedItem.threadsTopicTag ?? "");
    setThreadsReply(selectedItem.threadsReply ?? "");
    setDate(selectedItem.date ?? "");
    setNotes(selectedItem.notes ?? "");
    setBody(selectedItem.body ?? "");
    setDirty(false);
    setConfirmDelete(false);
    setLintResult(null);
    setHooks([]);
    setClarifyAnswers({});
    setIdeaOpen(!selectedItem.body.trim());
    setReplyOpen(Boolean(selectedItem.threadsReply?.trim()) || selectedItem.threadsGoal === "convert");
  }, [selectedItem?.id]);

  // Load versions when history opens
  useEffect(() => {
    if (!historyOpen || !selectedItem) return;
    void api
      .getPostVersions(selectedItem.id)
      .then(setVersions)
      .catch(() => setVersions([]));
  }, [historyOpen, selectedItem?.id]);

  // Close repurpose menu on outside click
  useEffect(() => {
    if (!repurposeOpen) return;
    const onDown = (e: MouseEvent) => {
      if (repurposeRef.current && !repurposeRef.current.contains(e.target as Node)) {
        setRepurposeOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [repurposeOpen]);

  // Watch active background jobs for selected item & replies generator
  const activeItemJob = useMemo(() => {
    if (!selectedItem) return null;
    return (
      backgroundJobs.find(
        (j) =>
          j.itemId === selectedItem.id &&
          (j.kind === "threads_pipeline" ||
            j.kind === "threads_refine" ||
            j.kind === "threads_hooks") &&
          j.status === "running",
      ) ?? null
    );
  }, [backgroundJobs, selectedItem]);

  const repliesJob = useMemo(() => {
    if (!repliesJobId) return null;
    return backgroundJobs.find((j) => j.id === repliesJobId) ?? null;
  }, [backgroundJobs, repliesJobId]);

  useEffect(() => {
    if (!repliesJob) return;
    if (repliesJob.status === "success" && repliesJob.threadsReplies) {
      setReplySuggestions(repliesJob.threadsReplies);
    } else if (repliesJob.status === "error" && repliesJob.error) {
      showNotice("err", repliesJob.error);
    }
  }, [repliesJob, showNotice]);

  useEffect(() => {
    if (!selectedItem) return;
    const latestDone = backgroundJobs.find(
      (j) =>
        j.itemId === selectedItem.id &&
        (j.kind === "threads_pipeline" ||
          j.kind === "threads_refine" ||
          j.kind === "threads_hooks") &&
        j.status !== "running",
    );
    if (!latestDone) return;
    const key = `${latestDone.id}:${latestDone.status}:${latestDone.finishedAt ?? ""}`;
    if (lastHandledJobRef.current === key) return;
    lastHandledJobRef.current = key;

    if (latestDone.status === "success") {
      if (latestDone.kind === "threads_hooks" && latestDone.hooks) {
        setHooks(latestDone.hooks);
      } else if (latestDone.resultText) {
        setBody(latestDone.resultText);
        if (latestDone.threadsTopicTag !== undefined && latestDone.threadsTopicTag !== null) {
          setThreadsTopicTag(latestDone.threadsTopicTag);
        }
        if (latestDone.threadsReply !== undefined && latestDone.threadsReply !== null) {
          setThreadsReply(latestDone.threadsReply);
          if (latestDone.threadsReply.trim()) setReplyOpen(true);
        }
        if (latestDone.lintResult) {
          setLintResult(latestDone.lintResult);
        }
        setDirty(false);
        setIdeaOpen(false);
        void onRefreshPlan();
      }
    } else if (latestDone.status === "error" && latestDone.error) {
      showNotice("err", latestDone.error);
    }
  }, [backgroundJobs, selectedItem, onRefreshPlan, showNotice]);

  const parsedContent = useMemo(
    () => splitThreadsText(body, threadsFormat),
    [body, threadsFormat],
  );

  const clarifications = useMemo(() => extractClarifications(body), [body]);

  const handleSave = useCallback(async () => {
    if (!selectedItem) return;
    try {
      setSaving(true);
      await api.updateItem(selectedItem.id, {
        title: title.trim() || selectedItem.title,
        status,
        threadsGoal,
        threadsFormat,
        threadsTopicTag: threadsTopicTag.trim().slice(0, THREADS_TAG_MAX_CHARS),
        threadsReply,
        date: date.trim() || null,
        notes,
        body,
      });
      setDirty(false);
      await onRefreshPlan();
      showNotice("ok", "Сохранено");
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  }, [
    selectedItem,
    title,
    status,
    threadsGoal,
    threadsFormat,
    threadsTopicTag,
    threadsReply,
    date,
    notes,
    body,
    onRefreshPlan,
    showNotice,
  ]);

  // Cmd+S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave]);

  const handleCreate = async () => {
    try {
      setCreating(true);
      const topicId = topics[0]?.id || "general";
      const created = await api.createItem({
        projectId,
        topicId,
        type: "threads",
        title: "Новый пост в Threads",
        status: "idea",
        threadsGoal: "reach",
        threadsFormat: "single",
        threadsTopicTag: "",
        threadsReply: "",
        body: "",
        notes: "",
      });
      await onRefreshPlan();
      onSelectItemId(created.id);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Не удалось создать");
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedItem) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      await api.deleteItem(selectedItem.id);
      onSelectItemId(null);
      await onRefreshPlan();
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Не удалось удалить");
    }
  };

  const handleRunPipeline = async () => {
    if (!selectedItem) return;
    const idea = notes.trim() || body.trim();
    if (!idea) {
      showNotice("err", "Напишите идею в наброске");
      return;
    }
    try {
      await api.runThreadsPipeline({
        itemId: selectedItem.id,
        ideaText: idea,
        title: title.trim() || selectedItem.title,
        threadsGoal,
        threadsFormat,
        threadsTopicTag: threadsTopicTag.trim(),
      });
      await onRefreshJobs?.();
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Не удалось запустить сборку");
    }
  };

  const handleRunHooks = async () => {
    if (!selectedItem) return;
    const src = body.trim() || notes.trim();
    if (!src) {
      showNotice("err", "Сначала добавьте текст или набросок");
      return;
    }
    try {
      await api.runThreadsHooks({ itemId: selectedItem.id, sourceText: src });
      await onRefreshJobs?.();
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Не удалось подобрать начала");
    }
  };

  const handleRefine = async (
    mode: "shorten" | "to_chain" | "livelier" | "discussion" | "less_promo" | "clarify" | "custom",
    instruction?: string,
  ) => {
    if (!selectedItem) return;
    if (!body.trim()) {
      showNotice("err", "Сначала соберите текст");
      return;
    }
    try {
      await api.runThreadsRefine({
        itemId: selectedItem.id,
        mode,
        instruction,
        currentBody: body,
        answers: mode === "clarify" ? clarifyAnswers : undefined,
      });
      if (mode === "custom") setCustomInstruction("");
      if (mode === "to_chain") setThreadsFormat("chain");
      await onRefreshJobs?.();
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Не удалось применить правку");
    }
  };

  const handleCheckLint = async () => {
    if (!body.trim()) {
      showNotice("err", "Нечего проверять");
      return;
    }
    try {
      setLintLoading(true);
      const res = await api.checkLinter(body, {
        platform: "threads",
        title,
        threadsGoal,
        threadsFormat,
        threadsTopicTag,
        threadsReply,
      });
      setLintResult(res);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Ошибка проверки");
    } finally {
      setLintLoading(false);
    }
  };

  const handleCopyText = async (text: string, key = "main") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1800);
    } catch {
      showNotice("err", "Не удалось скопировать");
    }
  };

  const handleRepurpose = async (target: "tg" | "reel") => {
    if (!selectedItem) return;
    setRepurposeOpen(false);
    try {
      if (dirty) await handleSave();
      const res = await api.repurposeItem(selectedItem.id, target, "reach");
      await onRefreshPlan();
      await onRefreshJobs?.();
      showNotice("ok", target === "tg" ? "Создан пост в Telegram" : "Создан сценарий Reels");
      if (target === "tg") onOpenTgItem?.(res.item.id);
      else onOpenReelItem?.(res.item.id);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Не удалось переупаковать");
    }
  };

  const handleGenerateReplies = async () => {
    if (!foreignPost.trim()) {
      showNotice("err", "Вставьте чужой пост");
      return;
    }
    try {
      setReplySuggestions([]);
      const res = await api.runThreadsReplies({
        projectId,
        targetPost: foreignPost.trim(),
        goal: replyGoalHint.trim() || undefined,
      });
      setRepliesJobId(res.job.id);
      await onRefreshJobs?.();
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : "Не удалось сгенерировать ответы");
    }
  };

  const startVoice = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      showNotice("err", "Запись с микрофона недоступна");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setRecording(false);
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        if (blob.size < 100) return;
        setTranscribing(true);
        try {
          const res = await api.transcribeVoice(blob, "threads-idea.webm");
          if (res.text.trim()) {
            setNotes((prev) =>
              prev.trim() ? `${prev.trim()}\n\n${res.text.trim()}` : res.text.trim(),
            );
            setDirty(true);
            setIdeaOpen(true);
            showNotice("ok", "Голос расшифрован в набросок");
          }
        } catch (err) {
          showNotice(
            "err",
            err instanceof Error ? err.message : "Ошибка расшифровки",
          );
        } finally {
          setTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      setRecSeconds(0);
      setRecording(true);
      recorder.start();
      timerRef.current = window.setInterval(() => {
        setRecSeconds((s) => s + 1);
      }, 1000);
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Нет доступа к микрофону",
      );
    }
  };

  const stopVoice = () => {
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      mediaRecorderRef.current.stop();
    }
  };

  const handleAppendChainPost = () => {
    const trimmed = body.trimEnd();
    const next = trimmed ? `${trimmed}\n\n---\n\n` : "";
    setBody(next);
    if (threadsFormat !== "chain") setThreadsFormat("chain");
    setDirty(true);
  };

  const hasOverLimit = parsedContent.posts.some((p) => countChars(p) > THREADS_MAX_CHARS);

  return (
    <div
      data-testid="threads-studio-page"
      className="h-full flex overflow-hidden bg-[#0b1222]"
    >
      {/* Left column: Threads items list */}
      <aside className="w-72 shrink-0 h-full border-r border-white/[0.08] bg-[#0d1629] flex flex-col">
        <div className="p-3.5 border-b border-white/[0.08] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <AtSign className="h-4 w-4 text-emerald-400 shrink-0" />
              <h1 className="text-sm font-bold text-white truncate">Threads</h1>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="threads-commenter-btn"
                onClick={() => setCommenterOpen(true)}
                title="Экспертный комментинг"
                className="px-2 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[11px] font-medium text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <MessageCircle className="h-3 w-3 text-emerald-400" />
                Ответы
              </button>
              <button
                type="button"
                data-testid="threads-new-btn"
                disabled={creating}
                onClick={() => void handleCreate()}
                className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" />
                Пост
              </button>
            </div>
          </div>

          {/* 55/30/15 funnel balance pills */}
          <div className="flex items-center gap-1 flex-wrap">
            {(["all", "reach", "trust", "convert"] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGoalFilter(g)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                  goalFilter === g
                    ? "bg-white/[0.14] text-white"
                    : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.05]"
                }`}
              >
                {g === "all"
                  ? `Все (${activeItemsStats.total})`
                  : g === "reach"
                    ? `Охват ${activeItemsStats.reach}`
                    : g === "trust"
                      ? `Доверие ${activeItemsStats.trust}`
                      : `Продукт ${activeItemsStats.convert}`}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowArchive((v) => !v)}
            className="text-[11px] text-slate-400 hover:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Archive className="h-3 w-3" />
            {showArchive ? "Скрыть архив" : "Показать архив"}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {visibleItems.length === 0 ? (
            <div className="p-4 text-center space-y-2">
              <p className="text-xs text-slate-400">Пока нет постов для Threads</p>
              <button
                type="button"
                onClick={() => void handleCreate()}
                className="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-xs font-medium text-white cursor-pointer"
              >
                Создать первый пост
              </button>
            </div>
          ) : (
            visibleItems.map((item) => {
              const isSelected = selectedItem?.id === item.id;
              const goal = item.threadsGoal ?? "reach";
              const goalColor =
                goal === "reach"
                  ? "text-emerald-300 bg-emerald-500/15 border-emerald-500/30"
                  : goal === "trust"
                    ? "text-violet-300 bg-violet-500/15 border-violet-500/30"
                    : "text-amber-300 bg-amber-500/15 border-amber-500/30";
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`threads-item-${item.id}`}
                  onClick={() => onSelectItemId(item.id)}
                  className={`w-full text-left p-2.5 rounded-xl border transition-all cursor-pointer space-y-1.5 ${
                    isSelected
                      ? "bg-[#172642] border-[#335185] shadow-sm"
                      : "bg-transparent border-transparent hover:bg-white/[0.04]"
                  }`}
                >
                  <div className="text-[12.5px] font-semibold text-white line-clamp-2 leading-snug">
                    {item.title}
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${goalColor}`}
                    >
                      {THREADS_GOAL_SHORT[goal]}
                    </span>
                    <StatusBadge status={item.status} type="threads" />
                    {item.threadsFormat === "chain" && (
                      <span className="text-[10px] text-slate-400">цепочка</span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Editor Column */}
      <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {!selectedItem ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <AtSign className="h-9 w-9 text-slate-600" />
            <p className="text-sm text-slate-400">Выберите пост или создайте новый</p>
            <button
              type="button"
              onClick={() => void handleCreate()}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold cursor-pointer"
            >
              Новый пост в Threads
            </button>
          </div>
        ) : (
          <>
            {/* Compact Top Toolbar */}
            <header className="px-5 py-3 border-b border-white/[0.08] bg-[#0e172a] flex items-center justify-between gap-3 shrink-0 flex-wrap">
              <div className="flex items-center gap-2.5 flex-1 min-w-[220px]">
                <input
                  data-testid="threads-title-input"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="Название карточки"
                  className="bg-transparent text-sm font-bold text-white outline-none border-b border-transparent focus:border-amber-400/60 pb-0.5 flex-1 min-w-0"
                />
                <StatusBadge
                  status={status}
                  type="threads"
                  onChange={(next) => {
                    setStatus(next);
                    setDirty(true);
                  }}
                />
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    const nextSlot = computeNextThreadsSlot(items);
                    setDate(nextSlot);
                    setStatus("scheduled");
                    setDirty(true);
                  }}
                  title="Подобрать ближайший слот 10:00"
                  className="px-2.5 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs text-slate-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CalendarClock className="h-3.5 w-3.5 text-slate-400" />
                  {date ? date : "Слот"}
                </button>

                <button
                  type="button"
                  onClick={() => setPreviewOpen((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs inline-flex items-center gap-1.5 cursor-pointer ${
                    previewOpen
                      ? "bg-sky-500/20 border-sky-400/40 text-sky-200"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-slate-300"
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" />
                  Превью
                </button>

                <button
                  type="button"
                  onClick={() => setHistoryOpen((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs inline-flex items-center gap-1.5 cursor-pointer ${
                    historyOpen
                      ? "bg-amber-500/20 border-amber-400/40 text-amber-200"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-slate-300"
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  Версии
                </button>

                <button
                  type="button"
                  onClick={() => setChatOpen((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs inline-flex items-center gap-1.5 cursor-pointer ${
                    chatOpen
                      ? "bg-violet-500/20 border-violet-400/40 text-violet-200"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-slate-300"
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Чат
                </button>

                {/* Repurpose dropdown */}
                <div ref={repurposeRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setRepurposeOpen((v) => !v)}
                    className="px-2.5 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Repeat2 className="h-3.5 w-3.5" />
                    В другой канал
                    <ChevronDown className="h-3 w-3" />
                  </button>
                  {repurposeOpen && (
                    <div className="absolute right-0 mt-1 w-48 rounded-xl bg-[#111c33] border border-[#2a3f66] shadow-2xl p-1 z-30">
                      <button
                        type="button"
                        onClick={() => void handleRepurpose("tg")}
                        className="w-full px-2.5 py-2 rounded-lg text-left text-xs text-slate-200 hover:bg-white/[0.07] inline-flex items-center gap-2 cursor-pointer"
                      >
                        <Send className="h-3.5 w-3.5 text-sky-400" />
                        В Telegram-пост
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRepurpose("reel")}
                        className="w-full px-2.5 py-2 rounded-lg text-left text-xs text-slate-200 hover:bg-white/[0.07] inline-flex items-center gap-2 cursor-pointer"
                      >
                        <Clapperboard className="h-3.5 w-3.5 text-fuchsia-400" />
                        В сценарий Reels
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleCopyText(body, "main")}
                  disabled={!body.trim()}
                  className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  {copiedKey === "main" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Копировать
                </button>

                <button
                  type="button"
                  data-testid="threads-save-btn"
                  disabled={saving || !dirty}
                  onClick={() => void handleSave()}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-white/[0.06] disabled:text-slate-500 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  Сохранить
                </button>

                <button
                  type="button"
                  onClick={() => void handleDelete()}
                  title={confirmDelete ? "Нажмите ещё раз для удаления" : "Удалить"}
                  className={`p-1.5 rounded-lg border text-xs cursor-pointer ${
                    confirmDelete
                      ? "bg-rose-500/25 border-rose-500/50 text-rose-200"
                      : "bg-white/[0.03] hover:bg-rose-500/15 border-white/[0.08] text-slate-400 hover:text-rose-300"
                  }`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </header>

            {notice && (
              <div
                className={`px-5 py-2 text-xs border-b flex items-center justify-between ${
                  notice.kind === "ok"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                    : "bg-rose-500/10 border-rose-500/30 text-rose-200"
                }`}
              >
                <span>{notice.text}</span>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="text-current opacity-70 hover:opacity-100 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Main workspace body + optional side panel */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <div className="flex-1 min-w-0 overflow-y-auto px-6 py-4 space-y-4">
                {/* Goal, Format & Topic Tag row */}
                <div className="flex items-center gap-2.5 flex-wrap">
                  <select
                    data-testid="threads-goal-select"
                    aria-label="Цель поста"
                    value={threadsGoal}
                    onChange={(e) => {
                      const next = e.target.value as ThreadsGoal;
                      setThreadsGoal(next);
                      if (next === "convert") setReplyOpen(true);
                      setDirty(true);
                    }}
                    className="studio-input px-2.5 py-1.5 text-xs"
                  >
                    {THREADS_GOALS.map((g) => (
                      <option key={g} value={g} className="bg-[#111c33]">
                        {THREADS_GOAL_LABELS[g]}
                      </option>
                    ))}
                  </select>

                  <select
                    data-testid="threads-format-select"
                    aria-label="Формат"
                    value={threadsFormat}
                    onChange={(e) => {
                      setThreadsFormat(e.target.value as ThreadsFormat);
                      setDirty(true);
                    }}
                    className="studio-input px-2.5 py-1.5 text-xs"
                  >
                    {THREADS_FORMATS.map((f) => (
                      <option key={f} value={f} className="bg-[#111c33]">
                        {THREADS_FORMAT_LABELS[f]}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] flex-1 min-w-[180px] max-w-[280px]">
                    <Hash className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                    <input
                      data-testid="threads-tag-input"
                      type="text"
                      value={threadsTopicTag}
                      maxLength={THREADS_TAG_MAX_CHARS}
                      onChange={(e) => {
                        setThreadsTopicTag(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="1 тег темы"
                      className="bg-transparent text-xs text-slate-100 outline-none flex-1 min-w-0 placeholder:text-slate-500"
                    />
                    <span className="text-[10px] text-slate-500 tabular-nums">
                      {threadsTopicTag.length}/{THREADS_TAG_MAX_CHARS}
                    </span>
                  </div>
                </div>

                {/* Step 1: Collapsible Idea / Notes */}
                <section className="rounded-xl bg-white/[0.025] border border-white/[0.08] overflow-hidden">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setIdeaOpen((v) => !v)}
                    onKeyDown={(e) => e.key === "Enter" && setIdeaOpen((v) => !v)}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-white/[0.03] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                      {ideaOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                      )}
                      Набросок
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="threads-voice-btn"
                        disabled={transcribing}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (recording) stopVoice();
                          else void startVoice();
                        }}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-50 ${
                          recording
                            ? "bg-rose-500/20 border-rose-500/45 text-rose-200"
                            : "bg-[#131e33] hover:bg-[#1a2a47] border-[#243657] text-slate-200"
                        }`}
                      >
                        {transcribing ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                            Расшифровка...
                          </>
                        ) : recording ? (
                          <>
                            <Square className="h-3 w-3 fill-current" />
                            Стоп {formatSeconds(recSeconds)}
                          </>
                        ) : (
                          <>
                            <Mic className="h-3.5 w-3.5 text-amber-400" />
                            Голосом
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        data-testid="threads-generate-btn"
                        disabled={Boolean(activeItemJob)}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleRunPipeline();
                        }}
                        className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {activeItemJob ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        Собрать с ИИ
                      </button>
                    </div>
                  </div>
                  {ideaOpen && (
                    <div className="px-3.5 pb-3.5">
                      <textarea
                        data-testid="threads-notes-textarea"
                        value={notes}
                        onChange={(e) => {
                          setNotes(e.target.value);
                          setDirty(true);
                        }}
                        rows={3}
                        placeholder="Мысль, спорный тезис, цифра, эпизод из стройки продукта или ссылка на кейс..."
                        className="studio-input w-full px-3 py-2 text-xs leading-relaxed resize-y"
                      />
                    </div>
                  )}
                </section>

                {/* Active background job banner */}
                {activeItemJob && (
                  <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-400/35 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <Loader2 className="h-4 w-4 text-amber-400 animate-spin shrink-0" />
                      <span className="text-xs font-medium text-amber-200 truncate">
                        {activeItemJob.stage || activeItemJob.label}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void api.cancelAgentJob(activeItemJob.id)}
                      className="px-2 py-1 rounded bg-white/[0.08] hover:bg-white/[0.15] text-[11px] text-amber-100 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      Стоп
                    </button>
                  </div>
                )}

                {/* Interactive [уточнить: ...] micro-form */}
                {clarifications.length > 0 && (
                  <section className="rounded-xl bg-amber-500/10 border border-amber-400/30 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-amber-200">
                        Уточнить факты ({clarifications.length})
                      </span>
                      <button
                        type="button"
                        disabled={Boolean(activeItemJob)}
                        onClick={() => void handleRefine("clarify")}
                        className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-semibold cursor-pointer"
                      >
                        Вшить в текст
                      </button>
                    </div>
                    <div className="space-y-2">
                      {clarifications.map((q) => (
                        <div key={q} className="space-y-1">
                          <label className="block text-[11px] text-amber-100/90">{q}</label>
                          <input
                            type="text"
                            value={clarifyAnswers[q] ?? ""}
                            onChange={(e) =>
                              setClarifyAnswers((prev) => ({ ...prev, [q]: e.target.value }))
                            }
                            placeholder="Короткий факт или цифра"
                            className="studio-input w-full px-2.5 py-1.5 text-xs"
                          />
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* 3 Hook Variants Picker */}
                {hooks.length > 0 && (
                  <section className="rounded-xl bg-sky-500/10 border border-sky-400/30 p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-sky-200">
                        Варианты первой строки
                      </span>
                      <button
                        type="button"
                        onClick={() => setHooks([])}
                        className="text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="grid gap-2">
                      {hooks.map((h, idx) => (
                        <div
                          key={idx}
                          className="p-2.5 rounded-lg bg-[#0d1629] border border-white/[0.08] flex items-start justify-between gap-3"
                        >
                          <div className="space-y-1 min-w-0">
                            <span className="text-[10.5px] font-semibold text-sky-300">
                              {h.angle}
                            </span>
                            <p className="text-xs text-white leading-snug">{h.hook}</p>
                            {h.why && <p className="text-[11px] text-slate-400">{h.why}</p>}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setBody((prev) => replaceFirstLineInThreads(prev, h.hook));
                              setDirty(true);
                              setHooks([]);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 text-[11px] font-medium shrink-0 cursor-pointer"
                          >
                            Вставить
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Main Text Editor (70-80% primary focus) */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-slate-300">Текст</span>
                      {parsedContent.posts.length <= 1 ? (
                        <span
                          data-testid="threads-char-counter"
                          className={`text-[11px] font-mono px-2 py-0.5 rounded-md ${
                            hasOverLimit
                              ? "bg-rose-500/20 text-rose-300 border border-rose-500/40"
                              : countChars(parsedContent.posts[0] ?? "") > 460
                                ? "bg-amber-500/20 text-amber-300"
                                : "bg-white/[0.06] text-slate-300"
                          }`}
                        >
                          {countChars(parsedContent.posts[0] ?? "")} / {THREADS_MAX_CHARS}
                        </span>
                      ) : (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {parsedContent.posts.map((p, i) => {
                            const len = countChars(p);
                            const over = len > THREADS_MAX_CHARS;
                            return (
                              <button
                                key={i}
                                type="button"
                                onClick={() => void handleCopyText(p, `chip-${i}`)}
                                title={`Копировать пост ${i + 1}`}
                                className={`text-[10.5px] font-mono px-1.5 py-0.5 rounded border inline-flex items-center gap-1 cursor-pointer ${
                                  over
                                    ? "bg-rose-500/20 border-rose-500/40 text-rose-300"
                                    : len > 460
                                      ? "bg-amber-500/15 border-amber-500/35 text-amber-200"
                                      : "bg-white/[0.05] border-white/[0.1] text-slate-300 hover:bg-white/[0.1]"
                                }`}
                              >
                                {copiedKey === `chip-${i}` ? (
                                  <Check className="h-2.5 w-2.5 text-emerald-400" />
                                ) : null}
                                #{i + 1}: {len}/{THREADS_MAX_CHARS}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {parsedContent.attachment !== null && (
                        <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-400/30 text-indigo-200">
                          Вложение: {countChars(parsedContent.attachment)}/{THREADS_ATTACHMENT_MAX_CHARS}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={handleAppendChainPost}
                      className="text-[11px] text-slate-300 hover:text-white px-2 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <SplitSquareVertical className="h-3 w-3" />+ Пост в цепочку
                    </button>
                  </div>

                  <textarea
                    data-testid="threads-body-textarea"
                    value={body}
                    onChange={(e) => {
                      setBody(e.target.value);
                      setDirty(true);
                    }}
                    rows={12}
                    placeholder={
                      threadsFormat === "chain"
                        ? "Пост 1 (до 500 символов)\n\n---\n\nПост 2 (до 500 символов)"
                        : threadsFormat === "long_note"
                          ? "Короткий пост-подводка (до 500 символов)\n\n===\n\nПолный текст вложения (до 10 000 символов)"
                          : "Текст поста до 500 символов. Для цепочки разделите посты строкой ---"
                    }
                    className="studio-input w-full px-4 py-3.5 text-[14px] leading-[1.6] text-slate-100 resize-y min-h-[260px]"
                  />

                  {/* Inline AI quick actions bar */}
                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    <button
                      type="button"
                      disabled={Boolean(activeItemJob)}
                      onClick={() => void handleRunHooks()}
                      className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Wand2 className="h-3 w-3 text-sky-400" />3 начала
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(activeItemJob) || !body.trim()}
                      onClick={() => void handleRefine("shorten")}
                      className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 cursor-pointer disabled:opacity-40"
                    >
                      ≤500
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(activeItemJob) || !body.trim()}
                      onClick={() => void handleRefine("to_chain")}
                      className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 cursor-pointer disabled:opacity-40"
                    >
                      В цепочку
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(activeItemJob) || !body.trim()}
                      onClick={() => void handleRefine("livelier")}
                      className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 cursor-pointer disabled:opacity-40"
                    >
                      Живее
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(activeItemJob) || !body.trim()}
                      onClick={() => void handleRefine("discussion")}
                      className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 cursor-pointer disabled:opacity-40"
                    >
                      Больше спора
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(activeItemJob) || !body.trim()}
                      onClick={() => void handleRefine("less_promo")}
                      className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 cursor-pointer disabled:opacity-40"
                    >
                      Без рекламы
                    </button>

                    <button
                      type="button"
                      data-testid="threads-lint-btn"
                      disabled={lintLoading || !body.trim()}
                      onClick={() => void handleCheckLint()}
                      className="ml-auto px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-xs font-medium text-emerald-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      {lintLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5" />
                      )}
                      Проверка стиля
                    </button>
                  </div>

                  {/* 1-line custom inline instruction */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (customInstruction.trim()) {
                        void handleRefine("custom", customInstruction.trim());
                      }
                    }}
                    className="flex items-center gap-2 pt-1"
                  >
                    <input
                      type="text"
                      value={customInstruction}
                      onChange={(e) => setCustomInstruction(e.target.value)}
                      placeholder="Быстрая правка ИИ в 1 строку..."
                      className="studio-input flex-1 px-3 py-1.5 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={Boolean(activeItemJob) || !customInstruction.trim() || !body.trim()}
                      className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-white cursor-pointer disabled:opacity-40"
                    >
                      Применить
                    </button>
                  </form>
                </section>

                {/* 1st Self-Reply (Soft Bridge) */}
                <section className="rounded-xl bg-white/[0.025] border border-white/[0.08] overflow-hidden">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setReplyOpen((v) => !v)}
                    onKeyDown={(e) => e.key === "Enter" && setReplyOpen((v) => !v)}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-white/[0.03] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                      {replyOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                      )}
                      Первый комментарий
                      {threadsReply.trim() && (
                        <span className="text-[10.5px] font-mono text-slate-400">
                          {countChars(threadsReply)}/{THREADS_MAX_CHARS}
                        </span>
                      )}
                    </span>
                    {threadsReply.trim() && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCopyText(threadsReply, "reply-btn");
                        }}
                        className="text-[11px] text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedKey === "reply-btn" ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        Копировать
                      </button>
                    )}
                  </div>
                  {replyOpen && (
                    <div className="px-3.5 pb-3.5">
                      <textarea
                        data-testid="threads-reply-textarea"
                        value={threadsReply}
                        onChange={(e) => {
                          setThreadsReply(e.target.value);
                          setDirty(true);
                        }}
                        rows={2}
                        placeholder="Мягкий мост в Telegram, ссылка на продукт или доп-вопрос для старта ветки (до 500 символов)..."
                        className="studio-input w-full px-3 py-2 text-xs leading-relaxed resize-y"
                      />
                    </div>
                  )}
                </section>

                {/* Lint / Compliance Result */}
                {lintResult && (
                  <section
                    data-testid="threads-lint-result"
                    className={`rounded-xl border p-3.5 space-y-2 ${
                      lintResult.errors > 0
                        ? "bg-rose-500/10 border-rose-500/35"
                        : lintResult.warnings > 0
                          ? "bg-amber-500/10 border-amber-500/35"
                          : "bg-emerald-500/10 border-emerald-500/35"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold">
                        {lintResult.errors > 0 ? (
                          <AlertCircle className="h-4 w-4 text-rose-400" />
                        ) : lintResult.warnings > 0 ? (
                          <AlertTriangle className="h-4 w-4 text-amber-400" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        )}
                        <span className="text-white">
                          {lintResult.errors === 0 && lintResult.warnings === 0
                            ? "Чисто · готово к публикации"
                            : `Ошибок: ${lintResult.errors} · Предупреждений: ${lintResult.warnings}`}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLintResult(null)}
                        className="text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {lintResult.findings.length > 0 && (
                      <ul className="space-y-1.5 text-xs">
                        {lintResult.findings.map((f, idx) => (
                          <li key={idx} className="flex items-start gap-2 text-slate-200">
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 mt-0.5 ${
                                f.kind === "ERROR"
                                  ? "bg-rose-500/25 text-rose-200"
                                  : "bg-amber-500/25 text-amber-200"
                              }`}
                            >
                              {f.kind}
                            </span>
                            <span className="leading-snug">{f.context}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </div>

              {/* Right Progressive Disclosure Panel: Preview / History / Chat */}
              {(previewOpen || historyOpen || chatOpen) && (
                <aside className="w-[380px] shrink-0 h-full border-l border-white/[0.08] bg-[#0d1629] flex flex-col overflow-hidden">
                  {previewOpen && (
                    <div className="flex-1 overflow-y-auto p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-white">Превью ленты</span>
                        <button
                          type="button"
                          onClick={() => setPreviewOpen(false)}
                          className="text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <ThreadsFeedPreview
                        posts={parsedContent.posts}
                        attachment={parsedContent.attachment}
                        topicTag={threadsTopicTag}
                        firstReply={threadsReply}
                        onCopyPart={(txt, k) => void handleCopyText(txt, k)}
                        copiedIdx={copiedKey}
                      />
                    </div>
                  )}

                  {!previewOpen && historyOpen && (
                    <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-white">История версий</span>
                        <button
                          type="button"
                          onClick={() => setHistoryOpen(false)}
                          className="text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {versions.length === 0 ? (
                        <p className="text-xs text-slate-400">Сохранённых версий пока нет</p>
                      ) : (
                        versions.map((v) => (
                          <div
                            key={v.id}
                            className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-white">{v.label}</span>
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await api.restorePostVersion(selectedItem.id, v.id);
                                  setBody(res.item.body);
                                  setVersions(res.versions);
                                  setDirty(false);
                                  await onRefreshPlan();
                                  showNotice("ok", "Версия восстановлена");
                                }}
                                className="text-[11px] text-amber-300 hover:text-amber-200 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Откатить
                              </button>
                            </div>
                            <p className="text-[11px] text-slate-400 line-clamp-3 whitespace-pre-wrap">
                              {v.body}
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {!previewOpen && !historyOpen && chatOpen && (
                    <div className="flex-1 min-h-0 flex flex-col">
                      <AgentChatPanel
                        scope="threads"
                        itemId={selectedItem.id}
                        itemContext={{
                          title,
                          status,
                          threadsGoal,
                          threadsFormat,
                          threadsTopicTag,
                          threadsReply,
                          notes,
                          body,
                        }}
                        quickActions={THREADS_QUICK_ACTIONS}
                        providerStatus={providerStatus}
                        onApplyText={(text: string) => {
                          setBody(text);
                          setDirty(true);
                        }}
                      />
                    </div>
                  )}
                </aside>
              )}
            </div>
          </>
        )}
      </main>

      {/* Reply-First Expert Commenting Modal (Mosseri growth loop) */}
      {commenterOpen && (
        <div
          data-testid="threads-commenter-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => setCommenterOpen(false)}
        >
          <div
            className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-[#0f192d] border border-[#263a5e] shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <MessageCircle className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-bold text-white">Экспертные ответы</h2>
              </div>
              <button
                type="button"
                onClick={() => setCommenterOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              <textarea
                data-testid="threads-foreign-post-input"
                value={foreignPost}
                onChange={(e) => setForeignPost(e.target.value)}
                rows={4}
                placeholder="Вставьте чужой пост из Threads, под которым хотите оставить сильный ответ..."
                className="studio-input w-full px-3 py-2.5 text-xs leading-relaxed"
              />
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={replyGoalHint}
                  onChange={(e) => setReplyGoalHint(e.target.value)}
                  placeholder="Угол ответа (необязательно)"
                  className="studio-input flex-1 px-3 py-2 text-xs"
                />
                <button
                  type="button"
                  data-testid="threads-generate-replies-btn"
                  disabled={repliesJob?.status === "running" || !foreignPost.trim()}
                  onClick={() => void handleGenerateReplies()}
                  className="px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {repliesJob?.status === "running" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  Подобрать 3 ответа
                </button>
              </div>
            </div>

            {replySuggestions.length > 0 && (
              <div className="space-y-2.5 pt-1">
                {replySuggestions.map((s, idx) => {
                  const key = `sug-${idx}`;
                  return (
                    <div
                      key={idx}
                      className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-emerald-300">
                          {s.angle}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-[10.5px] font-mono text-slate-400">
                            {countChars(s.reply)}/{THREADS_MAX_CHARS}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyText(s.reply, key)}
                            className="px-2 py-0.5 rounded bg-white/[0.07] hover:bg-white/[0.14] text-[11px] text-white inline-flex items-center gap-1 cursor-pointer"
                          >
                            {copiedKey === key ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            Копировать
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-slate-100 leading-relaxed whitespace-pre-wrap">
                        {s.reply}
                      </p>
                      {s.why && <p className="text-[11px] text-slate-400">{s.why}</p>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
