import { useEffect, useMemo, useState } from "react";
import type {
  Campaign,
  ContentItem,
  ContentStatus,
  ContentType,
  CreateContentItemInput,
  FunnelStage,
  Project,
  Topic,
  UpdateContentItemInput,
} from "@studio/shared";
import {
  CHANNEL_LABELS,
  CONTENT_STATUS_LABELS,
  FUNNEL_STAGE_SHORT,
  inferFunnelStage,
  REEL_GOAL_SHORT,
} from "@studio/shared";
import {
  ArrowRight,
  AtSign,
  BookOpen,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Download,
  Eye,
  EyeOff,
  FileText,
  FolderKanban,
  FolderPlus,
  GitBranch,
  GripVertical,
  Kanban,
  Link2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Send,
  Upload,
} from "lucide-react";
import { api } from "../api/client";
import { ItemModal } from "../components/ItemModal";
import {
  ArticleGoalBadge,
  CampaignRoleBadge,
  FormatBadge,
  FunnelStageBadge,
  RoleBadge,
  StatusBadge,
  ThreadsGoalBadge,
  TypeBadge,
} from "../components/StatusBadge";

type ViewMode = "kanban" | "chains" | "topics" | "calendar";

interface KanbanColumnDef {
  id: string;
  label: string;
  statuses: ContentStatus[];
  dropStatus: (item: ContentItem) => ContentStatus;
}

interface PlanPageProps {
  project: Project | null;
  projects?: Project[];
  topics: Topic[];
  items: ContentItem[];
  campaigns: Campaign[];
  lastSyncedAt: string | null;
  onRefreshPlan: () => Promise<void>;
  onOpenInStudio: (
    item: ContentItem,
    targetTab?: "tg" | "threads" | "script" | "montage" | "articles",
  ) => void;
  onOpenStrategy?: () => void;
}

const MONTH_NAMES_RU = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
];

const WEEKDAYS_RU = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

function formatDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function extractDateKey(raw?: string | null): string | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function buildMonthGrid(year: number, month: number): Date[] {
  const firstDay = new Date(year, month, 1);
  const startOffset = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - startOffset);
  const days: Date[] = [];
  for (let i = 0; i < 42; i++) {
    days.push(
      new Date(
        gridStart.getFullYear(),
        gridStart.getMonth(),
        gridStart.getDate() + i,
      ),
    );
  }
  return days;
}

export function PlanPage({
  project,
  projects = [],
  topics,
  items,
  campaigns,
  lastSyncedAt,
  onRefreshPlan,
  onOpenInStudio,
  onOpenStrategy,
}: PlanPageProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("kanban");
  const [typeFilter, setTypeFilter] = useState<"all" | ContentType>("all");
  const [funnelFilter, setFunnelFilter] = useState<"all" | FunnelStage>("all");
  const [campaignFilter, setCampaignFilter] = useState<string>("all");
  const [hidePublished, setHidePublished] = useState<boolean>(true);
  const [showSyncMenu, setShowSyncMenu] = useState<boolean>(false);
  const [search, setSearch] = useState("");

  // Cross-project calendar toggle
  const [calendarAllProjects, setCalendarAllProjects] = useState(false);
  const [allProjectItems, setAllProjectItems] = useState<ContentItem[] | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ContentItem | null>(null);
  const [defaultDate, setDefaultDate] = useState<string | null>(null);
  const [defaultTopicId, setDefaultTopicId] = useState<string | undefined>(undefined);
  const [defaultCampaignId, setDefaultCampaignId] = useState<string | null>(null);

  // New topic inline state
  const [showNewTopic, setShowNewTopic] = useState(false);
  const [newTopicEmoji, setNewTopicEmoji] = useState("📌");
  const [newTopicTitle, setNewTopicTitle] = useState("");

  // Calendar state
  const today = useMemo(() => new Date(), []);
  const [calYear, setCalYear] = useState(today.getFullYear());
  const [calMonth, setCalMonth] = useState(today.getMonth());

  // Drag-and-drop state
  const [draggingItemId, setDraggingItemId] = useState<string | null>(null);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);
  const [dragOverTopicId, setDragOverTopicId] = useState<string | null>(null);
  const [optimisticPatch, setOptimisticPatch] = useState<
    Record<string, { status?: ContentStatus; topicId?: string }>
  >({});

  // Sync toast
  const [syncBusy, setSyncBusy] = useState<"import" | "export" | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const showNotice = (kind: "ok" | "err", text: string) => {
    setToast({ kind, text });
    setTimeout(() => {
      setToast((curr) => (curr?.text === text ? null : curr));
    }, 3500);
  };

  // Reset channel/campaign filter if switched project doesn't include them
  const enabledChannels = project?.enabledChannels ?? ["tg", "threads", "reel", "article"];
  useEffect(() => {
    if (typeFilter !== "all" && !enabledChannels.includes(typeFilter)) {
      setTypeFilter("all");
    }
    setCampaignFilter("all");
  }, [project?.id, enabledChannels, typeFilter]);

  useEffect(() => {
    if (viewMode !== "calendar" || !calendarAllProjects) {
      setAllProjectItems(null);
      return;
    }
    let cancelled = false;
    void api
      .getPlan("all")
      .then((res) => {
        if (!cancelled) setAllProjectItems(res.items.filter((i) => i.inPlan !== false));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [viewMode, calendarAllProjects, items]);

  const effectiveItems = useMemo(() => {
    if (Object.keys(optimisticPatch).length === 0) return items;
    return items.map((item) => {
      const patch = optimisticPatch[item.id];
      return patch ? { ...item, ...patch } : item;
    });
  }, [items, optimisticPatch]);

  const itemsById = useMemo(() => {
    const map = new Map<string, ContentItem>();
    for (const item of effectiveItems) map.set(item.id, item);
    return map;
  }, [effectiveItems]);

  const topicsById = useMemo(() => {
    const map = new Map<string, Topic>();
    for (const t of topics) map.set(t.id, t);
    return map;
  }, [topics]);

  const campaignsById = useMemo(() => {
    const map = new Map<string, Campaign>();
    for (const c of campaigns) map.set(c.id, c);
    return map;
  }, [campaigns]);

  const projectsById = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const publishedCount = useMemo(
    () => effectiveItems.filter((i) => i.status === "published").length,
    [effectiveItems],
  );

  const unifiedFunnel = useMemo(() => {
    const active = effectiveItems.filter(
      (i) =>
        i.status !== "published" &&
        (typeFilter === "all" || i.type === typeFilter),
    );
    let awareness = 0;
    let trust = 0;
    let conversion = 0;
    for (const it of active) {
      const stage = inferFunnelStage(it);
      if (stage === "trust") trust++;
      else if (stage === "conversion") conversion++;
      else awareness++;
    }
    return { total: active.length, awareness, trust, conversion };
  }, [effectiveItems, typeFilter]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return effectiveItems.filter((item) => {
      if (hidePublished && item.status === "published") return false;
      if (typeFilter !== "all" && item.type !== typeFilter) return false;
      if (funnelFilter !== "all" && inferFunnelStage(item) !== funnelFilter) {
        return false;
      }
      if (campaignFilter === "__none__" && item.campaignId) return false;
      if (
        campaignFilter !== "all" &&
        campaignFilter !== "__none__" &&
        item.campaignId !== campaignFilter
      ) {
        return false;
      }
      if (q) {
        const hay =
          `${item.title} ${item.body} ${item.notes} ${item.hookTitle} ${item.series ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [effectiveItems, hidePublished, typeFilter, funnelFilter, campaignFilter, search]);

  // Clean 4-column unified Kanban in "all" mode; channel-native columns when filtered by channel
  const kanbanColumns = useMemo<KanbanColumnDef[]>(() => {
    if (typeFilter === "tg" || typeFilter === "threads") {
      const base: KanbanColumnDef[] = [
        { id: "idea", label: "Идея", statuses: ["idea"], dropStatus: () => "idea" },
        { id: "draft", label: "Черновик", statuses: ["draft", "script", "moderation"], dropStatus: () => "draft" },
        { id: "scheduled", label: "В отложке", statuses: ["scheduled", "edited"], dropStatus: () => "scheduled" },
      ];
      if (!hidePublished) {
        base.push({ id: "published", label: "Вышло", statuses: ["published"], dropStatus: () => "published" });
      }
      return base;
    }
    if (typeFilter === "article") {
      const base: KanbanColumnDef[] = [
        { id: "idea", label: "Идея", statuses: ["idea"], dropStatus: () => "idea" },
        { id: "draft", label: "Черновик", statuses: ["draft", "script"], dropStatus: () => "draft" },
        { id: "moderation", label: "Модерация", statuses: ["moderation"], dropStatus: () => "moderation" },
        { id: "scheduled", label: "В плане", statuses: ["scheduled", "edited"], dropStatus: () => "scheduled" },
      ];
      if (!hidePublished) {
        base.push({ id: "published", label: "Вышло", statuses: ["published"], dropStatus: () => "published" });
      }
      return base;
    }
    if (typeFilter === "reel") {
      const base: KanbanColumnDef[] = [
        { id: "idea", label: "Идея", statuses: ["idea"], dropStatus: () => "idea" },
        { id: "script", label: "Сценарий", statuses: ["script", "draft"], dropStatus: () => "script" },
        { id: "filmed", label: "Снято", statuses: ["filmed"], dropStatus: () => "filmed" },
        { id: "edited", label: "Смонтировано", statuses: ["edited"], dropStatus: () => "edited" },
        { id: "scheduled", label: "В отложке", statuses: ["scheduled"], dropStatus: () => "scheduled" },
      ];
      if (!hidePublished) {
        base.push({ id: "published", label: "Вышло", statuses: ["published"], dropStatus: () => "published" });
      }
      return base;
    }
    // Unified clean 4-column board (no horizontal scroll!)
    const unified: KanbanColumnDef[] = [
      { id: "idea", label: "Идея", statuses: ["idea"], dropStatus: () => "idea" },
      {
        id: "in_progress",
        label: "В работе",
        statuses: ["draft", "script", "filmed", "moderation"],
        dropStatus: (it) => (it.type === "reel" ? "script" : "draft"),
      },
      {
        id: "ready",
        label: "Готово",
        statuses: ["edited"],
        dropStatus: (it) => (it.type === "reel" ? "edited" : "scheduled"),
      },
      {
        id: "scheduled",
        label: "В плане",
        statuses: ["scheduled"],
        dropStatus: () => "scheduled",
      },
    ];
    if (!hidePublished) {
      unified.push({
        id: "published",
        label: "Вышло",
        statuses: ["published"],
        dropStatus: () => "published",
      });
    }
    return unified;
  }, [typeFilter, hidePublished]);

  const openCreateModal = (opts?: {
    date?: string;
    topicId?: string;
    campaignId?: string;
  }) => {
    setEditingItem(null);
    setDefaultDate(opts?.date ?? null);
    setDefaultTopicId(opts?.topicId);
    setDefaultCampaignId(opts?.campaignId ?? null);
    setModalOpen(true);
  };

  const openEditModal = (item: ContentItem) => {
    setEditingItem(item);
    setDefaultDate(null);
    setDefaultTopicId(undefined);
    setDefaultCampaignId(null);
    setModalOpen(true);
  };

  const handleSaveItem = async (
    payload: CreateContentItemInput | UpdateContentItemInput,
    existingId?: string,
  ) => {
    if (existingId) {
      await api.updateItem(existingId, payload as UpdateContentItemInput);
      showNotice("ok", "Карточка обновлена");
    } else {
      await api.createItem({
        ...(payload as CreateContentItemInput),
        projectId: project?.id,
      });
      showNotice("ok", "Карточка добавлена в план");
    }
    await onRefreshPlan();
  };

  const handleDeleteItem = async (id: string) => {
    await api.deleteItem(id);
    showNotice("ok", "Карточка удалена");
    await onRefreshPlan();
  };

  const handleInlineStatusChange = async (
    item: ContentItem,
    nextStatus: ContentStatus,
  ) => {
    if (item.status === nextStatus) return;
    setOptimisticPatch((prev) => ({
      ...prev,
      [item.id]: { ...prev[item.id], status: nextStatus },
    }));
    try {
      await api.updateItem(item.id, { status: nextStatus });
      await onRefreshPlan();
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось обновить статус",
      );
    } finally {
      setOptimisticPatch((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleDropOnColumn = async (
    e: React.DragEvent<HTMLDivElement>,
    col: KanbanColumnDef,
  ) => {
    e.preventDefault();
    const droppedId = e.dataTransfer.getData("text/plain") || draggingItemId;
    setDragOverColId(null);
    setDraggingItemId(null);
    if (!droppedId) return;
    const item = itemsById.get(droppedId);
    if (!item || col.statuses.includes(item.status)) return;
    await handleInlineStatusChange(item, col.dropStatus(item));
  };

  const handleDropOnTopic = async (
    e: React.DragEvent<HTMLDivElement>,
    targetTopicId: string,
  ) => {
    e.preventDefault();
    const droppedId = e.dataTransfer.getData("text/plain") || draggingItemId;
    setDragOverTopicId(null);
    setDraggingItemId(null);
    if (!droppedId) return;
    const item = itemsById.get(droppedId);
    if (!item || item.topicId === targetTopicId) return;

    setOptimisticPatch((prev) => ({
      ...prev,
      [item.id]: { ...prev[item.id], topicId: targetTopicId },
    }));
    try {
      await api.updateItem(item.id, { topicId: targetTopicId });
      await onRefreshPlan();
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось перенести карточку",
      );
    } finally {
      setOptimisticPatch((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleImportJs = async () => {
    setSyncBusy("import");
    try {
      const res = await api.importPlanJs();
      await onRefreshPlan();
      showNotice(
        "ok",
        `Импортировано: тем ${res.importedTopics}, карточек ${res.importedItems}`,
      );
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Ошибка импорта",
      );
    } finally {
      setSyncBusy(null);
    }
  };

  const handleExportJs = async () => {
    setSyncBusy("export");
    try {
      const res = await api.exportPlanJs();
      await onRefreshPlan();
      showNotice("ok", `Экспортировано карточек: ${res.itemCount}`);
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Ошибка экспорта",
      );
    } finally {
      setSyncBusy(null);
    }
  };

  const handleCreateTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTopicTitle.trim()) return;
    try {
      await api.createTopic({
        projectId: project?.id,
        title: newTopicTitle.trim(),
        emoji: newTopicEmoji.trim() || "📁",
      });
      setNewTopicTitle("");
      setShowNewTopic(false);
      await onRefreshPlan();
      showNotice("ok", "Столп добавлен");
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось создать столп",
      );
    }
  };

  // Calendar computations
  const calendarDays = useMemo(
    () => buildMonthGrid(calYear, calMonth),
    [calYear, calMonth],
  );

  const calendarSourceItems = useMemo(() => {
    const source = calendarAllProjects && allProjectItems ? allProjectItems : filteredItems;
    if (!calendarAllProjects) return source;
    return source.filter((item) => {
      if (hidePublished && item.status === "published") return false;
      if (typeFilter !== "all" && item.type !== typeFilter) return false;
      return true;
    });
  }, [calendarAllProjects, allProjectItems, filteredItems, hidePublished, typeFilter]);

  const itemsByDate = useMemo(() => {
    const map = new Map<string, ContentItem[]>();
    for (const item of calendarSourceItems) {
      const key = extractDateKey(item.date);
      if (!key) continue;
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return map;
  }, [calendarSourceItems]);

  const currentWeekCount = useMemo(() => {
    const now = new Date();
    const dayOfWeek = (now.getDay() + 6) % 7;
    const weekStart = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - dayOfWeek,
    );
    const weekEnd = new Date(
      weekStart.getFullYear(),
      weekStart.getMonth(),
      weekStart.getDate() + 6,
    );
    const startKey = formatDateKey(weekStart);
    const endKey = formatDateKey(weekEnd);
    return items.filter((i) => {
      const k = extractDateKey(i.date);
      return k !== null && k >= startKey && k <= endKey;
    }).length;
  }, [items]);

  const renderCard = (item: ContentItem, showSubStage = false) => {
    const related = item.relatedItemId ? itemsById.get(item.relatedItemId) : undefined;
    const topic = topicsById.get(item.topicId);
    const campaign = item.campaignId ? campaignsById.get(item.campaignId) : undefined;
    const isDraggable = viewMode === "kanban" || viewMode === "topics";
    const isDragging = draggingItemId === item.id;
    const funnel = inferFunnelStage(item);

    return (
      <div
        key={item.id}
        data-testid={`plan-card-${item.id}`}
        draggable={isDraggable}
        onDragStart={(e) => {
          if (!isDraggable) return;
          e.dataTransfer.setData("text/plain", item.id);
          e.dataTransfer.effectAllowed = "move";
          setDraggingItemId(item.id);
        }}
        onDragEnd={() => {
          setDraggingItemId(null);
          setDragOverColId(null);
          setDragOverTopicId(null);
        }}
        onClick={() => openEditModal(item)}
        className={`group rounded-xl bg-[#131e33] hover:bg-[#172540] border p-3 transition-all space-y-2 shadow-sm select-none ${
          isDraggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
        } ${
          isDragging
            ? "opacity-45 scale-[0.98] border-amber-400/70 ring-1 ring-amber-400/40"
            : "border-[#243657] hover:border-[#365080]"
        }`}
      >
        {/* Top row */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            {isDraggable && (
              <GripVertical className="h-3.5 w-3.5 text-slate-500 group-hover:text-slate-300 shrink-0 -ml-1" />
            )}
            <TypeBadge type={item.type} platform={item.platform} />
            <FunnelStageBadge stage={funnel} />
            {item.type === "tg" && <RoleBadge role={item.role} />}
            {item.type === "threads" && <ThreadsGoalBadge goal={item.threadsGoal} />}
            {item.type === "article" && <ArticleGoalBadge goal={item.articleGoal} />}
            {item.type === "reel" && <FormatBadge format={item.format} />}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {item.date && (
              <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-300 bg-[#0f192d] border border-[#223354] px-1.5 py-0.5 rounded-md tabular-nums">
                <CalendarIcon className="h-2.5 w-2.5 text-amber-400" />
                {item.date.slice(5, 10)}
              </span>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openEditModal(item);
              }}
              title="Редактировать"
              className="p-1 rounded-md text-slate-500 hover:text-white hover:bg-[#223458] opacity-60 group-hover:opacity-100 cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Title */}
        <div className="text-[13px] font-semibold text-slate-100 leading-snug line-clamp-2">
          {item.title}
        </div>

        {/* Sub-stage pill in unified Kanban or full status badge outside Kanban */}
        {viewMode !== "kanban" ? (
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <StatusBadge
              status={item.status}
              type={item.type}
              onChange={(next) => void handleInlineStatusChange(item, next)}
              testId={`card-status-${item.id}`}
            />
          </div>
        ) : (
          showSubStage && (
            <div className="flex items-center gap-1.5">
              <StatusBadge status={item.status} type={item.type} />
            </div>
          )
        )}

        {/* Campaign + Topic + Series + Linked badge */}
        <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
          {campaign && viewMode !== "chains" && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium bg-white/[0.05] border border-white/[0.1] text-slate-200 truncate max-w-full"
              title={`Цепочка: ${campaign.title}`}
            >
              <span
                className="h-1.5 w-1.5 rounded-full shrink-0"
                style={{ backgroundColor: campaign.color }}
              />
              <span className="truncate">
                {campaign.title}
                {item.campaignOrder ? ` · #${item.campaignOrder}` : ""}
              </span>
            </span>
          )}
          <CampaignRoleBadge role={item.campaignRole} />
          {item.type === "reel" && item.series?.trim() && (
            <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-300 bg-white/[0.05] border border-white/[0.08] px-1.5 py-0.5 rounded-md truncate max-w-full">
              🎬 {item.series.trim()}
            </span>
          )}
          {viewMode !== "topics" && topic && (
            <span className="text-slate-400 truncate max-w-full">
              {topic.emoji} {topic.title}
            </span>
          )}
          {related && (
            <span
              title={`Связано с: ${related.title}`}
              className="inline-flex items-center gap-1 text-blue-300 bg-blue-500/10 border border-blue-500/25 px-1.5 py-0.5 rounded-md truncate max-w-full"
            >
              <Link2 className="h-3 w-3 shrink-0" />
              <span className="truncate">
                {related.type === "tg"
                  ? "ТГ"
                  : related.type === "threads"
                    ? "Threads"
                    : related.type === "article"
                      ? "Статья"
                      : "Рилс"}
                : {related.title}
              </span>
            </span>
          )}
        </div>

        {/* Quick studio jump buttons */}
        <div
          className="pt-2 border-t border-[#1f304f] flex items-center gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          {item.type === "tg" ? (
            <button
              type="button"
              data-testid={`open-tg-${item.id}`}
              onClick={() => onOpenInStudio(item, "tg")}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#1b2b48] hover:bg-blue-600/80 text-slate-200 hover:text-white transition-colors cursor-pointer"
            >
              <Send className="h-3 w-3" />
              Открыть
            </button>
          ) : item.type === "threads" ? (
            <button
              type="button"
              data-testid={`open-threads-${item.id}`}
              onClick={() => onOpenInStudio(item, "threads")}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#1b2b48] hover:bg-emerald-600/80 text-slate-200 hover:text-white transition-colors cursor-pointer"
            >
              <AtSign className="h-3 w-3" />
              Открыть
            </button>
          ) : item.type === "article" ? (
            <button
              type="button"
              data-testid={`open-article-${item.id}`}
              onClick={() => onOpenInStudio(item, "articles")}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#1b2b48] hover:bg-teal-600/80 text-slate-200 hover:text-white transition-colors cursor-pointer"
            >
              <BookOpen className="h-3 w-3" />
              Открыть
            </button>
          ) : (
            <>
              <button
                type="button"
                data-testid={`open-script-${item.id}`}
                onClick={() => onOpenInStudio(item, "script")}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-[#1b2b48] hover:bg-violet-600/80 text-slate-200 hover:text-white transition-colors cursor-pointer"
              >
                <FileText className="h-3 w-3" />
                Сценарий
              </button>
              <button
                type="button"
                data-testid={`open-montage-${item.id}`}
                onClick={() => onOpenInStudio(item, "montage")}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-[#1b2b48] hover:bg-amber-500 text-slate-200 hover:text-slate-950 transition-colors cursor-pointer"
              >
                <Clapperboard className="h-3 w-3" />
                Монтаж
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  const todayKey = formatDateKey(today);

  return (
    <div
      data-testid="plan-page"
      className="h-full flex flex-col overflow-hidden bg-[#0b1222]"
    >
      {/* Page Header */}
      <header className="px-6 py-3.5 border-b border-[#1d2c4a] bg-[#0e172a] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-lg font-bold text-white tracking-tight">
            План{project ? ` · ${project.name}` : ""}
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            В работе:{" "}
            <strong className="text-slate-200">
              {items.length - publishedCount}
            </strong>{" "}
            • На неделе:{" "}
            <span className="text-amber-300 font-medium">
              {currentWeekCount}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <button
              type="button"
              data-testid="plan-sync-menu-btn"
              onClick={() => setShowSyncMenu((v) => !v)}
              title={lastSyncedAt ? "Синхронизация · обновлено" : "Синхронизация"}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium bg-[#15233d] hover:bg-[#1c2e4f] text-slate-300 border border-[#273a5e] cursor-pointer"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {showSyncMenu && (
              <div className="absolute right-0 mt-1.5 w-44 rounded-xl bg-[#131e33] border border-[#2a3f66] shadow-2xl p-1.5 z-40 space-y-1">
                <button
                  type="button"
                  data-testid="plan-import-btn"
                  disabled={syncBusy !== null}
                  onClick={() => {
                    setShowSyncMenu(false);
                    void handleImportJs();
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-slate-200 hover:bg-[#1c2e4f] disabled:opacity-50 cursor-pointer text-left"
                >
                  <Download className="h-3.5 w-3.5 text-blue-400" />
                  {syncBusy === "import" ? "Импорт..." : "Импорт"}
                </button>
                <button
                  type="button"
                  data-testid="plan-export-btn"
                  disabled={syncBusy !== null}
                  onClick={() => {
                    setShowSyncMenu(false);
                    void handleExportJs();
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-slate-200 hover:bg-[#1c2e4f] disabled:opacity-50 cursor-pointer text-left"
                >
                  <Upload className="h-3.5 w-3.5 text-emerald-400" />
                  {syncBusy === "export" ? "Экспорт..." : "Экспорт"}
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            data-testid="plan-new-item-btn"
            onClick={() => openCreateModal()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-sm cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Новая карточка
          </button>
        </div>
      </header>

      {/* Toast notification */}
      {toast && (
        <div
          className={`mx-6 mt-3 px-4 py-2 rounded-lg text-xs font-medium border shrink-0 ${
            toast.kind === "ok"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : "bg-rose-500/15 border-rose-500/35 text-rose-200"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Toolbar */}
      <div className="px-6 py-3 border-b border-[#192642] flex flex-wrap items-center justify-between gap-3 shrink-0 bg-[#0c1426]">
        {/* View mode toggle */}
        <div className="inline-flex items-center p-1 rounded-xl bg-[#131e33] border border-[#243657]">
          <button
            type="button"
            data-testid="plan-view-kanban"
            onClick={() => setViewMode("kanban")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              viewMode === "kanban"
                ? "bg-[#22355a] text-white shadow-sm"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Kanban className="h-3.5 w-3.5" />
            Канбан
          </button>
          <button
            type="button"
            data-testid="plan-view-chains"
            onClick={() => setViewMode("chains")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              viewMode === "chains"
                ? "bg-[#22355a] text-white shadow-sm"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            Цепочки
          </button>
          <button
            type="button"
            data-testid="plan-view-topics"
            onClick={() => setViewMode("topics")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              viewMode === "topics"
                ? "bg-[#22355a] text-white shadow-sm"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <FolderKanban className="h-3.5 w-3.5" />
            Столпы
          </button>
          <button
            type="button"
            data-testid="plan-view-calendar"
            onClick={() => setViewMode("calendar")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              viewMode === "calendar"
                ? "bg-[#22355a] text-white shadow-sm"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <CalendarIcon className="h-3.5 w-3.5" />
            Календарь
          </button>
        </div>

        {/* Filters */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Dynamic Channel pills */}
          <div className="inline-flex items-center rounded-lg bg-[#131e33] border border-[#243657] p-0.5 text-xs">
            <button
              type="button"
              data-testid="plan-filter-type-all"
              onClick={() => setTypeFilter("all")}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                typeFilter === "all"
                  ? "bg-blue-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Все
            </button>
            {enabledChannels.map((ch) => (
              <button
                key={ch}
                type="button"
                data-testid={`plan-filter-type-${ch}`}
                onClick={() => setTypeFilter(ch)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  typeFilter === ch
                    ? "bg-blue-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {CHANNEL_LABELS[ch]}
              </button>
            ))}
          </div>

          {/* Unified Funnel Balance pill */}
          {unifiedFunnel.total > 0 && (
            <div
              data-testid={
                typeFilter === "reel"
                  ? "reels-funnel-balance"
                  : "funnel-balance-pill"
              }
              title="Баланс воронки в работе: Охват / Доверие / Конверсия"
              className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-[#131e33] border border-[#243657] text-slate-300 tabular-nums"
            >
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                {typeFilter === "reel"
                  ? REEL_GOAL_SHORT.reach
                  : FUNNEL_STAGE_SHORT.awareness}{" "}
                {unifiedFunnel.awareness}
              </span>
              <span className="text-slate-600">·</span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-violet-400" />
                {FUNNEL_STAGE_SHORT.trust} {unifiedFunnel.trust}
              </span>
              <span className="text-slate-600">·</span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                {typeFilter === "reel"
                  ? REEL_GOAL_SHORT.convert
                  : FUNNEL_STAGE_SHORT.conversion}{" "}
                {unifiedFunnel.conversion}
              </span>
            </div>
          )}

          {/* Funnel stage filter */}
          <select
            data-testid="plan-filter-funnel"
            value={funnelFilter}
            onChange={(e) =>
              setFunnelFilter(e.target.value as "all" | FunnelStage)
            }
            className="studio-input px-2.5 py-1.5 text-xs"
          >
            <option value="all">Вся воронка</option>
            <option value="awareness">Охват</option>
            <option value="trust">Доверие</option>
            <option value="conversion">Конверсия</option>
          </select>

          {/* Campaign filter */}
          {campaigns.length > 0 && (
            <select
              data-testid="plan-filter-campaign"
              value={campaignFilter}
              onChange={(e) => setCampaignFilter(e.target.value)}
              className="studio-input px-2.5 py-1.5 text-xs max-w-44"
            >
              <option value="all">Все цепочки</option>
              <option value="__none__">Вне цепочек</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          )}

          {/* Hide Published toggle */}
          <button
            type="button"
            data-testid="plan-hide-published-toggle"
            onClick={() => setHidePublished((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              hidePublished
                ? "bg-[#1a2b4b] text-slate-200 border-[#314a78]"
                : "bg-[#131e33] text-slate-400 border-[#243657] hover:text-slate-200"
            }`}
          >
            {hidePublished ? (
              <EyeOff className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <Eye className="h-3.5 w-3.5 text-emerald-400" />
            )}
            {hidePublished
              ? `Архив (${publishedCount})`
              : `Скрыть архив (${publishedCount})`}
          </button>

          {/* Search */}
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              data-testid="plan-search-input"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск..."
              className="studio-input pl-8 pr-3 py-1.5 text-xs w-36 sm:w-44"
            />
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-auto p-5">
        {/* VIEW 1: KANBAN */}
        {viewMode === "kanban" && (
          <div
            data-testid="kanban-board"
            className="grid gap-3.5 h-full min-h-[480px] pb-2"
            style={{
              gridTemplateColumns: `repeat(${kanbanColumns.length}, minmax(240px, 1fr))`,
            }}
          >
            {kanbanColumns.map((col) => {
              const colItems = filteredItems.filter((i) =>
                col.statuses.includes(i.status),
              );
              const isDropTarget = dragOverColId === col.id;
              const isGroupedCol = col.statuses.length > 1;
              return (
                <div
                  key={col.id}
                  data-testid={`kanban-col-${col.id}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragOverColId !== col.id) setDragOverColId(col.id);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDragOverColId((curr) => (curr === col.id ? null : curr));
                    }
                  }}
                  onDrop={(e) => void handleDropOnColumn(e, col)}
                  className={`flex flex-col rounded-xl border overflow-hidden transition-colors min-w-0 ${
                    isDropTarget
                      ? "bg-[#14233f] border-amber-400/80 ring-1 ring-amber-400/35"
                      : "bg-[#0e182c] border-[#1d2d4b]"
                  }`}
                >
                  <div className="px-3.5 py-2.5 border-b border-[#1c2b47] flex items-center justify-between bg-[#111d35]">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-200">
                        {col.label}
                      </span>
                      <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-md bg-[#1c2c4a] text-slate-400 tabular-nums">
                        {colItems.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => openCreateModal()}
                      title="Добавить карточку"
                      className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1e2f50] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
                    {colItems.length === 0 ? (
                      <div
                        className={`text-center py-8 text-xs rounded-lg border border-dashed transition-colors ${
                          isDropTarget
                            ? "border-amber-400/60 text-amber-300 bg-amber-400/5"
                            : "border-transparent text-slate-600"
                        }`}
                      >
                        {isDropTarget ? `Перенести в «${col.label}»` : "Пусто"}
                      </div>
                    ) : (
                      <>
                        {colItems.map((item) => renderCard(item, isGroupedCol))}
                        {isDropTarget && (
                          <div className="rounded-lg border border-dashed border-amber-400/60 bg-amber-400/5 py-3 text-center text-[11px] font-medium text-amber-300">
                            Перенести в «{col.label}»
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* VIEW 2: CHAINS / CAMPAIGNS */}
        {viewMode === "chains" && (
          <div data-testid="chains-view" className="space-y-5 max-w-6xl mx-auto">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-300">
                Цепочки ({campaigns.length})
              </h2>
              {onOpenStrategy && (
                <button
                  type="button"
                  onClick={onOpenStrategy}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  Собрать цепочку
                </button>
              )}
            </div>

            {campaigns.map((camp) => {
              const campItems = filteredItems
                .filter((i) => i.campaignId === camp.id)
                .sort((a, b) => (a.campaignOrder ?? 999) - (b.campaignOrder ?? 999));
              return (
                <div
                  key={camp.id}
                  className="rounded-2xl border border-[#1e2f4f] bg-[#0e182c] overflow-hidden"
                >
                  <div className="px-4 py-3 border-b border-[#1c2b47] bg-[#111d35] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: camp.color }}
                      />
                      <h3 className="text-sm font-semibold text-white truncate">
                        {camp.title}
                      </h3>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[#1c2c4a] text-slate-300 tabular-nums">
                        {campItems.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => openCreateModal({ campaignId: camp.id })}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-[#1e3154] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Шаг
                    </button>
                  </div>

                  {campItems.length === 0 ? (
                    <div className="px-4 py-6 text-xs text-slate-500 text-center">
                      Пусто
                    </div>
                  ) : (
                    <div className="p-4 flex items-stretch gap-3 overflow-x-auto">
                      {campItems.map((item, idx) => (
                        <div key={item.id} className="flex items-center gap-2 shrink-0">
                          <div className="w-72">{renderCard(item)}</div>
                          {idx < campItems.length - 1 && (
                            <ArrowRight className="h-4 w-4 text-slate-600 shrink-0" />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Unassigned items */}
            {(() => {
              const orphans = filteredItems.filter((i) => !i.campaignId);
              if (orphans.length === 0) return null;
              return (
                <div className="rounded-2xl border border-[#1e2f4f] bg-[#0e182c] overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#1c2b47] bg-[#111d35] flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-300">
                        Вне цепочек
                      </h3>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[#1c2c4a] text-slate-400 tabular-nums">
                        {orphans.length}
                      </span>
                    </div>
                  </div>
                  <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                    {orphans.map((item) => renderCard(item))}
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* VIEW 3: PILLARS (TOPICS) */}
        {viewMode === "topics" && (
          <div data-testid="topics-view" className="space-y-5 max-w-6xl mx-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-300">
                Столпы ({topics.length})
              </h2>
              <button
                type="button"
                onClick={() => setShowNewTopic((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#15233d] hover:bg-[#1e3154] text-slate-200 border border-[#273a5e] cursor-pointer"
              >
                <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
                Новый столп
              </button>
            </div>

            {showNewTopic && (
              <form
                onSubmit={handleCreateTopic}
                className="studio-card p-4 flex flex-wrap items-center gap-2.5"
              >
                <input
                  type="text"
                  value={newTopicEmoji}
                  onChange={(e) => setNewTopicEmoji(e.target.value)}
                  className="studio-input w-14 px-2.5 py-1.5 text-center text-sm"
                  placeholder="📁"
                />
                <input
                  type="text"
                  value={newTopicTitle}
                  onChange={(e) => setNewTopicTitle(e.target.value)}
                  placeholder="Название столпа..."
                  className="studio-input flex-1 min-w-48 px-3 py-1.5 text-sm"
                  autoFocus
                />
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                >
                  Создать
                </button>
              </form>
            )}

            {topics.map((topic) => {
              const topicItems = filteredItems.filter((i) => i.topicId === topic.id);
              const isTopicTarget = dragOverTopicId === topic.id;
              return (
                <div
                  key={topic.id}
                  data-testid={`topic-folder-${topic.id}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragOverTopicId !== topic.id) setDragOverTopicId(topic.id);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDragOverTopicId((curr) => (curr === topic.id ? null : curr));
                    }
                  }}
                  onDrop={(e) => void handleDropOnTopic(e, topic.id)}
                  className={`rounded-2xl border overflow-hidden transition-colors ${
                    isTopicTarget
                      ? "bg-[#14233f] border-amber-400/80 ring-1 ring-amber-400/35"
                      : "bg-[#0e182c] border-[#1e2f4f]"
                  }`}
                >
                  <div className="px-4 py-3 border-b border-[#1c2b47] bg-[#111d35] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-base">{topic.emoji || "📁"}</span>
                      <h3 className="text-sm font-semibold text-white">
                        {topic.title}
                      </h3>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[#1c2c4a] text-slate-300 tabular-nums">
                        {topicItems.length}
                      </span>
                      {topic.targetShare != null && (
                        <span className="text-[11px] text-slate-400 tabular-nums">
                          цель {topic.targetShare}%
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => openCreateModal({ topicId: topic.id })}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-[#1e3154] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Добавить
                    </button>
                  </div>

                  {topicItems.length === 0 ? (
                    <div className="px-4 py-6 text-xs text-slate-500 text-center">
                      Пусто
                    </div>
                  ) : (
                    <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {topicItems.map((item) => renderCard(item))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* VIEW 4: CALENDAR */}
        {viewMode === "calendar" && (
          <div data-testid="calendar-view" className="max-w-6xl mx-auto space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (calMonth === 0) {
                      setCalMonth(11);
                      setCalYear((y) => y - 1);
                    } else {
                      setCalMonth((m) => m - 1);
                    }
                  }}
                  className="p-2 rounded-lg bg-[#131e33] hover:bg-[#1c2d4a] border border-[#243657] text-slate-300 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <h2 className="text-base font-bold text-white min-w-44 text-center">
                  {MONTH_NAMES_RU[calMonth]} {calYear}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    if (calMonth === 11) {
                      setCalMonth(0);
                      setCalYear((y) => y + 1);
                    } else {
                      setCalMonth((m) => m + 1);
                    }
                  }}
                  className="p-2 rounded-lg bg-[#131e33] hover:bg-[#1c2d4a] border border-[#243657] text-slate-300 cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCalYear(today.getFullYear());
                    setCalMonth(today.getMonth());
                  }}
                  className="ml-2 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#131e33] hover:bg-[#1c2d4a] border border-[#243657] text-slate-300 cursor-pointer"
                >
                  Сегодня
                </button>
              </div>

              {projects.length > 1 && (
                <div className="inline-flex items-center rounded-lg bg-[#131e33] border border-[#243657] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setCalendarAllProjects(false)}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      !calendarAllProjects
                        ? "bg-[#22355a] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Этот проект
                  </button>
                  <button
                    type="button"
                    data-testid="calendar-all-projects-btn"
                    onClick={() => setCalendarAllProjects(true)}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      calendarAllProjects
                        ? "bg-[#22355a] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Все проекты
                  </button>
                </div>
              )}
            </div>

            <div className="rounded-2xl overflow-hidden border border-[#243657] bg-[#0e182c]">
              <div className="grid grid-cols-7 bg-[#131e33] border-b border-[#243657]">
                {WEEKDAYS_RU.map((wd) => (
                  <div
                    key={wd}
                    className="py-2 text-center text-xs font-semibold text-slate-400"
                  >
                    {wd}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7 divide-x divide-y divide-[#1c2b47]">
                {calendarDays.map((day) => {
                  const key = formatDateKey(day);
                  const inCurrentMonth = day.getMonth() === calMonth;
                  const isToday = key === todayKey;
                  const dayItems = itemsByDate.get(key) ?? [];

                  return (
                    <div
                      key={key}
                      data-testid={`calendar-day-${key}`}
                      onClick={() => openCreateModal({ date: key })}
                      className={`min-h-28 p-2 transition-colors cursor-pointer hover:bg-[#15233e] ${
                        inCurrentMonth ? "bg-[#0e182c]" : "bg-[#0a1120]/80"
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1.5">
                        <span
                          className={`text-xs font-semibold w-6 h-6 rounded-full flex items-center justify-center tabular-nums ${
                            isToday
                              ? "bg-amber-500 text-slate-950"
                              : inCurrentMonth
                                ? "text-slate-300"
                                : "text-slate-600"
                          }`}
                        >
                          {day.getDate()}
                        </span>
                        {dayItems.length > 0 && (
                          <span className="text-[10px] text-slate-500">
                            {dayItems.length}
                          </span>
                        )}
                      </div>

                      <div className="space-y-1">
                        {dayItems.map((it) => {
                          const itemProject = calendarAllProjects
                            ? projectsById.get(it.projectId)
                            : undefined;
                          const pillClass =
                            it.type === "tg"
                              ? "bg-sky-500/15 border-sky-500/30 text-sky-200 hover:bg-sky-500/25"
                              : it.type === "threads"
                                ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-200 hover:bg-emerald-500/25"
                                : it.type === "article"
                                  ? it.platform === "habr"
                                    ? "bg-teal-500/15 border-teal-500/30 text-teal-200 hover:bg-teal-500/25"
                                    : "bg-rose-500/15 border-rose-500/30 text-rose-200 hover:bg-rose-500/25"
                                  : "bg-fuchsia-500/15 border-fuchsia-500/30 text-fuchsia-200 hover:bg-fuchsia-500/25";
                          const typeShort =
                            it.type === "tg"
                              ? "ТГ"
                              : it.type === "threads"
                                ? "Threads"
                                : it.type === "article"
                                  ? it.platform === "habr"
                                    ? "Habr"
                                    : "VC"
                                  : "Рилс";
                          return (
                            <div
                              key={it.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditModal(it);
                              }}
                              className={`px-1.5 py-1 rounded-md text-[11px] font-medium truncate border transition-colors ${pillClass}`}
                              title={`${it.title} (${CONTENT_STATUS_LABELS[it.status]})`}
                            >
                              {itemProject ? `${itemProject.emoji} ` : ""}
                              {typeShort} · {it.title}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      <ItemModal
        open={modalOpen}
        item={editingItem}
        projectId={project?.id}
        enabledChannels={enabledChannels}
        seriesPresets={project?.settings?.seriesPresets}
        campaigns={campaigns}
        defaultDate={defaultDate}
        defaultTopicId={defaultTopicId}
        defaultCampaignId={defaultCampaignId}
        topics={topics}
        allItems={items}
        onClose={() => setModalOpen(false)}
        onSave={handleSaveItem}
        onDelete={handleDeleteItem}
      />
    </div>
  );
}
