import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { initDatabase, type StudioDb } from "./db/database.js";
import { createAgentRouter } from "./routes/agent.js";
import { createAnalyticsRouter } from "./routes/analytics.js";
import { createArticlesRouter } from "./routes/articles.js";
import { createInboxRouter } from "./routes/inbox.js";
import { createLinterRouter } from "./routes/linter.js";
import { createMemoryRouter } from "./routes/memory.js";
import { createPlanRouter } from "./routes/plan.js";
import { createProjectsRouter } from "./routes/projects.js";
import { createPublisherRouter } from "./routes/publisher.js";
import { createReelsRouter } from "./routes/reels.js";
import { createSettingsRouter } from "./routes/settings.js";
import { createTelegramRouter } from "./routes/telegram.js";
import { BackgroundAgentManager } from "./services/agent/backgroundTasks.js";
import { createAgentRegistry, type AgentRegistry } from "./services/agent/provider.js";
import { AnalyticsService } from "./services/analyticsService.js";
import { ArticleAssetService } from "./services/articleAssetService.js";
import { ArticleIllustrationService } from "./services/articleIllustrationService.js";
import { InboxService, type AgentRegistryLike } from "./services/inboxService.js";
import { LinterService } from "./services/linterService.js";
import { MemoryService } from "./services/memoryService.js";
import { PlanService } from "./services/planService.js";
import { ProjectService } from "./services/projectService.js";
import { PublisherService } from "./services/publisherService.js";
import { ReelService } from "./services/reelService.js";
import { SettingsService } from "./services/settingsService.js";
import { TelegramService } from "./services/telegramService.js";
import { VoiceService } from "./services/voiceService.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readAppVersion(): string {
  const candidates = [
    path.resolve(__dirname, "../../../package.json"),
    path.resolve(__dirname, "../../package.json"),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as { version?: string };
        if (typeof parsed.version === "string" && parsed.version.trim()) {
          return parsed.version.trim();
        }
      }
    } catch {
      // try next
    }
  }
  return "1.0.0";
}

export const STUDIO_VERSION = readAppVersion();

export interface CreateAppOptions {
  dbPath?: string;
  workspaceRoot?: string;
  disableAutoPlanExport?: boolean;
  agentRegistryOverride?: AgentRegistryLike;
}

export interface StudioAppInstance {
  app: Express;
  db: StudioDb;
  close(): void;
}

export function createApp(options?: CreateAppOptions): StudioAppInstance {
  const studioDb = initDatabase(options?.dbPath, options?.workspaceRoot);
  const settingsService = new SettingsService(studioDb, options?.workspaceRoot);
  const planService = new PlanService(studioDb, settingsService, {
    disableAutoPlanExport: options?.disableAutoPlanExport,
  });

  // First-run bootstrap: import existing content-plan/plan.js if DB has no topics yet
  planService.bootstrapIfEmpty();

  const linterService = new LinterService(settingsService);
  const voiceService = new VoiceService(settingsService);
  const articleAssetService = new ArticleAssetService(studioDb, settingsService);
  const backgroundManager = new BackgroundAgentManager();
  const agentRegistry = (options?.agentRegistryOverride ??
    createAgentRegistry(studioDb, settingsService)) as AgentRegistry;
  const memoryService = new MemoryService(studioDb, agentRegistry);
  const projectService = new ProjectService(
    studioDb,
    planService,
    memoryService,
    agentRegistry,
  );
  const articleIllustrationService = new ArticleIllustrationService(
    agentRegistry,
    articleAssetService,
    planService,
  );
  const inboxService = new InboxService(studioDb, settingsService, planService, agentRegistry);
  const reelService = new ReelService(
    studioDb,
    settingsService,
    planService,
    agentRegistry,
    backgroundManager,
    memoryService,
  );
  const publisherService = new PublisherService(
    studioDb,
    planService,
    articleAssetService,
  );
  const telegramService = new TelegramService(
    studioDb,
    settingsService,
    planService,
  );
  telegramService.startScheduler();
  const analyticsService = new AnalyticsService(studioDb);

  const app = express();

  app.use(
    cors({
      origin: true,
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "25mb" }));
  app.use(express.urlencoded({ extended: true, limit: "25mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      dbPath: studioDb.dbPath,
      version: STUDIO_VERSION,
    });
  });

  app.use("/api/settings", createSettingsRouter(settingsService));
  app.use("/api/projects", createProjectsRouter(projectService));
  app.use("/api/plan", createPlanRouter(planService));
  app.use("/api/linter", createLinterRouter(linterService));
  app.use("/api/memory", createMemoryRouter(memoryService));
  app.use("/api/inbox", createInboxRouter(inboxService, voiceService));
  app.use("/api/articles", createArticlesRouter(articleAssetService, planService));
  app.use(
    "/api/publisher",
    createPublisherRouter(publisherService, planService, articleAssetService),
  );
  app.use("/api/telegram", createTelegramRouter(telegramService));
  app.use(
    "/api/agent",
    createAgentRouter(
      studioDb,
      settingsService,
      agentRegistry,
      planService,
      linterService,
      backgroundManager,
      articleAssetService,
      articleIllustrationService,
      memoryService,
      projectService,
    ),
  );
  app.use("/api/reels", createReelsRouter(reelService));
  app.use("/api/analytics", createAnalyticsRouter(analyticsService));

  // Unmatched API endpoints always return JSON 404
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API-маршрут не найден" });
  });

  // Optional production static serving of built React client
  if (process.env.STUDIO_SERVE_STATIC === "1") {
    const clientDistPath = path.resolve(__dirname, "../../client/dist");
    if (fs.existsSync(clientDistPath)) {
      app.use(express.static(clientDistPath));
      app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
        res.sendFile(path.join(clientDistPath, "index.html"));
      });
    }
  }

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      return;
    }

    const e = err as { statusCode?: number; status?: number; code?: string; message?: string };
    let statusCode = 500;
    if (typeof e?.statusCode === "number" && e.statusCode >= 400 && e.statusCode < 600) {
      statusCode = e.statusCode;
    } else if (typeof e?.status === "number" && e.status >= 400 && e.status < 600) {
      statusCode = e.status;
    } else if (e?.code === "LIMIT_FILE_SIZE") {
      statusCode = 413;
    }

    const message =
      typeof e?.message === "string" && e.message.trim().length > 0
        ? e.message
        : "Внутренняя ошибка сервера";

    if (statusCode >= 500) {
      console.error("[StudioServer] Error:", err);
    }

    res.status(statusCode).json({ error: message });
  });

  return {
    app,
    db: studioDb,
    close(): void {
      telegramService.stopScheduler();
      studioDb.close();
    },
  };
}
