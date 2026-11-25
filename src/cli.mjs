// `pilot` CLI: a thin client. It makes sure the local daemon is running, forwards the command, prints the answer.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { ROOT, HOME, EXT_DIR, ensureConfig, buildId, sleep, ensureDir } from './util.mjs';

const HELP = `Browser Pilot: drive and clone pages in the browser you are already using (Brave/Chrome/Edge/Arc).

  pilot setup                      one-time: pair + show how to load the extension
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
  pilot verify KIT [URL]           compare a rebuild with the kit: pixels, per-element style deltas, accessibility tree
      --section N  --selector CSS  --width 390  --threshold 0.97
  pilot contract KIT [BASE_URL]    replay every recorded GET against your backend and diff the JSON shapes
  pilot serve KIT [--replay]       run the kit: static mirror + recorded API, or the original app replayed offline
  pilot record start|stop          log a flow as it is clicked through: steps, screens, what appeared, API calls
  pilot explore [KIT]              discover hidden UI states (menus, tabs, dialogs) behind a write guard
  pilot crawl [--max 8]            clone several pages of the site (same origin, read-only navigation)
  pilot scrub KIT --find|--map F   find / replace personal data captured from a signed-in session

WHOLE SITE
  pilot site [URL] [--states]      capture EVERY route of the site (background tab, read-only): one kit per route template,
                                   API per route, breakpoints sampled, link graph. --max 30  --include RE  --exclude RE
  pilot site add SITE URL...       add pages the crawl could not reach
  pilot scaffold SITE|KIT          write every captured route into the codebase here, in ITS stack: route files, one
                                   component per section, exact styles (Tailwind classes or CSS), assets, fonts, links.
      --into DIR  --dry-run  --force (replace existing files)  --static (plain HTML + CSS)  --only /a,/b
  pilot site verify SITE [BASE]    render each scaffolded route and compare it with its kit; writes COVERAGE.md

SIMULATE (screens that cannot be reached for real: after a payment or submit, behind a plan, loading/empty/error)
  pilot sim on [--from KIT] [--reload]   nothing that changes data leaves this tab: each such request is answered in the
                                   browser from recorded data, labelled with its source; the page's reads are traced
  pilot sim log [N] | status       what was held, how it was answered, what the page read or looked for in vain
  pilot sim rule 'POST /api/pay' --set status=succeeded     shape an answer (--status --body --from-call --echo --set
  pilot sim rule 'GET /api/me' --set plan=pro                --del --empty --merge --hold --delay --fail --trace --once)
  pilot sim flags | values FIELD   fields that gate UI in real answers / the values the site's code compares a field with
  pilot sim state KIT NAME         save what appeared as a state of a kit  ·  pilot site add SITE --current --as /route
  pilot sim variants SITE|KIT      each route's loading / empty / error state  ·  pilot explore KIT --writes
  pilot sim off [--keep]           back to the live app (storage restored, tab reloaded)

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
      --bg                         in the background, without taking the user's focus (works there as if visible)
      --name checkout              a name to address it by   --window  in a new window   --keep-target   --no-group
  pilot tabs [--mine]              every tab; pilot's own carry a handle (t1, t2, ...) and their name
  pilot close [TAB...] | --all     close tabs pilot opened (--all: every one of them). A tab it did not open is the
                                   user's and is only closed with --force.
  pilot use TAB | focus [TAB]      make a tab the target / bring it to the front for the user
  A tab opened by a click (target=_blank, window.open, a sign-in popup) becomes pilot's own and is reported.

DRIVE
  pilot goto URL | back | forward | reload
  pilot snap [--viewport]          interactive elements + text with refs (e1, e2, ...)
  pilot click REF | hover REF | type REF TEXT [--enter] [--clear] | press KEY | select REF VALUE
  pilot upload [REF] FILE...       put files into a file input   ·   pilot dialog [accept [TEXT] | dismiss]
  pilot scroll down|up|top|bottom|REF | wait MS|SELECTOR|text=...|idle
  pilot shot [--full] [--ref R] [-o FILE] | text | html [SELECTOR] | eval JS [--isolated]
  pilot console | net [--bodies] | cookies | guard on|off | detach | stop

Target: the tab pilot opened or pinned last, else the active tab of the browser you used last.
Override with --tab t3|NAME|ID|text and --browser NAME, or set PILOT_TAB / PILOT_BROWSER for a whole shell.
REF can be a snapshot ref (e12), a CSS selector, or text=Visible label.`;

const argv = process.argv.slice(2);
const cmd = argv[0];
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
  await request('/rpc', { method: 'POST', body: { argv: args, cwd: process.cwd(), env: { tab: process.env.PILOT_TAB || undefined, browser: process.env.PILOT_BROWSER || undefined } }, onLine: (m) => { if (m.log !== undefined) process.stderr.write(m.log + '\n'); else final = m; } });
  if (!final) throw new Error('The daemon closed the connection before answering. See ' + LOG);
  if (!final.ok) { process.stderr.write('error: ' + final.error + '\n'); if (final.stack) process.stderr.write(final.stack + '\n'); process.exit(1); }
  if (final.out !== undefined && final.out !== null) process.stdout.write((typeof final.out === 'string' ? final.out : JSON.stringify(final.out, null, 2)) + '\n');
}

async function setup() {
  const { makeIcon } = await import('./png.mjs');
  for (const s of [16, 48, 128]) { const f = path.join(EXT_DIR, `icon${s}.png`); if (!fs.existsSync(f)) fs.writeFileSync(f, makeIcon(s)); }
  const notes = [];
  // Make the skill visible to Claude Code and put `pilot` on PATH (both are plain symlinks back to this folder).
  const skills = path.join(os.homedir(), '.claude', 'skills');
  if (!ROOT.startsWith(skills)) for (const [name, target] of [['browser-pilot', ROOT], ['site-scaffold', path.join(ROOT, 'skills', 'site-scaffold')], ['flow-sim', path.join(ROOT, 'skills', 'flow-sim')]]) {
    const link = path.join(skills, name);
    try {
      ensureDir(skills);
      const cur = fs.existsSync(link) ? fs.realpathSync(link) : null;
      if (!cur) { fs.symlinkSync(target, link, 'dir'); notes.push(`skill    /${name} linked at ${link}`); }
      else notes.push(cur === fs.realpathSync(target) ? `skill    /${name}  ${link}` : `skill    /${name} NOT linked: ${link} already points elsewhere (${cur})`);
    } catch (e) { notes.push(`skill    could not link ${name}: ` + e.message); }
  }
  const bin = path.join(os.homedir(), '.local', 'bin'), binLink = path.join(bin, 'pilot');
  try {
    if (fs.existsSync(bin) && !fs.existsSync(binLink)) { fs.symlinkSync(path.join(ROOT, 'bin/pilot'), binLink); notes.push(`command  ${binLink}`); }
    else if (fs.existsSync(binLink)) notes.push(`command  ${binLink}`);
  } catch {}
  await ensureDaemon();
  let st = await daemonStatus();
  for (let i = 0; i < 20 && st && !st.browsers; i++) { await sleep(200); st = await daemonStatus(); }
  const connected = st && st.browsers > 0;
  let copied = false;
  if (!connected && process.platform === 'darwin') { try { execFileSync('pbcopy', { input: EXT_DIR }); copied = true; } catch {} }
  const lines = [`paired   key stored in ${path.join(HOME, 'config.json')} (this Mac only, mode 600)`, ...notes, ''];
  if (connected) lines.push(`ready    ${st.browsers} browser${st.browsers > 1 ? 's' : ''} connected. Try: pilot status`);
  else lines.push(
    'One step left, once per browser profile (about 30 seconds):',
    '  1. In Brave/Chrome open   brave://extensions   or   chrome://extensions',
    '  2. Switch on "Developer mode" (top right)',
    '  3. Click "Load unpacked" and choose this folder:',
    `       ${EXT_DIR}`,
    copied ? '     (the path is on your clipboard: in the file dialog press Cmd+Shift+G, paste, Enter)' : '',
    '',
    'It connects by itself within a few seconds. Check with: pilot status',
  );
  console.log(lines.filter((l) => l !== '').join('\n').replace('\nOne step', '\n\nOne step'));
}

try {
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') console.log(HELP);
  else if (cmd === 'setup') await setup();
  else if (cmd === 'stop') { const st = await daemonStatus(); if (st && !st.foreign) await request('/shutdown').catch(() => {}); console.log(st ? 'daemon stopped; tabs released' : 'daemon was not running'); }
  else if (cmd === 'daemon') await import('./daemon.mjs');
  else await rpc(argv);
} catch (e) { process.stderr.write('error: ' + (e.message || e) + '\n'); process.exit(1); }
