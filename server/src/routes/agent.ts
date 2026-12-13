import crypto from "node:crypto";
import fs from "node:fs";
import { Router, type NextFunction, type Request, type Response } from "express";
import type {
  AgentStreamEvent,
  ArticleGoal,
  ArticlePlatform,
  ArticlePublishMeta,
  ChatAttachment,
  ChatMessage,
  ChatScope,
  ChatSession,
  HabrDifficulty,
  HabrFormat,
  HookVariant,
  ReelFormat,
  ReelGoal,
  TgPostRole,
  ThreadsFormat,
  ThreadsGoal,
  ThreadsReplySuggestion,
} from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import type { ArticleAssetService } from "../services/articleAssetService.js";
import type { ArticleIllustrationService } from "../services/articleIllustrationService.js";
import type { LinterService } from "../services/linterService.js";
import type { MemoryService } from "../services/memoryService.js";
import type { PlanService } from "../services/planService.js";
import type { ProjectService } from "../services/projectService.js";
import type { SettingsService } from "../services/settingsService.js";
import { DEFAULT_PROJECT_ID } from "@studio/shared";
import { BackgroundAgentManager } from "../services/agent/backgroundTasks.js";
import {
  buildArticlePrompt,
  buildChatPrompt,
  buildScriptPrompt,
  buildTgPrompt,
  buildThreadsPrompt,
  buildThreadsRepliesPrompt,
} from "../services/agent/prompts.js";
import type { AgentRegistry } from "../services/agent/provider.js";
import { listAgyModels } from "../services/agent/antigravityCli.js";
import { listCodexModels } from "../services/agent/codexCli.js";

const VALID_SCOPES = new Set<ChatScope>([
  "inbox",
  "tg",
  "threads",
  "script",
  "montage",
  "plan",
  "article",
  "strategy",
]);

interface ChatSessionRow {
  id: string;
  project_id?: string;
  item_id: string | null;
  scope: string;
  provider: string;
  external_session_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ChatMessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  attachments_json: string;
  created_at: string;
}

function parseAttachments(raw: string): ChatAttachment[] {
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (a): a is ChatAttachment =>
        Boolean(a) &&
        typeof a === "object" &&
        (a.kind === "image" || a.kind === "file") &&
        typeof a.path === "string" &&
        typeof a.name === "string"
    );
  } catch {
    return [];
  }
}

function sanitizeInputAttachments(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  const result: ChatAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const kind = rec.kind === "image" ? "image" : "file";
    if (typeof rec.path !== "string" || !rec.path.trim()) continue;
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim()
        : rec.path.split("/").pop() || "file";
    result.push({ kind, path: rec.path.trim(), name });
  }
  return result;
}

function rowToMessage(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: (row.role === "user" || row.role === "assistant" || row.role === "system"
      ? row.role
      : "assistant") as ChatMessage["role"],
    content: row.content,
    attachments: parseAttachments(row.attachments_json),
    createdAt: row.created_at,
  };
}

function loadSessionWithMessages(
  studioDb: StudioDb,
  sessionRow: ChatSessionRow
): ChatSession {
  const msgRows = studioDb.db
    .prepare(
      `SELECT id, session_id, role, content, attachments_json, created_at
       FROM chat_messages
       WHERE session_id = ?
       ORDER BY created_at ASC, rowid ASC`
    )
    .all(sessionRow.id) as unknown as ChatMessageRow[];

  return {
    id: sessionRow.id,
    projectId: sessionRow.project_id || DEFAULT_PROJECT_ID,
    itemId: sessionRow.item_id,
    scope: (VALID_SCOPES.has(sessionRow.scope as ChatScope)
      ? sessionRow.scope
      : "plan") as ChatScope,
    provider: sessionRow.provider,
    externalSessionId: sessionRow.external_session_id,
    createdAt: sessionRow.created_at,
    updatedAt: sessionRow.updated_at,
    messages: msgRows.map(rowToMessage),
  };
}

const VALID_HABR_FORMATS = new Set<HabrFormat>([
  "",
  "post",
  "tutorial",
  "analytics",
  "report",
  "digest",
  "interview",
  "faq",
  "opinion",
  "review",
  "retrospective",
  "roadmap",
  "case",
]);

const VALID_HABR_DIFFICULTIES = new Set<HabrDifficulty>([
  "",
  "easy",
  "medium",
  "hard",
]);

function parseArticlePublishMetaResponse(
  rawText: string,
  platform: ArticlePlatform,
): { hubs?: string; publishMeta: ArticlePublishMeta } | null {
  const trimmed = rawText.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    const hubs = typeof obj.hubs === "string" ? obj.hubs.trim() : undefined;
    const rawFormat = typeof obj.pubFormat === "string" ? obj.pubFormat.trim() : "";
    const rawDiff = typeof obj.difficulty === "string" ? obj.difficulty.trim() : "";
    const rawReadMore =
      typeof obj.readMoreText === "string" ? obj.readMoreText.trim() : "";
    const readMoreText = rawReadMore.slice(0, 30);

    const publishMeta: ArticlePublishMeta = {
      language: obj.language === "en" ? "en" : "ru",
      audience: typeof obj.audience === "string" ? obj.audience.trim() : "",
      keywords: typeof obj.keywords === "string" ? obj.keywords.trim() : "",
      pubFormat:
        platform === "habr" && VALID_HABR_FORMATS.has(rawFormat as HabrFormat)
          ? (rawFormat as HabrFormat)
          : "",
      difficulty:
        platform === "habr" && VALID_HABR_DIFFICULTIES.has(rawDiff as HabrDifficulty)
          ? (rawDiff as HabrDifficulty)
          : "",
      isTranslation: Boolean(obj.isTranslation),
      leadText: typeof obj.leadText === "string" ? obj.leadText.trim() : "",
      readMoreText: readMoreText || (platform === "habr" ? "Читать далее" : ""),
      coverHint: typeof obj.coverHint === "string" ? obj.coverHint.trim() : "",
    };
    return { hubs, publishMeta };
  } catch {
    return null;
  }
}

function buildPublishMetaPrompt(params: {
  title: string;
  platform: ArticlePlatform;
  articleGoal: ArticleGoal;
  body: string;
  assetsList: string;
}): string {
  const { title, platform, articleGoal, body, assetsList } = params;
  if (platform === "habr") {
    return [
      "ВАЖНО: НЕ вызывай инструменты, НЕ читай файлы и НЕ запускай команды. Верни ТОЛЬКО валидный JSON-объект без пояснений.",
      "Заполни форму «Настройки публикации» на Хабре (habr.com) по готовой статье ниже.",
      "Правила заполнения:",
      '- "language": "ru"',
      '- "audience": выбери ровно 1 целевую аудиторию из списка Хабра: "AI и ML" | "Бэкенд-разработка" | "Фронтенд-разработка" | "Информационная безопасность" | "DevOps и администрирование" | "Менеджмент" | "Дизайн" | "Маркетинг" | "Мобильная разработка" | "Тестирование и QA" | "Научпоп".',
      '- "hubs": строка из 3-5 РЕАЛЬНЫХ хабов Хабра через запятую, строго по теме статьи (обязательно минимум 1 профильный IT-хаб со звёздочкой, например: "Искусственный интеллект, Программирование, Управление разработкой, Java, Машинное обучение, Информационная безопасность, API, Разработка под веб, Open source"). НЕ добавляй нерелевантные хабы.',
      '- "keywords": строка из 5-8 точных поисковых ключевых слов/фраз через запятую (от 1 до 10 штук).',
      '- "pubFormat": выбери ровно один код формата Хабра: "case" (Кейс), "tutorial" (Туториал), "opinion" (Мнение), "review" (Обзор), "analytics" (Аналитика), "retrospective" (Ретроспектива), "post" (Пост), "faq" (FAQ), "roadmap" (Роадмэп).',
      '- "difficulty": "easy" (Простой) | "medium" (Средний) | "hard" (Сложный) — честно по официальным критериям Хабра.',
      '- "isTranslation": false',
      '- "leadText": текст превью (анонс в ленте Хабра) длиной 300-600 символов (строго от 100 до 3000 символов). 1-2 цепляющих абзаца из технической сути статьи, нейтральный инженерный тон (не жалоба), живым языком автора, БЕЗ дефисов с пробелами « - », без кликбейта и без упоминаний Telegram.',
      '- "readMoreText": короткий текст кнопки «Читать далее» строго ДО 30 символов (например: "Читать разбор" или "Читать далее").',
      '- "coverHint": 1 короткая фраза, что лучше поставить обложкой КДПВ (пропорция 2:1, без логотипов и вотермарок @канала; если приложены скриншоты — укажи лучший файл).',
      assetsList ? `\nПрикреплённые скриншоты:\n${assetsList}` : "",
      `\nЗаголовок: ${title}`,
      `Цель: ${articleGoal}`,
      `\nТекст статьи:\n${body.slice(0, 7000)}`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  return [
    "ВАЖНО: НЕ вызывай инструменты, НЕ читай файлы и НЕ запускай команды. Верни ТОЛЬКО валидный JSON-объект без пояснений.",
    "Заполни настройки публикации для статьи на VC.ru по тексту ниже.",
    "Формат JSON:",
    '{ "language": "ru", "audience": "Целевая аудитория на VC.ru", "hubs": "1-2 подходящих подсайта VC.ru через запятую (например Трибуна, ИИ или Бизнес, Маркетинг)", "keywords": "5-7 тегов через запятую", "leadText": "Короткий лид для карточки в ленте (200-400 символов, без длинных тире)", "readMoreText": "", "coverHint": "Что поставить главной картинкой" }',
    assetsList ? `\nПрикреплённые скриншоты:\n${assetsList}` : "",
    `\nЗаголовок: ${title}`,
    `Цель: ${articleGoal}`,
    `\nТекст статьи:\n${body.slice(0, 7000)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function stripWrappingFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:markdown|md|text)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

export function createAgentRouter(
  studioDb: StudioDb,
  settingsService: SettingsService,
  agentRegistry: AgentRegistry,
  planService: PlanService,
  linterService?: LinterService,
  backgroundManager: BackgroundAgentManager = new BackgroundAgentManager(),
  articleAssetService?: ArticleAssetService,
  articleIllustrationService?: ArticleIllustrationService,
  memoryService?: MemoryService,
  projectService?: ProjectService,
): Router {
  const router = Router();

  function buildScopedDocs(projectId?: string, itemId?: string | null, scope?: ChatScope) {
    const baseDocs = settingsService.getWorkspaceDocs();
    const item = itemId ? planService.getItem(itemId) : null;
    const pid = item?.projectId || projectId || DEFAULT_PROJECT_ID;
    const projectContext = projectService
      ? scope === "strategy"
        ? projectService.buildStrategistSystemContext(pid)
        : projectService.formatProjectContextForPrompt(pid)
      : "";
    const campaignContext =
      projectService && item ? projectService.formatCampaignContextForItem(item) : "";
    const authorMemory = memoryService ? memoryService.formatForPrompt(pid) : baseDocs.authorMemory;
    return {
      ...baseDocs,
      authorMemory,
      projectContext,
      campaignContext,
    };
  }

  router.get("/jobs", (_req: Request, res: Response) => {
    res.json(backgroundManager.listJobs());
  });

  router.get("/jobs/:jobId", (req: Request, res: Response) => {
    const job = backgroundManager.getJob(String(req.params.jobId ?? ""));
    if (!job) {
      res.status(404).json({ error: "Фоновая задача не найдена" });
      return;
    }
    res.json(job);
  });

  router.post("/jobs/:jobId/cancel", (req: Request, res: Response) => {
    const job = backgroundManager.cancelJob(String(req.params.jobId ?? ""));
    if (!job) {
      res.status(404).json({ error: "Фоновая задача не найдена" });
      return;
    }
    res.json({ job });
  });

  router.get("/sessions/:id/active", (req: Request, res: Response) => {
    const sessionId = String(req.params.id ?? "").trim();
    const active = backgroundManager.getRunningForSession(sessionId);
    res.json({
      running: Boolean(active),
      job: active ? { ...active.job } : null,
    });
  });

  // 3-step background pipeline for Telegram posts: Draft -> Lint -> Auto-Humanize -> Save
  router.post(
    "/tg-pipeline",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          ideaText?: unknown;
          title?: unknown;
          role?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }

        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка поста не найдена" });
          return;
        }

        const ideaText =
          typeof body.ideaText === "string" && body.ideaText.trim()
            ? body.ideaText.trim()
            : item.notes.trim() || item.body.trim();

        if (!ideaText) {
          res.status(400).json({
            error: "Сначала напишите идею или набросок в шаге 1",
          });
          return;
        }

        const nextTitle =
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : item.title;
        const nextRole: TgPostRole =
          body.role === "diary" || body.role === "for_you"
            ? body.role
            : item.role ?? "for_you";

        // Persist Step 1 notes right away so nothing is lost
        planService.updateItem(itemId, {
          title: nextTitle,
          role: nextRole,
          notes: ideaText,
        });

        const internal = backgroundManager.createJob({
          kind: "tg_pipeline",
          itemId,
          label: `ТГ-пост: ${nextTitle}`,
          stage: "Шаг 1/3 · Пишу черновик поста...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 15 });

        // Launch detached background pipeline (continues even if user switches tabs!)
        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            const pipeCfg = settingsService.getPipelineConfig();
            const targetLen =
              nextRole === "for_you"
                ? pipeCfg.tgTargetWordsForYou
                : pipeCfg.tgTargetWordsDiary;
            const draftInstruction = [
              "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы — весь контекст уже дан в этом промпте.",
              "Напиши готовый финальный пост для Telegram-канала автора по идее и наброску ниже.",
              `Роль поста: ${nextRole === "for_you" ? `Опорный пост-разбор для ленты «Для вас» (${targetLen}, дай 4-6 слов контекста для незнакомца, сильные первые 2 строки до ~240 символов, без кликбейта)` : `Живой пост-дневник для своих подписчиков (${targetLen})`}.`,
              "Строгие правила стиля:",
              "- Без длинных тире (— / –), используй обычный дефис - или точку/запятую.",
              "- Без конструкций «не просто X, а Y», «не только X, но и Y», без правила трёх, без «Но есть нюанс» и двоеточий-подводок.",
              "- Без морали-афоризма в конце и без SMM-хвостов («пиши в комментах», «а как у вас?»).",
              "- Не выдумывай факты и цифры, которых нет в наброске; если чего-то не хватает, отметь [уточнить: ...].",
              pipeCfg.tgExtraPrompt.trim()
                ? `Дополнительные указания автора:\n${pipeCfg.tgExtraPrompt.trim()}`
                : "",
              "- Верни ТОЛЬКО готовый текст поста для публикации (без заголовков «Вот пост:», без пояснений и без markdown-ограждений ```).",
            ]
              .filter(Boolean)
              .join("\n");

            const draftPrompt = buildTgPrompt(
              "draft_tg",
              draftInstruction,
              {
                title: nextTitle,
                role: nextRole,
                status: item.status,
                notes: ideaText,
              },
              docs,
            );

            const draftRes = await agentRegistry.streamTurn(
              "tg",
              draftPrompt,
              (ev) => {
                if (ev.type === "delta" && ev.text) {
                  backgroundManager.emitStreamEvent(internal.job.id, ev);
                }
              },
              {
                signal: internal.abortController.signal,
                isolateWorkspace: true,
                effort: "medium",
              },
            );

            if (internal.abortController.signal.aborted) return;

            let finalText = stripWrappingFences(draftRes.text);
            if (!finalText) {
              throw new Error("ИИ вернул пустой текст поста");
            }

            let lintResult = null;
            if (linterService) {
              backgroundManager.updateJob(internal.job.id, {
                stage: "Шаг 2/3 · Проверяю стиль...",
                progress: 55,
              });
              lintResult = await linterService.check(finalText);

              if (
                pipeCfg.tgAutoHumanize &&
                !internal.abortController.signal.aborted &&
                (!lintResult.gatePassed || lintResult.severity > 3)
              ) {
                backgroundManager.updateJob(internal.job.id, {
                  stage: `Шаг 3/3 · Чищу формулировки (${lintResult.errors} ош., ${lintResult.warnings} зам.)...`,
                  progress: 75,
                  lintResult,
                });

                const findingsText = lintResult.findings
                  .map(
                    (f) =>
                      `- ${f.kind}${f.line ? ` (строка ${f.line})` : ""}: [${f.rule}] ${f.context}`,
                  )
                  .join("\n");

                const humanizeInstruction = [
                  "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО исправленный чистый текст поста без пояснений.",
                  "Отредактируй этот черновик Telegram-поста так, чтобы полностью убрать все найденные проблемы стиля, сохранив факты и живой голос автора.",
                  "",
                  "Найденные проблемы:",
                  findingsText || lintResult.rawOutput,
                  "",
                  "Черновик для правки:",
                  finalText,
                ].join("\n");

                const humanizePrompt = buildTgPrompt(
                  "humanize",
                  humanizeInstruction,
                  { title: nextTitle, role: nextRole },
                  docs,
                );

                const cleanedRes = await agentRegistry.runText(
                  "tg",
                  humanizePrompt,
                  { signal: internal.abortController.signal },
                );

                if (internal.abortController.signal.aborted) return;
                const cleanedText = stripWrappingFences(cleanedRes.text);
                if (cleanedText) {
                  finalText = cleanedText;
                  lintResult = await linterService.check(finalText);
                }
              }
            }

            if (internal.abortController.signal.aborted) return;

            const currentItem = planService.getItem(itemId);
            if (currentItem?.body.trim()) {
              planService.saveVersion(itemId, "До сборки", currentItem.body);
            }
            const nextStatus =
              currentItem && currentItem.status === "idea"
                ? "draft"
                : currentItem?.status;

            planService.updateItem(itemId, {
              body: finalText,
              ...(nextStatus ? { status: nextStatus } : {}),
            });
            planService.saveVersion(itemId, "Сборка пайплайна", finalText);

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: finalText,
              lintResult,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка генерации",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // Inline background polish / clarification weaver for Telegram posts
  router.post(
    "/tg-refine",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          mode?: unknown;
          instruction?: unknown;
          currentBody?: unknown;
          clarifications?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }

        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка поста не найдена" });
          return;
        }

        const sourceText =
          typeof body.currentBody === "string" && body.currentBody.trim()
            ? body.currentBody.trim()
            : item.body.trim();
        if (!sourceText) {
          res.status(400).json({ error: "Нет текста поста для правки" });
          return;
        }

        const mode = typeof body.mode === "string" ? body.mode.trim() : "custom";
        const customInstruction =
          typeof body.instruction === "string" ? body.instruction.trim() : "";
        const clarifications = Array.isArray(body.clarifications)
          ? (body.clarifications as Array<{ question?: unknown; answer?: unknown }>)
              .filter(
                (c) =>
                  typeof c?.question === "string" &&
                  typeof c?.answer === "string" &&
                  c.answer.trim().length > 0,
              )
              .map((c) => ({
                question: (c.question as string).trim(),
                answer: (c.answer as string).trim(),
              }))
          : [];

        const saveToMemory = (body as { saveToMemory?: unknown }).saveToMemory !== false;
        const learnedMemories =
          memoryService && saveToMemory && clarifications.length > 0
            ? memoryService.learnFromClarifications(clarifications)
            : [];
        if (memoryService && saveToMemory && clarifications.length > 0) {
          memoryService.extractInBackground({ clarifications });
        }

        const modeLabels: Record<string, string> = {
          shorter: "Короче",
          livelier: "Живее",
          stronger_hook: "Сильнее начало",
          clean_slop: "Чистка стиля",
          fill_clarifications: "Вставка уточнений",
          custom: customInstruction.slice(0, 40) || "Правка текста",
        };

        const label = modeLabels[mode] || "Правка текста";
        const internal = backgroundManager.createJob({
          kind: "tg_refine",
          itemId,
          label: `${label}: ${item.title}`,
          stage: `${label}...`,
        });
        backgroundManager.updateJob(internal.job.id, { progress: 25 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            let taskText = "";
            if (mode === "shorter") {
              taskText =
                "Сократи текст поста примерно на 25-30%: убери повторы, лишние вводные и воду, сохрани все конкретные факты и живой тон.";
            } else if (mode === "livelier") {
              taskText =
                "Перепиши текст живее и разговорнее, как Java тех-лид написал бы вечером после работы за 5 минут. Убери любую книжность, длинные тире, пафос и канцелярит.";
            } else if (mode === "stronger_hook") {
              taskText =
                "Усиль первые 2 строки поста (до ~240 символов) под ленту Telegram «Для вас»: конкретный факт, цифра или конфликт без кликбейта и интриг ради интриги. Остальной текст аккуратно подгони под новое начало.";
            } else if (mode === "clean_slop") {
              const lintNow = linterService
                ? await linterService.check(sourceText)
                : null;
              const findingsText = lintNow?.findings.length
                ? lintNow.findings
                    .map(
                      (f) =>
                        `- ${f.kind}${f.line ? ` (строка ${f.line})` : ""}: [${f.rule}] ${f.context}`,
                    )
                    .join("\n")
                : "";
              taskText = [
                "Убери из текста все признаки шаблонного ИИ-текста, длинные тире, негативные параллелизмы и канцелярит, сохранив факты и голос автора.",
                findingsText ? `\nЗамечания проверки:\n${findingsText}` : "",
              ].join("\n");
            } else if (mode === "fill_clarifications") {
              const qaList = clarifications
                .map((c) => `- [уточнить: ${c.question}] -> ответ автора: ${c.answer}`)
                .join("\n");
              taskText = [
                "Органично встрой ответы автора вместо соответствующих меток [уточнить: ...] и убери квадратные скобки. Остальной текст не переписывай без нужды.",
                qaList,
              ].join("\n");
            } else {
              taskText = customInstruction || "Улучши текст поста, сделай его чище и живее.";
            }

            const prompt = buildTgPrompt(
              mode === "clean_slop" ? "humanize" : "chat",
              [
                "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО готовый обновлённый текст поста целиком — без пояснений, без «Вот вариант:» и без ```.",
                taskText,
                "",
                "Текущий текст поста:",
                sourceText,
              ].join("\n"),
              { title: item.title, role: item.role, notes: item.notes },
              docs,
            );

            const resText = await agentRegistry.runText("tg", prompt, {
              signal: internal.abortController.signal,
            });
            if (internal.abortController.signal.aborted) return;

            const updatedText = stripWrappingFences(resText.text);
            if (!updatedText) {
              throw new Error("ИИ вернул пустой ответ");
            }

            const lintResult = linterService
              ? await linterService.check(updatedText)
              : null;

            planService.saveVersion(itemId, `До: ${label}`, sourceText);
            planService.updateItem(itemId, { body: updatedText });
            planService.saveVersion(itemId, label, updatedText);

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: updatedText,
              lintResult,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка правки",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job }, learnedMemories });
      } catch (err) {
        next(err);
      }
    },
  );

  // Hook Lab: generate 3 distinct opening 2-line hooks for Telegram «Для вас»
  router.post(
    "/tg-hooks",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          currentBody?: unknown;
          ideaText?: unknown;
          role?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }

        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка поста не найдена" });
          return;
        }

        const contextText =
          (typeof body.currentBody === "string" && body.currentBody.trim()) ||
          (typeof body.ideaText === "string" && body.ideaText.trim()) ||
          item.body.trim() ||
          item.notes.trim();

        if (!contextText) {
          res.status(400).json({ error: "Нужен текст или набросок поста" });
          return;
        }

        const internal = backgroundManager.createJob({
          kind: "tg_hooks",
          itemId,
          label: `3 начала: ${item.title}`,
          stage: "Подбираю 3 варианта начала...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 30 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            const prompt = buildTgPrompt(
              "chat",
              [
                "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО валидный JSON-массив из 3 объектов без пояснений.",
                "Придумай 3 непохожих варианта первого абзаца (1-2 коротких предложения, 110-220 символов) для этого Telegram-поста под ленту «Для вас»:",
                "1) Прямой факт или цифра",
                "2) Личный конфликт / грабли",
                "3) Неожиданное наблюдение / тезис",
                "Без кликбейта, без длинных тире, без «не просто X, а Y».",
                "",
                "Формат JSON:",
                `[{"angle":"Факт","hook":"Текст первого абзаца","why":"Почему цепляет в 5 словах"}]`,
                "",
                "Материал поста:",
                contextText,
              ].join("\n"),
              { title: item.title, role: item.role },
              docs,
            );

            const resText = await agentRegistry.runText("tg", prompt, {
              signal: internal.abortController.signal,
            });
            if (internal.abortController.signal.aborted) return;

            const raw = stripWrappingFences(resText.text);
            const first = raw.indexOf("[");
            const last = raw.lastIndexOf("]");
            const jsonSlice =
              first !== -1 && last > first ? raw.slice(first, last + 1) : raw;
            const parsed = JSON.parse(jsonSlice) as unknown;
            if (!Array.isArray(parsed)) {
              throw new Error("Не удалось разобрать варианты начала");
            }
            const hooks: HookVariant[] = parsed
              .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
              .slice(0, 3)
              .map((x, idx) => ({
                angle: typeof x.angle === "string" && x.angle.trim() ? x.angle.trim() : `Вариант ${idx + 1}`,
                hook: typeof x.hook === "string" ? x.hook.trim() : "",
                why: typeof x.why === "string" ? x.why.trim() : "",
              }))
              .filter((h) => h.hook.length > 0);

            if (hooks.length === 0) {
              throw new Error("ИИ не вернул ни одного варианта начала");
            }

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово · 3 варианта начала",
              progress: 100,
              hooks,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка подбора начал",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // Reels Script Background Pipeline: Pro 3-Layer Hook + Spoken Script + Shot Notes + Caption + Cheat Sheet + Lint
  router.post(
    "/reel-script-pipeline",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          ideaText?: unknown;
          title?: unknown;
          format?: unknown;
          reelGoal?: unknown;
          series?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }
        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка рилса не найдена" });
          return;
        }

        const ideaText =
          typeof body.ideaText === "string" && body.ideaText.trim()
            ? body.ideaText.trim()
            : item.notes.trim() || item.body.trim();
        if (!ideaText) {
          res.status(400).json({ error: "Сначала добавьте набросок рилса" });
          return;
        }

        const nextTitle =
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : item.title;
        const validFormats = new Set<ReelFormat>([
          "story",
          "contrast",
          "kitchen",
          "skit",
          "replica",
        ]);
        const nextFormat: ReelFormat =
          typeof body.format === "string" && validFormats.has(body.format as ReelFormat)
            ? (body.format as ReelFormat)
            : item.format ?? "story";

        const validGoals = new Set<ReelGoal>(["reach", "trust", "convert"]);
        const nextGoal: ReelGoal =
          typeof body.reelGoal === "string" && validGoals.has(body.reelGoal as ReelGoal)
            ? (body.reelGoal as ReelGoal)
            : item.reelGoal ?? "reach";

        const nextSeries =
          typeof body.series === "string" ? body.series.trim() : (item.series ?? "");

        planService.updateItem(itemId, {
          title: nextTitle,
          format: nextFormat,
          reelGoal: nextGoal,
          series: nextSeries,
          notes: ideaText,
        });

        const internal = backgroundManager.createJob({
          kind: "reel_script_pipeline",
          itemId,
          label: `Сценарий: ${nextTitle}`,
          stage: "Шаг 1/2 · Собираю сценарий и раскадровку...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 20 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            const goalGuide =
              nextGoal === "reach"
                ? [
                    "ЦЕЛЬ РОЛИКА: ОХВАТ И ПОДПИСКИ (TOFU, 60% сетки). Ноль продаж в лоб!",
                    "- Длина: 25–40 секунд (60–95 слов при 2,4 слова/сек) — быстрый ритм и высокий процент досмотра.",
                    "- Вход с 0-й секунды прямо в конфликт, жизу или контраст (понятный любому зрителю из аудитории, кто ещё не знает автора).",
                    "- Подпись под видео (caption): 1 короткая строка + сериальный хвост «Все серии в профиле» (если указана серия).",
                  ].join("\n")
                : nextGoal === "trust"
                  ? [
                      "ЦЕЛЬ РОЛИКА: ДОВЕРИЕ И КОММЕНТАРИИ (MOFU, 30% сетки).",
                      "- Длина: 35–55 секунд (85–130 слов при 2,4 слова/сек).",
                      "- Построй на острой тех-/фаундерской дилемме или показе реальной кухни (экран приложения/кода + говорящая голова).",
                      "- В конце (или в подписи caption) — один конкретный, провокационный рабочий вопрос по делу, чтобы запустить дискуссию в комментариях (НЕ клише «а как считаешь ты?»).",
                    ].join("\n")
                  : [
                      "ЦЕЛЬ РОЛИКА: ПРОДУКТ / ПЕРЕВОД В TELEGRAM (BOFU, 10% сетки).",
                      "- Длина: 35–50 секунд (85–120 слов при 2,4 слова/сек).",
                      "- Покажи реальный инструмент/продукт автора в деле через конкретную боль и результат, без рекламного тона.",
                      "- В конце и в подписи (caption) — конкретный мягкий CTA: кодовое слово в комментарии (например, «гайд» / «схема») или точечный мост на полный разбор в Telegram-канале.",
                    ].join("\n");

            const prompt = buildScriptPrompt(
              "script_assemble",
              [
                "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы — все данные уже в этом промпте.",
                goalGuide,
                nextSeries ? `СЕРИЯ / АРКА: «${nextSeries}»` : "",
                "",
                "ПРОФЕССИОНАЛЬНАЯ СТРУКТУРА REELS (3-СЛОЙНЫЙ ХУК + УДЕРЖАНИЕ):",
                "1) hookTitle (Плашка на экране 0–3с): 2–5 слов КАПСОМ (1–2 строки). Создаёт интригу/конфликт и НЕ повторяет первую фразу слово в слово.",
                "2) shotNotes (Кадр и визуал): чётко по таймингам — что происходит в кадре на 0–3с (визуальный паттерн-интеррапт: старт в действии, экран ноута, телефон с ошибкой/баном, смена ракурса/роли) + 1–2 вставки B-roll/скринов по ходу ролика.",
                "3) script (Устный сценарий): проходит «тест голосового другу» — живая устная речь автора без книжных оборотов, длинных тире (—/–), «не просто X, а Y», «Но есть нюанс» и пафосных моралей. Если не хватает факта/цифры, отметь [уточнить: ...].",
                "4) caption (Подпись под Reels в Instagram): 1–3 короткие строки + нативный CTA под цель ролика.",
                "5) cheatSheet (Шпаргалка на телефон): 3–5 коротких слов-маяков перед дублем.",
                "",
                "Верни СТРОГО валидный JSON-объект без пояснений до и после:",
                `{"script":"полный устный сценарий","hookTitle":"КОРОТКАЯ ПЛАШКА\\nНА 1-2 СТРОКИ","shotNotes":"0-3с: ...\\n10-25с: ...\\nФинал: ...","caption":"Короткая подпись под Reels + CTA","cheatSheet":"1. маяк\\n2. маяк\\n3. маяк"}`,
              ]
                .filter(Boolean)
                .join("\n"),
              {
                title: nextTitle,
                format: nextFormat,
                reelGoal: nextGoal,
                series: nextSeries,
                notes: ideaText,
              },
              docs,
            );

            const resText = await agentRegistry.runText("script", prompt, {
              signal: internal.abortController.signal,
            });
            if (internal.abortController.signal.aborted) return;

            const raw = stripWrappingFences(resText.text);
            let script = raw;
            let hookTitle = item.hookTitle;
            let cheatSheet = item.cheatSheet;
            let shotNotes = item.shotNotes ?? "";
            let caption = item.caption ?? "";

            const firstBrace = raw.indexOf("{");
            const lastBrace = raw.lastIndexOf("}");
            if (firstBrace !== -1 && lastBrace > firstBrace) {
              try {
                const parsed = JSON.parse(
                  raw.slice(firstBrace, lastBrace + 1),
                ) as Record<string, unknown>;
                if (typeof parsed.script === "string" && parsed.script.trim()) {
                  script = parsed.script.trim();
                }
                if (typeof parsed.hookTitle === "string" && parsed.hookTitle.trim()) {
                  hookTitle = parsed.hookTitle.trim().replace(/\\n/g, "\n");
                }
                if (typeof parsed.cheatSheet === "string" && parsed.cheatSheet.trim()) {
                  cheatSheet = parsed.cheatSheet.trim().replace(/\\n/g, "\n");
                }
                if (typeof parsed.shotNotes === "string" && parsed.shotNotes.trim()) {
                  shotNotes = parsed.shotNotes.trim().replace(/\\n/g, "\n");
                }
                if (typeof parsed.caption === "string" && parsed.caption.trim()) {
                  caption = parsed.caption.trim().replace(/\\n/g, "\n");
                }
              } catch {
                // Keep raw script if JSON parse fails
              }
            }

            let lintResult = null;
            if (linterService) {
              backgroundManager.updateJob(internal.job.id, {
                stage: "Шаг 2/2 · Проверяю стиль...",
                progress: 75,
              });
              lintResult = await linterService.check(script);
            }

            if (internal.abortController.signal.aborted) return;

            const currentItem = planService.getItem(itemId);
            if (currentItem?.body.trim()) {
              planService.saveVersion(itemId, "До сборки", currentItem.body);
            }

            const nextStatus =
              currentItem && currentItem.status === "idea"
                ? "script"
                : currentItem?.status;

            planService.updateItem(itemId, {
              body: script,
              hookTitle,
              cheatSheet,
              shotNotes,
              caption,
              reelGoal: nextGoal,
              series: nextSeries,
              ...(nextStatus ? { status: nextStatus } : {}),
            });
            planService.saveVersion(itemId, "Сборка сценария", script);

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: script,
              hookTitle,
              cheatSheet,
              shotNotes,
              caption,
              reelGoal: nextGoal,
              series: nextSeries,
              lintResult,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка сборки",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // Reels Script Inline Polish
  router.post(
    "/reel-script-refine",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          mode?: unknown;
          instruction?: unknown;
          currentBody?: unknown;
          clarifications?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }
        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка рилса не найдена" });
          return;
        }

        const sourceText =
          typeof body.currentBody === "string" && body.currentBody.trim()
            ? body.currentBody.trim()
            : item.body.trim();
        if (!sourceText) {
          res.status(400).json({ error: "Нет текста сценария для правки" });
          return;
        }

        const mode = typeof body.mode === "string" ? body.mode.trim() : "custom";
        const customInstruction =
          typeof body.instruction === "string" ? body.instruction.trim() : "";
        const clarifications = Array.isArray(body.clarifications)
          ? (body.clarifications as Array<{ question?: unknown; answer?: unknown }>)
              .filter(
                (c) =>
                  typeof c?.question === "string" &&
                  typeof c?.answer === "string" &&
                  c.answer.trim().length > 0,
              )
              .map((c) => ({
                question: (c.question as string).trim(),
                answer: (c.answer as string).trim(),
              }))
          : [];

        const saveToMemory = (body as { saveToMemory?: unknown }).saveToMemory !== false;
        const learnedMemories =
          memoryService && saveToMemory && clarifications.length > 0
            ? memoryService.learnFromClarifications(clarifications)
            : [];
        if (memoryService && saveToMemory && clarifications.length > 0) {
          memoryService.extractInBackground({ clarifications });
        }

        const labels: Record<string, string> = {
          shorter: "Короче",
          spoken: "Разговорнее",
          voice_test: "Тест голосового",
          fill_clarifications: "Вставка фактов",
          custom: customInstruction.slice(0, 40) || "Правка сценария",
        };
        const label = labels[mode] || "Правка сценария";

        const internal = backgroundManager.createJob({
          kind: "reel_script_refine",
          itemId,
          label: `${label}: ${item.title}`,
          stage: `${label}...`,
        });
        backgroundManager.updateJob(internal.job.id, { progress: 25 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            let task = "";
            if (mode === "shorter") {
              task =
                "Сократи сценарий на 25-30% до ~80-110 слов (35-45 сек при темпе 2,4 слова/сек), сохранив сильный заход, детали и точку.";
            } else if (mode === "spoken" || mode === "voice_test") {
              task =
                "Прогони сценарий через «тест голосового другу»: перепиши все письменные/книжные/ИИшные обороты простыми устными фразами, убери длинные тире и пафос.";
            } else if (mode === "fill_clarifications") {
              const qa = clarifications
                .map((c) => `- [уточнить: ${c.question}] -> ответ автора: ${c.answer}`)
                .join("\n");
              task = `Органично встрой ответы автора вместо меток [уточнить: ...] и убери скобки:\n${qa}`;
            } else {
              task = customInstruction || "Улучши сценарий для живой речи в камеру.";
            }

            const prompt = buildScriptPrompt(
              "chat",
              [
                "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО обновлённый текст сценария целиком, без пояснений и без ```.",
                task,
                "",
                "Текущий сценарий:",
                sourceText,
              ].join("\n"),
              { title: item.title, format: item.format, notes: item.notes },
              docs,
            );

            const resText = await agentRegistry.runText("script", prompt, {
              signal: internal.abortController.signal,
            });
            if (internal.abortController.signal.aborted) return;

            const updated = stripWrappingFences(resText.text);
            if (!updated) throw new Error("ИИ вернул пустой ответ");

            const lintResult = linterService
              ? await linterService.check(updated)
              : null;

            planService.saveVersion(itemId, `До: ${label}`, sourceText);
            planService.updateItem(itemId, { body: updated });
            planService.saveVersion(itemId, label, updated);

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: updated,
              lintResult,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка правки",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // Reels Hook Lab: 3 spoken opening hooks (first 3 seconds)
  router.post(
    "/reel-script-hooks",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          currentBody?: unknown;
          ideaText?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }
        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка рилса не найдена" });
          return;
        }

        const contextText =
          (typeof body.currentBody === "string" && body.currentBody.trim()) ||
          (typeof body.ideaText === "string" && body.ideaText.trim()) ||
          item.body.trim() ||
          item.notes.trim();
        if (!contextText) {
          res.status(400).json({ error: "Нужен текст или набросок рилса" });
          return;
        }

        const internal = backgroundManager.createJob({
          kind: "reel_script_hooks",
          itemId,
          label: `3 захода: ${item.title}`,
          stage: "Подбираю 3 устных захода...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 30 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            const prompt = buildScriptPrompt(
              "script_hooks",
              [
                "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО валидный JSON-массив из 3 объектов без пояснений.",
                "Придумай 3 разных живых устных захода (первые 3-4 секунды, 1-2 короткие фразы вслух) для этого рилса:",
                "1) Прямой факт",
                "2) Событие в действии",
                "3) Острая реплика",
                "Без кликбейта, без книжных оборотов и длинных тире.",
                `Формат JSON: [{"angle":"Факт","hook":"Устная фраза дословно","why":"Короткая плашка-хук (2-4 слова)"}]`,
                "",
                "Материал рилса:",
                contextText,
              ].join("\n"),
              { title: item.title, format: item.format },
              docs,
            );

            const resText = await agentRegistry.runText("script", prompt, {
              signal: internal.abortController.signal,
            });
            if (internal.abortController.signal.aborted) return;

            const raw = stripWrappingFences(resText.text);
            const first = raw.indexOf("[");
            const last = raw.lastIndexOf("]");
            const parsed = JSON.parse(
              first !== -1 && last > first ? raw.slice(first, last + 1) : raw,
            ) as unknown;
            if (!Array.isArray(parsed)) {
              throw new Error("Не удалось разобрать заходы");
            }
            const hooks: HookVariant[] = parsed
              .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
              .slice(0, 3)
              .map((x, idx) => ({
                angle: typeof x.angle === "string" && x.angle.trim() ? x.angle.trim() : `Заход ${idx + 1}`,
                hook: typeof x.hook === "string" ? x.hook.trim() : "",
                why: typeof x.why === "string" ? x.why.trim() : "",
              }))
              .filter((h) => h.hook.length > 0);

            if (hooks.length === 0) throw new Error("Пустой список заходов");

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово · 3 захода",
              progress: 100,
              hooks,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка подбора заходов",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // 1-Click Cross-Platform Repurpose: TG Post <-> Reel Script <-> Threads
  router.post(
    "/repurpose",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          targetType?: unknown;
          reelGoal?: unknown;
          threadsGoal?: unknown;
          threadsFormat?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        const source = itemId ? planService.getItem(itemId) : null;
        if (!source) {
          res.status(404).json({ error: "Исходная карточка не найдена" });
          return;
        }

        const targetType: "tg" | "reel" | "threads" =
          body.targetType === "tg" ||
          body.targetType === "reel" ||
          body.targetType === "threads"
            ? body.targetType
            : source.type === "tg"
              ? "reel"
              : "tg";

        const validGoals = new Set<ReelGoal>(["reach", "trust", "convert"]);
        const targetReelGoal: ReelGoal =
          typeof body.reelGoal === "string" && validGoals.has(body.reelGoal as ReelGoal)
            ? (body.reelGoal as ReelGoal)
            : "reach";

        const targetThreadsGoal: ThreadsGoal =
          body.threadsGoal === "reach" ||
          body.threadsGoal === "trust" ||
          body.threadsGoal === "convert"
            ? body.threadsGoal
            : "reach";

        const targetThreadsFormat: ThreadsFormat =
          typeof body.threadsFormat === "string" &&
          ["single", "chain", "take", "question", "build_in_public", "long_note"].includes(
            body.threadsFormat,
          )
            ? (body.threadsFormat as ThreadsFormat)
            : "chain";

        const sourceMaterial = [source.body, source.notes]
          .filter((s) => s.trim().length > 0)
          .join("\n\n");
        if (!sourceMaterial) {
          res.status(400).json({ error: "В исходной карточке пока нет текста" });
          return;
        }

        // Create linked target card immediately so the user sees it right away
        const created = planService.createItem({
          projectId: source.projectId,
          topicId: source.topicId,
          type: targetType,
          title: source.title,
          status: targetType === "reel" ? "script" : "draft",
          role: targetType === "tg" ? "for_you" : null,
          reelGoal: targetType === "reel" ? targetReelGoal : null,
          format:
            targetType === "reel"
              ? targetReelGoal === "trust"
                ? "kitchen"
                : "story"
              : null,
          threadsGoal: targetType === "threads" ? targetThreadsGoal : null,
          threadsFormat: targetType === "threads" ? targetThreadsFormat : null,
          series: source.series || "",
          notes: `Ветка из: ${source.title}\n\n${sourceMaterial.slice(0, 1500)}`,
          body: "",
          relatedItemId: source.id,
        });

        // Link back from source item if not already linked
        if (!source.relatedItemId) {
          planService.updateItem(source.id, { relatedItemId: created.id });
        }

        const internal = backgroundManager.createJob({
          kind: "repurpose",
          itemId: created.id,
          label:
            targetType === "reel"
              ? `Рилс (${targetReelGoal === "reach" ? "Охват" : targetReelGoal === "trust" ? "Доверие" : "Продукт"}): ${source.title}`
              : targetType === "threads"
                ? `Threads: ${source.title}`
                : `Пост в ТГ: ${source.title}`,
          stage:
            targetType === "reel"
              ? "Выбираю сильный угол и собираю Reels..."
              : targetType === "threads"
                ? "Переупаковываю в нативный формат Threads..."
                : "Адаптирую в пост Telegram...",
        });
        backgroundManager.updateJob(internal.job.id, {
          progress: 25,
          resultItemId: created.id,
        });

        void (async () => {
          try {
            const docs = buildScopedDocs(
              source.projectId,
              source.id,
              targetType === "reel" ? "script" : targetType === "threads" ? "threads" : "tg",
            );
            if (targetType === "threads") {
              const prompt = buildThreadsPrompt(
                "draft_threads",
                [
                  "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни СТРОГО валидный JSON без пояснений до и после.",
                  "ЗАПРЕЩЕНО делать слепой копипаст из исходного материала (Адам Моссери и алгоритм Meta пессимизируют копипасту).",
                  "Возьми самую острую, живую мысль или эпизод из исходного материала и переупакуй её в НАТИВНЫЙ разговорный формат Threads.",
                  targetThreadsFormat === "chain"
                    ? "Собери цепочку из 3–5 коротких постов, разделённых строкой `---`. КАЖДЫЙ пост строго ≤ 470 символов! Пост 1 — сильный Truncation Hook, без «тред 👇»."
                    : "Собери 1 сильный короткий пост строго ≤ 470 символов с мощной первой строкой и короткими мобильными абзацами.",
                  "Без Engagement Bait («напиши +/ДА»), без длинных тире, без хэштегов внутри текста, без рекламы в лоб.",
                  `Формат JSON: {"title":"короткое живое название (3-6 слов)","body":"готовый текст поста или цепочки через \\n---\\n","topicTag":"1 короткий тег темы до 35 символов без #","firstReply":"короткий 1-й комментарий-продолжение или мягкий мост до 380 символов (или пустая строка для Охвата)"}`,
                  "",
                  "Исходный материал:",
                  sourceMaterial.slice(0, 3500),
                ].join("\n"),
                {
                  title: source.title,
                  threadsGoal: targetThreadsGoal,
                  threadsFormat: targetThreadsFormat,
                },
                docs,
              );
              const resText = await agentRegistry.runText("threads", prompt, {
                signal: internal.abortController.signal,
                isolateWorkspace: true,
                effort: "medium",
              });
              if (internal.abortController.signal.aborted) return;

              const raw = stripWrappingFences(resText.text);
              let postBody = raw;
              let newTitle = created.title;
              let topicTag = "";
              let firstReply = "";
              const a = raw.indexOf("{");
              const b = raw.lastIndexOf("}");
              if (a !== -1 && b > a) {
                try {
                  const p = JSON.parse(raw.slice(a, b + 1)) as Record<string, unknown>;
                  if (typeof p.body === "string" && p.body.trim()) {
                    postBody = p.body.trim().replace(/\\n/g, "\n");
                  }
                  if (typeof p.title === "string" && p.title.trim()) {
                    newTitle = p.title.trim();
                  }
                  if (typeof p.topicTag === "string" && p.topicTag.trim()) {
                    topicTag = p.topicTag.trim().replace(/^#+/, "").slice(0, 50);
                  }
                  if (typeof p.firstReply === "string") {
                    firstReply = p.firstReply.trim().replace(/\\n/g, "\n");
                  }
                } catch {
                  // keep raw
                }
              }

              const lintResult = linterService
                ? await linterService.check(postBody, {
                    platform: "threads",
                    threadsGoal: targetThreadsGoal,
                    threadsFormat: targetThreadsFormat,
                    threadsTopicTag: topicTag,
                    threadsReply: firstReply,
                  })
                : null;
              planService.updateItem(created.id, {
                title: newTitle,
                body: postBody,
                threadsGoal: targetThreadsGoal,
                threadsFormat: targetThreadsFormat,
                threadsTopicTag: topicTag,
                threadsReply: firstReply,
              });
              planService.saveVersion(created.id, "Переупаковка в Threads", postBody);
              backgroundManager.updateJob(internal.job.id, {
                status: "success",
                stage: "Готово",
                progress: 100,
                resultItemId: created.id,
                resultText: postBody,
                threadsTopicTag: topicTag,
                threadsReply: firstReply,
                lintResult,
                finishedAt: new Date().toISOString(),
              });
            } else if (targetType === "reel") {
              const goalLine =
                targetReelGoal === "reach"
                  ? "РОЛЬ В ВОРОНКЕ: ОХВАТ И ПОДПИСКИ (25–38 сек, 60–90 слов). Ноль продаж, 100% жиза/конфликт/история, понятная незнакомцу. В caption добавь сериальный хвост «Все серии в профиле»."
                  : targetReelGoal === "trust"
                    ? "РОЛЬ В ВОРОНКЕ: ДОВЕРИЕ И КОММЕНТЫ (35–55 сек, 85–130 слов). Острая дилемма или показ кухни (экран + лицо). В конце — живой спорный вопрос в комментарии."
                    : "РОЛЬ В ВОРОНКЕ: ПРОДУКТ / ТГ (35–50 сек, 85–120 слов). Показ реального продукта/инструмента через боль и результат + мягкий CTA (кодовое слово в комменты или мост на полный разбор в ТГ).";

              const prompt = buildScriptPrompt(
                "script_assemble",
                [
                  "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни СТРОГО валидный JSON без пояснений.",
                  "ЗАПРЕЩЕНО делать краткий пересказ всего Telegram-поста! Возьми ОДИН самый цепляющий конфликт, ошибку, дилемму или эпизод из поста и собери самостоятельный профессиональный Instagram Reels.",
                  goalLine,
                  "Собери 3-слойный хук (0–3с): hookTitle (2–5 слов КАПСОМ, не дублирует первую фразу), shotNotes (визуальный паттерн-интеррапт на 0–3с + какие скрины/B-roll показать по ходу), устная первая фраза сразу в конфликт.",
                  "Живая устная речь автора (2,4 слова/сек) без длинных тире, «не просто X, а Y» и канцелярита.",
                  `Формат JSON: {"title":"короткое рабочее название","series":"название серии (2-4 слова)","script":"устный сценарий","hookTitle":"ПЛАШКА\\nНА ЭКРАН","shotNotes":"0-3с: ...\\n10-25с: ...","caption":"Короткая подпись + CTA","cheatSheet":"1. маяк\\n2. маяк\\n3. маяк"}`,
                  "",
                  "Исходный пост (материал для вытягивания 1 угла):",
                  sourceMaterial,
                ].join("\n"),
                { title: source.title, reelGoal: targetReelGoal },
                docs,
              );
              const resText = await agentRegistry.runText("script", prompt, {
                signal: internal.abortController.signal,
              });
              if (internal.abortController.signal.aborted) return;

              const raw = stripWrappingFences(resText.text);
              let script = raw;
              let newTitle = created.title;
              let newSeries = created.series ?? "";
              let hookTitle = "";
              let cheatSheet = "";
              let shotNotes = "";
              let caption = "";
              const a = raw.indexOf("{");
              const b = raw.lastIndexOf("}");
              if (a !== -1 && b > a) {
                try {
                  const p = JSON.parse(raw.slice(a, b + 1)) as Record<string, unknown>;
                  if (typeof p.script === "string" && p.script.trim()) script = p.script.trim();
                  if (typeof p.title === "string" && p.title.trim()) newTitle = p.title.trim();
                  if (typeof p.series === "string" && p.series.trim()) newSeries = p.series.trim();
                  if (typeof p.hookTitle === "string" && p.hookTitle.trim()) hookTitle = p.hookTitle.trim().replace(/\\n/g, "\n");
                  if (typeof p.cheatSheet === "string" && p.cheatSheet.trim()) cheatSheet = p.cheatSheet.trim().replace(/\\n/g, "\n");
                  if (typeof p.shotNotes === "string" && p.shotNotes.trim()) shotNotes = p.shotNotes.trim().replace(/\\n/g, "\n");
                  if (typeof p.caption === "string" && p.caption.trim()) caption = p.caption.trim().replace(/\\n/g, "\n");
                } catch {
                  // keep raw
                }
              }
              planService.updateItem(created.id, {
                title: newTitle,
                series: newSeries,
                reelGoal: targetReelGoal,
                body: script,
                hookTitle,
                cheatSheet,
                shotNotes,
                caption,
              });
              planService.saveVersion(created.id, "Из ТГ-поста", script);
              backgroundManager.updateJob(internal.job.id, {
                status: "success",
                stage: "Готово",
                progress: 100,
                resultItemId: created.id,
                resultText: script,
                hookTitle,
                cheatSheet,
                shotNotes,
                caption,
                reelGoal: targetReelGoal,
                series: newSeries,
                finishedAt: new Date().toISOString(),
              });
            } else {
              const prompt = buildTgPrompt(
                "draft_tg",
                [
                  "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО готовый текст Telegram-поста без пояснений и ```.",
                  "Переупакуй этот сценарий рилса в самодостаточный Telegram-пост для ленты «Для вас» (160-280 слов): добавь 4-6 слов контекста для незнакомца, раскрой детали, без длинных тире, без «не просто X, а Y» и без SMM-хвостов.",
                  "",
                  "Исходный сценарий рилса:",
                  sourceMaterial,
                ].join("\n"),
                { title: source.title, role: "for_you" },
                docs,
              );
              const resText = await agentRegistry.runText("tg", prompt, {
                signal: internal.abortController.signal,
              });
              if (internal.abortController.signal.aborted) return;

              const postText = stripWrappingFences(resText.text);
              const lintResult = linterService
                ? await linterService.check(postText)
                : null;
              planService.updateItem(created.id, { body: postText });
              planService.saveVersion(created.id, "Из рилса", postText);
              backgroundManager.updateJob(internal.job.id, {
                status: "success",
                stage: "Готово",
                progress: 100,
                resultItemId: created.id,
                resultText: postText,
                lintResult,
                finishedAt: new Date().toISOString(),
              });
            }
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка переупаковки",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.status(201).json({ item: created, job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/status",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const providerId =
          typeof req.query.provider === "string" && req.query.provider.trim()
            ? req.query.provider.trim()
            : undefined;
        const status = await agentRegistry.getStatus(providerId);
        res.json(status);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/models",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const settings = settingsService.getSettings();
        const providerParam =
          typeof req.query.provider === "string" &&
          (req.query.provider === "codex-cli" || req.query.provider === "antigravity-cli")
            ? req.query.provider
            : settings.aiProvider;
        const refresh = req.query.refresh === "1" || req.query.refresh === "true";

        if (providerParam === "codex-cli") {
          res.json(listCodexModels());
          return;
        }
        const models = await listAgyModels(settings.agyBinary || "agy", refresh);
        res.json(models);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/test",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const providerId =
          typeof req.body?.provider === "string" && req.body.provider.trim()
            ? req.body.provider.trim()
            : undefined;
        const result = await agentRegistry.testConnection(providerId);
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/sessions", (req: Request, res: Response, next: NextFunction) => {
    try {
      const scopeParam =
        typeof req.query.scope === "string" && req.query.scope.trim()
          ? req.query.scope.trim()
          : null;
      const itemIdParam =
        typeof req.query.itemId === "string" && req.query.itemId.trim()
          ? req.query.itemId.trim()
          : null;
      const projectIdParam =
        typeof req.query.projectId === "string" && req.query.projectId.trim()
          ? req.query.projectId.trim()
          : null;

      const clauses: string[] = [];
      const params: string[] = [];

      if (scopeParam) {
        if (!VALID_SCOPES.has(scopeParam as ChatScope)) {
          res.status(400).json({ error: `Некорректный scope: ${scopeParam}` });
          return;
        }
        clauses.push("scope = ?");
        params.push(scopeParam);
      }
      if (itemIdParam) {
        clauses.push("item_id = ?");
        params.push(itemIdParam);
      }
      if (projectIdParam) {
        clauses.push("project_id = ?");
        params.push(projectIdParam);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = studioDb.db
        .prepare(
          `SELECT id, project_id, item_id, scope, provider, external_session_id, created_at, updated_at
           FROM chat_sessions
           ${whereSql}
           ORDER BY updated_at DESC`
        )
        .all(...params) as unknown as ChatSessionRow[];

      const sessions = rows.map((row) => loadSessionWithMessages(studioDb, row));
      res.json(sessions);
    } catch (err) {
      next(err);
    }
  });

  router.post("/sessions", (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body ?? {}) as { scope?: unknown; itemId?: unknown; projectId?: unknown };
      const scope =
        typeof body.scope === "string" ? (body.scope.trim() as ChatScope) : null;

      if (!scope || !VALID_SCOPES.has(scope)) {
        res.status(400).json({
          error: "Поле scope обязательно (inbox | tg | threads | script | montage | plan | article | strategy)",
        });
        return;
      }

      const itemId =
        typeof body.itemId === "string" && body.itemId.trim()
          ? body.itemId.trim()
          : null;
      const projectId =
        typeof body.projectId === "string" && body.projectId.trim()
          ? body.projectId.trim()
          : DEFAULT_PROJECT_ID;

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const providerId =
        typeof agentRegistry.getActiveProvider === "function"
          ? agentRegistry.getActiveProvider().id
          : settingsService.getSettings().aiProvider;

      studioDb.db
        .prepare(
          `INSERT INTO chat_sessions (id, project_id, item_id, scope, provider, external_session_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, projectId, itemId, scope, providerId, null, now, now);

      const session: ChatSession = {
        id,
        projectId,
        itemId,
        scope,
        provider: providerId,
        externalSessionId: null,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      res.status(201).json(session);
    } catch (err) {
      next(err);
    }
  });

  router.delete(
    "/sessions/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const id = String(req.params.id ?? "").trim();
        const existing = studioDb.db
          .prepare("SELECT id FROM chat_sessions WHERE id = ?")
          .get(id);
        if (!existing) {
          res.status(404).json({ error: "Сессия чата не найдена" });
          return;
        }

        studioDb.db
          .prepare("DELETE FROM chat_messages WHERE session_id = ?")
          .run(id);
        studioDb.db.prepare("DELETE FROM chat_sessions WHERE id = ?").run(id);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/sessions/:id/message",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const sessionId = String(req.params.id ?? "").trim();
        const sessionRow = studioDb.db
          .prepare(
            `SELECT id, project_id, item_id, scope, provider, external_session_id, created_at, updated_at
             FROM chat_sessions
             WHERE id = ?`
          )
          .get(sessionId) as ChatSessionRow | undefined;

        if (!sessionRow) {
          res.status(404).json({ error: "Сессия чата не найдена" });
          return;
        }

        const body = (req.body ?? {}) as {
          content?: unknown;
          action?: unknown;
          itemContext?: unknown;
          attachments?: unknown;
        };

        const content =
          typeof body.content === "string" ? body.content.trim() : "";
        if (!content) {
          res.status(400).json({ error: "Сообщение не может быть пустым" });
          return;
        }

        const action =
          typeof body.action === "string" && body.action.trim()
            ? body.action.trim()
            : "chat";
        const attachments = sanitizeInputAttachments(body.attachments);
        const scope = (VALID_SCOPES.has(sessionRow.scope as ChatScope)
          ? sessionRow.scope
          : "plan") as ChatScope;

        // Save user message immediately
        const userMsgId = crypto.randomUUID();
        const userCreatedAt = new Date().toISOString();
        studioDb.db
          .prepare(
            `INSERT INTO chat_messages (id, session_id, role, content, attachments_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(
            userMsgId,
            sessionId,
            "user",
            content,
            JSON.stringify(attachments),
            userCreatedAt
          );
        studioDb.db
          .prepare("UPDATE chat_sessions SET updated_at = ? WHERE id = ?")
          .run(userCreatedAt, sessionId);

        // Merge stored item context with live editor context from client
        let mergedItemContext: Record<string, unknown> | undefined;
        if (sessionRow.item_id) {
          const item = planService.getItem(sessionRow.item_id);
          if (item) {
            mergedItemContext = {
              id: item.id,
              topicId: item.topicId,
              type: item.type,
              title: item.title,
              status: item.status,
              role: item.role,
              format: item.format,
              date: item.date,
              body: item.body,
              notes: item.notes,
              threadsGoal: item.threadsGoal,
              threadsFormat: item.threadsFormat,
              threadsTopicTag: item.threadsTopicTag,
              threadsReply: item.threadsReply,
              hookTitle: item.hookTitle,
              cheatSheet: item.cheatSheet,
              reelDir: item.reelDir,
            };
          }
        }
        if (
          body.itemContext &&
          typeof body.itemContext === "object" &&
          !Array.isArray(body.itemContext)
        ) {
          mergedItemContext = {
            ...(mergedItemContext ?? {}),
            ...(body.itemContext as Record<string, unknown>),
          };
        }

        // Auto-learn reusable author facts from user chat messages
        if (memoryService && content.trim()) {
          memoryService.learnFromUserMessage(content);
          if (/(запомни|мой\s+канал|мой\s+тг|мой\s+ник|мой\s+телеграм|наш\s+сайт|@[a-z0-9_]{3,}|https?:\/\/)/i.test(content)) {
            memoryService.extractInBackground({ userText: content });
          }
        }

        // Build grounded prompt with workspace docs, active project passport & campaign chain
        const docs = buildScopedDocs(
          sessionRow.project_id || DEFAULT_PROJECT_ID,
          sessionRow.item_id,
          scope,
        );
        let prompt: string;
        if (
          scope === "script" ||
          action === "script_interview" ||
          action === "script_hooks" ||
          action === "script_assemble"
        ) {
          prompt = buildScriptPrompt(action, content, mergedItemContext, docs);
        } else if (scope === "threads" || action === "draft_threads") {
          prompt = buildThreadsPrompt(action, content, mergedItemContext, docs);
        } else if (
          scope === "tg" ||
          action === "draft_tg" ||
          action === "humanize"
        ) {
          prompt = buildTgPrompt(action, content, mergedItemContext, docs);
        } else {
          prompt = buildChatPrompt(scope, content, mergedItemContext, docs);
        }

        // Open SSE stream (detached from background execution: closing tab does NOT cancel AI!)
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders?.();

        let streamClosed = false;
        res.on("close", () => {
          if (!res.writableEnded) {
            streamClosed = true;
          }
        });

        const sendSse = (
          payload: AgentStreamEvent & { message?: ChatMessage; jobId?: string }
        ) => {
          if (streamClosed || res.writableEnded) return;
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        };

        const itemLabel =
          typeof mergedItemContext?.title === "string" && mergedItemContext.title
            ? mergedItemContext.title
            : scope;
        const bgJob = backgroundManager.createJob({
          kind: "chat",
          itemId: sessionRow.item_id,
          sessionId,
          label: `ИИ-чат: ${itemLabel}`,
          stage: "ИИ думает...",
        });

        sendSse({
          type: "start",
          sessionId,
          jobId: bgJob.job.id,
          externalSessionId: sessionRow.external_session_id ?? undefined,
        });

        let errorEmitted = false;

        try {
          const result = await agentRegistry.streamTurn(
            scope,
            prompt,
            (ev) => {
              if (ev.type === "error") {
                errorEmitted = true;
              }
              backgroundManager.emitStreamEvent(bgJob.job.id, { ...ev, sessionId });
              sendSse({ ...ev, sessionId, jobId: bgJob.job.id });
            },
            {
              externalSessionId: sessionRow.external_session_id,
              attachments,
              signal: bgJob.abortController.signal,
            }
          );

          const assistantMsgId = crypto.randomUUID();
          const assistantCreatedAt = new Date().toISOString();
          const nextExternalId =
            result.externalSessionId ?? sessionRow.external_session_id ?? null;

          studioDb.db
            .prepare(
              `INSERT INTO chat_messages (id, session_id, role, content, attachments_json, created_at)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(
              assistantMsgId,
              sessionId,
              "assistant",
              result.text,
              "[]",
              assistantCreatedAt
            );

          studioDb.db
            .prepare(
              `UPDATE chat_sessions
               SET external_session_id = ?, updated_at = ?
               WHERE id = ?`
            )
            .run(nextExternalId, assistantCreatedAt, sessionId);

          const assistantMessage: ChatMessage = {
            id: assistantMsgId,
            sessionId,
            role: "assistant",
            content: result.text,
            attachments: [],
            createdAt: assistantCreatedAt,
          };

          backgroundManager.updateJob(bgJob.job.id, {
            status: "success",
            stage: "Ответ готов",
            progress: 100,
            resultText: result.text,
            finishedAt: assistantCreatedAt,
          });

          sendSse({
            type: "done",
            text: result.text,
            sessionId,
            jobId: bgJob.job.id,
            externalSessionId: nextExternalId ?? undefined,
            message: assistantMessage,
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          if (bgJob.job.status === "running") {
            backgroundManager.updateJob(bgJob.job.id, {
              status: bgJob.abortController.signal.aborted ? "cancelled" : "error",
              stage: bgJob.abortController.signal.aborted
                ? "Остановлено"
                : "Ошибка",
              error: errMsg,
              finishedAt: new Date().toISOString(),
            });
          }
          if (!streamClosed && !errorEmitted) {
            sendSse({
              type: "error",
              error: errMsg,
              sessionId,
              jobId: bgJob.job.id,
            });
          }
        } finally {
          if (!res.writableEnded) {
            res.end();
          }
        }
      } catch (err) {
        if (res.headersSent) {
          if (!res.writableEnded) res.end();
          return;
        }
        next(err);
      }
    }
  );

  // --- Articles (Habr & VC.ru) background pipelines ---
  router.post(
    "/article-pipeline",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          ideaText?: unknown;
          title?: unknown;
          platform?: unknown;
          articleGoal?: unknown;
          hubs?: unknown;
          generateIllustrations?: unknown;
          maxIllustrationRounds?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }

        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка статьи не найдена" });
          return;
        }

        const ideaText =
          typeof body.ideaText === "string" && body.ideaText.trim()
            ? body.ideaText.trim()
            : item.notes.trim() || item.body.trim();

        if (!ideaText) {
          res.status(400).json({
            error: "Сначала напишите или надиктуйте идею статьи",
          });
          return;
        }

        const nextTitle =
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : item.title;
        const nextPlatform: ArticlePlatform =
          body.platform === "habr" || body.platform === "vc"
            ? body.platform
            : item.platform ?? "vc";
        const nextGoal: ArticleGoal =
          body.articleGoal === "useful" ||
          body.articleGoal === "case" ||
          body.articleGoal === "native_promo"
            ? body.articleGoal
            : item.articleGoal ?? "case";
        const nextHubs =
          typeof body.hubs === "string" ? body.hubs.trim() : item.hubs ?? "";
        const wantIllustrations = Boolean(body.generateIllustrations);
        const maxIllustrationRounds =
          typeof body.maxIllustrationRounds === "number" &&
          Number.isFinite(body.maxIllustrationRounds)
            ? Math.max(1, Math.min(3, Math.floor(body.maxIllustrationRounds)))
            : 3;

        planService.updateItem(itemId, {
          title: nextTitle,
          platform: nextPlatform,
          articleGoal: nextGoal,
          hubs: nextHubs,
          notes: ideaText,
        });

        const platformLabel = nextPlatform === "habr" ? "Habr" : "VC.ru";
        const internal = backgroundManager.createJob({
          kind: "article_pipeline",
          itemId,
          label: `${platformLabel}: ${nextTitle}`,
          stage: "Шаг 1/3 · Пишу черновик статьи...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 15 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            const pipeCfg = settingsService.getPipelineConfig();
            const assets = articleAssetService
              ? articleAssetService.listAssets(itemId)
              : [];
            const imageAttachments: ChatAttachment[] = assets
              .filter((a) => fs.existsSync(a.filePath))
              .map((a) => ({
                kind: "image",
                path: a.filePath,
                name: a.fileName,
              }));

            const draftInstruction = [
              imageAttachments.length === 0
                ? "ВАЖНО: НЕ вызывай никаких инструментов, НЕ читай файлы и НЕ запускай команды — весь контекст уже дан в этом промпте. Сразу пиши готовый текст статьи."
                : "ВАЖНО: НЕ читай файлы проекта и НЕ запускай команды — используй инструменты ТОЛЬКО если нужно посмотреть приложенные ниже файлы скриншотов. Весь текстовый контекст уже дан в этом промпте.",
              "Напиши готовую, живую, глубокую статью в Markdown по идее и наброску ниже.",
              nextPlatform === "habr"
                ? "Ориентир объёма для Habr: 1000-2000 слов. НЕ вставляй тег `<cut />` (превью задаётся в «Настройках публикации»). Пиши связными абзацами по 3-5 предложений (не микро-абзацами по 1-2), держи долю списков меньше 30% (строго < 50%), НЕ вставляй ссылки на Telegram/@канал и самопиар, держи нейтральный инженерный тон без жалоб на сервисы. Обязательно включи реальные блоки кода/конфигов/CLI с пояснениями (длинный код > 30 строк прячь в `<spoiler title=\"...\">`); если реального фрагмента кода/конфига нет в заметках — ставь `[уточнить: вставь реальный фрагмент конфига/кода/лога]`, не выдумывай и не лей воду."
                : "Ориентир объёма для VC.ru: 600-1200 слов. Заход сразу в бизнес-боль, подзаголовки `##` каждые 2-3 абзаца, экономика и практическая польза.",
              assets.length > 0
                ? "К статье прикреплены скриншоты: встрой каждый в наиболее подходящий абзац как `![Понятная подпись](asset:<fileName>)`."
                : "Если где-то явно просится скриншот интерфейса или схема, можешь оставить пометку `[скриншот: что показать]`.",
              "Не выдумывай факты, цифры и вымышленные компании-клиенты — если детали не хватает, поставь `[уточнить: ...]`.",
              pipeCfg.articleExtraPrompt?.trim()
                ? `Дополнительные указания автора:\n${pipeCfg.articleExtraPrompt.trim()}`
                : "",
              "Верни ТОЛЬКО готовый Markdown статьи без вступлений «Вот статья:» и без внешних ```markdown```.",
            ]
              .filter(Boolean)
              .join("\n");

            const draftPrompt = buildArticlePrompt(
              "draft_article",
              draftInstruction,
              {
                title: nextTitle,
                platform: nextPlatform,
                articleGoal: nextGoal,
                hubs: nextHubs,
                status: item.status,
                notes: ideaText,
              },
              docs,
              assets,
            );

            const draftRes = await agentRegistry.streamTurn(
              "article",
              draftPrompt,
              (ev) => {
                if (ev.type === "delta" && ev.text) {
                  backgroundManager.emitStreamEvent(internal.job.id, ev);
                }
              },
              {
                attachments: imageAttachments,
                signal: internal.abortController.signal,
                timeoutMs: 300_000,
                isolateWorkspace: true,
                effort: "low",
              },
            );

            if (internal.abortController.signal.aborted) return;

            let finalText = stripWrappingFences(draftRes.text);
            if (!finalText) {
              throw new Error("ИИ вернул пустой текст статьи");
            }

            let lintResult = null;
            if (linterService) {
              backgroundManager.updateJob(internal.job.id, {
                stage:
                  nextPlatform === "habr"
                    ? "Шаг 2/3 · Проверяю стиль и правила Хабра..."
                    : "Шаг 2/3 · Проверяю стиль...",
                progress: 60,
              });
              lintResult = await linterService.check(finalText, {
                platform: nextPlatform,
                title: nextTitle,
              });

              if (
                (pipeCfg.articleAutoHumanize ?? true) &&
                !internal.abortController.signal.aborted &&
                (!lintResult.gatePassed || lintResult.severity > 5)
              ) {
                backgroundManager.updateJob(internal.job.id, {
                  stage: `Шаг 3/3 · Чищу формулировки (${lintResult.errors} ош., ${lintResult.warnings} зам.)...`,
                  progress: 78,
                  lintResult,
                });

                const findingsText = lintResult.findings
                  .slice(0, 25)
                  .map(
                    (f) =>
                      `- ${f.kind}${f.line ? ` (строка ${f.line})` : ""}: [${f.rule}] ${f.context}`,
                  )
                  .join("\n");

                const humanizeInstruction = [
                  "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО исправленный Markdown статьи без пояснений.",
                  nextPlatform === "habr"
                    ? "Исправь ВСЕ найденные нарушения правил Хабра и стиля (удали `<cut />`, ссылки на Telegram/самопиар, дефисы с пробелами ` - `, эмодзи, ИИ-штампы; объедини короткие абзацы по 1-2 предложения в связные по 3-5; длинный код > 30 строк оберни в `<spoiler title=\"...\">`). Сохрани все реальные факты, код/конфиги, структуру `##` и все скриншоты `![...](asset:...)`."
                    : "Убери найденные проблемы стиля (длинные тире, канцелярит, ИИ-конструкции), сохранив все факты, структуру `##` и все скриншоты `![...](asset:...)`.",
                  "",
                  "Найденные проблемы:",
                  findingsText || lintResult.rawOutput,
                  "",
                  "Черновик статьи:",
                  finalText,
                ].join("\n");

                const humanizePrompt = buildArticlePrompt(
                  "humanize",
                  humanizeInstruction,
                  {
                    title: nextTitle,
                    platform: nextPlatform,
                    articleGoal: nextGoal,
                  },
                  docs,
                  assets,
                );

                const cleanedRes = await agentRegistry.runText(
                  "article",
                  humanizePrompt,
                  {
                    signal: internal.abortController.signal,
                    timeoutMs: 240_000,
                    isolateWorkspace: true,
                    effort: "low",
                  },
                );

                if (internal.abortController.signal.aborted) return;
                const cleanedText = stripWrappingFences(cleanedRes.text);
                if (cleanedText) {
                  finalText = cleanedText;
                  lintResult = await linterService.check(finalText, {
                    platform: nextPlatform,
                    title: nextTitle,
                  });
                }
              }
            }

            if (internal.abortController.signal.aborted) return;

            // Save drafted article before optional illustration agent pass
            const currentItemBeforeIllus = planService.getItem(itemId);
            if (currentItemBeforeIllus?.body.trim()) {
              planService.saveVersion(itemId, "До сборки", currentItemBeforeIllus.body);
            }
            const nextStatus =
              currentItemBeforeIllus && currentItemBeforeIllus.status === "idea"
                ? "draft"
                : currentItemBeforeIllus?.status;

            planService.updateItem(itemId, {
              body: finalText,
              ...(nextStatus ? { status: nextStatus } : {}),
            });
            planService.saveVersion(itemId, "Сборка статьи", finalText);

            // Optional Agent Step: Generate & visually review illustrations (up to 3 rounds each)
            if (
              wantIllustrations &&
              articleIllustrationService &&
              !internal.abortController.signal.aborted
            ) {
              try {
                const illusRes = await articleIllustrationService.runPipeline({
                  itemId,
                  maxRounds: maxIllustrationRounds,
                  maxImages: 3,
                  signal: internal.abortController.signal,
                  onProgress: (p) => {
                    backgroundManager.updateJob(internal.job.id, {
                      stage: p.stage,
                      progress: Math.min(86, 55 + Math.round(p.progress * 0.31)),
                    });
                  },
                });
                finalText = illusRes.updatedBody;
              } catch {
                // Non-fatal: keep generated article text even if illustration pass fails
              }
            }

            if (internal.abortController.signal.aborted) return;

            // Final Step: Auto-generate Habr / VC.ru publication settings (hubs, keywords, audience, format, difficulty, lead, button)
            let generatedHubs: string | undefined;
            let generatedMeta: ArticlePublishMeta | null = null;
            try {
              backgroundManager.updateJob(internal.job.id, {
                stage: `Заполняю настройки публикации (${platformLabel})...`,
                progress: 90,
                lintResult,
              });
              const latestAssets = articleAssetService
                ? articleAssetService.listAssets(itemId)
                : assets;
              const assetsList = latestAssets
                .map((a) => `- ${a.fileName}: ${a.caption || a.originalName}`)
                .join("\n");
              const metaPrompt = buildPublishMetaPrompt({
                title: nextTitle,
                platform: nextPlatform,
                articleGoal: nextGoal,
                body: finalText,
                assetsList,
              });
              const metaRes = await agentRegistry.runText("article", metaPrompt, {
                signal: internal.abortController.signal,
                timeoutMs: 120_000,
                isolateWorkspace: true,
                effort: "low",
              });
              if (!internal.abortController.signal.aborted) {
                const parsedMeta = parseArticlePublishMetaResponse(
                  metaRes.text,
                  nextPlatform,
                );
                if (parsedMeta) {
                  generatedHubs = parsedMeta.hubs;
                  generatedMeta = parsedMeta.publishMeta;
                }
              }
            } catch {
              // Non-fatal: keep article text even if metadata generation fails
            }

            if (internal.abortController.signal.aborted) return;

            if (generatedHubs || generatedMeta) {
              planService.updateItem(itemId, {
                ...(generatedHubs ? { hubs: generatedHubs } : {}),
                ...(generatedMeta ? { publishMeta: generatedMeta } : {}),
              });
            }

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: finalText,
              lintResult,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка генерации",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/article-refine",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          mode?: unknown;
          instruction?: unknown;
          currentBody?: unknown;
          clarifications?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }

        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка статьи не найдена" });
          return;
        }

        const sourceText =
          typeof body.currentBody === "string" && body.currentBody.trim()
            ? body.currentBody.trim()
            : item.body.trim();
        if (!sourceText) {
          res.status(400).json({ error: "Нет текста статьи для правки" });
          return;
        }

        const mode = typeof body.mode === "string" ? body.mode.trim() : "custom";
        const customInstruction =
          typeof body.instruction === "string" ? body.instruction.trim() : "";
        const clarifications = Array.isArray(body.clarifications)
          ? (body.clarifications as Array<{ question?: unknown; answer?: unknown }>)
              .map((c) => ({
                question: typeof c.question === "string" ? c.question.trim() : "",
                answer: typeof c.answer === "string" ? c.answer.trim() : "",
              }))
              .filter((c) => c.question && c.answer)
          : [];

        const saveToMemory = (body as { saveToMemory?: unknown }).saveToMemory !== false;
        const learnedMemories =
          memoryService && saveToMemory && clarifications.length > 0
            ? memoryService.learnFromClarifications(clarifications)
            : [];
        if (memoryService && saveToMemory && clarifications.length > 0) {
          memoryService.extractInBackground({ clarifications });
        }

        const presetMap: Record<string, { label: string; prompt: string }> = {
          livelier: {
            label: "Живее",
            prompt:
              item.platform === "habr"
                ? "Перепиши статью живее, конкретнее и ближе к живой инженерной речи: убери канцелярит, дефисы с пробелами « - », ИИ-штампы («Во-первых/Во-вторых», «На бумаге/На практике», «не просто X, а Y», дежурный вопрос в конце), объедини микро-абзацы в связные по 3-5 предложений, сохранив все факты, код и скриншоты."
                : "Перепиши статью живее и проще: убери канцелярит, длинные тире и ИИ-штампы, сохранив всю структуру, факты и скриншоты.",
          },
          anti_promo: {
            label: "Анти-реклама",
            prompt:
              item.platform === "vc"
                ? "Проверь статью глазами строгого модератора VC.ru (политика коммерческих аккаунтов 2026: личный аккаунт = корпоративный при любых признаках коммерции). ПОЛНОСТЬЮ убери любые упоминания коммерческих продуктов автора, прайсы/тарифы, ссылки на коммерческие сайты, призывы написать в личку за презентацией/расчётом и ссылки на Telegram-каналы. Оставь 100% чистый некоммерческий экспертный разбор и опыт."
                : "Проверь статью глазами строгого модератора Песочницы Хабра (официальные правила ред. 08.07.2026). Полностью убери: 1) любые ссылки на Telegram (`t.me/...`, `@канал`), упоминания заработка/продуктов, рекламу, прайсы, UTM-метки, рефералки и `erid` (§1); 2) жалобный тон на сервисы/провайдеров — переведи в нейтральный инженерный разбор проблемы и решения (§2); 3) `<cut />`, эмодзи, `!!!`, дефисы ` - `, кавычки у латиницы/Хабра, микро-абзацы по 1-2 предложения и списки > 30% (§3); 4) LLM-штампы и бездоказательный хайп (§4). Длинный код > 30 строк спрячь в `<spoiler>`. Оставь чистую инженерную пользу и честные ограничения.",
          },
          deeper: {
            label: item.platform === "habr" ? "Глубже технически" : "Больше экономики",
            prompt:
              item.platform === "habr"
                ? "Усиль инженерную глубину под требования Песочницы Хабра: добавь конкретики по архитектуре, реальным файлам/конфигам/командам CLI, крайним случаям, методике замеров и ограничениям (если реального фрагмента кода/конфига/цифры не хватает — поставь `[уточнить: вставь реальный фрагмент ...]`, ничего не выдумывай)."
                : "Усиль бизнес-контекст и экономику: покажи расчёт времени/денег, конкретные сценарии отделов и практический чек-лист (не выдумывая цифр — если не хватает, пометь `[уточнить: ...]`).",
          },
          weave_assets: {
            label: "Вшить скриншоты",
            prompt:
              "Изучи все прикреплённые скриншоты статьи и органично расставь их в подходящие абзацы в формате `![Понятная подпись](asset:<fileName>)`, добавив короткие подводки в тексте.",
          },
          clarify: {
            label: "Уточнить факты",
            prompt:
              "Органично вшей ответы автора в текст статьи и убери закрытые метки `[уточнить: ...]`.",
          },
          custom: {
            label: "Правка ИИ",
            prompt: customInstruction || "Улучши текст статьи, сохранив факты и стиль.",
          },
        };

        const chosen = presetMap[mode] ?? presetMap.custom;
        const internal = backgroundManager.createJob({
          kind: "article_refine",
          itemId,
          label: `Статья · ${chosen.label}: ${item.title}`,
          stage: `Правлю статью (${chosen.label})...`,
        });
        backgroundManager.updateJob(internal.job.id, { progress: 20 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            const assets = articleAssetService
              ? articleAssetService.listAssets(itemId)
              : [];
            const imageAttachments: ChatAttachment[] =
              mode === "weave_assets"
                ? assets
                    .filter((a) => fs.existsSync(a.filePath))
                    .map((a) => ({
                      kind: "image",
                      path: a.filePath,
                      name: a.fileName,
                    }))
                : [];

            const clarBlock =
              clarifications.length > 0
                ? [
                    "Ответы автора на уточнения:",
                    ...clarifications.map((c) => `- ${c.question} -> ${c.answer}`),
                  ].join("\n")
                : "";

            const refineInstruction = [
              mode !== "weave_assets"
                ? "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы."
                : "",
              chosen.prompt,
              clarBlock,
              item.platform === "habr"
                ? "Удали тег `<cut />` (если он есть в тексте) и сохрани все рабочие вставки скриншотов `![...](asset:...)`, блоки кода и спойлеры `<spoiler>`."
                : "Сохрани все рабочие вставки скриншотов `![...](asset:...)`.",
              "Верни ТОЛЬКО обновлённый Markdown статьи без пояснений и без внешних ```markdown```.",
              "",
              "Текущий текст статьи:",
              sourceText,
            ]
              .filter(Boolean)
              .join("\n");

            const prompt = buildArticlePrompt(
              mode === "livelier" ? "humanize" : "chat",
              refineInstruction,
              {
                title: item.title,
                platform: item.platform ?? "vc",
                articleGoal: item.articleGoal ?? "case",
                hubs: item.hubs ?? "",
              },
              docs,
              assets,
            );

            const resText = await agentRegistry.streamTurn(
              "article",
              prompt,
              (ev) => {
                if (ev.type === "delta" && ev.text) {
                  backgroundManager.emitStreamEvent(internal.job.id, ev);
                }
              },
              {
                attachments: imageAttachments,
                signal: internal.abortController.signal,
                timeoutMs: 300_000,
                isolateWorkspace: true,
                effort: "low",
              },
            );

            if (internal.abortController.signal.aborted) return;
            const nextText = stripWrappingFences(resText.text);
            if (!nextText) {
              throw new Error("ИИ вернул пустой результат правки");
            }

            let lintResult = null;
            if (linterService) {
              backgroundManager.updateJob(internal.job.id, {
                stage:
                  item.platform === "habr"
                    ? "Проверяю стиль и правила Хабра..."
                    : "Проверяю стиль...",
                progress: 85,
              });
              lintResult = await linterService.check(nextText, {
                platform: item.platform ?? undefined,
                title: item.title,
              });
            }

            planService.saveVersion(itemId, `До: ${chosen.label}`, sourceText);
            planService.updateItem(itemId, { body: nextText });
            planService.saveVersion(itemId, chosen.label, nextText);

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: nextText,
              lintResult,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка правки",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job }, learnedMemories });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/article-titles",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          currentBody?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }
        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка статьи не найдена" });
          return;
        }

        const sourceText =
          typeof body.currentBody === "string" && body.currentBody.trim()
            ? body.currentBody.trim()
            : item.body.trim() || item.notes.trim();

        const internal = backgroundManager.createJob({
          kind: "article_titles",
          itemId,
          label: `3 заголовка: ${item.title}`,
          stage: "Подбираю 3 заголовка...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 25 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId);
            const platform = item.platform ?? "vc";
            const instruction = [
              "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни ТОЛЬКО валидный JSON-массив из 3 объектов.",
              platform === "habr"
                ? "Предложи ровно 3 разных сильных инженерных заголовка для статьи на Habr. СТРОГО по п. 2 Правил Хабра: из заголовка сразу понятно, о какой технической задаче и решении речь; ЗАПРЕЩЕНЫ жалобы на сервисы («Меня забанил X», «Почему Y сломан»), кликбейт, «Шок!», КАПС, «!!!» и рекламный пафос."
                : "Предложи ровно 3 разных сильных заголовка для статьи на VC.ru без кликбейта и без рекламного пафоса.",
              "Формат ответа (строго JSON):",
              `[{"angle": "Угол (2-3 слова)", "hook": "Текст заголовка", "why": "Почему кликнут (1 короткая фраза)"}]`,
              "",
              "Материал статьи:",
              sourceText.slice(0, 6000),
            ].join("\n");

            const prompt = buildArticlePrompt(
              "chat",
              instruction,
              {
                title: item.title,
                platform,
                articleGoal: item.articleGoal ?? "case",
              },
              docs,
            );

            const resText = await agentRegistry.runText("article", prompt, {
              signal: internal.abortController.signal,
              isolateWorkspace: true,
              effort: "low",
            });
            if (internal.abortController.signal.aborted) return;

            let hooks: HookVariant[] = [];
            try {
              const raw = resText.text.trim();
              const start = raw.indexOf("[");
              const end = raw.lastIndexOf("]");
              const jsonSlice =
                start !== -1 && end > start ? raw.slice(start, end + 1) : raw;
              const parsed = JSON.parse(jsonSlice);
              if (Array.isArray(parsed)) {
                hooks = parsed
                  .filter(
                    (h): h is Record<string, unknown> =>
                      Boolean(h && typeof h === "object"),
                  )
                  .map((h) => ({
                    angle: String(h.angle ?? "Вариант").trim(),
                    hook: String(h.hook ?? "").trim(),
                    why: String(h.why ?? "").trim(),
                  }))
                  .filter((h) => h.hook.length > 0)
                  .slice(0, 3);
              }
            } catch {
              hooks = [];
            }

            if (hooks.length === 0) {
              throw new Error("Не удалось разобрать варианты заголовков");
            }

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              hooks,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/article-publish-meta",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          currentBody?: unknown;
          platform?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }

        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка статьи не найдена" });
          return;
        }

        const sourceText =
          typeof body.currentBody === "string" && body.currentBody.trim()
            ? body.currentBody.trim()
            : item.body.trim() || item.notes.trim();
        if (!sourceText) {
          res.status(400).json({ error: "Сначала напишите текст или набросок статьи" });
          return;
        }

        const nextPlatform: ArticlePlatform =
          body.platform === "habr" || body.platform === "vc"
            ? body.platform
            : item.platform ?? "habr";

        const platformLabel = nextPlatform === "habr" ? "Habr" : "VC.ru";
        const internal = backgroundManager.createJob({
          kind: "article_publish_meta",
          itemId,
          label: `Настройки ${platformLabel}: ${item.title}`,
          stage: `Подбираю поля публикации для ${platformLabel}...`,
        });
        backgroundManager.updateJob(internal.job.id, { progress: 25 });

        void (async () => {
          try {
            const assets = articleAssetService
              ? articleAssetService.listAssets(itemId)
              : [];
            const assetsList = assets
              .map((a) => `- ${a.fileName}: ${a.caption || a.originalName}`)
              .join("\n");

            const metaPrompt = buildPublishMetaPrompt({
              title: item.title,
              platform: nextPlatform,
              articleGoal: item.articleGoal ?? "case",
              body: sourceText,
              assetsList,
            });

            const metaRes = await agentRegistry.runText("article", metaPrompt, {
              signal: internal.abortController.signal,
              timeoutMs: 120_000,
              isolateWorkspace: true,
              effort: "low",
            });
            if (internal.abortController.signal.aborted) return;

            const parsed = parseArticlePublishMetaResponse(
              metaRes.text,
              nextPlatform,
            );
            if (!parsed) {
              throw new Error("Не удалось разобрать настройки публикации от ИИ");
            }

            planService.updateItem(itemId, {
              platform: nextPlatform,
              ...(parsed.hubs ? { hubs: parsed.hubs } : {}),
              publishMeta: parsed.publishMeta,
            });

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: JSON.stringify(parsed),
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // Standalone Illustration Agent: Plan -> HTML/SVG -> Chromium PNG @2x -> Visual Review (up to 3 rounds) -> Weave into article
  router.post(
    "/article-illustrations",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!articleIllustrationService) {
          res.status(501).json({ error: "Сервис генерации иллюстраций не подключён" });
          return;
        }

        const body = (req.body ?? {}) as {
          itemId?: unknown;
          maxRounds?: unknown;
          maxImages?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }

        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка статьи не найдена" });
          return;
        }
        if (!item.body.trim()) {
          res.status(400).json({ error: "Сначала соберите или напишите текст статьи" });
          return;
        }

        const maxRounds =
          typeof body.maxRounds === "number" && Number.isFinite(body.maxRounds)
            ? Math.max(1, Math.min(3, Math.floor(body.maxRounds)))
            : 3;
        const maxImages =
          typeof body.maxImages === "number" && Number.isFinite(body.maxImages)
            ? Math.max(1, Math.min(4, Math.floor(body.maxImages)))
            : 3;

        const internal = backgroundManager.createJob({
          kind: "article_illustrations",
          itemId,
          label: `Иллюстрации: ${item.title}`,
          stage: "Агент-планировщик · Анализирую статью...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 5 });

        void (async () => {
          try {
            const result = await articleIllustrationService.runPipeline({
              itemId,
              maxRounds,
              maxImages,
              signal: internal.abortController.signal,
              onProgress: (p) => {
                backgroundManager.updateJob(internal.job.id, {
                  stage: p.stage,
                  progress: p.progress,
                });
              },
            });

            if (internal.abortController.signal.aborted) return;

            const approvedCount = result.generated.filter((g) => g.approved).length;
            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: `Готово (${result.generated.length} схем, принято ${approvedCount})`,
              progress: 100,
              resultText: result.updatedBody,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка генерации иллюстраций",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // ==================== THREADS PIPELINE, HOOKS, REFINE & REPLY-FIRST ====================

  // 3-step background pipeline for Threads: Draft (+ Topic Tag + Self-Reply) -> Compliance & Lint -> Auto-Humanize -> Save
  router.post(
    "/threads-pipeline",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          ideaText?: unknown;
          title?: unknown;
          threadsGoal?: unknown;
          threadsFormat?: unknown;
          threadsTopicTag?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        if (!itemId) {
          res.status(400).json({ error: "Поле itemId обязательно" });
          return;
        }

        const item = planService.getItem(itemId);
        if (!item) {
          res.status(404).json({ error: "Карточка Threads не найдена" });
          return;
        }

        const ideaText =
          typeof body.ideaText === "string" && body.ideaText.trim()
            ? body.ideaText.trim()
            : item.notes.trim() || item.body.trim();
        if (!ideaText) {
          res.status(400).json({
            error: "Сначала напишите идею или набросок",
          });
          return;
        }

        const nextTitle =
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : item.title;
        const nextGoal: ThreadsGoal =
          body.threadsGoal === "reach" ||
          body.threadsGoal === "trust" ||
          body.threadsGoal === "convert"
            ? body.threadsGoal
            : item.threadsGoal ?? "reach";
        const validFormats = new Set<ThreadsFormat>([
          "single",
          "chain",
          "take",
          "question",
          "build_in_public",
          "long_note",
        ]);
        const nextFormat: ThreadsFormat =
          typeof body.threadsFormat === "string" &&
          validFormats.has(body.threadsFormat as ThreadsFormat)
            ? (body.threadsFormat as ThreadsFormat)
            : item.threadsFormat ?? "single";
        const existingTag =
          typeof body.threadsTopicTag === "string"
            ? body.threadsTopicTag.trim().replace(/^#+/, "").slice(0, 50)
            : (item.threadsTopicTag ?? "");

        planService.updateItem(itemId, {
          title: nextTitle,
          threadsGoal: nextGoal,
          threadsFormat: nextFormat,
          threadsTopicTag: existingTag,
          notes: ideaText,
        });

        const internal = backgroundManager.createJob({
          kind: "threads_pipeline",
          itemId,
          label: `Threads: ${nextTitle}`,
          stage: "Шаг 1/3 · Пишу нативный пост для Threads...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 15 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId, "threads");
            const pipeCfg = settingsService.getPipelineConfig();

            const draftInstruction = [
              "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы — весь контекст уже дан в этом промпте.",
              "Собери готовый материал для Meta Threads по наброску автора, опираясь на официальные правила Meta и стратегии топ-профессионалов (Adam Mosseri, Buffer, Justin Welsh, Matt Navarra, Build in Public 2.0).",
              nextFormat === "chain"
                ? "Формат: цепочка из 3–6 постов, разделённых строкой `---`. КАЖДЫЙ пост в цепочке строго ≤ 470 символов!"
                : nextFormat === "long_note"
                  ? "Формат: короткий пост-подводка (строго ≤ 440 символов) + строка `===` + текстовое вложение (1200–4500 символов)."
                  : "Формат: одиночный пост строго ≤ 470 символов (с запасом до официального лимита 500).",
              nextGoal === "convert"
                ? "Цель ПРОДУКТ / МОСТ В ТГ: основной пост остаётся полезным и живым (без рекламы в лоб и без внешней ссылки в 1-м посте!), а в поле `firstReply` напиши мягкий 1-й комментарий (до 380 символов) с переходом в Telegram-канал или к продукту."
                : nextGoal === "trust"
                  ? "Цель ДОВЕРИЕ (Build in Public 2.0): честная цифра, решение, инсайт или факап. В `firstReply` можешь добавить короткое дополнение/деталь для разогрева ветки (или оставь пустым)."
                  : "Цель ОХВАТ И ДИСКУССИЯ: 0% рекламы и ссылок! Напиши так, чтобы незнакомцу в ленте For You захотелось ответить. В `firstReply` оставь короткий живой доп-вопрос/мысль или пустую строку.",
              "ОБЯЗАТЕЛЬНО: без Engagement Bait («напиши +/ДА»), без гирлянд #хэштегов, без длинных тире (—), без «не просто X, а Y» и правила трёх. Факты не выдумывай — пробелы помечай [уточнить: ...].",
              pipeCfg.threadsExtraPrompt?.trim()
                ? `Дополнительные указания автора:\n${pipeCfg.threadsExtraPrompt.trim()}`
                : "",
              "Верни СТРОГО валидный JSON-объект без пояснений до и после:",
              `{"body":"текст поста (или цепочка через \\n---\\n)","topicTag":"1 релевантный тег темы (1-3 слова, до 35 симв., без #)","firstReply":"1-й комментарий автора (self-reply) до 400 символов или пустая строка"}`,
            ]
              .filter(Boolean)
              .join("\n");

            const draftPrompt = buildThreadsPrompt(
              "draft_threads",
              draftInstruction,
              {
                title: nextTitle,
                threadsGoal: nextGoal,
                threadsFormat: nextFormat,
                threadsTopicTag: existingTag,
                notes: ideaText,
              },
              docs,
            );

            const draftRes = await agentRegistry.streamTurn(
              "threads",
              draftPrompt,
              (ev) => {
                if (ev.type === "delta" && ev.text) {
                  backgroundManager.emitStreamEvent(internal.job.id, ev);
                }
              },
              {
                signal: internal.abortController.signal,
                isolateWorkspace: true,
                effort: "medium",
              },
            );

            if (internal.abortController.signal.aborted) return;

            const rawOut = stripWrappingFences(draftRes.text);
            let finalBody = rawOut;
            let finalTag = existingTag;
            let finalReply = item.threadsReply ?? "";

            const firstBrace = rawOut.indexOf("{");
            const lastBrace = rawOut.lastIndexOf("}");
            if (firstBrace !== -1 && lastBrace > firstBrace) {
              try {
                const parsed = JSON.parse(
                  rawOut.slice(firstBrace, lastBrace + 1),
                ) as Record<string, unknown>;
                if (typeof parsed.body === "string" && parsed.body.trim()) {
                  finalBody = parsed.body.trim().replace(/\\n/g, "\n");
                }
                if (
                  !existingTag &&
                  typeof parsed.topicTag === "string" &&
                  parsed.topicTag.trim()
                ) {
                  finalTag = parsed.topicTag.trim().replace(/^#+/, "").slice(0, 50);
                }
                if (typeof parsed.firstReply === "string") {
                  finalReply = parsed.firstReply.trim().replace(/\\n/g, "\n");
                }
              } catch {
                // fallback to raw text
              }
            }

            if (!finalBody.trim()) {
              throw new Error("ИИ вернул пустой текст для Threads");
            }

            let lintResult = null;
            if (linterService) {
              backgroundManager.updateJob(internal.job.id, {
                stage: "Шаг 2/3 · Проверяю правила Threads и стиль...",
                progress: 55,
              });
              lintResult = await linterService.check(finalBody, {
                platform: "threads",
                threadsGoal: nextGoal,
                threadsFormat: nextFormat,
                threadsTopicTag: finalTag,
                threadsReply: finalReply,
              });

              const shouldFix =
                pipeCfg.threadsAutoHumanize !== false &&
                (!lintResult.gatePassed || lintResult.verdict !== "clean");

              if (shouldFix) {
                backgroundManager.updateJob(internal.job.id, {
                  stage: `Шаг 3/3 · Чищу нарушения (${lintResult.errors} err, ${lintResult.warnings} warn)...`,
                  progress: 78,
                });
                const findingsText = lintResult.findings
                  .slice(0, 14)
                  .map(
                    (f) =>
                      `- [${f.kind}] ${f.rule}${f.line ? ` (стр. ${f.line})` : ""}: ${f.context}`,
                  )
                  .join("\n");

                const fixPrompt = buildThreadsPrompt(
                  "humanize",
                  [
                    "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы.",
                    "Исправь ВСЕ замечания проверки стиля и правил Threads ниже.",
                    "Критично: каждый пост (разделённый `---`) обязан уложиться строго в ≤ 480 символов! Убери engagement bait, лишние хэштеги, длинные тире и ИИ-штампы. Сохрани все реальные факты, разделители `---` (или `===`) и живой разговорный голос автора.",
                    "Верни ТОЛЬКО исправленный чистый текст поста/цепочки (без JSON и без ```).",
                    "",
                    "Замечания проверки:",
                    findingsText,
                    "",
                    "Текст для правки:",
                    finalBody,
                  ].join("\n"),
                  {
                    title: nextTitle,
                    threadsGoal: nextGoal,
                    threadsFormat: nextFormat,
                    threadsTopicTag: finalTag,
                  },
                  docs,
                );

                const fixedRes = await agentRegistry.runText("threads", fixPrompt, {
                  signal: internal.abortController.signal,
                  isolateWorkspace: true,
                  effort: "medium",
                });
                if (internal.abortController.signal.aborted) return;

                const cleaned = stripWrappingFences(fixedRes.text);
                if (cleaned) {
                  finalBody = cleaned;
                  lintResult = await linterService.check(finalBody, {
                    platform: "threads",
                    threadsGoal: nextGoal,
                    threadsFormat: nextFormat,
                    threadsTopicTag: finalTag,
                    threadsReply: finalReply,
                  });
                }
              }
            }

            if (internal.abortController.signal.aborted) return;

            const currentItem = planService.getItem(itemId);
            if (currentItem?.body.trim()) {
              planService.saveVersion(itemId, "До сборки", currentItem.body);
            }
            const nextStatus =
              currentItem && currentItem.status === "idea"
                ? "draft"
                : currentItem?.status;
            planService.updateItem(itemId, {
              body: finalBody,
              threadsGoal: nextGoal,
              threadsFormat: nextFormat,
              threadsTopicTag: finalTag,
              threadsReply: finalReply,
              ...(nextStatus ? { status: nextStatus } : {}),
            });
            planService.saveVersion(itemId, "Сборка Threads", finalBody);

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: finalBody,
              threadsTopicTag: finalTag,
              threadsReply: finalReply,
              lintResult,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // 3 Truncation Hooks for Threads feed
  router.post(
    "/threads-hooks",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          sourceText?: unknown;
        };
        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        const item = itemId ? planService.getItem(itemId) : null;
        if (!item) {
          res.status(404).json({ error: "Карточка Threads не найдена" });
          return;
        }
        const sourceText =
          typeof body.sourceText === "string" && body.sourceText.trim()
            ? body.sourceText.trim()
            : item.body.trim() || item.notes.trim();
        if (!sourceText) {
          res.status(400).json({ error: "Сначала добавьте набросок или текст поста" });
          return;
        }

        const internal = backgroundManager.createJob({
          kind: "threads_hooks",
          itemId,
          label: `3 первых строки Threads: ${item.title}`,
          stage: "Придумываю 3 захода до обрезки ленты...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 25 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId, "threads");
            const prompt = buildThreadsPrompt(
              "chat",
              [
                "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы. Верни СТРОГО валидный JSON-массив из 3 объектов.",
                "Придумай ровно 3 разноплановых первых строки (Truncation Hook для ленты Threads, каждая 50–130 символов — чтобы цепляла до кнопки «Ещё»).",
                "Углы: 1) Конкретная цифра/факт из практики; 2) Конструктивный контраст / спорная мысль; 3) Живой эпизод или вопрос в лоб.",
                "Без кликбейта, без «Привет друзья», без engagement bait, без длинных тире и без «не просто X, а Y».",
                `Формат ответа: [{"angle":"Цифра/факт","hook":"готовая 1-я строка (1-2 коротких предложения)","why":"почему остановит скролл и вызовет ответы"}]`,
                "",
                "Материал поста:",
                sourceText,
              ].join("\n"),
              {
                title: item.title,
                threadsGoal: item.threadsGoal,
                threadsFormat: item.threadsFormat,
              },
              docs,
            );

            const resText = await agentRegistry.runText("threads", prompt, {
              signal: internal.abortController.signal,
              isolateWorkspace: true,
              effort: "low",
            });
            if (internal.abortController.signal.aborted) return;

            const raw = stripWrappingFences(resText.text);
            let hooks: HookVariant[] = [];
            const firstBracket = raw.indexOf("[");
            const lastBracket = raw.lastIndexOf("]");
            if (firstBracket !== -1 && lastBracket > firstBracket) {
              try {
                const parsed = JSON.parse(raw.slice(firstBracket, lastBracket + 1));
                if (Array.isArray(parsed)) {
                  hooks = parsed
                    .filter((x) => x && typeof x.hook === "string" && x.hook.trim())
                    .slice(0, 3)
                    .map((x, idx) => ({
                      angle:
                        typeof x.angle === "string" && x.angle.trim()
                          ? x.angle.trim()
                          : `Вариант ${idx + 1}`,
                      hook: String(x.hook).trim(),
                      why: typeof x.why === "string" ? x.why.trim() : "",
                    }));
                }
              } catch {
                // fallback below
              }
            }
            if (hooks.length === 0) {
              hooks = [{ angle: "Вариант 1", hook: raw.slice(0, 220), why: "" }];
            }

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              hooks,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // Inline Quick Refine for Threads (shorten <=500, split chain, livelier, discussion, less promo, clarify, custom)
  router.post(
    "/threads-refine",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          itemId?: unknown;
          currentBody?: unknown;
          mode?: unknown;
          instruction?: unknown;
          answers?: unknown;
        };

        const itemId =
          typeof body.itemId === "string" ? body.itemId.trim() : "";
        const item = itemId ? planService.getItem(itemId) : null;
        if (!item) {
          res.status(404).json({ error: "Карточка Threads не найдена" });
          return;
        }

        const currentBody =
          typeof body.currentBody === "string" ? body.currentBody.trim() : item.body.trim();
        if (!currentBody) {
          res.status(400).json({ error: "Сначала соберите или напишите текст поста" });
          return;
        }

        const mode = typeof body.mode === "string" ? body.mode : "custom";
        const customInstruction =
          typeof body.instruction === "string" ? body.instruction.trim() : "";
        const answers =
          body.answers && typeof body.answers === "object" && !Array.isArray(body.answers)
            ? (body.answers as Record<string, string>)
            : null;

        let taskLabel = "Правка Threads";
        let taskPrompt = customInstruction || "Улучши текст поста для Threads в живом стиле автора.";
        let nextFormat = item.threadsFormat ?? "single";

        if (mode === "shorten") {
          taskLabel = "Уложить в 500 симв.";
          taskPrompt =
            "Ужми текст так, чтобы КАЖДЫЙ пост (или каждый блок между `---`) был строго ≤ 460 символов (лимит Meta 500), сохранив ударную первую строку и все факты.";
        } else if (mode === "to_chain") {
          taskLabel = "Разбить в цепочку";
          nextFormat = "chain";
          taskPrompt =
            "Разбей этот текст на нативную цепочку Threads из 3–5 постов, разделённых строкой `---`. КАЖДЫЙ пост строго ≤ 470 символов. Пост 1 — сильный крючок (без «тред 👇»), дальше по 1 мысли/детали в пост, в финале — живая точка или конкретный вопрос коллегам.";
        } else if (mode === "livelier") {
          taskLabel = "Живее";
          taskPrompt =
            "Очисти текст от канцелярита, длинных тире, ИИ-штампов и engagement bait. Сделай живее и разговорнее, как живую реплику в Threads, строго ≤ 480 символов на каждый пост.";
        } else if (mode === "discussion") {
          taskLabel = "Больше дискуссии";
          taskPrompt =
            "Перестрой пост так, чтобы он сильнее провоцировал содержательные ответы в комментариях (принцип Моссери): острее сформулируй позицию/дилемму и закончи одним конкретным рабочим вопросом по делу (без дежурного «а что думаете вы?»). Строго ≤ 480 символов на пост.";
        } else if (mode === "less_promo") {
          taskLabel = "Убрать рекламность";
          taskPrompt =
            "Убери любую лобовую рекламность, продающие формулировки и внешние ссылки из текста. Перепиши как честный опыт Build in Public 2.0 (история, цифра или компромисс), чтобы пост набирал органику в For You. Строго ≤ 480 символов на пост.";
        } else if (mode === "clarify" && answers) {
          taskLabel = "Закрыть уточнения";
          const pairs = Object.entries(answers)
            .filter(([, v]) => typeof v === "string" && v.trim().length > 0)
            .map(([q, a]) => `- Вопрос «${q}» -> Факт от автора: ${a.trim()}`)
            .join("\n");
          taskPrompt = `Органично вшей факты от автора вместо всех соответствующих меток [уточнить: ...], не ломая ритм и лимит 500 символов на пост:\n${pairs}`;
        }

        const internal = backgroundManager.createJob({
          kind: "threads_refine",
          itemId,
          label: `${taskLabel}: ${item.title}`,
          stage: `${taskLabel}...`,
        });
        backgroundManager.updateJob(internal.job.id, { progress: 20 });

        void (async () => {
          try {
            const docs = buildScopedDocs(item.projectId, itemId, "threads");
            const prompt = buildThreadsPrompt(
              mode === "livelier" ? "humanize" : "chat",
              [
                "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы.",
                taskPrompt,
                "Верни ТОЛЬКО итоговый чистый текст поста/цепочки (без пояснений «Вот правка:» и без ```). Если это цепочка — сохраняй разделитель `---` на отдельной строке.",
                "",
                "Текущий текст:",
                currentBody,
              ].join("\n"),
              {
                title: item.title,
                threadsGoal: item.threadsGoal,
                threadsFormat: nextFormat,
                threadsTopicTag: item.threadsTopicTag,
              },
              docs,
            );

            const resText = await agentRegistry.streamTurn(
              "threads",
              prompt,
              (ev) => {
                if (ev.type === "delta" && ev.text) {
                  backgroundManager.emitStreamEvent(internal.job.id, ev);
                }
              },
              {
                signal: internal.abortController.signal,
                isolateWorkspace: true,
                effort: "medium",
              },
            );
            if (internal.abortController.signal.aborted) return;

            const updatedBody = stripWrappingFences(resText.text);
            if (!updatedBody) throw new Error("ИИ вернул пустой ответ");

            let lintResult = null;
            if (linterService) {
              backgroundManager.updateJob(internal.job.id, {
                stage: "Проверяю правила Threads...",
                progress: 80,
              });
              lintResult = await linterService.check(updatedBody, {
                platform: "threads",
                threadsGoal: item.threadsGoal,
                threadsFormat: nextFormat,
                threadsTopicTag: item.threadsTopicTag,
                threadsReply: item.threadsReply,
              });
            }

            if (internal.abortController.signal.aborted) return;

            planService.saveVersion(itemId, `До: ${taskLabel}`, currentBody);
            planService.updateItem(itemId, {
              body: updatedBody,
              ...(nextFormat !== item.threadsFormat ? { threadsFormat: nextFormat } : {}),
            });
            planService.saveVersion(itemId, taskLabel, updatedBody);

            if (mode === "clarify" && answers && memoryService) {
              const pairs = Object.entries(answers)
                .filter(([, v]) => typeof v === "string" && v.trim().length > 0)
                .map(([question, answer]) => ({ question, answer: answer.trim() }));
              if (pairs.length > 0) {
                memoryService.learnFromClarifications(pairs);
              }
            }

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              resultText: updatedBody,
              lintResult,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  // Reply-First Expert Comment Generator (Mosseri / Matt Navarra growth loop)
  router.post(
    "/threads-replies",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          projectId?: unknown;
          targetPost?: unknown;
          goal?: unknown;
        };
        const targetPost =
          typeof body.targetPost === "string" ? body.targetPost.trim() : "";
        if (!targetPost) {
          res.status(400).json({ error: "Вставьте текст чужого поста из Threads" });
          return;
        }
        const projectId =
          typeof body.projectId === "string" && body.projectId.trim()
            ? body.projectId.trim()
            : DEFAULT_PROJECT_ID;
        const extraGoal = typeof body.goal === "string" ? body.goal.trim() : undefined;

        const internal = backgroundManager.createJob({
          kind: "threads_replies",
          label: "Экспертные ответы Threads",
          stage: "Подбираю 3 живых комментария...",
        });
        backgroundManager.updateJob(internal.job.id, { progress: 25 });

        void (async () => {
          try {
            const docs = buildScopedDocs(projectId, null, "threads");
            const prompt = buildThreadsRepliesPrompt(targetPost, extraGoal, docs);
            const resText = await agentRegistry.runText("threads", prompt, {
              signal: internal.abortController.signal,
              isolateWorkspace: true,
              effort: "low",
            });
            if (internal.abortController.signal.aborted) return;

            const raw = stripWrappingFences(resText.text);
            let replies: ThreadsReplySuggestion[] = [];
            const firstBracket = raw.indexOf("[");
            const lastBracket = raw.lastIndexOf("]");
            if (firstBracket !== -1 && lastBracket > firstBracket) {
              try {
                const parsed = JSON.parse(raw.slice(firstBracket, lastBracket + 1));
                if (Array.isArray(parsed)) {
                  replies = parsed
                    .filter((x) => x && typeof x.reply === "string" && x.reply.trim())
                    .slice(0, 3)
                    .map((x, idx) => ({
                      angle:
                        typeof x.angle === "string" && x.angle.trim()
                          ? x.angle.trim()
                          : `Вариант ${idx + 1}`,
                      reply: String(x.reply).trim(),
                      why: typeof x.why === "string" ? x.why.trim() : "",
                    }));
                }
              } catch {
                // fallback below
              }
            }
            if (replies.length === 0) {
              replies = [{ angle: "Ответ", reply: raw.slice(0, 450), why: "" }];
            }

            backgroundManager.updateJob(internal.job.id, {
              status: "success",
              stage: "Готово",
              progress: 100,
              threadsReplies: replies,
              finishedAt: new Date().toISOString(),
            });
          } catch (err) {
            if (internal.abortController.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            backgroundManager.updateJob(internal.job.id, {
              status: "error",
              stage: "Ошибка",
              error: msg,
              finishedAt: new Date().toISOString(),
            });
          }
        })();

        res.json({ job: { ...internal.job } });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
