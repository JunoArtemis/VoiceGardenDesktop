#!/bin/bash
# Voice Garden — build the macOS desktop app (Voice Garden.app + a .dmg).
# Double-click in Finder, or run ./build-mac-app.command in Terminal.
# Takes a few minutes the first time (downloads Python, Electron, etc.).
# The finished app is fully offline: no Python, ffmpeg or Node needed to run it.
set -euo pipefail
cd "$(dirname "$0")"

for b in /opt/homebrew/bin/brew /usr/local/bin/brew "$HOME/.homebrew/bin/brew"; do
  [ -x "$b" ] && eval "$("$b" shellenv)" && break
done
if ! command -v brew >/dev/null; then
  echo "Homebrew not found. Install it from https://brew.sh, then run this again."; read -r -n1; exit 1
fi
for pkg in uv node; do
  cmd=$pkg; [ "$pkg" = node ] && cmd=npm
  command -v "$cmd" >/dev/null || { echo "Installing $pkg…"; brew install "$pkg"; }
done

echo "🌱 1/4  Python dependencies"
uv sync

echo "🔬 2/4  Building the analysis engine (PyInstaller)"
uv run --with pyinstaller pyinstaller voice-garden-server.spec --noconfirm \
  --distpath build/pyinstaller --workpath build/pyinstaller-work

echo "🌸 3/4  Building the dashboard"
(cd dashboard-react && npm install --no-audit --no-fund && npm run build)

echo "📦 4/4  Packaging the app (Electron)"
(cd desktop && npm install --no-audit --no-fund && npx electron-builder --mac dir)

APP=$(ls -d desktop/dist/mac*/"Voice Garden.app" | head -1)
# Ad-hoc sign the whole bundle so Apple Silicon will run it (no developer account needed).
codesign --force --deep --sign - "$APP"
xattr -cr "$APP" || true

DMG="desktop/dist/Voice Garden.dmg"
rm -f "$DMG"
hdiutil create -volname "Voice Garden" -srcfolder "$APP" -ov -format UDZO "$DMG" >/dev/null

echo
echo "✅ Built: $APP"
echo "   Installer image: $DMG"
echo "   Your takes live in ~/Library/Application Support/Voice Garden/ — installing a new"
echo "   version never touches them, and the app backs them up when it first starts."
read -r -p "Copy Voice Garden into /Applications now? [y/N] " yn
if [[ "$yn" =~ ^[Yy] ]]; then
  if pgrep -f "Voice Garden.app/Contents/MacOS" >/dev/null; then
    echo "Quitting the running Voice Garden first…"
    osascript -e 'quit app "Voice Garden"' >/dev/null 2>&1 || true
    sleep 2
  fi
  rm -rf "/Applications/Voice Garden.app"   # the app only — your data is elsewhere
  ditto "$APP" "/Applications/Voice Garden.app"
  echo "Installed. Opening…"
  open "/Applications/Voice Garden.app"
else
  open -R "$APP"
fi
