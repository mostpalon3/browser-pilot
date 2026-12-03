#!/usr/bin/env bash
# End-to-end smoke test. Starts a throwaway headless browser profile with the extension loaded (your own browser
# and profile are not touched), serves the fixture site, clones it, and checks the clone against itself.
#   test/smoke.sh            uses Brave if installed, else Chromium/Chrome for Testing
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"
# Isolated instance: its own home, port, extension copy and daemon. A browser you have connected is never touched.
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17581}" BROWSER_PILOT_NO_CONTEXT=1
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
(cd "$ROOT/test/fixture" && exec python3 -m http.server 8941 --bind 127.0.0.1 >/dev/null 2>&1) & SITE_PID=$!
"$PILOT" status >/dev/null 2>&1 || true     # creates the isolated config and extension copy
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "http://127.0.0.1:8941/" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -8; fail=1; fi; }
out=$("$PILOT" snap 2>&1);                                              check "snapshot has refs"            "$out" 'e[0-9]+ button "Sign in"'
out=$("$PILOT" clone --reload --source-stack --out "$TMP/kit" 2>&1);    check "mirror is pixel-identical"    "$out" 'mirror +(100\.00|99\.[5-9][0-9]?)%'
                                                                        check "API was recorded"             "$out" 'api +1 calls'
out=$("$PILOT" verify "$TMP/kit" 2>&1);                                 check "verify passes on the mirror"  "$out" 'result +PASS'
                                                                        check "accessibility tree compared"  "$out" 'a11y +[0-9]+/[0-9]+ accessible nodes match · 0 missing'
out=$("$PILOT" clone --selector ".card" --source-stack --out "$TMP/card" 2>&1); check "component clone"       "$out" 'mirror +(100\.00|9[5-9]\.[0-9]+)%'
out=$("$PILOT" target "$ROOT" 2>&1);                                    check "target profiler runs"         "$out" '^target'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
