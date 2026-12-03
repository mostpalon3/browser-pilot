#!/usr/bin/env bash
# The generated page has to look right and behave: every construct that used to come out wrong, and every kind of
# hidden state (a menu the script inserts, a hover menu, a dialog with its backdrop, tabs), captured from a fixture
# site, generated, and checked against the capture. Also what a target codebase does to generated pages.
# Runs in a throwaway headless browser profile with its own daemon; your browser is not touched.
#   test/rebuild.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PILOT="$ROOT/scripts/pilot"; TMP="$(mktemp -d)"; SP=8963; B="http://127.0.0.1:$SP"
export BROWSER_PILOT_HOME="$TMP/home" BROWSER_PILOT_PORT="${BROWSER_PILOT_PORT:-17591}"
BROWSER="${BROWSER_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
[ -x "$BROWSER" ] || { echo "Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension"; exit 2; }
cleanup() { "$PILOT" stop >/dev/null 2>&1 || true; kill "${SITE_PID:-}" "${BR_PID:-}" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
node "$ROOT/test/rebuild-server.mjs" $SP >/dev/null 2>&1 & SITE_PID=$!; disown $SITE_PID 2>/dev/null || true
"$PILOT" status >/dev/null 2>&1 || true
"$BROWSER" --headless=new --user-data-dir="$TMP/profile" --no-first-run --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 "$B/" >/dev/null 2>&1 & BR_PID=$!
for i in $(seq 1 40); do "$PILOT" status 2>/dev/null | grep -q "^browser" && break; sleep 0.5; done
"$PILOT" status | grep -q "^browser" || { echo "FAIL: extension did not connect"; exit 1; }
fail=0; check() { if echo "$2" | grep -Eq -- "$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "$2" | head -14; fail=1; fi; }
refute() { if echo "$2" | grep -Eq -- "$3"; then echo "FAIL  $1"; echo "$2" | head -14; fail=1; else echo "ok    $1"; fi; }
mkdir -p "$TMP/work" && cd "$TMP/work"
SITE="$TMP/site"

# capture: the page reads back exactly, and each state is recorded with where it sits
out=$("$PILOT" site --states --out "$SITE" 2>&1)
check "three routes are captured"                          "$out" 'routes +3 captured'
check "the home page rebuilds from its styles (clamp, table cells, scrolling body)" "$out" '/ +mirror (100\.00|99\.9[0-9]?)% +scaffold (100\.00|99\.9[0-9]?)% .* 4 states'
check "the two item pages are one route"                   "$out" '/item/:id .*\+1 more'
st=$(cat "$SITE/routes/home/states/states.json")
check "a state knows where its control sits"               "$st" '"at": \{'
check "a tab records what it replaced"                     "$st" '"gone": \['
check "a dialog and its backdrop are both read"            "$(ls "$SITE"/routes/home/states/*contact*/scaffold)" 'ir-2\.json'
check "the hover menu is recorded as hover"                "$(cat "$SITE/routes/home/states/STATES.md")" 'trigger: hover over clickable "More"'
check "sibling addresses of a template are kept"           "$(cat "$SITE/site.json")" '"siblings": \['

# static output: looks the same and its menus, dialog and tabs open
out=$("$PILOT" scaffold "$SITE" 2>&1)
check "all four states are wired"                          "$out" 'STATES +4 hidden states .* mounted where they open'
css=$(cat "$SITE/scaffold/site/site.css"); home=$(cat "$SITE/scaffold/site/index.html")
check "the line clamp survives"                            "$css" 'display:-webkit-box'
check "table cells keep their own alignment"               "$css" 'vertical-align:middle'
check "the page background reaches past the first screen"  "$home" '<style>html\{background-color'
check "a panel waits in a template next to its control"    "$home" 'data-state-trigger="for-providers"[^>]*>For Providers<template data-state="for-providers">'
check "a tab hides what it replaced"                       "$home" 'data-state-closed="reviews"'
check "a parameterised route is written at real addresses" "$(ls "$SITE/scaffold/site/item")" '^2$'
out=$("$PILOT" site verify "$SITE" 2>&1)
check "every static route passes"                          "$out" 'coverage 3/3 routes pass'
check "… with all four states opening"                     "$out" 'PASS +/ .* 4 states'
refute "… the page that never loaded the font is not blamed for it" "$out" 'font Georgia'

# a React + Tailwind codebase whose own CSS would break generated pages
APP="$TMP/app"; mkdir -p "$APP/app" "$APP/components/ui" "$APP/public"
printf '{"name":"app","dependencies":{"next":"15.1.0","react":"19.0.0"},"devDependencies":{"tailwindcss":"4.0.0","@tailwindcss/postcss":"4.0.0","typescript":"5.5.4"}}' > "$APP/package.json"
printf '{"compilerOptions":{"paths":{"@/*":["./*"]}}}' > "$APP/tsconfig.json"
printf 'body { margin: 0; }\nmain { padding: 3rem; max-width: 900px; }\nbutton:hover, button { border-radius: 8px; padding: 9px; }\n@media (min-width: 600px) { a { color: red; } }\n@layer base { h1 { font-size: 3rem; } }\n' > "$APP/app/globals.css"
out=$(cd "$APP" && "$PILOT" scaffold "$SITE" 2>&1)
check "targets Next.js + Tailwind"                         "$out" 'target +Next\.js App Router · Tailwind classes · TypeScript'
check "Tailwind that the build never ran is set up"        "$out" 'postcss\.config\.mjs was written'
check "… and switched on in the generated stylesheet"      "$(head -1 "$APP/app/site.css")" '@import "tailwindcss";'
check "the app.s bare-element rules are reported"          "$out" 'css +app/globals\.css styles bare .*<main>.*<button>'
sc=$(cat "$APP/app/site.css")
check "… and taken back inside generated pages"            "$sc" '\.site-root button\{border-radius:revert-layer;padding:revert-layer\}'
check "… including the ones inside a media query"          "$sc" '\.site-root a\{color:revert-layer\}'
refute "… but not the ones already in a layer"             "$sc" '\.site-root h1'
check "layout wrappers cannot squeeze a generated page"    "$sc" 'body :has\(\.site-root\)\{display:contents\}'
check "the component that opens states is written once"    "$(cat "$APP/components/ui/Shown.tsx")" 'export function Shown'
all=$(cat "$APP"/components/Home/*.tsx "$APP/app/page.tsx")
check "the inserted menu is mounted in its control"        "$all" '<Shown name="for-providers">'
check "… as its own component"                             "$all" 'export function ForProvidersPanel'
check "the hover menu opens on hover"                      "$all" 'data-state-trigger="more" data-state-on="hover"'
check "the tab swaps its panels"                           "$all" '<Shown name="reviews" not>'
check "… and is marked as a switch"                        "$all" 'data-state-trigger="reviews" data-state-switch'
check "the dialog and its backdrop are both mounted"       "$all" '<Shown name="contact">'
check "the clamp is one utility class"                     "$all" 'line-clamp-2'
check "the summary says they are wired"                    "$out" 'STATES +4 hidden states .* wired to their controls'
item=$(cat "$APP/app/item/[id]/page.tsx")
check "a parameterised page answers the known addresses"   "$item" 'const KNOWN = new Set\(\['
check "… both of them"                                     "$item" '"1", "2"'
check "… and 404s for others"                              "$item" 'if \(!KNOWN\.has\(\[p\.id\]\.join\("/"\)\.toLowerCase\(\)\)\) notFound\(\);'
check "… with the params type of this Next version"        "$item" 'params: Promise<\{ id: string \}>'
check "the summary names the guarded route"                "$out" 'ROUTES +1 parameterised route \(/item/:id\)'
other=$(cat "$APP"/components/Other/*.tsx "$APP/app/other/page.tsx")
refute "a font only another route loads is not named here" "$other" 'font-family:Brand'
check "… while the route that loads it keeps it"           "$(cat "$APP/app/page.tsx" "$APP"/components/Home/*.tsx)" 'font-family:Brand'
out=$(cd "$APP" && "$PILOT" scaffold "$SITE" --force --open-routes 2>&1)
refute "--open-routes leaves the address check out"        "$(cat "$APP/app/item/[id]/page.tsx")" 'KNOWN'

# a codebase where Tailwind cannot run gets plain classes that need no setup
APP2="$TMP/app2"; mkdir -p "$APP2/app" "$APP2/public"
printf '{"name":"app","dependencies":{"next":"14.2.0","react":"18.3.0"},"devDependencies":{"tailwindcss":"3.4.0"}}' > "$APP2/package.json"
printf 'export default function Page() { return null; }\n' > "$APP2/app/page.jsx"
out=$(cd "$APP2" && "$PILOT" scaffold "$SITE" --force 2>&1)
check "falls back to plain CSS classes"                    "$out" 'target +Next\.js App Router · plain CSS classes · JavaScript'
check "… and says why"                                     "$out" 'nothing switches it on'
check "… in a layer of their own"                          "$(cat "$APP2/app/site.css")" '@layer pilot \{'
check "… with the params shape of Next 14"                 "$(cat "$APP2/app/item/[id]/page.jsx")" 'async function ItemIdPage\(\{ params \}\)'
# one stylesheet serves every page: writing fewer routes must not take away what the others use
out=$(cd "$APP2" && "$PILOT" scaffold "$SITE" --force --only /other 2>&1)
check "--only keeps the fonts of the other routes"         "$(cat "$APP2/app/site.css")" 'font-family: ?"?Brand'
n1=$(grep -c '^\.c' "$APP2/app/site.css")
SITE2="$TMP/site2"; cp -R "$SITE" "$SITE2"
node -e 'const fs=require("fs"),f=process.argv[1]+"/site.json",s=JSON.parse(fs.readFileSync(f));s.routes=s.routes.filter(r=>r.template==="/other");fs.writeFileSync(f,JSON.stringify(s))' "$SITE2"
out=$(cd "$APP2" && "$PILOT" scaffold "$SITE2" --force 2>&1)
check "a second capture of one page keeps them too"        "$(cat "$APP2/app/site.css")" 'font-family: ?"?Brand'
check "… and the classes the earlier pages use"            "$(cat "$APP2/app/site.css")" 'Kept from an earlier scaffold'
n2=$(grep -c '^\.c' "$APP2/app/site.css")
check "… without losing a rule"                            "$([ "$n2" -ge "$n1" ] && echo kept)" 'kept'
"$PILOT" detach >/dev/null 2>&1 || true
[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
