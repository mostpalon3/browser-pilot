# pilot command reference

Every command acts on the **target tab**: the pinned tab (`pilot use`), else the active tab of the browser the
user focused most recently. Global options: `--tab ID|text` (id from `pilot tabs`, or part of a title/URL),
`--browser NAME|b1`.

`REF` is a snapshot ref (`e12`), a CSS selector (`#save`, `.card:nth-of-type(2)`), or `text=Visible label`.

## Setup and state

| Command | Does |
|---|---|
| `pilot setup` | Creates the pairing key, links the skill and the `pilot` command, prints the extension install steps. |
| `pilot status` | Daemon, connected browsers, each one's active tab, attached tabs. |
| `pilot tabs [--all]` | Tabs of every connected browser. |
| `pilot use TAB` / `pilot use active` | Pin a tab as the target / follow the active tab again. |
| `pilot detach` | Release every tab (the browser's debugging bar goes away). |
| `pilot stop` | Stop the daemon, release tabs, stop kit servers. |
| `pilot connect PORT` | Also drive a browser started with `--remote-debugging-port=PORT` (no extension needed). |

## Clone

| Command | Does |
|---|---|
| `pilot clone` | Capture the target tab into a kit. Prints the kit folder. |
| `  --reload` | Reload first and record all network traffic (API bodies, replay archive). |
| `  --ref e12` / `--selector CSS` | Clone a single element as a component kit. |
| `  --viewports 390,768` | Extra widths: `screens/wN.png`, `design/outline-wN.txt`, `layout-wN.json`. |
| `  --source-stack` | Plan the rebuild in the source site's own stack instead of the surrounding codebase's. |
| `  --into DIR` | Plan the port into the codebase at DIR instead of the one around the current directory. |
| `  --out DIR` | Kit location. Default `.pilot/clones/<host>-<path>-<time>` inside a project (git-ignored), else `clones/…`. |
| `  --no-scroll` | Do not scroll through the page first (keeps scroll-dependent state exactly as it is). |
| `  --no-check` | Skip rendering the mirror to measure its fidelity. |
| `  --lite` | Mirror, sections and design only (no scripts, patterns, interactions). |
| `  --probe-maps` | Also try `<script>.map` for scripts that do not declare a source map. |
| `  --with-storage` | Put localStorage/sessionStorage/cookie values into `replay/storage.json` so the replay starts signed in. Sensitive. |
| `pilot pick` | Wait for the user to click an element in the browser; prints its ref and selector. |
| `pilot target [DIR] [--json]` | Stack, routes, shared components, icon system, API routes and house rules of a codebase. |
| `pilot map KIT [DIR]` | Write `KIT/PORT.md` for that codebase (done automatically by `clone`). |
| `pilot verify KIT [URL]` | Compare a rebuild with the kit. `--section N`, `--selector CSS`, `--width N`, `--threshold 0.97`, `--out DIR`. With a URL it also checks behaviour: each hidden state in `KIT/states/` is triggered on the rebuild (click or hover, as recorded) and must show the same content; `--no-states` skips this. |
| `pilot contract KIT [BASE] [--prefix /api]` | Request every recorded GET from a running backend and diff JSON shapes. |
| `pilot serve KIT [--replay] [--live] [--port N]` | Serve the mirror + recorded API (default port 4173), or replay the original app (4174). `pilot serve stop`. |
| `pilot scrub KIT\|SITE --find` | List personal strings in a kit or a whole site capture and write `scrub-map.json`. The signed-in account's own details come first, read exactly from the recorded "who am I" answers; then emails, phones, tokens, ids and addresses by pattern. Long numbers that are constants or timestamps are left out (`--all` lists them). |
| `pilot scrub KIT\|SITE --map FILE` | Replace every mapped string across the text files, then check that none of them remains. |

## Whole site → code

| Command | Does |
|---|---|
| `pilot site [URL]` | Capture every route reachable from the target tab's page (or URL): one kit per route template under `SITE/routes/`, in a background tab behind the write guard. Records API traffic per route, samples each breakpoint, writes `SITE.md` and `site.json`. Default location `.pilot/sites/<host>-<time>`. |
| `  --states` | Also open menus, tabs and dialogs on each page and capture what appears (`routes/<slug>/states/`). |
| `  --max 30` `--depth 4` | How many routes, how many links deep. |
| `  --include RE` `--exclude RE` | Only / never paths matching the regular expression. |
| `  --samples 3` | Keep capturing pages of a route template after it has been recognised (default: stop at the two samples that proved it). |
| `  --no-responsive` `--deep` | Skip the per-breakpoint layout pass / collect scripts and source maps on every route, not only the first. |
| `pilot site add SITE URL…` | Capture more pages into an existing site capture. |
| `pilot site add SITE --retry` | Try again every URL an earlier run could not open (connection failed, capture failed) or did not get to. |
| `pilot scaffold SITE\|KIT` | Generate code for every captured route in the codebase around the current directory: route files, one component per section, shared sections once, exact styles, assets, fonts, links. Hidden states found by `explore` are mounted where they open and wired to their control (`<Shown>` in React, `states.js` in static output). Sets up or works around the codebase's styling (Tailwind not switched on, global element rules, layout wrappers). Writes `SCAFFOLD.md`. A single kit works too. |
| `  --into DIR` | Another codebase. |
| `  --dry-run` / `--force` | List what would be written / replace existing files that a scaffold did not write. |
| `  --open-routes` | Parameterised pages (`/doctor/:id`) answer any address. By default they answer the addresses seen on the original and 404 for the rest. |
| `  --static [--out DIR]` | Plain HTML + one CSS file instead (also what happens without a React codebase). |
| `  --only /a,/b` `--max-nodes 220` | Some routes only / how big a component may get before it is split. |
| `pilot site verify SITE [BASE]` | Render each scaffolded route (dev server at BASE, default the codebase's dev URL; a static scaffold is served automatically) and compare it with its kit. Writes `COVERAGE.md`. `--only /a`. |
| `pilot site status SITE` | The last coverage result. |
| `pilot clone --responsive` | For a single page: also sample the breakpoints (the tab's viewport is resized for a moment). `--no-scaffold` skips the scaffold data. |

## Simulation: screens that cannot be reached for real

| Command | Does |
|---|---|
| `pilot sim on` | For the target tab: requests that change data (POST/PUT/PATCH/DELETE, GraphQL mutations, form posts, beacons; from the page, frames of other sites and workers) are answered in the browser and never sent. WebSocket frames are held except keep-alives and subscriptions. Reads pass, except ones carrying an id invented here. Learns real answers from the tab's own traffic. |
| `  --from DIR` | Also load recorded answers from a kit, a site capture or a recorded flow (repeatable). Captures of the same site under the project's `.pilot/` are loaded by themselves (`--no-auto` to skip). |
| `  --reload` | Reload under the simulation first, so it learns the page's own requests and every frame is covered from its first line. |
| `  --rules FILE` | Start with the `rules.json` a previous simulation saved. |
| `  --no-shim` `--no-trace` `--ws pass` `--no-restore` `--ttl MIN` | No in-page part at all / no read tracing / let socket frames through / leave browser storage alone at the end / idle limit (default 60). |
| `pilot sim off [--keep]` | End it: put back localStorage, sessionStorage and deleted cookies, reload the tab onto the live app, write `SIM.md`. `--keep` leaves the simulated screen up; the page then refuses writes until reloaded. |
| `pilot sim status` / `pilot sim log [N] [--all] [--json]` | What is covered and counted / each held or changed request with its source, the fields the page read or missed, and page errors right after. `N`: the full request and answer of one entry. |
| `pilot sim rule 'MATCH' …` | Shape answers. MATCH: `POST /api/pay`, `/api/orders/*`, a full URL with `*`, `op:GraphQLName`, `re:REGEX`. Later rules win. |
| `  --status N` `--body JSON\|@FILE` `--from-call FILE` `--echo` | Answer here: a status, a body (may use `$id $uuid $int $now $req.a.b $path.-1`), a recorded call from a kit's `api/calls/`, or the request body plus an id. |
| `  --set a.b=V` `--del a.b` `--empty [a.b]` `--merge JSON` | Change the answer: the automatic one for a write, the server's own for a read. `--set` and `--del` repeat; `items[].x` reaches every element. |
| `  --hold` / `--delay MS` | Keep the request waiting until `pilot sim release` / for a time (a write waits inside the page, before it is sent). |
| `  --fail` `--trace` `--once` | Network error / only trace what the page reads of the real answer / apply to one request. |
| `  --send-to-server` | Let matching requests reach the real server, writes included. Only on the user's explicit word. |
| `pilot sim rules` / `unrule N\|all` / `release [N]` | List / remove rules; release held requests. |
| `pilot sim flags [KIT]` | Fields in real answers that look like plan, role, permission or feature switches, with the values the site's code compares them with. |
| `pilot sim values FIELD [KIT]` | The literal values the site's code compares `.FIELD` with (`===`, `switch`, `[…].includes`). |
| `pilot sim state KIT [NAME]` / `pilot sim mark` | Save what appeared since the last mark as a state of KIT (`states/NAME/`, with the answers it rests on) / set the mark. |
| `pilot sim variants KIT\|SITE` | For each route, in a background tab: hold back, empty or fail each of the page's own data requests and save what the page shows. `--kinds loading,empty,error` `--max 4` `--only /route` `--all`. |
| `pilot explore KIT --writes` | With `pilot sim on`: click every submit / save / pay / delete control, save what follows, start the page over each time. |
| `pilot site add SITE --current [--as /route]` | Add the screen showing in the tab, as it stands, as a route of a site capture. |

## Flows, states, sites

| Command | Does |
|---|---|
| `pilot record start [--out DIR]` | Start logging the target tab: every trusted click, input, key and navigation, with a screenshot, what appeared/disappeared and the API calls it caused. |
| `pilot record stop` | Write `FLOW.md` (steps + screen map), `flow.json`, `api/`, `replay/`. |
| `pilot explore [KIT] [--max 14] [--fields 12] [--no-forms] [--no-carousels]` | Behind a write guard: open every control that only reveals UI (ARIA controls, plain elements that open a panel on click or hover, fields that open one on focus) and save each state with its trigger and position; measure every carousel (`states/carousels.json`); record each field's rules and the message shown when it is empty or wrong (`states/forms.json`). Labels like delete/pay/send/log out are never clicked; nothing is submitted. |
| `pilot state save KIT [NAME]` · `pilot state mark` | Save what the last `click` / `hover` / `type` opened as a state of the kit, with that action as its trigger. `state mark` first for a state several actions deep. |
| `pilot crawl [--max 8] [--depth 2] [--samples 2] [--deep]` | Clone linked same-origin pages in a background tab, read-only. Writes `SITE.md`, `sitemap.json`, one kit per page, and rewrites links so the copies link to each other. |
| `pilot guard on [--allow REGEX]` / `off` / `status` | Write guard for the target tab: GET/HEAD/OPTIONS and GraphQL queries pass; everything else gets a local `200 {}` and is logged with its body. |

## Drive

| Command | Does |
|---|---|
| `pilot open URL [--bg]` | New tab (becomes the target). |
| `pilot goto URL`, `back`, `forward`, `reload`, `close [TAB]` | Navigation. |
| `pilot snap [--viewport] [--max N] [--all]` | Roles, names, values and text with refs. |
| `pilot click REF [--double]`, `hover REF` | Real mouse input at the element. Waits for the element to appear (`--timeout MS`, default 5000). Reports if it is covered, where the page ended up, and what the action changed on screen (`appeared: …`, `new text`, `gone`, or `nothing visible changed`). |
| `pilot fill REF TEXT`, `pilot check REF`, `pilot uncheck REF` | Replace a field's value; set a checkbox, radio or ARIA switch (a no-op when it already is). |
| `pilot upload REF FILE...` | Give files to a file input (found directly, inside REF, or through its label), or to the chooser that clicking REF opens. The chooser never shows. |
| `pilot drag REF TO_REF`, `pilot drag REF --by DX,DY` | Press, move, release: sliders, sortable lists, HTML5 drag and drop. |
| `pilot dialog [accept [TEXT] [--always] \| dismiss \| log]` | How `confirm` / `prompt` are answered (default: dismissed; `alert` is always closed). Every dialog is reported by the action that caused it. |
| `pilot resize W [H] [--mobile]`, `pilot resize reset` | Lay the page out at another size without touching the window. |
| `pilot pointer on\|off` | The pointer drawn in the page at each action (on by default; `BROWSER_PILOT_POINTER=0` turns it off for good). Never part of a capture. |
| `pilot expect REF [--gone] [--text STR] [--timeout MS]` | Assert that the target is on screen (or, with `--gone`, is not), optionally containing STR. The command fails otherwise. |
| `pilot type REF TEXT [--clear] [--enter] [--slow]` | Focus, optionally clear, type. |
| `pilot press KEY` | `Enter`, `Escape`, `Tab`, `ArrowDown`, `a`, `Meta+k`, `Shift+Tab` … |
| `pilot select REF VALUE` | Choose an option of a `<select>` by value or label. |
| `pilot scroll down\|up\|top\|bottom\|PX\|REF` | Scroll the page (or its main scrolling element). |
| `pilot wait MS\|idle\|SELECTOR\|text=…  [--timeout MS]` | Wait for time, quiet, or something to appear. |
| `pilot shot [--full] [--ref R] [--hires] [-o FILE]` | Screenshot (CSS-pixel resolution unless `--hires`). |
| `pilot text [SELECTOR]`, `pilot html [SELECTOR]` | Visible text / markup. |
| `pilot eval JS [--isolated]` | Evaluate in the page (page's own globals by default). |
| `pilot console [--clear] [--filter RE] [--level error]`, `pilot net [--bodies] [--all] [--filter RE]`, `pilot cookies [--values]` | Console and network since capture started for that tab; cookie names and flags. |

REF is a snapshot ref (`e12`), a CSS selector, or a locator: `text=Label`, `role=button[name="Save"]` (name may be a `/regex/i`), `label=Email`, `placeholder=Search`, `testid=submit`, `alt=Logo`, `title=Close`; `>> nth=N` picks among several matches. Actions wait until the target is visible, enabled, at rest and not covered (`--timeout MS`; `--force` skips the enabled and covered checks; `--no-pointer` hides the pointer for one command).

While `pilot sim` is on for the tab, `click`, `type --enter`, `press`, `goto`, `reload`, `back` and `forward` end with one block per request that was held or changed.

## Files and safety

- `~/.browser-pilot/config.json`: port and pairing key (mode 600). `daemon.log` next to it.
- The daemon listens on 127.0.0.1 only. The extension proves it knows the key with an HMAC handshake and verifies
  the daemon the same way; the key itself is never sent. Web pages cannot call the daemon (no CORS, token required,
  host checked).
- The daemon releases idle tabs by itself (seconds after a one-off command, ten minutes after interactive use) and
  exits after two idle hours. If it disappears mid-task, the extension detaches every tab within five seconds.
