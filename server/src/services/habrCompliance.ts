import type { LintFinding } from "@studio/shared";

export interface HabrComplianceOptions {
  title?: string;
}

interface ParsedCodeBlock {
  startLine: number;
  lineCount: number;
  inSpoiler: boolean;
}

const TECH_AT_ALLOWLIST = new Set([
  "@override",
  "@component",
  "@service",
  "@repository",
  "@controller",
  "@restcontroller",
  "@bean",
  "@configuration",
  "@transactional",
  "@autowired",
  "@value",
  "@entity",
  "@table",
  "@column",
  "@id",
  "@test",
  "@beforeeach",
  "@aftereach",
  "@requestmapping",
  "@getmapping",
  "@postmapping",
  "@putmapping",
  "@deletemapping",
  "@nullable",
  "@nonnull",
  "@deprecated",
  "@suppresswarnings",
  "@slf4j",
  "@data",
  "@builder",
  "@getter",
  "@setter",
  "@requiredargsconstructor",
  "@allargsconstructor",
  "@noargsconstructor",
  "@param",
  "@return",
  "@throws",
  "@media",
  "@keyframes",
  "@import",
  "@layer",
  "@apply",
]);

function stripInlineCode(line: string): string {
  return line.replace(/`[^`\n]+`/g, " ");
}

function stripMarkdownLinksKeepText(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

function countWords(text: string): number {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[#*_`>~|-]/g, " ")
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function countSentences(paragraph: string): number {
  const cleaned = stripMarkdownLinksKeepText(stripInlineCode(paragraph))
    .replace(/\b(т\.е|т\.д|т\.п|и др|гг|тыс|млн|млрд|руб|см|мм|рт\. ст)\./gi, "$1")
    .trim();
  if (!cleaned) return 0;
  const parts = cleaned
    .split(/[.!?…]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
  return Math.max(1, parts.length);
}

/**
 * Deterministic pre-flight checker based on official Habr documentation
 * (habr.com/ru/docs/help/rules/ rev. 2026-07-08, /sandbox/, /publications/,
 * /authors/design/, /authors/typographics/).
 */
export function checkHabrCompliance(
  text: string,
  opts?: HabrComplianceOptions,
): LintFinding[] {
  const findings: LintFinding[] = [];
  const lines = text.split(/\r?\n/);

  const add = (
    kind: "ERROR" | "WARN",
    line: number | null,
    rule: string,
    context: string,
  ) => {
    findings.push({ kind, line, rule, context });
  };

  // 1. Title check (Rule §2: Habr is not a complaint book; no clickbait / caps)
  const title = (opts?.title ?? "").trim();
  if (title) {
    const complaintRe =
      /(меня\s+(?:\d+\s+раз[а]?\s+)?забан|забанил(?:и|а)?\s+|заблокировал(?:и|а)?\s+(?:мой|наш|аккаунт)|ужасн(?:ый|ая|ое)\s+сервис|жалоба\s+на\s+|обманул(?:и)?\s+|кинул(?:и)?\s+|ненавижу\s+)/i;
    if (complaintRe.test(title)) {
      add(
        "ERROR",
        null,
        "habr-complaint-title",
        `Заголовок звучит как жалоба на сервис («${title.slice(0, 70)}») — по п. 2 Правил Хабра («не жалобная книга») переформулируйте в нейтральный инженерный заголовок (задача и решение).`,
      );
    }
    if (/!{2,}|шок!|\b[А-ЯЁ]{6,}\b/.test(title)) {
      add(
        "ERROR",
        null,
        "habr-clickbait-title",
        `Крик/капс в заголовке («${title.slice(0, 70)}») — на Хабре запрещены кричащие заголовки.`,
      );
    }
  }

  // 2. Minimum length check (Sandbox: reject 1-2 paragraph stubs)
  const totalWords = countWords(text);
  if (totalWords < 300) {
    add(
      "ERROR",
      null,
      "habr-too-short",
      `Слишком короткий материал (${totalWords} слов, минимум 300) — в Песочнице Хабра короткие посты отклоняются как односложные.`,
    );
  }

  // Parse lines outside code blocks
  let inCode = false;
  let codeStartLine = 0;
  let codeLineCount = 0;
  let spoilerDepth = 0;
  let codeInSpoiler = false;
  const codeBlocks: ParsedCodeBlock[] = [];

  let listWords = 0;
  let proseWords = 0;
  const paragraphs: Array<{ startLine: number; text: string }> = [];
  let curParaLines: string[] = [];
  let curParaStart = 0;

  let spacedHyphenCount = 0;
  let firstSpacedHyphenLine: number | null = null;
  let emojiFound = false;
  let bareUrlCount = 0;
  let firstBareUrlLine: number | null = null;
  let latinQuotesCount = 0;
  let firstLatinQuotesLine: number | null = null;
  let tgFindingCount = 0;
  let llmPatternCount = 0;

  const flushParagraph = () => {
    if (curParaLines.length > 0) {
      paragraphs.push({
        startLine: curParaStart,
        text: curParaLines.join(" ").trim(),
      });
      curParaLines = [];
      curParaStart = 0;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i];
    const trimmed = raw.trim();

    // Fenced code blocks
    if (/^```/.test(trimmed)) {
      flushParagraph();
      if (!inCode) {
        inCode = true;
        codeStartLine = lineNo;
        codeLineCount = 0;
        codeInSpoiler = spoilerDepth > 0;
      } else {
        codeBlocks.push({
          startLine: codeStartLine,
          lineCount: codeLineCount,
          inSpoiler: codeInSpoiler,
        });
        inCode = false;
      }
      continue;
    }

    if (inCode) {
      codeLineCount++;
      continue;
    }

    // Track <spoiler> tags
    if (/<spoiler\b/i.test(trimmed)) {
      flushParagraph();
      spoilerDepth++;
    }
    if (/<\/spoiler>/i.test(trimmed)) {
      flushParagraph();
      spoilerDepth = Math.max(0, spoilerDepth - 1);
    }

    // Manual <cut /> check
    if (/<cut\s*\/?>/i.test(trimmed)) {
      flushParagraph();
      add(
        "ERROR",
        lineNo,
        "habr-manual-cut",
        "Ручной тег <cut /> не нужен в современном редакторе Хабра (превью задаётся в «Настройках публикации»). Удалите тег.",
      );
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      continue;
    }

    // Pure HTML spoiler or image or horizontal rule
    if (
      /^<\/?spoiler\b[^>]*>$/i.test(trimmed) ||
      /^!\[[^\]]*\]\([^)]+\)$/.test(trimmed) ||
      /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)
    ) {
      flushParagraph();
      continue;
    }

    const noInlineCode = stripInlineCode(trimmed);
    const plainProse = stripMarkdownLinksKeepText(noInlineCode);

    // Telegram / personal channel self-promo (Rule §1)
    if (tgFindingCount < 3) {
      if (/(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/[a-zA-Z0-9_]+/i.test(noInlineCode)) {
        tgFindingCount++;
        add(
          "ERROR",
          lineNo,
          "habr-tg-selfpromo",
          "Ссылка на Telegram-канал в теле статьи нарушает п. 1 Правил Хабра (личные контакты и соцсети — только в поле «Контактная информация» профиля).",
        );
      } else if (
        /(?:подписыва(?:йтесь|йся)\s+на|в\s+(?:сво[ёе]м|мо[ёе]м|нашем)\s+(?:telegram|телеграм|тг)-?канале|мой\s+(?:telegram|телеграм|тг)-?канал)/i.test(
          plainProse,
        )
      ) {
        tgFindingCount++;
        add(
          "ERROR",
          lineNo,
          "habr-tg-selfpromo",
          "Упоминание/призыв подписаться на Telegram-канал в теле статьи запрещён в Песочнице и личном блоге Хабра (п. 1 Правил).",
        );
      } else {
        const atMatches = noInlineCode.matchAll(
          /(?<![A-Za-z0-9._%+-/])(@[a-zA-Z][a-zA-Z0-9_]{3,})\b/g,
        );
        for (const m of atMatches) {
          const handle = m[1];
          const lower = handle.toLowerCase();
          if (TECH_AT_ALLOWLIST.has(lower)) continue;
          // Scoped npm packages like @studio/shared are followed by '/'
          const afterIdx = (m.index ?? 0) + handle.length;
          if (noInlineCode[afterIdx] === "/") continue;
          // Likely social handle (underscore or mentions channel/tg/blog)
          if (
            handle.includes("_") ||
            /(?:канал|телеграм|telegram|тг|блог|пишу|подпис)/i.test(plainProse)
          ) {
            tgFindingCount++;
            add(
              "ERROR",
              lineNo,
              "habr-tg-selfpromo",
              `Упоминание хендла ${handle} в тексте статьи — уберите самопиар канала (личные соцсети указываются только в профиле Хабра).`,
            );
            break;
          }
        }
      }
    }

    // Promo / UTM / referral / shorteners / erid / monetization plugs (Rule §1)
    if (/[?&](?:utm_[a-z]+|ref|partner|aff_id)=/i.test(noInlineCode)) {
      add(
        "ERROR",
        lineNo,
        "habr-promo-links",
        "Обнаружены UTM/реферальные метки в ссылке — запрещено п. 1 Правил Хабра.",
      );
    }
    if (/https?:\/\/(?:bit\.ly|clck\.ru|tinyurl\.com|t\.co|goo\.gl|vk\.cc)\//i.test(noInlineCode)) {
      add(
        "ERROR",
        lineNo,
        "habr-promo-links",
        "Сокращатели ссылок запрещены правилами Хабра — используйте прямую ссылку.",
      );
    }
    if (/\berid\b/i.test(plainProse)) {
      add(
        "ERROR",
        lineNo,
        "habr-promo-links",
        "Рекламная маркировка erid: в личном блоге Хабра любая реклама запрещена даже с erid (доступно только корпоративным блогам).",
      );
    }
    if (
      /(?:пишите\s+(?:мне\s+)?в\s+личку\s+(?:за|—|-|чтобы).{0,40}(?:презентац|демо|расч[ёе]т|прайс|тариф)|приносят\s+(?:уже\s+)?(?:первые\s+)?деньги)/i.test(
        plainProse,
      )
    ) {
      add(
        "ERROR",
        lineNo,
        "habr-promo-links",
        "Формулировка выглядит как коммерческий самопиар/лидген — уберите упоминания заработка/прайсов/офферов в личку (п. 1 Правил Хабра).",
      );
    }

    // Emoji / smilies / excessive exclamation (Sandbox + Rule §3)
    if (!emojiFound) {
      if (
        /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(plainProse) ||
        /!{3,}/.test(plainProse) ||
        /(?:^|\s)[:;=]-?[)D(](?:\s|$)/.test(plainProse)
      ) {
        emojiFound = true;
        add(
          "ERROR",
          lineNo,
          "habr-emoji-or-scream",
          "Смайлики/эмодзи или «!!!» в статье — в Песочнице Хабра это типовая причина отказа (оформление и пунктуация).",
        );
      }
    }

    // Bare long URLs outside Markdown links (authors/design)
    const withoutMdLinks = noInlineCode.replace(/\[[^\]]*\]\([^)]+\)/g, " ");
    if (/https?:\/\/\S{24,}/.test(withoutMdLinks)) {
      bareUrlCount++;
      if (firstBareUrlLine === null) firstBareUrlLine = lineNo;
    }

    // Latin words in Russian quotes or «Хабр» in quotes (authors/typographics)
    if (
      /«(?:[A-Za-z][A-Za-z0-9 ._-]{1,30}|Хабр[ауеом]?)»/.test(plainProse)
    ) {
      latinQuotesCount++;
      if (firstLatinQuotesLine === null) firstLatinQuotesLine = lineNo;
    }

    // Spaced hyphen ` - ` in prose (Rule §3 / typographics)
    const contentAfterListPrefix = plainProse.replace(/^(?:[-*+]|\d+\.)\s+/, "");
    if (/\s-\s/.test(contentAfterListPrefix)) {
      spacedHyphenCount++;
      if (firstSpacedHyphenLine === null) firstSpacedHyphenLine = lineNo;
    }

    // Habr/GigaCheck-specific LLM phrasing patterns (Rule §4)
    if (llmPatternCount < 4) {
      const llmChecks: Array<[RegExp, string]> = [
        [
          /(?:^|[.!?]\s+)Во-первых\b[\s\S]{0,400}\bВо-вторых\b/i,
          "Симметричная связка «Во-первых ... Во-вторых» — частый маркер LLM-текста для модераторов и GigaCheck.",
        ],
        [
          /На\s+бумаге\b.{0,120}\bНа\s+практике\b/i,
          "Штамп «На бумаге ... На практике» — перепишите живым конкретным описанием.",
        ],
        [
          /(?:Речь\s+не\s+про\s+|отвалил(?:ась|ся|ись|ось)\s+не\s+).{2,60},\s+а\s+/i,
          "Риторический контраст «не X, а Y» — частый маркер нейросетевого стиля.",
        ],
        [
          /(?:Итог(?:и)?\s+(?:по\s+цифрам\s+)?получил(?:ся|ись)\s+показательный|У\s+такого\s+подхода\s+есть\s+своя\s+цена)/i,
          "Шаблонная LLM-подводка — замените конкретным фактом без воды.",
        ],
        [
          /Интересно\s+послушать\s+коллег\s*:/i,
          "Шаблонный финал-опросник («Интересно послушать коллег:») — выглядит как нейросетевая концовка.",
        ],
      ];
      for (const [rx, msg] of llmChecks) {
        if (rx.test(plainProse)) {
          llmPatternCount++;
          add("WARN", lineNo, "habr-llm-patterns", msg);
          break;
        }
      }
    }

    // Classify line for list ratio & paragraph length
    if (/^#{1,6}\s+/.test(trimmed) || /^>\s*/.test(trimmed) || /^\|/.test(trimmed)) {
      flushParagraph();
      proseWords += countWords(plainProse);
      continue;
    }

    if (/^(?:[-*+]|\d+\.)\s+/.test(trimmed)) {
      flushParagraph();
      listWords += countWords(contentAfterListPrefix);
      continue;
    }

    proseWords += countWords(plainProse);
    if (curParaLines.length === 0) curParaStart = lineNo;
    curParaLines.push(trimmed);
  }
  flushParagraph();

  // 3. List share check (Sandbox: > 50% lists = instant reject; 35-50% = warn)
  const combinedWords = listWords + proseWords;
  if (combinedWords >= 120 && listWords > 0) {
    const share = listWords / combinedWords;
    const pct = Math.round(share * 100);
    if (share > 0.5) {
      add(
        "ERROR",
        null,
        "habr-lists-over-50",
        `Списки занимают ~${pct}% текста (лимит Песочницы Хабра — строго меньше 50%). Перепишите часть пунктов в связные абзацы.`,
      );
    } else if (share >= 0.35) {
      add(
        "WARN",
        null,
        "habr-lists-high",
        `Списки занимают ~${pct}% текста (близко к порогу 50% Песочницы Хабра). Лучше держать долю списков ниже 25–30%.`,
      );
    }
  }

  // 4. Technical artifacts check (code/config/CLI blocks)
  if (totalWords >= 300 && codeBlocks.length === 0) {
    add(
      "WARN",
      null,
      "habr-no-code-artifacts",
      "В статье нет ни одного блока кода, конфига или команды (```). В Песочнице Хабра статьи без реальных технических артефактов часто отклоняют как поверхностные или сгенерированные ИИ.",
    );
  }

  // 5. Long code blocks without <spoiler> (Rule §3)
  for (const cb of codeBlocks) {
    if (cb.lineCount > 30 && !cb.inSpoiler) {
      add(
        "WARN",
        cb.startLine,
        "habr-long-code-no-spoiler",
        `Длинный блок кода (${cb.lineCount} строк) без спойлера — по п. 3 Правил Хабра оберните в <spoiler title="..."> для удобства мобильных читателей.`,
      );
    }
  }

  // 6. Micro-paragraphs check (Rule §3: avoid 1-2 sentence paragraphs turning text into a list)
  if (paragraphs.length >= 6) {
    const sentenceCounts = paragraphs.map((p) => countSentences(p.text));
    const shortCount = sentenceCounts.filter((c) => c <= 2).length;
    const avgSentences =
      sentenceCounts.reduce((acc, n) => acc + n, 0) / sentenceCounts.length;
    const shortRatio = shortCount / paragraphs.length;
    if (shortRatio > 0.55 && avgSentences < 2.5) {
      add(
        "WARN",
        null,
        "habr-micro-paragraphs",
        `${shortCount} из ${paragraphs.length} абзацев состоят из 1–2 предложений — п. 3 Правил Хабра просит избегать «телеграфных» абзацев и писать связными блоками по 3–5 предложений.`,
      );
    }
  }

  // 7. Aggregated typography warnings
  if (spacedHyphenCount > 0) {
    add(
      "WARN",
      firstSpacedHyphenLine,
      "habr-spaced-hyphen",
      `Дефис с пробелами « - » (${spacedHyphenCount} раз) нарушает типографику Хабра (п. 3) — перестройте фразы запятыми/скобками и перед публикацией прогоните встроенный Типограф Хабра.`,
    );
  }
  if (bareUrlCount > 0) {
    add(
      "WARN",
      firstBareUrlLine,
      "habr-bare-url",
      `Длинный голый URL в тексте (${bareUrlCount} шт.) — по гайду Хабра привязывайте ссылки к смысловым словам [текст](url).`,
    );
  }
  if (latinQuotesCount > 0) {
    add(
      "WARN",
      firstLatinQuotesLine,
      "habr-latin-or-habr-quotes",
      `Латиница или слово «Хабр» в кавычках (${latinQuotesCount} шт.) — по типографике Хабра названия на латинице и слово Хабр пишутся без кавычек.`,
    );
  }

  return findings;
}
