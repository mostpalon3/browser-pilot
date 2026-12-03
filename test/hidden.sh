#!/usr/bin/env bash
# Headed regression test for pages that are NOT on screen: background tab, minimised window.
# Opens a throwaway browser window (its own profile, own pilot instance) and minimises it; your own browser is not touched.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17582}" BROWSER_PILOT_NO_CONTEXT=1 BROWSER_PILOT_DEBUG=1
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; [ -n "${KEEP:-}" ] && echo "kept $TMP" || rm -rf "$TMP"; }
trap cleanup EXIT
(cd "$ROOT/test/fixture" && exec python3 -m http.server 8942 --bind 127.0.0.1 >/dev/null 2>&1) & SITE_PID=$!
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --user-data-dir="$TMP/profile" --no-first-run --no-default-browser-check --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1280,860 --window-position=80,80 "http://127.0.0.1:8942/hidden.html" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | grep -E "^(mirror|note|error|kit)" | head -6 | cut -c1-220; fail=1; fi; }
probe() { "$PILOT" eval "document.getElementById('log').textContent+' frames='+document.getElementById('raf').textContent+' revealed='+document.querySelectorAll('.revealed').length+' lazy='+[...document.images].filter(i=>i.complete&&i.naturalWidth>0).length+' late='+(document.getElementById('late').textContent?'yes':'no')" --tab "Hidden Tab" 2>&1; }
WIN=$("$PILOT" _chrome windows.getAll '[{}]' | sed -E 's/.*"id":([0-9]+).*/\1/')

# 1. background tab
"$PILOT" _chrome tabs.create "[{\"windowId\":$WIN,\"url\":\"http://127.0.0.1:8942/index.html\",\"active\":true}]" >/dev/null; sleep 1
out=$("$PILOT" clone --tab "Hidden Tab" --reload --source-stack --out "$TMP/bg" 2>&1)
check "background tab: mirror matches"                 "$out" 'mirror +(100\.00|99\.[5-9][0-9]?)%'
check "background tab: no 'not visible' warning"       "$(echo "$out" | grep -c 'refused to treat' || true)" '^0$'
p=$(probe)
check "background tab: page ran as visible, then hidden again" "$p" 'visible .*hidden'
check "background tab: scroll reveals + lazy content"  "$p" 'revealed=3 lazy=2 late=yes'
check "background tab: mirror has the revealed state"  "$(grep -o 'class="reveal revealed"' "$TMP/bg/mirror/index.html" | wc -l | tr -d ' ')" '^3$'

# 2. minimised window (the probe tab is still a background tab inside it)
"$PILOT" _chrome windows.update "[$WIN,{\"state\":\"minimized\"}]" >/dev/null; sleep 2
out=$("$PILOT" clone --tab "Hidden Tab" --reload --source-stack --out "$TMP/min" 2>&1)
check "minimised window: mirror matches"               "$out" 'mirror +(100\.00|99\.[5-9][0-9]?)%'
check "minimised window: scroll reveals + lazy content" "$(probe)" 'revealed=3 lazy=2 late=yes'
"$PILOT" type "#email" "hidden@test.dev" --tab "Pilot Test" >/dev/null 2>&1; "$PILOT" click "text=Get started" --tab "Pilot Test" >/dev/null 2>&1
check "minimised window: typing and clicking work"     "$("$PILOT" eval "document.getElementById('out').textContent" --tab "Pilot Test" 2>&1)" 'Thanks hidden@test.dev'
check "minimised window: stays minimised"              "$("$PILOT" _chrome windows.get "[$WIN]")" '"state":"minimized"'
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
