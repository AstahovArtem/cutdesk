import { Router } from "express";
import type { MemoryCategory } from "@studio/shared";
import type { MemoryService } from "../services/memoryService.js";

export function createMemoryRouter(memoryService: MemoryService): Router {
  const router = Router();

  router.get("/", (req, res) => {
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    res.json({ items: memoryService.list(projectId) });
  });

  router.post("/", (req, res) => {
    const category = req.body?.category as MemoryCategory | undefined;
    const key = typeof req.body?.key === "string" ? req.body.key : "";
    const value = typeof req.body?.value === "string" ? req.body.value : "";
    const projectId = typeof req.body?.projectId === "string" ? req.body.projectId : undefined;
    const isGlobal = Boolean(req.body?.isGlobal);
    const item = memoryService.upsert({
      projectId,
      isGlobal,
      category,
      key,
      value,
      source: "manual",
    });
    res.status(201).json({ item, items: memoryService.list(projectId) });
  });

  router.patch("/:id", (req, res) => {
    const id = String(req.params.id ?? "").trim();
    const projectId = typeof req.body?.projectId === "string" ? req.body.projectId : undefined;
    const item = memoryService.update(id, {
      category: req.body?.category as MemoryCategory | undefined,
      key: typeof req.body?.key === "string" ? req.body.key : undefined,
      value: typeof req.body?.value === "string" ? req.body.value : undefined,
      isGlobal: typeof req.body?.isGlobal === "boolean" ? req.body.isGlobal : undefined,
    });
    res.json({ item, items: memoryService.list(projectId) });
  });

  router.delete("/:id", (req, res) => {
    const id = String(req.params.id ?? "").trim();
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    memoryService.delete(id);
    res.json({ ok: true, items: memoryService.list(projectId) });
  });

  router.post("/extract", (req, res) => {
    const clarifications = Array.isArray(req.body?.clarifications)
      ? (req.body.clarifications as Array<{ question: string; answer: string }>)
      : [];
    const text = typeof req.body?.text === "string" ? req.body.text : "";

    const saved = [
      ...memoryService.learnFromClarifications(clarifications),
      ...memoryService.learnFromUserMessage(text),
    ];

    if (req.body?.backgroundAi !== false && (clarifications.length > 0 || text.trim())) {
      memoryService.extractInBackground({ clarifications, userText: text });
    }

    res.json({ saved, items: memoryService.list() });
  });

  return router;
}
