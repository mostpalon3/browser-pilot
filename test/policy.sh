#!/usr/bin/env bash
# Policy test: a hardened page (strict Content-Security-Policy, Trusted Types, isolation headers) whose API refuses
# every cross-origin caller. Proves three things: the page's own policies do not stop pilot from reading, driving,
# cloning or simulating it; a server that says no to the browser's question (the CORS preflight) cannot stop a
# request that is answered in the browser; and a request that would really be sent is still refused, and never sent.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/policy.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/bin/pilot"; TMP="$(mktemp -d)"; SP=8955; U="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17595}" BROWSER_PILOT_NO_CONTEXT=1
unset PILOT_TAB PILOT_BROWSER
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$U/index.html" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0
check() { if echo "$2" | tr '\n' ' ' | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -8; fail=1; fi; }
miss()  { if echo "$2" | tr '\n' ' ' | grep -Eq "$3"; then echo "FAIL  $1"; echo "$2" | head -8; fail=1; else echo "ok    $1"; fi; }
p() { "$PILOT" "$@" 2>&1 || true; }
seen() { curl -s "$U/__strict"; }      # every request the refusing API received, preflights included
writes() { curl -s "$U/__writes"; }    # every request or socket frame that could have changed data

# --- the policies are real: without pilot's simulation they stop the page
out=$(curl -sI "$U/policy.html");                                        check "the page is served with a strict policy and Trusted Types" "$out" "content-security-policy: default-src 'none'.*require-trusted-types-for 'script'"
p open "$U/policy.html" --bg >/dev/null
out=$(p text "#plan");                                                   check "a cross-origin read the API does not allow is blocked"    "$out" 'plan: unknown'
p type "#card" "4242 4242 4242 4242" >/dev/null; p click "#pay" >/dev/null
out=$(p text "#out");                                                    check "a cross-origin write is blocked at the preflight"       "$out" 'Payment failed'
out=$(seen);                                                             check "… the API was asked and nothing else arrived"            "$out" '"OPTIONS","path":"/strict/payments"'
                                                                         miss  "… no write"                                              "$out" '"POST"'

# --- the page's own policies do not stop pilot
out=$(p snap);                                                           check "the page is read under its content policy"               "$out" 'button "Pay now".*button "Upgrade"'
out=$(p eval "document.querySelectorAll('button').length");              check "script runs in it"                                       "$out" '^4'
out=$(p clone --source-stack --out "$TMP/kit");                          check "it is cloned, and the copy matches the page"             "$out" 'mirror +(100\.00|99\.[0-9]+)%'

# --- under the simulation
curl -s "$U/__reset" >/dev/null; p reload >/dev/null
out=$(p sim on --reload --out "$TMP/simrec");                                                check "the simulation switches on"                              "$out" 'simulation ON'
p type "#card" "4242 4242 4242 4242" >/dev/null
out=$(p click "#upgrade");                                               check "a PUT is answered in the browser"                        "$out" 'sim #1 +PUT .*/strict/plan.*not sent, answered here'
out=$(p text "#out");                                                    check "… and the page got its answer"                           "$out" 'Upgraded: .*"plan":"pro"'
out=$(seen);                                                             miss  "… without even its preflight leaving the tab"            "$out" '/strict/plan'
out=$(p click "#pay");                                                   check "a POST the API refuses is answered in the browser all the same" "$out" 'sim #2 +POST .*/strict/payments.*not sent, answered here'
                                                                         check "… and the report says the real server refuses it"        "$out" 'the server itself does not allow this cross-origin request \(its preflight came back (403|with a network error)\)'
                                                                         check "… the page went on to its next screen"                   "$out" 'now at .*policy.html\?done='
out=$(p text "#app");                                                    check "… which shows what the answer said"                      "$out" 'Thank you.*Payment [0-9a-f]+ is'
out=$(p sim log 2);                                                      miss  "the card number is not in the log"                       "$out" '4242 4242'
out=$(writes);                                                           check "NOTHING that changes data reached the server"            "$out" '^\[\] *$'
out=$(seen);                                                             miss  "… the refused write was never sent"                      "$out" '"POST"|"PUT"'

# --- what would really be sent is still refused, exactly as without pilot
p goto "$U/policy.html" >/dev/null
out=$(p click "#orders");                                                check "a read the API refuses is not let through"               "$out" 'not sent.*the server does not allow this cross-origin request'
out=$(p text "#out");                                                    check "… the page sees the failure it would see for real"       "$out" 'Orders failed'
out=$(seen);                                                             check "… the API was asked"                                     "$out" '"OPTIONS","path":"/strict/orders"'
                                                                         miss  "… and did not receive the read it said no to"            "$out" '"GET","path":"/strict/orders"'
out=$(p text "#plan");                                                   check "a plain read without a CORS header stays unreadable"     "$out" 'plan: unknown'

# --- a rule answers such a read here, when the screen behind it is wanted
p sim rule 'GET /strict/orders' --body '{"orders":[{"id":1},{"id":2}]}' >/dev/null
out=$(p click "#orders"; p text "#out");                                 check "a rule answers the refused read in the browser"          "$out" 'Orders: 2'
p sim rule 'GET /strict/me' --body '{"plan":"pro"}' >/dev/null; p reload >/dev/null
out=$(p text "#plan");                                                   check "… and the read that had no CORS header"                  "$out" 'plan: pro'
out=$(seen);                                                             miss  "… still without the refused read being sent"             "$out" '"GET","path":"/strict/orders"'

# --- the part of the simulation that lives in the page works under the content policy and Trusted Types
out=$(p click "#notify"; sleep 1; p sim status);                         check "a socket frame is held"                                  "$out" '1 socket frame'
out=$(writes);                                                           check "… and did not reach the server"                          "$out" '^\[\] *$'
out=$(p sim status);                                                     check "status counts what was done about preflights"            "$out" 'cors +1 preflight of held requests answered here · [0-9]+ times? the server refused a preflight'

# --- switched off, the policies apply again
out=$(p sim off);                                                        check "the simulation switches off"                             "$out" 'simulation off'
p type "#card" "4242 4242 4242 4242" >/dev/null; p click "#pay" >/dev/null
out=$(p text "#out");                                                    check "afterwards the page is blocked again, as before"         "$out" 'Payment failed'
out=$(writes);                                                           check "… and still nothing was ever written"                    "$out" '^\[\] *$'
"$PILOT" close --all >/dev/null 2>&1 || true; "$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
