---
name: flow-sim
description: See and clone the screens of a real web app that cannot be reached for real, without sending anything that changes data - what comes after paying, submitting, deleting or upgrading; UI gated by plan, role or feature flag; loading, empty and error states. Works in the user's own signed-in browser by answering the app's requests inside the browser's network layer (DevTools-level interception), each answer labelled with where its shape came from, and by watching which fields the page reads. Use when a flow is blocked by a payment or a submit that must not really happen, when asked to "see the next step without doing it", "mock / intercept / inject a response", "simulate success", to reach a locked or inaccessible page, to capture error / empty / loading states, or when a clone needs screens the account cannot open. Saves each flow as a click-through HTML file in ~/Downloads/pilot. Pairs with the clone skill (one page) and the scaffold skill (whole site).
---

# Flow simulation

```bash
pilot sim on            # from now on nothing that changes data leaves this tab
pilot click "#pay"      # use the page as usual; each action reports what was held and what the page read
pilot sim off           # back to the live app: browser storage restored, tab reloaded
```

`pilot` is the Browser Pilot CLI (`"${CLAUDE_SKILL_DIR}/pilot"` if it is not on PATH: run that path exactly as written, quoted). If
`pilot status` shows no browser, follow the clone skill's setup first.

## What it guarantees, and what it does not

While it is on for a tab:

- **Requests that change data are never sent.** POST/PUT/PATCH/DELETE, GraphQL mutations, form posts, beacons,
  from the page, from frames of other sites inside it (payment providers) and from its workers. Each is answered
  in the browser. WebSocket frames are held too, except keep-alives and subscriptions.
- **Reads go to the server as usual**, except a read whose address carries an id that was invented here: that one
  is answered here as well, so made-up ids never reach the server.
- **If the simulation stops for any reason other than `pilot sim off`** (daemon stopped or killed, debugging
  cancelled from the browser's banner, an hour without a command), the page refuses to send writes until it is
  reloaded. A page that believes a payment went through cannot act on it for real.

It does not hold: links and other GETs (a "Log out" link is a real navigation, do not click it), CORS preflights
(OPTIONS, no body, no cookies; rules leave them alone unless a rule names `OPTIONS`), and what other tabs do.

**It stays on its tab.** `pilot sim on` pins that tab as pilot's target until `pilot sim off`: when the user opens
or switches to another tab, commands still go to the simulated one, never to a tab where a click is real. Reach
another tab only with `--tab`, and check `pilot sim status` there before anything that writes.

**What it cannot do:** produce what only the server has. A next page that the server renders after a form post,
and data the server refuses to this account (403), do not exist in the browser. You get the client's UI for that
case, with the data shaped from evidence, never the real data. Say so when it matters.

## The loop

0. `pilot context` lists earlier simulation sessions of this project and the notes left about them. A flow that was
   worked out before is replayed with `pilot sim on --rules DIR/rules.json` instead of being found again.
1. Open the page where the blocked step is. `pilot sim on` (add `--from SITE_OR_KIT` to load recorded API
   answers; captures of the same site inside the project's `.pilot/` are found by themselves). If it says it
   knows nothing yet, `pilot reload` once: it learns from the requests the page makes while loading.
2. Do the step: `pilot click`, `pilot type`, `pilot press`. The output ends with lines like:

   ```
   sim #3  POST /api/payments
             not sent, answered here → 200 · sibling: shaped like GET /api/payments/:id, 2 fields taken from the request, new id
             the page read: status, id
             looked for, not in the answer: receipt
   ```
3. Read the **source** of each answer. From strongest to weakest:

   | source | what it is | trust for building an API from it |
   |---|---|---|
   | `recorded` | the server's own earlier answer to the same call | yes |
   | `sibling` | a recorded resource of the same kind (`GET /orders/7` for `POST /orders`), request fields copied in, new id | fields yes, values are borrowed |
   | `selection` | exactly the fields a GraphQL operation asks for; values from recorded objects, else null | fields yes, values partly |
   | `the simulated object itself` | a read of an id invented by an earlier answer | same as that answer |
   | `rule N` | what you told it | as good as your evidence |
   | `echo`, `empty`, `default` | a placeholder | no: find evidence first |

4. If the page did not move on, the answer was not what the client expects. Do not guess; ask the client:
   - `looked for, not in the answer: …` are fields the page reached for and did not find. `page error right
     after: …` is what broke, unless it is marked `(a network failure, not this answer …)`: then another request
     failed at that moment (often one the browser's content blocker stopped), not the simulated answer.
   - `the page used the answer as text, not as a JSON object (it called .replace on it)`: the client formats the
     answer as a string (often an HTML snippet a server-rendered app writes into the page). Answer with text,
     `--body '…'`; when the client code does not show what the text says, the least that is not invented is a
     single space. `as a list` means it wanted a JSON array: `--body '[]'`.
   - `pilot sim values status` lists the literal values the site's own code compares `.status` with
     (`"succeeded"`, `"requires_action"` …). Pick from that list.
   - `pilot sim log 3` shows the full request and answer of entry 3.
   - When the page read nothing of the answer, or every field of an echo, the client checks something deeper. Find
     the code that handles the response: search the kit's `code/`, or the page's scripts, for the endpoint's last
     path segment and read what it does with the answer (`d.addCreditCardResponse.header.statusCode === "0000"`).
     Answer exactly that, nothing invented beyond it.
   - Then shape the answer and repeat the step:

     ```bash
     pilot sim rule 'POST /api/payments' --set status=succeeded            # change fields of the automatic answer
     pilot sim rule 'POST /api/payments' --from-call KIT/api/calls/012-…   # a recorded call as the answer
     pilot sim rule 'op:PayInvoice' --body @answer.json                    # a GraphQL operation, body from a file
     pilot sim rule 'POST /api/payments' --status 402 --body '{"error":"card_declined"}'   # the failure path
     ```
     A body may use `$id` `$uuid` `$int` `$now` `$req.field` `$path.-1`. Later rules win; `--once` applies a rule
     to one request (first call fails, second succeeds); `pilot sim rules` / `unrule N`.
5. When the screen you wanted is showing, capture it (next section), then go on to the next step of the flow or
   `pilot sim off`.

## Capturing what you reached

| What is showing | Command | Result |
|---|---|---|
| A new screen (address changed, or the page content was replaced) | `pilot clone` | a normal kit, plus `sim/SIM.md`: every simulated answer behind it and its source |
| The same, as a route of a site capture | `pilot site add SITE --current --as /checkout/done` | a route kit; `pilot scaffold SITE` then generates it like any other route |
| Something added to the page (toast, banner, dialog, inline confirmation) | `pilot sim state KIT NAME` | a state under `KIT/states/`, scaffolded as its own component |
| A whole flow, step by step | `pilot record start` before, `pilot record stop` after | `FLOW.md` with every step, screen and call; simulated calls are marked |

`pilot sim mark` sets the "before" for the next `pilot sim state`. To catch an in-between state, hold the request:
`pilot sim rule 'POST /api/payments' --hold`, click, capture the "Paying…" screen, `pilot sim release`.
`--delay MS` does the same on a timer.

## The walkthrough: the flow as one file to click through

Every action on the simulated tab (`click`, `type`, `fill`, `select`, `check`, `uncheck`, `press`, `upload`,
`drag`, `goto`, `back`, `forward`, `reload`) is kept with the screen it was taken on. `pilot sim off` writes them as
one self-contained HTML file in `~/Downloads/pilot/` (`<host>-<name>-<time>.html`, printed on the `walkthrough`
line). Opened in a browser, it shows the first screen with the control that was used highlighted; clicking it
brings up the next screen, the way the app went, and each step lists the requests it set off and how they were
answered. The last screen is the one the flow reached. Typed passwords, card numbers and codes appear as `••••`.

- **Each screen is the real page, not a screenshot.** Its DOM and styles are captured and every reference
  (stylesheet, image, font, child frame) is inlined, so the screen renders and can be scrolled and poked at with the
  file offline. A screen that could not be serialized falls back to a screenshot of the viewport. Because the whole
  page is embedded, a heavy page makes a large file (tens of MB for a few screens of a style-heavy app).
- **When the user asked to see what comes next** ("show me the screen after paying"), this file is the answer to
  hand over: name it, `pilot sim off --name "after payment"`, and give them the path. `pilot sim walkthrough NAME`
  writes it without ending the simulation (later steps go into the file `sim off` writes).
- Only what pilot does is kept: not clicks made by hand in the browser, not `hover`, not the clicks of
  `explore --writes` or `pilot flow part`.
- It holds the signed-in page's own HTML: private, like any capture. A value typed into a field that looks like a
  password, card, security code, SSN, government ID, PIN, account or routing number, secret or token is blanked in
  the embedded page as well as in the step label; other prefilled content is embedded as it stood.
  `--no-walkthrough` (on `sim on` or `sim off`) skips the file.

## A form that ends in a submit: capture it part by part

When the blocked step is the end of a form (a checkout, an application, an onboarding wizard), the screen after
it is only half of what a rebuild needs: the form's own behaviour is the other half. With the simulation on, record
it one part at a time with `pilot flow start` / `pilot flow part "NAME" --next BUTTON` / `pilot flow end --submit
BUTTON` (see the clone skill, "Forms and multi-step flows"). The capture presses each part's button with
empty and wrong values and ends with the real submit button, all of it held here; the request that submit made is
written into the spec with the entry each of its values came from. Give the submit a rule first when the page
needs a particular answer to show its confirmation.

## Screens behind a plan, a role or a flag

The client usually decides what to show from a field in an answer it already gets.

```bash
pilot sim flags                                   # fields that look like plan / role / permission / feature switches,
                                                  # with the values the code compares them with
pilot sim rule 'GET /api/me' --set plan=pro       # the server answers; the answer is changed on its way to the page
pilot reload
```

`--set a.b=value` (repeatable; `items[].locked=false` for every element), `--del a.b`, `--merge '{…}'`,
`--empty [a.b]`. If the unlocked screen then asks the server for data and the log says `refused by the server →
403`, that data is not available to this account. Find its shape without inventing it: answer with an empty
object, read what the page looks for, add it, repeat.

```bash
pilot sim rule 'GET /api/reports' --body '{}'            # → looked for, not in the answer: rows
pilot sim rule 'GET /api/reports' --body '{"rows":[]}'   # → the empty state of the real UI
```

Stop at what the client asked for. Row contents you cannot see are unknown: leave lists empty or take a
recorded object of the same name, and record it as unknown in the ledger.

## Two automatic passes

```bash
pilot sim variants SITE_OR_KIT        # each route's loading / empty / error state, in a background tab
pilot explore KIT --writes            # needs `pilot sim on`: clicks every submit / save / pay / delete control
```

- `variants` reloads each route once per case with one of the page's own data requests held back, emptied or
  failed, and saves what the page shows instead. Requests that look like the session or the signed-in user are
  left alone (`--all` includes them: failing those can make an app sign itself out).
- `explore --writes` saves what each control leads to and starts the page over after each. It never clicks
  log out, switch account, delete account, disconnect or links. Forms are submitted as they are: an empty form
  shows its validation messages, which is a state worth having. Fill a form yourself for the success path.

Both write into the kit's `states/` (see `STATES.md`), and `pilot scaffold` turns every state into a component.

## Rules

- **Check before you click.** A button that pays, submits or deletes is only clicked after `pilot sim status`
  says ON for that tab. Every click then ends with `sim #…` lines; a write button whose click reports none, while
  the page visibly did something, means stop and look (`pilot sim log`, `pilot sim status`).
- **`--send-to-server` lets a request really go out.** Never add it for a request that changes data unless the
  user named that request and said it may be sent. Once one has gone out, `pilot sim off` leaves browser storage
  as the page changed it; when everything sent only read (a search, a price, a delivery date), end with
  `pilot sim off --restore`.
- **Type test values.** Nothing typed is sent while it is on, and card numbers and passwords are kept out of the
  log, but do not ask the user for real card details: `4242 4242 4242 4242` does the same job.
- **Do not simulate a 401 on the user's session casually**, nor give a token endpoint a made-up answer: many apps
  react by deleting their own token and going to their sign-in page.
  `pilot sim off` restores browser storage, but the screen you were on is gone.
- **Label what is simulated.** `sim/SIM.md` and `STATES.md` say which answers were placeholders. When you build
  the backend, implement `recorded` and `sibling`/`selection` shapes; for a placeholder, find the shape in the
  client code (`pilot sim values`, the kit's `code/`) or ask the user, and say which it was.
- **A confirmation dialog is part of the flow.** If a click reports `the page asked (confirm): … → Cancel, the
  default`, the app asked before sending and got "no". Under `pilot sim on` the request it guards is held anyway:
  `pilot dialog accept`, then click again.
- **Get the answer right before a step that cannot be repeated.** Many apps clear a cart or a form after a submit
  fails. Before pressing the button, find out what the client expects (step 4); after a failure, check whether
  the state you need is still there before trying again.
- **Finish with `pilot sim off`.** It writes the walkthrough first (above), then puts back the storage and cookies
  the page changed while it believed the answers, and reloads the tab onto real data. `--keep` leaves the simulated screen up instead; the page then
  refuses writes until it is reloaded. When the user wants to keep looking at the screen, leave the simulation on
  and say so: the tab refuses writes on its own once it ends.
- The clone skill's rules still hold: captured data is private, and the codebase's own rule files win.

## Limits to tell the user about

- A next page rendered by the server (classic form post, redirect to a hosted payment page and back) cannot be
  produced. For a redirect-back flow, open the return address yourself (`pilot goto`) and simulate the calls it
  makes.
- Server state does not change: after a simulated "add to cart", a real read of the cart is still the old cart.
  Change that read with a rule if the next screen depends on it.
- Reads sent as POST (search endpoints, GraphQL operations sent as an id without their text and with a name that
  is not clearly a read) are held like writes. The log shows them; allow one with
  `pilot sim rule 'POST /api/search' --send-to-server` once you are sure it only reads.
- A sign-in token that expires during a long session cannot be refreshed (the refresh is a write). With nothing
  recorded to answer it, the renewal fails as if offline (`not sent, failed here (network error)`), so the app is not
  handed a broken token. If the app goes to its sign-in page anyway, `pilot sim off` takes the tab back to where the
  simulation began and puts the site's storage back; then start again.
- Read tracing covers JSON answers read through `fetch` or XHR in the page. IndexedDB is not restored by
  `pilot sim off`. Frames of other sites that already existed when it was switched on are covered for requests,
  but a WebSocket inside a same-site frame is only covered after `pilot sim on --reload`.
- Sites that check their own built-in functions may notice the in-page part. `pilot sim on --no-shim` keeps only
  the network part: no socket holding, no read tracing, and no protection if the simulation is cut off.
