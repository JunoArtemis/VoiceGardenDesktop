#!/bin/bash
# Voice Garden — run without building the desktop app (opens in your browser).
# Double-click in Finder, or run ./start-voice-garden.command in Terminal.
# Uses the SAME data folder as the desktop app, so takes show up in both.
set -e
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

DATA="$HOME/Library/Application Support/Voice Garden/data"
echo "🌱 Python deps…"; uv sync
echo "🌸 Building the dashboard…"
(cd dashboard-react && { [ -d node_modules ] || npm install --no-audit --no-fund; } && npm run build >/dev/null)
(sleep 2; open "http://127.0.0.1:8765/") &
echo "Voice Garden is running at http://127.0.0.1:8765 — close this window (or Ctrl-C) to stop."
VER=$(python3 -c "import json;print(json.load(open('desktop/package.json'))['version'])" 2>/dev/null || echo browser)
uv run server.py --data "$DATA" --backups "$HOME/Library/Application Support/Voice Garden/backups" --app-version "$VER" --port 8765
