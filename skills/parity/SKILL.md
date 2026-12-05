---
name: parity
description: Prove that a rebuild behaves like the original web app it was cloned from, and keep it that way - replay the same recorded task on the original (every write simulated, nothing sent) and on the clone and compare them step by step (address, title, what appears, the requests sent and their bodies, controls disabled on one and usable on the other); try every UI state captured from the original (menus, dialogs, panels) on the clone and say which are implemented, partial, missing or have no trigger; and detect drift, when the original has changed since it was captured (API fields added or gone, endpoints no longer called, controls added or removed). Use when asked whether a clone matches the original "functionally" or "behaviourally", to compare live and local, find what a rebuild is missing, check state coverage, or check whether the reference app changed. For pixels and styles use the QA skill's pilot verify.
---

# Parity: the clone behaves like the original

```bash
pilot rl parity TASK --local http://localhost:3000   # the task on both, step by step (the original simulated)
pilot rl states SITE --local http://localhost:3000   # every captured UI state, tried on the clone
pilot rl drift SITE                                  # the original now against its capture (read-only)
```

`pilot` is the Browser Pilot CLI (`"${CLAUDE_SKILL_DIR}/pilot"` if it is not on PATH: run that path exactly as written, quoted). If
`pilot status` shows no browser, follow the clone skill's setup first. Tasks come from the rl-tasks skill
(`pilot rl task start` … `stop`). Reports go to `<project>/.pilot/rl/reports/`.

`pilot verify` (the QA skill) compares how a page **looks**. This skill compares what it **does**.

## Task parity

`pilot rl parity TASK --local URL [--live URL] [--sim]` replays a recorded task twice, each in a background tab of
pilot's own: on the original (`--live`, default the origin the task was recorded on) and on the clone (`--local`).

- **The original's run is always simulated**: every request that changes data is held and answered in the browser
  (as `pilot sim on` does), so nothing reaches the original's server. It starts on the page as loaded, without the
  reload that can cost an app its sign-in. `--sim` simulates the clone's run too.
- Per step it compares: whether the step could be done; the route (ids made general); the title; the texts that
  appeared (digits ignored); the requests that change data (method + route) and their body fields.
- At the end: the final route, and controls **disabled on the original and usable on the clone** (a plan gate, a
  permission or a form rule the clone forgot).
- The grader runs on both runs: `grader: original 1, clone 0.6`. A check that fails on the original too is a wrong
  check: fix `grader.json`, not the clone. In a codebase that already is an environment, `state` checks (rows the
  task changes in the database) are graded on the clone's run; the original's database cannot be read (`not read`).

```
parity "create a campaign": 3/4 steps behave the same; 1 difference at the end · grader: original 1, clone 0.6
  step 4 click role=button[name="Save campaign"]
    appeared on the original only: "Campaign saved"
    appeared on the clone only: "Campaign created"
    POST /api/campaigns body: missing on the clone type
  end  disabled on the original, usable on the clone: button "Export CSV"
```

Work through the differences from the first step: a later step often differs only because an earlier one did. After
each fix, run parity again; the report table (`REPORT.md`) is the evidence.

The original's side reaches only screens the client can show without its server: an answer the simulation made up
(`echo`, a placeholder) gives the original's UI with invented values. A difference in text that comes from the
server (a server-made id, a server-side message) is not a clone defect; read `pilot sim log` on the original when
in doubt.

## State coverage

`pilot rl states KIT|SITE --local URL` takes the states captured from the original by `pilot explore` (or
`pilot site --states`): each one's trigger (the control clicked, hovered or typed into, and the controls opened on
the way to it) and the texts it added. On the clone, for each state, it loads the route fresh, does the trigger by
role and name (then the captured selector), and looks for the texts.

| Result | Meaning |
|---|---|
| `implemented` | at least half of the state's texts appeared |
| `partial` | some did |
| `missing` | the trigger was done and none appeared: the control is there and does nothing (or something else) |
| `no trigger` | the control to open it is not on the clone |
| `opened (nothing to compare)` | the trigger worked; the state had no text to look for: compare by eye |

States reached through `pilot sim` or `pilot sim variants` (the screen after a submit; loading, empty and error)
need data conditions and are counted, not tried: check those with a task (parity) or with `pilot sim` on the clone.

## Drift

`pilot rl drift KIT|SITE [--max N]` opens each captured page of the original again in the signed-in browser, in a
background tab, with the write guard on (nothing that changes data is sent), and compares:

- **API**: every JSON answer the page loaded now against the recorded call of the same method, host and route:
  `new fields`, `fields gone`, `types changed`; `new endpoint`; recorded calls `not called any more (or not on this
  load)`.
- **Controls**: the page's visible controls (role + name) against the capture's `structure/a11y.txt`.

Run it before a round of work on the clone and on a schedule. A change in the original is a decision for the user:
follow it (re-capture that route: `pilot site add SITE URL`, or `pilot clone --reload`), or keep the environment as
captured and note it. Drift needs the user's signed-in browser and only reads; it does not change the clone.

## Rules

- Parity and drift touch the original only in pilot's own background tabs, simulated or guarded. Never add
  `--send-to-server` rules or turn the simulation off to "make parity pass".
- The clone side runs for real against its dev server: it creates records there. Reset the clone's data when that
  matters (rl-env skill, `--reset`).
- Report in the chat: each headline, the differences fixed, and those left with the reason.
