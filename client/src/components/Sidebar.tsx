import { useEffect, useRef, useState } from "react";
import type {
  AgentBackgroundJob,
  ContentType,
  Project,
  ProviderStatus,
} from "@studio/shared";
import {
  AtSign,
  BookOpen,
  CalendarDays,
  Check,
  ChevronsUpDown,
  Clapperboard,
  Compass,
  Inbox,
  Loader2,
  Plus,
  Search,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";

export type StudioTab =
  | "strategy"
  | "inbox"
  | "plan"
  | "tg"
  | "threads"
  | "reels"
  | "articles"
  | "settings";

export interface SidebarCounts {
  strategy: number;
  inbox: number;
  plan: number;
  tg: number;
  threads: number;
  reels: number;
  articles: number;
}

interface SidebarProps {
  activeTab: StudioTab;
  onSelectTab: (tab: StudioTab) => void;
  projects: Project[];
  activeProject: Project | null;
  onSelectProject: (projectId: string) => void;
  onCreateProject: () => void;
  onEditActiveProject: () => void;
  counts: SidebarCounts;
  providerStatus: ProviderStatus | null;
  appVersion?: string;
  runningJobs?: AgentBackgroundJob[];
  onOpenBackgroundJob?: (job: AgentBackgroundJob) => void;
  onOpenPalette?: () => void;
}

const CORE_NAV_ITEMS: Array<{
  id: StudioTab;
  label: string;
  icon: typeof CalendarDays;
  countKey?: keyof SidebarCounts;
}> = [
  { id: "strategy", label: "Стратегия", icon: Compass, countKey: "strategy" },
  { id: "inbox", label: "Инбокс", icon: Inbox, countKey: "inbox" },
  { id: "plan", label: "План", icon: CalendarDays, countKey: "plan" },
];

const CHANNEL_NAV_ITEMS: Array<{
  id: StudioTab;
  channel: ContentType;
  label: string;
  icon: typeof Send;
  countKey: keyof SidebarCounts;
}> = [
  { id: "tg", channel: "tg", label: "Telegram", icon: Send, countKey: "tg" },
  { id: "threads", channel: "threads", label: "Threads", icon: AtSign, countKey: "threads" },
  { id: "reels", channel: "reel", label: "Reels", icon: Clapperboard, countKey: "reels" },
  { id: "articles", channel: "article", label: "Статьи", icon: BookOpen, countKey: "articles" },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  projects,
  activeProject,
  onSelectProject,
  onCreateProject,
  onEditActiveProject,
  counts,
  providerStatus,
  appVersion = "1.0.0",
  runningJobs = [],
  onOpenBackgroundJob,
  onOpenPalette,
}: SidebarProps) {
  const aiOnline = providerStatus?.installed ?? false;
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!switcherOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [switcherOpen]);

  const enabledChannels = activeProject?.enabledChannels ?? ["tg", "threads", "reel", "article"];
  const visibleChannels = CHANNEL_NAV_ITEMS.filter((item) =>
    enabledChannels.includes(item.channel),
  );

  const renderNavButton = (item: {
    id: StudioTab;
    label: string;
    icon: typeof CalendarDays;
    countKey?: keyof SidebarCounts;
  }) => {
    const Icon = item.icon;
    const isActive = activeTab === item.id;
    const badgeValue =
      item.countKey !== undefined ? counts[item.countKey] : undefined;

    return (
      <button
        key={item.id}
        type="button"
        data-testid={`nav-${item.id}`}
        onClick={() => onSelectTab(item.id)}
        className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-[13.5px] font-medium transition-all cursor-pointer ${
          isActive
            ? "bg-[#1a2b4b] text-white shadow-sm ring-1 ring-[#304b7a]"
            : "text-slate-300/85 hover:bg-[#13213b] hover:text-white"
        }`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Icon
            className={`h-4 w-4 shrink-0 ${
              isActive ? "text-amber-400" : "text-slate-400"
            }`}
          />
          <span className="truncate">{item.label}</span>
        </span>
        {badgeValue !== undefined && badgeValue > 0 && (
          <span
            data-testid={`nav-count-${item.id}`}
            className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-md tabular-nums ${
              isActive
                ? "bg-amber-400/20 text-amber-300"
                : "bg-[#162440] text-slate-400"
            }`}
          >
            {badgeValue}
          </span>
        )}
      </button>
    );
  };

  return (
    <aside
      data-testid="studio-sidebar"
      className="w-60 shrink-0 h-full bg-[#0d172a] border-r border-[#1e2f4d] flex flex-col select-none"
    >
      {/* Project Switcher Header */}
      <div className="px-3.5 pt-3.5 pb-3 border-b border-white/[0.07] space-y-2.5">
        <div ref={switcherRef} className="relative">
          <button
            type="button"
            data-testid="project-switcher-btn"
            onClick={() => setSwitcherOpen((v) => !v)}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] transition-colors cursor-pointer text-left"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <span
                className="h-7 w-7 rounded-lg flex items-center justify-center text-sm shrink-0 shadow-sm"
                style={{
                  backgroundColor: `${activeProject?.color || "#f59e0b"}24`,
                  border: `1px solid ${activeProject?.color || "#f59e0b"}55`,
                }}
              >
                {activeProject?.emoji || "🚀"}
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-bold text-white truncate leading-tight">
                  {activeProject?.name || "Cutdeck"}
                </span>
                <span className="block text-[10px] text-slate-400 truncate mt-0.5">
                  {enabledChannels.length}{" "}
                  {enabledChannels.length === 1 ? "канал" : "канала"}
                </span>
              </span>
            </span>
            <ChevronsUpDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
          </button>

          {switcherOpen && (
            <div
              data-testid="project-switcher-menu"
              className="absolute left-0 right-0 mt-1.5 rounded-xl bg-[#111c33] border border-[#2a3f66] shadow-2xl p-1.5 z-50 space-y-1"
            >
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Проекты
              </div>
              {projects.map((p, idx) => {
                const selected = p.id === activeProject?.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`project-option-${p.id}`}
                    onClick={() => {
                      setSwitcherOpen(false);
                      onSelectProject(p.id);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs transition-colors cursor-pointer text-left ${
                      selected
                        ? "bg-[#1c2e4f] text-white font-semibold"
                        : "text-slate-300 hover:bg-white/[0.06] hover:text-white"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: p.color || "#f59e0b" }}
                      />
                      <span className="shrink-0">{p.emoji}</span>
                      <span className="truncate">{p.name}</span>
                    </span>
                    <span className="flex items-center gap-1 shrink-0">
                      {idx < 9 && (
                        <kbd className="text-[10px] font-mono text-slate-500">
                          ⌘{idx + 1}
                        </kbd>
                      )}
                      {selected && <Check className="h-3.5 w-3.5 text-amber-400" />}
                    </span>
                  </button>
                );
              })}

              <div className="border-t border-white/[0.08] pt-1 mt-1 space-y-0.5">
                {activeProject && (
                  <button
                    type="button"
                    data-testid="project-edit-active-btn"
                    onClick={() => {
                      setSwitcherOpen(false);
                      onEditActiveProject();
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-white/[0.06] hover:text-white cursor-pointer text-left"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
                    Настроить проект
                  </button>
                )}
                <button
                  type="button"
                  data-testid="project-create-btn"
                  onClick={() => {
                    setSwitcherOpen(false);
                    onCreateProject();
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs font-medium text-amber-300 hover:bg-amber-500/10 cursor-pointer text-left"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Новый проект
                </button>
              </div>
            </div>
          )}
        </div>

        {onOpenPalette && (
          <button
            type="button"
            data-testid="sidebar-cmdk-btn"
            onClick={onOpenPalette}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.07] text-xs text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <Search className="h-3.5 w-3.5" />
              Поиск...
            </span>
            <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-400">
              ⌘K
            </kbd>
          </button>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-3.5 space-y-4 overflow-y-auto">
        <div className="space-y-1">
          {CORE_NAV_ITEMS.map((item) => renderNavButton(item))}
        </div>

        <div className="space-y-1">
          <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            Каналы
          </div>
          {visibleChannels.map((item) => renderNavButton(item))}
        </div>

        <div className="pt-2 border-t border-white/[0.06]">
          {renderNavButton({
            id: "settings",
            label: "Настройки",
            icon: Settings,
          })}
        </div>
      </nav>

      {/* Bottom Background Jobs + AI Status + Version footer */}
      <div className="px-3.5 py-3 border-t border-[#1c2b47] space-y-2">
        {runningJobs.length > 0 && (
          <button
            type="button"
            data-testid="sidebar-bg-jobs"
            onClick={() => onOpenBackgroundJob?.(runningJobs[0])}
            className="w-full px-3 py-2 rounded-lg bg-amber-500/10 hover:bg-amber-500/15 border border-amber-400/35 text-left transition-colors cursor-pointer space-y-0.5"
          >
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-300">
              <Loader2 className="h-3 w-3 animate-spin shrink-0" />
              <span className="truncate">
                ИИ в фоне ({runningJobs.length})
              </span>
            </div>
            <div className="text-[10.5px] text-amber-200/80 truncate">
              {runningJobs[0].stage || runningJobs[0].label}
            </div>
          </button>
        )}

        <button
          type="button"
          data-testid="ai-status-pill"
          onClick={() => onSelectTab("settings")}
          title={providerStatus?.message || "Проверка статуса ИИ-провайдера"}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#121f38] hover:bg-[#172745] border border-[#243657] transition-colors cursor-pointer text-left"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Sparkles
              className={`h-3.5 w-3.5 shrink-0 ${
                aiOnline ? "text-emerald-400" : "text-amber-400"
              }`}
            />
            <span className="text-xs font-medium text-slate-200 truncate">
              ИИ-движок
            </span>
          </span>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full ${
              providerStatus === null
                ? "bg-slate-700/70 text-slate-300"
                : aiOnline
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                  : "bg-rose-500/15 text-rose-300 border border-rose-500/30"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                providerStatus === null
                  ? "bg-slate-400"
                  : aiOnline
                    ? "bg-emerald-400"
                    : "bg-rose-400"
              }`}
            />
            {providerStatus === null
              ? "..."
              : aiOnline
                ? "онлайн"
                : "оффлайн"}
          </span>
        </button>

        <div data-testid="app-version" className="px-1 text-[10.5px] text-slate-500 text-center tabular-nums">
          Cutdeck v{appVersion}
        </div>
      </div>
    </aside>
  );
}
