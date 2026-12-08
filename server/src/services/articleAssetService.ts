import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ArticleAsset } from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import type { SettingsService } from "./settingsService.js";

interface AssetRow {
  id: string;
  item_id: string;
  file_name: string;
  original_name: string;
  caption: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

const ALLOWED_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "asset";
}

function guessExt(originalName: string, mimeType: string): string {
  const ext = path.extname(originalName || "").toLowerCase();
  if (ALLOWED_EXT.has(ext)) return ext;
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return ".jpg";
  if (mimeType.includes("webp")) return ".webp";
  if (mimeType.includes("gif")) return ".gif";
  return ".png";
}

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

export class ArticleAssetService {
  constructor(
    private readonly studioDb: StudioDb,
    private readonly settingsService: SettingsService,
  ) {}

  getItemAssetsDir(itemId: string): string {
    const safeItem = sanitizeSegment(itemId);
    // Keep assets inside the temp DB dir during automated tests,
    // otherwise use the user-configurable articleAssetsDir from Settings.
    const dbPath = this.studioDb.dbPath;
    const tmpRoot = path.resolve(os.tmpdir());
    const resolvedDb = dbPath && dbPath !== ":memory:" ? path.resolve(dbPath) : "";
    const isTempDb =
      Boolean(resolvedDb) &&
      (resolvedDb.startsWith(tmpRoot + path.sep) ||
        resolvedDb.startsWith("/tmp/") ||
        resolvedDb.startsWith("/private/tmp/"));
    if (isTempDb) {
      return path.join(path.dirname(resolvedDb), "article-assets", safeItem);
    }
    const { articleAssetsDir, workspaceRoot } = this.settingsService.getSettings();
    const baseDir =
      typeof articleAssetsDir === "string" && articleAssetsDir.trim().length > 0
        ? articleAssetsDir.trim()
        : path.join(workspaceRoot, "assets", "articles");
    return path.join(baseDir, safeItem);
  }

  ensureItemAssetsDir(itemId: string): string {
    const dir = this.getItemAssetsDir(itemId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private resolveAssetFilePath(itemId: string, fileName: string): string {
    const primaryDir = this.getItemAssetsDir(itemId);
    const primaryPath = path.join(primaryDir, fileName);
    if (fs.existsSync(primaryPath)) {
      return primaryPath;
    }
    // Fallback to legacy default <workspaceRoot>/assets/articles/<itemId> if user moved articleAssetsDir
    const { workspaceRoot } = this.settingsService.getSettings();
    const legacyPath = path.join(
      workspaceRoot,
      "assets",
      "articles",
      sanitizeSegment(itemId),
      fileName,
    );
    if (fs.existsSync(legacyPath)) {
      return legacyPath;
    }
    return primaryPath;
  }

  private rowToAsset(row: AssetRow): ArticleAsset {
    return {
      id: row.id,
      itemId: row.item_id,
      fileName: row.file_name,
      originalName: row.original_name || row.file_name,
      caption: row.caption || "",
      mimeType: row.mime_type || "image/png",
      sizeBytes: row.size_bytes || 0,
      url: `/api/articles/${encodeURIComponent(row.item_id)}/assets/${encodeURIComponent(row.id)}/file`,
      filePath: this.resolveAssetFilePath(row.item_id, row.file_name),
      createdAt: row.created_at,
    };
  }

  listAssets(itemId: string): ArticleAsset[] {
    const rows = this.studioDb.db
      .prepare(
        `SELECT id, item_id, file_name, original_name, caption, mime_type, size_bytes, created_at
         FROM article_assets
         WHERE item_id = ?
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(itemId) as unknown as AssetRow[];
    return rows.map((r) => this.rowToAsset(r));
  }

  getAsset(itemId: string, assetId: string): ArticleAsset | null {
    const row = this.studioDb.db
      .prepare(
        `SELECT id, item_id, file_name, original_name, caption, mime_type, size_bytes, created_at
         FROM article_assets
         WHERE item_id = ? AND id = ?`,
      )
      .get(itemId, assetId) as AssetRow | undefined;
    return row ? this.rowToAsset(row) : null;
  }

  addAsset(
    itemId: string,
    file: { buffer: Buffer; originalname: string; mimetype: string },
    caption = "",
  ): ArticleAsset {
    if (!file.buffer || file.buffer.length === 0) {
      throw httpError(400, "Файл скриншота пуст");
    }

    const dir = this.getItemAssetsDir(itemId);
    fs.mkdirSync(dir, { recursive: true });

    const id = `ast-${crypto.randomUUID().slice(0, 10)}`;
    const ext = guessExt(file.originalname, file.mimetype);
    const baseRaw = path.basename(file.originalname || "screenshot", path.extname(file.originalname || ""));
    const baseClean = sanitizeSegment(baseRaw).slice(0, 36);
    let seq = this.listAssets(itemId).length + 1;
    let fileName = `${String(seq).padStart(2, "0")}-${baseClean}${ext}`;
    while (fs.existsSync(path.join(dir, fileName))) {
      seq++;
      fileName = `${String(seq).padStart(2, "0")}-${baseClean}${ext}`;
    }
    const fullPath = path.join(dir, fileName);

    fs.writeFileSync(fullPath, file.buffer);

    const now = new Date().toISOString();
    const safeCaption = caption.trim();
    const mimeType = file.mimetype || (ext === ".jpg" ? "image/jpeg" : `image/${ext.slice(1)}`);

    this.studioDb.db
      .prepare(
        `INSERT INTO article_assets (id, item_id, file_name, original_name, caption, mime_type, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        itemId,
        fileName,
        file.originalname || fileName,
        safeCaption,
        mimeType,
        file.buffer.length,
        now,
      );

    const created = this.getAsset(itemId, id);
    if (!created) {
      throw httpError(500, "Не удалось сохранить скриншот");
    }
    return created;
  }

  updateCaption(itemId: string, assetId: string, caption: string): ArticleAsset {
    const existing = this.getAsset(itemId, assetId);
    if (!existing) {
      throw httpError(404, "Скриншот не найден");
    }
    this.studioDb.db
      .prepare("UPDATE article_assets SET caption = ? WHERE item_id = ? AND id = ?")
      .run(caption.trim(), itemId, assetId);
    return this.getAsset(itemId, assetId)!;
  }

  deleteAsset(itemId: string, assetId: string): void {
    const existing = this.getAsset(itemId, assetId);
    if (!existing) {
      throw httpError(404, "Скриншот не найден");
    }
    this.studioDb.db
      .prepare("DELETE FROM article_assets WHERE item_id = ? AND id = ?")
      .run(itemId, assetId);
    try {
      if (fs.existsSync(existing.filePath)) {
        fs.unlinkSync(existing.filePath);
      }
    } catch {
      // ignore disk cleanup error
    }
  }
}
