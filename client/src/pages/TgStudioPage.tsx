import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentBackgroundJob,
  ContentItem,
  ContentStatus,
  HookVariant,
  LintResult,
  PostVersion,
  ProviderStatus,
  ReelGoal,
  TelegramStatusResponse,
  TgPostRole,
  TgPublishMode,
  Topic,
} from "@studio/shared";
import { CONTENT_STATUS_LABELS, TG_ROLE_LABELS } from "@studio/shared";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Bold,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Code,
  Copy,
  Eye,
  EyeOff,
  FileText,
  History,
  Italic,
  Link as LinkIcon,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import {
  AgentChatPanel,
  type ExternalChatTrigger,
  type QuickAction,
} from "../components/AgentChatPanel";
import { ALL_STATUSES, RoleBadge, StatusBadge } from "../components/StatusBadge";

interface TgStudioPageProps {
  topics: Topic[];
  items: ContentItem[];
  selectedItemId: string | null;
  onSelectItemId: (id: string | null) => void;
  onRefreshPlan: () => Promise<void>;
  onOpenReelItem?: (itemId: string) => void;
  onOpenThreadsItem?: (itemId: string) => void;
  providerStatus: ProviderStatus | null;
  backgroundJobs?: AgentBackgroundJob[];
  onRefreshJobs?: () => Promise<void>;
}

const TG_QUICK_ACTIONS: QuickAction[] = [
  {
    id: "tg-livelier",
    label: "Живее",
    prompt:
      "Перепиши пост живее и проще, без книжных оборотов и штампов, сохранив все факты.",
    action: "humanize",
  },
  {
    id: "tg-foryou",
    label: "Под «Для вас»",
    prompt:
      "Усиль первые 2 строки поста (~240 символов) под ленту Telegram «Для вас» и добавь короткий контекст для незнакомца.",
    action: "draft_tg",
  },
  {
    id: "tg-shorten",
    label: "Короче",
    prompt: "Сократи пост на 25–30%, убрав повторы и воду.",
    action: "chat",
  },
];

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function formatDateYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function computeNextFreeSlot(items: ContentItem[]): string {
  const takenDates = new Set<string>();
  for (const item of items) {
    if (item.type !== "tg") continue;
    if (item.status !== "scheduled" && item.status !== "published") continue;
    const raw = item.date?.trim();
    if (!raw) continue;
    const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) takenDates.add(match[1]);
  }

  const targetWeekdays = new Set([1, 3, 5]); // Mon, Wed, Fri
  const base = new Date();
  base.setHours(0, 0, 0, 0);

  for (let offset = 1; offset <= 120; offset++) {
    const candidate = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() + offset,
    );
    if (!targetWeekdays.has(candidate.getDay())) continue;
    const ymd = formatDateYmd(candidate);
    if (!takenDates.has(ymd)) {
      return `${ymd} 10:00`;
    }
  }

  const fallback = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + 1,
  );
  return `${formatDateYmd(fallback)} 10:00`;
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

function markdownToTelegramHtml(md: string): string {
  const escaped = md
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/\*([^*\n]+)\*/g, "<i>$1</i>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\n/g, "<br>");
}

async function copyForTelegram(text: string): Promise<void> {
  const html = markdownToTelegramHtml(text);
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return;
    } catch {
      // Fallback to plain text
    }
  }
  await navigator.clipboard.writeText(text);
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

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={keyIdx++} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(
        <em key={keyIdx++} className="italic text-slate-200">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={keyIdx++}
          className="px-1 py-0.5 rounded bg-slate-900/90 text-sky-300 font-mono text-[12px]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (m) {
        parts.push(
          <span key={keyIdx++} className="text-sky-400 underline">
            {m[1]}
          </span>,
        );
      } else {
        parts.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function TelegramPreviewBubble({
  text,
  date,
  channelLabel,
}: {
  text: string;
  date: string;
  channelLabel?: string;
}) {
  const foldLimit = 240;
  const trimmed = text.trim();
  const hasFold = trimmed.length > foldLimit;

  let splitIdx = foldLimit;
  if (hasFold) {
    const spaceAfter = trimmed.indexOf(" ", foldLimit);
    if (spaceAfter !== -1 && spaceAfter - foldLimit < 24) {
      splitIdx = spaceAfter;
    }
  }

  const aboveFold = hasFold ? trimmed.slice(0, splitIdx) : trimmed;
  const belowFold = hasFold ? trimmed.slice(splitIdx) : "";

  const timeLabel = date.includes(" ")
    ? date.split(" ")[1]
    : new Date().toLocaleTimeString("ru-RU", {
        hour: "2-digit",
        minute: "2-digit",
      });

  return (
    <div
      data-testid="tg-preview-card"
      className="rounded-2xl bg-[#0e1621] border border-white/[0.08] p-4 space-y-2"
    >
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span className="font-semibold text-sky-400">
          {channelLabel || "Telegram-канал"}
        </span>
        <span>Telegram</span>
      </div>

      <div className="rounded-xl bg-[#182533] border border-white/[0.06] px-4 py-3 text-[13.5px] leading-relaxed text-slate-100 whitespace-pre-wrap break-words">
        {!trimmed ? (
          <span className="text-slate-500 italic">Пустой пост</span>
        ) : (
          <>
            <div>{renderInlineMarkdown(aboveFold)}</div>

            {hasFold && (
              <>
                <div className="my-2.5 flex items-center gap-2 select-none">
                  <div className="flex-1 border-t border-dashed border-amber-400/50" />
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-full">
                    Граница первого экрана в ленте «Для вас» (~240 симв.)
                  </span>
                  <div className="flex-1 border-t border-dashed border-amber-400/50" />
                </div>
                <div>{renderInlineMarkdown(belowFold.trimStart())}</div>
              </>
            )}
          </>
        )}

        <div className="mt-2 flex items-center justify-end text-[10.5px] text-slate-400">
          <span>{timeLabel}</span>
        </div>
      </div>
    </div>
  );
}

export function TgStudioPage({
  topics,
  items,
  selectedItemId,
  onSelectItemId,
  onRefreshPlan,
  onOpenReelItem,
  onOpenThreadsItem,
  providerStatus,
  backgroundJobs = [],
  onRefreshJobs,
}: TgStudioPageProps) {
  const tgItems = useMemo(
    () => items.filter((i) => i.type === "tg"),
    [items],
  );
  const reelItems = useMemo(
    () => items.filter((i) => i.type === "reel"),
    [items],
  );

  const [listMode, setListMode] = useState<"active" | "published">("active");
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [ideaExpanded, setIdeaExpanded] = useState(false);

  const activeCount = useMemo(
    () => tgItems.filter((i) => i.status !== "published").length,
    [tgItems],
  );
  const publishedCount = tgItems.length - activeCount;

  const filteredTgItems = useMemo(
    () =>
      tgItems.filter((i) =>
        listMode === "active"
          ? i.status !== "published"
          : i.status === "published",
      ),
    [tgItems, listMode],
  );

  const selectedItem = useMemo(() => {
    if (selectedItemId) {
      const exact = tgItems.find((i) => i.id === selectedItemId);
      if (exact) return exact;
    }
    return filteredTgItems[0] ?? tgItems[0] ?? null;
  }, [selectedItemId, tgItems, filteredTgItems]);

  // Editor state
  const [title, setTitle] = useState("");
  const [topicId, setTopicId] = useState("");
  const [role, setRole] = useState<TgPostRole>("for_you");
  const [status, setStatus] = useState<ContentStatus>("draft");
  const [date, setDate] = useState("");
  const [relatedItemId, setRelatedItemId] = useState("");
  const [ideaNotes, setIdeaNotes] = useState("");
  const [body, setBody] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Telegram direct publish / schedule popover
  const [tgPublishOpen, setTgPublishOpen] = useState(false);
  const [tgStatus, setTgStatus] = useState<TelegramStatusResponse | null>(null);
  const [tgSendMode, setTgSendMode] = useState<TgPublishMode>("bot");
  const [tgSendChannel, setTgSendChannel] = useState("");
  const [tgScheduleDate, setTgScheduleDate] = useState("");
  const [tgScheduleTime, setTgScheduleTime] = useState("10:00");
  const [tgSending, setTgSending] = useState(false);
  const [tgPublishResult, setTgPublishResult] = useState<{
    ok: boolean;
    message: string;
    postUrl?: string;
  } | null>(null);

  const openTgPublishPanel = useCallback(async () => {
    setTgPublishOpen((prev) => !prev);
    setTgPublishResult(null);
    try {
      const st = await api.getTelegramStatus();
      setTgStatus(st);
      setTgSendMode(st.mode);
      if (!tgSendChannel && st.channel) setTgSendChannel(st.channel);
    } catch {
      // ignore
    }
    if (!tgScheduleDate) {
      const baseDate = date && /^\d{4}-\d{2}-\d{2}/.test(date)
        ? date.slice(0, 10)
        : new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      setTgScheduleDate(baseDate);
      const timeMatch = date?.match(/(\d{2}:\d{2})/);
      if (timeMatch) setTgScheduleTime(timeMatch[1]);
    }
  }, [date, tgScheduleDate, tgSendChannel]);

  const handlePublishToTelegram = useCallback(
    async (scheduled: boolean) => {
      if (!selectedItem || !body.trim() || tgSending) return;
      setTgSending(true);
      setTgPublishResult(null);
      try {
        if (dirty) {
          await api.updateItem(selectedItem.id, {
            title: title.trim() || "Без заголовка",
            topicId,
            role,
            status,
            date: date.trim() || null,
            relatedItemId: relatedItemId || null,
            notes: ideaNotes,
            body,
          });
          setDirty(false);
        }
        const scheduleAt = scheduled
          ? `${tgScheduleDate} ${tgScheduleTime || "10:00"}`
          : null;
        const res = await api.publishToTelegram({
          itemId: selectedItem.id,
          text: body,
          channel: tgSendChannel.trim() || undefined,
          mode: tgSendMode,
          scheduleAt,
        });
        setTgPublishResult({
          ok: res.ok,
          message: res.message,
          postUrl: res.postUrl,
        });
        setStatus(res.scheduled ? "scheduled" : "published");
        await onRefreshPlan();
      } catch (err) {
        setTgPublishResult({
          ok: false,
          message: err instanceof Error ? err.message : "Ошибка отправки в Telegram",
        });
      } finally {
        setTgSending(false);
      }
    },
    [
      body,
      date,
      dirty,
      ideaNotes,
      onRefreshPlan,
      relatedItemId,
      role,
      selectedItem,
      status,
      tgScheduleDate,
      tgScheduleTime,
      tgSendChannel,
      tgSendMode,
      tgSending,
      title,
      topicId,
    ],
  );
  const [copied, setCopied] = useState(false);
  const [showPreview, setShowPreview] = useState(false);

  // Linter state
  const [lintResult, setLintResult] = useState<LintResult | null>(null);
  const [lintLoading, setLintLoading] = useState(false);
  const [lintError, setLintError] = useState<string | null>(null);
  const [lintExpanded, setLintExpanded] = useState(false);

  // Inline refine, hooks, clarifications & versions
  const [customPrompt, setCustomPrompt] = useState("");
  const [clarifyAnswers, setClarifyAnswers] = useState<Record<string, string>>(
    {},
  );
  const [hookVariants, setHookVariants] = useState<HookVariant[]>([]);
  const [versions, setVersions] = useState<PostVersion[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [jobStarting, setJobStarting] = useState(false);
  const [repurposing, setRepurposing] = useState(false);
  const [showRepurposeMenu, setShowRepurposeMenu] = useState(false);
  const [jobError, setJobError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    item: ContentItem;
    x: number;
    y: number;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [chatTrigger, setChatTrigger] = useState<ExternalChatTrigger | null>(
    null,
  );

  const hydratedIdRef = useRef<string | null>(null);
  const lastAppliedJobRef = useRef<string | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const repurposeMenuRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => {
      setToast((curr) => (curr === text ? null : curr));
    }, 2400);
  }, []);

  const linkedReels = useMemo(() => {
    if (!selectedItem) return [];
    return reelItems.filter(
      (r) =>
        r.relatedItemId === selectedItem.id ||
        selectedItem.relatedItemId === r.id,
    );
  }, [reelItems, selectedItem]);

  // Auto-reset delete confirmation after 4 seconds
  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  // Reset delete confirmation & repurpose menu when selection changes
  useEffect(() => {
    setConfirmDeleteId(null);
    setShowRepurposeMenu(false);
  }, [selectedItem?.id]);

  // Close context menu on global click or Escape
  useEffect(() => {
    if (!contextMenu) return;
    const handleClose = () => setContextMenu(null);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("click", handleClose);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("click", handleClose);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [contextMenu]);

  // Close repurpose dropdown on outside click or Escape
  useEffect(() => {
    if (!showRepurposeMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        repurposeMenuRef.current &&
        !repurposeMenuRef.current.contains(e.target as Node)
      ) {
        setShowRepurposeMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowRepurposeMenu(false);
    };
    window.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showRepurposeMenu]);

  const clarifications = useMemo(() => extractClarifications(body), [body]);

  // Latest background job for this item (pipeline / refine / hooks)
  const itemJobs = useMemo(() => {
    if (!selectedItem) return [];
    return backgroundJobs.filter(
      (j) =>
        j.itemId === selectedItem.id &&
        (j.kind === "tg_pipeline" ||
          j.kind === "tg_refine" ||
          j.kind === "tg_hooks"),
    );
  }, [backgroundJobs, selectedItem]);

  const activeJob = useMemo(
    () => itemJobs.find((j) => j.status === "running") ?? null,
    [itemJobs],
  );
  const latestJob = itemJobs[0] ?? null;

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
      setRole(selectedItem.role ?? "for_you");
      setStatus(selectedItem.status);
      setDate(selectedItem.date ?? "");
      setRelatedItemId(selectedItem.relatedItemId ?? "");
      setIdeaNotes(selectedItem.notes ?? "");
      setBody(selectedItem.body ?? "");
      setDirty(false);
      setLintResult(null);
      setLintError(null);
      setLintExpanded(false);
      setJobError(null);
      setHookVariants([]);
      setClarifyAnswers({});
      setIdeaExpanded(
        !selectedItem.body?.trim() || selectedItem.status === "idea",
      );
      void loadVersions(selectedItem.id);
    }
  }, [selectedItem, topics, loadVersions]);

  // Auto-apply completed background job result (pipeline / refine / hooks)
  useEffect(() => {
    if (!latestJob || latestJob.status !== "success") return;
    if (lastAppliedJobRef.current === latestJob.id) return;
    lastAppliedJobRef.current = latestJob.id;

    if (latestJob.kind === "tg_hooks" && latestJob.hooks) {
      setHookVariants(latestJob.hooks);
      return;
    }

    if (latestJob.resultText) {
      setBody(latestJob.resultText);
      if (latestJob.lintResult) {
        setLintResult(latestJob.lintResult);
        setLintExpanded(!latestJob.lintResult.gatePassed);
      }
      if (latestJob.kind === "tg_pipeline") {
        setIdeaExpanded(false);
        if (status === "idea") setStatus("draft");
      }
      setClarifyAnswers({});
      setDirty(false);
      if (selectedItem) {
        void loadVersions(selectedItem.id);
      }
    }
  }, [latestJob, status, selectedItem, loadVersions]);

  const handleSave = useCallback(async () => {
    if (!selectedItem) return;
    setSaving(true);
    try {
      await api.updateItem(selectedItem.id, {
        title: title.trim() || selectedItem.title,
        topicId,
        role,
        status,
        date: date.trim() || null,
        relatedItemId: relatedItemId || null,
        notes: ideaNotes,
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
    role,
    status,
    date,
    relatedItemId,
    ideaNotes,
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

  const runLinter = useCallback(async (textToCheck: string) => {
    if (!textToCheck.trim()) {
      setLintResult(null);
      setLintError(null);
      return;
    }
    setLintLoading(true);
    setLintError(null);
    try {
      const res = await api.checkLinter(textToCheck);
      setLintResult(res);
      if (!res.gatePassed) {
        setLintExpanded(true);
      }
    } catch (err) {
      setLintError(
        err instanceof Error ? err.message : "Ошибка проверки стиля",
      );
    } finally {
      setLintLoading(false);
    }
  }, []);

  // Debounced live check
  useEffect(() => {
    if (!body.trim()) {
      setLintResult(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void runLinter(body);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [body, runLinter]);

  const handleRunPipeline = async () => {
    if (!selectedItem || activeJob || jobStarting) return;
    const combinedIdea =
      status === "idea" && ideaNotes.trim() && body.trim()
        ? `${body.trim()}\n\n${ideaNotes.trim()}`
        : ideaNotes.trim() || body.trim();
    if (!combinedIdea) {
      setJobError("Добавь набросок, чтобы собрать пост.");
      setIdeaExpanded(true);
      return;
    }

    setJobStarting(true);
    setJobError(null);
    try {
      if (combinedIdea !== ideaNotes.trim()) {
        setIdeaNotes(combinedIdea);
      }
      await api.runTgPipeline({
        itemId: selectedItem.id,
        ideaText: combinedIdea,
        title: title.trim() || selectedItem.title,
        role,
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
      | "livelier"
      | "stronger_hook"
      | "clean_slop"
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
              .map((q) => ({ question: q, answer: (clarifyAnswers[q] || "").trim() }))
              .filter((x) => x.answer.length > 0)
          : undefined;
      if (mode === "fill_clarifications" && (!qa || qa.length === 0)) {
        setJobError("Заполни хотя бы один ответ.");
        setJobStarting(false);
        return;
      }
      await api.runTgRefine({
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
      await api.runTgHooks({
        itemId: selectedItem.id,
        currentBody: body,
        ideaText: ideaNotes,
        role,
      });
      await onRefreshJobs?.();
    } catch (err) {
      setJobError(
        err instanceof Error ? err.message : "Не удалось подобрать начала",
      );
    } finally {
      setJobStarting(false);
    }
  };

  const handleApplyHook = async (hook: string) => {
    if (!selectedItem) return;
    if (body.trim()) {
      await api.savePostVersion(selectedItem.id, "До смены начала", body);
    }
    const updated = replaceOpeningParagraph(body, hook);
    setBody(updated);
    setDirty(true);
    setHookVariants([]);
    await api.savePostVersion(selectedItem.id, "Новое начало", updated);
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

  const wrapSelection = (before: string, after: string, fallback = "текст") => {
    const el = editorRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = body.slice(start, end) || fallback;
    const next = `${body.slice(0, start)}${before}${selected}${after}${body.slice(end)}`;
    setBody(next);
    setDirty(true);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(
        start + before.length,
        start + before.length + selected.length,
      );
    });
  };

  const handleCreateNewPost = async () => {
    try {
      const created = await api.createItem({
        title: "Новый пост",
        type: "tg",
        topicId: topics[0]?.id || "general",
        status: "idea",
        role: "for_you",
        notes: "",
        body: "",
      });
      await onRefreshPlan();
      hydratedIdRef.current = null;
      setListMode("active");
      onSelectItemId(created.id);
    } catch {
      // ignore
    }
  };

  const handleCopyPost = async () => {
    if (!body.trim()) return;
    try {
      await copyForTelegram(body);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleDeleteItem = async (item: ContentItem) => {
    if (deletingId) return;
    setDeletingId(item.id);
    setConfirmDeleteId(null);
    setContextMenu(null);
    setJobError(null);
    const wasSelected = selectedItem?.id === item.id;
    const nextVisible =
      filteredTgItems.find((i) => i.id !== item.id) ?? null;
    try {
      await api.deleteItem(item.id);
      await onRefreshPlan();
      if (wasSelected) {
        hydratedIdRef.current = null;
        onSelectItemId(nextVisible ? nextVisible.id : null);
      }
      showToast("Удалено");
    } catch (err) {
      setJobError(
        err instanceof Error ? err.message : "Не удалось удалить пост",
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleArchiveFromMenu = async (item: ContentItem) => {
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
        err instanceof Error ? err.message : "Не удалось перенести в архив",
      );
    }
  };

  const handleRepurposeToReel = async (
    goal: ReelGoal,
    targetItem?: ContentItem,
  ) => {
    const source = targetItem ?? selectedItem;
    if (!source || repurposing) return;
    const isCurrent = selectedItem?.id === source.id;
    if (isCurrent && !body.trim() && !ideaNotes.trim()) return;
    setShowRepurposeMenu(false);
    setContextMenu(null);
    setRepurposing(true);
    setJobError(null);
    try {
      if (isCurrent && dirty) {
        await handleSave();
      }
      const res = await api.repurposeItem(source.id, "reel", goal);
      await onRefreshPlan();
      await onRefreshJobs?.();
      onOpenReelItem?.(res.item.id);
    } catch (err) {
      setJobError(
        err instanceof Error ? err.message : "Не удалось создать рилс",
      );
    } finally {
      setRepurposing(false);
    }
  };

  const handleRepurposeToThreads = async (
    format: "single" | "chain",
    itemOverride?: ContentItem,
  ) => {
    const source = itemOverride ?? selectedItem;
    if (!source || repurposing) return;
    const isCurrent = selectedItem?.id === source.id;
    if (isCurrent && !body.trim() && !ideaNotes.trim()) return;
    setShowRepurposeMenu(false);
    setContextMenu(null);
    setRepurposing(true);
    setJobError(null);
    try {
      if (isCurrent && dirty) {
        await handleSave();
      }
      const res = await api.repurposeItem(
        source.id,
        "threads",
        undefined,
        role === "diary" ? "trust" : "reach",
        format,
      );
      await onRefreshPlan();
      await onRefreshJobs?.();
      onOpenThreadsItem?.(res.item.id);
    } catch (err) {
      setJobError(
        err instanceof Error ? err.message : "Не удалось переупаковать в Threads",
      );
    } finally {
      setRepurposing(false);
    }
  };

  const handleMarkFinal = async (targetStatus: "scheduled" | "published") => {
    if (!selectedItem) return;
    setStatus(targetStatus);
    setSaving(true);
    try {
      await api.updateItem(selectedItem.id, {
        title: title.trim() || selectedItem.title,
        topicId,
        role,
        status: targetStatus,
        date: date.trim() || null,
        relatedItemId: relatedItemId || null,
        notes: ideaNotes,
        body,
      });
      setDirty(false);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1600);
      await onRefreshPlan();
    } finally {
      setSaving(false);
    }
  };

  const itemContext = useMemo(
    () =>
      selectedItem
        ? {
            id: selectedItem.id,
            title,
            topicId,
            role,
            status,
            date,
            body,
            notes: ideaNotes,
          }
        : undefined,
    [selectedItem, title, topicId, role, status, date, body, ideaNotes],
  );

  const runningItemIds = useMemo(
    () =>
      new Set(
        backgroundJobs
          .filter((j) => j.status === "running" && j.itemId)
          .map((j) => j.itemId as string),
      ),
    [backgroundJobs],
  );

  const stageStep =
    status === "published" || status === "scheduled"
      ? 3
      : body.trim().length > 0 && status !== "idea"
        ? 2
        : 1;

  const verdictBadge = () => {
    if (!lintResult) return null;
    if (lintResult.verdict === "clean") {
      return (
        <span
          data-testid="lint-verdict-clean"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
        >
          <CheckCircle2 className="h-3 w-3" />
          Чисто
        </span>
      );
    }
    if (lintResult.verdict === "review") {
      return (
        <span
          data-testid="lint-verdict-review"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30"
        >
          <AlertTriangle className="h-3 w-3" />
          Замечания ({lintResult.warnings})
        </span>
      );
    }
    return (
      <span
        data-testid="lint-verdict-rewrite"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30"
      >
        <AlertCircle className="h-3 w-3" />
        Правки ({lintResult.errors})
      </span>
    );
  };

  return (
    <div
      data-testid="tg-studio-page"
      className="h-full flex overflow-hidden bg-[#0a101f]"
    >
      {/* Left rail: Post list */}
      <aside className="w-60 shrink-0 border-r border-white/[0.07] bg-[#0d1526] flex flex-col">
        <div className="p-3 border-b border-white/[0.07] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Telegram
            </h2>
            <button
              type="button"
              data-testid="tg-new-post-btn"
              onClick={() => void handleCreateNewPost()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Новый
            </button>
          </div>

          <div
            data-testid="tg-list-filter"
            className="grid grid-cols-2 rounded-lg bg-[#0a101f] border border-white/[0.07] p-0.5 text-[11px]"
          >
            <button
              type="button"
              data-testid="tg-filter-active"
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
              data-testid="tg-filter-published"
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
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredTgItems.length === 0 ? (
            <div className="text-center py-8 px-3 text-xs text-slate-500">
              Пусто
            </div>
          ) : (
            filteredTgItems.map((item) => {
              const active = selectedItem?.id === item.id;
              const isItemRunning = runningItemIds.has(item.id);
              const isConfirming = confirmDeleteId === item.id;
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`tg-item-${item.id}`}
                  onClick={() => {
                    hydratedIdRef.current = null;
                    onSelectItemId(item.id);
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
                      x: Math.min(e.clientX, window.innerWidth - 208),
                      y: Math.min(e.clientY, window.innerHeight - 180),
                    });
                  }}
                  className={`group w-full text-left px-2.5 py-2.5 rounded-xl border transition-all cursor-pointer space-y-1.5 ${
                    active
                      ? "bg-[#16233d] border-white/[0.12]"
                      : "bg-transparent border-transparent hover:bg-white/[0.03]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="text-xs font-medium text-slate-100 line-clamp-2 leading-snug min-w-0">
                      {item.title}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {isItemRunning && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400 mt-0.5" />
                      )}
                      <button
                        type="button"
                        data-testid={`tg-item-delete-${item.id}`}
                        disabled={deletingId === item.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isConfirming) {
                            void handleDeleteItem(item);
                          } else {
                            setConfirmDeleteId(item.id);
                          }
                        }}
                        title={
                          isConfirming
                            ? "Нажми ещё раз для удаления"
                            : "Удалить"
                        }
                        className={`inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[10px] transition-all cursor-pointer ${
                          isConfirming
                            ? "opacity-100 bg-rose-500/20 text-rose-300 border border-rose-500/45 font-semibold"
                            : "opacity-0 group-hover:opacity-100 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10"
                        }`}
                      >
                        <Trash2 className="h-3 w-3" />
                        {isConfirming && <span>Удалить?</span>}
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <StatusBadge status={item.status} />
                    <RoleBadge role={item.role} />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Center: Clean Distraction-Free Writing Studio */}
      <main className="flex-1 min-w-0 flex flex-col overflow-y-auto">
        {!selectedItem ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center space-y-3 p-6">
            <p className="text-sm text-slate-400">Нет активных постов</p>
            <button
              type="button"
              onClick={() => void handleCreateNewPost()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Новый пост
            </button>
          </div>
        ) : (
          <div className="max-w-3xl w-full mx-auto px-6 py-5 space-y-4 pb-12">
            {/* Top Bar: Progress + Utility Icons */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium">
                {[
                  { n: 1, label: "Набросок" },
                  { n: 2, label: "Черновик" },
                  { n: 3, label: "Готово" },
                ].map((s, idx) => (
                  <span key={s.n} className="inline-flex items-center gap-1.5">
                    <span
                      className={`px-2 py-0.5 rounded-full ${
                        stageStep === s.n
                          ? "bg-blue-500/20 text-blue-300 border border-blue-500/35"
                          : stageStep > s.n
                            ? "text-emerald-400/90"
                            : "text-slate-500"
                      }`}
                    >
                      {s.label}
                    </span>
                    {idx < 2 && <span className="text-slate-600">→</span>}
                  </span>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <div ref={repurposeMenuRef} className="relative">
                  <button
                    type="button"
                    data-testid="tg-repurpose-reel-btn"
                    disabled={
                      repurposing || (!body.trim() && !ideaNotes.trim())
                    }
                    onClick={() => setShowRepurposeMenu((v) => !v)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40 cursor-pointer ${
                      showRepurposeMenu
                        ? "bg-amber-500/15 border-amber-400/40 text-amber-300"
                        : "border-white/[0.08] bg-white/[0.04] hover:bg-amber-500/15 hover:border-amber-400/35 text-slate-300 hover:text-amber-300"
                    }`}
                  >
                    {repurposing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Clapperboard className="h-3.5 w-3.5" />
                    )}
                    → Рилс
                    <ChevronDown className="h-3 w-3 opacity-70" />
                  </button>

                  {showRepurposeMenu && (
                    <div className="absolute right-0 mt-1.5 w-60 rounded-xl bg-[#131e33] border border-white/[0.12] shadow-2xl p-1.5 z-40 space-y-0.5">
                      <button
                        type="button"
                        data-testid="tg-repurpose-reach"
                        onClick={() => void handleRepurposeToReel("reach")}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-white/[0.06] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                          <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" />
                          Охват (60%)
                        </div>
                        <div className="text-[11px] text-slate-400 pl-4 mt-0.5">
                          Жиза, история, подписки
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid="tg-repurpose-trust"
                        onClick={() => void handleRepurposeToReel("trust")}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-white/[0.06] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                          <span className="h-2 w-2 rounded-full bg-violet-400 shrink-0" />
                          Доверие (30%)
                        </div>
                        <div className="text-[11px] text-slate-400 pl-4 mt-0.5">
                          Дилемма, кухня, комменты
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid="tg-repurpose-convert"
                        onClick={() => void handleRepurposeToReel("convert")}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-white/[0.06] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                          <span className="h-2 w-2 rounded-full bg-amber-400 shrink-0" />
                          Продукт (10%)
                        </div>
                        <div className="text-[11px] text-slate-400 pl-4 mt-0.5">
                          Показ сервиса, мост в ТГ
                        </div>
                      </button>

                      <div className="my-1 border-t border-white/[0.08]" />

                      <button
                        type="button"
                        data-testid="tg-repurpose-threads-single"
                        onClick={() => void handleRepurposeToThreads("single")}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-white/[0.06] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                          <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" />
                          В Threads · пост
                        </div>
                        <div className="text-[11px] text-slate-400 pl-4 mt-0.5">
                          Нативная выжимка ≤500 симв.
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid="tg-repurpose-threads-chain"
                        onClick={() => void handleRepurposeToThreads("chain")}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-white/[0.06] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                          <span className="h-2 w-2 rounded-full bg-teal-400 shrink-0" />
                          В Threads · цепочка
                        </div>
                        <div className="text-[11px] text-slate-400 pl-4 mt-0.5">
                          Тред из 3–5 коротких постов
                        </div>
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="tg-history-toggle"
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
                  data-testid="tg-preview-toggle"
                  onClick={() => setShowPreview((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                    showPreview
                      ? "bg-[#1a2944] border-white/[0.15] text-white"
                      : "bg-transparent border-white/[0.08] text-slate-400 hover:text-white"
                  }`}
                >
                  {showPreview ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                  Превью
                </button>

                <button
                  type="button"
                  data-testid="tg-toggle-ai-btn"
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

                <button
                  type="button"
                  data-testid="tg-delete-btn"
                  disabled={deletingId === selectedItem.id}
                  onClick={() => {
                    if (confirmDeleteId === selectedItem.id) {
                      void handleDeleteItem(selectedItem);
                    } else {
                      setConfirmDeleteId(selectedItem.id);
                    }
                  }}
                  title={
                    confirmDeleteId === selectedItem.id
                      ? "Нажми ещё раз для удаления"
                      : "Удалить пост"
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                    confirmDeleteId === selectedItem.id
                      ? "bg-rose-500/20 border-rose-500/50 text-rose-300 font-semibold"
                      : "bg-transparent border-white/[0.08] text-slate-400 hover:text-rose-400 hover:border-rose-500/35"
                  }`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {confirmDeleteId === selectedItem.id && (
                    <span>Удалить?</span>
                  )}
                </button>
              </div>
            </div>

            {/* Title + Subtle Quiet Metadata */}
            <div className="space-y-2.5">
              <input
                data-testid="tg-title-input"
                type="text"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setDirty(true);
                }}
                placeholder="Заголовок поста..."
                className="w-full bg-transparent text-xl font-bold tracking-tight text-white outline-none placeholder:text-slate-600"
              />

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <select
                  value={topicId}
                  onChange={(e) => {
                    setTopicId(e.target.value);
                    setDirty(true);
                  }}
                  className="rounded-lg bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.08] px-2.5 py-1 text-xs text-slate-200 outline-none cursor-pointer"
                >
                  {topics.map((t) => (
                    <option key={t.id} value={t.id} className="bg-[#0f172a]">
                      {t.emoji} {t.title}
                    </option>
                  ))}
                </select>

                <select
                  data-testid="tg-role-select"
                  value={role}
                  onChange={(e) => {
                    setRole(e.target.value as TgPostRole);
                    setDirty(true);
                  }}
                  className="rounded-lg bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.08] px-2.5 py-1 text-xs text-slate-200 outline-none cursor-pointer"
                >
                  <option value="for_you" className="bg-[#0f172a]">
                    {TG_ROLE_LABELS.for_you}
                  </option>
                  <option value="diary" className="bg-[#0f172a]">
                    {TG_ROLE_LABELS.diary}
                  </option>
                </select>

                <select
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

                <input
                  data-testid="tg-date-input"
                  type="text"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="Дата отложки"
                  className="rounded-lg bg-white/[0.04] border border-white/[0.08] px-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 outline-none tabular-nums w-36 focus:border-blue-500/50"
                />

                <button
                  type="button"
                  data-testid="tg-next-slot-btn"
                  onClick={() => {
                    setDate(computeNextFreeSlot(items));
                    setDirty(true);
                  }}
                  title="Следующий свободный слот (Пн/Ср/Пт 10:00)"
                  className="inline-flex items-center gap-1 rounded-lg bg-white/[0.04] hover:bg-blue-600/25 border border-white/[0.08] hover:border-blue-500/40 px-2 py-1 text-xs font-medium text-slate-300 hover:text-blue-200 transition-colors cursor-pointer"
                >
                  <CalendarClock className="h-3.5 w-3.5 text-amber-400" />
                  Слот 10:00
                </button>

                {reelItems.length > 0 && (
                  <select
                    value={relatedItemId}
                    onChange={(e) => {
                      setRelatedItemId(e.target.value);
                      setDirty(true);
                    }}
                    className="rounded-lg bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.08] px-2.5 py-1 text-xs text-slate-300 outline-none max-w-[170px] cursor-pointer"
                  >
                    <option value="" className="bg-[#0f172a]">
                      Без связки
                    </option>
                    {reelItems.map((r) => (
                      <option key={r.id} value={r.id} className="bg-[#0f172a]">
                        Рилс: {r.title}
                      </option>
                    ))}
                  </select>
                )}

                {linkedReels.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    data-testid={`tg-linked-reel-${r.id}`}
                    onClick={() => onOpenReelItem?.(r.id)}
                    title={`Открыть рилс: ${r.title}`}
                    className="inline-flex items-center gap-1 rounded-lg bg-fuchsia-500/15 hover:bg-fuchsia-500/25 border border-fuchsia-500/30 px-2 py-1 text-xs font-medium text-fuchsia-200 hover:text-white transition-colors cursor-pointer max-w-[190px]"
                  >
                    <Clapperboard className="h-3 w-3 shrink-0 text-fuchsia-300" />
                    <span className="truncate">{r.title}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Collapsible Набросок + Primary Pipeline CTA */}
            <section
              data-testid="tg-step1-idea"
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
                    data-testid="tg-pipeline-run-btn"
                    disabled={
                      jobStarting || (!ideaNotes.trim() && !body.trim())
                    }
                    onClick={() => void handleRunPipeline()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 disabled:opacity-40 cursor-pointer shrink-0"
                  >
                    {jobStarting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wand2 className="h-3.5 w-3.5" />
                    )}
                    Собрать пост
                  </button>
                )}
              </div>

              {ideaExpanded && (
                <div className="px-4 pb-3.5 pt-0.5">
                  <textarea
                    data-testid="tg-idea-notes"
                    rows={4}
                    value={ideaNotes}
                    onChange={(e) => {
                      setIdeaNotes(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="Факты, цифры, тезисы или голосовая заметка..."
                    className="w-full rounded-xl bg-[#0a101f] border border-white/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-slate-200 placeholder:text-slate-500 outline-none focus:border-amber-400/50 resize-y"
                  />
                </div>
              )}

              {activeJob && (
                <div
                  data-testid="tg-pipeline-progress"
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
                      style={{ width: `${Math.max(15, activeJob.progress)}%` }}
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
                data-testid="tg-clarifications-card"
                className="rounded-2xl bg-amber-500/[0.06] border border-amber-400/25 p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-amber-300">
                    Уточнить факты ({clarifications.length})
                  </span>
                  <button
                    type="button"
                    data-testid="tg-fill-clarifications-btn"
                    disabled={Boolean(activeJob) || jobStarting}
                    onClick={() => void handleRefine("fill_clarifications")}
                    className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-slate-950 disabled:opacity-45 cursor-pointer"
                  >
                    Вшить ответы
                  </button>
                </div>
                <div className="space-y-2">
                  {clarifications.map((q) => (
                    <div key={q} className="flex flex-col sm:flex-row sm:items-center gap-1.5">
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

            {/* Hook Lab: 3 opening variants */}
            {hookVariants.length > 0 && (
              <section
                data-testid="tg-hooks-card"
                className="rounded-2xl bg-[#0f182b] border border-blue-500/25 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-blue-300">
                    Варианты начала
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
                          <p className="text-[11px] text-slate-500">{h.why}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleApplyHook(h.hook)}
                        className="w-full py-1.5 rounded-lg text-xs font-medium bg-[#182742] hover:bg-blue-600 text-slate-200 hover:text-white transition-colors cursor-pointer"
                      >
                        Подставить
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Main Distraction-Free Writing Canvas */}
            <section className="rounded-2xl bg-[#0f182b] border border-white/[0.08] overflow-hidden">
              {/* Inline formatting + AI polish strip */}
              <div className="px-3.5 py-2 border-b border-white/[0.06] flex items-center justify-between gap-2 flex-wrap bg-[#0d1526]">
                {/* Formatting buttons */}
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    title="Жирный"
                    onClick={() => wrapSelection("**", "**")}
                    className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  >
                    <Bold className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Курсив"
                    onClick={() => wrapSelection("*", "*")}
                    className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  >
                    <Italic className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Код"
                    onClick={() => wrapSelection("`", "`")}
                    className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  >
                    <Code className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Ссылка"
                    onClick={() => wrapSelection("[", "](https://)", "текст")}
                    className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  >
                    <LinkIcon className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Inline AI Polish Chips */}
                <div className="flex items-center gap-1 flex-wrap">
                  <button
                    type="button"
                    data-testid="tg-hooks-btn"
                    disabled={Boolean(activeJob) || jobStarting || (!body.trim() && !ideaNotes.trim())}
                    onClick={() => void handleGenerateHooks()}
                    className="px-2 py-1 rounded-md text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
                  >
                    3 начала
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(activeJob) || jobStarting || !body.trim()}
                    onClick={() => void handleRefine("shorter")}
                    className="px-2 py-1 rounded-md text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
                  >
                    Короче
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(activeJob) || jobStarting || !body.trim()}
                    onClick={() => void handleRefine("livelier")}
                    className="px-2 py-1 rounded-md text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
                  >
                    Живее
                  </button>
                  <button
                    type="button"
                    data-testid="tg-humanize-btn"
                    disabled={Boolean(activeJob) || jobStarting || !body.trim()}
                    onClick={() => void handleRefine("clean_slop")}
                    className="px-2 py-1 rounded-md text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] disabled:opacity-40 cursor-pointer"
                  >
                    Чистка
                  </button>
                </div>
              </div>

              {/* Clean Textarea */}
              <textarea
                ref={editorRef}
                data-testid="tg-body-editor"
                rows={13}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setDirty(true);
                }}
                placeholder="Текст поста..."
                className="w-full bg-transparent px-5 py-4 text-[14.5px] leading-7 text-slate-100 placeholder:text-slate-600 outline-none resize-y"
              />

              {/* Quick inline 1-line AI tweak bar */}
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
                  placeholder="Быстрая правка поста (например: убери последний абзац, сделай жёстче) — Enter"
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

              {/* Bottom Action Footer */}
              <div className="px-4 py-2.5 border-t border-white/[0.07] bg-[#0d1526] flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-3 text-[11.5px] text-slate-400 tabular-nums">
                  <span>{countWords(body)} слов</span>
                  <span>{body.length} симв.</span>
                  {saving ? (
                    <span className="text-blue-400">Сохранение...</span>
                  ) : savedNotice ? (
                    <span className="text-emerald-400">Сохранено</span>
                  ) : dirty ? (
                    <span className="text-amber-300">Изменено</span>
                  ) : null}
                </div>

                <div className="relative flex items-center gap-1.5">
                  {tgPublishOpen && (
                    <div
                      data-testid="tg-publish-popover"
                      className="absolute bottom-11 right-0 z-40 w-80 rounded-xl border border-[#2a3f66] bg-[#0f172a] p-3.5 shadow-2xl space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-white">Отправка в Telegram</span>
                        <button
                          type="button"
                          onClick={() => setTgPublishOpen(false)}
                          className="text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#131e33] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setTgSendMode("bot")}
                          className={`py-1 rounded-md font-medium cursor-pointer ${
                            tgSendMode === "bot"
                              ? "bg-sky-600 text-white"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          Bot API
                        </button>
                        <button
                          type="button"
                          onClick={() => setTgSendMode("mtproto")}
                          className={`py-1 rounded-md font-medium cursor-pointer ${
                            tgSendMode === "mtproto"
                              ? "bg-sky-600 text-white"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          MTProto (отложка)
                        </button>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] text-slate-400">Канал</label>
                        <input
                          type="text"
                          value={tgSendChannel}
                          onChange={(e) => setTgSendChannel(e.target.value)}
                          placeholder={tgStatus?.channel || "@test_channel"}
                          className="w-full rounded-lg border border-[#263656] bg-[#131e33] px-2.5 py-1.5 font-mono text-xs text-white placeholder:text-slate-500 outline-none focus:border-sky-400"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] text-slate-400">
                          Дата и время отложки ({tgSendMode === "mtproto" ? "серверная в TG" : "локальный таймер Cutdeck"})
                        </label>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="date"
                            value={tgScheduleDate}
                            onChange={(e) => setTgScheduleDate(e.target.value)}
                            className="flex-1 rounded-lg border border-[#263656] bg-[#131e33] px-2 py-1 text-xs text-white outline-none"
                          />
                          <input
                            type="time"
                            value={tgScheduleTime}
                            onChange={(e) => setTgScheduleTime(e.target.value)}
                            className="w-24 rounded-lg border border-[#263656] bg-[#131e33] px-2 py-1 text-xs text-white outline-none"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          data-testid="tg-publish-now-btn"
                          disabled={tgSending || !body.trim()}
                          onClick={() => void handlePublishToTelegram(false)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-45 text-xs font-semibold text-white cursor-pointer"
                        >
                          {tgSending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                          Сейчас
                        </button>
                        <button
                          type="button"
                          data-testid="tg-publish-schedule-btn"
                          disabled={tgSending || !body.trim() || !tgScheduleDate}
                          onClick={() => void handlePublishToTelegram(true)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-xs font-semibold text-slate-950 cursor-pointer"
                        >
                          <CalendarClock className="h-3.5 w-3.5" />
                          Отложить
                        </button>
                      </div>

                      {tgPublishResult && (
                        <div
                          className={`rounded-lg border px-2.5 py-2 text-[11px] leading-snug ${
                            tgPublishResult.ok
                              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                              : "border-rose-500/35 bg-rose-500/10 text-rose-200"
                          }`}
                        >
                          <div>{tgPublishResult.message}</div>
                          {tgPublishResult.postUrl && (
                            <a
                              href={tgPublishResult.postUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="mt-1 inline-block text-sky-300 underline"
                            >
                              Открыть пост в Telegram
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    data-testid="tg-save-btn"
                    disabled={saving}
                    onClick={() => void handleSave()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] disabled:opacity-45 cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Сохранить
                  </button>

                  <button
                    type="button"
                    data-testid="tg-publish-toggle-btn"
                    disabled={!body.trim()}
                    onClick={() => void openTgPublishPanel()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-sky-600/90 hover:bg-sky-500 text-white disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                    В Telegram
                  </button>

                  <button
                    type="button"
                    data-testid="tg-copy-btn"
                    disabled={!body.trim()}
                    onClick={() => void handleCopyPost()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-40 cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        Скопировано
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Скопировать
                      </>
                    )}
                  </button>

                  {status !== "published" && (
                    <button
                      type="button"
                      data-testid="tg-finalize-btn"
                      disabled={saving || !body.trim()}
                      onClick={() =>
                        void handleMarkFinal(
                          date.trim() ? "scheduled" : "published",
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40 cursor-pointer"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {date.trim() ? "В отложку" : "Готово"}
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Telegram Preview (on demand) */}
            {showPreview && (
              <TelegramPreviewBubble
                text={body}
                date={date}
                channelLabel={tgStatus?.channel || undefined}
              />
            )}

            {/* Quiet Style Check Bar */}
            <section
              data-testid="tg-linter-panel"
              className="rounded-2xl bg-[#0f182b] border border-white/[0.08] px-4 py-2.5 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setLintExpanded((v) => !v)}
                  className="flex items-center gap-2 text-left cursor-pointer"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-blue-400" />
                  <span className="text-xs font-medium text-slate-200">
                    Проверка стиля
                  </span>
                  {lintLoading ? (
                    <Loader2 className="h-3 w-3 animate-spin text-slate-400" />
                  ) : (
                    verdictBadge()
                  )}
                </button>

                <button
                  type="button"
                  data-testid="tg-lint-btn"
                  disabled={lintLoading || !body.trim()}
                  onClick={() => void runLinter(body)}
                  className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] disabled:opacity-40 cursor-pointer"
                >
                  Проверить
                </button>
              </div>

              {lintError && (
                <div className="rounded-lg bg-rose-500/15 border border-rose-500/35 px-3 py-2 text-xs text-rose-200">
                  {lintError}
                </div>
              )}

              {(lintExpanded || (lintResult && !lintResult.gatePassed)) &&
                lintResult &&
                lintResult.findings.length > 0 && (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1 pt-1 border-t border-white/[0.06]">
                    {lintResult.findings.map((f, idx) => (
                      <div
                        key={idx}
                        data-testid="lint-finding-item"
                        className={`rounded-lg px-3 py-2 text-xs border ${
                          f.kind === "ERROR"
                            ? "bg-rose-500/10 border-rose-500/25 text-rose-100"
                            : "bg-amber-500/10 border-amber-500/25 text-amber-100"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 font-medium">
                          <span>{f.rule}</span>
                          {f.line !== null && (
                            <span className="text-[10.5px] opacity-70 tabular-nums">
                              стр. {f.line}
                            </span>
                          )}
                        </div>
                        {f.context && (
                          <div className="mt-1 font-mono text-[11px] opacity-85 bg-black/30 rounded px-2 py-1">
                            {f.context}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
            </section>
          </div>
        )}
      </main>

      {/* Right Slide-over: Version History */}
      {showHistory && selectedItem && (
        <aside
          data-testid="tg-history-panel"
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
                      {countWords(v.body)} слов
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
            scope="tg"
            itemId={selectedItem?.id}
            itemContext={itemContext}
            title="Чат"
            subtitle="Работает в фоне"
            quickActions={TG_QUICK_ACTIONS}
            applyLabel="Вставить в пост"
            onApplyText={(text) => {
              if (selectedItem && body.trim()) {
                void api.savePostVersion(selectedItem.id, "До вставки из чата", body);
              }
              setBody(text);
              setDirty(true);
            }}
            externalTrigger={chatTrigger}
            providerStatus={providerStatus}
          />
        </div>
      )}

      {/* Left-rail Context Menu */}
      {contextMenu && (
        <div
          data-testid="tg-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 rounded-xl bg-[#131e33] border border-white/[0.12] shadow-2xl p-1.5 space-y-0.5"
        >
          <button
            type="button"
            onClick={() => {
              hydratedIdRef.current = null;
              onSelectItemId(contextMenu.item.id);
              setContextMenu(null);
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-slate-200 hover:bg-white/[0.07] cursor-pointer text-left"
          >
            <FileText className="h-3.5 w-3.5 text-slate-400" />
            Открыть
          </button>

          <button
            type="button"
            disabled={repurposing}
            onClick={() =>
              void handleRepurposeToReel("reach", contextMenu.item)
            }
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-slate-200 hover:bg-white/[0.07] disabled:opacity-45 cursor-pointer text-left"
          >
            <Clapperboard className="h-3.5 w-3.5 text-emerald-400" />
            → Рилс (Охват)
          </button>

          {contextMenu.item.status !== "published" && (
            <button
              type="button"
              onClick={() => void handleArchiveFromMenu(contextMenu.item)}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-slate-200 hover:bg-white/[0.07] cursor-pointer text-left"
            >
              <Archive className="h-3.5 w-3.5 text-slate-400" />
              В архив
            </button>
          )}

          <div className="my-1 border-t border-white/[0.07]" />

          <button
            type="button"
            onClick={() => void handleDeleteItem(contextMenu.item)}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-400 hover:bg-rose-500/15 cursor-pointer text-left"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Удалить
          </button>
        </div>
      )}

      {/* Crisp Toast */}
      {toast && (
        <div
          data-testid="tg-toast"
          className="fixed bottom-5 right-5 z-50 px-3.5 py-2 rounded-xl bg-[#131e33] border border-emerald-500/35 text-xs font-medium text-emerald-200 shadow-2xl"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
