# Architecture

How Browser Pilot is built: its processes, how they talk to each other, what runs inside a page, and where the
code for each part lives. Intended for engineers who review, operate or change it.

- [Overview](#overview)
- [Components](#components)
- [One command, end to end](#one-command-end-to-end)
- [Pairing and authentication](#pairing-and-authentication)
- [Tabs, sessions and lifetimes](#tabs-sessions-and-lifetimes)
- [Tabs of its own](#tabs-of-its-own)
- [Saved context](#saved-context)
- [Code that runs inside a page](#code-that-runs-inside-a-page)
- [Capture and code generation](#capture-and-code-generation)
- [Request interception: guard and simulation](#request-interception-guard-and-simulation)
- [QA sweep](#qa-sweep)
- [Files on disk](#files-on-disk)
- [Source map](#source-map)
- [Design decisions](#design-decisions)

## Overview

```mermaid
flowchart LR
  subgraph machine["One workstation"]
    cc["Claude Code<br/>seven skills"] --> cli["pilot CLI"]
    cli -- "HTTP on 127.0.0.1<br/>pairing key in a header" --> d["Daemon<br/>127.0.0.1:17373"]
    d --> kits[("Captures<br/>project/.pilot/")]
    subgraph browser["Browser profile, signed in"]
      ext["Extension<br/>service worker"] -- "chrome.debugger<br/>DevTools protocol" --> tab["Tab"]
    end
    ext -- "long-poll<br/>HMAC-authenticated" --> d
  end
  tab <--> site["The web application"]
```

Everything runs on the user's machine. The daemon listens on the loopback interface only. Browser Pilot has no
telemetry and no service of its own: the only network traffic it causes is the browser's own traffic to the site
in the tab.

## Components

| Component | Where | Role |
|---|---|---|
| Skills | `SKILL.md`, `skills/site-scaffold/`, `skills/flow-sim/`, `skills/qa/`, `skills/rl-env/`, `skills/rl-tasks/`, `skills/parity/` | Instructions Claude Code loads: when to use which command, in what order, and the rules for handling what is captured. |
| Plugin manifest | `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` | Make the repository a Claude Code plugin (its root `SKILL.md` through `"skills": ["."]`, the others from `skills/`) and a one-plugin marketplace. |
| CLI | `scripts/pilot`, `src/cli.mjs` | A thin client. Starts the daemon when needed, forwards the command, prints the answer. `setup` and `stop` are handled in the CLI itself. |
| Daemon | `src/daemon.mjs` and the command modules | One background process per user. Holds the connection to each browser, the per-tab sessions and all capture, verification, generation and simulation logic. |
| Extension | `extension/` | A Manifest V3 service worker. Connects out to the daemon and relays DevTools protocol commands to tabs through `chrome.debugger`. Contains no capture logic. |
| In-page code | `src/page/` | Scripts the daemon injects into a page for the length of a command: serialising the DOM, measuring styles, reading framework internals. |
| Kit server | `src/kit-server.mjs` | A small static and replay server, started by `pilot serve` and copied into every kit as `serve.mjs`. |

The code has no third-party dependencies. The PNG codec, image diffing, HTTP handling and argument parsing are
plain Node.

### Two install layouts

The same tree runs in two layouts, and `src/util.mjs` tells them apart by where the code is (`PLUGIN`):

| | Script install (`./install.sh`) | Plugin install |
|---|---|---|
| Code | A git checkout the user keeps | A versioned folder under `~/.claude/plugins/cache/` (or `$CLAUDE_CONFIG_DIR/plugins/`, `$CLAUDE_CODE_PLUGIN_CACHE_DIR`) that the next plugin update replaces |
| Skills | Symbolic links in `~/.claude/skills/` | Loaded by Claude Code from the plugin |
| `pilot` | A symbolic link in `~/.local/bin/` | Not linked; the skills give Claude `scripts/pilot` by its full path (`${CLAUDE_SKILL_DIR}`) |
| Extension the browser loads | `extension/` in the checkout | `~/.browser-pilot/extension`, a copy refreshed by every `pilot` command |

The extension is copied out of a plugin install because the browser keeps loading an unpacked extension from the
folder it was loaded from, and a plugin's folder does not outlive an update. An isolated instance
(`BROWSER_PILOT_HOME`) uses the same copying, into `$BROWSER_PILOT_HOME/extension`.

## One command, end to end

```mermaid
sequenceDiagram
  participant C as pilot CLI
  participant D as Daemon
  participant E as Extension
  participant T as Tab
  C->>D: POST /rpc with argv and working directory
  Note over D: resolves the target tab, runs the command
  D->>E: commands, returned in the open long-poll
  E->>T: chrome.debugger.sendCommand
  T-->>E: results and protocol events
  E->>D: POST /ext/result and POST /ext/events
  D-->>C: progress lines, then the final result
```

- **CLI to daemon.** `POST /rpc` on `127.0.0.1`, with the pairing key in the `x-bp-token` header. The response is
  newline-delimited JSON: progress lines while the command runs, then one result object. `GET /status` and
  `GET /shutdown` use the same header.
- **Daemon to extension.** The extension keeps one request open against `/ext/poll`; the daemon answers it with
  queued commands, or empty after 20 seconds. Results come back on `/ext/result`. Protocol events from the browser
  are batched every 20 ms and posted to `/ext/events`.
- **Extension to tab.** Six command types exist: `cdp` (a DevTools protocol method for one tab), `chrome` (one of
  a fixed list of `tabs.*` and `windows.*` calls), `fetch` (download a URL with the profile's session, used for
  page assets), `detach`, `own` (keep the list of pilot's own tabs and the pinned target) and `group` (put tabs
  into the "Pilot" tab group).

### Two transports

| Transport | Used for | Reaches the signed-in profile |
|---|---|---|
| Extension (`ExtBrowser`) | Normal use | Yes |
| Direct DevTools websocket (`CdpBrowser`), `pilot connect PORT` | A browser started with `--remote-debugging-port`; headless setups | Only a profile started that way |

Both present the same interface to the rest of the daemon (`src/bridge.mjs`).

## Pairing and authentication

On first use (normally `pilot setup`) a random 24-byte key is generated. It is stored in `~/.browser-pilot/config.json` and mirrored into
`pilot.config.json` in the folder the browser loads the extension from (`extension/` in a script install,
`~/.browser-pilot/extension/` in a plugin install), both readable by the owning user only. The key itself is never sent between the
extension and the daemon; each side proves it holds the key.

```mermaid
sequenceDiagram
  participant E as Extension
  participant D as Daemon
  E->>D: POST /ext/hello with a random nonce and the browser id
  D-->>E: mac = HMAC(key, srv + nonce) and a random challenge
  Note over E: checks mac. A process without the key cannot pose as the daemon
  E->>D: POST /ext/poll with x-bp-auth = HMAC(key, ext + challenge)
  Note over D: compares x-bp-auth in constant time
  D-->>E: commands
```

What the daemon checks on every request:

| Check | Applies to | Stops |
|---|---|---|
| `Host` header is `127.0.0.1` or `localhost` with a port | All requests | DNS rebinding from a web page |
| No `Origin` header, and `x-bp-token` equals the key | `/rpc`, `/status`, `/shutdown` | Any web page; any caller without the key |
| Method is `POST` and `Origin` is a `chrome-extension://` origin | `/ext/*` | Web pages, which cannot send that origin |
| `x-bp-auth` matches the HMAC of the last challenge | `/ext/poll`, `/ext/result`, `/ext/events` | Other extensions and local processes without the key |

The trust boundary is the operating-system user account: a process running as the same user can read the key
file. See [Security and privacy](security.md#threat-model).

## Tabs, sessions and lifetimes

The daemon keeps one **session** per tab it has touched. Creating a session attaches the browser's debugger to
that tab, which is when the browser shows its debugging bar.

| Event | What happens |
|---|---|
| A one-off command finishes | The tab is released about 4 seconds later |
| Interactive use (`snap`, `click`, `type`, …) | The tab stays attached and is released after 10 idle minutes |
| A recording, a running capture, the write guard or a simulation is active | The tab stays attached until that ends |
| `pilot detach` | Every tab is released at once |
| No command for 120 minutes and nothing held | The daemon exits |
| The code under `src/` changed on disk | The next command restarts the daemon, unless a command is running or a tab is held |
| The daemon disappears | The extension fails any request it was holding for the daemon, then releases every tab within 5 seconds |
| The browser stops the service worker | An alarm wakes it every 30 seconds; it reconnects by itself |

**Tabs that are not visible.** For the length of a command the daemon asks the browser to treat the tab as the
focused, visible page (focus emulation), so animations, lazy loading and input work in a background tab or a
minimised window. A tab the browser unloaded to save memory is reloaded in place first.

## Tabs of its own

Pilot opens tabs for itself and must know afterwards which tabs those are, because that decides what it may close
without asking (`src/tabs.mjs`).

**Where the list lives.** In the extension's `chrome.storage.session`: tab id, handle number, name, and how the tab
came about (`open`, `tab` for one a driven page opened, `work` for a capture's working tab). That storage lasts
exactly as long as tab ids mean anything, the browser session, so the list survives a restart of the daemon and of
the service worker and cannot outlive the tabs. The pinned target is kept the same way. With an extension older
than 0.3.0, or a direct DevTools connection, the list is kept in the daemon's memory instead.

**After a browser restart.** The session storage is gone, but the browser restores the "Pilot" tab group. Once per
browser session, the first time the daemon asks for the list, the extension (`regroup` in `extension/background.js`)
adds the tabs still in that group as `by: 'restored'`, and `Workspace.list` in `src/tabs.mjs` gives them handles.
`pilot open` reuses one of pilot's tabs that already shows the address (`samePage` in `src/control.mjs`) unless
`--new` is given. `pilot status` compares the extension build the browser runs with the version in the extension
folder and says when a reload is needed.

**Frames of other sites.** `crossFrameLines` in `src/control.mjs` turns on auto-attach for the tab (left as the
simulation set it when one is on), keeps the attached `iframe` targets by session, finds each frame's element in the
page (`DOM.getFrameOwner`, `DOM.getBoxModel`) for its place on screen, and runs a read-only script in the frame's
session that returns its text and visible controls; their coordinates are the frame's own plus that place. Used by
`pilot snap` and `pilot find`.

**When the target closes.** If the pinned tab is gone (`pilot close`, the page, or the user closed it),
`resolveTarget` in `src/daemon.mjs` records it in `state.lost` and refuses every command without `--tab` instead of
falling through to the browser's active tab. `pilot use`, `pilot open` (without `--keep-target`) and `pilot sim on`
set a new target and clear it. It lives in the daemon's memory only.

**Keeping the user's tab in front.** Before each drive command, the daemon notes which tab is in front of the target
tab's window. When the command opened a tab, the browser put it in front, and the noted tab was not the target (pilot
was working behind the user's tab), `sideEffects` in `src/control.mjs` makes the noted tab active again.

**Who opened a new tab.** The browser's own `openerTabId` names the tab that was in front, not the page that opened
the new one, so it is wrong whenever pilot works in a background tab. Two events are matched instead:

1. the page pilot is attached to reports `Page.windowOpen` with the address it is opening, on that tab's session;
2. the extension reports that a tab was created (only while pilot is attached to some tab).

A created tab is paired with a report from the same browser, within about a second, whose address it carries. It
becomes pilot's own if the opening tab is pilot's own or a pilot command was acting on it at that moment; a tab
that no page reported opening is left alone. A direct DevTools connection gets the real opener from the browser.

**Dialogs.** Every session answers `Page.javascriptDialogOpening`. A dialog that opens while a command is acting on
the tab, or within three seconds after, is answered at once (alert and "leave page" accepted; confirm and prompt
dismissed unless `pilot dialog` chose otherwise). The same goes for a capture's own working tab at any time, since
nobody else is in it. Any other dialog is left open as the user's, and commands on that tab fail fast with a
message until it is answered.

## Saved context

A new session starts with no knowledge of earlier ones. `pilot context` gives it back in one short answer
(`src/context.mjs`), built from two sources that are kept apart on purpose:

| Source | Content | Why it is handled this way |
|---|---|---|
| The capture folders, read when the briefing is asked for | Kits, site captures, per-route coverage, verify reports, flows, simulation sessions | Read from `kit.json`, `site.json`, `coverage.json` and `verify/report.json`, never copied. The briefing cannot disagree with what is on disk, and captures made before this feature existed are listed too. |
| `<project>/.pilot/context/context.json` | Notes, controls pilot has acted on per page, the last 60 commands that produced or checked something | This is knowledge that exists nowhere else. |

**Known controls.** When `click` or `type` succeeds, the page is asked for a locator of the element that does not
depend on a snapshot: its id, a test id, its `name`, its label, or its text. It is kept only when it is steady (not
a generated value) and matches that element alone, checked in the page at that moment. A later session passes the
locator straight to `click` or `type`. When a saved locator no longer matches, the command fails as it would for
any missing element and the locator is removed from the store.

**What a snapshot diff compares.** A ref (`e12`) belongs to one element for as long as its document lives. The
daemon keeps the last snapshot of each tab keyed by ref and by line content, and `pilot snap --diff` prints the
lines that are new, changed or gone. A new document, different snapshot options, or a diff longer than the page
gives the full snapshot instead.

**Where the store is.** Inside a project it is in `.pilot/`, which ignores itself in git. Outside a project it is
`~/.browser-pilot/context/`. `~/.browser-pilot/contexts.json` lists the stores that exist, so they can be listed
and deleted from anywhere. Writes are synchronous read-change-write of one small file, so commands running at the
same time cannot interleave inside one.

## Code that runs inside a page

A page has two JavaScript worlds, and Browser Pilot uses both deliberately.

| World | Files | Why |
|---|---|---|
| Isolated world: same DOM, separate globals | `src/page/lib.js`, `analyze.js`, `ir.js`, `flow.js`, `qa.js`, `shared.js` | Reading the DOM and computed styles without the page being able to see or alter the code doing it |
| The page's own world | `src/page/main.js` | The only place framework internals (component trees, stores, routers) are visible |
| The page's own world, in every frame, only while a simulation is on | `src/page/shim.js` | Holding WebSocket frames, refusing writes if the simulation is cut off, tracing which fields the page reads |

Nothing is left in a page after a command, apart from the simulation shim while `pilot sim` is on.

## Capture and code generation

**Clone (`src/clone.mjs`).** One command produces a kit by combining several independent readings of the same
page:

| Reading | Module | Produces |
|---|---|---|
| The rendered DOM with shadow roots, form state and frozen canvases; the site's CSS with every `url()` localised | `page/lib.js`, `assets.mjs` | `mirror/` |
| Sections, tokens, patterns, interactions, animations | `page/analyze.js`, `kitdocs.mjs` | `sections/`, `design/`, `structure/` |
| The browser's accessibility tree | `a11y.mjs` | `structure/a11y.*` |
| Network traffic during a reload | `net.mjs`, `kitdocs.mjs` | `api/`, `replay/` |
| Scripts and, where published, source maps | `code.mjs` | `code/` |
| Every element with the declarations that reproduce it | `page/ir.js` | `scaffold/ir.json` |
| The codebase around the working directory | `target.mjs` | `PORT.md` |

After writing the mirror, the daemon renders it and compares it pixel by pixel with the live page, so each kit
states its own fidelity.

**Scaffold (`src/scaffold.mjs`, `src/emit.mjs`).** The intermediate representation in `scaffold/ir.json` is turned
into code by pure functions: declarations become Tailwind classes or CSS, the element tree becomes JSX or HTML,
repeated structures become one template over a data array. No model is involved in this step.

**Verify (`src/verify.mjs`).** Renders a rebuild, then compares pixels, per-element boxes and styles against the
kit's `design/layout.json`, and the accessibility tree against the kit's. A text is paired by its words and placed
by the box of those words, and the box drawn around it is looked up on each side, so the rebuild's nesting does
not have to match the original's. `--clip` crops both sides to one band of the page.

**Query (`src/query.mjs`).** Answers questions about a kit from the files on disk, without a browser: it walks
`scaffold/ir.json`, carries inherited text properties down the tree, and prints the matching elements'
declarations within a size budget. It exists so that a session reads a few hundred characters about the elements
it is working on instead of the whole intermediate representation.

**Form flows (`src/flowspec.mjs`, `bp.formPart` in `src/page/flow.js`).** A flow spec is built from looks at the
page, not from its code. `formPart` lists the fields a person can see, each with the chain of groups around it,
across same-origin frames and shadow roots, and keys each by role and accessible name. The daemon side changes
one control at a time and compares two looks to learn what a choice does, presses the part's button and asks the
page which text is new and which field it stands at, and keeps the drive commands issued between two parts as the
way through (`flowAct` in `src/control.mjs`). The final request comes from the simulation's or the guard's log.
`pilot flow check` runs the same procedure against a rebuild in a temporary tab under the write guard and compares
the two sets of observations, so the comparison is between behaviours, not between implementations.

**Driving inside frames (`src/page/lib.js`).** The in-page library reads the documents of same-origin iframes
directly: the snapshot walks into them, the locators search them, and a target's point is translated into the top
page's coordinates so that the mouse and keyboard input, which the browser delivers by position and focus, lands
in the frame. A frame of another origin has a document the page cannot read and is not entered. `pilot contract` (`src/target.mjs`) does
the equivalent for a backend: it requests every recorded `GET` and compares JSON shapes.

## Request interception: guard and simulation

Both use the DevTools protocol's `Fetch` domain: the browser pauses a request before it leaves and waits for the
daemon to continue it, fail it or answer it.

```mermaid
flowchart TD
  r["A request leaves the page,<br/>a frame or a worker"] --> w{"Does it change data?<br/>POST, PUT, PATCH, DELETE,<br/>GraphQL mutation, form post, beacon"}
  w -- "no" --> t{"Does it carry an id<br/>that was invented here?"}
  t -- "no" --> s["Sent to the server"]
  t -- "yes" --> l["Answered in the browser"]
  w -- "yes" --> a["Answered in the browser, from:<br/>rule, recorded, selection, sibling, placeholder"]
```

The simulation (`src/sim.mjs`) adds three things to plain interception:

1. **Coverage beyond the page.** Frames of other sites and workers are separate debugging targets. The daemon
   attaches to each as it appears, before it runs its first line, and intercepts there as well.
2. **An in-page shim.** It holds WebSocket and data-channel frames, traces reads of simulated answers, and carries
   a dead-man switch: the daemon sends a heartbeat every 2 seconds, and a page that hears nothing for 7 seconds
   refuses to send writes until it is reloaded.
3. **A fallback in the extension.** The extension tracks which requests are paused. If the daemon vanishes, it
   fails the held writes itself, lets reads continue, and tells each simulated page that the simulation ended.

Identifiers minted by a simulated answer are remembered. A later request that carries one is answered in the
browser too, and a minted value found in a request header is removed before a read is sent.

**The walkthrough** (`src/walkthrough.mjs`, `src/snapshot.mjs`). While a simulation is on, each drive command on its
tab calls `walkStep` just before it sends its input: the page serialized to tokenised HTML (the serializer in
`src/page/lib.js`, used by cloning), a JPEG of the viewport as a fallback, the control's box in viewport pixels, a
label (typed secrets replaced by dots) and the position in the simulation's log. The steps live in memory on the
simulation object. `pilot sim off` and `pilot sim walkthrough` add the screen showing at that moment and write one
HTML file. At write time `src/snapshot.mjs` turns each step's serialized page into a single self-contained HTML
string: every external reference is fetched through the user's own browser session (the `Assets` pipeline's
`fetchRaw`) and inlined as a data URI, stylesheets' own `url()` references inlined recursively, child frames inlined
as `data:` documents, and secret field values blanked. The screens (real HTML, each rendered in a sandboxed iframe by
the viewer; a screen that failed to serialize keeps its JPEG) and the steps are embedded as JSON with a small viewer
script: no network access, nothing loaded from elsewhere. A simulation that ends any other way (daemon stopped, idle
limit) writes no walkthrough.

## QA sweep

`pilot qa` (`src/qa.mjs`) opens the page in a background tab of pilot's own with console, log and network capture
switched on before it navigates (or uses the target tab as it is), then for each width: lays the page out with
`Emulation.setDeviceMetricsOverride` (phone metrics at 480 px and below), scrolls through it once to load lazy
content, and runs `qaScan` from `src/page/qa.js` in the isolated world. `qaScan` reads only the DOM and computed
styles: element boxes against the viewport, text node rectangles for overlaps, overflow against content size,
accessible names, colours against the nearest solid background. The daemon adds console errors, failed requests
from the network recorder, and same-site links fetched with GET from inside the page (`qaLinks`, `qaFetch`; risky
addresses are left out). Findings at several widths are merged by kind and element. A full-page screenshot per
width is marked with a box and a number per finding (`png.mjs` encodes it; the digits are a 5×7 bitmap font in
`qa.mjs`). The previous run of the same address is found in the same folder by `qa.json`'s `key`.

## RL environment

`pilot rl` (`src/rl.mjs`) works on recorded tasks and on running copies of an app; it adds no process.

- **Recording.** `pilot rl task start` puts a task object on the tab's session (`s.state.rltask`) and holds the
  session. `walkStep` in `src/walkthrough.mjs`, which every drive command calls before it acts, hands the step (the
  control's box, role, name and locator, and the value) to the task as well as to a walkthrough. The task takes a
  screenshot and a snapshot per step and listens to `Network.requestWillBeSent` for requests that change data
  (non-GET, not telemetry, not a GraphQL query); `pilot sim` holds such requests at the Fetch stage, after that
  event, so simulated writes are recorded too. `task stop` derives the checks and writes the files.
- **Replay.** Each run is a `withTempTab` background tab. The steps are done through the drive commands with an
  internal context (as `pilot flow` does), each control tried by role and name, then by the recorded locator, then by
  text. With `--sim`, and always for the original's side of `parity`, a `Sim` is started on the loaded page without a
  reload, with the project's captures of that origin and the task's own rules; it is stopped with storage restored.
  `--freeze` and `determinism` install a fixed `Date`, a seeded `Math.random` and `crypto.randomUUID` with
  `Page.addScriptToEvaluateOnNewDocument` before navigating.
- **Pages.** `check`, `consistency` and `states` read pages through `rlScan` and `rlControls` in `src/page/rl.js`
  (isolated world). `check` and `consistency` crawl same-origin links with `qaLinks`, which leaves out risky ones.
- **Drift** opens each kit's address in a background tab with the `Guard` and a `Recorder`, and compares the JSON
  answers with the kit's `api/calls/` using `diffShape` (from `src/target.mjs`).
- **An existing environment.** `src/rlenv.mjs` recognises a project with `grader/core.py`, reads its reset script and
  the words its rules forbid, finds its backend at the app's own `/api` (or `--api`), exports its database from
  `/api/v2/state` and diffs two exports by primary key, and calls `POST /api/grade`. It is used only for addresses on
  this machine unless `--api` is given. The CLI passes the caller's `AUTH_KEY` to the daemon in the request body for
  `pilot rl` only; the daemon puts it on that command's context and sends it as `Authorization: Basic`.
- **Seed.** `src/rlseed.mjs` is pure: it finds lists in recorded answers, infers a schema per list and generates
  records with a seeded generator (mulberry32).

## Files on disk

| Location | Contents |
|---|---|
| `~/.browser-pilot/config.json` | Port and pairing key, mode 600 |
| `~/.browser-pilot/daemon.log` | Daemon output |
| `<repository>/extension/pilot.config.json` | The extension's copy of port and key in a script install; ignored by git |
| `~/.browser-pilot/extension/` | In a plugin install: the copy of the extension the browser loads, with its `pilot.config.json` |
| `<project>/.pilot/clones/` | Clone kits |
| `<project>/.pilot/sites/` | Site captures |
| `<project>/.pilot/sim/` | Rules and logs of simulation sessions |
| `<project>/.pilot/context/context.json` | Saved context of the project: notes, known controls, log. Mode 600 |
| `<project>/.pilot/qa/` | `pilot qa` reports: `QA.md`, `qa.json`, `screens/wN.png`, `screens/wN-marked.png` |
| `<project>/.pilot/rl/` | `pilot rl`: `tasks/<task>/` (`TASK.md`, `task.json`, `grader.json`, `steps/`, `final.jpg`), `runs/` (replays: `run.json`, `final.png`), `reports/<kind>-<name>-<time>/` (`REPORT.md`, `report.json`), `seed/`, `datasets/` |
| `~/Downloads/pilot/` | Walkthroughs of simulated flows, one HTML file each (`BROWSER_PILOT_DOWNLOADS` to change; `$BROWSER_PILOT_HOME/Downloads/pilot` for an isolated instance) |
| `~/.browser-pilot/context/`, `~/.browser-pilot/contexts.json` | Saved context for work outside a project; the list of projects that have saved context |
| `<project>/.pilot/.gitignore` | Ignores everything in `.pilot/` |
| The extension's session storage | Ids of pilot's own tabs with their handles and names, the pinned tab, and whether the tabs of the "Pilot" group were taken back this session. Gone when the browser quits; the tabs still in the group are then taken back. |

## Source map

| File | Responsibility |
|---|---|
| `scripts/pilot` | Entry point: checks the Node version and loads `src/cli.mjs` |
| `skills/*/pilot` (qa, flow-sim, site-scaffold, rl-env, rl-tasks, parity) | The same entry point, reached from a skill's own folder (`${CLAUDE_SKILL_DIR}/pilot`), so no skill gives Claude a path with `../..` in it |
| `src/cli.mjs` | CLI client, `setup` (for a script install or a plugin install), daemon start and restart |
| `src/daemon.mjs` | HTTP server, command dispatch, target-tab resolution, housekeeping |
| `src/bridge.mjs` | Browser transports, extension endpoints, per-tab sessions, child sessions for frames and workers |
| `src/tabs.mjs` | Which tabs are pilot's own: handles, names, tabs that a driven page opens, the pinned target |
| `src/context.mjs` | Saved context: the briefing, notes, known controls per page, the log of what was done, deleting it |
| `src/control.mjs` | Drive commands: own tabs, navigation, snapshot refs, input, dialogs, uploads, screenshots, console, network, guard |
| `src/clone.mjs` | The clone pipeline; `pick`, `serve` |
| `src/assets.mjs` | Fetching every asset a page references through the browser's own session |
| `src/kitdocs.mjs` | Writers for a kit's API map, replay archive, design tokens and `BRIEF.md` |
| `src/a11y.mjs` | Capturing and comparing the accessibility tree |
| `src/code.mjs` | Scripts, source maps and what can be read out of bundles |
| `src/net.mjs` | Network recorder and the write guard; redaction of secrets |
| `src/target.mjs` | Profiling the target codebase; `PORT.md`; where captures are written; `contract`, `scrub` |
| `src/verify.mjs` | Comparing a rebuild with a kit |
| `src/query.mjs` | Answering questions about a kit's elements from disk (`pilot query`) |
| `src/flowspec.mjs` | Capturing a form flow part by part and checking a rebuild against it (`pilot flow`) |
| `src/flow.mjs` | Recording flows, exploring hidden states, crawling several pages |
| `src/site.mjs` | Capturing every route of a site; `site verify` |
| `src/scaffold.mjs`, `src/emit.mjs` | Generating code from the intermediate representation |
| `src/sim.mjs`, `src/simcmd.mjs`, `src/simlib.mjs` | The simulation engine, its commands, and pure helpers |
| `src/png.mjs` | PNG decode, encode, stitch, crop and diff |
| `src/walkthrough.mjs` | The steps of a simulated flow and the click-through HTML file they are written as (each screen the real page, inlined by `src/snapshot.mjs`); `walkStep` also hands each step to a task being recorded (`pilot rl`) |
| `src/snapshot.mjs` | Turns one serialized page into a single self-contained HTML string: fetches every reference through the browser session and inlines it as a data URI, inlines child frames, and blanks secret field values. Used by the walkthrough |
| `src/qa.mjs` | `pilot qa`: the sweep at each width, console, network and link findings, the marked screenshots, the comparison with the previous run |
| `src/page/qa.js` | In-page part of `pilot qa`: layout, text, image, control, contrast and document checks; the page's own links |
| `src/rl.mjs` | `pilot rl`: recording tasks (through `walkStep`), graders, replay in background tabs, parity, determinism, states coverage, drift, the readiness check, consistency, export, status |
| `src/rlenv.mjs` | `pilot rl` in a project that already is an RL environment: detection, word list, the backend's `/api`, database export and diff, the environment's grader, forbidden words in the API documentation |
| `src/rlseed.mjs` | `pilot rl seed`: lists found in recorded API answers, their schema (types, formats, ranges, enumerations), and seeded made-up records |
| `src/page/rl.js` | In-page part of `pilot rl`: links that leave the app, reproduction words, emails, `data-bp-*` attributes, labelled numbers, and the controls with their disabled state |
| `src/util.mjs` | Configuration, the extension folder and whether this is a plugin install, argument parsing, shared helpers |
| `src/kit-server.mjs` | Static and replay server for a kit |

## Design decisions

- **An extension rather than a separate browser.** The applications this tool is for can only be signed into in
  the user's own profile. An extension is the supported way to reach the DevTools protocol there.
- **The extension is a relay, the daemon is the product.** All logic lives in Node, where it can be read, tested
  and updated with `git pull`. The extension only changes when the relay itself must.
- **Long-polling over HTTP.** It keeps the daemon free of dependencies and lets a Manifest V3 service worker,
  which the browser may stop at any time, reconnect with no state to rebuild.
- **Measure, do not estimate.** Every stage reads values from the browser, and every kit and scaffold reports its
  own measured fidelity, so the remaining gap is known rather than assumed.
- **Fail closed.** Wherever a request is being held on behalf of the user, each layer that could lose its
  controller (page, extension) refuses writes by itself instead of releasing them.
