#!/bin/zsh
set -euo pipefail

# Ensure Homebrew and common Node/pnpm paths are available when launched from macOS Finder
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/share/pnpm:$HOME/.volta/bin:$HOME/.nvm/versions/node/$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | tail -n 1)/bin:$PATH"

STUDIO_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$STUDIO_DIR"

echo "============================================"
echo "  Cutdeck — Запуск десктоп-приложения"
echo "============================================"

if ! command -v pnpm >/dev/null 2>&1; then
  echo "Ошибка: pnpm не найден в PATH ($PATH)."
  echo "Установите pnpm (например: brew install pnpm) и попробуйте снова."
  read -r "?Нажмите Enter для закрытия..."
  exit 1
fi

if [ ! -d "$STUDIO_DIR/node_modules" ]; then
  echo "→ Устанавливаю зависимости..."
  pnpm install
fi

if [ ! -f "$STUDIO_DIR/shared/dist/index.js" ] \
   || [ ! -f "$STUDIO_DIR/server/dist/index.js" ] \
   || [ ! -d "$STUDIO_DIR/client/dist" ] \
   || [ ! -f "$STUDIO_DIR/electron/dist/main.js" ]; then
  echo "→ Собираю Cutdeck..."
  pnpm build
fi

echo "→ Запускаю Electron..."
pnpm start:electron
