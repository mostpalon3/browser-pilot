# Browser Pilot

Browser Pilot lets Claude Code work in **the browser you are already signed into**, and turn what it sees there
into code with measured, checkable fidelity. It consists of seven Claude Code skills, a command-line tool
(`pilot`), a local daemon and a small browser extension.

| | |
|---|---|
| **Version** | 0.5.0 ([changelog](CHANGELOG.md)) |
| **Status** | Pre-1.0. Used in development work; interfaces may still change. |
| **Tested on** | macOS with Brave. Other Chromium browsers are expected to work ([support matrix](docs/limitations.md#support-matrix)). |
| **Requires** | Node.js 20+, a Chromium-based browser (120+), Claude Code for the skills. No other dependencies. |
| **Documentation** | [docs/](docs/README.md) |

## Contents

- [What it does](#what-it-does)
- [Why it exists](#why-it-exists)
- [Quick start](#quick-start)
- [Documentation](#documentation)
- [How it works](#how-it-works)
- [Security and privacy](#security-and-privacy)
- [Limitations](#limitations)
- [Repository layout](#repository-layout)
- [Contributing](#contributing)
- [Licence](#licence)

## What it does

| Capability | Skill | Commands | Result |
|---|---|---|---|
| **Clone a page or a component** | `clone` | `pilot clone`, `pilot query`, `pilot verify`, `pilot contract` | A *clone kit*: an exact static copy, sections with measured styles, design tokens, the accessibility tree, recorded API calls, and a plan for building the page in your codebase's own stack. `pilot query` returns the exact styles of just the elements asked for, so the kit does not have to be read through. A rebuild, or one band of it, is then checked against the kit in numbers. |
| **Scaffold a whole site** | `scaffold` | `pilot site`, `pilot scaffold`, `pilot site verify` | Every route captured, then generated as route files and components from the styles the browser computed, with a coverage report per route. |
| **See screens that cannot be reached for real** | `flow-sim` | `pilot sim on`, `pilot sim rule`, `pilot sim off` | What comes after a payment or a submit, UI behind a plan or role, loading, empty and error states, with nothing that changes data leaving the tab. The flow is also saved as one self-contained HTML file in `~/Downloads/pilot/` that is clicked through like the app: each screen is the real page (its HTML and styles inlined, so it renders and can be scrolled offline), the control used on it, and the requests it set off. |
| **QA a page and fix it** | `QA` | `pilot qa`, `pilot verify`, `pilot flow check` | What is measurably wrong at each width (console errors, failed requests, broken links and images, sideways scrolling, cut or overlapping text, `undefined` on screen, unnamed controls, low contrast) with numbered, boxed screenshots; parity with the original and every flow walked; each defect fixed in the code and proven fixed by the check that found it, then a summary of the fixes. A bug someone describes is reproduced, fixed and re-run the same way. |
| **Capture a form's behaviour and hold a rebuild to it** | `clone` | `pilot flow part`, `pilot flow try`, `pilot flow check` | A *flow spec*, taken from the live form one step at a time without submitting anything: fields and how they nest, what each choice reveals, the exact validation messages, the way through, and the request the submit makes. A rebuild is then checked step by step against it. |
| **Turn the clone into an RL environment** | `rl-env`, `rl-tasks`, `parity` | `pilot rl task`, `pilot rl replay`, `pilot rl parity`, `pilot rl check`, `pilot rl determinism` | A task done once in the browser becomes an instruction, steps, a grader and training data (observation / action pairs); the same task is replayed on the original (every write simulated) and on the clone and compared step by step; the clone is checked for personal data from the capture, links out and words that give it away, seeded with made-up records shaped like the original's, and run several times with a fixed clock to show what is not repeatable. The original is compared with its capture to see what changed since. In a codebase that already is an RL environment it audits instead: what each task changes in the database, whether the environment's own grader tells a done task from an untouched one, and the words its rules forbid. |
| **Drive the browser by itself** | `clone` | `pilot open`, `pilot click`, `pilot close --all` | Tabs of its own in your signed-in browser, as many as the work needs: opened in the background, driven, and closed again. Tabs that a click opens are followed, JavaScript dialogs are answered, files are uploaded, and long forms are filled in, including fields inside a same-origin iframe or a shadow root, date and slider fields, and custom dropdowns. Your own tabs are never closed unless you say so. |

### The clone is held to the original's behaviour, not only its looks

A page can match its original pixel for pixel and still be the wrong form: a rule that was never there, a
message in other words, a field sent to the backend under another name. Looking at a page, or reading its
markup, cannot settle those, so a model fills them in. Browser Pilot does not ask the model to.

`pilot flow` takes a form from the real, signed-in application **one part at a time**. For each step it records
the fields inside their nested groups, changes every choice once to see what it reveals, presses the step's
button with nothing and with wrong values to collect the messages the application really shows, and keeps the
values that got through. The final submit is pressed too, under the simulation: the request is recorded with the
entry each of its values came from, and is never sent. What was not observed is written down as "not known".

The rebuild is then built one part at a time, and `pilot flow check SPEC URL --part N` does the same things to it
and says where it differs:

```
FAIL  part 1  Applicant  ·  fields 6/6 · choices 3/3 · messages 4/6 · way through 8/8
        validation: left empty, "Email": the original says "Enter a valid email address", the rebuild says "Invalid email"
ok    part 2  Household  ·  fields 8/8 · messages 3/3 · way through 12/12
FAIL  request  POST /api/apply
        request: `visits` is "5", the original sends 5
```

Neither a browser-driving assistant nor a test runner gives this. Claude in Chrome can operate the form but keeps
no record to check a rebuild against, and cannot stop the submit at the network. Playwright can stop it and can
replay a script, but in a browser of its own that is not signed in, and the script has to be written by someone
who already knows what the form does. Here the specification comes from the original, and the same procedure
that produced it judges the rebuild.

The same idea scales from a form to a task. `pilot rl task` records a task done once on the original (under the
simulation), and `pilot rl parity` replays it on the original and on the clone and compares every step, including
the requests and their fields and the controls the original keeps disabled; the recorded checks become the task's
grader when the clone is used as an RL environment.

### Measured against Claude in Chrome

Two runs, each on one page with one run per tool, so a strong hint and not proof:

- **Filling in a four-step form** (the fixture of `test/forms.sh`: nested fieldsets, a form in an iframe, a field in
  a shadow root, a dialog form, a file, a date and a slider), then reaching its confirmation a second time without
  the server receiving the submit. Both tools completed both parts, and the server held exactly one request with
  exactly the typed values in each case. Browser Pilot used 99 commands and no screenshots; it held the second
  submit in the browser's network layer. Claude in Chrome used 206 browser operations in 43 tool calls and looked
  at 21 screenshots; it reached the iframe and shadow-root fields by screen position, and stopped the second submit
  by replacing the page's `fetch`, which works for a page that submits with `fetch` and is lost on a reload.
- **Cloning one public pricing page** to hand-editable HTML and CSS, in an evaluation by a reader of this
  repository: both rebuilds were visually indistinguishable from the original; Browser Pilot was slightly more
  exact and used more context. `pilot query`, readable `scaffold --static` output and `verify --clip` are the
  changes made in answer to that run, and have not been measured against it again.

### Clones are written in your stack

A clone is planned for the codebase around the directory you run the command in: its framework, styling system,
component layout, icon system, data layer and rule files. The source site's own stack is used only when asked for
with `--source-stack`.

### Differences are reported as numbers

```
DIFFERENT (rebuild value → value it should have)
  h1 "Build faster" [32,109 1376×50]: font-size 40px → 44px; weight 600 → 700
  section.cards [0,307 1440×336]: padding 70 32 40 32 → 40 32
ACCESSIBILITY: MISSING FROM THE REBUILD (often a <div>/<span> standing in for a real button, link or heading)
  button "Sign in"
```

### It works in tabs of its own

```bash
pilot open https://app.example.com/orders https://app.example.com/invoices --bg    # two tabs of its own: t1, t2
pilot click "text=Export" --tab t1
pilot close --all                                                                   # closes what it opened, never your tabs
```

### It picks up where the last session stopped

```bash
pilot context            # what is already captured, checked and noted here: one short answer, no browser needed
```

Captures, their check results, notes and the controls it has acted on are kept on disk, so a new session does not
spend tokens finding them out again. `pilot context --delete` removes what was saved.

### Simulated answers come from evidence and say so

```
sim #3  POST /api/payments
          not sent, answered here → 200 · sibling: shaped like GET /api/payments/:id, 2 fields taken from the request, new id
          the page read: status, id
          looked for, not in the answer: receipt
```

## Why it exists

| | Claude in Chrome | Playwright / DevTools MCP | Console-paste script | **Browser Pilot** |
|---|---|---|---|---|
| Uses your real, signed-in profile | yes | no (new browser, login often impossible) | yes | **yes** |
| Needs the same Claude account in the browser | yes | no | no | **no** |
| Brave, Chrome, Edge, Arc, several profiles at once | Chrome and Edge are supported; Claude Code also detects the extension in Brave, Arc, Vivaldi and Opera ([Anthropic's documentation](https://code.claude.com/docs/en/chrome)) | separate browser | one tab | **any Chromium browser, several profiles** |
| Survives reloads and navigation | yes | yes | no | **yes** |
| Works on strict-CSP sites | yes | yes | no | **yes** |
| Waits until a click can land (visible, enabled, at rest, not covered) | no | yes | no | **yes** |
| Locators by role, label, placeholder, test id | by description | yes | no | **yes** |
| Uploads, drag and drop, JavaScript dialogs | upload | yes | no | **yes** |
| Shows a pointer where it acts | yes | no | no | **yes** |
| Says what each action changed on screen | screenshot | no | no | **yes** |
| Captures behaviour: menus, carousels, form messages | no | no | no | **yes, and replays them in the rebuild** |
| How a page gets cloned | the model measures elements with its JavaScript tool, a few at a time, and writes the page | same | n/a | **the browser's own data is extracted into a kit on disk, and queried** |
| Holds or answers a request before it leaves the browser | no (requests can be listed, not held; a page script can be patched until the next reload) | route interception, in its own browser | no | **yes: `pilot sim`, `pilot guard`** |
| Fields inside a same-origin iframe or a shadow root | by screen position (not in its page tree, in the run described below) | yes | no | **listed with refs and found by label** |
| Knows if the clone is right | by eye | by eye | n/a | **pixel, per-element, accessibility and behaviour diff** |

The last two rows are the point. A browser already knows every computed style, every CSS rule, every response
body and, when a site publishes source maps, its original source. Browser Pilot takes that out in one pass and
leaves the model only the work that needs judgement.

## Quick start

Install it as a Claude Code plugin, from your organisation's plugin library or from this repository:

```bash
claude plugin marketplace add mostpalon3/browser-pilot
claude plugin install pilot@browser-pilot
```

and ask Claude to set up Browser Pilot. Inside Claude Code the same is `/plugin marketplace add
mostpalon3/browser-pilot` and `/plugin install pilot@browser-pilot`, or just ask: *"install the Browser Pilot plugin
from github.com/mostpalon3/browser-pilot"*. Teams can enable it in `.claude/settings.json`
([installation](docs/installation.md#1-get-the-code)). Or install it with the script:

```bash
git clone https://github.com/mostpalon3/browser-pilot.git ~/browser-pilot
cd ~/browser-pilot
./install.sh
```

Then, once per browser profile: open `brave://extensions` (or `chrome://extensions`), switch on **Developer
mode**, choose **Load unpacked** and select the folder setup printed: `~/.browser-pilot/extension` for the plugin,
the repository's `extension/` folder for the script.

```bash
pilot status             # shows the daemon and the connected browser
pilot clone --reload     # the tab you are looking at → a clone kit
```

In Claude Code, ask for what you want: *"clone this page into the app"*, *"scaffold the whole site that is open in
my browser"*, *"show me what happens after payment without paying"*, *"make this clone into an RL environment"*.

Full instructions, configuration, updating and uninstalling: [docs/installation.md](docs/installation.md).

## Documentation

| Document | Contents |
|---|---|
| [Installation](docs/installation.md) | Install, configure, update, uninstall |
| [Getting started](docs/getting-started.md) | Each capability once, in fifteen minutes |
| [User guide](docs/user-guide.md) | Concepts and the workflows |
| [Command reference](references/commands.md) | Every command and flag |
| [Clone kit anatomy](references/cloning.md) | Every file in a kit |
| [Security and privacy](docs/security.md) | What the tool can touch, how it is contained, handling captured data |
| [Support matrix and known limitations](docs/limitations.md) | Where it is tested, what it cannot do |
| [Troubleshooting](docs/troubleshooting.md) | Symptoms and fixes |
| [Architecture](docs/architecture.md) | Processes, protocol, source map |
| [Contributing](CONTRIBUTING.md) | Development instance, tests, releases |
| [Changelog](CHANGELOG.md) | What changed between versions |

## How it works

```
 Claude Code ──► pilot (CLI) ──► daemon on 127.0.0.1 ◄── long-poll ── extension (in your browser profile)
                                   clone / verify / generate / simulate     chrome.debugger → DevTools protocol
```

- The extension only connects *out* to `127.0.0.1` and relays DevTools protocol commands for tabs the daemon asks
  for. All logic lives in the daemon.
- The two sides are paired by a key generated on your machine. Each proves it holds the key with an HMAC
  challenge; the key is never transmitted.
- The page does not have to be visible. Background tabs, minimised windows and unloaded tabs are captured and
  driven as if they were on screen.
- There are no third-party dependencies and no build step.

Details: [docs/architecture.md](docs/architecture.md).

## Security and privacy

Browser Pilot attaches the browser's debugger to tabs in a signed-in profile. In short:

- Everything runs locally. The daemon listens on `127.0.0.1` only; there is no telemetry and no remote service.
- Web pages, other extensions, other users and other machines cannot send it commands. A process running as the
  same operating-system user can: that is the trust boundary.
- Clicks and keystrokes are real input in your real session. `pilot guard on` and `pilot sim on` stop requests that
  change data from leaving a tab, and fail closed if the tool stops unexpectedly.
- A capture contains what the signed-in page showed. Captures are written to `.pilot/`, which ignores itself in
  git. Treat them as confidential and remove personal data (`pilot scrub`) before any of it becomes code.
- Use it only on applications you own or are authorised to reproduce.

Read [docs/security.md](docs/security.md) before using it on an account that matters. To report a vulnerability
see [SECURITY.md](SECURITY.md).

## Limitations

- Tested on macOS with Brave only. Windows is not supported.
- The extension is loaded unpacked by each user; it is not in an extension store.
- Code generation targets Next.js and React; other codebases get exact static HTML and CSS to port from.
- Closed shadow roots and cross-origin iframes are not captured into a kit (driving reads them through DevTools and
  acts on them by position); canvases are frozen as images.
- Driving covers clicks, typing, keys, scrolling, file inputs, drag and drop and JavaScript dialogs. Browser
  permission prompts and downloads are not handled.
- The simulation cannot produce what only the server has: a page the server renders after a form post, or data the
  server refuses to the account.

The full list, including what has been built but not yet exercised:
[docs/limitations.md](docs/limitations.md).

## Repository layout

```
README.md  CHANGELOG.md  CONTRIBUTING.md  SECURITY.md  CLAUDE.md
docs/                   documentation for people
SKILL.md                the clone skill (instructions Claude Code loads)
skills/site-scaffold/   the scaffold skill (a whole site)
skills/flow-sim/        the flow-sim skill (simulation)
skills/qa/              the QA skill (check a page, fix it, prove it)
skills/rl-env/          the rl-env skill (a clone made into an RL environment: seed, readiness, determinism)
skills/rl-tasks/        the rl-tasks skill (tasks, graders and training data from one demonstration)
skills/parity/          the parity skill (the clone behaves like the original; states; drift)
references/             command reference, kit anatomy, notes for reference-clone environment repositories
scripts/pilot           CLI entry point
install.sh              runs `pilot setup`
.claude-plugin/         plugin manifest and marketplace, for installing as a Claude Code plugin
extension/              Manifest V3 extension (service worker and popup)
src/                    daemon, browser bridge, clone pipeline, verification, code generation, simulation
src/page/               code injected into pages
test/                   fixture site and the test scripts
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Two rules matter most: never develop against your own signed-in browser
(use an isolated instance), and document every change in the same change.

## Licence

MIT: see [LICENSE](LICENSE). The licence covers the code and documentation in this repository, not the pages, data
or captures you make with it; what you may do with those depends on the sites they come from.
