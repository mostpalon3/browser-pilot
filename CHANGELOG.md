# Changelog

All notable changes to Browser Pilot are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Version numbers follow `extension/manifest.json`, the
only versioned artefact in the repository.

An entry marked **Reload the extension** changes files under `extension/`: after updating, reload Browser Pilot on
the browser's extensions page in every profile.

## [Unreleased]

### Added

- A documentation set under `docs/`: installation, getting started, user guide, architecture, security and
  privacy, support matrix and known limitations, troubleshooting.
- `SECURITY.md`, `CONTRIBUTING.md`, this changelog, and `CLAUDE.md` with the rule that every change is documented
  in the same change.

### Changed

- `README.md` is now an overview that links into `docs/`. The installation steps name all three skills.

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
