#!/bin/bash
# Builds the Voice Garden Android app (.apk) on this Mac. Double-click it.
#
# Needs the Android SDK (Android Studio's, or the command-line tools) and a
# Java 17+ JDK (Android Studio ships one). With Node 24 or newer it also
# rebuilds the phone web app first; otherwise it uses the copy already in
# dashboard-react/android (put there by `npm run android`).
#
# The .apk lands in dist-android/. A log is kept in dist-android/build.log.
cd "$(dirname "$0")" || exit 1
ROOT=$PWD
mkdir -p dist-android
LOG="$ROOT/dist-android/build.log"
exec > >(tee "$LOG") 2>&1
echo "Voice Garden Android build — $(date)"

# make the usual install places visible when started from Finder
for d in "$HOME/.homebrew/bin" /opt/homebrew/bin /usr/local/bin; do [ -d "$d" ] && PATH="$d:$PATH"; done
export PATH

fail() { echo; echo "✗ $*"; echo; read -n 1 -s -r -p "Press any key to close."; exit 1; }

# ── Java ─────────────────────────────────────────────────────────────────
if [ -z "$JAVA_HOME" ] || [ ! -x "$JAVA_HOME/bin/java" ]; then
  JAVA_HOME=""
  for c in "/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
           "$HOME/Applications/Android Studio.app/Contents/jbr/Contents/Home"; do
    [ -x "$c/bin/java" ] && JAVA_HOME="$c" && break
  done
  [ -z "$JAVA_HOME" ] && JAVA_HOME=$(/usr/libexec/java_home -v 21 2>/dev/null || /usr/libexec/java_home -v 17+ 2>/dev/null)
fi
[ -x "$JAVA_HOME/bin/java" ] || fail "No Java 17+ found. Install Android Studio, or: brew install openjdk@21"
export JAVA_HOME
echo "Java:  $JAVA_HOME"; "$JAVA_HOME/bin/java" -version 2>&1 | head -1

# ── Android SDK ──────────────────────────────────────────────────────────
SDK="${ANDROID_HOME:-$ANDROID_SDK_ROOT}"
if [ -z "$SDK" ] || [ ! -d "$SDK" ]; then
  SDK=""
  for c in "$HOME/Library/Android/sdk" "$HOME/.homebrew/share/android-commandlinetools" \
           /opt/homebrew/share/android-commandlinetools /usr/local/share/android-commandlinetools \
           "$HOME/Android/Sdk"; do
    [ -d "$c" ] && SDK="$c" && break
  done
fi
[ -n "$SDK" ] || fail "No Android SDK found. Set ANDROID_HOME or install Android Studio."
export ANDROID_HOME="$SDK"
echo "SDK:   $SDK"
ls "$SDK/platforms" 2>/dev/null | sed 's/^/       has /'
printf 'sdk.dir=%s\n' "$SDK" > dashboard-react/android/local.properties

# ── phone web app (needs Node 24+ for the Capacitor tools) ───────────────
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -ge 24 ]; then
  echo "Node:  $(node -v) — rebuilding the phone web app"
  (cd dashboard-react && npm ci --no-audit --no-fund && npm run android) || fail "The web build failed (see above)."
else
  echo "Node:  ${NODE_MAJOR:-none} (<24) — using the phone web app already in the Android project"
  [ -f dashboard-react/android/app/src/main/assets/public/index.html ] || \
    fail "The Android project has no web app copied in yet. Install Node 24+ (brew install node) and run this again."
  [ -d dashboard-react/node_modules/@capacitor/android ] || \
    fail "dashboard-react/node_modules is missing. Run: cd dashboard-react && npm ci"
fi

# ── APK ──────────────────────────────────────────────────────────────────
echo; echo "Building the APK (the first run downloads Gradle and Android libraries, a few minutes)…"
(cd dashboard-react/android && ./gradlew --no-daemon assembleDebug) || fail "Gradle failed (see above). The log is in dist-android/build.log."

VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' desktop/package.json | head -1)
OUT="dist-android/VoiceGarden-$VERSION.apk"
cp dashboard-react/android/app/build/outputs/apk/debug/app-debug.apk "$OUT" || fail "No APK was produced."
echo; echo "✓ Built $OUT ($(du -h "$OUT" | cut -f1))"
echo "  Copy it to your phone (or AirDrop/Drive it) and open it to install."
open -R "$OUT"
read -n 1 -s -r -p "Press any key to close."
