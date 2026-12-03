#!/usr/bin/env bash
# Behaviour: menus that are plain <div>s (click and hover) are found at capture, and a rebuild whose menus are dead
# does not pass. Also the driving commands: waiting for a late element, reporting what an action did, `expect`.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/states.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8961; B="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17589}"
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/states-server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$B/" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -16; fail=1; fi; }
refute() { if echo "$2" | grep -Eq "$3"; then echo "FAIL  $1"; echo "$2" | head -16; fail=1; else echo "ok    $1"; fi; }
mkdir -p "$TMP/work" && cd "$TMP/work"

# driving: wait for what is not there yet, and say what an action did
"$PILOT" goto "$B/" >/dev/null 2>&1
out=$("$PILOT" click "text=Late button" 2>&1);            check "click waits for an element that arrives late"   "$out" 'clicked .*Late button'
                                                          check "… and reports what it changed"                  "$out" '(appeared|new text).*Late button pressed'
out=$("$PILOT" expect "#done" --text "pressed" 2>&1);     check "expect passes when the thing is there"          "$out" '^ok: #done contains'
out=$("$PILOT" expect "#nope" --timeout 600 2>&1 || true); check "expect fails when it is not"                    "$out" 'error: expected #nope on screen'
out=$("$PILOT" expect "#nope" --gone 2>&1);               check "expect --gone"                                  "$out" '^ok: #nope is not on screen'
out=$("$PILOT" click "#prov" 2>&1);                       check "clicking a div menu reports the panel"          "$out" 'appeared: .*Clinic software'
"$PILOT" press Escape >/dev/null 2>&1
out=$("$PILOT" hover "#help" 2>&1);                       check "hovering reports the hover menu"                "$out" 'appeared: .*Data security'
out=$("$PILOT" click "h1" 2>&1);                          check "moving off the hover menu reports it gone"      "$out" 'gone: .*Data security'
out=$("$PILOT" click "h1" 2>&1);                          check "an action with no effect says so"               "$out" 'nothing visible changed'

# capture: both menus are found, though neither is a button or has ARIA
"$PILOT" goto "$B/" >/dev/null 2>&1
out=$("$PILOT" clone --source-stack --out "$TMP/kit" 2>&1); check "the page is captured"                         "$out" 'mirror +(100\.00|99\.[0-9]+)%'
out=$("$PILOT" explore "$TMP/kit" 2>&1)
check "the click menu is found"                           "$out" 'for-providers'
check "the hover menu is found"                           "$out" 'security-and-help'
md=$(cat "$TMP/kit/states/STATES.md")
check "the click menu is recorded as a click"             "$md" 'trigger: click clickable "For Providers"'
check "the hover menu is recorded as a hover"             "$md" 'trigger: hover over clickable "Security and help"'

# verify: the working page passes; the same page with dead menus does not
out=$("$PILOT" verify "$TMP/kit" "$B/" 2>&1)
check "a rebuild whose menus work: all states open"       "$out" 'states +3/3 behaviours'
check "… and it passes"                                   "$out" 'result +PASS'
out=$("$PILOT" verify "$TMP/kit" "$B/?dead=1" 2>&1)
check "a rebuild with dead menus: only the plain button works" "$out" 'states +1/3 behaviours'
check "… each dead control is named"                      "$out" 'click clickable "For Providers": clicking it changes nothing'
check "… with the hover one"                              "$out" 'hover clickable "Security and help": hovering it changes nothing'
check "… and it does not pass"                            "$out" 'result +ALMOST: the page matches at rest, but 2 hidden states do not open'
refute "… not even by pixels alone"                       "$out" 'result +PASS'
out=$("$PILOT" verify "$TMP/kit" "$B/?dead=1" --no-states 2>&1)
check "--no-states compares the page at rest only"        "$out" 'result +PASS'
out=$("$PILOT" verify "$TMP/kit" 2>&1)
check "the kit's own mirror is not asked to behave"       "$out" 'result +PASS'

"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
