import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Campaign,
  ChatSession,
  ContentItem,
  ContentMetric,
  ContentMetricRating,
  FunnelStage,
  Project,
  ProjectGoal,
  ProposedCampaign,
  StrategySummary,
  Topic,
} from "@studio/shared";
import {
  CAMPAIGN_STATUS_LABELS,
  CHANNEL_LABELS,
  CONTENT_METRIC_RATING_LABELS,
  FUNNEL_STAGE_LABELS,
  inferFunnelStage,
} from "@studio/shared";
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Check,
  Compass,
  GitBranch,
  Loader2,
  Plus,
  Send,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  Wand2,
} from "lucide-react";
import { api } from "../api/client";
import {
  CampaignRoleBadge,
  FunnelStageBadge,
  StatusBadge,
  TypeBadge,
} from "../components/StatusBadge";

type StrategySubTab = "overview" | "chains" | "ai" | "metrics";

interface StrategyPageProps {
  project: Project;
  topics: Topic[];
  items: ContentItem[];
  campaigns: Campaign[];
  goals: ProjectGoal[];
  metrics: ContentMetric[];
  onRefreshAll: () => Promise<void>;
  onEditProject: () => void;
  onOpenItem: (item: ContentItem) => void;
}

const CAMPAIGN_COLORS = [
  "#6366f1",
  "#f59e0b",
  "#10b981",
  "#ec4899",
  "#0ea5e9",
  "#8b5cf6",
];

function extractProposalFromMessage(text: string): ProposedCampaign | null {
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fenceRegex.exec(text)) !== null) {
    try {
      const obj = JSON.parse(m[1].trim()) as ProposedCampaign;
      if (obj && typeof obj === "object" && Array.isArray(obj.steps) && obj.steps.length > 0) {
        return obj;
      }
    } catch {
      // ignore invalid json
    }
  }
  return null;
}

export function StrategyPage({
  project,
  topics,
  items,
  campaigns,
  goals,
  metrics,
  onRefreshAll,
  onEditProject,
  onOpenItem,
}: StrategyPageProps) {
  const [subTab, setSubTab] = useState<StrategySubTab>("overview");
  const [summary, setSummary] = useState<StrategySummary | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Passport inline save
  const [audience, setAudience] = useState(project.audience);
  const [contentTilt, setContentTilt] = useState(project.contentTilt);
  const [toneOfVoice, setToneOfVoice] = useState(project.toneOfVoice);
  const [savingPassport, setSavingPassport] = useState(false);

  // New goal inline form
  const [showNewGoal, setShowNewGoal] = useState(false);
  const [goalTitle, setGoalTitle] = useState("");
  const [goalTarget, setGoalTarget] = useState("100");
  const [goalUnit, setGoalUnit] = useState("подписчиков");

  // New campaign inline form
  const [showNewCampaign, setShowNewCampaign] = useState(false);
  const [campTitle, setCampTitle] = useState("");
  const [campObjective, setCampObjective] = useState("");
  const [campCoreMessage, setCampCoreMessage] = useState("");
  const [campCta, setCampCta] = useState("");
  const [campGoalId, setCampGoalId] = useState("");
  const [campColor, setCampColor] = useState("#6366f1");

  // Quick add step to campaign
  const [addingStepCampId, setAddingStepCampId] = useState<string | null>(null);
  const [stepTitle, setStepTitle] = useState("");
  const [stepType, setStepType] = useState(project.enabledChannels[0] ?? "tg");
  const [stepFunnel, setStepFunnel] = useState<FunnelStage>("awareness");

  // AI Strategist state
  const [brief, setBrief] = useState("");
  const [stepsCount, setStepsCount] = useState(4);
  const [proposingChain, setProposingChain] = useState(false);
  const [proposal, setProposal] = useState<ProposedCampaign | null>(null);
  const [applyingProposal, setApplyingProposal] = useState(false);

  // AI Strategist Chat
  const [chatSession, setChatSession] = useState<ChatSession | null>(null);
  const [chatInput, setChatInput] = useState("");
  const [chatStreaming, setChatStreaming] = useState(false);
  const [chatStreamText, setChatStreamText] = useState("");
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Metrics review
  const [reviewingMetrics, setReviewingMetrics] = useState(false);
  const [metricsReview, setMetricsReview] = useState<string | null>(null);
  const [savingMetricId, setSavingMetricId] = useState<string | null>(null);
  const [metricDrafts, setMetricDrafts] = useState<
    Record<
      string,
      {
        views: string;
        reactions: string;
        clicks: string;
        leads: string;
        rating: ContentMetricRating | "";
        takeaway: string;
      }
    >
  >({});

  const showToast = (kind: "ok" | "err", text: string) => {
    setNotice({ kind, text });
    window.setTimeout(() => {
      setNotice((curr) => (curr?.text === text ? null : curr));
    }, 3500);
  };

  useEffect(() => {
    setAudience(project.audience);
    setContentTilt(project.contentTilt);
    setToneOfVoice(project.toneOfVoice);
    setStepType(project.enabledChannels[0] ?? "tg");
    setProposal(null);
    setMetricsReview(null);
  }, [project]);

  const loadSummary = useCallback(async () => {
    try {
      const s = await api.getStrategySummary(project.id);
      setSummary(s);
    } catch {
      // ignore
    }
  }, [project.id]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary, items.length, campaigns.length, metrics.length]);

  // Load strategy chat session for current project
  useEffect(() => {
    let cancelled = false;
    async function loadSession() {
      try {
        const list = await api.getAgentSessions("strategy", undefined, project.id);
        if (cancelled) return;
        if (list.length > 0) {
          setChatSession(list[0]);
        } else {
          const created = await api.createAgentSession("strategy", undefined, project.id);
          if (!cancelled) setChatSession(created);
        }
      } catch {
        // ignore
      }
    }
    void loadSession();
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  // Sync metric drafts
  const metricsByItem = useMemo(() => {
    const map = new Map<string, ContentMetric>();
    for (const m of metrics) map.set(m.itemId, m);
    return map;
  }, [metrics]);

  const publishedItems = useMemo(
    () => items.filter((i) => i.status === "published"),
    [items],
  );

  const getMetricDraft = (itemId: string) => {
    if (metricDrafts[itemId]) return metricDrafts[itemId];
    const m = metricsByItem.get(itemId);
    return {
      views: m?.views != null ? String(m.views) : "",
      reactions: m?.reactions != null ? String(m.reactions) : "",
      clicks: m?.clicks != null ? String(m.clicks) : "",
      leads: m?.leads != null ? String(m.leads) : "",
      rating: (m?.rating ?? "") as ContentMetricRating | "",
      takeaway: m?.takeaway ?? "",
    };
  };

  const updateMetricDraft = (
    itemId: string,
    patch: Partial<{
      views: string;
      reactions: string;
      clicks: string;
      leads: string;
      rating: ContentMetricRating | "";
      takeaway: string;
    }>,
  ) => {
    setMetricDrafts((prev) => ({
      ...prev,
      [itemId]: { ...getMetricDraft(itemId), ...patch },
    }));
  };

  const handleSavePassport = async () => {
    setSavingPassport(true);
    try {
      await api.updateProject(project.id, {
        audience: audience.trim(),
        contentTilt: contentTilt.trim(),
        toneOfVoice: toneOfVoice.trim(),
      });
      await onRefreshAll();
      await loadSummary();
      showToast("ok", "Паспорт проекта сохранён");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Ошибка сохранения");
    } finally {
      setSavingPassport(false);
    }
  };

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalTitle.trim()) return;
    try {
      await api.createProjectGoal(project.id, {
        title: goalTitle.trim(),
        targetValue: Number(goalTarget) || 0,
        metricLabel: goalUnit.trim(),
      });
      setGoalTitle("");
      setShowNewGoal(false);
      await onRefreshAll();
      showToast("ok", "Цель добавлена");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Не удалось создать цель");
    }
  };

  const handleBumpGoal = async (goal: ProjectGoal, delta: number) => {
    try {
      const nextVal = Math.max(0, goal.currentValue + delta);
      const nextStatus =
        goal.targetValue > 0 && nextVal >= goal.targetValue ? "achieved" : "active";
      await api.updateProjectGoal(project.id, goal.id, {
        currentValue: nextVal,
        status: nextStatus,
      });
      await onRefreshAll();
    } catch {
      // ignore
    }
  };

  const handleDeleteGoal = async (goalId: string) => {
    try {
      await api.deleteProjectGoal(project.id, goalId);
      await onRefreshAll();
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Не удалось удалить цель");
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!campTitle.trim()) return;
    try {
      await api.createCampaign(project.id, {
        title: campTitle.trim(),
        objective: campObjective.trim(),
        coreMessage: campCoreMessage.trim(),
        targetCta: campCta.trim(),
        goalId: campGoalId || null,
        color: campColor,
      });
      setCampTitle("");
      setCampObjective("");
      setCampCoreMessage("");
      setCampCta("");
      setShowNewCampaign(false);
      await onRefreshAll();
      showToast("ok", "Цепочка создана");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Не удалось создать цепочку");
    }
  };

  const handleDeleteCampaign = async (campaignId: string) => {
    try {
      await api.deleteCampaign(project.id, campaignId);
      await onRefreshAll();
      showToast("ok", "Цепочка удалена");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Ошибка удаления");
    }
  };

  const handleQuickAddStep = async (campaign: Campaign) => {
    if (!stepTitle.trim()) return;
    const existingSteps = items.filter((i) => i.campaignId === campaign.id);
    const nextOrder = existingSteps.length + 1;
    const defaultTopicId = topics[0]?.id || "general";
    try {
      await api.createItem({
        projectId: project.id,
        topicId: defaultTopicId,
        campaignId: campaign.id,
        campaignOrder: nextOrder,
        campaignRole: existingSteps.length === 0 ? "hub" : "spoke",
        funnelStage: stepFunnel,
        type: stepType,
        title: stepTitle.trim(),
        status: "idea",
        role: stepType === "tg" ? (stepFunnel === "awareness" ? "for_you" : "diary") : null,
        reelGoal:
          stepType === "reel"
            ? stepFunnel === "conversion"
              ? "convert"
              : stepFunnel === "trust"
                ? "trust"
                : "reach"
            : null,
        platform: stepType === "article" ? "vc" : null,
        articleGoal:
          stepType === "article"
            ? stepFunnel === "conversion"
              ? "native_promo"
              : stepFunnel === "trust"
                ? "case"
                : "useful"
            : null,
      });
      setStepTitle("");
      setAddingStepCampId(null);
      await onRefreshAll();
      showToast("ok", "Шаг добавлен в цепочку");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Не удалось добавить шаг");
    }
  };

  const handleProposeChain = async (customBrief?: string) => {
    const query = (customBrief ?? brief).trim();
    setProposingChain(true);
    try {
      const res = await api.proposeCampaignWithAi(project.id, {
        brief: query || "Собери сбалансированную цепочку под цели проекта",
        stepsCount,
      });
      setProposal(res.proposal);
      showToast("ok", `Цепочка готова (${res.proposal.steps.length} шагов)`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Ошибка ИИ-стратега");
    } finally {
      setProposingChain(false);
    }
  };

  const handleApplyProposal = async (target: ProposedCampaign) => {
    setApplyingProposal(true);
    try {
      const res = await api.applyProposedCampaign(project.id, target);
      setProposal(null);
      await onRefreshAll();
      setSubTab("chains");
      showToast(
        "ok",
        `Цепочка «${res.campaign.title}» добавлена в План (${res.items.length} шагов)`,
      );
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Не удалось применить цепочку");
    } finally {
      setApplyingProposal(false);
    }
  };

  const handleSendChat = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? chatInput).trim();
    if (!text || !chatSession || chatStreaming) return;
    if (!overridePrompt) setChatInput("");
    setChatStreaming(true);
    setChatStreamText("");

    const optimisticUserMsg = {
      id: `tmp-${Date.now()}`,
      sessionId: chatSession.id,
      role: "user" as const,
      content: text,
      attachments: [],
      createdAt: new Date().toISOString(),
    };
    setChatSession((prev) =>
      prev ? { ...prev, messages: [...prev.messages, optimisticUserMsg] } : prev,
    );

    let fullAssistant = "";
    try {
      await api.streamAgentMessage(
        chatSession.id,
        { content: text, action: "chat" },
        (ev) => {
          if (ev.type === "delta" && ev.text) {
            fullAssistant += ev.text;
            setChatStreamText(fullAssistant);
          }
        },
      );
      const refreshed = await api.getAgentSessions("strategy", undefined, project.id);
      if (refreshed.length > 0) {
        setChatSession(refreshed[0]);
      }
      const detected = extractProposalFromMessage(fullAssistant);
      if (detected) {
        setProposal(detected);
      }
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Ошибка чата ИИ-стратега");
    } finally {
      setChatStreaming(false);
      setChatStreamText("");
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  };

  const handleSaveMetric = async (itemId: string) => {
    const d = getMetricDraft(itemId);
    setSavingMetricId(itemId);
    try {
      await api.upsertMetric(project.id, itemId, {
        views: d.views === "" ? null : Number(d.views),
        reactions: d.reactions === "" ? null : Number(d.reactions),
        clicks: d.clicks === "" ? null : Number(d.clicks),
        leads: d.leads === "" ? null : Number(d.leads),
        rating: d.rating || null,
        takeaway: d.takeaway,
      });
      await onRefreshAll();
      await loadSummary();
      showToast("ok", "Метрики сохранены");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Не удалось сохранить");
    } finally {
      setSavingMetricId(null);
    }
  };

  const handleReviewMetrics = async () => {
    setReviewingMetrics(true);
    try {
      const res = await api.reviewMetricsWithAi(project.id);
      setMetricsReview(res.review);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Ошибка анализа");
    } finally {
      setReviewingMetrics(false);
    }
  };

  const funnelCounts = summary?.funnelCounts ?? {
    awareness: 0,
    trust: 0,
    conversion: 0,
  };
  const funnelTotal =
    funnelCounts.awareness + funnelCounts.trust + funnelCounts.conversion;

  return (
    <div
      data-testid="strategy-page"
      className="h-full flex flex-col overflow-hidden bg-[#0b1222]"
    >
      {/* Header */}
      <header className="px-6 py-3.5 border-b border-[#1d2c4a] bg-[#0e172a] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span
            className="h-9 w-9 rounded-xl flex items-center justify-center text-base shrink-0"
            style={{
              backgroundColor: `${project.color}22`,
              border: `1px solid ${project.color}55`,
            }}
          >
            {project.emoji}
          </span>
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-white tracking-tight truncate">
              Стратегия · {project.name}
            </h1>
            <div className="text-xs text-slate-400 flex items-center gap-2">
              <span>{campaigns.filter((c) => c.status === "active").length} цепочек</span>
              <span>•</span>
              <span>{goals.filter((g) => g.status === "active").length} целей</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center p-1 rounded-xl bg-[#131e33] border border-[#243657]">
            {(
              [
                { id: "overview", label: "Обзор", icon: Compass },
                { id: "chains", label: "Цепочки", icon: GitBranch },
                { id: "ai", label: "ИИ-стратег", icon: Sparkles },
                { id: "metrics", label: "Метрики", icon: BarChart3 },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`strategy-tab-${tab.id}`}
                  onClick={() => setSubTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    subTab === tab.id
                      ? "bg-[#22355a] text-white shadow-sm"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onEditProject}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-[#15233d] hover:bg-[#1e3154] text-slate-200 border border-[#273a5e] cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Проект
          </button>
        </div>
      </header>

      {notice && (
        <div
          className={`mx-6 mt-3 px-4 py-2 rounded-lg text-xs font-medium border shrink-0 ${
            notice.kind === "ok"
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
              : "bg-rose-500/15 border-rose-500/35 text-rose-200"
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-6xl mx-auto space-y-6">
          {/* ================= TAB 1: OVERVIEW ================= */}
          {subTab === "overview" && (
            <>
              {/* Funnel Map (Pulizzi Rented -> Owned -> Product) */}
              <section className="studio-card p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h2 className="text-sm font-semibold text-white">
                    Карта воронки
                  </h2>
                  <button
                    type="button"
                    onClick={() => setSubTab("ai")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Собрать цепочку
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        stage: "awareness" as FunnelStage,
                        label: "1. Охват",
                        accent: "border-emerald-500/30 bg-emerald-500/[0.06]",
                        dot: "bg-emerald-400",
                        sub: "Привлекает новых людей",
                      },
                      {
                        stage: "trust" as FunnelStage,
                        label: "2. Доверие",
                        accent: "border-violet-500/30 bg-violet-500/[0.06]",
                        dot: "bg-violet-400",
                        sub: "Разборы, кейсы, база",
                      },
                      {
                        stage: "conversion" as FunnelStage,
                        label: "3. Конверсия",
                        accent: "border-amber-500/35 bg-amber-500/[0.06]",
                        dot: "bg-amber-400",
                        sub: "Продукт, демо, оффер",
                      },
                    ] as const
                  ).map((col) => {
                    const count = funnelCounts[col.stage];
                    const pct = funnelTotal > 0 ? Math.round((count / funnelTotal) * 100) : 0;
                    const assignedChannels = project.enabledChannels.filter(
                      (ch) => project.channelRoles[ch] === col.stage,
                    );
                    return (
                      <div
                        key={col.stage}
                        className={`rounded-xl border p-4 space-y-2.5 ${col.accent}`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-2 text-xs font-semibold text-white">
                            <span className={`h-2 w-2 rounded-full ${col.dot}`} />
                            {col.label}
                          </span>
                          <span className="text-xs font-bold text-white tabular-nums">
                            {count}{" "}
                            <span className="text-slate-400 font-normal">
                              ({pct}%)
                            </span>
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400">{col.sub}</div>
                        <div className="flex items-center gap-1.5 flex-wrap pt-1">
                          {assignedChannels.length > 0 ? (
                            assignedChannels.map((ch) => (
                              <span
                                key={ch}
                                className="px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-[#0e182c] border border-white/[0.1] text-slate-200"
                              >
                                {CHANNEL_LABELS[ch]}
                              </span>
                            ))
                          ) : (
                            <span className="text-[10.5px] text-slate-500">
                              Любой канал
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {summary && summary.hints.length > 0 && (
                  <div className="rounded-xl bg-[#0e182c] border border-[#223557] p-3.5 space-y-1.5">
                    {summary.hints.map((hint, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-2 text-xs text-slate-300"
                      >
                        <AlertCircle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
                        <span>{hint}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 2-col: Passport + Goals */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Passport */}
                <section className="lg:col-span-6 studio-card p-5 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-white">
                      Паспорт проекта
                    </h2>
                    <button
                      type="button"
                      disabled={savingPassport}
                      onClick={() => void handleSavePassport()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1c2e4f] hover:bg-blue-600 text-white disabled:opacity-50 cursor-pointer"
                    >
                      {savingPassport ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      Сохранить
                    </button>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Целевая аудитория
                    </label>
                    <input
                      type="text"
                      value={audience}
                      onChange={(e) => setAudience(e.target.value)}
                      placeholder="Кто наш читатель и клиент"
                      className="studio-input w-full px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Уникальный угол (Content Tilt)
                    </label>
                    <textarea
                      rows={2}
                      value={contentTilt}
                      onChange={(e) => setContentTilt(e.target.value)}
                      placeholder="В чём наш отличительный взгляд и преимущество"
                      className="studio-input w-full px-3 py-2 text-xs resize-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Тон голоса
                    </label>
                    <input
                      type="text"
                      value={toneOfVoice}
                      onChange={(e) => setToneOfVoice(e.target.value)}
                      placeholder="Например: честный build-in-public, без пафоса"
                      className="studio-input w-full px-3 py-2 text-xs"
                    />
                  </div>
                </section>

                {/* Goals */}
                <section className="lg:col-span-6 studio-card p-5 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-white inline-flex items-center gap-2">
                      <Target className="h-4 w-4 text-amber-400" />
                      Цели проекта
                    </h2>
                    <button
                      type="button"
                      data-testid="strategy-add-goal-btn"
                      onClick={() => setShowNewGoal((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#15233d] hover:bg-[#1e3154] text-slate-200 border border-[#273a5e] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5 text-amber-400" />
                      Цель
                    </button>
                  </div>

                  {showNewGoal && (
                    <form
                      onSubmit={handleCreateGoal}
                      className="rounded-xl bg-[#0e182c] border border-[#243657] p-3 space-y-2.5"
                    >
                      <input
                        data-testid="goal-title-input"
                        type="text"
                        value={goalTitle}
                        onChange={(e) => setGoalTitle(e.target.value)}
                        placeholder="Например: 15 заявок на демо с контента"
                        className="studio-input w-full px-3 py-1.5 text-xs"
                        autoFocus
                      />
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          value={goalTarget}
                          onChange={(e) => setGoalTarget(e.target.value)}
                          placeholder="Цель"
                          className="studio-input w-24 px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={goalUnit}
                          onChange={(e) => setGoalUnit(e.target.value)}
                          placeholder="Единица (заявок, подписчиков)"
                          className="studio-input flex-1 px-2.5 py-1.5 text-xs"
                        />
                        <button
                          type="submit"
                          data-testid="goal-submit-btn"
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                        >
                          Добавить
                        </button>
                      </div>
                    </form>
                  )}

                  {goals.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      Добавьте измеримую цель, чтобы цепочки работали на результат.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {goals.map((g) => {
                        const pct =
                          g.targetValue > 0
                            ? Math.min(100, Math.round((g.currentValue / g.targetValue) * 100))
                            : 0;
                        return (
                          <div
                            key={g.id}
                            data-testid={`project-goal-${g.id}`}
                            className="rounded-xl bg-[#0f192d] border border-[#223557] p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-white">
                                {g.title}
                              </span>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void handleBumpGoal(g, -1)}
                                  className="h-6 w-6 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-xs cursor-pointer"
                                >
                                  -
                                </button>
                                <span className="text-xs font-semibold text-amber-300 px-1.5 tabular-nums">
                                  {g.currentValue} / {g.targetValue} {g.metricLabel}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void handleBumpGoal(g, 1)}
                                  className="h-6 w-6 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-xs cursor-pointer"
                                >
                                  +
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteGoal(g.id)}
                                  className="p-1 rounded-md text-slate-500 hover:text-rose-400 cursor-pointer"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                            <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>

              {/* Content Pillars */}
              <section className="studio-card p-5 space-y-3.5">
                <h2 className="text-sm font-semibold text-white">
                  Контент-столпы ({topics.length})
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {topics.map((t) => {
                    const stat = summary?.pillarStats.find((p) => p.topicId === t.id);
                    return (
                      <div
                        key={t.id}
                        className="rounded-xl bg-[#0f192d] border border-[#223557] p-3.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-white truncate">
                            {t.emoji} {t.title}
                          </span>
                          {t.targetShare != null && (
                            <span className="text-[10.5px] font-medium px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-300 tabular-nums">
                              {t.targetShare}%
                            </span>
                          )}
                        </div>
                        {t.description && (
                          <div className="text-[11px] text-slate-400 line-clamp-2">
                            {t.description}
                          </div>
                        )}
                        <div className="text-[11px] text-slate-500 pt-1 tabular-nums">
                          В работе: {stat?.activeCount ?? 0} · Вышло: {stat?.publishedCount ?? 0}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )}

          {/* ================= TAB 2: CHAINS / CAMPAIGNS ================= */}
          {subTab === "chains" && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <h2 className="text-sm font-semibold text-white">
                  Цепочки контента ({campaigns.length})
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSubTab("ai")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Собрать с ИИ
                  </button>
                  <button
                    type="button"
                    data-testid="strategy-new-campaign-btn"
                    onClick={() => setShowNewCampaign((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#15233d] hover:bg-[#1e3154] text-slate-200 border border-[#273a5e] cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5 text-amber-400" />
                    Новая цепочка
                  </button>
                </div>
              </div>

              {showNewCampaign && (
                <form
                  onSubmit={handleCreateCampaign}
                  className="studio-card p-5 space-y-3"
                >
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <input
                      data-testid="campaign-title-input"
                      type="text"
                      value={campTitle}
                      onChange={(e) => setCampTitle(e.target.value)}
                      placeholder="Название цепочки (например: Запуск новой фичи)"
                      className="studio-input px-3 py-2 text-xs"
                      autoFocus
                    />
                    <input
                      type="text"
                      value={campObjective}
                      onChange={(e) => setCampObjective(e.target.value)}
                      placeholder="Цель цепочки"
                      className="studio-input px-3 py-2 text-xs"
                    />
                    <input
                      type="text"
                      value={campCoreMessage}
                      onChange={(e) => setCampCoreMessage(e.target.value)}
                      placeholder="Главный тезис (Hub)"
                      className="studio-input px-3 py-2 text-xs"
                    />
                    <input
                      type="text"
                      value={campCta}
                      onChange={(e) => setCampCta(e.target.value)}
                      placeholder="Финальный CTA"
                      className="studio-input px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2">
                      {goals.length > 0 && (
                        <select
                          value={campGoalId}
                          onChange={(e) => setCampGoalId(e.target.value)}
                          className="studio-input px-2.5 py-1.5 text-xs"
                        >
                          <option value="">Без привязки к цели</option>
                          {goals.map((g) => (
                            <option key={g.id} value={g.id}>
                              🎯 {g.title}
                            </option>
                          ))}
                        </select>
                      )}
                      <div className="flex items-center gap-1.5">
                        {CAMPAIGN_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setCampColor(c)}
                            className={`h-5 w-5 rounded-full cursor-pointer ${
                              campColor === c ? "ring-2 ring-white" : "opacity-70"
                            }`}
                            style={{ backgroundColor: c }}
                          />
                        ))}
                      </div>
                    </div>
                    <button
                      type="submit"
                      data-testid="campaign-submit-btn"
                      className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                    >
                      Создать
                    </button>
                  </div>
                </form>
              )}

              {campaigns.length === 0 ? (
                <div className="studio-card p-10 text-center space-y-3">
                  <div className="text-sm font-medium text-slate-300">
                    Цепочек пока нет
                  </div>
                  <button
                    type="button"
                    onClick={() => setSubTab("ai")}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Собрать первую цепочку с ИИ
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {campaigns.map((camp) => {
                    const campItems = items
                      .filter((i) => i.campaignId === camp.id)
                      .sort((a, b) => (a.campaignOrder ?? 999) - (b.campaignOrder ?? 999));
                    const doneCount = campItems.filter(
                      (i) => i.status === "published",
                    ).length;

                    return (
                      <div
                        key={camp.id}
                        data-testid={`campaign-card-${camp.id}`}
                        className="studio-card p-5 space-y-4"
                      >
                        <div className="flex items-start justify-between gap-3 flex-wrap">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: camp.color }}
                              />
                              <h3 className="text-sm font-bold text-white">
                                {camp.title}
                              </h3>
                              <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-white/[0.06] text-slate-300">
                                {CAMPAIGN_STATUS_LABELS[camp.status]}
                              </span>
                              <span className="text-[11px] text-slate-400 tabular-nums">
                                {doneCount}/{campItems.length} вышло
                              </span>
                            </div>
                            {camp.objective && (
                              <p className="text-xs text-slate-400">
                                Цель: {camp.objective}
                              </p>
                            )}
                            {camp.targetCta && (
                              <p className="text-[11px] text-amber-300/90">
                                CTA: {camp.targetCta}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setAddingStepCampId((curr) =>
                                  curr === camp.id ? null : camp.id,
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#15233d] hover:bg-[#1e3154] text-slate-200 border border-[#273a5e] cursor-pointer"
                            >
                              <Plus className="h-3.5 w-3.5 text-amber-400" />
                              Шаг
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteCampaign(camp.id)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {addingStepCampId === camp.id && (
                          <div className="rounded-xl bg-[#0e182c] border border-[#243657] p-3 flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={stepTitle}
                              onChange={(e) => setStepTitle(e.target.value)}
                              placeholder="Заголовок шага..."
                              className="studio-input flex-1 min-w-44 px-3 py-1.5 text-xs"
                              autoFocus
                            />
                            <select
                              value={stepType}
                              onChange={(e) =>
                                setStepType(e.target.value as typeof stepType)
                              }
                              className="studio-input px-2.5 py-1.5 text-xs"
                            >
                              {project.enabledChannels.map((ch) => (
                                <option key={ch} value={ch}>
                                  {CHANNEL_LABELS[ch]}
                                </option>
                              ))}
                            </select>
                            <select
                              value={stepFunnel}
                              onChange={(e) =>
                                setStepFunnel(e.target.value as FunnelStage)
                              }
                              className="studio-input px-2.5 py-1.5 text-xs"
                            >
                              <option value="awareness">Охват</option>
                              <option value="trust">Доверие</option>
                              <option value="conversion">Конверсия</option>
                            </select>
                            <button
                              type="button"
                              onClick={() => void handleQuickAddStep(camp)}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                            >
                              Добавить
                            </button>
                          </div>
                        )}

                        {/* Visual Chain Ribbon */}
                        {campItems.length === 0 ? (
                          <div className="text-xs text-slate-500 py-3">
                            В цепочке пока нет шагов.
                          </div>
                        ) : (
                          <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
                            {campItems.map((step, idx) => (
                              <div key={step.id} className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => onOpenItem(step)}
                                  className="w-60 text-left rounded-xl bg-[#0f192d] hover:bg-[#162542] border border-[#243657] hover:border-[#3b598f] p-3 space-y-2 transition-colors cursor-pointer"
                                >
                                  <div className="flex items-center justify-between gap-1.5">
                                    <span className="text-[10.5px] font-bold text-slate-400 tabular-nums">
                                      Шаг {step.campaignOrder ?? idx + 1}
                                    </span>
                                    <div className="flex items-center gap-1">
                                      <TypeBadge
                                        type={step.type}
                                        platform={step.platform}
                                      />
                                      <CampaignRoleBadge role={step.campaignRole} />
                                    </div>
                                  </div>
                                  <div className="text-xs font-semibold text-white line-clamp-2 leading-snug">
                                    {step.title}
                                  </div>
                                  <div className="flex items-center justify-between gap-1.5 pt-1">
                                    <FunnelStageBadge stage={inferFunnelStage(step)} />
                                    <StatusBadge status={step.status} />
                                  </div>
                                </button>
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
                </div>
              )}
            </div>
          )}

          {/* ================= TAB 3: AI STRATEGIST ================= */}
          {subTab === "ai" && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left: Quick Chain Builder + Proposal Preview */}
              <div className="lg:col-span-5 space-y-4">
                <section className="studio-card p-5 space-y-3.5">
                  <div className="flex items-center gap-2">
                    <Wand2 className="h-4 w-4 text-amber-400" />
                    <h2 className="text-sm font-semibold text-white">
                      Конструктор цепочки
                    </h2>
                  </div>

                  <textarea
                    data-testid="strategy-chain-brief"
                    rows={3}
                    value={brief}
                    onChange={(e) => setBrief(e.target.value)}
                    placeholder="Опишите задачу: запуск фичи, прогрев к демо, серия постов под цель..."
                    className="studio-input w-full px-3 py-2 text-xs resize-none"
                  />

                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] text-slate-400 flex items-center gap-2">
                      Шагов:
                      <select
                        value={stepsCount}
                        onChange={(e) => setStepsCount(Number(e.target.value))}
                        className="studio-input px-2 py-1 text-xs"
                      >
                        <option value={3}>3</option>
                        <option value={4}>4</option>
                        <option value={5}>5</option>
                        <option value={6}>6</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      data-testid="strategy-propose-chain-btn"
                      disabled={proposingChain}
                      onClick={() => void handleProposeChain()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-50 cursor-pointer"
                    >
                      {proposingChain ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {proposingChain ? "Проектирую..." : "Собрать цепочку"}
                    </button>
                  </div>
                </section>

                {/* Interactive Proposal Preview Card */}
                {proposal && (
                  <section
                    data-testid="strategy-proposal-card"
                    className="studio-card p-5 space-y-3.5 border-amber-500/40"
                  >
                    <div className="space-y-1">
                      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-amber-400">
                        Предложенная цепочка
                      </div>
                      <h3 className="text-sm font-bold text-white">
                        {proposal.title}
                      </h3>
                      {proposal.objective && (
                        <p className="text-xs text-slate-300">{proposal.objective}</p>
                      )}
                      {proposal.targetCta && (
                        <p className="text-[11px] text-amber-300">
                          CTA: {proposal.targetCta}
                        </p>
                      )}
                    </div>

                    <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                      {proposal.steps.map((s, idx) => (
                        <div
                          key={idx}
                          className="rounded-xl bg-[#0e182c] border border-[#243657] p-3 space-y-1.5"
                        >
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[10.5px] font-bold text-slate-400">
                              #{s.order ?? idx + 1}
                            </span>
                            <TypeBadge type={s.type} platform={s.platform} />
                            <FunnelStageBadge stage={s.funnelStage} />
                            <CampaignRoleBadge role={s.campaignRole} />
                          </div>
                          <div className="text-xs font-semibold text-white">
                            {s.title}
                          </div>
                          {s.summary && (
                            <p className="text-[11px] text-slate-400">{s.summary}</p>
                          )}
                        </div>
                      ))}
                    </div>

                    <button
                      type="button"
                      data-testid="strategy-apply-proposal-btn"
                      disabled={applyingProposal}
                      onClick={() => void handleApplyProposal(proposal)}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 disabled:opacity-50 cursor-pointer"
                    >
                      {applyingProposal ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Check className="h-4 w-4" />
                      )}
                      Добавить цепочку в План
                    </button>
                  </section>
                )}
              </div>

              {/* Right: Strategy Chat */}
              <section className="lg:col-span-7 studio-card flex flex-col h-[560px] overflow-hidden">
                <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-white inline-flex items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                    Диалог с ИИ-стратегом
                  </span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      disabled={chatStreaming}
                      onClick={() =>
                        void handleSendChat(
                          "Посмотри мой текущий план и цели проекта. Где перекос в воронке и какую цепочку лучше запустить на ближайшие 2 недели?",
                        )
                      }
                      className="px-2 py-1 rounded-md text-[11px] bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 cursor-pointer"
                    >
                      Аудит воронки
                    </button>
                    <button
                      type="button"
                      disabled={chatStreaming}
                      onClick={() =>
                        void handleSendChat(
                          "Собери цепочку из 4 шагов по модели Hub & Spoke под наш главный фокус и добавь в конце JSON-блок для добавления в План.",
                        )
                      }
                      className="px-2 py-1 rounded-md text-[11px] bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 cursor-pointer"
                    >
                      План на 2 недели
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {(!chatSession || chatSession.messages.length === 0) && !chatStreaming && (
                    <div className="py-12 text-center text-xs text-slate-500">
                      Обсудите стратегию, каналы или цели — ИИ знает паспорт, столпы, план и метрики проекта «{project.name}».
                    </div>
                  )}

                  {chatSession?.messages.map((msg) => {
                    const embedded =
                      msg.role === "assistant"
                        ? extractProposalFromMessage(msg.content)
                        : null;
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${
                          msg.role === "user" ? "items-end" : "items-start"
                        }`}
                      >
                        <div
                          className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                            msg.role === "user"
                              ? "bg-blue-600/25 border border-blue-500/35 text-slate-100"
                              : "bg-[#111c33] border border-[#223557] text-slate-200"
                          }`}
                        >
                          {msg.content}
                        </div>
                        {embedded && (
                          <button
                            type="button"
                            onClick={() => setProposal(embedded)}
                            className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 cursor-pointer"
                          >
                            <GitBranch className="h-3 w-3" />
                            Открыть превью цепочки ({embedded.steps.length})
                          </button>
                        )}
                      </div>
                    );
                  })}

                  {chatStreaming && (
                    <div className="max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap bg-[#111c33] border border-amber-500/35 text-slate-200">
                      {chatStreamText || "Думаю над стратегией..."}
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSendChat();
                  }}
                  className="p-3 border-t border-white/[0.07] flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Обсудить цель, каналы или цепочку..."
                    className="studio-input flex-1 px-3 py-2 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={chatStreaming || !chatInput.trim()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-45 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </form>
              </section>
            </div>
          )}

          {/* ================= TAB 4: METRICS ================= */}
          {subTab === "metrics" && (
            <div className="space-y-5">
              {/* Totals */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                {[
                  { label: "Просмотры", value: summary?.metricsTotals.views ?? 0 },
                  { label: "Реакции", value: summary?.metricsTotals.reactions ?? 0 },
                  { label: "Переходы", value: summary?.metricsTotals.clicks ?? 0 },
                  { label: "Лиды", value: summary?.metricsTotals.leads ?? 0 },
                  { label: "Зашло 🔥", value: summary?.metricsTotals.hits ?? 0 },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="studio-card p-4 text-center space-y-1"
                  >
                    <div className="text-[11px] text-slate-400">{kpi.label}</div>
                    <div className="text-xl font-bold text-white tabular-nums">
                      {kpi.value.toLocaleString("ru-RU")}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-white">
                  Опубликованные материалы ({publishedItems.length})
                </h2>
                <button
                  type="button"
                  disabled={reviewingMetrics}
                  onClick={() => void handleReviewMetrics()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-50 cursor-pointer"
                >
                  {reviewingMetrics ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  ИИ-разбор результатов
                </button>
              </div>

              {metricsReview && (
                <section className="studio-card p-5 border-amber-500/35 space-y-2">
                  <div className="text-xs font-semibold text-amber-300">
                    Выводы ИИ-стратега
                  </div>
                  <div className="text-xs text-slate-200 leading-relaxed whitespace-pre-wrap">
                    {metricsReview}
                  </div>
                </section>
              )}

              {publishedItems.length === 0 ? (
                <div className="studio-card p-10 text-center text-xs text-slate-500">
                  Когда появятся опубликованные материалы, здесь можно фиксировать их результаты.
                </div>
              ) : (
                <div className="space-y-3">
                  {publishedItems.map((item) => {
                    const draft = getMetricDraft(item.id);
                    const saving = savingMetricId === item.id;
                    return (
                      <div
                        key={item.id}
                        data-testid={`metric-row-${item.id}`}
                        className="studio-card p-4 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 min-w-0">
                            <TypeBadge type={item.type} platform={item.platform} />
                            <FunnelStageBadge stage={inferFunnelStage(item)} />
                            <button
                              type="button"
                              onClick={() => onOpenItem(item)}
                              className="text-xs font-semibold text-white hover:text-amber-300 truncate cursor-pointer"
                            >
                              {item.title}
                            </button>
                          </div>
                          {item.date && (
                            <span className="text-[11px] text-slate-400 tabular-nums">
                              {item.date.slice(0, 10)}
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 items-center">
                          <input
                            type="number"
                            min={0}
                            value={draft.views}
                            onChange={(e) =>
                              updateMetricDraft(item.id, { views: e.target.value })
                            }
                            placeholder="Просмотры"
                            className="studio-input px-2.5 py-1.5 text-xs"
                          />
                          <input
                            type="number"
                            min={0}
                            value={draft.reactions}
                            onChange={(e) =>
                              updateMetricDraft(item.id, { reactions: e.target.value })
                            }
                            placeholder="Реакции"
                            className="studio-input px-2.5 py-1.5 text-xs"
                          />
                          <input
                            type="number"
                            min={0}
                            value={draft.clicks}
                            onChange={(e) =>
                              updateMetricDraft(item.id, { clicks: e.target.value })
                            }
                            placeholder="Переходы"
                            className="studio-input px-2.5 py-1.5 text-xs"
                          />
                          <input
                            type="number"
                            min={0}
                            value={draft.leads}
                            onChange={(e) =>
                              updateMetricDraft(item.id, { leads: e.target.value })
                            }
                            placeholder="Лиды"
                            className="studio-input px-2.5 py-1.5 text-xs"
                          />
                          <select
                            value={draft.rating}
                            onChange={(e) =>
                              updateMetricDraft(item.id, {
                                rating: e.target.value as ContentMetricRating | "",
                              })
                            }
                            className="studio-input px-2.5 py-1.5 text-xs"
                          >
                            <option value="">Оценка</option>
                            {(["hit", "ok", "miss"] as const).map((r) => (
                              <option key={r} value={r}>
                                {CONTENT_METRIC_RATING_LABELS[r]}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleSaveMetric(item.id)}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1d3054] hover:bg-blue-600 text-white disabled:opacity-50 cursor-pointer"
                          >
                            {saving ? "..." : "Сохранить"}
                          </button>
                        </div>

                        <input
                          type="text"
                          value={draft.takeaway}
                          onChange={(e) =>
                            updateMetricDraft(item.id, { takeaway: e.target.value })
                          }
                          placeholder="Короткий вывод: что сработало или что поменять..."
                          className="studio-input w-full px-3 py-1.5 text-xs"
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
