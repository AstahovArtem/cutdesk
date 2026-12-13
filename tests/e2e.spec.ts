import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

const STUDIO_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT =
  process.env.STUDIO_WORKSPACE_ROOT || path.resolve(STUDIO_DIR, "..");
const REAL_PLAN_JS = path.join(WORKSPACE_ROOT, "content-plan", "plan.js");
const REAL_CONFIG_JSON = path.join(
  WORKSPACE_ROOT,
  ".agents",
  "skills",
  "reel-editor",
  "config.json",
);
const SERVER_PORT = 3899;
const BASE_URL = `http://127.0.0.1:${SERVER_PORT}`;

async function waitForHealth(url: string, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) {
        const body = (await res.json()) as { ok?: boolean };
        if (body.ok) return;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server did not become healthy at ${url} within ${timeoutMs}ms`);
}

test.describe("Cutdeck Studio E2E (5-tab Conveyor Architecture)", () => {
  let tmpDir: string;
  let tempDownloadsDir: string;
  let serverProc: ChildProcess | null = null;
  let serverLogs = "";
  let realPlanMtimeBefore = 0;
  let realConfigMtimeBefore = 0;

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];

  test.beforeAll(async () => {
    realPlanMtimeBefore = fs.statSync(REAL_PLAN_JS).mtimeMs;
    realConfigMtimeBefore = fs.statSync(REAL_CONFIG_JSON).mtimeMs;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-qa-e2e-"));
    tempDownloadsDir = path.join(tmpDir, "downloads");
    fs.mkdirSync(tempDownloadsDir, { recursive: true });
    // Dummy video file for intake scan check
    fs.writeFileSync(
      path.join(tempDownloadsDir, "IMG_9999.mov"),
      Buffer.alloc(8192, 0x11),
    );

    const dbPath = path.join(tmpDir, "studio-e2e.db");

    serverProc = spawn("node", [path.join(STUDIO_DIR, "server/dist/index.js")], {
      cwd: STUDIO_DIR,
      env: {
        ...process.env,
        PORT: String(SERVER_PORT),
        STUDIO_SERVE_STATIC: "1",
        STUDIO_DB_PATH: dbPath,
        STUDIO_DISABLE_PLAN_EXPORT: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    serverProc.stdout?.on("data", (d: Buffer) => {
      serverLogs += d.toString("utf8");
    });
    serverProc.stderr?.on("data", (d: Buffer) => {
      serverLogs += d.toString("utf8");
    });

    await waitForHealth(BASE_URL);

    // Point downloadsDir to temp folder (avoids macOS TCC prompt on ~/Downloads) and disable auto export
    const putRes = await fetch(`${BASE_URL}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        downloadsDir: tempDownloadsDir,
        autoExportPlanJs: false,
      }),
    });
    expect(putRes.ok, `PUT /api/settings failed: ${putRes.status}`).toBe(true);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          serverProc?.kill("SIGKILL");
          resolve();
        }, 3_000);
        serverProc?.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    // Safety check: real user files untouched
    expect(fs.statSync(REAL_PLAN_JS).mtimeMs).toBe(realPlanMtimeBefore);
    expect(fs.statSync(REAL_CONFIG_JSON).mtimeMs).toBe(realConfigMtimeBefore);

    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    if (consoleErrors.length || pageErrors.length || failedRequests.length) {
      console.error("Captured browser errors:", {
        consoleErrors,
        pageErrors,
        failedRequests,
        serverLogs,
      });
    }
  });

  test.beforeEach(async ({ page }) => {
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedRequests.push(`${res.status()} ${res.url()}`);
      }
    });
  });

  test("1. Контент-план: real imported items, Kanban/Topics/Calendar views, create TG post + SQLite persistence", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await expect(page.getByTestId("plan-page")).toBeVisible();
    await expect(page.getByTestId("kanban-board")).toBeVisible();

    // Verify 5-tab conveyor sidebar order + Command Palette (Cmd+K)
    await expect(page.getByTestId("nav-inbox")).toBeVisible();
    await expect(page.getByTestId("nav-plan")).toBeVisible();
    await expect(page.getByTestId("nav-tg")).toBeVisible();
    await expect(page.getByTestId("nav-reels")).toBeVisible();
    await expect(page.getByTestId("nav-settings")).toBeVisible();
    await expect(page.getByTestId("nav-script")).toHaveCount(0);
    await expect(page.getByTestId("nav-montage")).toHaveCount(0);

    await page.getByTestId("sidebar-cmdk-btn").click();
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);

    // Smart Kanban columns adapt to Telegram vs Reels filter
    await page.getByTestId("plan-filter-type-tg").click();
    await expect(page.getByTestId("kanban-col-draft")).toBeVisible();
    await expect(page.getByTestId("kanban-col-filmed")).toHaveCount(0);
    await expect(page.getByTestId("kanban-col-edited")).toHaveCount(0);

    await page.getByTestId("plan-filter-type-reel").click();
    await expect(page.getByTestId("kanban-col-script")).toBeVisible();
    await expect(page.getByTestId("kanban-col-filmed")).toBeVisible();
    await expect(page.getByTestId("kanban-col-draft")).toHaveCount(0);
    await expect(page.getByTestId("reels-funnel-balance")).toBeVisible();

    await page.getByTestId("plan-filter-type-all").click();

    // Real imported items from workspace plan.js should be visible
    const cards = page.locator('[data-testid^="plan-card-"]');
    await expect(cards.first()).toBeVisible();
    const initialCount = await cards.count();
    expect(initialCount).toBeGreaterThanOrEqual(5);

    // Switch Kanban -> Topics -> Calendar -> Kanban
    await page.getByTestId("plan-view-topics").click();
    await expect(page.getByTestId("topics-view")).toBeVisible();
    await expect(
      page.locator('[data-testid^="topic-folder-"]').first(),
    ).toBeVisible();

    await page.getByTestId("plan-view-calendar").click();
    await expect(page.getByTestId("calendar-view")).toBeVisible();

    await page.getByTestId("plan-view-kanban").click();
    await expect(page.getByTestId("kanban-board")).toBeVisible();

    // Open "+ Новая карточка" modal and create a new TG post
    await page.getByTestId("plan-new-item-btn").click();
    await expect(page.getByTestId("item-modal")).toBeVisible();

    const postTitle = "QA E2E Пост для ТГ-студии";
    await page.getByTestId("item-title-input").fill(postTitle);
    await page.getByTestId("item-type-select").selectOption("tg");
    await page.getByTestId("item-role-select").selectOption("for_you");
    await page.getByTestId("item-status-select").selectOption("draft");
    await page
      .getByTestId("item-body-input")
      .fill("Черновик нового поста для проверки E2E.");
    await page.getByTestId("item-save-btn").click();

    await expect(page.getByTestId("item-modal")).toBeHidden();
    await expect(page.getByText(postTitle)).toBeVisible();

    // Reload page and verify SQLite persistence
    await page.reload();
    await expect(page.getByTestId("plan-page")).toBeVisible();
    await expect(page.getByText(postTitle)).toBeVisible();
  });

  test("2. Инбокс и идеи: submit thought + reload persistence", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await page.getByTestId("nav-inbox").click();
    await expect(page.getByTestId("inbox-page")).toBeVisible();

    const thoughtText =
      "QA E2E мысль: сделали локальную студию контента и проверяем сохранение в SQLite.";
    await page.getByTestId("inbox-textarea").fill(thoughtText);
    await page.getByTestId("inbox-save-btn").click();

    await expect(page.getByText(thoughtText)).toBeVisible();

    // Reload and navigate back to Inbox to verify persistence
    await page.reload();
    await page.getByTestId("nav-inbox").click();
    await expect(page.getByTestId("inbox-page")).toBeVisible();
    await expect(page.getByText(thoughtText)).toBeVisible();
  });

  test("3. ТГ-студия: open created post, live linter dirty -> clean, Telegram preview + «Для вас» fold marker", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await page.getByTestId("nav-tg").click();
    await expect(page.getByTestId("tg-studio-page")).toBeVisible();

    // Select the TG post created in test 1
    const postBtn = page
      .locator('[data-testid^="tg-item-"]')
      .filter({ hasText: "QA E2E Пост для ТГ-студии" })
      .first();
    await expect(postBtn).toBeVisible();
    await postBtn.click();

    // Enter AI-slop text and trigger linter
    const editor = page.getByTestId("tg-body-editor");
    await editor.fill(
      "Это не просто продукт — это экосистема. Скорость > качества.",
    );

    const linterPanel = page.getByTestId("tg-linter-panel");
    await page.getByTestId("tg-lint-btn").click();
    await expect(linterPanel.getByTestId("lint-finding-item").first()).toBeVisible();
    const findingsCount = await linterPanel
      .getByTestId("lint-finding-item")
      .count();
    expect(findingsCount).toBeGreaterThanOrEqual(2);
    await expect(linterPanel.getByTestId("lint-verdict-clean")).toHaveCount(0);

    // Fix text to clean Russian (>240 chars so «Для вас» fold line appears)
    const cleanLongPost =
      "Вчера собрали новый билд локальной студии за 20 минут. Все модули открываются быстро, база хранится в SQLite, а контент-план синхронизируется с файлом на диске. На этой неделе проверим монтаж одного короткого ролика и посмотрим, сколько времени реально экономится на рутине перед публикацией поста в канал.";
    await editor.fill(cleanLongPost);
    await page.getByTestId("tg-lint-btn").click();
    await expect(linterPanel.getByTestId("lint-verdict-clean")).toBeVisible();

    // Preview starts collapsed by default to keep editor + linter visible; toggle open & verify «Для вас» fold marker
    await expect(page.getByTestId("tg-preview-card")).toHaveCount(0);
    await page.getByTestId("tg-preview-toggle").click();
    await expect(page.getByTestId("tg-preview-card")).toBeVisible();
    await expect(
      page
        .getByTestId("tg-preview-card")
        .getByText(/Граница первого экрана в ленте «Для вас»/),
    ).toBeVisible();
    await page.getByTestId("tg-preview-toggle").click();
    await expect(page.getByTestId("tg-preview-card")).toHaveCount(0);

    // Typefully-style Next Free Slot (10:00) & Funnel-aware Repurpose dropdown
    await page.getByTestId("tg-next-slot-btn").click();
    await expect(page.getByTestId("tg-date-input")).toHaveValue(/^\d{4}-\d{2}-\d{2} 10:00$/);
    await page.getByTestId("tg-repurpose-reel-btn").click();
    await expect(page.getByTestId("tg-repurpose-reach")).toBeVisible();
    await expect(page.getByTestId("tg-repurpose-trust")).toBeVisible();
    await expect(page.getByTestId("tg-repurpose-convert")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByTestId("tg-save-btn").click();
    await expect(page.getByText("Сохранено")).toBeVisible();

    // Right-click context menu on post item + safe 2-click deletion of our QA post
    await postBtn.click({ button: "right" });
    await expect(page.getByTestId("tg-context-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("tg-context-menu")).toHaveCount(0);

    const delBtn = page.getByTestId("tg-delete-btn");
    await delBtn.click();
    await expect(delBtn).toContainText("Удалить?");
    await delBtn.click();
    await expect(page.getByText("Удалено")).toBeVisible();
    await expect(
      page
        .locator('[data-testid^="tg-item-"]')
        .filter({ hasText: "QA E2E Пост для ТГ-студии" }),
    ).toHaveCount(0);
  });

  test("4. Reels (1. Сценарий): funnel 60/30/10, 48-word script -> ~20s pacing, 2x2 production grid, delete reel + jump to Montage", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await page.getByTestId("nav-reels").click();
    await expect(page.getByTestId("reel-stage-script")).toBeVisible();
    await expect(page.getByTestId("reel-stage-montage")).toBeVisible();
    await expect(page.getByTestId("script-page")).toBeVisible();
    await expect(page.getByTestId("reel-repurpose-tg-btn")).toBeVisible();
    await expect(page.getByTestId("reels-left-funnel")).toBeVisible();

    // Select first Reel item
    const firstReel = page.locator('[data-testid^="script-item-"]').first();
    await expect(firstReel).toBeVisible();
    await firstReel.click();

    // Select funnel goal, skit format & series
    await page.getByTestId("reel-goal-select").selectOption("trust");
    await page.getByTestId("script-format-select").selectOption("skit");
    await page.getByTestId("reel-series-input").fill("Стартап по вечерам");

    // Exact 48 words -> Math.round(48 / 2.4) === 20 seconds
    const script48Words = Array.from({ length: 48 }, (_, i) => `слово${i + 1}`).join(
      " ",
    );
    await page.getByTestId("script-body-editor").fill(script48Words);

    const pacingBar = page.getByTestId("script-pacing-bar");
    await expect(pacingBar).toContainText("2,4 слова/сек");
    await expect(page.getByTestId("script-word-count")).toContainText("48");
    await expect(page.getByTestId("script-est-seconds")).toContainText("~20 сек");
    await expect(pacingBar).toContainText("Отличный темп");

    // Update 2x2 Pro Production Grid: Плашка-хук, Кадр и визуал, Шпаргалка, Подпись и CTA
    await page
      .getByTestId("script-hook-input")
      .fill("ЛОКАЛЬНАЯ СТУДИЯ\nЗА ОДИН ВЕЧЕР");
    await expect(page.getByTestId("script-hook-preview")).toContainText(
      "ЛОКАЛЬНАЯ СТУДИЯ",
    );
    await page
      .getByTestId("reel-shot-notes-input")
      .fill("0-3с: экран Cutdeck\n10-20с: монтаж по тексту");
    await page
      .getByTestId("script-cheatsheet-input")
      .fill("1. Проблема\n2. Решение\n3. Цифры");
    await page
      .getByTestId("reel-caption-input")
      .fill("Все серии в профиле");

    await page.getByTestId("script-save-btn").click();
    await expect(page.getByText("Сохранено")).toBeVisible();

    // Create a temp reel and verify safe 2-click deletion works in Reels too
    await page.getByTestId("script-new-reel-btn").click();
    await expect(page.getByTestId("script-title-input")).toHaveValue("Новый рилс");
    const delReelBtn = page.getByTestId("reel-delete-btn");
    await delReelBtn.click();
    await expect(delReelBtn).toContainText("Удалить?");
    await delReelBtn.click();
    await expect(page.getByText("Удалено")).toBeVisible();

    // Smooth Stage 1 -> Stage 2 handoff
    await page.getByTestId("script-to-montage-btn").click();
    await expect(page.getByTestId("montage-page")).toBeVisible();
  });

  test("5. Reels (2. Монтаж): real reel 2026-11-26-csharp player, sheet image, Descript click-to-strikethrough, clean config, Cmd+V UI, intake scan IMG_9999.mov", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await page.getByTestId("nav-reels").click();
    await page.getByTestId("reel-stage-montage").click();
    await expect(page.getByTestId("montage-page")).toBeVisible();

    // Show all projects (including published archive) so we can inspect real reel 2026-11-26-csharp
    await page.getByTestId("montage-filter-all").click();
    const csharpBtn = page.getByTestId("reel-project-item-2026-11-26-csharp");
    await expect(csharpBtn).toBeVisible();
    await csharpBtn.click();

    // Check <video> renders with valid /api/reels/2026-11-26-csharp/media/output src
    const videoEl = page.getByTestId("reel-output-video");
    await expect(videoEl).toBeVisible();
    await expect(videoEl).toHaveAttribute(
      "src",
      /^\/api\/reels\/2026-11-26-csharp\/media\/output/,
    );

    // Click "Контакт-лист (6 кадров)" and verify <img> loads with naturalWidth > 0
    await page.getByTestId("media-tab-sheet").click();
    const sheetImg = page.getByTestId("reel-sheet-image");
    await expect(sheetImg).toBeVisible();
    await expect
      .poll(async () =>
        sheetImg.evaluate((el: HTMLImageElement) => el.naturalWidth),
      )
      .toBeGreaterThan(0);

    // Verify Cmd+V revision textarea is reachable & supports screenshot paste preview (client-side only, no write)
    const revInput = page.getByTestId("revision-feedback-input");
    await expect(revInput).toBeVisible();
    await revInput.evaluate((el) => {
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        ),
        (c) => c.charCodeAt(0),
      );
      const file = new File([bytes], "paste.png", { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const evt = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      el.dispatchEvent(evt);
    });
    await expect(page.getByTestId("revision-screenshot-preview")).toBeVisible();
    await page.getByTestId("revision-screenshot-remove").click();
    await expect(page.getByTestId("revision-screenshot-preview")).toHaveCount(0);

    // Inspect "Транскрипт и вырезки" + Descript-style click-to-strikethrough toggle
    await page.getByTestId("right-tab-transcript").click();
    await expect(page.getByText("Вырезанные фразы")).toBeVisible();
    const firstSeg = page.getByTestId("transcript-segment-0");
    await expect(firstSeg).toBeVisible();
    await firstSeg.click();
    await expect(firstSeg).toContainText("Вырезано · вернуть");
    await firstSeg.click();
    await expect(firstSeg).not.toContainText("Вырезано · вернуть");

    // Inspect "Параметры монтажа" (clean labels without technical reel.json / cut / face_y jargon)
    await page.getByTestId("right-tab-config").click();
    await expect(page.getByText("Темп нарезки")).toBeVisible();

    // Click "Файлы загружены" and verify IMG_9999.mov candidate appears
    await page.getByTestId("intake-scan-btn").click();
    const candidatesList = page.getByTestId("intake-candidates-list");
    await expect(candidatesList).toBeVisible();
    await expect(candidatesList).toContainText("IMG_9999.mov");

    // Verify MontagePage is scrollable inside the viewport (not clipped by parent overflow-hidden)
    const montageScrollCheck = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="montage-page"]') as HTMLElement | null;
      if (!el) return { found: false, scrollableAncestor: false, overflowsViewport: true, elHeight: 0, viewportHeight: 0 };
      let node: HTMLElement | null = el;
      let scrollableAncestor = false;
      while (node) {
        const style = window.getComputedStyle(node);
        if (
          (style.overflowY === "auto" || style.overflowY === "scroll") &&
          node.scrollHeight > node.clientHeight
        ) {
          scrollableAncestor = true;
          break;
        }
        node = node.parentElement;
      }
      const rect = el.getBoundingClientRect();
      const overflowsViewport = rect.bottom > window.innerHeight + 2;
      return {
        found: true,
        scrollableAncestor,
        overflowsViewport,
        elHeight: rect.height,
        viewportHeight: window.innerHeight,
      };
    });
    expect(
      montageScrollCheck.overflowsViewport && !montageScrollCheck.scrollableAncestor,
      `LAYOUT BUG: MontagePage (${montageScrollCheck.elHeight}px) overflows viewport (${montageScrollCheck.viewportHeight}px) with NO scrollable ancestor (clipped by parent overflow-hidden)!`,
    ).toBe(false);
  });

  test("6. Настройки: AI provider card, configurable path inputs, global fixes table, workspace docs tabs + scrollability", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await page.getByTestId("nav-settings").click();
    await expect(page.getByTestId("settings-page")).toBeVisible();

    // AI provider card
    const aiSection = page.getByTestId("settings-ai-section");
    await expect(aiSection).toBeVisible();
    await expect(aiSection).toContainText("Antigravity CLI");

    // Configurable path inputs
    await expect(page.getByTestId("setting-workspaceRoot")).toHaveValue(
      WORKSPACE_ROOT,
    );
    await expect(page.getByTestId("setting-downloadsDir")).toHaveValue(
      tempDownloadsDir,
    );
    await expect(page.getByTestId("setting-reelsDir")).toBeVisible();
    await expect(page.getByTestId("setting-planJsPath")).toBeVisible();
    await expect(page.getByTestId("setting-reelScriptPath")).toBeVisible();
    await expect(page.getByTestId("setting-lintScriptPath")).toBeVisible();

    // Global fixes table
    const fixesSection = page.getByTestId("settings-fixes-section");
    await expect(fixesSection).toBeVisible();
    await expect(page.getByTestId("global-fix-from-input")).toBeVisible();
    await expect(page.getByTestId("global-fix-to-input")).toBeVisible();

    // Editable Pipelines section
    await expect(page.getByTestId("settings-pipeline-section")).toBeVisible();

    // Workspace docs tabs (editable GEMINI.md & tg-style.md)
    const docsSection = page.getByTestId("settings-docs-section");
    await expect(docsSection).toBeVisible();
    await page.getByTestId("doc-tab-geminiMd").click();
    await expect(docsSection.locator("textarea")).not.toHaveValue("");
    await page.getByTestId("doc-tab-tgStyle").click();
    await expect(docsSection.locator("textarea")).not.toHaveValue("");

    // Verify SettingsPage is scrollable inside the viewport (not clipped by parent overflow-hidden)
    const settingsScrollCheck = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="settings-page"]') as HTMLElement | null;
      if (!el) return { found: false, scrollableAncestor: false, overflowsViewport: true, elHeight: 0, viewportHeight: 0 };
      let node: HTMLElement | null = el;
      let scrollableAncestor = false;
      while (node) {
        const style = window.getComputedStyle(node);
        if (
          (style.overflowY === "auto" || style.overflowY === "scroll") &&
          node.scrollHeight > node.clientHeight
        ) {
          scrollableAncestor = true;
          break;
        }
        node = node.parentElement;
      }
      const rect = el.getBoundingClientRect();
      const overflowsViewport = rect.bottom > window.innerHeight + 2;
      return {
        found: true,
        scrollableAncestor,
        overflowsViewport,
        elHeight: rect.height,
        viewportHeight: window.innerHeight,
      };
    });
    expect(
      settingsScrollCheck.overflowsViewport && !settingsScrollCheck.scrollableAncestor,
      `LAYOUT BUG: SettingsPage (${settingsScrollCheck.elHeight}px) overflows viewport (${settingsScrollCheck.viewportHeight}px) with NO scrollable ancestor (clipped by parent overflow-hidden)!`,
    ).toBe(false);
  });

  test("6b. Статьи (Habr & VC.ru): tab, create/edit article, upload screenshot, preview with image", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await expect(page.getByTestId("nav-articles")).toBeVisible();
    await page.getByTestId("nav-articles").click();
    await expect(page.getByTestId("articles-page")).toBeVisible();

    // Real imported articles from plan.js should appear
    await expect(
      page.locator('[data-testid^="article-list-item-"]').first(),
    ).toBeVisible();

    // Create a new article and upload a PNG screenshot
    await page.getByTestId("article-new-btn").click();
    await expect(page.getByTestId("article-title-input")).toBeVisible();
    await page.getByTestId("article-platform-habr").click();
    await page.getByTestId("article-title-input").fill("QA E2E Статья на Хабр");
    await page
      .getByTestId("article-notes-input")
      .fill("Тезисы: архитектура прокси-слоя и лимиты.");

    const pngPath = path.join(tmpDir, "e2e-screen.png");
    fs.writeFileSync(
      pngPath,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    await page.getByTestId("article-file-input").setInputFiles(pngPath);
    await expect(page.getByTestId("article-assets-strip")).toBeVisible();

    await page
      .getByTestId("article-body-editor")
      .fill("Лид статьи.\n\n<cut />\n\n## Разбор\n\n![Скрин](asset:01-e2e-screen.png)");
    await page.getByTestId("article-save-btn").click();

    // Switch to preview and verify rendered image and <cut /> marker
    await page.getByTestId("article-mode-preview").click();
    await expect(page.getByTestId("article-preview")).toBeVisible();
    await expect(page.getByTestId("article-preview").locator("img")).toBeVisible();

    // Switch to Publish tab and verify Habr publication settings form + save persistence
    await page.getByTestId("article-mode-publish").click();
    await expect(page.getByTestId("article-publish-panel")).toBeVisible();
    await page.getByTestId("publish-audience-input").fill("AI и ML");
    await page.getByTestId("publish-keywords-input").fill("ии, агенты, llm");
    await page.getByTestId("publish-format-case").click();
    await page.getByTestId("publish-difficulty-medium").click();
    await page.getByTestId("publish-readmore-input").fill("Читать кейс");
    await page.getByTestId("article-save-btn").click();

    // Verify Habr 4-step status stepper (Идея -> Черновик -> На модерации -> Опубликовано) & Illustration button
    await expect(page.getByTestId("article-status-step-moderation")).toBeVisible();
    await page.getByTestId("article-status-step-moderation").click();
    await expect(page.getByTestId("article-gen-illustrations-btn")).toBeVisible();

    // Verify global Cmd+V paste of a screenshot inside the article editor auto-inserts & saves
    await page.getByTestId("article-mode-edit").click();
    const editor = page.getByTestId("article-body-editor");
    await editor.focus();
    await page.evaluate(() => {
      const b64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const file = new File([arr], "pasted-shot.png", { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const ev = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      window.dispatchEvent(ev);
    });
    await expect(editor).toHaveValue(/pasted-shot\.png/);
  });

  test("6b. Cutdeck 2.0: Project Switcher, dynamic channels, Strategy page, Goals & Content Chains", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await expect(page.getByTestId("project-switcher-btn")).toBeVisible();
    await expect(page.getByTestId("nav-strategy")).toBeVisible();

    // Open Project Switcher -> Create new project "Morphogen" without Reels
    await page.getByTestId("project-switcher-btn").click();
    await expect(page.getByTestId("project-switcher-menu")).toBeVisible();
    await page.getByTestId("project-create-btn").click();
    await expect(page.getByTestId("project-modal")).toBeVisible();

    await page.getByTestId("project-name-input").fill("Morphogen");
    // Disable Reels channel for Morphogen
    await page.getByTestId("project-channel-toggle-reel").click();
    await page.getByTestId("project-save-btn").click();

    // Switched automatically to Morphogen Strategy page, and Reels tab is hidden in sidebar!
    await expect(page.getByTestId("strategy-page")).toBeVisible();
    await expect(page.getByTestId("nav-tg")).toBeVisible();
    await expect(page.getByTestId("nav-articles")).toBeVisible();
    await expect(page.getByTestId("nav-reels")).toHaveCount(0);

    // Add a Goal
    await page.getByTestId("strategy-add-goal-btn").click();
    await page.getByTestId("goal-title-input").fill("10 демо с Хабра и ТГ");
    await page.getByTestId("goal-submit-btn").click();
    await expect(page.getByText("10 демо с Хабра и ТГ")).toBeVisible();

    // Switch to Chains tab & create a Campaign
    await page.getByTestId("strategy-tab-chains").click();
    await page.getByTestId("strategy-new-campaign-btn").click();
    await page.getByTestId("campaign-title-input").fill("Запуск Morphogen v2");
    await page.getByTestId("campaign-submit-btn").click();
    await expect(page.getByText("Запуск Morphogen v2")).toBeVisible();

    // Go to Plan -> verify clean 4-column unified Kanban + Chains view
    await page.getByTestId("nav-plan").click();
    await expect(page.getByTestId("kanban-col-idea")).toBeVisible();
    await expect(page.getByTestId("kanban-col-in_progress")).toBeVisible();
    await expect(page.getByTestId("kanban-col-ready")).toBeVisible();
    await expect(page.getByTestId("kanban-col-scheduled")).toBeVisible();

    await page.getByTestId("plan-view-chains").click();
    await expect(page.getByTestId("chains-view")).toBeVisible();
    await expect(
      page.getByTestId("chains-view").getByText("Запуск Morphogen v2"),
    ).toBeVisible();

    // Switch back to default project -> Reels tab reappears and original cards are isolated & intact
    await page.getByTestId("project-switcher-btn").click();
    await page.getByTestId("project-option-default").click();
    await expect(page.getByTestId("nav-reels")).toBeVisible();
  });

  test("6c. Spontaneous Quick Reel (Без плана): hidden in Plan, visible in Reels, Overlays & Review tabs, Promote to Plan", async ({
    page,
  }) => {
    // Create a spontaneous reel (inPlan: false) via API so we don't mutate real workspace files
    const createRes = await page.request.post(`${BASE_URL}/api/plan/items`, {
      data: {
        title: "Спонтанный тест без плана",
        type: "reel",
        topicId: "ai-dev",
        status: "filmed",
        inPlan: false,
      },
    });
    expect(createRes.ok()).toBe(true);
    const created = (await createRes.json()) as { id: string };

    // 1. Verify it is NOT shown in Plan
    await page.goto(BASE_URL);
    await expect(page.getByTestId("plan-page")).toBeVisible();
    await expect(page.getByText("Спонтанный тест без плана")).toHaveCount(0);

    // 2. Open Reels -> visible in left rail with "Без плана" badge + quick Video button
    await page.getByTestId("nav-reels").click();
    await expect(page.getByTestId("quick-reel-upload-btn")).toBeVisible();
    const spontCard = page.getByTestId(`script-item-${created.id}`);
    await expect(spontCard).toBeVisible();
    await expect(page.getByTestId(`reel-spontaneous-badge-${created.id}`)).toBeVisible();

    // 3. Clicking spontaneous reel opens Montage stage directly & shows "В план" button
    await spontCard.click();
    await expect(page.getByTestId("montage-page")).toBeVisible();
    await expect(page.getByTestId("reel-promote-to-plan-btn")).toBeVisible();

    // 4. Verify new AI Review & Screenshot Overlays tabs are accessible
    await expect(page.getByTestId("right-tab-review")).toBeVisible();
    await expect(page.getByTestId("right-tab-overlays")).toBeVisible();
    await page.getByTestId("right-tab-review").click();
    await expect(page.getByTestId("reel-review-panel")).toBeVisible();
    await page.getByTestId("right-tab-overlays").click();
    await expect(page.getByTestId("reel-overlays-panel")).toBeVisible();

    // 5. Promote to Plan in 1 click -> badge disappears & card now appears in Plan
    await page.getByTestId("reel-promote-to-plan-btn").click();
    await expect(page.getByTestId("reel-promote-to-plan-btn")).toHaveCount(0);
    await page.getByTestId("nav-plan").click();
    await expect(page.getByText("Спонтанный тест без плана")).toBeVisible();
  });

  test("6d. Threads Studio: create post, char counter, Meta compliance lint & Reply-First commenter", async ({
    page,
  }) => {
    await page.goto(BASE_URL);
    await expect(page.getByTestId("nav-threads")).toBeVisible();
    await page.getByTestId("nav-threads").click();
    await expect(page.getByTestId("threads-studio-page")).toBeVisible();

    // Create a new Threads post
    await page.getByTestId("threads-new-btn").click();
    await expect(page.getByTestId("threads-title-input")).toBeVisible();
    await expect(page.getByTestId("threads-voice-btn")).toBeVisible();

    await page.getByTestId("threads-title-input").fill("Тест комплаенса Threads");
    await page.getByTestId("threads-tag-input").fill("ИИ в разработке");
    await page
      .getByTestId("threads-body-textarea")
      .fill("Напиши ДА в комменты! #один #два");
    await expect(page.getByTestId("threads-char-counter")).toContainText("/ 500");

    // Save and run Threads compliance check
    await page.getByTestId("threads-save-btn").click();
    await page.getByTestId("threads-lint-btn").click();
    await expect(page.getByTestId("threads-lint-result")).toBeVisible();
    await expect(page.getByTestId("threads-lint-result")).toContainText("Engagement Bait");

    // Open Reply-First commenter modal
    await page.getByTestId("threads-commenter-btn").click();
    await expect(page.getByTestId("threads-commenter-modal")).toBeVisible();
    await expect(page.getByTestId("threads-foreign-post-input")).toBeVisible();
  });

  test("7. Zero console errors, page errors, and unexpected HTTP 4xx/5xx across entire session", async () => {
    expect(consoleErrors, `Console errors: ${consoleErrors.join(" | ")}`).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join(" | ")}`).toEqual([]);
    expect(
      failedRequests,
      `Failed requests: ${failedRequests.join(" | ")}`,
    ).toEqual([]);
  });
});
