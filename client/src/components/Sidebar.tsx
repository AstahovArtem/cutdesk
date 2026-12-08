import type { AgentBackgroundJob, ProviderStatus } from "@studio/shared";
import {
  BookOpen,
  CalendarDays,
  Clapperboard,
  Inbox,
  Loader2,
  Search,
  Send,
  Settings,
  Sparkles,
} from "lucide-react";

export type StudioTab = "inbox" | "plan" | "tg" | "reels" | "articles" | "settings";

export interface SidebarCounts {
  inbox: number;
  plan: number;
  tg: number;
  reels: number;
  articles: number;
}

interface SidebarProps {
  activeTab: StudioTab;
  onSelectTab: (tab: StudioTab) => void;
  counts: SidebarCounts;
  providerStatus: ProviderStatus | null;
  appVersion?: string;
  runningJobs?: AgentBackgroundJob[];
  onOpenBackgroundJob?: (job: AgentBackgroundJob) => void;
  onOpenPalette?: () => void;
}

const NAV_ITEMS: Array<{
  id: StudioTab;
  label: string;
  icon: typeof CalendarDays;
  countKey?: keyof SidebarCounts;
}> = [
  { id: "inbox", label: "Инбокс", icon: Inbox, countKey: "inbox" },
  { id: "plan", label: "План", icon: CalendarDays, countKey: "plan" },
  { id: "tg", label: "Telegram", icon: Send, countKey: "tg" },
  { id: "reels", label: "Reels", icon: Clapperboard, countKey: "reels" },
  { id: "articles", label: "Статьи", icon: BookOpen, countKey: "articles" },
  { id: "settings", label: "Настройки", icon: Settings },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  counts,
  providerStatus,
  appVersion = "1.0.0",
  runningJobs = [],
  onOpenBackgroundJob,
  onOpenPalette,
}: SidebarProps) {
  const aiOnline = providerStatus?.installed ?? false;

  return (
    <aside
      data-testid="studio-sidebar"
      className="w-60 shrink-0 h-full bg-[#0d172a] border-r border-[#1e2f4d] flex flex-col select-none"
    >
      {/* Brand header */}
      <div className="px-4 pt-4 pb-3 border-b border-white/[0.07] space-y-3">
        <div className="flex items-center gap-2.5 px-1">
          <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 font-black text-sm flex items-center justify-center shadow-lg shadow-amber-500/20">
            C
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-wider text-white leading-tight">
              CUTDECK
            </div>
            <div className="text-[10px] font-medium tracking-[0.14em] text-slate-500 uppercase">
              Контент-студия
            </div>
          </div>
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
      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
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
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-[13.5px] font-medium transition-all cursor-pointer ${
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
        })}
      </nav>

      {/* Bottom Background Jobs + AI Status + Version footer */}
      <div className="px-3.5 py-3.5 border-t border-[#1c2b47] space-y-2">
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
