import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface StudioDb {
  db: DatabaseSync;
  dbPath: string;
  close(): void;
}

export function getDefaultWorkspaceRoot(): string {
  if (process.env.STUDIO_WORKSPACE_ROOT) {
    return process.env.STUDIO_WORKSPACE_ROOT;
  }
  const parentCandidate = path.resolve(__dirname, "../../../..");
  if (fs.existsSync(path.join(parentCandidate, "content-plan", "plan.js"))) {
    return parentCandidate;
  }
  const homeWorkspace = path.join(process.env.HOME || parentCandidate, "CutdeckWorkspace");
  if (fs.existsSync(homeWorkspace)) {
    return homeWorkspace;
  }
  return parentCandidate;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🚀',
  color TEXT NOT NULL DEFAULT '#f59e0b',
  description TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT '',
  content_tilt TEXT NOT NULL DEFAULT '',
  tone_of_voice TEXT NOT NULL DEFAULT '',
  enabled_channels_json TEXT NOT NULL DEFAULT '["tg","reel","article","threads"]',
  channel_roles_json TEXT NOT NULL DEFAULT '{"reel":"awareness","threads":"awareness","article":"awareness","tg":"trust"}',
  cadence_json TEXT NOT NULL DEFAULT '{"tg":{"days":[1,3,5],"time":"10:00"}}',
  settings_json TEXT NOT NULL DEFAULT '{}',
  is_archived INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_goals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  metric_label TEXT NOT NULL DEFAULT '',
  target_value REAL NOT NULL DEFAULT 0,
  current_value REAL NOT NULL DEFAULT 0,
  deadline TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  goal_id TEXT,
  title TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  core_message TEXT NOT NULL DEFAULT '',
  target_cta TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#6366f1',
  status TEXT NOT NULL DEFAULT 'active',
  start_date TEXT,
  end_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS content_metrics (
  item_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  views INTEGER,
  reactions INTEGER,
  comments INTEGER,
  shares INTEGER,
  clicks INTEGER,
  leads INTEGER,
  rating TEXT,
  takeaway TEXT NOT NULL DEFAULT '',
  recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS topics (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '📁',
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS content_items (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  role TEXT,
  format TEXT,
  date TEXT,
  body TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  hook_title TEXT NOT NULL DEFAULT '',
  cheat_sheet TEXT NOT NULL DEFAULT '',
  links_json TEXT NOT NULL DEFAULT '[]',
  related_item_id TEXT,
  reel_dir TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inbox_entries (
  id TEXT PRIMARY KEY,
  raw_text TEXT NOT NULL,
  source TEXT NOT NULL,
  audio_path TEXT,
  ai_result_json TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  item_id TEXT,
  scope TEXT NOT NULL,
  provider TEXT NOT NULL,
  external_session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reel_jobs (
  id TEXT PRIMARY KEY,
  item_id TEXT,
  reel_dir TEXT NOT NULL,
  source_video TEXT NOT NULL,
  step TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  current_stage TEXT NOT NULL DEFAULT '',
  title_text TEXT NOT NULL DEFAULT '',
  output_video TEXT,
  cover_image TEXT,
  sheet_image TEXT,
  duration_before REAL,
  duration_after REAL,
  logs TEXT NOT NULL DEFAULT '',
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS reel_revisions (
  id TEXT PRIMARY KEY,
  item_id TEXT,
  reel_dir TEXT NOT NULL,
  feedback_text TEXT NOT NULL,
  screenshot_path TEXT,
  config_diff_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  ai_summary TEXT,
  job_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reel_analyses (
  id TEXT PRIMARY KEY,
  reel_dir TEXT NOT NULL UNIQUE,
  item_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  suggested_title TEXT NOT NULL DEFAULT '',
  suggested_caption TEXT NOT NULL DEFAULT '',
  hook_assessment TEXT NOT NULL DEFAULT '',
  visual_notes TEXT NOT NULL DEFAULT '',
  auto_fixes_json TEXT NOT NULL DEFAULT '{}',
  suggestions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  scope TEXT NOT NULL,
  prompt_preview TEXT NOT NULL,
  status TEXT NOT NULL,
  duration_ms INTEGER,
  output_preview TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS post_versions (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  label TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS article_assets (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  original_name TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT 'image/png',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS author_memory (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'fact',
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_tg_posts (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  text TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ui_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  screen TEXT NOT NULL,
  target TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_content_items_topic_id ON content_items(topic_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_scope_item ON chat_sessions(scope, item_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session_id ON chat_messages(session_id);
CREATE INDEX IF NOT EXISTS idx_reel_jobs_reel_dir ON reel_jobs(reel_dir);
CREATE INDEX IF NOT EXISTS idx_reel_revisions_reel_dir ON reel_revisions(reel_dir);
CREATE INDEX IF NOT EXISTS idx_agent_runs_created_at ON agent_runs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_post_versions_item_created ON post_versions(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_article_assets_item_id ON article_assets(item_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_author_memory_cat_updated ON author_memory(category, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_scheduled_tg_posts_status_at ON scheduled_tg_posts(status, scheduled_at ASC);
CREATE INDEX IF NOT EXISTS idx_project_goals_project ON project_goals(project_id, status);
CREATE INDEX IF NOT EXISTS idx_campaigns_project ON campaigns(project_id, status);
CREATE INDEX IF NOT EXISTS idx_content_metrics_project ON content_metrics(project_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_ui_events_created_at ON ui_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ui_events_screen_target ON ui_events(screen, target);
`;

export function initDatabase(dbPath?: string, workspaceRoot?: string): StudioDb {
  const root = workspaceRoot || getDefaultWorkspaceRoot();
  const resolvedDbPath =
    dbPath || process.env.STUDIO_DB_PATH || path.resolve(root, "studio/data/studio.db");

  if (resolvedDbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedDbPath);

  if (resolvedDbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);

  // Additive schema migrations for existing SQLite databases
  const itemCols = new Set(
    (
      db.prepare("PRAGMA table_info(content_items)").all() as Array<{
        name: string;
      }>
    ).map((c) => c.name),
  );
  if (!itemCols.has("reel_goal")) {
    db.exec("ALTER TABLE content_items ADD COLUMN reel_goal TEXT;");
  }
  if (!itemCols.has("series")) {
    db.exec("ALTER TABLE content_items ADD COLUMN series TEXT NOT NULL DEFAULT '';");
  }
  if (!itemCols.has("shot_notes")) {
    db.exec("ALTER TABLE content_items ADD COLUMN shot_notes TEXT NOT NULL DEFAULT '';");
  }
  if (!itemCols.has("caption")) {
    db.exec("ALTER TABLE content_items ADD COLUMN caption TEXT NOT NULL DEFAULT '';");
  }
  if (!itemCols.has("platform")) {
    db.exec("ALTER TABLE content_items ADD COLUMN platform TEXT;");
  }
  if (!itemCols.has("article_goal")) {
    db.exec("ALTER TABLE content_items ADD COLUMN article_goal TEXT;");
  }
  if (!itemCols.has("hubs")) {
    db.exec("ALTER TABLE content_items ADD COLUMN hubs TEXT NOT NULL DEFAULT '';");
  }
  if (!itemCols.has("publish_meta_json")) {
    db.exec("ALTER TABLE content_items ADD COLUMN publish_meta_json TEXT NOT NULL DEFAULT '';");
  }
  if (!itemCols.has("project_id")) {
    db.exec("ALTER TABLE content_items ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';");
  }
  if (!itemCols.has("campaign_id")) {
    db.exec("ALTER TABLE content_items ADD COLUMN campaign_id TEXT;");
  }
  if (!itemCols.has("campaign_order")) {
    db.exec("ALTER TABLE content_items ADD COLUMN campaign_order INTEGER;");
  }
  if (!itemCols.has("campaign_role")) {
    db.exec("ALTER TABLE content_items ADD COLUMN campaign_role TEXT;");
  }
  if (!itemCols.has("funnel_stage")) {
    db.exec("ALTER TABLE content_items ADD COLUMN funnel_stage TEXT;");
  }
  if (!itemCols.has("in_plan")) {
    db.exec("ALTER TABLE content_items ADD COLUMN in_plan INTEGER NOT NULL DEFAULT 1;");
  }
  if (!itemCols.has("threads_goal")) {
    db.exec("ALTER TABLE content_items ADD COLUMN threads_goal TEXT;");
  }
  if (!itemCols.has("threads_format")) {
    db.exec("ALTER TABLE content_items ADD COLUMN threads_format TEXT;");
  }
  if (!itemCols.has("threads_topic_tag")) {
    db.exec("ALTER TABLE content_items ADD COLUMN threads_topic_tag TEXT NOT NULL DEFAULT '';");
  }
  if (!itemCols.has("threads_reply")) {
    db.exec("ALTER TABLE content_items ADD COLUMN threads_reply TEXT NOT NULL DEFAULT '';");
  }

  const topicCols = new Set(
    (
      db.prepare("PRAGMA table_info(topics)").all() as Array<{ name: string }>
    ).map((c) => c.name),
  );
  if (!topicCols.has("project_id")) {
    db.exec("ALTER TABLE topics ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';");
  }
  if (!topicCols.has("description")) {
    db.exec("ALTER TABLE topics ADD COLUMN description TEXT NOT NULL DEFAULT '';");
  }
  if (!topicCols.has("target_share")) {
    db.exec("ALTER TABLE topics ADD COLUMN target_share INTEGER;");
  }

  const inboxCols = new Set(
    (
      db.prepare("PRAGMA table_info(inbox_entries)").all() as Array<{ name: string }>
    ).map((c) => c.name),
  );
  if (!inboxCols.has("project_id")) {
    db.exec("ALTER TABLE inbox_entries ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';");
  }

  const memCols = new Set(
    (
      db.prepare("PRAGMA table_info(author_memory)").all() as Array<{ name: string }>
    ).map((c) => c.name),
  );
  if (!memCols.has("project_id")) {
    db.exec("ALTER TABLE author_memory ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';");
  }
  if (!memCols.has("is_global")) {
    db.exec("ALTER TABLE author_memory ADD COLUMN is_global INTEGER NOT NULL DEFAULT 0;");
  }

  const chatCols = new Set(
    (
      db.prepare("PRAGMA table_info(chat_sessions)").all() as Array<{ name: string }>
    ).map((c) => c.name),
  );
  if (!chatCols.has("project_id")) {
    db.exec("ALTER TABLE chat_sessions ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';");
  }

  const schedCols = new Set(
    (
      db.prepare("PRAGMA table_info(scheduled_tg_posts)").all() as Array<{ name: string }>
    ).map((c) => c.name),
  );
  if (!schedCols.has("project_id")) {
    db.exec("ALTER TABLE scheduled_tg_posts ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default';");
  }

  db.exec("CREATE INDEX IF NOT EXISTS idx_content_items_project ON content_items(project_id, status);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_content_items_campaign ON content_items(campaign_id, campaign_order);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_topics_project ON topics(project_id, sort_order);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_inbox_project ON inbox_entries(project_id, created_at DESC);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_author_memory_project ON author_memory(project_id, is_global);");

  // Ensure default project exists so all legacy data belongs to it seamlessly
  const projectCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM projects")
    .get() as { cnt: number };
  if (projectCountRow.cnt === 0) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (
        id, slug, name, emoji, color, description, audience, content_tilt, tone_of_voice,
        enabled_channels_json, channel_roles_json, cadence_json, settings_json,
        is_archived, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
    ).run(
      "default",
      "main",
      "Основной",
      "🚀",
      "#f59e0b",
      "Главный рабочий проект Cutdeck",
      "",
      "",
      "",
      JSON.stringify(["tg", "reel", "article", "threads"]),
      JSON.stringify({ reel: "awareness", threads: "awareness", article: "awareness", tg: "trust" }),
      JSON.stringify({ tg: { days: [1, 3, 5], time: "10:00" } }),
      JSON.stringify({}),
      now,
      now,
    );
  }

  // One-time idempotent migration: enable Threads on the existing default project
  const threadsMigrated = db
    .prepare("SELECT value FROM settings WHERE key = '_meta.threadsChannelAdded'")
    .get() as { value: string } | undefined;
  if (!threadsMigrated) {
    const defProj = db
      .prepare("SELECT id, enabled_channels_json, channel_roles_json FROM projects WHERE id = 'default'")
      .get() as { id: string; enabled_channels_json: string; channel_roles_json: string } | undefined;
    const now = new Date().toISOString();
    if (defProj) {
      try {
        const ch = JSON.parse(defProj.enabled_channels_json || "[]");
        const roles = JSON.parse(defProj.channel_roles_json || "{}");
        if (Array.isArray(ch) && !ch.includes("threads")) {
          ch.push("threads");
          if (roles && typeof roles === "object" && !roles.threads) {
            roles.threads = "awareness";
          }
          db.prepare(
            "UPDATE projects SET enabled_channels_json = ?, channel_roles_json = ?, updated_at = ? WHERE id = 'default'",
          ).run(JSON.stringify(ch), JSON.stringify(roles), now);
        }
      } catch {
        // ignore malformed json
      }
    }
    db.prepare(
      "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('_meta.threadsChannelAdded', '1', ?)",
    ).run(now);
  }

  // Backfill unified funnel_stage from legacy channel-specific fields
  db.exec(`
    UPDATE content_items
    SET funnel_stage = CASE
      WHEN type = 'reel' AND reel_goal = 'convert' THEN 'conversion'
      WHEN type = 'reel' AND reel_goal = 'trust' THEN 'trust'
      WHEN type = 'reel' THEN 'awareness'
      WHEN type = 'threads' AND threads_goal = 'convert' THEN 'conversion'
      WHEN type = 'threads' AND threads_goal = 'trust' THEN 'trust'
      WHEN type = 'threads' THEN 'awareness'
      WHEN type = 'article' AND article_goal = 'native_promo' THEN 'conversion'
      WHEN type = 'article' AND article_goal = 'case' THEN 'trust'
      WHEN type = 'article' THEN 'awareness'
      WHEN type = 'tg' AND role = 'diary' THEN 'trust'
      ELSE 'awareness'
    END
    WHERE funnel_stage IS NULL OR funnel_stage = '';
  `);

  let closed = false;
  return {
    db,
    dbPath: resolvedDbPath,
    close(): void {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
