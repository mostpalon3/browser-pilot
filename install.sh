#!/usr/bin/env bash
# Browser Pilot: pair this machine, link the skill into Claude Code, and show the one manual step.
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node 20+ is required (https://nodejs.org)"; exit 1; }
chmod +x scripts/pilot
exec node scripts/pilot setup
