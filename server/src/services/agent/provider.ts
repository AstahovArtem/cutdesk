import crypto from "node:crypto";
import type {
  AgentStreamEvent,
  ChatAttachment,
  ChatScope,
  ProviderStatus,
} from "@studio/shared";
import type { StudioDb } from "../../db/database.js";
import type { SettingsService } from "../settingsService.js";
import { AntigravityCliProvider } from "./antigravityCli.js";
import { CodexCliProvider } from "./codexCli.js";

export interface AgentRunOptions {
  externalSessionId?: string | null;
  attachments?: ChatAttachment[];
  jsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  isolateWorkspace?: boolean;
  allowVisualReview?: boolean;
  effort?: "low" | "medium" | "high";
}

export interface AgentRunResult {
  text: string;
  externalSessionId?: string;
}

export interface AgentProvider {
  readonly id: string;
  readonly name: string;
  getStatus(): Promise<ProviderStatus>;
  testConnection(): Promise<{ ok: boolean; message: string; latencyMs?: number }>;
  runText(prompt: string, opts?: AgentRunOptions): Promise<AgentRunResult>;
  streamTurn(
    prompt: string,
    onEvent: (ev: AgentStreamEvent) => void,
    opts?: AgentRunOptions
  ): Promise<AgentRunResult>;
}

const PREVIEW_LIMIT = 300;

function makePreview(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= PREVIEW_LIMIT) return normalized;
  return `${normalized.slice(0, PREVIEW_LIMIT - 1)}…`;
}

export class AgentRegistry {
  private readonly providers = new Map<string, AgentProvider>();

  constructor(
    private readonly studioDb: StudioDb,
    private readonly settingsService: SettingsService
  ) {}

  register(provider: AgentProvider): void {
    this.providers.set(provider.id, provider);
  }

  getProvider(id: string): AgentProvider | undefined {
    return this.providers.get(id);
  }

  listProviders(): AgentProvider[] {
    return Array.from(this.providers.values());
  }

  getActiveProvider(overrideId?: string): AgentProvider {
    const activeId =
      overrideId?.trim() ||
      this.settingsService.getSettings().aiProvider ||
      "antigravity-cli";
    const provider =
      this.providers.get(activeId) ?? this.providers.get("antigravity-cli");
    if (!provider) {
      throw new Error(`AI-провайдер "${activeId}" не зарегистрирован`);
    }
    return provider;
  }

  async getStatus(providerId?: string): Promise<ProviderStatus> {
    return this.getActiveProvider(providerId).getStatus();
  }

  async getAllStatuses(): Promise<ProviderStatus[]> {
    return Promise.all(this.listProviders().map((p) => p.getStatus()));
  }

  async testConnection(providerId?: string): Promise<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  }> {
    return this.getActiveProvider(providerId).testConnection();
  }

  async runText(
    scope: ChatScope,
    prompt: string,
    opts?: AgentRunOptions
  ): Promise<AgentRunResult> {
    const provider = this.getActiveProvider();
    const runId = crypto.randomUUID();
    const startedAt = Date.now();

    this.settingsService.recordAgentRun({
      id: runId,
      provider: provider.id,
      scope,
      promptPreview: makePreview(prompt),
      status: "running",
      durationMs: null,
      outputPreview: null,
      error: null,
      createdAt: new Date(startedAt).toISOString(),
    });

    try {
      const result = await provider.runText(prompt, opts);
      this.settingsService.updateAgentRun(runId, {
        status: "success",
        durationMs: Date.now() - startedAt,
        outputPreview: makePreview(result.text),
        error: null,
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.settingsService.updateAgentRun(runId, {
        status: "error",
        durationMs: Date.now() - startedAt,
        error: message,
      });
      throw err;
    }
  }

  async streamTurn(
    scope: ChatScope,
    prompt: string,
    onEvent: (ev: AgentStreamEvent) => void,
    opts?: AgentRunOptions
  ): Promise<AgentRunResult> {
    const provider = this.getActiveProvider();
    const runId = crypto.randomUUID();
    const startedAt = Date.now();

    this.settingsService.recordAgentRun({
      id: runId,
      provider: provider.id,
      scope,
      promptPreview: makePreview(prompt),
      status: "running",
      durationMs: null,
      outputPreview: null,
      error: null,
      createdAt: new Date(startedAt).toISOString(),
    });

    try {
      const result = await provider.streamTurn(prompt, onEvent, opts);
      this.settingsService.updateAgentRun(runId, {
        status: "success",
        durationMs: Date.now() - startedAt,
        outputPreview: makePreview(result.text),
        error: null,
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.settingsService.updateAgentRun(runId, {
        status: "error",
        durationMs: Date.now() - startedAt,
        error: message,
      });
      throw err;
    }
  }

  /** Direct handle to StudioDb for future provider extensions if needed. */
  protected getDb(): StudioDb {
    return this.studioDb;
  }
}

export function createAgentRegistry(
  studioDb: StudioDb,
  settingsService: SettingsService
): AgentRegistry {
  const registry = new AgentRegistry(studioDb, settingsService);
  registry.register(new AntigravityCliProvider(settingsService));
  registry.register(new CodexCliProvider(settingsService));
  return registry;
}
