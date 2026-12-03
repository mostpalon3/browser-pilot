#!/usr/bin/env bash
# Driving: locators, waiting until an action can land, uploads, drag, dialogs, checkboxes, and saying what happened.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/drive.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8965; B="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17591}"
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/drive-server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$B/" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -16; fail=1; fi; }
refute() { if echo "$2" | grep -Eq "$3"; then echo "FAIL  $1"; echo "$2" | head -16; fail=1; else echo "ok    $1"; fi; }
mkdir -p "$TMP/work" && cd "$TMP/work"

echo hello > a.txt; echo x > b.txt
"$PILOT" goto "$B/" >/dev/null 2>&1
out=$("$PILOT" click "text=Asha Rao" 2>&1);                 check "several matches: the first is used and the others are named" "$out" 'warning: 2 elements match .*button "Asha Rao"'
out=$("$PILOT" go "$B/drive.html" 2>&1 || true);            check "a guessed command name is answered with the real one" "$out" 'Unknown command "go"\. Did you mean: pilot goto\?'
out=$("$PILOT" help clik 2>&1);                             check "… and help for a name that does not exist says so"    "$out" 'There is no command "clik"\. Did you mean: pilot click\?'
out=$("$PILOT" click "text=Asha Rao >> nth=1" 2>&1);        check "nth picks another match"                        "$out" 'clicked e[0-9]+ button "Asha Rao"'
out=$("$PILOT" click 'role=button[name="Asha Rao"]' 2>&1);  check "role locator with a name"                       "$out" 'clicked e[0-9]+ button "Asha Rao"'
out=$("$PILOT" click "#late" 2>&1);                         check "click waits for a disabled button to be enabled" "$out" 'draft saved'
out=$("$PILOT" click "#under" --timeout 700 2>&1 || true);  check "a covered element is not clicked"               "$out" 'is covered by .*--force'
check "… and what covers it was not clicked instead"        "$("$PILOT" eval 'underOut.textContent || "none"')" 'none'
out=$("$PILOT" click "#under" --force 2>&1);                check "--force clicks anyway and says so"              "$out" 'forced: covered by'
out=$("$PILOT" check "label=Send me news" 2>&1);            check "check finds a control by its label"             "$out" 'checked e[0-9]+ checkbox'
out=$("$PILOT" check "#news" 2>&1);                         check "check is a no-op when already checked"          "$out" 'already checked'
out=$("$PILOT" check "#dark" 2>&1);                         check "an ARIA switch is checked"                      "$out" 'checked e[0-9]+ switch'
out=$("$PILOT" uncheck 'role=radio[name="Free"]' 2>&1 || true); check "a radio cannot be unchecked"                "$out" 'radio button'
out=$("$PILOT" upload "label=Resume" a.txt 2>&1);           check "upload sets a file input found by its label"    "$out" 'resume: a.txt 6'
out=$("$PILOT" upload "#pick" a.txt b.txt 2>&1);            check "upload catches the chooser a button opens"      "$out" 'photos: 2'
out=$("$PILOT" upload "#cv" a.txt b.txt 2>&1 || true);      check "upload refuses several files for a single input" "$out" 'takes one file'
out=$("$PILOT" drag "#knob" --by 140,0 2>&1);               check "drag moves a slider"                            "$out" 'new text: "50"'
out=$("$PILOT" drag "#c1" "#done" 2>&1);                    check "drag does HTML5 drag and drop"                  "$out" 'HTML5 drag and drop'
check "… and the item really moved"                         "$("$PILOT" eval 'done.children.length + "/" + todo.children.length')" '^1/0$'
out=$("$PILOT" click "#al" 2>&1);                           check "an alert is closed and reported"                "$out" 'the page said \(alert\): "Saved!"  \[closed\]'
out=$("$PILOT" click "#cf" 2>&1);                           check "a confirm is dismissed by default"              "$out" '\(confirm\): "Delete your account\?" → Cancel, the default.*pilot dialog accept'
check "… so the page keeps the account"                     "$("$PILOT" eval 'dlg.textContent')" 'kept'
"$PILOT" dialog accept >/dev/null 2>&1
out=$("$PILOT" click "#cf" 2>&1);                           check "dialog accept answers the next one yes"         "$out" '\(confirm\): "Delete your account\?" → OK'
"$PILOT" dialog accept Ravi >/dev/null 2>&1
out=$("$PILOT" click "#pr" 2>&1);                           check "a prompt is answered with the given text"       "$out" 'name: Ravi'
out=$("$PILOT" fill "label=Email" abc 2>&1);                check "fill reports the value and that it is invalid"  "$out" 'now "abc", invalid'
out=$("$PILOT" type "#email" "" --clear 2>&1);              check "type with an empty text and --clear empties"    "$out" 'cleared .*now ""'
out=$("$PILOT" fill "placeholder=6 digits" 12 2>&1);        check "placeholder locator"                            "$out" 'typed into e[0-9]+ textbox'
out=$("$PILOT" select "label=City" Delhi 2>&1);             check "select by label"                                "$out" '= "Delhi"'
out=$("$PILOT" resize 390 800 2>&1);                        check "resize lays the page out at another width"      "$out" 'laid out at 390×800'
"$PILOT" resize reset >/dev/null 2>&1
out=$("$PILOT" shot -o shot.png 2>&1);                      check "shot -o writes where asked"                     "$(ls shot.png 2>&1)" '^shot.png$'
out=$("$PILOT" text --tab 99999999 2>&1 || true);           check "a tab id that does not exist is an error"       "$out" 'No tab matches'
out=$("$PILOT" click "#away" 2>&1);                         check "leaving for another site is said loudly"        "$out" 'WARNING: this tab LEFT'
"$PILOT" back >/dev/null 2>&1
out=$("$PILOT" click "#acct" 2>&1 && "$PILOT" state save nokit 2>&1 || true); check "state save needs a kit"       "$out" 'Not a clone kit'
check "nothing was posted"                                  "$(curl -s "$B/posts")" '^0$' 
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
