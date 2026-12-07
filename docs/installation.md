# Installation

This page covers installing Browser Pilot on a workstation, checking that it works, configuring it, updating it and
removing it. For a first walk through the features, continue with [Getting started](getting-started.md).

## Requirements

| Requirement | Detail |
|---|---|
| Node.js | Version 20 or newer. Browser Pilot installs no npm packages. |
| Browser | A Chromium-based browser, version 120 or newer, that can load an unpacked extension: Brave, Chrome, Edge, Arc. |
| Claude Code | Needed to use the seven skills. The `pilot` command works without it. |
| Git | For a script install, and for a plugin installed from the repository rather than from your organisation's library. |
| Operating system | macOS is the tested platform. See the [support matrix](limitations.md#support-matrix). |

## Install

Browser Pilot installs in one of two ways. Both give the same seven skills and the same `pilot` command, and both
end with the same manual step: loading the extension in the browser.

| | As a Claude Code plugin | With the installer script |
|---|---|---|
| Suits | People who use Browser Pilot through Claude Code | Working on Browser Pilot itself, or using `pilot` in a terminal |
| Where the code comes from | Claude Code installs it, from your organisation's plugin library or from the repository | `git clone` |
| The skills | Loaded by Claude Code from the plugin, as `/pilot:clone`, `/pilot:scaffold`, `/pilot:flow-sim`, `/pilot:QA`, `/pilot:rl-env`, `/pilot:rl-tasks` and `/pilot:parity` | Linked into `~/.claude/skills/`, as `/clone`, `/scaffold`, `/flow-sim`, `/QA`, `/rl-env`, `/rl-tasks` and `/parity` |
| The `pilot` command | Not put on `PATH`. The skills give Claude its full path inside the plugin. | Linked into `~/.local/bin/` |
| The extension folder to load | `~/.browser-pilot/extension`, a copy that stays where it is when the plugin updates | `extension/` in the repository |
| Updating | Claude Code updates the plugin | `git pull` |

Use one of them on a machine, not both: with both, Claude Code lists every skill twice.

### 1. Get the code

**As a Claude Code plugin.** Install it in one of these ways:

- From your organisation's library on claude.ai, once it has been published there: open the link the person who
  published it shares, or in Claude Code add the organisation library under `/plugin` → **Marketplaces** and run
  `/plugin install pilot@claudeai-organization-library`.
- From the repository, which is also a plugin marketplace. If the repository is private you need read access to it,
  with git credentials that work without a prompt:

  ```bash
  claude plugin marketplace add mostpalon3/browser-pilot
  claude plugin install pilot@browser-pilot
  ```

  The same inside Claude Code, where the second command opens the `/plugin` panel to choose the scope (user,
  project or local) before it installs:

  ```
  /plugin marketplace add mostpalon3/browser-pilot
  /plugin install pilot@browser-pilot
  ```

  Or ask for it: *"Install the Browser Pilot plugin from github.com/mostpalon3/browser-pilot"*. Claude runs the two
  `claude plugin` commands above with its shell tool, which Claude Code's documentation allows from inside a session.
  A plugin installed from a shell loads at the next start of Claude Code or after `/reload-plugins`; then the skills
  are listed as `/pilot:clone`, `/pilot:scaffold`, `/pilot:flow-sim`, `/pilot:QA`, `/pilot:rl-env`,
  `/pilot:rl-tasks` and `/pilot:parity`.

- For a whole team, in the project's committed `.claude/settings.json`. Each teammate is offered the marketplace
  after accepting the folder's trust dialog, and still installs the plugin once with
  `claude plugin install pilot@browser-pilot --scope project`:

  ```json
  {
    "extraKnownMarketplaces": {
      "browser-pilot": { "source": { "source": "github", "repo": "mostpalon3/browser-pilot" }, "autoUpdate": true }
    },
    "enabledPlugins": { "pilot@browser-pilot": true }
  }
  ```

Browser Pilot is not listed in Anthropic's own plugin directories, so it is found by its repository name, not by a
search in `/plugin` → **Discover**. Updates arrive when `version` in `.claude-plugin/plugin.json` changes: Claude Code
does not update a plugin from a third-party marketplace by itself unless auto-update is on for it (`"autoUpdate":
true` above, or the toggle in `/plugin` → **Marketplaces**). Otherwise run `/plugin marketplace update browser-pilot`
or `claude plugin update pilot@browser-pilot`.

Claude Code keeps each version of a plugin in a folder of its own under `~/.claude/plugins/cache/` and removes old
ones after an update. Nothing the browser needs is left there (see step 2).

**With the installer script.**

```bash
git clone https://github.com/mostpalon3/browser-pilot.git ~/browser-pilot
cd ~/browser-pilot
```

If the repository is private you need read access to it first.

The folder you clone into **is** the installation. The skills and the `pilot` command are symbolic links into it,
and the browser loads the extension from it. Do not delete it. To move it, [uninstall](#uninstall) first, move the
folder, then install again.

### 2. Run setup

**As a Claude Code plugin.** Start a new Claude Code session and ask Claude to set up Browser Pilot. Claude runs
`setup` from the plugin, which:

1. generates a pairing key and stores it, with the port, in `~/.browser-pilot/config.json` (readable by your user
   only);
2. copies the extension to `~/.browser-pilot/extension`, with the copy of the key the extension reads. Every `pilot`
   command refreshes that copy from the installed version, so the browser keeps loading the same folder after an
   update;
3. links nothing: Claude Code loads the skills from the plugin, and a link into the versioned plugin folder would
   break at the next update;
4. starts the local daemon and prints the one step that is left.

```
paired   key stored in /Users/you/.browser-pilot/config.json (this Mac only, mode 600)
plugin   skills come from the Claude Code plugin; the command is "/Users/you/.claude/plugins/cache/browser-pilot/pilot/0.5.0/scripts/pilot"

One step left, once per browser profile (about 30 seconds):
  1. In Brave/Chrome open   brave://extensions   or   chrome://extensions
  2. Switch on "Developer mode" (top right)
  3. Click "Load unpacked" and choose this folder:
       /Users/you/.browser-pilot/extension
```

The part of the path after `cache/` depends on where the plugin was installed from.

**With the installer script.**

```bash
./install.sh            # the same as: node scripts/pilot setup
```

The installer:

1. generates a pairing key and stores it, with the port, in `~/.browser-pilot/config.json` (readable by your user
   only), and writes the copy the extension reads to `extension/pilot.config.json` (ignored by git);
2. links the skills into `~/.claude/skills/` (in folders named `browser-pilot`, `site-scaffold`, `flow-sim`,
   `qa`, `rl-env`, `rl-tasks` and `parity`), where Claude Code lists them as `/clone`, `/scaffold`, `/flow-sim`, `/QA`,
   `/rl-env`, `/rl-tasks` and `/parity`;
3. links the `pilot` command into `~/.local/bin/` (creating the folder if needed), and says so when that folder is
   not on your `PATH`. A link left there that leads nowhere, such as one to `bin/pilot` from before the command moved
   to `scripts/pilot`, is replaced;
4. starts the local daemon and prints the one step that is left.

Expected output on a machine with no browser connected yet:

```
paired   key stored in /Users/you/.browser-pilot/config.json (this Mac only, mode 600)
skill    /clone linked at /Users/you/.claude/skills/browser-pilot
skill    /scaffold linked at /Users/you/.claude/skills/site-scaffold
skill    /flow-sim linked at /Users/you/.claude/skills/flow-sim
skill    /QA linked at /Users/you/.claude/skills/qa
skill    /rl-env linked at /Users/you/.claude/skills/rl-env
skill    /rl-tasks linked at /Users/you/.claude/skills/rl-tasks
skill    /parity linked at /Users/you/.claude/skills/parity
command  /Users/you/.local/bin/pilot

One step left, once per browser profile (about 30 seconds):
  1. In Brave/Chrome open   brave://extensions   or   chrome://extensions
  2. Switch on "Developer mode" (top right)
  3. Click "Load unpacked" and choose this folder:
       /Users/you/browser-pilot/extension
```

A line that reads `NOT linked: … already points elsewhere` means a skill, or the `pilot` command, of that name is
already installed from another folder. Remove the old link and run the installer again.

### 3. Load the extension

Do this once in every browser profile you want to use:

1. Open `brave://extensions` (or `chrome://extensions`, `edge://extensions`).
2. Switch on **Developer mode**.
3. Choose **Load unpacked** and select the folder setup printed: `~/.browser-pilot/extension` for a plugin install,
   the `extension/` folder of the repository for a script install. In the file dialog, Cmd+Shift+G opens a folder by
   its path, including the hidden `.browser-pilot`.

The extension connects to the daemon by itself within a few seconds. Its toolbar popup shows the state and has
three controls: an **Allow Claude to connect** switch, a **Name** for the profile, and **Release tabs**.

### 4. Check the installation

```bash
pilot status
```

In a plugin install, ask Claude to run it, or use the full command path that setup printed.

```
daemon   running on 127.0.0.1:17373 (pid 4242, up 12s)
browser  b1  Brave 156  (8 tabs, via extension)
  active 1234567  Page title  https://app.example.com/dashboard
```

A `browser` line means the installation is complete. If it reports that no browser is connected, see
[Troubleshooting](troubleshooting.md#no-browser-is-connected).

In Claude Code, start a new session. The skills `clone`, `scaffold`, `flow-sim` and `QA` are listed
(as `/pilot:clone` and so on in a plugin install), and Claude uses them when you ask for something they cover ("clone
this page into the app").

## The `pilot` command is not found

**A script install** links `pilot` into `~/.local/bin/`, creating that folder if needed, but cannot put the folder
on your `PATH`; its output says when it is not there. Add it and open a new shell:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
```

or call the command by its full path: `~/.claude/skills/browser-pilot/scripts/pilot`.

**A plugin install** does not put `pilot` on `PATH`: a link into the plugin's folder would break at the next
update. The skills give Claude the full path of the installed version, and Claude uses it when `pilot` is not
found. In a terminal, use the path `setup` printed, or find it:

```bash
ls ~/.claude/plugins/cache/*/pilot/*/scripts/pilot
```

In a script, do not keep a command with spaces in a variable and run it as `$P status`: zsh does not split a
variable into words, so it looks for a program called `node /path/to/scripts/pilot`. Use a function or an alias:

```bash
pilot() { "$HOME/.claude/skills/browser-pilot/scripts/pilot" "$@"; }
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
| `<repository>/extension/pilot.config.json` | The copy of port and key that the extension reads, in a script install. Ignored by git. Rewritten by any `pilot` command when it differs from the config. |
| `~/.browser-pilot/extension/` | In a plugin install: the copy of the extension the browser loads, with its `pilot.config.json`. Any `pilot` command refreshes the files from the installed plugin version. |
| `<project>/.pilot/context/context.json` | What pilot saved about that project for later sessions: notes, known controls, a log. See [Saved context](user-guide.md#saved-context-picking-up-where-the-last-session-stopped). |
| `~/Downloads/pilot/` | The walkthroughs `pilot sim off` writes: one self-contained HTML file per simulated flow, each screen the page's own HTML inlined (a screen that could not be serialized falls back to a screenshot). Created when the first one is written. |
| `<project>/.pilot/qa/` | The reports of `pilot qa`: `QA.md`, `qa.json` and the screenshots of each run. |
| `<project>/.pilot/rl/` | What `pilot rl` writes: recorded tasks with their graders and screens (`tasks/`), replay runs (`runs/`), reports (`reports/`), seed data (`seed/`), exported training data (`datasets/`). |
| `~/.browser-pilot/contexts.json`, `~/.browser-pilot/context/` | The list of projects that have saved context; the store used outside a project. |

| Environment variable | Effect |
|---|---|
| `BROWSER_PILOT_PORT` | Port the daemon listens on. Written into the config when set. |
| `BROWSER_PILOT_HOME` | A different home folder. This creates an isolated instance with its own key, port, daemon and its own copy of the extension in `$BROWSER_PILOT_HOME/extension`. Used by the tests. |
| `BROWSER_PILOT_IDLE_MIN` | Minutes without a command before the daemon exits. Default `120`. |
| `BROWSER_PILOT_DEBUG` | When set, errors include stack traces. |
| `BROWSER_PILOT_DOWNLOADS` | Another folder for walkthroughs instead of `~/Downloads/pilot` (with `BROWSER_PILOT_HOME` set, the default is `$BROWSER_PILOT_HOME/Downloads/pilot`). |
| `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PLUGIN_CACHE_DIR` | Claude Code's own settings. A `pilot` that runs from inside `$CLAUDE_CONFIG_DIR/plugins/` (default `~/.claude/plugins/`) or `$CLAUDE_CODE_PLUGIN_CACHE_DIR` treats itself as a plugin install. |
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

**A plugin install** is updated by Claude Code, for example with
`claude plugin update pilot@browser-pilot` for a plugin installed from the repository. The next `pilot`
command copies changed extension files to `~/.browser-pilot/extension`.

**A script install:**

```bash
cd ~/browser-pilot && git pull
```

If the update moved the command from `bin/pilot` to `scripts/pilot`, run `./install.sh` once more: it replaces the
`~/.local/bin/pilot` link, which otherwise leads nowhere.

Either way:

- The daemon restarts by itself on the next `pilot` command when the code changed. It does not restart while a
  recording, a write guard or a simulation is active on a tab; finish that first, or run `pilot stop`.
- When files under `extension/` changed, reload the extension on the extensions page (**Browser Pilot → reload**).
  The [changelog](../CHANGELOG.md) says which releases need this. `pilot sim on` also prints a note when the loaded
  extension is older than the simulation needs.

## Uninstall

```bash
pilot context --delete --all      # the context saved in your projects (captures are separate, see below)
pilot stop
```

In a plugin install, run those two with the full command path, then:

```bash
claude plugin uninstall pilot@browser-pilot      # or pilot@claudeai-organization-library
rm -rf ~/.browser-pilot
```

In a script install:

```bash
rm ~/.claude/skills/browser-pilot ~/.claude/skills/site-scaffold ~/.claude/skills/flow-sim ~/.claude/skills/qa \
   ~/.claude/skills/rl-env ~/.claude/skills/rl-tasks ~/.claude/skills/parity
rm ~/.local/bin/pilot
rm -rf ~/.browser-pilot
```

and delete the repository folder.

Then remove **Browser Pilot** on the browser's extensions page, in every profile it was loaded in.

Captures are not removed by this. They live in the `.pilot/` folder of each project you captured into (or in
`clones/` where there was no project) and contain data from signed-in sessions. Delete the ones you no longer need.
The same goes for the walkthroughs in `~/Downloads/pilot/`.
