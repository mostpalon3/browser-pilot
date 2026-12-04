---
name: QA
description: Quality-check a page, route or flow of the app in the current codebase and fix what is wrong, end to end - measurable defects (console errors, failed requests, broken links and images, sideways scrolling, text that is cut off or drawn over other text, values that never arrived like "undefined" or "NaN", controls without a name, fields without a label, low contrast), pixel parity with the original it was rebuilt from, and the logic of every flow (forms, validation, navigation, keyboard, loading / empty / error states). Every fix is verified with the check that found it, everything is re-run for regressions at every width, and the work ends with a summary of the fixes in the chat. Use when asked to QA, test, check, review, polish or harden a page or flow, to make it pixel-perfect or logically correct, or to verify and fix a specific bug someone describes.
---

# QA: find it, fix it, prove it

```bash
pilot qa http://localhost:3000/checkout           # measurable defects at 1440, 768 and 390 px
pilot verify KIT http://localhost:3000/checkout   # pixel and behaviour parity with the original, when there is one
pilot flow check SPEC http://localhost:3000/apply # a multi-step form, part by part, against the original's
```

`pilot` is the Browser Pilot CLI (`"${CLAUDE_SKILL_DIR}/pilot"` if it is not on PATH: run that path exactly as written, quoted). If
`pilot status` shows no browser, follow the clone skill's setup first. `pilot help COMMAND` explains one command.

There are two ways in. **A sweep** ("QA this page", "make it pixel-perfect"): steps 0 to 4. **A reported bug**
("the total shows NaN after a coupon"): the section of its own below. Both end with the summary in the chat.

## 0. What is checked, and against what

- **The page under test** is the app in this codebase, on its dev server. Start the server if it is not running
  (the codebase's own script: `npm run dev`, `pnpm dev` …) and use its address. A live production site is only
  checked read-only, with `pilot sim on` before anything that submits; never QA by sending real writes.
- **The reference** decides what "right" means. Run `pilot context` first: it lists the kits, site captures and
  flow specs this project already has.

  | Reference | Gives | Parity check |
  |---|---|---|
  | A clone kit of the original page | exact look, hidden states, recorded API | `pilot verify KIT URL` |
  | A site capture | every route | `pilot site verify SITE BASE` |
  | A flow spec (`pilot flow …`) | what the original form does, part by part | `pilot flow check SPEC URL` |
  | The live original, not captured yet | everything, after capturing it | capture it first (clone skill) |
  | A design, a ticket, the user's words | intent | drive it and compare by hand |
  | Nothing | only measurable quality | `pilot qa` and the logic walk below |

- **Widths:** 1440, 768 and 390 unless the codebase's breakpoints (its Tailwind config, its CSS) say otherwise.
  Defects at phone width are defects.

## 1. Baseline: measure before changing anything

| Pass | Command | Clean when |
|---|---|---|
| Measurable defects | `pilot qa URL [--widths 1440,768,390]` | 0 errors; every warning fixed or explained |
| Look, per width | `pilot verify KIT URL --width W` (add the `--clip` it suggests for a partial rebuild) | the score is at the kit's own mirror level and no listed element difference matters |
| Hidden states | part of `pilot verify KIT URL` | every menu, tab and dialog opens the same way and shows the same content |
| Form logic | `pilot flow check SPEC URL` | every part passes, the final request matches |
| API shapes | `pilot contract KIT BASE` | no shape differences |
| Every route | `pilot site verify SITE BASE` | `COVERAGE.md` shows every route passing |

Write the numbers down: errors, warnings, each width's score, failing parts. They are the "before" of the summary.
`pilot qa` keeps every run in `.pilot/qa/`; its `screens/wN-marked.png` box and number each finding on the page,
and its next run of the same address lists what was fixed and what is new.

## 2. The logic: drive every path

`pilot qa` measures; it does not use the page. Use it like a careful person would, in a tab of pilot's own
(`pilot open URL --bg --name qa`), and note each defect with its steps, what was expected, what happened, and
evidence (`pilot shot`, `pilot console --level error`, `pilot net`).

The commands this needs, by their exact names (do not guess others; `pilot help NAME` explains one):

| To | Command |
|---|---|
| go to an address, back, forward, reload | `pilot goto URL`, `pilot back`, `pilot forward`, `pilot reload` |
| list what is on screen, with refs | `pilot snap` (then `pilot snap --diff` for what changed) |
| act | `pilot click REF`, `pilot type REF TEXT`, `pilot fill REF TEXT`, `pilot select REF VALUE`, `pilot check REF`, `pilot press KEY` |
| act by what it says, without a snapshot | REF can be a locator: `pilot click 'text=Account Settings'`, `pilot click 'role=button[name="Save"]'`, `pilot fill 'label=Email' a@b.test`, `placeholder=Search`, `testid=submit`; `>> nth=1` picks the second match. A ref (`e48`) is only needed when nothing tells the element apart |
| assert | `pilot expect REF [--text STR] [--gone]` |
| look | `pilot shot -o FILE`, `pilot text SELECTOR`, `pilot eval JS` |
| find an element by what it says | `pilot find TEXT [--role button]`: the matching lines with refs, or with `at X,Y` inside frames of other sites and closed shadow roots |
| act inside a frame of another site (payment form, partner widget, chart) | `pilot snap` reads it through DevTools and lists its controls with their place (`button "Connect" at 180,240`): `pilot click --at 180,240`, `pilot type --at X,Y TEXT`, `pilot hover --at X,Y` |
| scroll a frame, a chart, a list or a panel (not the page) | `pilot scroll down --at X,Y` (or `up`, or pixels): the mouse wheel at that point |
| type where inserted text is ignored (a spreadsheet's grid; typed text that does not stick) | `pilot type REF TEXT --slow` (key by key), or `pilot type --focused TEXT --slow --enter` into what has focus, without a click |
| act inside a closed shadow root (a dialog `snap` shows no refs for) | `pilot snap` lists its controls with their place (`button "Next" at 812,560`): `pilot click --at 812,560` |
| see the page's requests | `pilot net --reload --all` (the load, assets included), `pilot net --bodies --full --filter RE` (one answer, whole) |

Pass `--tab qa` (the name given to `pilot open`) on every command once more than one tab is involved: the target is
the tab `pilot open` made last, and another `pilot open`, or closing that tab, changes it. A link that opens another
tab ("opened a new tab t4") is checked there with `--tab t4`, then closed by name (`pilot close t4`; `close --all`
also closes the tabs you are still working in, and commands without `--tab` are then refused until one is named); the page it came from
may have reacted to losing focus (a dialog that closes), so look again (`pilot snap --tab qa`) before asserting.
A ref (`e48`) belongs to the last `pilot snap` of that tab: after a reload, a navigation or a new snapshot, take it
again. When `pilot snap` starts with `covered by eN … (an open dialog, drawer or overlay)`, close that layer before
clicking anything behind it. Never send pilot's output to `/dev/null`: when a command fails, its error says why (a tab that was closed, a
ref that went stale), and without it the next commands quietly act on another tab.

- **Every control.** `pilot snap` lists them. Click each link and button once; `pilot expect` what should appear.
- **Every form.** Submit it empty (each required field says so, at that field), give each field a wrong value
  (`pilot type`, `pilot flow try`), then the right values all the way to the success screen. Check that what was
  typed survives a validation error, and that the button cannot be pressed twice.
- **Navigation and state.** `pilot back`, `pilot forward`, `pilot reload`: the page comes back as it should (a
  filter in the address stays, a half-filled form is either kept or deliberately cleared).
- **Keyboard.** `pilot press Tab` through the page: everything reachable, in a sensible order; Enter submits,
  Escape closes what it opened.
- **Loading, empty, error.** Make the app's own requests answer differently, without a backend change:
  ```bash
  pilot sim on
  pilot sim rule 'GET /api/orders' --body '{"orders":[]}'   # empty
  pilot sim rule 'GET /api/orders' --status 500             # error (unrule the first)
  pilot sim rule 'GET /api/orders' --hold                   # loading, until pilot sim release
  pilot reload
  pilot sim off
  ```
  Each state must say something useful and offer a way on, never a blank area or a spinner forever.
- **Against the original.** With a reference, do the same steps on both and compare what each shows; a
  difference is a defect of the rebuild unless the user said otherwise.

## 3. Fix the cause

- Find it from the evidence: the selector and box in `QA.md`, the element list of `pilot verify`, the exact
  original styles from `pilot query KIT "label text"`, the console stack, the failing request.
- Fix it where it starts, in the codebase's own conventions and components. One defect at a time, and after each
  fix, run again the check that found it.
- Never make a check pass by hiding the symptom: no `overflow: hidden` to stop sideways scrolling, no catching and
  ignoring an error, no removing the element or the feature, no value hard-coded to what the checker expects, no
  raised threshold, no edit to the kit, the flow spec or any other reference.
- A fix that needs a product or design decision (wording, behaviour the reference does not show) is a question
  for the user, not a guess.

## 4. Prove it

- Run every pass of step 1 again, at every width. A fix in one place can break another: the "new" list of
  `pilot qa` and the per-width scores of `pilot verify` show it.
- Run each reported bug's steps again and `pilot expect` the right result.
- Run the codebase's own tests if it has them (`npm test`, the e2e suite). Where it has a test setup, add a test
  for a reported bug.
- Stop when every pass is clean, or what is left is explained (needs a decision, cannot be reproduced, lies outside
  this page). Close pilot's tabs: `pilot close --all`.

## A reported bug

1. **Restate it**: where, the steps, what should happen, what happens. Ask only when it cannot be tried from what
   was said.
2. **Reproduce it** with pilot, step by step, and keep the evidence. If it does not happen, say exactly what was
   tried (widths, data, signed in or not, which browser) and ask for what differs. Do not fix what was not seen.
3. **Find the cause, fix it, run the same steps again**, and `pilot expect` the right outcome.
4. **Check around it**: `pilot qa URL` and the parity checks for that page, so the fix broke nothing else.

## The summary in the chat

End every QA with this, filled from real runs. A fix is only listed as fixed when a check shows it.

```markdown
## QA: Checkout (http://localhost:3000/checkout)

**Result:** 9 issues found · 8 fixed · 1 left

| # | Issue | Where | Fix | Verified by |
|---|---|---|---|---|
| 1 | Page scrolls sideways at 390 px: the promo banner is 620 px wide | `src/components/PromoBanner.tsx:12` | `width: 100%; max-width: 620px` | `pilot qa`: overflow-x fixed at 390 |
| 2 | Total shows "$NaN" after a coupon | `src/lib/price.ts:31` (discount read as a string) | parse the amount once, in `applyCoupon` | bug steps re-run, `pilot expect '#total' --text '$18.00'` |

**Checks, before → after:** `pilot qa` 6 errors → 0, 9 warnings → 1 · verify 1440: 96.1% → 99.3%, 768: 93.4% →
99.0%, 390: 90.8% → 98.7% · flow check: part 2 failed → 4/4 parts pass · console errors 3 → 0

**Left, and why:** contrast of the footer links (3.9:1) is the original's own colour; kept to match it.

**Not checked:** Safari and Firefox (pilot drives Chromium), the real payment provider.
```

## Rules

- Evidence before claims: every number in the summary comes from a run in this session.
- The reference is never edited to make a check pass.
- QA happens on the codebase's dev server. On a live site, `pilot sim on` first, and nothing is submitted for real.
- Captured data is private, and the codebase's own rule files win (as in the clone skill).
- All widths, not only the desktop one.
