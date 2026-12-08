#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${CUTDECK_REPO_URL:-https://github.com/AstahovArtem/cutdesk.git}"
DEFAULT_INSTALL_DIR="${CUTDECK_DIR:-$HOME/cutdesk}"
APP_BUNDLE="/Applications/Cutdeck.app"
BUNDLE_ONLY=0
if [[ "${1:-}" == "--bundle-only" ]]; then
  BUNDLE_ONLY=1
fi

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.local/share/pnpm:$PATH"

echo "Cutdeck — установка для macOS"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Ошибка: установщик рассчитан на macOS."
  exit 1
fi

# Determine whether script is run inside an existing repo or via curl | bash
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
if [[ -n "$SCRIPT_SOURCE" && -f "$SCRIPT_SOURCE" ]]; then
  CANDIDATE_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")/.." && pwd)"
else
  CANDIDATE_DIR=""
fi

if [[ -n "$CANDIDATE_DIR" && -f "$CANDIDATE_DIR/package.json" && -d "$CANDIDATE_DIR/electron" ]]; then
  INSTALL_DIR="$CANDIDATE_DIR"
else
  INSTALL_DIR="$DEFAULT_INSTALL_DIR"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    echo "-> Обновляю репозиторий в $INSTALL_DIR..."
    git -C "$INSTALL_DIR" pull --ff-only
  else
    if ! command -v git >/dev/null 2>&1; then
      echo "Ошибка: git не найден. Установите Xcode Command Line Tools: xcode-select --install"
      exit 1
    fi
    echo "-> Клонирую репозиторий в $INSTALL_DIR..."
    git clone "$REPO_URL" "$INSTALL_DIR"
  fi
fi

cd "$INSTALL_DIR"

# Check Node.js >= 22
if ! command -v node >/dev/null 2>&1; then
  echo "Ошибка: Node.js не найден. Установите: brew install node"
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "Ошибка: нужен Node.js 22+ (сейчас $(node -v)). Обновите: brew install node"
  exit 1
fi

# Check pnpm
if ! command -v pnpm >/dev/null 2>&1; then
  if command -v corepack >/dev/null 2>&1; then
    echo "-> Активирую pnpm через corepack..."
    corepack enable pnpm || true
  fi
fi
if ! command -v pnpm >/dev/null 2>&1; then
  echo "Ошибка: pnpm не найден. Установите: brew install pnpm"
  exit 1
fi

if [[ "$BUNDLE_ONLY" -eq 0 ]]; then
  echo "-> Устанавливаю зависимости..."
  pnpm install

  echo "-> Собираю Cutdeck..."
  pnpm build

  echo "-> Проверяю Chromium для рендера схем и иллюстраций..."
  pnpm exec playwright install chromium >/dev/null 2>&1 || pnpm exec playwright install chromium
fi

# Bootstrap default workspace for new users if parent content-plan does not exist
PARENT_PLAN="$(cd "$INSTALL_DIR/.." && pwd)/content-plan/plan.js"
if [[ ! -f "$PARENT_PLAN" ]]; then
  WS_DIR="$HOME/CutdeckWorkspace"
  mkdir -p "$WS_DIR/content-plan" "$WS_DIR/reels" "$WS_DIR/assets/articles"
  if [[ ! -f "$WS_DIR/GEMINI.md" && -f "$INSTALL_DIR/templates/GEMINI.md" ]]; then
    cp "$INSTALL_DIR/templates/GEMINI.md" "$WS_DIR/GEMINI.md"
  fi
fi

# Read version from package.json
APP_VERSION="$(node -p "require('./package.json').version")"

# Build macOS .app bundle in /Applications/Cutdeck.app
echo "-> Устанавливаю $APP_BUNDLE (v$APP_VERSION)..."
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

# Install macOS .icns icon (use prebuilt .icns if present, else generate from PNG)
ICON_ICNS="$INSTALL_DIR/electron/assets/Cutdeck.icns"
ICON_PNG="$INSTALL_DIR/electron/assets/icon.png"
if [[ -f "$ICON_ICNS" ]]; then
  cp "$ICON_ICNS" "$APP_BUNDLE/Contents/Resources/Cutdeck.icns"
elif [[ -f "$ICON_PNG" ]] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  TMP_ICONSET="$(mktemp -d)/Cutdeck.iconset"
  mkdir -p "$TMP_ICONSET"
  for sz in 16 32 64 128 256 512; do
    sips -z "$sz" "$sz" "$ICON_PNG" --out "$TMP_ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1 || true
    sz2=$((sz * 2))
    sips -z "$sz2" "$sz2" "$ICON_PNG" --out "$TMP_ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1 || true
  done
  iconutil -c icns "$TMP_ICONSET" -o "$APP_BUNDLE/Contents/Resources/Cutdeck.icns" >/dev/null 2>&1 || true
  rm -rf "$(dirname "$TMP_ICONSET")"
fi

cat > "$APP_BUNDLE/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Cutdeck</string>
  <key>CFBundleDisplayName</key>
  <string>Cutdeck</string>
  <key>CFBundleIdentifier</key>
  <string>com.cutdeck.studio</string>
  <key>CFBundleVersion</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleExecutable</key>
  <string>Cutdeck</string>
  <key>CFBundleIconFile</key>
  <string>Cutdeck</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>Cutdeck использует микрофон для голосовой диктовки идей и черновиков.</string>
</dict>
</plist>
EOF

cat > "$APP_BUNDLE/Contents/MacOS/Cutdeck" <<EOF
#!/bin/zsh
set -e
export PATH="/opt/homebrew/bin:/usr/local/bin:\$HOME/.local/bin:\$HOME/.local/share/pnpm:/usr/bin:/bin:/usr/sbin:/sbin"
STUDIO_DIR="${INSTALL_DIR}"
ELECTRON_BIN=\$(ls -d "\$STUDIO_DIR"/node_modules/.pnpm/electron@*/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron 2>/dev/null | head -n 1)
if [ -z "\$ELECTRON_BIN" ] || [ ! -x "\$ELECTRON_BIN" ]; then
  osascript -e 'display alert "Cutdeck" message "Electron не найден. Запустите scripts/install.sh в папке проекта." as critical'
  exit 1
fi
export STUDIO_PROD=1
cd "\$STUDIO_DIR/electron"
exec "\$ELECTRON_BIN" "\$STUDIO_DIR/electron"
EOF
chmod +x "$APP_BUNDLE/Contents/MacOS/Cutdeck"

echo ""
echo "Готово: Cutdeck v$APP_VERSION установлен в $APP_BUNDLE"
if ! command -v agy >/dev/null 2>&1; then
  echo "Для ИИ-функций установите Antigravity CLI:"
  echo "  curl -fsSL https://antigravity.google/cli/install.sh | bash"
fi
echo "Запуск: open /Applications/Cutdeck.app"
