#!/usr/bin/env bash
# `pilot verify` on a rebuild of part of a page, written with fewer wrapper elements than the original: the report has
# to say the rebuild is partial and how to compare just that part, pass it when the band is compared, not count a
# button whose words sit directly in it as different from one that wraps them in a span, and still catch a real
# difference in that button. Also `pilot query`, which answers from the kit on disk.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/verify.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8969; B="http://127.0.0.1:$SP/verify"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17599}" BROWSER_PILOT_NO_CONTEXT=1
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
(cd "$ROOT/test/fixture" && exec python3 -m http.server $SP --bind 127.0.0.1 >/dev/null 2>&1) & SITE_PID=$!
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$B/original.html" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq -- "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -16; fail=1; fi; }
refute() { if echo "$2" | grep -Eq -- "$3"; then echo "FAIL  $1"; echo "$2" | head -16; fail=1; else echo "ok    $1"; fi; }
KIT="$TMP/kit"
out=$("$PILOT" clone --source-stack --out "$KIT" 2>&1)
check "the original is captured"                                  "$out" 'mirror +(100\.00|99\.[5-9][0-9]?)%'
check "where each text's words are drawn is recorded"             "$(cat "$KIT/design/layout.json")" '"tb": ?\['

# a rebuild of the top of the page only
out=$("$PILOT" verify "$KIT" "$B/partial.html" --no-states 2>&1)
check "a much shorter rebuild is called partial"                  "$out" 'note +the rebuild.s content ends at y=276 and the original is 2760px tall'
check "… with the command that compares just that part"           "$out" '--clip 0,276'
out=$("$PILOT" verify "$KIT" "$B/partial.html" --clip 0,360 2>&1)
check "the band is what gets compared"                            "$out" 'clip +y 0–360 of the page on both sides'
check "every text of the band is found"                           "$out" 'layout +6/6 text elements match · 0 missing · 0 extra'
refute "a button without the inner span is not a difference"      "$out" 'DIFFERENT'
check "the partial rebuild passes on its band"                    "$out" 'result +PASS'
out=$("$PILOT" verify "$KIT" "$B/partial-wrong.html" --clip 0,360 2>&1)
check "a wrong colour on that button is still reported"           "$out" '"Book a visit".*background #c73848 → #3848c7'
refute "… and the rebuild does not pass"                          "$out" 'result +PASS'
out=$("$PILOT" verify "$KIT" "$B/partial.html" --clip 360,200 2>&1 || true)
check "a band that is upside down is refused with an example"     "$out" '--clip takes the top and bottom of the band'

# pull, not push: styles of the elements asked for, from the kit on disk
out=$("$PILOT" query "$KIT" "Book a visit" 2>&1)
check "query finds an element by its text"                        "$out" 'query +Book a visit +→ +1 element'
check "… with the text style it ends up with"                     "$out" 'text +Arial 14px/20px · weight 600'
check "… and the box its parent draws"                            "$out" 'box +drawn by its a parent: .*background-color:rgb\(56, 72, 199\)'
check "… and where it sits"                                       "$out" 'at \[[0-9]+,[0-9]+ [0-9]+×[0-9]+\]'
out=$("$PILOT" query "$KIT" h1 "a[href=#in]" 2>&1)
check "query takes a tag"                                         "$out" 'h1 "Care that fits your week"'
check "… and an attribute selector"                               "$out" 'a "Sign in" +href=#in'
out=$("$PILOT" query "$KIT" header --tree 2>&1)
check "--tree prints what is inside an element"                   "$out" 'span "Sign in"'
out=$("$PILOT" query "$KIT" --summary 2>&1)
check "--summary lists the sections"                              "$out" 'sections +[0-9]+'
out=$("$PILOT" query "$KIT" "no such words anywhere" 2>&1)
check "a text that is not there says so"                          "$out" 'nothing on the captured page holds that text'
check "an answer is small"                                        "$( [ "$("$PILOT" query "$KIT" "Sign in" | wc -c)" -lt 1500 ] && echo small )" 'small'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
