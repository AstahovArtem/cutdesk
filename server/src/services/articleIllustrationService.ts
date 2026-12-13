import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { ArticleAsset, ArticlePlatform } from "@studio/shared";
import type { AgentRegistry } from "./agent/provider.js";
import type { ArticleAssetService } from "./articleAssetService.js";
import type { PlanService } from "./planService.js";

const require = createRequire(import.meta.url);

export interface PlannedIllustration {
  slug: string;
  title: string;
  caption: string;
  brief: string;
  insertAfterHeading: string;
  isCover: boolean;
}

export interface ReviewVerdict {
  approved: boolean;
  score: number;
  issues: string[];
  fixInstructions: string;
}

export interface GeneratedIllustrationResult {
  asset: ArticleAsset;
  plan: PlannedIllustration;
  roundsUsed: number;
  approved: boolean;
  lastReview: ReviewVerdict | null;
}

export interface IllustrationPipelineProgress {
  stage: string;
  progress: number;
}

export interface IllustrationPipelineResult {
  generated: GeneratedIllustrationResult[];
  updatedBody: string;
  coverFileName: string | null;
}

const EDITORIAL_DESIGN_SYSTEM = `
Дизайн-система редакционных схем (СТРОГО соблюдать):
- Размеры: фиксированная ширина холста 1400px (body { width: 1400px; margin: 0; padding: 36px 44px 32px; box-sizing: border-box; overflow: hidden; }), высота подстраивается под контент (обычно 760–940px).
- Фон: чистый светлый #F8FAFC с тонкой точечной сеткой: background-image: radial-gradient(#CBD5E1 1px, transparent 1px); background-size: 20px 20px;
- Типографика: font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", sans-serif; моноширинный код: "SF Mono", "JetBrains Mono", ui-monospace, monospace.
- Шапка схемы: сверху маленький цветной тег-пилюля КАПСОМ (например «АРХИТЕКТУРА · СХЕМА»), крупный заголовок 28–32px (#0F172A, font-weight: 800), короткий подзаголовок 15px (#475569).
- Контент: 2-колоночная сетка или горизонтальный поток шагов 3–5 карточек на белых карточках (#FFFFFF, border: 1px solid #E2E8F0, border-radius: 16px, box-shadow: 0 4px 16px rgba(15,23,42,0.04)). Для блоков кода/терминала/файлов используй тёмное окно macOS (#0F172A с 3 точками сверху).
- Цветовые акценты (сдержанные): изумрудный (#059669 / #ECFDF5), синий (#2563EB / #EFF6FF), фиолетовый (#7C3AED / #F5F3FF), янтарный (#D97706 / #FFFBEB), красный только для рисков/запретов (#DC2626 / #FEF2F2).
- Стрелки и связи рисуй чистым встроенным SVG с аккуратными маркерами.
- Футер схемы: тонкая нижняя строка (margin-top: 20px; display: flex; justify-content: space-between; font-size: 13px; color: #64748B): слева 1 короткий вывод, справа нейтральное название темы. СТРОГО ЗАПРЕЩЕНО вставлять @каналы (например @astahov_startups), ссылки t.me, домены сайтов, коммерческие бренды и прайсы — на Habr (п. 1 Правил) и VC.ru вотермарки каналов на схемах ведут к отказу в Песочнице или коммерческому статусу.
- НЕ размещай на схемах (в шапке, карточках и футере) вотермарки @username, логотипы коммерческих продуктов, тарифы/цены своего сервиса («пилот от 15 000 ₽») и рекламные призывы — только нейтральные концепции, архитектуры, процессы и обезличенные расчёты.
- Для мобильной читаемости на Habr держи шрифт основного текста в карточках не мельче 14px, заголовки блоков 17–20px, без мельчайших подписей < 12px.
- Для обложки (КДПВ) держи компактную высоту ~680–720px при ширине 1400px (пропорция ~2:1, идеальна для ленты Habr и VC.ru).
- НИКАКИХ внешних CDN, Google Fonts, внешних <img> или скриптов — только чистый inline HTML + CSS + SVG, чтобы всё рендерилось мгновенно оффлайн.
- НИКАКИХ длинных тире «—» (используй дефис «-»), никаких наездов текста, ничего не должно вылезать за 1400px ширины.
`.trim();

function extractJsonBlock(raw: string): string | null {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) return fence[1].trim();
  const firstArr = trimmed.indexOf("[");
  const lastArr = trimmed.lastIndexOf("]");
  const firstObj = trimmed.indexOf("{");
  const lastObj = trimmed.lastIndexOf("}");
  if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj) && lastArr > firstArr) {
    return trimmed.slice(firstArr, lastArr + 1);
  }
  if (firstObj !== -1 && lastObj > firstObj) {
    return trimmed.slice(firstObj, lastObj + 1);
  }
  return null;
}

function extractHtmlDocument(raw: string): string {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:html)?\s*([\s\S]*?)```/i);
  const candidate = fence && fence[1] ? fence[1].trim() : trimmed;
  const docIdx = candidate.search(/<!doctype\s+html|<html/i);
  if (docIdx !== -1) {
    return candidate.slice(docIdx).trim();
  }
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8" /></head><body>${candidate}</body></html>`;
}

function sanitizeSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || fallback;
}

function parsePlanResponse(raw: string, maxImages: number): PlannedIllustration[] {
  const jsonStr = extractJsonBlock(raw);
  if (!jsonStr) return [];
  try {
    const parsed = JSON.parse(jsonStr);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.illustrations)
        ? parsed.illustrations
        : [];
    const out: PlannedIllustration[] = [];
    for (let i = 0; i < list.length && out.length < maxImages; i++) {
      const rec = list[i];
      if (!rec || typeof rec !== "object") continue;
      const obj = rec as Record<string, unknown>;
      const title = typeof obj.title === "string" ? obj.title.trim() : "";
      const brief = typeof obj.brief === "string" ? obj.brief.trim() : "";
      if (!title || !brief) continue;
      out.push({
        slug: sanitizeSlug(
          typeof obj.slug === "string" ? obj.slug : `diagram-${i + 1}`,
          `diagram-${i + 1}`,
        ),
        title,
        caption:
          typeof obj.caption === "string" && obj.caption.trim()
            ? obj.caption.trim()
            : title,
        brief,
        insertAfterHeading:
          typeof obj.insertAfterHeading === "string"
            ? obj.insertAfterHeading.trim()
            : "",
        isCover: Boolean(obj.isCover) || i === 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseReviewResponse(raw: string): ReviewVerdict {
  const jsonStr = extractJsonBlock(raw);
  if (!jsonStr) {
    return {
      approved: true,
      score: 8,
      issues: [],
      fixInstructions: "",
    };
  }
  try {
    const obj = JSON.parse(jsonStr) as Record<string, unknown>;
    const issues = Array.isArray(obj.issues)
      ? obj.issues.map((x) => String(x).trim()).filter(Boolean)
      : [];
    const score =
      typeof obj.score === "number" && Number.isFinite(obj.score)
        ? obj.score
        : obj.approved
          ? 8
          : 5;
    const approved =
      typeof obj.approved === "boolean"
        ? obj.approved
        : issues.length === 0 && score >= 8;
    const fixInstructions =
      typeof obj.fixInstructions === "string"
        ? obj.fixInstructions.trim()
        : issues.join("; ");
    return { approved, score, issues, fixInstructions };
  } catch {
    return { approved: true, score: 8, issues: [], fixInstructions: "" };
  }
}

function insertIllustrationsIntoMarkdown(
  body: string,
  generated: GeneratedIllustrationResult[],
): string {
  if (generated.length === 0) return body;

  let next = body;

  // Replace existing [скриншот: ...] placeholders sequentially if present
  const remaining: GeneratedIllustrationResult[] = [];
  for (const item of generated) {
    const imgMd = `![${item.asset.caption || item.plan.title}](asset:${item.asset.fileName})`;
    if (next.includes(`asset:${item.asset.fileName}`)) {
      continue;
    }
    const placeholderRe = /\[скриншот:[^\]]+\]/i;
    if (placeholderRe.test(next)) {
      next = next.replace(placeholderRe, imgMd);
    } else {
      remaining.push(item);
    }
  }

  // Insert remaining illustrations after matching H2/H3 heading or after <cut /> / first paragraph
  for (const item of remaining) {
    const imgMd = `\n\n![${item.asset.caption || item.plan.title}](asset:${item.asset.fileName})\n`;
    const targetHeading = item.plan.insertAfterHeading
      .replace(/^#+\s*/, "")
      .trim()
      .toLowerCase();

    let inserted = false;

    if (targetHeading && targetHeading !== "lead") {
      const lines = next.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const lineClean = lines[i].replace(/^#+\s*/, "").trim().toLowerCase();
        if (
          lines[i].trim().startsWith("##") &&
          (lineClean.includes(targetHeading) || targetHeading.includes(lineClean))
        ) {
          // Insert after the first non-empty paragraph following this heading
          let insertIdx = i + 1;
          let seenContent = false;
          while (insertIdx < lines.length) {
            const cur = lines[insertIdx].trim();
            if (cur.startsWith("##")) break;
            if (cur.length > 0) {
              seenContent = true;
            } else if (seenContent) {
              break;
            }
            insertIdx++;
          }
          lines.splice(insertIdx, 0, "", `![${item.asset.caption || item.plan.title}](asset:${item.asset.fileName})`);
          next = lines.join("\n");
          inserted = true;
          break;
        }
      }
    }

    if (!inserted) {
      const cutMatch = next.match(/<cut\s*\/?>/i);
      if (cutMatch && cutMatch.index !== undefined && item.plan.isCover) {
        const pos = cutMatch.index + cutMatch[0].length;
        next = next.slice(0, pos) + imgMd + next.slice(pos);
      } else {
        // Insert after the first paragraph
        const paraBreak = next.indexOf("\n\n");
        if (paraBreak !== -1) {
          next = next.slice(0, paraBreak) + imgMd + next.slice(paraBreak + 2);
        } else {
          next = `${next}${imgMd}`;
        }
      }
    }
  }

  return next.replace(/\n{3,}/g, "\n\n").trim();
}

export class ArticleIllustrationService {
  private readonly studioRoot: string;

  constructor(
    private readonly agentRegistry: AgentRegistry,
    private readonly articleAssetService: ArticleAssetService,
    private readonly planService: PlanService,
    studioRoot?: string,
  ) {
    this.studioRoot = studioRoot || path.resolve(process.cwd());
  }

  private loadPlaywright(): {
    chromium: {
      launch(opts: { headless: boolean }): Promise<{
        newContext(opts: {
          viewport: { width: number; height: number };
          deviceScaleFactor: number;
        }): Promise<{
          newPage(): Promise<{
            setContent(html: string, opts: { waitUntil: string }): Promise<void>;
            evaluate<T>(fn: () => T): Promise<T>;
            screenshot(opts: { path: string; fullPage: boolean; type: "png" }): Promise<Buffer>;
          }>;
          close(): Promise<void>;
        }>;
        close(): Promise<void>;
      }>;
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
          if (mod?.chromium?.launch) return mod;
        } catch {
          // try next
        }
      }
    }
    throw new Error(
      "Playwright Chromium не найден для рендера иллюстраций. Выполните pnpm install в папке studio.",
    );
  }

  async renderHtmlToPng(
    html: string,
    outPngPath: string,
  ): Promise<{ width: number; height: number; horizontalOverflowPx: number }> {
    const pw = this.loadPlaywright();
    fs.mkdirSync(path.dirname(outPngPath), { recursive: true });

    const browser = await pw.chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({
        viewport: { width: 1400, height: 860 },
        deviceScaleFactor: 2,
      });
      try {
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: "load" });
        const metrics = await page.evaluate(() => {
          const doc = document.documentElement;
          const body = document.body;
          const scrollW = Math.max(doc.scrollWidth, body ? body.scrollWidth : 0);
          const scrollH = Math.max(doc.scrollHeight, body ? body.scrollHeight : 0);
          return {
            width: doc.clientWidth,
            height: scrollH,
            horizontalOverflowPx: Math.max(0, scrollW - doc.clientWidth),
          };
        });
        await page.screenshot({
          path: outPngPath,
          fullPage: true,
          type: "png",
        });
        return metrics;
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
    }
  }

  async runPipeline(opts: {
    itemId: string;
    maxRounds?: number;
    maxImages?: number;
    onProgress?: (p: IllustrationPipelineProgress) => void;
    signal?: AbortSignal;
  }): Promise<IllustrationPipelineResult> {
    const maxRounds = Math.max(1, Math.min(3, opts.maxRounds ?? 3));
    const maxImages = Math.max(1, Math.min(4, opts.maxImages ?? 3));

    const item = this.planService.getItem(opts.itemId);
    if (!item) {
      throw new Error("Карточка статьи не найдена");
    }
    if (!item.body.trim()) {
      throw new Error("Сначала напишите или соберите текст статьи");
    }

    const platform: ArticlePlatform = item.platform ?? "habr";
    const existingAssets = this.articleAssetService.listAssets(opts.itemId);

    const checkAborted = () => {
      if (opts.signal?.aborted) {
        throw new Error("Генерация иллюстраций остановлена");
      }
    };

    // --- AGENT 1: Art Director / Planner ---
    opts.onProgress?.({
      stage: "Агент-планировщик · Подбираю нужные схемы для статьи...",
      progress: 8,
    });

    const planPrompt = [
      "ВАЖНО: НЕ вызывай инструменты, НЕ читай файлы и НЕ запускай команды. Верни ТОЛЬКО валидный JSON-массив.",
      `Ты - арт-директор технических и бизнес-статей для ${platform === "habr" ? "Habr" : "VC.ru"}.`,
      `Проанализируй статью ниже и спланируй от 1 до ${maxImages} сильных инфографик/схем/таблиц (HTML/CSS/SVG), которые реально усилят статью и сделают её понятной с первого взгляда.`,
      "Правила:",
      "- Если в статье есть пометки `[скриншот: ...]` - обязательно закрой их подходящими схемами.",
      "- Первая иллюстрация (`isCover: true`) должна быть самой сильной обзорной схемой для обложки (КДПВ, пропорция ~2:1).",
      "- НЕ планируй рекламные/брендированные мокапы продуктов с ценами, тарифами и логотипами — только чистые редакционные схемы, архитектуры, процессы и нейтральные расчёты (правило личных блогов VC.ru и Habr).",
      "- Опирайся СТРОГО на реальные факты и цифры из статьи. Ничего не выдумывай.",
      existingAssets.length > 0
        ? `Уже загруженные картинки (НЕ дублируй их): ${existingAssets.map((a) => `${a.fileName} (${a.caption || a.originalName})`).join("; ")}`
        : "",
      "Формат ответа (строго JSON-массив):",
      `[{"slug": "latin-kebab-name", "title": "Короткий заголовок схемы", "caption": "Понятная подпись под картинкой в статье", "brief": "Детальное ТЗ: какие блоки, стрелки, цифры, колонки и контрасты показать", "insertAfterHeading": "Точный заголовок ## из статьи (или LEAD для обложки)", "isCover": true}]`,
      "",
      `Заголовок статьи: ${item.title}`,
      "",
      "Текст статьи:",
      item.body.slice(0, 9000),
    ]
      .filter(Boolean)
      .join("\n");

    const planRes = await this.agentRegistry.runText("article", planPrompt, {
      isolateWorkspace: true,
      effort: "low",
      timeoutMs: 120_000,
      signal: opts.signal,
    });
    checkAborted();

    const planned = parsePlanResponse(planRes.text, maxImages);
    if (planned.length === 0) {
      throw new Error("Планировщик не смог составить список иллюстраций для статьи");
    }

    const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "cutdeck-illus-"));
    const generated: GeneratedIllustrationResult[] = [];

    try {
      for (let idx = 0; idx < planned.length; idx++) {
        checkAborted();
        const spec = planned[idx];
        const baseProgress = 15 + Math.round((idx / planned.length) * 72);

        let currentHtml = "";
        let lastReview: ReviewVerdict | null = null;
        let acceptedPngPath: string | null = null;
        let roundsUsed = 0;

        for (let round = 1; round <= maxRounds; round++) {
          checkAborted();
          roundsUsed = round;
          const roundProgress = Math.min(
            88,
            baseProgress + Math.round(((round - 1) / maxRounds) * (70 / planned.length)),
          );

          // --- AGENT 2: Illustrator (HTML/CSS/SVG generator) ---
          opts.onProgress?.({
            stage: `Иллюстрация ${idx + 1}/${planned.length} · Круг ${round}/${maxRounds} · Рисую схему «${spec.title}»...`,
            progress: roundProgress,
          });

          const illustratorPrompt = [
            "ВАЖНО: НЕ вызывай инструменты, НЕ читай файлы и НЕ запускай команды. Верни ТОЛЬКО готовый самодостаточный HTML-документ (от <!doctype html> до </html>).",
            "Ты - сильный продуктовый дизайнер и автор инфографик для Habr / VC.ru.",
            EDITORIAL_DESIGN_SYSTEM,
            "",
            `Схема №${idx + 1}: ${spec.title}`,
            `Подпись в статье: ${spec.caption}`,
            `ТЗ (строго по фактам статьи): ${spec.brief}`,
            round > 1 && lastReview
              ? [
                  "",
                  `КРИТИЧЕСКИ ВАЖНО — ЭТО КРУГ ДОРАБОТКИ ${round}/${maxRounds}.`,
                  "Ревьюер посмотрел предыдущий PNG глазами и нашёл проблемы:",
                  ...lastReview.issues.map((iss) => `- ${iss}`),
                  lastReview.fixInstructions
                    ? `Инструкции по исправлению: ${lastReview.fixInstructions}`
                    : "",
                  "Исправь ВСЕ замечания в HTML ниже, сохранив сильную структуру:",
                  "```html",
                  currentHtml.slice(0, 14_000),
                  "```",
                ]
                  .filter(Boolean)
                  .join("\n")
              : "",
            "",
            "Фрагмент контекста статьи (для точности терминов и цифр):",
            item.body.slice(0, 4500),
          ]
            .filter(Boolean)
            .join("\n");

          const htmlRes = await this.agentRegistry.runText("article", illustratorPrompt, {
            isolateWorkspace: true,
            effort: "low",
            timeoutMs: 180_000,
            signal: opts.signal,
          });
          checkAborted();

          currentHtml = extractHtmlDocument(htmlRes.text);
          const pngPath = path.join(tmpWorkDir, `${idx + 1}-${spec.slug}-r${round}.png`);

          // Render HTML -> PNG @2x via Playwright Chromium
          opts.onProgress?.({
            stage: `Иллюстрация ${idx + 1}/${planned.length} · Круг ${round}/${maxRounds} · Рендерю PNG...`,
            progress: Math.min(90, roundProgress + 4),
          });
          const renderMetrics = await this.renderHtmlToPng(currentHtml, pngPath);
          acceptedPngPath = pngPath;
          checkAborted();

          // --- AGENT 3: Visual Reviewer (inspects actual rendered PNG via read_file) ---
          opts.onProgress?.({
            stage: `Иллюстрация ${idx + 1}/${planned.length} · Круг ${round}/${maxRounds} · Проверяю глазами...`,
            progress: Math.min(92, roundProgress + 7),
          });

          const reviewPrompt = [
            `Прочитай ТОЛЬКО одно изображение по пути: ${pngPath} с помощью read_file. Никаких других файлов не читай и команд не запускай.`,
            "Ты - строгий арт-директор и визуальный ревьюер статей для Habr / VC.ru.",
            `Проверь готовую схему «${spec.title}» (круг ${round} из ${maxRounds}) глазами:`,
            "1. Читаемость: не наезжает ли текст на границы/стрелки/другие блоки? Нет ли обрезанных слов, переполнения, кривого выравнивания или огромных пустых дыр?",
            "2. Типографика и стиль: аккуратная светлая редакционная схема, чёткий контраст, нет ли опечаток, мусора или длинных тире?",
            "3. Смысл: соответствует ли картинка ТЗ и понятна ли она с первого взгляда?",
            "4. Правила Habr и VC.ru (ОБЯЗАТЕЛЬНО): на изображении НЕ должно быть вотермарок @канала, ссылок на Telegram/сайты, логотипов коммерческих продуктов, цен или тарифов (особенно в правом нижнем углу и футере). Если видишь хоть один такой элемент — строго approved=false и укажи удалить его!",
            renderMetrics.horizontalOverflowPx > 4
              ? `ВНИМАНИЕ: браузер зафиксировал горизонтальное переполнение ${renderMetrics.horizontalOverflowPx}px — это обязательно нужно исправить (approved=false).`
              : "",
            `ТЗ: ${spec.brief}`,
            "",
            "Верни ТОЛЬКО валидный JSON без пояснений:",
            '{"approved": true | false, "score": 1-10, "issues": ["конкретная проблема 1"], "fixInstructions": "что точно поправить в HTML/CSS, если approved=false"}',
          ]
            .filter(Boolean)
            .join("\n");

          const reviewRes = await this.agentRegistry.runText("article", reviewPrompt, {
            isolateWorkspace: true,
            allowVisualReview: true,
            attachments: [
              {
                kind: "image",
                path: pngPath,
                name: path.basename(pngPath),
              },
            ],
            effort: "low",
            timeoutMs: 120_000,
            signal: opts.signal,
          });
          checkAborted();

          lastReview = parseReviewResponse(reviewRes.text);
          if (renderMetrics.horizontalOverflowPx > 4) {
            lastReview.approved = false;
            lastReview.issues.push(
              `Горизонтальное переполнение холста на ${renderMetrics.horizontalOverflowPx}px`,
            );
          }

          if (lastReview.approved) {
            break;
          }
        }

        if (acceptedPngPath && fs.existsSync(acceptedPngPath)) {
          const buffer = fs.readFileSync(acceptedPngPath);
          const savedAsset = this.articleAssetService.addAsset(
            opts.itemId,
            {
              buffer,
              originalname: `${spec.slug}.png`,
              mimetype: "image/png",
            },
            spec.caption,
          );
          generated.push({
            asset: savedAsset,
            plan: spec,
            roundsUsed,
            approved: lastReview?.approved ?? true,
            lastReview,
          });
        }
      }
    } finally {
      try {
        fs.rmSync(tmpWorkDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }

    if (generated.length === 0) {
      throw new Error("Не удалось сохранить ни одной иллюстрации");
    }

    // --- Step C: Weave generated illustrations cleanly into the article ---
    opts.onProgress?.({
      stage: "Встраиваю иллюстрации в текст статьи...",
      progress: 94,
    });

    const freshItem = this.planService.getItem(opts.itemId) ?? item;
    this.planService.saveVersion(
      opts.itemId,
      "До вставки иллюстраций",
      freshItem.body,
    );

    const updatedBody = insertIllustrationsIntoMarkdown(freshItem.body, generated);
    const cover =
      generated.find((g) => g.plan.isCover)?.asset ?? generated[0]?.asset ?? null;

    const nextPublishMeta = cover
      ? {
          ...(freshItem.publishMeta ?? {}),
          coverHint: `${cover.fileName} - ${cover.caption}`,
        }
      : freshItem.publishMeta;

    this.planService.updateItem(opts.itemId, {
      body: updatedBody,
      ...(nextPublishMeta ? { publishMeta: nextPublishMeta } : {}),
    });
    this.planService.saveVersion(
      opts.itemId,
      `Иллюстрации (${generated.length} шт.)`,
      updatedBody,
    );

    return {
      generated,
      updatedBody,
      coverFileName: cover?.fileName ?? null,
    };
  }
}
