import crypto from "node:crypto";
import type {
  ScheduledTgPost,
  TelegramPublishResponse,
  TelegramStatusResponse,
  TgPublishMode,
} from "@studio/shared";
import type { StudioDb } from "../db/database.js";
import type { PlanService } from "./planService.js";
import type { SettingsService } from "./settingsService.js";

const META_SESSION_KEY = "_meta.tgMtprotoSession";
const META_USER_KEY = "_meta.tgMtprotoUser";

interface ScheduledRow {
  id: string;
  item_id: string;
  channel: string;
  text: string;
  scheduled_at: string;
  status: string;
  error: string | null;
  created_at: string;
}

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Converts Cutdeck post Markdown into Telegram-safe HTML.
 */
export function markdownToTgHtml(markdown: string): string {
  const text = markdown.replace(/\r\n/g, "\n").trim();
  if (!text) return "";

  const codeBlocks: string[] = [];
  const withPlaceholders = text.replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, code: string) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${escapeHtml(code.trimEnd())}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const lines = withPlaceholders.split("\n");
  const out: string[] = [];
  let quoteBuf: string[] = [];

  const flushQuote = () => {
    if (quoteBuf.length === 0) return;
    out.push(`<blockquote>${quoteBuf.join("\n")}</blockquote>`);
    quoteBuf = [];
  };

  const formatInline = (line: string): string => {
    const inlineCodes: string[] = [];
    const safe = escapeHtml(line).replace(/`([^`\n]+)`/g, (_m, c: string) => {
      const idx = inlineCodes.length;
      inlineCodes.push(`<code>${c}</code>`);
      return `@@INLINECODE_${idx}@@`;
    });

    const formatted = safe
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<i>$2</i>");

    return formatted.replace(/@@INLINECODE_(\d+)@@/g, (_m, i: string) => inlineCodes[Number(i)] ?? "");
  };

  for (const rawLine of lines) {
    if (/^@@CODEBLOCK_\d+@@$/.test(rawLine.trim())) {
      flushQuote();
      out.push(rawLine.trim());
      continue;
    }
    const qMatch = rawLine.match(/^>\s?(.*)$/);
    if (qMatch) {
      quoteBuf.push(formatInline(qMatch[1]));
      continue;
    }
    flushQuote();
    out.push(formatInline(rawLine));
  }
  flushQuote();

  return out
    .join("\n")
    .replace(/@@CODEBLOCK_(\d+)@@/g, (_m, i: string) => codeBlocks[Number(i)] ?? "");
}

export function normalizeTgChannel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Accept https://t.me/channel_name or t.me/channel_name
  const urlMatch = trimmed.match(/^(?:https?:\/\/)?t\.me\/([a-zA-Z0-9_]+)\/?$/i);
  if (urlMatch) return `@${urlMatch[1]}`;
  if (/^-?\d+$/.test(trimmed)) return trimmed;
  return trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
}

export function parseScheduleTimestamp(raw?: string | null): Date | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Support "YYYY-MM-DD HH:MM" in local timezone
  const localMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/);
  if (localMatch) {
    const [, y, m, d, hh = "10", mm = "00"] = localMatch;
    const dt = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function buildPostUrl(channel: string, messageId?: number): string | undefined {
  if (!messageId) return undefined;
  const clean = normalizeTgChannel(channel);
  if (clean.startsWith("@")) {
    return `https://t.me/${clean.slice(1)}/${messageId}`;
  }
  return undefined;
}

interface PendingMtprotoLogin {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any;
  phone: string;
  phoneCodeHash: string;
  apiId: number;
  apiHash: string;
  createdAt: number;
}

export class TelegramService {
  private pendingLogin: PendingMtprotoLogin | null = null;
  private schedulerTimer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly studioDb: StudioDb,
    private readonly settingsService: SettingsService,
    private readonly planService: PlanService,
  ) {}

  startScheduler(): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void this.processDueScheduledPosts();
    }, 30_000);
    this.schedulerTimer.unref();
  }

  stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.pendingLogin) {
      const c = this.pendingLogin.client;
      this.pendingLogin = null;
      void Promise.resolve(c?.disconnect?.()).catch(() => {});
    }
  }

  private getMeta(key: string): string {
    const row = this.studioDb.db
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get(key) as { value: string } | undefined;
    if (!row) return "";
    try {
      const parsed = JSON.parse(row.value);
      return typeof parsed === "string" ? parsed : String(parsed ?? "");
    } catch {
      return row.value;
    }
  }

  private setMeta(key: string, value: string): void {
    const now = new Date().toISOString();
    if (!value) {
      this.studioDb.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
      return;
    }
    this.studioDb.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), now);
  }

  getStatus(): TelegramStatusResponse {
    const s = this.settingsService.getSettings();
    const session = this.getMeta(META_SESSION_KEY);
    const user = this.getMeta(META_USER_KEY);
    const pendingRow = this.studioDb.db
      .prepare("SELECT COUNT(*) as cnt FROM scheduled_tg_posts WHERE status = 'pending'")
      .get() as { cnt: number };

    return {
      mode: s.tgPublishMode || "bot",
      channel: s.tgChannel || "",
      botConfigured: Boolean((s.tgBotToken || "").trim()),
      mtprotoConfigured: Boolean((s.tgApiId || "").trim() && (s.tgApiHash || "").trim()),
      mtprotoConnected: Boolean(session.trim()),
      mtprotoUser: user || undefined,
      localScheduledCount: Number(pendingRow?.cnt || 0),
    };
  }

  listScheduled(): ScheduledTgPost[] {
    const rows = this.studioDb.db
      .prepare(
        `SELECT id, item_id, channel, text, scheduled_at, status, error, created_at
         FROM scheduled_tg_posts
         ORDER BY scheduled_at ASC`,
      )
      .all() as unknown as ScheduledRow[];
    return rows.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      channel: r.channel,
      text: r.text,
      scheduledAt: r.scheduled_at,
      status: r.status as ScheduledTgPost["status"],
      error: r.error,
      createdAt: r.created_at,
    }));
  }

  cancelScheduled(id: string): void {
    this.studioDb.db
      .prepare("UPDATE scheduled_tg_posts SET status = 'cancelled' WHERE id = ?")
      .run(id);
  }

  // --- Bot API ---
  private async callBotApi<T>(
    token: string,
    method: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const cleanToken = token.trim();
    if (!cleanToken) {
      throw httpError(400, "Укажите токен Telegram-бота в Настройках");
    }
    const url = `https://api.telegram.org/bot${encodeURIComponent(cleanToken)}/${method}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload ?? {}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: T;
      description?: string;
    };
    if (!res.ok || !data.ok) {
      throw httpError(
        400,
        `Telegram Bot API (${method}): ${data.description || `HTTP ${res.status}`}`,
      );
    }
    return data.result as T;
  }

  async testBot(overrides?: { token?: string; channel?: string }): Promise<{
    ok: boolean;
    botUsername?: string;
    channelTitle?: string;
    message: string;
  }> {
    const s = this.settingsService.getSettings();
    const token = (overrides?.token ?? s.tgBotToken ?? "").trim();
    const channel = normalizeTgChannel(overrides?.channel ?? s.tgChannel ?? "");

    const me = await this.callBotApi<{ username?: string; first_name?: string }>(token, "getMe");
    const botLabel = me.username ? `@${me.username}` : me.first_name || "Бот";

    if (!channel) {
      return {
        ok: true,
        botUsername: botLabel,
        message: `Бот ${botLabel} подключён. Укажите канал (@username или ID), чтобы проверить права публикации.`,
      };
    }

    const chat = await this.callBotApi<{ title?: string; username?: string; id?: number }>(
      token,
      "getChat",
      { chat_id: channel },
    );
    const chatLabel = chat.title || (chat.username ? `@${chat.username}` : channel);

    return {
      ok: true,
      botUsername: botLabel,
      channelTitle: chatLabel,
      message: `Бот ${botLabel} видит канал «${chatLabel}» (${channel})`,
    };
  }

  private async sendViaBot(
    token: string,
    channel: string,
    text: string,
  ): Promise<{ messageId: number; postUrl?: string }> {
    const chatId = normalizeTgChannel(channel);
    if (!chatId) {
      throw httpError(400, "Укажите Telegram-канал (например @my_test_channel)");
    }

    const html = markdownToTgHtml(text);
    try {
      const msg = await this.callBotApi<{ message_id: number }>(token, "sendMessage", {
        chat_id: chatId,
        text: html,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      return {
        messageId: msg.message_id,
        postUrl: buildPostUrl(chatId, msg.message_id),
      };
    } catch (err) {
      // Fallback to plain text if Telegram HTML parser rejects a tag
      const msgText = err instanceof Error ? err.message : "";
      if (/can't parse entities/i.test(msgText)) {
        const msg = await this.callBotApi<{ message_id: number }>(token, "sendMessage", {
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        });
        return {
          messageId: msg.message_id,
          postUrl: buildPostUrl(chatId, msg.message_id),
        };
      }
      throw err;
    }
  }

  // --- MTProto (GramJS) ---
  private async loadGramJs() {
    const tg = await import("telegram");
    const sessions = await import("telegram/sessions/index.js");
    const loggerMod = await import("telegram/extensions/Logger.js");
    return {
      TelegramClient: tg.TelegramClient,
      Api: tg.Api,
      StringSession: sessions.StringSession,
      Logger: loggerMod.Logger,
      LogLevel: loggerMod.LogLevel,
    };
  }

  private getMtprotoCredentials(overrides?: { apiId?: string; apiHash?: string }): {
    apiId: number;
    apiHash: string;
  } {
    const s = this.settingsService.getSettings();
    const rawId = (overrides?.apiId ?? s.tgApiId ?? "").trim();
    const apiHash = (overrides?.apiHash ?? s.tgApiHash ?? "").trim();
    const apiId = Number(rawId);
    if (!rawId || !Number.isInteger(apiId) || apiId <= 0 || !apiHash) {
      throw httpError(
        400,
        "Укажите API ID и API Hash с my.telegram.org в Настройках Telegram",
      );
    }
    return { apiId, apiHash };
  }

  async mtprotoSendCode(input: {
    phone: string;
    apiId?: string;
    apiHash?: string;
  }): Promise<{ ok: true; message: string }> {
    const phone = input.phone.trim();
    if (!phone) {
      throw httpError(400, "Введите номер телефона в формате +7...");
    }
    const { apiId, apiHash } = this.getMtprotoCredentials(input);
    const { TelegramClient, StringSession, Logger, LogLevel } = await this.loadGramJs();

    if (this.pendingLogin) {
      const old = this.pendingLogin.client;
      this.pendingLogin = null;
      void Promise.resolve(old?.disconnect?.()).catch(() => {});
    }

    const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
      connectionRetries: 3,
      baseLogger: new Logger(LogLevel.ERROR),
    });

    await client.connect();
    const sent = await client.sendCode({ apiId, apiHash }, phone);

    this.pendingLogin = {
      client,
      phone,
      phoneCodeHash: sent.phoneCodeHash,
      apiId,
      apiHash,
      createdAt: Date.now(),
    };

    return {
      ok: true,
      message: "Код отправлен в приложение Telegram (или по SMS). Введите его ниже.",
    };
  }

  async mtprotoVerifyCode(input: {
    code: string;
    password?: string;
  }): Promise<{ ok: boolean; needsPassword?: boolean; user?: string; message: string }> {
    const pending = this.pendingLogin;
    if (!pending) {
      throw httpError(400, "Сначала нажмите «Отправить код»");
    }
    const code = input.code.trim();
    const password = (input.password || "").trim();
    if (!code && !password) {
      throw httpError(400, "Введите код подтверждения из Telegram");
    }

    const { Api } = await this.loadGramJs();
    const { client, phone, phoneCodeHash, apiId, apiHash } = pending;

    try {
      if (code) {
        try {
          await client.invoke(
            new Api.auth.SignIn({
              phoneNumber: phone,
              phoneCodeHash,
              phoneCode: code,
            }),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("SESSION_PASSWORD_NEEDED")) {
            if (!password) {
              return {
                ok: false,
                needsPassword: true,
                message: "Включена двухфакторная защита (2FA) — введите облачный пароль Telegram.",
              };
            }
            await client.signInWithPassword(
              { apiId, apiHash },
              {
                password: async () => password,
                onError: (e: Error) => {
                  throw e;
                },
              },
            );
          } else {
            throw err;
          }
        }
      } else if (password) {
        await client.signInWithPassword(
          { apiId, apiHash },
          {
            password: async () => password,
            onError: (e: Error) => {
              throw e;
            },
          },
        );
      }

      const me = (await client.getMe()) as { username?: string; firstName?: string };
      const userLabel = me?.username
        ? `@${me.username}`
        : me?.firstName || phone;
      const savedSession = String(client.session.save() || "");

      this.setMeta(META_SESSION_KEY, savedSession);
      this.setMeta(META_USER_KEY, userLabel);

      this.pendingLogin = null;
      await client.disconnect().catch(() => {});

      return {
        ok: true,
        user: userLabel,
        message: `Вход выполнен (${userLabel}). Сессия сохранена локально.`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw httpError(400, `Ошибка входа в Telegram: ${msg}`);
    }
  }

  async mtprotoLogout(): Promise<{ ok: true }> {
    this.setMeta(META_SESSION_KEY, "");
    this.setMeta(META_USER_KEY, "");
    if (this.pendingLogin) {
      const old = this.pendingLogin.client;
      this.pendingLogin = null;
      await Promise.resolve(old?.disconnect?.()).catch(() => {});
    }
    return { ok: true };
  }

  private async withMtprotoClient<T>(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fn: (client: any) => Promise<T>,
  ): Promise<T> {
    const sessionStr = this.getMeta(META_SESSION_KEY).trim();
    if (!sessionStr) {
      throw httpError(400, "Сначала войдите в личный аккаунт Telegram в Настройках");
    }
    const { apiId, apiHash } = this.getMtprotoCredentials();
    const { TelegramClient, StringSession, Logger, LogLevel } = await this.loadGramJs();

    const client = new TelegramClient(new StringSession(sessionStr), apiId, apiHash, {
      connectionRetries: 3,
      baseLogger: new Logger(LogLevel.ERROR),
    });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.disconnect().catch(() => {});
    }
  }

  async testMtproto(channelOverride?: string): Promise<{
    ok: boolean;
    user?: string;
    channelTitle?: string;
    message: string;
  }> {
    const s = this.settingsService.getSettings();
    const channel = normalizeTgChannel(channelOverride ?? s.tgChannel ?? "");

    return this.withMtprotoClient(async (client) => {
      const me = (await client.getMe()) as { username?: string; firstName?: string };
      const userLabel = me?.username ? `@${me.username}` : me?.firstName || "Аккаунт";
      this.setMeta(META_USER_KEY, userLabel);

      if (!channel) {
        return {
          ok: true,
          user: userLabel,
          message: `Аккаунт ${userLabel} подключён. Укажите канал для проверки доступа.`,
        };
      }

      const entity = (await client.getEntity(channel)) as { title?: string; username?: string };
      const title = entity?.title || (entity?.username ? `@${entity.username}` : channel);
      return {
        ok: true,
        user: userLabel,
        channelTitle: title,
        message: `Аккаунт ${userLabel} видит канал «${title}» (${channel}) — готова нативная отложка Telegram.`,
      };
    });
  }

  private async sendViaMtproto(
    channel: string,
    text: string,
    scheduleUnix?: number,
  ): Promise<{ messageId?: number; postUrl?: string }> {
    const target = normalizeTgChannel(channel);
    if (!target) {
      throw httpError(400, "Укажите Telegram-канал (например @my_test_channel)");
    }
    const html = markdownToTgHtml(text);

    return this.withMtprotoClient(async (client) => {
      const entity = await client.getEntity(target);
      let sent: { id?: number };
      try {
        sent = (await client.sendMessage(entity, {
          message: html,
          parseMode: "html",
          linkPreview: false,
          ...(scheduleUnix ? { schedule: scheduleUnix } : {}),
        })) as { id?: number };
      } catch {
        sent = (await client.sendMessage(entity, {
          message: text,
          linkPreview: false,
          ...(scheduleUnix ? { schedule: scheduleUnix } : {}),
        })) as { id?: number };
      }
      const messageId = typeof sent?.id === "number" ? sent.id : undefined;
      return {
        messageId,
        postUrl: scheduleUnix ? undefined : buildPostUrl(target, messageId),
      };
    });
  }

  // --- Unified Publish / Schedule ---
  async publishPost(input: {
    itemId?: string;
    text?: string;
    channel?: string;
    mode?: TgPublishMode;
    scheduleAt?: string | null;
  }): Promise<TelegramPublishResponse> {
    const s = this.settingsService.getSettings();
    const mode: TgPublishMode = input.mode || s.tgPublishMode || "bot";
    const channel = normalizeTgChannel(input.channel ?? s.tgChannel ?? "");
    if (!channel) {
      throw httpError(400, "Укажите Telegram-канал в Настройках или в окне отправки");
    }

    const item = input.itemId ? this.planService.getItem(input.itemId) : null;
    const text = (input.text ?? item?.body ?? "").trim();
    if (!text) {
      throw httpError(400, "Текст поста пуст");
    }

    const scheduleDate = parseScheduleTimestamp(input.scheduleAt);
    const isFutureSchedule = Boolean(scheduleDate && scheduleDate.getTime() > Date.now() + 30_000);

    const markItemUpdated = (
      nextStatus: "scheduled" | "published",
      postUrl?: string,
      scheduledLabel?: string,
    ) => {
      if (!item) return;
      const links = [...(item.links ?? [])];
      if (postUrl && !links.some((l) => l.url === postUrl)) {
        links.push({ label: `Telegram (${channel})`, url: postUrl });
      }
      this.planService.updateItem(item.id, {
        status: nextStatus,
        date: scheduledLabel ?? item.date ?? new Date().toISOString().slice(0, 10),
        links,
      });
    };

    if (mode === "mtproto") {
      const scheduleUnix = isFutureSchedule
        ? Math.floor(scheduleDate!.getTime() / 1000)
        : undefined;
      const res = await this.sendViaMtproto(channel, text, scheduleUnix);
      const formattedDate = scheduleDate
        ? `${scheduleDate.getFullYear()}-${String(scheduleDate.getMonth() + 1).padStart(2, "0")}-${String(scheduleDate.getDate()).padStart(2, "0")} ${String(scheduleDate.getHours()).padStart(2, "0")}:${String(scheduleDate.getMinutes()).padStart(2, "0")}`
        : undefined;

      markItemUpdated(isFutureSchedule ? "scheduled" : "published", res.postUrl, formattedDate);

      return {
        ok: true,
        mode: "mtproto",
        scheduled: isFutureSchedule,
        serverScheduled: isFutureSchedule,
        messageId: res.messageId,
        postUrl: res.postUrl,
        scheduledFor: formattedDate,
        message: isFutureSchedule
          ? `Пост поставлен в нативную отложку Telegram (${channel}) на ${formattedDate}`
          : `Пост опубликован в ${channel}`,
      };
    }

    // Bot API mode
    const token = (s.tgBotToken || "").trim();
    if (!token) {
      throw httpError(400, "Укажите токен Telegram-бота в Настройках");
    }

    if (isFutureSchedule) {
      const id = `tgs-${crypto.randomUUID().slice(0, 10)}`;
      const iso = scheduleDate!.toISOString();
      const formattedDate = `${scheduleDate!.getFullYear()}-${String(scheduleDate!.getMonth() + 1).padStart(2, "0")}-${String(scheduleDate!.getDate()).padStart(2, "0")} ${String(scheduleDate!.getHours()).padStart(2, "0")}:${String(scheduleDate!.getMinutes()).padStart(2, "0")}`;

      this.studioDb.db
        .prepare(
          `INSERT INTO scheduled_tg_posts (id, item_id, channel, text, scheduled_at, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        )
        .run(id, item?.id ?? "", channel, text, iso, new Date().toISOString());

      markItemUpdated("scheduled", undefined, formattedDate);

      return {
        ok: true,
        mode: "bot",
        scheduled: true,
        serverScheduled: false,
        scheduledFor: formattedDate,
        message: `Пост поставлен в локальную очередь Cutdeck (${channel}) на ${formattedDate} (для серверной отложки переключите режим на MTProto)`,
      };
    }

    const sent = await this.sendViaBot(token, channel, text);
    markItemUpdated("published", sent.postUrl);

    return {
      ok: true,
      mode: "bot",
      scheduled: false,
      serverScheduled: false,
      messageId: sent.messageId,
      postUrl: sent.postUrl,
      message: `Пост опубликован ботом в ${channel}`,
    };
  }

  async processDueScheduledPosts(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const nowIso = new Date().toISOString();
      const due = this.studioDb.db
        .prepare(
          `SELECT id, item_id, channel, text, scheduled_at, status, error, created_at
           FROM scheduled_tg_posts
           WHERE status = 'pending' AND scheduled_at <= ?
           ORDER BY scheduled_at ASC
           LIMIT 5`,
        )
        .all(nowIso) as unknown as ScheduledRow[];

      if (due.length === 0) return;

      const s = this.settingsService.getSettings();
      const token = (s.tgBotToken || "").trim();

      for (const row of due) {
        try {
          const sent = await this.sendViaBot(token, row.channel, row.text);
          this.studioDb.db
            .prepare("UPDATE scheduled_tg_posts SET status = 'sent', error = NULL WHERE id = ?")
            .run(row.id);

          if (row.item_id) {
            const item = this.planService.getItem(row.item_id);
            if (item) {
              const links = [...(item.links ?? [])];
              if (sent.postUrl && !links.some((l) => l.url === sent.postUrl)) {
                links.push({ label: `Telegram (${row.channel})`, url: sent.postUrl });
              }
              this.planService.updateItem(item.id, { status: "published", links });
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.studioDb.db
            .prepare("UPDATE scheduled_tg_posts SET status = 'error', error = ? WHERE id = ?")
            .run(msg, row.id);
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}
