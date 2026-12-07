# Changelog

All notable changes to Browser Pilot are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Version numbers are those of
`extension/manifest.json` and `.claude-plugin/plugin.json`, which always carry the same number.

An entry marked **Reload the extension** changes files under `extension/`: after updating, reload Browser Pilot on
the browser's extensions page in every profile.

## [Unreleased]

## [0.5.1] - 2026-12-07

### Changed

- **The simulation walkthrough embeds each screen as the real page, not a screenshot.** `pilot sim off` and
  `pilot sim walkthrough` still write one self-contained, offline HTML file to click through, but each screen is now
  the page's own HTML: its DOM and styles are serialized and every reference (stylesheet, image, font, child frame)
  is fetched through the user's own browser session and inlined as a data URI (new `src/snapshot.mjs`), so a screen
  renders and can be scrolled and poked at, not just looked at. A screen that could not be serialized falls back to a
  screenshot of the viewport. Secret handling is widened and now applies to the embedded page as well as the step
  label: a value typed into a field that looks like a password, card, security code, SSN, government ID, tax ID,
  national ID, passport, licence, PIN, IBAN, account or routing number, secret or token — and any value of 12+ digits —
  is blanked. Because the whole page is embedded, a style-heavy app makes a large file. The fixture-based part of
  `test/sim.sh` covers the new format; a real application's resource inlining is exercised by hand (see
  `docs/limitations.md` → "Not yet exercised"). Tested in `test/sim.sh`.
- **`pilot sim` says when the page wanted text or a list, not JSON.** When the page called a text method (`.replace`,
  `.split`, `.trim` …) or a list method (`.map`, `.forEach` …) on a simulated answer it got as a JSON object, the report
  used to list the method as a missing field (`looked for, not in the answer: replace`). It now says
  `the page used the answer as text, not as a JSON object (it called .replace on it): answer with text, pilot sim rule
  'POST /path' --body '…'` (for a field inside the answer: `the page used \`notice\` as text …`), and leaves the method
  out of the missing fields; `SIM.md` does the same. Found on a server-rendered application form whose save answers
  with an HTML snippet. Tested in `test/sim.sh`.
- **A link the page's own click handler stops is named.** A click on a real link that the page cancelled (a step menu
  that only works when it is opened, a "save first" guard) used to report only `nothing visible changed`. It now adds
  `the page's own click handler stopped this link (it leads to URL; \`pilot goto\` opens that address)`, also when the
  click changed something else on the page. Tested in `test/drive.sh`.

- **Installing from GitHub has been tried.** `claude plugin marketplace add mostpalon3/browser-pilot` and
  `claude plugin install pilot@browser-pilot` installed 0.5.0 with its seven skills in a throwaway Claude Code 2.1.337
  configuration, and its `pilot` ran; `docs/limitations.md` says so and keeps setup from that install as not exercised.

### Removed

- **A stray Playwright MCP console log.** `.playwright-mcp/console-2026-12-06T09-25-04-844Z.log` (one browser
  warning, committed in d972774) is no longer in the repository, and `.gitignore` now ignores `.playwright-mcp/`, the
  folder where the Playwright MCP server writes console logs of the pages it opens, so none are committed again.

## [0.5.0] - 2026-12-05

Version 0.5.0 of the extension (its code changed since 0.4.1). **Reload the extension** (extensions page → Browser
Pilot → reload, in every profile); `pilot status` now says when the browser still runs an older build than the
extension folder holds. Three new skills: `rl-env`, `rl-tasks`, `parity`.

### Added

- **`pilot rl`: from a clone to an RL environment, and three skills that teach it.** One command family for what
  turns a rebuilt web app into something agents can be trained and graded in; reports under `.pilot/rl/`:
  - `pilot rl task start NAME` … `pilot rl task stop`: a task done once with pilot commands becomes `TASK.md`, the
    steps with a screen and the page's text each, the requests it sent, and `grader.json` with request, end-address
    and on-screen-text checks (timestamps, ids and secrets left out). `pilot rl replay TASK --url BASE` does it again
    in a background tab and scores it; `pilot rl export TASK` writes observation / action pairs as JSONL.
  - `pilot rl parity TASK --local URL`: the same task on the original, always simulated, and on the clone, compared
    step by step (address, title, texts, requests and their body fields, controls disabled on one and usable on the
    other), with the grader run on both.
  - `pilot rl states KIT|SITE --local URL`: each UI state captured from the original, tried on the clone
    (implemented, partial, missing, no trigger). `pilot rl drift KIT|SITE`: the original now against its capture,
    write guard on (API fields added or gone, endpoints no longer called, controls added or removed).
  - `pilot rl check URL [--repo DIR]`: the signed-in account's own values from the capture, links to other sites,
    `data-bp-*` attributes and words such as "clone" or "demo data", on the clone's pages and in its code.
    `pilot rl consistency URL`: labelled numbers that differ between pages.
  - `pilot rl seed KIT|SITE`: made-up records shaped like every list in the capture's API answers, seeded, with only
    structure and enumeration values taken from the capture.
  - `pilot rl determinism TASK --url BASE [--reset CMD]`: the task several times with the page's clock and random
    seed fixed; every difference in screen text, request bodies and the final screenshot, with a likely cause.
  - `pilot rl`: each step of the path with its last result, and the next one.
  - Skills `rl-env` (the order of work, seed, readiness, consistency, determinism), `rl-tasks` (tasks, graders,
    training data) and `parity` (original against clone, states, drift), linked by `pilot setup` as `/rl-env`,
    `/rl-tasks` and `/parity` (`/pilot:…` in a plugin install). New files `src/rl.mjs`, `src/rlseed.mjs`,
    `src/page/rl.js`; `references/rl-environment.md` describes what they write. New test `test/rl.sh` with the
    fixture `test/rl-server.mjs` (an original and a clone with known differences).
  - A real replay or determinism run on the origin a task was recorded on under `pilot sim` is refused unless
    `--sim` (replay) or `--live` is given: those requests were never really sent there.
  - **In a codebase that already is an RL environment** (`grader/core.py`, the reference-clone template, as in the
    Yotpo and CoverMyMeds environment repositories), `pilot rl` audits instead of building: it reads the database
    before and after each task, replay and determinism run (`/api/v2/state`, by primary key; `state-diff.json` and
    `state` checks), runs the environment's own grader with `--grade KEY` on the untouched database and after the
    demonstration and warns when the grader already passes before anything was done or does not pass after, takes
    the instruction from the task's `task.json`, looks for the words the repository's rules forbid on every page and in
    `/api/openapi.json`, and names its reset script. The key comes from `AUTH_KEY` in the caller's shell, which the
    CLI passes to the daemon for `pilot rl` only. New file `src/rlenv.mjs`.
  - Seed data keeps times that belong together in order: `created_at` before `updated_at` (and `deleted_at`,
    `published_at` …), a start before its end.

### Changed

- **Installing from GitHub is documented for every way in.** `docs/installation.md` and the README now give the
  `/plugin` commands inside Claude Code, installing by asking Claude, the `.claude/settings.json` entries that offer
  it to a whole team, and how updates arrive (only when `version` changes, and automatically only with auto-update
  on). Checked against Claude Code's plugin documentation; installing from the GitHub repository itself has still not
  been exercised.

- **`pilot open` uses a tab it already has for the same page.** Opening an address that one of pilot's own tabs
  already shows (same scheme, host, path, query and `#` part) brings that tab back as the target (`already open, so
  used again`) instead of adding a copy to the Pilot group; with `--name`, an unnamed one is given the name. `--new`
  opens a second tab anyway. In the QA run the group filled up with copies of the same sheets and pages.
  `test/tabs.sh` asks for `--new` where it wants a second tab.

### Fixed

- **The signed-in account's own details are found in a captured `/me` answer.** `pilot scrub`, `pilot site`,
  `pilot scaffold` and `pilot explore` look for them in a kit's "who am I" calls, but chose those calls by file name,
  and a kit names the call to `/api/me` `NNN-GET-api-me.json`, which the pattern for `/me` did not match, so such an
  account's name and email went unflagged. The file name is now read as the path it stands for. Found while testing
  `pilot rl check`.

- **A simulation no longer signs an app out by answering its sign-in renewal.** A write to a sign-in address
  (`/oauth/token`, `/session/refresh`, …) with nothing recorded to answer it got a made-up body; a real app took it
  for a broken token and went to its sign-in page. It now fails as a network error instead, still without being
  sent. Seen in the QA run: three such answers sent a live dashboard to its login page.
- **`pilot sim off` restores a site the page left.** It took nothing back when the tab was on another site by then
  (the sign-in page), so the app's storage stayed as the simulation left it. It now goes back to the address the
  simulation began on first, puts the storage back there, and says so (`returned …`).
- `test/sim.sh`: 5 more checks (68).
- **A closed working tab no longer hands the next command to whatever tab is in front.** When the tab pilot was
  working in (the one `pilot open` or `pilot use` pinned) was closed, by `pilot close`, by the page or by the user,
  the next command without `--tab` went to the browser's active tab, often one of the user's own signed-in tabs.
  Every such command is now refused, naming the closed tab and the tab in front (`The tab pilot was working in (t2)
  is closed, and pilot does not move on to another tab by itself: the tab in front now is one of the user's own …`),
  until `pilot use TAB`, `pilot use active`, `pilot open URL` or `--tab` names the next one; `pilot close` says when
  it closed the target (`pilot has no target now …`). Seen in the QA run: a `pilot close --all` meant for one help
  tab also closed the local app's tab, and the next commands went to a live settings page of the user's (the ref
  guard stopped the click on it). `test/tabs.sh`: 4 more checks (59); `test/sim.sh` now names its target after
  closing its tabs.

### Added

- **Tabs left in the Pilot group after a browser restart are pilot's again.** Pilot's list of its own tabs lives in
  the browser session, so a restart lost it, while the browser restored the "Pilot" tab group with the tabs: they
  then counted as the user's, `pilot close --all` left them, and `pilot open` added more beside them. Once per browser
  session, the first time pilot lists its tabs, the extension takes back the tabs still in that group, shown as
  `t5 (restored)` (their names are not kept). After a reload of the extension (the same browser session, so the
  same tab ids), a running daemon gives them back their handles and names: in the QA run, reloading the extension
  renumbered every working tab and dropped the names `sheet`, `orig`, `real` and `local`. A tab of the user's that
  was moved into the group counts as pilot's then; this is in `docs/security.md` and `SECURITY.md`. **Reload the
  extension.**
- **`pilot status` says `reload the extension`** when the browser runs an older Browser Pilot build than the extension
  folder holds, as after an update.
- `test/tabs.sh`: 7 more checks (68), including a restart of the test browser with its last session.
- **Frames of other sites are read.** `pilot snap` lists, after such a frame's line, its text and its visible
  controls with their place on the page's screen (`button "Connect" at 180,240`), read through the DevTools
  protocol, which attaches to the frame as a target of its own; act there with `click --at` / `type --at` /
  `scroll --at`. Up to four frames, 30 controls each; a frame inside such a frame is not read. The QA session could
  not see inside the live site's embedded frames and switched to another browser tool for them.
- **`pilot find TEXT [--role ROLE]`** lists the lines of a full snapshot that say TEXT, frames of other sites and
  closed shadow roots included, with their refs or places, instead of grepping `pilot snap`. When nothing matches as
  typed, it compares letters and digits only (`order #10521` finds `Actions for order 10521`), and says so. Each match
  with a ref also says where it is now, or that it is hidden, so three `button "Reviews"` can be told apart.
- **A locator that matches nothing on the page looks in those frames too.** `pilot click 'text=…'` (or `type`) that
  names a control inside a frame of another site or a closed shadow root now says so, with its place and the
  `pilot click --at X,Y` to use, instead of only `No element matches`. In the QA run, `text=Email Settings` failed
  on the live site because the control was in such a frame. `test/drive.sh`: 11 more checks (87).
- **`pilot scroll down|up|PX --at X,Y`** turns the mouse wheel at a point of the viewport (300 px a step by default),
  so a list, a panel or a frame of another site under that point scrolls, as when a person scrolls it; it works in
  a background tab. It says what is at the point, and when nothing there could scroll, that the page itself
  scrolled instead. The QA session had to switch to another browser tool to scroll inside a live dashboard's chart
  frame. `test/drive.sh`: 5 more checks.
- **`pilot press` sends punctuation as its own key.** A single character's key code was its character code, so
  `(` went out as ArrowDown (40), `.` as Delete (46), `%` as ArrowLeft, `-` as Insert, `$` as Home: pages that act
  on key codes moved or deleted instead of typing. In the QA run, comments typed into a Google Sheet key by key were
  cut off at the first `(`. Each character now has the key it sits on in a US layout, with Shift where needed.
- **`pilot type --slow` types real key presses**, each with its key code and Shift, and also works with `--at`.
  **`pilot type --focused TEXT`** types into whatever has the keyboard focus without clicking first. Together they
  write a Google Sheets cell, whose grid ignores text inserted without key presses: select the cell with the name box,
  then `pilot type --focused "TEXT" --slow --enter`. The QA run had resorted to one `pilot press` per character
  (12 minutes for two comments). `test/drive.sh`: 5 more checks (76), on a fixture grid that takes only key presses.
- **`pilot press Meta+a` selects all on macOS**, and `Meta+c`, `Meta+x`, `Meta+v`, `Meta+z`, `Shift+Meta+z` copy, cut,
  paste, undo and redo. On macOS those come from the app's menu, so the key event alone did nothing: in the QA run,
  "select all, Backspace" removed one character and the next text landed beside the old.
- **`pilot type` without `--clear` adds to the end of the field.** It typed wherever the click put the caret, often in
  the middle of the value ("jennifer" + "Quality" became "jenniferuQualityality").
- **A command missing a value says so beside its usage line** (`a value is missing here; in a script, check for a
  shell variable that came out empty`), as `pilot click "$R"` with an empty `$R` did in the QA run.
  `test/drive.sh`: 1 more check (97).
- **A malformed `--at` says what it got** (`got "12x40"`, or that it had no value, as when a shell variable was empty).
  A place above or left of the view (`1428,-33`, taken from an element scrolled out of sight) is reported as outside
  the viewport, with the advice to scroll and take the place again. `test/drive.sh`: 2 more checks (96).
- **A target that is a bare word and not an HTML tag says what was probably meant.** `pilot click e` (a ref cut short
  by a script) or `pilot click Quality` (text without `text=`) failed with only `No element matches e`; the message
  now says it was read as a CSS selector for an element that is not an HTML tag, how a ref looks, and offers
  `'text=…'`. A real tag name (`button`) and custom elements (`my-widget`) are left alone. `test/drive.sh`: 2 more
  checks (94).
- **`pilot fill` with one argument is refused with a usage line** naming what it got, instead of looking for an element
  named like the text (an empty shell variable in front of it, in the QA run). `test/drive.sh`: 3 more checks (92).
- **`pilot eval` runs code as the DevTools console does.** Running the same script twice failed with
  `Identifier 'walk' has already been declared`, and `await` at the top level was a syntax error; both came up in the
  QA run. A `const` or `let` may now be declared again, and `await` works without an async wrapper.
  `test/drive.sh`: 2 more checks (89).
- **`pilot use` with no tab is refused.** It meant "follow the active tab", so an empty shell variable
  (`pilot use $TAB`) quietly made the next commands act on whatever tab was in front: in the QA run a script's
  `pilot reload` that followed it reloaded the user's own tab. Following the tab in front is now asked for by name,
  `pilot use active`; the target stays as it was otherwise. `test/tabs.sh`: 1 more check (69).
- **`pilot type … --enter` lets the page take the text in before pressing Enter.** It pressed Enter straight after
  the text went in, so an editor that takes input a moment later (a spreadsheet's formula bar) committed what it
  had: in the QA run, status and comment cells written into a Google Sheet came back blank now and then. Enter now
  waits for the page to go quiet after the typing (at most about a second). `test/drive.sh`: 1 more check (71),
  on an editor that commits nothing without the wait.
- **The simulation log no longer blames an answer for another request's network failure.** `page error right
  after:` listed every console error of the next few seconds under the entry before it, so `AxiosError: Network
  Error` appeared under analytics posts that had been answered 200. A network failure after an answer that arrived
  (and drew no CORS complaint) is now marked `(a network failure, not this answer: …)`, naming the request the
  browser's content blocker stopped then when there is one. Seen in the QA run under Brave. `test/sim.sh`: 1 more
  check (69).
- **`No tab matches "orig"` says what pilot's own tabs are now**, or that it has none and why that happens: its
  handles and names last as long as the browser session, so a browser restart forgets them. In the QA run the
  browser was restarted, every named tab was gone, and the session first suspected a restart of the daemon.
  `test/tabs.sh`: 2 more checks (61).
- **`pilot press` knows F1 to F24, `Insert` and `ContextMenu`**, with modifiers (`Shift+F10`). `pilot press F2`, the
  key that starts editing a spreadsheet cell, was refused as an unknown key in the QA run. An unknown key now lists
  the keys there are. `test/drive.sh`: 4 more checks (70).

- **`pilot click --at X,Y`, `pilot hover --at X,Y`, `pilot type --at X,Y TEXT [--enter]`**: act at a point of the
  viewport (the pixels of `pilot shot`) instead of on an element. This reaches inside a frame of another site, which
  pilot cannot read: the output says when the point is in one. Under `pilot sim`, what is typed there is hidden in the
  walkthrough. `pilot snap` now gives such a frame's place on screen (`on screen at 100,200 300×160`). Found while
  watching the `QA` skill compare a real integrations page, whose content sits in frames of another site, with its
  rebuild.
- **`pilot net --reload`** loads the page again under capture, so its load is seen; the first `pilot net` on a tab
  says so instead of only starting the capture. Without `--all`, a last line says how many asset requests were left
  out. **`--bodies --full`** gives bodies whole (up to 2 MB); a cut body says how much more there is.
- `pilot shot` says which page it captured, on stderr (`$(pilot shot)` is still the path alone).
- **A ref is kept to its own tab.** A ref like `e20` used without `--tab` while the last snapshot was of another tab
  is refused, naming both tabs and the `--tab` to use. In the QA run, a `pilot click e20` meant for the page just
  read went to a Google Sheet a `pilot open` had made the target, and opened its Tools menu.
- **Closed shadow roots are read.** `pilot snap` lists, after the snapshot, the texts and controls inside a closed
  shadow root (which no script on the page can see), each control with its place on screen, through the DevTools
  protocol (`closed shadow root in x-wizard …  button "Next" at 120,245`): use them with `pilot click --at`. A real
  import dialog built this way was invisible to the QA run.
- A tab can be named `v1`, `step2` or `a11y`: only names that `--tab` would read as something else are refused (a
  handle `t3`, a browser `b1`, a ref `e12`, a number). Before, any letter followed by digits was.
- An error raised in the page (`No element matches e47`) is reported as its message alone, without the stack of
  pilot's page code: a caller keeping the last line of the output (`| tail -1`) saw only `at <anonymous>:1:40`.
  `BROWSER_PILOT_DEBUG=1` keeps the stack.
- **A layer over the page is named.** When an open dialog's backdrop, a drawer or a cookie wall covers most of the
  page and sits over controls that are not part of it, `pilot snap` says `covered by eN div over N% of the page`,
  and a click on a control behind it is refused with `is behind eN div, a layer over N% of the page … Close that
  layer first`, instead of only `covered by eN div`. In the QA run, two clicks went to the navigation behind an open
  import wizard.
- The `QA` skill lists these, and tells Claude never to send pilot's output to `/dev/null`: in the run that found
  these, a `pilot use` that failed that way left the next commands on another tab.
- `test/drive.sh`: 27 more checks (61), `test/tabs.sh` 4 more (55), with fixture pages holding a frame of another site, an open wizard's backdrop
  and a wizard in a closed shadow root.
- **Licence: MIT** (`LICENSE`, and `license` in `.claude-plugin/plugin.json`). Until now all rights were reserved.
- The plugin manifest names its author, display name (`Browser Pilot`), home page, repository and keywords, and
  carries an icon (`.claude-plugin/icon.png`, the extension's own, at 1024 px): what Anthropic's plugin directory asks
  of a submission. Its description now lists the `QA` skill too. `claude plugin validate . --profile directory`
  reports nothing that blocks a submission.

## [0.4.1] - 2026-12-03

Found while watching the first real run of the `QA` skill. No change to the extension's code; reloading it is not
needed.

### Changed

- A command run under a name that is not pilot's answers with the closest real ones: `pilot go URL` →
  `Unknown command "go". Did you mean: pilot goto?` (also `screenshot` → `shot`, `refresh` → `reload`, typos such
  as `clik`). `pilot help NAME` for such a name says so the same way instead of printing the whole help.

### Fixed

- A tab opened by a page pilot works in behind the user's tab no longer stays in front of theirs. The browser brings
  the new tab to the front; pilot now puts the tab that was in front back and says so (`the tab that was in front
  was put back`). The new tab is driven in the background like any other; `pilot focus tN` shows it.
- `test/tabs.sh` (51 checks) and `test/drive.sh` (34) check both.

## [0.4.0] - 2026-12-03

No change to the extension's code; its version follows the plugin's. Reloading it is not needed.

### Added

- **A walkthrough of every simulated flow, as one HTML file to click through.** While `pilot sim` is on, each
  `click`, `type`, `fill`, `select`, `check`, `uncheck`, `press`, `upload`, `drag`, `goto`, `back`, `forward` and
  `reload` on the tab is kept with a screenshot of the screen it was done on. `pilot sim off` writes them to
  `~/Downloads/pilot/<host>-<name>-<time>.html`: open it, click the highlighted control and the next screen comes
  up, the way the app went, with each step's requests and how they were answered; the last screen is where the flow
  ended. No network access, works offline. Typed passwords, card numbers and codes are written as `••••`.
  - `pilot sim walkthrough [NAME] [--out FILE|DIR]` writes it without ending the simulation; `pilot sim off --name
    NAME` names it; `--no-walkthrough` (on `sim on` or `sim off`) skips it. `BROWSER_PILOT_DOWNLOADS` changes the
    folder. `pilot sim status` counts the steps kept.
  - The flow-sim skill hands this file to the user when they asked to see what comes next.
- **`pilot qa`: a quality sweep of a page at several widths** (default 1440, 768, 390). It reports, worst first and
  each with its element and box: sideways scrolling and content cut at the edge, images that did not load, text cut
  off by its box or drawn over other text, `undefined` / `NaN` / `[object Object]` / `{{…}}` on screen, controls
  without a name, fields with only a placeholder, images without `alt`, low contrast, small tap targets at phone
  width, duplicate ids, a missing title or `lang`, skipped headings, console errors, failed requests, and same-site
  links that are broken (fetched with GET; links that could end the session are never fetched). With a URL it
  watches the page load in a background tab of its own. Writes `QA.md`, `qa.json` and numbered, boxed screenshots
  to `.pilot/qa/`, and the next run of the same page lists what was fixed.
- **The `QA` skill** (`/QA`, `/pilot:QA` in the plugin): checks a page, route or flow of the codebase's app against
  its reference (a kit, a site capture, a flow spec, or measurable quality only), drives every flow, fixes the cause
  of each defect, proves each fix with the check that found it, re-runs everything at every width, and ends with a
  summary of the fixes in the chat. A bug someone describes is reproduced, fixed and re-run the same way. `pilot
  setup` links it into `~/.claude/skills/qa`; run `./install.sh` again to get it on a script install.
- `test/qa.sh` (a fixture page with one of each defect, a clean page, and the comparison with the previous run) and
  a walkthrough section in `test/sim.sh` (the typed card number is not in the file; the file is clicked through in
  the browser).
- **Install as a Claude Code plugin.** The repository is now also a plugin and a plugin marketplace
  (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`): install it from your organisation's plugin
  library, or with `claude plugin marketplace add mostpalon3/browser-pilot` and
  `claude plugin install pilot@browser-pilot`, then ask Claude to set it up. The plugin is called `pilot`, and its
  three skills are `/pilot:clone`, `/pilot:scaffold` and `/pilot:flow-sim`. Installing with `./install.sh` works as
  before.
  - In a plugin install `pilot setup` links nothing (no skill links, no `~/.local/bin/pilot`), copies the extension
    to `~/.browser-pilot/extension` and prints the command's full path. The browser loads the extension from that
    copy, which every `pilot` command refreshes, so it survives plugin updates.
  - The skills give Claude the command's full path through `${CLAUDE_SKILL_DIR}`, which works in both kinds of
    install.
- `test/install.sh` installs a copy of the working tree as a plugin and with `./install.sh` in throwaway home
  folders and checks what each leaves behind (25 checks, no browser needed), including that every skill's
  description fits the 1024 characters claude.ai accepts.
- **Form flows, part by part: `pilot flow`.** A multi-step form is taken from the original one part at a time and a
  rebuild is checked one part at a time, so that nothing about the flow has to be guessed.
  - `pilot flow start NAME`, then for each step `pilot flow part "NAME" --next BUTTON`: records the fields with the
    groups they are nested in (fieldset legends, a dialog, a same-origin frame, a shadow root), changes every
    radio, checkbox and short select once and puts it back to see what it shows, hides, enables or fills, presses
    the part's button with nothing filled in and records each message with the field it stands at, and enters a
    value of the wrong kind where the field's type or markup says what kind it wants.
  - What is done between two parts (`fill`, `select`, `check`, `click`, `upload`, `press`) is recorded as that
    part's way through, by what each control is and is called. `pilot flow try REF VALUE` records what the page
    says about one more wrong value. A password is never kept.
  - `pilot flow end --submit BUTTON` presses the submit, records the request it made and which entry each value of
    it came from, and writes `FLOWSPEC.md`, one `parts/NN-name.md` per part and `flowspec.json`. Capturing is
    refused unless `pilot sim on` or `pilot guard on` holds the tab's writes (`--live` overrides).
  - `pilot flow check SPEC URL [--part N]` does the same things to a rebuild, with its writes held, and reports per
    part: fields, kinds, nesting, choices, messages, the way through, and at the end the request, value for value.
  - New module `src/flowspec.mjs`; `test/flow.sh`; `/rebuild/NAME` variants in `test/forms-server.mjs`.
- `pilot query KIT QUERY...` answers from a kit instead of having its files read: the exact declarations of the
  elements that match a text, a tag, `tag:text` or an attribute selector, the text style they inherit, where they
  sit, the parent that draws their box, and their hover and breakpoint variants. Elements with identical styles are
  printed once. `--tree` adds the subtree within `--budget` characters, `--json` gives the same as data, and
  `pilot query KIT --summary` gives the page in a screenful. New module `src/query.mjs`. Needs no browser.
- `pilot verify --clip Y0,Y1` compares one band of the page on both sides, for a rebuild of the top or of one part
  of a long page. A rebuild much shorter than the original now gets a `note` line that says so and gives the
  `--clip` to use, instead of reading as a failed rebuild.
- `pilot scaffold --static` writes hand-editable output: class names that say what an element is (`nav__link`,
  `nav__button-sign-in`; a rule shared by many elements keeps what they have in common), and colours used by two
  or more rules as variables in `:root`. `--hashed-classes` gives the previous short hashed names.
- **Same-origin iframes can be driven.** `pilot snap` lists the content of an `<iframe>` of the page's own origin
  under its `iframe` line, with refs; `text=`, `label=`, `role=` and CSS locators find controls inside it; clicks
  and typing land there; text that appears inside the frame is part of what an action reports. A frame of another
  site is still one line.
- `label=` finds a control inside a shadow root by its `aria-label` or by a `<label>` in that shadow root.
- `test/forms.sh` with `test/forms-server.mjs`: a four-step wizard driven from the first field to the confirmation
  (nested fieldsets, a conditional group, dependent selects, repeatable rows, a listbox that is not a `<select>`, a
  date and a slider, a form in an iframe, a field in a shadow root, a dialog form, a file, a contenteditable), with
  the request the server received compared value for value with what was typed, and the same submit under
  `pilot sim on`.
- `test/verify.sh` with `test/fixture/verify/`: `verify` on a partial rebuild written with fewer wrappers, and
  `pilot query`.
- **Saved context.** What pilot knows about a project is kept on disk and given to a new session in one short
  answer, so it is not found out again.
  - `pilot context`: site captures with their routes and last check, kits with age, fidelity and last check,
    flows, simulation sessions, pages with known controls, notes, and what was done last. Captures are read from
    their own folders, so the briefing also covers captures made before this version.
  - `pilot context page [URL]`: the kits of one page, and the controls pilot has acted on there with a locator
    each. `click` and `type` remember a control when an id, a test id, a `name`, a label or its text identifies it
    alone; a later session uses the locator without a snapshot. A locator that stops matching is forgotten.
  - `pilot context note "TEXT" [--about /path]` and `pilot context forget N|all`.
  - `pilot context --delete` removes the saved context of the project, `--delete --all` of every project. Captures
    are not touched. `pilot context off|on`, `pilot context where`, `pilot context --projects`, and the environment
    variable `BROWSER_PILOT_NO_CONTEXT`.
  - Text typed into a page and the query string of an address are never saved.
- `pilot clone --reuse` hands back the newest kit of the address in the tab instead of capturing it again.
- `pilot snap --diff` prints only what is new, changed or gone since the last snapshot of the tab.
- `test/context.sh` and `test/fixture/context.html`.
- `pilot sim off --restore` puts browser storage back even after requests were let through with `--send-to-server`,
  for when everything sent only read (a search, a price, a delivery date). Without it, storage is still left as the
  page changed it, and the message now says how to restore it. Adding a `--send-to-server` rule says so too.

### Changed

- **The skills are renamed:** `browser-pilot` is now `clone`, `site-scaffold` is now `scaffold`, and `flow-sim`
  keeps its name. A script install lists them as `/clone`, `/scaffold` and `/flow-sim`; the plugin, now called
  `pilot`, as `/pilot:clone`, `/pilot:scaffold` and `/pilot:flow-sim`. The skill folders and the links `pilot setup`
  makes keep their old names, so an existing script install needs nothing. Anyone who installed the plugin while it
  was called `browser-pilot` uninstalls it and installs `pilot`; with both, every skill is listed twice.
- **The command moved from `bin/pilot` to `scripts/pilot`**, because claude.ai does not accept a plugin with a
  top-level `bin/` folder. After updating a script install, run `./install.sh` again: it replaces the
  `~/.local/bin/pilot` link, which otherwise leads nowhere. `pilot setup` now replaces any `~/.local/bin/pilot`
  link that leads nowhere, and reports `NOT linked: it already points elsewhere` when that name belongs to another
  program, as it does for the skills.
- Every release raises the version in `extension/manifest.json` and `.claude-plugin/plugin.json` together, because
  Claude Code installs a plugin update only when the plugin's version changes.
- `pilot fill` and `pilot type` set the value of a date, time, month, week, colour or slider field directly, with
  the `input` and `change` events, instead of typing into it. A value the field does not take is refused with the
  form it takes (`takes a date as YYYY-MM-DD`), and the field is left as it was.
- An action reports what it changed while a simulation is on, as it does without one (`appeared:`, `new text:`,
  `gone:`). The simulation's own "before", which `pilot sim state` compares with, is put back after each report.
- `pilot verify` places a text by where its words are drawn (recorded as `tb` in `design/layout.json`) and compares
  the box around it with whichever element draws that box on each side. A button whose words sit directly in it no
  longer differs from one that wraps them in a span. Kits captured before this version have no `tb` and are
  compared as before.
- `pilot sim on` pins its tab as pilot's target until `pilot sim off`. Commands no longer move to another tab
  that the user opens or switches to while a simulation is on, where a click would be real. `pilot sim off` gives
  back the tab pinned before, or follows the active tab again; `--tab` still reaches any tab.

- `pilot clone` notes it when a kit of the same address already exists.
- `pilot open` and `pilot goto` add a line when the page is known from saved context.
- The skills tell Claude to start a session with `pilot context`.

### Fixed

- **The `QA`, `flow-sim` and `scaffold` skills each carry their own `pilot` launcher** (`skills/NAME/pilot`) and
  tell Claude to run `"${CLAUDE_SKILL_DIR}/pilot"` when `pilot` is not on `PATH`. The path they gave before,
  `${CLAUDE_SKILL_DIR}/../../scripts/pilot`, only works when the `../..` is resolved after following the skill's
  link; in a first QA run Claude shortened it by hand to `~/.claude/scripts/pilot`, which does not exist.
- `design/outline.txt` and each section's `outline.txt` left out everything inside a `display: contents` element
  (a nav's buttons wrapped in one, for instance). Its children now take its place in the outline.
- `pilot snap` left out a text of one character, so a value such as `5` on a review screen was missing. One
  letter or digit is now listed; a lone punctuation mark still is not.
- Typing into a date field left it empty, and filling a slider clicked its middle and then typed, which set it to
  the middle value.
- `pilot open` on a slow connection could report the new tab as `about:blank`. It now waits for the address to
  leave `about:blank` before it reports.
- A frame from another site (a payment provider's) that appeared after the simulation started, for example after
  `pilot sim on --reload`, stayed paused before its first line of code: pilot evaluated its in-page part in a frame
  that had no document yet, and that call never returned. The frame did nothing, so its requests were neither sent nor
  answered. A frame that is still starting now gets the in-page part with its first document, and the evaluation
  that remains has a time limit. Seen with Brave 158; `test/sim.sh` failed two checks on it before this change.
- Simulation rules also matched the CORS preflight (`OPTIONS`) of a cross-origin request. A rule with `--body` or
  `--status` then answered the preflight without the headers a preflight needs, so the browser refused the real
  request and the page saw a network error instead of the rule's answer. Preflights now pass untouched and are
  matched only by a rule that names `OPTIONS`; they are no longer logged, and no longer counted as sent on
  purpose (which had stopped `pilot sim off` from restoring storage).
- `pilot sim values FIELD` missed values listed in a constant and checked with `.includes()` or `.indexOf()`
  (`const l = ["CARD", "BANK_ACCOUNT"]; … l.includes(x.type)`), as bundlers write it. They are now found.
- `pilot sim log N --json` printed the whole log instead of entry N.
- The simulation report cut long addresses at the end, which hid the endpoint name. They are now shortened in the
  middle, and `pilot sim log N` shows the address in full.
- Resources refused by the browser's own content blocker (`net::ERR_BLOCKED_BY_CLIENT`, for example Brave Shields)
  were listed as page errors after a simulated request and could push a real error out of the three shown.

## [0.3.0] - 2026-11-26

**Reload the extension.** It gains the `tabGroups` permission.

### Added

- **Tabs of its own.** Pilot opens as many tabs as the work needs, drives them and closes them again, without the
  user opening anything.
  - `pilot open URL [URL…]` opens one tab per address, attaches to each and prints a handle per tab (`t1`, `t2` …).
    `--bg` opens in the background, `--name` gives a tab a name, `--window` uses a new window, `--keep-target`
    leaves the current target alone, `--no-group` skips the tab group.
  - `--tab` accepts a handle or a name. `PILOT_TAB` and `PILOT_BROWSER` in the environment set the default target
    for a shell, so several agents can each work in their own tab.
  - A tab that a driven page opens (a link with `target=_blank`, `window.open`, a sign-in popup) becomes pilot's
    own and is reported in the output of the command that caused it.
  - `pilot tabs` marks pilot's own tabs; `--mine` lists only those. `pilot status` counts them.
  - `pilot close --all` closes every tab pilot opened. `pilot focus [TAB]` brings a tab to the front.
  - Pilot's tabs are shown as one tab group named "Pilot" where the browser has tab groups.
  - The list of pilot's tabs and the pinned target are kept by the extension for the browser session, so they
    survive a restart of the daemon.
- **JavaScript dialogs no longer freeze a command.** A dialog a command causes is answered at once and reported: an
  alert is closed, a `confirm` or `prompt` is answered Cancel. `pilot dialog accept [TEXT]` and `pilot dialog
  dismiss` answer the open dialog or choose the answer for the next one.
  A capture's own working tab answers dialogs the same way, so a page that raises an alert while loading no longer
  stalls `pilot site` (the other commands that work in a tab of their own share that code).
- `pilot upload [REF] FILE…` puts files into a file input.
- `test/tabs.sh`, with the fixtures `test/fixture/tabs.html` and `greets.html`.
- A documentation set under `docs/`: installation, getting started, user guide, architecture, security and
  privacy, support matrix and known limitations, troubleshooting.
- `SECURITY.md`, `CONTRIBUTING.md`, this changelog, and `CLAUDE.md` with the rule that every change is documented
  in the same change.

### Changed

- **`pilot close` refuses a tab pilot did not open.** It used to close whatever tab was the target. Closing one of
  the user's own tabs now takes `--force`.
- `pilot open` records the tab as pilot's own and accepts several addresses.
- Every command that targets a tab enables the page domain on it, and a command on a tab with an unanswered dialog
  fails with a message instead of waiting for a timeout.
- `README.md` is now an overview that links into `docs/`. The installation steps name all three skills.

### Fixed

- `pilot open localhost:3000` and `pilot goto 127.0.0.1:8080/x` are opened as `http://` addresses. They used to be
  passed on as written, which the browser does not treat as a web address.
- The pinned target was lost when the daemon restarted, and the next command then acted on whatever tab was in
  front. It is now restored.

## [0.2.0] - 2026-11-24

**Reload the extension.**

### Added

- **Flow simulation** (`pilot sim`, skill `flow-sim`): follow a flow past a step that must not really happen and
  capture what comes next. Requests that change data are answered in the browser and never sent.
  - Answers are shaped from evidence and labelled with their source: the server's own earlier answer, a recorded
    resource of the same kind, the fields a GraphQL operation selects, a user rule, or a marked placeholder.
  - Read tracing: which fields the page read from an answer and which it looked for and did not find.
  - Coverage of frames of other sites, workers, beacons, form posts, and WebSocket and data-channel frames.
  - Identifiers invented by a simulated answer stay in the browser: later requests that carry one are answered
    locally, and such a value in a request header is removed.
  - `pilot sim rule` to shape answers (`--status`, `--body`, `--from-call`, `--echo`, `--set`, `--del`, `--empty`,
    `--merge`, `--hold`, `--delay`, `--fail`, `--trace`, `--once`, `--send-to-server`).
  - `pilot sim flags` and `pilot sim values FIELD`: fields that gate UI in real answers, and the values the site's
    own code compares a field with.
  - `pilot sim state`, `pilot sim mark`: save what appeared as a state of a kit.
  - `pilot sim variants`: the loading, empty and error state of each route.
  - `pilot sim off` restores local storage, session storage and deleted cookies, and reloads the tab.
- `pilot explore KIT --writes`: under simulation, click every submit, save, pay and delete control and capture
  what follows.
- `pilot site add SITE --current [--as /route]`: add the screen showing in the tab as a route of a site capture.
- Kits captured under simulation carry `sim/SIM.md`, a caveat in `BRIEF.md` and a note on the affected endpoints
  in `api/API.md`.
- `test/sim.sh` with `test/server.mjs`, a fixture server that records every write it receives.

### Changed

- While a simulation is on, `click`, `type`, `press`, `goto`, `reload`, `back` and `forward` end with a report of
  the requests that were held or changed.
- The write guard now also holds persisted GraphQL operations whose name reads like a mutation.
- `pilot setup` links three skills.

### Security

- Fail-closed behaviour when a controller is lost. If the daemon stops or is killed, the extension fails every
  write it was holding, and a simulated page refuses writes until it is reloaded.
- If debugging is cancelled from the browser's bar while requests of a tab are being intercepted (guard or
  simulation), the extension reloads that tab.
- On reconnecting, the extension detaches tabs whose interception was started by an earlier daemon.
- Card numbers, security codes and password fields are kept out of simulation logs and out of echoed answers.

## [0.1.0] - 2026-11-22

The first version.

### Added

- **Clone kits** (`pilot clone`, skill `browser-pilot`): a static mirror with measured fidelity, sections with
  exact styles, design tokens, the accessibility tree, repeated patterns as data, interactions, recorded API
  calls, an offline replay of the original application, shipped scripts and published source maps.
- `PORT.md`: a plan for building the captured page in the codebase around the working directory, in that
  codebase's stack. `--source-stack` plans for the source site's stack instead.
- `pilot verify` (pixels, per-element differences, accessibility tree) and `pilot contract` (recorded API
  responses against a backend).
- `pilot pick`, `pilot serve`, `pilot target`, `pilot map`, `pilot scrub`.
- Flows and states: `pilot record`, `pilot explore`, `pilot crawl`.
- **Whole-site scaffolding** (skill `site-scaffold`): `pilot site` captures every route of a site, `pilot scaffold`
  generates route files and components from per-element computed styles, `pilot site verify` measures the result
  and writes `COVERAGE.md`.
- Browser driving: `tabs`, `use`, `open`, `goto`, `snap`, `click`, `hover`, `type`, `press`, `select`, `scroll`,
  `wait`, `shot`, `text`, `html`, `eval`, `console`, `net`, `cookies`.
- The write guard (`pilot guard`).
- Capturing and driving tabs that are not visible: background tabs, minimised windows, unloaded tabs.
- The extension bridge: a Manifest V3 service worker paired with a local daemon by an HMAC handshake; several
  browsers and profiles at once; `pilot connect` for a browser started with a remote debugging port.
- `test/smoke.sh`, `test/hidden.sh`, `test/scaffold.sh`.
