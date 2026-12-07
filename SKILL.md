---
name: clone
description: Clone and drive pages in the browser the user is already signed into (Brave, Chrome, Edge, Arc) through a local extension bridge, with no account sign-in and no separate browser window. Use when asked to clone, copy, replicate, port or rebuild a web page, component, flow or whole app (UI, API, behaviour, accessibility) into the current codebase; to capture a reference app's network traffic or API shapes; to check how closely a rebuild matches the original; or to drive that browser by itself: open any number of tabs of its own (in the background, in the signed-in session), click, type, upload, read and screenshot in them, follow tabs that a click opens, and close them again, especially when Claude in Chrome is not connected or Playwright cannot log in.
---

# Browser Pilot

`pilot` reaches the tab the user is looking at, in their real profile, through a small extension that talks to a
daemon on 127.0.0.1. Its main job is cloning: one command turns a page into a **clone kit** (exact static mirror,
measured design, API recordings, original sources) so that nothing has to be estimated from screenshots.

Run it as `pilot …`. When `pilot` is not on PATH (always the case when Browser Pilot is installed as a Claude
Code plugin), run `"${CLAUDE_SKILL_DIR}/scripts/pilot" …` instead, quoted as shown.
`pilot help` lists everything, `pilot help COMMAND` (or `pilot COMMAND --help`) explains one command without
running it; details are in `references/commands.md`.

## Start from what is already known

```bash
pilot context          # what pilot has captured, checked, noted and acted on in this project
```

Run this first in every session. It needs no browser and is a few hundred tokens: it replaces looking through
`.pilot/` and re-reading capture documents to find out where things stand. Then spend tokens only on what is new:

- **Do not capture again what is listed and recent.** Read the kit it names. `pilot clone --reuse` hands back the kit
  of the page in the tab instead of capturing it again. Capture afresh when the page has changed, or when the kit
  lacks what you need (API recordings: `--reload`).
- **Act on known controls directly.** `pilot context page` lists the controls pilot has acted on in the current page,
  each with a locator (`#pay`, `input[name="q"]`, `text=Archive all`). Use the locator. Take a snapshot only when a
  control is not listed or its locator no longer matches.
- **After an action, look at what changed, not at everything.** `pilot snap --diff` prints only the lines that are
  new, changed or gone since the last snapshot of that tab.
- **Leave a note for the next session** when something cost effort to find out and is in no file: a gotcha, a
  decision the user made, what is left to do. `pilot context note "…" [--about /path]`. Not for what a kit records.
- The saved context is as private as a capture and stays in `.pilot/`. `pilot context --delete` removes it when the
  user asks; captures are separate files and stay.

## Before anything: is a browser connected?

```bash
pilot status
```

If it says no browser is connected, run `pilot setup`, relay its three steps to the user (it is a one-time,
30-second "Load unpacked" of the extension folder, once per browser profile), and continue once `pilot status`
shows the browser. Do not fall back to another browser tool unless the user says so.

The target is the active tab of the browser the user used last. Use `pilot tabs` and `--tab "part of title or url"`
to pick another. Internal pages (`brave://`, `chrome://`) cannot be driven.

## Cloning

### The stack rule

**Write the clone in the stack and conventions of the codebase you are working in.** The source site's own
framework is irrelevant: take *what it looks like and does* from the kit, and *how to write it* from the codebase.
`pilot clone` detects the project around the current directory and writes a `PORT.md` plan for it.

Rebuild in the source site's own stack **only** when the user explicitly asks for that; then capture with
`pilot clone --source-stack`. With no codebase and no instruction, do not ask: the kit's `mirror/` already is the
exact static copy, and `BRIEF.md` says what to use for an editable rebuild.

### 1. Capture

```bash
pilot clone --reload          # the page in the active tab
```

- `--reload` records every request (API bodies, plus an archive that replays the original app offline). Use it by
  default. Leave it off when the user has set up a state that a reload would lose (open dialog, filled form, a
  wizard step): the page is then captured exactly as it stands, without API recordings.
- One component only: `pilot pick` (the user clicks it in the browser) then `pilot clone --ref e12`, or
  `pilot clone --selector ".pricing-card"`.
- Other widths: `--viewports 390,768`.
- A flow rather than a page: `pilot record start`, drive it (`pilot click …`, or let the user click), `pilot clone`
  at each screen worth a kit, `pilot record stop`. Behaviour (menus, tabs, dialogs, panels under fields, carousels, form messages): `pilot explore KIT`.
  Several pages: `pilot crawl --max 8`.

The command prints the kit folder, the mirror's measured fidelity, and where to read next. Inside a project, kits go
to `.pilot/clones/`, a folder that ignores itself in git: they hold data from a signed-in session.

### Whole site, or a mechanical head start

- **Every route of a site at once**: use the `scaffold` skill (`pilot site` → `pilot scaffold` →
  `pilot site verify`). It captures all routes and generates the code for all of them.
- **One page, generated instead of hand-written**: every kit carries `scaffold/ir.json` (each element with the
  exact declarations that reproduce it). `pilot scaffold KIT` turns it into a route file and components in this
  codebase's stack; the clone output's `scaffold` line says how close that code can get. Where plain HTML and CSS
  is wanted, `pilot scaffold KIT --static` writes it with class names that say what each element is and repeated
  colours as variables: edit that, do not retype the page from the kit's data. Capture with
  `--responsive` to include breakpoint variants. Then continue at step 4, and treat the generated code as a
  starting point to bring in line with the codebase's rules, not as finished work.

### Screens you cannot reach for real

The step after a payment or a submit that must not happen, UI behind a plan or a role, a page's loading, empty
and error states: use the `flow-sim` skill (`pilot sim on`). It answers the app's requests inside the browser so
nothing that changes data is sent, tells you where each answer's shape came from and which fields the page read,
and the screens it reaches are captured with the same `pilot clone` / `pilot site add --current`. Never guess such
a screen from the code or from similar apps when it can be shown. `pilot sim off` also writes the steps taken as one
HTML file to click through (`~/Downloads/pilot/`), which is what to hand the user when they asked to *see* the flow.

### Forms and multi-step flows: one part at a time

A form's behaviour is not in its picture, and it is where a rebuild gets invented: a rule that "must be" there,
a field that "usually" follows, a message in your own words. **Do not write a form's logic from the kit's markup,
from the site's scripts or from what such forms normally do. Take it from the original, part by part, and build
it part by part.** A part is one step of a wizard, one dialog, one screen of a checkout.

```bash
pilot sim on                                   # nothing the capture presses reaches a server
pilot flow start "Checkout"
pilot flow part "Address" --next "Continue"    # fields in their nested groups, what each choice shows or changes,
                                               # the messages for an empty and a wrong value. Read the output.
pilot flow try "label=Postcode" "12"           # a rule only the page's script knows: try a wrong value, never guess
pilot fill "label=Street" "…"  …               # fill the part in as usual: recorded as its way through
pilot click 'role=button[name="Continue"]'
pilot flow part "Payment" --next "Pay"         # … one `flow part` per step, the same way
pilot flow end --submit "Pay"                  # the request is recorded, held by the simulation, not sent
pilot sim off
```

Then build in the same order, and do not start a part before the one before it passes:

1. Read `FLOWSPEC.md` once, then **only** `parts/01-….md`. Build exactly what it lists: those fields, in those
   groups, those choices and what they reveal, those messages word for word at those fields.
2. `pilot flow check SPEC http://localhost:3000/the/form --part 1`. Fix every line it prints. Only then open
   `parts/02-….md`.
3. After the last part, run the check without `--part`: it also compares the request your form sends with the
   original's, value for value. Names, nesting and types of the body are the contract with the backend.

Rules that keep the flow true:

- A part file's "Not known" section is a list of things you must not fill in from imagination. To learn one, go
  back to the original and `pilot flow try` it, or ask the user.
- A message, a label or a choice is copied, never rephrased. The check compares text.
- Use test values when capturing: what is typed is written into the spec (a password is not).
- A field that appears only after a choice is listed under "What changes what". Capture its own rules by making
  that choice first and then `pilot flow try` on it.
- What the server decides (a taken username, stock, a price) is not on the page. The spec says which answer was
  the simulation's; do not present it as the server's.

### 2. Read, in this order

1. `PORT.md` when it exists (it maps the page onto the codebase: route file, shared components to reuse, theme
   tokens, which recorded API routes already exist and which are missing). Otherwise `BRIEF.md`.
2. The codebase's own rule files that `PORT.md` names (AGENTS.md, CLAUDE.md, …). **They win over the kit.**
3. `screens/full.png`, then per section `sections/NN-name/`: `screenshot.png`, `fragment.html` (exact markup and
   text), `tailwind.txt` or `styles.css`, `outline.txt` (every box and style, measured).

**Ask the kit, do not read it through.** For the styles of particular elements use `pilot query`, which answers
in a few hundred characters; do not open `scaffold/ir.json`, `design/layout.json` or a whole `outline.txt` to find
them (each is tens of thousands of tokens on a real page).

```bash
pilot query KIT --summary                    # the page in a screenful: sections, type scale, colours, breakpoints
pilot query KIT "Sign in" h1                 # exact declarations, inherited text style, position, hover variants
pilot query KIT "a[href*=pricing]" nav --tree   # an attribute selector; an element with what is inside it
```

Never estimate a size, colour or font by eye, and never guess an API shape: both are in the kit
(`pilot query`, `design/tokens.md`, `api/API.md`, `api/calls/`). `references/cloning.md` describes every file.

### 3. Build

- Section by section, using the codebase's existing components, tokens, icon system and data layer. Reuse or
  extend before creating. Do not paste the mirror's markup or CSS wholesale; port it.
- Data comes from the API. Implement missing endpoints from the recorded request/response pairs; repeated items
  (`structure/patterns.json`) are rendered from data, not hard-coded.
- Match semantics as well as pixels: `structure/a11y.txt` is the original's accessibility tree,
  `structure/interactions.json` and `design/states.css` hold hover/focus/expanded behaviour.
- If `code/sources/` exists, the site published source maps: its real source is there. Read it for logic and
  component boundaries (and still write in the codebase's stack).

### 4. Check

```bash
pilot verify KIT http://localhost:3000/the/page     # pixels + per-element deltas + accessibility tree + behaviour
pilot contract KIT                                  # every recorded GET vs your backend: JSON shape differences
```

`verify` says what is wrong in numbers (`font-size 40px → 44px`, `section.cards: padding 70 32 → 40 32`, which
element first shifts everything below it, which buttons are really divs). Fix in the order listed and re-run.
When only part of a long page was rebuilt, compare that part: `pilot verify KIT URL --clip 0,1320` (a band of the
page in page pixels; the report's `note` line gives the numbers), or `--section N`, or `--selector CSS`. Text is
matched by its words and where they are drawn, so the rebuild does not have to repeat the original's wrappers.
Follow the codebase's own rules about when such checks run: if it reserves browser passes for the end of a
feature, run them there, not after every edit.

**A page that matches at rest is not done.** `verify` also opens every menu, dropdown, tab and dialog the capture
recorded (`pilot explore KIT`, or `--states` on a site capture), the same way as on the original (click or hover),
and checks that the same content appears: `states 1/4 … open`, then a `NOT WORKING` list. `pilot scaffold` mounts
and wires the states it can place (see `SCAFFOLD.md`); wire the rest before calling the page finished. If a control you can see on the original is missing from `KIT/states/STATES.md`, run
`pilot explore KIT` again with the page open, or drive it yourself (next section) and build what you observe.

**Finishing a page, or asked to QA one:** use the `QA` skill. It adds what `verify` does not measure
(`pilot qa URL`: console errors, failed requests, broken links, sideways scrolling, cut or overlapping text,
`undefined`/`NaN` on screen, unnamed controls, contrast, at every width), walks every flow of the page, fixes what
it finds, proves each fix with the check that found it, and ends with a summary of the fixes.

### Captured data is private

Kits come from a real signed-in session. Keep the shapes, invent the values: never copy captured names, ids,
addresses or tokens into code, seeds, fixtures, tests or docs. `pilot scrub KIT --find` lists the personal strings
and prepares a replacement map. Do not commit a kit, and do not mention kit file names in shipped code.

## Driving the browser

### Tabs of your own

You are not limited to the tab the user is looking at. Open what the work needs, drive it, close it:

```bash
pilot open https://app.example.com/orders --bg --name orders   # a tab of your own, in the background; prints its handle (t3)
pilot open URL1 URL2 URL3 --bg                                 # several at once, one handle each
pilot snap --tab orders                                        # every command takes --tab HANDLE or NAME
pilot tabs --mine                                              # what you have open
pilot close orders                                             # or, when the work is done: pilot close --all
```

- **Work in tabs of your own.** Use the user's tab only when the task is about the page they are looking at (clone
  it, read it, act in it because they asked). For anything you look up, compare or try out, `pilot open --bg`: the
  tab has the same signed-in session, and the user's focus and their page stay where they are.
- **Say which tab.** With more than one tab open, pass `--tab` on every command, or `export PILOT_TAB=t3` in a shell
  that works on one tab (give each subagent its own). The unnamed target is a single shared pin: do not rely on it
  across parallel work.
- **A ref belongs to the tab it was snapshotted in.** Used without `--tab` after a snapshot of another tab, it is
  refused with both tabs named. Pass `--tab` whenever more than one tab is in play.
- **A closed shadow root** (a dialog that has no refs) is listed after the snapshot with its texts and its controls'
  places on screen (`button "Next" at 812,560`): act there with `pilot click --at 812,560`.
- **A layer over the page** (an open dialog's backdrop, a drawer, a cookie wall) is named on the snapshot's
  `covered by …` line, and a click behind it is refused with `is behind eN div, a layer over N% of the page`. Close
  it first (its close or cancel button, or `pilot press Escape`); do not retry the click or force it.
- **A click that opens a new tab says so** (`opened a new tab t4: …`). The new tab is yours; carry on there with
  `--tab t4`. The command you ran stays with the old tab. If pilot was working behind the user's tab, their tab is
  put back in front (`the tab that was in front was put back`); do not bring the new one forward unless they ask.
- **One tab per page.** `pilot open URL` reuses one of your tabs that already shows that address (`already open, so
  used again`); `--new` opens a second one. After a browser restart, the tabs left in the Pilot group are yours
  again as `t5 (restored)` (names are lost: `pilot open URL --name NAME` names the one showing that page).
- **Close what you opened** when the task is done. `pilot close --all` closes your tabs and never the user's.
  `pilot close` refuses a tab you did not open; `--force` is only for when the user asked for that tab to be closed.
  To close one tab, name it (`pilot close t4`), not `--all`. Once the tab you were working in is closed, commands
  without `--tab` are refused (`The tab pilot was working in (t2) is closed …`) rather than sent to the tab in front:
  name the next one with `--tab`, `pilot use` or `pilot open`; `pilot use active` only when the user wants their tab driven.
- **Dialogs.** An alert is closed for you and its text reported. A question (`confirm`, `prompt`) is answered Cancel
  and reported. Whether to say yes is a decision like any other submit; when yes is in order, `pilot dialog accept`
  (or `pilot dialog accept "text"`), then repeat the action.
- **Files.** `pilot upload [REF] FILE…` puts files into a file input; REF may be the button that opens the chooser.
  Never try to click through the system file picker.
- **When the user has to act themselves** (a CAPTCHA, a second factor, a password): `pilot focus TAB` brings the tab
  to the front. Say what you need, and wait.

### Acting in a page

```bash
pilot snap                      # what is on the page, with refs: e12 button "Sign in"
pilot click e12                 # or: pilot click "text=Sign in"  /  pilot click "#submit"
pilot hover "text=For Providers"            # menus that open under the pointer
pilot type e7 "hello" --enter   # fill REF TEXT replaces what the field holds; type REF "" --clear empties it
pilot click 'role=button[name="Save"]'      # locators: text=  role=  label=  placeholder=  testid=  alt=  title=
pilot check "label=Remember me"             # check / uncheck: checkboxes, radios, ARIA switches
pilot select "label=Country" Netherlands    # a <select>, by label or value
pilot fill "label=Start date" 2027-03-15    # date, time, colour and slider fields take their value directly
pilot upload "label=Resume" cv.pdf          # a file input, or the button that opens the file chooser
pilot drag e5 e9                            # also: pilot drag e5 --by 140,0  (sliders, sortable lists, HTML5 drag and drop)
pilot expect "text=Welcome back"            # assert: on screen within 5 s, or the command fails (--gone, --text STR)
pilot shot --full -o page.png   # also: text, html, eval, console, net, cookies, wait, scroll, press, select
```

A form inside an `<iframe>` of the page's own origin, and a field inside a shadow root, are listed by `pilot snap`
and found by the same refs and locators as the rest of the page. A frame of another site (a payment form, a partner widget, an
embedded dashboard) cannot be read from the page, but `pilot snap` reads it through DevTools: after its `iframe` line
(`on screen at 100,200 300×160`) come `frame of another site …` and its text and controls with their place on the
page (`button "Connect" at 180,240`). `pilot find TEXT` searches it too. Act inside it by position, with those
numbers or the pixels of a `pilot shot`:
`pilot click --at X,Y` / `pilot type --at X,Y TEXT` / `pilot hover --at X,Y` / `pilot scroll down --at X,Y` (X,Y are
pixels of that screenshot, from its top-left corner; add the frame's position to a point you know inside the frame).
The output says the point is inside another site's frame, and what changes in there is only visible in a new
`pilot shot`. `scroll --at` also scrolls a list or panel of the page that `pilot scroll` (the page) does not. A custom dropdown (a `combobox` with a `listbox`) is operated like a person would: `pilot type`
into it, then `pilot click 'role=option[name="…"]'`, or `pilot press ArrowDown` and `pilot press Enter`.

Every action waits until its target is there, **enabled, at rest and not covered by something else** (`--timeout MS`,
default 5000). A covered or disabled target fails with what is in the way instead of clicking whatever sits on top;
`--force` acts anyway. When a locator matches several elements the first is used and the others are listed: pick one
with a ref or `"text=Save >> nth=1"`. A pointer drawn in the page shows the person watching where each action lands
(`pilot pointer off` to hide it; it is never in a capture or screenshot).

A JavaScript dialog an action sets off never blocks: an `alert` is closed, a `confirm` or `prompt` is answered Cancel
unless `pilot dialog accept [TEXT]` was given first, and each is reported in the action's output. A move to **another site** is reported as a
`WARNING` line: read it, because every later command acts there.

Actions answer with what they changed: `appeared: div 240×180 at 1078,50 · "Practo Profile …"`, `new text`,
`gone`, or `nothing visible changed` (with `the page's own click handler stopped this link (it leads to URL …)` when the
page cancelled a real link: a step menu that only works when opened, a "save first" guard). That makes one command enough to learn what a control does. A state opened this way is saved with
`pilot state save KIT NAME`: it records the action as the state's trigger, so the scaffold mounts and wires it (for
a state several actions deep: `pilot state mark`, the actions, `pilot state save`). Do the same
action on the original and on the rebuild (`--tab localhost`) and compare the two answers. Prefer this over a
separate browser tool: only this one is the user's signed-in browser.

Refs come from the latest `snap`; after the page changes, snap again. Input is real, trusted input in the user's
own session, so treat it like using their keyboard:

- Anything that submits, buys, sends, deletes or changes settings needs the user's go-ahead first. The exception
  is a tab under `pilot sim on` (the `flow-sim` skill): there such requests are answered in the browser and never
  sent, which is how to see what comes after them. Check `pilot sim status` before relying on it.
- When exploring an app you do not intend to change, switch on `pilot guard on` for that tab: reads pass, anything
  that would write gets a harmless local answer and is logged (`pilot guard status`). `explore` and `crawl` do
  this themselves.
- The browser shows a "Browser Pilot started debugging this browser" bar while a tab is attached. That is
  expected; `pilot detach` releases every tab, `pilot stop` also stops the daemon.

## When something is off

- "No browser is connected": extension not loaded in that profile, or its toggle is off. `pilot setup`.
- "… was not opened by pilot": the tab is one of the user's own. Leave it open unless they asked for it to be closed.
- "A confirm dialog is open in this tab": it came up while nobody was driving, so it was left for the user. Answer it
  with `pilot dialog accept` or `pilot dialog dismiss`; every other command on that tab waits for that.
- `pilot open` notes an "older build" of the extension: tabs still open and close, but tabs that a click opens are
  not handed over, and the list of your tabs is lost when the daemon restarts. Ask the user to reload the extension.
- The tab does not have to be on screen. Background tabs, minimised or covered windows and tabs the browser unloaded
  to save memory are all handled: pilot makes the page run as if visible while it works, without showing it. Only if
  the output notes that the browser "refused to treat this tab as visible" ask the user to click the tab once.
- Mirror fidelity below ~97%: read the kit's "Caveats" in `BRIEF.md`; animated, canvas and embedded content
  legitimately differs between two renders. `screens/mirror-diff.png` shows where.
- A reference-clone RL environment repo (FastAPI + Next.js, "mirror the reference network traffic 1:1"):
  read `references/rl-environment.md` before starting.
