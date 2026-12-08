# Cutdeck

Локальное десктоп-приложение под macOS для ведения контента в Telegram, Instagram Reels, Habr и VC.ru. Все данные хранятся локально в SQLite, ИИ-операции работают через [Antigravity CLI (`agy`)](https://antigravity.google) или [Codex CLI (`codex`)](https://github.com/openai/codex).

## Что умеет

- **Контент-план**: канбан, список и календарь с темами, статусами и датами выхода.
- **Инбокс**: текстовые и голосовые заметки с разбором на идеи по площадкам.
- **Telegram**: редактор постов, история версий с откатом в 1 клик, проверка стиля и прямой автопостинг (через Bot API с локальной отложкой или через MTProto с нативной отложкой Telegram).
- **Reels**: сценарии с таймингом речи, локальный монтаж через ffmpeg и управление проектами.
- **Статьи (Habr / VC.ru)**: вставка скриншотов через `Cmd+V`, автосборка текста, 3-раундовый рендер PNG-схем через Chromium, чек-лист полей публикации для Хабра и автосоздание черновика на VC.ru.
- **Память автора**: хранилище фактов, ссылок и правил, которое автоматически подставляется во все ИИ-промпты и редактируется в настройках.

## Требования

- macOS 13+
- [Node.js](https://nodejs.org) 22+ (`brew install node`)
- [pnpm](https://pnpm.io) (`brew install pnpm`)
- Опционально: [Antigravity CLI (`agy`)](https://antigravity.google) или [Codex CLI (`codex`)](https://github.com/openai/codex) для ИИ-генерации, правок и разбора голоса

## Установка

Одной командой:

```bash
curl -fsSL https://raw.githubusercontent.com/AstahovArtem/cutdesk/main/scripts/install.sh | bash
```

Скрипт клонирует репозиторий в `~/cutdesk`, соберёт проект, поставит Chromium для рендера схем, создаст рабочую папку `~/CutdeckWorkspace` и соберёт `/Applications/Cutdeck.app`.

Или вручную:

```bash
git clone https://github.com/AstahovArtem/cutdesk.git ~/cutdesk
cd ~/cutdesk
./scripts/install.sh
```

Запуск после установки:

```bash
open /Applications/Cutdeck.app
```

## Обновление

Локальная база `data/studio.db` и рабочая папка при обновлении не затрагиваются:

```bash
cd ~/cutdesk
./scripts/update.sh
```

Переключиться на конкретный релиз:

```bash
./scripts/update.sh v1.4.0
```

## Настройка под себя

Контекст автора и правила стиля лежат в `~/CutdeckWorkspace/GEMINI.md` (можно редактировать прямо во вкладке **Настройки** внутри приложения), а конкретные факты, ссылки и названия проектов хранятся в разделе **Память автора**.

## Стек

Electron, React, TypeScript, Express, SQLite, Playwright, GramJS, Antigravity CLI, Codex CLI.

## Лицензия

[MIT](./LICENSE)
