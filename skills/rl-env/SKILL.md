---
name: rl-env
description: Turn a clone of a real web app into a reinforcement-learning environment that agents can be trained and graded in - the Auto-RL Environment Builder. Plans the whole path from a captured site to a ready environment and runs the checks only a browser can make - made-up seed data shaped like the original's lists (no captured values), a readiness check of the running clone and its code (links that leave the app, the signed-in person's own data, capture attributes, words that give a reproduction away), numbers that disagree across pages, and determinism (the same task run several times with a fixed clock and random seed, with and without a reset). Use when asked to build, prepare, harden or audit an RL environment, gym or sandbox from a website, or a repo that already is one (do its graders work, is it repeatable, does it leak), to make a clone "agent-ready", to seed it, or to check it leaks nothing. Pairs with the rl-tasks skill (tasks and graders) and the parity skill (behaves like the original).
---

# RL environment builder

```bash
pilot rl                                  # where the environment stands, and the next step
pilot rl seed SITE --count 50             # made-up records shaped like the original's lists
pilot rl check http://localhost:3000 --repo .        # what an agent must not meet in the clone
pilot rl consistency http://localhost:3000           # numbers that should agree across pages
pilot rl determinism TASK --url http://localhost:3000 --reset "make reset-db"   # the same task, the same result?
```

`pilot` is the Browser Pilot CLI (`"${CLAUDE_SKILL_DIR}/pilot"` if it is not on PATH: run that path exactly as written, quoted). If
`pilot status` shows no browser, follow the clone skill's setup first. `pilot rl help` lists every `rl` command.
Every report is written under `<project>/.pilot/rl/` (ignored by git); the formats are in
[references/rl-environment.md](../../references/rl-environment.md#turning-the-clone-into-an-environment-pilot-rl).

## The path, in order

`pilot rl` prints this list with a mark for each step that has a report, and names the next one. Work in this order:
a later step is only meaningful once the earlier ones hold.

| # | Step | How | Skill |
|---|---|---|---|
| 1 | Capture the original: every route, its states, the screens behind submits | `pilot site --states`, `pilot sim variants`, `pilot sim on` … | scaffold, flow-sim |
| 2 | Build the clone: routes, components, API mirroring the recorded calls | `pilot scaffold SITE`, `pilot contract KIT` | scaffold, clone |
| 3 | Seed it with made-up data shaped like the original's | `pilot rl seed SITE` | this one |
| 4 | Readiness: nothing personal, nothing outbound, nothing that says "clone" | `pilot rl check URL --repo DIR` | this one |
| 5 | Counts agree across pages | `pilot rl consistency URL` | this one |
| 6 | Tasks: instruction, steps, grader | `pilot rl task start` … `stop` | rl-tasks |
| 7 | Parity with the original, task by task and state by state | `pilot rl parity`, `pilot rl states` | parity |
| 8 | Determinism: same actions, same result | `pilot rl determinism TASK --reset CMD` | this one |
| 9 | Drift, from time to time: has the original changed? | `pilot rl drift SITE` | parity |

When the repository has an `AGENTS.md` (or similar rule file), it wins over this order and over anything here.

## When the codebase already is an environment

A repository with `grader/core.py` (the reference-clone template: `grader/tasks/<key>/grader.py`, a backend that
exports its database at `/api/v2/state` and grades at `POST /api/grade`, a `reset` script) has nothing left to
build. `pilot rl` says so (`this project already is one`) and lists an audit instead. Run it before a push, in this
order, with `AUTH_KEY` set in the shell (the key `grader/runner.py` uses; without it the database, the grader and
the API documentation are reported as not read):

1. `pilot rl check http://localhost:3000`: the words the repository's own rules forbid (its "Avoid implementation
   labels such as …" list) on every page and in `/api/openapi.json`, besides links out, capture traces and personal
   data. An `API docs word` is an error: the environment's grader reads that document.
2. `pilot rl consistency http://localhost:3000`.
3. For each environment task worth checking, record it once on the running app (rl-tasks skill) with
   `--grade TASK_KEY`, then `pilot rl replay TASK --url http://localhost:3000 --grade TASK_KEY --reset "pnpm reset"`.
   Read the grader verdict: `0 on the untouched state, 1 after the demonstration` is a working grader. A `WARNING`
   that it already rewards the untouched state means the grader passes without the task; one that the done task is
   not fully rewarded means the UI cannot satisfy it or the grader checks something the UI never sets. Report both;
   do not edit `grader.py` unless the user asks.
4. `pilot rl determinism TASK --url http://localhost:3000 --reset "pnpm reset"`: screens, requests and the database
   changes of each run.
5. Parity, states and drift (parity skill) need the live original and a capture of it.

`--reset` runs the repository's reset, which wipes the local database: use it only on a local environment the user
is working on, never by default. Seed data (step 3 of the path) only matters for a new area.

## 3. Seed data

`pilot rl seed KIT|SITE [--count N] [--seed N] [--out DIR]` reads the recorded API answers of the capture
(`api/calls/` of every route), finds every list of objects in them, and writes N made-up records per list as JSON,
with `SEED.md` saying how each field was made.

- **Only structure is taken from the capture**: field names, types, formats (email, uuid, date, URL, phone, hex id
  …), number ranges, how often a field is empty, and the values of enumerations (a field with few distinct values,
  such as a status). No other captured value appears in the output. An enumeration whose values include the
  signed-in person's own details or an email is not copied.
- Names, emails and phones are invented (`@example.test`, `+1 555-01xx`). The same `--seed` writes the same data.
- `SEED.md` names the count fields beside each list (`total`, `count` …): keep them equal to what the endpoint
  returns, or `pilot rl consistency` will find the mismatch on the screen.
- Load the files through the backend's own seed script or migration. Never copy kit files into the repository.

## 4. Readiness check

`pilot rl check URL [--pages N] [--paths /a,/b] [--kit KIT] [--repo DIR]` crawls the running clone in a background
tab of pilot's own (links of the same origin, up to `--pages`, default 20; or exactly `--paths`) and, with `--repo`
(default: the project root when there is one), scans the code too.

| Finding | Severity | Why it matters |
|---|---|---|
| `captured personal data` | error | the signed-in person's own name, email, id … as recorded in the capture's "who am I" answers, on a page or in the code |
| `link out` to another site | error | an agent can leave the environment |
| `link out` mailto / tel | warning | the same, by mail or phone |
| `capture attribute` | error | `data-bp-*` attributes from a capture, on a page or in the code |
| `capture path` | error | a path into `.pilot/clones` or `.pilot/sites` in the code |
| `reproduction word` | warning | "clone", "mock", "captured", "seeded", "demo data", "lorem ipsum" … in text, a title, an alt, a label |
| `personal-looking email` | warning | an email on a page that is not on an example domain |

Fix every error before training. A warning can be right (a product that sells mock-ups); decide and say which.
It does **not** find controls that do nothing when clicked, nor personal data the capture does not name: run
`pilot scrub KIT --find` on the captures and `pilot qa URL` on the pages for those.

## 5. Consistency

`pilot rl consistency URL [--pages N] [--paths …]` reads every number that stands with a label ("41 reviews",
"Campaigns (3)", a card figure under "Emails sent") on each page and lists the labels whose number differs between
pages. A difference can be correct (a filtered view, a date range): read both pages before changing data. When it
is a seed problem, fix the seed, not the page.

## 8. Determinism

`pilot rl determinism TASK --url BASE [--runs 3] [--reset "CMD"] [--no-freeze]` replays a recorded task (rl-tasks
skill) several times on the clone, each run in a fresh background tab, and compares every step's screen text, every
request body and the final screenshot with run 1. Each difference gets a likely cause: `a time or date`,
`a random id`, `a number that changes`, `content that changes`.

- By default each run's page has its clock fixed at 2026-01-01 12:00 UTC and `Math.random` / `crypto.randomUUID`
  seeded, installed before the page's own code. A difference that remains is the app's own (server time, a server
  id, data left by the previous run). `--no-freeze` shows what an agent would see without that.
- `--reset "CMD"` runs a shell command in the project folder before every run (restore the database, restart the
  backend). Without it, the second run starts where the first left off; differences that disappear with a reset
  mean the environment needs that reset between episodes. A reset that exits non-zero stops the command.
- The goal is `identical: every step, request and the final screen` with the reset the environment will really use.
  Where the server makes time or ids, make them injectable in the backend (a fixed clock in test mode, a seeded id
  generator) rather than hiding them in the grader.

## Rules

- **Never against a live site with writes.** Seed, check, consistency and determinism run against the clone on its
  dev server. Against the original, use the parity skill: it simulates every write.
- **The reset command is a shell command you chose.** Run only what the repository provides for this; never one
  that touches anything outside the environment.
- **No captured data leaves `.pilot/`.** Reports quote what they found (an email on a page): they stay in `.pilot/`
  and are not pasted into the repository or its docs.
- End with what was checked and what was not, in the chat: the commands run, each headline, and the steps of the
  path above that have no report yet.
