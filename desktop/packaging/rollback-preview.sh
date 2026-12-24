#!/bin/bash
# T9 rollback rehearsal helper for MiniSkydive Preview.
#   rollback-preview.sh backup  [app] [backup-dir]
#   rollback-preview.sh restore [app] [backup-dir]
# Backs up / restores only the preview app; the old Skydive-Agent install and
# its support directory are never touched.
set -euo pipefail
ACTION="${1:-}"
APP="${2:-/Applications/MiniSkydive Preview.app}"
BACKUP="${3:-$HOME/Library/Application Support/MiniSkydive Preview/rollback-app}"
case "$ACTION" in
  backup)
    [ -d "$APP" ] || { echo "no app at $APP" >&2; exit 1; }
    mkdir -p "$(dirname "$BACKUP")"
    rm -rf "$BACKUP"
    ditto "$APP" "$BACKUP"
    echo "backed up $APP -> $BACKUP"
    ;;
  restore)
    [ -d "$BACKUP" ] || { echo "no backup at $BACKUP" >&2; exit 1; }
    osascript -e 'tell application "MiniSkydive Preview" to quit' >/dev/null 2>&1 || true
    sleep 1
    rm -rf "$APP"
    ditto "$BACKUP" "$APP"
    codesign --verify --deep --strict "$APP"
    echo "restored $BACKUP -> $APP (codesign verify OK)"
    ;;
  *)
    echo "usage: $0 backup|restore [app] [backup-dir]" >&2
    exit 2
    ;;
esac
