import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Router } from "express";
import type { PipelineConfig, StudioSettings } from "@studio/shared";
import type { SettingsService } from "../services/settingsService.js";

const execFileAsync = promisify(execFile);

export function createSettingsRouter(settingsService: SettingsService): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(settingsService.getSettings());
  });

  router.put("/", (req, res) => {
    const patch = (req.body && typeof req.body === "object" ? req.body : {}) as Partial<StudioSettings>;
    const updated = settingsService.updateSettings(patch);
    res.json(updated);
  });

  router.get("/global-fixes", (_req, res) => {
    res.json(settingsService.getGlobalFixes());
  });

  router.put("/global-fixes", (req, res) => {
    const body = req.body as { fixes?: unknown } | undefined;
    if (!body || !body.fixes || typeof body.fixes !== "object" || Array.isArray(body.fixes)) {
      res.status(400).json({ error: "Поле fixes должно быть объектом" });
      return;
    }
    const result = settingsService.updateGlobalFixes(body.fixes as Record<string, string>);
    res.json(result);
  });

  router.get("/docs", (_req, res) => {
    res.json(settingsService.getWorkspaceDocs());
  });

  router.put("/docs", (req, res) => {
    const body = req.body as { key?: unknown; content?: unknown } | undefined;
    const validKeys = new Set(["geminiMd", "tgStyle", "threadsStyle", "articleStyle", "reelDirector", "reelEditor"]);
    if (
      !body ||
      typeof body.key !== "string" ||
      !validKeys.has(body.key) ||
      typeof body.content !== "string"
    ) {
      res.status(400).json({ error: "Нужны поля key и content" });
      return;
    }
    const result = settingsService.updateWorkspaceDoc(
      body.key as "geminiMd" | "tgStyle" | "threadsStyle" | "articleStyle" | "reelDirector" | "reelEditor",
      body.content,
    );
    res.json(result);
  });

  router.get("/pipeline", (_req, res) => {
    res.json(settingsService.getPipelineConfig());
  });

  router.put("/pipeline", (req, res) => {
    const patch = (req.body && typeof req.body === "object" ? req.body : {}) as Partial<PipelineConfig>;
    res.json(settingsService.updatePipelineConfig(patch));
  });

  router.get("/agent-runs", (req, res) => {
    const rawLimit = req.query.limit;
    const limit = typeof rawLimit === "string" ? Number.parseInt(rawLimit, 10) : 50;
    res.json(settingsService.listAgentRuns(Number.isFinite(limit) ? limit : 50));
  });

  router.post("/reveal", async (req, res) => {
    const body = req.body as { path?: unknown } | undefined;
    const rawPath = typeof body?.path === "string" ? body.path.trim() : "";
    if (!rawPath) {
      res.status(400).json({ error: "Поле path обязательно" });
      return;
    }

    const { workspaceRoot } = settingsService.getSettings();
    const resolvedPath = path.isAbsolute(rawPath)
      ? rawPath
      : path.resolve(workspaceRoot, rawPath);

    if (!fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: `Путь не найден: ${resolvedPath}` });
      return;
    }

    await execFileAsync("open", ["-R", resolvedPath], { timeout: 10_000 });
    res.json({ ok: true, path: resolvedPath });
  });

  return router;
}
