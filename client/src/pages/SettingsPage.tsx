import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertCircle,
  BarChart3,
  BookOpen,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FolderOpen,
  Languages,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Send,
  Settings as SettingsIcon,
  ShieldCheck,
  Sliders,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import type {
  AgentRunLog,
  AiProviderId,
  AuthorMemoryItem,
  MemoryCategory,
  PipelineConfig,
  ProviderModelsResponse,
  ProviderStatus,
  StudioSettings,
  TelegramStatusResponse,
  TgPublishMode,
  UiAnalyticsSummary,
} from "@studio/shared";
import { MEMORY_CATEGORY_LABELS } from "@studio/shared";
import { flushUiAnalytics } from "../utils/uiAnalytics";

interface StudioNativeBridge {
  isElectron?: boolean;
  revealInFinder?: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  pickDirectory?: (defaultPath?: string) => Promise<string | null>;
  pickFile?: (options?: {
    defaultPath?: string;
    title?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<string | null>;
}

function getStudioNative(): StudioNativeBridge | undefined {
  return (window as unknown as { studioNative?: StudioNativeBridge }).studioNative;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      if (data.error || data.message) {
        message = data.error || data.message || message;
      }
    } catch {
      const text = await res.text().catch(() => "");
      if (text) message = text.slice(0, 300);
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatDurationMs(ms?: number | null): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${Math.round(ms)} мс`;
  return `${(ms / 1000).toFixed(1)} с`;
}

interface WorkspaceDocs {
  geminiMd: string;
  tgStyle: string;
  threadsStyle: string;
  articleStyle: string;
  reelDirector: string;
  reelEditor: string;
}

type DocTab = "geminiMd" | "tgStyle" | "threadsStyle" | "articleStyle" | "reelDirector" | "reelEditor";

interface FixRow {
  id: string;
  from: string;
  to: string;
}

const AGY_INSTALL_CMD = "curl -fsSL https://antigravity.google/cli/install.sh | bash";
const CODEX_INSTALL_CMD = "npm install -g @openai/codex && codex login";

const EFFORT_LABELS: Record<string, string> = {
  none: "Выключено (none)",
  low: "Низкий (low)",
  medium: "Средний (medium)",
  high: "Высокий (high)",
  xhigh: "Очень высокий (xhigh)",
  max: "Максимум (max)",
  ultra: "Ультра (ultra)",
  persistent: "Постоянный (persistent)",
};

export interface SettingsPageProps {
  projectId?: string;
  onSettingsChanged?: () => void;
}

export function SettingsPage({ projectId, onSettingsChanged }: SettingsPageProps) {
  const [loading, setLoading] = useState(true);

  // Settings form
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // AI provider status & test
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [testingAgent, setTestingAgent] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  } | null>(null);
  const [copiedInstall, setCopiedInstall] = useState(false);

  // Global subtitle fixes
  const [fixesConfigPath, setFixesConfigPath] = useState<string>("");
  const [fixRows, setFixRows] = useState<FixRow[]>([]);
  const [newFixFrom, setNewFixFrom] = useState("");
  const [newFixTo, setNewFixTo] = useState("");
  const [savingFixes, setSavingFixes] = useState(false);

  // Docs & agent logs
  const [docs, setDocs] = useState<WorkspaceDocs | null>(null);
  const [activeDocTab, setActiveDocTab] = useState<DocTab>("tgStyle");
  const [savingDoc, setSavingDoc] = useState(false);
  const [pipelineCfg, setPipelineCfg] = useState<PipelineConfig>({
    tgAutoHumanize: true,
    tgTargetWordsForYou: "180-320 слов",
    tgTargetWordsDiary: "80-170 слов",
    tgExtraPrompt: "",
    inboxExtraPrompt: "",
  });
  const [savingPipeline, setSavingPipeline] = useState(false);
  const [agentRuns, setAgentRuns] = useState<AgentRunLog[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);

  // Author Memory
  const [memoryItems, setMemoryItems] = useState<AuthorMemoryItem[]>([]);
  const [memoryFilter, setMemoryFilter] = useState<"all" | MemoryCategory>("all");
  const [newMemCat, setNewMemCat] = useState<MemoryCategory>("contacts");
  const [newMemKey, setNewMemKey] = useState("");
  const [newMemValue, setNewMemValue] = useState("");
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editMemCat, setEditMemCat] = useState<MemoryCategory>("fact");
  const [editMemKey, setEditMemKey] = useState("");
  const [editMemValue, setEditMemValue] = useState("");
  const [savingMemory, setSavingMemory] = useState(false);

  // Telegram Autoposting (Bot API + MTProto)
  const [tgStatus, setTgStatus] = useState<TelegramStatusResponse | null>(null);
  const [providerModels, setProviderModels] = useState<ProviderModelsResponse | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(false);

  // Local UI Analytics
  const [analyticsDays, setAnalyticsDays] = useState<7 | 30 | 0>(30);
  const [uiAnalytics, setUiAnalytics] = useState<UiAnalyticsSummary | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [clearingAnalytics, setClearingAnalytics] = useState(false);
  const [tgTesting, setTgTesting] = useState(false);
  const [tgTestMsg, setTgTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [mtPhone, setMtPhone] = useState("");
  const [mtCode, setMtCode] = useState("");
  const [mtPassword, setMtPassword] = useState("");
  const [mtStep, setMtStep] = useState<"idle" | "code" | "password">("idle");
  const [mtBusy, setMtBusy] = useState(false);

  // Toast
  const [toast, setToast] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(null);

  const showToast = useCallback((kind: "ok" | "err" | "info", text: string) => {
    setToast({ kind, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(t);
  }, [toast]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, statusRes, fixesRes, docsRes, runsRes, pipeRes, memRes, tgStatusRes] = await Promise.all([
        apiJson<StudioSettings>("/api/settings"),
        apiJson<ProviderStatus>("/api/agent/status").catch(() => null),
        apiJson<{ fixes: Record<string, string>; configPath: string }>(
          "/api/settings/global-fixes"
        ).catch(() => ({ fixes: {}, configPath: "" })),
        apiJson<WorkspaceDocs>("/api/settings/docs").catch(() => null),
        apiJson<AgentRunLog[]>("/api/settings/agent-runs").catch(() => []),
        apiJson<PipelineConfig>("/api/settings/pipeline").catch(() => null),
        apiJson<{ items: AuthorMemoryItem[] }>(
          `/api/memory${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
        ).catch(() => ({ items: [] })),
        apiJson<TelegramStatusResponse>("/api/telegram/status").catch(() => null),
      ]);

      setSettings(settingsRes);
      setProviderStatus(statusRes);
      setFixesConfigPath(fixesRes.configPath ?? "");
      setFixRows(
        Object.entries(fixesRes.fixes ?? {}).map(([from, to], idx) => ({
          id: `fix-${idx}-${from}`,
          from,
          to,
        }))
      );
      setDocs(docsRes);
      setAgentRuns(runsRes);
      if (pipeRes) setPipelineCfg(pipeRes);
      setMemoryItems(memRes.items ?? []);
      setTgStatus(tgStatusRes);
    } catch (error) {
      showToast(
        "err",
        `Не удалось загрузить настройки: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const refreshAgentRuns = async () => {
    setLoadingRuns(true);
    try {
      const runs = await apiJson<AgentRunLog[]>("/api/settings/agent-runs");
      setAgentRuns(runs);
    } catch (error) {
      showToast(
        "err",
        `Не удалось обновить журнал: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setLoadingRuns(false);
    }
  };

  const refreshUiAnalytics = useCallback(async (days: 7 | 30 | 0 = analyticsDays) => {
    setLoadingAnalytics(true);
    try {
      flushUiAnalytics(false);
      const data = await apiJson<UiAnalyticsSummary>(
        `/api/analytics/summary?days=${days === 0 ? "all" : days}`
      );
      setUiAnalytics(data);
    } catch {
      // ignore
    } finally {
      setLoadingAnalytics(false);
    }
  }, [analyticsDays]);

  useEffect(() => {
    void refreshUiAnalytics(analyticsDays);
  }, [analyticsDays, refreshUiAnalytics]);

  const handleClearAnalytics = async () => {
    setClearingAnalytics(true);
    try {
      await apiJson<{ deleted: number }>("/api/analytics/events", { method: "DELETE" });
      await refreshUiAnalytics(analyticsDays);
      showToast("info", "История аналитики очищена");
    } catch (error) {
      showToast(
        "err",
        `Не удалось очистить аналитику: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setClearingAnalytics(false);
    }
  };

  const refreshProviderModels = useCallback(
    async (providerId?: AiProviderId, forceRefresh = false) => {
      setLoadingModels(true);
      try {
        const params = new URLSearchParams();
        if (providerId) params.set("provider", providerId);
        if (forceRefresh) params.set("refresh", "1");
        const qs = params.toString() ? `?${params.toString()}` : "";
        const data = await apiJson<ProviderModelsResponse>(`/api/agent/models${qs}`);
        setProviderModels(data);
      } catch {
        // ignore
      } finally {
        setLoadingModels(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!settings?.aiProvider) return;
    setCustomModelMode(false);
    void refreshProviderModels(settings.aiProvider);
  }, [settings?.aiProvider, refreshProviderModels]);

  const handlePatchProviderSettings = async (patch: Partial<StudioSettings>) => {
    if (!settings) return;
    setSettings({ ...settings, ...patch });
    setTestResult(null);
    try {
      const updated = await apiJson<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify(patch),
      });
      setSettings(updated);
      onSettingsChanged?.();
    } catch (error) {
      showToast(
        "err",
        `Не удалось сохранить: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  const refreshProviderStatus = async (providerId?: AiProviderId) => {
    try {
      const qs = providerId ? `?provider=${encodeURIComponent(providerId)}` : "";
      const status = await apiJson<ProviderStatus>(`/api/agent/status${qs}`);
      setProviderStatus(status);
    } catch {
      // ignore
    }
  };

  const handleSwitchProvider = async (nextProvider: AiProviderId) => {
    if (!settings) return;
    setSettings({ ...settings, aiProvider: nextProvider });
    setTestResult(null);
    try {
      const updated = await apiJson<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ aiProvider: nextProvider }),
      });
      setSettings(updated);
      onSettingsChanged?.();
      await refreshProviderStatus(nextProvider);
      showToast(
        "ok",
        nextProvider === "codex-cli"
          ? "Активный провайдер: Codex CLI"
          : "Активный провайдер: Antigravity CLI",
      );
    } catch (error) {
      showToast(
        "err",
        `Не удалось переключить провайдер: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const handleSavePipeline = async () => {
    setSavingPipeline(true);
    try {
      const updated = await apiJson<PipelineConfig>("/api/settings/pipeline", {
        method: "PUT",
        body: JSON.stringify(pipelineCfg),
      });
      setPipelineCfg(updated);
      showToast("ok", "Настройки пайплайна сохранены");
    } catch (error) {
      showToast(
        "err",
        `Ошибка сохранения пайплайна: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setSavingPipeline(false);
    }
  };

  const handleSaveDoc = async () => {
    if (!docs) return;
    setSavingDoc(true);
    try {
      await apiJson<{ ok: true; path: string }>("/api/settings/docs", {
        method: "PUT",
        body: JSON.stringify({ key: activeDocTab, content: docs[activeDocTab] }),
      });
      showToast("ok", "Правила сохранены на диск");
    } catch (error) {
      showToast(
        "err",
        `Не удалось сохранить файл: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setSavingDoc(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!settings) return;
    setSavingSettings(true);
    try {
      const updated = await apiJson<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify(settings),
      });
      setSettings(updated);
      onSettingsChanged?.();
      showToast("ok", "Настройки студии сохранены");
      await refreshProviderStatus();
    } catch (error) {
      showToast(
        "err",
        `Ошибка сохранения настроек: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const handleTestAgent = async () => {
    setTestingAgent(true);
    setTestResult(null);
    try {
      // Save current provider/binary/model/effort first if changed so test checks active values
      if (settings) {
        await apiJson<StudioSettings>("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            aiProvider: settings.aiProvider,
            agyBinary: settings.agyBinary,
            agyModel: settings.agyModel,
            agyEffort: settings.agyEffort ?? "",
            codexBinary: settings.codexBinary,
            codexModel: settings.codexModel,
            codexEffort: settings.codexEffort ?? "",
          }),
        }).catch(() => {});
      }
      const res = await apiJson<{ ok: boolean; message: string; latencyMs?: number }>(
        "/api/agent/test",
        {
          method: "POST",
          body: JSON.stringify({ provider: settings?.aiProvider }),
        }
      );
      setTestResult(res);
      await refreshProviderStatus(settings?.aiProvider);
      await refreshAgentRuns();
    } catch (error) {
      setTestResult({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setTestingAgent(false);
    }
  };

  const handleCopyInstall = async () => {
    const cmd =
      settings?.aiProvider === "codex-cli" ? CODEX_INSTALL_CMD : AGY_INSTALL_CMD;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedInstall(true);
      window.setTimeout(() => setCopiedInstall(false), 2000);
    } catch {
      showToast("info", "Скопируйте команду вручную из поля");
    }
  };

  const handlePickPath = async (
    field: keyof StudioSettings,
    kind: "dir" | "file",
    filters?: Array<{ name: string; extensions: string[] }>
  ) => {
    const native = getStudioNative();
    if (!native?.isElectron) {
      showToast(
        "info",
        "Системный выбор папок работает в десктоп-версии (Electron). В браузере введите путь вручную."
      );
      return;
    }
    const current = settings ? String(settings[field] ?? "") : undefined;
    const picked =
      kind === "dir"
        ? await native.pickDirectory?.(current)
        : (await native.pickFile?.({ defaultPath: current, filters })) ??
          (await native.pickDirectory?.(current));

    if (picked && settings) {
      setSettings({ ...settings, [field]: picked });
    }
  };

  const handleAddFixRow = () => {
    const from = newFixFrom.trim();
    const to = newFixTo.trim();
    if (!from) return;
    setFixRows((prev) => {
      const existing = prev.findIndex((r) => r.from === from);
      if (existing >= 0) {
        const copy = [...prev];
        copy[existing] = { ...copy[existing], to };
        return copy;
      }
      return [...prev, { id: `fix-${Date.now()}-${from}`, from, to }];
    });
    setNewFixFrom("");
    setNewFixTo("");
  };

  const handleSaveGlobalFixes = async () => {
    setSavingFixes(true);
    try {
      const fixesObj: Record<string, string> = {};
      for (const row of fixRows) {
        const key = row.from.trim();
        if (key) {
          fixesObj[key] = row.to.trim();
        }
      }
      const res = await apiJson<{ fixes: Record<string, string> }>(
        "/api/settings/global-fixes",
        {
          method: "PUT",
          body: JSON.stringify({ fixes: fixesObj }),
        }
      );
      setFixRows(
        Object.entries(res.fixes).map(([from, to], idx) => ({
          id: `fix-${idx}-${from}`,
          from,
          to,
        }))
      );
      showToast("ok", "Глобальный словарь замен сохранён в config.json");
    } catch (error) {
      showToast(
        "err",
        `Не удалось сохранить словарь: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setSavingFixes(false);
    }
  };

  const pathFields: Array<{
    key: keyof StudioSettings;
    label: string;
    hint: string;
    kind: "dir" | "file";
    filters?: Array<{ name: string; extensions: string[] }>;
  }> = [
    {
      key: "workspaceRoot",
      label: "Корень воркспейса",
      hint: "Главная папка контент-воркспейса (например ~/CutdeckWorkspace)",
      kind: "dir",
    },
    {
      key: "reelsDir",
      label: "Папка с рилсами",
      hint: "Каталог reels/, где хранятся папки <YYYY-MM-DD>-<slug>",
      kind: "dir",
    },
    {
      key: "articleAssetsDir",
      label: "Папка иллюстраций статей",
      hint: "Сюда сохраняются сгенерированные схемы и вставленные скриншоты статей",
      kind: "dir",
    },
    {
      key: "planJsPath",
      label: "Файл контент-плана (plan.js)",
      hint: "Путь к content-plan/plan.js для двусторонней синхронизации",
      kind: "file",
      filters: [{ name: "JavaScript", extensions: ["js"] }],
    },
    {
      key: "downloadsDir",
      label: "Папка входящих видео (Загрузки)",
      hint: "Отсюда кнопка «Файлы загружены» подхватывает новые .MOV с iPhone",
      kind: "dir",
    },
    {
      key: "ctaAssetPath",
      label: "Анимация призыва TG CTA",
      hint: "Прозрачный .mov с плашкой подписки на Telegram-канал",
      kind: "file",
      filters: [{ name: "Video", extensions: ["mov", "mp4"] }],
    },
    {
      key: "reelScriptPath",
      label: "Скрипт монтажа (reel.py)",
      hint: "Локальный пайплайн reel-editor (HDR→SDR, Whisper, DeepFilterNet3, субтитры)",
      kind: "file",
      filters: [{ name: "Python", extensions: ["py"] }],
    },
    {
      key: "lintScriptPath",
      label: "Скрипт анти-ИИ линтера (lint.py)",
      hint: "Детерминированный линтер humanizer-ru для проверки постов и сценариев",
      kind: "file",
      filters: [{ name: "Python", extensions: ["py"] }],
    },
  ];

  const docTabs: Array<{ id: DocTab; label: string }> = [
    { id: "geminiMd", label: "GEMINI.md" },
    { id: "tgStyle", label: "tg-style.md" },
    { id: "threadsStyle", label: "threads-style.md" },
    { id: "articleStyle", label: "articles-style.md" },
    { id: "reelDirector", label: "reel-director" },
    { id: "reelEditor", label: "reel-editor" },
  ];

  if (loading && !settings) {
    return (
      <div className="flex h-72 items-center justify-center rounded-2xl border border-[#263656] bg-[#131e33] text-sm text-slate-300">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-amber-400" />
        Загружаю настройки студии...
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-y-auto bg-[#0b1222] px-8 py-6 space-y-6 pb-12 text-slate-100" data-testid="settings-page">
      {/* Toast */}
      {toast && (
        <div
          data-testid="settings-toast"
          className={`fixed bottom-5 right-5 z-50 flex max-w-md items-center gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-2xl backdrop-blur-md ${
            toast.kind === "ok"
              ? "border-emerald-500/40 bg-[#0f2422]/95 text-emerald-200"
              : toast.kind === "err"
              ? "border-rose-500/40 bg-[#2a121b]/95 text-rose-200"
              : "border-blue-500/40 bg-[#131e33]/95 text-blue-200"
          }`}
        >
          {toast.kind === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : toast.kind === "err" ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          ) : (
            <SettingsIcon className="h-4 w-4 shrink-0 text-blue-400" />
          )}
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-1 text-slate-400 hover:text-white"
            aria-label="Закрыть"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-400/25 bg-amber-400/15 text-amber-400">
            <SettingsIcon className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-white">Настройки и провайдеры</h1>
            <p className="text-xs text-slate-400">
              AI-движок, пути локального воркспейса, глобальные замены субтитров и журнал агента
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#263656] bg-[#131e33] px-3 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Обновить данные
        </button>
      </div>

      {/* SECTION 1: AI PROVIDER */}
      <section
        data-testid="settings-ai-section"
        className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Bot className="h-5 w-5 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                AI-провайдер ({settings?.aiProvider === "codex-cli" ? "Codex CLI" : "Antigravity CLI"})
              </h2>
              <p className="text-xs text-slate-400">
                Используется для разбора мыслей, написания постов, статей, сценариев и правок монтажа
              </p>
            </div>
          </div>

          {/* Status badge */}
          {providerStatus ? (
            providerStatus.installed ? (
              <span
                data-testid="agent-status-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-300"
              >
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                Подключён {providerStatus.version ? `(${providerStatus.version})` : ""}
              </span>
            ) : (
              <span
                data-testid="agent-status-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-400/15 px-3 py-1 text-xs font-semibold text-amber-300"
              >
                <span className="h-2 w-2 rounded-full bg-amber-400" />
                Не найден
              </span>
            )
          ) : (
            <span className="text-xs text-slate-500">Статус недоступен</span>
          )}
        </div>

        {/* Status detail or install hint */}
        {providerStatus && (
          <div
            className={`rounded-xl border p-3.5 text-xs ${
              providerStatus.installed
                ? "border-emerald-500/25 bg-[#0f172a] text-slate-300"
                : "border-amber-400/35 bg-amber-400/10 text-amber-100"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{providerStatus.message}</span>
              {providerStatus.binaryPath && (
                <code className="rounded bg-[#131e33] px-2 py-0.5 font-mono text-[11px] text-slate-300">
                  {providerStatus.binaryPath}
                </code>
              )}
            </div>

            {!providerStatus.installed && (
              <div className="mt-3 space-y-1.5">
                <div className="text-[11px] font-medium text-amber-200">
                  {settings?.aiProvider === "codex-cli"
                    ? "Установите Codex CLI и выполните вход в терминале:"
                    : "Установите Antigravity CLI одной командой в терминале:"}
                </div>
                <div className="flex items-center gap-2 rounded-lg border border-amber-400/30 bg-[#0b1222] px-3 py-2">
                  <code className="flex-1 overflow-x-auto font-mono text-[11px] text-amber-200">
                    {settings?.aiProvider === "codex-cli" ? CODEX_INSTALL_CMD : AGY_INSTALL_CMD}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyInstall()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#263656] bg-[#131e33] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-[#1e2d4a]"
                  >
                    {copiedInstall ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
                        Скопировано
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Копировать
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Provider inputs */}
        {settings &&
          (() => {
            const isCodex = settings.aiProvider === "codex-cli";
            const currentModel = (isCodex ? settings.codexModel : settings.agyModel) ?? "";
            const currentEffort = (isCodex ? settings.codexEffort : settings.agyEffort) ?? "";
            const modelsList =
              providerModels?.provider === settings.aiProvider ? providerModels.models : [];
            const matchedModel = modelsList.find((m) => m.id === currentModel);
            const isCustomValue =
              customModelMode || (Boolean(currentModel) && !matchedModel && modelsList.length > 0);
            const selectModelValue = isCustomValue ? "__custom__" : currentModel;

            const availableEfforts =
              matchedModel?.supportedEfforts?.length
                ? matchedModel.supportedEfforts
                : providerModels?.provider === settings.aiProvider &&
                  providerModels.defaultEfforts.length > 0
                ? providerModels.defaultEfforts
                : isCodex
                ? ["low", "medium", "high", "xhigh"]
                : ["none", "low", "medium", "high", "xhigh", "max"];

            const defaultEffortHint =
              matchedModel?.defaultEffort ||
              (providerModels?.provider === settings.aiProvider
                ? providerModels.cliDefaultEffort
                : undefined);

            const defaultModelHint =
              providerModels?.provider === settings.aiProvider
                ? providerModels.cliDefaultModel
                : undefined;

            const handleSelectModel = (val: string) => {
              if (val === "__custom__") {
                setCustomModelMode(true);
                return;
              }
              setCustomModelMode(false);
              const nextModelMeta = modelsList.find((m) => m.id === val);
              const nextPatch: Partial<StudioSettings> = isCodex
                ? { codexModel: val }
                : { agyModel: val };
              if (
                currentEffort &&
                nextModelMeta?.supportedEfforts?.length &&
                !nextModelMeta.supportedEfforts.includes(currentEffort)
              ) {
                if (isCodex) nextPatch.codexEffort = "";
                else nextPatch.agyEffort = "";
              }
              void handlePatchProviderSettings(nextPatch);
            };

            const handleSelectEffort = (val: string) => {
              const nextPatch: Partial<StudioSettings> = isCodex
                ? { codexEffort: val }
                : { agyEffort: val };
              void handlePatchProviderSettings(nextPatch);
            };

            return (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <label className="space-y-1.5 text-xs">
                  <span className="font-medium text-slate-300">Активный провайдер</span>
                  <select
                    data-testid="setting-aiProvider"
                    value={settings.aiProvider}
                    onChange={(e) => void handleSwitchProvider(e.target.value as AiProviderId)}
                    className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 text-xs text-white focus:border-amber-400 focus:outline-none cursor-pointer"
                  >
                    <option value="antigravity-cli">Antigravity CLI (agy)</option>
                    <option value="codex-cli">Codex CLI (codex)</option>
                  </select>
                  <p className="text-[11px] text-slate-500">
                    Настройки обоих CLI сохраняются отдельно
                  </p>
                </label>

                {isCodex ? (
                  <label className="space-y-1.5 text-xs">
                    <span className="font-medium text-slate-300">Путь к бинарю codex</span>
                    <input
                      type="text"
                      data-testid="setting-codexBinary"
                      value={settings.codexBinary ?? "codex"}
                      onChange={(e) => setSettings({ ...settings, codexBinary: e.target.value })}
                      placeholder="codex"
                      className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                    <p className="text-[11px] text-slate-500">
                      Имя в PATH (codex) или полный путь
                    </p>
                  </label>
                ) : (
                  <label className="space-y-1.5 text-xs">
                    <span className="font-medium text-slate-300">Путь к бинарю agy</span>
                    <input
                      type="text"
                      data-testid="setting-agyBinary"
                      value={settings.agyBinary}
                      onChange={(e) => setSettings({ ...settings, agyBinary: e.target.value })}
                      placeholder="agy"
                      className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                    <p className="text-[11px] text-slate-500">
                      Имя в PATH (agy) или полный путь
                    </p>
                  </label>
                )}

                <div className="space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-300">
                      {isCodex ? "Модель Codex" : "Модель Antigravity"}
                    </span>
                    <button
                      type="button"
                      disabled={loadingModels}
                      onClick={() => void refreshProviderModels(settings.aiProvider, true)}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200 disabled:opacity-50 cursor-pointer"
                      title="Обновить список моделей"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingModels ? "animate-spin" : ""}`} />
                      Обновить
                    </button>
                  </div>
                  <select
                    data-testid={isCodex ? "setting-codexModel" : "setting-agyModel"}
                    value={selectModelValue}
                    onChange={(e) => handleSelectModel(e.target.value)}
                    className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 text-xs text-white focus:border-amber-400 focus:outline-none cursor-pointer"
                  >
                    <option value="">
                      {defaultModelHint
                        ? `По умолчанию CLI (${defaultModelHint})`
                        : "По умолчанию CLI"}
                    </option>
                    {modelsList.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                      </option>
                    ))}
                    <option value="__custom__">Указать вручную…</option>
                  </select>
                  {isCustomValue && (
                    <input
                      type="text"
                      data-testid={isCodex ? "setting-codexModel-custom" : "setting-agyModel-custom"}
                      value={currentModel}
                      onChange={(e) =>
                        setSettings(
                          isCodex
                            ? { ...settings, codexModel: e.target.value }
                            : { ...settings, agyModel: e.target.value }
                        )
                      }
                      placeholder="Введите ID модели"
                      className="mt-1.5 h-8.5 w-full rounded-xl border border-amber-400/40 bg-[#0f172a] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                  )}
                  <p className="text-[11px] text-slate-500">
                    {providerModels?.source === "codex-cache"
                      ? "Загружено из локального кэша Codex CLI"
                      : providerModels?.source === "agy-cli"
                      ? "Загружено из Antigravity CLI"
                      : "Можно выбрать из списка или указать вручную"}
                  </p>
                </div>

                <label className="space-y-1.5 text-xs">
                  <span className="font-medium text-slate-300">Уровень мышления (effort)</span>
                  <select
                    data-testid={isCodex ? "setting-codexEffort" : "setting-agyEffort"}
                    value={currentEffort}
                    onChange={(e) => handleSelectEffort(e.target.value)}
                    className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 text-xs text-white focus:border-amber-400 focus:outline-none cursor-pointer"
                  >
                    <option value="">
                      {defaultEffortHint
                        ? `По умолчанию (${defaultEffortHint})`
                        : "По умолчанию"}
                    </option>
                    {availableEfforts.map((eff) => (
                      <option key={eff} value={eff}>
                        {EFFORT_LABELS[eff] ?? eff}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-500">
                    Низкий — быстрее для чата и правок, высокий — глубже для разборов и статей
                  </p>
                </label>
              </div>
            );
          })()}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="agent-test-btn"
              disabled={testingAgent}
              onClick={() => void handleTestAgent()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-50"
            >
              {testingAgent ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              Проверить связь
            </button>

            {testResult && (
              <div
                data-testid="agent-test-result"
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs ${
                  testResult.ok
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-500/35 bg-rose-500/10 text-rose-200"
                }`}
              >
                {testResult.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
                )}
                <span>{testResult.message}</span>
                {testResult.latencyMs !== undefined && (
                  <span className="font-mono text-[11px] opacity-80">
                    ({formatDurationMs(testResult.latencyMs)})
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* SECTION 1.1: TELEGRAM AUTOPOSTING (Bot API + MTProto) */}
      {settings && (
        <section
          data-testid="settings-telegram-section"
          className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Send className="h-5 w-5 text-sky-400" />
              <div>
                <h2 className="text-sm font-semibold text-white">Автопостинг в Telegram</h2>
                <p className="text-xs text-slate-400">
                  Bot API (простая настройка через @BotFather) или личный аккаунт MTProto (настоящая отложка Telegram)
                </p>
              </div>
            </div>

            <div className="inline-flex rounded-xl border border-[#263656] bg-[#0f172a] p-1 text-xs">
              {(
                [
                  { id: "bot", label: "Bot API (@BotFather)" },
                  { id: "mtproto", label: "MTProto (отложка TG)" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`tg-mode-${m.id}`}
                  onClick={() => {
                    const nextMode = m.id as TgPublishMode;
                    setSettings({ ...settings, tgPublishMode: nextMode });
                    setTgTestMsg(null);
                    void apiJson<StudioSettings>("/api/settings", {
                      method: "PUT",
                      body: JSON.stringify({ tgPublishMode: nextMode }),
                    })
                      .then((u) => {
                        setSettings(u);
                        return apiJson<TelegramStatusResponse>("/api/telegram/status");
                      })
                      .then((st) => setTgStatus(st))
                      .catch(() => {});
                  }}
                  className={`px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${
                    settings.tgPublishMode === m.id
                      ? "bg-sky-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="space-y-1.5 text-xs">
              <span className="font-medium text-slate-300">Канал по умолчанию</span>
              <input
                type="text"
                data-testid="setting-tgChannel"
                value={settings.tgChannel ?? ""}
                onChange={(e) => setSettings({ ...settings, tgChannel: e.target.value })}
                placeholder="@your_channel или -100..."
                className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <p className="text-[11px] text-slate-500">
                Для теста можно указать пустой тестовый канал, а потом сменить на основной
              </p>
            </label>

            {settings.tgPublishMode === "bot" ? (
              <label className="space-y-1.5 text-xs">
                <span className="font-medium text-slate-300">Токен бота (@BotFather)</span>
                <input
                  type="password"
                  data-testid="setting-tgBotToken"
                  value={settings.tgBotToken ?? ""}
                  onChange={(e) => setSettings({ ...settings, tgBotToken: e.target.value })}
                  placeholder="123456789:AAH..."
                  className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                />
                <p className="text-[11px] text-slate-500">
                  Добавьте бота администратором канала с правом публикации сообщений
                </p>
              </label>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1.5 text-xs">
                  <span className="font-medium text-slate-300">API ID (my.telegram.org)</span>
                  <input
                    type="text"
                    data-testid="setting-tgApiId"
                    value={settings.tgApiId ?? ""}
                    onChange={(e) => setSettings({ ...settings, tgApiId: e.target.value })}
                    placeholder="12345678"
                    className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="space-y-1.5 text-xs">
                  <span className="font-medium text-slate-300">API Hash</span>
                  <input
                    type="password"
                    data-testid="setting-tgApiHash"
                    value={settings.tgApiHash ?? ""}
                    onChange={(e) => setSettings({ ...settings, tgApiHash: e.target.value })}
                    placeholder="a1b2c3..."
                    className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </label>
              </div>
            )}
          </div>

          {settings.tgPublishMode === "mtproto" && (
            <div className="rounded-xl border border-[#243657] bg-[#0f172a] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-medium text-slate-200">Сессия личного аккаунта</span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border ${
                      tgStatus?.mtprotoConnected
                        ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                        : "border-amber-400/35 bg-amber-400/10 text-amber-200"
                    }`}
                  >
                    {tgStatus?.mtprotoConnected
                      ? `Подключён (${tgStatus.mtprotoUser || "Telegram"})`
                      : "Не авторизован"}
                  </span>
                </div>

                {tgStatus?.mtprotoConnected && (
                  <button
                    type="button"
                    onClick={() => {
                      void apiJson<{ ok: true }>("/api/telegram/mtproto/logout", { method: "POST" })
                        .then(() => apiJson<TelegramStatusResponse>("/api/telegram/status"))
                        .then((st) => {
                          setTgStatus(st);
                          setMtStep("idle");
                          showToast("ok", "Сессия MTProto отключена");
                        })
                        .catch(() => {});
                    }}
                    className="px-2.5 py-1 rounded-lg border border-rose-500/30 bg-rose-500/10 text-[11px] text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                  >
                    Выйти
                  </button>
                )}
              </div>

              {!tgStatus?.mtprotoConnected && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={mtPhone}
                      onChange={(e) => setMtPhone(e.target.value)}
                      placeholder="+7 999 123 45 67"
                      className="h-8.5 w-52 rounded-lg border border-[#263656] bg-[#131e33] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={mtBusy || !mtPhone.trim()}
                      onClick={() => {
                        setMtBusy(true);
                        setTgTestMsg(null);
                        void apiJson<StudioSettings>("/api/settings", {
                          method: "PUT",
                          body: JSON.stringify({
                            tgChannel: settings.tgChannel,
                            tgApiId: settings.tgApiId,
                            tgApiHash: settings.tgApiHash,
                          }),
                        })
                          .then(() =>
                            apiJson<{ ok: true; message: string }>("/api/telegram/mtproto/send-code", {
                              method: "POST",
                              body: JSON.stringify({
                                phone: mtPhone.trim(),
                                apiId: settings.tgApiId,
                                apiHash: settings.tgApiHash,
                              }),
                            }),
                          )
                          .then((res) => {
                            setMtStep("code");
                            setTgTestMsg({ ok: true, text: res.message });
                          })
                          .catch((err) =>
                            setTgTestMsg({
                              ok: false,
                              text: err instanceof Error ? err.message : String(err),
                            }),
                          )
                          .finally(() => setMtBusy(false));
                      }}
                      className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-45 cursor-pointer"
                    >
                      {mtBusy && mtStep === "idle" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Отправить код
                    </button>
                  </div>

                  {mtStep !== "idle" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={mtCode}
                        onChange={(e) => setMtCode(e.target.value)}
                        placeholder="Код из Telegram"
                        className="h-8.5 w-40 rounded-lg border border-[#263656] bg-[#131e33] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                      />
                      {mtStep === "password" && (
                        <input
                          type="password"
                          value={mtPassword}
                          onChange={(e) => setMtPassword(e.target.value)}
                          placeholder="2FA пароль"
                          className="h-8.5 w-44 rounded-lg border border-[#263656] bg-[#131e33] px-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                        />
                      )}
                      <button
                        type="button"
                        disabled={mtBusy || (!mtCode.trim() && !mtPassword.trim())}
                        onClick={() => {
                          setMtBusy(true);
                          void apiJson<{
                            ok: boolean;
                            needsPassword?: boolean;
                            user?: string;
                            message: string;
                          }>("/api/telegram/mtproto/verify-code", {
                            method: "POST",
                            body: JSON.stringify({
                              code: mtCode.trim(),
                              password: mtPassword.trim() || undefined,
                            }),
                          })
                            .then(async (res) => {
                              if (res.needsPassword) {
                                setMtStep("password");
                                setTgTestMsg({ ok: false, text: res.message });
                                return;
                              }
                              setMtStep("idle");
                              setMtCode("");
                              setMtPassword("");
                              setTgTestMsg({ ok: true, text: res.message });
                              const st = await apiJson<TelegramStatusResponse>("/api/telegram/status");
                              setTgStatus(st);
                            })
                            .catch((err) =>
                              setTgTestMsg({
                                ok: false,
                                text: err instanceof Error ? err.message : String(err),
                              }),
                            )
                            .finally(() => setMtBusy(false));
                        }}
                        className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-45 cursor-pointer"
                      >
                        {mtBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        Войти
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              data-testid="tg-save-config-btn"
              onClick={() => {
                void apiJson<StudioSettings>("/api/settings", {
                  method: "PUT",
                  body: JSON.stringify({
                    tgPublishMode: settings.tgPublishMode,
                    tgChannel: settings.tgChannel,
                    tgBotToken: settings.tgBotToken,
                    tgApiId: settings.tgApiId,
                    tgApiHash: settings.tgApiHash,
                  }),
                })
                  .then(async (u) => {
                    setSettings(u);
                    const st = await apiJson<TelegramStatusResponse>("/api/telegram/status");
                    setTgStatus(st);
                    showToast("ok", "Настройки Telegram сохранены");
                  })
                  .catch((err) =>
                    showToast("err", err instanceof Error ? err.message : String(err)),
                  );
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              Сохранить Telegram
            </button>

            <button
              type="button"
              data-testid="tg-test-btn"
              disabled={tgTesting}
              onClick={() => {
                setTgTesting(true);
                setTgTestMsg(null);
                void apiJson<StudioSettings>("/api/settings", {
                  method: "PUT",
                  body: JSON.stringify({
                    tgPublishMode: settings.tgPublishMode,
                    tgChannel: settings.tgChannel,
                    tgBotToken: settings.tgBotToken,
                    tgApiId: settings.tgApiId,
                    tgApiHash: settings.tgApiHash,
                  }),
                })
                  .then(() =>
                    settings.tgPublishMode === "bot"
                      ? apiJson<{ ok: boolean; message: string }>("/api/telegram/bot/test", {
                          method: "POST",
                          body: JSON.stringify({
                            token: settings.tgBotToken,
                            channel: settings.tgChannel,
                          }),
                        })
                      : apiJson<{ ok: boolean; message: string }>("/api/telegram/mtproto/test", {
                          method: "POST",
                          body: JSON.stringify({ channel: settings.tgChannel }),
                        }),
                  )
                  .then((res) => setTgTestMsg({ ok: res.ok, text: res.message }))
                  .catch((err) =>
                    setTgTestMsg({
                      ok: false,
                      text: err instanceof Error ? err.message : String(err),
                    }),
                  )
                  .finally(() => setTgTesting(false));
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-45 cursor-pointer"
            >
              {tgTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
              Проверить доступ
            </button>

            {tgTestMsg && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs ${
                  tgTestMsg.ok
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-500/35 bg-rose-500/10 text-rose-200"
                }`}
              >
                {tgTestMsg.text}
              </span>
            )}
          </div>
        </section>
      )}

      {/* SECTION 1.2: AUTHOR MEMORY */}
      <section
        data-testid="settings-memory-section"
        className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Brain className="h-5 w-5 text-violet-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Память автора ({memoryItems.length})
              </h2>
              <p className="text-xs text-slate-400">
                Контакты, ссылки, продукты и факты — ИИ запоминает их из твоих ответов и использует во всех постах, статьях и рилсах
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(["all", "contacts", "author", "product", "style", "fact"] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setMemoryFilter(cat)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer transition ${
                  memoryFilter === cat
                    ? "bg-violet-500/20 border-violet-400/40 text-violet-200"
                    : "bg-[#0f172a] border-[#243657] text-slate-400 hover:text-slate-200"
                }`}
              >
                {cat === "all" ? "Все" : MEMORY_CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        </div>

        {/* Add new memory fact */}
        <div className="grid grid-cols-1 gap-2 md:grid-cols-[170px_210px_1fr_auto]">
          <select
            data-testid="memory-new-category"
            value={newMemCat}
            onChange={(e) => setNewMemCat(e.target.value as MemoryCategory)}
            className="h-9 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 text-xs text-slate-200 focus:border-violet-400 focus:outline-none"
          >
            {(Object.keys(MEMORY_CATEGORY_LABELS) as MemoryCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {MEMORY_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
          <input
            data-testid="memory-new-key"
            type="text"
            value={newMemKey}
            onChange={(e) => setNewMemKey(e.target.value)}
            placeholder="Например: Telegram-канал"
            className="h-9 rounded-lg border border-[#263656] bg-[#0f172a] px-3 text-xs text-white placeholder:text-slate-500 focus:border-violet-400 focus:outline-none"
          />
          <input
            data-testid="memory-new-value"
            type="text"
            value={newMemValue}
            onChange={(e) => setNewMemValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newMemKey.trim() && newMemValue.trim() && !savingMemory) {
                e.preventDefault();
                setSavingMemory(true);
                void apiJson<{ items: AuthorMemoryItem[] }>("/api/memory", {
                  method: "POST",
                  body: JSON.stringify({
                    projectId,
                    category: newMemCat,
                    key: newMemKey.trim(),
                    value: newMemValue.trim(),
                  }),
                })
                  .then((res) => {
                    setMemoryItems(res.items);
                    setNewMemKey("");
                    setNewMemValue("");
                    showToast("ok", "Факт сохранён в память");
                  })
                  .catch((err) =>
                    showToast("err", err instanceof Error ? err.message : "Ошибка сохранения"),
                  )
                  .finally(() => setSavingMemory(false));
              }
            }}
            placeholder="Значение (например: @your_channel)"
            className="h-9 rounded-lg border border-[#263656] bg-[#0f172a] px-3 text-xs text-white placeholder:text-slate-500 focus:border-violet-400 focus:outline-none"
          />
          <button
            type="button"
            data-testid="memory-add-btn"
            disabled={savingMemory || !newMemKey.trim() || !newMemValue.trim()}
            onClick={() => {
              setSavingMemory(true);
              void apiJson<{ items: AuthorMemoryItem[] }>("/api/memory", {
                method: "POST",
                body: JSON.stringify({
                  projectId,
                  category: newMemCat,
                  key: newMemKey.trim(),
                  value: newMemValue.trim(),
                }),
              })
                .then((res) => {
                  setMemoryItems(res.items);
                  setNewMemKey("");
                  setNewMemValue("");
                  showToast("ok", "Факт сохранён в память");
                })
                .catch((err) =>
                  showToast("err", err instanceof Error ? err.message : "Ошибка сохранения"),
                )
                .finally(() => setSavingMemory(false));
            }}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-violet-600 px-3.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-45 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            Добавить
          </button>
        </div>

        {/* Memory list */}
        <div className="space-y-2" data-testid="memory-list">
          {memoryItems
            .filter((m) => memoryFilter === "all" || m.category === memoryFilter)
            .map((m) => (
              <div
                key={m.id}
                data-testid={`memory-row-${m.id}`}
                className="rounded-xl border border-[#1f2e4b] bg-[#0f172a] p-3"
              >
                {editingMemId === m.id ? (
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-[160px_200px_1fr_auto]">
                    <select
                      value={editMemCat}
                      onChange={(e) => setEditMemCat(e.target.value as MemoryCategory)}
                      className="h-8.5 rounded-lg border border-[#263656] bg-[#131e33] px-2 text-xs text-slate-200"
                    >
                      {(Object.keys(MEMORY_CATEGORY_LABELS) as MemoryCategory[]).map((cat) => (
                        <option key={cat} value={cat}>
                          {MEMORY_CATEGORY_LABELS[cat]}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={editMemKey}
                      onChange={(e) => setEditMemKey(e.target.value)}
                      className="h-8.5 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white"
                    />
                    <input
                      type="text"
                      value={editMemValue}
                      onChange={(e) => setEditMemValue(e.target.value)}
                      className="h-8.5 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-white"
                    />
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={savingMemory || !editMemKey.trim() || !editMemValue.trim()}
                        onClick={() => {
                          setSavingMemory(true);
                          void apiJson<{ items: AuthorMemoryItem[] }>(
                            `/api/memory/${encodeURIComponent(m.id)}`,
                            {
                              method: "PATCH",
                              body: JSON.stringify({
                                category: editMemCat,
                                key: editMemKey.trim(),
                                value: editMemValue.trim(),
                              }),
                            },
                          )
                            .then((res) => {
                              setMemoryItems(res.items);
                              setEditingMemId(null);
                              showToast("ok", "Факт обновлён");
                            })
                            .catch((err) =>
                              showToast(
                                "err",
                                err instanceof Error ? err.message : "Ошибка обновления",
                              ),
                            )
                            .finally(() => setSavingMemory(false));
                        }}
                        className="inline-flex h-8.5 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-medium text-white hover:bg-emerald-500 cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Сохранить
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingMemId(null)}
                        className="inline-flex h-8.5 items-center rounded-lg border border-[#263656] bg-[#131e33] px-2 text-xs text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-white">{m.key}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[#162440] text-[10px] text-slate-300">
                          {MEMORY_CATEGORY_LABELS[m.category]}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] ${
                            m.source === "auto"
                              ? "bg-violet-500/15 text-violet-300"
                              : "bg-slate-700/40 text-slate-400"
                          }`}
                        >
                          {m.source === "auto" ? "Авто" : "Вручную"}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 break-words">{m.value}</p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        title="Редактировать"
                        onClick={() => {
                          setEditingMemId(m.id);
                          setEditMemCat(m.category);
                          setEditMemKey(m.key);
                          setEditMemValue(m.value);
                        }}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Удалить"
                        onClick={() => {
                          void apiJson<{ items: AuthorMemoryItem[] }>(
                            `/api/memory/${encodeURIComponent(m.id)}`,
                            { method: "DELETE" },
                          )
                            .then((res) => {
                              setMemoryItems(res.items);
                              showToast("ok", "Факт удалён из памяти");
                            })
                            .catch(() => {});
                        }}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}

          {memoryItems.filter((m) => memoryFilter === "all" || m.category === memoryFilter)
            .length === 0 && (
            <p className="text-xs text-slate-500 py-2">
              Пока пусто. Добавь базовые контакты и факты вручную или отвечай на уточнения ИИ — он сохранит их сюда сам.
            </p>
          )}
        </div>
      </section>

      {/* SECTION 1.5: PIPELINES CONFIG */}
      <section
        data-testid="settings-pipeline-section"
        className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <Sliders className="h-5 w-5 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">Пайплайны ИИ</h2>
              <p className="text-xs text-slate-400">
                Управление сборкой постов и дополнительными инструкциями
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="save-pipeline-btn"
            disabled={savingPipeline}
            onClick={() => void handleSavePipeline()}
            className="inline-flex h-8.5 items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
          >
            {savingPipeline ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Сохранить пайплайн
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="flex items-center gap-2.5 rounded-xl border border-[#263656] bg-[#0f172a] px-3.5 py-2.5 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={pipelineCfg.tgAutoHumanize}
              onChange={(e) =>
                setPipelineCfg((prev) => ({
                  ...prev,
                  tgAutoHumanize: e.target.checked,
                }))
              }
              className="h-4 w-4 accent-amber-400"
            />
            Авто-чистка стиля после генерации
          </label>

          <label className="space-y-1 text-xs">
            <span className="font-medium text-slate-300">Объём «Для вас»</span>
            <input
              type="text"
              value={pipelineCfg.tgTargetWordsForYou}
              onChange={(e) =>
                setPipelineCfg((prev) => ({
                  ...prev,
                  tgTargetWordsForYou: e.target.value,
                }))
              }
              className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 text-xs text-white focus:border-amber-400 focus:outline-none"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="font-medium text-slate-300">Объём «Дневник»</span>
            <input
              type="text"
              value={pipelineCfg.tgTargetWordsDiary}
              onChange={(e) =>
                setPipelineCfg((prev) => ({
                  ...prev,
                  tgTargetWordsDiary: e.target.value,
                }))
              }
              className="h-9 w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3 text-xs text-white focus:border-amber-400 focus:outline-none"
            />
          </label>
        </div>

        <label className="block space-y-1.5 text-xs">
          <span className="font-medium text-slate-300">
            Дополнительные указания для пайплайна ТГ-постов
          </span>
          <textarea
            rows={3}
            value={pipelineCfg.tgExtraPrompt}
            onChange={(e) =>
              setPipelineCfg((prev) => ({
                ...prev,
                tgExtraPrompt: e.target.value,
              }))
            }
            placeholder="Например: пиши короткими абзацами по 1-2 предложения, чаще добавляй конкретные цифры..."
            className="w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3.5 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none resize-y"
          />
        </label>

        <div className="pt-2 border-t border-[#1f2e4b] space-y-3">
          <label className="flex items-center gap-2.5 rounded-xl border border-[#263656] bg-[#0f172a] px-3.5 py-2.5 text-xs text-slate-200 cursor-pointer w-fit">
            <input
              type="checkbox"
              checked={pipelineCfg.threadsAutoHumanize !== false}
              onChange={(e) =>
                setPipelineCfg((prev) => ({
                  ...prev,
                  threadsAutoHumanize: e.target.checked,
                }))
              }
              className="h-4 w-4 accent-emerald-400"
            />
            Авто-чистка и проверка лимитов Threads после генерации
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="font-medium text-slate-300">
              Дополнительные указания для пайплайна Threads
            </span>
            <textarea
              rows={2}
              value={pipelineCfg.threadsExtraPrompt ?? ""}
              onChange={(e) =>
                setPipelineCfg((prev) => ({
                  ...prev,
                  threadsExtraPrompt: e.target.value,
                }))
              }
              placeholder="Например: больше живого юмора разработчика, не ставить ссылки в 1-й пост..."
              className="w-full rounded-xl border border-[#263656] bg-[#0f172a] px-3.5 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none resize-y"
            />
          </label>
        </div>
      </section>

      {/* SECTION 2: WORKSPACE FOLDERS & PATHS */}
      {settings && (
        <section
          data-testid="settings-paths-section"
          className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <FolderOpen className="h-5 w-5 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">Папки и пути воркспейса</h2>
              <p className="text-xs text-slate-400">
                Полностью настраиваемые локальные пути к файлам, рилсам, скриптам и плашкам
              </p>
            </div>
          </div>

          <div className="space-y-3">
            {pathFields.map((field) => (
              <div
                key={field.key}
                className="grid grid-cols-1 gap-1.5 rounded-xl border border-[#1f2e4b] bg-[#0f172a] p-3 md:grid-cols-[240px_1fr]"
              >
                <div className="pr-2">
                  <label
                    htmlFor={`setting-${field.key}`}
                    className="block text-xs font-semibold text-slate-200"
                  >
                    {field.label}
                  </label>
                  <p className="mt-0.5 text-[11px] text-slate-500">{field.hint}</p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    id={`setting-${field.key}`}
                    data-testid={`setting-${field.key}`}
                    type="text"
                    value={String(settings[field.key] ?? "")}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        [field.key]: e.target.value,
                      })
                    }
                    className="h-9 flex-1 rounded-lg border border-[#263656] bg-[#131e33] px-3 font-mono text-xs text-white focus:border-amber-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePickPath(field.key, field.kind, field.filters)}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[#263656] bg-[#192845] px-3 text-xs font-medium text-slate-200 transition hover:border-amber-400/60 hover:bg-[#22355a]"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
                    Выбрать...
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Auto export toggle & save */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#263656] pt-4">
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-xs text-slate-200">
              <input
                type="checkbox"
                data-testid="setting-autoExportPlanJs"
                checked={settings.autoExportPlanJs}
                onChange={(e) =>
                  setSettings({ ...settings, autoExportPlanJs: e.target.checked })
                }
                className="h-4 w-4 rounded accent-amber-400"
              />
              <span>Авто-экспортировать изменения обратно в content-plan/plan.js</span>
            </label>

            <button
              type="button"
              data-testid="save-settings-btn"
              disabled={savingSettings}
              onClick={() => void handleSaveSettings()}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-amber-400 px-5 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
            >
              {savingSettings ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              Сохранить настройки
            </button>
          </div>
        </section>
      )}

      {/* SECTION 3: GLOBAL SUBTITLE FIXES */}
      <section
        data-testid="settings-fixes-section"
        className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Languages className="h-5 w-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Глобальный словарь замен субтитров (config.json → fixes)
              </h2>
              <p className="text-xs text-slate-400">
                Применяется ко всем рилсам автоматически (например, опечатки Whisper в терминах)
              </p>
            </div>
          </div>
          {fixesConfigPath && (
            <code className="rounded-lg bg-[#0f172a] px-2.5 py-1 font-mono text-[11px] text-slate-400 border border-[#263656]">
              {fixesConfigPath}
            </code>
          )}
        </div>

        {/* Add new fix row */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <input
            type="text"
            data-testid="global-fix-from-input"
            value={newFixFrom}
            onChange={(e) => setNewFixFrom(e.target.value)}
            placeholder="Исходное слово (напр. Куа)"
            className="h-9 rounded-xl border border-[#263656] bg-[#0f172a] px-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
          />
          <input
            type="text"
            data-testid="global-fix-to-input"
            value={newFixTo}
            onChange={(e) => setNewFixTo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAddFixRow();
              }
            }}
            placeholder="Замена (напр. QA)"
            className="h-9 rounded-xl border border-[#263656] bg-[#0f172a] px-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
          />
          <button
            type="button"
            data-testid="global-fix-add-btn"
            onClick={handleAddFixRow}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-[#263656] bg-[#192845] px-4 text-xs font-medium text-slate-100 hover:bg-[#22355a]"
          >
            <Plus className="h-3.5 w-3.5 text-amber-400" />
            Добавить
          </button>
        </div>

        {/* Editable table */}
        <div className="overflow-hidden rounded-xl border border-[#263656] bg-[#0f172a]">
          {fixRows.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500">
              Словарь пуст. Добавьте первую замену выше.
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-[#1f2e4b]">
              {fixRows.map((row) => (
                <div
                  key={row.id}
                  className="grid grid-cols-[1fr_24px_1fr_auto] items-center gap-2 px-3 py-2"
                >
                  <input
                    type="text"
                    value={row.from}
                    onChange={(e) =>
                      setFixRows((prev) =>
                        prev.map((r) => (r.id === row.id ? { ...r, from: e.target.value } : r))
                      )
                    }
                    className="h-8 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
                  />
                  <span className="text-center text-xs text-slate-500">→</span>
                  <input
                    type="text"
                    value={row.to}
                    onChange={(e) =>
                      setFixRows((prev) =>
                        prev.map((r) => (r.id === row.id ? { ...r, to: e.target.value } : r))
                      )
                    }
                    className="h-8 rounded-lg border border-[#263656] bg-[#131e33] px-2.5 text-xs font-medium text-emerald-300 focus:border-amber-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setFixRows((prev) => prev.filter((r) => r.id !== row.id))}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                    aria-label="Удалить строку"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            data-testid="save-global-fixes-btn"
            disabled={savingFixes}
            onClick={() => void handleSaveGlobalFixes()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
          >
            {savingFixes ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Сохранить словарь
          </button>
        </div>
      </section>

      {/* SECTION 4: WORKSPACE DOCS & AGENT RUN LOGS */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Workspace Docs (Editable!) */}
        <section
          data-testid="settings-docs-section"
          className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 lg:col-span-6 flex flex-col"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <BookOpen className="h-5 w-5 text-emerald-400" />
              <div>
                <h2 className="text-sm font-semibold text-white">Правила стиля и скиллы</h2>
                <p className="text-xs text-slate-400">
                  Редактируются прямо здесь и сразу применяются в ИИ
                </p>
              </div>
            </div>
            <button
              type="button"
              data-testid="save-doc-btn"
              disabled={savingDoc || !docs}
              onClick={() => void handleSaveDoc()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
            >
              {savingDoc ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Сохранить
            </button>
          </div>

          <div className="mb-3 flex flex-wrap gap-1.5">
            {docTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`doc-tab-${tab.id}`}
                onClick={() => setActiveDocTab(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  activeDocTab === tab.id
                    ? "bg-[#223454] text-white"
                    : "border border-[#263656] bg-[#0f172a] text-slate-400 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <textarea
            value={docs?.[activeDocTab] ?? ""}
            onChange={(e) =>
              setDocs((prev) =>
                prev ? { ...prev, [activeDocTab]: e.target.value } : prev
              )
            }
            className="h-80 flex-1 overflow-auto rounded-xl border border-[#263656] bg-[#0f172a] p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-200 focus:border-amber-400 focus:outline-none resize-y"
          />
        </section>

        {/* Agent Run Logs */}
        <section
          data-testid="settings-runs-section"
          className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 lg:col-span-6 flex flex-col"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Activity className="h-5 w-5 text-blue-400" />
              <div>
                <h2 className="text-sm font-semibold text-white">Журнал запусков агента</h2>
                <p className="text-xs text-slate-400">Последние обращения к AI-провайдеру</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void refreshAgentRuns()}
              className="inline-flex items-center gap-1 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 py-1 text-xs text-slate-300 hover:text-white"
            >
              <RefreshCw className={`h-3 w-3 ${loadingRuns ? "animate-spin" : ""}`} />
              Обновить
            </button>
          </div>

          <div className="h-80 flex-1 overflow-auto rounded-xl border border-[#263656] bg-[#0f172a]">
            {agentRuns.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-slate-500">
                <ShieldCheck className="mb-2 h-6 w-6 text-slate-600" />
                Запусков AI-агента пока не зафиксировано.
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-[#263656] bg-[#131e33] text-[11px] text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">Время</th>
                    <th className="px-3 py-2 font-medium">Режим</th>
                    <th className="px-3 py-2 font-medium">Статус</th>
                    <th className="px-3 py-2 font-medium">Длит.</th>
                    <th className="px-3 py-2 font-medium">Запрос / Ошибка</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1b2944]">
                  {agentRuns.map((run) => (
                    <tr key={run.id} className="align-top hover:bg-[#152238]">
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-400">
                        {formatDateTime(run.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <span className="rounded bg-[#1b2944] px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                          {run.scope}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            run.status === "success"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : run.status === "error"
                              ? "bg-rose-500/15 text-rose-300"
                              : "bg-amber-400/15 text-amber-300"
                          }`}
                        >
                          {run.status === "success"
                            ? "OK"
                            : run.status === "error"
                            ? "Ошибка"
                            : "Выполняется"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-400">
                        {formatDurationMs(run.durationMs)}
                      </td>
                      <td className="max-w-[240px] px-3 py-2">
                        <div className="truncate text-slate-200" title={run.promptPreview}>
                          {run.promptPreview || "—"}
                        </div>
                        {run.error && (
                          <div className="mt-0.5 truncate text-[11px] text-rose-400" title={run.error}>
                            {run.error}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>

      {/* Local UI / UX Analytics */}
      <section
        data-testid="settings-ui-analytics"
        className="rounded-2xl border border-[#263656] bg-[#131e33] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">Аналитика UI</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[#263656] bg-[#0f172a] p-0.5 text-xs">
              {(
                [
                  { value: 7, label: "7 дней" },
                  { value: 30, label: "30 дней" },
                  { value: 0, label: "Всё время" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setAnalyticsDays(opt.value)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    analyticsDays === opt.value
                      ? "bg-[#263656] text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void refreshUiAnalytics(analyticsDays)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 py-1 text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${loadingAnalytics ? "animate-spin" : ""}`} />
              Обновить
            </button>

            <a
              href={`/api/analytics/export?days=${analyticsDays === 0 ? "all" : analyticsDays}`}
              download
              className="inline-flex items-center gap-1 rounded-lg border border-[#263656] bg-[#0f172a] px-2.5 py-1 text-xs text-slate-300 hover:text-white"
            >
              <Download className="h-3 w-3" />
              JSON
            </a>

            <button
              type="button"
              disabled={clearingAnalytics || !uiAnalytics || uiAnalytics.totalEvents === 0}
              onClick={() => void handleClearAnalytics()}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-40 cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              Очистить
            </button>
          </div>
        </div>

        {uiAnalytics && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-white/[0.06] bg-[#0f172a] px-3.5 py-2.5">
                <div className="text-[11px] text-slate-400">Всего действий</div>
                <div className="mt-0.5 text-lg font-semibold text-white">
                  {uiAnalytics.totalEvents}
                </div>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-[#0f172a] px-3.5 py-2.5">
                <div className="text-[11px] text-slate-400">Кликов</div>
                <div className="mt-0.5 text-lg font-semibold text-amber-300">
                  {uiAnalytics.totalClicks}
                </div>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-[#0f172a] px-3.5 py-2.5">
                <div className="text-[11px] text-slate-400">Сессий</div>
                <div className="mt-0.5 text-lg font-semibold text-slate-100">
                  {uiAnalytics.sessionsCount}
                </div>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-[#0f172a] px-3.5 py-2.5">
                <div className="text-[11px] text-slate-400">Активных дней</div>
                <div className="mt-0.5 text-lg font-semibold text-emerald-300">
                  {uiAnalytics.activeDays}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Screen usage breakdown */}
              <div className="rounded-xl border border-white/[0.06] bg-[#0f172a] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-200">Разделы</span>
                  {uiAnalytics.unusedScreens.length > 0 && (
                    <span className="text-[11px] text-slate-400">
                      Не открывались: {uiAnalytics.unusedScreens.length}
                    </span>
                  )}
                </div>

                <div className="space-y-2">
                  {uiAnalytics.byScreen.map((s) => (
                    <div key={s.screen} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className={s.total === 0 ? "text-slate-500" : "text-slate-200"}>
                          {s.label}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {s.total === 0 ? (
                            <span className="text-rose-400/80">не используется</span>
                          ) : (
                            `${s.visits} перех. · ${s.clicks} клик. (${s.sharePct}%)`
                          )}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                        <div
                          className={`h-full rounded-full ${
                            s.total === 0 ? "bg-transparent" : "bg-amber-400"
                          }`}
                          style={{ width: `${Math.max(s.total > 0 ? 3 : 0, s.sharePct)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Top & Rare actions */}
              <div className="rounded-xl border border-white/[0.06] bg-[#0f172a] p-4 space-y-3">
                <span className="block text-xs font-semibold text-slate-200">
                  Частые действия
                </span>
                {uiAnalytics.topTargets.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Пока нет кликов за выбранный период.
                  </p>
                ) : (
                  <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                    {uiAnalytics.topTargets.slice(0, 15).map((t) => (
                      <div
                        key={`${t.screen}-${t.target}-${t.eventType}`}
                        className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <span className="shrink-0 rounded bg-[#1b2944] px-1.5 py-0.5 text-[10px] text-slate-400">
                            {t.screen}
                          </span>
                          <span className="truncate text-slate-200" title={t.target}>
                            {t.label}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] font-semibold text-amber-300">
                          {t.count}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {uiAnalytics.rareTargets.length > 0 && (
                  <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                    <span className="block text-[11px] font-semibold text-slate-400">
                      Редко нажималось (1–2 раза)
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {uiAnalytics.rareTargets.slice(0, 12).map((t) => (
                        <span
                          key={`rare-${t.screen}-${t.target}`}
                          title={`${t.screen}: ${t.target}`}
                          className="rounded-md border border-white/[0.07] bg-white/[0.02] px-2 py-0.5 text-[10.5px] text-slate-400"
                        >
                          {t.label} ({t.count})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
