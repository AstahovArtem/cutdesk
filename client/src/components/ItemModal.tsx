import { useEffect, useState } from "react";
import type {
  ArticleGoal,
  ArticlePlatform,
  Campaign,
  CampaignRole,
  ContentItem,
  ContentLink,
  ContentStatus,
  ContentType,
  CreateContentItemInput,
  FunnelStage,
  ReelFormat,
  ReelGoal,
  TgPostRole,
  ThreadsFormat,
  ThreadsGoal,
  Topic,
  UpdateContentItemInput,
} from "@studio/shared";
import {
  ARTICLE_GOAL_LABELS,
  ARTICLE_PLATFORM_LABELS,
  CAMPAIGN_ROLE_LABELS,
  CHANNEL_STATUSES,
  CONTENT_STATUS_LABELS,
  FUNNEL_STAGE_LABELS,
  inferFunnelStage,
  REEL_FORMAT_LABELS,
  REEL_GOAL_LABELS,
  TG_ROLE_LABELS,
  THREADS_FORMAT_LABELS,
  THREADS_GOAL_LABELS,
} from "@studio/shared";
import { Plus, Trash2, X } from "lucide-react";

interface ItemModalProps {
  open: boolean;
  item?: ContentItem | null;
  projectId?: string;
  enabledChannels?: ContentType[];
  seriesPresets?: string[];
  campaigns?: Campaign[];
  defaultDate?: string | null;
  defaultType?: ContentType;
  defaultTopicId?: string;
  defaultCampaignId?: string | null;
  topics: Topic[];
  allItems: ContentItem[];
  onClose: () => void;
  onSave: (
    payload: CreateContentItemInput | UpdateContentItemInput,
    existingId?: string,
  ) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}

const REEL_FORMATS: ReelFormat[] = [
  "story",
  "contrast",
  "kitchen",
  "skit",
  "replica",
];
const REEL_GOALS: ReelGoal[] = ["reach", "trust", "convert"];
const TG_ROLES: TgPostRole[] = ["for_you", "diary"];
const ARTICLE_PLATFORMS: ArticlePlatform[] = ["vc", "habr"];
const ARTICLE_GOALS: ArticleGoal[] = ["useful", "case", "native_promo"];
const THREADS_GOALS: ThreadsGoal[] = ["reach", "trust", "convert"];
const THREADS_FORMATS: ThreadsFormat[] = [
  "single",
  "chain",
  "take",
  "question",
  "build_in_public",
  "long_note",
];
const FUNNEL_STAGES: FunnelStage[] = ["awareness", "trust", "conversion"];
const DEFAULT_SERIES_PRESETS = [
  "Закулисье",
  "Разборы",
  "Кейсы",
];

export function ItemModal({
  open,
  item,
  projectId,
  enabledChannels = ["tg", "threads", "reel", "article"],
  seriesPresets,
  campaigns = [],
  defaultDate,
  defaultType = "tg",
  defaultTopicId,
  defaultCampaignId,
  topics,
  allItems,
  onClose,
  onSave,
  onDelete,
}: ItemModalProps) {
  const isEditing = Boolean(item);
  const effectiveSeriesPresets =
    seriesPresets && seriesPresets.length > 0 ? seriesPresets : DEFAULT_SERIES_PRESETS;

  const [title, setTitle] = useState("");
  const [type, setType] = useState<ContentType>(defaultType);
  const [topicId, setTopicId] = useState("");
  const [status, setStatus] = useState<ContentStatus>("idea");
  const [funnelStage, setFunnelStage] = useState<FunnelStage>("awareness");
  const [campaignId, setCampaignId] = useState("");
  const [campaignRole, setCampaignRole] = useState<CampaignRole | "">("");
  const [campaignOrder, setCampaignOrder] = useState("");
  const [role, setRole] = useState<TgPostRole | "">("");
  const [reelGoal, setReelGoal] = useState<ReelGoal>("reach");
  const [format, setFormat] = useState<ReelFormat | "">("");
  const [series, setSeries] = useState("");
  const [platform, setPlatform] = useState<ArticlePlatform>("vc");
  const [articleGoal, setArticleGoal] = useState<ArticleGoal>("case");
  const [hubs, setHubs] = useState("");
  const [threadsGoal, setThreadsGoal] = useState<ThreadsGoal>("reach");
  const [threadsFormat, setThreadsFormat] = useState<ThreadsFormat>("single");
  const [threadsTopicTag, setThreadsTopicTag] = useState("");
  const [datePart, setDatePart] = useState("");
  const [timePart, setTimePart] = useState("");
  const [relatedItemId, setRelatedItemId] = useState("");
  const [hookTitle, setHookTitle] = useState("");
  const [cheatSheet, setCheatSheet] = useState("");
  const [body, setBody] = useState("");
  const [notes, setNotes] = useState("");
  const [links, setLinks] = useState<ContentLink[]>([]);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirmDelete(false);

    if (item) {
      setTitle(item.title);
      setType(item.type);
      setTopicId(item.topicId || topics[0]?.id || "");
      setStatus(item.status);
      setFunnelStage(inferFunnelStage(item));
      setCampaignId(item.campaignId ?? "");
      setCampaignRole(item.campaignRole ?? "");
      setCampaignOrder(item.campaignOrder != null ? String(item.campaignOrder) : "");
      setRole(item.role ?? "");
      setReelGoal(item.reelGoal ?? "reach");
      setFormat(item.format ?? "");
      setSeries(item.series ?? "");
      setPlatform(item.platform ?? "vc");
      setArticleGoal(item.articleGoal ?? "case");
      setHubs(item.hubs ?? "");
      setThreadsGoal(item.threadsGoal ?? "reach");
      setThreadsFormat(item.threadsFormat ?? "single");
      setThreadsTopicTag(item.threadsTopicTag ?? "");
      const rawDate = item.date?.trim() || "";
      const [d = "", t = ""] = rawDate.split(" ");
      setDatePart(d);
      setTimePart(t);
      setRelatedItemId(item.relatedItemId ?? "");
      setHookTitle(item.hookTitle ?? "");
      setCheatSheet(item.cheatSheet ?? "");
      setBody(item.body ?? "");
      setNotes(item.notes ?? "");
      setLinks(item.links ? [...item.links] : []);
    } else {
      setTitle("");
      const initType = enabledChannels.includes(defaultType)
        ? defaultType
        : enabledChannels[0] ?? "tg";
      setType(initType);
      setTopicId(defaultTopicId || topics[0]?.id || "general");
      setStatus("idea");
      setFunnelStage("awareness");
      setCampaignId(defaultCampaignId ?? "");
      setCampaignRole("");
      setCampaignOrder("");
      setRole(initType === "tg" ? "for_you" : "");
      setReelGoal("reach");
      setFormat(defaultType === "reel" ? "story" : "");
      setSeries("");
      setPlatform("vc");
      setArticleGoal("case");
      setHubs("");
      setThreadsGoal("reach");
      setThreadsFormat("single");
      setThreadsTopicTag("");
      setDatePart(defaultDate ?? "");
      setTimePart(defaultDate && defaultType === "tg" ? "10:00" : "");
      setRelatedItemId("");
      setHookTitle("");
      setCheatSheet("");
      setBody("");
      setNotes("");
      setLinks([]);
    }
  }, [open, item, defaultDate, defaultType, defaultTopicId, defaultCampaignId, topics, enabledChannels]);

  if (!open) return null;

  const relatedCandidates = allItems.filter((candidate) => {
    if (item && candidate.id === item.id) return false;
    return true;
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Укажи название карточки");
      return;
    }

    const composedDate = datePart.trim()
      ? timePart.trim()
        ? `${datePart.trim()} ${timePart.trim()}`
        : datePart.trim()
      : null;

    const cleanLinks = links
      .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
      .filter((l) => l.url.length > 0);

    const payload: CreateContentItemInput = {
      projectId: item?.projectId || projectId,
      title: title.trim(),
      type,
      topicId: topicId || topics[0]?.id || "general",
      status,
      funnelStage,
      campaignId: campaignId || null,
      campaignRole: campaignId && campaignRole ? campaignRole : null,
      campaignOrder:
        campaignId && campaignOrder.trim() && Number.isFinite(Number(campaignOrder))
          ? Math.max(1, Math.round(Number(campaignOrder)))
          : null,
      role: type === "tg" ? (role || null) : null,
      reelGoal: type === "reel" ? reelGoal : null,
      format: type === "reel" ? (format || null) : null,
      series: type === "reel" ? series.trim() : "",
      platform: type === "article" ? platform : null,
      articleGoal: type === "article" ? articleGoal : null,
      hubs: type === "article" ? hubs.trim() : "",
      threadsGoal: type === "threads" ? threadsGoal : null,
      threadsFormat: type === "threads" ? threadsFormat : null,
      threadsTopicTag: type === "threads" ? threadsTopicTag.trim().slice(0, 50) : "",
      date: composedDate,
      relatedItemId: relatedItemId || null,
      hookTitle: hookTitle.trim(),
      cheatSheet: cheatSheet.trim(),
      body,
      notes,
      links: cleanLinks,
    };

    try {
      setSaving(true);
      setError(null);
      await onSave(payload, item?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!item || !onDelete) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      setSaving(true);
      await onDelete(item.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось удалить");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="item-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-[#131e33] border border-[#2b3f63] rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#243657] bg-[#0f192d]">
          <h2 className="text-base font-semibold text-white">
            {isEditing ? "Редактировать карточку" : "Новая карточка в плане"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1c2a44] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form body */}
        <form
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto px-6 py-5 space-y-4"
        >
          {error && (
            <div className="rounded-lg bg-rose-500/15 border border-rose-500/40 px-3.5 py-2.5 text-sm text-rose-200">
              {error}
            </div>
          )}

          {/* Title */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Название
            </label>
            <input
              data-testid="item-title-input"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Например: Как команда ИИ-агентов собрала проект за вечер"
              className="studio-input w-full px-3.5 py-2 text-sm"
              autoFocus
            />
          </div>

          {/* Type + Topic + Status */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Площадка
              </label>
              <select
                data-testid="item-type-select"
                value={type}
                onChange={(e) => setType(e.target.value as ContentType)}
                className="studio-input w-full px-3 py-2 text-sm"
              >
                <option value="tg">Telegram-пост</option>
                <option value="reel">Instagram Reels</option>
                <option value="article">Статья (Habr / VC.ru)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Тема (папка)
              </label>
              <select
                data-testid="item-topic-select"
                value={topicId}
                onChange={(e) => setTopicId(e.target.value)}
                className="studio-input w-full px-3 py-2 text-sm"
              >
                {topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.emoji ? `${t.emoji} ` : ""}
                    {t.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Статус
              </label>
              <select
                data-testid="item-status-select"
                value={status}
                onChange={(e) => setStatus(e.target.value as ContentStatus)}
                className="studio-input w-full px-3 py-2 text-sm"
              >
                {Array.from(new Set([...CHANNEL_STATUSES[type], status])).map((st) => (
                  <option key={st} value={st}>
                    {CONTENT_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Strategy: Funnel stage + Campaign + Role/Order */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Этап воронки
              </label>
              <select
                data-testid="item-funnel-select"
                value={funnelStage}
                onChange={(e) => setFunnelStage(e.target.value as FunnelStage)}
                className="studio-input w-full px-3 py-2 text-sm"
              >
                {FUNNEL_STAGES.map((f) => (
                  <option key={f} value={f}>
                    {FUNNEL_STAGE_LABELS[f]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Цепочка (кампания)
              </label>
              <select
                data-testid="item-campaign-select"
                value={campaignId}
                onChange={(e) => setCampaignId(e.target.value)}
                className="studio-input w-full px-3 py-2 text-sm"
              >
                <option value="">Без цепочки</option>
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>

            {campaignId ? (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Роль
                  </label>
                  <select
                    value={campaignRole}
                    onChange={(e) => setCampaignRole(e.target.value as CampaignRole | "")}
                    className="studio-input w-full px-2 py-2 text-xs"
                  >
                    <option value="">—</option>
                    <option value="hub">{CAMPAIGN_ROLE_LABELS.hub}</option>
                    <option value="spoke">{CAMPAIGN_ROLE_LABELS.spoke}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Шаг №
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={campaignOrder}
                    onChange={(e) => setCampaignOrder(e.target.value)}
                    placeholder="1"
                    className="studio-input w-full px-2 py-2 text-xs"
                  />
                </div>
              </div>
            ) : (
              <div />
            )}
          </div>

          {/* Role / Format + Date + Time */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {type === "tg"
                  ? "Роль в канале"
                  : type === "threads"
                    ? "Формат Threads"
                    : type === "article"
                      ? "Площадка статьи"
                      : "Формат рилса"}
              </label>
              {type === "tg" ? (
                <select
                  data-testid="item-role-select"
                  value={role}
                  onChange={(e) => setRole(e.target.value as TgPostRole | "")}
                  className="studio-input w-full px-3 py-2 text-sm"
                >
                  <option value="">Не выбрано</option>
                  {TG_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {TG_ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              ) : type === "threads" ? (
                <select
                  data-testid="item-threads-format-select"
                  value={threadsFormat}
                  onChange={(e) => setThreadsFormat(e.target.value as ThreadsFormat)}
                  className="studio-input w-full px-3 py-2 text-sm"
                >
                  {THREADS_FORMATS.map((f) => (
                    <option key={f} value={f}>
                      {THREADS_FORMAT_LABELS[f]}
                    </option>
                  ))}
                </select>
              ) : type === "article" ? (
                <select
                  data-testid="item-platform-select"
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value as ArticlePlatform)}
                  className="studio-input w-full px-3 py-2 text-sm"
                >
                  {ARTICLE_PLATFORMS.map((p) => (
                    <option key={p} value={p}>
                      {ARTICLE_PLATFORM_LABELS[p]}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  data-testid="item-format-select"
                  value={format}
                  onChange={(e) => setFormat(e.target.value as ReelFormat | "")}
                  className="studio-input w-full px-3 py-2 text-sm"
                >
                  <option value="">Не выбрано</option>
                  {REEL_FORMATS.map((f) => (
                    <option key={f} value={f}>
                      {REEL_FORMAT_LABELS[f]}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Дата выхода
              </label>
              <input
                data-testid="item-date-input"
                type="date"
                value={datePart}
                onChange={(e) => setDatePart(e.target.value)}
                className="studio-input w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Время (опционально)
              </label>
              <input
                data-testid="item-time-input"
                type="time"
                value={timePart}
                onChange={(e) => setTimePart(e.target.value)}
                className="studio-input w-full px-3 py-2 text-sm"
              />
            </div>
          </div>

          {/* Threads goal + topic tag */}
          {type === "threads" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Цель в воронке Threads
                </label>
                <select
                  data-testid="item-threads-goal-select"
                  value={threadsGoal}
                  onChange={(e) => setThreadsGoal(e.target.value as ThreadsGoal)}
                  className="studio-input w-full px-3 py-2 text-sm"
                >
                  {THREADS_GOALS.map((g) => (
                    <option key={g} value={g}>
                      {THREADS_GOAL_LABELS[g]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Тег темы (1 до 50 симв.)
                </label>
                <input
                  data-testid="item-threads-tag-input"
                  type="text"
                  maxLength={50}
                  value={threadsTopicTag}
                  onChange={(e) => setThreadsTopicTag(e.target.value)}
                  placeholder="ИИ в разработке"
                  className="studio-input w-full px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          {/* Article goal + hubs */}
          {type === "article" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Цель статьи
                </label>
                <select
                  data-testid="item-article-goal-select"
                  value={articleGoal}
                  onChange={(e) => setArticleGoal(e.target.value as ArticleGoal)}
                  className="studio-input w-full px-3 py-2 text-sm"
                >
                  {ARTICLE_GOALS.map((g) => (
                    <option key={g} value={g}>
                      {ARTICLE_GOAL_LABELS[g]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  {platform === "habr" ? "Хабы" : "Подсайт"}
                </label>
                <input
                  data-testid="item-hubs-input"
                  type="text"
                  value={hubs}
                  onChange={(e) => setHubs(e.target.value)}
                  placeholder={
                    platform === "habr"
                      ? "Искусственный интеллект, Разработка"
                      : "Трибуна / ИИ / Маркетинг"
                  }
                  className="studio-input w-full px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          {/* Reel funnel goal + series */}
          {type === "reel" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Воронка
                </label>
                <select
                  data-testid="item-reel-goal-select"
                  value={reelGoal}
                  onChange={(e) => setReelGoal(e.target.value as ReelGoal)}
                  className="studio-input w-full px-3 py-2 text-sm"
                >
                  {REEL_GOALS.map((g) => (
                    <option key={g} value={g}>
                      {REEL_GOAL_LABELS[g]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Серия
                </label>
                <input
                  data-testid="item-series-input"
                  type="text"
                  list="item-series-presets"
                  value={series}
                  onChange={(e) => setSeries(e.target.value)}
                  placeholder="Стартап по вечерам..."
                  className="studio-input w-full px-3 py-2 text-sm"
                />
                <datalist id="item-series-presets">
                  {effectiveSeriesPresets.map((preset) => (
                    <option key={preset} value={preset} />
                  ))}
                </datalist>
              </div>
            </div>
          )}

          {/* Linked item */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Связка ТГ ↔ Рилс
            </label>
            <select
              data-testid="item-related-select"
              value={relatedItemId}
              onChange={(e) => setRelatedItemId(e.target.value)}
              className="studio-input w-full px-3 py-2 text-sm"
            >
              <option value="">Без связки</option>
              {relatedCandidates.map((cand) => (
                <option key={cand.id} value={cand.id}>
                  [{cand.type === "tg" ? "ТГ" : cand.type === "threads" ? "Threads" : cand.type === "article" ? (cand.platform === "habr" ? "Habr" : "VC.ru") : "Рилс"}] {cand.title}
                </option>
              ))}
            </select>
          </div>

          {/* Reel-specific fields */}
          {type === "reel" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Плашка-хук (для монтажа)
                </label>
                <textarea
                  data-testid="item-hook-input"
                  rows={2}
                  value={hookTitle}
                  onChange={(e) => setHookTitle(e.target.value)}
                  placeholder="1–2 короткие строки на обложку"
                  className="studio-input w-full px-3 py-2 text-sm resize-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Шпаргалка на телефон
                </label>
                <textarea
                  data-testid="item-cheatsheet-input"
                  rows={2}
                  value={cheatSheet}
                  onChange={(e) => setCheatSheet(e.target.value)}
                  placeholder="3–4 опорных слова перед камерой"
                  className="studio-input w-full px-3 py-2 text-sm resize-none"
                />
              </div>
            </div>
          )}

          {/* Body */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {type === "tg" ? "Текст поста" : type === "threads" ? "Текст Threads" : type === "article" ? "Текст статьи" : "Сценарий"}
            </label>
            <textarea
              data-testid="item-body-input"
              rows={5}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={
                type === "tg"
                  ? "Черновик текста для Telegram..."
                  : type === "article"
                    ? "Черновик статьи в Markdown..."
                    : "Разговорный текст сценария..."
              }
              className="studio-input w-full px-3.5 py-2.5 text-sm leading-relaxed"
            />
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Заметки / контекст
            </label>
            <textarea
              data-testid="item-notes-input"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Факты, цифры, детали, что не забыть..."
              className="studio-input w-full px-3.5 py-2 text-sm"
            />
          </div>

          {/* Links */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-slate-300">
                Ссылки и материалы
              </label>
              <button
                type="button"
                onClick={() => setLinks((prev) => [...prev, { label: "", url: "" }])}
                className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Добавить ссылку
              </button>
            </div>
            {links.length > 0 && (
              <div className="space-y-2">
                {links.map((link, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={link.label}
                      onChange={(e) =>
                        setLinks((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, label: e.target.value } : l,
                          ),
                        )
                      }
                      placeholder="Подпись"
                      className="studio-input w-1/3 px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="url"
                      value={link.url}
                      onChange={(e) =>
                        setLinks((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, url: e.target.value } : l,
                          ),
                        )
                      }
                      placeholder="https://..."
                      className="studio-input flex-1 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setLinks((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1.5 rounded-md text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer actions */}
          <div className="flex items-center justify-between pt-4 border-t border-[#243657]">
            <div>
              {isEditing && onDelete && (
                <button
                  type="button"
                  data-testid="item-delete-btn"
                  disabled={saving}
                  onClick={handleDelete}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    confirmDelete
                      ? "bg-rose-600 text-white hover:bg-rose-500"
                      : "text-rose-400 hover:bg-rose-500/15"
                  }`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {confirmDelete ? "Точно удалить?" : "Удалить"}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-sm font-medium text-slate-300 hover:text-white hover:bg-[#1c2a44] cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                data-testid="item-save-btn"
                disabled={saving}
                className="px-4 py-2 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {saving
                  ? "Сохранение..."
                  : isEditing
                    ? "Сохранить"
                    : "Создать карточку"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
