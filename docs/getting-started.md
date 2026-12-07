# Getting started

A fifteen-minute tour of what Browser Pilot does, in the order most people need it. It assumes the
[installation](installation.md) is done and `pilot status` shows a browser.

Every step can be done two ways: by asking Claude Code in plain words (the skills translate that into commands and
do the follow-up work), or by running `pilot` yourself. Both are shown.

## 1. Point it at a page

Open the page you want in your browser, signed in as usual. Browser Pilot works on the **target tab**: the active
tab of the browser you used last.

```bash
pilot status        # which browser and tab it will act on
pilot snap          # what is on the page: roles, names and text, each with a ref such as e12
```

The first command that touches a tab makes the browser show a "started debugging this browser" bar. That is
expected. It goes away when the tab is released: a few seconds after a single command, ten minutes after
interactive use, or at once with `pilot detach`.

## 2. Clone a page

Run this from the root of the codebase the page should be rebuilt in:

```bash
pilot clone --reload
```

> In Claude Code: *"Clone the page in my browser into this app."*

The result is a **clone kit**: a folder holding an exact static copy of the page, its sections with measured
styles, design tokens, the accessibility tree, the recorded API calls, the site's scripts, and `PORT.md`, a plan
for building the page in *your* codebase's framework and conventions. The command prints the kit's location, how
close the static copy is to the live page, and what to read first.

`--reload` reloads the tab so that every request can be recorded. Leave it off when the page is in a state a reload
would lose, such as an open dialog or a half-filled form.

Inside a project, kits are written to `.pilot/clones/`. That folder ignores itself in git, because a kit contains
whatever the signed-in page showed.

## 3. Check a rebuild against the original

Once the page exists in your app:

```bash
pilot verify KIT http://localhost:3000/the/page
pilot contract KIT
```

`verify` renders your page and compares it with the kit: pixels, each element's box and style, and the
accessibility tree. It reports differences as numbers to act on:

```
DIFFERENT (rebuild value → value it should have)
  h1 "Build faster" [32,109 1376×50]: font-size 40px → 44px; weight 600 → 700
  section.cards [0,307 1440×336]: padding 70 32 40 32 → 40 32
ACCESSIBILITY: MISSING FROM THE REBUILD (often a <div>/<span> standing in for a real button, link or heading)
  button "Sign in"
```

`contract` requests every recorded `GET` from your backend and compares the JSON shapes with the recordings.

To go further than the comparison, QA the page:

```bash
pilot qa http://localhost:3000/the/page     # console errors, broken links, sideways scrolling, "undefined" on screen …
```

> In Claude Code: *"QA this page and fix what is wrong."* The `QA` skill runs `pilot qa`, `verify` and the page's
> flows, fixes each defect in the code, checks each fix again, and ends with a summary of what it fixed.

## 4. A whole site

```bash
pilot site --states        # capture every route reachable from the page in the tab
pilot scaffold SITE        # write all of them as code into the codebase you are in
pilot site verify SITE     # render each generated route, compare with its capture, write COVERAGE.md
```

> In Claude Code: *"Scaffold the whole site that is open in my browser into this repo."*

The capture runs in a background tab behind a write guard: links are followed, nothing is submitted. The scaffold
is generated from the styles the browser computed for every element, written as route files and components in your
codebase's stack. What a generator cannot do (data behind the API, behaviour, house style) is listed per route in
`COVERAGE.md`, and the `scaffold` skill tells Claude how to finish it.

## 5. A screen you cannot reach for real

Some screens only appear after something that must not really happen (a payment, a submit, a delete), or need a
plan or role the account does not have.

```bash
pilot sim on                                        # nothing that changes data leaves this tab from here on
pilot click "#pay"                                  # the request is answered in the browser; the app moves on
pilot site add SITE --current --as /checkout/done   # keep the screen it reached as a route
pilot sim off                                       # storage restored, tab reloaded onto the live app;
                                                    # the steps are written to ~/Downloads/pilot/ as a walkthrough
```

> In Claude Code: *"Show me what the app does after payment, without paying."*

Each held request is reported with the source of its answer (the server's own earlier answer, a recorded resource
of the same kind, the fields a GraphQL mutation asks for, or a placeholder marked as one) and with the fields the
page read from it. Read [what the simulation guarantees](security.md#simulation-guarantees) before relying on it,
and check `pilot sim status` before clicking anything that pays, submits or deletes. The walkthrough that
`pilot sim off` writes is one self-contained HTML file in which each screen is the real page, inlined: open it and
click through the screens the flow went through, scrolling and poking at each one.

## 6. Driving the browser directly

Browser Pilot is also a general browser driver for the tab you are signed into:

```bash
pilot click e12                 # or: pilot click "text=Sign in"  /  pilot click "#submit"
pilot type e7 "hello" --enter
pilot shot --full -o page.png
pilot text                      # also: html, eval, console, net, cookies, wait, scroll, press, select
```

It does not have to be the tab you are looking at. Pilot opens tabs of its own, works in them in the background,
and closes them again:

```bash
pilot open https://example.com/pricing --bg --name pricing    # a tab of its own; your focus stays where it is
pilot text --tab pricing
pilot close --all                                             # closes what it opened, never your tabs
```

This is real input in your real session. Use `pilot guard on` when you only want to look around: reads pass, and
anything that would change data gets a harmless local answer and is logged.

## 7. Finish

```bash
pilot detach        # release every tab; the debugging bar disappears
pilot stop          # also stop the daemon (it exits by itself after two idle hours)
```

## 8. Come back later

```bash
pilot context       # what was captured, checked and noted in this project, in one short answer
```

A new session starts here instead of looking through `.pilot/` again. Claude does this by itself when it uses the
skills. `pilot context --delete` removes what was saved; your captures stay.

## Where to go next

| You want to | Read |
|---|---|
| Understand kits, site captures, states and the simulation in more depth | [User guide](user-guide.md) |
| Look up a command or a flag | [Command reference](../references/commands.md) |
| Know every file in a kit | [Clone kit anatomy](../references/cloning.md) |
| Know what Browser Pilot can touch and how it is contained | [Security and privacy](security.md) |
| Know what it cannot do | [Support matrix and known limitations](limitations.md) |
