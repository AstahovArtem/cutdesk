import { execFile, spawn, type ChildProcess } from "node:child_process";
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

export const AGY_NOT_INSTALLED_MESSAGE =
  "Antigravity CLI (agy) не найден. Установите: curl -fsSL https://antigravity.google/cli/install.sh | bash и выполните вход.";

export interface SettingsProviderLike {
  getSettings(): StudioSettings;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const VERSION_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 45_000;

const AGY_DEFAULT_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];
const AGY_FALLBACK_MODELS: ProviderModelOption[] = [
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", defaultEffort: "medium", supportedEfforts: AGY_DEFAULT_EFFORTS },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", defaultEffort: "low", supportedEfforts: AGY_DEFAULT_EFFORTS },
  { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", defaultEffort: "medium", supportedEfforts: AGY_DEFAULT_EFFORTS },
  { id: "claude-opus-4-5", label: "Claude Opus 4.5", defaultEffort: "high", supportedEfforts: AGY_DEFAULT_EFFORTS },
];

let agyModelsCache: { expiresAt: number; data: ProviderModelsResponse } | null = null;

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "").replace(/\r/g, "");
}

export async function listAgyModels(
  binaryPath = "agy",
  forceRefresh = false
): Promise<ProviderModelsResponse> {
  if (!forceRefresh && agyModelsCache && Date.now() < agyModelsCache.expiresAt) {
    return agyModelsCache.data;
  }

  let cliDefaultModel: string | undefined;
  let cliDefaultEffort: string | undefined;
  try {
    const agySettingsPath = path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json");
    if (fs.existsSync(agySettingsPath)) {
      const parsed = JSON.parse(fs.readFileSync(agySettingsPath, "utf8")) as Record<string, unknown>;
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        cliDefaultModel = parsed.model.trim();
      }
      if (typeof parsed.effort === "string" && parsed.effort.trim()) {
        cliDefaultEffort = parsed.effort.trim();
      }
    }
  } catch {
    // ignore
  }

  try {
    const { stdout } = await execFileAsync(binaryPath || "agy", ["models"], {
      timeout: 6_000,
      maxBuffer: 1024 * 1024,
    });
    const clean = stripAnsi(stdout);
    const seen = new Set<string>();
    const discovered: ProviderModelOption[] = [];
    for (const rawLine of clean.split("\n")) {
      const line = rawLine.trim();
      if (!line || /^error:/i.test(line) || /fetching available models/i.test(line)) continue;
      // Match tokens like gemini-..., claude-..., gpt-..., etc.
      const match = line.match(/^([a-zA-Z0-9][a-zA-Z0-9._:/-]{2,})\s*(?:[-–—|]\s*(.+))?$/);
      if (match?.[1] && !seen.has(match[1]) && /[a-z]/i.test(match[1]) && /[-_.]/.test(match[1])) {
        const id = match[1].trim();
        const label = match[2]?.trim() ? `${match[2].trim()} (${id})` : id;
        seen.add(id);
        discovered.push({
          id,
          label,
          supportedEfforts: AGY_DEFAULT_EFFORTS,
        });
      }
    }
    if (discovered.length > 0) {
      const resp: ProviderModelsResponse = {
        provider: "antigravity-cli",
        models: discovered,
        defaultEfforts: AGY_DEFAULT_EFFORTS,
        cliDefaultModel,
        cliDefaultEffort,
        source: "agy-cli",
      };
      agyModelsCache = { expiresAt: Date.now() + 5 * 60 * 1000, data: resp };
      return resp;
    }
  } catch {
    // CLI unavailable or offline -> return fallback
  }

  const fallbackResp: ProviderModelsResponse = {
    provider: "antigravity-cli",
    models: AGY_FALLBACK_MODELS,
    defaultEfforts: AGY_DEFAULT_EFFORTS,
    cliDefaultModel,
    cliDefaultEffort,
    source: "fallback",
  };
  agyModelsCache = { expiresAt: Date.now() + 60 * 1000, data: fallbackResp };
  return fallbackResp;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function extractSessionId(obj: Record<string, unknown>): string | undefined {
  const directKeys = [
    "conversation_id",
    "session_id",
    "conversationId",
    "sessionId",
  ];
  for (const key of directKeys) {
    const val = asNonEmptyString(obj[key]);
    if (val) return val;
  }
  for (const nestedKey of [
    "data",
    "metadata",
    "session",
    "conversation",
    "step_update",
    "result",
    "init",
  ]) {
    const nested = obj[nestedKey];
    if (isRecord(nested)) {
      const found = extractSessionId(nested);
      if (found) return found;
    }
  }
  return undefined;
}

function extractTextFromContent(content: unknown): {
  texts: string[];
  thoughts: string[];
  tools: string[];
} {
  const texts: string[] = [];
  const thoughts: string[] = [];
  const tools: string[] = [];

  if (typeof content === "string") {
    if (content) texts.push(content);
    return { texts, thoughts, tools };
  }

  if (Array.isArray(content)) {
    for (const block of content) {
      if (typeof block === "string") {
        if (block) texts.push(block);
        continue;
      }
      if (!isRecord(block)) continue;
      const bType = typeof block.type === "string" ? block.type.toLowerCase() : "";
      if (bType === "thinking" || bType === "thought" || bType === "reasoning") {
        const t = asNonEmptyString(block.thinking) ?? asNonEmptyString(block.text) ?? asNonEmptyString(block.content);
        if (t) thoughts.push(t);
      } else if (bType === "tool_use" || bType === "tool_call" || bType === "tool") {
        const name = asNonEmptyString(block.name) ?? asNonEmptyString(block.tool_name) ?? asNonEmptyString(block.toolName);
        if (name) tools.push(name);
      } else {
        const t = asNonEmptyString(block.text) ?? asNonEmptyString(block.content);
        if (t) texts.push(t);
      }
    }
    return { texts, thoughts, tools };
  }

  if (isRecord(content)) {
    const t = asNonEmptyString(content.text) ?? asNonEmptyString(content.content);
    if (t) texts.push(t);
  }

  return { texts, thoughts, tools };
}

function buildFinalPrompt(prompt: string, opts?: AgentRunOptions): string {
  const parts: string[] = [prompt];

  if (opts?.attachments && opts.attachments.length > 0) {
    const lines = opts.attachments.map((att: ChatAttachment) => {
      const label = att.kind === "image" ? "Изображение/скриншот" : "Файл";
      return `- [${label}] ${att.name}: ${att.path}`;
    });
    parts.push(
      [
        "## Прикреплённые файлы (прочитай их своими инструментами, если они важны для ответа)",
        ...lines,
      ].join("\n")
    );
  }

  if (opts?.jsonSchema) {
    parts.push(
      `## Требуемая JSON-схема ответа\nВерни строго валидный JSON, соответствующий схеме:\n\`\`\`json\n${JSON.stringify(opts.jsonSchema, null, 2)}\n\`\`\``
    );
  }

  return parts.join("\n\n");
}

function terminateChild(child: ChildProcess): void {
  if (child.killed || child.exitCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const forceKill = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }, 3_000);
  forceKill.unref();
}

export class AntigravityCliProvider implements AgentProvider {
  readonly id = "antigravity-cli";
  readonly name = "Antigravity CLI (agy)";

  constructor(private readonly settingsService: SettingsProviderLike) {}

  private getBinaryName(): string {
    const bin = this.settingsService.getSettings().agyBinary?.trim();
    return bin || "agy";
  }

  private async resolveBinaryPath(bin: string): Promise<string | null> {
    if (bin.includes("/") || bin.startsWith("~")) {
      const expanded = bin.startsWith("~")
        ? path.join(process.env.HOME ?? "", bin.slice(1))
        : bin;
      try {
        fs.accessSync(expanded, fs.constants.X_OK);
        return expanded;
      } catch {
        return null;
      }
    }

    try {
      const { stdout } = await execFileAsync("which", [bin], {
        timeout: 5_000,
        env: process.env,
      });
      const resolved = stdout.trim().split("\n")[0]?.trim();
      return resolved || null;
    } catch {
      return null;
    }
  }

  async getStatus(): Promise<ProviderStatus> {
    const bin = this.getBinaryName();
    const binaryPath = await this.resolveBinaryPath(bin);

    if (!binaryPath) {
      return {
        id: this.id,
        name: this.name,
        installed: false,
        message: AGY_NOT_INSTALLED_MESSAGE,
      };
    }

    try {
      const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], {
        timeout: VERSION_TIMEOUT_MS,
        env: process.env,
      });
      const rawVersion = (stdout || stderr).trim().split("\n")[0]?.trim() || "";
      return {
        id: this.id,
        name: this.name,
        installed: true,
        binaryPath,
        version: rawVersion || undefined,
        message: rawVersion
          ? `Antigravity CLI готов (${rawVersion})`
          : "Antigravity CLI готов к работе",
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        id: this.id,
        name: this.name,
        installed: true,
        binaryPath,
        message: `Бинарник найден (${binaryPath}), но не удалось получить версию: ${detail}`,
      };
    }
  }

  async testConnection(): Promise<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  }> {
    const status = await this.getStatus();
    if (!status.installed) {
      return { ok: false, message: AGY_NOT_INSTALLED_MESSAGE };
    }

    const startedAt = Date.now();
    try {
      const result = await this.runText(
        "Ответь одним словом: ОК",
        { timeoutMs: TEST_TIMEOUT_MS }
      );
      const latencyMs = Date.now() - startedAt;
      const preview = result.text.trim().slice(0, 120);
      return {
        ok: true,
        latencyMs,
        message: preview
          ? `Соединение работает (${latencyMs} мс): ${preview}`
          : `Соединение работает (${latencyMs} мс)`,
      };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        latencyMs,
        message: `Ошибка проверки Antigravity CLI: ${msg}`,
      };
    }
  }

  async runText(prompt: string, opts?: AgentRunOptions): Promise<AgentRunResult> {
    return this.streamTurn(prompt, () => undefined, opts);
  }

  async streamTurn(
    prompt: string,
    onEvent: (ev: AgentStreamEvent) => void,
    opts?: AgentRunOptions
  ): Promise<AgentRunResult> {
    const settings = this.settingsService.getSettings();
    const bin = this.getBinaryName();
    const binaryPath = await this.resolveBinaryPath(bin);

    if (!binaryPath) {
      onEvent({ type: "error", error: AGY_NOT_INSTALLED_MESSAGE });
      throw new Error(AGY_NOT_INSTALLED_MESSAGE);
    }

    const finalPrompt = buildFinalPrompt(prompt, opts);
    const args: string[] = ["-p", finalPrompt, "--output-format", "stream-json"];

    if (opts?.isolateWorkspace) {
      args.push("--disable-slash-commands");
      if (opts.allowVisualReview) {
        args.push("--dangerously-skip-permissions");
      }
      if (opts.attachments && opts.attachments.length > 0) {
        const dirs = new Set<string>();
        for (const att of opts.attachments) {
          if (att.path) dirs.add(path.dirname(att.path));
        }
        for (const dir of dirs) {
          args.push("--add-dir", dir);
        }
      }
    }

    const effort = (opts?.effort || settings.agyEffort || "").trim();
    if (effort) {
      args.push("--effort", effort);
    }

    const model = settings.agyModel?.trim();
    if (model) {
      args.push("--model", model);
    }

    if (opts?.externalSessionId) {
      args.push("--conversation", opts.externalSessionId);
    }

    const cwd = opts?.isolateWorkspace
      ? os.tmpdir()
      : settings.workspaceRoot && fs.existsSync(settings.workspaceRoot)
        ? settings.workspaceRoot
        : process.cwd();

    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise<AgentRunResult>((resolve, reject) => {
      let settled = false;
      let accumulatedText = "";
      let fallbackFinalText = "";
      let externalSessionId: string | undefined = opts?.externalSessionId ?? undefined;
      let stdoutBuffer = "";
      let stderrBuffer = "";
      let streamErrorMessage: string | null = null;

      const child = spawn(binaryPath, args, {
        cwd,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const cleanup = () => {
        clearTimeout(timer);
        if (opts?.signal) {
          opts.signal.removeEventListener("abort", onAbort);
        }
      };

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const finalText = (accumulatedText || fallbackFinalText).trim();
        resolve({
          text: finalText,
          externalSessionId,
        });
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        terminateChild(child);
        const err = new Error("Запрос к агенту прерван пользователем");
        onEvent({ type: "error", error: err.message });
        finishReject(err);
      };

      if (opts?.signal) {
        if (opts.signal.aborted) {
          onAbort();
          return;
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        terminateChild(child);
        const err = new Error(
          `Таймаут ожидания ответа от Antigravity CLI (${Math.round(timeoutMs / 1000)} с)`
        );
        onEvent({ type: "error", error: err.message });
        finishReject(err);
      }, timeoutMs);

      const emitDelta = (chunk: string) => {
        if (!chunk) return;
        accumulatedText += chunk;
        onEvent({
          type: "delta",
          text: chunk,
          externalSessionId,
        });
      };

      const handleParsedObject = (obj: Record<string, unknown>) => {
        const foundSessionId = extractSessionId(obj);
        if (foundSessionId) {
          externalSessionId = foundSessionId;
        }

        const rawType =
          typeof obj.event === "string"
            ? obj.event.toLowerCase()
            : typeof obj.type === "string"
              ? obj.type.toLowerCase()
              : "";

        // Antigravity CLI native stream-json: {"event":"step_update","step_update":{...}}
        if (rawType === "step_update" && isRecord(obj.step_update)) {
          const su = obj.step_update;
          const stepType =
            typeof su.step_type === "string" ? su.step_type.toLowerCase() : "";

          if (stepType === "user_input") {
            return;
          }

          const thinkingDelta =
            asNonEmptyString(su.thinking_delta) ??
            asNonEmptyString(su.thought_delta) ??
            asNonEmptyString(su.reasoning_delta);
          if (thinkingDelta) {
            onEvent({ type: "thought", text: thinkingDelta, externalSessionId });
          }

          const toolName =
            asNonEmptyString(su.tool_name) ??
            asNonEmptyString(su.toolName) ??
            (stepType.includes("tool") && stepType !== "agent_response"
              ? stepType
              : undefined);
          if (toolName) {
            onEvent({ type: "tool", toolName, externalSessionId });
          }

          const textDelta =
            asNonEmptyString(su.text_delta) ??
            asNonEmptyString(su.response_delta) ??
            (stepType === "agent_response" ? asNonEmptyString(su.text) : undefined);
          if (textDelta) {
            emitDelta(textDelta);
          }
          return;
        }

        if (rawType === "init") {
          return;
        }

        // Explicit error event
        if (rawType === "error" || obj.error) {
          const errVal = obj.error;
          const errMsg =
            asNonEmptyString(errVal) ??
            (isRecord(errVal) ? asNonEmptyString(errVal.message) : undefined) ??
            asNonEmptyString(obj.message) ??
            "Неизвестная ошибка Antigravity CLI";
          streamErrorMessage = errMsg;
          onEvent({ type: "error", error: errMsg, externalSessionId });
          return;
        }

        // Thought / reasoning events
        if (
          rawType === "thought" ||
          rawType === "thinking" ||
          rawType === "reasoning" ||
          typeof obj.thought === "string"
        ) {
          const thoughtText =
            asNonEmptyString(obj.thought) ??
            asNonEmptyString(obj.text) ??
            asNonEmptyString(obj.delta) ??
            asNonEmptyString(obj.content);
          if (thoughtText) {
            onEvent({ type: "thought", text: thoughtText, externalSessionId });
          }
          return;
        }

        // Tool call events
        if (
          rawType === "tool_call" ||
          rawType === "tool_use" ||
          rawType === "tool" ||
          obj.tool_call !== undefined
        ) {
          const tc = isRecord(obj.tool_call) ? obj.tool_call : obj;
          const toolName =
            asNonEmptyString(tc.name) ??
            asNonEmptyString(tc.tool_name) ??
            asNonEmptyString(tc.toolName) ??
            asNonEmptyString(obj.tool_name) ??
            asNonEmptyString(obj.toolName) ??
            "tool";
          onEvent({
            type: "tool",
            toolName,
            text: asNonEmptyString(tc.input) ?? asNonEmptyString(obj.text),
            externalSessionId,
          });
          return;
        }

        // Streaming delta events
        if (obj.delta !== undefined) {
          if (typeof obj.delta === "string") {
            emitDelta(obj.delta);
            return;
          }
          if (isRecord(obj.delta)) {
            const deltaType =
              typeof obj.delta.type === "string" ? obj.delta.type.toLowerCase() : "";
            if (deltaType.includes("thinking") || deltaType.includes("thought")) {
              const t =
                asNonEmptyString(obj.delta.thinking) ??
                asNonEmptyString(obj.delta.text);
              if (t) onEvent({ type: "thought", text: t, externalSessionId });
              return;
            }
            const t =
              asNonEmptyString(obj.delta.text) ??
              asNonEmptyString(obj.delta.content);
            if (t) {
              emitDelta(t);
              return;
            }
          }
        }

        // Result / final summary event
        if (rawType === "result" || obj.result !== undefined) {
          if (isRecord(obj.result)) {
            const resStatus =
              typeof obj.result.status === "string"
                ? obj.result.status.toUpperCase()
                : "";
            if (resStatus === "ERROR" || obj.result.error) {
              const errMsg =
                asNonEmptyString(obj.result.error) ??
                asNonEmptyString(obj.result.message) ??
                "Ошибка выполнения Antigravity CLI";
              streamErrorMessage = errMsg;
              onEvent({ type: "error", error: errMsg, externalSessionId });
              return;
            }
          }
          const resText =
            asNonEmptyString(obj.result) ??
            (isRecord(obj.result)
              ? asNonEmptyString(obj.result.response) ??
                asNonEmptyString(obj.result.text) ??
                asNonEmptyString(obj.result.content)
              : undefined) ??
            asNonEmptyString(obj.response) ??
            asNonEmptyString(obj.text);
          if (resText) {
            fallbackFinalText = resText;
            if (!accumulatedText) {
              emitDelta(resText);
            } else if (resText.startsWith(accumulatedText) && resText.length > accumulatedText.length) {
              emitDelta(resText.slice(accumulatedText.length));
            }
          }
          return;
        }

        // Message event (assistant turn)
        if (obj.message !== undefined) {
          if (typeof obj.message === "string") {
            if (!accumulatedText) {
              emitDelta(obj.message);
            } else {
              fallbackFinalText = obj.message;
            }
            return;
          }
          if (isRecord(obj.message)) {
            const role = typeof obj.message.role === "string" ? obj.message.role.toLowerCase() : "";
            if (role && role !== "assistant" && role !== "model") {
              return;
            }
            const extracted = extractTextFromContent(obj.message.content ?? obj.message.text);
            for (const th of extracted.thoughts) {
              onEvent({ type: "thought", text: th, externalSessionId });
            }
            for (const tn of extracted.tools) {
              onEvent({ type: "tool", toolName: tn, externalSessionId });
            }
            const joined = extracted.texts.join("");
            if (joined) {
              if (!accumulatedText) {
                emitDelta(joined);
              } else if (joined.startsWith(accumulatedText) && joined.length > accumulatedText.length) {
                emitDelta(joined.slice(accumulatedText.length));
              } else {
                fallbackFinalText = joined;
              }
            }
            return;
          }
        }

        // Generic text / content event
        if (obj.content !== undefined) {
          const extracted = extractTextFromContent(obj.content);
          for (const th of extracted.thoughts) {
            onEvent({ type: "thought", text: th, externalSessionId });
          }
          for (const tn of extracted.tools) {
            onEvent({ type: "tool", toolName: tn, externalSessionId });
          }
          const joined = extracted.texts.join("");
          if (joined) {
            emitDelta(joined);
          }
          return;
        }

        const plainText = asNonEmptyString(obj.text);
        if (plainText) {
          emitDelta(plainText);
        }
      };

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed)) {
            handleParsedObject(parsed);
          } else if (typeof parsed === "string") {
            emitDelta(parsed);
          }
        } catch {
          // Graceful fallback for non-JSON plain text lines
          emitDelta(`${rawLine}\n`);
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuffer += chunk.toString("utf8");
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() ?? "";
        for (const line of lines) {
          processLine(line);
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBuffer += chunk.toString("utf8");
      });

      child.on("error", (err: NodeJS.ErrnoException) => {
        const message =
          err.code === "ENOENT"
            ? AGY_NOT_INSTALLED_MESSAGE
            : `Не удалось запустить Antigravity CLI: ${err.message}`;
        onEvent({ type: "error", error: message });
        finishReject(new Error(message));
      });

      child.on("close", (code, signal) => {
        if (stdoutBuffer.trim()) {
          processLine(stdoutBuffer);
          stdoutBuffer = "";
        }

        if (settled) return;

        if (code !== 0 && code !== null) {
          const stderrTrimmed = stderrBuffer.trim();
          const errMsg =
            streamErrorMessage ||
            stderrTrimmed ||
            `Antigravity CLI завершился с кодом ${code}`;
          onEvent({ type: "error", error: errMsg, externalSessionId });
          finishReject(new Error(errMsg));
          return;
        }

        if (signal && !accumulatedText && !fallbackFinalText) {
          const errMsg = `Antigravity CLI остановлен сигналом ${signal}`;
          onEvent({ type: "error", error: errMsg, externalSessionId });
          finishReject(new Error(errMsg));
          return;
        }

        if (streamErrorMessage && !accumulatedText && !fallbackFinalText) {
          finishReject(new Error(streamErrorMessage));
          return;
        }

        finishResolve();
      });
    });
  }
}
