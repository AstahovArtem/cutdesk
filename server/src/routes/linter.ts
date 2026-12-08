import { Router } from "express";
import type { LinterService } from "../services/linterService.js";

export function createLinterRouter(linterService: LinterService): Router {
  const router = Router();

  router.post("/check", async (req, res) => {
    const body = req.body as { text?: unknown } | undefined;
    if (!body || typeof body.text !== "string") {
      res.status(400).json({ error: "Поле text обязательно и должно быть строкой" });
      return;
    }

    const result = await linterService.check(body.text);
    res.json(result);
  });

  return router;
}
