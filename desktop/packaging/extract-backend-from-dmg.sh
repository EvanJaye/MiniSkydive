#!/bin/bash
# T9 helper: reuse the relocatable Python/model resources from the legacy
# all-in-one DMG (app/scripts/package_dmg.sh) as SKYDIVE_BACKEND_DIR for
# package-mac.sh. Read-only: never modifies the legacy DMG.
#   ./packaging/extract-backend-from-dmg.sh <legacy.dmg> [out-dir]
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$(cd "$SCRIPT_DIR/.." && pwd)"
DMG="${1:-}"
OUT="${2:-$DESKTOP/packaging/backend-cache}"
if [ -z "$DMG" ] || [ ! -f "$DMG" ]; then
  echo "usage: $0 <MiniSkydive-macOS-*.dmg> [out-dir]" >&2
  exit 2
fi
MOUNT="$(mktemp -d "${TMPDIR:-/tmp}/miniskydive-backend-extract.XXXXXX")"
cleanup() { hdiutil detach "$MOUNT" >/dev/null 2>&1 || true; rmdir "$MOUNT" 2>/dev/null || true; }
trap cleanup EXIT
hdiutil attach -nobrowse -readonly "$DMG" -mountpoint "$MOUNT" >/dev/null
SRC=""
for app in "$MOUNT"/*.app; do
  [ -d "$app/Contents/Resources/backend" ] && { SRC="$app/Contents/Resources/backend"; break; }
done
if [ -z "$SRC" ]; then
  echo "no Contents/Resources/backend in $DMG" >&2
  exit 1
fi
rm -rf "$OUT"
mkdir -p "$OUT"
ditto "$SRC" "$OUT"
echo "extracted backend -> $OUT ($(du -sh "$OUT" | cut -f1))"
echo "now run: SKYDIVE_BACKEND_DIR=\"$OUT\" ./packaging/package-mac.sh"
