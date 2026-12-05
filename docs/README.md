# Browser Pilot documentation

| Document | Read it when you want to |
|---|---|
| [Installation](installation.md) | Install, configure, update or remove Browser Pilot |
| [Getting started](getting-started.md) | See each capability once, in fifteen minutes |
| [User guide](user-guide.md) | Understand the concepts and the workflows: clone a page, scaffold a site, simulate a flow, QA, an RL environment |
| [Command reference](../references/commands.md) | Look up a command or a flag |
| [Clone kit anatomy](../references/cloning.md) | Know what every file in a kit is for |
| [Security and privacy](security.md) | Know what the tool can touch, how it is contained, and how captured data must be handled |
| [Support matrix and known limitations](limitations.md) | Know where it has been tested and what it cannot do |
| [Troubleshooting](troubleshooting.md) | Fix a problem |
| [Architecture](architecture.md) | Review, operate or change the code |
| [Contributing](../CONTRIBUTING.md) | Set up a development instance, run the tests, make a release |
| [Changelog](../CHANGELOG.md) | See what changed between versions |

## By role

**Using it through Claude Code.** [Installation](installation.md), then [Getting started](getting-started.md).
Keep [Security and privacy](security.md#data-at-rest) in mind whenever a capture comes from a real account.

**Reviewing it for a team.** [Security and privacy](security.md), [Architecture](architecture.md),
[Support matrix and known limitations](limitations.md).

**Changing it.** [Architecture](architecture.md), [Contributing](../CONTRIBUTING.md).

## Documents written for Claude

These files are instructions that Claude Code loads when a skill is used. They are precise about method and are
useful reading for people too, but they address the model.

| File | Skill |
|---|---|
| [`SKILL.md`](../SKILL.md) | `clone`: one page or component, checking a rebuild, driving the browser |
| [`skills/site-scaffold/SKILL.md`](../skills/site-scaffold/SKILL.md) | `scaffold`: every route of a site, as code |
| [`skills/flow-sim/SKILL.md`](../skills/flow-sim/SKILL.md) | `flow-sim`: screens that cannot be reached for real, saved as a click-through walkthrough |
| [`skills/qa/SKILL.md`](../skills/qa/SKILL.md) | `QA`: check a page or flow, fix what is wrong, prove each fix, summarise the fixes |
| [`skills/rl-env/SKILL.md`](../skills/rl-env/SKILL.md) | `rl-env`: a clone made into an RL environment: the order of work, seed data, readiness check, consistency, determinism |
| [`skills/rl-tasks/SKILL.md`](../skills/rl-tasks/SKILL.md) | `rl-tasks`: a task done once becomes an instruction, a grader and training data; replay and grade |
| [`skills/parity/SKILL.md`](../skills/parity/SKILL.md) | `parity`: the clone behaves like the original, task by task and state by state; drift of the original |
| [`references/rl-environment.md`](../references/rl-environment.md) | Using a kit in a reference-clone environment repository, and the files `pilot rl` writes |

## Conventions used in these documents

- `KIT` is the path of a clone kit, `SITE` the path of a site capture, `REF` an element reference.
- `TAB` is a tab: the handle (`t3`) or name of one of pilot's own tabs, a tab id, or part of a title or URL.
- `<project>` is the root of the codebase a command is run in.
- Commands are shown as `pilot …`. If `pilot` is not on `PATH`, use `~/.claude/skills/browser-pilot/scripts/pilot`
  (script install) or the full path `pilot setup` printed (plugin install).
