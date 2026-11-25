#!/usr/bin/env bash
# Own-tabs test: pilot opens tabs of its own, drives several at once, picks up tabs that a click opens, answers
# JavaScript dialogs, fills a file input, and closes what it opened without touching a tab it did not open.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/tabs.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/bin/pilot"; TMP="$(mktemp -d)"; SP=8949; U="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17589}" BROWSER_PILOT_NO_CONTEXT=1 BROWSER_PILOT_DEBUG=1
unset PILOT_TAB PILOT_BROWSER
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
(cd "$ROOT/test/fixture" && exec python3 -m http.server $SP --bind 127.0.0.1 >/dev/null 2>&1) & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true     # creates the isolated config and extension copy
# The tab the browser starts with stands for a tab of the user's: pilot did not open it.
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$U/index.html?theirs" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0
check() { if echo "$2" | tr '\n' ' ' | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -8; fail=1; fi; }
miss()  { if echo "$2" | tr '\n' ' ' | grep -Eq "$3"; then echo "FAIL  $1"; echo "$2" | head -8; fail=1; else echo "ok    $1"; fi; }
p() { "$PILOT" "$@" 2>&1 || true; }
THEIRS=$("$PILOT" tabs | grep 'index.html?theirs' | grep -oE '[0-9]{6,}' | head -1)

# --- tabs of its own
out=$(p open "$U/tabs.html");                                            check "open gives the tab a handle and makes it the target" "$out" 'opened t1 \(now the target\): Workspace'
out=$(p open "$U/docs.html" "$U/pricing.html" "$U/index.html" --bg --keep-target)
                                                                         check "several tabs in one command"                 "$out" 'opened 3 tabs'
                                                                         check "… each loaded and with its own handle"       "$out" 't2 +docs - Acme.*t3 +pricing - Acme.*t4 +Pilot Test Page'
out=$(p eval "location.pathname");                                       check "--keep-target leaves the target where it was" "$out" '^/tabs.html'
out=$(p eval "location.pathname" --tab t3);                              check "a handle addresses its tab"                  "$out" '^/pricing.html'
out=$(p open "$U/docs.html" --bg --keep-target --name docs);             check "a tab can be given a name"                   "$out" 'opened t5 "docs": docs - Acme'
out=$(p eval "document.title" --tab docs);                               check "… and addressed by it"                       "$out" '^docs - Acme'
out=$(p open "$U/index.html" --bg --keep-target --name docs);            check "a name in use is refused"                    "$out" 'already open'
out=$(PILOT_TAB=t4 "$PILOT" eval "location.pathname" 2>&1 || true);      check "PILOT_TAB makes a tab the default for a shell" "$out" '^/index.html'
for t in t2 t3 t4 docs; do ( "$PILOT" eval "document.title + ' @ ' + location.pathname" --tab $t > "$TMP/par-$t" 2>&1 || true ) & PIDS="${PIDS:-} $!"; done; wait $PIDS
out="$(cat "$TMP"/par-t2 "$TMP"/par-t3 "$TMP"/par-t4 "$TMP"/par-docs)";  check "four tabs driven at the same time, each answering for itself" "$out" 'docs - Acme @ /docs.html.*pricing - Acme @ /pricing.html.*Pilot Test Page @ /index.html.*docs - Acme @ /docs.html'
out=$(p tabs);                                                           check "the tab list marks pilot's own"              "$out" 't1 .*t2 .*t3 .*t4 .*t5 docs'
out=$(p tabs --mine);                                                    miss  "--mine leaves the user's tabs out"           "$out" 'theirs'
out=$(p status);                                                         check "status counts them"                          "$out" 'own +5 tabs opened by pilot'
out=$(BROWSER_PILOT_DEBUG=1 "$PILOT" _chrome tabs.get "[$("$PILOT" tabs --mine | grep ' t2 ' | grep -oE '[0-9]{6,}' | head -1)]" 2>&1 || true)
                                                                         miss  "pilot's tabs sit in a tab group"             "$out" '"groupId": ?-1'
out=$(BROWSER_PILOT_DEBUG=1 "$PILOT" _chrome tabs.get "[$THEIRS]" 2>&1 || true); check "… and the user's tab does not"       "$out" '"groupId": ?-1'

# --- a remembered script context that has come to mean another one (it happens when a navigation moves the page to
#     another browser process): commands must find the right one again instead of failing in the wrong one
"$PILOT" _stale >/dev/null 2>&1 || true
out=$(p text h1);                                                        check "a stale script context is noticed and replaced" "$out" '^Workspace'
out=$(p snap);                                                           check "… and stays right for the next command"      "$out" 'button "Alert"'

# --- tabs that a click opens
out=$(p click "#blank");                                                 check "a link that opens a new tab is noticed"      "$out" 'opened a new tab t6: .*docs.html'
out=$(p eval "location.pathname" --tab t6);                              check "… and can be driven straight away"           "$out" '^/docs.html'
out=$(p click "#popup");                                                 check "so is one opened by window.open, from a tab that is not in front" "$out" 'opened a new tab t7: .*pricing.html'
out=$(p tabs --mine);                                                    check "both are pilot's own now"                    "$out" 't6 \(from a click\).*t7 \(from a click\)'
# A tab that appears next to pilot's without any page pilot drives having opened it stands for one the user opened.
T1=$("$PILOT" tabs --mine | grep ' t1 ' | grep -oE '[0-9]{6,}' | head -1)
"$PILOT" _chrome tabs.create "[{\"url\":\"$U/docs.html?user\",\"active\":false,\"openerTabId\":$T1}]" >/dev/null 2>&1 || true; sleep 1.5
out=$(p tabs --mine);                                                    miss  "a tab the user opens meanwhile is not taken over" "$out" 'docs.html\?user'

# --- dialogs
out=$(p click "#alert");                                                 check "an alert does not freeze the command"        "$out" 'the page said \(alert\): "Saved your draft"'
out=$(p text "#out");                                                    check "… and the page carried on"                   "$out" 'alert done'
out=$(p click "#confirm");                                               check "a question is answered Cancel by default"    "$out" 'asked \(confirm\): "Delete this draft\?" → Cancel, the default'
out=$(p text "#out");                                                    check "… the page saw Cancel"                       "$out" '^cancelled'
p dialog accept >/dev/null
out=$(p click "#confirm");                                               check "pilot dialog accept answers the next one OK" "$out" 'asked \(confirm\): "Delete this draft\?" → OK$|→ OK *$'
out=$(p text "#out");                                                    check "… the page saw OK"                           "$out" '^confirmed'
out=$(p click "#confirm"; p text "#out");                                check "the choice held for one dialog only"         "$out" 'cancelled'
p dialog accept Ada Lovelace >/dev/null
out=$(p click "#prompt"; p text "#out");                                 check "a prompt gets the text it was given"         "$out" 'name=Ada Lovelace'
out=$(p open "$U/tabs.html?late" --bg --keep-target --name late); sleep 6
out=$(p text "#out" --tab late);                                         check "a dialog nobody caused is left open and reported" "$out" 'A confirm dialog is open in this tab.*Still there'
out=$(p dialog accept --tab late);                                       check "… and answered on request"                   "$out" 'accepted the confirm dialog "Still there\?"'
out=$(p text "#out" --tab late);                                         check "… after which the page carries on"           "$out" 'late-yes'

# --- file inputs
printf 'hello\n' > "$TMP/note.txt"; printf 'second file\n' > "$TMP/more.txt"
out=$(p upload "#file" "$TMP/note.txt");                                 check "a file is put into a file input"             "$out" 'chose note.txt'
out=$(p text "#out");                                                    check "… and the page received it"                  "$out" 'file=note.txt \(6 bytes\)'
out=$(p upload "#pick" "$TMP/more.txt"; p text "#out");                  check "the button of a hidden input works as the target" "$out" 'second=more.txt'

# --- closing
out=$(p close "$THEIRS");                                                check "a tab pilot did not open is not closed"      "$out" 'not opened by pilot'
out=$(p tabs);                                                           check "… it is still there"                         "$out" 'index.html\?theirs'
out=$(p close t2 docs);                                                  check "its own tabs close by handle or name"        "$out" 'closed t2 .*closed t5 '
own() { "$PILOT" tabs --mine 2>&1 | grep -E '^ +[▶• ]? *[0-9]{6,}' | grep -oE ' t[0-9]+ ' | sort | tr -d ' \n'; }
out=$(own);                                                              check "… and are gone from the list"                "$out" '^t1t3t4t6t7t8 *$'
out=$(p focus t3; p tabs);                                               check "focus brings a tab to the front"             "$out" '[▶•] [0-9]+ +t3 '
"$PILOT" stop >/dev/null 2>&1; sleep 0.5
out="$(own) $(p tabs --mine | grep -c ' t8 late ')";                      check "a restarted daemon still knows its tabs, and their names" "$out" '^t1t3t4t6t7t8 1 *$'
out=$(p eval "location.pathname");                                       check "… and which tab was the target"              "$out" '^/tabs.html'
out=$(p open "$U/docs.html" --bg --keep-target);                         check "… and does not reuse a handle"               "$out" 'opened t9: '
out=$(p open "$U/docs.html" "$U/pricing.html" --window --bg --keep-target); check "tabs can go into a window of their own"  "$out" 'opened 2 tabs in a new window.*t10 .*t11 '
out=$(p close --all);                                                    check "close --all closes every tab pilot opened"   "$out" 'closed 9 tabs that pilot had opened'
out=$(p tabs --mine);                                                    check "… none are left"                             "$out" 'no tabs of its own'
out=$(p tabs);                                                           check "… and the user's tabs were not touched"      "$out" 'docs.html\?user.*index.html\?theirs|index.html\?theirs.*docs.html\?user'

# --- this suite runs with BROWSER_PILOT_NO_CONTEXT set, so that it leaves nothing in the folder it is started from
out=$(p context where; p context page "$U/tabs.html");                   check "with BROWSER_PILOT_NO_CONTEXT nothing was saved by all the clicks above" "$out" 'saving OFF.*nothing is saved about this page yet'

# --- a capture's own working tab: nobody is in it to answer a dialog, so pilot does
out=$(p site "$U/greets.html" --max 1 --no-responsive --out "$TMP/site"); check "a page that raises dialogs while loading does not stall a capture" "$out" 'routes +1 captured'
out=$(p tabs --mine);                                                    check "… and the capture's working tab is closed afterwards" "$out" 'no tabs of its own'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
