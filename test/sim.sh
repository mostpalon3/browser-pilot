#!/usr/bin/env bash
# Simulation test: walk a checkout that must not really happen and prove that nothing which changes data reached the
# server. The fixture server remembers every non-GET request and every WebSocket frame it receives.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/sim.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8947
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17587}" BROWSER_PILOT_NO_CONTEXT=1
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" "${WALK_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "http://127.0.0.1:$SP/shop.html" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -14; fail=1; fi; }
B="http://127.0.0.1:$SP"; sent() { curl -s "$B/__writes" | grep -o '"kind":"http"' | wc -l | tr -d ' '; }; frames() { curl -s "$B/__writes" | grep -c 'paying' || true; }
mkdir -p "$TMP/work" && cd "$TMP/work"

# ---- 1. a payment that is never sent, and the screen after it
out=$("$PILOT" sim on --reload 2>&1)
check "simulation covers the page and the provider frame"   "$out" 'covered +this page \+ 1 frame from other sites'
check "it learned the page's own requests"                  "$out" 'knows +[2-9] real answers'
"$PILOT" eval "fetch('/api/payments/8831').then(r=>r.json()).then(j=>j.id)" >/dev/null 2>&1      # the app shows an earlier payment
out=$("$PILOT" click '#pay' 2>&1)
check "the payment is answered in the browser"              "$out" 'POST /api/payments'
check "… shaped like a recorded payment, with a new id"     "$out" 'not sent, answered here → 200 · sibling: shaped like GET /api/payments/:id.*new id'
check "… and the page's reads of it are traced"             "$out" 'the page read: .*status'
check "the read of the invented id is answered here too"    "$out" 'the simulated object itself'
check "the app moved on to its confirmation screen"         "$("$PILOT" text '#result' 2>&1)" 'Payment confirmed'
check "the card number is not in the log"                   "$("$PILOT" sim log 1 2>&1)" '"number":"\[redacted\]"'
out=$("$PILOT" click '#viaframe' 2>&1);                     check "a write from the provider's frame is held"       "$out" 'provider/confirm +\[from an iframe\]'
out=$("$PILOT" click '#gql' 2>&1);                          check "a GraphQL mutation gets the fields it asks for"  "$out" 'mutation UpgradePlan.*|selection: exactly the fields'
                                                            check "… so the app shows its result"                   "$("$PILOT" text '#result' 2>&1)" 'Plan is now pro'
out=$("$PILOT" click 'text=Submit request' 2>&1);           check "a form post does not leave either"               "$out" 'POST /api/form'
sleep 0.5
check "NOTHING that changes data reached the server"        "writes=$(sent) frames=$(frames)" '^writes=0 frames=0$'
check "the websocket frame was held"                        "$("$PILOT" sim log --all 2>&1)" 'websocket frame'

# ---- 2. capture: the screen as a kit and as a state
out=$("$PILOT" clone --out "$TMP/kit" --no-check --source-stack 2>&1)
check "a kit captured under simulation says so"             "$out" 'sim +[0-9]+ requests? behind this screen'
check "… and marks simulated endpoints in its API map"      "$(cat "$TMP/kit/api/API.md")" 'simulated'
check "… with every answer's source"                        "$(cat "$TMP/kit/sim/SIM.md")" 'sibling: shaped like'

# ---- 3. UI behind a plan
"$PILOT" goto "$B/shop.html" >/dev/null 2>&1
out=$("$PILOT" sim flags 2>&1);                             check "plan field found, with the value the code wants" "$out" 'plan = "free" +code compares \.plan with: "pro"'
"$PILOT" sim rule 'GET /api/me' --set plan=pro >/dev/null 2>&1
out=$("$PILOT" reload 2>&1)
check "the real answer is changed on its way to the page"   "$out" 'answer changed → 200'
check "what the server refuses is reported, not invented"   "$out" 'refused by the server → 403'
check "the gated UI shows"                                  "$("$PILOT" text '#premium' 2>&1)" 'Reports'
"$PILOT" sim rule 'GET /api/reports' --body '{}' >/dev/null 2>&1
out=$("$PILOT" reload 2>&1);                                check "the page says which field it wanted"            "$out" 'looked for, not in the answer: rows'
out=$("$PILOT" sim values status 2>&1);                     check "values the code compares a field with"          "$out" '"succeeded"'

# ---- 4. a held write: the in-between state, then a state of the kit
"$PILOT" sim unrule all >/dev/null 2>&1; "$PILOT" goto "$B/shop.html" >/dev/null 2>&1
"$PILOT" sim rule 'POST /api/payments' --hold --set status=succeeded >/dev/null 2>&1
"$PILOT" click '#pay' >/dev/null 2>&1
check "a held write leaves the app waiting"                 "$("$PILOT" text '#pay' 2>&1)" 'Paying'
"$PILOT" sim release >/dev/null 2>&1; sleep 1
out=$("$PILOT" sim state "$TMP/kit" paid 2>&1);             check "what appeared is saved as a state of the kit"   "$out" 'state +.*/states/paid'
check "… with what it rests on"                             "$(cat "$TMP/kit/states/STATES.md")" 'simulated: `POST /api/payments` not sent'
"$PILOT" sim unrule all >/dev/null 2>&1; "$PILOT" goto "$B/shop.html" >/dev/null 2>&1
out=$("$PILOT" explore "$TMP/kit" --writes 2>&1);           check "explore --writes finds what each button leads to" "$out" 'found +[3-9]: .*sim-upgrade-plan'
check "still nothing reached the server"                    "writes=$(sent)" '^writes=0$'

# ---- 5. switching off, and being cut off
out=$("$PILOT" sim off 2>&1);                               check "off restores and reloads"                        "$out" 'the tab was reloaded and shows the live app again'
check "… and writes the flow as a walkthrough to click through" "$out" 'walkthrough +.*/Downloads/pilot/.*\.html'
out=$("$PILOT" sim variants "$TMP/kit" 2>&1)
check "loading, empty and error variants are captured"      "$out" '3 variants: loading-api-cart, empty-api-cart, error-api-cart'
"$PILOT" sim on >/dev/null 2>&1
"$PILOT" eval "setTimeout(() => document.getElementById('pay').click(), 1500); setTimeout(() => fetch('/api/late', { method: 'POST', body: 'x' }).catch(() => {}), 4000); 1" >/dev/null 2>&1
kill -9 "$("$PILOT" status | sed -n 's/.*pid \([0-9]*\).*/\1/p')"; sleep 8
check "daemon killed mid-simulation: the page sends nothing" "writes=$(sent)" '^writes=0$'
out=$("$PILOT" click '#pay' 2>&1); sleep 0.5
check "… and keeps refusing until it is reloaded"           "writes=$(sent) $("$PILOT" eval 'document.querySelector("[data-bp-overlay]") ? "banner" : "none"' 2>&1)" '^writes=0 banner$'
"$PILOT" reload >/dev/null 2>&1; "$PILOT" click '#pay' >/dev/null 2>&1; sleep 0.6
check "control: without the simulation the same click does reach the server" "writes=$(sent)" '^writes=[1-9]'

# ---- 6. requests let through on purpose, and what is not the page's doing
out=$("$PILOT" sim values accountType 2>&1);                check "values in a list kept in a constant are found"  "$out" '"CARD" +×1 +one of a list'
"$PILOT" eval "localStorage.setItem('bp-test', 'before'); 1" >/dev/null 2>&1
out=$("$PILOT" sim on 2>&1);                               check "sim on says the tab stays the target"           "$out" "target +this tab stays pilot's target"
check "… and that every action is kept for the walkthrough" "$out" 'steps +every action on this tab is kept with its screen'
"$PILOT" open "$B/index.html" --keep-target >/dev/null 2>&1      # another tab comes to the front, as when the user opens one
check "… and commands stay on it while another tab is active" "$("$PILOT" eval 'location.pathname' 2>&1)" '^/shop.html$'
"$PILOT" close --all >/dev/null 2>&1
"$PILOT" sim rule 're:/quotes/estimate$' --body '{"total":42}' >/dev/null 2>&1; w0=$(sent)
check "a rule's answer reaches a cross-origin request (its preflight is left alone)" "$("$PILOT" eval 'quote()' 2>&1)" '^200$'
check "… and that request was not sent"                     "writes=$(( $(sent) - w0 ))" '^writes=0$'
"$PILOT" eval 'notice()' >/dev/null 2>&1; sleep 1; out=$("$PILOT" sim log --all 2>&1)
check "a text method called on a JSON answer is named as the shape the page wanted" "$out" "the page used the answer as text, not as a JSON object \\(it called \\.replace on it\\): answer with text, pilot sim rule 'POST /api/notice'"
check "… and is not reported as a missing field"            "$(echo "$out" | grep -c 'looked for, not in the answer: replace')" '^0$'
"$PILOT" sim unrule all >/dev/null 2>&1
out=$("$PILOT" sim rule 're:/quotes/estimate$' --send-to-server 2>&1)
check "a send-to-server rule says what happens to storage"  "$out" 'pilot sim off --restore'
"$PILOT" eval "quote().then(() => localStorage.setItem('bp-test', 'changed'))" >/dev/null 2>&1; sleep 0.5
out=$("$PILOT" sim log --all 2>&1)
check "a long address keeps its end in the log"             "$out" 'POST localhost:[0-9]+/api/members/m+…m*\+11\+1/quotes/estimate'
check "… the request is sent on purpose"                    "$out" 'SENT to the server · rule [0-9]+'
check "… and no CORS preflight is logged"                   "preflights=$(echo "$out" | grep -c 'OPTIONS' || true)" '^preflights=0$'
check "one entry as JSON"                                   "$("$PILOT" sim log 1 --json 2>&1 | head -1)" '^\{$'
"$PILOT" eval "fetch('/api/held-test', { method: 'POST', body: 'x' }); console.error('Failed to load resource: net::ERR_BLOCKED_BY_CLIENT (https://ads.example.test/x)'); console.error('checkout broke'); 1" >/dev/null 2>&1; sleep 0.8
out=$("$PILOT" sim log --all 2>&1)
check "a real page error after a held write is shown"       "$out" 'page error right after: checkout broke'
check "… one from the browser's content blocker is not"     "blocked=$(echo "$out" | grep -c 'ERR_BLOCKED_BY_CLIENT' || true)" '^blocked=0$'
sleep 4.2     # past the window of the entry above
"$PILOT" eval "fetch('/api/held-test2', { method: 'POST', body: 'x' }); console.error('Failed to load resource: net::ERR_BLOCKED_BY_CLIENT (https://ads.example.test/y)'); console.error('Uncaught (in promise) AxiosError: Network Error'); 1" >/dev/null 2>&1; sleep 0.8
out=$("$PILOT" sim log --all 2>&1)
check "a network error then is not put on the answer before it" "$out" 'page error right after: Uncaught \(in promise\) AxiosError: Network Error \(a network failure, not this answer: the browser.s own blocker stopped https://ads.example.test/y then\)'
out=$("$PILOT" sim off 2>&1)
check "after a send, off leaves storage and says how not to" "$out" '1 request\(s\) were sent to the server on purpose.*pilot sim off --restore'
check "… so what the page stored stays"                     "$("$PILOT" eval "localStorage.getItem('bp-test')" 2>&1)" 'changed'
check "… and the target follows the active tab again"       "$("$PILOT" status 2>&1 | grep -c '^pinned' || true)" '^0$'
"$PILOT" eval "localStorage.setItem('bp-test', 'before'); 1" >/dev/null 2>&1
"$PILOT" sim on >/dev/null 2>&1; "$PILOT" sim rule 're:/quotes/estimate$' --send-to-server >/dev/null 2>&1
"$PILOT" eval "quote().then(() => localStorage.setItem('bp-test', 'changed'))" >/dev/null 2>&1; sleep 0.5
out=$("$PILOT" sim off --restore 2>&1)
check "off --restore puts storage back after a send"        "$out" 'restored [1-9][0-9]* storage keys? and'
check "… to what it was before"                             "$("$PILOT" eval "localStorage.getItem('bp-test')" 2>&1)" 'before'

# ---- 7. the walkthrough: what was done under the simulation, as one HTML file that is clicked through like the app
"$PILOT" goto "$B/shop.html" >/dev/null 2>&1
"$PILOT" sim on >/dev/null 2>&1; w7=$(sent)
"$PILOT" fill 'input[name=note]' '4242 4242 4242 4242' >/dev/null 2>&1
"$PILOT" click '#pay' >/dev/null 2>&1; sleep 0.5
out=$("$PILOT" sim walkthrough "card payment" 2>&1)
check "a walkthrough can be written while the simulation is on" "$out" 'walkthrough +.*/Downloads/pilot/127-0-0-1-[0-9]+-card-payment-[0-9-]+\.html'
check "… with each step and the screen the flow ended on"  "$out" '2 steps, 3 screens'
out=$("$PILOT" sim off --name checkout 2>&1)
check "sim off writes the walkthrough of the flow"          "$out" 'walkthrough +.*/Downloads/pilot/127-0-0-1-[0-9]+-checkout-[0-9-]+\.html'
file=$(echo "$out" | sed -n 's/^walkthrough *\(.*\.html\)$/\1/p')
check "it is in pilot's Downloads folder (here the isolated home's)" "$file" "^$BROWSER_PILOT_HOME/Downloads/pilot/"
check "the card number typed during the flow is not in it" "found=$(sed -E 's#data:[a-zA-Z0-9/.+-]+;base64,[A-Za-z0-9+/=]+##g' "$file" | grep -c '4242' || true)" '^found=0$'
check "each screen is embedded as the page's own HTML, not an image" "$(grep -c '\"html\":\"' "$file" || true)" '^1$'
check "… the step shows that a value was typed, hidden"    "$(grep -o 'Fill [^"]*' "$file" | head -1)" 'Fill .*••••'
WP=$((SP + 3))
node -e "const h=require('http'),f=require('fs'),p=require('path'),d=process.argv[1];h.createServer((q,r)=>{const x=p.join(d,decodeURIComponent(q.url.split('?')[0]));if(!x.startsWith(d)||!f.existsSync(x)||f.statSync(x).isDirectory()){r.writeHead(404);return r.end()}r.writeHead(200,{'content-type':'text/html; charset=utf-8'});f.createReadStream(x).pipe(r)}).listen(+process.argv[2],'127.0.0.1')" "$(dirname "$file")" $WP >/dev/null 2>&1 & WALK_PID=$!; disown $WALK_PID 2>/dev/null || true
sleep 0.5
"$PILOT" open "http://127.0.0.1:$WP/$(basename "$file")" >/dev/null 2>&1
check "the file opens on the first step"                    "$("$PILOT" text '.bar' 2>&1)" 'Step 1 of 2'
"$PILOT" click '[data-hot]' >/dev/null 2>&1
check "clicking the highlighted control goes on to the next screen" "$("$PILOT" text '.bar' 2>&1)" 'Step 2 of 2'
check "… which lists the requests that step set off"        "$("$PILOT" text '#reqs' 2>&1)" 'POST /api/payments · not sent, answered here'
"$PILOT" click '[data-hot]' >/dev/null 2>&1
check "the last screen is the one the flow ended on"        "$("$PILOT" text '.bar' 2>&1)" 'End of the flow'
check "nothing in it reached the server"                    "writes=$(( $(sent) - w7 ))" '^writes=0$'
"$PILOT" close --all >/dev/null 2>&1
"$PILOT" use active >/dev/null 2>&1     # the closed tab was the target: name the next one (pilot does not fall through by itself)

# ---- 8. sign-in upkeep, and a page that leaves its site while simulated
"$PILOT" goto "$B/shop.html" >/dev/null 2>&1
"$PILOT" eval "localStorage.setItem('bp-left', 'before'); 1" >/dev/null 2>&1
"$PILOT" sim on --no-walkthrough >/dev/null 2>&1; w8=$(sent)
out=$("$PILOT" eval "fetch('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: 'invented' }) }).then(r => 'answered ' + r.status, e => 'failed: ' + e.message)" 2>&1)
check "a sign-in renewal with nothing to answer it fails, as if offline" "$out" '^failed: '
check "… the log says so"                                   "$("$PILOT" sim log --all 2>&1 | tr '\n' ' ')" 'POST /oauth/token +not sent, failed here \(network error\) · sign-in upkeep'
check "… and it did not reach the server"                   "writes=$(( $(sent) - w8 ))" '^writes=0$'
"$PILOT" eval "localStorage.setItem('bp-left', 'changed'); 1" >/dev/null 2>&1
"$PILOT" goto "http://localhost:$SP/index.html" >/dev/null 2>&1
out=$("$PILOT" sim off --no-walkthrough 2>&1)
check "off takes a tab that left its site back there"      "$out" 'returned +the tab had gone to http://localhost:[0-9]+; it was taken back to http://127.0.0.1:[0-9]+'
check "… and puts that site's storage back"                 "$("$PILOT" eval "localStorage.getItem('bp-left')" 2>&1)" 'before'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
