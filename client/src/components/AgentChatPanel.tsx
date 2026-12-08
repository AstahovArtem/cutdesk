import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AgentStreamEvent,
  ChatMessage,
  ChatScope,
  ChatSession,
  ProviderStatus,
} from "@studio/shared";
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  Copy,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Wrench,
} from "lucide-react";
import { api, type AgentAction } from "../api/client";

export interface QuickAction {
  id: string;
  label: string;
  prompt: string;
  action: AgentAction;
}

export interface ExternalChatTrigger {
  id: number;
  prompt: string;
  action: AgentAction;
}

interface AgentChatPanelProps {
  scope: ChatScope;
  itemId?: string | null;
  itemContext?: Record<string, unknown>;
  title?: string;
  subtitle?: string;
  quickActions: QuickAction[];
  applyLabel?: string;
  onApplyText?: (text: string) => void;
  externalTrigger?: ExternalChatTrigger | null;
  providerStatus?: ProviderStatus | null;
}

export function AgentChatPanel({
  scope,
  itemId,
  itemContext,
  title = "ИИ-редактор",
  subtitle = "Работает по правилам воркспейса",
  quickActions,
  applyLabel = "Вставить в редактор",
  onApplyText,
  externalTrigger,
  providerStatus,
}: AgentChatPanelProps) {
  const [session, setSession] = useState<ChatSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingSession, setLoadingSession] = useState(false);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef<boolean>(true);
  const pollTimerRef = useRef<number | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const lastTriggerIdRef = useRef<number>(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      // Intentionally do NOT cancel the backend AI job on unmount — it finishes in background!
    };
  }, []);

  const stopPollingActive = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadSession = useCallback(async () => {
    stopPollingActive();
    setLoadingSession(true);
    setError(null);
    try {
      const sessions = await api.getAgentSessions(scope, itemId ?? undefined);
      if (!mountedRef.current) return;
      if (sessions.length > 0) {
        const latest = sessions[0];
        setSession(latest);
        setMessages(latest.messages ?? []);

        // Check if an AI turn is still running in the background for this session!
        const active = await api.getSessionActiveJob(latest.id).catch(() => null);
        if (!mountedRef.current) return;
        if (active?.running && active.job) {
          setStreaming(true);
          setActiveJobId(active.job.id);
          setStreamText(active.job.partialText ?? "");
          setStatusHint("ИИ дорабатывает ответ в фоне...");
          pollTimerRef.current = window.setInterval(() => {
            void (async () => {
              const check = await api.getSessionActiveJob(latest.id).catch(() => null);
              if (!mountedRef.current) return;
              if (check?.running && check.job) {
                setStreamText(check.job.partialText ?? "");
              } else {
                stopPollingActive();
                setStreaming(false);
                setActiveJobId(null);
                setStreamText("");
                setStatusHint(null);
                const refreshed = await api
                  .getAgentSessions(scope, itemId ?? undefined)
                  .catch(() => null);
                if (mountedRef.current && refreshed && refreshed.length > 0) {
                  setSession(refreshed[0]);
                  setMessages(refreshed[0].messages ?? []);
                }
              }
            })();
          }, 1200);
        }
      } else {
        setSession(null);
        setMessages([]);
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(
          err instanceof Error ? err.message : "Не удалось загрузить историю чата",
        );
      }
    } finally {
      if (mountedRef.current) {
        setLoadingSession(false);
      }
    }
  }, [scope, itemId, stopPollingActive]);

  useEffect(() => {
    setStreaming(false);
    setActiveJobId(null);
    setStreamText("");
    setStatusHint(null);
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamText, statusHint]);

  const ensureSession = useCallback(async (): Promise<ChatSession> => {
    if (session) return session;
    const created = await api.createAgentSession(scope, itemId ?? undefined);
    setSession(created);
    setMessages(created.messages ?? []);
    return created;
  }, [session, scope, itemId]);

  const sendMessage = useCallback(
    async (text: string, action: AgentAction = "chat") => {
      const trimmed = text.trim();
      if (!trimmed || streaming) return;

      setError(null);
      setStreaming(true);
      setStreamText("");
      setStatusHint("Подключаюсь к ИИ...");

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const activeSession = await ensureSession();

        const optimisticUser: ChatMessage = {
          id: `temp-user-${Date.now()}`,
          sessionId: activeSession.id,
          role: "user",
          content: trimmed,
          attachments: [],
          createdAt: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, optimisticUser]);
        setInput("");

        let accumulated = "";

        const handleEvent = (ev: AgentStreamEvent & { jobId?: string }) => {
          if (!mountedRef.current) return;
          if (ev.jobId) {
            setActiveJobId(ev.jobId);
          }
          if (ev.type === "start") {
            setStatusHint("Думает... (можно переключиться на другую вкладку)");
          } else if (ev.type === "thought") {
            setStatusHint(ev.text ? `Мысль: ${ev.text.slice(0, 80)}` : "Думает...");
          } else if (ev.type === "tool") {
            setStatusHint(
              ev.toolName ? `Инструмент: ${ev.toolName}` : "Выполняет действие...",
            );
          } else if (ev.type === "delta" && ev.text) {
            setStatusHint(null);
            accumulated += ev.text;
            setStreamText(accumulated);
          } else if (ev.type === "done") {
            setStatusHint(null);
            setActiveJobId(null);
            const finalText = ev.text || accumulated;
            if (finalText) {
              const assistantMsg: ChatMessage = {
                id: `assistant-${Date.now()}`,
                sessionId: activeSession.id,
                role: "assistant",
                content: finalText,
                attachments: [],
                createdAt: new Date().toISOString(),
              };
              setMessages((prev) => [...prev, assistantMsg]);
            }
            setStreamText("");
          } else if (ev.type === "error") {
            setActiveJobId(null);
            setError(ev.error || "Ошибка во время ответа ИИ");
          }
        };

        await api.streamAgentMessage(
          activeSession.id,
          {
            content: trimmed,
            action,
            itemContext,
          },
          handleEvent,
          controller.signal,
        );

        // If stream ended without explicit "done" event, commit accumulated text
        if (accumulated) {
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (last?.role === "assistant" && last.content === accumulated) {
              return prev;
            }
            return [
              ...prev,
              {
                id: `assistant-${Date.now()}`,
                sessionId: activeSession.id,
                role: "assistant",
                content: accumulated,
                attachments: [],
                createdAt: new Date().toISOString(),
              },
            ];
          });
          setStreamText("");
        }
      } catch (err) {
        if (mountedRef.current && (err as Error).name !== "AbortError") {
          setError(
            err instanceof Error
              ? err.message
              : "Не удалось получить ответ от ИИ-провайдера",
          );
        }
      } finally {
        if (mountedRef.current) {
          setStreaming(false);
          setActiveJobId(null);
          setStatusHint(null);
        }
        abortRef.current = null;
      }
    },
    [ensureSession, itemContext, streaming],
  );

  useEffect(() => {
    if (
      externalTrigger &&
      externalTrigger.id !== lastTriggerIdRef.current &&
      !streaming
    ) {
      lastTriggerIdRef.current = externalTrigger.id;
      void sendMessage(externalTrigger.prompt, externalTrigger.action);
    }
  }, [externalTrigger, sendMessage, streaming]);

  const handleResetSession = async () => {
    abortRef.current?.abort();
    setStreaming(false);
    setStreamText("");
    setError(null);
    try {
      const fresh = await api.createAgentSession(scope, itemId ?? undefined);
      setSession(fresh);
      setMessages([]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Не удалось создать новый диалог",
      );
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const aiUnavailable = providerStatus !== null && providerStatus !== undefined && !providerStatus.installed;

  return (
    <section
      data-testid={`agent-chat-${scope}`}
      className="flex flex-col h-full bg-[#101a2f] border-l border-[#223354] min-w-0"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#223354] flex items-center justify-between gap-2 bg-[#0e172a]">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-4 w-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-semibold text-white truncate">
              {title}
            </h3>
          </div>
          <p className="text-[11px] text-slate-400 truncate mt-0.5">
            {subtitle}
          </p>
        </div>

        <button
          type="button"
          data-testid="agent-chat-reset"
          onClick={handleResetSession}
          title="Начать новый диалог"
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-[#1c2a44] border border-transparent hover:border-[#2c4066] transition-colors cursor-pointer shrink-0"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Новый
        </button>
      </div>

      {/* Quick actions */}
      {quickActions.length > 0 && (
        <div className="px-3.5 py-2.5 border-b border-[#1d2c4a] flex flex-wrap gap-1.5 bg-[#0f182c]">
          {quickActions.map((qa) => (
            <button
              key={qa.id}
              type="button"
              data-testid={`quick-action-${qa.id}`}
              disabled={streaming}
              onClick={() => void sendMessage(qa.prompt, qa.action)}
              className="text-[11.5px] font-medium px-2.5 py-1 rounded-full bg-[#192743] hover:bg-[#22355a] text-slate-200 border border-[#2c4168] hover:border-amber-400/50 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {qa.label}
            </button>
          ))}
        </div>
      )}

      {/* Offline provider warning */}
      {aiUnavailable && (
        <div className="mx-3.5 mt-3 rounded-lg bg-amber-500/10 border border-amber-500/35 px-3 py-2.5 text-xs text-amber-200 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Провайдер agy не найден</div>
            <div className="text-amber-200/80 mt-0.5">
              Проверь путь к CLI в разделе «Настройки» или установи Antigravity CLI.
            </div>
          </div>
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-3">
        {loadingSession ? (
          <div className="flex items-center justify-center py-8 text-xs text-slate-400 gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Загрузка диалога...
          </div>
        ) : messages.length === 0 && !streamText ? (
          <div className="rounded-xl bg-[#142038] border border-dashed border-[#2a3f66] p-4 text-center space-y-1.5">
            <Sparkles className="h-5 w-5 text-amber-400/80 mx-auto" />
            <p className="text-xs font-medium text-slate-200">
              Выбери быстрое действие выше или напиши задачу
            </p>
            <p className="text-[11px] text-slate-400">
              ИИ видит текущую карточку, правила канала и стиль автора
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === "user";
            return (
              <div
                key={msg.id}
                data-testid={`chat-msg-${msg.role}`}
                className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
              >
                <div
                  className={`max-w-[94%] rounded-xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                    isUser
                      ? "bg-blue-600/90 text-white rounded-br-sm"
                      : "bg-[#1a2742] border border-[#2a3e63] text-slate-100 rounded-bl-sm"
                  }`}
                >
                  {msg.content}
                </div>

                {!isUser && (
                  <div className="flex items-center gap-1.5 mt-1.5">
                    {onApplyText && (
                      <button
                        type="button"
                        data-testid="agent-apply-btn"
                        onClick={() => onApplyText(msg.content)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 transition-colors cursor-pointer"
                      >
                        <ArrowDownToLine className="h-3 w-3" />
                        {applyLabel}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopy(msg.id, msg.content)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-slate-400 hover:text-slate-200 hover:bg-[#1c2a44] cursor-pointer"
                    >
                      {copiedId === msg.id ? (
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
                )}
              </div>
            );
          })
        )}

        {/* Active streaming preview */}
        {streamText && (
          <div className="flex flex-col items-start">
            <div className="max-w-[94%] rounded-xl rounded-bl-sm px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words bg-[#1a2742] border border-blue-500/40 text-slate-100">
              {streamText}
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-amber-400 animate-pulse align-middle" />
            </div>
          </div>
        )}

        {/* Subtle thought / tool status */}
        {statusHint && (
          <div className="flex items-center gap-2 text-[11.5px] text-slate-400 px-1">
            {statusHint.startsWith("Инструмент:") ? (
              <Wrench className="h-3.5 w-3.5 text-blue-400 animate-pulse" />
            ) : (
              <Loader2 className="h-3.5 w-3.5 text-amber-400 animate-spin" />
            )}
            <span className="truncate">{statusHint}</span>
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-rose-500/15 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Input box */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage(input, "chat");
        }}
        className="p-3 border-t border-[#223354] bg-[#0e172a]"
      >
        <div className="flex items-end gap-2">
          <textarea
            data-testid="agent-chat-input"
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendMessage(input, "chat");
              }
            }}
            placeholder="Напиши правку или вопрос... (Enter — отправить)"
            className="studio-input flex-1 px-3 py-2 text-xs leading-relaxed resize-none"
          />
          {streaming ? (
            <button
              type="button"
              onClick={() => {
                if (activeJobId) {
                  void api.cancelAgentJob(activeJobId);
                }
                abortRef.current?.abort();
                stopPollingActive();
                setStreaming(false);
                setActiveJobId(null);
                setStatusHint(null);
              }}
              title="Остановить генерацию"
              className="h-9 w-9 shrink-0 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 flex items-center justify-center cursor-pointer"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              data-testid="agent-chat-send"
              disabled={!input.trim()}
              title="Отправить"
              className="h-9 w-9 shrink-0 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Send className="h-4 w-4" />
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
