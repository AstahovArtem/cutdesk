import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  AgentStreamEvent,
  ChatAttachment,
  ChatScope,
  ContentItem,
  InboxEntry,
  LintResult,
  ProviderStatus,
  ReelProjectDetail,
  ReelProjectSummary,
  ReelRevision,
  StudioSettings,
  Topic,
} from "@studio/shared";
import { createApp, type StudioAppInstance } from "../server/src/app.js";

const __testDir = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT =
  process.env.STUDIO_WORKSPACE_ROOT || path.resolve(__testDir, "../..");
const REAL_PLAN_JS = path.join(WORKSPACE_ROOT, "content-plan", "plan.js");
const REAL_CONFIG_JSON = path.join(
  WORKSPACE_ROOT,
  ".agents",
  "skills",
  "reel-editor",
  "config.json",
);
const CHECK_MJS = path.join(
  WORKSPACE_ROOT,
  ".agents",
  "skills",
  "content-plan",
  "scripts",
  "check.mjs",
);

// Valid 1x1 transparent PNG
const ONE_PX_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

interface MockAgentState {
  shouldThrowStream?: boolean;
  lastRunTextScope?: ChatScope;
  lastRunTextAttachments?: ChatAttachment[];
  nextRunTextResponse?: string;
}

function createMockAgentRegistry(state: MockAgentState) {
  const provider = {
    id: "antigravity-cli",
    name: "Antigravity CLI (Mock)",
    async getStatus(): Promise<ProviderStatus> {
      return {
        id: "antigravity-cli",
        name: "Antigravity CLI (Mock)",
        installed: true,
        binaryPath: "/usr/local/bin/agy-mock",
        version: "0.0.1-test",
        message: "Mock provider ready",
      };
    },
    async testConnection() {
      return { ok: true, message: "Mock connection OK", latencyMs: 12 };
    },
    async runText(prompt: string, opts?: { attachments?: ChatAttachment[] }) {
      state.lastRunTextAttachments = opts?.attachments;
      if (
        Array.isArray((state as { queuedRunTextResponses?: string[] }).queuedRunTextResponses) &&
        (state as { queuedRunTextResponses?: string[] }).queuedRunTextResponses!.length > 0
      ) {
        const text = (state as { queuedRunTextResponses?: string[] }).queuedRunTextResponses!.shift()!;
        return { text, externalSessionId: "ext-mock-queue" };
      }
      if (state.nextRunTextResponse !== undefined) {
        const text = state.nextRunTextResponse;
        state.nextRunTextResponse = undefined;
        return { text, externalSessionId: "ext-mock-run" };
      }
      if (prompt.includes("ParsedIdea")) {
        return {
          text: JSON.stringify([
            {
              title: "Как я тестирую контент-студию через ИИ-агентов",
              type: "tg",
              topicId: "ai-dev",
              role: "for_you",
              format: null,
              summary: "Разбор локального пайплайна без воды",
              draftOrHook: "Сделал себе локальную студию для контента за один вечер.",
              notes: "Проверить цифры по времени",
              pairWith: "reel",
            },
          ]),
          externalSessionId: "ext-mock-inbox",
        };
      }
      return {
        text: JSON.stringify({
          summary: "Сдвинул субтитры ниже и обновил плашку-хук",
          hookTitle: "НОВЫЙ ХУК\nВ ДВЕ СТРОКИ",
          configPatch: {
            captions: { center_y: 1320 },
            fixes: { Куа: "QA" },
          },
        }),
        externalSessionId: "ext-mock-revise",
      };
    },
    async streamTurn(
      _prompt: string,
      onEvent: (ev: AgentStreamEvent) => void,
    ) {
      if (state.shouldThrowStream) {
        throw new Error("Mock provider stream failure");
      }
      if ((state as { nextStreamText?: string }).nextStreamText !== undefined) {
        const text = (state as { nextStreamText?: string }).nextStreamText!;
        (state as { nextStreamText?: string }).nextStreamText = undefined;
        onEvent({ type: "delta", text });
        return { text, externalSessionId: "ext-mock-stream-custom" };
      }
      onEvent({ type: "delta", text: "Привет, " });
      onEvent({ type: "delta", text: "автор!" });
      return {
        text: "Привет, автор!",
        externalSessionId: "ext-mock-stream-1",
      };
    },
  };

  return {
    getActiveProvider() {
      return provider;
    },
    getStatus: () => provider.getStatus(),
    testConnection: () => provider.testConnection(),
    runText: (
      scope: ChatScope,
      prompt: string,
      opts?: { externalSessionId?: string; attachments?: ChatAttachment[] },
    ) => {
      state.lastRunTextScope = scope;
      return provider.runText(prompt, opts);
    },
    streamTurn: (
      _scope: ChatScope,
      prompt: string,
      onEvent: (ev: AgentStreamEvent) => void,
    ) => provider.streamTurn(prompt, onEvent),
  };
}

describe("Cutdeck API Integration Tests", () => {
  let tmpDir: string;
  let dbPath: string;
  let appInstance: StudioAppInstance;
  let server: http.Server;
  let baseUrl: string;
  let realPlanMtimeBefore: number;
  let realConfigMtimeBefore: number;
  const mockState: MockAgentState = {};

  async function api<T>(
    endpoint: string,
    init?: RequestInit,
  ): Promise<{ status: number; headers: Headers; data: T }> {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    const data = (text ? JSON.parse(text) : undefined) as T;
    return { status: res.status, headers: res.headers, data };
  }

  before(async () => {
    process.env.STUDIO_DISABLE_PLAN_EXPORT = "1";
    realPlanMtimeBefore = fs.statSync(REAL_PLAN_JS).mtimeMs;
    realConfigMtimeBefore = fs.statSync(REAL_CONFIG_JSON).mtimeMs;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-qa-api-"));
    dbPath = path.join(tmpDir, "studio-test.db");

    const mockRegistry = createMockAgentRegistry(mockState);
    appInstance = createApp({
      dbPath,
      workspaceRoot: WORKSPACE_ROOT,
      disableAutoPlanExport: true,
      agentRegistryOverride: mockRegistry,
    });

    server = appInstance.app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    appInstance?.close();

    // Safety verification: real workspace files must NEVER be modified by tests
    const realPlanMtimeAfter = fs.statSync(REAL_PLAN_JS).mtimeMs;
    const realConfigMtimeAfter = fs.statSync(REAL_CONFIG_JSON).mtimeMs;
    assert.equal(
      realPlanMtimeAfter,
      realPlanMtimeBefore,
      "SAFETY VIOLATION: real content-plan/plan.js was modified!",
    );
    assert.equal(
      realConfigMtimeAfter,
      realConfigMtimeBefore,
      "SAFETY VIOLATION: real reel-editor/config.json was modified!",
    );

    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("GET /api/health returns ok, temp dbPath, and version", async () => {
    const res = await api<{ ok: boolean; dbPath: string; version: string }>(
      "/api/health",
    );
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.dbPath, dbPath);
    assert.ok(res.data.version.length > 0);
  });

  it("unknown /api route returns JSON 404", async () => {
    const res = await api<{ error: string }>("/api/does-not-exist");
    assert.equal(res.status, 404);
    assert.ok(res.data.error);
  });

  describe("Settings endpoints", () => {
    it("GET /api/settings, PUT /api/settings, GET /api/settings/docs, global-fixes, agent-runs", async () => {
      const getRes = await api<StudioSettings>("/api/settings");
      assert.equal(getRes.status, 200);
      assert.equal(getRes.data.workspaceRoot, WORKSPACE_ROOT);
      assert.equal(getRes.data.aiProvider, "antigravity-cli");

      // Update downloadsDir to a temp directory (never touching ~/Downloads)
      const tempDl = path.join(tmpDir, "downloads-initial");
      fs.mkdirSync(tempDl, { recursive: true });
      const putRes = await api<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          downloadsDir: tempDl,
          agyModel: "test-model-1",
          autoExportPlanJs: false,
        }),
      });
      assert.equal(putRes.status, 200);
      assert.equal(putRes.data.downloadsDir, tempDl);
      assert.equal(putRes.data.agyModel, "test-model-1");
      assert.equal(putRes.data.autoExportPlanJs, false);

      // Workspace docs loaded from real files (read-only)
      const docsRes = await api<{
        geminiMd: string;
        tgStyle: string;
        reelDirector: string;
        reelEditor: string;
      }>("/api/settings/docs");
      assert.equal(docsRes.status, 200);
      assert.ok(
        docsRes.data.geminiMd.length > 50,
        "GEMINI.md should be loaded",
      );
      assert.ok(
        docsRes.data.tgStyle.length > 50,
        "tg-style.md should be loaded",
      );
      assert.ok(
        docsRes.data.reelDirector.length > 50,
        "reel-director SKILL.md should be loaded",
      );
      assert.ok(
        docsRes.data.reelEditor.length > 50,
        "reel-editor SKILL.md should be loaded",
      );

      // Global fixes read from real config.json
      const fixesRes = await api<{
        fixes: Record<string, string>;
        configPath: string;
      }>("/api/settings/global-fixes");
      assert.equal(fixesRes.status, 200);
      assert.equal(typeof fixesRes.data.fixes, "object");
      assert.equal(fixesRes.data.configPath, REAL_CONFIG_JSON);

      // Agent runs endpoint returns array
      const runsRes = await api<unknown[]>("/api/settings/agent-runs");
      assert.equal(runsRes.status, 200);
      assert.ok(Array.isArray(runsRes.data));
    });
  });

  describe("Content Plan CRUD + plan.js import/export", () => {
    let createdTopicId: string;
    let createdItemId: string;

    it("GET /api/plan auto-imported workspace plan.js topics & items", async () => {
      const res = await api<{
        topics: Topic[];
        items: ContentItem[];
        lastSyncedAt: string | null;
      }>("/api/plan");
      assert.equal(res.status, 200);
      assert.ok(res.data.topics.length >= 3, "Should import real topics");
      assert.ok(res.data.items.length >= 5, "Should import real items");
      assert.ok(res.data.lastSyncedAt, "lastSyncedAt should be set");
    });

    it("Topic CRUD: create, patch, delete", async () => {
      const createRes = await api<Topic>("/api/plan/topics", {
        method: "POST",
        body: JSON.stringify({ title: "QA Тема", emoji: "🧪" }),
      });
      assert.equal(createRes.status, 201);
      createdTopicId = createRes.data.id;
      assert.equal(createRes.data.title, "QA Тема");
      assert.equal(createRes.data.emoji, "🧪");

      const patchRes = await api<Topic>(`/api/plan/topics/${createdTopicId}`, {
        method: "PATCH",
        body: JSON.stringify({ title: "QA Тема Обновлённая", sortOrder: 99 }),
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.data.title, "QA Тема Обновлённая");
      assert.equal(patchRes.data.sortOrder, 99);
    });

    it("Item CRUD: create, get, patch, delete", async () => {
      const createRes = await api<ContentItem>("/api/plan/items", {
        method: "POST",
        body: JSON.stringify({
          topicId: createdTopicId,
          type: "tg",
          title: "QA Тестовый пост",
          status: "draft",
          role: "for_you",
          date: "2026-12-15 10:00",
          body: "Черновик тестового поста.",
          notes: "Заметка QA",
        }),
      });
      assert.equal(createRes.status, 201);
      createdItemId = createRes.data.id;
      assert.equal(createRes.data.title, "QA Тестовый пост");
      assert.equal(createRes.data.role, "for_you");

      const getRes = await api<ContentItem>(`/api/plan/items/${createdItemId}`);
      assert.equal(getRes.status, 200);
      assert.equal(getRes.data.id, createdItemId);

      const patchRes = await api<ContentItem>(
        `/api/plan/items/${createdItemId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            status: "scheduled",
            body: "Обновлённый текст поста.",
          }),
        },
      );
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.data.status, "scheduled");
      assert.equal(patchRes.data.body, "Обновлённый текст поста.");
    });

    it("POST /api/plan/export-js exports to temp plan.js passing check.mjs", async () => {
      const tempPlanJs = path.join(tmpDir, "exported-plan.js");
      const setRes = await api<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ planJsPath: tempPlanJs }),
      });
      assert.equal(setRes.status, 200);
      assert.equal(setRes.data.planJsPath, tempPlanJs);

      const exportRes = await api<{
        ok: boolean;
        path: string;
        itemCount: number;
      }>("/api/plan/export-js", { method: "POST" });
      assert.equal(exportRes.status, 200);
      assert.equal(exportRes.data.ok, true);
      assert.equal(exportRes.data.path, tempPlanJs);
      assert.ok(exportRes.data.itemCount > 0);
      assert.ok(fs.existsSync(tempPlanJs), "Temp plan.js file should exist");

      // Verify with real check.mjs script!
      const checkOutput = execFileSync("node", [CHECK_MJS, tempPlanJs], {
        encoding: "utf8",
      });
      assert.match(checkOutput, /OK:\s+\d+\s+items/);

      // Cleanup created test item & topic
      const delItem = await api<{ ok: boolean }>(
        `/api/plan/items/${createdItemId}`,
        { method: "DELETE" },
      );
      assert.equal(delItem.status, 200);
      assert.equal(delItem.data.ok, true);

      const delTopic = await api<{ ok: boolean }>(
        `/api/plan/topics/${createdTopicId}`,
        { method: "DELETE" },
      );
      assert.equal(delTopic.status, 200);
      assert.equal(delTopic.data.ok, true);
    });
  });

  describe("Real Linter (humanizer-ru lint.py)", () => {
    it("flags AI-slop dirty text with gatePassed=false and errors >= 2", async () => {
      const res = await api<LintResult>("/api/linter/check", {
        method: "POST",
        body: JSON.stringify({
          text: "Это не просто тест — это система. Скорость > качества.",
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.gatePassed, false);
      assert.ok(
        res.data.errors >= 2,
        `Expected >= 2 errors, got ${res.data.errors} (raw: ${res.data.rawOutput})`,
      );
      assert.ok(res.data.findings.length >= 2);
    });

    it("passes clean Russian text with gatePassed=true and errors === 0", async () => {
      const res = await api<LintResult>("/api/linter/check", {
        method: "POST",
        body: JSON.stringify({
          text: "Вчера собрали новый билд за 20 минут. Всё работает стабильно.",
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.gatePassed, true);
      assert.equal(res.data.errors, 0);
      assert.equal(res.data.verdict, "clean");
    });

    it("catches Habr moderation violations (complaint title, Telegram self-promo, <cut />, missing code, spaced hyphen)", async () => {
      const badHabrBody = [
        "Меня снова отключили от сервиса, поэтому решил поделиться историей с коллегами.",
        "",
        "<cut />",
        "",
        "## Как всё было устроено",
        "",
        "Речь не про обычный чат, а про целый конвейер задач - всё развалилось за минуту. На бумаге идея выглядела здраво, но на практике всё сломалось. Во-первых, это долго. Во-вторых, неудобно.",
        "",
        "Итог по цифрам получился показательный. У такого подхода есть своя цена. Подробнее о том, как мои проекты уже приносят первые деньги, я регулярно пишу в своём Telegram-канале [@test_channel](https://t.me/test_channel).",
        "",
        "Интересно послушать коллег: а как у вас с этим дела? 🚀",
      ].join("\n");

      const res = await api<LintResult>("/api/linter/check", {
        method: "POST",
        body: JSON.stringify({
          platform: "habr",
          title: "Меня 5 раз забанил Claude: что делать",
          text: badHabrBody,
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.gatePassed, false);
      const rules = new Set(res.data.findings.map((f) => f.rule));
      assert.ok(rules.has("habr-complaint-title"), `Expected habr-complaint-title in ${[...rules]}`);
      assert.ok(rules.has("habr-manual-cut"), `Expected habr-manual-cut in ${[...rules]}`);
      assert.ok(rules.has("habr-tg-selfpromo"), `Expected habr-tg-selfpromo in ${[...rules]}`);
      assert.ok(rules.has("habr-promo-links"), `Expected habr-promo-links in ${[...rules]}`);
      assert.ok(rules.has("habr-emoji-or-scream"), `Expected habr-emoji-or-scream in ${[...rules]}`);
      assert.ok(rules.has("habr-spaced-hyphen"), `Expected habr-spaced-hyphen in ${[...rules]}`);
      assert.ok(rules.has("habr-llm-patterns"), `Expected habr-llm-patterns in ${[...rules]}`);
    });

    it("passes clean Habr technical article with code block, neutral title, and proper typography", async () => {
      const cleanHabrBody = [
        "При переносе агентного контура между клиентами основная проблема обычно скрывается не в промптах, а в привязке скриптов проверки к конкретной CLI-обвязке. Мы столкнулись с тем, что правила ревью и сценарии QA жили внутри конфигурации одного инструмента, поэтому при смене среды половину автоматизации пришлось собирать заново. Ниже разберу структуру репозитория, которая позволила отделить регламенты и скрипты от конкретного клиента и перенести рабочий цикл за два часа.",
        "",
        "## Как устроен независимый слой инструкций",
        "",
        "В основе схемы лежит каталог `agent-core/` прямо в корне репозитория рядом с исходным кодом. В нём хранятся текстовые описания ролей, чек-листы безопасности и ссылки на обычные команды сборки, которые одинаково запускаются разработчиком локально, в CI и любым агентным клиентом. Такой подход снимает привязку к формату конкретного инструмента и позволяет обновлять правила через обычный pull request с историей изменений в Git. За последние полгода мы меняли агентную обвязку дважды, и сам каталог регламентов при этом почти не переписывался.",
        "",
        "Для проверки базы данных на тестовом стенде мы вынесли отдельный скрипт с урезанной учётной записью только на чтение технических таблиц. Доступа к персональным данным пользователей у этой роли нет на уровне прав PostgreSQL, поэтому агент может свободно сверять состояние очередей и миграций без риска утечки. Ниже приведён минимальный шаблон запуска локальной проверки перед отправкой изменений на ревью.",
        "",
        "```bash",
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        "psql \"$QA_READONLY_DSN\" -c \"SELECT status, count(*) FROM job_queue GROUP BY status;\"",
        "pytest tests/integration -q",
        "```",
        "",
        "## Ограничения и адаптация под второй клиент",
        "",
        "Полностью универсальной такую схему назвать нельзя, потому что слой оркестрации субагентов и перехвата команд у каждого инструмента свой. В нашем случае перенос базовых файлов занял около двух часов, а на доводку мелких сценариев ушло ещё 3–4 дня параллельно с обычными задачами спринта. Главное условие стабильности — прогонять одни и те же интеграционные проверки в обоих контурах, чтобы запасной инструмент не устаревал на полке. Если в команде 5–10 разработчиков и часть работает в альтернативном клиенте постоянно, расхождения в инструкциях всплывают сразу на этапе ревью.",
        "",
        "Второй важный момент касается прав доступа и изоляции окружения при запуске автоматических проверок интерфейса. Каждый прогон поднимает отдельный временный профиль браузера с тестовой учётной записью, после чего логи контейнеров собираются обычным bash-скриптом в локальную папку. Даже если полностью отключить ИИ-клиенты, весь этот набор команд продолжает работать вручную через `Makefile`, поэтому процесс сборки и релиза остаётся воспроизводимым в любых условиях.",
      ].join("\n");

      const res = await api<LintResult>("/api/linter/check", {
        method: "POST",
        body: JSON.stringify({
          platform: "habr",
          title: "Как отделить агентные скиллы от одного LLM-клиента: структура репозитория и скрипты QA",
          text: cleanHabrBody,
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(
        res.data.errors,
        0,
        `Expected 0 errors for clean Habr article, got findings: ${JSON.stringify(res.data.findings)}`,
      );
      assert.equal(res.data.gatePassed, true);
    });
  });

  describe("Inbox full lifecycle", () => {
    let entryId: string;
    let promotedItemId: string;

    it("POST /api/inbox -> analyze -> promote -> weekly-plan -> DELETE", async () => {
      const createRes = await api<InboxEntry>("/api/inbox", {
        method: "POST",
        body: JSON.stringify({
          rawText:
            "Сделали локальную студию для контента, надо рассказать про агентов и монтаж.",
          source: "text",
        }),
      });
      assert.equal(createRes.status, 201);
      entryId = createRes.data.id;
      assert.equal(createRes.data.status, "new");

      const analyzeRes = await api<InboxEntry>(
        `/api/inbox/${entryId}/analyze`,
        { method: "POST" },
      );
      assert.equal(analyzeRes.status, 200);
      assert.equal(analyzeRes.data.status, "processed");
      assert.ok(analyzeRes.data.ideas.length >= 1);

      const promoteRes = await api<{ entry: InboxEntry; item: ContentItem }>(
        `/api/inbox/${entryId}/promote`,
        {
          method: "POST",
          body: JSON.stringify({ ideaIndex: 0 }),
        },
      );
      assert.equal(promoteRes.status, 200);
      promotedItemId = promoteRes.data.item.id;
      assert.equal(promoteRes.data.entry.ideas[0].addedItemId, promotedItemId);

      // Verify promoted item exists in /api/plan
      const planRes = await api<{ items: ContentItem[] }>("/api/plan");
      assert.equal(planRes.status, 200);
      assert.ok(
        planRes.data.items.some((i) => i.id === promotedItemId),
        "Promoted item must appear in /api/plan",
      );

      // Weekly plan generation
      const weeklyRes = await api<{ ideas: unknown[]; rawResponse: string }>(
        "/api/inbox/weekly-plan",
        {
          method: "POST",
          body: JSON.stringify({ focus: "Продукт и ИИ-агенты" }),
        },
      );
      assert.equal(weeklyRes.status, 200);
      assert.ok(weeklyRes.data.ideas.length >= 1);
      assert.ok(weeklyRes.data.rawResponse.length > 0);

      // Delete inbox entry
      const delRes = await api<{ ok: boolean }>(`/api/inbox/${entryId}`, {
        method: "DELETE",
      });
      assert.equal(delRes.status, 200);
      assert.equal(delRes.data.ok, true);
    });
  });

  describe("Agent endpoints + SSE stream + error handling", () => {
    it("GET /api/agent/status, POST /api/agent/sessions, SSE stream & SQLite persistence", async () => {
      const statusRes = await api<ProviderStatus>("/api/agent/status");
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.installed, true);

      const sessionRes = await api<{ id: string; scope: string }>(
        "/api/agent/sessions",
        {
          method: "POST",
          body: JSON.stringify({ scope: "tg" }),
        },
      );
      assert.equal(sessionRes.status, 201);
      const sessionId = sessionRes.data.id;

      // Stream message over SSE
      const sseRes = await fetch(
        `${baseUrl}/api/agent/sessions/${sessionId}/message`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: "Напиши короткое приветствие",
            action: "chat",
          }),
        },
      );
      assert.equal(sseRes.status, 200);
      assert.match(
        sseRes.headers.get("content-type") ?? "",
        /text\/event-stream/,
      );

      const rawSse = await sseRes.text();
      const events = rawSse
        .split("\n\n")
        .map((block) => block.trim())
        .filter((block) => block.startsWith("data:"))
        .map((block) =>
          JSON.parse(block.replace(/^data:\s*/, "")),
        ) as Array<AgentStreamEvent & { message?: { content: string } }>;

      assert.ok(
        events.some((e) => e.type === "start"),
        "SSE should emit start event",
      );
      const deltas = events.filter((e) => e.type === "delta");
      assert.equal(deltas.length, 2, "SSE should emit delta chunks");
      const doneEvent = events.find((e) => e.type === "done");
      assert.ok(doneEvent, "SSE should emit done event");
      assert.equal(doneEvent.text, "Привет, автор!");
      assert.equal(doneEvent.message?.content, "Привет, автор!");

      // Verify messages saved in SQLite via GET /api/agent/sessions
      const listRes = await api<
        Array<{ id: string; messages: Array<{ role: string; content: string }> }>
      >("/api/agent/sessions?scope=tg");
      assert.equal(listRes.status, 200);
      const found = listRes.data.find((s) => s.id === sessionId);
      assert.ok(found, "Session should be persisted");
      assert.equal(found.messages.length, 2);
      assert.equal(found.messages[0].role, "user");
      assert.equal(found.messages[1].role, "assistant");
      assert.equal(found.messages[1].content, "Привет, автор!");

      // Error handling on SSE stream when provider throws
      mockState.shouldThrowStream = true;
      try {
        const errSseRes = await fetch(
          `${baseUrl}/api/agent/sessions/${sessionId}/message`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: "Симулируй ошибку" }),
          },
        );
        assert.equal(errSseRes.status, 200);
        const errRaw = await errSseRes.text();
        assert.match(errRaw, /"type":"error"/);
        assert.match(errRaw, /Mock provider stream failure/);
      } finally {
        mockState.shouldThrowStream = false;
      }

      // Validation error on empty content
      const badMsgRes = await api<{ error: string }>(
        `/api/agent/sessions/${sessionId}/message`,
        {
          method: "POST",
          body: JSON.stringify({ content: "   " }),
        },
      );
      assert.equal(badMsgRes.status, 400);
    });
  });

  describe("Reels endpoints (read-only real + isolated temp write tests)", () => {
    it("Read-only against real reelsDir: list, detail, Range 206 video stream, sheet JPEG", async () => {
      const listRes = await api<ReelProjectSummary[]>("/api/reels");
      assert.equal(listRes.status, 200);
      assert.ok(
        listRes.data.some((p) => p.slug === "2026-11-26-csharp"),
        "Should discover real 2026-11-26-csharp folder",
      );

      const detailRes = await api<ReelProjectDetail>(
        "/api/reels/2026-11-26-csharp",
      );
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.data.slug, "2026-11-26-csharp");
      assert.equal(detailRes.data.hasOutput, true);
      assert.ok(detailRes.data.transcript, "Transcript should be loaded");
      assert.ok(
        detailRes.data.transcript.segments.length > 0,
        "Transcript should have segments",
      );
      assert.ok(
        detailRes.data.mergedConfig &&
          typeof detailRes.data.mergedConfig === "object",
        "mergedConfig should be present",
      );

      // HTTP Range 206 video stream
      const rangeRes = await fetch(
        `${baseUrl}/api/reels/2026-11-26-csharp/media/output`,
        { headers: { Range: "bytes=0-1023" } },
      );
      assert.equal(rangeRes.status, 206);
      assert.match(
        rangeRes.headers.get("content-range") ?? "",
        /^bytes 0-1023\/\d+$/,
      );
      assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
      const buf = Buffer.from(await rangeRes.arrayBuffer());
      assert.equal(buf.length, 1024);

      // Contact sheet JPEG
      const sheetRes = await fetch(
        `${baseUrl}/api/reels/2026-11-26-csharp/media/sheet`,
      );
      assert.equal(sheetRes.status, 200);
      assert.equal(sheetRes.headers.get("content-type"), "image/jpeg");
      const sheetBuf = Buffer.from(await sheetRes.arrayBuffer());
      assert.ok(sheetBuf.length > 1000, "Sheet JPEG should have real bytes");
    });

    it("Write tests against temp reelsDir + temp downloadsDir: intake scan/import, config, accept, revise", async () => {
      const tempReelsDir = path.join(tmpDir, "reels");
      const tempDownloadsDir = path.join(tmpDir, "downloads");
      fs.mkdirSync(tempReelsDir, { recursive: true });
      fs.mkdirSync(tempDownloadsDir, { recursive: true });

      const dummyVideoPath = path.join(tempDownloadsDir, "IMG_QA_TEST.mov");
      fs.writeFileSync(dummyVideoPath, Buffer.alloc(4096, 0x42));

      // Point settings to isolated temp directories
      const setRes = await api<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          reelsDir: tempReelsDir,
          downloadsDir: tempDownloadsDir,
        }),
      });
      assert.equal(setRes.status, 200);

      // Create a reel item in plan to link against
      const planRes = await api<{ topics: Topic[] }>("/api/plan");
      const topicId = planRes.data.topics[0].id;
      const reelItemRes = await api<ContentItem>("/api/plan/items", {
        method: "POST",
        body: JSON.stringify({
          topicId,
          type: "reel",
          title: "QA Тестовый рилс для монтажа",
          status: "script",
          format: "story",
        }),
      });
      assert.equal(reelItemRes.status, 201);
      const reelItemId = reelItemRes.data.id;

      // 1. Scan intake detects dummy .mov
      const scanRes = await api<{
        candidates: Array<{ fileName: string; filePath: string }>;
      }>("/api/reels/intake/scan");
      assert.equal(scanRes.status, 200);
      const dummyCandidate = scanRes.data.candidates.find(
        (c) => c.fileName === "IMG_QA_TEST.mov",
      );
      assert.ok(dummyCandidate, "Intake scan should detect IMG_QA_TEST.mov");

      // 2. Import dummy .mov and link to reel item
      const importRes = await api<ReelProjectDetail>(
        "/api/reels/intake/import",
        {
          method: "POST",
          body: JSON.stringify({
            filePath: dummyVideoPath,
            itemId: reelItemId,
            slug: "2026-12-03-qa-montage",
            copyMode: "copy",
          }),
        },
      );
      assert.equal(importRes.status, 201);
      assert.equal(importRes.data.slug, "2026-12-03-qa-montage");
      assert.equal(importRes.data.itemId, reelItemId);
      assert.ok(importRes.data.sourceVideos.includes("IMG_QA_TEST.mov"));

      // 3. PUT /api/reels/:slug/config persists reel.json
      const cfgRes = await api<ReelProjectDetail>(
        "/api/reels/2026-12-03-qa-montage/config",
        {
          method: "PUT",
          body: JSON.stringify({
            localConfig: {
              zoom: { punch: 1.2 },
              cut: { min_silence: 0.45 },
            },
            hookTitle: "ПЕРВЫЙ ХУК",
          }),
        },
      );
      assert.equal(cfgRes.status, 200);
      assert.equal(cfgRes.data.localConfig.zoom?.punch, 1.2);
      assert.equal(cfgRes.data.hookTitle, "ПЕРВЫЙ ХУК");
      const savedReelJson = JSON.parse(
        fs.readFileSync(
          path.join(tempReelsDir, "2026-12-03-qa-montage", "reel.json"),
          "utf8",
        ),
      );
      assert.equal(savedReelJson.zoom.punch, 1.2);

      // 4. POST /api/reels/:slug/accept sets linked item status to "edited"
      const acceptRes = await api<ReelProjectDetail>(
        "/api/reels/2026-12-03-qa-montage/accept",
        { method: "POST" },
      );
      assert.equal(acceptRes.status, 200);
      assert.equal(acceptRes.data.itemStatus, "edited");

      // 5. POST /api/reels/:slug/revise with 1x1 PNG screenshot + mock agent
      const reviseRes = await api<{
        revision: ReelRevision;
        job: unknown;
        detail: ReelProjectDetail;
      }>("/api/reels/2026-12-03-qa-montage/revise", {
        method: "POST",
        body: JSON.stringify({
          feedbackText: "Опусти субтитры ниже и замени Куа на QA",
          screenshotDataUrl: ONE_PX_PNG_DATA_URL,
          autoRerender: false,
        }),
      });
      assert.equal(reviseRes.status, 200);
      assert.equal(reviseRes.data.revision.status, "applied");
      assert.equal(
        reviseRes.data.revision.aiSummary,
        "Сдвинул субтитры ниже и обновил плашку-хук",
      );
      assert.ok(
        reviseRes.data.revision.screenshotPath?.startsWith(".revisions/"),
        "Screenshot should be stored in .revisions/",
      );
      const screenshotDiskPath = path.join(
        tempReelsDir,
        "2026-12-03-qa-montage",
        reviseRes.data.revision.screenshotPath!,
      );
      assert.ok(
        fs.existsSync(screenshotDiskPath),
        "Saved revision screenshot must exist on disk",
      );

      // Verify configPatch merged into reel.json (preserving previous zoom.punch!)
      const patchedReelJson = JSON.parse(
        fs.readFileSync(
          path.join(tempReelsDir, "2026-12-03-qa-montage", "reel.json"),
          "utf8",
        ),
      );
      assert.equal(patchedReelJson.zoom.punch, 1.2);
      assert.equal(patchedReelJson.captions.center_y, 1320);
      assert.equal(patchedReelJson.fixes["Куа"], "QA");

      // Verify hookTitle updated & revision stored in SQLite
      assert.equal(reviseRes.data.detail.hookTitle, "НОВЫЙ ХУК\nВ ДВЕ СТРОКИ");
      assert.ok(
        reviseRes.data.detail.revisions.some(
          (r) => r.id === reviseRes.data.revision.id,
        ),
        "Revision must be saved in SQLite reel_revisions",
      );

      // Verify revision screenshot can be fetched via media endpoint
      const revImgName = path.basename(reviseRes.data.revision.screenshotPath!);
      const revImgRes = await fetch(
        `${baseUrl}/api/reels/2026-12-03-qa-montage/media/revision?file=${encodeURIComponent(revImgName)}`,
      );
      assert.equal(revImgRes.status, 200);
      assert.equal(revImgRes.headers.get("content-type"), "image/png");

      // Edge-case security & validation checks
      const traversalRes = await api<{ error: string }>(
        "/api/reels/..%2F..%2Fetc",
      );
      assert.equal(traversalRes.status, 400);

      const badScreenshotRes = await api<{ error: string }>(
        "/api/reels/2026-12-03-qa-montage/revise",
        {
          method: "POST",
          body: JSON.stringify({
            feedbackText: "Test invalid image",
            screenshotDataUrl: "not-a-valid-data-url",
          }),
        },
      );
      assert.equal(badScreenshotRes.status, 400);

      // Isolated global-fixes PUT test using a temp config.json (never touches real config.json)
      const tempConfigPath = path.join(tmpDir, "temp-reel-config.json");
      fs.writeFileSync(
        tempConfigPath,
        JSON.stringify({ language: "ru", fixes: { Катдек: "Cutdeck" } }),
        "utf8",
      );
      await api<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ reelConfigPath: tempConfigPath }),
      });
      const putFixesRes = await api<{ fixes: Record<string, string> }>(
        "/api/settings/global-fixes",
        {
          method: "PUT",
          body: JSON.stringify({ fixes: { Куа: "QA", Гидхаб: "GitHub" } }),
        },
      );
      assert.equal(putFixesRes.status, 200);
      assert.equal(putFixesRes.data.fixes["Куа"], "QA");
      const persistedConfig = JSON.parse(
        fs.readFileSync(tempConfigPath, "utf8"),
      );
      assert.equal(persistedConfig.language, "ru");
      assert.equal(persistedConfig.fixes["Гидхаб"], "GitHub");
    });
  });

  describe("Post versions, editable Pipeline settings & Background AI pipelines", () => {
    async function pollJob(jobId: string, timeoutMs = 5000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const res = await api<{
          id: string;
          status: string;
          resultText?: string;
          resultItemId?: string;
          hookTitle?: string;
          cheatSheet?: string;
          error?: string;
        }>(`/api/agent/jobs/${jobId}`);
        if (res.status === 200 && res.data.status !== "running") {
          return res.data;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error(`Job ${jobId} did not finish within ${timeoutMs}ms`);
    }

    it("GET/PUT /api/settings/pipeline saves custom prompt steps", async () => {
      const getRes = await api<{
        tgAutoHumanize: boolean;
        tgTargetWordsForYou: string;
        tgTargetWordsDiary: string;
        tgExtraPrompt: string;
        inboxExtraPrompt: string;
      }>("/api/settings/pipeline");
      assert.equal(getRes.status, 200);
      assert.equal(typeof getRes.data.tgAutoHumanize, "boolean");
      assert.ok(getRes.data.tgTargetWordsForYou.length > 0);

      const putRes = await api<{
        tgAutoHumanize: boolean;
        tgExtraPrompt: string;
      }>("/api/settings/pipeline", {
        method: "PUT",
        body: JSON.stringify({
          tgExtraPrompt: "Собери короткий живой пост без воды.",
          tgAutoHumanize: false,
        }),
      });
      assert.equal(putRes.status, 200);
      assert.equal(
        putRes.data.tgExtraPrompt,
        "Собери короткий живой пост без воды.",
      );
      assert.equal(putRes.data.tgAutoHumanize, false);
    });

    it("Versions snapshot + restore, reel-script-pipeline, and TG <-> Reel repurpose", async () => {
      const planRes = await api<{ topics: Topic[] }>("/api/plan");
      const topicId = planRes.data.topics[0].id;

      // 1. Create a TG item and test manual snapshot + restore
      const tgCreate = await api<ContentItem>("/api/plan/items", {
        method: "POST",
        body: JSON.stringify({
          topicId,
          type: "tg",
          title: "QA Конвейер пост",
          status: "draft",
          role: "for_you",
          body: "Первая версия текста поста.",
          notes: "Идея про конвейер контента",
        }),
      });
      assert.equal(tgCreate.status, 201);
      const tgId = tgCreate.data.id;

      const snapRes = await api<{
        version: { id: string; body: string };
        versions: Array<{ id: string }>;
      }>(`/api/plan/items/${tgId}/versions`, {
        method: "POST",
        body: JSON.stringify({ label: "Снимок v1", body: "Первая версия текста поста." }),
      });
      assert.equal(snapRes.status, 201);
      const v1Id = snapRes.data.version.id;

      await api<ContentItem>(`/api/plan/items/${tgId}`, {
        method: "PATCH",
        body: JSON.stringify({ body: "Испорченный черновик" }),
      });

      const restoreRes = await api<{ item: ContentItem }>(
        `/api/plan/items/${tgId}/versions/${v1Id}/restore`,
        { method: "POST" },
      );
      assert.equal(restoreRes.status, 200);
      assert.equal(restoreRes.data.item.body, "Первая версия текста поста.");

      // 2. Repurpose TG post -> linked Reel script with funnel goal + 3-layer hook (background job)
      mockState.nextRunTextResponse = JSON.stringify({
        title: "Конвейер за один вечер",
        series: "Стартап по вечерам",
        script: "Вчера пересобрал свой конвейер контента. Теперь одна мысль превращается в пост и рилс за пять минут.",
        hookTitle: "КОНВЕЙЕР КОНТЕНТА\nЗА 5 МИНУТ",
        shotNotes: "0-3с: экран Cutdeck + кружок с лицом\n10-20с: клик по вырезкам в транскрипте",
        caption: "Все серии про свой софт в профиле",
        cheatSheet: "1. Проблема\n2. Конвейер\n3. Результат",
      });
      const repRes = await api<{ item: ContentItem; job: { id: string } }>(
        "/api/agent/repurpose",
        {
          method: "POST",
          body: JSON.stringify({
            itemId: tgId,
            targetType: "reel",
            reelGoal: "trust",
          }),
        },
      );
      assert.equal(repRes.status, 201);
      assert.equal(repRes.data.item.type, "reel");
      assert.equal(repRes.data.item.reelGoal, "trust");
      assert.equal(repRes.data.item.relatedItemId, tgId);

      const repJob = await pollJob(repRes.data.job.id);
      assert.equal(repJob.status, "success", `Repurpose failed: ${repJob.error}`);
      assert.equal(repJob.resultItemId, repRes.data.item.id);
      assert.equal(repJob.hookTitle, "КОНВЕЙЕР КОНТЕНТА\nЗА 5 МИНУТ");

      // Verify bidirectional link on original TG post
      const tgAfter = await api<ContentItem>(`/api/plan/items/${tgId}`);
      assert.equal(tgAfter.data.relatedItemId, repRes.data.item.id);

      // Verify reel script pipeline updates body, hookTitle, cheatSheet, shotNotes, caption, reelGoal, series & saves version
      mockState.nextRunTextResponse = JSON.stringify({
        script: "Обновлённый устный сценарий без воды. Сразу к делу и фактам.",
        hookTitle: "БЕЗ ВОДЫ\nИ КАНЦЕЛЯРИТА",
        shotNotes: "0-3с: старт с телефона в руках\n12-25с: скрин метрик",
        caption: "А вы бы стали так делать? Все серии в профиле",
        cheatSheet: "1. Заход\n2. Факт\n3. Вывод",
      });
      const scriptPipe = await api<{ job: { id: string } }>(
        "/api/agent/reel-script-pipeline",
        {
          method: "POST",
          body: JSON.stringify({
            itemId: repRes.data.item.id,
            ideaText: "Рассказать как работает конвейер без воды",
            format: "skit",
            reelGoal: "reach",
            series: "IT-жиза",
          }),
        },
      );
      assert.equal(scriptPipe.status, 200);
      const scriptJob = await pollJob(scriptPipe.data.job.id);
      assert.equal(scriptJob.status, "success", `Script pipeline failed: ${scriptJob.error}`);

      const reelAfter = await api<ContentItem>(`/api/plan/items/${repRes.data.item.id}`);
      assert.equal(
        reelAfter.data.body,
        "Обновлённый устный сценарий без воды. Сразу к делу и фактам.",
      );
      assert.equal(reelAfter.data.hookTitle, "БЕЗ ВОДЫ\nИ КАНЦЕЛЯРИТА");
      assert.equal(reelAfter.data.cheatSheet, "1. Заход\n2. Факт\n3. Вывод");
      assert.equal(reelAfter.data.format, "skit");
      assert.equal(reelAfter.data.reelGoal, "reach");
      assert.equal(reelAfter.data.series, "IT-жиза");
      assert.equal(reelAfter.data.shotNotes, "0-3с: старт с телефона в руках\n12-25с: скрин метрик");
      assert.equal(reelAfter.data.caption, "А вы бы стали так делать? Все серии в профиле");

      // Verify deleting the TG item clears dangling relatedItemId on the linked Reel
      const delTg = await api<{ ok: boolean }>(`/api/plan/items/${tgId}`, {
        method: "DELETE",
      });
      assert.equal(delTg.status, 200);
      const reelAfterDelete = await api<ContentItem>(`/api/plan/items/${repRes.data.item.id}`);
      assert.equal(reelAfterDelete.data.relatedItemId, null);

      const reelVersions = await api<Array<{ id: string; label: string }>>(
        `/api/plan/items/${repRes.data.item.id}/versions`,
      );
      assert.equal(reelVersions.status, 200);
      assert.ok(reelVersions.data.length >= 2, "Should save versions before/after pipeline");
    });
  });

  describe("Articles (Habr & VC.ru) + Screenshot Assets + Background Pipeline", () => {
    it("creates article, uploads screenshot asset, updates caption, runs article pipeline & serves image", async () => {
      const planRes = await api<{ topics: Array<{ id: string }> }>("/api/plan");
      const topicId = planRes.data.topics[0]?.id;
      assert.ok(topicId);

      // Create Habr article
      const createRes = await api<ContentItem>("/api/plan/items", {
        method: "POST",
        body: JSON.stringify({
          title: "QA Статья на Habr про маскирование ПДн",
          type: "article",
          topicId,
          status: "idea",
          platform: "habr",
          articleGoal: "case",
          hubs: "Информационная безопасность, Искусственный интеллект",
          notes: "Рассказать про архитектуру прокси-слоя и регулярки для ПДн.",
        }),
      });
      assert.equal(createRes.status, 201);
      assert.equal(createRes.data.type, "article");
      assert.equal(createRes.data.platform, "habr");
      assert.equal(createRes.data.articleGoal, "case");
      const articleId = createRes.data.id;

      // Upload 1x1 PNG screenshot
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      );
      const form = new FormData();
      form.append("files", new Blob([pngBytes], { type: "image/png" }), "pdn-screen.png");
      form.append("caption", "Экран маскирования ПДн в продукте");

      const uploadResp = await fetch(
        `${baseUrl}/api/articles/${encodeURIComponent(articleId)}/assets`,
        { method: "POST", body: form },
      );
      assert.equal(uploadResp.status, 201);
      const uploadJson = (await uploadResp.json()) as {
        added: Array<{ id: string; fileName: string; caption: string; url: string }>;
        assets: Array<{ id: string; fileName: string; caption: string; url: string }>;
      };
      assert.equal(uploadJson.added.length, 1);
      assert.equal(uploadJson.added[0].caption, "Экран маскирования ПДн в продукте");
      const asset = uploadJson.added[0];

      // Serve uploaded file
      const fileResp = await fetch(`${baseUrl}${asset.url}`);
      assert.equal(fileResp.status, 200);
      assert.match(fileResp.headers.get("content-type") || "", /image\/png/);

      // Update asset caption
      const capRes = await api<{ caption: string }>(
        `/api/articles/${encodeURIComponent(articleId)}/assets/${encodeURIComponent(asset.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ caption: "Схема маскирования ПДн до отправки в LLM" }),
        },
      );
      assert.equal(capRes.status, 200);
      assert.equal(capRes.data.caption, "Схема маскирования ПДн до отправки в LLM");

      // Run background article pipeline (valid Habr article without <cut />, with code block & screenshot)
      const filler =
        "Мы внедрили прокси-слой перед внешними языковыми моделями, чтобы все реквизиты, фамилии, телефоны и номера счетов заменялись детерминированными токенами до выхода запроса из корпоративного контура. Обратная подстановка выполняется уже на ответе модели внутри внутренней сети компании, поэтому чувствительные данные клиентов не покидают периметр и не попадают в сторонние логи. В статье ниже разобраны правила детекции, порядок прогона регулярных выражений, кэширование словаря замен на время сессии и типовые ложные срабатывания на нестандартных договорах. После двух недель обкатки на реальных документах мы сократили число пропусков до минимума и оставили возможность быстро расширять словарь масок через обычную конфигурацию в репозитории. ";
      (mockState as { nextStreamText?: string }).nextStreamText = `${filler.repeat(4)}\n\n## Архитектура\n\n${filler}\n\n![Схема маскирования](asset:${asset.fileName})\n\n\`\`\`python\ndef mask_phone(text: str) -> str:\n    return PHONE_RE.sub("[PHONE]", text)\n\`\`\`\n\n${filler}`;
      const pipeRes = await api<{ job: { id: string } }>("/api/agent/article-pipeline", {
        method: "POST",
        body: JSON.stringify({
          itemId: articleId,
          platform: "habr",
          articleGoal: "case",
        }),
      });
      assert.equal(pipeRes.status, 200);

      let job = (await api<{ status: string; resultText?: string; error?: string }>(`/api/agent/jobs/${pipeRes.data.job.id}`)).data;
      const deadline = Date.now() + 10_000;
      while (job.status === "running" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 80));
        job = (await api<{ status: string; resultText?: string; error?: string }>(`/api/agent/jobs/${pipeRes.data.job.id}`)).data;
      }
      assert.equal(job.status, "success", `Article pipeline failed: ${job.error}`);

      const updatedArticle = await api<ContentItem>(`/api/plan/items/${articleId}`);
      assert.equal(updatedArticle.data.status, "draft");
      assert.ok(updatedArticle.data.body.includes(`asset:${asset.fileName}`));

      // Generate Habr publishMeta via /api/agent/article-publish-meta
      mockState.nextRunTextResponse = JSON.stringify({
        language: "ru",
        audience: "Информационная безопасность",
        hubs: "Информационная безопасность, Искусственный интеллект, Разработка",
        keywords: "пдн, маскирование, llm, chatgpt, безопасность",
        pubFormat: "case",
        difficulty: "medium",
        isTranslation: false,
        leadText: "Сотрудники кидают договоры с ФИО и телефонами в ChatGPT. Рассказываю, как мы закрыли это автоматическим маскированием ПДн.",
        readMoreText: "Читать разбор",
        coverHint: "Схема маскирования ПДн",
      });
      const metaRes = await api<{ job: { id: string } }>("/api/agent/article-publish-meta", {
        method: "POST",
        body: JSON.stringify({ itemId: articleId, platform: "habr" }),
      });
      assert.equal(metaRes.status, 200);
      let metaJob = (await api<{ status: string; error?: string }>(`/api/agent/jobs/${metaRes.data.job.id}`)).data;
      const metaDeadline = Date.now() + 10_000;
      while (metaJob.status === "running" && Date.now() < metaDeadline) {
        await new Promise((r) => setTimeout(r, 80));
        metaJob = (await api<{ status: string; error?: string }>(`/api/agent/jobs/${metaRes.data.job.id}`)).data;
      }
      assert.equal(metaJob.status, "success", `Publish meta failed: ${metaJob.error}`);

      const articleWithMeta = await api<ContentItem>(`/api/plan/items/${articleId}`);
      assert.equal(articleWithMeta.data.publishMeta?.audience, "Информационная безопасность");
      assert.equal(articleWithMeta.data.publishMeta?.pubFormat, "case");
      assert.equal(articleWithMeta.data.publishMeta?.difficulty, "medium");
      assert.equal(articleWithMeta.data.publishMeta?.readMoreText, "Читать разбор");

      // Test moderation status for Habr
      const modPatch = await api<ContentItem>(`/api/plan/items/${articleId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "moderation" }),
      });
      assert.equal(modPatch.status, 200);
      assert.equal(modPatch.data.status, "moderation");

      // Test standalone Illustration Agent with 2-round review loop + real Chromium HTML->PNG render
      const queuedResponses = [
        // 1. Planner
        JSON.stringify([
          {
            slug: "pdn-flow",
            title: "Контур маскирования ПДн",
            caption: "Схема прокси-слоя маскирования ПДн",
            brief: "Показать 3 шага: запрос -> маскирование -> LLM",
            insertAfterHeading: "Архитектура",
            isCover: true,
          },
        ]),
        // 2. Illustrator Round 1
        "<!doctype html><html lang='ru'><body style='width:1400px;padding:32px;background:#F8FAFC;font-family:sans-serif'><h1>Схема ПДн v1</h1></body></html>",
        // 3. Reviewer Round 1 -> reject (triggers Round 2!)
        JSON.stringify({
          approved: false,
          score: 5,
          issues: ["Слишком пустой макет"],
          fixInstructions: "Добавить 3 блока шагов",
        }),
        // 4. Illustrator Round 2
        "<!doctype html><html lang='ru'><body style='width:1400px;box-sizing:border-box;padding:32px;background:#F8FAFC;font-family:sans-serif'><h1>Схема ПДн v2</h1><div style='display:flex;gap:16px'><div>1. Запрос</div><div>2. Маскирование</div><div>3. LLM</div></div></body></html>",
        // 5. Reviewer Round 2 -> approve
        JSON.stringify({
          approved: true,
          score: 9,
          issues: [],
          fixInstructions: "",
        }),
      ];
      (mockState as { queuedRunTextResponses?: string[] }).queuedRunTextResponses = queuedResponses;

      const illusRes = await api<{ job: { id: string } }>("/api/agent/article-illustrations", {
        method: "POST",
        body: JSON.stringify({ itemId: articleId, maxRounds: 3, maxImages: 1 }),
      });
      assert.equal(illusRes.status, 200);

      let illusJob = (await api<{ status: string; stage: string; error?: string }>(`/api/agent/jobs/${illusRes.data.job.id}`)).data;
      const illusDeadline = Date.now() + 25_000;
      while (illusJob.status === "running" && Date.now() < illusDeadline) {
        await new Promise((r) => setTimeout(r, 150));
        illusJob = (await api<{ status: string; stage: string; error?: string }>(`/api/agent/jobs/${illusRes.data.job.id}`)).data;
      }
      assert.equal(illusJob.status, "success", `Illustrations failed: ${illusJob.error}`);
      assert.equal(queuedResponses.length, 0, "Should have executed 2 full illustrator+reviewer rounds");

      const assetsAfter = await api<{ assets: Array<{ fileName: string; sizeBytes: number }> }>(
        `/api/articles/${encodeURIComponent(articleId)}/assets`,
      );
      const genAsset = assetsAfter.data.assets.find((a) => a.fileName.includes("pdn-flow"));
      assert.ok(genAsset, "Generated PNG illustration should be saved in article_assets");
      assert.ok(genAsset.sizeBytes > 1000, "Generated PNG should be a real rendered image");

      const articleWithIllus = await api<ContentItem>(`/api/plan/items/${articleId}`);
      assert.ok(articleWithIllus.data.body.includes(`asset:${genAsset.fileName}`));

      // Delete first uploaded asset (generated illustration remains) & article
      const delAsset = await api<{ ok: boolean; assets: unknown[] }>(
        `/api/articles/${encodeURIComponent(articleId)}/assets/${encodeURIComponent(asset.id)}`,
        { method: "DELETE" },
      );
      assert.equal(delAsset.status, 200);
      assert.equal(delAsset.data.assets.length, 1);

      const delArt = await api<{ ok: boolean }>(`/api/plan/items/${articleId}`, {
        method: "DELETE",
      });
      assert.equal(delArt.status, 200);
    });
  });

  describe("Publisher (status & VC.ru Markdown -> blocks conversion)", () => {
    it("GET /api/publisher/status and POST /api/publisher/vc/preview-blocks parse tables without <br> gluing", async () => {
      const statusRes = await api<{
        platforms: Record<string, { connected: boolean; supported: boolean }>;
        busy: boolean;
      }>("/api/publisher/status");
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.platforms.vc.supported, true);
      assert.equal(statusRes.data.busy, false);

      const sampleMd = [
        "Лид-абзац с [ссылкой](https://example.com).",
        "",
        "## Сравнение",
        "",
        "| Параметр | Подписки | Pay-as-you-go |",
        "| --- | --- | --- |",
        "| Стоимость | $400/мес | 20 000 ₽ |",
        "| Неактивные | $20 | 0 ₽ |",
        "",
        "1. Первый шаг",
        "2. Второй шаг",
      ].join("\n");

      const previewRes = await api<{
        blocks: Array<{ type: string; html?: string; items?: Array<{ html: string; text: string }> }>;
      }>("/api/publisher/vc/preview-blocks", {
        method: "POST",
        body: JSON.stringify({ body: sampleMd }),
      });
      assert.equal(previewRes.status, 200);
      const blocks = previewRes.data.blocks;
      assert.equal(blocks[0].type, "p");
      assert.ok(blocks[0].html?.includes('href="https://example.com"'));
      assert.equal(blocks[1].type, "h2");
      assert.equal(blocks[2].type, "ul");
      assert.equal(blocks[2].items?.length, 2);
      assert.ok(!blocks[2].items![0].html.includes("<br>"), "Must not emit <br> inside VC.ru <li>");
      assert.ok(blocks[2].items![0].text.includes("Стоимость: Подписки"));
      assert.equal(blocks[3].type, "ol");
      assert.equal(blocks[3].items?.length, 2);
    });
  });

  describe("Author Memory (CRUD, auto-learning & prompt injection)", () => {
    it("supports manual CRUD, auto-extracts reusable facts from clarifications, and injects into workspace docs", async () => {
      // Manual add
      const created = await api<{ item: { id: string; key: string; value: string }; items: unknown[] }>(
        "/api/memory",
        {
          method: "POST",
          body: JSON.stringify({
            category: "contacts",
            key: "Сайт продукта",
            value: "https://example.com",
          }),
        },
      );
      assert.equal(created.status, 201);
      assert.equal(created.data.item.key, "Сайт продукта");

      // Auto-learn from clarifications via /api/memory/extract
      const extracted = await api<{
        saved: Array<{ id: string; key: string; value: string; source: string }>;
        items: Array<{ id: string; key: string; value: string }>;
      }>("/api/memory/extract", {
        method: "POST",
        body: JSON.stringify({
          backgroundAi: false,
          clarifications: [
            { question: "Ссылка на твой Telegram-канал", answer: "@example_channel" },
            { question: "Личный Telegram для связи", answer: "@example_author" },
          ],
        }),
      });
      assert.equal(extracted.status, 200);
      assert.equal(extracted.data.saved.length, 2);
      assert.equal(extracted.data.saved[0].source, "auto");

      // Edit existing memory item (simulates user changing nick in Settings)
      const tgItem = extracted.data.saved.find((m) => m.key === "Telegram-канал");
      assert.ok(tgItem);
      const patched = await api<{ item: { value: string; source: string } }>(
        `/api/memory/${encodeURIComponent(tgItem.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ value: "@example_channel (https://t.me/example_channel)" }),
        },
      );
      assert.equal(patched.status, 200);
      assert.equal(patched.data.item.source, "manual");

      // Verify /api/settings/docs includes authorMemory automatically
      const docsRes = await api<{ authorMemory?: string }>("/api/settings/docs");
      assert.equal(docsRes.status, 200);
      assert.ok(docsRes.data.authorMemory?.includes("@example_channel"));
      assert.ok(docsRes.data.authorMemory?.includes("https://example.com"));

      // Delete created item
      const delRes = await api<{ ok: boolean }>(`/api/memory/${encodeURIComponent(created.data.item.id)}`, {
        method: "DELETE",
      });
      assert.equal(delRes.status, 200);
    });
  });

  describe("Codex CLI provider settings & JSONL parser", () => {
    it("switches aiProvider between antigravity-cli and codex-cli while preserving both configs", async () => {
      const { parseCodexJsonLine } = await import("../server/src/services/agent/codexCli.js");
      assert.equal(
        parseCodexJsonLine('{"type":"thread.started","thread_id":"th-123"}')?.threadId,
        "th-123",
      );
      assert.equal(
        parseCodexJsonLine(
          '{"type":"item.completed","item":{"id":"i0","type":"agent_message","text":"OK"}}',
        )?.agentMessageText,
        "OK",
      );
      assert.equal(
        parseCodexJsonLine('{"type":"turn.failed","error":{"message":"Auth required"}}')
          ?.errorMessage,
        "Auth required",
      );

      // Switch to codex-cli and set codex fields including reasoning effort
      const putCodex = await api<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          aiProvider: "codex-cli",
          codexBinary: "codex",
          codexModel: "gpt-5.4",
          codexEffort: "high",
        }),
      });
      assert.equal(putCodex.status, 200);
      assert.equal(putCodex.data.aiProvider, "codex-cli");
      assert.equal(putCodex.data.codexBinary, "codex");
      assert.equal(putCodex.data.codexModel, "gpt-5.4");
      assert.equal(putCodex.data.codexEffort, "high");

      // Check /api/agent/models returns models & effort options for codex-cli
      const codexModels = await api<{
        provider: string;
        models: Array<{ id: string; supportedEfforts: string[] }>;
        defaultEfforts: string[];
      }>("/api/agent/models?provider=codex-cli");
      assert.equal(codexModels.status, 200);
      assert.equal(codexModels.data.provider, "codex-cli");
      assert.ok(Array.isArray(codexModels.data.models) && codexModels.data.models.length > 0);
      assert.ok(codexModels.data.models[0].supportedEfforts.length > 0);

      // Switch back to antigravity-cli and verify both configs remain preserved
      const putAgy = await api<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ aiProvider: "antigravity-cli", agyEffort: "medium" }),
      });
      assert.equal(putAgy.status, 200);
      assert.equal(putAgy.data.aiProvider, "antigravity-cli");
      assert.equal(putAgy.data.codexModel, "gpt-5.4");
      assert.equal(putAgy.data.codexEffort, "high");
      assert.equal(putAgy.data.agyEffort, "medium");
    });
  });

  describe("Telegram Autoposting (Bot API + MTProto settings, HTML formatter & local schedule)", () => {
    it("formats Markdown to Telegram HTML, stores mode/channel settings, and queues local Bot API schedule", async () => {
      const { markdownToTgHtml, normalizeTgChannel } = await import(
        "../server/src/services/telegramService.js"
      );

      assert.equal(normalizeTgChannel("https://t.me/example_channel"), "@example_channel");
      assert.equal(normalizeTgChannel("test_chan"), "@test_chan");
      assert.equal(normalizeTgChannel("-1001234567890"), "-1001234567890");

      const html = markdownToTgHtml(
        "Привет **мир** и `код` с [ссылкой](https://example.com)\n> Цитата дня",
      );
      assert.ok(html.includes("<b>мир</b>"));
      assert.ok(html.includes("<code>код</code>"));
      assert.ok(html.includes('<a href="https://example.com">ссылкой</a>'));
      assert.ok(html.includes("<blockquote>Цитата дня</blockquote>"));

      // Save Telegram settings (both Bot & MTProto fields)
      const putTg = await api<StudioSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          tgPublishMode: "bot",
          tgChannel: "@empty_test_channel",
          tgBotToken: "123456:TEST_TOKEN",
          tgApiId: "99999",
          tgApiHash: "testhash",
        }),
      });
      assert.equal(putTg.status, 200);
      assert.equal(putTg.data.tgChannel, "@empty_test_channel");

      const st = await api<{
        mode: string;
        botConfigured: boolean;
        mtprotoConfigured: boolean;
        mtprotoConnected: boolean;
      }>("/api/telegram/status");
      assert.equal(st.status, 200);
      assert.equal(st.data.mode, "bot");
      assert.equal(st.data.botConfigured, true);
      assert.equal(st.data.mtprotoConfigured, true);
      assert.equal(st.data.mtprotoConnected, false);

      // Schedule a post in local Bot API queue (future date) and cancel it cleanly
      const futureIso = new Date(Date.now() + 86_400_000).toISOString();
      const pubRes = await api<{ ok: boolean; scheduled: boolean; serverScheduled: boolean }>(
        "/api/telegram/publish",
        {
          method: "POST",
          body: JSON.stringify({
            text: "Тестовый отложенный пост",
            channel: "@empty_test_channel",
            mode: "bot",
            scheduleAt: futureIso,
          }),
        },
      );
      assert.equal(pubRes.status, 200);
      assert.equal(pubRes.data.ok, true);
      assert.equal(pubRes.data.scheduled, true);
      assert.equal(pubRes.data.serverScheduled, false);

      const listRes = await api<{ items: Array<{ id: string; status: string }> }>(
        "/api/telegram/scheduled",
      );
      assert.equal(listRes.status, 200);
      assert.ok(listRes.data.items.some((x) => x.status === "pending"));

      const pendingId = listRes.data.items.find((x) => x.status === "pending")!.id;
      const cancelRes = await api<{ ok: boolean }>(`/api/telegram/scheduled/${pendingId}`, {
        method: "DELETE",
      });
      assert.equal(cancelRes.status, 200);
    });
  });

  describe("Projects, Strategy, Campaigns, Goals, Metrics & AI Strategist", () => {
    it("isolates projects, supports goals/campaigns/metrics, and applies AI proposed chain to Plan", async () => {
      // 1. Default project exists with migrated items
      const listInitial = await api<Array<{ id: string; name: string }>>("/api/projects");
      assert.equal(listInitial.status, 200);
      assert.ok(listInitial.data.some((p) => p.id === "default"));

      // 2. Create a second project "Morphogen" with only Telegram + Articles enabled
      const createProj = await api<{
        id: string;
        name: string;
        enabledChannels: string[];
      }>("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          name: "Morphogen",
          emoji: "⚡",
          color: "#6366f1",
          audience: "Техлиды и команды",
          contentTilt: "Практика внедрения ИИ-агентов без хайпа",
          enabledChannels: ["tg", "article"],
        }),
      });
      assert.equal(createProj.status, 201);
      const morphogenId = createProj.data.id;
      assert.deepEqual(createProj.data.enabledChannels, ["tg", "article"]);

      // Project starts with 3 starter pillars and 0 items (fully isolated from default!)
      const morphPlan = await api<{ topics: Topic[]; items: ContentItem[] }>(
        `/api/plan?projectId=${encodeURIComponent(morphogenId)}`,
      );
      assert.equal(morphPlan.status, 200);
      assert.equal(morphPlan.data.topics.length, 3);
      assert.equal(morphPlan.data.items.length, 0);

      // 3. Create Goal for Morphogen
      const createGoal = await api<{ id: string; title: string; targetValue: number }>(
        `/api/projects/${morphogenId}/goals`,
        {
          method: "POST",
          body: JSON.stringify({
            title: "15 демо Morphogen с контента",
            metricLabel: "демо",
            targetValue: 15,
            currentValue: 2,
          }),
        },
      );
      assert.equal(createGoal.status, 201);
      assert.equal(createGoal.data.targetValue, 15);

      // 4. Propose campaign chain via AI Strategist (mocked JSON)
      mockState.nextRunTextResponse = JSON.stringify({
        title: "Запуск агентного режима",
        objective: "Привести 5 демо за 2 недели",
        coreMessage: "ИИ-агенты работают предсказуемо, когда у них есть регламент",
        targetCta: "Запросить демо Morphogen",
        steps: [
          {
            order: 1,
            title: "Как мы развели агентов по ролям в продакшене",
            type: "article",
            platform: "habr",
            funnelStage: "awareness",
            campaignRole: "hub",
            dayOffset: 0,
            summary: "Ядро-статья с архитектурой",
          },
          {
            order: 2,
            title: "Главная ошибка при запуске ИИ-агентов в команде",
            type: "tg",
            role: "for_you",
            funnelStage: "trust",
            campaignRole: "spoke",
            dayOffset: 2,
            summary: "Спица-разбор из статьи",
          },
          {
            order: 3,
            title: "Открываем 5 слотов на пилот Morphogen",
            type: "tg",
            role: "diary",
            funnelStage: "conversion",
            campaignRole: "spoke",
            dayOffset: 4,
            summary: "Мягкий оффер для тёплой базы",
          },
        ],
      });

      const proposeRes = await api<{
        proposal: { title: string; steps: Array<{ title: string; funnelStage: string }> };
      }>(`/api/projects/${morphogenId}/strategy/propose-chain`, {
        method: "POST",
        body: JSON.stringify({ brief: "Запуск агентного режима", stepsCount: 3 }),
      });
      assert.equal(proposeRes.status, 200);
      assert.equal(proposeRes.data.proposal.title, "Запуск агентного режима");
      assert.equal(proposeRes.data.proposal.steps.length, 3);

      // 5. Apply proposed campaign to Plan in 1 click
      const applyRes = await api<{
        campaign: { id: string; title: string };
        items: ContentItem[];
      }>(`/api/projects/${morphogenId}/campaigns/apply-proposal`, {
        method: "POST",
        body: JSON.stringify(proposeRes.data.proposal),
      });
      assert.equal(applyRes.status, 201);
      assert.equal(applyRes.data.items.length, 3);
      assert.equal(applyRes.data.items[0].campaignId, applyRes.data.campaign.id);
      assert.equal(applyRes.data.items[0].campaignRole, "hub");
      assert.equal(applyRes.data.items[0].funnelStage, "awareness");
      assert.equal(applyRes.data.items[2].funnelStage, "conversion");

      // 6. Publish first item & record metrics
      const firstId = applyRes.data.items[0].id;
      await api(`/api/plan/items/${firstId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "published" }),
      });
      const metricRes = await api<{ itemId: string; views: number; leads: number; rating: string }>(
        `/api/projects/${morphogenId}/metrics/${firstId}`,
        {
          method: "PUT",
          body: JSON.stringify({
            views: 4200,
            reactions: 85,
            clicks: 120,
            leads: 3,
            rating: "hit",
            takeaway: "Архитектурные схемы отлично заходят на Хабре",
          }),
        },
      );
      assert.equal(metricRes.status, 200);
      assert.equal(metricRes.data.views, 4200);
      assert.equal(metricRes.data.leads, 3);

      // 7. Strategy summary reflects funnel + metrics
      const summaryRes = await api<{
        activeCampaignsCount: number;
        publishedCount: number;
        metricsTotals: { views: number; leads: number; hits: number };
      }>(`/api/projects/${morphogenId}/strategy-summary`);
      assert.equal(summaryRes.status, 200);
      assert.equal(summaryRes.data.activeCampaignsCount, 1);
      assert.equal(summaryRes.data.publishedCount, 1);
      assert.equal(summaryRes.data.metricsTotals.views, 4200);
      assert.equal(summaryRes.data.metricsTotals.leads, 3);
      assert.equal(summaryRes.data.metricsTotals.hits, 1);

      // 8. Delete test project cleanly (leaves default untouched)
      const delProj = await api<{ ok: boolean }>(`/api/projects/${morphogenId}`, {
        method: "DELETE",
      });
      assert.equal(delProj.status, 200);
    });
  });

  describe("13. Spontaneous Quick Reels, AI Editor Review & Screenshot Overlays", () => {
    it("imports a spontaneous video (inPlan=false), runs AI review with frames, applies cuts & screenshot overlays, and promotes to Plan", async () => {
      const prevSettings = (await api<StudioSettings>("/api/settings")).data;
      const spontTmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cutdeck-spont-test-"));
      const tempReelsDir = path.join(spontTmpRoot, "reels");
      const tempDlDir = path.join(spontTmpRoot, "downloads");
      fs.mkdirSync(tempReelsDir, { recursive: true });
      fs.mkdirSync(tempDlDir, { recursive: true });

      await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ reelsDir: tempReelsDir, downloadsDir: tempDlDir }),
      });

      try {
      const uniqueSlug = `2026-12-13-spont-${Date.now()}`;
      const dummyVideoPath = path.join(tempDlDir, "IMG_7788.mov");
      fs.writeFileSync(dummyVideoPath, Buffer.alloc(4096, 0x22));

      // 1. Import spontaneous video (no planned itemId)
      const importRes = await api<ReelProjectDetail>("/api/reels/intake/import", {
        method: "POST",
        body: JSON.stringify({
          filePath: dummyVideoPath,
          slug: uniqueSlug,
          copyMode: "copy",
          spontaneous: true,
        }),
      });
      assert.equal(importRes.status, 201);
      assert.equal(importRes.data.slug, uniqueSlug);
      assert.ok(importRes.data.itemId, "spontaneous import must create a linked reel card");
      assert.equal(importRes.data.inPlan, false);
      const itemId = importRes.data.itemId!;

      // Verify item is in DB with inPlan: false and empty hookTitle
      const itemRes = await api<ContentItem>(`/api/plan/items/${itemId}`);
      assert.equal(itemRes.status, 200);
      assert.equal(itemRes.data.inPlan, false);
      assert.equal(itemRes.data.hookTitle, "");

      // Seed transcript.json + source_sheet.jpg in .work/IMG_7788/ so analyze sees both text & frames
      const workStemDir = path.join(importRes.data.dirPath, ".work", "IMG_7788");
      fs.mkdirSync(workStemDir, { recursive: true });
      fs.writeFileSync(
        path.join(workStemDir, "transcript.json"),
        JSON.stringify({
          text: "Ну вот короче я сегодня поднял локального агента на гитхаб и он сам починил билд",
          segments: [
            {
              id: 0,
              start: 0.0,
              end: 1.5,
              text: "Ну вот короче",
              words: [
                { word: "Ну", start: 0.0, end: 0.4 },
                { word: "вот", start: 0.4, end: 0.8 },
                { word: "короче", start: 0.8, end: 1.5 },
              ],
            },
            {
              id: 1,
              start: 1.6,
              end: 5.5,
              text: "я сегодня поднял локального агента на гитхаб и он сам починил билд",
              words: [
                { word: "я", start: 1.6, end: 1.8 },
                { word: "сегодня", start: 1.8, end: 2.3 },
                { word: "поднял", start: 2.3, end: 2.8 },
                { word: "локального", start: 2.8, end: 3.4 },
                { word: "агента", start: 3.4, end: 3.9 },
                { word: "на", start: 3.9, end: 4.1 },
                { word: "гитхаб", start: 4.1, end: 4.6 },
              ],
            },
          ],
        }),
      );
      fs.writeFileSync(
        path.join(workStemDir, "source_sheet.jpg"),
        Buffer.from(ONE_PX_PNG_DATA_URL.split(",")[1]!, "base64"),
      );

      // 2. Run AI Editor Analysis
      mockState.nextRunTextResponse = JSON.stringify({
        summary: "Живая история о том, как локальный ИИ-агент сам починил билд.",
        suggestedTitle: "Агент сам починил билд",
        suggestedCaption: "Поднял локального агента — он сам разобрался с ошибкой сборки.",
        hookAssessment: "Живой старт, но первые полторы секунды «ну вот короче» лучше отрезать.",
        visualNotes: "Свет ровный, лицо чуть высоковато — лучше опустить центр зума.",
        autoFixes: { гитхаб: "GitHub" },
        suggestions: [
          {
            id: "sug-cut-1",
            kind: "cut",
            title: "Убрать разгон в начале",
            reason: "Фраза-паразит затягивает вход в ролик.",
            phrase: "Ну вот короче",
          },
          {
            id: "sug-screen-1",
            kind: "screenshot",
            title: "Показать лог агента",
            reason: "Скрин терминала усилит доверие к результату.",
            phrase: "поднял локального агента",
            screenshotIdea: "Скрин терминала с успешным билдом",
            overlayMode: "card",
            durationSec: 4,
          },
          {
            id: "sug-frame-1",
            kind: "framing",
            title: "Поправить зум на лицо",
            reason: "Макушка близко к верхнему краю.",
            configPatch: { zoom: { face_y: 840 } },
          },
        ],
      });

      const analyzeRes = await api<{
        analysis: {
          summary: string;
          suggestedTitle: string;
          hookAssessment: string;
          visualNotes: string;
          autoFixes: Record<string, string>;
          suggestions: Array<{ id: string; kind: string; status: string }>;
        };
        detail: ReelProjectDetail;
      }>(`/api/reels/${uniqueSlug}/analyze`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      assert.equal(analyzeRes.status, 200);
      assert.equal(analyzeRes.data.analysis.suggestedTitle, "Агент сам починил билд");
      assert.equal(analyzeRes.data.analysis.suggestions.length, 3);
      assert.equal(analyzeRes.data.detail.localConfig.fixes?.["гитхаб"], "GitHub");
      // Verify source_sheet.jpg was attached to AI agent call
      assert.ok(
        mockState.lastRunTextAttachments?.some((a) => a.name === "source_sheet.jpg"),
        "source_sheet.jpg should be attached for visual analysis",
      );

      // Verify placeholder title & caption updated, while hookTitle remains untouched ("")
      const afterItem = await api<ContentItem>(`/api/plan/items/${itemId}`);
      assert.equal(afterItem.data.title, "Агент сам починил билд");
      assert.equal(afterItem.data.hookTitle, "");
      assert.ok(afterItem.data.caption?.includes("локального агента"));

      // 3. Apply cut suggestion + framing suggestion
      const applyCut = await api<{ detail: ReelProjectDetail }>(
        `/api/reels/${uniqueSlug}/suggestions/sug-cut-1`,
        { method: "PATCH", body: JSON.stringify({ action: "apply" }) },
      );
      assert.equal(applyCut.status, 200);
      assert.ok(applyCut.data.detail.localConfig.cut?.drop?.includes("Ну вот короче"));

      const applyFrame = await api<{ detail: ReelProjectDetail }>(
        `/api/reels/${uniqueSlug}/suggestions/sug-frame-1`,
        { method: "PATCH", body: JSON.stringify({ action: "apply" }) },
      );
      assert.equal(applyFrame.status, 200);
      assert.equal(applyFrame.data.detail.localConfig.zoom?.face_y, 840);

      // 3b. Batch reopen + re-apply via /suggestions/batch
      const batchReopen = await api<{ detail: ReelProjectDetail }>(
        `/api/reels/${uniqueSlug}/suggestions/batch`,
        { method: "POST", body: JSON.stringify({ reopenIds: ["sug-cut-1"] }) },
      );
      assert.equal(batchReopen.status, 200);
      assert.equal(
        batchReopen.data.detail.analysis?.suggestions.find((s) => s.id === "sug-cut-1")?.status,
        "open",
      );
      assert.ok(!batchReopen.data.detail.localConfig.cut?.drop?.includes("Ну вот короче"));

      const batchApply = await api<{ detail: ReelProjectDetail }>(
        `/api/reels/${uniqueSlug}/suggestions/batch`,
        { method: "POST", body: JSON.stringify({ applyIds: ["sug-cut-1"] }) },
      );
      assert.equal(batchApply.status, 200);
      assert.equal(
        batchApply.data.detail.analysis?.suggestions.find((s) => s.id === "sug-cut-1")?.status,
        "applied",
      );
      assert.ok(batchApply.data.detail.localConfig.cut?.drop?.includes("Ну вот короче"));

      // 4. Attach screenshot overlay linked to suggestion sug-screen-1
      const addOv = await api<{
        overlay: { id: string; file: string; mode: string };
        detail: ReelProjectDetail;
      }>(`/api/reels/${uniqueSlug}/overlays`, {
        method: "POST",
        body: JSON.stringify({
          imageDataUrl: ONE_PX_PNG_DATA_URL,
          atPhrase: "поднял локального агента",
          duration: 4,
          mode: "card",
          label: "Лог агента",
          suggestionId: "sug-screen-1",
        }),
      });
      assert.equal(addOv.status, 201);
      const ovId = addOv.data.overlay.id;
      assert.equal(addOv.data.detail.localConfig.overlays?.length, 1);
      const screenSug = addOv.data.detail.analysis?.suggestions.find(
        (s) => s.id === "sug-screen-1",
      );
      assert.equal(screenSug?.status, "applied");
      assert.equal(screenSug?.appliedOverlayId, ovId);

      // Verify overlay media endpoint serves the image
      const ovMediaRes = await fetch(
        `${baseUrl}/api/reels/${uniqueSlug}/media/overlay?file=${encodeURIComponent(path.basename(addOv.data.overlay.file))}`,
      );
      assert.equal(ovMediaRes.status, 200);
      assert.equal(ovMediaRes.headers.get("content-type"), "image/png");

      // Update overlay mode to fullscreen
      const patchOv = await api<{ overlay: { mode: string; duration: number } }>(
        `/api/reels/${uniqueSlug}/overlays/${ovId}`,
        { method: "PATCH", body: JSON.stringify({ mode: "fullscreen", duration: 5 }) },
      );
      assert.equal(patchOv.status, 200);
      assert.equal(patchOv.data.overlay.mode, "fullscreen");
      assert.equal(patchOv.data.overlay.duration, 5);

      // Delete overlay -> reopens suggestion
      const delOv = await api<ReelProjectDetail>(
        `/api/reels/${uniqueSlug}/overlays/${ovId}`,
        { method: "DELETE" },
      );
      assert.equal(delOv.status, 200);
      assert.equal(delOv.data.localConfig.overlays?.length, 0);
      const reopenedSug = delOv.data.analysis?.suggestions.find(
        (s) => s.id === "sug-screen-1",
      );
      assert.equal(reopenedSug?.status, "open");

      // 5. Promote spontaneous reel to Plan
      const promoteRes = await api<ContentItem>(`/api/plan/items/${itemId}`, {
        method: "PATCH",
        body: JSON.stringify({ inPlan: true }),
      });
      assert.equal(promoteRes.status, 200);
      assert.equal(promoteRes.data.inPlan, true);
      } finally {
        await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            reelsDir: prevSettings.reelsDir,
            downloadsDir: prevSettings.downloadsDir,
          }),
        });
        fs.rmSync(spontTmpRoot, { recursive: true, force: true });
      }
    });

    it("Threads channel: CRUD, Meta compliance checker, docs & AI pipelines (pipeline/hooks/refine/replies/repurpose)", async () => {
      // 1. Default project has "threads" channel enabled
      const projRes = await api<Array<{ id: string; enabledChannels: string[] }>>("/api/projects");
      assert.equal(projRes.status, 200);
      const defProj = projRes.data.find((p) => p.id === "default");
      assert.ok(defProj?.enabledChannels.includes("threads"));

      // 2. Settings docs exposes threadsStyle and pipeline exposes threadsAutoHumanize
      const docsRes = await api<{ threadsStyle: string }>("/api/settings/docs");
      assert.equal(docsRes.status, 200);
      assert.ok(docsRes.data.threadsStyle.includes("Adam Mosseri"));

      const pipePut = await api<{ threadsAutoHumanize?: boolean; threadsExtraPrompt?: string }>(
        "/api/settings/pipeline",
        {
          method: "PUT",
          body: JSON.stringify({
            threadsAutoHumanize: true,
            threadsExtraPrompt: "Короткие живые фразы",
          }),
        },
      );
      assert.equal(pipePut.status, 200);
      assert.equal(pipePut.data.threadsExtraPrompt, "Короткие живые фразы");

      // 3. Create & update a Threads item
      const createRes = await api<ContentItem>("/api/plan/items", {
        method: "POST",
        body: JSON.stringify({
          title: "Почему ИИ-агенты ломают прод без тестов",
          type: "threads",
          topicId: "ai-dev",
          status: "draft",
          threadsGoal: "reach",
          threadsFormat: "chain",
          threadsTopicTag: "ИИ в разработке",
          threadsReply: "А как вы тестируете код от агентов?",
          notes: "Реальный случай: агент переписал контроллер без тестов.",
          body: "Агент сдал фичу за 15 минут. На проде она упала через час.\n\n---\n\nПричина простая: не было автотестов на краевой кейс.",
        }),
      });
      assert.equal(createRes.status, 201);
      const tid = createRes.data.id;
      assert.equal(createRes.data.type, "threads");
      assert.equal(createRes.data.threadsGoal, "reach");
      assert.equal(createRes.data.threadsFormat, "chain");
      assert.equal(createRes.data.threadsTopicTag, "ИИ в разработке");
      assert.equal(createRes.data.funnelStage, "awareness");

      // 4. Deterministic Threads compliance linter catches Meta violations
      const badPost =
        "Привет, друзья! Купите сейчас наш сервис со скидкой 30% #стартап #ии #бизнес. Напиши ДА в комменты! " +
        "А".repeat(520);
      const badLint = await api<LintResult>("/api/linter/check", {
        method: "POST",
        body: JSON.stringify({
          text: badPost,
          platform: "threads",
          threadsGoal: "reach",
          threadsFormat: "single",
        }),
      });
      assert.equal(badLint.status, 200);
      assert.equal(badLint.data.gatePassed, false);
      const rules = new Set(badLint.data.findings.map((f) => f.rule));
      assert.ok(rules.has("threads-char-limit"), "should flag >500 chars");
      assert.ok(rules.has("threads-hashtag-spam"), "should flag multiple hashtags");
      assert.ok(rules.has("threads-engagement-bait"), "should flag engagement bait");
      assert.ok(rules.has("threads-hard-sell"), "should flag hard-sell in reach post");
      assert.ok(rules.has("threads-weak-hook"), "should flag weak greeting hook");

      // Clean native chain passes Threads compliance
      const goodLint = await api<LintResult>("/api/linter/check", {
        method: "POST",
        body: JSON.stringify({
          text: "Агент переписал контроллер за 10 минут и тихо удалил проверку прав.\n\n---\n\nС тех пор без автотеста на каждый PR ничего не мержу.",
          platform: "threads",
          threadsGoal: "reach",
          threadsFormat: "chain",
          threadsTopicTag: "ИИ в разработке",
        }),
      });
      assert.equal(goodLint.status, 200);
      assert.equal(goodLint.data.errors, 0);

      // 5. Threads AI pipeline, hooks, refine, replies & repurpose endpoints
      const pollJob = async (jobId: string) => {
        for (let i = 0; i < 40; i++) {
          const r = await api<{ status: string; resultText?: string | null; hooks?: unknown[]; threadsReplies?: unknown[] }>(
            `/api/agent/jobs/${jobId}`,
          );
          if (r.data.status !== "running") return r.data;
          await new Promise((res) => setTimeout(res, 50));
        }
        throw new Error(`Job ${jobId} timed out`);
      };

      const pipeStart = await api<{ job: { id: string } }>("/api/agent/threads-pipeline", {
        method: "POST",
        body: JSON.stringify({
          itemId: tid,
          threadsGoal: "trust",
          threadsFormat: "single",
          ideaText: "Агент сдал задачу, но сломал авторизацию.",
        }),
      });
      assert.equal(pipeStart.status, 200);
      const pipeDone = await pollJob(pipeStart.data.job.id);
      assert.equal(pipeDone.status, "success");
      assert.ok(pipeDone.resultText && pipeDone.resultText.length > 0);

      const hooksStart = await api<{ job: { id: string } }>("/api/agent/threads-hooks", {
        method: "POST",
        body: JSON.stringify({ itemId: tid }),
      });
      assert.equal(hooksStart.status, 200);
      const hooksDone = await pollJob(hooksStart.data.job.id);
      assert.equal(hooksDone.status, "success");
      assert.ok(Array.isArray(hooksDone.hooks) && hooksDone.hooks.length >= 1);

      const refineStart = await api<{ job: { id: string } }>("/api/agent/threads-refine", {
        method: "POST",
        body: JSON.stringify({ itemId: tid, mode: "shorten" }),
      });
      assert.equal(refineStart.status, 200);
      const refineDone = await pollJob(refineStart.data.job.id);
      assert.equal(refineDone.status, "success");

      const repliesStart = await api<{ job: { id: string } }>("/api/agent/threads-replies", {
        method: "POST",
        body: JSON.stringify({
          projectId: "default",
          targetPost: "Мне кажется, ИИ-кодинг убивает джунов. Что думаете?",
        }),
      });
      assert.equal(repliesStart.status, 200);
      const repliesDone = await pollJob(repliesStart.data.job.id);
      assert.equal(repliesDone.status, "success");
      assert.ok(Array.isArray(repliesDone.threadsReplies) && repliesDone.threadsReplies.length >= 1);

      // Repurpose TG -> Threads
      const repRes = await api<{ item: ContentItem; job: { id: string } }>("/api/agent/repurpose", {
        method: "POST",
        body: JSON.stringify({
          itemId: tid,
          targetType: "tg",
        }),
      });
      assert.equal(repRes.status, 201);
      assert.equal(repRes.data.item.type, "tg");
      const repDone = await pollJob(repRes.data.job.id);
      assert.equal(repDone.status, "success");
    });

    it("Source media streaming bakes QuickTime rotation metadata into upright MP4 preview", async () => {
      const prevSettings = (await api<StudioSettings>("/api/settings")).data;
      const tempReelsDir = path.join(tmpDir, "reels-rotation-preview");
      const slug = "2026-12-13-rotated-preview";
      const reelDir = path.join(tempReelsDir, slug);
      fs.mkdirSync(reelDir, { recursive: true });

      const rawMovPath = path.join(tmpDir, "IMG_ROT_RAW.MOV");
      const movPath = path.join(reelDir, "IMG_ROT.MOV");
      execFileSync(
        "ffmpeg",
        [
          "-v", "error",
          "-y",
          "-f", "lavfi",
          "-i", "color=c=blue:s=320x180:d=0.3:r=30",
          "-f", "lavfi",
          "-i", "anullsrc=r=48000:cl=mono",
          "-t", "0.3",
          "-c:v", "libx264",
          "-pix_fmt", "yuv420p",
          "-c:a", "aac",
          rawMovPath,
        ],
        { stdio: "pipe" }
      );
      execFileSync(
        "ffmpeg",
        [
          "-v", "error",
          "-y",
          "-display_rotation:v:0", "-90",
          "-i", rawMovPath,
          "-c", "copy",
          movPath,
        ],
        { stdio: "pipe" }
      );

      await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ reelsDir: tempReelsDir }),
      });

      try {
        const res = await fetch(`${baseUrl}/api/reels/${slug}/media/source`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), "video/mp4");
        const buf = Buffer.from(await res.arrayBuffer());
        assert.ok(buf.length > 1000, "preview MP4 should be non-empty");

        const previewPath = path.join(reelDir, ".work", "IMG_ROT", "source_preview.mp4");
        assert.ok(fs.existsSync(previewPath), "source_preview.mp4 should be cached in .work");

        const probeRaw = execFileSync(
          "ffprobe",
          [
            "-v", "error",
            "-select_streams", "v:0",
            "-show_entries", "stream=codec_name,width,height:stream_side_data=rotation",
            "-of", "json",
            previewPath,
          ],
          { encoding: "utf8" }
        );
        const probe = JSON.parse(probeRaw) as {
          streams: Array<{
            codec_name: string;
            width: number;
            height: number;
            side_data_list?: Array<{ rotation?: number }>;
          }>;
        };
        const vs = probe.streams[0];
        assert.equal(vs.codec_name, "h264");
        assert.equal(vs.width, 180);
        assert.equal(vs.height, 320);
        const rotEntry = (vs.side_data_list ?? []).find((sd) => sd.rotation !== undefined);
        assert.equal(rotEntry, undefined, "baked preview should have no rotation side data");
      } finally {
        await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ reelsDir: prevSettings.reelsDir }),
        });
      }
    });

    it("Multi-take intake (filePaths + append + delete) and AI compose splice into combined.mov", async () => {
      const prevSettings = (await api<StudioSettings>("/api/settings")).data;
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cutdeck-multitake-"));
      const tempReelsDir = path.join(tempRoot, "reels");
      const srcDir = path.join(tempRoot, "src");
      fs.mkdirSync(tempReelsDir, { recursive: true });
      fs.mkdirSync(srcDir, { recursive: true });

      const makeClip = (outPath: string, color: string, durationSec: number) => {
        execFileSync(
          "ffmpeg",
          [
            "-v", "error",
            "-y",
            "-f", "lavfi",
            "-i", `color=c=${color}:s=360x640:d=${durationSec}:r=30`,
            "-f", "lavfi",
            "-i", "anullsrc=r=48000:cl=stereo",
            "-t", String(durationSec),
            "-c:v", "libx264",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            outPath,
          ],
          { stdio: "pipe" }
        );
      };

      const take1 = path.join(srcDir, "IMG_2001.MOV");
      const take2 = path.join(srcDir, "IMG_2002.MOV");
      const take3 = path.join(srcDir, "IMG_2003.MOV");
      makeClip(take1, "navy", 1.2);
      makeClip(take2, "darkgreen", 1.0);
      makeClip(take3, "maroon", 0.5);

      await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ reelsDir: tempReelsDir }),
      });

      try {
        // 1. Import 2 takes at once into one spontaneous project
        const imp = await api<ReelProjectDetail>("/api/reels/intake/import", {
          method: "POST",
          body: JSON.stringify({
            filePaths: [take1, take2],
            copyMode: "copy",
            spontaneous: true,
          }),
        });
        assert.equal(imp.status, 201);
        const slug = imp.data.slug;
        assert.equal(imp.data.sourceVideos.length, 2);
        assert.ok(imp.data.sourceVideos.includes("IMG_2001.MOV"));
        assert.ok(imp.data.sourceVideos.includes("IMG_2002.MOV"));

        // 2. Append a 3rd take to the existing project, then delete it
        const appended = await api<ReelProjectDetail>("/api/reels/intake/import", {
          method: "POST",
          body: JSON.stringify({
            filePaths: [take3],
            slug,
            copyMode: "copy",
          }),
        });
        assert.equal(appended.status, 201);
        assert.equal(appended.data.sourceVideos.length, 3);

        const delRes = await api<{ detail: ReelProjectDetail }>(
          `/api/reels/${encodeURIComponent(slug)}/sources/IMG_2003.MOV`,
          { method: "DELETE" }
        );
        assert.equal(delRes.status, 200);
        assert.equal(delRes.data.detail.sourceVideos.length, 2);

        // Seed transcripts for both takes so compose skips mlx-whisper in unit tests
        const reelDir = path.join(tempReelsDir, slug);
        for (const [stem, segs] of [
          [
            "IMG_2001",
            [
              { start: 0.0, end: 0.6, text: "Начало мысли из первого дубля." },
              { start: 0.6, end: 1.2, text: "Слабая концовка с оговоркой." },
            ],
          ],
          [
            "IMG_2002",
            [{ start: 0.0, end: 1.0, text: "Сильная переснятая концовка из второго дубля." }],
          ],
        ] as const) {
          const workDir = path.join(reelDir, ".work", stem);
          fs.mkdirSync(workDir, { recursive: true });
          fs.writeFileSync(
            path.join(workDir, "transcript.json"),
            JSON.stringify({
              text: segs.map((s) => s.text).join(" "),
              segments: segs,
            })
          );
        }

        // 3. Mock AI EDL picking opening from take1 + replacement ending from take2
        mockState.nextRunTextResponse = JSON.stringify({
          strategy: "Взяли начало из IMG_2001.MOV и заменили слабую концовку дублем IMG_2002.MOV.",
          clips: [
            { source: "IMG_2001.MOV", start: 0.0, end: 0.6, reason: "Начало из 1-го дубля" },
            { source: "IMG_2002.MOV", start: 0.1, end: 0.9, reason: "Переснятая концовка из 2-го" },
          ],
        });

        const composed = await api<{
          plan: {
            strategy: string;
            primarySource?: string;
            clips: Array<{ source: string; start: number; end: number }>;
          };
          detail: ReelProjectDetail;
        }>(`/api/reels/${encodeURIComponent(slug)}/compose`, {
          method: "POST",
          body: JSON.stringify({
            primarySource: "IMG_2001.MOV",
            instruction: "Концовку взять из второго дубля",
            background: false,
          }),
        });
        assert.equal(composed.status, 200);
        assert.equal(composed.data.plan.primarySource, "IMG_2001.MOV");
        assert.equal(composed.data.plan.clips.length, 2);
        assert.ok(composed.data.detail.sourceVideos.includes("combined.mov"));
        assert.equal(composed.data.detail.localConfig.compose?.primarySource, "IMG_2001.MOV");
        assert.equal(composed.data.detail.localConfig.compose?.clips.length, 2);
        assert.ok(
          fs.existsSync(path.join(reelDir, ".work", "combined", "sdr.mov")),
          "combined sdr.mov should be cached for reel.py"
        );

        const combinedPath = path.join(reelDir, "combined.mov");
        const probeRaw = execFileSync(
          "ffprobe",
          [
            "-v", "error",
            "-select_streams", "v:0",
            "-show_entries", "stream=codec_name,width,height:format=duration",
            "-of", "json",
            combinedPath,
          ],
          { encoding: "utf8" }
        );
        const probe = JSON.parse(probeRaw) as {
          streams: Array<{ codec_name: string; width: number; height: number }>;
          format: { duration: string };
        };
        assert.equal(probe.streams[0].width, 1080);
        assert.equal(probe.streams[0].height, 1920);
        const dur = Number(probe.format.duration);
        assert.ok(dur >= 1.1 && dur <= 1.7, `expected ~1.4s combined duration, got ${dur}`);
      } finally {
        await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ reelsDir: prevSettings.reelsDir }),
        });
      }
    });

    it("Local UI analytics records batches, aggregates screens/targets, exports JSON, and clears", async () => {
      const clearBefore = await api<{ deleted: number }>("/api/analytics/events", {
        method: "DELETE",
      });
      assert.equal(clearBefore.status, 200);

      const postRes = await api<{ inserted: number }>("/api/analytics/events", {
        method: "POST",
        body: JSON.stringify({
          events: [
            { sessionId: "s-1", eventType: "nav", screen: "reels", target: "screen:reels", label: "reels" },
            { sessionId: "s-1", eventType: "click", screen: "reels", target: "compose-takes-btn", label: "Скомпоновать" },
            { sessionId: "s-1", eventType: "click", screen: "reels", target: "compose-takes-btn", label: "Скомпоновать" },
            { sessionId: "s-1", eventType: "click", screen: "reels", target: "compose-takes-btn", label: "Скомпоновать" },
            { sessionId: "s-1", eventType: "click", screen: "plan", target: "btn:rare-filter", label: "Редкий фильтр" },
            { sessionId: "s-1", eventType: "shortcut", screen: "plan", target: "shortcut:cmd+k", label: "Cmd+K" },
          ],
        }),
      });
      assert.equal(postRes.status, 201);
      assert.equal(postRes.data.inserted, 6);

      const summary = await api<{
        totalEvents: number;
        totalClicks: number;
        totalNavs: number;
        totalShortcuts: number;
        sessionsCount: number;
        unusedScreens: Array<{ screen: string }>;
        topTargets: Array<{ target: string; count: number }>;
        rareTargets: Array<{ target: string; count: number }>;
      }>("/api/analytics/summary?days=30");
      assert.equal(summary.status, 200);
      assert.equal(summary.data.totalEvents, 6);
      assert.equal(summary.data.totalClicks, 4);
      assert.equal(summary.data.totalNavs, 1);
      assert.equal(summary.data.totalShortcuts, 1);
      assert.equal(summary.data.sessionsCount, 1);
      assert.equal(summary.data.topTargets[0].target, "compose-takes-btn");
      assert.equal(summary.data.topTargets[0].count, 3);
      assert.ok(summary.data.rareTargets.some((t) => t.target === "btn:rare-filter"));
      assert.ok(summary.data.unusedScreens.some((s) => s.screen === "strategy"));

      const expRes = await fetch(`${baseUrl}/api/analytics/export?days=30`);
      assert.equal(expRes.status, 200);
      assert.ok((expRes.headers.get("content-type") ?? "").includes("application/json"));

      const clearAfter = await api<{ deleted: number }>("/api/analytics/events", {
        method: "DELETE",
      });
      assert.equal(clearAfter.status, 200);
      assert.equal(clearAfter.data.deleted, 6);
    });
  });
});
