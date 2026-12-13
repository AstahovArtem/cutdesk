import type {
  UiAnalyticsSummary,
  UiEventInput,
  UiEventType,
  UiScreenUsage,
  UiTargetUsage,
} from "@studio/shared";
import type { StudioDb } from "../db/database.js";

const VALID_EVENT_TYPES = new Set<UiEventType>(["nav", "click", "shortcut"]);

const KNOWN_SCREENS: ReadonlyArray<{ screen: string; label: string }> = [
  { screen: "inbox", label: "Инбокс" },
  { screen: "plan", label: "План" },
  { screen: "tg", label: "Telegram" },
  { screen: "threads", label: "Threads" },
  { screen: "reels", label: "Reels" },
  { screen: "articles", label: "Статьи" },
  { screen: "strategy", label: "Стратегия" },
  { screen: "settings", label: "Настройки" },
];

const SCREEN_LABEL_MAP = new Map(KNOWN_SCREENS.map((s) => [s.screen, s.label]));

const MAX_BATCH = 100;
const MAX_STORED_EVENTS = 100_000;

export class AnalyticsService {
  constructor(private readonly studioDb: StudioDb) {}

  recordEvents(rawEvents: UiEventInput[]): { inserted: number } {
    if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
      return { inserted: 0 };
    }
    const batch = rawEvents.slice(0, MAX_BATCH);
    const now = new Date().toISOString();
    const stmt = this.studioDb.db.prepare(
      `INSERT INTO ui_events (session_id, event_type, screen, target, label, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    let inserted = 0;
    this.studioDb.db.exec("BEGIN");
    try {
      for (const ev of batch) {
        if (!ev || typeof ev !== "object") continue;
        const eventType = VALID_EVENT_TYPES.has(ev.eventType) ? ev.eventType : null;
        const screen = typeof ev.screen === "string" ? ev.screen.trim().slice(0, 64) : "";
        const target = typeof ev.target === "string" ? ev.target.trim().slice(0, 140) : "";
        if (!eventType || !screen || !target) continue;

        const sessionId =
          typeof ev.sessionId === "string" && ev.sessionId.trim()
            ? ev.sessionId.trim().slice(0, 64)
            : "unknown";
        const label =
          typeof ev.label === "string" ? ev.label.trim().replace(/\s+/g, " ").slice(0, 120) : "";
        const metaJson =
          ev.meta && typeof ev.meta === "object" && !Array.isArray(ev.meta)
            ? JSON.stringify(ev.meta).slice(0, 1000)
            : "{}";
        const createdAt =
          typeof ev.createdAt === "string" && /^\d{4}-\d{2}-\d{2}T/.test(ev.createdAt)
            ? ev.createdAt
            : now;

        stmt.run(sessionId, eventType, screen, target, label, metaJson, createdAt);
        inserted += 1;
      }
      this.studioDb.db.exec("COMMIT");
    } catch (err) {
      this.studioDb.db.exec("ROLLBACK");
      throw err;
    }

    // Keep table bounded
    try {
      const countRow = this.studioDb.db
        .prepare("SELECT COUNT(*) AS cnt FROM ui_events")
        .get() as { cnt: number };
      if (countRow && countRow.cnt > MAX_STORED_EVENTS) {
        const overflow = countRow.cnt - MAX_STORED_EVENTS;
        this.studioDb.db
          .prepare(
            "DELETE FROM ui_events WHERE id IN (SELECT id FROM ui_events ORDER BY id ASC LIMIT ?)"
          )
          .run(overflow);
      }
    } catch {
      // ignore pruning error
    }

    return { inserted };
  }

  getSummary(days = 30): UiAnalyticsSummary {
    const safeDays = Number.isFinite(days) ? Math.max(0, Math.min(3650, Math.round(days))) : 30;
    const cutoffIso =
      safeDays > 0
        ? new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString()
        : "";
    const whereClause = cutoffIso ? "WHERE created_at >= ?" : "";
    const params = cutoffIso ? [cutoffIso] : [];

    const totalsRow = this.studioDb.db
      .prepare(
        `SELECT
           COUNT(*) AS total_events,
           SUM(CASE WHEN event_type = 'click' THEN 1 ELSE 0 END) AS total_clicks,
           SUM(CASE WHEN event_type = 'nav' THEN 1 ELSE 0 END) AS total_navs,
           SUM(CASE WHEN event_type = 'shortcut' THEN 1 ELSE 0 END) AS total_shortcuts,
           COUNT(DISTINCT session_id) AS sessions_count,
           COUNT(DISTINCT substr(created_at, 1, 10)) AS active_days
         FROM ui_events ${whereClause}`
      )
      .get(...params) as {
      total_events: number;
      total_clicks: number | null;
      total_navs: number | null;
      total_shortcuts: number | null;
      sessions_count: number;
      active_days: number;
    };

    const totalEvents = Number(totalsRow?.total_events || 0);
    const totalClicks = Number(totalsRow?.total_clicks || 0);
    const totalNavs = Number(totalsRow?.total_navs || 0);
    const totalShortcuts = Number(totalsRow?.total_shortcuts || 0);
    const sessionsCount = Number(totalsRow?.sessions_count || 0);
    const activeDays = Number(totalsRow?.active_days || 0);

    const screenRows = this.studioDb.db
      .prepare(
        `SELECT
           screen,
           SUM(CASE WHEN event_type = 'nav' THEN 1 ELSE 0 END) AS visits,
           SUM(CASE WHEN event_type = 'click' THEN 1 ELSE 0 END) AS clicks,
           COUNT(*) AS total,
           MAX(created_at) AS last_used_at
         FROM ui_events ${whereClause}
         GROUP BY screen`
      )
      .all(...params) as Array<{
      screen: string;
      visits: number;
      clicks: number;
      total: number;
      last_used_at: string | null;
    }>;

    const screenMap = new Map(screenRows.map((r) => [r.screen, r]));
    const allScreenKeys = new Set<string>([
      ...KNOWN_SCREENS.map((s) => s.screen),
      ...screenRows.map((r) => r.screen),
    ]);

    const byScreen: UiScreenUsage[] = Array.from(allScreenKeys)
      .map((screen) => {
        const row = screenMap.get(screen);
        const visits = Number(row?.visits || 0);
        const clicks = Number(row?.clicks || 0);
        const total = Number(row?.total || 0);
        return {
          screen,
          label: SCREEN_LABEL_MAP.get(screen) ?? screen,
          visits,
          clicks,
          total,
          sharePct: totalEvents > 0 ? Math.round((total / totalEvents) * 100) : 0,
          lastUsedAt: row?.last_used_at ?? null,
        };
      })
      .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));

    const unusedScreens = KNOWN_SCREENS.filter((s) => {
      const r = screenMap.get(s.screen);
      return !r || Number(r.total) === 0;
    });

    const targetWhere = cutoffIso
      ? "WHERE created_at >= ? AND event_type IN ('click', 'shortcut')"
      : "WHERE event_type IN ('click', 'shortcut')";

    const targetRows = this.studioDb.db
      .prepare(
        `SELECT
           screen,
           target,
           MAX(CASE WHEN label <> '' THEN label ELSE target END) AS label,
           event_type,
           COUNT(*) AS cnt,
           MAX(created_at) AS last_used_at
         FROM ui_events ${targetWhere}
         GROUP BY screen, target, event_type
         ORDER BY cnt DESC, last_used_at DESC
         LIMIT 200`
      )
      .all(...params) as Array<{
      screen: string;
      target: string;
      label: string;
      event_type: UiEventType;
      cnt: number;
      last_used_at: string;
    }>;

    const allTargets: UiTargetUsage[] = targetRows.map((r) => ({
      screen: r.screen,
      target: r.target,
      label: r.label || r.target,
      eventType: r.event_type,
      count: Number(r.cnt),
      lastUsedAt: r.last_used_at,
    }));

    const topTargets = allTargets.slice(0, 25);
    const rareTargets = allTargets
      .filter((t) => t.count <= 2)
      .sort((a, b) => a.count - b.count || a.lastUsedAt.localeCompare(b.lastUsedAt))
      .slice(0, 25);

    const dailyRows = this.studioDb.db
      .prepare(
        `SELECT
           substr(created_at, 1, 10) AS day,
           COUNT(*) AS events,
           SUM(CASE WHEN event_type = 'click' THEN 1 ELSE 0 END) AS clicks
         FROM ui_events ${whereClause}
         GROUP BY substr(created_at, 1, 10)
         ORDER BY day ASC
         LIMIT 90`
      )
      .all(...params) as Array<{ day: string; events: number; clicks: number }>;

    const recentRows = this.studioDb.db
      .prepare(
        `SELECT id, event_type, screen, target, label, created_at
         FROM ui_events ${whereClause}
         ORDER BY id DESC
         LIMIT 30`
      )
      .all(...params) as Array<{
      id: number;
      event_type: UiEventType;
      screen: string;
      target: string;
      label: string;
      created_at: string;
    }>;

    return {
      days: safeDays,
      totalEvents,
      totalClicks,
      totalNavs,
      totalShortcuts,
      sessionsCount,
      activeDays,
      byScreen,
      unusedScreens,
      topTargets,
      rareTargets,
      dailyActivity: dailyRows.map((d) => ({
        day: d.day,
        events: Number(d.events),
        clicks: Number(d.clicks || 0),
      })),
      recentEvents: recentRows.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        screen: r.screen,
        target: r.target,
        label: r.label || r.target,
        createdAt: r.created_at,
      })),
    };
  }

  clearEvents(): { deleted: number } {
    const info = this.studioDb.db.prepare("DELETE FROM ui_events").run();
    return { deleted: Number(info.changes ?? 0) };
  }
}
