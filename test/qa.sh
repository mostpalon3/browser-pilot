#!/usr/bin/env bash
# QA sweep test: `pilot qa` on a fixture page with known defects finds each one by name at the right width, leaves
# out what it must not touch (a "Log out" link is never fetched), finds nothing wrong on a clean page, and counts a
# fix as fixed on the next run. Runs in a throwaway headless browser profile with its own daemon.
#   test/qa.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8977
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17609}" BROWSER_PILOT_NO_CONTEXT=1
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "about:blank" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -40; fail=1; fi; }
B="http://127.0.0.1:$SP"
mkdir -p "$TMP/work" && cd "$TMP/work"

# ---- 1. a page with known defects, checked in a background tab from the moment it starts loading
out=$("$PILOT" qa "$B/qa/bad.html" --widths 1440,390 2>&1)
check "it reports errors, warnings and notes"               "$out" '^result +[1-9][0-9]* errors · [1-9][0-9]* warnings · [1-9][0-9]* notes'
check "an image that did not load"                          "$out" 'broken-image +img "Shop logo".*did not load: .*missing-logo\.png'
check "the page scrolls sideways at 390, not at 1440"       "$out" 'overflow-x +div "A banner.*div\.wide.*past the 390px viewport.*\[390\]'
check "text cut off by its box"                             "$out" 'clipped-text +.*div\.clip.*does not fit'
check "text drawn over other text"                          "$out" 'overlap +.*"Delivery date".*overlaps .*"Payment method"'
check "a value that never arrived (NaN)"                    "$out" 'leftover-text +.*#total.*\$NaN'
check "… and one that is undefined"                         "$out" 'leftover-text +.*#greet.*Hello undefined'
check "a button with no name"                               "$out" 'unnamed-control +button.*button\.icon.*has no name'
check "a field with only a placeholder"                     "$out" 'placeholder-only +.*Search orders'
check "an image without alt"                                "$out" 'img-alt +img'
check "text too light to read"                              "$out" 'contrast +.*Faint text.*needs 4\.5:1'
check "a tap target too small, only at phone width"         "$out" 'small-target +button "Close".*14×14.*\[390\]'
check "an id used twice"                                    "$out" 'duplicate-id +.*#dup ×2'
check "console errors and an uncaught exception"            "$out" 'console-error +qa fixture: the order total could not be computed'
check "… the exception too"                                 "$out" 'console-error +uncaught TypeError'
check "a request that failed"                               "$out" 'request-failed +GET .*/api/reports → 403'
check "a link to a missing page"                            "$out" 'broken-link +.*A page that is missing.*/qa/nope\.html → 404'
check "a Log out link is never fetched"                     "$out" 'links? of this site fetched, 1 skipped that could end the session'
check "… and so not reported"                               "logout=$(echo "$out" | grep -c '/logout' || true)" '^logout=0$'
check "the page load was watched"                           "$out" 'watched +console and network from the page load'
dir=$(echo "$out" | sed -n 's/^report *\(.*\)\/QA\.md.*/\1/p')
check "QA.md, qa.json and a marked screenshot per width"    "$([ -f "$dir/QA.md" ] && [ -f "$dir/qa.json" ] && echo report) $(ls "$dir/screens" 2>&1 | tr '\n' ' ')" '^report w1440-marked\.png w1440\.png w390-marked\.png w390\.png'
check "the report says what it does not cover"              "$(cat "$dir/QA.md")" 'pilot verify KIT URL'
check "the tab it checked in is closed again"            "$("$PILOT" tabs --mine 2>&1)" 'pilot has no tabs of its own open'

# ---- 2. a clean page has nothing to report
out=$("$PILOT" qa "$B/qa/good.html" --widths 1440,390 2>&1)
check "a clean page: no errors, no warnings"                "$out" '^result +0 errors · 0 warnings'

# ---- 3. a fix shows up as fixed on the next run of the same page
"$PILOT" open "$B/qa/bad.html" >/dev/null 2>&1
"$PILOT" eval "document.querySelector('.wide').style.width = '200px'; 1" >/dev/null 2>&1
out=$("$PILOT" qa --widths 1440,390 2>&1)
check "the next run compares with the last one"             "$out" 'since the last run: 1 fixed, 0 new'
check "… and names what was fixed"                          "$out" 'overflow-x +div "A banner'
check "a run without the page load says so"                 "$out" 'watched +console and network while checking only'
check "the tab is laid out at its own size again"           "$("$PILOT" eval 'innerWidth' 2>&1)" '^1440$'
"$PILOT" close --all >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
