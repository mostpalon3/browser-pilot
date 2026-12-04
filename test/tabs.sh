#!/usr/bin/env bash
# Own-tabs test: pilot opens tabs of its own, drives several at once, picks up tabs that a click opens, answers
# JavaScript dialogs, fills a file input, and closes what it opened without touching a tab it did not open.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/tabs.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8949; U="http://127.0.0.1:$SP"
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
out=$(p use ""; p eval "location.pathname");                             check "pilot use with no tab (an empty variable) is refused and the target stays" "$out" 'pilot use needs a tab.*The target was not changed.*/tabs.html'
out=$(p eval "location.pathname" --tab t3);                              check "a handle addresses its tab"                  "$out" '^/pricing.html'
p snap --tab t3 >/dev/null
out=$(p expect e1);                                                      check "a ref from another tab's snapshot, without --tab, is refused" "$out" 'e1 is a ref from the last snapshot, which was of another tab \(.*pricing.*\); the target now is .*tabs.html.*--tab t3'
out=$(p hover e1 --tab t3);                                              check "… and used with --tab it acts on that tab"   "$out" '^hovering e1 '
p snap >/dev/null                                                        # the target's own snapshot again, for what follows
out=$(p open "$U/docs.html" --bg --keep-target --name docs --new);       check "a tab can be given a name"                   "$out" 'opened t5 "docs": docs - Acme'
out=$(p eval "document.title" --tab docs);                               check "… and addressed by it"                       "$out" '^docs - Acme'
out=$(p open "$U/index.html" --bg --keep-target --name docs);            check "a name in use is refused"                    "$out" 'already open'
out=$(p open "$U/index.html" --bg --keep-target --name t9);              check "a name that reads as a handle is refused"    "$out" '"t9" cannot be a tab name: it reads as a tab handle'
out=$(p open "$U/pricing.html" --bg --keep-target);                      check "a page a tab of pilot's already shows is used again, not opened twice" "$out" 'opened t3, already open, so used again instead of opening another \(--new opens one\): pricing - Acme'
out=$(p open "$U/docs.html" --bg --keep-target --name docs);             check "… and so is the tab of that name, when it shows that page" "$out" 'opened t5 "docs", already open'
out=$(PILOT_TAB=t4 "$PILOT" eval "location.pathname" 2>&1 || true);      check "PILOT_TAB makes a tab the default for a shell" "$out" '^/index.html'
for t in t2 t3 t4 docs; do ( "$PILOT" eval "document.title + ' @ ' + location.pathname" --tab $t > "$TMP/par-$t" 2>&1 || true ) & PIDS="${PIDS:-} $!"; done; wait $PIDS
out="$(cat "$TMP"/par-t2 "$TMP"/par-t3 "$TMP"/par-t4 "$TMP"/par-docs)";  check "four tabs driven at the same time, each answering for itself" "$out" 'docs - Acme @ /docs.html.*pricing - Acme @ /pricing.html.*Pilot Test Page @ /index.html.*docs - Acme @ /docs.html'
out=$(p tabs);                                                           check "the tab list marks pilot's own"              "$out" 't1 .*t2 .*t3 .*t4 .*t5 docs'
out=$(p tabs --mine);                                                    miss  "--mine leaves the user's tabs out"           "$out" 'theirs'
out=$(p status);                                                         check "status counts them"                          "$out" 'own +5 tabs opened by pilot'
out=$(BROWSER_PILOT_DEBUG=1 "$PILOT" _chrome tabs.get "[$("$PILOT" tabs --mine | grep ' t2 ' | grep -oE '[0-9]{6,}' | head -1)]" 2>&1 || true)
                                                                         miss  "pilot's tabs sit in a tab group"             "$out" '"groupId": ?-1'
out=$(BROWSER_PILOT_DEBUG=1 "$PILOT" _chrome tabs.get "[$THEIRS]" 2>&1 || true); check "… and the user's tab does not"       "$out" '"groupId": ?-1'

# --- tabs that a click opens
out=$(p click "#blank");                                                 check "a link that opens a new tab is noticed"      "$out" 'opened a new tab t6: .*docs.html'
out=$(p eval "location.pathname" --tab t6);                              check "… and can be driven straight away"           "$out" '^/docs.html'
out=$(p click "#popup");                                                 check "so is one opened by window.open, from a tab that is not in front" "$out" 'opened a new tab t7: .*pricing.html'
                                                                         check "… and the tab that was in front is put back in front" "$out" 'the tab that was in front was put back'
check "… so t6 is in front again, not the new t7"                        "$(p tabs | grep -E ' t[67] ')" '^ *[▶•] +[0-9]+ +t6 .* [0-9]+ +t7 '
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
out=$(p open "$U/docs.html" --bg --keep-target --new);                   check "… and does not reuse a handle"               "$out" 'opened t9: '
out=$(p open "$U/docs.html" "$U/pricing.html" --window --bg --keep-target); check "tabs can go into a window of their own"  "$out" 'opened 2 tabs in a new window.*t10 .*t11 '
out=$(p open "$U/pricing.html" --bg --keep-target --name v1 --new);      check "a short word with a digit is a tab name (v1)"   "$out" 'opened t[0-9]+ "v1": pricing - Acme'
p close v1 >/dev/null
out=$(p close --all);                                                    check "close --all closes every tab pilot opened"   "$out" 'closed 9 tabs that pilot had opened'
                                                                         check "… and says pilot has no target now"          "$out" 'pilot has no target now'
out=$(p tabs --mine);                                                    check "… none are left"                             "$out" 'no tabs of its own'
out=$(p tabs);                                                           check "… and the user's tabs were not touched"      "$out" 'docs.html\?user.*index.html\?theirs|index.html\?theirs.*docs.html\?user'
out=$(p eval "location.search");                                         check "with its tab closed, a command does not fall through to the tab in front" "$out" 'The tab pilot was working in \(t1\) is closed.*one of the user.s own'
out=$(p use active; p eval "location.search");                           check "… until pilot use active says to follow that tab" "$out" 'following the active tab.*\?(theirs|user)'
out=$(p open "$U/docs.html" --name gone; p eval "window.close()"; sleep 1; p eval "location.search")
                                                                         check "a working tab closed by the page or the user stops commands the same way" "$out" 'The tab pilot was working in \((t[0-9]+ "gone"|tab [0-9]+)\) is closed'
p use active >/dev/null
out=$(p eval 1 --tab orig);                                              check "a name that matches nothing, with no tabs of pilot's own, says why they can be gone" "$out" 'No tab matches "orig"\. pilot has no tabs of its own open now.*browser restarts'
p open "$U/docs.html" --bg --keep-target --name mine >/dev/null
out=$(p eval 1 --tab nosuch);                                            check "… and with some open, lists them"                "$out" 'No tab matches "nosuch"\. pilot.s own tabs now: t[0-9]+ "mine"'
p close mine >/dev/null

# --- this suite runs with BROWSER_PILOT_NO_CONTEXT set, so that it leaves nothing in the folder it is started from
out=$(p context where; p context page "$U/tabs.html");                   check "with BROWSER_PILOT_NO_CONTEXT nothing was saved by all the clicks above" "$out" 'saving OFF.*nothing is saved about this page yet'

# --- a capture's own working tab: nobody is in it to answer a dialog, so pilot does
out=$(p site "$U/greets.html" --max 1 --no-responsive --out "$TMP/site"); check "a page that raises dialogs while loading does not stall a capture" "$out" 'routes +1 captured'
out=$(p tabs --mine);                                                    check "… and the capture's working tab is closed afterwards" "$out" 'no tabs of its own'

# --- a browser restart: its list of pilot's tabs goes with the browser session, but the "Pilot" tab group comes back
p open "$U/docs.html" --bg --keep-target >/dev/null; p open "$U/pricing.html" --bg --keep-target --name price >/dev/null; sleep 1
kill "$BR_PID" 2>/dev/null; wait "$BR_PID" 2>/dev/null || true; sleep 1
# it comes back running an older build than the extension folder holds, as after an update that was not reloaded
cp -R "$BROWSER_PILOT_HOME/extension" "$TMP/ext-old"; sed -i '' -E 's/"version": "[0-9.]+"/"version": "0.4.0"/' "$TMP/ext-old/manifest.json"
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$TMP/ext-old" --window-size=1440,900 --restore-last-session >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done; sleep 2
out=$(p tabs --mine);                                                    check "after a browser restart, the tabs still in the Pilot group are pilot's again" "$out" 't[0-9]+ \(restored\) +docs - Acme.*t[0-9]+ \(restored\) +pricing - Acme'
miss "… and the user's tabs are not"                                    "$out" 'theirs|\?user'
out=$(p open "$U/docs.html" --bg --keep-target);                         check "… so opening the same page uses that tab instead of a second one" "$out" 'already open, so used again'
out=$(p close --all);                                                    check "… and close --all closes them"               "$out" 'closed 2 tabs that pilot had opened'
out=$(p status);                                                         check "status says when the browser runs an older build than the extension folder" "$out" 'reload the extension: this browser runs Browser Pilot 0\.4\.0, the folder holds [0-9.]+'

# --- a reload of the extension (same browser session, same tab ids): its list is gone, and the tabs still in the
# group come back without a handle; this daemon still knows them by id. (A headless browser does not load an
# unpacked extension again after chrome.runtime.reload, so the registry is checked with a stand-in for the browser.)
out=$(cd "$ROOT" && node --input-type=module -e '
import { Workspace } from "./src/tabs.mjs";
const own = new Map(), b = { id: "b", kind: "extension", info: { ext: "0.4.2" }, request: async (c) => {
  if (c.op === "add") { own.set(c.tabId, c.meta); return true; }
  if (c.op === "list") return [...own].map(([tabId, m]) => ({ ...m, tabId }));
  return null; } };
const w = new Workspace({ on() {}, sessions: new Map() });
await w.add(b, 101, { by: "open", name: "sheet" }); await w.add(b, 102, { by: "open" }); await w.list(b);
own.clear(); own.set(101, { by: "restored" }); own.set(102, { by: "restored" }); own.set(103, { by: "restored" });
console.log((await w.list(b)).map((e) => "t" + e.n + (e.name ? ":" + e.name : "") + ":" + e.by).join(" "));' 2>&1)
check "after an extension reload, tabs the daemon knew get their handle and name back; a new one gets a new handle" "$out" '^t1:sheet:open t2:open t3:restored *$'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
