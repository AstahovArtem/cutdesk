import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type {
  ArticleAsset,
  PublisherDraftResponse,
  PublisherPlatform,
  PublisherPlatformStatus,
  PublisherStatusResponse,
  VcCommentsPolicy,
} from "@studio/shared";
import { VC_SUBSITES } from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import type { ArticleAssetService } from "./articleAssetService.js";
import type { PlanService } from "./planService.js";

const require = createRequire(import.meta.url);

export type VcEditorBlock =
  | { type: "p"; html: string; text: string }
  | { type: "h2"; text: string }
  | { type: "h3"; text: string }
  | { type: "ul"; items: Array<{ html: string; text: string }> }
  | { type: "ol"; items: Array<{ html: string; text: string }> }
  | { type: "quote"; html: string; text: string }
  | { type: "code"; text: string }
  | { type: "image"; fileName: string; filePath: string; caption: string };

const PLATFORM_LOGIN_URLS: Record<PublisherPlatform, string> = {
  vc: "https://vc.ru/",
  habr: "https://habr.com/ru/feed/",
  tg: "https://web.telegram.org/a/",
  reels: "https://business.facebook.com/",
};

const SUPPORTED_DRAFT_PLATFORMS: ReadonlySet<PublisherPlatform> = new Set(["vc"]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineMdToVcHtml(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/\*([^*\n]+)\*/g, "<i>$1</i>")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
}

function stripInlineMd(text: string): string {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1");
}

function isMdTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(trimmed);
}

function parseMdTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

/**
 * Converts article Markdown + local assets into clean VC.ru codex-editor blocks.
 * - No empty text blocks (VC.ru autosave returns HTTP 400 on empty middle paragraphs).
 * - Markdown tables become crisp single-line bullet items (no <br> inside <li>, which VC.ru strips & glues).
 * - Asset links ![caption](asset:file.png) become native image upload blocks when local files exist.
 */
export function parseMarkdownToVcBlocks(
  markdown: string,
  assets: ArticleAsset[],
): VcEditorBlock[] {
  const assetsByName = new Map<string, ArticleAsset>();
  for (const asset of assets) {
    assetsByName.set(asset.fileName, asset);
  }

  const lines = markdown.replace(/<cut\s*\/?>/gi, "").split("\n");
  const blocks: VcEditorBlock[] = [];
  let codeBuf: string[] | null = null;
  let listBuf: Array<{ html: string; text: string }> = [];
  let listType: "ul" | "ol" | null = null;

  const flushList = () => {
    if (listType && listBuf.length > 0) {
      blocks.push({ type: listType, items: [...listBuf] });
    }
    listBuf = [];
    listType = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();

    if (line.startsWith("```")) {
      flushList();
      if (codeBuf === null) {
        codeBuf = [];
      } else {
        const text = codeBuf.join("\n").trim();
        if (text) blocks.push({ type: "code", text });
        codeBuf = null;
      }
      continue;
    }

    if (codeBuf !== null) {
      codeBuf.push(raw);
      continue;
    }

    if (!line) {
      flushList();
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flushList();
      continue;
    }

    // Markdown table -> single-line bullet list items (VC.ru has no native table block)
    if (line.includes("|") && i + 1 < lines.length && isMdTableSeparator(lines[i + 1])) {
      flushList();
      const headers = parseMdTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes("|")) {
        const parsed = parseMdTableRow(lines[i]);
        if (parsed.some(Boolean)) rows.push(parsed);
        i++;
      }
      i--;

      if (rows.length > 0) {
        const items: Array<{ html: string; text: string }> = [];
        for (const row of rows) {
          const titleCell = row[0] || "";
          const htmlParts: string[] = [];
          const textParts: string[] = [];
          for (let c = 1; c < row.length; c++) {
            const val = row[c];
            if (!val) continue;
            const colHead = headers[c] ? `${stripInlineMd(headers[c])} — ` : "";
            htmlParts.push(`${colHead ? `<i>${escapeHtml(stripInlineMd(headers[c]))}</i>: ` : ""}${inlineMdToVcHtml(val)}`);
            textParts.push(`${colHead}${stripInlineMd(val)}`);
          }
          if (htmlParts.length === 0) {
            items.push({
              html: `<b>${inlineMdToVcHtml(titleCell)}</b>`,
              text: stripInlineMd(titleCell),
            });
          } else {
            items.push({
              html: `<b>${inlineMdToVcHtml(titleCell)}</b>: ${htmlParts.join("; ")}`,
              text: `${stripInlineMd(titleCell)}: ${textParts.join("; ")}`,
            });
          }
        }
        blocks.push({ type: "ul", items });
      }
      continue;
    }

    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      flushList();
      const alt = imgMatch[1].trim();
      const target = imgMatch[2].trim();
      const fileName = target.startsWith("asset:") ? target.slice(6) : target;
      const found = assetsByName.get(fileName);
      if (found && fs.existsSync(found.filePath)) {
        blocks.push({
          type: "image",
          fileName: found.fileName,
          filePath: found.filePath,
          caption: alt || found.caption || "",
        });
      }
      continue;
    }

    if (line.startsWith("### ")) {
      flushList();
      const text = stripInlineMd(line.slice(4)).trim();
      if (text) blocks.push({ type: "h3", text });
      continue;
    }

    if (line.startsWith("## ") || line.startsWith("# ")) {
      flushList();
      const text = stripInlineMd(line.replace(/^#{1,2}\s+/, "")).trim();
      if (text) blocks.push({ type: "h2", text });
      continue;
    }

    if (line.startsWith("- ") || line.startsWith("* ")) {
      if (listType && listType !== "ul") flushList();
      listType = "ul";
      const content = line.slice(2).trim();
      if (content) {
        listBuf.push({ html: inlineMdToVcHtml(content), text: stripInlineMd(content) });
      }
      continue;
    }

    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listType && listType !== "ol") flushList();
      listType = "ol";
      const content = olMatch[1].trim();
      if (content) {
        listBuf.push({ html: inlineMdToVcHtml(content), text: stripInlineMd(content) });
      }
      continue;
    }

    if (line.startsWith("> ")) {
      flushList();
      const content = line.slice(2).trim();
      if (content) {
        blocks.push({
          type: "quote",
          html: inlineMdToVcHtml(content),
          text: stripInlineMd(content),
        });
      }
      continue;
    }

    flushList();
    blocks.push({
      type: "p",
      html: inlineMdToVcHtml(line),
      text: stripInlineMd(line),
    });
  }

  if (codeBuf !== null) {
    const text = codeBuf.join("\n").trim();
    if (text) blocks.push({ type: "code", text });
  }
  flushList();

  return blocks;
}

export function resolveVcSubsite(preferred?: string, hubs?: string): string {
  const candidates = [
    preferred?.trim(),
    ...(hubs ? hubs.split(",").map((s) => s.trim()) : []),
  ].filter(Boolean) as string[];

  for (const raw of candidates) {
    const lower = raw.toLowerCase();
    if (lower === "ии" || lower === "ai" || lower === "нейросети") return "AI";
    const exact = VC_SUBSITES.find((s) => s.toLowerCase() === lower);
    if (exact) return exact;
  }
  return "AI";
}

interface PlaywrightBrowserContextLike {
  pages(): PlaywrightPageLike[];
  newPage(): Promise<PlaywrightPageLike>;
  close(): Promise<void>;
  on(event: string, listener: () => void): void;
}

interface PlaywrightLocatorLike {
  first(): PlaywrightLocatorLike;
  last(): PlaywrightLocatorLike;
  nth(index: number): PlaywrightLocatorLike;
  all(): Promise<PlaywrightLocatorLike[]>;
  count(): Promise<number>;
  isVisible(opts?: { timeout?: number }): Promise<boolean>;
  boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>;
  scrollIntoViewIfNeeded(opts?: { timeout?: number }): Promise<void>;
  hover(opts?: { timeout?: number }): Promise<void>;
  click(opts?: { timeout?: number; force?: boolean }): Promise<void>;
  fill(value: string, opts?: { timeout?: number }): Promise<void>;
  waitFor(opts?: { state?: string; timeout?: number }): Promise<void>;
  evaluate<T, A = unknown>(fn: (el: HTMLElement, arg: A) => T, arg?: A): Promise<T>;
  locator(selector: string): PlaywrightLocatorLike;
  getByText(text: string | RegExp, opts?: { exact?: boolean }): PlaywrightLocatorLike;
}

interface PlaywrightPageLike {
  goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  url(): string;
  waitForTimeout(ms: number): Promise<void>;
  waitForEvent(event: string, opts?: { timeout?: number }): Promise<{ setFiles(files: string | string[]): Promise<void> }>;
  locator(selector: string): PlaywrightLocatorLike;
  getByText(text: string | RegExp, opts?: { exact?: boolean }): PlaywrightLocatorLike;
  getByRole(role: string, opts?: { name?: string | RegExp }): PlaywrightLocatorLike;
  mouse: {
    click(x: number, y: number): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
  };
  keyboard: {
    type(text: string, opts?: { delay?: number }): Promise<void>;
    press(key: string): Promise<void>;
    insertText(text: string): Promise<void>;
  };
  evaluate<T, A = unknown>(fn: (arg: A) => T, arg?: A): Promise<T>;
}

export class PublisherService {
  private readonly studioRoot: string;
  private activeContexts = new Map<PublisherPlatform, PlaywrightBrowserContextLike>();
  private busy = false;
  private activeMessage = "";

  constructor(
    private readonly studioDb: StudioDb,
    private readonly planService: PlanService,
    private readonly articleAssetService: ArticleAssetService,
    studioRoot?: string,
  ) {
    this.studioRoot = studioRoot || path.resolve(process.cwd());
  }

  private getProfileBaseDir(): string {
    const dbPath = this.studioDb.dbPath;
    if (dbPath && dbPath !== ":memory:") {
      return path.join(path.dirname(path.resolve(dbPath)), "browser-profile");
    }
    return path.join(this.studioRoot, "data", "browser-profile");
  }

  getPlatformProfileDir(platform: PublisherPlatform): string {
    return path.join(this.getProfileBaseDir(), platform);
  }

  private isProfileConnected(platform: PublisherPlatform): boolean {
    const dir = this.getPlatformProfileDir(platform);
    if (!fs.existsSync(dir)) return false;
    // Chromium stores Cookies inside Default/Cookies after a real login session
    return (
      fs.existsSync(path.join(dir, "Default", "Cookies")) ||
      fs.existsSync(path.join(dir, "Default", "Network", "Cookies")) ||
      fs.existsSync(path.join(dir, "Local State"))
    );
  }

  getStatus(): PublisherStatusResponse {
    const all: PublisherPlatform[] = ["vc", "habr", "tg", "reels"];
    const platforms = {} as Record<PublisherPlatform, PublisherPlatformStatus>;
    for (const p of all) {
      platforms[p] = {
        platform: p,
        connected: this.isProfileConnected(p),
        supported: SUPPORTED_DRAFT_PLATFORMS.has(p),
        profileDir: this.getPlatformProfileDir(p),
      };
    }
    return {
      platforms,
      busy: this.busy,
      activeMessage: this.activeMessage || undefined,
    };
  }

  private loadPlaywright(): {
    chromium: {
      launchPersistentContext(
        userDataDir: string,
        opts: {
          channel?: string;
          chromiumSandbox?: boolean;
          headless: boolean;
          viewport: null | { width: number; height: number };
          args?: string[];
        },
      ): Promise<PlaywrightBrowserContextLike>;
    };
  } {
    const searchPaths = [
      this.studioRoot,
      path.resolve(this.studioRoot, "studio"),
      path.resolve(process.cwd()),
      path.resolve(process.cwd(), "studio"),
    ];
    for (const base of searchPaths) {
      for (const pkg of ["@playwright/test", "playwright", "playwright-core"]) {
        try {
          const resolved = require.resolve(pkg, { paths: [base] });
          const mod = require(resolved);
          if (mod?.chromium?.launchPersistentContext) return mod;
        } catch {
          // try next
        }
      }
    }
    throw new Error(
      "Playwright Chromium не найден. Выполните pnpm exec playwright install chromium.",
    );
  }

  private async ensurePersistentContext(
    platform: PublisherPlatform,
  ): Promise<PlaywrightBrowserContextLike> {
    const existing = this.activeContexts.get(platform);
    if (existing) {
      try {
        existing.pages();
        return existing;
      } catch {
        this.activeContexts.delete(platform);
      }
    }

    const pw = this.loadPlaywright();
    const profileDir = this.getPlatformProfileDir(platform);
    fs.mkdirSync(profileDir, { recursive: true });

    const hasSystemChrome =
      process.platform === "darwin" &&
      fs.existsSync("/Applications/Google Chrome.app");

    let ctx: PlaywrightBrowserContextLike;
    if (hasSystemChrome) {
      try {
        ctx = await pw.chromium.launchPersistentContext(profileDir, {
          channel: "chrome",
          chromiumSandbox: true,
          headless: false,
          viewport: null,
          args: ["--start-maximized"],
        });
      } catch {
        ctx = await pw.chromium.launchPersistentContext(profileDir, {
          chromiumSandbox: true,
          headless: false,
          viewport: null,
          args: ["--start-maximized"],
        });
      }
    } else {
      ctx = await pw.chromium.launchPersistentContext(profileDir, {
        chromiumSandbox: true,
        headless: false,
        viewport: null,
        args: ["--start-maximized"],
      });
    }
    ctx.on("close", () => {
      if (this.activeContexts.get(platform) === ctx) {
        this.activeContexts.delete(platform);
      }
    });
    this.activeContexts.set(platform, ctx);
    return ctx;
  }

  async openLogin(platform: PublisherPlatform): Promise<{ ok: true; url: string; message: string }> {
    const url = PLATFORM_LOGIN_URLS[platform];
    const ctx = await this.ensurePersistentContext(platform);
    const pages = ctx.pages();
    const page = pages[0] ?? (await ctx.newPage());
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    return {
      ok: true,
      url,
      message: `Окно ${platform.toUpperCase()} открыто. Войдите в аккаунт — сессия сохранится локально в Cutdeck.`,
    };
  }

  async createVcDraft(opts: {
    itemId: string;
    subsite?: string;
    comments?: VcCommentsPolicy;
  }): Promise<PublisherDraftResponse> {
    if (this.busy) {
      return {
        ok: false,
        message: this.activeMessage || "Другая публикация уже выполняется",
      };
    }

    const item = this.planService.getItem(opts.itemId);
    if (!item) {
      throw Object.assign(new Error("Статья не найдена"), { statusCode: 404 });
    }
    if (!item.body.trim()) {
      throw Object.assign(new Error("Текст статьи пуст"), { statusCode: 400 });
    }

    const assets = this.articleAssetService.listAssets(item.id);
    const blocks = parseMarkdownToVcBlocks(item.body, assets);
    const subsite = resolveVcSubsite(
      opts.subsite || item.publishMeta?.vcSubsite,
      item.hubs,
    );
    const commentsPolicy: VcCommentsPolicy =
      opts.comments || item.publishMeta?.vcComments || "all";

    this.busy = true;
    this.activeMessage = "Открываю редактор VC.ru...";

    try {
      const ctx = await this.ensurePersistentContext("vc");
      const pages = ctx.pages();
      const page = pages[0] ?? (await ctx.newPage());

      await page.goto("https://vc.ru/", { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(1500);

      // Check if user is signed in
      const loginBtn = page.locator('button:has-text("Войти"), a:has-text("Войти")').first();
      if (await loginBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await loginBtn.click().catch(() => {});
        return {
          ok: false,
          needsLogin: true,
          message:
            "Нужен вход в VC.ru: авторизуйтесь в открывшемся окне браузера и нажмите «Черновик в VC.ru» ещё раз.",
        };
      }

      // Open new post editor (VC.ru renders .editor-wrapper modal over vc.ru)
      this.activeMessage = "Создаю новый черновик VC.ru...";
      const writeBtn = page
        .locator('a[href="https://vc.ru/editor"] button, a[href="https://vc.ru/editor"], button:has-text("Написать")')
        .first();
      if (await writeBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
        await writeBtn.click();
      } else {
        await page.goto("https://vc.ru/?modal=editor", {
          waitUntil: "domcontentloaded",
          timeout: 30_000,
        });
      }

      const wrapper = page.locator(".editor-wrapper").first();
      await wrapper.waitFor({ state: "visible", timeout: 20_000 });
      await page.waitForTimeout(700);

      // Expand editor modal to full screen if top-right expand button is present
      try {
        const allBtns = await wrapper.locator("button").all();
        const topRight: Array<{ x: number; y: number; width: number; height: number }> = [];
        for (let i = 0; i < Math.min(allBtns.length, 15); i++) {
          if (await allBtns[i].isVisible().catch(() => false)) {
            const box = await allBtns[i].boundingBox();
            if (box && box.y < 260 && box.x > 650 && box.width >= 20 && box.width <= 48) {
              topRight.push(box);
            }
          }
        }
        topRight.sort((a, b) => a.x - b.x);
        if (topRight.length >= 2) {
          await page.mouse.click(
            topRight[0].x + topRight[0].width / 2,
            topRight[0].y + topRight[0].height / 2,
          );
          await page.waitForTimeout(350);
        }
      } catch {
        // Optional expand
      }

      // Select subsite inside .editor-wrapper (use .last() on dropdown portal so sidebar is NEVER clicked)
      if (subsite && subsite !== "Без темы") {
        this.activeMessage = `Выбираю подсайт «${subsite}»...`;
        try {
          const subsiteTrigger = wrapper.getByText("Без темы", { exact: true }).first();
          if (await subsiteTrigger.isVisible({ timeout: 3000 }).catch(() => false)) {
            await subsiteTrigger.click();
            await page.waitForTimeout(400);
            const option = page.getByText(subsite, { exact: true }).last();
            if (await option.isVisible({ timeout: 3000 }).catch(() => false)) {
              await option.click();
              await page.waitForTimeout(300);
            }
          }
        } catch {
          // Non-fatal: user can still switch subsite in open window
        }
      }

      // Fill title inside .editor-wrapper (.editor-tool-input is the actual VC.ru title field)
      this.activeMessage = "Заполняю заголовок и блоки статьи...";
      const titleInput = wrapper.locator(".editor-tool-input").first();
      await titleInput.waitFor({ state: "visible", timeout: 8000 });
      const titleBox = await titleInput.boundingBox();
      if (titleBox) {
        await page.mouse.click(
          titleBox.x + Math.min(80, titleBox.width / 2),
          titleBox.y + titleBox.height / 2,
        );
      } else {
        await titleInput.click();
      }
      await page.waitForTimeout(150);
      await page.keyboard.insertText(item.title || "");
      await page.waitForTimeout(200);
      // Press Enter from title -> VC.ru creates and focuses the first body block
      await page.keyboard.press("Enter");
      await page.waitForTimeout(350);

      let imagesUploaded = 0;

      const ensureLastBlockInViewAndFocused = async () => {
        const lastBlock = wrapper.locator(".ce-block").last();
        await lastBlock.scrollIntoViewIfNeeded().catch(() => {});
        const box = await lastBlock.boundingBox().catch(() => null);
        if (box && box.y > 700) {
          await page.mouse.wheel(0, 320);
          await page.waitForTimeout(150);
        }
        return lastBlock;
      };

      const openPlusAndPick = async (menuLabel: string): Promise<boolean> => {
        const lastBlock = await ensureLastBlockInViewAndFocused();
        await lastBlock.hover().catch(() => {});
        const plusBtn = wrapper.locator(".ce-toolbar__plus").first();
        if (!(await plusBtn.isVisible({ timeout: 2000 }).catch(() => false))) {
          await lastBlock.click({ force: true }).catch(() => {});
          await page.waitForTimeout(150);
        }
        if (!(await plusBtn.isVisible({ timeout: 2500 }).catch(() => false))) {
          return false;
        }
        await plusBtn.click();
        await page.waitForTimeout(250);
        const itemOpt = page.getByText(menuLabel, { exact: true }).last();
        if (await itemOpt.isVisible({ timeout: 2500 }).catch(() => false)) {
          await itemOpt.click();
          await page.waitForTimeout(300);
          return true;
        }
        await page.keyboard.press("Escape").catch(() => {});
        return false;
      };

      const setEditableHtmlOrText = async (
        editable: PlaywrightLocatorLike,
        text: string,
        html: string,
      ) => {
        const hasRichMarkup = /<(a|b|i)\b/i.test(html);
        if (!hasRichMarkup) {
          await page.keyboard.insertText(text);
          return;
        }
        await editable.evaluate((node, nextHtml) => {
          node.innerHTML = nextHtml;
          node.dispatchEvent(new Event("input", { bubbles: true }));
        }, html);
        await page.waitForTimeout(80);
      };

      let needNewBlock = false;

      for (let idx = 0; idx < blocks.length; idx++) {
        const blk = blocks[idx];
        this.activeMessage = `Вставляю блок ${idx + 1} из ${blocks.length}...`;

        if (needNewBlock) {
          await page.keyboard.press("Enter");
          await page.waitForTimeout(220);
        }

        if (blk.type === "image") {
          try {
            const picked = await openPlusAndPick("Фото или видео");
            if (picked) {
              const imgBlock = await ensureLastBlockInViewAndFocused();
              await page.waitForTimeout(250);
              const box = await imgBlock.boundingBox();
              if (box) {
                const [chooser] = await Promise.all([
                  page.waitForEvent("filechooser", { timeout: 10_000 }),
                  page.mouse.click(box.x + box.width / 2, box.y + box.height / 2),
                ]);
                await chooser.setFiles(blk.filePath);

                // Wait until VC.ru finishes uploading and renders <img>
                const imgEl = imgBlock.locator("img").first();
                await imgEl.waitFor({ state: "visible", timeout: 25_000 });
                await page.waitForTimeout(400);
                imagesUploaded++;

                if (blk.caption) {
                  const capEd = imgBlock
                    .locator('.editor-tool-input--text-sm, [contenteditable="true"], input, textarea')
                    .first();
                  if (await capEd.isVisible({ timeout: 4000 }).catch(() => false)) {
                    const capBox = await capEd.boundingBox();
                    if (capBox) {
                      await page.mouse.click(capBox.x + 16, capBox.y + capBox.height / 2);
                    } else {
                      await capEd.click();
                    }
                    await page.keyboard.insertText(blk.caption);
                    await page.waitForTimeout(150);
                  }
                }
              }
            }
          } catch {
            // Skip failed image upload without breaking the rest of the draft
          }
          // After an image block, create a new paragraph block for the next block
          needNewBlock = true;
          continue;
        }

        if (blk.type === "h2" || blk.type === "h3") {
          const label = blk.type === "h2" ? "Подзаголовок H2" : "Подзаголовок H3";
          await openPlusAndPick(label);
          await page.keyboard.insertText(blk.text);
          needNewBlock = true;
        } else if (blk.type === "p") {
          const lastBlock = await ensureLastBlockInViewAndFocused();
          const ed = lastBlock.locator('.editor-text-tool, [contenteditable="true"]').first();
          await setEditableHtmlOrText(ed, blk.text, blk.html);
          needNewBlock = true;
        } else if (blk.type === "quote") {
          await openPlusAndPick("Цитата");
          const lastBlock = await ensureLastBlockInViewAndFocused();
          const ed = lastBlock.locator('[contenteditable="true"]').first();
          await setEditableHtmlOrText(ed, blk.text, blk.html);
          needNewBlock = true;
        } else if (blk.type === "code") {
          await openPlusAndPick("Код");
          await page.keyboard.insertText(blk.text);
          // Click below or exit code block on next step
          const lastBlock = await ensureLastBlockInViewAndFocused();
          const box = await lastBlock.boundingBox();
          if (box) {
            await page.mouse.click(box.x + 40, box.y + box.height + 24);
            await page.waitForTimeout(150);
          }
          needNewBlock = false;
        } else if (blk.type === "ul" || blk.type === "ol") {
          const picked = await openPlusAndPick("Список");
          const listBlock = await ensureLastBlockInViewAndFocused();
          if (picked && blk.type === "ol") {
            try {
              await listBlock.hover().catch(() => {});
              const toggler = wrapper.locator(".ce-block-action__settings-toggler").first();
              if (await toggler.isVisible({ timeout: 2000 }).catch(() => false)) {
                await toggler.click();
                await page.waitForTimeout(250);
                const numOpt = page.getByText("Нумерованный", { exact: true }).last();
                if (await numOpt.isVisible({ timeout: 2000 }).catch(() => false)) {
                  await numOpt.click();
                  await page.waitForTimeout(200);
                }
              }
            } catch {
              // Keep bullet list if switch failed
            }
          }
          for (let liIdx = 0; liIdx < blk.items.length; liIdx++) {
            const li = blk.items[liIdx];
            if (liIdx > 0) {
              await page.keyboard.press("Enter");
              await page.waitForTimeout(120);
            }
            await page.keyboard.insertText(li.text);
          }
          // Double Enter exits Список block cleanly into a new empty paragraph block
          await page.keyboard.press("Enter");
          await page.waitForTimeout(120);
          await page.keyboard.press("Enter");
          await page.waitForTimeout(220);
          needNewBlock = false;
        }
      }

      // Apply commenting permissions if non-default
      if (commentsPolicy !== "all") {
        try {
          const permBtn = wrapper.locator(".editor-commenting-permissions").first();
          if (await permBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
            await permBtn.click();
            await page.waitForTimeout(200);
            const labelMap: Record<VcCommentsPolicy, string> = {
              all: "Все",
              subscribers: "Только подписчики блога",
              plus: "Только Plus-подписчики",
              none: "Никто",
            };
            const opt = page.getByText(labelMap[commentsPolicy], { exact: false }).last();
            if (await opt.isVisible({ timeout: 2000 }).catch(() => false)) {
              await opt.click();
            }
          }
        } catch {
          // non-fatal
        }
      }

      await page.waitForTimeout(1500);
      const draftUrl = page.url();

      return {
        ok: true,
        draftUrl,
        blocksCount: blocks.length,
        imagesUploaded,
        message: `Черновик собран в VC.ru (блоков: ${blocks.length}, картинок: ${imagesUploaded}). Проверьте в открывшемся окне и нажмите «Опубликовать».`,
      };
    } finally {
      this.busy = false;
      this.activeMessage = "";
    }
  }
}
