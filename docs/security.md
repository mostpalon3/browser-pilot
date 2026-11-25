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
keyboard input in the signed-in session.

It can also open tabs and windows of its own in that profile, and close tabs. A tab it opens has the same signed-in
session as yours. It closes only tabs it opened; closing one of yours takes an explicit `--force`.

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

Consequences worth stating:

- Do not run Browser Pilot on a shared login account.
- A process that can already run as you can already read your browser profile by other means. Browser Pilot does
  not widen that boundary, but it makes driving the profile easy, so keep the extension switched off when you are
  not using it.
- The pairing key exists in two places: `~/.browser-pilot/config.json` and `extension/pilot.config.json` inside
  the repository folder (ignored by git). Do not copy the repository folder to another person with that file in
  it. To rotate the key, in this order: run `pilot stop`, delete both files, run `pilot setup`, and reload the
  extension in every profile.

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
`test/tabs.sh`. The list is forgotten when the browser quits or the extension is reloaded; tabs still open then
count as yours.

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
- any later request that carries an identifier invented by an earlier simulated answer;
- the browser's CORS preflight for a `PUT`, `PATCH` or `DELETE`, so that nothing about a held request leaves the
  tab, not even that it was going to be made.

**Not held**

- Links and other `GET` requests. A "Log out" link is a real navigation.
- The CORS preflight of a `POST` or of a read (`OPTIONS`, with no body and no cookies). The server is asked,
  because a `POST` can be a read and the method alone does not say.
- Anything in other tabs.
- A request you explicitly allow with a `--send-to-server` rule.

**A site's own policies.** Pilot works through the browser's DevTools interface, which sits below the layer
these policies govern, so they neither block it nor are weakened for real traffic.

| Policy | What happens |
|---|---|
| Content-Security-Policy, Trusted Types | They restrict what the page's own scripts may load and do. Code pilot sends through DevTools is not subject to them, and pilot's code uses none of the restricted operations. Reading, driving, cloning and the in-page part of the simulation work on a page with a strict policy. |
| CORS, a server that allows the request | Nothing is changed. |
| CORS, a server that refuses the preflight, for a request that is **answered in the browser** | The page is told yes and gets the simulated answer. The request is never sent, so nothing crosses the origin boundary. The log notes that the real server refuses it. |
| CORS, a server that refuses the preflight, for a request that **would really be sent** | The request is failed in the browser, as the browser itself would have failed it, and is not sent. A server never receives a request it said no to. |
| CORS, an answer without the headers that let the page read it | Unchanged for a real answer: the page cannot read it. An answer given by a rule is one the page can read. |

`test/policy.sh` checks each row against a page with a strict policy and an API that refuses every cross-origin
caller and records every request it receives.

**What pilot does not get around.** Anything a server enforces: sign-in, a CAPTCHA, a bot check, a rate limit, data
the account may not have. It does not hide that a debugger is attached to the tab.

**If the simulation is cut off** by anything other than `pilot sim off`:

| Cause | What happens |
|---|---|
| The daemon is stopped, crashes or is killed | The extension fails every write it was holding and tells each simulated page the simulation ended. The page refuses writes until it is reloaded. |
| Debugging is cancelled from the browser's bar | The extension reloads the tab, so the page cannot act on answers that never came from the server. |
| No command for 60 minutes (`--ttl`) | The simulation ends and the page refuses writes until it is reloaded. |

**At the end**, `pilot sim off` puts back the local storage, session storage and deleted cookies the page changed
while it believed the simulated answers, and reloads the tab onto the live application.

**How this is tested.** `test/sim.sh` walks a checkout against a fixture server that records every non-`GET`
request and every WebSocket frame it receives, and asserts the server received none: for a JSON write, a GraphQL
mutation, a form post, a beacon, a write from a cross-site frame, a WebSocket frame, and writes fired after the
daemon was killed with `kill -9`. A control case without the simulation confirms the same click does reach the
server.

**What that test does not cover** is listed under
[known limitations](limitations.md#simulation). In particular the simulation has not been exercised against a
real payment provider's frame. Use test values, never real card details.

**The simulation needs extension build 0.2.0 or newer** for the extension-side fallback. `pilot sim on` says so
when the loaded build is older; reload the extension once.

## Data at rest

| Data | Where | Sensitivity |
|---|---|---|
| Pairing key | `~/.browser-pilot/config.json`, `extension/pilot.config.json` | Grants control of the paired browser profiles to a local process. Mode 600. |
| Daemon log | `~/.browser-pilot/daemon.log` | Command names, errors and stack traces. Error text can include page addresses and titles. |
| Clone kits and site captures | `<project>/.pilot/` | **Confidential.** Page text, screenshots, API response bodies, the site's scripts. |
| Simulation logs | `<project>/.pilot/sim/`, a kit's `sim/` | Request and answer bodies. Card numbers, security codes and password fields are kept out. |
| Pilot's own tabs | The extension's session storage, in the browser profile | Tab ids, handle numbers and the names given with `--name`. No addresses or page content. Cleared when the browser quits. |
| Saved context | `<project>/.pilot/context/context.json`; outside a project `~/.browser-pilot/context/` | **Private.** Notes; for pages pilot acted on, the address without its query string and the label and locator of each control; the last 60 capture and check commands with their one-line outcome. Mode 600. |
| List of projects with saved context | `~/.browser-pilot/contexts.json` | Folder paths on this machine. |
| Session storage and cookies | A kit's `replay/storage.json`, only with `pilot clone --with-storage` | **As sensitive as a login.** |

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
