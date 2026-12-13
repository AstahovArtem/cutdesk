import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentBackgroundJob,
  Campaign,
  ContentItem,
  ContentMetric,
  CreateProjectInput,
  Project,
  ProjectGoal,
  ProviderStatus,
  Topic,
  UpdateProjectInput,
} from "@studio/shared";
import { DEFAULT_PROJECT_ID } from "@studio/shared";
import { api } from "./api/client";
import { CommandPalette } from "./components/CommandPalette";
import { ProjectModal } from "./components/ProjectModal";
import { Sidebar, type SidebarCounts, type StudioTab } from "./components/Sidebar";
import { ArticlesPage } from "./pages/ArticlesPage";
import { InboxPage } from "./pages/InboxPage";
import { PlanPage } from "./pages/PlanPage";
import { ReelsPage } from "./pages/ReelsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StrategyPage } from "./pages/StrategyPage";
import { TgStudioPage } from "./pages/TgStudioPage";
import { ThreadsStudioPage } from "./pages/ThreadsStudioPage";
import { initUiAnalytics, trackScreenView } from "./utils/uiAnalytics";

const ACTIVE_PROJECT_STORAGE_KEY = "cutdeck.activeProjectId";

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

  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY) || DEFAULT_PROJECT_ID;
    } catch {
      return DEFAULT_PROJECT_ID;
    }
  });
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);

  const [topics, setTopics] = useState<Topic[]>([]);
  const [items, setItems] = useState<ContentItem[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [goals, setGoals] = useState<ProjectGoal[]>([]);
  const [metrics, setMetrics] = useState<ContentMetric[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [inboxNewCount, setInboxNewCount] = useState<number>(0);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [appVersion, setAppVersion] = useState<string>("1.0.0");
  const [backgroundJobs, setBackgroundJobs] = useState<AgentBackgroundJob[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [startupError, setStartupError] = useState<string | null>(null);
  const prevRunningIdsRef = useRef<Set<string>>(new Set());

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null,
    [projects, activeProjectId],
  );

  const effectiveProjectId = activeProject?.id ?? activeProjectId ?? DEFAULT_PROJECT_ID;

  const handleSelectProject = useCallback((projectId: string) => {
    setActiveProjectId(projectId);
    setSelectedItemId(null);
    setSelectedSlug(null);
    try {
      window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, projectId);
    } catch {
      // ignore
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      const list = await api.getProjects();
      setProjects(list);
      if (list.length > 0 && !list.some((p) => p.id === activeProjectId)) {
        const nextId = list[0].id;
        setActiveProjectId(nextId);
        try {
          window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, nextId);
        } catch {
          // ignore
        }
      }
    } catch {
      // handled by refreshPlan startupError
    }
  }, [activeProjectId]);

  const refreshPlan = useCallback(async () => {
    try {
      const [plan, campList, goalList, metricList] = await Promise.all([
        api.getPlan(effectiveProjectId),
        api.getCampaigns(effectiveProjectId).catch(() => [] as Campaign[]),
        api.getProjectGoals(effectiveProjectId).catch(() => [] as ProjectGoal[]),
        api.getMetrics(effectiveProjectId).catch(() => [] as ContentMetric[]),
      ]);
      setTopics(plan.topics);
      setItems(plan.items);
      setLastSyncedAt(plan.lastSyncedAt);
      setCampaigns(campList);
      setGoals(goalList);
      setMetrics(metricList);
      setStartupError(null);
    } catch (err) {
      setStartupError(
        err instanceof Error
          ? err.message
          : "Не удалось подключиться к локальному серверу студии",
      );
    }
  }, [effectiveProjectId]);

  const refreshAll = useCallback(async () => {
    await refreshProjects();
    await refreshPlan();
  }, [refreshProjects, refreshPlan]);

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
      const inboxList = await api.getInbox(effectiveProjectId).catch(() => null);
      if (inboxList) {
        setInboxNewCount(inboxList.filter((e) => e.status === "new").length);
      }
    } catch {
      // ignore
    }
  }, [effectiveProjectId]);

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
      // ignore
    }
  }, [refreshPlan]);

  useEffect(() => {
    return initUiAnalytics();
  }, []);

  useEffect(() => {
    trackScreenView(activeTab, activeTab === "reels" ? reelsStage : undefined);
  }, [activeTab, reelsStage]);

  useEffect(() => {
    void refreshProjects();
    void refreshStatus();
    void refreshBackgroundJobs();
    void api
      .getHealth()
      .then((h) => {
        if (h.version) setAppVersion(h.version);
      })
      .catch(() => {});
  }, [refreshProjects, refreshStatus, refreshBackgroundJobs]);

  useEffect(() => {
    void refreshPlan();
    void refreshSecondaryCounts();
  }, [refreshPlan, refreshSecondaryCounts]);

  // If user switches to a project where active channel tab is disabled, fall back to Plan
  useEffect(() => {
    if (!activeProject) return;
    const ch = activeProject.enabledChannels;
    if (
      (activeTab === "tg" && !ch.includes("tg")) ||
      (activeTab === "threads" && !ch.includes("threads")) ||
      (activeTab === "reels" && !ch.includes("reel")) ||
      (activeTab === "articles" && !ch.includes("article"))
    ) {
      setActiveTab("plan");
    }
  }, [activeProject, activeTab]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshBackgroundJobs();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [refreshBackgroundJobs]);

  // Global Cmd+K Command Palette & Cmd+1..9 Project Switcher
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (projects[idx]) {
          e.preventDefault();
          handleSelectProject(projects[idx].id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [projects, handleSelectProject]);

  const handleSaveProject = async (
    payload: CreateProjectInput | UpdateProjectInput,
    existingId?: string,
  ) => {
    if (existingId) {
      await api.updateProject(existingId, payload as UpdateProjectInput);
      await refreshAll();
    } else {
      const created = await api.createProject(payload as CreateProjectInput);
      await refreshProjects();
      handleSelectProject(created.id);
      setActiveTab("strategy");
    }
  };

  const handleDeleteProject = async (id: string) => {
    await api.deleteProject(id);
    const updated = await api.getProjects();
    setProjects(updated);
    if (updated[0]) {
      handleSelectProject(updated[0].id);
    }
  };

  const handleQuickCreate = useCallback(
    async (type: "tg" | "reel" | "article" | "threads") => {
      try {
        const defaultTopicId =
          type === "article"
            ? topics.find((t) => t.id === "articles")?.id ||
              topics[0]?.id ||
              "general"
            : topics[0]?.id || "general";
        const created = await api.createItem({
          projectId: effectiveProjectId,
          title:
            type === "tg"
              ? "Новый пост"
              : type === "threads"
                ? "Новый пост в Threads"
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
          threadsGoal: type === "threads" ? "reach" : null,
          threadsFormat: type === "threads" ? "single" : null,
          body: "",
        });
        await refreshPlan();
        setSelectedItemId(created.id);
        if (type === "tg") {
          setActiveTab("tg");
        } else if (type === "threads") {
          setActiveTab("threads");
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
    [topics, effectiveProjectId, refreshPlan],
  );

  const runningJobs = useMemo(
    () => backgroundJobs.filter((j) => j.status === "running"),
    [backgroundJobs],
  );

  const counts = useMemo<SidebarCounts>(() => {
    const activeItems = items.filter((i) => i.status !== "published");
    const plannedActiveItems = activeItems.filter((i) => i.inPlan !== false);
    const tgCount = activeItems.filter((i) => i.type === "tg").length;
    const threadsCount = activeItems.filter((i) => i.type === "threads").length;
    const reelsCount = activeItems.filter((i) => i.type === "reel").length;
    const articlesCount = activeItems.filter((i) => i.type === "article").length;
    const activeChains = campaigns.filter(
      (c) => c.status === "active" || c.status === "draft",
    ).length;
    return {
      strategy: activeChains,
      inbox: inboxNewCount,
      plan: plannedActiveItems.length,
      tg: tgCount,
      threads: threadsCount,
      reels: reelsCount,
      articles: articlesCount,
    };
  }, [items, campaigns, inboxNewCount]);

  const handleOpenInStudio = useCallback(
    (item: ContentItem, targetTab?: "tg" | "threads" | "script" | "montage" | "articles") => {
      setSelectedItemId(item.id);
      if (targetTab === "articles" || item.type === "article") {
        setActiveTab("articles");
        return;
      }
      if (targetTab === "threads" || item.type === "threads") {
        setActiveTab("threads");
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
    strategy: "Стратегия",
    inbox: "Инбокс",
    plan: "План",
    tg: "Telegram",
    threads: "Threads",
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
          <span className="text-[11.5px] font-medium tracking-wide text-slate-400 pointer-events-none inline-flex items-center gap-1.5">
            <span>Cutdeck</span>
            {activeProject && (
              <>
                <span className="text-slate-600">·</span>
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: activeProject.color }}
                />
                <span className="text-slate-200">{activeProject.name}</span>
              </>
            )}
            <span className="text-slate-600">·</span>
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
          projects={projects}
          activeProject={activeProject}
          onSelectProject={handleSelectProject}
          onCreateProject={() => {
            setEditingProject(null);
            setProjectModalOpen(true);
          }}
          onEditActiveProject={() => {
            if (activeProject) {
              setEditingProject(activeProject);
              setProjectModalOpen(true);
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
              job.kind === "threads_pipeline" ||
              job.kind === "threads_refine" ||
              job.kind === "threads_hooks" ||
              job.kind === "threads_replies"
            ) {
              setActiveTab("threads");
            } else if (
              job.kind === "article_pipeline" ||
              job.kind === "article_refine" ||
              job.kind === "article_titles" ||
              job.kind === "article_publish_meta" ||
              job.kind === "article_illustrations"
            ) {
              setActiveTab("articles");
            } else if (
              job.kind === "reel_auto_produce" ||
              job.kind === "reel_analyze" ||
              job.kind === "reel_compose"
            ) {
              if (job.reelSlug) {
                setSelectedSlug(job.reelSlug);
              }
              setReelsStage("montage");
              setActiveTab("reels");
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
              } else if (found?.type === "threads") {
                setActiveTab("threads");
              } else {
                if (found) setSelectedSlug(deriveReelSlug(found));
                setReelsStage("script");
                setActiveTab("reels");
              }
            } else if (job.kind === "inbox") {
              setActiveTab("inbox");
            } else if (
              job.kind === "strategy_chain" ||
              job.kind === "strategy_review"
            ) {
              setActiveTab("strategy");
            } else if (targetId) {
              const found = items.find((i) => i.id === targetId);
              if (found) {
                if (found.type === "tg") {
                  setActiveTab("tg");
                } else if (found.type === "threads") {
                  setActiveTab("threads");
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
                  void refreshAll();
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
            {activeTab === "strategy" && activeProject && (
              <StrategyPage
                project={activeProject}
                topics={topics}
                items={items}
                campaigns={campaigns}
                goals={goals}
                metrics={metrics}
                onRefreshAll={refreshAll}
                onEditProject={() => {
                  setEditingProject(activeProject);
                  setProjectModalOpen(true);
                }}
                onOpenItem={(item) => handleOpenInStudio(item)}
              />
            )}

            {activeTab === "plan" && (
              <PlanPage
                project={activeProject}
                projects={projects}
                topics={topics}
                items={items.filter((i) => i.inPlan !== false)}
                campaigns={campaigns}
                lastSyncedAt={lastSyncedAt}
                onRefreshPlan={refreshPlan}
                onOpenInStudio={handleOpenInStudio}
                onOpenStrategy={() => setActiveTab("strategy")}
              />
            )}

            {activeTab === "inbox" && (
              <InboxPage
                projectId={effectiveProjectId}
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
                onOpenThreadsItem={(id: string) => {
                  setSelectedItemId(id);
                  setActiveTab("threads");
                }}
                providerStatus={providerStatus}
                backgroundJobs={backgroundJobs}
                onRefreshJobs={refreshBackgroundJobs}
              />
            )}

            {activeTab === "threads" && (
              <ThreadsStudioPage
                projectId={effectiveProjectId}
                topics={topics}
                items={items}
                selectedItemId={selectedItemId}
                onSelectItemId={setSelectedItemId}
                onRefreshPlan={refreshPlan}
                onOpenTgItem={(id: string) => {
                  setSelectedItemId(id);
                  setActiveTab("tg");
                }}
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
                projectId={effectiveProjectId}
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
                projectId={effectiveProjectId}
                onSettingsChanged={() => {
                  void refreshStatus();
                  void refreshAll();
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
        projects={projects}
        activeProjectId={effectiveProjectId}
        onSelectProject={handleSelectProject}
        onSelectTab={(tab) => setActiveTab(tab)}
        onOpenItem={(item) => handleOpenInStudio(item)}
        onCreateQuick={(type) => void handleQuickCreate(type)}
      />

      <ProjectModal
        open={projectModalOpen}
        project={editingProject}
        canDelete={projects.length > 1}
        onClose={() => setProjectModalOpen(false)}
        onSave={handleSaveProject}
        onDelete={handleDeleteProject}
      />
    </div>
  );
}

export default App;
