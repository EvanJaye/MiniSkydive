#!/bin/bash
# Launch the Spike B/C workbench with a companion host.
# Uses `open` (LaunchServices) so the app itself stays the TCC responsible
# process; do not run the executable directly from a terminal for TCC tests.
set -euo pipefail

MODE="${1:-electron}"
DESKTOP="$(cd "$(dirname "$0")/.." && pwd)"
APP="$DESKTOP/dist-spike/MiniSkydiveSpikeA1.app"

case "$MODE" in
  swift|electron|none) ;;
  *)
    echo "usage: $0 swift|electron|none" >&2
    exit 2
    ;;
esac

if [ ! -d "$APP" ]; then
  echo "missing $APP — run ./desktop/packaging/build-spike-a.sh first" >&2
  exit 1
fi

# The DSH shell exports ELECTRON_RUN_AS_NODE=1; `open` forwards the caller's
# environment, which would make the Electron app exit as a Node script.
env -u ELECTRON_RUN_AS_NODE open -n "$APP" --args "--companion=$MODE"
echo "launched $APP --companion=$MODE"
