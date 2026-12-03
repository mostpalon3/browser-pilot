#!/usr/bin/env bash
# Form flows, part by part: the wizard of test/forms-server.mjs is captured as a flow spec under a simulation (fields
# and their nesting, what each choice changes, the messages shown for empty and wrong values, the way through, the
# request the submit made), and that spec is then checked against the same wizard built wrong in six ways. Each wrong
# build has to fail at the right part, for the right reason, and the unchanged one has to pass. The server must hear
# nothing at any point: the capture ends with a submit, and every check submits too.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/flow.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8973; B="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17603}" BROWSER_PILOT_NO_CONTEXT=1
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/forms-server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$B/" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq -- "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -18; fail=1; fi; }
refute() { if echo "$2" | grep -Eq -- "$3"; then echo "FAIL  $1"; echo "$2" | head -18; fail=1; else echo "ok    $1"; fi; }
p() { "$PILOT" "$@" 2>&1 || true; }
NEXT='role=button[name="Next"]'; SPEC="$TMP/spec"
printf 'invented identity document\n' > "$TMP/id-card.txt"
mkdir -p "$TMP/work" && cd "$TMP/work"

# ---- capture ----------------------------------------------------------------------------------------------------------
p goto "$B/" >/dev/null
out=$(p flow start "Membership application" --out "$SPEC")
check "a capture is refused while nothing holds the submit"       "$out" 'Switch on `pilot sim on` first'
p sim on >/dev/null
p sim rule 'POST /api/apply' --body '{"reference":"APP-SIM","plan":"Family Premium","members":2}' >/dev/null
out=$(p flow start "Membership application" --out "$SPEC")
check "the capture starts under the simulation"                    "$out" '^capturing "Membership application"'

out=$(p flow part "Applicant" --next Next)
check "part 1: fields are listed inside their groups"              "$out" '    - Account type'
check "… a nested group's fields under it"                         "$out" '      - radio "Business"'
check "… a radio that reveals a nested group is found"             "$out" 'when "Business" → chosen: shows "Company name", "Tax ID"'
check "… a select that fills another is found, per choice"         "$out" 'when "Country" → Portugal: "Province" offers 3 choices · "Province" available'
check "… the messages of an empty part are recorded"               "$out" '"Next" with nothing filled in: stays, 4 messages'
check "… and what a wrong e-mail address gets"                     "$out" '"Email" = "abc" → "Enter a valid email address"'
check "the probing put every choice back"                          "$(p snap)" 'radio "Personal" \[checked\]'
refute "… and left no revealed field behind"                       "$(p snap)" 'Company name'
out=$(p flow try label="Tax ID" "12345")
check "a field that is not showing cannot be tried"                "$out" 'is not a field of this part'
p fill label="Full name" "Mira Okonkwo-Lindqvist" >/dev/null; p fill label=Email "mira@example.test" >/dev/null; p check label=Business >/dev/null
out=$(p flow try label="Tax ID" "12345")
check "a rule is recorded from what the page says, not guessed"    "$out" '"Tax ID" = "12345" → "Tax ID looks like AA-0000000"'
p fill label="Company name" "Lindqvist & Okonkwo B.V." >/dev/null; p fill label="Tax ID" "NL-1234567" >/dev/null
p select label=Country Netherlands >/dev/null; p select label=Province Utrecht >/dev/null; p click "$NEXT" >/dev/null

out=$(p flow part "Household" --next Next)
check "part 2: a custom listbox, a date and a slider are fields"   "$out" 'combobox "Plan".*
.*date "Start date" · required'
check "… with the slider's range"                                  "$out" 'slider "Visits per week: 2" · starts as "2" · min=1 max=7'
p fill label="Member 1 name" "Mira Okonkwo-Lindqvist" >/dev/null; p select label="Member 1 relation" Adult >/dev/null
p click text="Add another member" >/dev/null; p fill label="Member 2 name" "Teun Lindqvist" >/dev/null; p select label="Member 2 relation" Child >/dev/null
p type label=Plan "prem" >/dev/null; p click 'role=option[name="Family Premium"]' >/dev/null
p fill label="Start date" "2027-03-15" >/dev/null; p check label=Pool >/dev/null; p check label=Classes >/dev/null; p fill 'role=slider' 5 >/dev/null; p click "$NEXT" >/dev/null

out=$(p flow part "Contact" --next Next)
check "part 3: fields inside the frame are nested under it"        "$out" '    - frame: Postal address
      - textbox "Street and number" · required'
check "… and the shadow-root field is one of the part's fields"    "$out" 'tel "Mobile number"'
p fill label="Street and number" "Vlinderstraat 12" >/dev/null; p fill label=Postcode "3511 AB" >/dev/null; p fill label=City "Utrecht" >/dev/null; p click 'role=button[name="Save address"]' >/dev/null
out=$(p flow try label="Mobile number" "0600")
check "a message is tied to its own field, not to a neighbour"     "$out" '"Mobile number" = "0600" → "Enter a mobile number starting with \+"$'
p fill label="Mobile number" "+31 600 000 123" >/dev/null
p click text="Add emergency contact" >/dev/null; p fill label="Contact name" "Joris Okonkwo" >/dev/null; p select label=Relationship Partner >/dev/null; p click 'role=button[name="Save contact"]' >/dev/null
p upload label="Proof of identity" "$TMP/id-card.txt" >/dev/null; p type label=Notes "Prefers morning sessions." >/dev/null; p click "$NEXT" >/dev/null

p flow part "Review" --next "Submit application" >/dev/null
p check 'label=I confirm these details are correct' >/dev/null
out=$(p flow end --submit "Submit application")
check "the capture is written with its four parts"                 "$out" 'part 4  Review'
check "the submit's request is recorded, held by the simulation"   "$out" 'request  POST /api/apply  ·  held by the simulation'
check "… with its values traced to what was entered"               "$out" '23/25 values traced to an entry'
check "the server received nothing during the capture"             "$(curl -s "$B/__received")" '^\[\]$'
p sim off >/dev/null

idx=$(cat "$SPEC/FLOWSPEC.md"); p1=$(cat "$SPEC/parts/01-applicant.md"); p3=$(cat "$SPEC/parts/03-contact.md")
check "the index maps a request field to the entry it came from"   "$idx" '\| `address.street` \| `"Vlinderstraat 12"` \| "Street and number" \(part 3\) \|'
check "… and says when a value was not entered by anyone"          "$idx" '\| `idDoc.size` \| `27` \| not something that was typed or chosen'
check "… and that the answer shown was the simulation.s"           "$idx" 'The answer to the request was the simulation.s'
check "a part file holds the way through, in order"                "$p1" '^3\. choose radio "Business"$'
check "… the rule that was tried"                                  "$p1" '"Tax ID" = "12345" → "Tax ID looks like AA-0000000"'
check "… and what was not observed, as not known"                  "$p1" 'Which values these fields refuse beyond being empty: "Full name"'
check "a file that was attached travels with the spec"             "$(ls "$SPEC/files")" 'id-card.txt'
check "the dialog's own form is part of the way through"           "$p3" 'enter "Joris Okonkwo" in "Contact name"'

# ---- check: the unchanged wizard passes, each wrong build fails where it is wrong -----------------------------------
out=$(p flow check "$SPEC" "$B/rebuild/good")
check "the same form passes, every part"                           "$out" 'ok +part 3  Contact  ·  fields 6/6 · messages 5/5 · way through 12/12'
check "… and the request"                                          "$out" 'ok +request  POST /api/apply  ·  the same 25 values'
check "… PASS"                                                     "$out" 'result  PASS: every part and the request behave as on the original'
out=$(p flow check "$SPEC" "$B/rebuild/message")
check "a reworded message fails its part"                          "$out" 'FAIL  part 1 .*messages 4/6'
check "… with both wordings"                                       "$out" 'the original says "Enter a valid email address", the rebuild says "Invalid email"'
check "… and points at the part file"                              "$out" 'parts/01-applicant.md'
out=$(p flow check "$SPEC" "$B/rebuild/nesting")
check "a group that lost its fieldset is a nesting difference"     "$out" 'choice: "Business" → chosen: shows textbox "Company name" nested in "Applicant" > "Account type", the original.s in "Applicant" > "Account type" > "Business details"'
out=$(p flow check "$SPEC" "$B/rebuild/choices")
check "a dependent list with other choices is reported"            "$out" '"Province" then offers Choose… \| Drenthe \| Utrecht, the original Choose… \| Drenthe \| Gelderland \| Utrecht'
out=$(p flow check "$SPEC" "$B/rebuild/missing")
check "a missing field is named with its group"                    "$out" 'FAIL  part 2 .*
 +field: missing: checkbox "Gym" \(in "Household" > "Interests"\)'
out=$(p flow check "$SPEC" "$B/rebuild/skips")
check "a part that lets an empty form through is caught"           "$out" 'pressing "Next" with nothing filled in moves on; the original stays and shows 3 messages'
check "… and later parts are said not to be reached"               "$out" '2 parts were not reached'
out=$(p flow check "$SPEC" "$B/rebuild/payload")
check "a form that looks and behaves right can still send wrong"   "$out" 'ok +part 4  Review'
check "… a renamed field"                                          "$out" '`fullName` is missing \(the original sends "Mira Okonkwo-Lindqvist"\)'
check "… a wrong type"                                             "$out" '`visits` is "5", the original sends 5'
check "… FAIL"                                                     "$out" 'result  FAIL'
out=$(p flow check "$SPEC" "$B/rebuild/message" --part 2)
check "--part N checks that part and only replays the ones before" "$out" 'ok +part 1  Applicant  ·  way through 8/8  \(replayed to reach the part asked for\)'
check "… and says what to build next"                              "$out" 'PASS for part 2\. Next: build part 3 \(Contact\)'
check "the server received nothing during any check"               "$(curl -s "$B/__received")" '^\[\]$'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
