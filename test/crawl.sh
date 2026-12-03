#!/usr/bin/env bash
# What the site crawl does when things go wrong: asking a command for help, a connection that drops and comes back,
# one that does not, a caller that goes away, routes that redirect to a sign-in. Runs in a throwaway headless browser
# profile with its own daemon; your browser is not touched.
#   test/crawl.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8951; CTL="http://127.0.0.1:$((SP + 2))"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17587}" BROWSER_PILOT_NET_WAITS="2,3,3"
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/crawl-server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "http://127.0.0.1:$SP/" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -14; fail=1; fi; }
refute() { if echo "$2" | grep -Eq "$3"; then echo "FAIL  $1"; echo "$2" | head -14; fail=1; else echo "ok    $1"; fi; }
hits() { curl -s "$CTL/hits"; }
mkdir -p "$TMP/work" && cd "$TMP/work"

# 1. help for a command explains it and runs nothing
curl -s "$CTL/reset" >/dev/null
out=$("$PILOT" site --help 2>&1);                 check "site --help prints the site commands"      "$out" 'pilot site add SITE'
                                                  check "site --help says nothing was run"          "$out" 'Nothing was run'
out=$("$PILOT" help scaffold 2>&1);               check "help COMMAND works too"                    "$out" 'pilot scaffold SITE\|KIT'
sleep 1;                                          refute "no page was loaded by asking for help"    "$(hits)" '"/about"|"/shop'
[ ! -d "$TMP/work/.pilot" ] && echo "ok    help left no capture folder" || { echo "FAIL  help created a capture folder"; fail=1; }

# 2. a normal crawl: templates, sign-in redirects, files and actions
curl -s "$CTL/reset" >/dev/null
out=$("$PILOT" site "http://127.0.0.1:$SP/" --out "$TMP/a" 2>&1)
check "three routes are captured"                 "$out" 'routes +3 captured'
check "a middle path segment becomes a parameter" "$out" '/shop/:slug/details'
check "the sign-in route is reported as missing"  "$out" 'MISSING .*/account/orders .*redirect off-site'
check "skips are counted by cause"                "$out" 'skipped +[0-9]+: .*redirect off-site.*actions or files'
h=$(hits)
check "query variants of a redirecting route are loaded once" "$h" '"/account/orders":1[,}]'
refute "the third product page is not loaded"     "$h" '"/shop/mug/details"'
refute "logout is never loaded"                   "$h" '"/logout"'
refute "a sitemap archive is never loaded"        "$h" 'xml\.gz'
check "SITE.md names what is not in the capture"  "$(cat "$TMP/a/SITE.md")" 'found but are NOT in this capture'

# 3. the connection drops for a few seconds: the crawl waits and finishes
curl -s "$CTL/reset" >/dev/null; curl -s "$CTL/plan?after=1&ms=4000" >/dev/null
out=$("$PILOT" site "http://127.0.0.1:$SP/" --out "$TMP/b" 2>&1)
check "the crawl notices the connection is down"  "$out" 'connection looks down, trying again'
check "and still captures every route"            "$out" 'routes +3 captured'
refute "without a warning"                        "$out" '^WARNING'

# 4. the connection does not come back: stop, say so, lose nothing, resume later
curl -s "$CTL/reset" >/dev/null; curl -s "$CTL/plan?after=1&ms=0" >/dev/null
out=$("$PILOT" site "http://127.0.0.1:$SP/" --out "$TMP/c" 2>&1)
check "the first line is a warning"               "$(echo "$out" | grep -v '^\[' | grep -v '^ ' | head -1)" '^WARNING +the connection failed'
check "it tells how to resume"                    "$out" 'pilot site add .* --retry'
check "the error text is kept whole"              "$(cat "$TMP/c/site.json")" 'ERR_CONNECTION_REFUSED|ERR_EMPTY_RESPONSE|ERR_CONNECTION_RESET'
check "untried URLs are kept for later"           "$(node -e 'const s=require(process.argv[1]);console.log("left="+s.notVisited.length)' "$TMP/c/site.json")" 'left=[1-9]'
curl -s "$CTL/reset" >/dev/null
out=$("$PILOT" site add "$TMP/c" --retry 2>&1)
check "--retry completes the capture"             "$out" 'routes +3 captured'
refute "and the warning is gone"                  "$out" '^WARNING'

# 5. the caller goes away: the crawl stops instead of running on unseen
curl -s "$CTL/reset" >/dev/null
"$PILOT" site "http://127.0.0.1:$SP/" --out "$TMP/d" >/dev/null 2>&1 & CP=$!
sleep 2.5; kill -9 $CP 2>/dev/null || true; wait $CP 2>/dev/null || true
for i in $(seq 1 30); do grep -q 'cancelled' "$BROWSER_PILOT_HOME/daemon.log" && break; sleep 0.5; done
check "the daemon cancels the crawl"              "$(cat "$BROWSER_PILOT_HOME/daemon.log")" '\[site\] (cancelled|the caller disconnected)'
sleep 2; h1=$(hits); sleep 4; h2=$(hits)
[ "$h1" = "$h2" ] && echo "ok    no page is loaded after the cancel" || { echo "FAIL  pages were still loaded after the cancel"; echo "$h1"; echo "$h2"; fail=1; }
check "the log records the run"                   "$(cat "$BROWSER_PILOT_HOME/daemon.log")" '\[site\] start: site'

"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
