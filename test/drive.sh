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
out=$("$PILOT" find "asha rao" 2>&1);                       check "find gives each of several that say the same its place" "$(echo "$out" | grep -cE '^  e[0-9]+ (link|button) "Asha Rao".* at [0-9]+,[0-9]+$')" '^2$'
out=$("$PILOT" find "asha rao" --role button 2>&1);         check "… and --role keeps one role"                         "$out" '^1 line says "asha rao" \(as a button\)'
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
out=$("$PILOT" click "#gated" 2>&1);                        check "a link the page's own handler stops is said so, with where it leads" "$out" "the page's own click handler stopped this link \\(it leads to http://(localhost|127\\.0\\.0\\.1):[0-9]+/step/5"
out=$("$PILOT" click "#away" 2>&1);                         check "leaving for another site is said loudly"        "$out" 'WARNING: this tab LEFT'
"$PILOT" back >/dev/null 2>&1
out=$("$PILOT" click "#acct" 2>&1 && "$PILOT" state save nokit 2>&1 || true); check "state save needs a kit"       "$out" 'Not a clone kit'
check "nothing was posted"                                  "$(curl -s "$B/posts")" '^0$' 

# ---- a frame of another site, by position; the page's requests
"$PILOT" goto "$B/xframe" >/dev/null 2>&1
out=$("$PILOT" snap 2>&1);                                  check "a frame of another site is listed with where it is" "$out" 'iframe "Partner widget".*another site.*on screen at 100,200 300×160'
check "… what is inside it is read through DevTools"        "$out" 'frame of another site +http://localhost:[0-9]+/inner +on screen at 100,200'
check "… with its controls at their place on the page"      "$out" '^  button "Connect" at 180,240$'
check "… its field too"                                     "$out" '^  textbox "Search apps" at 220,295$'
refute "… and a page with no overlay is not called covered" "$out" '^covered'
refute "… nor said to have closed shadow roots"            "$out" 'closed shadow root'
out=$("$PILOT" find connect 2>&1);                          check "find lists what says a text, inside such a frame too" "$out" '^  button "Connect" at 180,240$'
out=$("$PILOT" find "no such words here" 2>&1);              check "… and says so when nothing does"                    "$out" 'nothing on the page says "no such words here"'
out=$("$PILOT" find "search-apps!" 2>&1);                    check "… and finds a text written with other punctuation"  "$out" 'matched ignoring punctuation and spacing'
check "… naming the line it matched"                        "$out" '^  textbox "Search apps" at 220,295$'
out=$("$PILOT" click 'text=Connect' --timeout 500 2>&1 || true); check "a locator that names a control inside such a frame says where it is" "$out" '^  button "Connect" at 180,240$'
check "… and how to act there"                              "$out" 'Act there by position: pilot click --at 180,240'
out=$("$PILOT" click --at 180,240 2>&1);                    check "click --at lands inside a frame of another site"    "$out" 'clicked at 180,240: .*inside a frame of another site'
check "… and the frame's button got the click"              "$("$PILOT" text '#xstatus' 2>&1)" '^connected'
out=$("$PILOT" type --at 220,295 "hello from pilot" 2>&1);  check "type --at types into a field there"                 "$out" 'typed 16 characters at 220,295'
check "… and the field got the text"                        "$("$PILOT" text '#xstatus' 2>&1)" 'typed:hello from pilot'
out=$("$PILOT" click --at 5000,10 2>&1 || true);            check "a point outside the viewport is refused"            "$out" 'outside the [0-9]+×[0-9]+ viewport'
out=$("$PILOT" click --at 12x40 2>&1 || true);              check "a malformed --at says what it got"                  "$out" 'got "12x40"'
out=$("$PILOT" click --at 100,-20 2>&1 || true);            check "a place above the view says so and to scroll first" "$out" 'outside the [0-9]+×[0-9]+ viewport \(above it\).*scroll the page'
out=$("$PILOT" scroll down --at 250,280 2>&1);              check "scroll --at turns the wheel inside a frame of another site" "$out" 'wheel down 300px at 250,280: .*inside a frame of another site'
check "… and the frame scrolled"                            "$("$PILOT" text '#xstatus' 2>&1)" '^scrolled:[1-9]'
out=$("$PILOT" scroll top --at 250,280 2>&1 || true);       check "… and takes only up, down or pixels"                "$out" 'With --at, scroll takes up, down or a number of pixels'
out=$("$PILOT" scroll down --at 700,100 2>&1; "$PILOT" scroll top >/dev/null 2>&1)
check "… and says so when nothing at the point could scroll and the page did" "$out" 'the page itself scrolled, 0 → [1-9]'
"$PILOT" open "$B/xframe" --bg --keep-target --name bgx >/dev/null 2>&1; sleep 1
out=$("$PILOT" scroll down --at 250,280 --tab bgx 2>&1 && "$PILOT" text '#xstatus' --tab bgx 2>&1)
check "… also in a tab in the background"                   "$out" 'scrolled:[1-9]'
"$PILOT" close bgx >/dev/null 2>&1
out=$("$PILOT" click "#no-such-thing" --timeout 300 2>&1 || true); check "an error from the page is its message, on one line" "$out" '^error: No element matches #no-such-thing'
"$PILOT" eval "const walk = 1; walk" >/dev/null 2>&1
out=$("$PILOT" eval "const walk = 2; walk" 2>&1);             check "eval can declare the same const again, as the console can" "$out" '^2$'
out=$("$PILOT" eval "await new Promise((r) => setTimeout(() => r(7), 20))" 2>&1); check "… and await at the top level"  "$out" '^7$'
refute "… without a stack of pilot's page code"              "$out" 'at <anonymous>|at bp\.'
out=$("$PILOT" net 2>&1);                                   check "the first pilot net says how to see the page load"   "$out" 'pilot net --reload'
out=$("$PILOT" net --reload 2>&1);                          check "net --reload captures the page loading"             "$out" 'GET .*/api/long'
check "… and says how many asset requests it left out"      "$out" 'requests? for images, scripts, styles and other assets not shown: --all'
out=$("$PILOT" net --all 2>&1);                             check "--all lists them"                                   "$out" '/img/dot.svg'
out=$("$PILOT" net --bodies --filter api/long 2>&1);        check "a long body is cut and says how to get all of it"   "$out" 'more characters: --full\)'
out=$("$PILOT" net --bodies --full --filter api/long 2>&1); check "--full gives the whole body"                        "$out" 'END-OF-BODY'
out=$("$PILOT" shot -o x.png 2>&1);                         check "shot says which page it captured"                   "$out" 'screenshot of "Frames" http://127.0.0.1:[0-9]+/xframe'
check "… on stderr, so \$(pilot shot) is still just the path" "$("$PILOT" shot -o y.png 2>/dev/null)" "y.png$"

# ---- an open dialog's backdrop over the page
"$PILOT" goto "$B/overlay" >/dev/null 2>&1
out=$("$PILOT" snap 2>&1);                                  check "snap says a layer covers the page"                  "$out" '^covered +by e[0-9]+ div over 100% of the page \(an open dialog'
out=$("$PILOT" click "#home" --timeout 700 2>&1 || true);   check "a click behind it names the layer and says to close it" "$out" 'is behind e[0-9]+ div, a layer over 100% of the page.*Close that layer first'
"$PILOT" click "#cancel" >/dev/null 2>&1
out=$("$PILOT" snap 2>&1);                                  refute "once it is closed, the page is not covered"         "$out" '^covered'
out=$("$PILOT" click "#home" 2>&1);                         check "… and the control behind it can be clicked"          "$("$PILOT" text '#out' 2>&1)" 'home clicked'

# ---- a closed shadow root: listed through DevTools, used by position
"$PILOT" goto "$B/closed" >/dev/null 2>&1
out=$("$PILOT" snap 2>&1);                                  check "snap lists what is inside a closed shadow root"      "$out" 'closed shadow root in x-wizard \(no refs inside it'
check "… its text"                                          "$out" 'text "Where were these reviews collected originally\?"'
check "… a radio by its label, with where it is"            "$out" 'radio "Online store" at [0-9]+,[0-9]+'
check "… and a button with where it is"                     "$out" 'button "Next" at 120,245'
out=$("$PILOT" click --at 120,245 2>&1)
check "click --at that place reaches the button"            "$("$PILOT" text '#cstatus' 2>&1)" 'next clicked'

# ---- named keys
"$PILOT" goto "$B/keys" >/dev/null 2>&1
"$PILOT" press F2 >/dev/null 2>&1;                          check "press F2 sends the F2 key"                          "$("$PILOT" text '#k' 2>&1)" '^F2 113'
"$PILOT" press Shift+F10 >/dev/null 2>&1;                   check "… and Shift+F10 with its modifier"                  "$("$PILOT" text '#k' 2>&1)" '^Shift\+F10 121'
"$PILOT" press Insert >/dev/null 2>&1;                      check "… and Insert"                                       "$("$PILOT" text '#k' 2>&1)" '^Insert 45'
out=$("$PILOT" press F25 2>&1 || true);                     check "an unknown key lists the keys there are"            "$out" 'Unknown key "F25"\. Keys: .*F1 to F24'

# ---- punctuation keys, and a grid that only takes key presses (as a spreadsheet's selected cell does)
"$PILOT" goto "$B/keys" >/dev/null 2>&1
"$PILOT" press "(" >/dev/null 2>&1;                         check "press ( sends Shift+9, not ArrowDown (40)"          "$("$PILOT" text '#k' 2>&1)" '^Shift\+\( 57'
"$PILOT" press . >/dev/null 2>&1;                           check "… and . its own key, not Delete (46)"                "$("$PILOT" text '#k' 2>&1)" '^\. 190'
"$PILOT" goto "$B/grid" >/dev/null 2>&1; "$PILOT" click '#grid' >/dev/null 2>&1
"$PILOT" type --focused "abc" --enter >/dev/null 2>&1
check "inserted text is not taken by such a grid"           "$("$PILOT" text '#out' 2>&1)" '^committed:$'
out=$("$PILOT" type --focused "Fixed (as on live): 100% done, see #12." --slow --enter 2>&1)
check "type --focused --slow types key by key into what has focus" "$out" 'typed 39 characters key by key into what had focus \(div "Cells"\)'
check "… and the grid commits every character, brackets and stops included" "$("$PILOT" text '#out' 2>&1)" '^committed:Fixed \(as on live\): 100% done, see #12\.$'

# ---- type --enter into an editor that takes in input a moment later
"$PILOT" goto "$B/lagged" >/dev/null 2>&1
"$PILOT" type '#ed' "Not reproducible: the settings page opens in a new tab, as on the original site." --enter >/dev/null 2>&1
check "type --enter waits for the editor to take in the text before Enter" "$("$PILOT" text '#out' 2>&1)" '^committed:Not reproducible: the settings page opens in a new tab, as on the original site\.$'
out=$("$PILOT" type '#t' '!' 2>&1);                         check "type adds to the end of what a field holds, wherever the click landed" "$("$PILOT" eval "document.querySelector('#t').value" 2>&1)" '^abcdefghijklmnopqrstuvwxyz0123456789!$'
"$PILOT" click '#t' >/dev/null 2>&1; "$PILOT" press Meta+a >/dev/null 2>&1; "$PILOT" press Backspace >/dev/null 2>&1
check "Meta+a selects everything in the field (macOS)"      "$("$PILOT" eval "document.querySelector('#t').value" 2>&1)" '^$'
out=$("$PILOT" click 2>&1 || true);                         check "a command missing its target says a value is missing" "$out" 'Usage: pilot click REF.*a value is missing here'
out=$("$PILOT" fill Quality 2>&1 || true);                  check "fill with only one argument says TEXT is missing"   "$out" 'Usage: pilot fill REF TEXT +\(got only "Quality"'
out=$("$PILOT" click e --timeout 300 2>&1 || true);         check "a bare word that is no HTML tag says how a ref looks and offers text=" "$out" "not an HTML tag\\). A ref has digits \\(e12.*'text=e'"
out=$("$PILOT" click button --timeout 300 2>&1 || true);    refute "… but a real tag name is left as a selector"       "$out" 'not an HTML tag'

"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
