#!/usr/bin/env bash
# RL environment test: `pilot rl` on two copies of a small invented app, an "original" and a "clone" with known
# differences (test/rl-server.mjs). A task is recorded on the original, graded on both, compared step by step (the
# original's side simulated: nothing reaches it), repeated for determinism with and without a reset and a fixed clock,
# exported as training data; the clone is checked for what an agent must not see and for numbers that disagree; the
# states and API of a hand-written capture are tried on the clone and on the original; seed data is made from it.
# Runs in a throwaway headless browser profile with its own daemon.
#   test/rl.sh            (RL_LOG=FILE also writes every output it checked to FILE)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; LP=8991; CP=8992
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17621}" BROWSER_PILOT_NO_CONTEXT=1
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${L_PID:-}" "${C_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/rl-server.mjs" $LP live >/dev/null 2>&1 & L_PID=$!; disown $L_PID 2>/dev/null || true
node "$ROOT/test/rl-server.mjs" $CP clone >/dev/null 2>&1 & C_PID=$!; disown $C_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "about:blank" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { [ -n "${RL_LOG:-}" ] && printf '== %s\n%s\n' "$1" "$2" >> "$RL_LOG"; if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -40; fail=1; fi; }
L="http://127.0.0.1:$LP"; C="http://127.0.0.1:$CP"
count() { curl -s "$1/api/campaigns" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).total))'; }
reset() { curl -s -X POST "$1/api/reset" >/dev/null; }
mkdir -p "$TMP/work" && cd "$TMP/work"

# ---- a capture of the original, written by hand (invented values): the campaigns page and the dashboard with its states
node - "$L" <<'EOF'
const fs = require('fs'), L = process.argv[2], w = (f, o) => { fs.mkdirSync(require('path').dirname(f), { recursive: true }); fs.writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o, null, 1)); };
const items = [['Welcome series', 'Email', 'active'], ['Win-back', 'Email', 'draft'], ['Flash promo', 'SMS', 'active']].map(([name, type, status], i) => ({ id: i + 1, name, type, status, owner_email: i === 2 ? 'lee.okafor@acmeco.io' : 'dana.whitlock@acmeco.io', created_at: `2025-0${i + 3}-02T10:00:00Z` }));
const k = 'clones/acme-campaigns';
w(k + '/kit.json', { url: L + '/campaigns', title: 'Campaigns · Acme Reviews', api: { calls: 3 } });
w(k + '/api/calls/001-GET-api-campaigns.json', { request: { method: 'GET', url: L + '/api/campaigns' }, response: { status: 200, body: { items, total: 3 } } });
w(k + '/api/calls/002-GET-api-me.json', { request: { method: 'GET', url: L + '/api/me' }, response: { status: 200, body: { email: 'dana.whitlock@acmeco.io', name: 'Dana Whitlock', plan: 'free' } } });
w(k + '/api/calls/003-GET-api-legacy-stats.json', { request: { method: 'GET', url: L + '/api/legacy-stats' }, response: { status: 200, body: { sent: 10 } } });
w(k + '/structure/a11y.txt', ['link "Dashboard"', 'link "Campaigns"', 'link "Reviews"', 'button "Account"', 'button "Notifications"', 'button "New campaign"', 'button "Archive all"'].join('\n') + '\n');
const d = 'clones/acme-dashboard';
w(d + '/kit.json', { url: L + '/', title: 'Acme Reviews' });
const st = (name, bname, added) => ({ name, origin: 'explore', url: L + '/', trigger: { action: 'click', role: 'button', name: bname }, added });
w(d + '/states/states.json', { url: L + '/', states: [st('account-menu', 'Account', ['Settings', 'Billing']), st('help-panel', 'Help', ['Contact support', 'Keyboard shortcuts', 'Status page']), st('notifications', 'Notifications', ['No new notifications']), st('filter-menu', 'Filter', ['Last 7 days', 'Last 30 days']), { name: 'after-save', origin: 'sim', added: ['Saved'] }] });
EOF
mkdir -p app/src && printf 'export const Banner = () => <div data-bp-id="n4">Hello Dana Whitlock</div>;\n// layout from .pilot/clones/acme-dashboard\n' > app/src/Banner.jsx

# ---- 1. record a task on the original
"$PILOT" open "$L/campaigns" >/dev/null 2>&1
out=$("$PILOT" rl task stop 2>&1 || true);                  check "stop without a task says how to start one"        "$out" 'No task is being recorded on this tab.*pilot rl task start'
out=$("$PILOT" rl task start "create a campaign" --instruction "Create an email campaign named Spring sale" 2>&1)
check "a task starts recording on the tab"                 "$out" 'recording task "create a campaign"'
"$PILOT" click 'text=New campaign' >/dev/null 2>&1
"$PILOT" fill 'label=Campaign name' 'Spring sale' >/dev/null 2>&1
"$PILOT" select 'label=Type' Email >/dev/null 2>&1
"$PILOT" click 'text=Save campaign' >/dev/null 2>&1
out=$("$PILOT" rl task stop 2>&1)
check "it keeps the steps and the request the task made"    "$out" 'task "create a campaign": 4 steps, 1 request that changes data'
check "… a request check with the plain fields only"        "$out" 'check +POST /campaigns|check +POST /api/campaigns \{"name":"Spring sale","type":"Email"\}'
check "… no timestamp or random id in it"                   "createdAt=$(echo "$out" | grep -c 'createdAt\|clientRef' || true)" '^createdAt=0$'
check "… where it ends (the id made general)"              "$out" 'check +ends at /campaigns/:id'
check "… and the confirmation it shows"                     "$out" 'check +shows "Campaign saved"'
check "… and the name it was given, not a part of another"  "$out" 'check +shows "Spring sale"'
T=.pilot/rl/tasks/create-a-campaign
check "TASK.md, task.json, grader.json and a screen per step" "$(cd $T && ls TASK.md task.json grader.json final.jpg steps/00-start.jpg steps/01-click.jpg steps/01-click.txt steps/02-fill.jpg steps/03-select.jpg steps/04-click.jpg 2>&1 | wc -l | tr -d ' ')" '^10$'
check "TASK.md carries the instruction for the agent"       "$(cat $T/TASK.md)" 'Instruction for the agent:\*\* Create an email campaign named Spring sale'
check "the task list shows it"                              "$("$PILOT" rl task list 2>&1)" 'create-a-campaign +4 steps · 5 checks'
"$PILOT" close >/dev/null 2>&1 || true
reset "$L"

# ---- 2. replay and grade: the original passes, the clone fails what it does differently
out=$("$PILOT" rl replay create-a-campaign --url "$L" 2>&1)
check "replayed on the original: full score"                "$out" 'score +1 \(5/5 checks\)'
reset "$L"
out=$("$PILOT" rl replay create-a-campaign --url "$C" 2>&1)
check "replayed on the clone: every step could be done"     "$(echo "$out" | grep -c ' ok  ' || true)" '^4$'
check "… the clone scores less"                             "$out" 'score +0\.6 \(3/5 checks\)'
check "… its request lacks a field the original sends"      "$out" 'FAIL request POST /api/campaigns · received POST /api/campaigns, but with \{"name":"Spring sale"\}'
check "… and its confirmation says something else"          "$out" 'FAIL text "Campaign saved" · "Campaign saved" was not on the screen'
before=$(count "$L")
out=$("$PILOT" rl replay create-a-campaign --sim --url "$L" 2>&1)
check "replay --sim on the original: graded"                "$out" 'score +1 \(5/5 checks\)'
check "… and nothing was sent"                              "$(echo "$out" | head -1) campaigns=$(count "$L") before=$before" 'simulated: nothing was sent\) campaigns=3 before=3$'
# a task recorded under pilot sim is not replayed for real on the origin it was recorded on
cp -R $T .pilot/rl/tasks/sim-task && node -e "const f='.pilot/rl/tasks/sim-task/task.json',j=require('./'+f);j.simulated=true;require('fs').writeFileSync(f,JSON.stringify(j))"
out=$("$PILOT" rl replay sim-task --url "$L" 2>&1 || true)
check "a simulated task is refused for real on its origin"  "$out" 'was recorded on http://127\.0\.0\.1:8991 under pilot sim.*add --sim to hold them'
out=$("$PILOT" rl determinism sim-task --url "$L/campaigns" --runs 2 2>&1 || true)
check "… by determinism too"                                "$out" 'was recorded on http://127\.0\.0\.1:8991 under pilot sim'
check "… and nothing reached it"                            "campaigns=$(count "$L")" '^campaigns=3$'
rm -rf .pilot/rl/tasks/sim-task
out=$("$PILOT" rl replay nope --url "$C" 2>&1 || true);     check "an unknown task says where tasks are"              "$out" 'No task "nope" in .pilot/rl/tasks'

# ---- 3. parity: both sides step by step; the original's side is simulated, so nothing reaches it
before=$(count "$L")
out=$("$PILOT" rl parity create-a-campaign --live "$L" --local "$C" 2>&1)
check "parity: steps compared, grader on each"              "$out" 'parity "create a campaign": 3/4 steps behave the same; 1 difference at the end · grader: original 1, clone 0\.6'
check "… the confirmation differs at the save step"         "$out" 'appeared on the original only: "Campaign saved"'
check "… the clone's body lacks a field"                    "$out" 'POST /api/campaigns body: missing on the clone type'
check "… a control disabled on the original is usable"      "$out" 'disabled on the original, usable on the clone: button "Export CSV"'
check "nothing reached the original during parity"          "campaigns=$(count "$L") before=$before" '^campaigns=3 before=3$'
dir=$(echo "$out" | sed -n 's/^report *\(.*\)\/REPORT\.md.*/\1/p')
out2=$("$PILOT" rl parity create-a-campaign --live "$C" --local "$L" 2>&1)
check "--live names the original (here the other way round)" "$out2" 'grader: original 0\.6, clone 1'
reset "$L"   # the other way round, the "clone" side was the original's server, run for real
check "PARITY report with a table of steps"                 "$(cat "$dir/REPORT.md")" '\| 4 \| click text=Save campaign|\| 4 \| click role=button\[name="Save campaign"\] \| \*\*no\*\*'

# ---- 4. determinism on the clone
out=$("$PILOT" rl determinism create-a-campaign --url "$C" --runs 2 2>&1)
check "without a reset the next run starts elsewhere"       "$out" 'determinism "create a campaign": 2 runs, [1-9][0-9]* differences? with a fixed clock'
check "… and it says why"                                   "$out" 'a number that changes'
out=$("$PILOT" rl determinism create-a-campaign --url "$C" --runs 2 --reset "curl -s -X POST $C/api/reset" 2>&1)
check "with a reset and a fixed clock: identical"           "$out" '2 runs, identical: every step, request and the final screen'
out=$("$PILOT" rl determinism create-a-campaign --url "$C" --runs 2 --reset "curl -s -X POST $C/api/reset" --no-freeze 2>&1)
check "without the fixed clock a timestamp differs"         "$out" 'createdAt: .*\(a time or date\)'
check "… and a random id, each with its own cause"         "$out" 'clientRef: .*\(a random id\)'
out=$("$PILOT" rl determinism create-a-campaign --url "$C" --runs 2 --reset "false" 2>&1 || true)
check "a failing reset command stops it"                    "$out" 'The reset command failed before run 1 \(exit status 1\)'

# ---- 5. export as training data
out=$("$PILOT" rl export create-a-campaign 2>&1)
check "export: one line per step and a done"                "$out" 'exported "create a campaign": 5 observation / action pairs'
f=.pilot/rl/datasets/create-a-campaign.jsonl
check "… each line an observation and an action"            "$(head -1 $f)" '"instruction":"Create an email campaign named Spring sale".*"observation":\{"url":"http://127\.0\.0\.1:8991/campaigns".*"snapshot":".*New campaign.*"action":\{"type":"click"'
check "… the typed value is kept"                           "$(sed -n 2p $f)" '"action":\{"type":"fill".*"value":"Spring sale"'
check "… the last one is done"                              "$(tail -1 $f)" '"action":\{"type":"done"\}'

# ---- 6. readiness check of the clone and of its code
reset "$C"
out=$("$PILOT" rl check "$C" --pages 5 --repo app 2>&1)
check "check: pages and code files, errors and warnings"    "$out" 'check http://127\.0\.0\.1:8992: 3 pages and 1 code file: [1-9][0-9]* errors, [1-9][0-9]* warnings'
check "… a link to another site"                            "$out" 'ERROR link out .*Help center.*help\.acme-reviews\.example\.org'
check "… a mailto link"                                     "$out" 'warn  link out .*mailto:support@acmeco\.io'
check "… a capture attribute on the page"                   "$out" 'ERROR capture attribute .*data-bp-'
check "… the signed-in person's email, from the capture"    "$out" 'ERROR captured personal data .*"dana\.whitlock@acmeco\.io" \(email of the signed-in account'
check "… a word that gives the reproduction away"           "$out" 'warn  reproduction word .*"Demo data"'
check "… and in the code: a name, an attribute, a path"     "$out" 'ERROR captured personal data +Banner\.jsx:1|ERROR captured personal data +src/Banner\.jsx:1'
check "… a capture path in the code"                        "$out" 'ERROR capture path +src/Banner\.jsx:2'
out=$("$PILOT" rl check "$L" --pages 5 2>&1)
check "the original has no links out or capture traces"     "$(echo "$out" | grep -cE 'link out|capture attribute|reproduction word' || true)" '^0$'

# ---- 7. consistency
out=$("$PILOT" rl consistency "$C" --pages 5 2>&1)
check "the clone's review count disagrees across pages"     "$out" '"Reviews": /: 41 · /reviews: 40|"Reviews": /reviews: 40 · /: 41'
check "… and only that"                                     "$out" '3 pages, [0-9]+ labelled numbers, 1 that differs between pages'
out=$("$PILOT" rl consistency "$L" --pages 5 2>&1)
check "the original's numbers agree"                        "$out" ', 0 that differ between pages'

# ---- 8. states coverage of the clone
out=$("$PILOT" rl states clones/acme-dashboard --local "$C" 2>&1)
check "states: tried, by outcome"                           "$out" '4 states of the original tried: 1 implemented, 1 partial, 1 missing, 1 without their trigger · 1 reached by simulation'
check "… the Filter button opens nothing"                   "$out" 'missing +/ · filter-menu'
check "… the Notifications button is not there"             "$out" 'no trigger +/ · notifications'
out=$("$PILOT" rl states clones/acme-dashboard --local "$L" 2>&1)
check "the original has all of them"                        "$out" '4 states of the original tried: 4 implemented'

# ---- 9. drift: the original against its capture, read-only
before=$(count "$L")
out=$("$PILOT" rl drift clones/acme-campaigns 2>&1)
check "drift: a field the API gained since the capture"     "$out" 'GET 127\.0\.0\.1:8991/api/campaigns: new fields: items\[\]\.channel'
check "… an endpoint not called any more"                   "$out" 'api/legacy-stats: not called any more'
check "… a control gone and one new"                        "$out" 'controls gone: .*button "Archive all"'
check "… and a new one"                                     "$out" 'new controls: .*button "Help"'
check "nothing was written to the original"                 "campaigns=$(count "$L") before=$before" '^campaigns=3 before=3$'

# ---- 10. seed data from the capture
out=$("$PILOT" rl seed clones/acme-campaigns --count 5 --seed 7 2>&1)
check "seed: lists found, records made"                     "$out" 'seed: 1 list, 5 made-up records each \(seed 7\)'
sf=$(ls .pilot/rl/seed/*.json | head -1)
check "5 records"                                           "$(node -e "console.log(require('./$sf').length)")" '^5$'
check "no captured name or email in them"                   "leaks=$(grep -cE 'Welcome series|Win-back|acmeco\.io|Dana' "$sf" || true)" '^leaks=0$'
check "emails are on a reserved domain"                     "$(cat "$sf")" '"owner_email": ?"[a-z.]+[0-9]*@example\.test"'
check "enumerations keep the original's values"             "$(node -e "console.log([...new Set(require('./$sf').map(r=>r.type))].every(t=>['Email','SMS'].includes(t)))")" '^true$'
check "SEED.md names the count to keep equal"              "$(cat .pilot/rl/seed/SEED.md)" 'reports `total` beside this list'
h1=$(shasum "$sf"); "$PILOT" rl seed clones/acme-campaigns --count 5 --seed 7 >/dev/null 2>&1
check "the same seed writes the same data"                  "$(shasum "$sf")" "^${h1%% *}"

# ---- 11. status and clean-up
out=$("$PILOT" rl 2>&1)
check "status: every step with its last result"             "$out" '✓ tasks +1: create-a-campaign'
check "… parity listed"                                     "$out" '✓ parity +create-a-campaign: 3/4 steps'

# ---- 12. a codebase that already is an RL environment (the template: grader/core.py, /api/v2/state, POST /api/grade)
E="$TMP/env"; mkdir -p "$E/grader/tasks/create-spring-sale" "$E/grader/tasks/always-pass" && cd "$E"
touch grader/core.py
for k in create-spring-sale always-pass; do printf 'def grader_fn(**kwargs):\n    return {"reward": 0, "metadata": {}}\n' > grader/tasks/$k/grader.py; done
echo '{"prompt": "Create an email campaign named Spring sale"}' > grader/tasks/create-spring-sale/task.json
printf '{"name":"acme-env","scripts":{"reset":"curl -s -X POST %s/api/reset"}}\n' "$C" > package.json
printf '# Rules\n\nAvoid implementation labels such as synthetic, harness, "this build", and "out of scope" on those surfaces.\n' > AGENTS.md
K=cGlsb3Q6dGVzdA==
reset "$C"
out=$("$PILOT" rl 2>&1 || true)
check "env: recognised, with its tasks, reset and words"    "$out" 'this project already is one \(grader/ with 2 tasks · reset: npm run reset · 4 forbidden words in its rules\)'
check "… and an audit order instead of a build path"        "$out" 'audit, in this order, before a push:'
out=$("$PILOT" rl check "$C" --pages 3 2>&1 || true)
check "without AUTH_KEY the API documentation is skipped"  "$out" 'openapi\.json answered 404: set AUTH_KEY'
out=$(AUTH_KEY=$K "$PILOT" rl check "$C" --pages 3 2>&1 || true)
check "the repository's own words are looked for"         "$out" 'env +4 words from the repository.s rules · API documentation checked'
check "… on the pages"                                     "$out" 'reproduction word .*"this build"'
check "… and in the API documentation"                     "$out" 'ERROR API docs word .*"harness"'
"$PILOT" open "$C/campaigns" >/dev/null 2>&1
out=$(AUTH_KEY=$K "$PILOT" rl task start "spring sale" --grade create-spring-sale 2>&1 || true)
check "recording reads the database first"                 "$out" 'database +read before the task \(2 tables'
check "… and the environment grader on the untouched state" "$out" 'env grader "create-spring-sale": 0 before the task'
"$PILOT" click 'text=New campaign' >/dev/null 2>&1
"$PILOT" fill 'label=Campaign name' 'Spring sale' >/dev/null 2>&1
"$PILOT" click 'text=Save campaign' >/dev/null 2>&1
out=$(AUTH_KEY=$K "$PILOT" rl task stop 2>&1 || true)
check "what the task changed in the database"              "$out" 'database +campaigns: 1 added · request_log: [0-9]+ added'
check "… becomes a state check (bookkeeping table left out)" "$out" 'check +db campaigns gets a row with \{"name":"Spring sale","type":"Email","status":"draft"\}'
check "… no check on the request log"                      "rlog=$(echo "$out" | grep -c 'check  db request_log' || true)" '^rlog=0$'
check "the env grader tells done from untouched"           "$out" 'env grader "create-spring-sale": 0 on the untouched state, 1 after the demonstration'
check "… and says so"                                      "$out" 'the grader tells the done task from the untouched state'
check "the instruction comes from the env task"            "$(cat .pilot/rl/tasks/spring-sale/TASK.md)" 'Instruction for the agent:\*\* Create an email campaign named Spring sale'
check "TASK.md suggests a graded replay from a fresh database" "$(cat .pilot/rl/tasks/spring-sale/TASK.md)" 'pilot rl replay spring-sale --url http://127\.0\.0\.1:8992 --grade create-spring-sale --reset "npm run reset"'
check "state-diff.json is written"                         "$(node -e "console.log(require('./.pilot/rl/tasks/spring-sale/state-diff.json').filter(d=>d.table==='campaigns').map(d=>d.op+':'+d.row.name).join())")" '^insert:Spring sale$'
"$PILOT" close >/dev/null 2>&1 || true
out=$(AUTH_KEY=$K "$PILOT" rl replay spring-sale --url "$C" --grade always-pass --reset "npm run reset" 2>&1 || true)
check "a grader that rewards the untouched state is flagged" "$out" 'WARNING it already rewards the state before anything was done'
check "… while the replay passes its own database check"   "$out" 'score +1 \(6/6 checks\)'
out=$(AUTH_KEY=$K "$PILOT" rl replay spring-sale --url "$C" --grade nope --reset "npm run reset" 2>&1 || true)
check "an unknown env task is named"                       "$out" 'env grader "nope": the environment has no task "nope"'
out=$("$PILOT" rl replay spring-sale --url "$C" 2>&1 || true)
check "without the key the database check is left out, not failed" "$out" 'score +1 \(5/5 checks; 1 database check left out: the database was not read\)'
check "… and the database line says why"                   "$out" 'database +not compared: .*/api/v2/state answered 404: it needs the environment.s key\. Set AUTH_KEY'
out=$(AUTH_KEY=$K "$PILOT" rl determinism spring-sale --url "$C" --runs 2 --reset "npm run reset" 2>&1 || true)
check "determinism compares the database too"              "$out" '2 runs, identical: every step, request, the database and the final screen'
out=$(AUTH_KEY=$K "$PILOT" rl determinism spring-sale --url "$C" --runs 2 2>&1 || true)
check "… without a reset the new row differs"              "$out" 'step db · database campaigns insert: id: [0-9]+ · [0-9]+ \(a number that changes\)'
check "… and it names the environment's own reset"         "$out" 'hint +this environment resets with `npm run reset`'
out=$(AUTH_KEY=$K "$PILOT" rl 2>&1 || true)
check "status: the grader check is listed"                 "$out" '✓ grader check +[a-z-]+: '
cd "$TMP/work"
check "pilot's tabs are all closed again"                   "$("$PILOT" tabs --mine 2>&1)" 'pilot has no tabs of its own open'

[ $fail = 0 ] && echo "ALL RL TESTS PASSED" || { echo "SOME RL TESTS FAILED"; exit 1; }
