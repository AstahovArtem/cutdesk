import { useEffect, useMemo, useRef, useState } from "react";
import type { ContentItem, Project } from "@studio/shared";
import { CONTENT_STATUS_LABELS } from "@studio/shared";
import {
  AtSign,
  BookOpen,
  CalendarDays,
  Clapperboard,
  Compass,
  FolderKanban,
  Inbox,
  Plus,
  Search,
  Send,
  Settings,
} from "lucide-react";
import type { StudioTab } from "./Sidebar";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: ContentItem[];
  projects?: Project[];
  activeProjectId?: string;
  onSelectProject?: (projectId: string) => void;
  onSelectTab: (tab: StudioTab) => void;
  onOpenItem: (item: ContentItem) => void;
  onCreateQuick: (type: "tg" | "reel" | "article" | "threads") => void;
}

interface PaletteEntry {
  id: string;
  group: "Действия" | "Проекты" | "Разделы" | "Материалы";
  title: string;
  meta?: string;
  icon: typeof Search;
  accent?: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  items,
  projects = [],
  activeProjectId,
  onSelectProject,
  onSelectTab,
  onOpenItem,
  onCreateQuick,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    inputRef.current?.focus();
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onGlobalKeyDown);
    };
  }, [open, onClose]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const actions: PaletteEntry[] = [
      {
        id: "act-new-tg",
        group: "Действия",
        title: "Новый пост в Telegram",
        icon: Plus,
        accent: "text-blue-400",
        run: () => onCreateQuick("tg"),
      },
      {
        id: "act-new-threads",
        group: "Действия",
        title: "Новый пост в Threads",
        icon: Plus,
        accent: "text-emerald-400",
        run: () => onCreateQuick("threads"),
      },
      {
        id: "act-new-reel",
        group: "Действия",
        title: "Новый рилс",
        icon: Plus,
        accent: "text-amber-400",
        run: () => onCreateQuick("reel"),
      },
      {
        id: "act-new-article",
        group: "Действия",
        title: "Новая статья (Habr / VC.ru)",
        icon: Plus,
        accent: "text-teal-400",
        run: () => onCreateQuick("article"),
      },
    ];

    const projectEntries: PaletteEntry[] =
      onSelectProject && projects.length > 1
        ? projects.map((p) => ({
            id: `proj-${p.id}`,
            group: "Проекты" as const,
            title: `${p.emoji} ${p.name}`,
            meta: p.id === activeProjectId ? "Текущий" : "Переключить",
            icon: FolderKanban,
            accent: "text-amber-400",
            run: () => onSelectProject(p.id),
          }))
        : [];

    const tabs: PaletteEntry[] = [
      {
        id: "tab-strategy",
        group: "Разделы",
        title: "Стратегия",
        icon: Compass,
        accent: "text-amber-400",
        run: () => onSelectTab("strategy"),
      },
      {
        id: "tab-inbox",
        group: "Разделы",
        title: "Инбокс",
        icon: Inbox,
        run: () => onSelectTab("inbox"),
      },
      {
        id: "tab-plan",
        group: "Разделы",
        title: "План",
        icon: CalendarDays,
        run: () => onSelectTab("plan"),
      },
      {
        id: "tab-tg",
        group: "Разделы",
        title: "Telegram",
        icon: Send,
        run: () => onSelectTab("tg"),
      },
      {
        id: "tab-threads",
        group: "Разделы",
        title: "Threads",
        icon: AtSign,
        run: () => onSelectTab("threads"),
      },
      {
        id: "tab-reels",
        group: "Разделы",
        title: "Reels",
        icon: Clapperboard,
        run: () => onSelectTab("reels"),
      },
      {
        id: "tab-articles",
        group: "Разделы",
        title: "Статьи (Habr / VC.ru)",
        icon: BookOpen,
        run: () => onSelectTab("articles"),
      },
      {
        id: "tab-settings",
        group: "Разделы",
        title: "Настройки",
        icon: Settings,
        run: () => onSelectTab("settings"),
      },
    ];

    const materialEntries: PaletteEntry[] = items
      .slice()
      .sort((a, b) => {
        const aPub = a.status === "published" ? 1 : 0;
        const bPub = b.status === "published" ? 1 : 0;
        if (aPub !== bPub) return aPub - bPub;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .map((item) => ({
        id: `item-${item.id}`,
        group: "Материалы" as const,
        title: item.title,
        meta: `${
          item.type === "tg"
            ? "ТГ"
            : item.type === "threads"
              ? "Threads"
              : item.type === "article"
                ? item.platform === "habr"
                  ? "Habr"
                  : "VC.ru"
                : "Рилс"
        } · ${CONTENT_STATUS_LABELS[item.status]}`,
        icon:
          item.type === "tg"
            ? Send
            : item.type === "threads"
              ? AtSign
              : item.type === "article"
                ? BookOpen
                : Clapperboard,
        accent:
          item.type === "tg"
            ? "text-sky-400"
            : item.type === "threads"
              ? "text-emerald-400"
              : item.type === "article"
                ? item.platform === "habr"
                  ? "text-teal-400"
                  : "text-rose-400"
                : "text-violet-400",
        run: () => onOpenItem(item),
      }));

    return [...actions, ...projectEntries, ...tabs, ...materialEntries];
  }, [items, projects, activeProjectId, onSelectProject, onSelectTab, onOpenItem, onCreateQuick]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries.slice(0, 14);
    return entries
      .filter(
        (e) =>
          e.title.toLowerCase().includes(q) ||
          (e.meta && e.meta.toLowerCase().includes(q)),
      )
      .slice(0, 16);
  }, [entries, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const execute = (entry?: PaletteEntry) => {
    if (!entry) return;
    onClose();
    entry.run();
  };

  return (
    <div
      data-testid="command-palette"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 backdrop-blur-sm pt-[14vh] px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-white/[0.1] bg-[#0f172a] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-white/[0.08]">
          <Search className="h-4 w-4 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            data-testid="command-palette-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                execute(filtered[activeIndex]);
              }
            }}
            placeholder="Перейти к посту, разделу или действию..."
            className="flex-1 bg-transparent text-sm text-white placeholder:text-slate-500 outline-none"
          />
          <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-400">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              Ничего не найдено
            </div>
          ) : (
            filtered.map((entry, idx) => {
              const Icon = entry.icon;
              const isActive = idx === activeIndex;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(entry)}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left transition-colors cursor-pointer ${
                    isActive
                      ? "bg-[#1c2b47] text-white"
                      : "text-slate-300 hover:bg-[#152238]"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${entry.accent || "text-slate-400"}`}
                    />
                    <span className="text-xs font-medium truncate">
                      {entry.title}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-500 shrink-0">
                    {entry.meta || entry.group}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
