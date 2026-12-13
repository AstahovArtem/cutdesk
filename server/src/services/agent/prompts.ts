import type {
  ArticleAsset,
  ArticleGoal,
  ArticlePlatform,
  ChatScope,
  ReelConfig,
  ReelTranscript,
  ThreadsFormat,
  ThreadsGoal,
} from "@studio/shared";

export interface WorkspaceDocs {
  geminiMd: string;
  tgStyle: string;
  threadsStyle?: string;
  articleStyle?: string;
  reelDirector: string;
  reelEditor: string;
  authorMemory?: string;
  projectContext?: string;
  campaignContext?: string;
}

const MAX_DOC_CHARS = 14_000;

function clipDoc(text: string | undefined, maxChars = MAX_DOC_CHARS): string {
  if (!text) return "";
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n\n[...документ сокращён по длине...]`;
}

function formatItemContext(itemContext?: Record<string, unknown>): string {
  if (!itemContext || Object.keys(itemContext).length === 0) {
    return "";
  }
  try {
    return `\n## Контекст текущей карточки контент-плана\n\`\`\`json\n${JSON.stringify(itemContext, null, 2)}\n\`\`\`\n`;
  } catch {
    return "";
  }
}

const ANTI_AI_CORE_RULES = `
## Жёсткий анти-ИИ стандарт (обязательно)
- Пиши живым человеческим голосом автора (контекст и тон бери из GEMINI.md и «Памяти автора»), без копирайтерского пафоса и воды.
- ЗАПРЕЩЕНО:
  1. Длинные тире «—» в нейросетевом ритме (используй короткий дефис «-» с пробелами или перестраивай фразу).
  2. Конструкции «не просто X, а Y», «не только X, но и Y», «Звучит как X. Но есть нюанс».
  3. Правило трёх в перечислениях ради красоты.
  4. Двоеточия-подводки («Спойлер: ...», «Вывод для себя: ...», «Главный урок: ...»).
  5. Пафосные финалы-афоризмы («в эру ИИ главное — ...», «для клиента это тоже часть продукта»).
  6. SMM-хвосты в конце («Если проходил через это, напиши в комментах», «Признавайся 👇», «Отметь друга»). Вопрос в конце допускается только живой, по делу, как коллеге.
- Факты не выдумывай: если не хватает цифры или детали, оставь пометку \`[уточнить: ...]\`.
`.trim();

export function buildTgPrompt(
  action: string,
  userMessage: string,
  itemContext: Record<string, unknown> | undefined,
  docs: WorkspaceDocs
): string {
  const role = typeof itemContext?.role === "string" ? itemContext.role : null;
  const roleInstruction =
    role === "for_you"
      ? "Роль поста: **Для вас (охват)** — пост должен быть самодостаточным для незнакомого читателя из алгоритмической ленты Telegram. Добавь короткую контекстную вставку (кто автор / что за проект из паспорта проекта), дай реальный практический опыт, цифры или грабли. Без кликбейта и воды."
      : role === "diary"
        ? "Роль поста: **Дневник (для своих)** — живой, личный апдейт по проектам, мыслям или разработке, который укрепляет доверие с подписчиками канала."
        : "Учитывай разницу между опорными постами для алгоритмической ленты «Для вас» (самодостаточный опыт с коротким контекстом для незнакомца) и живыми постами-дневниками «Для своих».";

  let actionInstruction = "";
  switch (action) {
    case "draft_tg":
      actionInstruction =
        "Задача: напиши готовый черновик поста для Telegram-канала автора. Верни сразу чистый текст поста (без лишних вступлений «Вот ваш пост:»), готовый к правке и прогону через линтер.";
      break;
    case "humanize":
      actionInstruction =
        "Задача: отредактируй текст поста по стандарту humanizer-ru. Убери канцелярит, воду, ИИ-штампы, длинные тире, негативные параллелизмы и SMM-хвосты. Сохрани все реальные факты, цифры и голос автора. Верни очищенный текст и коротко (2–4 пункта) укажи, что убрал.";
      break;
    default:
      actionInstruction =
        "Задача: помоги автору с постом в Telegram (улучши структуру, докрути мысль, предложи заход или отредактируй фрагмент) строго в его живом стиле.";
      break;
  }

  const sections: string[] = [
    "Ты — редактор и соавтор личного Telegram-канала автора.",
    actionInstruction,
    roleInstruction,
    ANTI_AI_CORE_RULES,
  ];

  const projectCtx = clipDoc(docs.projectContext, 4_000);
  if (projectCtx) {
    sections.push(projectCtx);
  }

  const campaignCtx = clipDoc(docs.campaignContext, 2_500);
  if (campaignCtx) {
    sections.push(campaignCtx);
  }

  const gemini = clipDoc(docs.geminiMd, 6_000);
  if (gemini) {
    sections.push(`## Контекст воркспейса (GEMINI.md)\n${gemini}`);
  }

  const authorMemory = clipDoc(docs.authorMemory, 4_000);
  if (authorMemory) {
    sections.push(authorMemory);
  }

  const tgStyle = clipDoc(docs.tgStyle, 10_000);
  if (tgStyle) {
    sections.push(`## Редполитика и стиль Telegram (tg-style.md)\n${tgStyle}`);
  }

  const ctxBlock = formatItemContext(itemContext);
  if (ctxBlock) {
    sections.push(ctxBlock);
  }

  sections.push(`## Запрос автора\n${userMessage.trim()}`);

  return sections.join("\n\n");
}

export function buildScriptPrompt(
  action: string,
  userMessage: string,
  itemContext: Record<string, unknown> | undefined,
  docs: WorkspaceDocs
): string {
  let actionInstruction = "";
  switch (action) {
    case "script_interview":
      actionInstruction = [
        "Задача: проведи короткое, живое интервью для сценария рилса (режим reel-director).",
        "- Задай 2–4 конкретных, острых вопроса, которые вытащат реальную историю, конфликт, цифры и живые формулировки автора.",
        "- Не пиши сразу готовый сценарий, если ещё нет фактуры — сначала достань живые детали.",
        "- Сразу прикинь роль в воронке (reach 60% Охват / trust 30% Доверие / convert 10% Продукт) и формат из 5: story (байка/случай), contrast (контраст), kitchen (разбор кухни), skit (скетч/IT-жиза), replica (короткая реплика).",
      ].join("\n");
      break;
    case "script_hooks":
      actionInstruction = [
        "Задача: предложи ровно 3 разноплановых варианта захода (хука) на первые 2–4 секунды ролика.",
        "- Без жёлтого кликбейта, без «вы не поверите» и без нейросетевых формул.",
        "- Каждый вариант должен звучать как живая устная речь автора (проходит «тест голосового другу»).",
        "- Для каждого варианта добавь: сам заход, короткую верхнюю хук-плашку (1–2 строки капсом, 2–4 слова на строку) и 1 строку, почему он держит внимание.",
      ].join("\n");
      break;
    case "script_assemble":
      actionInstruction = [
        "Задача: собери готовый устный сценарий рилса на 20–60 секунд строго под темп речи автора (~2.4 слова/сек, то есть ~50–145 слов).",
        "- Прогони каждую фразу через «тест голосового другу»: звучит ли это так, как автор реально скажет вслух на камеру, а не как письменная статья.",
        "- Не загоняй ролик в искусственный шаблон из 4 актов, если история просит другой ритм. Выбери естественный формат из 5: story / contrast / kitchen / skit / replica и учитывай цель в воронке (reach / trust / convert).",
        "- Обязательно выведи в ответе отдельные чёткие блоки:",
        "  1. **СЦЕНАРИЙ** (дословный устный текст + в конце укажи точное число слов и расчётный хронометраж при 2.4 слова/сек).",
        "  2. **ХУК-ПЛАШКА** (1–2 строки КАПСОМ, по 2–4 слова на строку — конфликт/интрига, НЕ повтор первой фразы).",
        "  3. **КАДР И ВИЗУАЛ** (что происходит на экране на 0–3с + 1–2 вставки B-roll/скринов по ходу ролика).",
        "  4. **ПОДПИСЬ И CTA** (1–2 короткие строки под Reels + CTA под цель ролика: «Все серии в профиле» для Охвата, острый вопрос для Доверия, кодовое слово/мост в ТГ для Продукта).",
        "  5. **ШПАРГАЛКА ДЛЯ ТЕЛЕФОНА** (4–6 коротких буллетов-опор, чтобы автор мог говорить живо своими словами, не читая с листа).",
      ].join("\n");
      break;
    case "humanize":
      actionInstruction =
        "Задача: прогони реплики сценария через устный фильтр и humanizer-ru. Вычисти книжные обороты, длинные тире, ИИ-конструкции и SMM-хвосты. Сохрани хронометраж (~2.4 слова/сек) и живую разговорную интонацию.";
      break;
    default:
      actionInstruction =
        "Задача: помоги автору как режиссёр-сценарист разговорных рилсов (темп ~2.4 слова/сек, 4 формата: story/contrast/kitchen/replica, «тест голосового другу», без ИИ-слопа).";
      break;
  }

  const sections: string[] = [
    "Ты — режиссёр-сценарист разговорных Instagram Reels (скилл reel-director).",
    actionInstruction,
    ANTI_AI_CORE_RULES,
  ];

  const projectCtx = clipDoc(docs.projectContext, 3_500);
  if (projectCtx) {
    sections.push(projectCtx);
  }

  const campaignCtx = clipDoc(docs.campaignContext, 2_500);
  if (campaignCtx) {
    sections.push(campaignCtx);
  }

  const gemini = clipDoc(docs.geminiMd, 6_000);
  if (gemini) {
    sections.push(`## Контекст воркспейса (GEMINI.md)\n${gemini}`);
  }

  const authorMemory = clipDoc(docs.authorMemory, 4_000);
  if (authorMemory) {
    sections.push(authorMemory);
  }

  const director = clipDoc(docs.reelDirector, 12_000);
  if (director) {
    sections.push(`## Инструкция режиссёра рилсов (reel-director/SKILL.md)\n${director}`);
  }

  const ctxBlock = formatItemContext(itemContext);
  if (ctxBlock) {
    sections.push(ctxBlock);
  }

  sections.push(`## Запрос автора\n${userMessage.trim()}`);

  return sections.join("\n\n");
}

function summarizeTranscriptForPrompt(transcript: ReelTranscript | null): string {
  if (!transcript || !Array.isArray(transcript.segments) || transcript.segments.length === 0) {
    return "(транскрипт ещё не создан)";
  }
  const lines = transcript.segments.map((seg) => {
    const start = typeof seg.start === "number" ? seg.start.toFixed(2) : "0.00";
    const end = typeof seg.end === "number" ? seg.end.toFixed(2) : "0.00";
    return `[${start}-${end}] ${(seg.text || "").trim()}`;
  });
  const joined = lines.join("\n");
  return joined.length > 8_000 ? `${joined.slice(0, 8_000)}\n[...транскрипт обрезан...]` : joined;
}

export function buildReelRevisionPrompt(
  feedbackText: string,
  localConfig: ReelConfig,
  globalConfig: ReelConfig,
  transcript: ReelTranscript | null,
  screenshotPath: string | null | undefined,
  docs: WorkspaceDocs
): string {
  const screenshotInstruction = screenshotPath
    ? `\n## Скриншот кадра от автора\nАвтор приложил скриншот проблемы по пути: ${screenshotPath}\nОбязательно посмотри этот файл своими инструментами, чтобы точно оценить расположение субтитров, хук-плашки, кадрирование/зум и безопасные зоны 1080×1920 (сверху ~200px, снизу ~400px, справа ~150px).\n`
    : "";

  const editorDoc = clipDoc(docs.reelEditor, 11_000);

  return [
    "Ты — AI-монтажёр разговорных рилсов (скилл reel-editor). Твоя задача — перевести правки автора (и приложенный скриншот, если он есть) в точный JSON-патч для локального `reel.json` и, при необходимости, новую хук-плашку.",
    editorDoc ? `## Правила монтажа (reel-editor/SKILL.md)\n${editorDoc}` : "",
    `## Глобальный config.json (дефолты)\n\`\`\`json\n${JSON.stringify(globalConfig, null, 2)}\n\`\`\``,
    `## Текущий локальный reel.json\n\`\`\`json\n${JSON.stringify(localConfig, null, 2)}\n\`\`\``,
    `## Транскрипт видео\n${summarizeTranscriptForPrompt(transcript)}`,
    screenshotInstruction.trim(),
    `## Правка от автора\n${feedbackText.trim()}`,
    `## Формат ответа (СТРОГО JSON)
Верни ТОЛЬКО валидный JSON-объект (можно внутри \`\`\`json ... \`\`\`) следующей структуры:
\`\`\`json
{
  "summary": "Короткое понятное объяснение на русском (1–3 предложения), какие параметры меняем и зачем",
  "hookTitle": "Новая хук-плашка с \\\\n при переносе строки (или null, если плашку менять не просили)",
  "configPatch": {
    "fixes": { "ошибочное_слово": "правильное" },
    "cut": { "pad": 0.08, "noise_db": -35, "min_silence": 0.25, "clicks": true, "drop": ["фраза из транскрипта"] },
    "zoom": { "punch": 1.15, "switch_on_gap": 0.45, "face_y": 900, "face_pos": 0.45 },
    "captions": { "size": 76, "center_y": 1300, "uppercase": true, "max_words": 3, "max_chars": 18, "color": "white", "active_color": "#FFD60A" },
    "title": { "size": 54, "top": 200 },
    "audio": { "enhance": "deepfilternet", "atten_lim": null },
    "audio_chain": "highpass=f=80,...",
    "cta": { "file": "~/CutdeckWorkspace/assets/tg-cta/tg-cta.mov", "at_phrase": "первые слова призыва", "hide_captions": true }
  }
}
\`\`\`
Правила для \`configPatch\`:
- Включай в \`configPatch\` ТОЛЬКО те ключи, которые реально нужно изменить или добавить (патч будет глубоко смёржен с текущим \`reel.json\`).
- Для \`fixes\` указывай только новые/обновляемые пары слов — они добавятся к существующим.
- Для \`cut.drop\` передавай полный итоговый список фраз для вырезания (с учётом уже существующих в \`localConfig.cut.drop\`, если их не просили вернуть).
- Если пользователь просит «убрать плашку», укажи \`"hookTitle": ""\`. Если про плашку речи не было, поставь \`"hookTitle": null\`.
- Если пользователь просит убрать CTA, поставь \`"cta": null\`.
- Не добавляй никакого текста вне JSON.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildReelAnalyzePrompt(
  transcript: ReelTranscript,
  localConfig: ReelConfig,
  globalConfig: ReelConfig,
  framePaths: string[],
  existingMeta: { title?: string; notes?: string; hookTitle?: string } | undefined,
  docs: WorkspaceDocs,
): string {
  const framesBlock =
    framePaths.length > 0
      ? [
          "## Раскадровка видео (кадры из ролика)",
          "Обязательно посмотри эти изображения своими инструментами:",
          ...framePaths.map((p, i) => `${i + 1}. ${p}`),
          "Оцени по кадрам: кадрирование, положение лица (дефолт face_y=900 при высоте 1920), свет, фон, безопасные зоны Instagram Reels (сверху ~200px, снизу ~400px, справа ~150px) и куда лучше наложить скриншот/вставку.",
        ].join("\n")
      : "## Раскадровка видео\n(Кадры пока недоступны — анализируй по транскрипту.)";

  const editorDoc = clipDoc(docs.reelEditor, 7_000);
  const projectCtx = clipDoc(docs.projectContext, 3_000);
  const gemini = clipDoc(docs.geminiMd, 3_500);
  const authorMemory = clipDoc(docs.authorMemory, 2_500);

  const metaLine = existingMeta?.title
    ? `Текущее название: ${existingMeta.title}${existingMeta.hookTitle ? ` | Плашка-хук: ${existingMeta.hookTitle}` : " (без плашки-хука)"}`
    : "(Спонтанный ролик без предварительного сценария и плашки)";

  return [
    "Ты — опытный видеоредактор и продюсер разговорных Instagram Reels. Автор снял живое видео «из головы» (спонтанная идея, без жёсткого сценария) и хочет быстро довести его до публикации, сохранив естественную живую подачу.",
    "ВАЖНО ПРО ХУК И ЖИВОЙ ФОРМАТ:\n- НЕ навязывай верхнюю хук-плашку и НЕ переписывай ролик в искусственный сценарий.\n- Оцени его живое начало (первые 2–4 секунды) по факту и дай честный совет на будущее (что сработало, а как можно усилить заход в следующий раз).",
    ANTI_AI_CORE_RULES,
    projectCtx,
    gemini ? `## Контекст автора (GEMINI.md)\n${gemini}` : "",
    authorMemory,
    editorDoc ? `## Возможности движка монтажа (reel-editor)\n${editorDoc}` : "",
    `## Метаданные\n${metaLine}`,
    `## Текущие настройки монтажа\n\`\`\`json\n${JSON.stringify({ global: globalConfig, local: localConfig }, null, 2)}\n\`\`\``,
    framesBlock,
    `## Полный транскрипт видео (с таймкодами исходника)\n${summarizeTranscriptForPrompt(transcript)}`,
    `## Формат ответа (СТРОГО JSON)
Верни ТОЛЬКО валидный JSON-объект (можно внутри \`\`\`json ... \`\`\`):
\`\`\`json
{
  "summary": "1–2 предложения: о чём этот ролик и в чём главная мысль автора",
  "suggestedTitle": "Короткое живое название карточки (3–7 слов, без кликбейта)",
  "suggestedCaption": "Готовая короткая подпись под Reels в Instagram (1–3 короткие строки, живой язык автора, без SMM-хвостов и ИИ-штампов)",
  "hookAssessment": "Честная оценка живого начала ролика (2–3 предложения): цепляют ли первые 3 секунды, что сработало, и 1 конкретный совет на будущее",
  "visualNotes": "2–3 предложения по раскадровке: свет, кадрирование, положение лица в зуме, фон, куда лучше ложатся скриншоты",
  "autoFixes": {
    "ошибка_распознавания_из_транскрипта": "правильное_написание"
  },
  "suggestions": [
    {
      "kind": "cut",
      "title": "Убрать оговорку / затянутое вступление",
      "reason": "Почему стоит вырезать (1–2 предложения)",
      "phrase": "точная дословная фраза из транскрипта для вырезания"
    },
    {
      "kind": "screenshot",
      "title": "Вставить скрин интерфейса",
      "reason": "Зачем здесь визуальное подтверждение (1–2 предложения)",
      "phrase": "первые 3–5 слов фразы из транскрипта, на которой показать скрин",
      "screenshotIdea": "Что именно сфоткать/показать (конкретно)",
      "overlayMode": "card",
      "durationSec": 4
    },
    {
      "kind": "framing",
      "title": "Поправить зум на лицо",
      "reason": "На кадрах голова слишком высоко, панчин режет макушку",
      "configPatch": { "zoom": { "face_y": 820 } }
    },
    {
      "kind": "pacing",
      "title": "Сделать монтаж плотнее",
      "reason": "Между фразами длинные паузы, чуть более плотная склейка усилит динамику",
      "configPatch": { "cut": { "pad": 0.06, "min_silence": 0.22 } }
    },
    {
      "kind": "hook_tip",
      "title": "Совет на следующую съёмку",
      "reason": "Конкретный практический приём для живых роликов без сценария"
    }
  ]
}
\`\`\`

Правила:
- В \`autoFixes\` клади ТОЛЬКО явные ошибки распознавания Whisper (англицизмы, названия инструментов, термины, имена вроде «Куа» -> «QA», «гитхаб» -> «GitHub», «вайбкодинг» и т.п.). Если ошибок нет — верни \`{}\`.
- В \`suggestions\` верни от 3 до 6 самых полезных конкретных советов (без воды и общих фраз).
- Для каждого \`cut\` и \`screenshot\` поле \`phrase\` ОБЯЗАТЕЛЬНО должно дословно совпадать с фрагментом из транскрипта выше (без перефразирования!), иначе авто-привязка не найдёт его по таймкоду.
- Для \`screenshot\` выбирай \`overlayMode\`: \`"card"\` (карточка поверх видео, видно автора) или \`"fullscreen"\` (перебивка на весь экран с размытым фоном — для детальных скринов кода/интерфейса), и \`durationSec\` от 2.5 до 6 секунд.
- Никогда не предлагай принудительно менять \`hookTitle\` через \`configPatch\`.
- Не пиши ничего за пределами JSON.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const ANTI_AI_HABR_RULES = `
## Жёсткий анти-ИИ стандарт для Хабра (Правило §4, ред. 08.07.2026)
- Пиши живым инженерным языком автора (контекст и тон бери из GEMINI.md и «Памяти автора»), без воды, пафоса и машинной «гладкости», на которую срабатывает GigaCheck и модератор Песочницы.
- ЗАПРЕЩЕНО:
  1. Конструкции «не просто X, а Y», «не только X, но и Y», «Речь не про X, а про Y», «отвалилась не X, а Y», «Звучит как X. Но есть нюанс».
  2. Симметричные «Во-первых ... Во-вторых ... В-третьих», «На бумаге ... На практике», «Итог по цифрам получился показательный», «У такого подхода есть своя цена».
  3. Правило трёх в перечислениях ради красоты и искусственные резюме-«морали» в конце каждого раздела.
  4. Двоеточия-подводки («Спойлер: ...», «Вывод для себя: ...», «Главный урок: ...») и пафосные финалы-афоризмы.
  5. SMM-хвосты и дежурные опросники в конце («Интересно послушать коллег: ...», «Если проходил через это, напиши в комментах», «Признавайся»).
  6. Дефисы с пробелами « - » в тексте (это нарушение типографики Хабра!) и избыточный LLM-ритм длинных тире: перестраивай фразы через запятые, скобки и короткие предложения; в числовых интервалах используй среднее тире без пробелов (5–10, 1,5–2).
- Факты, цифры, названия моделей и код не выдумывай: если не хватает реального фрагмента конфига/кода/лога или цифры — ставь пометку \`[уточнить: ...]\`.
`.trim();

export function buildArticlePrompt(
  action: string,
  userMessage: string,
  itemContext: Record<string, unknown> | undefined,
  docs: WorkspaceDocs,
  assets: ArticleAsset[] = [],
): string {
  const platform: ArticlePlatform =
    itemContext?.platform === "habr" ? "habr" : "vc";
  const goal: ArticleGoal =
    itemContext?.articleGoal === "useful" ||
    itemContext?.articleGoal === "case" ||
    itemContext?.articleGoal === "native_promo"
      ? (itemContext.articleGoal as ArticleGoal)
      : "case";

  const platformBlock =
    platform === "habr"
      ? [
          "Площадка: **Habr** (официальные правила ред. 08.07.2026 + Песочница; аудитория: разработчики, техлиды, CTO, инженеры).",
          "- **Инженерная глубина и реальные артефакты (защита от отказа в Песочнице):** опирайся на реальную задачу -> ограничения -> архитектуру и **реальные фрагменты кода / конфигов / CLI-команд / логов** с пояснениями -> грабли и trade-offs -> проверяемый результат. НИКОГДА не пиши «абстрактную статью без единого листинга кода/конфига» — если автор не дал реальный файл/команду, ставь `[уточнить: вставь реальный фрагмент конфига/кода/лога]`. Все названия моделей и инструментов должны быть точными и реальными.",
          "- **Нейтральный тон без жалоб (Правило §2 «Хабр не жалобная книга»):** НЕ подавай статью и заголовок как жалобу на сервис/провайдера (плохо: «Меня 5 раз забанил X»). Подавай нейтрально: с какой технической проблемой столкнулись, как решили и какой опыт вынесли.",
          "- **ЖЁСТКИЕ ЗАПРЕТЫ личного блога и Песочницы (Правило §1):** 0% прямой и скрытой рекламы, прайсов, тарифов, «пишите в личку за презентацией/демо», упоминаний «мои проекты уже приносят деньги», UTM-меток, рефералок, сокращателей и `erid` (в личном блоге реклама запрещена даже с `erid`).",
          "- **0% ссылок на Telegram в теле статьи (Правило §1):** КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО вставлять `t.me/...`, `@канал` или призывы подписаться/почитать в Telegram-канале внутри текста статьи (личные соцсети и каналы указываются ТОЛЬКО в поле «Контактная информация» профиля Хабра).",
          "- **Типографика и вёрстка Хабра (Правило §3 + authors/typographics + authors/design):**",
          "  1. Связные абзацы по **3–5 предложений** (НЕ «стена текста» и **НЕ телеграфные абзацы из 1–2 предложений**, чтобы текст не превращался в список).",
          "  2. Доля списков СТРОГО **меньше 50%** текста (цель — меньше 25–30%); списки оформляй единообразно.",
          "  3. Длинные блоки кода (> 25–30 строк) и большие логи оборачивай в `<spoiler title=\"Понятное название\">...</spoiler>` для мобильных читателей. У всех блоков кода указывай язык (` ```bash `, ` ```python `, ` ```json `, ` ```yaml `).",
          "  4. **НЕ вставляй тег `<cut />`** (в актуальном редакторе Хабра превью задаётся в «Настройках публикации»). Начинай с 1–2 сильных вводных абзацев без таблиц и листингов.",
          "  5. Никаких эмодзи/смайликов, `!!!`, КАПСА, голых длинных URL (только `[смысловой текст](url)`), латинских названий и слова Хабр в кавычках (`Claude Code`, `GitHub`, Хабр — без кавычек).",
          "- Без хайпа и голословных «в 5–10 раз быстрее» без пояснения контекста и честных ограничений.",
        ].join("\n")
      : [
          "Площадка: **VC.ru** (актуальные правила 2026: VC.ru не делает разницы между личным и корпоративным аккаунтом и вешает платный «Коммерческий аккаунт» за любые прямые или косвенные признаки продажи).",
          "- Пиши строго как некоммерческий личный опыт и разбор от первого лица (экономика, цифры, процессы, грабли, практический чек-лист).",
          "- ЖЁСТКИЕ ЗАПРЕТЫ бесплатного личного аккаунта VC.ru (нарушение = перевод в коммерческий аккаунт):",
          "  1. НЕ делай разделов про свой коммерческий продукт («Как мы решили в нашем сервисе», «В нашей платформе...»).",
          "  2. НЕ указывай цены/тарифы своего сервиса («от 15 000 ₽», «счёт на юрлицо с закрывающими»).",
          "  3. НЕ вставляй ссылки на коммерческий сайт/лендинг и НЕ пиши офферы «напишите мне в личку — скину презентацию / сделаю расчёт».",
          "  4. НЕ вставляй призывы подписаться на Telegram-канал в теле статьи (модерация VC.ru может счесть это воронкой продаж).",
          "- Короткий лид (2–3 предложения сразу в боль), подзаголовки `##` и `###` каждые 2–3 абзаца.",
          "- НЕ используй Markdown-таблицы (`| ... |`) в тексте для VC.ru: редактор VC.ru их не поддерживает. Сравнения оформляй однострочными пунктами списка (`- **Параметр**: ...`) или отдельной чистой PNG-схемой.",
        ].join("\n");

  const goalBlock =
    goal === "useful"
      ? "Цель: **Чистая польза (0% коммерции и ссылок)** — максимальная инженерная или практическая ценность для охвата, кармы и доверия. Свои коммерческие продукты не упоминаем вообще."
      : goal === "native_promo"
        ? platform === "vc"
          ? "Цель: **Рассказ о проекте (внимание: прямые продажи и ссылки на коммерческий сайт на VC.ru требуют платной подписки Pro!)** — если это бесплатный личный аккаунт, пиши как честный дневник/постмортем разработки без прайсов, коммерческих ссылок и призывов купить/написать за презентацией; если автор явно указал в заметках, что публикует с платного Pro-аккаунта, отметь необходимость проверки маркировки `erid`."
          : "Цель: **Инженерный кейс о своём проекте / Open Source (для профильных хабов `*` или «Я пиарюсь»)** — 90% инженерной архитектуры, реальных граблей, честных ограничений и открытого кода; никаких прайсов, лендингов сбора лидов, UTM-меток, ссылок на Telegram и `erid`."
        : "Цель: **Практический кейс из опыта (0% прямой рекламы и прайсов)** — раскрой проблему, реальные цифры, архитектуру или пошаговый план, который читатель применит сам, без коммерческих ссылок, тарифов, ссылок на Telegram и офферов в личку.";

  const assetsBlock =
    assets.length > 0
      ? [
          "## Прикреплённые скриншоты к статье (ОБЯЗАТЕЛЬНО агрегируй и встрой в текст)",
          "Вставляй подходящие скриншоты прямо в нужные разделы статьи в формате Markdown `![Понятная подпись к скриншоту](asset:<fileName>)` и коротко поясняй в соседнем абзаце, что на них видно.",
          ...assets.map(
            (a, idx) =>
              `${idx + 1}. \`asset:${a.fileName}\` — ${a.caption || a.originalName || "скриншот без подписи"} (локальный файл: ${a.filePath})`,
          ),
        ].join("\n")
      : "";

  let actionInstruction = "";
  switch (action) {
    case "draft_article":
      actionInstruction =
        "Задача: напиши полноценную, живую, структурированную статью в Markdown для выбранной площадки по наброску и приложенным скриншотам. Верни сразу чистый текст статьи (начиная с лид-абзаца, без вступлений «Вот статья:» и без внешних ```markdown```).";
      break;
    case "humanize":
      actionInstruction =
        platform === "habr"
          ? "Задача: очисти черновик статьи для Хабра от следов ИИ/GigaCheck и нарушений правил площадки. Убери канцелярит, воду, дефисы с пробелами « - », негативные параллелизмы, правило трёх, «Во-первых/Во-вторых», жалобный тон, любые ссылки на Telegram/самопиар и ручной `<cut />`. Объедини слишком короткие абзацы (1–2 предложения) в связные по 3–5 предложений. Сохрани все реальные факты, код/конфиги, спойлеры, структуру заголовков и все вставки `![...](asset:...)`."
          : "Задача: очисти черновик статьи по стандарту humanizer-ru. Убери канцелярит, воду, длинные тире, негативные параллелизмы, правило трёх и рекламные клише. Сохрани все факты, структуру заголовков и все вставки `![...](asset:...)`.";
      break;
    default:
      actionInstruction =
        "Задача: помоги автору со статьёй для Habr или VC.ru (усиль структуру, техническую или бизнес-фактуру, проверь на риски модерации, вшей скриншоты) строго в его живом голосе.";
      break;
  }

  const sections: string[] = [
    "Ты — редактор и соавтор статей для Habr и VC.ru.",
    actionInstruction,
    platformBlock,
    goalBlock,
    platform === "habr" ? ANTI_AI_HABR_RULES : ANTI_AI_CORE_RULES,
  ];

  const projectCtx = clipDoc(docs.projectContext, 3_500);
  if (projectCtx) {
    sections.push(projectCtx);
  }

  const campaignCtx = clipDoc(docs.campaignContext, 2_500);
  if (campaignCtx) {
    sections.push(campaignCtx);
  }

  const gemini = clipDoc(docs.geminiMd, 4_500);
  if (gemini) {
    sections.push(`## Контекст воркспейса (GEMINI.md)\n${gemini}`);
  }

  const authorMemory = clipDoc(docs.authorMemory, 4_000);
  if (authorMemory) {
    sections.push(authorMemory);
  }

  const articleStyle = clipDoc(docs.articleStyle, 14_000);
  if (articleStyle) {
    sections.push(`## Редполитика Habr и VC.ru (articles-style.md)\n${articleStyle}`);
  }

  if (assetsBlock) {
    sections.push(assetsBlock);
  }

  const ctxBlock = formatItemContext(itemContext);
  if (ctxBlock) {
    sections.push(ctxBlock);
  }

  sections.push(`## Запрос автора\n${userMessage.trim()}`);
  return sections.join("\n\n");
}

export function buildThreadsPrompt(
  action: string,
  userMessage: string,
  itemContext: Record<string, unknown> | undefined,
  docs: WorkspaceDocs,
): string {
  const goal: ThreadsGoal =
    itemContext?.threadsGoal === "trust" || itemContext?.threadsGoal === "convert"
      ? (itemContext.threadsGoal as ThreadsGoal)
      : "reach";
  const format: ThreadsFormat =
    typeof itemContext?.threadsFormat === "string" &&
    ["single", "chain", "take", "question", "build_in_public", "long_note"].includes(
      itemContext.threadsFormat,
    )
      ? (itemContext.threadsFormat as ThreadsFormat)
      : "single";

  const goalGuide =
    goal === "reach"
      ? "Цель поста: **Охват и дискуссия (55% сетки)** — 0% рекламы, 0% внешних ссылок, 0% продаж в лоб. Жиза разработчика/фаундера, острый тезис, рабочая дилемма или короткое наблюдение, на которое незнакомцу хочется ответить в комментариях."
      : goal === "trust"
        ? "Цель поста: **Доверие и закулисье (30% сетки, Build in Public 2.0)** — конкретная цифра, реальный компромисс, инсайт от клиента или честный факап без «успешного успеха». Продукты автора упоминаются только как живой контекст истории, без рекламных офферов."
        : "Цель поста: **Продукт / мост в Telegram (15% сетки)** — основной пост даёт самостоятельную пользу через боль и конкретный результат (без лобовой рекламы и криков «купи»). Мягкий мост на Telegram-разбор или продукт выносится СТРОГО в 1-й свой комментарий (self-reply), а не в шапку поста.";

  const formatGuideMap: Record<ThreadsFormat, string> = {
    single:
      "Формат: **Короткий пост (строго ≤ 480 символов, лимит Meta 500)**. 1 мысль, сильная 1-я строка (Truncation Hook до ~120 симв.), короткие мобильные абзацы по 1–2 предложения.",
    chain:
      "Формат: **Цепочка / тред (3–6 постов, КАЖДЫЙ пост строго ≤ 470 символов)**. Разделяй посты строкой `---`. Пост 1 — сильный крючок-конфликт (без «тред 👇»); посты 2..N-1 — по одной конкретной детали/шагу/цифре; последний пост — живой финал или вопрос коллегам.",
    take:
      "Формат: **Острый тезис (150–420 символов, строго ≤ 480)**. Чёткая, конструктивно спорная позиция по индустрии (IT/ИИ/стартапы) без токсичного rage bait — провоцирует содержательные ответы.",
    question:
      "Формат: **Вопрос / рабочая дилемма (120–360 символов, строго ≤ 480)**. Конкретный выбор из практики («A или B и почему?»), а не дежурный опросник.",
    build_in_public:
      "Формат: **Build in Public 2.0 (1 пост ≤ 480 символов или короткая цепочка 2–3 поста через `---`, каждый ≤ 470)**. Конкретный эпизод из стройки продукта: цифра, решение, разговор с клиентом или факап (без воды и без «День 47 делаю стартап»).",
    long_note:
      "Формат: **Лонгрид-вложение (Text Attachment)**. Сначала короткий вводный пост-крючок (строго ≤ 450 символов), затем строка-разделитель `===`, затем развёрнутый практический разбор (1200–4500 символов, лимит площадки 10 000).",
  };

  const threadsRules = [
    "## Официальные правила Meta Threads и принципы топ-профессионалов (Mosseri, Buffer, Justin Welsh, Matt Navarra, Build in Public 2.0)",
    "- **Лимит:** строго ≤ 500 символов на каждый пост (держи запас до ~470–480). В цепочке посты разделяются строкой `---`.",
    "- **Один Topic Tag:** в Threads работает ровно 1 тематический тег (до 50 символов). НЕ вставляй гирлянды `#хэштегов` внутрь текста поста.",
    "- **Жёсткий запрет Meta на Engagement Bait:** НИКАКИХ «напиши ДА / + в комменты», «поставь лайк если», «отметь 3 друзей», «подпишись чтобы забрать ссылку» (это режет охваты на 7–14 дней).",
    "- **Никакой пустой рекламы в лоб:** в Threads продаёт открытый процесс и мышление. Основной пост — без внешних ссылок и рекламных прайсов; мягкий переход уходит в 1-й свой комментарий (`self-reply`).",
    "- **Truncation Hook и мобильная вёрстка:** 1-я строка сразу в конфликт/факт/цифру (никаких «Привет, друзья, сегодня хочу рассказать...»); короткие абзацы по 1–2 предложения.",
    "- **Диалоговость (принцип Моссери):** главный сигнал алгоритма — живые ответы и ветки дискуссии, а не пассивные лайки.",
  ].join("\n");

  let actionInstruction = "";
  switch (action) {
    case "draft_threads":
      actionInstruction =
        "Задача: напиши сильный нативный пост (или цепочку) для Threads строго в живом голосе автора с соблюдением лимита 500 символов на каждый пост.";
      break;
    case "humanize":
      actionInstruction =
        "Задача: очисти пост/цепочку для Threads от ИИ-штампов, канцелярита, длинных тире, рекламности, engagement bait и превышений лимита 500 символов. Сохрани все реальные факты, разделители `---` (если цепочка) и живой разговорный ритм.";
      break;
    default:
      actionInstruction =
        "Задача: помоги автору с постом, цепочкой или дискуссией в Threads (усиль первую строку, уложи в 500 символов, убери рекламность, сделай живее) строго в его голосе.";
      break;
  }

  const sections: string[] = [
    "Ты — редактор и стратег роста в Threads для разработчика и инди-фаундера.",
    actionInstruction,
    goalGuide,
    formatGuideMap[format],
    threadsRules,
    ANTI_AI_CORE_RULES,
  ];

  const projectCtx = clipDoc(docs.projectContext, 3_500);
  if (projectCtx) sections.push(projectCtx);

  const campaignCtx = clipDoc(docs.campaignContext, 2_500);
  if (campaignCtx) sections.push(campaignCtx);

  const gemini = clipDoc(docs.geminiMd, 4_500);
  if (gemini) sections.push(`## Контекст воркспейса (GEMINI.md)\n${gemini}`);

  const authorMemory = clipDoc(docs.authorMemory, 4_000);
  if (authorMemory) sections.push(authorMemory);

  const threadsStyle = clipDoc(docs.threadsStyle, 11_000);
  if (threadsStyle) {
    sections.push(`## Редполитика и стратегия Threads (threads-style.md)\n${threadsStyle}`);
  }

  const ctxBlock = formatItemContext(itemContext);
  if (ctxBlock) sections.push(ctxBlock);

  sections.push(`## Запрос автора\n${userMessage.trim()}`);
  return sections.join("\n\n");
}

export function buildThreadsRepliesPrompt(
  targetPost: string,
  extraGoal: string | undefined,
  docs: WorkspaceDocs,
): string {
  const sections: string[] = [
    "Ты — помощник автора по стратегии экспертного комментинга в Threads (принцип Адама Моссери и Мэтта Наварры: сильный ответ под чужим постом приносит переходы в профиль и целевых подписчиков).",
    "ВАЖНО: НЕ вызывай инструменты и НЕ читай файлы — весь контекст уже здесь. Верни СТРОГО валидный JSON-массив из 3 вариантов ответа.",
    [
      "Правила сильного комментария в Threads:",
      "- Каждый ответ строго до 350–450 символов (лимит Threads 500), читается за 3 секунды.",
      "- НИКАКИХ пустых «Отличный пост!», «Согласен на 100%», «Подписывайтесь на мой канал» и рекламы своих продуктов в лоб.",
      "- Все 3 варианта должны быть РАЗНЫМИ по углу:",
      "  1) «Практический кейс» — короткое дополнение из реального опыта разработчика/фаундера с конкретной деталью.",
      "  2) «Конструктивный контраст» — уважительный взгляд с другой стороны или скрытый нюанс, который запускает ветку ответов.",
      "  3) «Точный вопрос-углубление» — короткая мысль + 1 живой вопрос автору/ветке, на который хочется ответить.",
      "- Голос автора: спокойный разговорный русский, без длинных тире, без ИИ-штампов и канцелярита. Факты не выдумывай (опирайся только на контекст автора и чужой пост).",
    ].join("\n"),
    ANTI_AI_CORE_RULES,
  ];

  const projectCtx = clipDoc(docs.projectContext, 2_500);
  if (projectCtx) sections.push(projectCtx);

  const gemini = clipDoc(docs.geminiMd, 3_000);
  if (gemini) sections.push(`## Контекст автора (GEMINI.md)\n${gemini}`);

  const authorMemory = clipDoc(docs.authorMemory, 3_000);
  if (authorMemory) sections.push(authorMemory);

  sections.push(`## Чужой пост в Threads, на который нужно ответить\n${targetPost.trim()}`);
  if (extraGoal?.trim()) {
    sections.push(`## Пожелание автора к ответу\n${extraGoal.trim()}`);
  }
  sections.push(
    'Верни ТОЛЬКО JSON-массив из 3 объектов (без пояснений до и после):\n[{"angle":"Практический кейс","reply":"готовый текст комментария до 420 символов","why":"почему зацепит читателей и даст клики в профиль"}]',
  );

  return sections.join("\n\n");
}

export function buildChatPrompt(
  scope: ChatScope,
  userMessage: string,
  itemContext: Record<string, unknown> | undefined,
  docs: WorkspaceDocs
): string {
  if (scope === "tg") {
    return buildTgPrompt("chat", userMessage, itemContext, docs);
  }
  if (scope === "threads") {
    return buildThreadsPrompt("chat", userMessage, itemContext, docs);
  }
  if (scope === "script") {
    return buildScriptPrompt("chat", userMessage, itemContext, docs);
  }
  if (scope === "article") {
    return buildArticlePrompt("chat", userMessage, itemContext, docs);
  }

  const scopeHeader: Record<ChatScope, string> = {
    inbox:
      "Ты — контент-продюсер автора. Помогаешь разбирать сырые мысли и голосовые заметки на конкретные идеи для Telegram («Для вас» и «Дневник»), Threads (живые посты, цепочки и Build in Public без прямой рекламы), Instagram Reels и статей на Habr / VC.ru.",
    plan:
      "Ты — редактор контент-плана автора. Помогаешь планировать ритм публикаций, связывать темы-папки, балансировать Telegram, Threads, Reels и статьи Habr/VC.ru, находить сильные углы.",
    montage:
      "Ты — монтажёр разговорных рилсов (скилл reel-editor). Помогаешь с настройками reel.json, исправлением субтитров, выбором хук-плашки, темпом склеек и звуком.",
    strategy:
      "Ты — контент-стратег и главред проекта (методологии Джо Пулицци, Джастина Уэлша, Росса Симмондса и Адама Моссери для Threads). Помогаешь проектировать контент-воронки (Охват -> Доверие -> Конверсия), собирать цепочки по модели Hub & Spoke, выбирать каналы и оценивать метрики. Если пользователь просит собрать конкретную цепочку/план, кроме короткого объяснения добавь в конце ответа готовый JSON-блок ```json { \"title\": \"...\", \"objective\": \"...\", \"coreMessage\": \"...\", \"targetCta\": \"...\", \"steps\": [{\"order\": 1, \"title\": \"...\", \"type\": \"tg\"|\"threads\"|\"reel\"|\"article\", \"funnelStage\": \"awareness\"|\"trust\"|\"conversion\", \"campaignRole\": \"hub\"|\"spoke\", \"dayOffset\": 0, \"summary\": \"...\", \"hookOrDraft\": \"...\", \"cta\": \"...\"}] } ```, чтобы пользователь мог добавить всю цепочку в План в 1 клик.",
    tg: "",
    threads: "",
    script: "",
    article: "",
  };

  const sections: string[] = [
    scopeHeader[scope],
    ANTI_AI_CORE_RULES,
  ];

  const projectCtx = clipDoc(docs.projectContext, 6_000);
  if (projectCtx) {
    sections.push(projectCtx);
  }

  const gemini = clipDoc(docs.geminiMd, scope === "strategy" ? 3_500 : 8_000);
  if (gemini) {
    sections.push(`## Контекст воркспейса (GEMINI.md)\n${gemini}`);
  }

  const authorMemory = clipDoc(docs.authorMemory, 4_000);
  if (authorMemory) {
    sections.push(authorMemory);
  }

  if (scope === "montage") {
    const editor = clipDoc(docs.reelEditor, 10_000);
    if (editor) {
      sections.push(`## Скилл reel-editor\n${editor}`);
    }
  } else if (scope === "inbox" || scope === "plan") {
    const tgStyle = clipDoc(docs.tgStyle, 6_000);
    if (tgStyle) {
      sections.push(`## Стиль Telegram\n${tgStyle}`);
    }
  }

  const ctxBlock = formatItemContext(itemContext);
  if (ctxBlock) {
    sections.push(ctxBlock);
  }

  sections.push(`## Сообщение автора\n${userMessage.trim()}`);
  return sections.join("\n\n");
}

export interface ReelComposeTakeInput {
  fileName: string;
  durationSec: number;
  segments: Array<{ start: number; end: number; text: string }>;
}

export function buildReelComposePrompt(input: {
  takes: ReelComposeTakeInput[];
  primarySource?: string;
  script?: string;
  instruction?: string;
}): string {
  const primaryLower = input.primarySource?.trim().toLowerCase() ?? "";
  let takeNum = 0;

  const takesBlock = input.takes
    .map((take) => {
      const isPrimary = primaryLower !== "" && take.fileName.toLowerCase() === primaryLower;
      const segLines = take.segments
        .map(
          (s) =>
            `  [${s.start.toFixed(2)} - ${s.end.toFixed(2)}] ${s.text.trim()}`
        )
        .join("\n");
      const header = isPrimary
        ? `### ОСНОВНОЕ ВИДЕО (костяк истории — сохраняй сюжет и все уникальные мысли): ${take.fileName} (длительность ${take.durationSec.toFixed(2)}с)`
        : `### ДУБЛЬ ${++takeNum} (пересъёмка / улучшенный кусок к основному видео): ${take.fileName} (длительность ${take.durationSec.toFixed(2)}с)`;
      return `${header}\n${segLines || "  (речь не распознана)"}`;
    })
    .join("\n\n");

  const parts: string[] = [
    `Ты — опытный видеомонтажёр разговорных Reels/Shorts. Автор загрузил ОСНОВНОЕ видео (полный рассказ) и один или несколько ДУБЛЕЙ (переснятые или доснятые фрагменты, которые автор хочет использовать вместо слабых кусков основного видео или как дополнение).`,
    `Твоя задача — собрать ОДНО цельное видео на базе ОСНОВНОГО видео, аккуратно встроив туда переснятые дубли вместо перекрывающихся мыслей.`,
    `## Жёсткие правила компоновки:
1. **ОСНОВНОЕ ВИДЕО — это костяк ролика. НЕ ВЫБРАСЫВАЙ его уникальные смысловые блоки!** Если основное видео длится 2–3 минуты и в нём последовательно раскрывается вся история, ты обязан сохранить ВСЕ части истории основного видео, для которых нет замены в дублях. Никогда не сжимай длинный ролик до 20–30 секунд, выкидывая середину.
2. **ДУБЛИ — это приоритетная замена перекрывающейся мысли (или дополнение).** Сравни текст дубля с основным видео:
   - Если дубль переснимает конкретный блок основного видео (начало, середину, один тезис или концовку) — **точечно замени ТОЛЬКО этот перекрывающийся отрезок** в основном видео на дубль, а всё, что было в основном видео ДО и ПОСЛЕ этого отрезка, **обязательно оставь**.
   - Если дубль добавляет новую мысль/вступление/финал, которых нет в основном видео — аккуратно вставь его в логичное место, сохранив основное видео.
   - Не оставляй одну и ту же мысль дважды (и из основного, и из дубля).
3. **Не вырезай лишнее из основного видео:** можно опустить только явные фальстарты, пустую тишину в начале/конце файла, запинки и прямые повторы. Основная работа по паузам и темпу будет сделана на следующем шаге монтажа.
4. **Не обрывай слова:** бери границы \`start\` и \`end\` строго по границам фраз из расшифровки с естественным запасом ~0.15–0.25с до начала и после конца фразы (в пределах \`[0, duration]\`).
5. **Точные имена файлов:** поле \`source\` в каждом клипе должно БУКВА В БУКВУ совпадать с одним из имён файлов выше.`,
  ];

  if (input.script?.trim()) {
    parts.push(`## Исходный сценарий (ориентир)\n${input.script.trim().slice(0, 4000)}`);
  }

  if (input.instruction?.trim()) {
    parts.push(`## Пожелание автора по сборке (высший приоритет)\n${input.instruction.trim()}`);
  }

  parts.push(`## Расшифровки видео с таймкодами\n${takesBlock}`);

  parts.push(`## Формат ответа
Верни ТОЛЬКО валидный JSON (без markdown-комментариев вокруг, либо внутри блока \`\`\`json ... \`\`\`):
{
  "strategy": "1–2 коротких предложения по-русски: какое видео взято за основу, какой именно отрезок заменён дублем и что сохранено.",
  "clips": [
    {
      "source": "имя_файла.MOV",
      "start": 0.25,
      "end": 18.4,
      "reason": "коротко (3–7 слов), что это за кусок"
    }
  ]
}`);

  return parts.join("\n\n");
}
