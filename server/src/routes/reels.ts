import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import type { ReelConfig, ReelOverlayMode } from "@studio/shared";
import {
  ReelService,
  type ReelJobStreamEvent,
} from "../services/reelService.js";

const VALID_MEDIA_KINDS = new Set([
  "output",
  "source",
  "cover",
  "sheet",
  "source_sheet",
  "revision",
  "overlay",
]);

function createVideoUploadMiddleware() {
  const uploadDir = path.join(os.tmpdir(), "cutdeck-uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  return multer({
    dest: uploadDir,
    limits: {
      fileSize: 4 * 1024 * 1024 * 1024, // 4 GB for raw iPhone 4K MOV footage
      files: 1,
    },
  });
}

function parseRangeHeader(
  rangeHeader: string,
  fileSize: number
): { start: number; end: number } | null {
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  if (!rawStart && rawEnd) {
    // Suffix range: bytes=-500
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (Number.isNaN(suffixLength) || suffixLength <= 0) return null;
    const start = Math.max(0, fileSize - suffixLength);
    return { start, end: fileSize - 1 };
  }

  const start = Number.parseInt(rawStart, 10);
  const end = rawEnd ? Number.parseInt(rawEnd, 10) : fileSize - 1;

  if (
    Number.isNaN(start) ||
    Number.isNaN(end) ||
    start < 0 ||
    start >= fileSize ||
    end < start
  ) {
    return null;
  }

  return { start, end: Math.min(end, fileSize - 1) };
}

export function createReelsRouter(reelService: ReelService): Router {
  const router = Router();
  const upload = createVideoUploadMiddleware();

  // List all reel projects
  router.get("/", (_req: Request, res: Response, next: NextFunction) => {
    try {
      const projects = reelService.listProjects();
      res.json(projects);
    } catch (err) {
      next(err);
    }
  });

  // Intake: scan Downloads & workspace root
  router.get(
    "/intake/scan",
    (_req: Request, res: Response, next: NextFunction) => {
      try {
        const candidates = reelService.scanIntake();
        res.json({ candidates });
      } catch (err) {
        next(err);
      }
    }
  );

  // Intake: import video from local path
  router.post(
    "/intake/import",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          filePath?: unknown;
          itemId?: unknown;
          slug?: unknown;
          copyMode?: unknown;
          spontaneous?: unknown;
          projectId?: unknown;
          title?: unknown;
          autoProduce?: unknown;
        };

        if (typeof body.filePath !== "string" || !body.filePath.trim()) {
          res.status(400).json({ error: "Поле filePath обязательно" });
          return;
        }

        const copyMode =
          body.copyMode === "move" || body.copyMode === "copy"
            ? body.copyMode
            : undefined;

        const detail = reelService.importSourceVideo({
          filePath: body.filePath.trim(),
          itemId:
            typeof body.itemId === "string" && body.itemId.trim()
              ? body.itemId.trim()
              : undefined,
          slug:
            typeof body.slug === "string" && body.slug.trim()
              ? body.slug.trim()
              : undefined,
          copyMode,
          spontaneous: Boolean(body.spontaneous),
          projectId:
            typeof body.projectId === "string" && body.projectId.trim()
              ? body.projectId.trim()
              : undefined,
          title:
            typeof body.title === "string" && body.title.trim()
              ? body.title.trim()
              : undefined,
        });

        if (body.autoProduce) {
          const started = reelService.startAutoProduce(detail.slug);
          res.status(201).json({ ...started.detail, backgroundJob: started.backgroundJob });
          return;
        }
        res.status(201).json(detail);
      } catch (err) {
        next(err);
      }
    }
  );

  // Intake: upload video via multipart form
  router.post(
    "/intake/upload",
    upload.single("video"),
    (req: Request, res: Response, next: NextFunction) => {
      const file = req.file;
      if (!file) {
        res
          .status(400)
          .json({ error: "Файл видео не передан (ожидается поле video)" });
        return;
      }

      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          slug?: unknown;
          spontaneous?: unknown;
          projectId?: unknown;
          title?: unknown;
          autoProduce?: unknown;
        };
        const spontaneous =
          body.spontaneous === true ||
          body.spontaneous === "true" ||
          body.spontaneous === "1";
        const autoProduce =
          body.autoProduce === true ||
          body.autoProduce === "true" ||
          body.autoProduce === "1";

        const detail = reelService.importUploadedVideo(
          file.path,
          file.originalname,
          {
            itemId:
              typeof body.itemId === "string" && body.itemId.trim()
                ? body.itemId.trim()
                : undefined,
            slug:
              typeof body.slug === "string" && body.slug.trim()
                ? body.slug.trim()
                : undefined,
            spontaneous,
            projectId:
              typeof body.projectId === "string" && body.projectId.trim()
                ? body.projectId.trim()
                : undefined,
            title:
              typeof body.title === "string" && body.title.trim()
                ? body.title.trim()
                : undefined,
          }
        );

        if (autoProduce) {
          const started = reelService.startAutoProduce(detail.slug);
          res.status(201).json({ ...started.detail, backgroundJob: started.backgroundJob });
          return;
        }
        res.status(201).json(detail);
      } catch (err) {
        // Clean up temp upload on failure
        try {
          if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        } catch {
          // ignore
        }
        next(err);
      }
    }
  );

  // Job status
  router.get(
    "/jobs/:jobId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const jobId = String(req.params.jobId ?? "").trim();
        const job = reelService.getJob(jobId);
        if (!job) {
          res.status(404).json({ error: "Задача монтажа не найдена" });
          return;
        }
        res.json(job);
      } catch (err) {
        next(err);
      }
    }
  );

  // Job live SSE stream
  router.get(
    "/jobs/:jobId/stream",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const jobId = String(req.params.jobId ?? "").trim();
        const job = reelService.getJob(jobId);
        if (!job) {
          res.status(404).json({ error: "Задача монтажа не найдена" });
          return;
        }

        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders?.();

        const sendEvent = (ev: ReelJobStreamEvent) => {
          if (res.writableEnded) return;
          res.write(`data: ${JSON.stringify(ev)}\n\n`);
        };

        // Already finished — send final snapshot and close
        if (job.status === "success" || job.status === "error") {
          sendEvent({
            type: job.status === "success" ? "done" : "error",
            job,
          });
          res.end();
          return;
        }

        // Send initial state snapshot
        sendEvent({ type: "progress", job });

        const keepAlive = setInterval(() => {
          if (!res.writableEnded) {
            res.write(": ping\n\n");
          }
        }, 15_000);

        let unsubscribe: (() => void) | null = null;
        const cleanup = () => {
          clearInterval(keepAlive);
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
        };

        unsubscribe = reelService.subscribeJob(jobId, (ev) => {
          sendEvent(ev);
          if (ev.type === "done" || ev.type === "error") {
            cleanup();
            if (!res.writableEnded) {
              res.end();
            }
          }
        });

        res.on("close", cleanup);
      } catch (err) {
        if (res.headersSent) {
          if (!res.writableEnded) res.end();
          return;
        }
        next(err);
      }
    }
  );

  // Project detail
  router.get("/:slug", (req: Request, res: Response, next: NextFunction) => {
    try {
      const slug = String(req.params.slug ?? "");
      const detail = reelService.getProject(slug);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  });

  // Save local reel.json (+ optional hookTitle)
  router.put(
    "/:slug/config",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const body = (req.body ?? {}) as {
          localConfig?: unknown;
          hookTitle?: unknown;
        };

        if (
          !body.localConfig ||
          typeof body.localConfig !== "object" ||
          Array.isArray(body.localConfig)
        ) {
          res
            .status(400)
            .json({ error: "Поле localConfig должно быть JSON-объектом" });
          return;
        }

        const hookTitle =
          typeof body.hookTitle === "string" ? body.hookTitle : undefined;

        const detail = reelService.saveConfig(
          slug,
          body.localConfig as ReelConfig,
          hookTitle
        );
        res.json(detail);
      } catch (err) {
        next(err);
      }
    }
  );

  // Trigger transcribe / render job
  router.post(
    "/:slug/run",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const body = (req.body ?? {}) as {
          step?: unknown;
          sourceVideo?: unknown;
          title?: unknown;
          noZoom?: unknown;
        };

        const step = body.step === "transcribe" ? "transcribe" : "render";
        const job = reelService.startJob(slug, {
          step,
          sourceVideo:
            typeof body.sourceVideo === "string" && body.sourceVideo.trim()
              ? body.sourceVideo.trim()
              : undefined,
          title: typeof body.title === "string" ? body.title : undefined,
          noZoom: Boolean(body.noZoom),
        });
        res.status(202).json({ job });
      } catch (err) {
        next(err);
      }
    }
  );

  // Accept rendered reel (updates linked item status -> edited)
  router.post(
    "/:slug/accept",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const detail = reelService.acceptProject(slug);
        res.json(detail);
      } catch (err) {
        next(err);
      }
    }
  );

  // Request AI-assisted revision (feedback + optional pasted screenshot)
  router.post(
    "/:slug/revise",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const body = (req.body ?? {}) as {
          feedbackText?: unknown;
          screenshotDataUrl?: unknown;
          autoRerender?: unknown;
        };

        const feedbackText =
          typeof body.feedbackText === "string" ? body.feedbackText : "";
        const screenshotDataUrl =
          typeof body.screenshotDataUrl === "string" &&
          body.screenshotDataUrl.trim()
            ? body.screenshotDataUrl.trim()
            : undefined;
        const autoRerender = Boolean(body.autoRerender);

        const result = await reelService.reviseProject(slug, {
          feedbackText,
          screenshotDataUrl,
          autoRerender,
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // AI Editor analysis of transcript + video frames
  router.post(
    "/:slug/analyze",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const body = (req.body ?? {}) as { background?: unknown };
        if (body.background) {
          const started = reelService.startAnalyzeBackground(slug);
          res.status(202).json(started);
          return;
        }
        const result = await reelService.analyzeProject(slug);
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // Full background auto-produce: transcribe + source frames -> AI Editor review -> render (without forced hook)
  router.post(
    "/:slug/auto-produce",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const body = (req.body ?? {}) as { skipRender?: unknown };
        const started = reelService.startAutoProduce(slug, {
          skipRender: Boolean(body.skipRender),
        });
        res.status(202).json(started);
      } catch (err) {
        next(err);
      }
    }
  );

  // Apply / dismiss / reopen an editorial suggestion
  router.patch(
    "/:slug/suggestions/:suggestionId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const suggestionId = String(req.params.suggestionId ?? "");
        const body = (req.body ?? {}) as { action?: unknown };
        const action =
          body.action === "apply" ||
          body.action === "dismiss" ||
          body.action === "reopen"
            ? body.action
            : null;
        if (!action) {
          res
            .status(400)
            .json({ error: "Поле action должно быть apply, dismiss или reopen" });
          return;
        }
        const result = reelService.updateSuggestion(slug, suggestionId, action);
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // Add screenshot / image overlay to reel
  router.post(
    "/:slug/overlays",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const body = (req.body ?? {}) as {
          imageDataUrl?: unknown;
          atPhrase?: unknown;
          toPhrase?: unknown;
          startSec?: unknown;
          duration?: unknown;
          mode?: unknown;
          label?: unknown;
          hideCaptions?: unknown;
          suggestionId?: unknown;
        };
        const mode: ReelOverlayMode =
          body.mode === "fullscreen" ? "fullscreen" : "card";
        const result = reelService.addOverlay(slug, {
          imageDataUrl:
            typeof body.imageDataUrl === "string" ? body.imageDataUrl : undefined,
          atPhrase:
            typeof body.atPhrase === "string" ? body.atPhrase : undefined,
          toPhrase:
            typeof body.toPhrase === "string" ? body.toPhrase : undefined,
          startSec:
            typeof body.startSec === "number" ? body.startSec : undefined,
          duration:
            typeof body.duration === "number" ? body.duration : undefined,
          mode,
          label: typeof body.label === "string" ? body.label : undefined,
          hideCaptions: Boolean(body.hideCaptions),
          suggestionId:
            typeof body.suggestionId === "string" && body.suggestionId.trim()
              ? body.suggestionId.trim()
              : undefined,
        });
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // Update overlay timing / mode
  router.patch(
    "/:slug/overlays/:overlayId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const overlayId = String(req.params.overlayId ?? "");
        const body = (req.body ?? {}) as {
          atPhrase?: unknown;
          toPhrase?: unknown;
          startSec?: unknown;
          duration?: unknown;
          mode?: unknown;
          label?: unknown;
          hideCaptions?: unknown;
        };
        const result = reelService.updateOverlay(slug, overlayId, {
          atPhrase:
            typeof body.atPhrase === "string" ? body.atPhrase : undefined,
          toPhrase:
            typeof body.toPhrase === "string" ? body.toPhrase : undefined,
          startSec:
            body.startSec === null
              ? null
              : typeof body.startSec === "number"
                ? body.startSec
                : undefined,
          duration:
            typeof body.duration === "number" ? body.duration : undefined,
          mode:
            body.mode === "card" || body.mode === "fullscreen"
              ? body.mode
              : undefined,
          label: typeof body.label === "string" ? body.label : undefined,
          hideCaptions:
            typeof body.hideCaptions === "boolean"
              ? body.hideCaptions
              : undefined,
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // Delete overlay
  router.delete(
    "/:slug/overlays/:overlayId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const overlayId = String(req.params.overlayId ?? "");
        const detail = reelService.deleteOverlay(slug, overlayId);
        res.json(detail);
      } catch (err) {
        next(err);
      }
    }
  );

  // Stream video (HTTP 206 Range) or image media
  router.get(
    "/:slug/media/:kind",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const slug = String(req.params.slug ?? "");
        const kind = String(req.params.kind ?? "");
        if (!VALID_MEDIA_KINDS.has(kind)) {
          res.status(400).json({ error: `Некорректный тип медиа: ${kind}` });
          return;
        }

        const fileParam =
          typeof req.query.file === "string" && req.query.file.trim()
            ? req.query.file.trim()
            : undefined;

        const media = await reelService.resolveMediaFileForStreaming(
          slug,
          kind as
            | "output"
            | "source"
            | "cover"
            | "sheet"
            | "source_sheet"
            | "revision"
            | "overlay",
          fileParam
        );

        const stat = fs.statSync(media.filePath);
        const fileSize = stat.size;
        const rangeHeader = req.headers.range;

        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Content-Type", media.mimeType);
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Last-Modified", stat.mtime.toUTCString());

        if (rangeHeader) {
          const parsedRange = parseRangeHeader(rangeHeader, fileSize);
          if (!parsedRange) {
            res.setHeader("Content-Range", `bytes */${fileSize}`);
            res.status(416).end();
            return;
          }

          const { start, end } = parsedRange;
          const chunkSize = end - start + 1;

          res.status(206);
          res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
          res.setHeader("Content-Length", String(chunkSize));

          const stream = fs.createReadStream(media.filePath, { start, end });
          stream.on("error", (err) => {
            if (!res.headersSent) {
              next(err);
            } else {
              res.destroy();
            }
          });
          res.on("close", () => {
            stream.destroy();
          });
          stream.pipe(res);
          return;
        }

        res.status(200);
        res.setHeader("Content-Length", String(fileSize));

        const stream = fs.createReadStream(media.filePath);
        stream.on("error", (err) => {
          if (!res.headersSent) {
            next(err);
          } else {
            res.destroy();
          }
        });
        res.on("close", () => {
          stream.destroy();
        });
        stream.pipe(res);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
