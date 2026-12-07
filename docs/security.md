# Security and privacy

Browser Pilot attaches the browser's debugger to tabs in a signed-in profile. That is a powerful capability, and
this page states plainly what it can do, how it is contained, what data it writes to disk, and what the
simulation does and does not guarantee. Read it before using the tool on an account that matters, and before
rolling it out to a team.

To report a vulnerability, see [SECURITY.md](../SECURITY.md).

- [Summary](#summary)
- [What the tool can do](#what-the-tool-can-do)
- [Threat model](#threat-model)
- [Extension permissions](#extension-permissions)
- [Controls available to the user](#controls-available-to-the-user)
- [Simulation guarantees](#simulation-guarantees)
- [Data at rest](#data-at-rest)
- [Acceptable use](#acceptable-use)
- [Checklist for a team roll-out](#checklist-for-a-team-roll-out)

## Summary

- Everything runs on the user's machine. The daemon listens on `127.0.0.1` only. There is no telemetry, no account
  and no remote service; the tool's own code contacts no outside host.
- The extension and the daemon authenticate each other with a key generated on the machine. The key is never
  transmitted. Web pages cannot reach the daemon.
- Whoever can run commands as the operating-system user can drive the browser profile through this tool. The
  trust boundary is the user account.
- Captures contain what the signed-in page showed. They are written to a folder that ignores itself in git, and
  must be treated as confidential.

## What the tool can do

While a tab is attached, the daemon can do in that tab what a person with the browser's developer tools open can
do: read the page and its network traffic, read cookies, run script, take screenshots, and send real mouse and
keyboard input in the signed-in session. That includes frames of other sites inside the page (a payment form, a
partner widget): the developer tools attach to them as targets of their own, and `pilot snap` / `pilot find` read
their text and controls there (a script, run in the frame, that only reads). The simulation already attached to them
to hold their requests.

It can also open tabs and windows of its own in that profile, and close tabs. A tab it opens has the same signed-in
session as yours. It closes only tabs it opened; closing one of yours takes an explicit `--force`.

`pilot qa` fetches up to 40 links of the checked page's own site (GET, from inside the page, with its session) to
find broken ones. A link whose address or text looks like log out, sign out, delete, remove, unsubscribe,
deactivate, revoke, disconnect, cancel, confirm, approve, reject or reset, or that carries `token=`, `action=` or
`/api/`, is never fetched; `--links 0` fetches none. A GET that a site wrongly uses to change data could still be
one of the others: point `pilot qa` at your own app, not at an account whose data must not change.
`test/qa.sh` checks that a "Log out" link is skipped.

`pilot rl` (building an RL environment from a clone) reaches the original application in three ways, each held to
the same rules as above:

- `pilot rl parity` replays a recorded task on the original with every write held in the browser, as `pilot sim on`
  does, in a background tab of pilot's own. It cannot be turned off for the original's side. `test/rl.sh` checks
  that the fixture original received nothing during parity.
- `pilot rl drift` opens each captured page of the original again with the write guard on: reads go out as the page
  makes them, writes are answered locally. `test/rl.sh` checks that nothing was written.
- `pilot rl replay` and `pilot rl determinism` do a task's steps for real on the address they are given, unless
  `--sim` (replay) holds the writes. A task recorded under `pilot sim` on an origin is refused for real replay on that
  same origin unless `--sim` or `--live` is given (`test/rl.sh` checks the refusal). Point them at the clone.
- `pilot rl check` and `pilot rl consistency` crawl the address they are given by its same-origin links, opening
  each as a page; links that look like log out, delete and the others `pilot qa` never fetches are not followed.

`pilot rl determinism --reset CMD` (and `pilot rl replay --reset CMD`) runs `CMD` with `/bin/sh` in the project
folder, as the user, before every run. It is a command the user or the skill chose; pilot does not inspect it. In a
repository that already is an RL environment it suggests the repository's own reset script but never runs it unless
it is given as `--reset`, because that script wipes the local database.

In such a repository, `pilot rl` also reads the backend's whole database export (`GET /api/v2/state`), its API
documentation (`GET /api/openapi.json`) and calls its grader (`POST /api/grade`, which only reads). It asks only the
app's own address + `/api`, and only for an address on this machine (`localhost`, `127.0.0.1`, `[::1]`, `*.localhost`,
`*.test`) unless `--api` names another. The key for those endpoints is the caller's `AUTH_KEY`: the CLI passes it to
the daemon for `pilot rl` commands only, it is not written to disk, and it is sent only to those addresses.

It is driven by commands, and in normal use the commands come from Claude Code following the installed skills.
The skills tell the model to ask before anything that submits, buys, sends or deletes. **That rule is guidance to
a model, not a technical control.** The technical controls are listed under
[Controls available to the user](#controls-available-to-the-user).

## Threat model

| Actor | Can it control the browser through Browser Pilot? | Why |
|---|---|---|
| A web page, including a malicious one | No | The daemon rejects requests whose `Host` is not loopback, rejects any request with an `Origin` header on the command endpoints, and requires the key. The extension endpoints require a `chrome-extension://` origin, which a page cannot send, and then an HMAC proof of the key. |
| Another machine on the network | No | The daemon binds to `127.0.0.1` only. |
| Another browser extension | No | It can reach the pairing endpoint but cannot compute the proof without the key. |
| Another user account on the same machine | No | The key files are mode 600. |
| A process running as the same user | **Yes** | It can read `~/.browser-pilot/config.json` and call the daemon. This is the trust boundary, the same as for any local developer tool that holds credentials. |
| Anyone with write access to the repository folder | **Yes** | The browser loads the extension from that folder and the daemon runs the code in it. Install only from a source you trust, and review changes before `git pull`. |
| Whoever can publish a new version of the plugin | **Yes**, in a plugin install | Claude Code installs the new version, the next `pilot` command runs it and copies its extension files into `~/.browser-pilot/extension`, and the browser runs them after the next reload of the extension. Install the plugin only from your organisation's library or a repository you trust. |

Consequences worth stating:

- Do not run Browser Pilot on a shared login account.
- A process that can already run as you can already read your browser profile by other means. Browser Pilot does
  not widen that boundary, but it makes driving the profile easy, so keep the extension switched off when you are
  not using it.
- The pairing key exists in two places: `~/.browser-pilot/config.json`, and `pilot.config.json` in the folder the
  browser loads the extension from: `extension/` inside the repository folder (ignored by git) in a script install,
  `~/.browser-pilot/extension/` in a plugin install. Do not copy the repository folder to another person with that
  file in it. The folder of an installed plugin never holds the key. To rotate the key, in this order: run
  `pilot stop`, delete both files, run `pilot setup`, and reload the extension in every profile.

### Pairing protocol

1. The extension sends a random nonce. The daemon returns `HMAC-SHA256(key, "srv:" + nonce)` and a random
   challenge.
2. The extension verifies that value, which proves the daemon holds the key, and from then on sends
   `HMAC-SHA256(key, "ext:" + challenge)` with every request.
3. The daemon compares that value in constant time. A new challenge is issued on every reconnect.

The CLI authenticates to the daemon by sending the key in a header over the loopback interface.

## Extension permissions

| Permission | Used for |
|---|---|
| `debugger` | Attaching the DevTools protocol to a tab. Everything the tool reads or does in a page goes through this. |
| `tabs` | Listing tabs, finding the active one, opening, reloading and closing tabs. |
| `tabGroups` | Showing the tabs pilot opened as one tab group named "Pilot", so they can be told from yours at a glance. |
| Host access to all sites | Downloading a page's assets (images, fonts, stylesheets) with the profile's own session, so that a mirror is complete. |
| `storage` | Remembering the on/off switch, the profile's name, a random browser id and when the browser was last focused. For the browser session only: the ids of the tabs pilot opened, with their handles and names, and the pinned tab. |
| `alarms` | Waking the service worker every 30 seconds so that it reconnects after the browser stops it. |

The extension accepts six kinds of command from the daemon and nothing else: a DevTools protocol call for a tab,
one of a fixed list of `tabs.*` and `windows.*` calls, a download of a URL, detach, keeping the list of pilot's own
tabs, and putting tabs into the "Pilot" tab group. It has no content scripts.

Within a tab, the drive commands (`snap`, `click`, `type`, `fill` and the others) read and act on the page and on
the iframes of the page's own origin inside it: what a person using that tab could see and fill in. The content of
a frame from another site is not read by them. Nothing about this is new access for the extension: the debugger
permission above already covers the whole tab.

While pilot is attached to at least one tab, the extension tells the daemon when a tab is created: its id, its
window and the tab the browser considers its opener, not its address. The daemon uses this to find tabs that a page
it is driving opened, and discards the rest. Nothing is reported while pilot is attached to nothing.
All code that runs in a page is sent by the daemon, with one exception: when the daemon disappears during a
simulation, the extension itself tells the page that the simulation has ended.

## Controls available to the user

| Control | Effect |
|---|---|
| The browser's debugging bar | Shown by the browser whenever a tab is attached. Its **Cancel** button detaches at once. |
| Popup → **Allow Claude to connect** | Off: the extension disconnects and releases every tab. Nothing can reach that profile until it is switched on again. |
| Popup → **Release tabs**, or `pilot detach` | Releases every attached tab. |
| `pilot stop` | Stops the daemon. It also exits by itself after two idle hours. |
| `pilot close --all` | Closes every tab pilot opened, and none of yours. `pilot tabs --mine` lists them first. |
| `pilot guard on` | For one tab: reads pass, anything that would change data gets a local `200 {}` and is logged. |
| `pilot sim on` | For one tab: the stronger form of the guard. See the next section. |
| A dedicated browser profile | Load the extension only in a profile used for capture work, signed into only the applications being captured. |

**Which tabs count as pilot's own.** A tab `pilot open` made, a capture's working tab, and a tab opened by a page
at a moment when a pilot command was acting on that page (or by a page in a tab that is already pilot's own). A tab
you open yourself is not taken over, including one you open while a tab of pilot's is in front. This is checked by
`test/tabs.sh`. The list lasts for the browser session. After the browser restarts or the extension is reloaded,
the tabs still in the "Pilot" tab group are pilot's again (taken back once, the first time pilot lists its tabs),
because the browser restores the group with them; every other tab still open counts as yours. So a tab of yours that
you moved into the Pilot group, or that the browser put there because you opened it from one of pilot's tabs, is
pilot's after a restart and `pilot close --all` closes it.

**A closed working tab does not hand commands to yours.** When the tab pilot was working in (the one `pilot open` or
`pilot use` chose) is closed, pilot does not carry on in whatever tab is in front, which is often one of your own
signed-in tabs: commands that name no tab are refused until one is named (`--tab`, `pilot use`, `pilot open`).
`pilot use active` is the explicit way to have it drive the tab in front. This is kept in the daemon's memory, so a
restart of the daemon forgets it. Checked by `test/tabs.sh`.

**Dialogs.** A `confirm` or `prompt` raised by a pilot command is answered with Cancel, the answer that changes
nothing, unless `pilot dialog accept` was given for it. A dialog that comes up while no command is running is left
on screen for you.

Automatic passes (`pilot site`, `pilot crawl`, `pilot explore`) switch the write guard on by themselves, only
click controls that reveal UI, and never click controls labelled delete, pay, send or log out. Under a simulation,
`pilot explore --writes` does click submit, save, pay and delete controls, because their requests are held; it
still never clicks log out, switch account, delete account, deactivate, revoke, disconnect or clear data.

## Simulation guarantees

`pilot sim on` exists so that a flow can be followed past a step that must not really happen. Its central claim is
that nothing which changes data leaves the tab. The exact scope of that claim:

**Held and answered in the browser**

- `POST`, `PUT`, `PATCH` and `DELETE` requests, GraphQL mutations, form posts and beacons;
- from the page, from frames of other sites inside it (for example a payment provider's frame) and from workers;
- WebSocket and data-channel frames, except keep-alives and subscriptions;
- any later request that carries an identifier invented by an earlier simulated answer.

**Not held**

- Links and other `GET` requests. A "Log out" link is a real navigation.
- CORS preflight requests (`OPTIONS`, with no body and no cookies). Rules leave them alone unless a rule names
  `OPTIONS`.
- Anything in other tabs. While the simulation is on, its tab stays pilot's target: when you open or switch to
  another tab, pilot's commands still go to the simulated one. Only `--tab` sends a command elsewhere.
- A request you explicitly allow with a `--send-to-server` rule.

**If the simulation is cut off** by anything other than `pilot sim off`:

| Cause | What happens |
|---|---|
| The daemon is stopped, crashes or is killed | The extension fails every write it was holding and tells each simulated page the simulation ended. The page refuses writes until it is reloaded. |
| Debugging is cancelled from the browser's bar | The extension reloads the tab, so the page cannot act on answers that never came from the server. |
| No command for 60 minutes (`--ttl`) | The simulation ends and the page refuses writes until it is reloaded. |

**At the end**, `pilot sim off` puts back the local storage, session storage and deleted cookies the page changed
while it believed the simulated answers, and reloads the tab onto the live application. If a `--send-to-server`
rule let a request through, the storage is left as the page changed it, because that request may have changed
something real; `pilot sim off --restore` puts it back anyway, for when what was sent only read. A page that left
its site meanwhile (an app that went to its sign-in page) is first taken back to the address the simulation began
on, because a site's storage can only be put back from that site.

**Sign-in upkeep** (a write to an address with `oauth`, `token`, `refresh`, `session`, `auth`, `login`, `csrf` or
`keep-alive` in its path) with no recorded answer and no rule is not answered with a made-up body, which an app takes
for a broken token and signs out over. It fails as a network error instead. It is still not sent. `test/sim.sh`
checks both.

**How this is tested.** `test/sim.sh` walks a checkout against a fixture server that records every non-`GET`
request and every WebSocket frame it receives, and asserts the server received none: for a JSON write, a GraphQL
mutation, a form post, a beacon, a write from a cross-site frame, a WebSocket frame, and writes fired after the
daemon was killed with `kill -9`. A control case without the simulation confirms the same click does reach the
server. It also checks that a rule's answer reaches a cross-origin request without that request being sent, and
that commands stay on the simulated tab while another tab is in front.

**What that test does not cover** is listed under
[known limitations](limitations.md#simulation). In particular the simulation has not been exercised against a
real payment provider's frame. Use test values, never real card details.

**The simulation needs extension build 0.2.0 or newer** for the extension-side fallback. `pilot sim on` says so
when the loaded build is older; reload the extension once.

## Data at rest

| Data | Where | Sensitivity |
|---|---|---|
| Pairing key | `~/.browser-pilot/config.json`, and `extension/pilot.config.json` (script install) or `~/.browser-pilot/extension/pilot.config.json` (plugin install) | Grants control of the paired browser profiles to a local process. Mode 600. |
| Daemon log | `~/.browser-pilot/daemon.log` | Command names, errors and stack traces. Error text can include page addresses and titles. |
| Clone kits and site captures | `<project>/.pilot/` | **Confidential.** Page text, screenshots, API response bodies, the site's scripts. |
| Flow specs | `<project>/.pilot/flowspecs/` | **Confidential.** The labels and choices of a form, its validation messages, **the values that were entered while capturing it** (a password field's value is not kept), the body of the request its submit made, and copies of files that were attached (up to 2 MB each). Capture with test values. |
| Simulation logs | `<project>/.pilot/sim/`, a kit's `sim/` | Request and answer bodies. Card numbers, security codes and password fields are kept out. |
| Walkthroughs | `~/Downloads/pilot/` (or `BROWSER_PILOT_DOWNLOADS`) | **Confidential.** Every screen of a simulated flow in the signed-in account, embedded as the page's own HTML with its styles, images, fonts and child frames inlined (a screen that could not be serialized falls back to a screenshot); the labels of the controls used; and each step's request addresses and how they were answered (no bodies). A value typed into a field that looks like a password, card, security code, expiry, one-time code, PIN, SSN or social security, government ID, tax ID, national ID, passport, licence, IBAN, account or routing number, secret or token, and values made only of 12 or more digits, is blanked in the embedded page and written as dots in the label. The page's own prefilled content (names, addresses, and any other value already on screen) is embedded as it stood, and because each screen is the real DOM it is machine-readable, not only visible. Outside the project, so `.pilot/.gitignore` does not cover it. |
| QA reports | `<project>/.pilot/qa/` | **Confidential** when the page is a signed-in one: full-page screenshots, console messages, request and link addresses. |
| RL tasks | `<project>/.pilot/rl/tasks/` | **Confidential** when recorded on a signed-in page: a screenshot and the page's text before every step, the values typed (not into password, card, security code, one-time code, PIN or token fields: those are kept as `secret` with no value), and the bodies of the requests the task sent (secrets redacted). `pilot rl export` copies the page text and the screenshot paths into `datasets/`. Record what is meant to leave the machine on the clone. |
| RL reports and runs | `<project>/.pilot/rl/reports/`, `runs/` | What the checked pages showed: `pilot rl check` quotes the personal values it found and where; replays keep each step's texts and the final screenshot. |
| Database changes | `<project>/.pilot/rl/tasks/<task>/state-diff.json`, and the state checks in `task.json` / `grader.json` | Rows of the local environment's database that a recorded task added, changed or removed, whole. Its data is the environment's seed data, not a real account's, unless the environment was seeded from one. |
| Seed data | `<project>/.pilot/rl/seed/` | Made-up records. Taken from the capture: field names, types, formats, number ranges and enumeration values; an enumeration that holds the signed-in account's own values or an email is not copied. `test/rl.sh` checks that no captured name or email is in the output. |
| Pilot's own tabs | The extension's session storage, in the browser profile | Tab ids, handle numbers and the names given with `--name`. No addresses or page content. Cleared when the browser quits. |
| Saved context | `<project>/.pilot/context/context.json`; outside a project `~/.browser-pilot/context/` | **Private.** Notes; for pages pilot acted on, the address without its query string and the label and locator of each control; the last 60 capture and check commands with their one-line outcome. Mode 600. |
| List of projects with saved context | `~/.browser-pilot/contexts.json` | Folder paths on this machine. |
| Session storage and cookies | A kit's `replay/storage.json`, only with `pilot clone --with-storage` | **As sensitive as a login.** |

`pilot flow` presses a form's buttons with empty and wrong values and then its submit. It refuses to start unless
the simulation or the write guard holds the tab's writes (`--live` overrides this, for a form that is yours to
submit), and `pilot flow check` always runs the rebuild under the write guard. `test/flow.sh` asserts that the
fixture's server received nothing during a capture and seven checks.

What saved context never contains: text typed into a page (passwords included), the query string of an address,
response bodies, cookies or tokens. What it can contain: the labels of controls and the wording of notes, which can
name people or accounts. `pilot context off` stops saving for a project, `BROWSER_PILOT_NO_CONTEXT=1` in the
daemon's environment stops it everywhere, and `pilot context --delete` (`--all` for every project) removes what was
saved. `test/context.sh` checks that typed text, a password and a query string are not in the store file, that
`off` stops saving, and that `--delete` removes the store and leaves a capture alone.

What is redacted when a kit is written: cookie and authorisation headers, API-key and CSRF headers, and body
fields whose names look like a password, secret, token, API key, credential, social-security number, card number,
security code or one-time code. What is **not** redacted: the content of the page and the bodies of API
responses. A capture of an account page contains that account's data.

Handling rules:

- `.pilot/` contains a `.gitignore` that ignores everything in it. Do not remove it, and do not move captures into
  a tracked folder.
- Run `pilot scrub KIT --find`, fill in the replacement map and run `pilot scrub KIT --map FILE` before any text
  from a capture becomes source code. Photographs of real people are not replaced by this.
- Captured names, identifiers, addresses and tokens do not go into code, seeds, fixtures, tests or documentation.
- Delete captures when the work that needed them is done, and the saved context with them
  (`pilot context --delete`).

## Acceptable use

Browser Pilot copies what an application looks like and how it behaves. Use it only on applications you own or
are authorised to reproduce, with accounts you are authorised to use, and within the terms those applications are
offered under. Capturing a signed-in session captures personal data; the organisation's own rules for handling
such data apply to every kit.

## Checklist for a team roll-out

- [ ] The repository source has been reviewed, and updates are reviewed before they are pulled.
- [ ] Use of a debugger-attached extension on work accounts is permitted by the organisation's security policy.
- [ ] Each person uses a dedicated browser profile for capture work.
- [ ] The extension's switch is off when the tool is not in use.
- [ ] Projects that receive captures keep `.pilot/` out of version control, backups that leave the machine, and
      shared drives.
- [ ] A scrub step is part of every workflow that turns a capture into code.
- [ ] `--with-storage` and `--send-to-server` are used only with a stated reason.
- [ ] Captures and saved context are deleted when a project ends.
