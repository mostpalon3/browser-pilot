#!/usr/bin/env bash
# Deep form flows: a four-step wizard is driven from the first field to the confirmation, and what the server received
# is compared, value for value, with what was typed. Covers nested fieldsets, a radio that reveals a nested group, a
# select that fills another, validation messages, repeatable rows, a listbox that is not a <select> (by mouse and by
# keyboard), date and slider fields, a form inside a same-origin iframe, a field in a shadow root, a dialog with its
# own form, a file, a contenteditable, going back and forward, and the same submit under a simulation.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/forms.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8967; B="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17597}" BROWSER_PILOT_NO_CONTEXT=1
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
fail=0; check() { if echo "$2" | grep -Eq -- "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -14; fail=1; fi; }
refute() { if echo "$2" | grep -Eq -- "$3"; then echo "FAIL  $1"; echo "$2" | head -14; fail=1; else echo "ok    $1"; fi; }
p() { "$PILOT" "$@" 2>&1 || true; }
NEXT='role=button[name="Next"]'; BACK='role=button[name="Back"]'
printf 'invented identity document\n' > "$TMP/id-card.txt"

# what the server must end up with: exactly what is typed below, nothing else
WANT='{"fullName":"Mira Okonkwo-Lindqvist","email":"mira@example.test","accountType":"business","company":"Lindqvist & Okonkwo B.V.","taxId":"NL-1234567","country":"nl","province":"Utrecht","members":[{"name":"Mira Okonkwo-Lindqvist","relation":"Adult"},{"name":"Teun Lindqvist","relation":"Child"}],"plan":"Family Premium","startDate":"2027-03-15","interests":["pool","classes"],"visits":5,"address":{"street":"Vlinderstraat 12","postcode":"3511 AB","city":"Utrecht"},"phone":"+31 600 000 123","emergencyContact":{"name":"Joris Okonkwo","relation":"Partner"},"idDoc":{"name":"id-card.txt","size":27},"notes":"Prefers morning sessions."}'
# "same" when the one recorded POST to /api/apply has exactly that body (key order aside)
compare() { curl -s "$B/__received" | node -e 'let s="";process.stdin.on("data",(c)=>s+=c).on("end",()=>{const got=JSON.parse(s),want=JSON.parse(process.argv[1]);const norm=(v)=>Array.isArray(v)?v.map(norm):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map((k)=>[k,norm(v[k])])):v;const posts=got.filter((r)=>r.path==="/api/apply");if(posts.length!==1){console.log("posts: "+posts.length);return;}const a=JSON.stringify(norm(posts[0].body)),b=JSON.stringify(norm(want));console.log(a===b?"same":"different\n got  "+a+"\n want "+b);});' "$1"; }

# ---- step 1: nested fieldsets, a conditional group, dependent selects, validation -----------------------------------
out=$(p snap)
check "the first step's fields are listed with their labels"   "$out" 'e[0-9]+ textbox "Full name"'
check "a disabled select is marked"                             "$out" 'combobox "Province".*\[disabled\]'
out=$(p click "$NEXT")
check "an empty step shows its messages"                        "$out" 'Enter your full name'
check "… and does not move on"                                  "$(p snap)" 'textbox "Full name"'
p fill label="Full name" "Mira Okonkwo-Lindqvist" >/dev/null
out=$(p fill label=Email "not-an-email"); p click "$NEXT" >/dev/null
check "a wrong value keeps the step, with the field's message"  "$(p text)" 'Enter a valid email address'
p fill label=Email "mira@example.test" >/dev/null
out=$(p check label=Business)
check "a radio reveals the nested group"                        "$out" 'appeared: fieldset.*Business details'
p fill label="Company name" "Lindqvist & Okonkwo B.V." >/dev/null
p fill label="Tax ID" "NL-1234567" >/dev/null
out=$(p select label=Country Netherlands)
check "choosing a country fills the provinces"                  "$out" 'new text: .*Utrecht'
out=$(p select label=Province Utrecht)
check "the dependent select takes its value"                    "$out" 'selected e[0-9]+ combobox "Province" = "Utrecht"'
out=$(p click "$NEXT")
check "step 2 opens"                                            "$out" 'appeared: section.*Household'

# ---- step 2: repeatable rows, a custom listbox, date, checkboxes, slider ----------------------------------------------
p fill label="Member 1 name" "Mira Okonkwo-Lindqvist" >/dev/null; p select label="Member 1 relation" Adult >/dev/null
out=$(p click text="Add another member")
check "a row is added"                                          "$out" 'appeared: div.*Member 2 name'
p fill label="Member 2 name" "Teun Lindqvist" >/dev/null; p select label="Member 2 relation" Child >/dev/null
p click text="Add another member" >/dev/null; p fill label="Member 3 name" "Someone Else" >/dev/null
out=$(p click 'role=button[name="Remove member 3"]')
check "a row is removed"                                        "$out" 'gone: .*Member 3 name'
out=$(p type label=Plan "fam")
check "typing opens the listbox with the matches"               "$out" 'appeared: ul\[listbox\].*Family Plus Family Premium'
out=$(p click 'role=option[name="Family Plus"]')
check "an option is picked with the mouse"                      "$(p eval 'document.querySelector("#plan").value')" 'Family Plus'
p fill label=Plan "prem" >/dev/null; p press ArrowDown >/dev/null; p press Enter >/dev/null
check "… and replaced with the keyboard"                        "$(p eval 'document.querySelector("#plan").value')" 'Family Premium'
out=$(p fill label="Start date" "15/03/2027")
check "a date in the wrong form is refused, with the form it takes" "$out" 'takes a date as YYYY-MM-DD'
out=$(p fill label="Start date" "2027-03-15")
check "a date field is set"                                     "$out" 'set e[0-9]+ textbox "Start date" = "2027-03-15"'
p check label=Pool >/dev/null; p check label=Gym >/dev/null; p check label=Classes >/dev/null; p uncheck label=Gym >/dev/null
out=$(p fill 'role=slider' 9)
check "a slider refuses a value outside its range"              "$out" 'takes a number from 1 to 7'
out=$(p fill 'role=slider' 5)
check "a slider is set to the value asked for"                  "$out" 'set e[0-9]+ slider .* = "5"'
check "… and the page heard the change"                         "$(p eval 'document.querySelector("#visitsOut").textContent')" '^5$'
out=$(p click "$NEXT")
check "step 3 opens"                                            "$out" 'appeared: section.*Contact'

# ---- step 3: iframe form, shadow root, dialog form, file, contenteditable ---------------------------------------------
out=$(p snap)
check "the frame's fields are listed under the frame"           "$out" 'iframe "Postal address"'
check "… with refs of their own"                                "$out" 'e[0-9]+ textbox "Street and number"'
check "a field inside a shadow root is listed"                  "$out" 'e[0-9]+ textbox "Mobile number"'
out=$(p click "$NEXT")
check "the step asks for the address saved in the frame"        "$(p text)" 'Save the postal address in the frame'
out=$(p fill label="Street and number" "Vlinderstraat 12")
check "typing reaches a field inside the frame"                 "$out" 'now "Vlinderstraat 12"'
p fill label=Postcode "3511 AB" >/dev/null; p fill label=City "Utrecht" >/dev/null
out=$(p click 'role=button[name="Save address"]')
check "the frame's own answer is reported"                      "$out" 'new text: .*Address saved'
out=$(p fill label="Mobile number" "+31 600 000 123")
check "typing reaches a field inside the shadow root"           "$out" 'now "\+31 600 000 123"'
out=$(p click text="Add emergency contact")
check "the dialog opens"                                        "$out" 'dialog open: "Emergency contact"'
out=$(p click 'role=button[name="Save contact"]')
check "the dialog's own form validates"                         "$(p text '#contactDialog')" 'Enter a name and choose a relationship'
p fill label="Contact name" "Joris Okonkwo" >/dev/null; p select label=Relationship Partner >/dev/null
out=$(p click 'role=button[name="Save contact"]')
check "the dialog's result lands on the page"                   "$out" 'Joris Okonkwo \(Partner\)'
out=$(p upload label="Proof of identity" "$TMP/id-card.txt")
check "a file is attached"                                      "$out" 'chose id-card\.txt .* holds 1 file'
out=$(p type label=Notes "Prefers morning sessions.")
check "a contenteditable is typed into"                         "$out" 'now "Prefers morning sessions\."'

# ---- back and forward keep everything, then review and submit ---------------------------------------------------------
p click "$BACK" >/dev/null; p click "$BACK" >/dev/null
check "going back shows the first step with its values"         "$(p snap)" 'textbox "Full name" value="Mira Okonkwo-Lindqvist"'
p click "$NEXT" >/dev/null; p click "$NEXT" >/dev/null
out=$(p click "$NEXT")
check "the review lists what was entered"                       "$out" 'appeared: section.*Review Name Mira Okonkwo-Lindqvist'
rev=$(p text)
check "… including what came from the frame"                    "$rev" 'Vlinderstraat 12, 3511 AB, Utrecht'
check "… the dialog"                                            "$rev" 'Joris Okonkwo \(Partner\)'
check "… and the shadow root"                                   "$rev" '\+31 600 000 123'
out=$(p click 'role=button[name="Submit application"]')
check "submitting without the consent box is stopped"           "$out" 'Confirm before submitting'
check "… and nothing was sent"                                  "$(curl -s "$B/__received")" '^\[\]$'
p check 'label=I confirm these details are correct' >/dev/null

# under a simulation the submit is answered in the browser: the confirmation shows, the server hears nothing
out=$(p sim on)
check "the simulation switches on"                              "$out" '^simulation ON'
out=$(p click 'role=button[name="Submit application"]')
check "the submit is held"                                      "$out" 'POST /api/apply'
check "… and answered here"                                     "$out" 'not sent, answered here'
check "… while the server received nothing"                     "$(curl -s "$B/__received")" '^\[\]$'
p sim rule 'POST /api/apply' --body '{"reference":"APP-SIM","plan":"Family Premium","members":2}' >/dev/null
p sim off >/dev/null

# the real submit: sim off reloaded the page, so the flow is run once more, start to end, and the payload compared
run() {
  p goto "$B/" >/dev/null
  p fill label="Full name" "Mira Okonkwo-Lindqvist" >/dev/null; p fill label=Email "mira@example.test" >/dev/null; p check label=Business >/dev/null
  p fill label="Company name" "Lindqvist & Okonkwo B.V." >/dev/null; p fill label="Tax ID" "NL-1234567" >/dev/null
  p select label=Country Netherlands >/dev/null; p select label=Province Utrecht >/dev/null; p click "$NEXT" >/dev/null
  p fill label="Member 1 name" "Mira Okonkwo-Lindqvist" >/dev/null; p select label="Member 1 relation" Adult >/dev/null
  p click text="Add another member" >/dev/null; p fill label="Member 2 name" "Teun Lindqvist" >/dev/null; p select label="Member 2 relation" Child >/dev/null
  p type label=Plan "prem" >/dev/null; p press ArrowDown >/dev/null; p press Enter >/dev/null
  p fill label="Start date" "2027-03-15" >/dev/null; p check label=Pool >/dev/null; p check label=Classes >/dev/null; p fill 'role=slider' 5 >/dev/null; p click "$NEXT" >/dev/null
  p fill label="Street and number" "Vlinderstraat 12" >/dev/null; p fill label=Postcode "3511 AB" >/dev/null; p fill label=City "Utrecht" >/dev/null; p click 'role=button[name="Save address"]' >/dev/null
  p fill label="Mobile number" "+31 600 000 123" >/dev/null
  p click text="Add emergency contact" >/dev/null; p fill label="Contact name" "Joris Okonkwo" >/dev/null; p select label=Relationship Partner >/dev/null; p click 'role=button[name="Save contact"]' >/dev/null
  p upload label="Proof of identity" "$TMP/id-card.txt" >/dev/null; p type label=Notes "Prefers morning sessions." >/dev/null; p click "$NEXT" >/dev/null
  p check 'label=I confirm these details are correct' >/dev/null
}
curl -s -X POST "$B/__reset" >/dev/null
run
out=$(p click 'role=button[name="Submit application"]')
check "the confirmation shows the server's reference"           "$out" 'Application received Your reference is APP-1001'
check "the server received exactly what was typed"              "$(compare "$WANT")" '^same$'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
