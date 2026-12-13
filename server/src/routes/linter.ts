import type { ArticlePlatform } from "@studio/shared";
import { Router } from "express";
import type { LinterService } from "../services/linterService.js";

export function createLinterRouter(linterService: LinterService): Router {
  const router = Router();

  router.post("/check", async (req, res) => {
    const body = req.body as
      | { text?: unknown; platform?: unknown; title?: unknown }
      | undefined;
    if (!body || typeof body.text !== "string") {
      res.status(400).json({ error: "Поле text обязательно и должно быть строкой" });
      return;
    }

    const platform: ArticlePlatform | undefined =
      body.platform === "habr" || body.platform === "vc"
        ? body.platform
        : undefined;
    const title = typeof body.title === "string" ? body.title : undefined;

    const result = await linterService.check(body.text, { platform, title });
    res.json(result);
  });

  return router;
}
