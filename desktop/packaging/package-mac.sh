#!/bin/bash
# T9: assemble a self-contained macOS preview app + DMG (signed inside-out).
# Layout: MiniSkydive Preview.app/Contents/{MacOS,Helpers,Resources/{app/out,backend}}.
# Resources/backend and the Helper live OUTSIDE app.asar.
# Usage: ./packaging/package-mac.sh [--version 0.1.0] [--build 1] [--no-dmg]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$(cd "$SCRIPT_DIR/.." && pwd)"
ROOT="$(cd "$DESKTOP/.." && pwd)"
OUT_DIR="${SKYDIVE_PREVIEW_OUT:-$DESKTOP/dist-mac}"
VERSION="0.1.0"
BUILD_NUMBER="1"
MAKE_DMG=1
while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="${2:-}"; shift 2 ;;
    --build) BUILD_NUMBER="${2:-}"; shift 2 ;;
    --no-dmg) MAKE_DMG=0; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

APP="$OUT_DIR/MiniSkydive Preview.app"
PLIST="$APP/Contents/Info.plist"
ENTITLEMENTS="$(mktemp "${TMPDIR:-/tmp}/miniskydive-preview-entitlements.XXXXXX")"
trap 'rm -f "$ENTITLEMENTS"' EXIT
cat > "$ENTITLEMENTS" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key><true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
  <key>com.apple.security.cs.allow-dyld-environment-variables</key><true/>
  <key>com.apple.security.cs.disable-library-validation</key><true/>
  <key>com.apple.security.device.audio-input</key><true/>
</dict>
</plist>
PLIST

echo "==> Building MiniSkydiveHelper (release)"
swift build --package-path "$ROOT/app" -c release --product MiniSkydiveHelper
HELPER_BIN="$(swift build --package-path "$ROOT/app" -c release --show-bin-path)/MiniSkydiveHelper"
[ -x "$HELPER_BIN" ] || { echo "helper missing: $HELPER_BIN" >&2; exit 1; }

echo "==> Building desktop bundles"
pnpm --dir "$DESKTOP" build

ELECTRON_BIN="$(cd "$DESKTOP" && node -e "process.stdout.write(require('electron'))")"
ELECTRON_APP="$(cd "$(dirname "$ELECTRON_BIN")/../.." && pwd)"
[ -d "$ELECTRON_APP" ] || { echo "Electron.app not found" >&2; exit 1; }

SIGN_ID="${SKYDIVE_SIGN_ID:-}"
if [ -z "$SIGN_ID" ] && security find-identity -v -p codesigning 2>/dev/null | grep -q '"Skydive-Agent Dev"'; then
  SIGN_ID="Skydive-Agent Dev"
fi
if [ -z "$SIGN_ID" ]; then
  SIGN_ID="$(security find-identity -v -p codesigning 2>/dev/null \
    | sed -n 's/^[[:space:]]*[0-9]*) [0-9A-F]* "\(Apple Development:.*\)"$/\1/p' | head -n 1)"
fi
if [ -z "$SIGN_ID" ]; then
  SIGN_ID="-"
  echo "WARNING: ad-hoc signing (upgrade TCC may be keyed on cdhash)"
fi

sign_target() {
  local target="$1"
  if [ "$SIGN_ID" = "-" ]; then
    codesign --force --options runtime --entitlements "$ENTITLEMENTS" --sign - "$target" >/dev/null
  else
    codesign --force --options runtime --entitlements "$ENTITLEMENTS" --sign "$SIGN_ID" "$target"
  fi
}

plist_set() {
  if ! /usr/libexec/PlistBuddy -c "Set :$1 $2" "$PLIST" 2>/dev/null; then
    /usr/libexec/PlistBuddy -c "Add :$1 $3 $2" "$PLIST"
  fi
}

echo "==> Assembling $APP"
rm -rf "$APP"
mkdir -p "$OUT_DIR"
ditto "$ELECTRON_APP" "$APP"
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/MiniSkydivePreview"

plist_set CFBundleExecutable MiniSkydivePreview string
plist_set CFBundleIdentifier ai.miniskydive.desktop.preview string
plist_set CFBundleName "MiniSkydive Preview" string
plist_set CFBundleDisplayName "MiniSkydive Preview" string
plist_set CFBundleShortVersionString "$VERSION" string
plist_set CFBundleVersion "$BUILD_NUMBER" string
plist_set LSMinimumSystemVersion 14.0 string
plist_set LSUIElement true bool
plist_set NSMicrophoneUsageDescription "MiniSkydive Preview needs the microphone for voice control." string
plist_set NSAppleEventsUsageDescription "MiniSkydive Preview uses Apple Events to coordinate local apps." string
plist_set NSScreenCaptureUsageDescription "MiniSkydive Preview captures the screen for visual assistance." string
/usr/libexec/PlistBuddy -c "Delete :ElectronAsarIntegrity" "$PLIST" 2>/dev/null || true

for helper_plist in "$APP"/Contents/Frameworks/*.app/Contents/Info.plist; do
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier ai.miniskydive.desktop.preview.helper" "$helper_plist"
done

# App payload outside app.asar.
rm -rf "$APP/Contents/Resources/default_app.asar" "$APP/Contents/Resources/app"
mkdir -p "$APP/Contents/Resources/app"
cat > "$APP/Contents/Resources/app/package.json" <<JSON
{"name":"miniskydive-desktop","version":"$VERSION","private":true,"main":"./out/main/index.js"}
JSON
ditto "$DESKTOP/out" "$APP/Contents/Resources/app/out"

# Nested Helper.
mkdir -p "$APP/Contents/Helpers"
cp "$HELPER_BIN" "$APP/Contents/Helpers/MiniSkydiveHelper"
chmod 755 "$APP/Contents/Helpers/MiniSkydiveHelper"

# Backend resources (Python runtime/models): optional prebuilt directory.
if [ -n "${SKYDIVE_BACKEND_DIR:-}" ] && [ -d "${SKYDIVE_BACKEND_DIR}" ]; then
  echo "==> Bundling backend resources from $SKYDIVE_BACKEND_DIR"
  ditto "$SKYDIVE_BACKEND_DIR" "$APP/Contents/Resources/backend"
  # The cached interpreter and models may come from an older release.
  for package in "$APP"/Contents/Resources/backend/python/lib/python*/site-packages/skydive_agent; do
    [ -d "$package" ] || continue
    rsync -a --exclude='__pycache__' "$ROOT/src/skydive_agent/" "$package/"
  done
else
  echo "NOTE: SKYDIVE_BACKEND_DIR not set; bundle has no Resources/backend (manual backend still required)."
fi

xattr -cr "$APP"

echo "==> Signing inside-out"
while IFS= read -r -d '' file; do
  if file "$file" | grep -q "Mach-O"; then sign_target "$file"; fi
done < <(find "$APP/Contents/Frameworks" -type f -print0)
while IFS= read -r -d '' bundle; do sign_target "$bundle"; done < <(find "$APP/Contents/Frameworks" -maxdepth 1 \( -name '*.app' -o -name '*.framework' \) -print0)
sign_target "$APP/Contents/Helpers/MiniSkydiveHelper"
if [ -d "$APP/Contents/Resources/backend" ]; then
  while IFS= read -r -d '' file; do
    if file "$file" | grep -q "Mach-O"; then sign_target "$file"; fi
  done < <(find "$APP/Contents/Resources/backend" -type f \( -perm +111 -o -name '*.so' -o -name '*.dylib' \) -print0)
fi
sign_target "$APP"
codesign --verify --deep --strict "$APP"
echo "    codesign verify OK (identity: $SIGN_ID)"

echo "==> spctl assessment"
if ! spctl --assess --type execute --verbose=2 "$APP"; then
  echo "    spctl assessment failed (expected for ad-hoc/development signatures)"
  if [ "${SKYDIVE_STRICT_SPCTL:-0}" = "1" ]; then exit 1; fi
fi

if [ "$MAKE_DMG" = "1" ]; then
  STAGE="$(mktemp -d "${TMPDIR:-/tmp}/miniskydive-preview-dmg.XXXXXX")"
  trap 'rm -rf "$STAGE"; rm -f "$ENTITLEMENTS"' EXIT
  ditto "$APP" "$STAGE/MiniSkydive Preview.app"
  ln -s /Applications "$STAGE/Applications"
  DMG="$OUT_DIR/MiniSkydive-Preview-$VERSION.dmg"
  rm -f "$DMG"
  hdiutil create -volname "MiniSkydive Preview" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
  echo "==> DMG: $DMG"
  shasum -a 256 "$DMG" | tee "$DMG.sha256"
fi
echo "==> Preview app: $APP"
