---
name: rl-tasks
description: Make tasks for a reinforcement-learning environment built from a web app by doing each task once in the browser - the demonstration becomes an instruction for the agent, the steps, the requests the task sends, where it ends and what it shows, and a grader (grader.json) that checks those; replay a task on any copy of the app and grade it; export it as observation / action training data (JSONL, with a screenshot and the page as text per step). Works on the original app (with every write simulated, so nothing is really sent) or on the clone. Use when asked to create, record, write or generate RL tasks, episodes, graders, success checks, reward checks, demonstrations or trajectories from a website, to grade a clone on a task, or to export browser demonstrations as training data. Pairs with rl-env (the environment) and parity (original vs clone).
---

# RL tasks: do it once, get the task, the grader and the data

```bash
pilot sim on                                         # on the original: nothing that changes data is sent
pilot rl task start "draft a campaign" --instruction "Create an email campaign named Spring sale"
pilot click 'text=New campaign'                      # do the task with pilot commands: each one is a step
pilot fill 'label=Campaign name' 'Spring sale'
pilot click 'text=Save campaign'
pilot rl task stop                                   # writes TASK.md, task.json, grader.json, steps/
pilot sim off
pilot rl replay draft-a-campaign --url http://localhost:3000     # the same task on the clone, graded
pilot rl export draft-a-campaign                     # observation / action pairs, one per line
```

`pilot` is the Browser Pilot CLI (`"${CLAUDE_SKILL_DIR}/pilot"` if it is not on PATH: run that path exactly as written, quoted). If
`pilot status` shows no browser, follow the clone skill's setup first. The file formats are in
[references/rl-environment.md](../../references/rl-environment.md#turning-the-clone-into-an-environment-pilot-rl).

## Recording

`pilot rl task start NAME [--instruction TEXT] [--force]` starts recording on the target tab (keep using that tab:
`--tab` it explicitly when the user has other tabs open). From then on, every pilot action on that tab is a step:
`click`, `type`, `fill`, `select`, `check`, `uncheck`, `press`, `upload`, `drag`, `goto`, `back`, `forward`,
`reload` (`upload` and `drag` are recorded and exported, but not replayed). Each step keeps the control (its role, accessible name and pilot's locator), the value typed, the screen
before the action (`steps/NN-ACTION.jpg`) and the page as text (`steps/NN-ACTION.txt`). Clicks made by hand in the
browser and `hover` are not steps.

- **On the original, turn the simulation on first** (`pilot sim on`, the flow-sim skill): the task's requests are
  then held and answered in the browser, and are still recorded as what the task should send. Recording without it
  sends them for real; do that only on the clone or a test account the user named.
- **Typed passwords, card numbers and codes are not kept**: the step says `secret` and its value is null. A task
  with such a step cannot be replayed until the value is supplied some other way (a test account in the clone).
- **Write the instruction the way the agent will get it**: what to achieve, not which buttons to press
  ("Create an email campaign named Spring sale"). Without `--instruction` it is "Do this in the app: NAME.".
- `pilot rl task stop [--instruction TEXT]` ends it and prints the checks. Look at them before going on.

## The grader

`grader.json` holds the checks `task stop` derived; a run scores the share that pass.

| Check | Passes when | Taken from |
|---|---|---|
| `request` | the app received a request with that method and route (`/campaigns/:id`: ids made general; a GraphQL operation by name) whose body has each listed field with that value | every request that changes data the task sent, once per method + route; the body's plain fields, without ids, timestamps, tokens or secrets |
| `url` | the run ends on that route | the task ended on a different route than it started |
| `text` | that text is on the screen at the end or appeared during the run; digits may differ ("Saved at 12:04") | up to 3 texts new at the end: confirmations ("saved", "sent" …) first, then headings, then other text |
| `state` | the database changed that way during the run: a row added with those fields, a row (by primary key) changed to those values, a row removed | only in a codebase that already is an environment (`grader/core.py`), from the database read before and after the demonstration (`state-diff.json`); bookkeeping tables (logs, sessions, tokens, events, jobs, migrations) are left out. Left out of the score, not failed, where the database cannot be read |

**In an existing environment, link the task to the environment's own.** `pilot rl task start NAME --grade TASK_KEY`
(the folder name under `grader/tasks/`) takes the instruction from its `task.json` when you give none, and runs its
grader before and after the demonstration; `pilot rl replay … --grade TASK_KEY --reset "pnpm reset"` does the same
from a fresh database. `--answer TEXT` is the answer for tasks graded on what the agent says. Set `AUTH_KEY` in the
shell first: the state and grade endpoints need it.

Edit `grader.json` when a check is wrong: drop a field the user may choose freely, add one the task must set,
replace a weak text with the one that proves success. The environment's own grader can read the file as it is;
`pilot rl replay` and `parity` use it as written.

## Replay and grade

`pilot rl replay TASK --url BASE [--sim] [--freeze]` opens a background tab of pilot's own at the task's start
address on BASE (path, query and hash kept, origin swapped), does every step, and grades the run.

- Each control is found again by role and accessible name first (the same on a rebuild), then by the locator used
  on the original, then by its text. A step that cannot be done is reported with the reason and the run goes on.
- `--sim` holds every write of the run in the browser (for replaying on the original); `--freeze` fixes the clock
  and random seed as `pilot rl determinism` does.
- The run is saved in `.pilot/rl/runs/` (`run.json`: every step's address, title, new texts and requests; the final
  screenshot), the score in `.pilot/rl/reports/`.

A failing check names what happened instead (`received POST /api/campaigns, but with {"name":"Spring sale"}`,
`"Campaign saved" was not on the screen`, `ended at /campaigns`). Fix the clone, not the grader, unless the grader
asked for something the original does not do either: `pilot rl parity` (the parity skill) tells which.

## Training data

`pilot rl export TASK [--out FILE]` writes one JSON object per line: `task`, `instruction`, `step`, `observation`
(`url`, `title`, `screenshot` path, `snapshot`: the page as text with element refs) and `action` (`type`, `target`
{`loc`, `role`, `name`, `tag`}, `value`, `key`, `url`, `enter`). The last line's action is `done`, on the final
screen. Default file: `.pilot/rl/datasets/<task>.jsonl`.

The observations of a task recorded on the original are screens of a signed-in account: private, like any capture.
Record demonstrations meant to leave the machine on the clone, with its seed data, not on the original.

## Rules

- `pilot rl task list` shows the tasks of this project; a name is reused only with `--force` (it replaces the task).
- One task per tab at a time; another tab can record its own.
- Stop with `pilot rl task stop` even when the task went wrong: it also lets go of the tab. Then record it again
  with `--force`.
- Say in the chat which tasks were recorded, their checks, and each replay score.
