---
name: site-scaffold
description: Scaffold a whole website into the current codebase in one pass, as close to one-to-one as a machine can make it. Captures every route of the site open in the user's own browser (signed-in session, background tab, read-only), then generates real code for all of them in the codebase's own stack with every nested element and its exact styles, responsive variants, hover/focus states, links between routes, assets and fonts, and a coverage ledger for what is left (data, behaviour). Use when asked to clone, copy, replicate or scaffold an entire site or app, "all the pages", "every route", or to start a new clone project from a reference site. For a single page or component, use browser-pilot instead.
---

# Site scaffold

Three commands do the mechanical part. Your job starts after them.

```bash
pilot site --states            # 1. capture every route of the site in the active tab
pilot scaffold SITE            # 2. write all of them into this codebase, in its stack
pilot site verify SITE         # 3. render every route of the rebuild and compare it with its capture
```

`pilot` is the Browser Pilot CLI (`~/.claude/skills/browser-pilot/bin/pilot` if it is not on PATH). If
`pilot status` shows no browser, follow the browser-pilot skill's setup first.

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
pilot scrub SITE/routes/<slug> --find     # per kit: lists emails, phones, ids; writes scrub-map.json
```

Fill each map with invented replacements, add the names a pattern cannot find (the account holder, contacts,
employers), run `pilot scrub KIT --map FILE`, and only then scaffold. Skip this only when the site shows no
personal or account data. Captured photos of real people are not replaced by this: swap them yourself.

## 3. Scaffold

```bash
pilot scaffold SITE            # --dry-run to see the file list first
```

The target is the codebase around the current directory (`--into DIR` for another one):

| Codebase | What is written |
|---|---|
| Next.js (App or Pages Router), React | One route file per route, one component per page section in the codebase's component layout, shared sections written once. Tailwind classes when the codebase uses Tailwind, otherwise generated CSS classes. TypeScript when the codebase is. |
| Anything else, or no codebase | Exact static HTML + one CSS file per site under `SITE/scaffold/site/`, to port from. |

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

- the codebase's own layout or global CSS wraps or restyles the page (remove the wrapper, not the page's markup);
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
2. **Behaviour.** `structure/interactions.json` lists every control with its handler source where the site
   exposes it; `states/` holds each hidden state with its trigger. Elements that are only hidden are already
   in the code with a `hidden` class: toggle them rather than rebuilding them.
3. **House style.** Follow the codebase's rule files over the generated shape: merge near-identical
   components into shared ones, move inline `<svg>` into the icon system, use theme tokens where a colour
   matches one, rename generated component and field names, split or join files to fit size rules.
4. Re-run `pilot site verify SITE` after each round. Stop when every route passes and the ledger's other
   columns are done or explicitly out of scope.

## Rules

- **The codebase's stack and rules win.** The scaffold is always written in the stack of the codebase you are
  in, never the source site's. Where a rule file (AGENTS.md, CLAUDE.md) disagrees with the generated code,
  change the code.
- **Do not estimate.** Every size, colour and font is in the generated code or the kit. If something looks
  wrong, measure with `pilot verify`, do not adjust by eye.
- **Captured data is private.** Kits live in `.pilot/` (git-ignored). Nothing captured goes into seeds,
  fixtures, tests or docs; nothing user-visible may say the app is a copy if the codebase forbids it.
- **Real input needs consent.** Capture never clicks anything that submits or deletes. If the user asks you to
  drive the live site beyond that, the browser-pilot skill's rules apply.

## Limits to tell the user about

- Only what is reachable by links from the start page, the site's router table and `sitemap.xml` is found.
  Pages behind forms, search or infinite scroll need `pilot site add`; screens behind a write, a plan or a role
  need the `flow-sim` skill.
- One or two samples per data-driven route; other records come from the API work, not from more captures.
- Styles are exact at the captured width and at one sampled width per breakpoint interval; in between they
  follow the site's own percentages and flex/grid rules, but viewport-unit sizes are frozen at the sampled value.
- Not reproduced: canvas and WebGL content (frozen as images), cross-origin embeds (left as live iframes),
  closed shadow roots, scroll-driven and script-driven animation, custom scrollbars, modal backdrops.
- Hover/focus styles come from the site's stylesheet rules; selectors that depend on `:has()`, `:not()` or
  sibling chains are skipped and counted in `SCAFFOLD.md`.
