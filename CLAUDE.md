# Browser Pilot: instructions for Claude

Browser Pilot is seven Claude Code skills, the `pilot` CLI, a local daemon and a browser extension. Start with
[docs/architecture.md](docs/architecture.md) for how it fits together and [CONTRIBUTING.md](CONTRIBUTING.md) for
the ground rules (no third-party dependencies, never develop against the user's own browser, no captured data in
the repository, fail closed).

## Documentation rule

**Every change to this repository is documented in the same change.** Work is not finished, and must not be
reported as finished, until the documentation describes the behaviour as it now is. This applies to every change:
features, fixes, flags, defaults, output text, error messages, tests, file locations and removals.

### What to update

| When you change | Update |
|---|---|
| Anything at all | An entry under `Unreleased` in `CHANGELOG.md` |
| A command, flag, default or output format | `references/commands.md`, the `HELP` text in `src/cli.mjs`, the skill that teaches it, and `docs/user-guide.md` when a workflow changes |
| What a kit, a site capture or a state contains | `references/cloning.md` |
| What `pilot rl` writes (tasks, graders, runs, reports, seed data, datasets) | `references/rl-environment.md` |
| How Claude should work with the tool (method, order, rules) | `SKILL.md`, `skills/site-scaffold/SKILL.md`, `skills/flow-sim/SKILL.md`, `skills/qa/SKILL.md`, `skills/rl-env/SKILL.md`, `skills/rl-tasks/SKILL.md` or `skills/parity/SKILL.md` |
| Installation, setup, configuration, environment variables, file locations | `docs/installation.md`, and the quick start in `README.md` |
| Processes, protocol, pairing, lifetimes, a module's responsibility; a new or removed source file | `docs/architecture.md` (including its source map) and the header comment of the file |
| What the tool can reach, extension permissions, redaction, guard or simulation guarantees, data written to disk | `docs/security.md`, and the scope in `SECURITY.md` |
| A new limitation, a newly supported platform, anything built but not yet exercised | `docs/limitations.md` |
| A new error message or failure mode | `docs/troubleshooting.md` |
| Tests | The test table in `CONTRIBUTING.md` and "What is verified automatically" in `docs/limitations.md` |
| Anything under `extension/` | `version` in `extension/manifest.json`, and "Reload the extension" on the changelog entry |
| A capability or its headline behaviour | `README.md` |
| A new document | A row in `docs/README.md` and in the documentation table of `README.md` |

### How to write it

- **Verify before writing.** Every statement in the documentation is checked against the code or against a run.
  Do not write a number that was not measured, an output that was not produced, or a behaviour that was assumed.
- **Say what is not tested.** If something was built and not exercised, list it under "Not yet exercised" in
  `docs/limitations.md` and say so in the final report.
- **Correct, do not append.** When behaviour changes or is removed, search the repository for the command, flag
  or term and fix every place that describes the old behaviour.
- **No captured data.** Nothing from a real signed-in session appears in documentation or examples: no real
  names, account details, identifiers, addresses or application content. Examples use invented values.
- **Write for the reader who has to act.** Plain language, the outcome first, the same terms as the rest of the
  documentation (`KIT`, `SITE`, `REF`, clone kit, site capture, target codebase), British spelling as in the
  existing files.
- **Keep the two audiences apart.** `docs/` is for people. `SKILL.md` files and `references/` are loaded by
  Claude and stay precise about method; do not move or rename them, because the skills link to them by path.

### Before reporting a change as done

1. The tests relevant to the change were run, and their result is stated.
2. Every row of the table above that applies has been updated.
3. `CHANGELOG.md` has the entry.
4. The final report lists the documentation files that were changed.
