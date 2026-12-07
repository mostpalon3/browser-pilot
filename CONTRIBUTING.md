# Contributing

How to work on Browser Pilot: setting up a development instance that cannot touch your own browser, running the
tests, the conventions the code follows, and how a change is documented and released.

Read [docs/architecture.md](docs/architecture.md) first. It explains the processes and where each responsibility
lives.

## Ground rules

1. **No third-party dependencies.** The CLI, daemon, PNG codec, diffing and kit server are plain Node (20 or
   newer, ES modules). There is no `package.json` and no build step. A change that needs a package needs a very
   good reason.
2. **Never develop against your own signed-in browser.** Use an isolated instance (below). The tests do.
3. **No captured data in the repository.** Fixtures under `test/fixture/` are invented. Nothing from a real
   session goes into code, tests, fixtures or documentation, including in examples.
4. **Measure, do not estimate.** A feature that reports fidelity, coverage or a guarantee must compute it, and its
   test must check the number or the property, not that the command ran.
5. **Fail closed.** Code that holds a request on the user's behalf must refuse it, not release it, when something
   goes wrong.
6. **Every change is documented in the same change.** See [Documentation](#documentation).

## A development instance

Setting `BROWSER_PILOT_HOME` gives a `pilot` invocation its own home folder, pairing key, port, daemon and its own
copy of the extension. A throwaway browser profile completes the isolation.

```bash
export BROWSER_PILOT_HOME=/tmp/bp-dev BROWSER_PILOT_PORT=17590

scripts/pilot status                  # creates the isolated config and the extension copy

(cd test/fixture && python3 -m http.server 8941 --bind 127.0.0.1) &      # the fixture site

"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" --headless=new \
  --user-data-dir=/tmp/bp-dev/profile --no-first-run \
  --disable-features=DisableLoadExtensionCommandLineSwitch \
  --load-extension="$BROWSER_PILOT_HOME/extension" --window-size=1440,900 \
  "http://127.0.0.1:8941/" &

scripts/pilot status                  # the headless browser appears as b1
scripts/pilot clone --reload --out /tmp/bp-dev/kit
```

- Run `scripts/pilot` from the working tree, not the `pilot` on your `PATH`, which points at your installed copy.
- The daemon notices changed files under `src/` and restarts on the next command, unless a tab is held by a
  recording, a guard or a simulation. `scripts/pilot stop` forces it.
- A change under `extension/` reaches the isolated copy on the next `scripts/pilot` command, and the browser must be
  restarted to load it.
- `BROWSER_PILOT_DEBUG=1` adds stack traces to errors. Set it before the daemon starts.
- Clean up with `scripts/pilot stop`, then stop the browser and the fixture server.

## Tests

Each script starts its own daemon, fixture server and throwaway browser profile, and removes them afterwards.

| Script | Needs | Daemon port | Fixture port |
|---|---|---|---|
| `test/smoke.sh` | Brave or `BROWSER_BIN`, `python3` | 17581 | 8941 |
| `test/hidden.sh` | The same. **Opens a visible window** and minimises it. | 17582 | 8942 |
| `test/scaffold.sh` | The same | 17583 | 8943 |
| `test/sim.sh` | Brave or `BROWSER_BIN` | 17587 | 8947, and 8950 for the walkthrough file |
| `test/tabs.sh` | Brave or `BROWSER_BIN`, `python3` | 17589 | 8949 |
| `test/drive.sh` | Brave or `BROWSER_BIN` | 17591 | 8965 |
| `test/context.sh` | Brave or `BROWSER_BIN`, `python3` | 17593 | 8953 |
| `test/forms.sh` | Brave or `BROWSER_BIN` | 17597 | 8967 |
| `test/verify.sh` | Brave or `BROWSER_BIN`, `python3` | 17599 | 8969 |
| `test/flow.sh` | Brave or `BROWSER_BIN` | 17603 | 8973 |
| `test/install.sh` | `git`, no browser | 17605, 17606 | none |
| `test/qa.sh` | Brave or `BROWSER_BIN` | 17609 | 8977 |
| `test/rl.sh` | Brave or `BROWSER_BIN`, `curl` | 17621 | 8991 (the original), 8992 (the clone) |

```bash
test/smoke.sh && test/scaffold.sh && test/sim.sh && test/tabs.sh && test/drive.sh && test/context.sh && test/forms.sh && test/verify.sh && test/flow.sh && test/install.sh && test/qa.sh && test/rl.sh
BROWSER_BIN=/path/to/chromium test/smoke.sh
```

Each prints one line per check and ends with `ALL PASSED` or `SOME CHECKS FAILED` and a non-zero exit code.
Every suite except `test/context.sh` sets `BROWSER_PILOT_NO_CONTEXT`, so that driving the fixture pages leaves no
saved context in the folder the suite is started from; `test/context.sh` works in a project folder of its own.

`test/sim.sh` is the test of the simulation's safety claim. Its fixture server (`test/server.mjs`) records every
non-`GET` request and every WebSocket frame it receives, and the script asserts that list is empty. A change to
`src/sim.mjs`, `src/page/shim.js`, `src/net.mjs`, `src/bridge.mjs` or `extension/background.js` is not done until
this script passes, and a new way for data to leave a page needs a new check in it. It also covers what keeps
the simulation on its tab and its answers reaching the page: a cross-origin request answered by a rule (its CORS
preflight left alone), commands staying on the simulated tab while another tab is in front, and storage after a
request let through with `--send-to-server`. Its last section is the test of the walkthrough: each screen is embedded
as the page's own HTML rather than an image, a card number typed during the flow must not be in the file, and the file
is opened in the test browser and clicked through to the screen the flow ended on. A change to `src/walkthrough.mjs`,
`src/snapshot.mjs`, or to the `walkStep` calls in `src/control.mjs`, is not done until it passes. The fixture page has
no external references, so the inlining of a real page's stylesheets, images and fonts in `src/snapshot.mjs` is checked
by hand (see "Not yet exercised" in `docs/limitations.md`).

`test/qa.sh` is the test of `pilot qa`. Its fixture page (`test/fixture/qa/bad.html`) has one of each defect the
sweep looks for, and the script checks each is found, by kind and element, at the right width; the clean page next
to it (`good.html`) must give no error and no warning. It also checks that a "Log out" link is never fetched and
that a fix is listed as fixed on the next run. A change to `src/qa.mjs` or `src/page/qa.js` is not done until it
passes, and a new kind of finding needs a defect in `bad.html` and a check for it.

`test/rl.sh` is the test of `pilot rl`. Its fixture (`test/rl-server.mjs`) serves the same small app twice, as the
"original" and as a "clone" with known differences, and a capture of the original is written by the script with
invented values. It records a task on the original, replays it on both (full score and 0.6), compares them with
`parity` and asserts that the original received nothing during parity, a simulated replay and drift, that a task
recorded under simulation is refused for a real replay there, that determinism finds the differences a missing
reset and an unfixed clock cause and none with both, that `check` finds each planted leak, `consistency` the one
count that disagrees, `states` each outcome, and that seed data holds no captured name or email. Its last section
makes a folder that looks like an environment of the reference-clone template, with the clone as its backend
(`/api/v2/state`, `POST /api/grade`, `/api/openapi.json`, all behind an invented key), and checks the database
diff, the grader verdicts, the forbidden-word list and the reset hint. A change to
`src/rl.mjs`, `src/rlenv.mjs`, `src/rlseed.mjs`, `src/page/rl.js` or the `walkStep` hook is not done until it passes. `RL_LOG=FILE`
also writes every output it checked to FILE.

`test/tabs.sh` is the test of the rule that pilot closes only what it opened. The tab the test browser starts with,
and one created beside pilot's tabs without any page having opened it, stand for the user's tabs; the script asserts
both survive `pilot close --all`. A change to `src/tabs.mjs`, the tab commands in `src/control.mjs`, target
resolution in `src/daemon.mjs`, or the tab handling in `extension/background.js` is not done until it passes.

`test/context.sh` is the test of what saved context contains. It types a password and opens an address with a
query string, then reads the store file and asserts neither is in it; it also asserts that `--delete` leaves a
capture alone. A change to `src/context.mjs`, or to what `click` and `type` pass to it, is not done until it
passes, and a new kind of saved data needs a check there that says what must not be in it.

`test/forms.sh` is the test of driving a long form. Its fixture server (`test/forms-server.mjs`) records the body
of the final request, and the script compares it, value for value, with what it typed: a field that silently took
another value fails the run. A change to how `click`, `type`, `fill`, `select`, `check` or `upload` find or act on
a control (`src/page/lib.js`, the drive commands in `src/control.mjs`) is not done until it passes, and a new kind
of control needs a step in the wizard and a value in the expected body.

`test/verify.sh` is the test of what `pilot verify` says about a rebuild that is not a copy of the original's
markup: a partial page, and fewer wrapper elements. It also covers `pilot query`. A change to `src/verify.mjs`,
`bp.layout` in `src/page/analyze.js` or `src/query.mjs` is not done until it passes.

`test/flow.sh` is the test of `pilot flow`. It captures the wizard as a flow spec and checks it against the same
wizard built wrong in six ways (`/rebuild/NAME` in `test/forms-server.mjs`): each wrong build must fail at the
right part with the right sentence, the unchanged one must pass, and the server must have received nothing. A
change to `src/flowspec.mjs`, to `bp.formPart`, `bp.formNew` or `bp.formFind` in `src/page/flow.js`, or to what
`flowAct` records is not done until it passes; a new thing the capture observes needs a variant that gets it wrong.

There are no unit tests in the repository. `src/simlib.mjs` and `src/emit.mjs` are pure and are the natural place
to start if you add some.

## Code conventions

- One responsibility per module; each file starts with a comment saying what it is for. Keep that comment true.
- Page code is split by JavaScript world: `src/page/main.js` and `shim.js` run in the page's own world, everything
  else in `src/page/` in an isolated world. Put code in the page's own world only when it must see the page's
  globals.
- Commands are functions on a module's exported `commands` object and receive a context (`args`, `flags`, `cwd`,
  `log`, `target()`). A new boolean flag must be added to `BOOLS` in `src/daemon.mjs`, or it will consume the next
  argument.
- Output is written for a reader who acts on it: say what happened, in the user's terms, and what to do next.
  Error messages name the fix.
- Anything that could write a secret to disk goes through the redaction helpers in `src/net.mjs`.
- Control labels that must never be clicked by an automatic pass are in `HARD` in `src/page/flow.js`.

## Documentation

Documentation is part of the change, not a follow-up. The rule and the mapping from a kind of change to the files
it touches are in [CLAUDE.md](CLAUDE.md#documentation-rule), which applies to people as well as to Claude.

## Making a release

The version number is in two files that always carry the same number: `extension/manifest.json` and
`.claude-plugin/plugin.json`. Releases are commits on the default branch.

1. Run `test/smoke.sh`, `test/scaffold.sh`, `test/sim.sh`, `test/tabs.sh`, `test/context.sh`, `test/install.sh`,
   `test/qa.sh` and `test/rl.sh`.
   Run `test/hidden.sh` when focus handling, tab revival or screenshots changed.
2. Raise `version` in `.claude-plugin/plugin.json` and in `extension/manifest.json` to the same new number. Claude
   Code installs a plugin update only when the plugin's version changes. If anything under `extension/` changed,
   users must reload the extension; say so in the changelog entry.
3. Move the entries under `Unreleased` in [CHANGELOG.md](CHANGELOG.md) to a new version heading with the date.
4. Check that `README.md`, `docs/` and `references/commands.md` describe the released behaviour, and that
   [docs/limitations.md](docs/limitations.md) lists what is still untested.
5. Commit, tag the commit with the version (`v0.3.0`), and push the branch and the tag.
6. If the plugin is in an organisation's library on claude.ai, publish the new version there. The publishing step
   refuses a folder that also holds `.claude-plugin/marketplace.json` (`That folder holds no plugin`), so publish
   from a copy of the release commit without it:

   ```bash
   d="$(mktemp -d)/pilot" && mkdir -p "$d" && git archive HEAD | tar -x -C "$d" && rm "$d/.claude-plugin/marketplace.json"
   ```

   and ask Claude Code to publish the plugin in that folder to the organisation. `git archive` takes only committed
   files, so the pairing key and captures stay behind.

## Reporting defects

Open an issue with the output of `pilot status`, the command and its output, the last lines of
`~/.browser-pilot/daemon.log`, and the browser and operating system. Remove data from signed-in sessions first.
Security problems go through [SECURITY.md](SECURITY.md) instead.
