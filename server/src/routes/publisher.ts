import { Router } from "express";
import type { PublisherPlatform, VcCommentsPolicy } from "@studio/shared";
import type { ArticleAssetService } from "../services/articleAssetService.js";
import type { PlanService } from "../services/planService.js";
import {
  parseMarkdownToVcBlocks,
  type PublisherService,
} from "../services/publisherService.js";

const VALID_PLATFORMS: ReadonlySet<string> = new Set(["vc", "habr", "tg", "reels"]);

export function createPublisherRouter(
  publisherService: PublisherService,
  planService: PlanService,
  articleAssetService: ArticleAssetService,
): Router {
  const router = Router();

  router.get("/status", (_req, res) => {
    res.json(publisherService.getStatus());
  });

  router.post("/:platform/login", async (req, res, next) => {
    try {
      const platform = String(req.params.platform ?? "").trim();
      if (!VALID_PLATFORMS.has(platform)) {
        res.status(400).json({ error: `Неизвестная площадка: ${platform}` });
        return;
      }
      const result = await publisherService.openLogin(platform as PublisherPlatform);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/vc/preview-blocks", (req, res) => {
    const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : "";
    const rawBody = typeof req.body?.body === "string" ? req.body.body : "";
    const item = itemId ? planService.getItem(itemId) : null;
    const assets = itemId ? articleAssetService.listAssets(itemId) : [];
    const body = rawBody || item?.body || "";
    const blocks = parseMarkdownToVcBlocks(body, assets);
    res.json({ blocks });
  });

  router.post("/vc/draft", async (req, res, next) => {
    try {
      const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : "";
      if (!itemId) {
        res.status(400).json({ error: "Не указан itemId" });
        return;
      }
      const subsite =
        typeof req.body?.subsite === "string" ? req.body.subsite.trim() : undefined;
      const comments =
        req.body?.comments === "all" ||
        req.body?.comments === "subscribers" ||
        req.body?.comments === "plus" ||
        req.body?.comments === "none"
          ? (req.body.comments as VcCommentsPolicy)
          : undefined;

      const result = await publisherService.createVcDraft({
        itemId,
        subsite,
        comments,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
