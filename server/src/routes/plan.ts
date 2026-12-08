import { Router } from "express";
import type { CreateContentItemInput, UpdateContentItemInput } from "@studio/shared";
import type { PlanService } from "../services/planService.js";

export function createPlanRouter(planService: PlanService): Router {
  const router = Router();

  router.get("/", (req, res) => {
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    res.json(planService.listPlan(projectId));
  });

  router.post("/topics", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      id?: string;
      projectId?: string;
      title: string;
      emoji?: string;
      description?: string;
      targetShare?: number | null;
    };
    const topic = planService.createTopic(body);
    res.status(201).json(topic);
  });

  router.patch("/topics/:id", (req, res) => {
    const id = String(req.params.id);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      title?: string;
      emoji?: string;
      description?: string;
      targetShare?: number | null;
      sortOrder?: number;
    };
    const topic = planService.updateTopic(id, body);
    res.json(topic);
  });

  router.delete("/topics/:id", (req, res) => {
    const id = String(req.params.id);
    planService.deleteTopic(id);
    res.json({ ok: true });
  });

  router.post("/items", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as CreateContentItemInput;
    const item = planService.createItem(body);
    res.status(201).json(item);
  });

  router.get("/items/:id", (req, res) => {
    const id = String(req.params.id);
    const item = planService.getItem(id);
    if (!item) {
      res.status(404).json({ error: `Материал не найден: ${id}` });
      return;
    }
    res.json(item);
  });

  router.patch("/items/:id", (req, res) => {
    const id = String(req.params.id);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as UpdateContentItemInput;
    const item = planService.updateItem(id, body);
    res.json(item);
  });

  router.delete("/items/:id", (req, res) => {
    const id = String(req.params.id);
    planService.deleteItem(id);
    res.json({ ok: true });
  });

  router.post("/import-js", (_req, res) => {
    const result = planService.importFromPlanJs();
    res.json(result);
  });

  router.post("/export-js", (_req, res) => {
    const result = planService.exportToPlanJs();
    res.json(result);
  });

  router.get("/items/:id/versions", (req, res) => {
    const id = String(req.params.id);
    res.json(planService.listVersions(id));
  });

  router.post("/items/:id/versions", (req, res) => {
    const id = String(req.params.id);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      label?: string;
      body?: string;
    };
    const item = planService.getItem(id);
    if (!item) {
      res.status(404).json({ error: `Материал не найден: ${id}` });
      return;
    }
    const text = typeof body.body === "string" ? body.body : item.body;
    const saved = planService.saveVersion(id, body.label || "Снимок", text);
    res.status(201).json({ version: saved, versions: planService.listVersions(id) });
  });

  router.post("/items/:id/versions/:versionId/restore", (req, res) => {
    const id = String(req.params.id);
    const versionId = String(req.params.versionId);
    const result = planService.restoreVersion(id, versionId);
    res.json(result);
  });

  return router;
}
