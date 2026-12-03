#!/usr/bin/env bash
# Behaviour beyond menus: carousels, panels under fields, form messages and tab highlight are captured by
# `pilot explore`, replayed by the scaffold and checked by `pilot verify`.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/behave.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8967; B="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17593}"
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/behave-server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$B/" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -16; fail=1; fi; }
refute() { if echo "$2" | grep -Eq "$3"; then echo "FAIL  $1"; echo "$2" | head -16; fail=1; else echo "ok    $1"; fi; }
mkdir -p "$TMP/work" && cd "$TMP/work"

"$PILOT" goto "$B/" >/dev/null 2>&1
"$PILOT" clone --out kit >/dev/null 2>&1
out=$("$PILOT" explore kit 2>&1)
check "a tab is found"                                      "$out" 'tab-fees'
check "a panel that opens on focus is found"                "$out" 'field-search-doctors'
check "the message for an empty field is recorded"          "$out" 'invalid-email-empty'
check "… and the one for a wrong value"                     "$out" 'invalid-mobile-format'
check "a carousel is measured by its shape"                 "$out" '6 items, 3 in view, step 200px'
check "an autoplaying, looping carousel is recognised"      "$out" '3 items, 1 in view, step 300px, loops, autoplay 2000ms'
cars=$(cat kit/states/carousels.json)
check "its arrows are told apart by what they do"           "$(node -e 'const c=require("./kit/states/carousels.json").carousels[0];console.log(!!c.next&&!!c.prev&&c.dots.n)')" '^4$'
check "how an arrow looks at its end is kept"               "$cars" '"dead"'
check "the rules of the fields are written down"            "$(cat kit/states/forms.json)" '"pattern": "\[0-9\]\{10\}"'
check "nothing was submitted"                               "$(curl -s "$B/posts")" '^0$'
out=$("$PILOT" click "text=Fees" 2>&1 && "$PILOT" state save kit fees-by-hand 2>&1)
check "state save records the action as the trigger"        "$out" 'trigger  click tab "Fees"'
check "… and can be wired"                                  "$out" 'mounts it where it opened'
node -e 'const f="kit/states/states.json",fs=require("fs"),j=JSON.parse(fs.readFileSync(f));j.states=j.states.filter(s=>s.name!=="fees-by-hand");fs.writeFileSync(f,JSON.stringify(j))'

out=$("$PILOT" scaffold kit --static --out site 2>&1)
check "the scaffold wires the messages"                     "$out" 'FORMS +4 validation messages'
check "… and both carousels"                                "$out" 'CAROUSEL 2 carousels'
( cd site && exec python3 -m http.server 8970 --bind 127.0.0.1 >/dev/null 2>&1 ) & RB=$!; disown $RB 2>/dev/null || true; sleep 1
R="http://127.0.0.1:8970"
out=$("$PILOT" verify kit "$R/" 2>&1 || true)
check "verify: every behaviour works on the rebuild"        "$out" 'states  8/8 behaviours'
check "… and the autoplaying carousel does not spoil the look" "$out" 'layout  23/23 text elements match · 0 missing · 0 extra · 0 with differences'
"$PILOT" goto "$R/" >/dev/null 2>&1
"$PILOT" click "text=Fees" >/dev/null 2>&1
check "the selected tab takes the selected look"            "$("$PILOT" eval '[...document.querySelectorAll("[role=tab]")].map(t=>getComputedStyle(t).backgroundColor+t.getAttribute("aria-selected")).join("|")')" 'rgb\(238, 238, 238\)false\|rgb\(34, 51, 85\)true'
"$PILOT" click "[data-carousel-next]" >/dev/null 2>&1; "$PILOT" click "[data-carousel-next]" >/dev/null 2>&1
check "the carousel moves, its dot follows"                 "$("$PILOT" eval 'document.querySelector("[data-carousel]").style.transform+" "+[...document.querySelectorAll("[data-carousel-dot]")].map(d=>Math.round(d.getBoundingClientRect().width)).join(",")')" 'translate3d\(-400px.* 10,10,22,10'
check "the arrow that was off comes alive"                  "$("$PILOT" eval 'getComputedStyle(document.querySelector("[data-carousel-prev]")).backgroundColor')" 'rgb\(51, 51, 85\)'
"$PILOT" fill "#mobile" 12 >/dev/null 2>&1; "$PILOT" click "h1" >/dev/null 2>&1   # leave the field first: its message moves the button
out=$("$PILOT" click "text=Create account" 2>&1)
check "submit shows the messages and sends nothing"         "$("$PILOT" eval 'document.querySelector("form").innerText.replace(/\s+/g, " ")')" 'Please enter your email.*Mobile number must be 10 digits'
"$PILOT" fill "#email" a@b.co >/dev/null 2>&1; "$PILOT" fill "#mobile" 9876543210 >/dev/null 2>&1; "$PILOT" click "h1" >/dev/null 2>&1
refute "valid values clear the messages"                    "$("$PILOT" eval 'document.querySelector("form").innerText')" 'Please enter|must be'
"$PILOT" eval 'document.querySelectorAll("[data-carousel-next],[data-carousel-prev]").forEach(e=>e.replaceWith(e.cloneNode(true))); 1' >/dev/null 2>&1
kill $RB 2>/dev/null || true
# a rebuild whose carousel and messages are dead does not pass
mkdir -p dead && sed -e 's/<script src="\/states.js" defer><\/script>//' site/index.html > dead/index.html && cp site/site.css dead/
( cd dead && exec python3 -m http.server 8971 --bind 127.0.0.1 >/dev/null 2>&1 ) & RB2=$!; disown $RB2 2>/dev/null || true; sleep 1
out=$("$PILOT" verify kit "http://127.0.0.1:8971/" 2>&1 || true)
check "verify fails a rebuild with dead behaviour"          "$out" 'states  0/8'
check "… and names the dead message"                        "$out" 'shows no message'
check "… and the dead carousel"                             "$out" 'none of its arrows moves it|does not move by itself'
kill $RB2 2>/dev/null || true
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
