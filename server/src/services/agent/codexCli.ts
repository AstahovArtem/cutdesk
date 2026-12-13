import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentStreamEvent,
  ChatAttachment,
  ProviderModelOption,
  ProviderModelsResponse,
  ProviderStatus,
  StudioSettings,
} from "@studio/shared";
import type {
  AgentProvider,
  AgentRunOptions,
  AgentRunResult,
} from "./provider.js";

const execFileAsync = promisify(execFile);

export const CODEX_NOT_INSTALLED_MESSAGE =
  "Codex CLI (codex) не найден. Установите: npm install -g @openai/codex и выполните codex login.";

export interface SettingsProviderLike {
  getSettings(): StudioSettings;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const VERSION_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 45_000;

const CODEX_FALLBACK_EFFORTS = ["low", "medium", "high", "xhigh"];
const CODEX_FALLBACK_MODELS: ProviderModelOption[] = [
  { id: "gpt-5.4", label: "GPT-5.4", defaultEffort: "medium", supportedEfforts: CODEX_FALLBACK_EFFORTS },
  { id: "gpt-5.3-codex", label: "GPT-5.3 Codex", defaultEffort: "medium", supportedEfforts: CODEX_FALLBACK_EFFORTS },
  { id: "o3", label: "o3", defaultEffort: "medium", supportedEfforts: ["low", "medium", "high"] },
  { id: "o4-mini", label: "o4-mini", defaultEffort: "medium", supportedEfforts: ["low", "medium", "high"] },
];

export function listCodexModels(): ProviderModelsResponse {
  const codexDir = path.join(os.homedir(), ".codex");
  let cliDefaultModel: string | undefined;
  let cliDefaultEffort: string | undefined;

  try {
    const cfgPath = path.join(codexDir, "config.toml");
    if (fs.existsSync(cfgPath)) {
      const toml = fs.readFileSync(cfgPath, "utf8");
      const mMatch = toml.match(/^\s*model\s*=\s*"([^"]+)"/m);
      if (mMatch?.[1]) cliDefaultModel = mMatch[1].trim();
      const eMatch = toml.match(/^\s*model_reasoning_effort\s*=\s*"([^"]+)"/m);
      if (eMatch?.[1]) cliDefaultEffort = eMatch[1].trim();
    }
  } catch {
    // ignore config read issues
  }

  try {
    const cachePath = path.join(codexDir, "models_cache.json");
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
        models?: Array<{
          slug?: string;
          display_name?: string;
          visibility?: string;
          default_reasoning_level?: string;
          supported_reasoning_levels?: Array<{ effort?: string }>;
        }>;
      };
      const rawModels = Array.isArray(parsed.models) ? parsed.models : [];
      const visible = rawModels.filter(
        (m) => m && typeof m.slug === "string" && m.slug.trim() && m.visibility !== "hide"
      );
      if (visible.length > 0) {
        const models: ProviderModelOption[] = visible.map((m) => {
          const id = m.slug!.trim();
          const efforts = Array.isArray(m.supported_reasoning_levels)
            ? m.supported_reasoning_levels
                .map((x) => (typeof x?.effort === "string" ? x.effort.trim() : ""))
                .filter(Boolean)
            : [];
          return {
            id,
            label: (m.display_name || id).trim(),
            defaultEffort:
              typeof m.default_reasoning_level === "string"
                ? m.default_reasoning_level.trim()
                : undefined,
            supportedEfforts: efforts.length > 0 ? efforts : CODEX_FALLBACK_EFFORTS,
          };
        });
        return {
          provider: "codex-cli",
          models,
          defaultEfforts: CODEX_FALLBACK_EFFORTS,
          cliDefaultModel,
          cliDefaultEffort,
          source: "codex-cache",
        };
      }
    }
  } catch {
    // fall through to fallback list
  }

  return {
    provider: "codex-cli",
    models: CODEX_FALLBACK_MODELS,
    defaultEfforts: CODEX_FALLBACK_EFFORTS,
    cliDefaultModel,
    cliDefaultEffort,
    source: "fallback",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function buildFinalPrompt(prompt: string, opts?: AgentRunOptions): string {
  const parts: string[] = [prompt];

  if (opts?.attachments && opts.attachments.length > 0) {
    const nonImage = opts.attachments.filter((a) => a.kind !== "image");
    if (nonImage.length > 0) {
      const lines = nonImage.map((att: ChatAttachment) => `- [Файл] ${att.name}: ${att.path}`);
      parts.push(
        ["## Прикреплённые файлы", ...lines].join("\n"),
      );
    }
  }

  if (opts?.jsonSchema) {
    parts.push(
      `## Требуемая JSON-схема ответа\nВерни строго валидный JSON, соответствующий схеме:\n\`\`\`json\n${JSON.stringify(opts.jsonSchema, null, 2)}\n\`\`\``,
    );
  }

  return parts.join("\n\n");
}

function collectImagePaths(opts?: AgentRunOptions): string[] {
  if (!opts?.attachments || opts.attachments.length === 0) return [];
  const paths: string[] = [];
  for (const att of opts.attachments) {
    if (att.kind === "image" && att.path && fs.existsSync(att.path)) {
      paths.push(att.path);
    }
  }
  return paths;
}

export interface ParsedCodexJsonLine {
  threadId?: string;
  agentMessageText?: string;
  thoughtText?: string;
  toolName?: string;
  errorMessage?: string;
  completed?: boolean;
}

export function parseCodexJsonLine(rawLine: string): ParsedCodexJsonLine | null {
  const line = rawLine.trim();
  if (!line || !line.startsWith("{")) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(obj)) return null;

  const evType = asNonEmptyString(obj.type) ?? "";
  const out: ParsedCodexJsonLine = {};

  if (evType === "thread.started") {
    out.threadId = asNonEmptyString(obj.thread_id);
    return out;
  }

  if (evType === "turn.completed") {
    out.completed = true;
    return out;
  }

  if (evType === "error") {
    out.errorMessage = asNonEmptyString(obj.message) ?? "Ошибка Codex CLI";
    return out;
  }

  if (evType === "turn.failed") {
    const errObj = isRecord(obj.error) ? obj.error : undefined;
    out.errorMessage =
      (errObj && asNonEmptyString(errObj.message)) ??
      asNonEmptyString(obj.message) ??
      "Codex CLI завершил ход с ошибкой";
    return out;
  }

  if (evType === "item.updated" || evType === "item.completed" || evType === "item.started") {
    const item = isRecord(obj.item) ? obj.item : undefined;
    if (!item) return null;
    const itemType = asNonEmptyString(item.type) ?? "";
    const text = asNonEmptyString(item.text);

    if (itemType === "agent_message" && text) {
      out.agentMessageText = text;
      return out;
    }
    if (itemType === "reasoning" && text) {
      out.thoughtText = text;
      return out;
    }
    if (
      itemType === "command_execution" ||
      itemType === "mcp_tool_call" ||
      itemType === "web_search"
    ) {
      out.toolName =
        asNonEmptyString(item.command) ??
        asNonEmptyString(item.tool) ??
        itemType;
      return out;
    }
  }

  return null;
}

export class CodexCliProvider implements AgentProvider {
  readonly id = "codex-cli";
  readonly name = "Codex CLI";

  constructor(private readonly settingsProvider: SettingsProviderLike) {}

  private buildEnv(): NodeJS.ProcessEnv {
    const home = os.homedir();
    const extraPaths = [
      "/opt/homebrew/bin",
      "/usr/local/bin",
      path.join(home, ".local", "bin"),
      path.join(home, ".npm-global", "bin"),
    ];
    const currentPath = process.env.PATH ?? "/usr/bin:/bin";
    const merged = Array.from(
      new Set([...extraPaths, ...currentPath.split(":").filter(Boolean)]),
    ).join(":");

    return {
      ...process.env,
      PATH: merged,
    };
  }

  private resolveBinary(): string | null {
    const settings = this.settingsProvider.getSettings();
    const configured = (settings.codexBinary || "codex").trim() || "codex";

    if (configured.includes("/") || configured.includes("\\")) {
      return fs.existsSync(configured) ? configured : null;
    }

    const home = os.homedir();
    const candidates = [
      path.join("/opt/homebrew/bin", configured),
      path.join("/usr/local/bin", configured),
      path.join(home, ".local", "bin", configured),
      path.join(home, ".npm-global", "bin", configured),
      ...(process.env.PATH ?? "")
        .split(":")
        .filter(Boolean)
        .map((dir) => path.join(dir, configured)),
    ];

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // continue
      }
    }

    return null;
  }

  async getStatus(): Promise<ProviderStatus> {
    const binaryPath = this.resolveBinary();
    if (!binaryPath) {
      return {
        id: this.id,
        name: this.name,
        installed: false,
        message: CODEX_NOT_INSTALLED_MESSAGE,
      };
    }

    try {
      const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], {
        env: this.buildEnv(),
        timeout: VERSION_TIMEOUT_MS,
      });
      const versionLine = (stdout || stderr || "").trim().split("\n")[0]?.trim();
      return {
        id: this.id,
        name: this.name,
        installed: true,
        binaryPath,
        version: versionLine || undefined,
        message: versionLine
          ? `Codex CLI найден (${versionLine})`
          : "Codex CLI найден и готов к работе",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        id: this.id,
        name: this.name,
        installed: false,
        binaryPath,
        message: `Не удалось запустить Codex CLI (${binaryPath}): ${msg}`,
      };
    }
  }

  async testConnection(): Promise<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  }> {
    const binaryPath = this.resolveBinary();
    if (!binaryPath) {
      return {
        ok: false,
        message: CODEX_NOT_INSTALLED_MESSAGE,
      };
    }

    const startedAt = Date.now();
    try {
      const configuredEffort = (this.settingsProvider.getSettings().codexEffort || "").trim();
      const result = await this.runText("Ответь ровно одним словом: OK", {
        timeoutMs: TEST_TIMEOUT_MS,
        isolateWorkspace: true,
        effort: configuredEffort || "low",
      });
      const latencyMs = Date.now() - startedAt;
      const reply = result.text.trim();
      if (!reply) {
        return {
          ok: false,
          latencyMs,
          message: "Codex CLI вернул пустой ответ. Проверьте вход: codex login",
        };
      }
      return {
        ok: true,
        latencyMs,
        message: `Codex CLI ответил: «${reply.slice(0, 80)}»`,
      };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        latencyMs,
        message: `Ошибка подключения к Codex CLI: ${msg}`,
      };
    }
  }

  async runText(prompt: string, opts?: AgentRunOptions): Promise<AgentRunResult> {
    return this.execute(prompt, undefined, opts);
  }

  async streamTurn(
    prompt: string,
    onEvent: (ev: AgentStreamEvent) => void,
    opts?: AgentRunOptions,
  ): Promise<AgentRunResult> {
    return this.execute(prompt, onEvent, opts);
  }

  private execute(
    prompt: string,
    onEvent: ((ev: AgentStreamEvent) => void) | undefined,
    opts?: AgentRunOptions,
  ): Promise<AgentRunResult> {
    const binaryPath = this.resolveBinary();
    if (!binaryPath) {
      const err = new Error(CODEX_NOT_INSTALLED_MESSAGE);
      onEvent?.({ type: "error", error: err.message });
      return Promise.reject(err);
    }

    const settings = this.settingsProvider.getSettings();
    const model = (settings.codexModel || "").trim();
    const finalPrompt = buildFinalPrompt(prompt, opts);
    const imagePaths = collectImagePaths(opts);

    const cwd =
      opts?.isolateWorkspace || opts?.allowVisualReview
        ? os.tmpdir()
        : settings.workspaceRoot && fs.existsSync(settings.workspaceRoot)
          ? settings.workspaceRoot
          : process.cwd();

    const tmpOutFile = path.join(
      os.tmpdir(),
      `cutdeck-codex-out-${crypto.randomUUID().slice(0, 10)}.txt`,
    );

    const isResume = Boolean(
      opts?.externalSessionId && !opts?.isolateWorkspace && !opts?.allowVisualReview,
    );

    const args: string[] = isResume
      ? [
          "exec",
          "resume",
          "--json",
          "--skip-git-repo-check",
          "-c",
          'approval_policy="never"',
          "-o",
          tmpOutFile,
        ]
      : [
          "exec",
          "--json",
          "--skip-git-repo-check",
          "--sandbox",
          "read-only",
          "-c",
          'approval_policy="never"',
          "-C",
          cwd,
          "-o",
          tmpOutFile,
        ];

    if (!isResume && (opts?.isolateWorkspace || opts?.allowVisualReview)) {
      args.push("--ephemeral");
    }

    if (model) {
      args.push("-m", model);
    }

    const effort = (opts?.effort || settings.codexEffort || "").trim();
    if (effort) {
      args.push("-c", `model_reasoning_effort="${effort}"`);
    }

    for (const imgPath of imagePaths) {
      args.push("-i", imgPath);
    }

    if (isResume && opts?.externalSessionId) {
      args.push(opts.externalSessionId);
    }

    // Read prompt from stdin
    args.push("-");

    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise<AgentRunResult>((resolve, reject) => {
      let settled = false;
      let child: ChildProcess;

      const cleanupTmp = () => {
        try {
          if (fs.existsSync(tmpOutFile)) fs.unlinkSync(tmpOutFile);
        } catch {
          // ignore
        }
      };

      try {
        child = spawn(binaryPath, args, {
          cwd,
          env: this.buildEnv(),
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (err) {
        cleanupTmp();
        const message = err instanceof Error ? err.message : String(err);
        onEvent?.({ type: "error", error: message });
        reject(err instanceof Error ? err : new Error(message));
        return;
      }

      // Feed prompt via stdin and close
      try {
        child.stdin?.write(finalPrompt, "utf8");
        child.stdin?.end();
      } catch {
        // ignore broken pipe; close handler will surface error
      }

      onEvent?.({ type: "start" });

      let stdoutBuf = "";
      let stderrBuf = "";
      let latestAgentText = "";
      let lastEmittedLen = 0;
      let externalSessionId: string | undefined = opts?.externalSessionId ?? undefined;
      let streamError: string | undefined;

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        cleanupTmp();
        onEvent?.({ type: "error", error: err.message });
        reject(err);
      };

      const finishResolve = (res: AgentRunResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        cleanupTmp();
        onEvent?.({
          type: "done",
          text: res.text,
          externalSessionId: res.externalSessionId,
        });
        resolve(res);
      };

      const onAbort = () => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        finishReject(new Error("Запрос к Codex CLI отменён"));
      };

      if (opts?.signal) {
        if (opts.signal.aborted) {
          onAbort();
          return;
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        finishReject(
          new Error(`Таймаут ожидания ответа от Codex CLI (${Math.round(timeoutMs / 1000)}с)`),
        );
      }, timeoutMs);

      const handleLine = (line: string) => {
        const parsed = parseCodexJsonLine(line);
        if (!parsed) return;

        if (parsed.threadId) {
          externalSessionId = parsed.threadId;
        }
        if (parsed.thoughtText) {
          onEvent?.({ type: "thought", text: parsed.thoughtText });
        }
        if (parsed.toolName) {
          onEvent?.({ type: "tool", toolName: parsed.toolName });
        }
        if (parsed.errorMessage) {
          streamError = parsed.errorMessage;
        }
        if (parsed.agentMessageText) {
          latestAgentText = parsed.agentMessageText;
          if (latestAgentText.length > lastEmittedLen) {
            const delta = latestAgentText.slice(lastEmittedLen);
            lastEmittedLen = latestAgentText.length;
            if (delta) {
              onEvent?.({ type: "delta", text: delta });
            }
          }
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        let idx: number;
        while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          handleLine(line);
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
        if (stderrBuf.length > 8000) {
          stderrBuf = stderrBuf.slice(-8000);
        }
      });

      child.on("error", (err) => {
        finishReject(new Error(`Ошибка запуска Codex CLI: ${err.message}`));
      });

      child.on("close", (code) => {
        if (stdoutBuf.trim()) {
          handleLine(stdoutBuf);
          stdoutBuf = "";
        }

        let finalText = latestAgentText.trim();
        if (!finalText && fs.existsSync(tmpOutFile)) {
          try {
            finalText = fs.readFileSync(tmpOutFile, "utf8").trim();
          } catch {
            // ignore
          }
        }

        if (streamError && !finalText) {
          finishReject(new Error(streamError));
          return;
        }

        if (code !== 0 && !finalText) {
          const cleanErr = stderrBuf
            .split("\n")
            .filter((l) => !l.startsWith("WARNING:") && !l.startsWith("- To "))
            .join("\n")
            .trim();
          finishReject(
            new Error(
              cleanErr || streamError || `Codex CLI завершился с кодом ${code}`,
            ),
          );
          return;
        }

        finishResolve({
          text: finalText,
          externalSessionId,
        });
      });
    });
  }
}
