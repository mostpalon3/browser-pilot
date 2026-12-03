#!/usr/bin/env bash
# Saved-context test: what pilot keeps for later sessions, what it never keeps, that a later session can use it, and
# that it can be deleted without touching a capture.
# Runs in a throwaway headless browser profile with its own daemon and its own project folder; your browser, your
# projects and your saved context are not touched.
#   test/context.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8953; U="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17593}"
unset PILOT_TAB PILOT_BROWSER BROWSER_PILOT_NO_CONTEXT
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
(cd "$ROOT/test/fixture" && exec python3 -m http.server $SP --bind 127.0.0.1 >/dev/null 2>&1) & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
mkdir -p "$TMP/proj" && echo '{"name":"proj","private":true}' > "$TMP/proj/package.json" && cd "$TMP/proj"   # a project: context goes to its .pilot/
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$U/index.html" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0
check() { if echo "$2" | tr '\n' ' ' | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -8; fail=1; fi; }
miss()  { if echo "$2" | tr '\n' ' ' | grep -Eq "$3"; then echo "FAIL  $1"; echo "$2" | head -8; fail=1; else echo "ok    $1"; fi; }
p() { "$PILOT" "$@" 2>&1 || true; }
STORE=".pilot/context/context.json"

out=$(p context);                                                        check "a project pilot has not worked in has nothing saved" "$out" 'nothing saved yet'

# --- what is kept from driving a page, and what is not
p open "$U/context.html?session=PRIVATE99" --bg >/dev/null
snap=$(p snap); ref() { echo "$snap" | grep -E "$1" | head -${2:-1} | tail -1 | grep -oE 'e[0-9]+' | head -1; }
p click "$(ref 'button "Add item"')" >/dev/null
p click "$(ref 'button "Archive all"')" >/dev/null
p click "$(ref 'button "Delete"' 2)" >/dev/null
p type "$(ref 'textbox "Search')" "quarterly report" >/dev/null
p type "$(ref 'textbox "Password')" "hunter2secret" >/dev/null
out=$(p context page)
                                                                         check "a control with a steady id is remembered by it"      "$out" 'click +button "Add item" +#add'
                                                                         check "one with a generated id is remembered by its label"  "$out" 'click +button "Archive all" +text=Archive all'
                                                                         check "a field is remembered by its name"                   "$out" 'type +textbox "Search[^"]*" +input\[name="q"\]'
                                                                         miss  "a control nothing tells apart is not remembered"     "$out" 'Delete'
out=$(cat "$STORE")
                                                                         miss  "what was typed is not saved"                         "$out" 'quarterly report'
                                                                         miss  "… a password least of all"                           "$out" 'hunter2secret'
                                                                         miss  "the query string of an address is not saved"         "$out" 'PRIVATE99'
out=$(stat -f '%Lp' "$STORE" 2>/dev/null || stat -c '%a' "$STORE");      check "the file is readable by its owner only"              "$out" '^600'
out=$(cat .pilot/.gitignore);                                            check "… and sits in a folder that git ignores"            "$out" '^# Browser Pilot.*\*'

# --- notes
out=$(p context note "Archive asks nothing; Delete cannot be undone" --about "$U/context.html?x=1"); check "a note is saved"   "$out" 'note 1 saved about http://127.0.0.1:[0-9]+/context.html\.'
p context note "Plan names come from the pricing page" >/dev/null
out=$(p context);                                                        check "the briefing shows the notes"                        "$out" 'notes .*2  Plan names come from the pricing page.*1  \[http://127.0.0.1:[0-9]+/context.html\] Archive asks nothing'
                                                                         check "… and the page pilot has acted on"                   "$out" 'pages +1 page with controls.*context.html +4 controls'
out=$(p context page);                                                   check "a note about a page shows with that page"            "$out" 'notes.* 1  Archive asks nothing'

# --- only what changed
full=$(p snap); p click "#add" >/dev/null; diff=$(p snap --diff)
                                                                         check "snap --diff lists only what changed"                 "$diff" 'since the last snapshot of this tab: [12] new.*\+ text "Message 3"'
                                                                         miss  "… and leaves out what did not"                       "$diff" 'Archive all'
[ ${#diff} -lt ${#full} ] && echo "ok    … in fewer characters than the full snapshot (${#diff} against ${#full})" || { echo "FAIL  the diff (${#diff}) is not smaller than the snapshot (${#full})"; fail=1; }
out=$(p snap --diff);                                                    check "nothing changed is said in one line"                 "$out" 'nothing changed since the last snapshot'
p goto "$U/docs.html" >/dev/null; full=$(p snap); out=$(p snap --diff >/dev/null; p goto "$U/context.html" >/dev/null; p snap --diff)
                                                                         check "a new page is shown in full, not as a diff"          "$out" 'shown in full: a new page'

# --- captures: found on disk, not captured twice
out=$(p clone);                                                          check "a capture is made"                                   "$out" 'kit +/'
KIT=$(ls -d .pilot/clones/*/ | head -1)
out=$(p context);                                                        check "the briefing lists it with its measured fidelity"    "$out" 'kits +1 page or component kit.*context.html.*mirror (100|99)'
out=$(p clone --reuse);                                                  check "--reuse hands the kit back instead of capturing again" "$out" '^reused +/.*not captured again'
out=$(ls -d .pilot/clones/*/ | wc -l | tr -d ' ');                       check "… so there is still one kit"                         "$out" '^1 *$'
out=$(p goto "$U/context.html");                                         check "going to a known page says it is known"              "$out" 'known page: .*controls acted on before, a kit captured'
p verify "$KIT" >/dev/null
out=$(p context);                                                        check "a check result shows up with the kit"                "$out" 'checked (just now|[0-9]+ min ago): (100|99)[.0-9]*% pixels, 0 differences'
                                                                         check "… and in what was done last"                         "$out" 'recent .*verify \.pilot/clones/.*→ +result +PASS'
B=$(p context | wc -c | tr -d ' '); D=$(cat "$KIT/BRIEF.md" | wc -c | tr -d ' ')
[ "$B" -lt "$D" ] && echo "ok    the briefing ($B bytes) is shorter than the one document it points at ($D bytes)" || { echo "FAIL  the briefing ($B bytes) is not shorter than BRIEF.md ($D bytes)"; fail=1; }

# --- a later session: a new daemon knows nothing but what is on disk
"$PILOT" stop >/dev/null 2>&1; sleep 0.5
out=$(p context);                                                        check "a later session gets the same briefing"              "$out" 'kits +1 page.*pages +1 page.*notes .*Plan names'
out=$(p click "#add");                                                   check "… and acts on a remembered control without a snapshot" "$out" 'clicked e[0-9]+ button "Add item"'
out=$(p click "text=Archive all"; p text "#out");                        check "… also on one remembered by its label"               "$out" 'archived'
p eval "document.getElementById('add').remove()" >/dev/null
out=$(p click "#add");                                                   check "a locator that no longer matches fails plainly"      "$out" 'No element matches #add'
out=$(p context page);                                                   miss  "… and is forgotten, not handed out again"            "$out" '#add'

# --- switching it off, and deleting it
p context off >/dev/null; p click "$(p snap | grep -E 'button "Delete"' | head -1 | grep -oE 'e[0-9]+' | head -1)" >/dev/null
out=$(p context page);                                                   miss  "with saving off nothing more is recorded"            "$out" 'text=Delete'
out=$(p context);                                                        check "… and the briefing says it is off"                   "$out" 'saving is OFF'
p context on >/dev/null
out=$(p context --projects);                                             check "the project is listed among those with context"      "$out" '/proj +2 notes, 1 page with 3 controls'
out=$(p context forget 1);                                               check "one note can be forgotten"                           "$out" 'forgot 1 note'
out=$(p context --delete);                                               check "--delete removes the saved context"                  "$out" 'deleted +/.*/\.pilot/context +1 note, 1 page with 3 controls, [0-9]+ log entries'
[ ! -e .pilot/context ] && echo "ok    … the folder is gone" || { echo "FAIL  .pilot/context still exists"; fail=1; }
[ -f "$KIT/kit.json" ] && echo "ok    … and the capture was not touched" || { echo "FAIL  the kit was deleted"; fail=1; }
out=$(p context);                                                        check "the briefing still finds the capture on disk"        "$out" 'kits +1 page'
                                                                         miss  "… with the notes and pages gone"                     "$out" 'notes|pages +1 page'
out=$(p context --projects);                                             check "… and the project is no longer listed"               "$out" 'no saved context anywhere'
"$PILOT" close --all >/dev/null 2>&1 || true; "$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
