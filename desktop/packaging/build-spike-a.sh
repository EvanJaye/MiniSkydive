#!/bin/bash
# Spike A: assemble a minimal Electron preview app with a nested, signed
# MiniSkydiveHelper. Produces A1 and A2 (same bundle id + signing identity,
# different CFBundleVersion) for the Finder/TCC human gate.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$(cd "$SCRIPT_DIR/.." && pwd)"
ROOT="$(cd "$DESKTOP/.." && pwd)"
OUT_DIR="$DESKTOP/dist-spike"
CONFIG="release"

VARIANT="both"
while [ $# -gt 0 ]; do
  case "$1" in
    --variant)
      VARIANT="${2:-}"
      shift 2
      ;;
    --variant=*)
      VARIANT="${1#*=}"
      shift
      ;;
    -h|--help)
      echo "usage: $0 [--variant a1|a2|both]"
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

case "$VARIANT" in
  a1|a2|both) ;;
  *)
    echo "invalid --variant: $VARIANT (expected a1, a2, or both)" >&2
    exit 2
    ;;
esac

echo "==> Building MiniSkydiveHelper ($CONFIG)"
swift build --package-path "$ROOT/app" -c "$CONFIG" --product MiniSkydiveHelper
HELPER_BIN="$(swift build --package-path "$ROOT/app" -c "$CONFIG" --show-bin-path)/MiniSkydiveHelper"
if [ ! -x "$HELPER_BIN" ]; then
  echo "MiniSkydiveHelper binary not found: $HELPER_BIN" >&2
  exit 1
fi

echo "==> Building desktop renderer/main/preload"
pnpm --dir "$DESKTOP" build

ELECTRON_BIN="$(cd "$DESKTOP" && node -e "process.stdout.write(require('electron'))")"
ELECTRON_APP="$(cd "$(dirname "$ELECTRON_BIN")/../.." && pwd)"
if [ ! -d "$ELECTRON_APP" ]; then
  echo "Electron.app not found next to: $ELECTRON_BIN" >&2
  echo "hint: run 'node node_modules/electron/install.js' inside desktop/" >&2
  exit 1
fi

SIGN_ID="${SKYDIVE_SIGN_ID:-}"
if [ -z "$SIGN_ID" ]; then
  if security find-identity -v -p codesigning 2>/dev/null | grep -q '"Skydive-Agent Dev"'; then
    SIGN_ID="Skydive-Agent Dev"
  fi
fi
if [ -z "$SIGN_ID" ]; then
  # Prefer a stable Apple Development identity: ad-hoc signatures key TCC on
  # cdhash, so permission grants do not survive an A1 -> A2 upgrade.
  SIGN_ID="$(security find-identity -v -p codesigning 2>/dev/null \
    | sed -n 's/^[[:space:]]*[0-9]*) [0-9A-F]* "\(Apple Development:.*\)"$/\1/p' \
    | head -n 1)"
fi
if [ -z "$SIGN_ID" ]; then
  SIGN_ID="-"
  echo "WARNING: using ad-hoc signing. For the Human Gate A upgrade check,"
  echo "         rebuild with SKYDIVE_SIGN_ID set to a stable signing identity"
  echo "         (TCC may key ad-hoc builds on cdhash and re-prompt after an upgrade)."
fi

ENTITLEMENTS="$(mktemp "${TMPDIR:-/tmp}/miniskydive-spike-entitlements.XXXXXX")"
trap 'rm -f "$ENTITLEMENTS"' EXIT
cat > "$ENTITLEMENTS" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.allow-dyld-environment-variables</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
  <!-- Hardened runtime TCC policy for kTCCServiceMicrophone requires this. -->
  <key>com.apple.security.device.audio-input</key>
  <true/>
</dict>
</plist>
PLIST

sign_target() {
  local target="$1"
  if [ "$SIGN_ID" = "-" ]; then
    codesign --force --options runtime --entitlements "$ENTITLEMENTS" --sign - "$target" >/dev/null
  else
    # No --timestamp for local dev signing: the timestamp service is flaky
    # and a certificate-based signature is already stable across A1/A2.
    codesign --force --options runtime --entitlements "$ENTITLEMENTS" \
      --sign "$SIGN_ID" "$target"
  fi
}

set_plist() {
  local plist="$1"
  local key="$2"
  local value="$3"
  if ! /usr/libexec/PlistBuddy -c "Set :$key $value" "$plist" 2>/dev/null; then
    /usr/libexec/PlistBuddy -c "Add :$key string $value" "$plist"
  fi
}

build_variant() {
  local label="$1"
  local version="$2"
  local build_number="$3"
  local app="$OUT_DIR/MiniSkydiveSpike${label}.app"
  local plist="$app/Contents/Info.plist"

  echo "==> Assembling $app"
  rm -rf "$app"
  mkdir -p "$OUT_DIR"
  ditto "$ELECTRON_APP" "$app"

  mv "$app/Contents/MacOS/Electron" "$app/Contents/MacOS/MiniSkydiveSpike"

  set_plist "$plist" CFBundleExecutable MiniSkydiveSpike
  set_plist "$plist" CFBundleIdentifier ai.miniskydive.desktop.spike
  set_plist "$plist" CFBundleName "MiniSkydive Spike A"
  set_plist "$plist" CFBundleDisplayName "MiniSkydive Spike A"
  set_plist "$plist" CFBundleShortVersionString "$version"
  set_plist "$plist" CFBundleVersion "$build_number"
  set_plist "$plist" LSMinimumSystemVersion 14.0
  set_plist "$plist" NSMicrophoneUsageDescription "MiniSkydive Spike A reads a short microphone sample to verify the permission."
  set_plist "$plist" NSAppleEventsUsageDescription "MiniSkydive Spike A uses Apple Events only for its local spike checks."
  /usr/libexec/PlistBuddy -c "Delete :ElectronAsarIntegrity" "$plist" 2>/dev/null || true
  set_plist "$plist" NSScreenCaptureUsageDescription "MiniSkydive Spike A captures the screen only for the synthetic marker probe."

  # Give the Electron helper apps the preview bundle-id family too.
  local helper_plist
  for helper_plist in "$app"/Contents/Frameworks/*.app/Contents/Info.plist; do
    /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier ai.miniskydive.desktop.spike.helper" "$helper_plist"
  done

  # Runtime app payload lives outside app.asar (unpacked for this spike).
  rm -rf "$app/Contents/Resources/default_app.asar"
  rm -rf "$app/Contents/Resources/app"
  mkdir -p "$app/Contents/Resources/app"
  cat > "$app/Contents/Resources/app/package.json" <<EOF
{
  "name": "miniskydive-spike-a",
  "version": "$version",
  "private": true,
  "main": "./out/main/index.js"
}
EOF
  ditto "$DESKTOP/out" "$app/Contents/Resources/app/out"

  # Nested helper executable.
  mkdir -p "$app/Contents/Helpers"
  cp "$HELPER_BIN" "$app/Contents/Helpers/MiniSkydiveHelper"
  chmod 755 "$app/Contents/Helpers/MiniSkydiveHelper"

  xattr -cr "$app"

  # Sign inside-out: Mach-O files -> nested bundles -> Helper -> main app.
  local file
  while IFS= read -r -d '' file; do
    if file "$file" | grep -q "Mach-O"; then
      sign_target "$file"
    fi
  done < <(find "$app/Contents/Frameworks" -type f -print0)

  local bundle
  while IFS= read -r -d '' bundle; do
    sign_target "$bundle"
  done < <(find "$app/Contents/Frameworks" -maxdepth 1 \( -name '*.app' -o -name '*.framework' \) -print0)

  sign_target "$app/Contents/Helpers/MiniSkydiveHelper"
  sign_target "$app"

  codesign --verify --deep --strict "$app"
  echo "    built $app (version $version, build $build_number, identity: $SIGN_ID)"
}

case "$VARIANT" in
  a1) build_variant A1 0.0.1 1 ;;
  a2) build_variant A2 0.0.2 2 ;;
  both)
    build_variant A1 0.0.1 1
    build_variant A2 0.0.2 2
    ;;
esac

echo "==> Spike A preview apps:"
ls -d "$OUT_DIR"/*.app
