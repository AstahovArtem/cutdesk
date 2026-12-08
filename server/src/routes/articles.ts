import { execFile } from "node:child_process";
import fs from "node:fs";
import { Router } from "express";
import multer from "multer";
import type { ArticleAssetService } from "../services/articleAssetService.js";
import type { PlanService } from "../services/planService.js";

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024, // 20 MB per image
    files: 20,
  },
});

export function createArticlesRouter(
  articleAssetService: ArticleAssetService,
  planService: PlanService,
): Router {
  const router = Router();

  router.get("/:itemId/assets", (req, res) => {
    const itemId = String(req.params.itemId ?? "").trim();
    const item = planService.getItem(itemId);
    if (!item) {
      res.status(404).json({ error: "Статья не найдена" });
      return;
    }
    res.json({
      assets: articleAssetService.listAssets(itemId),
      assetsDir: articleAssetService.getItemAssetsDir(itemId),
    });
  });

  router.post("/:itemId/assets", imageUpload.array("files", 20), (req, res) => {
    const itemId = String(req.params.itemId ?? "").trim();
    const item = planService.getItem(itemId);
    if (!item) {
      res.status(404).json({ error: "Статья не найдена" });
      return;
    }

    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) {
      res.status(400).json({ error: "Не переданы файлы изображений" });
      return;
    }

    const rawCaptions = req.body?.caption;
    const defaultCaption = typeof rawCaptions === "string" ? rawCaptions : "";

    const added = files.map((f) =>
      articleAssetService.addAsset(
        itemId,
        {
          buffer: f.buffer,
          originalname: f.originalname || "screenshot.png",
          mimetype: f.mimetype || "image/png",
        },
        files.length === 1 ? defaultCaption : "",
      ),
    );

    res.status(201).json({
      added,
      assets: articleAssetService.listAssets(itemId),
      assetsDir: articleAssetService.getItemAssetsDir(itemId),
    });
  });

  router.patch("/:itemId/assets/:assetId", (req, res) => {
    const itemId = String(req.params.itemId ?? "").trim();
    const assetId = String(req.params.assetId ?? "").trim();
    const caption = typeof req.body?.caption === "string" ? req.body.caption : "";
    const updated = articleAssetService.updateCaption(itemId, assetId, caption);
    res.json(updated);
  });

  router.delete("/:itemId/assets/:assetId", (req, res) => {
    const itemId = String(req.params.itemId ?? "").trim();
    const assetId = String(req.params.assetId ?? "").trim();
    articleAssetService.deleteAsset(itemId, assetId);
    res.json({
      ok: true,
      assets: articleAssetService.listAssets(itemId),
    });
  });

  router.post("/:itemId/assets/open-folder", (req, res) => {
    const itemId = String(req.params.itemId ?? "").trim();
    const item = planService.getItem(itemId);
    if (!item) {
      res.status(404).json({ error: "Статья не найдена" });
      return;
    }
    const dir = articleAssetService.ensureItemAssetsDir(itemId);
    if (process.platform === "darwin" && req.query.dry !== "1") {
      execFile("open", [dir], () => {
        // ignore background launch errors
      });
    }
    res.json({ ok: true, assetsDir: dir });
  });

  router.get("/:itemId/assets/:assetId/file", (req, res) => {
    const itemId = String(req.params.itemId ?? "").trim();
    const assetId = String(req.params.assetId ?? "").trim();
    const asset = articleAssetService.getAsset(itemId, assetId);
    if (!asset || !fs.existsSync(asset.filePath)) {
      res.status(404).json({ error: "Файл изображения не найден" });
      return;
    }
    res.type(asset.mimeType);
    res.sendFile(asset.filePath);
  });

  return router;
}
