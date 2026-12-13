import type { ThreadsFormat, ThreadsGoal } from "@studio/shared";
import { Router } from "express";
import type { LintPlatform, LinterService } from "../services/linterService.js";

export function createLinterRouter(linterService: LinterService): Router {
  const router = Router();

  router.post("/check", async (req, res) => {
    const body = req.body as
      | {
          text?: unknown;
          platform?: unknown;
          title?: unknown;
          threadsGoal?: unknown;
          threadsFormat?: unknown;
          threadsTopicTag?: unknown;
          threadsReply?: unknown;
        }
      | undefined;
    if (!body || typeof body.text !== "string") {
      res.status(400).json({ error: "Поле text обязательно и должно быть строкой" });
      return;
    }

    const platform: LintPlatform | undefined =
      body.platform === "habr" || body.platform === "vc" || body.platform === "threads"
        ? body.platform
        : undefined;
    const title = typeof body.title === "string" ? body.title : undefined;
    const threadsGoal: ThreadsGoal | undefined =
      body.threadsGoal === "reach" || body.threadsGoal === "trust" || body.threadsGoal === "convert"
        ? body.threadsGoal
        : undefined;
    const threadsFormat: ThreadsFormat | undefined =
      typeof body.threadsFormat === "string" &&
      ["single", "chain", "take", "question", "build_in_public", "long_note"].includes(
        body.threadsFormat,
      )
        ? (body.threadsFormat as ThreadsFormat)
        : undefined;
    const threadsTopicTag =
      typeof body.threadsTopicTag === "string" ? body.threadsTopicTag : undefined;
    const threadsReply =
      typeof body.threadsReply === "string" ? body.threadsReply : undefined;

    const result = await linterService.check(body.text, {
      platform,
      title,
      threadsGoal,
      threadsFormat,
      threadsTopicTag,
      threadsReply,
    });
    res.json(result);
  });

  return router;
}
