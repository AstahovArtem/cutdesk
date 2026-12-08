import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentBackgroundJob,
  ContentItem,
  ProviderStatus,
  Topic,
} from "@studio/shared";
import { api } from "./api/client";
import { CommandPalette } from "./components/CommandPalette";
import { Sidebar, type SidebarCounts, type StudioTab } from "./components/Sidebar";
import { ArticlesPage } from "./pages/ArticlesPage";
import { InboxPage } from "./pages/InboxPage";
import { PlanPage } from "./pages/PlanPage";
import { ReelsPage } from "./pages/ReelsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TgStudioPage } from "./pages/TgStudioPage";

function deriveReelSlug(item: ContentItem): string | null {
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

export function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>("plan");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [reelsStage, setReelsStage] = useState<"script" | "montage">("script");

  const [topics, setTopics] = useState<Topic[]>([]);
  const [items, setItems] = useState<ContentItem[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [inboxNewCount, setInboxNewCount] = useState<number>(0);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(
    null,
  );
  const [appVersion, setAppVersion] = useState<string>("1.0.0");
  const [backgroundJobs, setBackgroundJobs] = useState<AgentBackgroundJob[]>(
    [],
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [startupError, setStartupError] = useState<string | null>(null);
  const prevRunningIdsRef = useRef<Set<string>>(new Set());

  const refreshPlan = useCallback(async () => {
    try {
      const plan = await api.getPlan();
      setTopics(plan.topics);
      setItems(plan.items);
      setLastSyncedAt(plan.lastSyncedAt);
      setStartupError(null);
    } catch (err) {
      setStartupError(
        err instanceof Error
          ? err.message
          : "Не удалось подключиться к локальному серверу студии",
      );
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const status = await api.getAgentStatus();
      setProviderStatus(status);
    } catch {
      setProviderStatus({
        id: "antigravity-cli",
        name: "Antigravity CLI",
        installed: false,
        message: "Сервер недоступен",
      });
    }
  }, []);

  const refreshSecondaryCounts = useCallback(async () => {
    try {
      const inboxList = await api.getInbox().catch(() => null);
      if (inboxList) {
        setInboxNewCount(inboxList.filter((e) => e.status === "new").length);
      }
    } catch {
      // ignore optional count failures
    }
  }, []);

  const refreshBackgroundJobs = useCallback(async () => {
    try {
      const jobs = await api.getAgentJobs();
      setBackgroundJobs(jobs);

      const runningNow = new Set(
        jobs.filter((j) => j.status === "running").map((j) => j.id),
      );
      const finishedSomething = Array.from(prevRunningIdsRef.current).some(
        (id) => !runningNow.has(id),
      );
      prevRunningIdsRef.current = runningNow;
      if (finishedSomething) {
        void refreshPlan();
      }
    } catch {
      // ignore transient poll failures
    }
  }, [refreshPlan]);

  useEffect(() => {
    void refreshPlan();
    void refreshStatus();
    void refreshSecondaryCounts();
    void refreshBackgroundJobs();
    void api
      .getHealth()
      .then((h) => {
        if (h.version) setAppVersion(h.version);
      })
      .catch(() => {});
  }, [refreshPlan, refreshStatus, refreshSecondaryCounts, refreshBackgroundJobs]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshBackgroundJobs();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [refreshBackgroundJobs]);

  // Global Cmd+K Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleQuickCreate = useCallback(
    async (type: "tg" | "reel" | "article") => {
      try {
        const defaultTopicId =
          type === "article"
            ? topics.find((t) => t.id === "articles")?.id ||
              topics[0]?.id ||
              "general"
            : topics[0]?.id || "general";
        const created = await api.createItem({
          title:
            type === "tg"
              ? "Новый пост"
              : type === "article"
                ? "Новая статья"
                : "Новый рилс",
          type,
          topicId: defaultTopicId,
          status: type === "reel" ? "script" : "idea",
          role: type === "tg" ? "for_you" : null,
          format: type === "reel" ? "story" : null,
          platform: type === "article" ? "vc" : null,
          articleGoal: type === "article" ? "case" : null,
          hubs: type === "article" ? "ИИ" : "",
          body: "",
        });
        await refreshPlan();
        setSelectedItemId(created.id);
        if (type === "tg") {
          setActiveTab("tg");
        } else if (type === "article") {
          setActiveTab("articles");
        } else {
          setSelectedSlug(deriveReelSlug(created));
          setReelsStage("script");
          setActiveTab("reels");
        }
      } catch {
        // ignore
      }
    },
    [topics, refreshPlan],
  );

  const runningJobs = useMemo(
    () => backgroundJobs.filter((j) => j.status === "running"),
    [backgroundJobs],
  );

  const counts = useMemo<SidebarCounts>(() => {
    const activeItems = items.filter((i) => i.status !== "published");
    const tgCount = activeItems.filter((i) => i.type === "tg").length;
    const reelsCount = activeItems.filter((i) => i.type === "reel").length;
    const articlesCount = activeItems.filter((i) => i.type === "article").length;
    return {
      inbox: inboxNewCount,
      plan: activeItems.length,
      tg: tgCount,
      reels: reelsCount,
      articles: articlesCount,
    };
  }, [items, inboxNewCount]);

  const handleOpenInStudio = useCallback(
    (item: ContentItem, targetTab?: "tg" | "script" | "montage" | "articles") => {
      setSelectedItemId(item.id);
      if (targetTab === "articles" || item.type === "article") {
        setActiveTab("articles");
        return;
      }
      if (targetTab === "script") {
        setSelectedSlug(deriveReelSlug(item));
        setReelsStage("script");
        setActiveTab("reels");
        return;
      }
      if (targetTab === "montage") {
        setSelectedSlug(deriveReelSlug(item));
        setReelsStage("montage");
        setActiveTab("reels");
        return;
      }
      if (targetTab === "tg" || item.type === "tg") {
        setActiveTab("tg");
        return;
      }
      setSelectedSlug(deriveReelSlug(item));
      setReelsStage("script");
      setActiveTab("reels");
    },
    [],
  );

  const isElectron =
    typeof window !== "undefined" && Boolean(window.studioNative?.isElectron);

  const tabLabels: Record<StudioTab, string> = {
    inbox: "Инбокс",
    plan: "План",
    tg: "Telegram",
    reels: "Reels",
    articles: "Статьи",
    settings: "Настройки",
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[#0b1222] text-slate-100">
      {isElectron && (
        <header
          data-testid="mac-titlebar"
          className="h-9 shrink-0 w-full bg-[#0d172a] border-b border-[#1c2b47] flex items-center justify-center select-none px-24"
          style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
        >
          <span className="text-[11.5px] font-medium tracking-wide text-slate-400 pointer-events-none">
            Cutdeck <span className="text-slate-600 mx-1">·</span>{" "}
            <span className="text-slate-300">{tabLabels[activeTab]}</span>
          </span>
        </header>
      )}

      <div className="flex-1 min-h-0 flex overflow-hidden">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          if (tab === "inbox") {
            void refreshSecondaryCounts();
          }
        }}
        counts={counts}
        providerStatus={providerStatus}
        appVersion={appVersion}
        runningJobs={runningJobs}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenBackgroundJob={(job) => {
          const targetId = job.resultItemId || job.itemId;
          if (targetId) {
            setSelectedItemId(targetId);
          }
          if (
            job.kind === "tg_pipeline" ||
            job.kind === "tg_refine" ||
            job.kind === "tg_hooks"
          ) {
            setActiveTab("tg");
          } else if (
            job.kind === "article_pipeline" ||
            job.kind === "article_refine" ||
            job.kind === "article_titles" ||
            job.kind === "article_publish_meta" ||
            job.kind === "article_illustrations"
          ) {
            setActiveTab("articles");
          } else if (
            job.kind === "reel_script_pipeline" ||
            job.kind === "reel_script_refine" ||
            job.kind === "reel_script_hooks"
          ) {
            setReelsStage("script");
            setActiveTab("reels");
          } else if (job.kind === "repurpose") {
            const found = targetId
              ? items.find((i) => i.id === targetId)
              : undefined;
            if (found?.type === "tg") {
              setActiveTab("tg");
            } else {
              if (found) setSelectedSlug(deriveReelSlug(found));
              setReelsStage("script");
              setActiveTab("reels");
            }
          } else if (job.kind === "inbox") {
            setActiveTab("inbox");
          } else if (targetId) {
            const found = items.find((i) => i.id === targetId);
            if (found) {
              if (found.type === "tg") {
                setActiveTab("tg");
              } else {
                setSelectedSlug(deriveReelSlug(found));
                setReelsStage("script");
                setActiveTab("reels");
              }
            }
          }
        }}
      />

      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {startupError && (
          <div className="px-5 py-2.5 bg-rose-500/15 border-b border-rose-500/35 text-xs text-rose-200 flex items-center justify-between gap-3 shrink-0">
            <span>Ошибка подключения к серверу: {startupError}</span>
            <button
              type="button"
              onClick={() => {
                void refreshPlan();
                void refreshStatus();
                void refreshSecondaryCounts();
              }}
              className="px-2.5 py-1 rounded-md bg-rose-500/25 hover:bg-rose-500/35 text-white font-medium cursor-pointer"
            >
              Повторить
            </button>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-hidden">
          {activeTab === "plan" && (
            <PlanPage
              topics={topics}
              items={items}
              lastSyncedAt={lastSyncedAt}
              onRefreshPlan={refreshPlan}
              onOpenInStudio={handleOpenInStudio}
            />
          )}

          {activeTab === "inbox" && (
            <InboxPage
              topics={topics}
              items={items}
              onPlanChanged={refreshPlan}
              onOpenItem={(item) => handleOpenInStudio(item)}
              onInboxCountChange={setInboxNewCount}
            />
          )}

          {activeTab === "tg" && (
            <TgStudioPage
              topics={topics}
              items={items}
              selectedItemId={selectedItemId}
              onSelectItemId={setSelectedItemId}
              onRefreshPlan={refreshPlan}
              onOpenReelItem={(id: string) => {
                setSelectedItemId(id);
                setReelsStage("script");
                setActiveTab("reels");
              }}
              providerStatus={providerStatus}
              backgroundJobs={backgroundJobs}
              onRefreshJobs={refreshBackgroundJobs}
            />
          )}

          {activeTab === "reels" && (
            <ReelsPage
              topics={topics}
              items={items}
              selectedItemId={selectedItemId}
              initialStage={reelsStage}
              initialSlug={selectedSlug}
              onSelectItemId={setSelectedItemId}
              onRefreshPlan={refreshPlan}
              onOpenTgItem={(id: string) => {
                setSelectedItemId(id);
                setActiveTab("tg");
              }}
              providerStatus={providerStatus}
              backgroundJobs={backgroundJobs}
              onRefreshJobs={refreshBackgroundJobs}
            />
          )}

          {activeTab === "articles" && (
            <ArticlesPage
              topics={topics}
              items={items}
              selectedItemId={selectedItemId}
              onSelectItemId={setSelectedItemId}
              onRefreshPlan={refreshPlan}
              providerStatus={providerStatus}
              backgroundJobs={backgroundJobs}
              onRefreshJobs={refreshBackgroundJobs}
            />
          )}

          {activeTab === "settings" && (
            <SettingsPage
              onSettingsChanged={() => {
                void refreshStatus();
                void refreshPlan();
              }}
            />
          )}
        </div>
      </div>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={items}
        onSelectTab={(tab) => setActiveTab(tab)}
        onOpenItem={(item) => handleOpenInStudio(item)}
        onCreateQuick={(type) => void handleQuickCreate(type)}
      />
    </div>
  );
}

export default App;
