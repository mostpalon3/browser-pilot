# Browser Pilot

A Claude Code skill (plus a tiny browser extension) that lets Claude work in **the browser you are already signed
into**, and clone what it sees there with measured, checkable fidelity.

```bash
pilot clone --reload     # the tab you are looking at → a clone kit
```

## Why it exists

| | Claude in Chrome | Playwright / DevTools MCP | Console-paste script | **Browser Pilot** |
|---|---|---|---|---|
| Uses your real, signed-in profile | yes | no (new browser, login often impossible) | yes | **yes** |
| Needs the same Claude account in the browser | yes | no | no | **no** |
| Brave, Chrome, Edge, Arc, several profiles at once | Chrome | separate browser | one tab | **all of them** |
| Survives reloads and navigation | yes | yes | no | **yes** |
| Works on strict-CSP sites | yes | yes | no | **yes** |
| How a page gets cloned | the model looks at screenshots and retypes | same | n/a | **the browser's own data is extracted** |
| Waits until a click can land (visible, enabled, at rest, not covered) | no | yes | no | **yes** |
| Locators by role, label, placeholder, test id | by description | yes | no | **yes** |
| Uploads, drag and drop, JavaScript dialogs | upload | yes | no | **yes** |
| Shows a pointer where it acts | yes | no | no | **yes** |
| Says what each action changed on screen | screenshot | no | no | **yes** |
| Captures behaviour: menus, carousels, form messages | no | no | no | **yes, and replays them in the rebuild** |
| Knows if the clone is right | by eye | by eye | n/a | **pixel + per-element + accessibility + behaviour diff** |

The last two rows are the point. A browser already knows every computed style, every CSS rule, every response body
and, when a site publishes source maps, its original source. Browser Pilot takes that out in one pass and leaves the
model only the work that needs judgement.

## What one `pilot clone` produces

- **`mirror/`**: the page as rendered, as static files. On the sites it was tested against the mirror is
  98–100% pixel-identical to the live page (example.com, Hacker News, react.dev, vuejs.org, GitHub: 100%;
  tailwindcss.com 99.3%; stripe.com 98.0%). The kit measures and reports this for every capture.
- **`sections/`**: the page split into sections, each with its screenshot, markup, the CSS rules that apply to
  it, the same styles as Tailwind classes, and a measured outline.
- **`design/`**: colours, type scale, spacing, radii, shadows, breakpoints, CSS variables, icons, animations.
- **`structure/`**: the accessibility tree, repeated patterns extracted as data, every interactive element with
  its handlers and state styles, the framework's component tree, routes, state.
- **`api/`** and **`replay/`** (with `--reload`): every API call with request/response shapes, and an archive that
  runs the *original app* offline: `pilot serve KIT --replay`.
- **`code/`**: the shipped scripts and, where source maps are published, the **original source files**.
- **`PORT.md`**: how all of that maps onto the codebase you ran the command in.

Then:

```bash
pilot verify KIT http://localhost:3000/page    # what is still different, in numbers
pilot contract KIT                             # recorded API responses vs your backend's
```

```
DIFFERENT (rebuild value → value it should have)
  h1 "Build faster" [32,109 1376×50]: font-size 40px → 44px; weight 600 → 700
  section.cards [0,307 1440×336]: padding 70 32 40 32 → 40 32
ACCESSIBILITY: MISSING FROM THE REBUILD (often a <div>/<span> standing in for a real button, link or heading)
  button "Sign in"
```

## A whole site, as code, in one pass

```bash
pilot site --states        # every route of the site in the active tab: one kit per route, read-only, background tab
pilot scaffold SITE        # real code for all of them, in the stack of the codebase you are in
pilot site verify SITE     # render each route of the rebuild, compare with its capture, write COVERAGE.md
```

`scaffold` does not ask a model to retype anything. For every element the browser is asked what its computed
style is (with percentages, `auto`, `fr` and `calc()` intact), that is diffed against a clean element of the same
tag, and only what differs is written: as Tailwind classes in a Tailwind codebase, generated CSS classes otherwise,
plain HTML + CSS when there is no React codebase. Sections become components in the codebase's own component
layout, sections shared by several routes are written once, repeated cards/rows become one template mapped over a
data array, the site's breakpoints become `min-[…]:` variants, its `:hover`/`:focus` rules become `hover:`/`focus:`
variants, links point at the generated routes, images and fonts are copied.

Each capture reports how close that representation gets before any code exists (`scaffold 99.9% pixel-identical`),
so you know the ceiling per route.

The generated pages also behave. Menus, dropdowns, dialogs and tab panels found at capture are mounted where they
open and wired to their control, so they open on click or hover and close on Escape. Parameterised routes answer
the addresses seen on the original and 404 for the rest. And the scaffold deals with the codebase it lands in:
it switches Tailwind on where it was only installed, takes the app's own `button { … }` rules back inside
generated pages, and stops layout wrappers from squeezing them.

Claude Code's part, described in the `site-scaffold` skill, is what a generator cannot do: data behind the API,
behaviour that needs the server, and making the code read like the rest of the codebase.

## The screens you cannot reach

Some screens only exist after something you must not really do: pay, submit, delete, upgrade. Others need a plan
or a role the account does not have, or only show while a request is slow, empty or failing.

```bash
pilot sim on                                       # nothing that changes data leaves this tab any more
pilot click "#pay"                                 # the request is answered inside the browser; the app moves on
pilot site add SITE --current --as /checkout/done  # the screen it reached becomes a route like any other
pilot sim off                                      # storage restored, tab reloaded onto the live app
```

- **Answers come from evidence, and say so.** The server's own earlier answer to the same call, a recorded sibling
  resource with the request's fields copied in, exactly the fields a GraphQL mutation asks for, and only then a
  placeholder. Each answer is labelled with its source; a kit captured this way lists them in `sim/SIM.md`.
- **The page tells you what it expects.** Every simulated answer is traced: which fields the page read, which it
  looked for and did not find, what broke. `pilot sim values status` lists the values the site's own code compares
  a field with.
- **Gated UI**: `pilot sim flags` finds plan, role and feature fields in real answers;
  `pilot sim rule 'GET /api/me' --set plan=pro` changes the answer on its way to the page.
- **States nobody clones**: `pilot sim variants SITE` captures each route's loading, empty and error state;
  `pilot explore KIT --writes` clicks every submit, save and delete control and captures what follows.
- **Fail-closed.** Covers the page, frames from other sites inside it (payment providers), workers, beacons and
  WebSocket frames. If the simulation is cut off (daemon killed, debugging cancelled), the page refuses to send
  writes until it is reloaded. What it cannot do is produce what only the server has: a page the server renders
  after a form post, or data the server refuses to this account.

The `flow-sim` skill carries the working method. `test/sim.sh` proves the central claim against a server that
records every write it receives.

## It writes in your stack, not the source's

By default a clone is planned for **the codebase around the current directory**: its framework, styling system,
component layout, icon system, data layer, API prefix and rule files (`pilot target` shows what it found).
The source site's own stack is used only when you ask for it with `--source-stack`.

## Install

Needs Node 20+ and a Chromium browser.

```bash
./install.sh        # or: node bin/pilot setup
```

That pairs the machine, links three skills into `~/.claude/skills/` (`browser-pilot` for pages, components and
driving the browser; `site-scaffold` for whole sites; `flow-sim` for screens that cannot be reached for real) and
`pilot` into `~/.local/bin` (created if missing; setup says so when that folder is not on your PATH).
Then, once per browser profile:

1. open `brave://extensions` (or `chrome://extensions`)
2. switch on **Developer mode**
3. **Load unpacked** → choose the `extension/` folder of this repo

`pilot status` shows the browser a few seconds later. In Claude Code, ask for what you want ("clone this page into
the app", "record this flow", "what's different from the original?") or call `pilot` yourself.

## More than one page

```bash
pilot pick                      # click a component in the browser → pilot clone --ref e12
pilot record start … stop       # a flow: steps, screens, what appeared, API calls per step
pilot explore KIT               # menus, tabs, dialogs, focus panels, carousels, form messages, behind a write guard
pilot state save KIT NAME       # save what the last click / hover / typing opened, with that action as its trigger
pilot explore KIT --writes      # under `pilot sim on`: what every submit / save / delete control leads to
pilot crawl --max 8             # several pages, linked to each other offline
pilot clone --viewports 390,768 # responsive captures
pilot scrub KIT --find          # personal data that came along from the signed-in session
```

It is also a general browser driver: `snap`, `click`, `type`, `press`, `shot`, `eval`, `console`, `net`, `guard`.
See `references/commands.md`.

## How it works

```
 Claude Code ──► pilot (CLI) ──► daemon on 127.0.0.1 ◄── long-poll ── extension (in your browser profile)
                                   clone / verify / record logic          chrome.debugger → DevTools protocol
```

- The extension only connects *out* to `127.0.0.1`, and only relays commands for tabs the daemon asks for.
- Pairing is a key generated on your machine (`~/.browser-pilot/config.json`, mode 600). Both sides prove they hold
  it with an HMAC challenge; the key is never transmitted. Web pages cannot reach the daemon.
- The page does not have to be visible. For the duration of a command pilot asks the browser to treat the tab as the
  focused, visible page, so animations, lazy loading and input all work in a background tab or a minimised window.
- While a tab is attached the browser shows its "started debugging this browser" bar. Tabs are released as soon as
  a command finishes; the toolbar popup has an off switch and a "Release tabs" button.
- No dependencies: the CLI, daemon, PNG codec, diffing and the kit server are plain Node.

## Safety

- Clicks and keystrokes are real input in your real session. Claude is told to ask before anything that submits,
  buys, sends or deletes, and to use the **write guard** (`pilot guard on`) when only looking around: reads go
  through, writes get a local fake answer and are logged, so their request shapes can still be studied.
- `pilot sim on` goes further for one tab: writes are answered from recorded data so the app carries on, across
  frames, workers and sockets, and a page left in a simulated state refuses to send writes until it is reloaded.
  Links are still real navigations, and a request is only let through with an explicit `--send-to-server` rule.
- A kit contains what you could see when signed in. Inside a project, kits are written to `.pilot/`, which carries its
  own ignore-everything `.gitignore`. Request cookies, auth headers and password/token fields are redacted from `api/`;
  page content and API responses are not. Treat a kit as private.

## Limits

Closed shadow roots and cross-origin iframes cannot be read; embeds stay live. Canvases are frozen as images.
WebSocket traffic is not replayed. The tab does not need to be on screen: background tabs, minimised or covered
windows and memory-saver-unloaded tabs are captured and driven as if visible. Minified production builds give component trees without
useful names unless source maps are published.

## Repository

```
SKILL.md                what Claude reads (browser-pilot skill)
skills/site-scaffold/   the whole-site skill
skills/flow-sim/        the simulation skill (screens that cannot be reached for real)
references/             kit anatomy, command reference, notes for reference-clone RL environment repos
bin/pilot               CLI entry
extension/              MV3 extension (service worker + popup)
src/                    daemon, bridge, clone pipeline, verify, flows, target profiler, kit server
src/page/               code injected into pages (serializer, analysis, framework introspection)
test/                   fixture site; smoke.sh, scaffold.sh, sim.sh (with a server that records every write)
                        crawl.sh (help runs nothing, a dropped connection, --retry, a caller that goes away)
                        states.sh (div menus are found; a rebuild with dead menus does not pass)
                        rebuild.sh (generated pages look right and their menus, dialog and tabs open; what a
                        target codebase's own CSS does to them)
```
