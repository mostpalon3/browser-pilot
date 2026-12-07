// `pilot` CLI: a thin client. It makes sure the local daemon is running, forwards the command, prints the answer.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { ROOT, HOME, EXT_DIR, PLUGIN, CLI, ensureConfig, buildId, sleep, ensureDir, suggest } from './util.mjs';

const HELP = `Browser Pilot: drive and clone pages in the browser you are already using (Brave/Chrome/Edge/Arc).

  pilot setup                      one-time: pair + show how to load the extension
  pilot help COMMAND               the help for one command (also: pilot COMMAND --help). It never runs the command.
  pilot status                     daemon, connected browsers, active tab

CLONE
  pilot clone [--reload]           capture the current tab into a clone kit: pixel-exact mirror, sections, design tokens,
                                   Tailwind hints, icons, accessibility tree, API map, scripts + original sources.
      --reload                     reload first to record every request (API bodies + an offline replay of the app)
      --ref e12 | --selector CSS   clone one component instead of the page (see: pilot pick)
      --viewports 390,768          also capture these widths
      --source-stack               plan the rebuild in the SOURCE site's stack. Default: the stack and conventions of
                                   the codebase you are in (a PORT.md plan is written for it). --into DIR picks another one.
      --responsive                 also lay the page out at each of the site's breakpoints (min-width variants when scaffolding)
      --out DIR  --with-storage  --probe-maps  --no-scroll  --no-check  --no-scaffold  --lite
  pilot pick                       click any element in the browser; returns its ref for clone --ref
  pilot target [DIR]               what the codebase here is built with and its house rules
  pilot map KIT [DIR]              (re)write KIT/PORT.md: route file, components to reuse, tokens, missing API routes
  pilot verify KIT [URL]           compare a rebuild with the kit: pixels, per-element style deltas, accessibility tree,
                                   and BEHAVIOUR: every menu, dropdown, tab or dialog the capture found is opened on the
                                   rebuild the same way (click or hover) and must show the same content (--no-states skips)
      --clip Y0,Y1 (one band of the page, for a rebuild of part of it)  --section N  --selector CSS  --width 390
      --threshold 0.97
  pilot query KIT "text" | tag | tag:text | [attr=value] ...     exact styles of just those elements, from the kit:
                                   own declarations, inherited text style, position, the parent drawing its box, hover
                                   and breakpoint variants. Use it instead of reading ir.json or the outlines.
      --tree (with what is inside)  --max 8  --budget 6000  --json   ·   pilot query KIT --summary  the page in a screenful
  pilot contract KIT [BASE_URL]    replay every recorded GET against your backend and diff the JSON shapes
  pilot serve KIT [--replay]       run the kit: static mirror + recorded API, or the original app replayed offline
  pilot flow start NAME            FORM FLOWS, PART BY PART (needs pilot sim on): capture what a multi-step form does
  pilot flow part "NAME" --next BUTTON   record the step showing now: fields in their nested groups, what each choice
                                   shows or changes, the messages for an empty and a wrong value. Then fill it in as
                                   usual (recorded as its way through) and record the next part.
  pilot flow try REF VALUE         what the page says about one wrong value (never guess a rule: try it)
  pilot flow end --submit BUTTON   writes FLOWSPEC.md + parts/NN-name.md, with the request the submit made (held, not sent)
  pilot flow check SPEC URL [--part N]   the same on a rebuild: where a part's fields, choices, messages, path or the
                                   final request differ from the original
  pilot record start|stop          log a flow as it is clicked through: steps, screens, what appeared, API calls
  pilot explore [KIT]              discover behaviour behind a write guard and save it for the scaffold to replay:
                                   · hidden states: ARIA controls, plain elements that open a panel on click or hover,
                                     search and location boxes that open one when focused
                                   · carousels: slides, step, arrows, dots, looping, autoplay (found by shape, not class)
                                   · forms: each field's rules, and the message shown when it is left empty or given a
                                     value of the wrong kind. Nothing is submitted.
      --max 14 (states)  --fields 12  --no-forms  --no-carousels  --writes (only under pilot sim)
  pilot state save KIT [NAME]      save what the last click, hover or typing opened as a state of the kit, with that
                                   action as its trigger (so the scaffold wires it). For a state several actions deep:
                                   pilot state mark, then the actions, then pilot state save.
  pilot crawl [--max 8]            clone several pages of the site (same origin, read-only navigation)
  pilot scrub KIT|SITE --find|--map F   find / replace personal data captured from a signed-in session. The signed-in
                                   account's own details are found exactly (from the recorded "who am I" answers) and listed first.

WHOLE SITE
  pilot site [URL] [--states]      capture EVERY route of the site (background tab, read-only): one kit per route template,
                                   API per route, breakpoints sampled, link graph. --max 30  --include RE  --exclude RE
                                   Takes minutes (about 30 s a route with --states): run it in the background. If the
                                   connection drops it waits and retries; if the caller goes away it stops.
  pilot site add SITE URL...       add pages the crawl could not reach
  pilot site add SITE --retry      try again everything an earlier run could not open or did not get to
  pilot scaffold SITE|KIT          write every captured route into the codebase here, in ITS stack: route files, one
                                   component per section, exact styles (Tailwind classes or CSS), assets, fonts, links.
      --into DIR  --dry-run  --force (replace existing files)  --only /a,/b
      --static (plain HTML + CSS to edit by hand: class names like nav__link, repeated colours as variables;
                --hashed-classes for short hashed names)
      --open-routes (parameterised pages answer any address, not only the ones seen on the original)
  pilot site verify SITE [BASE]    render each scaffolded route and compare it with its kit; writes COVERAGE.md

SIMULATE (screens that cannot be reached for real: after a payment or submit, behind a plan, loading/empty/error)
  pilot sim on [--from KIT] [--reload]   nothing that changes data leaves this tab: each such request is answered in the
                                   browser from recorded data, labelled with its source; the page's reads are traced;
                                   the tab stays pilot's target until sim off, whichever tab is in front
  pilot sim log [N] | status       what was held, how it was answered, what the page read or looked for in vain
  pilot sim rule 'POST /api/pay' --set status=succeeded     shape an answer (--status --body --from-call --echo --set
  pilot sim rule 'GET /api/me' --set plan=pro                --del --empty --merge --hold --delay --fail --trace --once)
  pilot sim flags | values FIELD   fields that gate UI in real answers / the values the site's code compares a field with
  pilot sim state KIT NAME         save what appeared as a state of a kit  ·  pilot site add SITE --current --as /route
  pilot sim variants SITE|KIT      each route's loading / empty / error state  ·  pilot explore KIT --writes
  pilot sim off [--keep|--restore] back to the live app (storage restored, tab reloaded). Everything done under the
                                   simulation is also written as ONE HTML file to click through, like the app itself:
                                   each screen is the real page (its HTML and styles inlined, so it renders offline and
                                   can be scrolled and poked at; a screen that cannot be serialized falls back to a
                                   screenshot), with the requests each action set off and typed secrets hidden, into
                                   ~/Downloads/pilot/.  --name NAME  --no-walkthrough
  pilot sim walkthrough [NAME]     write that file now; the simulation stays on (--out FILE|DIR)

QA (check a page of the app in this codebase, measure what is wrong, prove each fix)
  pilot qa [URL] [--widths 1440,768,390]   a quality sweep at each width: console errors, failed requests, broken links
                                   and images, sideways scrolling, text cut off or drawn over other text, "undefined" /
                                   "NaN" on screen, controls without a name, fields without a label, low contrast, small
                                   tap targets. With a URL: in a background tab, watching the page load. Without: the
                                   target tab as it is (--reload includes the load). Writes QA.md, qa.json and numbered,
                                   boxed screenshots to .pilot/qa/; the next run of the same page lists what was fixed.
      --links 40 (same-site links fetched; 0: none. Links that could end the session are never fetched)  --out DIR  --json

RL ENVIRONMENT (a clone an agent can be trained and graded in; reports in .pilot/rl/. Skills: rl-env, rl-tasks, parity)
  pilot rl                         where the environment stands: each step with its last result, and the next one
  pilot rl task start NAME [--instruction TEXT] [--force]   record a task on the target tab: each pilot action is a
                                   step, the requests it sends are what it should change (under pilot sim on: held)
  pilot rl task stop | list        stop writes TASK.md, task.json, grader.json and a screen per step
  pilot rl replay TASK --url BASE [--sim] [--freeze]   the task on BASE in a background tab, graded by grader.json
  pilot rl export TASK [--out FILE]   observation / action pairs as JSONL (screenshot path, page as text, action)
  pilot rl parity TASK --local URL [--live URL] [--sim]   the task on the original (always simulated) and the clone,
                                   compared step by step: address, title, texts, requests and bodies, gated controls
  pilot rl states KIT|SITE --local URL   each UI state captured from the original, tried on the clone
  pilot rl drift KIT|SITE [--max N]   the original now against its capture, write guard on: API shapes, controls
  pilot rl check URL [--pages N] [--paths A,B] [--kit KIT] [--repo DIR]   the running clone and its code: personal
                                   data from the capture, links out, data-bp-* attributes, words like "clone" or "mock"
  pilot rl consistency URL [--pages N] [--paths A,B]   labelled numbers that differ between pages
  pilot rl seed KIT|SITE [--count 20] [--seed 1] [--out DIR]   made-up records shaped like the recorded lists
  pilot rl determinism TASK --url BASE [--runs 3] [--reset CMD] [--no-freeze]   the task several times (clock and
                                   random seed fixed; CMD run in a shell before each run): what is not repeatable
  pilot rl … in an existing RL environment (a project with grader/core.py): tasks, replays and determinism also
                                   compare the database (/api/v2/state; AUTH_KEY in the shell); task start / replay --grade KEY
                                   run its own grader before and after; check looks for the words its rules forbid on the pages
                                   and in /api/openapi.json. --api URL names its backend, --no-state leaves the database alone

SAVED CONTEXT (what pilot already knows about this project, kept on disk for every later session)
  pilot context                    the briefing: captures and their check results, notes, pages acted on, what was done
                                   last. Run it first in a new session instead of exploring .pilot/ by hand.
  pilot context page [URL]         one page: its kits, and the controls pilot has acted on there with a locator each,
                                   so they can be used without a snapshot
  pilot context note "TEXT" [--about /path]   remember something for later sessions  ·  forget N
  pilot context --delete [--all]   delete the saved context of this project (--all: of every project). Captures stay.
  pilot context off | on | where   stop / resume saving, show the file   ·   --projects  every project with context
  pilot clone --reuse              hand back the kit of this page instead of capturing it again
  pilot snap --diff                only what changed since the last snapshot of this tab

TABS OF ITS OWN (open, drive and close as many as the work needs; the user's own tabs are left alone)
  pilot open URL [URL...]          open each in a tab of pilot's own and attach to it; the first becomes the target.
                                   A tab of pilot's that already shows the address is used again (--new: open another)
      --bg                         in the background, without taking the user's focus (works there as if visible)
      --name checkout              a name to address it by   --window  in a new window   --keep-target   --no-group
  pilot tabs [--mine]              every tab; pilot's own carry a handle (t1, t2, ...) and their name
  pilot close [TAB...] | --all     close tabs pilot opened (--all: every one of them). A tab it did not open is the
                                   user's and is only closed with --force.
  pilot use TAB | focus [TAB]      make a tab the target / bring it to the front for the user
  A tab opened by a click (target=_blank, window.open, a sign-in popup) becomes pilot's own and is reported; when
  pilot worked behind the user's tab, the browser's jump to the new tab is undone.

DRIVE
  pilot goto URL | back | forward | reload
  pilot snap [--viewport]          interactive elements + text with refs (e1, e2, ...); a same-origin iframe's
                                   content is listed under it and driven like the page
  pilot click REF | hover REF | type REF TEXT [--enter] [--clear] | fill REF TEXT | press KEY | select REF VALUE
                                   KEY: a character, Enter, Tab, Escape, Arrow…, Home, End, PageUp, F1-F24 …, with
                                   modifiers as Shift+Tab, Meta+k
  pilot type REF TEXT --slow | type --focused TEXT [--slow]   key by key, each with its own key (for pages that ignore
                                   inserted text, like a spreadsheet's grid) / into what has focus, without a click
  pilot click --at X,Y | hover --at X,Y | type --at X,Y TEXT [--enter]   act at a point of the viewport instead
                                   (pixels of pilot shot): this reaches inside a frame of another site, whose controls
                                   pilot snap lists with their place (read through DevTools; they have no refs)
  pilot check REF | uncheck REF | upload [REF] FILE... | drag REF TO_REF | drag REF --by DX,DY
                                   Every action waits until its target is there, enabled, at rest and not covered by
                                   something else (--timeout 5000; --force skips the covered/disabled checks), then
                                   reports what it changed: what appeared, moved, new text, what went away, and any
                                   move to another site. upload works on a file input, its label, or the button that
                                   opens the chooser (no REF: the page's only file input). drag handles sliders,
                                   sortable lists and HTML5 drag and drop. fill sets a date (YYYY-MM-DD), time,
                                   colour or slider field to the value given, instead of typing into it.
  pilot dialog [accept [TEXT] | dismiss | default | log] [--always]   a dialog an action sets off never blocks: an
                                   alert is closed, a confirm or prompt is answered Cancel unless "pilot dialog accept"
                                   came first; each is reported. One that comes up while nobody is driving is left for
                                   the user, and commands on that tab stop until it is answered.
  pilot resize W [H] | reset       lay the page out at another size (the window is not touched)
  pilot group [TAB] | group off    pilot's own tabs sit in a "Pilot" tab group; this adds (or takes out) another tab
  pilot pointer on|off             a pointer drawn in the page shows where each action lands (on by default; it is
                                   never part of a capture or screenshot, and fades when idle)
  pilot expect REF [--gone] [--text STR] [--timeout MS]   assert that something is (not) on screen; fails otherwise
  pilot find TEXT [--role ROLE]     the lines of a full snapshot that say TEXT (any case), with their refs, including
                                   frames of other sites and closed shadow roots (with their place, for --at)
  pilot scroll down|up|top|bottom|PX|REF | wait MS|SELECTOR|text=...|idle
  pilot scroll down|up|PX --at X,Y the mouse wheel at a point of \`pilot shot\` (300 px a step): scrolls the list, panel
                                   or frame of another site under it, which the page's own scrolling does not reach
  pilot shot [--full] [--ref R] [-o FILE] | text | html [SELECTOR] | eval JS [--isolated]
  pilot console [--filter RE] [--level error] | cookies | guard on|off | detach | stop
  pilot net [--reload] [--all] [--filter RE] [--bodies [--full]]   the tab's requests since capture started: API calls, or
                                   every request with --all (it says how many assets it left out). The first call only
                                   starts capturing; --reload loads the page again under capture, to see its load.

Target: the tab pilot opened or pinned last, else the active tab of the browser you used last. When that opened or
pinned tab is closed, commands without --tab refuse until pilot use, pilot open or --tab names the next one.
Override with --tab t3|NAME|ID|text and --browser NAME, or set PILOT_TAB / PILOT_BROWSER for a whole shell.
REF can be a snapshot ref (e12), a CSS selector, or a locator: text=Visible label · role=button[name="Save"] ·
label=Email · placeholder=Search · testid=submit · alt=Logo · title=Close. When several elements match, the first is
used and the others are listed; pick another with "text=Save >> nth=1".`;

const argv = process.argv.slice(2);
const cmd = argv[0];

/** The part of the help that is about one command. `pilot site --help` must explain, never start a crawl. */
function helpFor(name) {
  const lines = HELP.split('\n'), head = new RegExp('(?:^  pilot |[|·] (?:pilot )?)' + name.replace(/[^\w-]/g, '') + '(?![\\w-])'), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^  pilot /.test(lines[i]) || !head.test(lines[i])) continue;
    out.push(lines[i]);
    while (i + 1 < lines.length && /^ {6,}\S/.test(lines[i + 1])) out.push(lines[++i]);
  }
  if (out.length) return [`pilot ${name}`, '', ...out, '', 'Nothing was run. All commands: pilot help'].join('\n');
  const names = [...new Set([...HELP.matchAll(/(?:^  pilot |[|·] (?:pilot )?)([a-z][\w-]*)/gm)].map((m) => m[1]))], near = suggest(name, names);
  return `There is no command "${name}".${near.length ? ` Did you mean: ${near.map((c) => 'pilot ' + c).join(', ')}?` : ''} All commands: pilot help`;
}
const dashes = argv.indexOf('--'), own = dashes < 0 ? argv : argv.slice(0, dashes);
const wantsHelp = !!cmd && cmd !== 'help' && (own.slice(1).includes('--help') || own[1] === '-h' || own[1] === 'help');
const cfg = ensureConfig();
const LOG = path.join(HOME, 'daemon.log');

function request(pathname, { method = 'GET', body, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: cfg.port, path: pathname, method, headers: { 'x-bp-token': cfg.token, 'content-type': 'application/json' } }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c;
        if (!onLine) return;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) onLine(JSON.parse(line)); }
      });
      res.on('end', () => resolve({ status: res.statusCode, text: buf }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function daemonStatus() {
  try { const r = await request('/status'); return r.status === 200 ? JSON.parse(r.text) : { foreign: true, status: r.status }; }
  catch { return null; }
}

async function ensureDaemon() {
  let st = await daemonStatus();
  if (st && st.foreign) throw new Error(`Port ${cfg.port} is used by something else. Set another "port" in ${path.join(HOME, 'config.json')} and run \`pilot setup\` again.`);
  if (st && st.build !== buildId()) {
    // newer code on disk: restart, unless another command (a capture in another terminal, a recording) is using this daemon
    if (st.busy || st.holds) return;
    await request('/shutdown').catch(() => {}); for (let i = 0; i < 30 && (await daemonStatus()); i++) await sleep(100); st = null;
  }
  if (st) return;
  ensureDir(HOME);
  try { if (fs.statSync(LOG).size > 5e6) fs.truncateSync(LOG); } catch {}
  const out = fs.openSync(LOG, 'a');
  spawn(process.execPath, [path.join(ROOT, 'src/daemon.mjs')], { detached: true, stdio: ['ignore', out, out], env: process.env }).unref();
  for (let i = 0; i < 60; i++) { await sleep(100); if ((st = await daemonStatus()) && !st.foreign) return; }
  throw new Error(`The Browser Pilot daemon did not start. See ${LOG}`);
}

async function rpc(args) {
  await ensureDaemon();
  let final = null;
  await request('/rpc', { method: 'POST', body: { argv: args, cwd: process.cwd(), env: { tab: process.env.PILOT_TAB || undefined, browser: process.env.PILOT_BROWSER || undefined, authKey: args[0] === 'rl' ? process.env.AUTH_KEY || undefined : undefined } }, onLine: (m) => { if (m.log !== undefined) process.stderr.write(m.log + '\n'); else final = m; } });
  if (!final) throw new Error('The daemon closed the connection before answering. See ' + LOG);
  if (!final.ok) { process.stderr.write('error: ' + final.error + '\n'); if (final.stack) process.stderr.write(final.stack + '\n'); process.exit(1); }
  if (final.out !== undefined && final.out !== null) process.stdout.write((typeof final.out === 'string' ? final.out : JSON.stringify(final.out, null, 2)) + '\n');
}

async function setup() {
  const { makeIcon } = await import('./png.mjs');
  for (const s of [16, 48, 128]) { const f = path.join(EXT_DIR, `icon${s}.png`); if (!fs.existsSync(f)) fs.writeFileSync(f, makeIcon(s)); }
  const notes = [];
  // A plugin install: Claude Code loads the skills itself, and a link into this versioned folder would break at the
  // next plugin update, so nothing is linked and the command is called by its full path.
  const run = PLUGIN ? JSON.stringify(CLI) : 'pilot';
  if (PLUGIN) notes.push(`plugin   skills come from the Claude Code plugin; the command is ${run}`);
  // Otherwise make the skills visible to Claude Code and put `pilot` on PATH (plain symlinks back to this folder).
  const skills = path.join(os.homedir(), '.claude', 'skills');
  // The command a skill gets is the `name:` in its SKILL.md (/clone, /scaffold, /flow-sim, /QA, /rl-env, /rl-tasks, /parity); the link folders keep the
  // names earlier installs used, so updating does not leave a second link to the same skill.
  if (!PLUGIN && !ROOT.startsWith(skills)) for (const [dir, target, cmd] of [['browser-pilot', ROOT, 'clone'], ['site-scaffold', path.join(ROOT, 'skills', 'site-scaffold'), 'scaffold'], ['flow-sim', path.join(ROOT, 'skills', 'flow-sim'), 'flow-sim'], ['qa', path.join(ROOT, 'skills', 'qa'), 'QA'], ['rl-env', path.join(ROOT, 'skills', 'rl-env'), 'rl-env'], ['rl-tasks', path.join(ROOT, 'skills', 'rl-tasks'), 'rl-tasks'], ['parity', path.join(ROOT, 'skills', 'parity'), 'parity']]) {
    const link = path.join(skills, dir);
    try {
      ensureDir(skills);
      const cur = fs.existsSync(link) ? fs.realpathSync(link) : null;
      if (!cur) { fs.symlinkSync(target, link, 'dir'); notes.push(`skill    /${cmd} linked at ${link}`); }
      else notes.push(cur === fs.realpathSync(target) ? `skill    /${cmd}  ${link}` : `skill    /${cmd} NOT linked: ${link} already points elsewhere (${cur})`);
    } catch (e) { notes.push(`skill    could not link /${cmd}: ` + e.message); }
  }
  const bin = path.join(os.homedir(), '.local', 'bin'), binLink = path.join(bin, 'pilot');
  if (!PLUGIN) try {
    ensureDir(bin);
    let linked = null; try { linked = fs.readlinkSync(binLink); } catch {}
    // A link that leads nowhere (the entry point moved from bin/ to scripts/, or an old checkout was deleted) is replaced.
    if (linked !== null && !fs.existsSync(binLink)) fs.unlinkSync(binLink);
    if (!fs.existsSync(binLink)) fs.symlinkSync(CLI, binLink);
    const onPath = (process.env.PATH || '').split(path.delimiter).some((d) => path.resolve(d) === bin);
    const cur = fs.realpathSync(binLink);
    if (cur !== fs.realpathSync(CLI)) notes.push(`command  ${binLink} NOT linked: it already points elsewhere (${cur}). Call ${CLI}`);
    else notes.push(`command  ${binLink}${onPath ? '' : `   (not on your PATH yet: add  export PATH="$HOME/.local/bin:$PATH"  to your shell profile, or call ${CLI})`}`);
  } catch (e) { notes.push(`command  could not link pilot into ${bin}: ${e.message}. Call ${CLI}`); }
  await ensureDaemon();
  let st = await daemonStatus();
  for (let i = 0; i < 20 && st && !st.browsers; i++) { await sleep(200); st = await daemonStatus(); }
  const connected = st && st.browsers > 0;
  let copied = false;
  if (!connected && process.platform === 'darwin') { try { execFileSync('pbcopy', { input: EXT_DIR }); copied = true; } catch {} }
  const lines = [`paired   key stored in ${path.join(HOME, 'config.json')} (this Mac only, mode 600)`, ...notes, ''];
  if (connected) lines.push(`ready    ${st.browsers} browser${st.browsers > 1 ? 's' : ''} connected. Try: ${run} status`);
  else lines.push(
    'One step left, once per browser profile (about 30 seconds):',
    '  1. In Brave/Chrome open   brave://extensions   or   chrome://extensions',
    '  2. Switch on "Developer mode" (top right)',
    '  3. Click "Load unpacked" and choose this folder:',
    `       ${EXT_DIR}`,
    copied ? '     (the path is on your clipboard: in the file dialog press Cmd+Shift+G, paste, Enter)' : '',
    '',
    `It connects by itself within a few seconds. Check with: ${run} status`,
  );
  console.log(lines.filter((l) => l !== '').join('\n').replace('\nOne step', '\n\nOne step'));
}

try {
  if (!cmd || cmd === '--help' || cmd === '-h' || (cmd === 'help' && !argv[1])) console.log(HELP);
  else if (cmd === 'help') console.log(helpFor(argv[1]));
  else if (wantsHelp) console.log(helpFor(cmd));
  else if (cmd === 'setup') await setup();
  else if (cmd === 'stop') { const st = await daemonStatus(); if (st && !st.foreign) await request('/shutdown').catch(() => {}); console.log(st ? 'daemon stopped; tabs released' : 'daemon was not running'); }
  else if (cmd === 'daemon') await import('./daemon.mjs');
  else await rpc(argv);
} catch (e) { process.stderr.write('error: ' + (e.message || e) + '\n'); process.exit(1); }
