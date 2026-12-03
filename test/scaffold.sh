#!/usr/bin/env bash
# Whole-site test: capture every route of the fixture site, generate code for it, and check the result against the
# captures. Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/scaffold.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17583}" BROWSER_PILOT_NO_CONTEXT=1
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
(cd "$ROOT/test/fixture" && exec python3 -m http.server 8943 --bind 127.0.0.1 >/dev/null 2>&1) & SITE_PID=$!
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "http://127.0.0.1:8943/" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -12; fail=1; fi; }
mkdir -p "$TMP/work" && cd "$TMP/work"

out=$("$PILOT" site --states --out "$TMP/site" 2>&1)
check "all three routes are captured"            "$out" 'routes +3 captured'
check "each page rebuilds from element styles"   "$out" '/pricing\.html +mirror (100\.00|99\.[5-9][0-9]?)% +scaffold (100\.00|99\.[0-9]+)%'
check "API traffic is recorded per route"        "$out" '1 endpoints'
check "a hidden state is found"                  "$out" '1 states'

out=$("$PILOT" scaffold "$TMP/site" 2>&1)
check "static scaffold is written"               "$out" 'target +static HTML \+ CSS'
check "one file per route"                       "$(ls "$TMP/site/scaffold/site" "$TMP/site/scaffold/site/pricing.html" 2>&1)" 'index\.html'
out=$("$PILOT" site verify "$TMP/site" 2>&1)
check "every static route passes"                "$out" 'coverage 3/3 routes pass'
# the static output is meant to be edited by hand: names that say what an element is, repeated colours as variables
home="$(cat "$TMP/site/scaffold/site/index.html")"; css="$(cat "$TMP/site/scaffold/site/site.css")"
check "static class names say what the element is" "$home" 'class="[a-z0-9-]+__(link|button|title|heading|text|item|box)[a-z0-9-]*"'
if echo "$home" | grep -Eq 'class="c[0-9a-f]{7}[ "]'; then echo "FAIL  no hashed class name is left in the page"; fail=1; else echo "ok    no hashed class name is left in the page"; fi
check "a colour used by several rules is a variable" "$css" ':root\{--color-1:[^;}]+'
check "… and the rules use it"                   "$css" 'var\(--color-1\)'
"$PILOT" scaffold "$TMP/site" --static --hashed-classes --out "$TMP/hashed" >/dev/null 2>&1 || true
check "--hashed-classes keeps the short names"   "$(cat "$TMP/hashed/index.html" 2>&1)" 'class="c[0-9a-f]{7}[ "]'

# a React + Tailwind codebase: files land in its layout, in its styling system
APP="$TMP/app"; mkdir -p "$APP/app" "$APP/components/ui" "$APP/public"
printf '{"name":"app","dependencies":{"next":"15.0.0","react":"19.0.0"},"devDependencies":{"tailwindcss":"4.0.0","typescript":"5.5.4"}}' > "$APP/package.json"
printf '{"compilerOptions":{"paths":{"@/*":["./*"]}}}' > "$APP/tsconfig.json"
printf '@import "tailwindcss";\n@theme {\n  --color-brand: #4f46e5;\n}\n' > "$APP/app/globals.css"
printf 'export default function Page() { return null; }\n' > "$APP/app/page.tsx"
out=$(cd "$APP" && "$PILOT" scaffold "$TMP/site" 2>&1)
check "targets Next.js + Tailwind + TypeScript"  "$out" 'target +Next\.js App Router · Tailwind classes · TypeScript'
check "an existing page is not overwritten"      "$out" 'CONFLICT 1 existing'
check "shared sections are written once"         "$out" 'shared +.*HeaderTop'
feat="$(cat "$APP/components/Home/Features.tsx" 2>/dev/null || true)"
check "repeated cards become one template"       "$feat" 'featuresItems\.map\('
check "breakpoints become min-width variants"    "$feat" 'min-\[701px\]:grid-cols'
check "theme tokens are used for colours"        "$(cat "$APP/components/ui/HeaderTop.tsx" 2>/dev/null || true)" 'hover:text-brand|text-brand'
out=$(cd "$APP" && "$PILOT" scaffold "$TMP/site" --force 2>&1)
check "--force replaces the placeholder page"    "$(cat "$APP/app/page.tsx")" 'export default function HomePage'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
