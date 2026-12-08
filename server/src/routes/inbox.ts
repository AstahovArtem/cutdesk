import { Router } from "express";
import multer from "multer";
import type { CreateContentItemInput, ParsedIdea } from "@studio/shared";
import type { InboxService } from "../services/inboxService.js";
import type { VoiceService } from "../services/voiceService.js";

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 100 * 1024 * 1024, // 100 MB
  },
});

export function createInboxRouter(
  inboxService: InboxService,
  voiceService: VoiceService,
): Router {
  const router = Router();

  router.get("/", (req, res) => {
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    res.json(inboxService.listEntries(projectId));
  });

  router.post("/", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      projectId?: string;
      rawText: string;
      source?: "text" | "voice";
      audioPath?: string | null;
    };
    const entry = inboxService.createEntry(body);
    res.status(201).json(entry);
  });

  router.post("/transcribe", audioUpload.single("audio"), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: "Аудиофайл не передан (поле audio)" });
      return;
    }

    const result = await voiceService.transcribeAudio(
      req.file.buffer,
      req.file.originalname || "recording.webm",
    );
    res.json(result);
  });

  router.post("/weekly-plan", async (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      focus?: string;
      projectId?: string;
    };
    const result = await inboxService.generateWeeklyPlan(
      typeof body.focus === "string" ? body.focus : undefined,
      typeof body.projectId === "string" ? body.projectId : undefined,
    );
    res.json(result);
  });

  router.post("/:id/analyze", async (req, res) => {
    const id = String(req.params.id);
    const updated = await inboxService.analyzeEntry(id);
    res.json(updated);
  });

  router.post("/:id/promote", (req, res) => {
    const id = String(req.params.id);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      ideaIndex: number;
      overrides?: Partial<CreateContentItemInput>;
    };
    const result = inboxService.promoteIdea(id, body.ideaIndex, body.overrides);
    res.json(result);
  });

  router.post("/:id/promote-all", (req, res) => {
    const id = String(req.params.id);
    const entry = inboxService.getEntry(id);
    if (!entry) {
      res.status(404).json({ error: `Запись во входящих не найдена: ${id}` });
      return;
    }
    const createdItems = [];
    let latestEntry = entry;
    for (let idx = 0; idx < entry.ideas.length; idx++) {
      if (latestEntry.ideas[idx]?.addedItemId) continue;
      const promoted = inboxService.promoteIdea(id, idx);
      latestEntry = promoted.entry;
      createdItems.push(promoted.item);
    }
    res.json({ entry: latestEntry, items: createdItems });
  });

  router.patch("/:id", (req, res) => {
    const id = String(req.params.id);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      status?: "new" | "processed" | "archived";
      rawText?: string;
      ideas?: ParsedIdea[];
    };
    const updated = inboxService.updateEntry(id, body);
    res.json(updated);
  });

  router.delete("/:id", (req, res) => {
    const id = String(req.params.id);
    inboxService.deleteEntry(id);
    res.json({ ok: true });
  });

  return router;
}
