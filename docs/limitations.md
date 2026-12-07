# Support matrix and known limitations

What Browser Pilot has been run on, what it has not, and what it cannot do by design. This page is kept honest on
purpose: a limitation listed here is cheaper than one discovered in the middle of a project.

## Support matrix

| Environment | Status | Notes |
|---|---|---|
| macOS, Brave | **Tested** | The development platform. All automated tests run here. |
| macOS, Chrome / Edge / Arc | Expected to work, not tested | The extension uses only standard Chromium extension APIs. |
| Linux | Not tested | Nothing in the code is specific to macOS except copying the extension path to the clipboard during setup. The test scripts assume a macOS browser path unless `BROWSER_BIN` is set. |
| Windows | Not supported | `install.sh` is a shell script and the installer creates symbolic links. `node scripts/pilot setup` has not been tried there, as a script install or as a plugin. |
| Firefox, Safari | Not supported | The tool depends on the Chromium DevTools protocol. |
| Node.js 20 and newer | Required | Development used Node 24. |
| Chromium 120 and newer | Required | Set in the extension manifest. |

"Expected to work, not tested" means exactly that. Treat the first use on such a platform as a trial.

## What is verified automatically

Check counts are the numbers of `ok` lines a passing run prints.

| Suite | Checks | What it proves |
|---|---|---|
| `test/smoke.sh` | 7 | Snapshot refs, a clone whose mirror is at least 99.5% pixel-identical, API recording, `verify` passing on the mirror, accessibility comparison, a component clone, the codebase profiler. |
| `test/scaffold.sh` | 19 | A three-route site is captured, generated as static files (with readable class names, colour variables, and `--hashed-classes` for the short names) and as Next.js + Tailwind + TypeScript, existing files are not overwritten, shared sections are written once, repeated cards become one template, breakpoints and theme tokens are used. |
| `test/sim.sh` | 72 | Under simulation no write reaches a server that records everything it receives, including from a cross-site frame, over a WebSocket and after the daemon is killed; answers carry their source; gated UI, held states, variants and storage restore work. A rule's answer reaches a cross-origin request with its CORS preflight left alone; commands stay on the simulated tab while another tab is in front; storage after `--send-to-server` is kept, or restored with `--restore`; values in a constant list are found; long addresses keep their end; content-blocker refusals are not reported as page errors, and a network failure right after an answer that arrived is marked as another request's, naming the blocked one. The walkthrough of a simulated flow is written while the simulation is on and by `sim off`, into the isolated home's `Downloads/pilot`; each screen is embedded as the page's own HTML, not an image; a card number typed during the flow is not in it; opened in the test browser, it starts at step 1, the highlighted control leads to step 2 with that step's requests, and then to the screen the flow ended on. A sign-in renewal with nothing to answer it fails as a network error and is not sent; a page that leaves its site under the simulation is taken back by `sim off` and its storage put back. A text method called on a JSON answer is reported as the page wanting text, with the rule to give, and not as a missing field. |
| `test/forms.sh` | 45 | A four-step form is driven to its confirmation and the server received exactly the typed values: nested fieldsets, a group a radio reveals, a select that fills another, validation messages, added and removed rows, a listbox that is not a `<select>` by mouse and by keyboard, a date and a slider (and the refusal of a value they do not take), a form inside a same-origin iframe, a field in a shadow root, a dialog with its own form, a file, a contenteditable, going back and forward. Under `pilot sim on` the same submit shows the confirmation and the server receives nothing. |
| `test/verify.sh` | 21 | `verify` calls a much shorter rebuild partial and gives the `--clip` to use; the clipped band passes; a button without the original's inner span is not a difference and a wrong colour on it still is. `query` finds elements by text, tag and attribute, with inherited text style, the parent's box and position, in under 1.5 KB for one element. |
| `test/flow.sh` | 47 | A four-part form is captured as a flow spec under a simulation: fields inside nested groups, a frame and a shadow root; a radio that reveals a group and a select that fills another; the messages for an empty part and for wrong values, each at its own field; the way through; the held request with 23 of 25 values traced to an entry. The check passes the unchanged form and fails six wrong builds at the right part: a reworded message, a lost fieldset, other choices in a dependent list, a missing field, a part that lets an empty form through, and a request with a renamed field and a wrong type. The server receives nothing. |
| `test/qa.sh` | 28 | `pilot qa` on a fixture page with one of each defect finds each by kind and element (a sideways scroll and a small tap target only at 390 px), skips a "Log out" link and does not report it, watches the page load, writes the report and a marked screenshot per width, and closes its tab; a clean page gives no error and no warning; after a fix, the next run of the same page lists it as fixed and restores the tab's size. |
| `test/rl.sh` | 95 | On two copies of an invented app, an original and a clone with planted differences: a task recorded with pilot commands gives 4 steps, the request with only its plain fields (no timestamp, no random id), the end route and the confirmation as checks, and its files; it scores 1 on the original and 0.6 on the clone with the two reasons named, and 1 replayed on the original with `--sim` while nothing is sent; `parity` finds the changed confirmation, the missing body field and a control disabled only on the original, honours `--live`, and the original receives nothing; a task recorded under simulation is refused for a real replay and determinism run on its origin; `determinism` finds a count left by the previous run without a reset, nothing with a reset and a fixed clock, and a timestamp and a random id each with its cause without the fixed clock; a failing reset stops it; `export` writes one line per step and a `done`; `check` finds the link to another site, the mailto link, the capture attribute, the signed-in person's email from the captured `/me` answer, the reproduction word, and the name, attribute and capture path in the code, and none of them on the original; `consistency` finds the one count that differs; `states` gives each of the four outcomes and all implemented on the original; `drift` finds the new field, the endpoint no longer called and a control gone and one new, writing nothing; `seed` writes the asked number of records with no captured name or email, emails on `example.test`, the original's enumeration values, the same data for the same seed; `pilot rl` lists every step; every tab is closed again. In a folder made to look like an environment of the reference-clone template (`grader/core.py`, two tasks, a `reset` script, a forbidden-word list in `AGENTS.md`), with the clone as its backend: `pilot rl` lists the audit with the task count, reset and word count; `check` skips the API documentation without `AUTH_KEY` and with it finds a forbidden word on a page and one in `/api/openapi.json`; recording reads the database and runs the environment's grader (0 before), and `task stop` reports the rows added, makes a state check for the campaign and none for the request log, reports the grader at 1 after, takes the instruction from `task.json`, writes `state-diff.json` and suggests a graded replay from a fresh database; a replay with a grader that always passes is flagged while its own checks pass; an unknown task key is named; without the key the database check is left out of the score and the reason given; `determinism` with the reset is identical, the database included, and without it finds the new row's id and names the reset script; the status lists the grader check. |
| `test/hidden.sh` | 9 | Capturing and driving a background tab and a minimised window. Opens a visible browser window. |
| `test/install.sh` | 28 | A copy of the working tree installed as a plugin (in a versioned folder under `~/.claude/plugins/cache`) links nothing, keeps the extension and its key in `~/.browser-pilot/extension`, writes nothing into its own folder, prints the command's full path, and after an update to a new folder the same extension folder has the new files. Installed with `./install.sh`, it links the seven skills and `pilot`, and names them `/clone`, `/scaffold`, `/flow-sim`, `/QA`, `/rl-env`, `/rl-tasks` and `/parity`; the plugin is called `pilot`. Each skill's own `pilot` runs in both layouts, no skill text sends Claude through `../..`, and every skill's description fits the 1024 characters claude.ai accepts. It replaces a `~/.local/bin/pilot` link left by the `bin/pilot` layout, leaves a link to another program alone, and can run twice. Uses throwaway home folders; no browser. |
| `test/context.sh` | 42 | A control pilot acted on is remembered by a steady locator and one that nothing tells apart is not; typed text, a password and a query string are not in the store; notes; `snap --diff` is shorter than the snapshot; `clone --reuse` does not capture again; a check result and the last commands show in the briefing; a new daemon acts on a remembered control without a snapshot; a locator that stops matching is forgotten; `off` stops saving; `--delete` removes the store and leaves the capture. |
| `test/tabs.sh` | 70 | Pilot opens tabs of its own (one, several, named, in a new window), drives four at once, picks up tabs opened by a link and by `window.open` from a background tab, does not take over a tab it did not cause, answers alert, confirm and prompt, fills file inputs, refuses to close a tab it did not open, still knows its tabs and its target after the daemon restarts, and captures a page that raises dialogs while loading. When a tab pilot works in behind another opens a new one, the tab that was in front is put back in front. A ref from another tab's snapshot, used without `--tab`, is refused; with `--tab` it acts there. Once the target tab is closed, by `pilot close --all` or by the page itself, a command without `--tab` is refused instead of acting on the tab in front, until `pilot use active` says to follow it. A handle or name that matches nothing lists pilot's own tabs, or says there are none and why. `pilot use` with an empty tab is refused and leaves the target. Opening a page one of its tabs already shows uses that tab again (`--new` opens another). After the browser is restarted with its last session, the tabs that were in the Pilot group are pilot's again (the user's tab is not), are reused by `pilot open` and closed by `close --all`, and `pilot status` says when the browser runs an older extension build than the folder holds. After an extension reload, the tab registry gives the tabs it knew their handles and names back (checked with a stand-in for the browser). |
| `test/drive.sh` | 98 | Locators (several matches, `nth`, role, label, placeholder), waiting for a disabled button, refusing a covered element and `--force`, checkboxes, ARIA switches and radios, uploads (by label, through a chooser a button opens), sliders and HTML5 drag and drop, alert, confirm and prompt, invalid values reported, `resize`, `shot -o`, leaving for another site said loudly, a guessed command name answered with the real one; a frame of another site listed with its place, and clicked, typed into and scrolled (`--at`) there, in front and in a background tab; the page itself scrolled when nothing at the point can; `pilot net` with `--reload`, `--all`, `--bodies --full`; a covering layer named in the snapshot and in a refused click; controls inside a closed shadow root listed with their places and clicked by position; `press` with function keys, a modifier and `Insert`, and an unknown key refused with the list of keys; `type --enter` into an editor that takes the text in a moment later commits all of it; `press (` and `press .` send their own keys; a grid that ignores inserted text takes `type --focused --slow` key by key, brackets and stops included; `pilot snap` reads a frame of another site through DevTools and lists its controls at their place on the page; `pilot find` finds what says a text there too, also written with other punctuation, gives each of several matches its place, and says so when nothing does; `eval` declares a const again and awaits at the top level; `type` appends to a long value wherever the click lands; `Meta+a` selects all on macOS; `fill` with one argument is refused; a bare word that is no HTML tag, as a target, gets a hint about refs and `text=`; a malformed `--at` says what it got; a command missing its target says a value is missing; a `text=` locator that names a control in such a frame says where it is and how to click it. A link the page's own click handler stops is named, with where it leads. |

All of them run against a fixture site in a throwaway browser profile. They do not prove behaviour on any particular
real application.

## Not yet exercised

These paths exist in the code and have not been run against the situation they are for:

- inlining a real application's screens into the walkthrough — fetching the page's external stylesheets, images,
  fonts and child frames through the browser session and embedding them as data URIs — is exercised by hand on a
  signed-in app (it produced a self-contained, offline-rendering file with every reference inlined and secret fields
  blanked) but not by the automatic tests, whose fixture page has only an inline stylesheet and no external
  references; the walkthrough of a single-page app whose screen changes without a page load; its `select`, `upload`,
  `drag`, `back` and `forward` steps (the tests use `fill`, `click`, `goto` and `reload`); a long flow (each screen
  embeds the whole page, so a style-heavy app grows the file by several MB per screen);
- `pilot qa` on a real application (the test uses the two fixture pages), with `--reload` on the target tab, and on
  a page behind a sign-in;
- the `QA` skill end to end: it has been loaded and listed (`/QA`, `/pilot:QA`), not yet used on a codebase;
- `pilot rl` on a real application: every command has run only against the fixture app of `test/rl.sh` (two small
  pages served twice). Not exercised: a task on a single-page app whose controls are named differently on the clone,
  a task with a GraphQL mutation (the `op` check), a task with `upload` or `drag` steps (recorded, not replayed), a
  task recorded under `pilot sim` on a real signed-in app and replayed with its `simRules`, `parity` against a real
  original whose simulated answers are placeholders, `states` on a capture made by `pilot site --states` (the test
  writes `states.json` by hand) and on states reached through `via` controls, `drift` on a real capture with many
  endpoints and on a site capture, `seed` on nested lists and a real capture, `check --repo` on a real codebase,
  and `determinism` with a real database reset;
- `pilot rl` in a real environment repository: detection, the word list and the reset script were read from the
  Yotpo environment's own files, but no command has run against its backend. Not exercised: a real `/api/v2/state`
  export (its size: the export is read whole into memory; only an answer that declares more than 400 MB is refused), composite primary keys, a real `POST /api/grade` with a
  downloaded task, a real `task.json` (none was available; the instruction is taken from `prompt`, `instruction`,
  `task`, `query`, `description` or `goal`, whichever it has), the backend's moving clock in `determinism`, and
  `--api` pointed at a backend on another port;
- the skills `rl-env`, `rl-tasks` and `parity`: written and checked for their links and descriptions by
  `test/install.sh`, not yet loaded in a Claude Code session nor used on a project;
- setup and connecting the browser after installing the plugin from an organisation's library (one teammate
  installed it from a library and its skills were listed; the rest was exercised only with a plugin installed by
  `claude plugin marketplace add` from a local folder into a throwaway Claude Code configuration, and one session
  that loaded it with `--plugin-dir` and was given the command's full path);
- connecting the browser after installing the plugin from the GitHub repository: `claude plugin marketplace add
  mostpalon3/browser-pilot` and `claude plugin install pilot@browser-pilot` were run once by hand with Claude Code
  2.1.337 in a throwaway configuration folder (version 0.5.0 and its seven skills installed, its `pilot` ran); setup
  and the extension were not done from that install;
- a real payment provider's embedded frame (the test uses a fixture frame on another origin);
- a real reload of the extension keeping handles and names (a headless browser does not load an unpacked extension
  again after `chrome.runtime.reload`, so the test checks the registry with a stand-in for the browser);
- taking back the Pilot group's tabs after a restart of a real browser profile ("continue where you left off", tabs
  restored unloaded, several windows), and after a reload of the extension (the test restarts a headless browser
  with `--restore-last-session`, one window);
- the macOS editing commands other than select all (`Meta+c`, `Meta+x`, `Meta+v`, `Meta+z`): sent the same way, not
  checked by a test; on other systems none are sent, since the page acts on the key itself;
- `pilot type --focused --slow` on Google Sheets itself (the test uses a fixture grid; the QA run showed Sheets
  taking single key presses and not inserted text); characters outside a US layout are sent as text with no key code;
- the wait before Enter in `pilot type --enter` on Google Sheets itself (the test uses a fixture editor that takes
  input 120 ms late; that it caused the blank cells in the QA run is inferred from the same symptom);
- reading frames of other sites on a real page (a payment provider's form, an embedded dashboard): the test reads one
  fixture frame on another origin; a frame that is still loading may be read with part of its controls;
- `pilot scroll --at` on a real page (the test scrolls a fixture frame of another origin, in front and in a
  background tab, and the fixture page itself); a list or panel of the page's own that scrolls; scrolling sideways
  (there is no sideways form);
- `pilot flow` on a real application (the test and the trial used the fixture wizard), on a flow that changes
  address between parts, on a form posted natively instead of with `fetch`, with `pilot guard on` instead of the
  simulation, with `--live`, and with a password field (the value is dropped; the check enters a stand-in);
- frames nested inside frames, and a frame that navigates while it is being driven (the test drives one frame, one
  level deep);
- `pilot fill` on time, month, week and colour fields (the test sets a date and a slider);
- `pilot query` on a site capture's route kits and on kits captured with `--lite` (the test uses one page kit);
- readable class names on a multi-route static scaffold with hidden states (the tests check a three-route site
  for names and colour variables, and `test/rebuild.sh` checks that states still open);
- an application controlled by a service worker, under simulation;
- persisted GraphQL queries on a real Apollo application (the probe that asks the client to resend the query text);
- frames and workers when the browser is connected with `pilot connect` instead of the extension;
- simulation options used on their own: `--no-shim`, `--ws pass`, and the rule flags `--from-call`, `--once`,
  `--fail`, `--trace`, `--echo`; `--rules` was tried by hand on one real application, not in a test script;
- a rule that names `OPTIONS` (the only kind that matches a CORS preflight);
- `pilot sim off` handing the target back to a tab pinned in another connected browser;
- a real content blocker during a test run: the check that its refusals are not reported as page errors, and that a
  network failure then is not put on the answer before it, uses console messages with the same text; Brave
  Shields' own messages were seen only in a manual session, and that a blocked request caused the `Network Error`
  seen in the QA run is inferred (no CORS complaint was logged, and the simulated answers arrive in the test browser);
- the simulation's idle time limit ending a session by itself;
- `pilot sim variants` on a real site;
- generating simulated and variant states through the Next.js scaffold;
- own tabs over a direct DevTools connection (`pilot connect`), where the list is kept in memory;
- own tabs with an extension build older than 0.3.0: tried once by hand against build 0.2.0 (open, close, dialogs
  and the "older build" notes behaved as documented), not covered by a test script;
- a popup that opens as a separate small window, and the tab group in Chrome, Edge and Arc;
- `pilot open --window` without `--bg`, and `pilot focus`, in a browser with visible windows;
- `pilot upload` with several files at once, and a "leave this page?" dialog;
- saved context outside a project (the store in `~/.browser-pilot/context/`), and `pilot context --delete --all`
  across several projects;
- the briefing's lines for failing routes, recorded flows and simulation sessions, which the test project does not
  have;
- the limits on what is kept (200 notes, 300 pages, 40 controls a page, 60 log entries).

## Capture

- **Closed shadow roots and cross-origin iframes are not captured.** Embeds (maps, video, widgets) stay live iframes
  in a mirror. (When driving, `pilot snap` reads both through DevTools; see Driving.)
- **Canvas and WebGL content is frozen as an image.**
- **Minified production builds** give component trees without useful names unless the site publishes source maps.
- **Fonts that are declared but not used on the page** are not downloaded.
- **Replay** (`pilot serve KIT --replay`) does not cover WebSockets or server-sent state, and an application that
  checks its hostname may misbehave on `localhost`.
- **Internal browser pages** (`chrome://`, `brave://`, the extensions page) cannot be attached to.
- **A site capture finds only what is reachable** by links from the start page, the site's router table and
  `sitemap.xml`. Pages behind forms, search or infinite scroll have to be added with `pilot site add`.
- **One or two samples per data-driven route.** Other records are a matter for the API work, not for more
  captures.

## Generated code

- **React targets only.** Route files and components are generated for Next.js (App or Pages Router) and React
  codebases. Any other codebase, or none, gets exact static HTML and CSS to port from.
- **Generated code is a starting point.** It reproduces the rendered page. It is not wired to data, not interactive
  beyond links, and does not follow the codebase's naming or file-size conventions until someone makes it.
- **Styles are exact at the captured width** and at one sampled width per breakpoint interval. In between they
  follow the site's own percentages and flex and grid rules; sizes in viewport units are frozen at the sampled
  value.
- **Not reproduced:** scroll-driven and script-driven animation, custom scrollbars, modal backdrops.
- **Hover and focus styles** come from the site's stylesheet rules. Selectors that depend on `:has()`, `:not()` or
  sibling chains are skipped and counted in `SCAFFOLD.md`.

## Driving the browser

- **After the browser restarts (or the extension is reloaded), only the tabs still in the "Pilot" tab group are
  known to be pilot's.** They are taken back once, the first time pilot lists its tabs in that browser session, as
  `t5 (restored)` without their names; after a reload of the extension, a daemon that kept running gives them their
  handles and names back (a restarted daemon cannot). A tab pilot had opened that you moved out of the group then counts as yours;
  a tab of yours that you moved into the group, or that the browser put there because you opened it from one of
  pilot's tabs, counts as pilot's, and `pilot close --all` closes it. With tab groups turned off
  (`BROWSER_PILOT_GROUP=0`, `--no-group`) nothing is taken back.
- **`pilot open` reuses a tab only when it shows exactly that address** (scheme, host, path, query and `#` part; a
  trailing slash aside). A tab that was redirected, or has moved on to another page, is not reused, and a second tab
  opens.
- **A tab opened by a page pilot was not attached to** is not noticed. Tabs are picked up when a page that pilot is
  driving opens them.
- **A dialog that was already open before pilot attached to the tab** is not seen. Commands on that tab wait until
  it is answered in the browser.
- **Only JavaScript dialogs are answered.** Browser prompts are not: permission requests (camera, location,
  notifications), HTTP sign-in boxes, the print dialog, a system file picker that `pilot upload` did not ask for, and downloads.
- **Drag and drop** is mouse input plus HTML5 drag events (`pilot drag`): sliders, sortable lists and drop zones
  that read `dataTransfer`. Dragging files in from the desktop is not; use `pilot upload` for those.
- **`pilot upload` needs a file input behind the control.** A control that creates its input on click is handled
  (the chooser it opens is caught); pages that use the file-system picker API instead of an input are not covered.
- **Content inside a closed shadow root** is listed after the snapshot (read through DevTools: texts, and controls
  with their place on screen) but has no refs: it is used by position (`click --at`, `type --at`), up to six roots
  and 30 lines each, and what changes in it is seen in a new snapshot or a screenshot.
- **Content inside a frame from another site** is read through DevTools: `pilot snap` and `pilot find` list its text
  (the first 200 characters) and up to 30 visible controls, each with its place on the page's screen, for up to four
  frames; a frame inside such a frame is not listed. It has no refs and no locators:
  it is reached by position only (`pilot click --at X,Y`, `type --at`, `hover --at`, `scroll --at`, with the frame's
  place on screen from `pilot snap`), and what changes inside it is only seen in a screenshot. `pilot select`, `check`, `fill` and
  `upload` have no `--at`. A frame of the page's own origin is listed and driven like the page itself.
- **That the target tab was closed is kept in the daemon's memory only.** After a daemon restart (an update, or
  the idle exit after two hours), commands without `--tab` follow the active tab again instead of being refused.
- **Inside a same-origin frame, less is reported.** What an action made appear there is reported as new text, not
  as an element with its box; `pilot text`, `pilot html`, `pilot clone` and `pilot explore` do not read into
  frames; a ref of a control in a frame is not carried over a page change (take a snapshot again).
- **A flow spec holds what was observed, and only that.** A rule nobody tried is not in it (the part file lists
  such fields under "Not known"). What the server decides is not on the page. Choices are probed on radios,
  checkboxes and selects of up to 12 options, three options per select; consent-like checkboxes and buttons such
  as "Add another" are not pressed by the capture (press them yourself: it is recorded as the way through). A
  message is tied to a field by an `aria-describedby` link or by sitting just below it, which can be wrong on an
  unusual layout. Fields with the same role and name are told apart by their order.
- **`pilot flow check` compares behaviour, not looks**, and matches fields by role and accessible name: a rebuild
  whose labels differ from the original's is reported as missing those fields. The rebuild's confirmation screen
  is not compared, because its submit is answered by the write guard with an empty object.
- **Date, time, colour and slider fields are set, not operated.** `pilot fill` writes the value and fires `input`
  and `change`. A page that listens for key presses or pointer moves on such a field does not hear them.

## Saved context

- **It is per project.** A session started in another folder sees that folder's context, not this one's.
  `pilot context --projects` lists the others.
- **The briefing tells the age of a capture, not whether the page has changed since.** Whether to capture again is
  a judgement; `pilot clone --reuse` does not check the live page.
- **A control is remembered only when something steady identifies it.** Controls inside a shadow root or a frame,
  and controls that differ from their neighbours only by position, are not, and need a snapshot each time.
- **A remembered locator is per page shape.** `/orders/123` and `/orders/456` share one entry, so a control that
  exists on only some of those pages can fail on the others; it is then forgotten.
- **`pilot snap --diff` compares within one tab and one document.** After a navigation it shows the whole page.
- **The token figures in the user guide are measurements on one fixture and one demo application.** They show the
  mechanism, not what your pages will give.
- **Only `click` and `type` teach pilot a control.** `select`, `hover` and `upload` do not.

## Simulation

By design:

- **It cannot produce what only the server has.** A next page that the server renders after a form post, and data
  the server refuses to this account, do not exist in the browser. For such a case the simulation shows the
  client's UI with data shaped from evidence, never the real data.
- **Links and other `GET` requests are real.** A "Log out" link logs out.
- **CORS preflight requests still go out** (`OPTIONS`, no body, no cookies).
- **Server state does not change.** After a simulated "add to cart", a real read of the cart returns the old cart
  unless a rule changes that read.
- **Reads sent as `POST` are held like writes** until allowed with a `--send-to-server` rule.
- **A sign-in token that expires during a long session cannot be refreshed,** because the refresh is a write. With
  nothing recorded to answer it, the renewal fails as a network error rather than getting a made-up answer; whether
  the app then keeps its session depends on the app. `pilot sim off` puts the site's storage back, from that site.

Technical:

- IndexedDB is not restored by `pilot sim off`. Local storage, session storage and deleted cookies are.
- A WebSocket inside a same-site frame that already existed when the simulation was switched on is only covered
  after `pilot sim on --reload`.
- Read tracing covers JSON answers read through `fetch` or `XMLHttpRequest`.
- A state that is only a text change inside an existing element is saved as a screenshot without a component.
- Sites that verify their own built-in functions may detect the in-page part. `--no-shim` keeps only the network
  part, which gives up WebSocket holding, read tracing and the protection that applies when the simulation is cut
  off.
- The walkthrough embeds each screen as the page's own HTML, so the whole page is there and can be scrolled inside
  the viewer; a screen that could not be serialized falls back to a screenshot of the viewport, and what was below
  the fold on that one screen is then not in it. Scripts are not kept, so the embedded page is static (styles,
  native form controls, scrolling and `:hover`/`:focus` work; the app's own JavaScript behaviour does not). A font
  served from a third-party host may be left as a live reference rather than inlined, so it falls back to a system
  font when the file is opened offline. A `<canvas>` is left blank in the embedded page (the mirror keeps it as an
  image, but the walkthrough drops it). Clicks made by hand in the browser, `hover`, and the clicks of
  `explore --writes` and `pilot flow part` are not steps. A simulation that ends without `pilot sim off` (stopped
  daemon, idle limit) writes no walkthrough.

## QA sweep

- `pilot qa` checks the page's own document: elements inside an `<iframe>` or a shadow root are not scanned
  (their requests and console errors are still seen).
- Contrast is judged against the nearest solid background only; text over an image or a gradient is not judged.
  Opacity is taken from the element itself, not from its ancestors.
- Overlapping text is found from text rectangles; two layers of text meant to sit on one spot are reported too.
- Links are checked with GET from inside the page, at most 40 by default; a site that changes data on a GET to an
  address not caught by the list of risky words would see that request.
- Behaviour is not judged: an unresponsive button or a wrong total that is a well-formed number is found by driving
  the page (the QA skill does), not by the sweep.

## Distribution

- The extension is loaded unpacked, in developer mode, by each user. It is not published in a browser extension
  store.
- There is no packaged release. The installation is a clone of the repository, updated with `git pull`.
- The pairing file lives inside the repository's `extension/` folder, so one clone serves one user account.
