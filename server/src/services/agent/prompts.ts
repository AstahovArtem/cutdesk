import type {
  ArticleAsset,
  ArticleGoal,
  ArticlePlatform,
  ChatScope,
  ReelConfig,
  ReelTranscript,
} from "@studio/shared";

export interface WorkspaceDocs {
  geminiMd: string;
  tgStyle: string;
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
          "Площадка: **Habr** (актуальные правила 2026, личный блог разработчика / Песочница; аудитория: разработчики, техлиды, CTO, инженеры).",
          "- Пиши технически и честно: реальная задача -> ограничения -> архитектура/код/схема -> грабли и trade-offs -> проверяемый результат.",
          "- Анти-GigaCheck и анти-слоп: живой авторский язык без LLM-клише; маркированные списки должны занимать СТРОГО меньше 50% объёма статьи (основа — связные абзацы по 3–5 строк, код и схемы).",
          "- НЕ вставляй тег `<cut />` вручную (в актуальном редакторе Хабра превью задаётся отдельно в «Настройках публикации»). Начинай с 1–2 сильных вводных абзацев без таблиц и листингов.",
          "- ЖЁСТКИЕ ЗАПРЕТЫ личного блога Хабра: никакой прямой/скрытой рекламы, прайсов, тарифов, «пишите в личку за презентацией/демо», UTM-меток, рефералок и `erid` (в личном блоге реклама запрещена даже с `erid`).",
          "- НЕ ставь призыв «подписывайтесь на мой Telegram-канал» в тексте статьи (сообщество сливает карму; ссылка на ТГ живёт только в профиле Хабра).",
          "- Без хайпа и голословных «+500% продуктивности» без методики замера; честно признавай ограничения решения.",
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
          : "Цель: **Инженерный кейс о своём проекте / Open Source (для профильных хабов `*` или «Я пиарюсь»)** — 90% инженерной архитектуры, реальных граблей, честных ограничений и открытого кода; никаких прайсов, лендингов сбора лидов, UTM-меток и `erid`."
        : "Цель: **Практический кейс из опыта (0% прямой рекламы и прайсов)** — раскрой проблему, реальные цифры, архитектуру или пошаговый план, который читатель применит сам, без коммерческих ссылок, тарифов и офферов в личку.";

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
        "Задача: очисти черновик статьи по стандарту humanizer-ru. Убери канцелярит, воду, длинные тире, негативные параллелизмы, правило трёх и рекламные клише. Сохрани все факты, структуру заголовков, тег `<cut />` и все вставки `![...](asset:...)`.";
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

  const gemini = clipDoc(docs.geminiMd, 4_500);
  if (gemini) {
    sections.push(`## Контекст воркспейса (GEMINI.md)\n${gemini}`);
  }

  const authorMemory = clipDoc(docs.authorMemory, 4_000);
  if (authorMemory) {
    sections.push(authorMemory);
  }

  const articleStyle = clipDoc(docs.articleStyle, 6_000);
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

export function buildChatPrompt(
  scope: ChatScope,
  userMessage: string,
  itemContext: Record<string, unknown> | undefined,
  docs: WorkspaceDocs
): string {
  if (scope === "tg") {
    return buildTgPrompt("chat", userMessage, itemContext, docs);
  }
  if (scope === "script") {
    return buildScriptPrompt("chat", userMessage, itemContext, docs);
  }
  if (scope === "article") {
    return buildArticlePrompt("chat", userMessage, itemContext, docs);
  }

  const scopeHeader: Record<ChatScope, string> = {
    inbox:
      "Ты — контент-продюсер автора. Помогаешь разбирать сырые мысли и голосовые заметки на конкретные идеи для Telegram («Для вас» и «Дневник»), Instagram Reels и статей на Habr / VC.ru.",
    plan:
      "Ты — редактор контент-плана автора. Помогаешь планировать ритм 2–4 поста в неделю, связывать темы-папки, балансировать Telegram, Reels и статьи Habr/VC.ru, находить сильные углы.",
    montage:
      "Ты — монтажёр разговорных рилсов (скилл reel-editor). Помогаешь с настройками reel.json, исправлением субтитров, выбором хук-плашки, темпом склеек и звуком.",
    strategy:
      "Ты — контент-стратег и главред проекта (методологии Джо Пулицци, Джастина Уэлша и Росса Симмондса). Помогаешь проектировать контент-воронки (Охват -> Доверие -> Конверсия), собирать цепочки по модели Hub & Spoke, выбирать каналы и оценивать метрики. Если пользователь просит собрать конкретную цепочку/план, кроме короткого объяснения добавь в конце ответа готовый JSON-блок ```json { \"title\": \"...\", \"objective\": \"...\", \"coreMessage\": \"...\", \"targetCta\": \"...\", \"steps\": [{\"order\": 1, \"title\": \"...\", \"type\": \"tg\"|\"reel\"|\"article\", \"funnelStage\": \"awareness\"|\"trust\"|\"conversion\", \"campaignRole\": \"hub\"|\"spoke\", \"dayOffset\": 0, \"summary\": \"...\", \"hookOrDraft\": \"...\", \"cta\": \"...\"}] } ```, чтобы пользователь мог добавить всю цепочку в План в 1 клик.",
    tg: "",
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
