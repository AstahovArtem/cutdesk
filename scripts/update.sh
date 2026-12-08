#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.local/share/pnpm:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STUDIO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET_REF="${1:-}"

cd "$STUDIO_DIR"

OLD_VERSION="$(node -p "require('./package.json').version")"
echo "Cutdeck — обновление (текущая v$OLD_VERSION)"

if [[ ! -d ".git" ]]; then
  echo "Ошибка: $STUDIO_DIR не является git-репозиторием."
  exit 1
fi

echo "-> Загружаю обновления из origin..."
git fetch --tags origin

if [[ -n "$TARGET_REF" ]]; then
  echo "-> Переключаюсь на $TARGET_REF..."
  git checkout "$TARGET_REF"
else
  git pull --ff-only
fi

NEW_VERSION="$(node -p "require('./package.json').version")"
echo "-> Собираю Cutdeck v$NEW_VERSION..."
pnpm install
pnpm build

# Refresh /Applications/Cutdeck.app metadata and launcher without touching local SQLite DB
bash "$SCRIPT_DIR/install.sh" --bundle-only >/dev/null

# Cleanly restart running Cutdeck Electron + local Express server
pkill -f "studio/electron" 2>/dev/null || true
pkill -f "cutdesk/electron" 2>/dev/null || true
pkill -f "server/dist/index.js" 2>/dev/null || true
sleep 0.6

if [[ -d "/Applications/Cutdeck.app" ]]; then
  open /Applications/Cutdeck.app
fi

echo "Готово: Cutdeck обновлён v$OLD_VERSION -> v$NEW_VERSION"
