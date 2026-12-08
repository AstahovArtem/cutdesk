import { spawn } from "node:child_process";
import fs from "node:fs";
import type { LintFinding, LintResult } from "@studio/shared";
import type { SettingsService } from "./settingsService.js";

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

export class LinterService {
  constructor(private readonly settingsService: SettingsService) {}

  async check(text: string): Promise<LintResult> {
    const { lintScriptPath } = this.settingsService.getSettings();
    if (!lintScriptPath || !fs.existsSync(lintScriptPath)) {
      const err = new Error(`Скрипт линтера не найден: ${lintScriptPath}`) as Error & {
        statusCode?: number;
      };
      err.statusCode = 500;
      throw err;
    }

    const { stdout, stderr, exitCode } = await this.runPythonLint(lintScriptPath, text);

    const findings: LintFinding[] = [];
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
      errors = findings.filter((f) => f.kind === "ERROR").length;
      warnings = findings.filter((f) => f.kind === "WARN").length;
      severity = errors * 3 + warnings;
      verdictText =
        severity <= 3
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
      rawOutput: stdout,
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
