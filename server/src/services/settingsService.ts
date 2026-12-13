import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentRunLog, PipelineConfig, StudioSettings } from "@studio/shared";
import type { StudioDb } from "../db/database.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SETTING_KEYS: ReadonlyArray<keyof StudioSettings> = [
  "workspaceRoot",
  "reelsDir",
  "articleAssetsDir",
  "planJsPath",
  "downloadsDir",
  "ctaAssetPath",
  "reelScriptPath",
  "reelConfigPath",
  "lintScriptPath",
  "geminiMdPath",
  "tgStylePath",
  "threadsStylePath",
  "articleStylePath",
  "reelDirectorPath",
  "reelEditorPath",
  "aiProvider",
  "agyBinary",
  "agyModel",
  "agyEffort",
  "codexBinary",
  "codexModel",
  "codexEffort",
  "tgPublishMode",
  "tgChannel",
  "tgBotToken",
  "tgApiId",
  "tgApiHash",
  "autoExportPlanJs",
];

const DERIVED_PATH_KEYS: ReadonlyArray<keyof StudioSettings> = [
  "reelsDir",
  "articleAssetsDir",
  "planJsPath",
  "ctaAssetPath",
  "reelScriptPath",
  "reelConfigPath",
  "lintScriptPath",
  "geminiMdPath",
  "tgStylePath",
  "threadsStylePath",
  "articleStylePath",
  "reelDirectorPath",
  "reelEditorPath",
];

interface SettingRow {
  key: string;
  value: string;
}

interface AgentRunRow {
  id: string;
  provider: string;
  scope: string;
  prompt_preview: string;
  status: string;
  duration_ms: number | null;
  output_preview: string | null;
  error: string | null;
  created_at: string;
}

function buildDefaultSettings(workspaceRoot: string): StudioSettings {
  return {
    workspaceRoot,
    reelsDir: path.join(workspaceRoot, "reels"),
    articleAssetsDir: path.join(workspaceRoot, "assets", "articles"),
    planJsPath: path.join(workspaceRoot, "content-plan", "plan.js"),
    downloadsDir: path.join(os.homedir(), "Downloads"),
    ctaAssetPath: path.join(workspaceRoot, "assets", "tg-cta", "tg-cta.mov"),
    reelScriptPath: path.join(workspaceRoot, ".agents", "skills", "reel-editor", "scripts", "reel.py"),
    reelConfigPath: path.join(workspaceRoot, ".agents", "skills", "reel-editor", "config.json"),
    lintScriptPath: path.join(workspaceRoot, ".agents", "skills", "humanizer-ru", "scripts", "lint.py"),
    geminiMdPath: path.join(workspaceRoot, "GEMINI.md"),
    tgStylePath: path.join(workspaceRoot, ".agents", "skills", "content-plan", "references", "tg-style.md"),
    threadsStylePath: path.join(workspaceRoot, ".agents", "skills", "content-plan", "references", "threads-style.md"),
    articleStylePath: path.join(workspaceRoot, ".agents", "skills", "content-plan", "references", "articles-style.md"),
    reelDirectorPath: path.join(workspaceRoot, ".agents", "skills", "reel-director", "SKILL.md"),
    reelEditorPath: path.join(workspaceRoot, ".agents", "skills", "reel-editor", "SKILL.md"),
    aiProvider: "antigravity-cli",
    agyBinary: "agy",
    agyModel: "",
    agyEffort: "",
    codexBinary: "codex",
    codexModel: "",
    codexEffort: "",
    tgPublishMode: "bot",
    tgChannel: "",
    tgBotToken: "",
    tgApiId: "",
    tgApiHash: "",
    autoExportPlanJs: true,
  };
}

function parseStoredValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function safeReadText(filePath: string): string {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf8");
    }
  } catch {
    // Ignore unreadable doc paths and return empty string
  }
  return "";
}

export class SettingsService {
  private readonly defaultWorkspaceRoot: string;

  constructor(
    private readonly studioDb: StudioDb,
    workspaceRootOverride?: string,
  ) {
    const parentCandidate = path.resolve(__dirname, "../../../..");
    const homeWorkspace = path.join(os.homedir(), "CutdeckWorkspace");
    this.defaultWorkspaceRoot =
      workspaceRootOverride ||
      process.env.STUDIO_WORKSPACE_ROOT ||
      (fs.existsSync(path.join(parentCandidate, "content-plan", "plan.js"))
        ? parentCandidate
        : fs.existsSync(homeWorkspace)
          ? homeWorkspace
          : parentCandidate);
  }

  getSettings(): StudioSettings {
    const rows = this.studioDb.db
      .prepare("SELECT key, value FROM settings WHERE key NOT LIKE '_meta.%'")
      .all() as unknown as SettingRow[];

    const stored = new Map<string, unknown>();
    for (const row of rows) {
      stored.set(row.key, parseStoredValue(row.value));
    }

    const storedRoot = stored.get("workspaceRoot");
    const effectiveWorkspaceRoot =
      typeof storedRoot === "string" && storedRoot.trim().length > 0
        ? storedRoot.trim()
        : this.defaultWorkspaceRoot;

    const defaults = buildDefaultSettings(effectiveWorkspaceRoot);
    const merged: StudioSettings = { ...defaults };

    for (const key of SETTING_KEYS) {
      if (!stored.has(key)) continue;
      const val = stored.get(key);
      if (key === "autoExportPlanJs") {
        if (typeof val === "boolean") {
          merged.autoExportPlanJs = val;
        } else if (val === "true" || val === "false") {
          merged.autoExportPlanJs = val === "true";
        }
      } else if (key === "aiProvider") {
        if (val === "antigravity-cli" || val === "codex-cli") {
          merged.aiProvider = val;
        }
      } else if (key === "tgPublishMode") {
        if (val === "bot" || val === "mtproto") {
          merged.tgPublishMode = val;
        }
      } else if (typeof val === "string") {
        (merged as unknown as Record<string, unknown>)[key] = val;
      }
    }

    return merged;
  }

  updateSettings(patch: Partial<StudioSettings>): StudioSettings {
    const now = new Date().toISOString();
    const upsert = this.studioDb.db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    const remove = this.studioDb.db.prepare("DELETE FROM settings WHERE key = ?");

    const current = this.getSettings();
    const workspaceRootChanged =
      typeof patch.workspaceRoot === "string" &&
      patch.workspaceRoot.trim().length > 0 &&
      patch.workspaceRoot.trim() !== current.workspaceRoot;

    this.studioDb.db.exec("BEGIN");
    try {
      // If workspaceRoot changed and derived paths were not explicitly specified in this patch,
      // clear previously stored derived paths so they re-derive cleanly from the new root.
      if (workspaceRootChanged) {
        for (const derivedKey of DERIVED_PATH_KEYS) {
          if (!(derivedKey in patch)) {
            remove.run(derivedKey);
          }
        }
      }

      for (const key of SETTING_KEYS) {
        if (!(key in patch)) continue;
        const val = patch[key];
        if (val === undefined) continue;

        if (key === "autoExportPlanJs") {
          upsert.run(key, JSON.stringify(Boolean(val)), now);
        } else if (key === "aiProvider") {
          if (val === "antigravity-cli" || val === "codex-cli") {
            upsert.run(key, JSON.stringify(val), now);
          }
        } else if (key === "tgPublishMode") {
          if (val === "bot" || val === "mtproto") {
            upsert.run(key, JSON.stringify(val), now);
          }
        } else if (typeof val === "string") {
          upsert.run(key, JSON.stringify(val.trim()), now);
        }
      }

      this.studioDb.db.exec("COMMIT");
    } catch (err) {
      this.studioDb.db.exec("ROLLBACK");
      throw err;
    }

    return this.getSettings();
  }

  getMeta(key: string): string | null {
    const row = this.studioDb.db
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get(`_meta.${key}`) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    const now = new Date().toISOString();
    this.studioDb.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(`_meta.${key}`, value, now);
  }

  getGlobalFixes(): { fixes: Record<string, string>; configPath: string } {
    const { reelConfigPath } = this.getSettings();
    if (!fs.existsSync(reelConfigPath)) {
      return { fixes: {}, configPath: reelConfigPath };
    }
    const raw = fs.readFileSync(reelConfigPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const rawFixes = parsed.fixes;
    const fixes: Record<string, string> = {};
    if (rawFixes && typeof rawFixes === "object" && !Array.isArray(rawFixes)) {
      for (const [k, v] of Object.entries(rawFixes as Record<string, unknown>)) {
        if (typeof v === "string") {
          fixes[k] = v;
        }
      }
    }
    return { fixes, configPath: reelConfigPath };
  }

  updateGlobalFixes(fixes: Record<string, string>): { fixes: Record<string, string>; configPath: string } {
    const { reelConfigPath } = this.getSettings();
    let configObj: Record<string, unknown> = {};

    if (fs.existsSync(reelConfigPath)) {
      const raw = fs.readFileSync(reelConfigPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        configObj = parsed as Record<string, unknown>;
      }
    } else {
      fs.mkdirSync(path.dirname(reelConfigPath), { recursive: true });
    }

    const sanitized: Record<string, string> = {};
    for (const [k, v] of Object.entries(fixes)) {
      const trimmedKey = k.trim();
      if (!trimmedKey) continue;
      sanitized[trimmedKey] = typeof v === "string" ? v : String(v);
    }

    configObj.fixes = sanitized;
    const tmpPath = `${reelConfigPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(configObj, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, reelConfigPath);

    return { fixes: sanitized, configPath: reelConfigPath };
  }

  getWorkspaceDocs(): {
    geminiMd: string;
    tgStyle: string;
    threadsStyle: string;
    articleStyle: string;
    reelDirector: string;
    reelEditor: string;
    authorMemory: string;
  } {
    const s = this.getSettings();
    let authorMemory = "";
    try {
      const memRows = this.studioDb.db
        .prepare(
          `SELECT category, key, value FROM author_memory
           ORDER BY
             CASE category
               WHEN 'contacts' THEN 1
               WHEN 'author' THEN 2
               WHEN 'product' THEN 3
               WHEN 'style' THEN 4
               ELSE 5
             END ASC,
             updated_at DESC`,
        )
        .all() as unknown as Array<{ category: string; key: string; value: string }>;
      if (memRows.length > 0) {
        const catLabels: Record<string, string> = {
          contacts: "Контакты и ссылки",
          author: "Об авторе",
          product: "Продукты и цифры",
          style: "Стиль и запреты",
          fact: "Факты",
        };
        authorMemory = [
          "## Память автора (подтверждённые факты)",
          "Используй эти факты напрямую во всех текстах, сценариях и статьях. НЕ переспрашивай и НЕ ставь `[уточнить: ...]` о том, что уже есть в этом списке.",
          ...memRows.map(
            (r) => `- [${catLabels[r.category] || "Факты"}] ${r.key}: ${r.value}`,
          ),
        ].join("\n");
      }
    } catch {
      // ignore if table not ready
    }
    return {
      geminiMd: safeReadText(s.geminiMdPath),
      tgStyle: safeReadText(s.tgStylePath),
      threadsStyle: safeReadText(s.threadsStylePath),
      articleStyle: safeReadText(s.articleStylePath),
      reelDirector: safeReadText(s.reelDirectorPath),
      reelEditor: safeReadText(s.reelEditorPath),
      authorMemory,
    };
  }

  updateWorkspaceDoc(
    docKey: "geminiMd" | "tgStyle" | "threadsStyle" | "articleStyle" | "reelDirector" | "reelEditor",
    content: string,
  ): { ok: true; path: string } {
    const s = this.getSettings();
    const map: Record<typeof docKey, string> = {
      geminiMd: s.geminiMdPath,
      tgStyle: s.tgStylePath,
      threadsStyle: s.threadsStylePath,
      articleStyle: s.articleStylePath,
      reelDirector: s.reelDirectorPath,
      reelEditor: s.reelEditorPath,
    };
    const targetPath = map[docKey];
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, targetPath);
    return { ok: true, path: targetPath };
  }

  getPipelineConfig(): PipelineConfig {
    const defaults: PipelineConfig = {
      tgAutoHumanize: true,
      tgTargetWordsForYou: "180-320 слов",
      tgTargetWordsDiary: "80-170 слов",
      tgExtraPrompt: "",
      inboxExtraPrompt: "",
      articleAutoHumanize: true,
      articleExtraPrompt: "",
      threadsAutoHumanize: true,
      threadsExtraPrompt: "",
    };
    const raw = this.getMeta("pipelineConfig");
    if (!raw) return defaults;
    try {
      const parsed = JSON.parse(raw) as Partial<PipelineConfig>;
      return {
        tgAutoHumanize:
          typeof parsed.tgAutoHumanize === "boolean"
            ? parsed.tgAutoHumanize
            : defaults.tgAutoHumanize,
        tgTargetWordsForYou:
          typeof parsed.tgTargetWordsForYou === "string" && parsed.tgTargetWordsForYou.trim()
            ? parsed.tgTargetWordsForYou.trim()
            : defaults.tgTargetWordsForYou,
        tgTargetWordsDiary:
          typeof parsed.tgTargetWordsDiary === "string" && parsed.tgTargetWordsDiary.trim()
            ? parsed.tgTargetWordsDiary.trim()
            : defaults.tgTargetWordsDiary,
        tgExtraPrompt:
          typeof parsed.tgExtraPrompt === "string" ? parsed.tgExtraPrompt : "",
        inboxExtraPrompt:
          typeof parsed.inboxExtraPrompt === "string" ? parsed.inboxExtraPrompt : "",
        articleAutoHumanize:
          typeof parsed.articleAutoHumanize === "boolean"
            ? parsed.articleAutoHumanize
            : defaults.articleAutoHumanize,
        articleExtraPrompt:
          typeof parsed.articleExtraPrompt === "string" ? parsed.articleExtraPrompt : "",
        threadsAutoHumanize:
          typeof parsed.threadsAutoHumanize === "boolean"
            ? parsed.threadsAutoHumanize
            : defaults.threadsAutoHumanize,
        threadsExtraPrompt:
          typeof parsed.threadsExtraPrompt === "string" ? parsed.threadsExtraPrompt : "",
      };
    } catch {
      return defaults;
    }
  }

  updatePipelineConfig(patch: Partial<PipelineConfig>): PipelineConfig {
    const current = this.getPipelineConfig();
    const next: PipelineConfig = {
      tgAutoHumanize:
        typeof patch.tgAutoHumanize === "boolean"
          ? patch.tgAutoHumanize
          : current.tgAutoHumanize,
      tgTargetWordsForYou:
        typeof patch.tgTargetWordsForYou === "string"
          ? patch.tgTargetWordsForYou.trim() || "180-320 слов"
          : current.tgTargetWordsForYou,
      tgTargetWordsDiary:
        typeof patch.tgTargetWordsDiary === "string"
          ? patch.tgTargetWordsDiary.trim() || "80-170 слов"
          : current.tgTargetWordsDiary,
      tgExtraPrompt:
        typeof patch.tgExtraPrompt === "string"
          ? patch.tgExtraPrompt
          : current.tgExtraPrompt,
      inboxExtraPrompt:
        typeof patch.inboxExtraPrompt === "string"
          ? patch.inboxExtraPrompt
          : current.inboxExtraPrompt,
      articleAutoHumanize:
        typeof patch.articleAutoHumanize === "boolean"
          ? patch.articleAutoHumanize
          : current.articleAutoHumanize ?? true,
      articleExtraPrompt:
        typeof patch.articleExtraPrompt === "string"
          ? patch.articleExtraPrompt
          : current.articleExtraPrompt ?? "",
      threadsAutoHumanize:
        typeof patch.threadsAutoHumanize === "boolean"
          ? patch.threadsAutoHumanize
          : current.threadsAutoHumanize ?? true,
      threadsExtraPrompt:
        typeof patch.threadsExtraPrompt === "string"
          ? patch.threadsExtraPrompt
          : current.threadsExtraPrompt ?? "",
    };
    this.setMeta("pipelineConfig", JSON.stringify(next));
    return next;
  }

  listAgentRuns(limit = 50): AgentRunLog[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit) || 50));
    const rows = this.studioDb.db
      .prepare(
        `SELECT id, provider, scope, prompt_preview, status, duration_ms, output_preview, error, created_at
         FROM agent_runs
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(safeLimit) as unknown as AgentRunRow[];

    return rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      scope: row.scope,
      promptPreview: row.prompt_preview,
      status: (row.status === "running" || row.status === "success" || row.status === "error"
        ? row.status
        : "error") as AgentRunLog["status"],
      durationMs: row.duration_ms,
      outputPreview: row.output_preview,
      error: row.error,
      createdAt: row.created_at,
    }));
  }

  recordAgentRun(run: AgentRunLog): void {
    this.studioDb.db
      .prepare(
        `INSERT INTO agent_runs (id, provider, scope, prompt_preview, status, duration_ms, output_preview, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           provider = excluded.provider,
           scope = excluded.scope,
           prompt_preview = excluded.prompt_preview,
           status = excluded.status,
           duration_ms = excluded.duration_ms,
           output_preview = excluded.output_preview,
           error = excluded.error`,
      )
      .run(
        run.id,
        run.provider,
        run.scope,
        run.promptPreview,
        run.status,
        run.durationMs ?? null,
        run.outputPreview ?? null,
        run.error ?? null,
        run.createdAt || new Date().toISOString(),
      );
  }

  updateAgentRun(id: string, patch: Partial<AgentRunLog>): void {
    const sets: string[] = [];
    const params: Array<string | number | null> = [];

    if (patch.provider !== undefined) {
      sets.push("provider = ?");
      params.push(patch.provider);
    }
    if (patch.scope !== undefined) {
      sets.push("scope = ?");
      params.push(patch.scope);
    }
    if (patch.promptPreview !== undefined) {
      sets.push("prompt_preview = ?");
      params.push(patch.promptPreview);
    }
    if (patch.status !== undefined) {
      sets.push("status = ?");
      params.push(patch.status);
    }
    if (patch.durationMs !== undefined) {
      sets.push("duration_ms = ?");
      params.push(patch.durationMs ?? null);
    }
    if (patch.outputPreview !== undefined) {
      sets.push("output_preview = ?");
      params.push(patch.outputPreview ?? null);
    }
    if (patch.error !== undefined) {
      sets.push("error = ?");
      params.push(patch.error ?? null);
    }

    if (sets.length === 0) return;

    params.push(id);
    this.studioDb.db
      .prepare(`UPDATE agent_runs SET ${sets.join(", ")} WHERE id = ?`)
      .run(...params);
  }
}
