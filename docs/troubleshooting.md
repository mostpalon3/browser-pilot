# Troubleshooting

Symptoms, their causes and what to do. Start with these three commands; most problems show up in one of them.

```bash
pilot status                          # daemon, connected browsers, target tab, attached tabs
tail -n 50 ~/.browser-pilot/daemon.log
BROWSER_PILOT_DEBUG=1 pilot <command>  # errors with stack traces (set it before the daemon starts: pilot stop first)
```

The extension's toolbar popup shows the browser's side: **Connected to Claude**, **Waiting for Claude** or
**Off**, with the last error underneath.

## Installation and connection

### No browser is connected

`pilot status` prints `browsers none connected`.

| Check | Fix |
|---|---|
| The extension is not loaded in this browser profile | Load it: [Installation, step 3](installation.md#3-load-the-extension). Each profile needs it once. |
| The popup says **Off** | Switch on **Allow Claude to connect**. |
| The popup says `not paired: run pilot setup` | The extension folder has no pairing file. Run `pilot setup`, then reload the extension. |
| The popup says `daemon failed pairing check` | The extension was loaded from a different folder than the one the daemon runs from, so the keys differ. Remove the extension, run `pilot setup`, and load the folder that command prints (`~/.browser-pilot/extension` in a plugin install, `extension/` in the repository in a script install). |
| The popup says `daemon not running` | Run any `pilot` command; the daemon starts by itself and the extension reconnects within a few seconds. |
| The extension shows an error badge on the extensions page | Open the error, note it, reload the extension. If it persists, report it with the text of the error. |

### `pilot: command not found`

In a script install, `~/.local/bin` is not on `PATH` (the installer says so when it links the command), linking
failed, or the link still leads to `bin/pilot` from before the command moved to `scripts/pilot` (run `./install.sh`
again). Call `~/.claude/skills/browser-pilot/scripts/pilot` meanwhile.

A plugin install never puts `pilot` on `PATH`; use the full path `setup` printed. See
[Installation](installation.md#the-pilot-command-is-not-found).

### `Unknown command "…". Did you mean: pilot …?`

The name is not a pilot command; the closest ones are named (`go` → `goto`, `screenshot` → `shot`). `pilot help`
lists every command, and `pilot help NAME` explains one without running it.

### `Browser Pilot needs Node 20 or newer`

Install a current Node.js release and run the command again.

### `Port 17373 is used by something else`

Another program listens on the daemon's port. Choose another port:
[Installation, Configuration](installation.md#configuration).

### `The Browser Pilot daemon did not start`

Read `~/.browser-pilot/daemon.log`. The usual causes are a port conflict and a syntax error in a locally edited
source file.

### The skills are not listed in Claude Code

- Start a new Claude Code session.
- Run `pilot setup` and read its `skill` lines. `NOT linked: … already points elsewhere` means a link of that name
  exists and points to another folder. Remove that link and run `pilot setup` again.
- If the repository folder was moved, the old links are broken. Remove them
  ([Uninstall](installation.md#uninstall)) and install again.
- In a plugin install, `claude plugin list` shows whether `pilot` is installed and enabled. Its skills are
  listed as `/pilot:clone`, `/pilot:scaffold`, `/pilot:flow-sim` and `/pilot:QA`.

### Publishing to the organisation library says `That folder holds no plugin`

The folder also holds `.claude-plugin/marketplace.json`, and the publishing step then does not recognise the
plugin. Publish from a copy without that file: [CONTRIBUTING, Making a release](../CONTRIBUTING.md#making-a-release).

### Every skill is listed twice

Browser Pilot is installed both as a plugin and with the installer script. Keep one: remove the plugin with
`claude plugin uninstall pilot@browser-pilot` (or `pilot@claudeai-organization-library`), or remove the script install's skill links
([Uninstall](installation.md#uninstall)).

### Changes from `git pull` have no effect

The daemon does not restart while a recording, a write guard or a simulation holds a tab. Finish that, or run
`pilot stop`. If files under `extension/` changed, reload the extension as well.

## Tabs and pages

### `… is an internal browser page and cannot be driven`

The target tab shows a browser page (`brave://`, `chrome://`, the extensions page, a new tab page). Switch to a
normal web page, or name one with `--tab`.

### `pilot use needs a tab`

`pilot use` was given no tab, often because a shell variable was empty (in zsh, `set -- $pair` does not split a
string into words). The target was left as it was. Name the tab (`pilot use t3`, `pilot use orig`), or say
`pilot use active` to follow the tab in front. In scripts, prefer `--tab NAME` on each command.

### `No tab matches "…"`

Run `pilot tabs` and pass a tab id, or a distinctive part of the title or URL. For a handle or a name (`t3`,
`orig`), the message lists pilot's own tabs as they are now. If it says `pilot has no tabs of its own open now`
although you opened some, the browser was restarted (or the extension reloaded): pilot keeps its handles and names
in the browser session, so they went with it, and the tabs it had opened now count as yours. The daemon was not
restarted for this. Open the pages again with `pilot open URL --name NAME`.

### The wrong tab or browser is used

Commands follow the browser you focused last. Use `--browser NAME` or `--tab`, or pin a tab with `pilot use TAB`.
`pilot use active` removes the pin.

### `The tab … was unloaded by the browser to save memory and did not come back within 20s`

Click the tab once so the browser loads it, then run the command again.

### The "started debugging this browser" bar does not go away

A tab stays attached for ten minutes after interactive commands, and for as long as a recording, a guard or a
simulation is active. `pilot detach` or the popup's **Release tabs** releases everything now. Pressing **Cancel**
on the bar is also safe; a tab under simulation is reloaded when you do.

### A page behaves differently while attached

A few sites detect an attached debugger. Release the tab (`pilot detach`) and reload it.

## Tabs of its own and dialogs

### `… was not opened by pilot`

`pilot close` only closes tabs pilot opened. The tab named is one of your own. If you do want it closed, repeat the
command with `--force`. `pilot tabs` shows which tabs are pilot's (they carry a handle such as `t3`).

### `pilot tabs --mine` is empty although its tabs are still open

The list is kept for the browser session by the extension. When the browser restarts or the extension is reloaded,
the tabs still in the "Pilot" tab group are taken back the first time pilot lists its tabs, as `t5 (restored)`.
After a reload of the extension, a daemon that kept running gives them their handles and names back; a daemon that
restarted too cannot, and the tabs show as `(restored)`: name one again with `pilot open URL --name NAME`, which
reuses the tab already showing that address. They are missing when the browser did not restore the group, when they were moved out of it, or when the extension
loaded is older than 0.4.2 (`pilot status` then says `reload the extension`). Close such tabs by hand, or by id with
`--force`.

### `reload the extension: this browser runs Browser Pilot 0.4.1, the folder holds 0.5.0`

The extension folder was updated, but the browser keeps running the build it loaded until it is reloaded. Open the
extensions page, find Browser Pilot and press its reload button, once in each browser profile that uses it.

### `pilot open` used a tab that was already open instead of opening a new one

One of pilot's own tabs already showed exactly that address, so it was used again (the output says `already open,
so used again`), to stop the same page piling up in the Pilot group. Add `--new` for a second tab of the same page.
A name that is taken by a tab showing another page is refused: load the page there with `pilot goto URL --tab NAME`,
or pick another name.

### `A confirm dialog is open in this tab and holds the page still`

A JavaScript dialog came up while no command was running, so it was left on screen. Answer it in the browser, or
with `pilot dialog accept` or `pilot dialog dismiss`. Every other command on that tab waits for that.

### An action reports `→ Cancel, the default`

The page asked a question with `confirm` or `prompt` and pilot answered Cancel. To answer yes, run
`pilot dialog accept` (for a prompt, `pilot dialog accept "text"`) and repeat the action. The choice holds for one
dialog; `--always` keeps it until `pilot dialog default`.

### A click opened a tab but the output did not mention it

- `pilot open` printed a note about an older extension build: reload the extension. Builds before 0.3.0 cannot hand
  a new tab to pilot.
- Otherwise run `pilot tabs`. A tab is only picked up when the page that opened it was being driven by a pilot
  command at that moment.

### Commands go to the wrong tab when several are open

The unnamed target is a single pin shared by everyone using the daemon. Pass `--tab` on each command, or set
`PILOT_TAB` in the shell.

### `… takes a date as YYYY-MM-DD; "…" is not that`

Date, time, month, week, colour and slider fields are set to a value, not typed into, and the browser only takes
its own form of it: `2027-03-15`, `14:30`, `2027-03`, `2027-W11`, `#3848c7`, or a number inside the slider's
range and on its step. The field is left as it was.

### A field inside an iframe is not in the snapshot

A frame of the page's own origin is listed with refs. A frame of another site appears as an `iframe … (another
site …; it is on screen at X,Y W×H …)` line, followed by `frame of another site …` and its controls read through
DevTools, each with its place (`textbox "Search apps" at 220,295`): use `pilot click --at X,Y` and
`pilot type --at X,Y TEXT` there. If that second part is missing, the frame is inside another frame, or it had not
loaded yet (take `pilot snap` again). Or open the frame's address in a tab of its own (`pilot open URL`) when the flow allows it.

### `The tab pilot was working in (t2) is closed, and pilot does not move on to another tab by itself`

The tab that `pilot open` or `pilot use` had made the target was closed: by `pilot close` (`close --all` closes the
target too), by the page itself, or by the user. Rather than act on whatever tab is in front, which is often one of
your own signed-in tabs, pilot refuses every command that does not name a tab. The message says what is in front
now. Say which tab is meant: `--tab t3` on the command (`pilot tabs` lists them), `pilot use t3`, `pilot open URL`
for a new one, or `pilot use active` to follow the tab in front from now on. A restart of the daemon forgets that
the target was closed, and commands follow the active tab again.

### Something inside a frame, a chart or a panel does not scroll

`pilot scroll down` scrolls the page (or its main scrolling element), not a list, panel or frame of another site
inside it. Turn the mouse wheel over it instead: `pilot scroll down --at X,Y` (or `up`, or a number of pixels), at a
point of `pilot shot`. If the output says `the page itself scrolled`, nothing under that point could scroll further
that way: pick a point inside the area, or check with `pilot shot` that it is on screen.

### `e20 is a ref from the last snapshot, which was of another tab`

The ref was handed out by a snapshot of one tab, and the command, given no `--tab`, would have acted on another
(often one a `pilot open` made the target since). Add the `--tab` the message names, or take `pilot snap` on the tab
you mean and use its refs.

### A value typed with `--enter` did not stick (a spreadsheet cell comes back empty)

Some pages ignore text that is inserted in one go and only react to key presses: Google Sheets' grid is one. Type
key by key: select the cell (the name box: `pilot type NAMEBOX_REF M12 --clear --enter`), then
`pilot type --focused "TEXT" --slow --enter`. `pilot type REF TEXT --enter` also waits for the page to go quiet
before pressing Enter, at most about a second; an editor that takes longer still commits what it had. Type without
`--enter`, check the field (`pilot text REF`), then `pilot press Enter`. In a spreadsheet, check that the ref really is the formula bar or the cell editor: a ref taken
from a snapshot before the cell was selected can point at something else.

### `Usage: pilot fill REF TEXT (got only "…")`

`fill` was given one argument. Usually the REF came from a shell variable that was empty, so the text took its place.
Check the variable (in zsh, `$(…)` that matched nothing), or use a locator: `pilot fill 'label=Search' "Quality"`.
To empty a field: `pilot fill REF ""`.

### `SyntaxError` from `pilot eval`

`pilot eval` accepts what the DevTools console accepts: statements, top-level `await`, and a `const` declared again.
A `SyntaxError` is then the script itself; in a shell, quote it with single quotes so `$` and backticks reach the
page unchanged.

### `Unknown key "…". Keys: …`

`pilot press` takes one character or a named key from that list (`F2`, `Shift+F10`, `ArrowDown`, `Meta+k` …). Spell
the key as listed; for several characters, use `pilot type`.

### A dialog has no refs in the snapshot

It may live in a **closed** shadow root, which no script on the page can see into. `pilot snap` reads it through
DevTools and lists it after the snapshot as `closed shadow root in …`, with its controls' places on screen; use them
with `pilot click --at X,Y`. If nothing is listed either, it may be drawn on a canvas or be inside a frame of
another site (`pilot shot`, then `click --at`).

### A click reports `the page's own click handler stopped this link`

The link has a real address, but the page's script cancelled the click: a step menu whose links only work while the
menu is expanded, a guard that wants the current step saved first, or a link reserved for a later state. pilot
names the address the link leads to. Do what the page wants first (open the menu, save), or open the address with
`pilot goto URL` when going there directly is what you meant; the server may still send you back.

### `… is behind eN div, a layer over N% of the page`

Something covers most of the page: an open dialog's backdrop, a drawer, a cookie banner over everything. The
controls behind it are still in the snapshot (`pilot snap` says `covered by …` under its header) but a click would
land on the layer. Close it first, with its close or cancel button or `pilot press Escape`. `--force` clicks anyway,
which on such a layer usually closes it or does nothing.

### `pilot net` shows nothing, or not the request I am looking for

- The first `pilot net` on a tab only starts capturing: nothing from before it is known. `pilot net --reload` loads
  the page again under capture.
- Without `--all` only API calls are listed; the last line says how many image, script and style requests were left
  out.
- Bodies are cut to keep the list readable (`… (N more characters: --full)`): `pilot net --bodies --full --filter RE`
  gives one request's body whole.

### `pilot upload` says there is no file input

Give the control that opens the file chooser as REF (`pilot upload "text=Add photos" FILE`): it is clicked, and
the chooser it opens is answered with the files without ever showing. When it opens none, the one file input next to
it is used. Pages that use the file-system picker API (`showOpenFilePicker`) instead of an input are not supported.

## Saved context

### `pilot context` says nothing is saved, in a project that has captures

It reads the `.pilot/` folder of the project around the current directory. Run it from inside that project.
`pilot context where` shows which file it uses.

### `No element matches e (read as a CSS selector for an element <e>, which is not an HTML tag)`

A target that is one plain word is read as a CSS selector, and pilot says when that word is not an HTML tag. Usually
a ref lost its digits (`e` from a script that cut `e12` short) or text was given without `text=`. Use the ref as
`pilot snap` or `pilot find` prints it, or `pilot click 'text=Quality'`.

### `No element matches text=…`

`text=` matches any case, and a part of the text when nothing matches it whole, on the page and its frames of the
same site. When the output goes on with `It is not on the page itself but inside a frame of another site …`, use the
`pilot click --at X,Y` it gives. Otherwise the text is not on screen yet (open the menu or tab that shows it), or it
is worded differently: `pilot find PART` lists what says a part of it.

### A locator from `pilot context page` fails with `No element matches`

The page has changed since the control was remembered. The locator has been dropped from the saved context; run
`pilot snap` and act on the control by its ref.

### The briefing lists a capture that no longer reflects the site

It shows the age of every capture but does not look at the live page. Capture again (`pilot clone`,
`pilot site`), and delete the old folder if it is no longer wanted.

### Nothing new is being saved

`pilot context where` says whether saving is on. `pilot context on` switches it back on for the project. If
`BROWSER_PILOT_NO_CONTEXT` is set in the environment the daemon was started in, unset it and run `pilot stop`.

### `pilot snap --diff` prints the whole page

It does so for the first snapshot of a tab, after a navigation, when the snapshot options differ from the last
one, and when listing the changes would take more room than the page.

## Cloning and verifying

### Mirror fidelity is below about 97%

Open the kit's `screens/mirror-diff.png` to see where, and read "Caveats" in `BRIEF.md`. Animated content,
canvases and cross-site embeds differ between any two renders. If the difference is a section that had not
finished loading, run the capture again.

### The kit has no `api/` folder

API calls are recorded only with `pilot clone --reload` or during `pilot record`. Capture again with `--reload`.

### `pilot verify` reports a vertical shift on every element

One element near the top is the cause, and the report names it first. Fix that one and run the check again before
reading the rest.

### `pilot verify` fails on a page that was only partly rebuilt

The report has a `note` line: `the rebuild's content ends at y=… and the original is …px tall`. Everything below
the rebuild is counted as missing. Compare the part that exists with the `--clip Y0,Y1` printed there, or with
`--section N` or `--selector CSS`.

### `--clip takes the top and bottom of the band in page pixels`

`--clip` wants two numbers, top first: `--clip 0,1320`. It cannot be combined with `--section` or `--selector`.

### `pilot query` says `nothing on the captured page holds that text`

The text is matched inside one element, ignoring case. Use fewer words, or ask by tag (`pilot query KIT button`)
or attribute (`pilot query KIT "a[href*=pricing]"`). `This kit has no per-element style data` means the kit was
captured with `--lite` or `--no-scaffold`: capture it again without.

### `pilot scaffold` lists conflicts

Files that already existed and were not written by an earlier scaffold are never overwritten. Use `--force` to
replace a starter placeholder; merge by hand into anything real.

### `pilot qa` reports something that is fine

- `contrast` is measured against the nearest solid background colour. Text over an image or a gradient is not
  judged at all; text over a semi-transparent layer is judged against the colours mixed.
- `clipped-text` as a note means the text is shortened on purpose (ellipsis or line clamp). As a warning, its box
  hides part of the text.
- `overlap` leaves out text covered by an opaque layer (a dialog over the page). Two transparent layers of text on
  one spot are reported even when the design means it.
- `small-target` is only judged at 480 px and below, and leaves out links laid out as text.
- A finding that is intended stays in the list; say why in the QA summary instead of changing the page.

## Form flows

### `Capturing a flow presses its buttons with empty and wrong values, and ends with its submit`

`pilot flow start` needs the tab's writes held. Run `pilot sim on` first (preferred: the page gets believable
answers and can show its next screen) or `pilot guard on`. `--live` is for a form that is yours to submit for real.

### `No field is visible on this page right now`

`pilot flow part` records what is showing. Open the step first; `pilot snap` shows what is there. A step with
buttons only is recorded with `--buttons-only`.

### `… is not a field of this part`

`pilot flow try` works on a field that is visible now. A field that appears after a choice needs that choice made
first (`pilot check "label=Business"`, then try).

### A part's summary says the button `moves on` with nothing filled in

The original does not validate that step, or validates it on the server. The capture tried to go back with a
"Back" button; if the note says it could not, go back yourself before filling the part in.

### `pilot flow check` says a field is missing that is clearly there

Fields are matched by role and accessible name. A rebuilt field with another label, or one whose `<label>` is not
connected to its input (`for`/`id`, or wrapping), has another name. `pilot snap` on the rebuild shows the name it
has.

### `pilot flow check` stops with `Later parts cannot be reached until this one works`

The values that got through the original do not get through the rebuild at that step. The line above it names the
step of the way through that failed. Fix that part and run the check again.

## Simulation

### `pilot sim on` says it knows nothing about the API yet

It was switched on after the page had loaded. Run `pilot reload` once, or start with `pilot sim on --reload`.

### The page shows a banner that it refuses to send

The simulation ended without `pilot sim off` (the daemon stopped, or an hour passed without a command). This is
the fail-closed behaviour. Reload the tab to return to the live application.

### The page does not move on after a simulated request

The answer did not contain what the client expects. Read the `looked for, not in the answer:` line of the report,
use `pilot sim values FIELD` to see what the site's code compares the field with, and shape the answer with
`pilot sim rule`. See [User guide](user-guide.md#when-the-page-does-not-move-on).

### `the page used the answer as text, not as a JSON object (it called .replace on it)`

The page treats the answer of that request as a string: many server-rendered apps answer a save with an HTML snippet
that the page writes into a notice box. The simulation's placeholder is a JSON object, so the page breaks
(`page error right after: … .replace is not a function`). Answer with text:
`pilot sim rule 'POST /path' --body '…'`, then repeat the action. When the client code does not show what the text
normally says, a single space (`--body ' '`) is the least that invents nothing. `as a list` means a JSON array:
`--body '[]'`.

### `pilot reload` prints `NOT reloaded`

The current address carries an identifier that a simulated answer invented, so a real reload would send it to the
server. Navigate to a real address, or switch the simulation off.

### A request that only reads is being held

Some applications send reads as `POST` (search endpoints, GraphQL operations sent without their text). They are
held like writes. Once you are sure the request only reads, allow it:
`pilot sim rule 'POST /api/search' --send-to-server`.

### `pilot sim off` says browser storage was left as it is

A `--send-to-server` rule let at least one request reach the server, and that request may have changed something
real, so the storage the page changed is kept. If everything sent only read (a search, a price, a delivery date),
end the next simulation with `pilot sim off --restore`. Once the simulation is off, the storage from before it is
no longer remembered.

### Commands go to the simulated tab, not the tab in front

While `pilot sim on` is in effect, its tab is pilot's target, so a tab you open or switch to does not receive a
click meant for the simulation. Name another tab with `--tab`, or end the simulation with `pilot sim off`.

### `--keep … --restore puts storage back. Use one of them.`

`pilot sim off --keep` leaves the simulated screen and its storage as they are; `--restore` puts storage back and
reloads. Choose one.

### `pilot sim on` reports an older extension build

Reload the extension on the extensions page. Until then one case is not covered: a request being held at the
exact moment the daemon is killed.

### The app went to its sign-in page under the simulation

The app tried to renew its sign-in (`POST …/oauth/token` and the like) and could not: the simulation does not send
it. Run `pilot sim off`: it takes the tab back to the address the simulation began on, puts that site's storage back
(`returned …`, then `restored …`) and reloads, which normally signs it back in. Before this version, a renewal got a
made-up answer and `sim off` could not restore a site the tab had left; if that happened, sign in again by hand. To
keep a long simulation signed in, answer the renewal with a recorded one: `pilot sim rule 'POST /oauth/token'
--from-call KIT/api/calls/…`.

### `pilot sim off` wrote no walkthrough

- The output says `walkthrough  not written: no action was taken under the simulation`, or `pilot sim walkthrough`
  says `nothing to write yet`: nothing was done through pilot on that tab while the simulation was on. Clicks made by
  hand in the browser are not recorded; do the steps with `pilot click`, `pilot type` and the like.
- `steps are not being kept`: the simulation was started with `--no-walkthrough`.
- The simulation ended some other way (`pilot stop`, the daemon was killed, an hour without a command): the steps
  were lost with it. Start again and end with `pilot sim off`.
- `walkthrough  NOT written: …` gives the reason, usually a folder that cannot be written; set
  `BROWSER_PILOT_DOWNLOADS` to another folder.

### The walkthrough file is very large

Each screen embeds the whole page — its HTML with every stylesheet, image and font inlined — so a style-heavy app
makes a big file (the `walkthrough` line prints the size in MB). This is expected; the file is meant to be a complete,
offline copy of each screen. To keep it small, record fewer steps, or split a long flow with
`pilot sim walkthrough NAME` at points along the way.

### A screen in the walkthrough is a flat image, not the real page

That screen could not be serialized (for example it was mid-navigation when the step was taken), so it fell back to a
screenshot of the viewport. Take the step again once the page has settled (`pilot wait idle`), or re-record that step.

## RL environment

### `No task is being recorded on this tab. Start one with: pilot rl task start NAME`

`pilot rl task stop` went to another tab than the one the task is recorded on (commands follow the active tab unless
one is pinned), or the task was already stopped. Give the tab: `pilot rl task stop --tab t2`. A task's recording
ends with the daemon too (`pilot stop`, a restart after an update): record it again with `--force`.

### `A task is already being recorded on this tab ("…")`

Each tab records one task at a time. Finish it with `pilot rl task stop`, or record the other task in another tab.

### `A task named "…" exists (…)`

Pick another name, or add `--force` to record it again over the old one (its files are replaced).

### `"…" was recorded on … under pilot sim, so its requests were never really sent there`

The task was recorded on the original with the simulation on, and the replay or determinism run was pointed at that
same origin without `--sim`: it would have sent the task's writes for real. Point it at the clone (`--url
http://localhost:3000`), add `--sim` to `pilot rl replay`, or `--live` when the original is yours to change.

### A replay step says `no way to find the control again`, or `FAIL` with `No element matches`

The control was found on the original by role and name, by pilot's locator and by its text, and none of them matches
on this copy: the clone names it differently (a button without text, an icon without `aria-label`) or does not
have it. Give the clone's control the same accessible name as the original's. A step that typed a password says
`a secret value was typed here and is not kept`: it cannot be replayed; record the task on the clone with a test
account.

### `The reset command failed before run N (exit status …)`

`--reset` runs its command with `/bin/sh` in the project folder before every run, and stops at the first non-zero
exit. Run the command by hand from the project folder to see its error; quote it as one argument
(`--reset "npm run db:reset"`).

### `pilot rl determinism` still finds differences with `--reset`

A difference with cause `a time or date` or `a random id` that remains with the clock fixed comes from the server
(a server timestamp, a database id). Make the backend's clock and id generator fixed in its test mode. `a number
that changes` usually means data left by an earlier run: the reset does not reset everything the task touches.

### `The capture holds no lists in its recorded API answers`

`pilot rl seed` found no list of objects in the GET answers of the capture's `api/calls/`. The capture was made
without recording the API (`pilot clone` without `--reload`, or a page that renders its data on the server): capture
again with `pilot clone --reload`, or `pilot site` (which records each route's API).

### `… /api/v2/state answered 404: it needs the environment's key`

In a project that already is an RL environment, the state, grade and API documentation endpoints need the key the
backend accepts (its `basic_auth` keys). Set it in the shell that runs pilot, as for `grader/runner.py`:
`AUTH_KEY=… pilot rl replay …`. Without it the database checks are left out of the score and the grader is not run.

### `database  not read: no backend answered at …/api`

Pilot asks only the app's own address + `/api` (the template's frontend proxies it to the backend). The backend is
not running, or the frontend does not proxy `/api`: start the backend, or name it with `--api http://localhost:8000/api`.
Addresses that are not on this machine are never asked, unless `--api` is given.

### `WARNING it already rewards the state before anything was done`

The environment's grader gave 1 on the database before the task was done. Either the database was not reset (the
task was already done by an earlier run: add `--reset "pnpm reset"`), or the grader passes without the task, which
is a grader defect to report.

### `WARNING the task done through the UI is not fully rewarded`

After the demonstration the environment's grader gave less than 1. Its metadata is printed beside it. The UI may not
be able to do what the grader checks, or the grader checks a field the UI never sets; compare it with
`state-diff.json`, which lists what the demonstration changed.

### `env grader "…": the environment has no task "…"`

`--grade` names a folder under `grader/tasks`, `grader/staging` or `grader/mcp` that holds a `grader.py`. Download
the tasks first (`./tasks.sh` in the template) or check the key.

### `pilot rl check` lists `captured personal data` for a value that is not personal

The values come from the "who am I" answers recorded in the project's captures (fields such as `name`, `email`,
`id`), so a test account's own name is reported too. Limit the captures it reads with `--kit`, or rename the
value in the clone; a short id that is not identifying can be left, but say so.

## Tests

### `Set BROWSER_BIN to a Chromium-based browser that accepts --load-extension`

The test scripts look for Brave at its default macOS location. Point `BROWSER_BIN` at Brave, Chromium or Chrome
for Testing. Branded Google Chrome may ignore `--load-extension`.

## Reporting a problem

Include the output of `pilot status`, the command you ran with its full output, the last lines of
`~/.browser-pilot/daemon.log`, the browser and its version, and the operating system. Remove anything from a
signed-in session before you paste it: page addresses, titles and response bodies can contain personal data.
