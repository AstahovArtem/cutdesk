import { Router, type NextFunction, type Request, type Response } from "express";
import type { UiEventInput } from "@studio/shared";
import type { AnalyticsService } from "../services/analyticsService.js";

export function createAnalyticsRouter(analyticsService: AnalyticsService): Router {
  const router = Router();

  router.post("/events", (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body ?? {}) as { events?: unknown };
      const list = Array.isArray(body.events) ? (body.events as UiEventInput[]) : [];
      const result = analyticsService.recordEvents(list);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/summary", (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawDays = req.query.days;
      const days =
        rawDays === "all" || rawDays === "0"
          ? 0
          : typeof rawDays === "string" && rawDays.trim()
          ? Number(rawDays)
          : 30;
      const summary = analyticsService.getSummary(days);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  router.get("/export", (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawDays = req.query.days;
      const days =
        rawDays === "all" || rawDays === "0"
          ? 0
          : typeof rawDays === "string" && rawDays.trim()
          ? Number(rawDays)
          : 0;
      const summary = analyticsService.getSummary(days);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="cutdeck-ui-analytics-${new Date().toISOString().slice(0, 10)}.json"`
      );
      res.send(JSON.stringify(summary, null, 2));
    } catch (err) {
      next(err);
    }
  });

  router.delete("/events", (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = analyticsService.clearEvents();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
