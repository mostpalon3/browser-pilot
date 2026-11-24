# Using a clone kit in a reference-clone RL environment repo

This is for repositories of the `rl_<product>` kind: a full-stack 1:1 clone of a reference web app, shipped as a
Docker image that agents are trained and graded in. `pilot target` labels such a repo
"reference-clone RL environment". Typical shape:

```
frontend/   Next.js App Router · TypeScript · Tailwind (tokens in app/globals.css @theme) · SWR via lib/fetcher.ts
backend/    FastAPI · SQLAlchemy · Alembic · SQLite · uv        (routers in app/api, schemas, models, services)
grader/  mcp/  docker/  docs/DOMAIN_NOTES.md + docs/domain/*.md  AGENTS.md (canonical rules)  keyboards.json
```

**The repo's `AGENTS.md` is the authority.** Read it (and the docs it links for the area you touch) before
writing. What follows only explains how a kit feeds that workflow; where the two disagree, the repo wins.

## Why the kit matters here

These repos require working "from specifications or captures, never from guesses", with the web API mirroring the
reference's network traffic. A kit is that capture, taken from the signed-in reference app:

| The repo needs | It is in the kit as |
|---|---|
| Reference network calls: path, request body, response structure | `api/API.md`, `api/calls/NNN-METHOD-path.json` (one file per call) |
| Pixel-level look with exact arbitrary values | `sections/NN/tailwind.txt`, `outline.txt`, `screenshot.png`, `design/tokens.md` |
| The reference's accessibility tree | `structure/a11y.txt` |
| Icons from the reference's sprite | `design/icons/*.svg` + `icons.json` |
| Fonts and images | `mirror/assets/fonts`, `mirror/assets/img` |
| Product keyboard shortcuts | `structure/global-listeners.json` (key handlers and their source) |
| Flows across screens | `pilot record` → `FLOW.md`, `flow.json`, per-step API calls |
| States behind clicks | `pilot explore KIT` → `KIT/states/` |

## Capturing for this kind of repo

- Run `pilot clone --reload` from inside the repo. The kit goes to `.pilot/clones/` (a folder that ignores itself in git) and `PORT.md` is written against this codebase.
- One page rarely shows a whole feature. For a feature with data entry or several screens use
  `pilot record start` → walk the flow → `pilot clone` at each screen → `pilot record stop`. Writes you must not
  really perform on the user's account (submit a claim, place an order) can be observed safely: `pilot guard on`
  answers them locally and logs the exact request body they would have sent (`pilot guard status`).
- Capture responsive widths the reference actually has with `--viewports`.

## Mapping, layer by layer

**Route.** `PORT.md` §1 names the `frontend/app/.../page.tsx` that already serves the path, or where it belongs.
Most paths already exist in a mature repo: extend, never add a parallel page.

**Components.** One PascalCase folder per component (`Name/Name.tsx` + `index.ts`) in the area's group under
`frontend/components/`. Run the repo's reuse checklist first; `PORT.md` §2 lists the `components/common` atoms
whose job matches each section. Extend an atom with a prop rather than forking it. Header, footer and menus are
the existing shell in `components/layout`.

**Styling.** Tailwind classes with arbitrary values copied from `tailwind.txt`; replace a hex with the theme token
when `PORT.md` §3 shows one. New colours become `@theme` tokens only if the repo's rules say so.

**Icons.** Never an inline `<svg>` in a component. Add missing icons to the repo's icon system
(`frontend/components/icons`, usually a generated sprite plus a names file) from `design/icons/`.

**Data.** SWR through `lib/fetcher.ts` (`fetcher`, `mutationFetcher`, …), `/api`-relative URLs, never a raw
`fetch()` in a component, never an edit to `next.config.mjs`. Revalidate dependent keys after a mutation.

**API.** For each endpoint `PORT.md` §5 marks missing:

1. Pydantic request/response schemas that reproduce the recorded shape. Field names and nesting stay as recorded.
2. SQLAlchemy model or columns (reuse a table and add a discriminator or column before creating a table), with
   `index=True` on foreign keys and on filtered/sorted columns of growing tables.
3. Alembic migration, then seed data.
4. `APIRouter` in `backend/app/api/`, path = `/api` + the reference path. Every endpoint, field and query
   parameter carries the OpenAPI metadata the repo demands (summary, description, responses, `Field(description,
   examples)`), written as the product's own API docs.
5. `pilot contract KIT` to compare what the backend now returns with what was recorded.

The repo may deliberately return only the fields the UI reads; `contract` reports that as `SUBSET`, not as an
error. Record any deliberate deviation where the repo's docs say deviations go.

**Accessibility.** Semantic elements, accessible names and bound ARIA state are fidelity requirements here.
Compare against `structure/a11y.txt`; `pilot verify` lists divs standing in for buttons, missing names and wrong
heading levels.

**Keyboard.** If the reference has product shortcuts, implement them and record each in `keyboards.json` in the
same change (or record it as not implemented with a reason). Escape-closes-dialog and arrow-key navigation are
accessibility behaviour, not product shortcuts.

**Docs.** Facts learned about an area go in the owning `docs/domain/<area>.md`; gaps left open go in the known-gaps
file; the API is documented by its OpenAPI metadata only.

## Two rules that are easy to break with a kit in hand

1. **No captured personal data in the repo.** The kit was recorded from a real person's account. Seeds, examples,
   fixtures and docs use the repo's own fictional member and generated records. Take structure, enumerations,
   labels and formats from the capture; never names, ids, addresses, dates of birth, phone numbers or claim
   numbers. `pilot scrub KIT --find` shows what is in the kit. Do not copy kit files into the repo.
2. **Nothing user- or API-visible may reveal a reproduction.** No "clone", "mock", "captured", "reference",
   "demo", "seeded" in UI text, accessible names, errors, page titles, endpoint summaries or schema descriptions.
   Kit paths, the mirror's banner comment and `data-bp-*` attributes never appear in shipped code.

## Checking, at the right time

These repos tier their validation: a fast per-change check after each change set (`./scripts/verify.sh --changed`
or what `AGENTS.md` names), a full sweep before a push, and browser passes only when a feature is finished or the
developer asks. `pilot verify` and `pilot contract` are browser/API passes: run them at that gate, state plainly
which checks you did not run, and delete screenshots you saved outside `.pilot/` before declaring done.

```bash
pilot verify .pilot/clones/<kit> http://localhost:3000/<route>
pilot contract .pilot/clones/<kit>           # base URL and /api prefix are read from the repo
```

## Starting a new environment from the whole reference app

For a fresh `rl_<product>` repo, the `site-scaffold` skill gets every route in place before the careful work starts:

```bash
pilot site --states                 # every route of the reference app, signed in, read-only
pilot scaffold .pilot/sites/<site>  # route files under frontend/app/, one PascalCase folder per component,
                                    # shared sections in components/common/, Tailwind arbitrary values, assets in public/
pilot site verify .pilot/sites/<site>
```

Then the parts of the reference app that a read-only crawl cannot show (the `flow-sim` skill):

```bash
pilot sim variants .pilot/sites/<site>      # loading / empty / error state of every route
pilot sim on                                # on the page with the blocked step (payment, claim submission, …)
pilot click …                               # walk it; nothing that changes data is sent
pilot site add .pilot/sites/<site> --current --as /payments/confirmation
pilot sim off
```

For the mirrored API this matters twice. The **request** of a simulated write is real and goes into the backend
contract as recorded. Its **response** is real only when `sim/SIM.md` says `recorded`; `sibling` and `selection`
give the fields with borrowed values, and a placeholder gives nothing: take the shape from the client code
(`pilot sim values`, the fields the page read) and note in `docs/domain/` that it was not observed.

What the generator leaves for you, in this template's terms:

- The root layout's `<main>` wrapper and the scaffolded pages' own landmarks: keep one (`SCAFFOLD.md` flags it).
- The starter `app/page.tsx` is reported as a conflict; replace it with `--force` once you have looked at it.
- Data arrays in components → SWR hooks through `lib/fetcher.ts` against the mirrored API (never a raw `fetch`,
  never captured values in seeds).
- Inline `<svg>` → the sprite (`public/icons/sprite.svg`, `components/icons/iconNames.ts`, `<Icon name>`).
- Generated component and field names (`…Items`, `text2`) → names that say what the thing is; anything repeated
  across routes → `components/common/`.
- Files over the size limit are already split by the generator, but by size, not by responsibility: re-cut them
  where a responsibility boundary is obvious.
- `<img>` is kept (it is what reproduces the reference exactly); `next lint` warns about it. Source pages' own
  accessibility defects (anchors without `href`, unnamed icon links) are reproduced too and must be fixed here.
