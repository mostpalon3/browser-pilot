# pilot command reference

Every command acts on the **target tab**: the pinned tab (the one `pilot open` made last, or `pilot use`), else the
active tab of the browser the user focused most recently. When the pinned tab is closed (by `pilot close`, by the
page or by the user), there is no target: every command without `--tab` is refused (`The tab pilot was working in (t2)
is closed, and pilot does not move on to another tab by itself: the tab in front now is one of the user's own …`)
until `pilot use TAB`, `pilot use active`, `pilot open URL` or `--tab` names the next one. Global options: `--tab t3|NAME|ID|text` (the handle or name
of one of pilot's own tabs, an id from `pilot tabs`, or part of a title/URL), `--browser NAME|b1`.

`PILOT_TAB` and `PILOT_BROWSER` in the environment give the same defaults to every command of a shell, so several
agents can each work in a tab of their own without sharing one pinned target.

`REF` is a snapshot ref (`e12`), a CSS selector (`#save`, `.card:nth-of-type(2)`), or a locator such as `text=Visible label` or `role=button[name="Save"]` (all of them under [Drive](#drive)).

## Setup and state

| Command | Does |
|---|---|
| `pilot help COMMAND` / `pilot COMMAND --help` | What one command does, without running it. For a name that is not a command, says so and names the closest ones (`pilot help go` → `Did you mean: pilot goto?`); a command run under a wrong name answers the same way. |
| `pilot setup` | Creates the pairing key, links the seven skills and the `pilot` command, prints the extension install steps. Installed as a Claude Code plugin, it links nothing, copies the extension to `~/.browser-pilot/extension`, and prints the command's full path. |
| `pilot status` | Daemon, connected browsers, each one's active tab, attached tabs. |
| `pilot tabs [--mine] [--all]` | Tabs of every connected browser. Pilot's own carry a handle (`t3`), their name and how they came about; `--mine` lists only those. `--all` includes internal browser pages. |
| `pilot use TAB` / `pilot use active` | Pin a tab as the target / follow the active tab again. The pin outlives a restart of the daemon. `pilot use` with no tab (or an empty one, from an unset shell variable) is refused and the target stays as it was. |
| `pilot detach` | Release every tab (the browser's debugging bar goes away). |
| `pilot stop` | Stop the daemon, release tabs, stop kit servers. |
| `pilot connect PORT` | Also drive a browser started with `--remote-debugging-port=PORT` (no extension needed). |

## Saved context

What pilot knows about a project is kept on disk, so a later session does not have to find it out again. Captures and
their check results are read from the capture folders themselves; notes, the controls pilot has acted on and a short
log of what was done are saved in `<project>/.pilot/context/context.json` (outside a project: in pilot's home folder).

| Command | Does |
|---|---|
| `pilot context` | The briefing: site captures (routes, scaffolded or not, last check per route), kits (age, fidelity, last check), flows, simulation sessions, pages with known controls, notes, and what was done last. Needs no browser. `--all` lifts the limits on each list; `--json` gives the data. |
| `pilot context page [URL]` | One page (default: the target tab's): its kits, the controls pilot has acted on there with a locator each, and the notes about it. |
| `pilot context note "TEXT" [--about /path\|URL]` | Save a note for later sessions. |
| `pilot context forget N\|all` | Remove a note. |
| `pilot context --delete` | Delete the saved context of this project. `--all`: of every project. Captures are files of their own and are not touched. |
| `pilot context off` / `on` | Stop / resume saving for this project. `BROWSER_PILOT_NO_CONTEXT=1` in the daemon's environment switches it off everywhere. |
| `pilot context where` | The file, and whether saving is on. |
| `pilot context --projects` | Every project pilot has saved context for. |

Saved for a control: the page (origin and path, no query string), what was done (`click`, `type`), its role and label,
and a locator: its id, a test id, its `name`, its label or its text, whichever is steady and matches it alone. A
control that nothing tells apart is not saved. What is typed is never saved. A saved locator that no longer matches is
forgotten the first time it fails.

## Clone

| Command | Does |
|---|---|
| `pilot clone` | Capture the target tab into a kit. Prints the kit folder. Notes it when a kit of the same address is already there. |
| `  --reuse` | Hand back the newest kit of this address instead of capturing again; capture if there is none. |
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
| `pilot query KIT QUERY... [--max 8] [--tree] [--budget 6000] [--json]` | Ask the kit about a few elements instead of reading its files. Each `QUERY` is a text (`"Sign in"`: the innermost elements holding it), a tag (`h1`), `tag:text` (`a:Pricing`), or an attribute selector (`a[href*=pricing]`, `[type=email]`); `text=…` and `tag=…` force a reading, `\|` separates alternatives. Per element: its own declarations, the text style it inherits (family, size/line-height, weight, colour), its place on the page, the parent that draws its box when it has none, and its `hover`/`min-NNN` variants. Elements with identical styles are printed once. `--tree` adds the element's subtree up to `--budget` characters. Reads the kit on disk; needs no browser. |
| `pilot query KIT --summary` | The page in a screenful: size, sections with their vertical extent, the type scale, the most used colours, radii and breakpoints. |
| `pilot verify KIT [URL]` | Compare a rebuild with the kit. `--clip Y0,Y1` (a band of the page, in page pixels, on both sides: for a rebuild of the top or of one part of a long page), `--section N`, `--selector CSS`, `--width N`, `--threshold 0.97`, `--out DIR`. A rebuild much shorter than the original gets a `note` line with the `--clip` to use. Text is matched by its words and placed by where they are drawn, so a rebuild with fewer or more wrapper elements is not reported as different; the box around a text (background, border, padding) is compared with whichever element draws it on each side. With a URL it also checks behaviour: each hidden state in `KIT/states/` is triggered on the rebuild (click or hover, as recorded) and must show the same content; `--no-states` skips this. |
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
| `  --static [--out DIR]` | Plain HTML + one CSS file instead (also what happens without a React codebase). Written to be edited by hand: class names say what the element is (`nav__link`, `nav__button-sign-in`, `pricing__title`; a rule shared by many elements keeps only what they have in common, e.g. `button`), and a colour used by two or more rules is a variable in `:root` (`--color-1` is the most used). `--hashed-classes` gives the short hashed names (`c8269f1c`) instead. |
| `  --only /a,/b` `--max-nodes 220` | Some routes only / how big a component may get before it is split. |
| `pilot site verify SITE [BASE]` | Render each scaffolded route (dev server at BASE, default the codebase's dev URL; a static scaffold is served automatically) and compare it with its kit. Writes `COVERAGE.md`. `--only /a`. |
| `pilot site status SITE` | The last coverage result. |
| `pilot clone --responsive` | For a single page: also sample the breakpoints (the tab's viewport is resized for a moment). `--no-scaffold` skips the scaffold data. |

## Simulation: screens that cannot be reached for real

| Command | Does |
|---|---|
| `pilot sim on` | For the target tab: requests that change data (POST/PUT/PATCH/DELETE, GraphQL mutations, form posts, beacons; from the page, frames of other sites and workers) are answered in the browser and never sent. WebSocket frames are held except keep-alives and subscriptions. Reads pass, except ones carrying an id invented here. Learns real answers from the tab's own traffic. The tab is pinned as the target until `pilot sim off`, so commands stay on it when another tab is opened or chosen. |
| `  --from DIR` | Also load recorded answers from a kit, a site capture or a recorded flow (repeatable). Captures of the same site under the project's `.pilot/` are loaded by themselves (`--no-auto` to skip). |
| `  --reload` | Reload under the simulation first, so it learns the page's own requests and every frame is covered from its first line. |
| `  --rules FILE` | Start with the `rules.json` a previous simulation saved. |
| `  --no-shim` `--no-trace` `--ws pass` `--no-restore` `--ttl MIN` | No in-page part at all / no read tracing / let socket frames through / leave browser storage alone at the end / idle limit (default 60). |
| `  --no-walkthrough` | Do not keep the steps for the walkthrough file (below). |
| `pilot sim off [--keep\|--restore] [--name NAME] [--no-walkthrough]` | End it: write the walkthrough (below), go back to the address the simulation began on if the page left its site, put back localStorage, sessionStorage and deleted cookies, reload the tab onto the live app, write `SIM.md`, and give back the target (the tab pinned before `sim on`, else the active tab). After a `--send-to-server` rule has sent something, storage is left as it is; `--restore` puts it back anyway, for when what was sent only read. `--keep` leaves the simulated screen up; the page then refuses writes until reloaded. |
| `pilot sim status` / `pilot sim log [N] [--all] [--json]` | What is covered and counted / each held or changed request with its source, the fields the page read or missed (a text or list method the page called on a JSON answer is reported as `the page used the answer as text` / `as a list`, with the rule to give), and page errors right after. `N`: the full request and answer of one entry, with the full address (`--json`: that entry as JSON). Errors from the browser's own content blocker (`net::ERR_BLOCKED_BY_CLIENT`) are not counted as page errors. A network failure (`Network Error`, `Failed to fetch`, `net::ERR_…`) after an answer that arrived (2xx or 3xx, with no CORS complaint) is marked `(a network failure, not this answer: …)`, naming the request the content blocker stopped then when there is one. |
| `pilot sim rule 'MATCH' …` | Shape answers. MATCH: `POST /api/pay`, `/api/orders/*`, a full URL with `*`, `op:GraphQLName`, `re:REGEX`, any of them after a method (`POST re:/orders$`). Later rules win. A CORS preflight (`OPTIONS`) is matched only by a rule that names `OPTIONS`; otherwise it passes untouched. |
| `  --status N` `--body JSON\|@FILE` `--from-call FILE` `--echo` | Answer here: a status, a body (may use `$id $uuid $int $now $req.a.b $path.-1`), a recorded call from a kit's `api/calls/`, or the request body plus an id. |
| `  --set a.b=V` `--del a.b` `--empty [a.b]` `--merge JSON` | Change the answer: the automatic one for a write, the server's own for a read. `--set` and `--del` repeat; `items[].x` reaches every element. |
| `  --hold` / `--delay MS` | Keep the request waiting until `pilot sim release` / for a time (a write waits inside the page, before it is sent). |
| `  --fail` `--trace` `--once` | Network error / only trace what the page reads of the real answer / apply to one request. |
| `  --send-to-server` | Let matching requests reach the real server, writes included. Only on the user's explicit word. Once one is sent, `pilot sim off` leaves browser storage as it is unless given `--restore`. |
| `pilot sim rules` / `unrule N\|all` / `release [N]` | List / remove rules; release held requests. |
| `pilot sim flags [KIT]` | Fields in real answers that look like plan, role, permission or feature switches, with the values the site's code compares them with. |
| `pilot sim values FIELD [KIT]` | The literal values the site's code compares `.FIELD` with (`===`, `switch`, `[…].includes`, and a list kept in a constant: `l = […]; l.includes(x.FIELD)`). |
| `pilot sim walkthrough [NAME] [--out FILE\|DIR]` | Write the walkthrough of what was done under the simulation so far, now; the simulation stays on. Default file: `~/Downloads/pilot/<host>-<name>-<time>.html` (`BROWSER_PILOT_DOWNLOADS` changes the folder). |
| `pilot sim state KIT [NAME]` / `pilot sim mark` | Save what appeared since the last mark as a state of KIT (`states/NAME/`, with the answers it rests on) / set the mark. |
| `pilot sim variants KIT\|SITE` | For each route, in a background tab: hold back, empty or fail each of the page's own data requests and save what the page shows. `--kinds loading,empty,error` `--max 4` `--only /route` `--all`. |
| `pilot explore KIT --writes` | With `pilot sim on`: click every submit / save / pay / delete control, save what follows, start the page over each time. |
| `pilot site add SITE --current [--as /route]` | Add the screen showing in the tab, as it stands, as a route of a site capture. |

**The walkthrough.** While the simulation is on, every `click`, `type`, `fill`, `select`, `check`, `uncheck`,
`press`, `upload`, `drag`, `goto`, `back`, `forward` and `reload` on the tab is kept as a step: the screen just
before it, the box of the control it acted on, and the requests it set off. `sim off` and `sim walkthrough` write the
steps, plus the screen showing at that moment as the last one, as one self-contained HTML file (no network, works
offline). Each screen is the real page: its DOM and styles are captured and every reference (stylesheet, image, font,
child frame) is inlined, so the screen renders and can be scrolled and poked at; a screen that could not be serialized
falls back to a screenshot of the viewport. Embedding the whole page makes the file large for a style-heavy app (tens
of MB for a few screens). Opened in a browser it shows step 1 with its control highlighted; clicking the control, or
`→`, shows the next screen; the side panel lists the steps and each step's requests (method, path, how it was
answered, its source). A value typed into a field whose type, name or label says password, card, security code,
expiry, one-time code, PIN, SSN or social security, government ID, tax ID, national ID, passport, licence, IBAN,
account or routing number, secret or token, and any value made only of 12 or more digits, spaces and dashes, is
blanked in the embedded page and written as `••••` in the step label. The page's own prefilled content is embedded as
it stood: the file is as private as any capture. Not kept: actions done by hand in the browser, `hover`, and the
clicks of `explore --writes` and `pilot flow part`.

## QA: measure what is wrong with a page

| Command | Does |
|---|---|
| `pilot qa [URL]` | Check a page at each width and list what is measurably wrong, worst first. With a URL: opens it in a background tab of pilot's own, watching console and network from the moment it starts loading, and closes the tab afterwards. Without: the target tab as it is (console and network only while checking; `--reload` reloads it first so the load is included); its own size is restored afterwards. |
| `  --widths 1440,768,390` | The widths to lay the page out at (default). At 480 and below the page is laid out as on a phone, and tap targets are judged. |
| `  --links 40` | How many links of the page's own site to fetch (GET, with the page's own session, the body is not read); `0`: none. A link whose address or text looks like log out, sign out, delete, remove, unsubscribe, deactivate, revoke, disconnect, cancel, confirm, approve, reject or reset, or that carries `token=`, `action=` or `/api/`, is never fetched. |
| `  --out DIR` `--json` | Report folder (default `.pilot/qa/<host>-<path>-<time>/`) / print the report as JSON. |

What it reports, each with the element (role, name, selector) and its box at each width where it was found:

| Kind | Severity | Found when |
|---|---|---|
| `overflow-x` | error | the page scrolls sideways; names the outermost elements past the edge |
| `cut-off-x` | warning | content extends past the right edge but the page does not scroll, so it is cut |
| `broken-image` | error | an image finished loading with no picture |
| `leftover-text` | error / warning | `undefined`, `NaN`, `[object Object]`, `Invalid Date`, `{{…}}`, `${…}` or a text that is only `null` is on screen / lorem ipsum |
| `unnamed-control` | error | a link, button or field announces no name (no text, label, `aria-label`, `alt`, `title`) |
| `console-error` | error | a console error or an uncaught exception (the browser's own "Failed to load resource" lines are reported as `request-failed`) |
| `request-failed` | error / warning / note | a request failed or got 5xx / 4xx / a missing favicon |
| `broken-link` | error | a link of the same site answers 400 or more, or cannot be fetched |
| `clipped-text` | warning / note | a box that hides its overflow cuts its text / it is shortened on purpose with an ellipsis or a line clamp |
| `overlap` | warning | text is drawn over other text (not covered by an opaque layer) |
| `placeholder-only` | warning | a field whose only label is its placeholder |
| `img-alt` | warning | a visible image without an `alt` attribute |
| `contrast` | warning | text against a solid background below 4.5:1 (3:1 for large text); text over an image or gradient is not judged |
| `small-target` | warning | at phone width, a control smaller than 24×24 px that is not laid out as text |
| `duplicate-id` | warning | an id used by more than one element |
| `no-title`, `no-lang`, `headings` | warning / note / note | no `<title>` / no `lang` on `<html>` / no visible `h1`, or heading levels that skip |

It writes `QA.md` (every finding with its box per width, what was watched, and what it does not cover), `qa.json`,
and `screens/wN.png` with `screens/wN-marked.png`, where each finding with a place on the page is boxed in its
severity's colour and numbered as in the report. A later run of the same address (in the same `.pilot/qa/` folder)
says how many were fixed, are new and are still there, and names the fixed ones. Console errors and failed requests
only count as fixed when both runs watched the page load. It does not judge behaviour or parity with an original:
`pilot verify`, `pilot flow check` and `pilot contract` do; the QA skill combines them.

## RL environment: from a clone to something an agent is trained and graded in

Everything is written under `<project>/.pilot/rl/`; the file formats are in
[rl-environment.md](rl-environment.md#turning-the-clone-into-an-environment-pilot-rl). Replays, crawls and drift
work in background tabs of pilot's own, closed afterwards.

| Command | Does |
|---|---|
| `pilot rl` | Each step of building an environment (capture, seed data, check, consistency, tasks, parity, states, determinism, drift) with the headline of its last report, and the next step. Also `pilot rl status`; `pilot rl help` lists the commands. |
| `pilot rl task start NAME` | Record a task on the target tab. Every later `click`, `type`, `fill`, `select`, `check`, `uncheck`, `press`, `upload`, `drag`, `goto`, `back`, `forward` and `reload` on that tab is a step, kept with its control (role, accessible name, locator), value and the screen before it; every request that changes data the tab sends (also those `pilot sim` holds) is kept. Typed passwords, card numbers and codes are not kept (`secret`). |
| `  --instruction TEXT` | What the agent is asked to do (also accepted by `task stop`). Default: `Do this in the app: NAME.` |
| `  --force` | Record again over a task of the same name. |
| `  --grade KEY` | In an existing environment (below): the environment task this demonstrates. Its grader runs before and after, its `task.json` prompt becomes the instruction when `--instruction` is not given. |
| `  --answer TEXT` | The answer passed to the environment's grader as `model_response`, for tasks graded on what the agent says. |
| `pilot rl task stop` | End it. Writes `TASK.md`, `task.json`, `grader.json`, `steps/NN-ACTION.jpg` and `.txt`, `final.jpg` and `final.txt`, and prints the checks: one `request` check per method and route the task sent (route with ids made general, the body's plain fields without ids, timestamps, tokens or secrets), a `url` check when it ended on another route, and up to three `text` checks (confirmations first, then headings, then other text new at the end). |
| `pilot rl task list` | The tasks of this project: steps, checks, instruction. |
| `pilot rl replay TASK --url BASE` | Open BASE + the task's start path in a background tab, do every step (control found by role and name, then the recorded locator, then its text), and grade the run with `grader.json`. Prints each step `ok` or `FAIL` with the reason, the score (share of checks that pass) and each failing check with what happened instead. Saves `runs/<task>-replay-<time>/run.json` and `final.png`. `upload` and `drag` steps are not replayed. |
| `  --sim` | Hold every write of the run in the browser (for a replay on the original). |
| `  --freeze` | Fix the page's clock and random seed, as `determinism` does. |
| `  --grade KEY` | In an existing environment: run its grader for task KEY before and after the replay (default: the key the task was recorded with). |
| `  --reset CMD` | A shell command run before the replay, as for `determinism`. |
| `pilot rl export TASK` | The task as JSONL, one line per step plus a last `done`: `task`, `instruction`, `step`, `observation` (`url`, `title`, `screenshot` path, `snapshot`: the page as text), `action` (`type`, `target`, `value`, `key`, `url`, `enter`). `--out FILE` (default `.pilot/rl/datasets/<task>.jsonl`). |
| `pilot rl parity TASK --local URL` | Replay the task on the original and on the clone and compare each step: could it be done, route, title, the texts that appeared (digits ignored), the requests that change data and their body fields; at the end, the final route and controls disabled on the original but usable on the clone. Grades both runs. **The original's run is always simulated** (nothing it sends that changes data leaves the browser) and starts on the page as loaded, without a reload. Writes `REPORT.md` with a table of the steps. |
| `  --live URL` | The original (default: the origin the task was recorded on). |
| `  --sim` | Simulate the clone's run too. |
| `pilot rl determinism TASK --url BASE` | Replay the task several times on BASE, each in a fresh tab, and compare every step's screen text, every request body and the final screenshot with run 1. Each difference gets a likely cause (`a time or date`, `a random id`, `a number that changes`, `content that changes`). |
| `  --runs 3` | How many runs (2 to 10). |
| `  --reset CMD` | A shell command (`/bin/sh`, in the project folder, up to 3 minutes) run before every run, such as one that restores the database. A non-zero exit stops the command. |
| `  --no-freeze` | Without it, each run's page has `Date` fixed at 2026-01-01 12:00 UTC and `Math.random` and `crypto.randomUUID` seeded, installed before the page's own scripts. |
| `pilot rl states KIT\|SITE --local URL` | Each state captured from the original by `pilot explore` (`states/states.json`, origin `explore`), tried on the clone: the route loaded fresh, the trigger and the controls on the way to it done by role and name (then the captured selector), the state's texts looked for. Result per state: `implemented` (half or more of its texts), `partial`, `missing` (trigger done, nothing appeared), `no trigger` (the control is not there), `opened (nothing to compare)`. States from `pilot sim` and `pilot sim variants` are counted and not tried. |
| `pilot rl drift KIT\|SITE` | Open each captured page of the original again (background tab, write guard on) and compare the JSON answers it loads with the recorded calls of the same method, host and route (`new fields`, `fields gone`, `types changed`, `new endpoint`, `not called any more (or not on this load)`), and its visible controls with `structure/a11y.txt`. `--max N` pages (default 12). |
| `pilot rl check URL` | Crawl the running clone (same-origin links) and report what an agent must not meet: `captured personal data` (the signed-in account's own values, read from the "who am I" answers in the project's captures; error), `link out` to another site (error) or `mailto:`/`tel:` (warning), `capture attribute` (`data-bp-*`; error), `reproduction word` ("clone", "mock", "captured", "seeded", "demo data", "lorem ipsum" …; warning), `personal-looking email` (not on an example domain; warning). With `--repo`, the code too: captured values, `data-bp-` and `.pilot/clones` / `.pilot/sites` paths (errors). |
| `  --pages 20` `--paths /a,/b` | How many pages to crawl / exactly these paths instead. |
| `  --kit KIT` | Take the account's values from these captures only (comma-separated; default: every capture in the project). |
| `  --repo DIR` | The code to scan (default: the project root, when there is a project). Text files only (code, JSON, SQL, YAML, Markdown, HTML, CSS, CSV); `node_modules`, `.git`, `.pilot`, build output and files over 1.5 MB are skipped. |
| `pilot rl consistency URL` | Crawl the clone and list labels whose number differs between pages ("Reviews 41" on one, "Reviews (40)" on another). `--pages`, `--paths` as for `check`. |
| `  --api URL` `--no-state` | In an existing environment: its backend's `/api` (default: the app's own address + `/api`) / do not read the database. |
| `pilot rl seed KIT\|SITE` | Find every list of objects in the capture's recorded GET answers and write made-up records shaped like it: one JSON file per list, and `SEED.md` describing how each field is made and the count fields (`total` …) beside each list. Only field names, types, formats, ranges, how often a field is empty, and enumeration values are taken; enumerations holding the account's values or emails are not. |
| `  --count 20` `--seed 1` `--out DIR` | Records per list (1 to 5000) / the random seed (the same seed writes the same data) / the folder (default `.pilot/rl/seed/`). |

### In a codebase that already is an RL environment

A project with `grader/core.py` is taken for an environment of the reference-clone template: a backend that exports
its whole database at `/api/v2/state` and grades a task at `POST /api/grade`. Then:

| Command | Changes |
|---|---|
| `pilot rl` | Lists the audit to run before a push (check, consistency, tasks, grader check, determinism, parity, states, drift), with the environment's task count, its reset script (`<package manager> reset` when `package.json` has one) and the number of words its rules forbid. |
| `pilot rl task start` / `stop` | Read the database before and after (`state-diff.json`: rows added, changed, removed, by primary key) and add `state` checks to the grader (rows added with their plain fields, new values of changed columns, rows removed; tables named like logs, sessions, tokens, events, jobs or migrations are left out). With `--grade KEY`, the environment's grader runs on the untouched database and after the demonstration, and the result is printed: a grader that already gives 1 before anything was done, or less than 1 after, gets a `WARNING`. |
| `pilot rl replay` | The same database check and `--grade` verdict for the run. A `state` check is left out of the score, not failed, when the database cannot be read. |
| `pilot rl determinism` | Also compares what each run changed in the database, row by row; names the environment's reset script when `--reset` is not given (it does not run it: it wipes the local database). |
| `pilot rl parity` | The clone's run is checked against `state` checks too; the original's run cannot be (`not read`). |
| `pilot rl check` | Looks for the words the repository's rules forbid (the "Avoid implementation labels such as …" list in `AGENTS.md` or `CLAUDE.md`) on every page, as `reproduction word`, and in `/api/openapi.json` (titles, summaries, descriptions, examples), as `API docs word` (error). |

The database and the grader are only asked at the app's own address + `/api` (the template's frontend proxies it) or
at `--api`, and only for an address on this machine (`localhost`, `127.0.0.1`, `*.localhost`, `*.test`) unless
`--api` is given. The state, grade and API documentation endpoints need the environment's key: `AUTH_KEY` in the
shell that runs `pilot`, sent as `Authorization: Basic …` the way `grader/runner.py` sends it. Without it, those
parts say they were not read.

## Form flows, part by part

A flow spec is what a multi-step form does, observed on the original: nothing in it is inferred. Capture needs
`pilot sim on` (or `pilot guard on`) on the tab, because it presses buttons with empty and wrong values and ends
with the submit.

| Command | What it does |
|---|---|
| `pilot flow start NAME [--out DIR] [--live]` | Begin capturing on this tab. Default folder: `.pilot/flowspecs/HOST-NAME-STAMP/`. Refused while nothing holds the tab's writes, unless `--live`. |
| `pilot flow part "NAME" [--next BUTTON] [--no-probe] [--buttons-only]` | Record the part showing now. Lists every field inside its groups (fieldset legends, `dialog: …`, `frame: …`), with kind, choices, required, rules and starting value. Then, unless `--no-probe`: changes each radio, checkbox and select of up to 12 choices once and puts it back, recording what that shows, hides, enables or fills; presses `BUTTON` with the part as it is and records each message with the field it stands at; enters a wrong value where a field's type or markup says what it wants (an e-mail field gets `abc`). Calling it again closes the part before. |
| *(drive commands between two parts)* | `fill`, `type`, `select`, `check`, `uncheck`, `click`, `upload`, `press` are recorded as the open part's way through, by the role and name of the control. A password's value is not kept. |
| `pilot flow try REF VALUE` | On the open part: enter VALUE, press the part's button, record what the page says at that field, empty the field. For rules that only the page's script knows (a tax number's format). If the page moves on, the value is recorded as accepted. |
| `pilot flow end [--submit BUTTON]` | Close the capture. With `--submit`, press that button first. Records the last request the flow made that would change data (method, path, body, held by the simulation or the guard), traces each value of the body to the entry it came from, records what the page shows afterwards, and writes `FLOWSPEC.md`, `parts/NN-name.md`, `flowspec.json` and `files/` (what was attached). |
| `pilot flow check SPEC URL [--part N]` | Open URL in a tab of its own with the write guard on and do, per part: compare fields (present, kind, required, choices, nesting), make each recorded choice and compare what it changes, press the button empty and compare messages and the field they stand at, enter each recorded wrong value, then walk the way through. After the last part, compare the request with the original's, value for value. `--part N` checks part N in full and only replays the parts before it. Stops at the first part that cannot be got through. |
| `pilot flow status`, `pilot flow cancel` | What is being captured on this tab / drop it without writing. |

## Flows, states, sites

| Command | Does |
|---|---|
| `pilot record start [--out DIR]` | Start logging the target tab: every trusted click, input, key and navigation, with a screenshot, what appeared/disappeared and the API calls it caused. |
| `pilot record stop` | Write `FLOW.md` (steps + screen map), `flow.json`, `api/`, `replay/`. |
| `pilot explore [KIT] [--max 14] [--fields 12] [--no-forms] [--no-carousels]` | Behind a write guard: open every control that only reveals UI (ARIA controls, plain elements that open a panel on click or hover, fields that open one on focus) and save each state with its trigger and position; measure every carousel (`states/carousels.json`); record each field's rules and the message shown when it is empty or wrong (`states/forms.json`). Labels like delete/pay/send/log out are never clicked; nothing is submitted. |
| `pilot state save KIT [NAME]` · `pilot state mark` | Save what the last `click` / `hover` / `type` opened as a state of the kit, with that action as its trigger. `state mark` first for a state several actions deep. |
| `pilot crawl [--max 8] [--depth 2] [--samples 2] [--deep]` | Clone linked same-origin pages in a background tab, read-only. Writes `SITE.md`, `sitemap.json`, one kit per page, and rewrites links so the copies link to each other. |
| `pilot guard on [--allow REGEX]` / `off` / `status` | Write guard for the target tab: GET/HEAD/OPTIONS and GraphQL queries pass; everything else gets a local `200 {}` and is logged with its body. |

## Tabs of its own

Pilot opens as many tabs as the work needs, drives them, and closes them again. A tab is **pilot's own** when
`pilot open` made it, when a capture made it to work in, or when a page pilot was driving opened it (a link with
`target=_blank`, `window.open`, a sign-in popup). Every other tab is the user's and is never closed without
`--force`.

| Command | Does |
|---|---|
| `pilot open URL [URL…]` | Open each address in a tab of pilot's own (or use the one of pilot's tabs that already shows it), attach to it and wait for it to load. The first becomes the target. Prints one handle per tab (`t1`, `t2` …). An address without a scheme gets `https://`; `localhost` and loopback addresses get `http://`. |
| `  --bg` | Open in the background: the user's focus stays where it is, and the tab is driven there as if it were visible. |
| `  --name NAME` | A name to address the tab by, for one address. |
| `  --new` | Open a new tab even when one of pilot's own tabs already shows the address. Without it, such a tab is used again (`already open, so used again …`), brought to the front unless `--bg`, and made the target; with `--name`, an unnamed one is given the name. A name taken by a tab showing another page is refused. |
| `  --window` | Put the tabs into a new window. |
| `  --keep-target` `--no-group` | Leave the current target as it is / do not put the tabs into the "Pilot" tab group. |
| `pilot close [TAB…]` | Close tabs pilot opened: the target, or the ones named by handle, name or id. A tab pilot did not open is refused. Closing the target says so (`pilot has no target now …`): the next command needs `--tab`, `pilot use` or `pilot open`. |
| `  --all` | Every tab pilot opened, in every connected browser (`--browser` narrows it). A tab that a running capture, recording or simulation is using is left open (`--force` closes it too). |
| `  --force` | Also close a tab pilot did not open: one of the user's own. Only on their word. |
| `pilot focus [TAB]` | Bring a tab and its window to the front, for when the user has to look at it or do something in it. |

Pilot's own tabs are shown as one tab group named "Pilot" where the browser has tab groups. The list is kept by the
extension for the browser session, so it survives a restart of the daemon; it is forgotten when the browser quits or
the extension is reloaded, and the tabs then count as the user's.

## Drive

| Command | Does |
|---|---|
| `pilot goto URL`, `back`, `forward`, `reload` | Navigation in the target tab. |
| `pilot snap [--viewport] [--max N] [--all]` | Roles, names, values and text with refs. The content of an `<iframe>` of the page's own origin is listed under its `iframe` line with refs of its own, and its controls are found by the same locators; a frame of another site is one line that says where it is on screen (`on screen at 100,200 300×160`), followed by what it holds, read through DevTools: `frame of another site URL on screen at X,Y`, its text (200 characters) and up to 30 visible controls with their place on the page's screen (`button "Connect" at 180,240`), for `click --at` / `type --at` / `scroll --at` (up to four frames; not a frame inside such a frame). When a layer covers most of the page (an open dialog's backdrop, a drawer, a cookie wall) and sits over controls that are not part of it, a `covered by eN div over 100% of the page` line under the header says so: what is listed behind it cannot be clicked until it is closed, and a click on it is refused with the layer named. Content inside a **closed** shadow root, which no script on the page can see, is read through the DevTools protocol and listed after the snapshot (`closed shadow root in x-wizard …`): its texts, and its controls with their place on screen (`button "Next" at 120,245`), to use with `pilot click --at` / `type --at` (up to six such roots, 30 lines each). |
| `pilot snap --diff` | Only what is new (`+`), changed (`~`) or gone (`-`) since the last snapshot of this tab. The whole page is shown instead when it is a new page, or when the diff would be longer than the page. |
| `pilot click REF [--double] [--right]`, `hover REF` | Real mouse input at the element. Waits for the element to appear (`--timeout MS`, default 5000). Reports if it is covered, where the page ended up, and what the action changed on screen (`appeared: …`, `new text`, `gone`, or `nothing visible changed`). A real link that the page's own click handler cancelled is named, with where it leads: `the page's own click handler stopped this link (it leads to URL; \`pilot goto\` opens that address)`. |
| `pilot fill REF TEXT`, `pilot check REF`, `pilot uncheck REF` | Replace a field's value; set a checkbox, radio or ARIA switch (a no-op when it already is). A date, time, month, week, colour or slider field is not typed into: its value is set directly (`pilot fill label="Start date" 2027-03-15`, `pilot fill role=slider 5`) and the page gets the `input` and `change` events. A value the field does not take is refused with the form it takes, and the field is left as it was. |
| `pilot find TEXT [--role ROLE]` | The lines of a full snapshot that contain TEXT (any case): refs of the page and its same-site frames, and the controls of closed shadow roots and of frames of other sites with their place. `--role button` keeps only that role. Each line with a ref also gives where the element is now (`at 140,46`, `off screen`, or `hidden: not on screen now`), without scrolling, so several that say the same can be told apart. When nothing contains TEXT as typed, it tries again with letters and digits only (`order #10521` finds `order 10521`) and says so. Its refs count as the latest snapshot of the tab. Says so when nothing contains TEXT. |
| `pilot click --at X,Y [--double] [--right]`, `pilot hover --at X,Y`, `pilot type --at X,Y TEXT [--enter]` | Act at a point of the viewport instead of on an element: X,Y are CSS pixels from the top-left corner, the same as a pixel of `pilot shot` (without `--full`). This reaches inside a frame of another site, which cannot be read; the output says when the point is in one, and changes in there are only seen in a screenshot. `type --at` clicks the point, then types into whatever has focus. A point outside the viewport, negative ones included (an element scrolled out of sight), is refused with the advice to scroll and take the place again. Under `pilot sim`, what `type --at` types into another site's frame is hidden in the walkthrough. |
| `pilot drag REF TO_REF`, `pilot drag REF --by DX,DY` | Press, move, release: sliders, sortable lists, HTML5 drag and drop. |
| `pilot resize W [H] [--mobile]`, `pilot resize reset` | Lay the page out at another size without touching the window. |
| `pilot group [TAB]`, `pilot group off` | Put another tab into the "Pilot" tab group, or take the target out of it. |
| `pilot pointer on\|off` | The pointer drawn in the page at each action (on by default; `BROWSER_PILOT_POINTER=0` turns it off for good). Never part of a capture. |
| `pilot expect REF [--gone] [--text STR] [--timeout MS]` | Assert that the target is on screen (or, with `--gone`, is not), optionally containing STR. The command fails otherwise. |
| `pilot type REF TEXT [--clear] [--enter] [--slow]` | Focus, optionally clear, type. Without `--clear` the text goes after what the field holds, wherever the click put the caret. The text is inserted in one go; `--slow` types it key by key instead, each character with its own key (code, key code, Shift), for pages that only react to key presses (a spreadsheet's grid, some editors). With `--enter`, Enter is pressed once the page has gone quiet after the typing (at most about a second), so an editor that takes the text in a moment later (a spreadsheet's formula bar, a rich-text box) commits all of it; `type --at … --enter` does the same. |
| `pilot type --focused TEXT [--slow] [--enter]` | Type into whatever has the keyboard focus now, without clicking anything first: a spreadsheet cell selected with the keyboard or the name box, an editor that keeps the focus itself. Says what had the focus. What is typed is hidden in a walkthrough. In Google Sheets: select the cell (name box), then `pilot type --focused "TEXT" --slow --enter`. |
| `pilot press KEY` | One character (`a`, `7`, `/`, `(`), sent as the key it sits on in a US layout with Shift when needed (`(` is Shift+9), or a named key: `Enter`, `Tab`, `Escape`, `Backspace`, `Delete`, `Space`, `ArrowUp` / `ArrowDown` / `ArrowLeft` / `ArrowRight`, `Home`, `End`, `PageUp`, `PageDown`, `Insert`, `ContextMenu`, `F1` to `F24`; modifiers joined with `+` (`Shift+Tab`, `Meta+k`, `Shift+F10`). On macOS, `Meta+a`, `Meta+c`, `Meta+x`, `Meta+v`, `Meta+z` and `Shift+Meta+z` also carry the editing command (select all, copy, cut, paste, undo, redo), without which the browser ignores them there. An unknown key is refused with that list. |
| `pilot select REF VALUE` | Choose an option of a `<select>` by value or label. |
| `pilot upload [REF] FILE…` | Put files into a file input, as if they had been chosen in the file picker; the chooser never shows. REF is the input (found directly, inside REF, or through its label), or a button or drop zone: the chooser that clicking it opens is caught, and when none opens, the one file input next to it is used. Without REF, the page's only file input. |
| `pilot dialog` (or `pilot dialog log`) | The JavaScript dialogs this tab raised since pilot attached, and how the next one will be answered. |
| `pilot dialog accept [TEXT]` / `dismiss` | Answer the dialog that is open, or else the next one this tab raises (`TEXT` is the input for a prompt). `--always`: every dialog from now on; `pilot dialog default` goes back. |
| `pilot scroll down\|up\|top\|bottom\|PX\|REF` | Scroll the page (or its main scrolling element). |
| `pilot scroll down\|up\|PX --at X,Y` | Turn the mouse wheel at a point of the viewport (the pixels of `pilot shot`): 300 px for `down` / `up`, else PX (negative is up). Whatever is under the point and can scroll does: a list, a panel, or a frame of another site (a chart, a partner widget) that the page's own scrolling does not reach; works in a background tab too. Says what is at the point and, when nothing there could scroll, that the page itself scrolled instead (`the page itself scrolled, 0 → 300`). |
| `pilot wait MS\|idle\|SELECTOR\|text=…  [--timeout MS]` | Wait for time, quiet, or something to appear. |
| `pilot shot [--full] [--ref R] [--hires] [-o FILE]` | Screenshot (CSS-pixel resolution unless `--hires`). Prints the file's path; which page it is of goes to stderr (`screenshot of "Title" URL`), so `$(pilot shot)` is the path alone. |
| `pilot text [SELECTOR]`, `pilot html [SELECTOR]` | Visible text / markup. |
| `pilot eval JS [--isolated]` | Evaluate in the page (page's own globals by default), as the DevTools console runs it: `await` works at the top level, a `const` or `let` an earlier `eval` declared may be declared again, and a promise the script ends with is waited for. The value comes back as JSON. |
| `pilot console [--clear] [--filter RE] [--level error]`, `pilot net [--reload] [--all] [--filter RE] [--bodies [--full]]`, `pilot cookies [--values]` | Console and network since capture started for that tab; cookie names and flags. The first `pilot net` on a tab only starts capturing; `--reload` loads the page again under capture, to see its load. Without `--all` only API calls are listed, and a last line says how many asset requests (images, scripts, styles) were left out. `--bodies` shows request and answer bodies cut to 600 and 1,200 characters with a note of how much more there is; `--full` gives them whole (up to 2 MB). |

A ref (`e12`) belongs to the snapshot of one tab. Used without `--tab` (or `PILOT_TAB`) while the last snapshot was of another tab, it is refused, naming both tabs (`e20 is a ref from the last snapshot, which was of another tab (…); the target now is …`), instead of acting on whatever the target is now.

REF is a snapshot ref (`e12`), a CSS selector, or a locator (a locator that matches nothing on the page but names a control inside a frame of another site or a closed shadow root fails with that control's place and the `click --at` to use): `text=Label`, `role=button[name="Save"]` (name may be a `/regex/i`), `label=Email`, `placeholder=Search`, `testid=submit`, `alt=Logo`, `title=Close`; `>> nth=N` picks among several matches. Actions wait until the target is visible, enabled, at rest and not covered (`--timeout MS`; `--force` skips the enabled and covered checks; `--no-pointer` hides the pointer for one command).

While `pilot sim` is on for the tab, `click`, `type --enter`, `press`, `goto`, `reload`, `back` and `forward` end with one block per request that was held or changed.

Every drive command also reports what the page set off besides changing itself:

- **A new tab or window.** `opened a new tab t4: …` The tab is pilot's own; carry on there with `--tab t4`.
  When pilot was working behind the tab the user had in front and the browser brings the new tab to the front, pilot puts the tab that was in front back (`the tab that was in front was put back`); `pilot focus t4` shows the new one.
- **A JavaScript dialog.** A dialog stops the page until it is answered, so one that a command caused is answered at
  once and reported: an alert is closed, leaving a page with unsaved changes is allowed, and a question (`confirm`,
  `prompt`) is answered with Cancel unless `pilot dialog accept` chose otherwise. A dialog that comes up while no
  command is running is the user's: it stays on screen, and the next command on that tab says so instead of hanging.

## Files and safety

- `~/Downloads/pilot/`: the walkthroughs `pilot sim off` and `pilot sim walkthrough` write (each screen is the
  signed-in page's own HTML, inlined; private). `.pilot/qa/`: the reports of `pilot qa`.
- `~/.browser-pilot/config.json`: port and pairing key (mode 600). `daemon.log` next to it. In a plugin install the
  extension the browser loads is the copy in `~/.browser-pilot/extension/`, with the key in its `pilot.config.json`.
- Which tabs are pilot's own, and which tab is pinned, is kept in the extension's session storage: tab ids only, gone
  when the browser quits.
- The daemon listens on 127.0.0.1 only. The extension proves it knows the key with an HMAC handshake and verifies
  the daemon the same way; the key itself is never sent. Web pages cannot call the daemon (no CORS, token required,
  host checked).
- The daemon releases idle tabs by itself (seconds after a one-off command, ten minutes after interactive use) and
  exits after two idle hours. If it disappears mid-task, the extension detaches every tab within five seconds.
