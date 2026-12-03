# Clone kits: what is inside and how to use it

A kit is a folder written by `pilot clone`. Everything in it is measured from the live page in the user's own
browser session. Nothing is inferred by a model.

## Layout

| Path | Contents | Use it for |
|---|---|---|
| `PORT.md` | Plan for porting this page into the codebase it was captured from: route file, shared components that fit each section, theme-token matches, recorded API routes present/missing, house rules. Only when a codebase was detected. | **Start here.** |
| `BRIEF.md` | One-page summary: stack of the source, fonts, sections, repeated patterns, behaviour, API, caveats, mirror fidelity. | Orientation; the starting point when there is no `PORT.md`. |
| `kit.json` | Machine-readable manifest (URL, viewport, section boxes, fidelity, rebuild target). | Tools. |
| `mirror/` | The page exactly as rendered: live DOM (after JavaScript, with shadow roots, form state, canvases frozen), the site's own CSS with every `url()` localised, images and fonts fetched through the browser session. No scripts. | Visual ground truth. Open with `pilot serve KIT`. Do not ship it and do not paste from it. |
| `screens/full.png`, `viewport.png` | Live page, 1 image pixel = 1 CSS pixel. `mirror.png` is the mirror rendered the same way; `mirror-diff.png` appears when they differ. `wNNN.png` for extra viewports. | Looking at the page. |
| `sections/NN-name/` | `screenshot.png` (crop of `full.png`), `fragment.html` (that section's markup, pretty-printed, exact text), `styles.css` (only the rules that apply inside it, plus what it inherits), `tailwind.txt` (each element's look as utility classes with exact arbitrary values), `outline.txt` (boxes and style facts), `preview.html` (the section alone). | The unit of work when rebuilding. |
| `design/tokens.md` (+ `.json`) | Colours by usage, font stacks, the type scale actually used, spacing scale, radii, shadows, breakpoints, container widths, transitions, CSS custom properties. | Theme decisions. |
| `design/outline.txt` | Whole-page layout tree, one line per meaningful element: `tag.class [x,y w×h] "text" flex gap:24 p:14 32 bg:#fff font:Inter_16/24_500_#111 …`. | Exact measurements anywhere on the page. |
| `design/used.css`, `states.css` | Only the CSS that applies to this page; only the hover/focus/active/expanded rules. | Behavioural styling. |
| `design/layout.json` | Box and text style of every element; for a text also `tb`, the box of the words themselves. | `pilot verify` compares a rebuild against it. Text is placed by `tb`, so a rebuild may nest it differently. `pilot query` takes positions from it. |
| `design/icons/` | Each distinct inline SVG icon as a file (sprite `<use>` references resolved), with `icons.json` (label, size, colour, uses). | Feeding the codebase's icon system. |
| `design/animations.json` | Running CSS/Web animations with keyframes; elements that are revealed on scroll with their hidden and shown states. | Motion. |
| `structure/a11y.txt` (+ `.json`) | The browser's accessibility tree: `button "Sign in"`, `heading[2] "Features"`, states. | Semantics a rebuild must reproduce; `verify` checks it. |
| `structure/patterns.json` | Repeated structures (cards, rows, list items) with their fields extracted as arrays of data. | One component + data, never N hard-coded copies. |
| `structure/interactions.json` | Every interactive element: role, name, box, state styles, framework handlers (`onClick` source), native listeners. `global-listeners.json`: page-level keyboard and delegated handlers. | Behaviour and shortcuts. |
| `structure/components.txt` | The framework's component tree (React/Vue) when exposed. Names are useless on minified builds; the shape still helps. | Component boundaries in the source. |
| `structure/tech.json`, `routes.json`, `state/`, `storage.json`, `meta.json`, `links.json`, `assets.json` | Detected stack, routes the app declares, hydration/store state, storage key shapes (no values), document metadata, same-site links, asset manifest. | Architecture. |
| `api/API.md`, `api/calls/`, `api/index.json` | With `--reload` or `record`: endpoints grouped by path template with request/response shapes; one JSON file per call. Secrets redacted. Analytics beacons listed separately. | The backend contract. |
| `replay/` | With `--reload`: every response, indexed. `pilot serve KIT --replay` runs the original app offline against it. | A working reference to compare behaviour against. |
| `code/scripts/`, `scripts.json`, `intel.json` | The shipped bundles; routes, endpoints, GraphQL operations, storage keys and env names found inside them. | Finding logic. |
| `code/sources/`, `SOURCES.md`, `dependencies.json` | When the site publishes source maps: its original source tree and the npm packages it was built from. | The real implementation. |
| `states/` | Written by `pilot explore KIT`: one folder per hidden UI state (what appeared, its markup, styles, screenshot). | Menus, tabs, dialogs. |
| `scaffold/ir.json` | Read it through `pilot query KIT …`, not by opening it. Every element of the page (hidden ones too) with exactly the declarations that reproduce it on top of a plain reset: computed values with percentages, `auto`, `fr` and `calc()` kept, breakpoint variants, hover/focus rules, pseudo-elements, inline SVG. `preview/` is that data rendered as static HTML; `preview.png` / `preview-diff.png` compare it with the live page. | Input of `pilot scaffold`. The fidelity number is the ceiling for generated code. |
| `serve.mjs` | `node serve.mjs` serves the mirror and answers recorded API paths; `--replay` replays the app. No dependencies. | Running the kit anywhere. |

## Flow specs

Written by `pilot flow` into `.pilot/flowspecs/HOST-NAME-STAMP/` (or `--out DIR`). A flow spec holds what a form
does, observed on the original; a kit holds what a page looks like. They are separate folders.

| Path | What it is | Use it for |
|---|---|---|
| `FLOWSPEC.md` | The parts in order, the request the flow ends with (method, path, each value of the body and the entry it came from, or "derived by the page"), and what the page shows afterwards. | Reading once before building; the backend contract. |
| `parts/NN-name.md` | One part, complete on its own: fields in page order inside their nested groups, buttons, what each choice shows, hides, enables or fills, the messages for the empty part and for each wrong value tried, the way through with the values used, and what is not known. | Building that part and nothing else. |
| `flowspec.json` | The same as data. | `pilot flow check`. |
| `files/` | Files that were attached during the capture. | The check attaches the same ones. |

A field is identified by its role and accessible name (`textbox|full name`), not by a selector, so a rebuild is
matched by its labels. A part's `Not known` section lists what was not observed; it is never filled in by
inference.

## Simulated captures

A kit captured while `pilot sim` was answering requests has two more things:

- `sim/SIM.md`, `sim/log.json`, `sim/rules.json`: every request that was answered in the browser instead of by the
  server, the source of each answer (recorded, sibling, selection, rule, placeholder), the fields the page read and
  the ones it looked for in vain; the rules, replayable with `pilot sim on --rules`.
- `kit.json` → `simulated`, a caveat at the top of `BRIEF.md`, and a **simulated** note on the affected endpoints in
  `api/API.md`. The requests are real (what the client sends); a response is only as good as its source.

`states/` can hold three kinds of state, told apart in `STATES.md`: opened by a control (`pilot explore`), reached
by a simulated request (`pilot sim state`, `pilot explore --writes`), and loading / empty / error variants of the
page's own data requests (`pilot sim variants`). `pilot scaffold` writes each as a component that is not mounted.

## A site capture (`pilot site`)

```
SITE/
  SITE.md  site.json        route table, link graph, API endpoints by route, redirects, what was not captured
  routes/<slug>/            one full kit per route template (everything in the table above)
  routes/<slug>~2/          further samples of a data-driven route (--samples)
  SCAFFOLD.md  scaffold/    written by pilot scaffold: files per route, shared components, conflicts; plan.json
  COVERAGE.md coverage.json written by pilot site verify: one row per route, measured
```

## Reading order when rebuilding

1. `PORT.md` (or `BRIEF.md`), then the codebase's own rule files.
2. `screens/full.png`.
3. For the section being built: `screenshot.png` → `fragment.html` → `tailwind.txt` or `styles.css` → `outline.txt`.
4. `design/tokens.md` once, `api/API.md` when wiring data, `structure/interactions.json` when wiring behaviour.

Files are large on big pages; read the section folder you are working on rather than the whole-page files.

## Porting rules that keep a clone exact

- Text, sizes, colours, spacing, radii and shadows are copied from the kit, not approximated. In a Tailwind
  codebase arbitrary values (`h-[54px]`, `text-[#1c1c28]`) are correct when no token matches; `PORT.md` lists the
  colours that already are tokens.
- A repeated pattern is one component fed by data that comes from the API. If the kit has no recording for that
  data, capture again with `--reload` or `pilot record`; do not invent a shape.
- Roles and names in `structure/a11y.txt` are part of the result. A clickable `<div>` where the original has a
  button is a defect, and `pilot verify` reports it.
- Hover and focus styles are in `design/states.css`; transitions are on the element lines in `outline.txt`.
- Elements that reveal on scroll are stored revealed in the mirror; `design/animations.json` has both states.
- Cross-origin iframes (maps, video, widgets) stay live embeds. Canvases are frozen as images.

## Verifying

```bash
pilot verify KIT URL                 # whole page
pilot verify KIT URL --section 3     # URL shows just that section at the top-left (a preview/story route)
pilot verify KIT URL --selector "#pricing"   # compare one element of the rebuild with a component kit
pilot verify KIT URL --width 390     # against a viewport captured with --viewports
pilot verify KIT                     # the kit's own mirror (sanity check, should pass)
```

The report lists, most important first: vertical shifts and their likely cause, missing text, missing boxes and
images, per-element differences as `rebuild value → value it should have`, accessibility gaps, and the bands of
the page where pixels differ. Files land in `KIT/verify/` (`clone.png`, `diff.png`, `report.json`, `a11y.txt`).
`PASS` needs ≥ 97% identical pixels (change with `--threshold`) and no listed differences.

`pilot contract KIT [BASE_URL]` does the same for the backend: it requests every recorded GET from your server
(with the codebase's API prefix) and compares JSON shapes. `MISSING` and `DIFF` are gaps; `SUBSET` means your
response has fewer fields than the original, which is fine when the UI never reads them. Writes are never replayed;
they are looked up in the server's OpenAPI document when it has one.

## Limits worth knowing

- Closed shadow roots and cross-origin iframes cannot be read from the page.
- Fonts that were declared but never used on the page are not downloaded (their URLs stay live).
- The tab can be in the background, its window minimised or covered, or unloaded by the browser's memory saver: for
  the length of a command pilot has the browser treat it as the focused, visible page (the page itself sees
  `visibilitychange` to visible and back). A tab that has never been shown gets the size of its window's front tab.
- Replay does not cover WebSockets or server-sent state, and an app that checks its hostname may misbehave on
  `localhost`. `--with-storage` adds the session's storage to the replay; that file is as sensitive as a login.
- Source maps are only fetched when the site declares them; `--probe-maps` also tries `<script>.map`.
