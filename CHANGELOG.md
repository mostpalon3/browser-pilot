# Changelog

All notable changes to Browser Pilot are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Version numbers follow `extension/manifest.json`, the
only versioned artefact in the repository.

An entry marked **Reload the extension** changes files under `extension/`: after updating, reload Browser Pilot on
the browser's extensions page in every profile.

## [Unreleased]

### Added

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
- `test/policy.sh`: a hardened page (strict Content-Security-Policy, Trusted Types, isolation headers) and an API
  that refuses every cross-origin caller, served by `test/server.mjs`.

### Changed

- **The simulation no longer depends on the server's answer to a CORS preflight.** The preflight of a `PUT`,
  `PATCH` or `DELETE` is answered in the browser, so nothing about a held request leaves the tab. For other methods
  the server is still asked; if it refuses, a request the simulation answers goes ahead all the same, and the log
  notes that the real server refuses it. `pilot sim status` counts both.

- `pilot clone` notes it when a kit of the same address already exists.
- `pilot open` and `pilot goto` add a line when the page is known from saved context.
- The skills tell Claude to start a session with `pilot context`.

### Security

- Under the simulation, a request whose preflight the server refused is never sent. One that would really have
  gone to the server is failed in the browser, as the browser itself would have failed it.

### Fixed

- After a navigation that moved a page to another browser process, a command could run in the wrong script context
  and fail with `__bp is not defined` until the page was reloaded. The context is now dropped when the page
  navigates and looked up again when the page library is missing.
- `pilot sim on` created an empty `.pilot/` folder in the project just by looking for earlier captures.
- A `pilot sim on` that failed half-way left the tab held: it stayed attached and the daemon would not restart on
  new code until `pilot stop`.
- `pilot open` on a slow connection could report the new tab as `about:blank`. It now waits for the address to
  leave `about:blank` before it reports.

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
