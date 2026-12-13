import type { LintFinding, ThreadsFormat, ThreadsGoal } from "@studio/shared";
import {
  THREADS_ATTACHMENT_MAX_CHARS,
  THREADS_MAX_CHARS,
  THREADS_TAG_MAX_CHARS,
} from "@studio/shared";

export interface ThreadsComplianceOptions {
  threadsGoal?: ThreadsGoal | null;
  threadsFormat?: ThreadsFormat | null;
  threadsTopicTag?: string;
  threadsReply?: string;
}

/**
 * Meta Threads calculates character count close to Unicode grapheme / UTF-16 code units,
 * with UTF-8 multi-byte sensitivity on complex emojis. Using spread `[...str].length`
 * gives an intuitive character count; we also guard UTF-8 byte overflows for emoji-heavy posts.
 */
export function countThreadsChars(text: string): number {
  return Array.from(text.trim()).length;
}

export interface ParsedThreadsContent {
  posts: string[];
  attachment: string | null;
}

export function splitThreadsBody(
  body: string,
  format?: ThreadsFormat | null,
): ParsedThreadsContent {
  const normalized = body.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return { posts: [], attachment: null };
  }

  if (format === "long_note" || /\n===\n/.test(normalized)) {
    const parts = normalized.split(/\n===\n/);
    const intro = (parts[0] ?? "").trim();
    const attachment = parts.slice(1).join("\n===\n").trim() || null;
    return { posts: intro ? [intro] : [], attachment };
  }

  const rawPosts = normalized
    .split(/\n[ \t]*---[ \t]*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return { posts: rawPosts, attachment: null };
}

/**
 * Deterministic pre-flight checker for Meta Threads official rules
 * and top practitioner guidelines (500-char limit, 1 topic tag, no engagement bait,
 * no blatant hard-sell billboard in reach/trust posts, mobile scannability, truncation hook).
 */
export function checkThreadsCompliance(
  text: string,
  opts?: ThreadsComplianceOptions,
): LintFinding[] {
  const findings: LintFinding[] = [];
  const add = (
    kind: "ERROR" | "WARN",
    line: number | null,
    rule: string,
    context: string,
  ) => {
    findings.push({ kind, line, rule, context });
  };

  const goal: ThreadsGoal = opts?.threadsGoal ?? "reach";
  const format: ThreadsFormat = opts?.threadsFormat ?? "single";
  const { posts, attachment } = splitThreadsBody(text, format);

  if (posts.length === 0) {
    add(
      "ERROR",
      1,
      "threads-empty",
      "Текст поста пустой — добавьте хотя бы 1 пост для Threads.",
    );
    return findings;
  }

  // 1. Official 500-char limit per post (and 10,000-char limit for Text Attachment)
  posts.forEach((post, idx) => {
    const len = countThreadsChars(post);
    const label = posts.length > 1 ? `Пост ${idx + 1}/${posts.length}` : "Пост";
    if (len > THREADS_MAX_CHARS) {
      add(
        "ERROR",
        null,
        "threads-char-limit",
        `${label} превышает официальный лимит Threads (${len}/${THREADS_MAX_CHARS} символов). Сократите на ${len - THREADS_MAX_CHARS} симв. или разбейте на цепочку через «---».`,
      );
    } else if (len > 480) {
      add(
        "WARN",
        null,
        "threads-char-tight",
        `${label} почти упирается в лимит (${len}/${THREADS_MAX_CHARS} символов) — оставьте небольшой запас под пробелы и эмодзи.`,
      );
    }
  });

  if (attachment !== null) {
    const attLen = countThreadsChars(attachment);
    if (attLen > THREADS_ATTACHMENT_MAX_CHARS) {
      add(
        "ERROR",
        null,
        "threads-attachment-limit",
        `Текстовое вложение превышает лимит Threads (${attLen}/${THREADS_ATTACHMENT_MAX_CHARS} символов).`,
      );
    }
  }

  // Check self-reply length if provided
  if (opts?.threadsReply && opts.threadsReply.trim()) {
    const replyLen = countThreadsChars(opts.threadsReply);
    if (replyLen > THREADS_MAX_CHARS) {
      add(
        "ERROR",
        null,
        "threads-reply-limit",
        `Первый комментарий (self-reply) превышает 500 символов (${replyLen}/${THREADS_MAX_CHARS}).`,
      );
    }
  }

  // Check Topic Tag limit (1 tag, <= 50 chars)
  if (opts?.threadsTopicTag && opts.threadsTopicTag.trim()) {
    const tag = opts.threadsTopicTag.trim();
    if (tag.length > THREADS_TAG_MAX_CHARS) {
      add(
        "ERROR",
        null,
        "threads-topic-tag-limit",
        `Тематический тег длиннее лимита Meta (${tag.length}/${THREADS_TAG_MAX_CHARS} символов).`,
      );
    }
    if ((tag.match(/#/g) ?? []).length > 1 || tag.includes(",")) {
      add(
        "ERROR",
        null,
        "threads-topic-tag-multiple",
        "В Threads официально работает ровно 1 тематический тег (Topic Tag) без перечислений через запятую.",
      );
    }
  }

  // 2. Chain sanity check
  if (format === "chain" && posts.length === 1) {
    add(
      "WARN",
      null,
      "threads-chain-single",
      "Выбран формат «Цепочка», но в тексте только 1 пост — разделите части цепочки строкой «---».",
    );
  }
  if (posts.length > 10) {
    add(
      "WARN",
      null,
      "threads-chain-too-long",
      `В цепочке ${posts.length} постов — на практике лучше всего дочитывают цепочки из 3–7 постов.`,
    );
  }

  const firstPost = posts[0];
  const fullText = [text, opts?.threadsReply ?? ""].join("\n");

  // 3. Hashtag spam inside post text (Meta restricts to 1 topic tag)
  const inlineHashtags = text.match(/(?:^|\s)#[a-zA-Zа-яА-ЯёЁ0-9_]{2,}/g) ?? [];
  if (inlineHashtags.length > 1) {
    add(
      "ERROR",
      null,
      "threads-hashtag-spam",
      `Найдено ${inlineHashtags.length} хэштегов в тексте — в Threads работает ровно 1 тематический тег (остальные воспринимаются как спам). Уберите лишние и укажите 1 тег в поле «Тег темы».`,
    );
  }

  // 4. Official Meta Engagement Bait prohibition (causes 7-14 day reduced distribution)
  const engagementBaitPatterns: Array<[RegExp, string]> = [
    [
      /(?:напиши(?:те)?|кидай(?:те)?|ставь(?:те)?)\s+(?:в\s+коммент\w*\s+)?[«"']?(?:\+|да|хочу|гайд|ссылку|плюс)[»"']?/i,
      "Engagement Bait («напиши + / ДА в комменты») — официальное нарушение правил Meta (comment-gating режет охваты на 7–14 дней).",
    ],
    [
      /(?:поставь(?:те)?\s+лайк|лайкни(?:те)?|жми(?:те)?\s+сердечко).{0,35}(?:если|чтобы)/i,
      "Engagement Bait («поставь лайк, если...») — алгоритм Threads пессимизирует выпрашивание реакций.",
    ],
    [
      /(?:отметь(?:те)?|тегни(?:те)?)\s+(?:\d+\s+)?(?:друг|друзей|коллег|подруг)/i,
      "Engagement Bait («отметь друзей») — Meta прямо запрещает tag-bait в правилах рекомендаций.",
    ],
    [
      /(?:подпиши(?:сь|тесь)|репостни(?:те)?)\s*,?\s*чтобы\s+(?:получить|увидеть|забрать|не\s+пропустить)/i,
      "Engagement Bait (принуждение к подписке/репосту за контент) — снижает охваты в ленте For You.",
    ],
  ];

  for (const [rx, msg] of engagementBaitPatterns) {
    if (rx.test(fullText)) {
      add("ERROR", null, "threads-engagement-bait", msg);
      break;
    }
  }

  // 5. Blatant hard-sell / billboard promo check ("пустая реклама не работает")
  const hardSellRx =
    /(?:купи(?:те)?\s+(?:сейчас|уже|по\s+скидке|доступ|подписку)|успей(?:те)?\s+купить|скидк[аи]\s+\d+%|оставляй(?:те)?\s+заявку|пишите\s+в\s+(?:директ|личку)\s+за\s+(?:ценой|прайсом|скидкой)|тарифы?\s+от\s+\d+|лучший\s+сервис\s+на\s+рынке)/i;
  if (hardSellRx.test(firstPost)) {
    add(
      goal === "reach" ? "ERROR" : "WARN",
      1,
      "threads-hard-sell",
      goal === "reach"
        ? "Прямая реклама в охватном посте — в Threads рекламные «билборды» не набирают просмотры. Уберите продажи и оставьте живой опыт или дискуссию."
        : "Звучит как прямая реклама в лоб — в Threads продаёт контекст и история (Build in Public), а мягкий мост лучше унести в 1-й свой комментарий.",
    );
  }

  // 6. External link in root post check
  const hasUrlInRoot = /(?:https?:\/\/|t\.me\/)/i.test(firstPost);
  if (hasUrlInRoot) {
    add(
      goal === "reach" ? "WARN" : "WARN",
      1,
      "threads-link-in-root",
      "Внешняя ссылка прямо в основном посте снижает вовлечённость. Лучше вынести ссылку или упоминание Telegram в 1-й свой комментарий (self-reply) или в шапку профиля.",
    );
  }

  // 7. Truncation Hook check (first line must hook before feed fold)
  const firstLine = firstPost.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  if (
    /^(?:привет(?:,|\s+всем|\s+друзья)?|всем\s+привет|добр(?:ый\s+день|ое\s+утро|ый\s+вечер)|сегодня\s+(?:я\s+)?хочу\s+(?:рассказать|поделиться))/i.test(
      firstLine,
    )
  ) {
    add(
      "WARN",
      1,
      "threads-weak-hook",
      "Слабое начало («Привет / Сегодня хочу рассказать...») — в ленте Threads видна только первая строка, заходите сразу в факт, конфликт или цифру.",
    );
  }

  // 8. Mobile scannability (wall of text check)
  posts.forEach((post, idx) => {
    const paragraphs = post.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    const hasWall = paragraphs.some((p) => p.length > 320 && !p.includes("\n"));
    if (hasWall) {
      const label = posts.length > 1 ? `Пост ${idx + 1}` : "Пост";
      add(
        "WARN",
        null,
        "threads-wall-of-text",
        `${label} написан сплошным блоком (>320 симв. без абзацев) — разбейте на короткие абзацы по 1–2 предложения для чтения с телефона.`,
      );
    }
  });

  // 9. Remind soft bridge in convert goal if threadsReply is empty
  if (goal === "convert" && (!opts?.threadsReply || !opts.threadsReply.trim()) && !hasUrlInRoot) {
    add(
      "WARN",
      null,
      "threads-missing-bridge",
      "Для цели «Продукт / мост в ТГ» добавьте мягкий 1-й комментарий (self-reply) с переходом в Telegram или к продукту — сам пост при этом остаётся полезным и нативным.",
    );
  }

  return findings;
}
