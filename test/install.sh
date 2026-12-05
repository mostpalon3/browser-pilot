#!/usr/bin/env bash
# Installation test. Installs a copy of the working tree twice, into throwaway home folders: once as a Claude Code
# plugin (in a versioned folder under ~/.claude/plugins/cache) and once with ./install.sh, then checks what each
# install leaves behind. No browser is needed; your own home folder, clipboard and daemon are not touched.
#   test/install.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; T="$(cd "$(mktemp -d)" && pwd -P)"; fail=0; n=0
P1="${BROWSER_PILOT_PORT:-17605}"; P2=$((P1 + 1))
trap 'rm -rf "$T"' EXIT
check() { n=$((n + 1)); if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; fail=1; fi; }
# setup copies the extension folder's path to the clipboard on macOS: keep the real clipboard out of the test
mkdir -p "$T/fakebin"; printf '#!/bin/sh\ncat >/dev/null\n' > "$T/fakebin/pbcopy"; chmod +x "$T/fakebin/pbcopy"
export PATH="$T/fakebin:$PATH"
unset CLAUDE_CONFIG_DIR CLAUDE_CODE_PLUGIN_CACHE_DIR BROWSER_PILOT_HOME BROWSER_PILOT_PORT
# what a clone or a plugin install receives: the tracked files plus new ones not ignored by git
copy() { mkdir -p "$2"; (cd "$1" && { git ls-files; git ls-files --others --exclude-standard; } | sort -u |
  while read -r f; do [ -e "$f" ] || continue; mkdir -p "$2/$(dirname "$f")"; cp -p "$f" "$2/$f"; done); }

echo "== as a Claude Code plugin"
H1="$T/home1"; PL="$H1/.claude/plugins/cache/test-market/pilot/0.3.0"; copy "$ROOT" "$PL"
out=$(HOME="$H1" BROWSER_PILOT_PORT=$P1 node "$PL/scripts/pilot" setup 2>&1)
check "setup says it is a plugin install"                '[[ "$out" == *"plugin   skills come from the Claude Code plugin"* ]]'
check "no skills linked into ~/.claude/skills"           '[ -z "$(ls -A "$H1/.claude/skills" 2>/dev/null)" ]'
check "no pilot link in ~/.local/bin"                    '[ ! -e "$H1/.local/bin/pilot" ] && [ ! -L "$H1/.local/bin/pilot" ]'
check "extension copied to ~/.browser-pilot/extension"   '[ -f "$H1/.browser-pilot/extension/manifest.json" ] && [ -f "$H1/.browser-pilot/extension/background.js" ]'
check "the copy holds the pairing key and port"          'node -e "const a=require(process.argv[1]),b=require(process.argv[2]);process.exit(a.token&&a.token===b.token&&b.port===+process.argv[3]?0:1)" "$H1/.browser-pilot/config.json" "$H1/.browser-pilot/extension/pilot.config.json" $P1'
check "nothing written into the plugin folder"           '[ ! -e "$PL/extension/pilot.config.json" ]'
check "setup names the stable extension folder"          '[[ "$out" == *"$H1/.browser-pilot/extension"* ]]'
check "setup gives the command by its full path"         '[[ "$out" == *"Check with: \"$PL/scripts/pilot\" status"* ]]'
check "each skill's own pilot runs in the plugin"          '"$PL/scripts/pilot" --help | grep -q "^Browser Pilot" && for s in flow-sim site-scaffold qa rl-env rl-tasks parity; do "$PL/skills/$s/pilot" --help | grep -q "^Browser Pilot" || exit 1; done'
check "no skill sends Claude through ../.. to find pilot"   '! grep -q "\.\./\.\./scripts/pilot" "$PL/SKILL.md" "$PL"/skills/*/SKILL.md && grep -q "CLAUDE_SKILL_DIR}/pilot" "$PL/skills/qa/SKILL.md"'
# an update installs into a new versioned folder: the extension stays in the same folder and gets the new files
PL2="$H1/.claude/plugins/cache/test-market/pilot/0.3.1"; copy "$ROOT" "$PL2"; echo "// changed" >> "$PL2/extension/popup.js"
HOME="$H1" BROWSER_PILOT_PORT=$P1 node "$PL2/scripts/pilot" status >/dev/null 2>&1
check "after an update the same extension folder has the new files" 'tail -1 "$H1/.browser-pilot/extension/popup.js" | grep -q "// changed"'
HOME="$H1" BROWSER_PILOT_PORT=$P1 node "$PL2/scripts/pilot" stop >/dev/null 2>&1

echo "== with ./install.sh, where an older install left a pilot link to bin/pilot"
H2="$T/home2"; R="$H2/browser-pilot"; copy "$ROOT" "$R"; mkdir -p "$H2/.local/bin"; ln -s "$R/bin/pilot" "$H2/.local/bin/pilot"
out=$(cd "$R" && HOME="$H2" BROWSER_PILOT_PORT=$P2 ./install.sh 2>&1)
for s in browser-pilot site-scaffold flow-sim qa rl-env rl-tasks parity; do check "skill $s linked" "[ -f \"\$H2/.claude/skills/$s/SKILL.md\" ]"; done
check "setup names the skills /clone, /scaffold, /flow-sim, /QA, /rl-env, /rl-tasks and /parity" '[[ "$out" == *"skill    /clone linked at $H2/.claude/skills/browser-pilot"* && "$out" == *"skill    /scaffold linked at"* && "$out" == *"skill    /flow-sim linked at"* && "$out" == *"skill    /QA linked at $H2/.claude/skills/qa"* && "$out" == *"skill    /rl-env linked at"* && "$out" == *"skill    /rl-tasks linked at"* && "$out" == *"skill    /parity linked at $H2/.claude/skills/parity"* ]]'
check "the skill files carry those names"                '[ "$(sed -n 2p "$R/SKILL.md")" = "name: clone" ] && [ "$(sed -n 2p "$R/skills/site-scaffold/SKILL.md")" = "name: scaffold" ] && [ "$(sed -n 2p "$R/skills/flow-sim/SKILL.md")" = "name: flow-sim" ] && [ "$(sed -n 2p "$R/skills/qa/SKILL.md")" = "name: QA" ] && [ "$(sed -n 2p "$R/skills/rl-env/SKILL.md")" = "name: rl-env" ] && [ "$(sed -n 2p "$R/skills/rl-tasks/SKILL.md")" = "name: rl-tasks" ] && [ "$(sed -n 2p "$R/skills/parity/SKILL.md")" = "name: parity" ]'
check "the plugin is called pilot"                       'node -e "process.exit(require(process.argv[1]).name===\"pilot\"?0:1)" "$R/.claude-plugin/plugin.json"'
check "every skill's description fits claude.ai's 1024 characters" 'for f in "$R/SKILL.md" "$R"/skills/*/SKILL.md; do n=$(sed -n "s/^description: //p" "$f" | head -1 | tr -d "\n" | wc -m); [ "$n" -le 1024 ] || exit 1; done'
check "the dead bin/pilot link now leads to scripts/pilot" '[ "$(readlink "$H2/.local/bin/pilot")" = "$R/scripts/pilot" ]'
check "pilot runs through the link"                      '"$H2/.local/bin/pilot" --help | grep -q "^Browser Pilot"'
check "the extension is loaded from the repository"      '[ -f "$R/extension/pilot.config.json" ] && [ ! -e "$H2/.browser-pilot/extension" ]'
check "each skill's own pilot runs through its link"      'for s in flow-sim site-scaffold qa rl-env rl-tasks parity; do "$H2/.claude/skills/$s/pilot" --help | grep -q "^Browser Pilot" || exit 1; done && "$H2/.claude/skills/browser-pilot/scripts/pilot" --help | grep -q "^Browser Pilot"'
out=$(cd "$R" && HOME="$H2" BROWSER_PILOT_PORT=$P2 ./install.sh 2>&1)
check "running the installer again is harmless"          '[[ "$out" == *"command  $H2/.local/bin/pilot"* && "$out" != *"could not"* ]]'
ln -sfn /usr/bin/true "$H2/.local/bin/pilot"; out=$(cd "$R" && HOME="$H2" BROWSER_PILOT_PORT=$P2 ./install.sh 2>&1)
check "a pilot link to another program is left and reported" '[ "$(readlink "$H2/.local/bin/pilot")" = /usr/bin/true ] && [[ "$out" == *"NOT linked: it already points elsewhere"* ]]'
HOME="$H2" BROWSER_PILOT_PORT=$P2 node "$R/scripts/pilot" stop >/dev/null 2>&1

[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
