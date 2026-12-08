import { Router } from "express";
import type { TgPublishMode } from "@studio/shared";
import type { TelegramService } from "../services/telegramService.js";

export function createTelegramRouter(telegramService: TelegramService): Router {
  const router = Router();

  router.get("/status", (_req, res) => {
    res.json(telegramService.getStatus());
  });

  router.get("/scheduled", (_req, res) => {
    res.json({ items: telegramService.listScheduled() });
  });

  router.delete("/scheduled/:id", (req, res) => {
    telegramService.cancelScheduled(String(req.params.id ?? "").trim());
    res.json({ ok: true, items: telegramService.listScheduled() });
  });

  router.post("/bot/test", async (req, res, next) => {
    try {
      const token = typeof req.body?.token === "string" ? req.body.token : undefined;
      const channel = typeof req.body?.channel === "string" ? req.body.channel : undefined;
      const result = await telegramService.testBot({ token, channel });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/mtproto/send-code", async (req, res, next) => {
    try {
      const phone = typeof req.body?.phone === "string" ? req.body.phone : "";
      const apiId = typeof req.body?.apiId === "string" ? req.body.apiId : undefined;
      const apiHash = typeof req.body?.apiHash === "string" ? req.body.apiHash : undefined;
      const result = await telegramService.mtprotoSendCode({ phone, apiId, apiHash });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/mtproto/verify-code", async (req, res, next) => {
    try {
      const code = typeof req.body?.code === "string" ? req.body.code : "";
      const password = typeof req.body?.password === "string" ? req.body.password : undefined;
      const result = await telegramService.mtprotoVerifyCode({ code, password });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/mtproto/test", async (req, res, next) => {
    try {
      const channel = typeof req.body?.channel === "string" ? req.body.channel : undefined;
      const result = await telegramService.testMtproto(channel);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/mtproto/logout", async (_req, res, next) => {
    try {
      const result = await telegramService.mtprotoLogout();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/publish", async (req, res, next) => {
    try {
      const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : undefined;
      const text = typeof req.body?.text === "string" ? req.body.text : undefined;
      const channel = typeof req.body?.channel === "string" ? req.body.channel : undefined;
      const mode =
        req.body?.mode === "bot" || req.body?.mode === "mtproto"
          ? (req.body.mode as TgPublishMode)
          : undefined;
      const scheduleAt =
        typeof req.body?.scheduleAt === "string" ? req.body.scheduleAt : undefined;

      const result = await telegramService.publishPost({
        itemId,
        text,
        channel,
        mode,
        scheduleAt,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
