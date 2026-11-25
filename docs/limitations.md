# Support matrix and known limitations

What Browser Pilot has been run on, what it has not, and what it cannot do by design. This page is kept honest on
purpose: a limitation listed here is cheaper than one discovered in the middle of a project.

## Support matrix

| Environment | Status | Notes |
|---|---|---|
| macOS, Brave | **Tested** | The development platform. All automated tests run here. |
| macOS, Chrome / Edge / Arc | Expected to work, not tested | The extension uses only standard Chromium extension APIs. |
| Linux | Not tested | Nothing in the code is specific to macOS except copying the extension path to the clipboard during setup. The test scripts assume a macOS browser path unless `BROWSER_BIN` is set. |
| Windows | Not supported | `install.sh` is a shell script and the installer creates symbolic links. `node bin/pilot setup` has not been tried there. |
| Firefox, Safari | Not supported | The tool depends on the Chromium DevTools protocol. |
| Node.js 20 and newer | Required | Development used Node 24. |
| Chromium 120 and newer | Required | Set in the extension manifest. |

"Expected to work, not tested" means exactly that. Treat the first use on such a platform as a trial.

## What is verified automatically

Check counts are the numbers of `ok` lines a passing run prints.

| Suite | Checks | What it proves |
|---|---|---|
| `test/smoke.sh` | 7 | Snapshot refs, a clone whose mirror is at least 99.5% pixel-identical, API recording, `verify` passing on the mirror, accessibility comparison, a component clone, the codebase profiler. |
| `test/scaffold.sh` | 14 | A three-route site is captured, generated as static files and as Next.js + Tailwind + TypeScript, existing files are not overwritten, shared sections are written once, repeated cards become one template, breakpoints and theme tokens are used. |
| `test/sim.sh` | 33 | Under simulation no write reaches a server that records everything it receives, including from a cross-site frame, over a WebSocket and after the daemon is killed; answers carry their source; gated UI, held states, variants and storage restore work. |
| `test/policy.sh` | 33 | On a page with a strict content policy and Trusted Types, whose API refuses every cross-origin caller: the page is read, driven and cloned; a `PUT` is answered in the browser without its preflight leaving; a `POST` the API refuses is answered in the browser and the page reaches its next screen; a read the API refuses is failed and never sent; a rule answers such a read; a socket frame is held; no write reaches the server at any point. |
| `test/hidden.sh` | 9 | Capturing and driving a background tab and a minimised window. Opens a visible browser window. |
| `test/context.sh` | 42 | A control pilot acted on is remembered by a steady locator and one that nothing tells apart is not; typed text, a password and a query string are not in the store; notes; `snap --diff` is shorter than the snapshot; `clone --reuse` does not capture again; a check result and the last commands show in the briefing; a new daemon acts on a remembered control without a snapshot; a locator that stops matching is forgotten; `off` stops saving; `--delete` removes the store and leaves the capture. |
| `test/tabs.sh` | 51 | Pilot opens tabs of its own (one, several, named, in a new window), drives four at once, picks up tabs opened by a link and by `window.open` from a background tab, does not take over a tab it did not cause, answers alert, confirm and prompt, fills file inputs, refuses to close a tab it did not open, still knows its tabs and its target after the daemon restarts, and captures a page that raises dialogs while loading. |

All four run against a fixture site in a throwaway browser profile. They do not prove behaviour on any particular
real application.

## Not yet exercised

These paths exist in the code and have not been run against the situation they are for:

- a real payment provider's embedded frame (the test uses a fixture frame on another origin);
- an application controlled by a service worker, under simulation;
- persisted GraphQL queries on a real Apollo application (the probe that asks the client to resend the query text);
- frames and workers when the browser is connected with `pilot connect` instead of the extension;
- simulation options used on their own: `--no-shim`, `--ws pass`, `--rules`, and the rule flags `--from-call`,
  `--once`, `--fail`, `--trace`, `--echo`;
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
- the limits on what is kept (200 notes, 300 pages, 40 controls a page, 60 log entries);
- the preflight handling against a real third-party API, and Private Network Access preflights. The browser
  reports a refused preflight either with its status or as a network error; both are handled as a refusal, and the
  test meets the second only on some runs;
- the write guard (`pilot guard on`) with a server that refuses the preflight: the guard still depends on the
  server's answer there.

## Capture

- **Closed shadow roots and cross-origin iframes cannot be read.** Embeds (maps, video, widgets) stay live iframes
  in a mirror.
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

- **Which tabs are pilot's own is forgotten** when the browser quits or the extension is reloaded. Tabs still open
  then count as yours and are not closed by `pilot close --all`.
- **A tab opened by a page pilot was not attached to** is not noticed. Tabs are picked up when a page that pilot is
  driving opens them.
- **A dialog that was already open before pilot attached to the tab** is not seen. Commands on that tab wait until
  it is answered in the browser.
- **Only JavaScript dialogs are answered.** Browser prompts are not: permission requests (camera, location,
  notifications), HTTP sign-in boxes, the print dialog, the system file picker opened by a click, and downloads.
- **No drag and drop.** Input is clicks, hovering, typing, keys, scrolling, selecting an option and setting files.
- **`pilot upload` needs a file input on the page.** A control that only creates its input after a click has to be
  clicked first; pages that use the file-system picker API instead of an input are not covered.
- **Content inside a frame from another site** is not listed by `pilot snap` and cannot be addressed by a ref.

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
- **The CORS preflight of a `POST` still goes out** (`OPTIONS`, no body, no cookies), because a `POST` can be a
  read. The preflight of a `PUT`, `PATCH` or `DELETE` is answered in the browser.
- **It does not get around what a server enforces.** Sign-in, CAPTCHAs, bot checks and rate limits are untouched,
  and pilot does not hide that a debugger is attached.
- **Server state does not change.** After a simulated "add to cart", a real read of the cart returns the old cart
  unless a rule changes that read.
- **Reads sent as `POST` are held like writes** until allowed with a `--send-to-server` rule.
- **A sign-in token that expires during a long session cannot be refreshed,** because the refresh is a write.

Technical:

- IndexedDB is not restored by `pilot sim off`. Local storage, session storage and deleted cookies are.
- A WebSocket inside a same-site frame that already existed when the simulation was switched on is only covered
  after `pilot sim on --reload`.
- Read tracing covers JSON answers read through `fetch` or `XMLHttpRequest`.
- A state that is only a text change inside an existing element is saved as a screenshot without a component.
- Sites that verify their own built-in functions may detect the in-page part. `--no-shim` keeps only the network
  part, which gives up WebSocket holding, read tracing and the protection that applies when the simulation is cut
  off.

## Distribution

- The extension is loaded unpacked, in developer mode, by each user. It is not published in a browser extension
  store.
- There is no packaged release. The installation is a clone of the repository, updated with `git pull`.
- The pairing file lives inside the repository's `extension/` folder, so one clone serves one user account.
