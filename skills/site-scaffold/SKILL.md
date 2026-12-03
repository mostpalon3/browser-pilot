---
name: scaffold
description: Scaffold a whole website into the current codebase in one pass, as close to one-to-one as a machine can make it. Captures every route of the site open in the user's own browser (signed-in session, background tab, read-only), then generates real code for all of them in the codebase's own stack with every nested element and its exact styles, responsive variants, hover/focus states, links between routes, assets and fonts, and a coverage ledger for what is left (data, behaviour). Use when asked to clone, copy, replicate or scaffold an entire site or app, "all the pages", "every route", or to start a new clone project from a reference site. For a single page or component, use the clone skill instead.
---

# Site scaffold

Three commands do the mechanical part. Your job starts after them.

```bash
pilot site --states            # 1. capture every route of the site in the active tab
pilot scaffold SITE            # 2. write all of them into this codebase, in its stack
pilot site verify SITE         # 3. render every route of the rebuild and compare it with its capture
```

`pilot` is the Browser Pilot CLI (`"${CLAUDE_SKILL_DIR}/pilot"` if it is not on PATH: run that path exactly as written, quoted). If
`pilot status` shows no browser, follow the clone skill's setup first. `pilot help COMMAND` (or
`pilot COMMAND --help`) prints one command's options and runs nothing: use it instead of reading the source.

What the generated code is: the page as the browser rendered it, element for element, with the styles the
browser computed (not estimated from screenshots), written as components in this codebase's framework and
styling system. What it is not: wired to data, interactive beyond links, or tidy. Do not rewrite it by hand
to "improve" it before it verifies; change it in the directions the ledger and the house rules ask for.

## 1. Capture

Run `pilot context` first. If the site is already captured, do not capture it again: the briefing says whether it
is scaffolded and which routes still fail, so continue from there (step 4 or 5).

Otherwise open the site's start page in the browser (signed in if the app needs it), then run from the codebase root:

```bash
pilot site --states
```

**Run it as a background command.** It takes minutes, about 30 seconds a route with `--states`, so 30 routes
is around 15 minutes: longer than a foreground tool call allows. If the command is killed or its caller goes
away, the crawl stops at the next page and keeps what it has.

- It walks the site in a background tab behind a write guard: links are followed, nothing is submitted, and
  any request that would change data is answered locally. The user's own tab is not touched.
- Pages that differ only in their data become one route template. Ids are recognised from the path
  (`/users/123` → `/users/:id`); named pages are compared by layout: once two pages in a folder are built the
  same way (`/blog/a`, `/blog/b`) the folder is one template (`/blog/:slug`) and its other pages are skipped.
  The summary shows `+N more pages of this kind`; if one of those is really a different page, add it by hand.
- `--states` also opens menus, tabs and dialogs on each page and captures what appears (slower; skip it for
  a first look).
- Limits: `--max 30` routes by default. The summary lists routes it found but did not capture; raise `--max`,
  or add specific pages later with `pilot site add SITE URL …`. `--include`/`--exclude REGEX` filter by path.
- Each route's line shows two numbers. **mirror** is the static copy against the live page. **scaffold** is
  the page rebuilt from per-element styles alone against the live page: it is the ceiling for what the
  generated code can match. Below ~95%, open that kit's `scaffold/preview-diff.png` before going on.

Read `SITE/SITE.md`: the route table, how routes link, API endpoints by route, what was skipped.

**Read the capitalised lines of the summary before going on.** They are the things that make a clone wrong:

| Line | Meaning | What to do |
|---|---|---|
| `WARNING` | The connection failed and did not come back, so the crawl stopped early. Nothing captured is lost. | `pilot site add SITE --retry` when the connection is back. |
| `STOPPED` | The command was cancelled part-way. | `pilot site add SITE --retry` |
| `MISSING` | Kinds of page that are linked but not in the capture, with the number of links and the reason. | `--retry` for failures; for `redirect off-site`, sign in in the browser and `pilot site add SITE URL`, or use `flow-sim`. |
| `LOW` | A route whose scaffold score is under 98% although its mirror is right. | Open that kit's `scaffold/preview-diff.png`; expect to rebuild that part by hand. |
| `PERSONAL` | The signed-in account's own name, phone, email or ids were recorded. | Section 2, before scaffolding. |

Do not edit `site.json` by hand to make the crawl retry something: `--retry` does it. If two routes in the
table are really one kind of page (`/city-a/doctors` and `/city-b/doctors`), scaffold only one of them with
`--only`, and name the parameter when you tidy the generated route.

**Routes the crawl cannot reach.** A read-only walk never sees what comes after a payment or a submit, screens
behind a plan or a role, or a route's loading, empty and error states. Get them with the `flow-sim` skill before
scaffolding, so they are generated with everything else:

```bash
pilot sim variants SITE                               # loading / empty / error state of every route
pilot sim on  →  walk the blocked step  →  pilot site add SITE --current --as /route  →  pilot sim off
```

## 2. Remove personal data before it becomes code

The capture comes from a real session, and the scaffold copies its text into source files.

```bash
pilot scrub SITE --find                   # the whole site capture at once; writes SITE/scrub-map.json
pilot scrub SITE --map SITE/scrub-map.json
```

- `--find` lists the signed-in account's own details first, marked `account`. It reads them from the recorded
  "who am I" answers (`GET …/logged-in-user`, `/me`, `/profile`), so they are exact, not guessed. Then come
  emails, phones, tokens and ids found by pattern. Long numbers that are constants or timestamps are left out
  (`--all` lists them).
- Fill the map with invented replacements, then run `--map`. It ends with a `check` line: either none of the
  mapped values remains, or the files where one still does. Delete `scrub-map.json` afterwards: it holds the
  originals.
- **Other real people are not found for you.** A directory or marketplace shows doctors, sellers, reviewers:
  their names and photos end up in the generated data arrays. Add them to the map, or replace that content
  after scaffolding. Screenshots are images and are not changed.
- The signed-in header (name, phone, account menu) is scaffolded as fixed markup. After scaffolding, render it
  from session data and default to the signed-out header.

Skip this only when the site shows no personal or account data.

## Behaviour is part of the clone

A page can match pixel for pixel while every dropdown in its header is dead. Three things prevent that:

1. **Capture with `--states`** (or `pilot explore SITE/routes/<slug>` with the page open). Behind a write guard it
   records, per route, in `states/`:
   - **hidden states** (`STATES.md`): what opens on click, on hover, or when a search or location box is focused,
     with the control's name and the markup and styles of what appeared. Controls built without ARIA are tried too.
   - **carousels** (`carousels.json`): found by their shape, not their class names. Slides, step, how many are in
     view, which control is next and which previous (each is clicked once to see), dots, looping, autoplay interval,
     and how an arrow looks at its end.
   - **forms** (`forms.json`): every field's rules (required, pattern, min, max, length), and the message the page
     shows when a field is left empty or given a value of the wrong kind. Nothing is submitted.
   If something you can see on the site is missing, open it yourself and save it: `pilot click …` then
   `pilot state save KIT NAME` (several actions deep: `pilot state mark` first). It is recorded with its trigger.
2. **The scaffold replays them.** One small generated component (`Shown` / `Wire`; static output: `states.js`)
   reads plain attributes the scaffold puts on the markup:
   - `data-state-trigger` + `<Shown name>`: opens on click, hover or focus as on the original, closes on Escape or
     a click elsewhere, answers Enter and Space, keeps `aria-expanded` right. Tabs swap panels **and** their
     selected look.
   - `data-invalid-empty` / `data-invalid-format` on a field: the original's message appears under the same
     condition, when the field is left and on submit (an invalid form is not submitted).
   - `data-carousel` on the row of slides and `data-carousel-next|prev|dot` on its controls: arrows, dots (with the
     active dot's look), looping over the copies, autoplay that pauses under the pointer, arrows switched off at the ends.
   The summary's `STATES`, `FORMS` and `CAROUSEL` lines count what was wired; `SCAFFOLD.md` lists each one and each
   that is **not mounted**, with the reason. Wire those yourself. When the codebase has its own menu, dialog, tabs,
   form or carousel component, replace the generated wiring with it; until then the clone already behaves.
3. **`pilot site verify` measures it.** It acts on every recorded control of the rebuild, leaves each field empty
   and types the wrong value, clicks each carousel's arrows and watches the autoplaying ones.
   `states 5/8 behaviours` and a `NOT WORKING` list mean three things are dead; the route is not done, whatever
   its pixel score. Slow timers are held while the look is compared, so an autoplaying carousel does not spoil it.

What is **not** replayed and stays yours: what a form does with valid data, search suggestions that need the
server (their request shapes are in `api/`), rules a field does not state in its markup (the message is wired, the
exact rule is a fallback: check `forms.json`), and states several actions deep (written as components, not mounted).

When you are unsure what a control does, do not guess from markup: drive it. `pilot click "text=For Providers"`
and `pilot hover …` report what appeared, on the original and on the rebuild alike (`--tab localhost`). Use
`pilot` for this rather than another browser tool: it runs in the user's signed-in browser, so the original
behaves as it does for them.

## 3. Scaffold

```bash
pilot scaffold SITE            # --dry-run to see the file list first
```

The target is the codebase around the current directory (`--into DIR` for another one):

| Codebase | What is written |
|---|---|
| Next.js (App or Pages Router), React | One route file per route, one component per page section in the codebase's component layout, shared sections written once. Tailwind classes when the codebase uses Tailwind, otherwise generated CSS classes. TypeScript when the codebase is. |
| Anything else, or no codebase | Exact static HTML + one CSS file per site under `SITE/scaffold/site/`, to port from or edit by hand: class names say what an element is (`nav__link`, `footer__item`), a colour used by several rules is a variable in `:root`. `--hashed-classes` gives short hashed names instead. |

What the scaffold does about the codebase it lands in, so that the first run already looks right:

- **Tailwind that is installed but not switched on** (no stylesheet imports it): the generated stylesheet imports
  it, and for Next.js with Tailwind 4 a missing `postcss.config.mjs` is written. When Tailwind cannot run at all,
  the pages get plain CSS classes instead. Each case is a `note` in the summary: restart the dev server.
- **The app's own global CSS** (`button { … }`, `main { … }` in `globals.css`): reported on the `css` line and taken
  back inside generated pages with `revert-layer`, so the app's own pages keep their styles. With Tailwind 3 this
  is not possible: the line is then `CSS` and the rules are yours to scope or remove.
- **Wrappers in the root layout** (a padded `<main>`, a centred container): they give up their box around a
  generated page (`body :has(.site-root) { display: contents }` in the generated stylesheet).
- **Parameterised routes** (`/doctor/:id`): the page answers the addresses seen on the original (the `KNOWN` list
  in the page file, counted on the `ROUTES` line) and returns 404 for any other, so `/about` never shows a
  captured city page. Remove the check when the page renders from data; `--open-routes` leaves it out.
- **Fonts**: a family is kept only on the routes whose own stylesheets load it; elsewhere the name is dropped from
  the stack so the page shows the fallback the original showed.

- Files that already exist and were not written by an earlier scaffold are **not** overwritten; they are
  listed as conflicts. Replace a starter placeholder with `--force`; merge by hand into anything real.
- Re-running is safe: it only rewrites its own unmodified files.
- Read `SITE/SCAFFOLD.md` next: files per route, shared components, conflicts, links to pages that were not
  captured, and the notes (for example a root layout that already renders `<main>`).

## 4. Verify, then close the gaps

Start the app's dev server, then:

```bash
pilot site verify SITE                    # all routes → SITE/COVERAGE.md
pilot verify SITE/routes/<slug> URL       # one route, full report
```

Work route by route, worst first. For each failing route the report names what is off, in numbers
(`font-size 40px → 44px`, which element first shifts everything below it, which role is missing). Typical
causes right after a scaffold:

- global CSS of the codebase that the scaffold could not take back (class selectors that happen to match, `!important`
  rules, Tailwind 3): the summary's `CSS` line names the file;
- a font that did not load (see the `@font-face` rules in the generated site CSS and the public font files);
- a conflict that was not written.

With many routes, give each route to its own subagent with the kit path, the route file and the dev URL.
They do not share files except shared components: tell them to leave `components/<shared group>/` alone
and report needed changes instead.

## 5. Make it a real app

`COVERAGE.md` has one row per route. Pixels, elements and accessibility are measured; the remaining columns
are the work the generator cannot do:

1. **Data.** Each component has its captured values in a `const …Items = […]` array above it. Move them
   behind the API: shapes are in the kit's `api/API.md` and `api/calls/`, missing backend routes in its
   `PORT.md`. `pilot contract KIT` checks responses against the recordings.
2. **Behaviour.** Links and the wired hidden states already work. Still yours: forms, search, carousels, the
   highlight of the selected tab, anything that asks the server, and the states listed as not mounted.
   `structure/interactions.json` lists every control with its handler source where the site exposes it;
   `states/` holds each hidden state with its trigger.
3. **House style.** Follow the codebase's rule files over the generated shape: merge near-identical
   components into shared ones, move inline `<svg>` into the icon system, use theme tokens where a colour
   matches one, rename generated component and field names, split or join files to fit size rules.
4. Re-run `pilot site verify SITE` after each round. Stop when every route passes and the ledger's other
   columns are done or explicitly out of scope.
5. Then QA the routes that matter with the `QA` skill: it measures what `site verify` does not (console errors,
   failed requests, broken links, sideways scrolling at phone width, `undefined` on screen), walks each flow, and
   proves each fix.

## Rules

- **The codebase's stack and rules win.** The scaffold is always written in the stack of the codebase you are
  in, never the source site's. Where a rule file (AGENTS.md, CLAUDE.md) disagrees with the generated code,
  change the code.
- **Do not estimate.** Every size, colour and font is in the generated code or the kit. If something looks
  wrong, measure with `pilot verify`, do not adjust by eye.
- **Captured data is private.** Kits live in `.pilot/` (git-ignored). Nothing captured goes into seeds,
  fixtures, tests or docs; nothing user-visible may say the app is a copy if the codebase forbids it.
- **Real input needs consent.** Capture never clicks anything that submits or deletes. If the user asks you to
  drive the live site beyond that, the clone skill's rules apply.

## Limits to tell the user about

- Only what is reachable by links from the start page, the site's router table and `sitemap.xml` is found.
  Pages behind forms, search or infinite scroll need `pilot site add`; screens behind a write, a plan or a role
  need the `flow-sim` skill.
- One or two samples per data-driven route; other records come from the API work, not from more captures.
- Styles are exact at the captured width and at one sampled width per breakpoint interval; in between they
  follow the site's own percentages and flex/grid rules, but viewport-unit sizes are frozen at the sampled value.
- Not reproduced: canvas and WebGL content (frozen as images), cross-origin embeds (left as live iframes),
  closed shadow roots, scroll-driven and script-driven animation, custom scrollbars, modal backdrops.
- A wired state opens and closes like the original. What else its control changes is not replayed: the highlight
  of the selected tab, an arrow that turns, a count that updates. Kits captured before states recorded their
  position are written unmounted: run `pilot explore SITE/routes/<slug>` again with the page open, then scaffold.
- Hover/focus styles come from the site's stylesheet rules; selectors that depend on `:has()`, `:not()` or
  sibling chains are skipped and counted in `SCAFFOLD.md`.
