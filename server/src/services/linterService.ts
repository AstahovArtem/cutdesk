import { spawn } from "node:child_process";
import fs from "node:fs";
import type {
  ArticlePlatform,
  LintFinding,
  LintResult,
  ThreadsFormat,
  ThreadsGoal,
} from "@studio/shared";
import { checkHabrCompliance } from "./habrCompliance.js";
import type { SettingsService } from "./settingsService.js";
import { checkThreadsCompliance } from "./threadsCompliance.js";

export type LintPlatform = ArticlePlatform | "threads";

export interface LintCheckOptions {
  platform?: LintPlatform;
  title?: string;
  threadsGoal?: ThreadsGoal | null;
  threadsFormat?: ThreadsFormat | null;
  threadsTopicTag?: string;
  threadsReply?: string;
}

const FINDING_RE = /^(ERROR|WARN)\s+(?:строка (\d+)|текст):\s+\[([^\]]+)\]\s*(.*)$/;
const SUMMARY_RE = /^итого:\s+(\d+)\s+errors,\s+(\d+)\s+warnings,\s+severity\s+(\d+)\s*->\s*(.+)$/;

function classifyVerdict(verdictText: string, severity: number): "clean" | "review" | "rewrite" {
  const lower = verdictText.toLowerCase();
  if (lower.startsWith("clean")) return "clean";
  if (lower.startsWith("review")) return "review";
  if (lower.startsWith("rewrite")) return "rewrite";
  if (severity <= 3) return "clean";
  if (severity <= 10) return "review";
  return "rewrite";
}

function countProseEmDashes(text: string): number {
  const withoutCode = text.replace(/```[\s\S]*?```/g, " ");
  const matches = withoutCode.match(/—/g);
  return matches ? matches.length : 0;
}

function countProseWords(text: string): number {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/<[^>]+>/g, " ")
    .trim();
  return cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
}

export class LinterService {
  constructor(private readonly settingsService: SettingsService) {}

  async check(text: string, opts?: LintCheckOptions): Promise<LintResult> {
    const { lintScriptPath } = this.settingsService.getSettings();
    if (!lintScriptPath || !fs.existsSync(lintScriptPath)) {
      const err = new Error(`Скрипт линтера не найден: ${lintScriptPath}`) as Error & {
        statusCode?: number;
      };
      err.statusCode = 500;
      throw err;
    }

    const lintInput =
      opts?.platform === "threads"
        ? text.replace(/^[ \t]*(?:---|===)[ \t]*$/gm, "")
        : text;
    const { stdout, stderr, exitCode } = await this.runPythonLint(lintScriptPath, lintInput);

    let findings: LintFinding[] = [];
    let summaryMatched = false;
    let errors = 0;
    let warnings = 0;
    let severity = 0;
    let verdictText = "";

    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line) continue;

      const findingMatch = line.match(FINDING_RE);
      if (findingMatch) {
        findings.push({
          kind: findingMatch[1] as "ERROR" | "WARN",
          line: findingMatch[2] ? Number.parseInt(findingMatch[2], 10) : null,
          rule: findingMatch[3],
          context: findingMatch[4] ?? "",
        });
        continue;
      }

      const summaryMatch = line.match(SUMMARY_RE);
      if (summaryMatch) {
        summaryMatched = true;
        errors = Number.parseInt(summaryMatch[1], 10);
        warnings = Number.parseInt(summaryMatch[2], 10);
        severity = Number.parseInt(summaryMatch[3], 10);
        verdictText = summaryMatch[4].trim();
      }
    }

    if (!summaryMatched) {
      if (exitCode !== 0 && exitCode !== 1 && stderr.trim().length > 0) {
        throw new Error(`Ошибка запуска lint.py (код ${exitCode}): ${stderr.trim()}`);
      }
    }

    let rawOutput = stdout;

    // Habr-specific deterministic compliance rules (official docs rev. 2026-07-08 + Sandbox)
    if (opts?.platform === "habr") {
      // On Habr, en-dash in numeric ranges (5–10) and moderate Russian em-dash are standard typography
      // (habr.com/ru/docs/authors/typographics/). Only warn if em-dash density looks like LLM rhythm.
      findings = findings.filter((f) => !f.rule.includes("длинное тире"));
      const emDashes = countProseEmDashes(text);
      const proseWords = countProseWords(text);
      const maxAllowedDashes = Math.max(3, Math.ceil(proseWords / 300));
      if (emDashes > maxAllowedDashes) {
        findings.push({
          kind: "WARN",
          line: null,
          rule: "habr-dash-rhythm",
          context: `Слишком много длинных тире (${emDashes} шт. при норме до ${maxAllowedDashes}) — похоже на ритм нейросети; часть фраз лучше перестроить запятыми или точками.`,
        });
      }

      const habrFindings = checkHabrCompliance(text, { title: opts.title });
      findings.push(...habrFindings);

      if (habrFindings.length > 0) {
        const extraLines = habrFindings.map(
          (f) => `${f.kind} ${f.line ? `строка ${f.line}` : "текст"}: [${f.rule}] ${f.context}`,
        );
        rawOutput = [stdout.trimEnd(), ...extraLines].filter(Boolean).join("\n");
      }

      summaryMatched = false;
    }

    // Threads-specific deterministic compliance rules (Meta limits + engagement bait + promo guard)
    if (opts?.platform === "threads") {
      const threadsFindings = checkThreadsCompliance(text, {
        threadsGoal: opts.threadsGoal,
        threadsFormat: opts.threadsFormat,
        threadsTopicTag: opts.threadsTopicTag,
        threadsReply: opts.threadsReply,
      });
      findings.push(...threadsFindings);

      if (threadsFindings.length > 0) {
        const extraLines = threadsFindings.map(
          (f) => `${f.kind} ${f.line ? `строка ${f.line}` : "текст"}: [${f.rule}] ${f.context}`,
        );
        rawOutput = [stdout.trimEnd(), ...extraLines].filter(Boolean).join("\n");
      }

      summaryMatched = false;
    }

    if (!summaryMatched) {
      errors = findings.filter((f) => f.kind === "ERROR").length;
      warnings = findings.filter((f) => f.kind === "WARN").length;
      severity = errors * 3 + warnings;
      verdictText =
        errors > 0
          ? "rewrite - есть блокирующие нарушения"
          : severity <= 3
            ? "clean"
            : severity <= 10
              ? "review - посмотри warnings кластерами"
              : "rewrite - слопа слишком много для точечных правок";
    }

    const verdict = classifyVerdict(verdictText, severity);
    const gatePassed = errors === 0;

    return {
      errors,
      warnings,
      severity,
      verdict,
      verdictText,
      gatePassed,
      findings,
      rawOutput,
    };
  }

  private runPythonLint(
    scriptPath: string,
    text: string,
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    return new Promise((resolve, reject) => {
      const child = spawn("python3", [scriptPath], {
        stdio: ["pipe", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          child.kill("SIGKILL");
          reject(new Error("Таймаут выполнения lint.py (15 сек)"));
        }
      }, 15_000);

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });

      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Не удалось запустить python3 для lint.py: ${err.message}`));
        }
      });

      child.on("close", (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ stdout, stderr, exitCode: code });
        }
      });

      child.stdin.on("error", () => {
        // Ignore EPIPE if python exits early
      });
      child.stdin.write(text, "utf8");
      child.stdin.end();
    });
  }
}
