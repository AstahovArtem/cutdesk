import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ContentItem,
  InboxEntry,
  ParsedIdea,
  ReelGoal,
  Topic,
} from "@studio/shared";
import { REEL_GOAL_SHORT } from "@studio/shared";
import {
  Archive,
  CalendarPlus,
  Check,
  Loader2,
  Mic,
  Plus,
  Sparkles,
  Square,
  Trash2,
  Wand2,
} from "lucide-react";
import { api } from "../api/client";
import { FormatBadge, RoleBadge, ThreadsGoalBadge, TypeBadge } from "../components/StatusBadge";

interface InboxPageProps {
  projectId: string;
  topics: Topic[];
  items?: ContentItem[];
  onPlanChanged: () => Promise<void>;
  onOpenItem: (item: ContentItem) => void;
  onInboxCountChange?: (count: number) => void;
}

const REEL_GOAL_PILL_STYLES: Record<ReelGoal, string> = {
  reach: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  trust: "bg-violet-500/15 text-violet-300 border-violet-500/30",
  convert: "bg-amber-500/15 text-amber-300 border-amber-500/30",
};

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function InboxPage({
  projectId,
  topics,
  items = [],
  onPlanChanged,
  onOpenItem,
  onInboxCountChange,
}: InboxPageProps) {
  const [entries, setEntries] = useState<InboxEntry[]>([]);
  const [promotedMap, setPromotedMap] = useState<Record<string, ContentItem>>(
    {},
  );
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<
    "all" | "new" | "processed" | "archived"
  >("all");

  // Composer state
  const [rawText, setRawText] = useState("");
  const [entrySource, setEntrySource] = useState<"text" | "voice">("text");
  const [audioPath, setAudioPath] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [promotingKey, setPromotingKey] = useState<string | null>(null);
  const [promotingAllId, setPromotingAllId] = useState<string | null>(null);

  // Voice recording state
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  // Weekly plan state
  const [weeklyFocus, setWeeklyFocus] = useState("");
  const [weeklyLoading, setWeeklyLoading] = useState(false);
  const [weeklyIdeas, setWeeklyIdeas] = useState<ParsedIdea[]>([]);
  const [weeklyAddedMap, setWeeklyAddedMap] = useState<
    Record<number, ContentItem>
  >({});
  const [weeklyError, setWeeklyError] = useState<string | null>(null);

  // Feedback banner
  const [banner, setBanner] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  const showBanner = (kind: "ok" | "err", text: string) => {
    setBanner({ kind, text });
    setTimeout(() => {
      setBanner((curr) => (curr?.text === text ? null : curr));
    }, 4000);
  };

  const loadInbox = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.getInbox(projectId);
      setEntries(list);
      onInboxCountChange?.(list.filter((e) => e.status === "new").length);
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error ? err.message : "Не удалось загрузить инбокс",
      );
    } finally {
      setLoading(false);
    }
  }, [onInboxCountChange, projectId]);

  useEffect(() => {
    void loadInbox();
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
    };
  }, [loadInbox]);

  const startRecording = async () => {
    setVoiceError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setVoiceError("Запись с микрофона не поддерживается в этом окружении.");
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
        if (blob.size === 0) return;

        setTranscribing(true);
        try {
          const ext = blob.type.includes("mp4") ? "m4a" : "webm";
          const result = await api.transcribeVoice(blob, `voice.${ext}`);
          if (result.text.trim()) {
            setRawText((prev) =>
              prev.trim()
                ? `${prev.trim()}\n\n${result.text.trim()}`
                : result.text.trim(),
            );
            setEntrySource("voice");
            setAudioPath(result.audioPath);
            showBanner("ok", "Голосовая заметка расшифрована");
          } else {
            setVoiceError("Не удалось распознать речь. Попробуй сказать громче.");
          }
        } catch (err) {
          setVoiceError(
            err instanceof Error
              ? err.message
              : "Ошибка расшифровки голосового сообщения",
          );
        } finally {
          setTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setRecSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecSeconds((s) => s + 1);
      }, 1000);
    } catch (err) {
      const name = (err as DOMException)?.name;
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setVoiceError(
          "Нет доступа к микрофону. Разреши доступ в настройках macOS / браузера.",
        );
      } else {
        setVoiceError(
          err instanceof Error
            ? err.message
            : "Не удалось запустить запись с микрофона.",
        );
      }
    }
  };

  const stopRecording = () => {
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      mediaRecorderRef.current.stop();
    }
  };

  const handleSaveThought = async (analyzeAfter = false) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const created = await api.createInboxEntry({
        projectId,
        rawText: trimmed,
        source: entrySource,
        audioPath,
      });
      setRawText("");
      setEntrySource("text");
      setAudioPath(undefined);

      setEntries((prev) => {
        const next = [created, ...prev];
        onInboxCountChange?.(next.filter((e) => e.status === "new").length);
        return next;
      });
      showBanner("ok", "Мысль сохранена в инбокс");

      if (analyzeAfter) {
        await handleAnalyzeEntry(created.id);
      }
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error ? err.message : "Не удалось сохранить мысль",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAnalyzeEntry = async (id: string) => {
    setAnalyzingId(id);
    try {
      const updated = await api.analyzeInboxEntry(id);
      setEntries((prev) => {
        const next = prev.map((e) => (e.id === id ? updated : e));
        onInboxCountChange?.(next.filter((e) => e.status === "new").length);
        return next;
      });
      showBanner(
        "ok",
        `ИИ разобрал мысль: найдено идей — ${updated.ideas.length}`,
      );
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error ? err.message : "Ошибка разбора через ИИ",
      );
    } finally {
      setAnalyzingId(null);
    }
  };

  const handlePromoteIdea = async (entryId: string, ideaIndex: number) => {
    const key = `${entryId}:${ideaIndex}`;
    setPromotingKey(key);
    try {
      const { entry, item } = await api.promoteInboxIdea(entryId, ideaIndex);
      setEntries((prev) => prev.map((e) => (e.id === entry.id ? entry : e)));
      setPromotedMap((prev) => ({ ...prev, [item.id]: item }));
      await onPlanChanged();
      showBanner("ok", `Добавлено в план: «${item.title}»`);
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error ? err.message : "Не удалось перенести в план",
      );
    } finally {
      setPromotingKey(null);
    }
  };

  const handlePromoteAllIdeas = async (entryId: string) => {
    setPromotingAllId(entryId);
    try {
      const res = await api.promoteAllInboxIdeas(entryId);
      setEntries((prev) =>
        prev.map((e) => (e.id === res.entry.id ? res.entry : e)),
      );
      setPromotedMap((prev) => {
        const next = { ...prev };
        for (const item of res.items) {
          next[item.id] = item;
        }
        return next;
      });
      await loadInbox();
      await onPlanChanged();
      showBanner("ok", `Ветка добавлена (${res.items.length})`);
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error ? err.message : "Не удалось добавить ветку",
      );
    } finally {
      setPromotingAllId(null);
    }
  };

  const handleOpenPromotedIdea = async (itemId: string) => {
    const found = promotedMap[itemId] ?? items.find((i) => i.id === itemId);
    if (found) {
      onOpenItem(found);
      return;
    }
    try {
      const fetched = await api.getItem(itemId);
      setPromotedMap((prev) => ({ ...prev, [fetched.id]: fetched }));
      onOpenItem(fetched);
    } catch {
      showBanner("err", "Карточка не найдена");
    }
  };

  const handleArchiveEntry = async (entry: InboxEntry) => {
    try {
      const nextStatus = entry.status === "archived" ? "new" : "archived";
      const updated = await api.updateInboxEntry(entry.id, {
        status: nextStatus,
      });
      setEntries((prev) => {
        const next = prev.map((e) => (e.id === entry.id ? updated : e));
        onInboxCountChange?.(next.filter((e) => e.status === "new").length);
        return next;
      });
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error ? err.message : "Не удалось обновить статус",
      );
    }
  };

  const handleDeleteEntry = async (id: string) => {
    try {
      await api.deleteInboxEntry(id);
      setEntries((prev) => {
        const next = prev.filter((e) => e.id !== id);
        onInboxCountChange?.(next.filter((e) => e.status === "new").length);
        return next;
      });
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error ? err.message : "Не удалось удалить запись",
      );
    }
  };

  const handleGenerateWeeklyPlan = async () => {
    setWeeklyLoading(true);
    setWeeklyError(null);
    setWeeklyAddedMap({});
    try {
      const res = await api.generateWeeklyPlan(weeklyFocus, projectId);
      setWeeklyIdeas(res.ideas ?? []);
      if (!res.ideas || res.ideas.length === 0) {
        setWeeklyError(
          "ИИ ответил без структурированных идей. Попробуй уточнить фокус недели.",
        );
      }
    } catch (err) {
      setWeeklyError(
        err instanceof Error
          ? err.message
          : "Не удалось сгенерировать план на неделю",
      );
    } finally {
      setWeeklyLoading(false);
    }
  };

  const handleAddWeeklyIdeaToPlan = async (idea: ParsedIdea, idx: number) => {
    try {
      const fallbackTopic =
        topics.find((t) => t.id === idea.topicId)?.id ??
        topics[0]?.id ??
        "general";
      const created = await api.createItem({
        projectId,
        title: idea.title,
        type: idea.type,
        topicId: fallbackTopic,
        status: "idea",
        role: idea.type === "tg" ? idea.role ?? "for_you" : null,
        reelGoal: idea.type === "reel" ? idea.reelGoal ?? null : null,
        format: idea.type === "reel" ? idea.format ?? "story" : null,
        series: idea.type === "reel" ? idea.series ?? "" : "",
        platform: idea.type === "article" ? idea.platform ?? "vc" : null,
        articleGoal: idea.type === "article" ? idea.articleGoal ?? "case" : null,
        hubs: idea.type === "article" ? idea.hubs ?? "" : "",
        threadsGoal: idea.type === "threads" ? idea.threadsGoal ?? "reach" : null,
        threadsFormat: idea.type === "threads" ? idea.threadsFormat ?? "single" : null,
        threadsTopicTag: idea.type === "threads" ? idea.threadsTopicTag ?? "" : "",
        body: idea.draftOrHook || "",
        notes: [idea.summary, idea.notes].filter(Boolean).join("\n\n"),
      });
      setWeeklyAddedMap((prev) => ({ ...prev, [idx]: created }));
      await onPlanChanged();
      showBanner("ok", `Добавлено в план: «${created.title}»`);
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error ? err.message : "Не удалось добавить идею в план",
      );
    }
  };

  const visibleEntries = entries.filter((e) => {
    if (statusFilter === "all") return e.status !== "archived";
    return e.status === statusFilter;
  });

  const topicLabel = (id: string) => {
    const t = topics.find((item) => item.id === id);
    return t ? `${t.emoji} ${t.title}` : id;
  };

  return (
    <div
      data-testid="inbox-page"
      className="h-full overflow-y-auto bg-[#0b1222] p-6"
    >
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div>
          <h1 className="text-lg font-bold text-white tracking-tight">
            Инбокс
          </h1>
        </div>

        {banner && (
          <div
            className={`px-4 py-2.5 rounded-xl text-xs font-medium border ${
              banner.kind === "ok"
                ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
                : "bg-rose-500/15 border-rose-500/35 text-rose-200"
            }`}
          >
            {banner.text}
          </div>
        )}

        {/* Top 2-column grid: Composer + Weekly Plan */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Thought Composer */}
          <section className="lg:col-span-7 studio-card p-5 flex flex-col gap-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">
                Новая мысль
              </h2>
              <button
                type="button"
                data-testid="inbox-voice-btn"
                disabled={transcribing}
                onClick={() =>
                  recording ? stopRecording() : void startRecording()
                }
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  recording
                    ? "bg-rose-600 text-white recording-pulse"
                    : "bg-[#1a2946] hover:bg-[#23365b] text-slate-200 border border-[#2d436b]"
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
                    Стоп ({formatSeconds(recSeconds)})
                  </>
                ) : (
                  <>
                    <Mic className="h-3.5 w-3.5 text-amber-400" />
                    Голос
                  </>
                )}
              </button>
            </div>

            {voiceError && (
              <div className="rounded-lg bg-rose-500/15 border border-rose-500/35 px-3 py-2 text-xs text-rose-200">
                {voiceError}
              </div>
            )}

            <textarea
              data-testid="inbox-textarea"
              rows={6}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Мысли, истории, заметки..."
              className="studio-input w-full px-3.5 py-3 text-sm leading-relaxed resize-y"
            />

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[11px] text-slate-500 tabular-nums">
                {rawText.trim() ? `${rawText.trim().length} симв.` : ""}
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="inbox-save-btn"
                  disabled={saving || !rawText.trim()}
                  onClick={() => void handleSaveThought(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[#1a2946] hover:bg-[#23365b] text-slate-200 border border-[#2d436b] disabled:opacity-45 cursor-pointer"
                >
                  Сохранить
                </button>
                <button
                  type="button"
                  data-testid="inbox-save-analyze-btn"
                  disabled={saving || !rawText.trim()}
                  onClick={() => void handleSaveThought(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-45 cursor-pointer"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  Разобрать с ИИ
                </button>
              </div>
            </div>
          </section>

          {/* Weekly Plan Generator */}
          <section className="lg:col-span-5 studio-card p-5 flex flex-col gap-3.5">
            <div className="flex items-center gap-2">
              <CalendarPlus className="h-4 w-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-white">
                План на неделю
              </h2>
            </div>

            <input
              data-testid="weekly-plan-focus"
              type="text"
              value={weeklyFocus}
              onChange={(e) => setWeeklyFocus(e.target.value)}
              placeholder="Фокус недели (опционально)"
              className="studio-input w-full px-3 py-2 text-xs"
            />

            <button
              type="button"
              data-testid="weekly-plan-btn"
              disabled={weeklyLoading}
              onClick={() => void handleGenerateWeeklyPlan()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50 transition-colors cursor-pointer"
            >
              {weeklyLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Собираю идеи...
                </>
              ) : (
                <>
                  <Wand2 className="h-4 w-4" />
                  Собрать идеи
                </>
              )}
            </button>

            {weeklyError && (
              <div className="rounded-lg bg-rose-500/15 border border-rose-500/35 px-3 py-2 text-xs text-rose-200">
                {weeklyError}
              </div>
            )}

            {weeklyIdeas.length > 0 && (
              <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                {weeklyIdeas.map((idea, idx) => {
                  const addedItem = weeklyAddedMap[idx];
                  return (
                    <div
                      key={idx}
                      className="rounded-xl bg-[#0f192d] border border-[#243657] p-3 space-y-2"
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <TypeBadge type={idea.type} platform={idea.platform} />
                        {idea.type === "tg" && <RoleBadge role={idea.role} />}
                        {idea.type === "threads" && <ThreadsGoalBadge goal={idea.threadsGoal} />}
                        {idea.type === "reel" && idea.reelGoal && (
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[10.5px] font-medium border ${REEL_GOAL_PILL_STYLES[idea.reelGoal]}`}
                          >
                            {REEL_GOAL_SHORT[idea.reelGoal]}
                          </span>
                        )}
                        {idea.type === "reel" && (
                          <FormatBadge format={idea.format} />
                        )}
                        {idea.type === "reel" && idea.series?.trim() && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10.5px] text-slate-300 bg-white/[0.05] border border-white/[0.08]">
                            Серия: {idea.series.trim()}
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-semibold text-white">
                        {idea.title}
                      </div>
                      {idea.summary && (
                        <p className="text-[11.5px] text-slate-400 leading-relaxed">
                          {idea.summary}
                        </p>
                      )}
                      <div className="pt-1 flex items-center justify-between gap-2">
                        {addedItem ? (
                          <>
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                              <Check className="h-3.5 w-3.5" />
                              В плане
                            </span>
                            <button
                              type="button"
                              onClick={() => onOpenItem(addedItem)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-blue-600/20 hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-500/30 transition-colors cursor-pointer"
                            >
                              Открыть →
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              void handleAddWeeklyIdeaToPlan(idea, idx)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 cursor-pointer"
                          >
                            <Plus className="h-3 w-3" />В план
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Saved Inbox Entries */}
        <section className="space-y-3.5">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 className="text-sm font-semibold text-slate-200">
              Заметки ({visibleEntries.length})
            </h2>

            <div className="inline-flex items-center rounded-lg bg-[#131e33] border border-[#243657] p-0.5 text-xs">
              {(
                [
                  { id: "all", label: "Активные" },
                  { id: "new", label: "Новые" },
                  { id: "processed", label: "Разобранные" },
                  { id: "archived", label: "Архив" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                    statusFilter === tab.id
                      ? "bg-[#22355a] text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="py-12 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Загрузка...
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="studio-card p-10 text-center text-xs text-slate-500">
              Пока пусто
            </div>
          ) : (
            <div className="space-y-4">
              {visibleEntries.map((entry) => {
                const isAnalyzing = analyzingId === entry.id;
                return (
                  <article
                    key={entry.id}
                    data-testid={`inbox-entry-${entry.id}`}
                    className="studio-card p-5 space-y-4"
                  >
                    {/* Entry header + actions */}
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2 text-[11px] text-slate-400">
                        <span
                          className={`px-2 py-0.5 rounded-md font-medium border ${
                            entry.source === "voice"
                              ? "bg-amber-500/15 border-amber-500/35 text-amber-300"
                              : "bg-[#1a2946] border-[#2c4168] text-slate-300"
                          }`}
                        >
                          {entry.source === "voice" ? "Голос" : "Текст"}
                        </span>
                        <span>
                          {new Date(entry.createdAt).toLocaleString("ru-RU", {
                            day: "2-digit",
                            month: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        {entry.status === "processed" && (
                          <span className="text-emerald-400 font-medium">
                            • Разобрано
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`analyze-entry-${entry.id}`}
                          disabled={isAnalyzing}
                          onClick={() => void handleAnalyzeEntry(entry.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 disabled:opacity-50 cursor-pointer"
                        >
                          {isAnalyzing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="h-3.5 w-3.5" />
                          )}
                          {isAnalyzing
                            ? "Разбираю..."
                            : entry.ideas.length > 0
                              ? "Переразобрать"
                              : "Разобрать"}
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleArchiveEntry(entry)}
                          title={
                            entry.status === "archived"
                              ? "Вернуть из архива"
                              : "В архив"
                          }
                          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1e2f50] cursor-pointer"
                        >
                          <Archive className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleDeleteEntry(entry.id)}
                          title="Удалить"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Raw text */}
                    <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap">
                      {entry.rawText}
                    </p>

                    {/* Parsed ideas */}
                    {entry.ideas.length > 0 && (() => {
                      const unpromotedCount = entry.ideas.filter(
                        (idea) => !idea.addedItemId,
                      ).length;
                      const isPromotingAll = promotingAllId === entry.id;
                      return (
                      <div className="pt-3 border-t border-[#1f304f] space-y-2.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="text-xs font-semibold text-slate-300">
                            Идеи ({entry.ideas.length})
                          </div>
                          {unpromotedCount >= 2 && (
                            <button
                              type="button"
                              data-testid={`promote-all-${entry.id}`}
                              disabled={isPromotingAll}
                              onClick={() => void handlePromoteAllIdeas(entry.id)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 disabled:opacity-50 transition-colors cursor-pointer"
                            >
                              {isPromotingAll && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              + Всю ветку
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {entry.ideas.map((idea, idx) => {
                            const pKey = `${entry.id}:${idx}`;
                            const isPromoting = promotingKey === pKey;
                            return (
                              <div
                                key={idx}
                                className="rounded-xl bg-[#0f192d] border border-[#243657] p-3.5 flex flex-col justify-between gap-3"
                              >
                                <div className="space-y-2">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <TypeBadge type={idea.type} platform={idea.platform} />
                                    {idea.type === "tg" && (
                                      <RoleBadge role={idea.role} />
                                    )}
                                    {idea.type === "reel" && idea.reelGoal && (
                                      <span
                                        className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[10.5px] font-medium border ${REEL_GOAL_PILL_STYLES[idea.reelGoal]}`}
                                      >
                                        {REEL_GOAL_SHORT[idea.reelGoal]}
                                      </span>
                                    )}
                                    {idea.type === "reel" && (
                                      <FormatBadge format={idea.format} />
                                    )}
                                    {idea.type === "reel" &&
                                      idea.series?.trim() && (
                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10.5px] text-slate-300 bg-white/[0.05] border border-white/[0.08]">
                                          Серия: {idea.series.trim()}
                                        </span>
                                      )}
                                    {idea.topicId && (
                                      <span className="text-[11px] text-slate-400">
                                        {topicLabel(idea.topicId)}
                                      </span>
                                    )}
                                  </div>

                                  <div className="text-[13.5px] font-semibold text-white leading-snug">
                                    {idea.title}
                                  </div>

                                  {idea.summary && (
                                    <p className="text-xs text-slate-300 leading-relaxed">
                                      {idea.summary}
                                    </p>
                                  )}

                                  {idea.draftOrHook && (
                                    <div className="rounded-lg bg-[#15223b] border border-[#233658] px-3 py-2 text-xs text-slate-200 whitespace-pre-wrap">
                                      {idea.draftOrHook}
                                    </div>
                                  )}
                                </div>

                                <div className="flex items-center justify-between gap-2 pt-1">
                                  {idea.addedItemId ? (
                                    <>
                                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
                                        <Check className="h-3.5 w-3.5" />
                                        В плане
                                      </span>
                                      <button
                                        type="button"
                                        data-testid={`open-promoted-${entry.id}-${idx}`}
                                        onClick={() =>
                                          void handleOpenPromotedIdea(
                                            idea.addedItemId!,
                                          )
                                        }
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-blue-600/20 hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-500/30 transition-colors cursor-pointer"
                                      >
                                        Открыть →
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      data-testid={`promote-idea-${entry.id}-${idx}`}
                                      disabled={isPromoting}
                                      onClick={() =>
                                        void handlePromoteIdea(entry.id, idx)
                                      }
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-50 cursor-pointer"
                                    >
                                      {isPromoting ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <Plus className="h-3.5 w-3.5" />
                                      )}
                                      В план
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                      );
                    })()}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
