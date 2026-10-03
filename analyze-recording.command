#!/bin/bash
# Voice Garden — analyze a recording from Terminal (the app's "New take" button
# does the same thing). Saves into the desktop app's data folder.
#   ./analyze-recording.command "/path/to/take.m4a" "what I was practicing"
# Or double-click and answer the prompts.
cd "$(dirname "$0")"
for b in /opt/homebrew/bin/brew /usr/local/bin/brew "$HOME/.homebrew/bin/brew"; do
  [ -x "$b" ] && eval "$("$b" shellenv)" && break
done
export VOICE_GARDEN_DATA="$HOME/Library/Application Support/Voice Garden/data"
f="$1"; label="$2"
[ -z "$f" ] && read -r -p "Drag your recording here and press Enter: " f
f="${f//\\ / }"; f="${f%\"}"; f="${f#\"}"; f="${f%\'}"; f="${f#\'}"; f="${f% }"
[ -z "$label" ] && read -r -p "What were you practicing? " label
uv run analyze.py "$f" --label "${label:-practice}"
echo "Done — reload Voice Garden to see it. (Press any key to close.)"; read -r -n1
