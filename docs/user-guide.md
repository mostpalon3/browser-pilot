# User guide

How Browser Pilot is meant to be used, and the ideas behind its commands. For exact syntax see the
[command reference](../references/commands.md); for every file in a kit see
[clone kit anatomy](../references/cloning.md).

- [Concepts](#concepts)
- [Workflow A: clone a page or a component](#workflow-a-clone-a-page-or-a-component)
- [Workflow B: scaffold a whole site](#workflow-b-scaffold-a-whole-site)
- [Workflow C: screens that cannot be reached for real](#workflow-c-screens-that-cannot-be-reached-for-real)
- [Workflow D: QA a page and fix it](#workflow-d-qa-a-page-and-fix-it)
- [Driving the browser: tabs of its own](#driving-the-browser-tabs-of-its-own)
- [Saved context: picking up where the last session stopped](#saved-context-picking-up-where-the-last-session-stopped)
- [Flows, hidden states and several pages](#flows-hidden-states-and-several-pages)
- [Handling captured data](#handling-captured-data)
- [Working through Claude Code](#working-through-claude-code)

## Concepts

**Target tab.** Commands act on one tab: the pinned tab (the one `pilot open` made last, or the one chosen with
`pilot use`), otherwise the active tab of the browser you focused most recently. `--tab` and `--browser` override
this for one command, and the environment variables `PILOT_TAB` and `PILOT_BROWSER` for a whole shell. When the
pinned tab is closed, pilot does not move on to whatever tab is in front (often one of yours): commands without
`--tab` are refused until `pilot use`, `pilot open` or `--tab` names the next tab. The tab does not have to be on screen; background tabs, minimised windows and tabs the browser unloaded to save memory all work.

**Pilot's own tabs.** Tabs that pilot opened itself, as opposed to yours. Each has a handle (`t1`, `t2` …) and
optionally a name. Pilot closes its own tabs freely and never closes one of yours unless told to with `--force`.

**Ref.** `pilot snap` lists what is on the page and gives each element a ref such as `e12`. Commands that take an
element accept a ref, a CSS selector (`#save`) or visible text (`text=Sign in`). Refs belong to the latest
snapshot; take a new one after the page changes.

**Clone kit.** The folder `pilot clone` writes for one page or one component. Everything in it is read from the
browser: the rendered DOM, the computed styles, the responses the page received. Nothing in a kit is estimated
from a screenshot.

**Target codebase and the stack rule.** A clone is planned for the codebase around the directory you run the
command in: its framework, styling system, component layout, icon system, data layer and rule files
(`pilot target` shows what was detected). The source site's own framework is used only when you ask for it with
`--source-stack`. Where the codebase's rule files (`AGENTS.md`, `CLAUDE.md`) disagree with a kit or with generated
code, the rule files win.

**Site capture.** The folder `pilot site` writes for a whole site: one kit per route template, the link graph, and
the API endpoints by route.

**State.** Something a page shows that is not its default view: an open menu or dialog, a confirmation after a
simulated request, or a loading, empty or error variant. States live in a kit's `states/` folder, and `STATES.md`
there says how each one was reached.

**Write guard and simulation.** Two levels of protection for a tab, both of which stop requests that change data
from leaving the browser:

| | `pilot guard on` | `pilot sim on` |
|---|---|---|
| Purpose | Look around an app safely | Get past a step and see what comes next |
| Answer given to a held request | `200 {}` | Shaped from evidence, labelled with its source |
| Covers frames of other sites, workers, WebSocket frames | No | Yes |
| Traces what the page reads from an answer | No | Yes |
| If the tool stops unexpectedly | Held writes are refused, then the tab is released and behaves normally again | Held writes are refused, and the page keeps refusing writes until it is reloaded |

**Where output goes.** Inside a project, captures are written under `.pilot/` at the project root (`clones/`,
`sites/`, `sim/`). That folder carries its own `.gitignore` that ignores everything in it. Outside a project,
kits go to `./clones/`. `--out DIR` chooses another place.

## Workflow A: clone a page or a component

### Capture

```bash
pilot clone --reload                 # the page in the target tab
pilot pick                           # click a component in the browser; prints its ref
pilot clone --ref e12                # that component only (or --selector ".pricing-card")
pilot clone --viewports 390,768      # also capture these widths
pilot clone --responsive             # also sample the site's own breakpoints
```

### What a kit contains

| Folder | Contents |
|---|---|
| `PORT.md` | The plan for building this page in the target codebase: route file, components to reuse, token matches, API routes present and missing. Start here. |
| `mirror/` | The page as rendered, as static files. The kit measures and reports how close this copy is to the live page for every capture. |
| `sections/` | The page split into sections, each with a screenshot, its markup, the CSS rules that apply to it, the same styles as utility classes, and a measured outline. |
| `design/` | Colours, type scale, spacing, radii, shadows, breakpoints, CSS variables, icons, animations. |
| `structure/` | The accessibility tree, repeated patterns extracted as data, every interactive element with its handlers and state styles, the framework's component tree, routes. |
| `api/`, `replay/` | With `--reload`: every API call with request and response shapes, and an archive that runs the original app offline (`pilot serve KIT --replay`). |
| `code/` | The shipped scripts and, where the site publishes source maps, its original source files. |
| `scaffold/` | Every element with exactly the declarations that reproduce it: the input of `pilot scaffold`. |

During development the static mirror measured 98 to 100% pixel-identical to the live page on the public sites it
was tried against (example.com, Hacker News, react.dev, vuejs.org and GitHub at 100%; tailwindcss.com at 99.3%;
stripe.com at 98.0%). Animated, canvas and embedded content legitimately differs between two renders; each kit's
`BRIEF.md` lists such caveats.

### Build and check

Build section by section with the codebase's existing components, tokens and data layer, taking sizes, colours,
text and API shapes from the kit. Then measure:

To look up the styles of particular elements while building, ask the kit instead of opening its files:

```bash
pilot query KIT --summary               # sections, type scale, most used colours, breakpoints
pilot query KIT "Sign in" h1            # exact declarations, inherited text style, position, hover variants
pilot query KIT nav --tree              # an element with what is inside it
```

A query takes a text, a tag, `tag:text` or an attribute selector such as `a[href*=pricing]`. Elements with
identical styles are printed once.

```bash
pilot verify KIT http://localhost:3000/the/page     # pixels, per-element differences, accessibility tree
pilot verify KIT URL --clip 0,1320                  # one band of the page, when only part of it was rebuilt
pilot verify KIT URL --section 3                    # one section
pilot contract KIT                                  # recorded GET responses against your backend
pilot serve KIT                                     # look at the mirror with the recorded API behind it
```

`verify` passes at 97% identical pixels with no listed differences (`--threshold` changes the bar). When the
rebuild is much shorter than the original, the report says so in a `note` line and gives the `--clip` to use. The
rebuild does not have to repeat the original's wrapper elements: text is matched by its words and by where they
are drawn.

For plain HTML and CSS, `pilot scaffold KIT --static` writes a page meant to be edited by hand, with class names
such as `nav__link` and repeated colours as variables.

## Workflow A2: a form or a multi-step flow, part by part

A kit records what a page looks like. What a form *does* (which fields appear when, what it refuses and in which
words, what it finally sends) is recorded separately, as a flow spec, and one step at a time.

```bash
pilot sim on                                    # the capture presses buttons, including the submit: hold the writes
pilot flow start "Membership application"

pilot flow part "Applicant" --next "Next"       # record the step that is showing
#   part 1  Applicant  ·  6 fields, 1 button
#     - Applicant
#       - textbox "Full name" · required
#       - Account type
#         - radio "Personal" · chosen at first
#         - radio "Business"
#     when "Business" → chosen: shows "Company name", "Tax ID"
#     "Next" with nothing filled in: stays, 4 messages · "Enter your full name", …
pilot flow try "label=Tax ID" "12345"           # a rule only the page knows: → "Tax ID looks like AA-0000000"
pilot fill "label=Full name" "Mira Example"     # fill the step in as usual; this is recorded as its way through
pilot click 'role=button[name="Next"]'

pilot flow part "Household" --next "Next"       # … the same for every step
pilot flow end --submit "Submit application"    # the request is recorded, not sent
pilot sim off
```

The result is a folder with `FLOWSPEC.md` (the steps, the request and where each of its values came from) and one
file per step under `parts/`. Each part file is complete on its own and ends with what is **not known**: rules
nobody tried, and anything the server decides.

Build one part, then check it before the next:

```bash
pilot flow check SPEC http://localhost:3000/apply --part 1
pilot flow check SPEC http://localhost:3000/apply            # every part, and the request your form sends
```

The check opens your form in a tab of its own with the write guard on, so nothing it submits reaches your
backend. It reports missing or extra fields, a different kind or nesting, a choice that reveals something else, a
message that is worded differently or stands at another field, a step that cannot be got through with the
original's values, and every value of the final request that differs.

Capture with test values: what you type is written into the spec. A password is not.

## Workflow B: scaffold a whole site

```bash
pilot site --states            # 1. capture every route
pilot scaffold SITE            # 2. generate code for all of them
pilot site verify SITE         # 3. measure each generated route against its capture
```

**Capture.** The crawl runs in a background tab behind the write guard. It follows links from the start page, the
site's router table and `sitemap.xml`. Pages that differ only in their data become one route template
(`/users/123` becomes `/users/:id`). The default limit is 30 routes (`--max`); `--include` and `--exclude` filter
by path; `pilot site add SITE URL…` adds pages the crawl could not find. Each route reports two numbers: **mirror**
(the static copy against the live page) and **scaffold** (the page rebuilt from per-element styles alone, which is
the ceiling for generated code).

**Scaffold.** Code is generated, not retyped by a model. For every element the browser is asked for its computed
style, that is compared with a clean element of the same tag, and only the difference is written.

| Target codebase | What is written |
|---|---|
| Next.js (App or Pages Router), React | A route file per route, a component per page section in the codebase's component layout, shared sections once. Tailwind classes when the codebase uses Tailwind, generated CSS classes otherwise. TypeScript when the codebase is. |
| Anything else, or no codebase | Exact static HTML and one CSS file, to port from. |

Existing files that an earlier scaffold did not write are never overwritten; they are listed as conflicts
(`--force` replaces them, `--dry-run` lists what would be written).

The generated pages also behave. Menus, dropdowns, dialogs and tab panels found at capture are mounted where they
open and wired to their control, so they open on click or hover and close on Escape. Parameterised routes answer
the addresses seen on the original and 404 for the rest (`--open-routes`: any address). And the scaffold deals with
the codebase it lands in: it switches Tailwind on where it was only installed, takes the app's own `button { … }`
rules back inside generated pages, and stops layout wrappers from squeezing them.

**Verify and finish.** `COVERAGE.md` has a row per route. Pixels, elements and accessibility are measured. The
remaining work is what a generator cannot do: moving the captured values behind the API, wiring behaviour, and
bringing the code in line with the codebase's conventions. The `scaffold` skill describes that work in order.

## Workflow C: screens that cannot be reached for real

Use this for what comes after a payment or a submit that must not happen, for UI behind a plan, role or feature
flag, and for loading, empty and error states.

```bash
pilot sim on                 # for the target tab
pilot click "#pay"           # act as usual; each action ends with a report of what was held
pilot sim off                # back to the live app
```

While the simulation is on, its tab stays pilot's target. You can open and use other tabs; pilot's commands still go
to the simulated one until `pilot sim off`.

### How an answer is chosen

A held request is answered from the strongest evidence available. Every answer is labelled with its source.

| Source | What it is | Can an API be built from it? |
|---|---|---|
| `recorded` | The server's own earlier answer to the same call | Yes |
| `sibling` | A recorded resource of the same kind (`GET /orders/7` for `POST /orders`), with the request's fields copied in and a new id | Fields yes; values are borrowed |
| `selection` | Exactly the fields a GraphQL operation asks for; values from recorded objects, otherwise null | Fields yes; values partly |
| `rule N` | An answer you defined | As good as your evidence |
| `echo`, `empty`, `default` | A placeholder | No. Find evidence first |

The simulation learns real answers from the tab's own traffic and from earlier captures of the same site in the
project. If it reports that it knows nothing yet, run `pilot reload` once.

### When the page does not move on

The answer was not what the client expects. The report says what the page looked for:

```
sim #3  POST /api/payments
          not sent, answered here → 200 · sibling: shaped like GET /api/payments/:id, 2 fields taken from the request, new id
          the page read: status, id
          looked for, not in the answer: receipt
```

- `pilot sim values status` lists the literal values the site's own code compares `.status` with.
- `the page used the answer as text, not as a JSON object (it called .replace on it)` means the client expects a
  string, often an HTML snippet that a server-rendered app writes into the page: answer with text
  (`pilot sim rule 'POST /save' --body '…'`). `as a list` means a JSON array (`--body '[]'`).
- `pilot sim log 3` shows the full request and answer of entry 3.
- `pilot sim rule 'POST /api/payments' --set status=succeeded` changes the answer; repeat the step.
- `pilot sim rule 'POST /api/payments' --status 402 --body '{"error":"card_declined"}'` gives the failure path.
- Some applications send reads as `POST` (searches, prices, delivery dates). They are held like writes. Once you
  are sure one only reads, let it through: `pilot sim rule 'POST /api/search' --send-to-server`. Storage is then
  left as it is at the end unless you finish with `pilot sim off --restore`.

### Gated UI

```bash
pilot sim flags                                   # fields in real answers that look like plan, role or feature switches
pilot sim rule 'GET /api/me' --set plan=pro       # the server answers; the answer is changed on its way to the page
pilot reload
```

If the unlocked screen then asks the server for data and the log says `refused by the server → 403`, that data
does not exist for this account. The simulation shows the client's UI for that case; it cannot produce the data.

### Capturing what you reached

| What is showing | Command |
|---|---|
| A new screen | `pilot clone`, or `pilot site add SITE --current --as /route` to make it a route of a site capture |
| Something added to the page (toast, dialog, inline confirmation) | `pilot sim state KIT NAME` |
| An in-between state such as "Paying…" | `pilot sim rule 'POST /api/payments' --hold`, click, capture, `pilot sim release` |
| The loading, empty and error state of every route | `pilot sim variants SITE` |
| What every submit, save and delete control leads to | `pilot explore KIT --writes` (with `pilot sim on`) |

A kit captured under simulation carries `sim/SIM.md`, listing every simulated answer behind it and its source.

### The walkthrough: the flow as a file to click through

Everything pilot does on the simulated tab is kept as a step, with the screen it was done on. `pilot sim off` writes
the steps as one HTML file in `~/Downloads/pilot/`, for example
`~/Downloads/pilot/shop-example-com-after-payment-261203-104512.html`. Open it in any browser: the first screen
shows the control that was used highlighted; click it (or press `→`) and the next screen comes up, the way the app
went, until the screen the flow ended on. The side panel lists the steps and, for each, the requests it set off and
how they were answered ("not sent, answered here → 200 · sibling: shaped like GET /api/payments/:id").

Each screen is the real page, not a picture of it. Its HTML and styles are captured and every reference (stylesheet,
image, font, child frame) is inlined into the file, so each screen renders and can be scrolled and poked at with the
file open offline. A screen that could not be serialized falls back to a screenshot of the viewport. Because the whole
page is embedded, a style-heavy app makes a large file (tens of MB for a few screens).

```bash
pilot sim on
pilot fill label="Card number" "4242 4242 4242 4242"
pilot click "text=Pay now"
pilot sim off --name "after payment"        # → walkthrough  ~/Downloads/pilot/…-after-payment-….html
```

- `pilot sim walkthrough NAME` writes it without ending the simulation; `--no-walkthrough` skips it.
- A value typed into a field that looks like a password, card, security code, SSN, government ID, PIN, account or
  routing number, secret or token is blanked in the embedded page and shown as `••••` in the step label. The page's
  own prefilled content (names, addresses) is embedded as it stood, so the file is as private as any capture: share
  it only with people who may see that account.
- Only what pilot did is in it: not clicks made by hand in the browser, and not hovering.

## Workflow D: QA a page and fix it

Ask Claude to QA a page of your app ("QA the checkout page", "make /pricing pixel-perfect", "the total shows NaN
after a coupon: fix it"). The `QA` skill measures, fixes, proves each fix, and ends with a summary of what it fixed.
Its measuring pass is a command you can run yourself:

```bash
pilot qa http://localhost:3000/checkout                    # at 1440, 768 and 390 px
pilot qa http://localhost:3000/checkout --widths 1280,375  # other widths
```

Its output for the test fixture `test/fixture/qa/bad.html`, a page with one of each defect (shortened):

```
qa       http://127.0.0.1:8981/qa/bad.html at 1440, 768, 390 px · 3.6 s
result   8 errors · 9 warnings · 3 notes
errors
   1  broken-image     img "Shop logo" img:nth-of-type(1)  did not load: http://127.0.0.1:8981/img/missing-logo.png
   2  leftover-text    span "$NaN" #total  shows "$NaN": NaN is a value that did not arrive or was not formatted
   …
   5  overflow-x       div "A banner that is wider than a phone scr…" div.wide  extends 254px past the 390px viewport: the page scrolls sideways  [390]
   6  console-error    qa fixture: the order total could not be computed
   …
warnings
   …
  13  contrast         p "Faint text that is hard to read" p.faint  contrast 1.67:1 (rgb(200, 200, 200) on rgb(255, 255, 255)); text needs 4.5:1
   …
  15  small-target     button "Close" button.tiny  14×14 px: hard to tap (at least 24×24)  [390]
   …
watched  console and network from the page load · 2 links of this site fetched, 1 skipped that could end the session or change something
report   .pilot/qa/127-0-0-1-8981-qa-bad-html-261203-111552/QA.md · qa.json · screens/w1440-marked.png …
```

A number in brackets at the end of a line is the width it was found at, when not at every width.

- With an address it opens the page in a background tab of its own and watches it load; without one it checks the
  tab pilot is working in, as it is (`--reload` to include the load).
- `.pilot/qa/…/screens/w390-marked.png` shows every finding boxed and numbered as in the list. `QA.md` has the
  full report.
- Run it again after a fix: it compares with the previous run of the same page and lists what was fixed.
- It reads only. Links of the same site are fetched to find broken ones, never ones that look like log out or
  delete; nothing is clicked or submitted.
- What it does not measure: whether the page looks like an original (`pilot verify`) and whether its flows behave
  (`pilot flow check`, or the skill driving each one). The skill does both.

## Workflow E: an RL environment from the clone

A clone that looks like the original is the start of a reinforcement-learning environment, not the end. The agent
trained in it also needs tasks with a way to score them, data that is made up, nothing in front of it that leaks the
original or the person it was captured from, and the same result each time it does the same thing. `pilot rl`
covers what a browser can check. Three skills teach it: `rl-env` (the order of work), `rl-tasks` (tasks and graders)
and `parity` (does the clone behave like the original). `pilot rl` on its own shows where the environment stands.

**Make a task by doing it once.** On the original, with the simulation on so that nothing is really sent:

```bash
pilot sim on
pilot rl task start "create a campaign" --instruction "Create an email campaign named Spring sale"
pilot click 'text=New campaign'
pilot fill 'label=Campaign name' 'Spring sale'
pilot select 'label=Type' Email
pilot click 'text=Save campaign'
pilot rl task stop
pilot sim off
```

Output of `task stop` on the test fixture (`test/rl-server.mjs`, invented data):

```
task "create a campaign": 4 steps, 1 request that changes data, 5 checks
  check  POST /api/campaigns {"name":"Spring sale","type":"Email"}
  check  ends at /campaigns/:id
  check  shows "Campaign saved"
  check  shows "Saved at 23:35:00 UTC"
  check  shows "Spring sale"
files  .pilot/rl/tasks/create-a-campaign/  TASK.md · task.json · grader.json · steps/
```

The checks are the grader (`grader.json`): the request the task must make with the fields that matter (a timestamp
and a random id in the same body were left out), where it ends, and what it shows. Digits in a text check may
differ. Edit the file where the task allows other values.

**Grade the clone on it, and compare it with the original step by step.**

```bash
pilot rl replay create-a-campaign --url http://localhost:3000
pilot rl parity create-a-campaign --local http://localhost:3000
```

```
parity "create a campaign": 3/4 steps behave the same; 1 difference at the end · grader: original 1, clone 0.6
  step 4 click role=button[name="Save campaign"]
    appeared on the original only: "Campaign saved"
    appeared on the clone only: "Campaign created"
    POST /api/campaigns body: missing on the clone type
  end  disabled on the original, usable on the clone: button "Export CSV"
```

The original's side of `parity` is always simulated. `pilot rl states SITE --local URL` does the same for every menu,
dialog and panel captured from the original; `pilot rl drift SITE` tells you when the original has changed since it
was captured.

**Make it safe and repeatable.**

| Command | Answers |
|---|---|
| `pilot rl seed SITE --count 50` | Made-up records shaped like each list in the capture's API answers, to load through the backend's seed script |
| `pilot rl check http://localhost:3000 --repo .` | Is the signed-in person's own data, a link to another site, a `data-bp-*` attribute or a word like "clone" or "demo data" on a page or in the code? |
| `pilot rl consistency http://localhost:3000` | Does a count differ between pages ("Reviews 41" on the dashboard, "Reviews (40)" on the list)? |
| `pilot rl determinism create-a-campaign --url http://localhost:3000 --reset "npm run db:reset"` | Do several runs give the same screens, requests and final screenshot? |

`determinism` fixes the page's clock and random seed in each run. On the fixture, two runs without a reset differ
(`"Campaigns (5)"` · `"Campaigns (6)"`, a number that changes: the first run's campaign is still there); with the
reset they are `identical: every step, request and the final screen`; with the reset and `--no-freeze`, the request
body's `createdAt` (a time or date) and `clientRef` (a random id) differ.

**Export the demonstrations.** `pilot rl export create-a-campaign` writes one JSON line per step: the instruction,
the observation (address, title, screenshot, the page as text) and the action, ending with `done`.

### When the codebase already is an environment

In a repository of the reference-clone template (a `grader/` folder with `core.py`, a backend that exports its
database at `/api/v2/state` and grades at `POST /api/grade`), `pilot rl` lists an audit instead of a build path, and
three things change. Set the environment's key first, as for its own grader: `export AUTH_KEY=…`.

- **Tasks compare the database.** Recording reads it before and after; `task stop` lists the rows the task added,
  changed and removed (`state-diff.json`) and turns them into checks.
- **The environment's grader is tested.** `--grade KEY` names the environment task. Output on the test fixture:

  ```
  env grader "create-spring-sale": 0 on the untouched state, 1 after the demonstration
    the grader tells the done task from the untouched state
  ```

  A grader that already gives 1 before anything was done gets a `WARNING`, and so does one that gives less than 1
  after the task was done through the UI. `pilot rl replay TASK --url http://localhost:3000 --grade KEY --reset
  "pnpm reset"` checks it again from a fresh database.
- **The check uses the repository's own words.** The "Avoid implementation labels such as …" list in its `AGENTS.md`
  is looked for on every page and in `/api/openapi.json`, which the environment's grader reads.

## Driving the browser: tabs of its own

Browser Pilot does not need you to open pages for it. It opens the tabs the work needs in your signed-in browser,
drives them, and closes them when it is done.

```bash
pilot open https://app.example.com/orders --bg --name orders    # a tab of its own, in the background
pilot open URL1 URL2 URL3 --bg                                  # several at once: t2, t3, t4
pilot snap --tab orders                                         # address a tab by name or handle
pilot click "text=Export" --tab orders
pilot tabs --mine                                               # what it has open
pilot close --all                                               # close everything it opened
```

**Which tabs are its own.** A tab is pilot's own when `pilot open` made it, when a capture made it to work in, or
when a page pilot was driving opened it. Everything else is yours. `pilot tabs` shows the difference, and where the
browser has tab groups, pilot's tabs sit together in a group named "Pilot". When the browser restarts and restores
that group, the tabs in it are pilot's again (`t5 (restored)`, without their names), so `pilot close --all` still
clears them; a tab of yours that you put into the Pilot group then counts as pilot's.

**One tab per page.** `pilot open URL` uses one of pilot's tabs that already shows that address instead of opening
the same page again (`already open, so used again`), so the group does not fill up with copies. `--new` opens a
second tab anyway.

**Closing.** `pilot close` and `pilot close --all` only close pilot's own tabs. Asked to close one of yours, it
refuses and says so; `--force` overrides that, and is meant for when you asked for that tab to be closed. Closing
the target tab says that there is no target now.

**Background work.** With `--bg` a tab opens without taking your focus, and is driven there as if it were visible.
`pilot focus TAB` brings a tab to the front when you need to look at it or do something in it yourself, such as
solving a CAPTCHA.

**Tabs that a click opens.** When an action opens a new tab or window (a link with `target=_blank`, `window.open`,
a sign-in popup), the action's output says so and gives the new tab's handle. The new tab is pilot's own.

```
clicked e7 link "Open invoice"
opened a new tab t4: "Invoice 1042" https://app.example.com/invoices/1042
  it is pilot's own: carry on there with --tab t4, close it with `pilot close t4`
```

**A frame of another site** (a payment form, a partner widget) cannot be read by the page, so its fields have no
refs. `pilot snap` reads it through DevTools instead and lists its text and controls with their place on the screen
(`button "Connect" at 180,240`); `pilot find connect` finds them too. Act inside it by position, with those numbers or
the pixels of a `pilot shot`:

```bash
pilot shot -o page.png                 # find the control in the picture
pilot click --at 180,240               # clicked at 180,240: … (inside a frame of another site, …)
pilot type --at 220,295 "klaviyo"      # clicks the field, then types into it
pilot scroll down --at 250,280         # the mouse wheel over the frame: scrolls inside it
```

`pilot scroll down --at X,Y` also scrolls a list, a chart or a panel of the page itself, which `pilot scroll` (the
whole page) does not reach.

**The page's requests.** `pilot net --reload --all` loads the page again and lists every request it made;
`pilot net --bodies --full --filter /api/search` shows one answer whole.

The browser usually brings such a tab to the front. When pilot was working in a tab behind the one you are looking
at, it puts your tab back in front and says so; the new tab is driven in the background like any other
(`pilot focus t4` brings it to the front).

**Dialogs.** An `alert`, `confirm` or `prompt` stops a page until it is answered, so pilot answers the ones its own
commands cause, and reports them:

| Dialog | Default answer | To answer differently |
|---|---|---|
| `alert` | Closed | |
| "Leave this page?" | Leave | |
| `confirm` | Cancel | `pilot dialog accept`, then repeat the action |
| `prompt` | Cancel | `pilot dialog accept "text"`, then repeat the action |

A dialog that comes up while no command is running is treated as yours and stays on screen. The next command on
that tab reports it instead of hanging, and `pilot dialog accept` or `pilot dialog dismiss` answers it.

**Long forms.** Fields are found by their label (`pilot fill "label=Full name" "…"`), choices by `pilot select`
and `pilot check`. A date, time, colour or slider field takes its value directly (`pilot fill "label=Start date"
2027-03-15`). A form inside an iframe of the same site and a field inside a shadow root are listed by `pilot snap`
and filled like any other. A custom dropdown is typed into and its option clicked
(`pilot click 'role=option[name="Family Premium"]'`).

**Files.** `pilot upload [REF] FILE…` puts files into a file input, as if they had been picked in the file dialog.
REF may also be the button that opens the chooser: the chooser is caught and never shows.

**Several agents at once.** Each command names its tab with `--tab`, or a shell sets `PILOT_TAB=t3` once. Commands
on different tabs run at the same time without interfering.

## Saved context: picking up where the last session stopped

A new Claude session knows nothing of the last one. Without help it finds out where things stand by listing
`.pilot/`, opening capture documents and taking snapshots again, and all of that is paid for in tokens. Pilot keeps
that knowledge on disk and hands it back in one short answer.

```bash
pilot context                    # the briefing, at the start of a session
pilot context page               # what is known about the page in the tab
pilot context note "Checkout only enables Pay after the terms box is ticked" --about /checkout
pilot context --delete           # remove what was saved for this project
```

```
context  /work/shop-clone
site     .pilot/sites/app-example-com-261126-1410   https://app.example.com   captured 3 h ago · 12 routes, 2 more found but not captured
           scaffolded (SCAFFOLD.md) · checked 40 min ago: 9/12 routes pass (COVERAGE.md)
           failing: /orders/:id 91.2% · /settings 88.0% · /invoices 96.1%
kits     2 page or component kits, newest first
  .pilot/clones/app-example-com-checkout-261126-1502   /checkout "Checkout"   2 h ago · mirror 100% · 3 API endpoints
pages    2 pages with controls pilot has acted on before: act on them by their locator, without a snapshot
notes
   1  [/checkout] Checkout only enables Pay after the terms box is ticked   (2 h ago)
recent   what was done last, newest first
  40 min ago  site verify .pilot/sites/app-example-com-261126-1410  →  coverage 9/12 routes pass against http://localhost:3000
```

**Two kinds of content.**

| | Where it comes from | Can it be out of date? |
|---|---|---|
| Captures and their check results | Read from the capture folders each time the briefing is asked for | No. Delete a kit and it is gone from the briefing. Every line carries its age, so an old capture is visible as old. |
| Notes, known controls, the log of what was done | Saved in `<project>/.pilot/context/context.json` | A control's locator can stop matching when the page changes. It is then forgotten the first time it fails. |

**What saves tokens, and by how much.** These are measurements, on a fixture project and on one public demo
application. Your pages will differ.

| Instead of | Pilot offers | Measured |
|---|---|---|
| Opening `SITE.md`, `COVERAGE.md`, `SCAFFOLD.md` and a kit's `BRIEF.md` to see where a project stands | `pilot context` | 0.8 KB against 10.3 KB |
| Capturing a page that was captured already | `pilot clone --reuse` | No capture, six lines of output |
| A full snapshot after every action | `pilot snap --diff` | 207 bytes against 584 after typing into one field of a sign-in form |
| A snapshot to find a control that was used before | The locator from `pilot context page` | No snapshot: 0 bytes against 584 to 2,390 |

None of these replaces information that is needed: a kit is still read when a page is built, and a snapshot is
still taken when a page is new. `pilot snap --diff` shows the whole page whenever the page is new or the diff would
be the longer of the two.

**What is saved about a page.** Only controls pilot acted on, and only when something steady identifies them: an
id, a test id, a `name`, a label, or text that matches that control alone. The page is recorded by origin and path
without its query string. Text typed into a page is never saved.

**Switching it off and deleting it.** `pilot context off` stops saving for a project. `pilot context --delete`
removes what was saved; `--delete --all` does so for every project. Captures are separate files and are not
touched by either.

## Flows, hidden states and several pages

```bash
pilot record start … pilot record stop   # a flow: steps, screens, what appeared, API calls per step → FLOW.md
pilot explore KIT                        # menus, tabs, dialogs, focus panels, carousels, form messages, behind a write guard
pilot state save KIT NAME                # save what the last click / hover / typing opened, with that action as its trigger
pilot crawl --max 8                      # several linked pages, cloned so the copies link to each other
```

`explore` and `crawl` switch the write guard on themselves and never click controls labelled delete, pay, send or
log out.

## Handling captured data

A kit contains what the signed-in page showed: names, account details, response bodies. Cookies, authorisation
headers and password or token fields are redacted from `api/`; page content and API responses are not.

```bash
pilot scrub KIT --find            # list emails, phone numbers, ids, addresses, tokens; write scrub-map.json
pilot scrub KIT --map FILE        # replace every mapped string across the kit
```

Rules that apply to every use of a kit:

- Keep the shapes, invent the values. Captured names, ids, addresses and tokens do not go into code, seeds,
  fixtures, tests or documentation.
- Do not commit a kit. Scrub a site capture **before** scaffolding, because the scaffold copies page text into
  source files.
- `pilot clone --with-storage` puts the session's storage and cookie values into the kit. That file is as
  sensitive as a login.

See [Security and privacy](security.md#data-at-rest) for the full picture.

## Working through Claude Code

Seven skills are installed. Claude chooses one from what you ask for; you can also name one. In a plugin install
their names carry the plugin's prefix: `/pilot:clone`, `/pilot:scaffold`, `/pilot:flow-sim`, `/pilot:QA`,
`/pilot:rl-env`, `/pilot:rl-tasks`, `/pilot:parity`.

| Skill | Covers | A request that triggers it |
|---|---|---|
| `clone` | One page, one component, checking a rebuild, driving the browser | "Clone this page into the app." "What is different from the original?" |
| `scaffold` | Every route of a site, generated as code | "Scaffold the whole site that is open in my browser." |
| `flow-sim` | Screens that cannot be reached for real, saved as a click-through file | "Show me what happens after payment without paying." |
| `QA` | Checking a page or flow, fixing what is wrong, proving each fix, a summary of the fixes | "QA the checkout page." "The total shows NaN after a coupon: fix it." |
| `rl-env` | Making a clone into an RL environment: the order of work, seed data, readiness, consistency, determinism | "Make this clone agent-ready." "Seed it with realistic fake data." |
| `rl-tasks` | Tasks from one demonstration: instruction, grader, replay and score, training data | "Record a task for creating a campaign and a grader for it." |
| `parity` | Whether the clone behaves like the original, task by task and state by state; whether the original changed | "Does the clone behave like the live app?" "Has the reference app changed?" |

The skills carry rules for the model: write in the codebase's stack, never estimate what the kit measured, treat
captured data as private, ask before anything that submits, buys, sends or deletes. Those rules are guidance to
the model. The technical controls are described in [Security and privacy](security.md).
