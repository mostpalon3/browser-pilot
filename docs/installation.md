# Installation

This page covers installing Browser Pilot on a workstation, checking that it works, configuring it, updating it and
removing it. For a first walk through the features, continue with [Getting started](getting-started.md).

## Requirements

| Requirement | Detail |
|---|---|
| Node.js | Version 20 or newer. Browser Pilot installs no npm packages. |
| Browser | A Chromium-based browser, version 120 or newer, that can load an unpacked extension: Brave, Chrome, Edge, Arc. |
| Claude Code | Needed to use the three skills. The `pilot` command works without it. |
| Git | To fetch and update the repository. |
| Operating system | macOS is the tested platform. See the [support matrix](limitations.md#support-matrix). |

## Install

### 1. Get the code

```bash
git clone https://github.com/mostpalon3/browser-pilot.git ~/browser-pilot
cd ~/browser-pilot
```

If the repository is private you need read access to it first.

The folder you clone into **is** the installation. The skills and the `pilot` command are symbolic links into it,
and the browser loads the extension from it. Do not delete it. To move it, [uninstall](#uninstall) first, move the
folder, then install again.

### 2. Run the installer

```bash
./install.sh            # the same as: node bin/pilot setup
```

The installer:

1. generates a pairing key and stores it, with the port, in `~/.browser-pilot/config.json` (readable by your user
   only), and writes the copy the extension reads to `extension/pilot.config.json` (ignored by git);
2. links the skills `browser-pilot`, `site-scaffold` and `flow-sim` into `~/.claude/skills/`;
3. links the `pilot` command into `~/.local/bin/` (creating the folder if needed), and says so when that folder is
   not on your `PATH`;
4. starts the local daemon and prints the one step that is left.

Expected output on a machine with no browser connected yet:

```
paired   key stored in /Users/you/.browser-pilot/config.json (this Mac only, mode 600)
skill    /browser-pilot linked at /Users/you/.claude/skills/browser-pilot
skill    /site-scaffold linked at /Users/you/.claude/skills/site-scaffold
skill    /flow-sim linked at /Users/you/.claude/skills/flow-sim
command  /Users/you/.local/bin/pilot

One step left, once per browser profile (about 30 seconds):
  1. In Brave/Chrome open   brave://extensions   or   chrome://extensions
  2. Switch on "Developer mode" (top right)
  3. Click "Load unpacked" and choose this folder:
       /Users/you/browser-pilot/extension
```

A line that reads `NOT linked: … already points elsewhere` means a skill of that name is already installed from
another folder. Remove the old link and run the installer again.

### 3. Load the extension

Do this once in every browser profile you want to use:

1. Open `brave://extensions` (or `chrome://extensions`, `edge://extensions`).
2. Switch on **Developer mode**.
3. Choose **Load unpacked** and select the `extension/` folder of the repository.

The extension connects to the daemon by itself within a few seconds. Its toolbar popup shows the state and has
three controls: an **Allow Claude to connect** switch, a **Name** for the profile, and **Release tabs**.

### 4. Check the installation

```bash
pilot status
```

```
daemon   running on 127.0.0.1:17373 (pid 4242, up 12s)
browser  b1  Brave 156  (8 tabs, via extension)
  active 1234567  Page title  https://app.example.com/dashboard
```

A `browser` line means the installation is complete. If it reports that no browser is connected, see
[Troubleshooting](troubleshooting.md#no-browser-is-connected).

In Claude Code, start a new session. The skills `browser-pilot`, `site-scaffold` and `flow-sim` are listed, and
Claude uses them when you ask for something they cover ("clone this page into the app").

## The `pilot` command is not found

The installer links `pilot` into `~/.local/bin/`, creating that folder if needed, but cannot put the folder on your
`PATH`; its output says when it is not there. Add it and open a new shell:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
```

or call the command by its full path: `~/.claude/skills/browser-pilot/bin/pilot`. The skills know this path and
use it when `pilot` is not on `PATH`.

In a script, do not keep a command with spaces in a variable and run it as `$P status`: zsh does not split a
variable into words, so it looks for a program called `node /path/to/bin/pilot`. Use a function or an alias:

```bash
pilot() { "$HOME/.claude/skills/browser-pilot/bin/pilot" "$@"; }
```

## Several browsers or profiles

Load the extension in each profile. Give each one a name in the popup (for example "Office", "Personal"); the name
appears in `pilot status`.

Commands act on the active tab of the browser you used most recently. To choose explicitly:

```bash
pilot status                       # lists browsers as b1, b2, …
pilot tabs                         # tabs of every connected browser
pilot clone --browser office       # by name, or --browser b2
pilot clone --tab "invoices"       # by tab id, or part of a title or URL
pilot use TAB                      # pin a tab as the target; `pilot use active` unpins
```

## Configuration

Browser Pilot works without configuration. These are the files and settings that exist.

| File | Contents |
|---|---|
| `~/.browser-pilot/config.json` | `port` (default `17373`) and `token` (the pairing key). File mode 600. |
| `~/.browser-pilot/daemon.log` | Output of the daemon. Emptied when the daemon starts and the file is larger than 5 MB. |
| `<repository>/extension/pilot.config.json` | The copy of port and key that the extension reads. Ignored by git. Rewritten by any `pilot` command when it differs from the config. |
| `<project>/.pilot/context/context.json` | What pilot saved about that project for later sessions: notes, known controls, a log. See [Saved context](user-guide.md#saved-context-picking-up-where-the-last-session-stopped). |
| `~/.browser-pilot/contexts.json`, `~/.browser-pilot/context/` | The list of projects that have saved context; the store used outside a project. |

| Environment variable | Effect |
|---|---|
| `BROWSER_PILOT_PORT` | Port the daemon listens on. Written into the config when set. |
| `BROWSER_PILOT_HOME` | A different home folder. This creates an isolated instance with its own key, port, daemon and its own copy of the extension in `$BROWSER_PILOT_HOME/extension`. Used by the tests. |
| `BROWSER_PILOT_IDLE_MIN` | Minutes without a command before the daemon exits. Default `120`. |
| `BROWSER_PILOT_DEBUG` | When set, errors include stack traces. |
| `BROWSER_PILOT_NO_CONTEXT` | When set in the environment the daemon starts in, nothing is saved to the context store. |
| `PILOT_TAB`, `PILOT_BROWSER` | Read by each `pilot` command: the default target tab and browser for that shell. |
| `BROWSER_PILOT_CDP` | A port or endpoint of a browser started with `--remote-debugging-port`, connected when the daemon starts. |

To change the port, in this order: run `pilot stop`, set `"port"` in `~/.browser-pilot/config.json`, run
`pilot setup`, then reload the extension on the extensions page.

### Without the extension

A browser started with `--remote-debugging-port=9222` can be driven directly:

```bash
pilot connect 9222
```

This is how headless and automated setups work. It does not reach your normal signed-in profile, which is what the
extension is for.

## Update

```bash
cd ~/browser-pilot && git pull
```

- The daemon restarts by itself on the next `pilot` command when the code changed. It does not restart while a
  recording, a write guard or a simulation is active on a tab; finish that first, or run `pilot stop`.
- When files under `extension/` changed, reload the extension on the extensions page (**Browser Pilot → reload**).
  The [changelog](../CHANGELOG.md) says which releases need this. `pilot sim on` also prints a note when the loaded
  extension is older than the simulation needs.

## Uninstall

```bash
pilot context --delete --all      # the context saved in your projects (captures are separate, see below)
pilot stop
rm ~/.claude/skills/browser-pilot ~/.claude/skills/site-scaffold ~/.claude/skills/flow-sim
rm ~/.local/bin/pilot
rm -rf ~/.browser-pilot
```

Then remove **Browser Pilot** on the browser's extensions page, in every profile it was loaded in, and delete the
repository folder.

Captures are not removed by this. They live in the `.pilot/` folder of each project you captured into (or in
`clones/` where there was no project) and contain data from signed-in sessions. Delete the ones you no longer need.
