# Security policy

Browser Pilot attaches the browser's debugger to tabs in a signed-in profile and writes what it captures to disk.
The full description of what it can do, how it is contained and how captured data must be handled is in
[docs/security.md](docs/security.md).

## Supported versions

Only the latest version on the default branch receives fixes. There are no maintained release branches.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately to the repository owner: use **Security → Report a vulnerability** on the repository page
where that is enabled, or contact the owner directly. Include:

- what an attacker can do, and what they need in order to do it (a web page, another extension, a local process);
- steps to reproduce, with the browser and its version, the operating system and the commit you tested;
- whether the problem is in the daemon, the extension, the in-page code or the simulation.

Do not include data captured from a real account in a report.

## In scope

- Anything that lets a web page, another browser extension, another user account or another machine send commands
  to the daemon or the extension.
- Anything that lets a request which changes data leave a tab while `pilot guard` or `pilot sim` is on, outside
  the exceptions documented in [docs/security.md](docs/security.md#simulation-guarantees).
- Anything that makes pilot treat a tab the user opened as its own, or close a tab it did not open without
  `--force`, except a tab that was in the "Pilot" tab group when the browser restarted, which is documented as
  pilot's.
- A command given without `--tab` that acts on a tab other than the simulated one while `pilot sim` is on.
- A command given without `--tab` that acts on another tab after the target tab was closed, while the same daemon
  runs and before `pilot use`, `pilot open` or `pilot sim on` named a new one.
- Secrets written to a kit, a log or a simulation record that the documentation says are redacted, and a value
  typed into a field that looks like a password, card, security code, PIN, SSN, government ID, account or routing
  number, secret or token that appears in a walkthrough file, in either the embedded page or a step label.
- A link that `pilot qa` fetches although its address or text is one the documentation says is never fetched.
- A request that changes data leaving a tab during `pilot flow part`, `pilot flow try`, `pilot flow end` (started
  without `--live`) or `pilot flow check`, and a password field's value written into a flow spec.
- A request that changes data reaching the original application during `pilot rl parity` or `pilot rl drift`; a real
  replay (`pilot rl replay` without `--sim`, `pilot rl determinism`) on the origin a task was recorded on under
  `pilot sim`, without `--live`; a captured value other than an enumeration value in `pilot rl seed` output; the
  caller's `AUTH_KEY` sent anywhere other than the app's own address + `/api` on this machine or the `--api` given.
- Captures written outside the folder that ignores itself in version control.

## Out of scope

- Actions by a process already running as the same operating-system user. That is the documented trust boundary.
- A user explicitly allowing a request with `--send-to-server`, or capturing session storage with
  `--with-storage`.
- What a `pilot rl determinism --reset` or `pilot rl replay --reset` command does: it is the user's own shell command.
- The content of a capture itself: a kit is expected to contain what the signed-in page showed.
