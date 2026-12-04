// The tabs pilot opened itself: which they are, what they are called, and so which of them it may close without asking.
// A tab is pilot's own when `pilot open` made it, when a capture made it to work in, or when it was opened from a tab
// pilot was driving at that moment (a link with target=_blank, window.open, a sign-in popup). Every other tab is the
// user's. The extension remembers the list for the browser session (a tab id means nothing after that), so it survives
// a restart of the daemon; with an older extension build or a direct DevTools connection it lives in memory only.
import { sleep } from './util.mjs';

const ver = (b) => String((b.info && b.info.ext) || '0').split('.').map(Number);
/** Does this browser's extension keep the list itself (build 0.3 or newer)? */
export const keepsTabs = (b) => b.kind === 'extension' && (ver(b)[0] > 0 || ver(b)[1] >= 3);
/** How long after a pilot command a tab opened from that tab still counts as opened by the command. */
const CAUSED_MS = 3000;
export const GROUP = 'Pilot';

export class Workspace {
  constructor(bridge) {
    this.bridge = bridge;
    this.mem = new Map();     // browser id -> Map(tab id -> entry), for browsers that do not keep the list themselves
    this.high = new Map();    // browser id -> highest handle number given out, so a handle is not reused straight away
    this.seen = new Map();    // browser id -> Map(tab id -> entry) as last listed: what an extension reload makes it forget
    this.news = new Map();    // "browser:tab" -> what tabs opened from that tab came to, not yet shown to anyone
    this.busy = new Map();    // "browser:tab" -> promises: a tab opened from that tab is still being matched and recorded
    this.works = new Set();   // "browser:tab" of working tabs captures made for themselves: nobody but pilot is ever in those
    this.expects = [];        // a page pilot is attached to said it is opening a window; waiting for the tab to show up
    this.arrivals = [];       // the browser said a tab was created; waiting for a page to have said it opened one
    bridge.on('event', (b, opener, method, p) => {
      if (method !== 'Pilot.tabOpened' || p.tabId == null) return;
      if (b.kind !== 'extension') return void this._wait(b, opener, this._adopt(b, p.tabId, opener, this._caused(b, opener)));   // DevTools names the real opener
      const a = { b, tabId: p.tabId, front: p.opener, t: Date.now() };
      this.arrivals.push(a);
      setTimeout(() => this._forget(this.arrivals, a), 4000).unref();
      this._pair();
    });
  }
  _forget(list, x) { const i = list.indexOf(x); if (i >= 0) list.splice(i, 1); }
  _caused(b, opener) { const s = this.bridge.sessions.get(b.id + ':' + opener); return !!s && (s.acting > 0 || Date.now() - (s.lastAct || 0) < CAUSED_MS); }
  _wait(b, opener, job) {
    const k = b.id + ':' + opener;
    if (!this.busy.has(k)) this.busy.set(k, new Set());
    this.busy.get(k).add(job);
    job.catch(() => {}).then(() => { const set = this.busy.get(k); if (set) { set.delete(job); if (!set.size) this.busy.delete(k); } });
  }
  _note(b, opener, entry) { const k = b.id + ':' + opener; if (!this.news.has(k)) this.news.set(k, []); this.news.get(k).push(entry); }

  /**
   * A page pilot is attached to reports that it is opening a window (Page.windowOpen). That, and not the browser's
   * "opener" field, says which tab a new tab really came from. `mine`: a pilot command was acting on the page just then.
   */
  expect(s, p) {
    const b = s.browser;
    if (b.kind !== 'extension') return;
    const x = { b, opener: s.tabId, url: String(p.url || ''), t: Date.now(), mine: this._caused(b, s.tabId) };
    x.done = new Promise((r) => { x.settle = r; });
    this._wait(b, x.opener, x.done);
    if (!keepsTabs(b)) { if (x.mine) this._note(b, x.opener, { lost: 'old', url: x.url }); return x.settle(); }   // this build cannot say which tab it was
    this.expects.push(x);
    setTimeout(() => { if (this.expects.includes(x)) { this._forget(this.expects, x); if (x.mine) this._note(b, x.opener, { lost: 'none', url: x.url }); x.settle(); } }, 1500).unref();
    this._pair();
  }
  /** Match what pages said they opened with the tabs that appeared: the same browser, the same moment, the same address. */
  async _pair() {
    if (this.pairing) { this.again = true; return; }
    this.pairing = true;
    try {
      do {
        this.again = false;
        for (const x of [...this.expects]) {
          const near = this.arrivals.filter((a) => a.b === x.b && a.t > x.t - 800 && a.t < x.t + 1500);
          let hit = near.find((a) => a.front === x.opener && near.length === 1) || null;     // the opener was in front and nothing else opened: no doubt
          for (const a of hit ? [] : near) {
            const t = await x.b.chrome('tabs.get', a.tabId).catch(() => null);
            const u = t ? String(t.pendingUrl || t.url || '') : null;
            if (u === null) { this._forget(this.arrivals, a); continue; }                    // closed again already
            if (!u || u === 'about:blank' || !x.url || x.url === 'about:blank' || u.split('#')[0] === x.url.split('#')[0]) { hit = a; break; }
          }
          if (!hit || !this.expects.includes(x)) continue;
          this._forget(this.expects, x); this._forget(this.arrivals, hit);
          this._adopt(x.b, hit.tabId, x.opener, x.mine).catch(() => {}).then(x.settle);
        }
      } while (this.again);
    } finally { this.pairing = false; }
  }
  _mem(b) { if (!this.mem.has(b.id)) this.mem.set(b.id, new Map()); return this.mem.get(b.id); }

  /** Pilot's own tabs in this browser that are still open, oldest first. */
  async list(b) {
    let rows;
    if (keepsTabs(b)) rows = await b.request({ type: 'own', op: 'list' }, 8000);
    else {
      const live = new Set((await b.tabs()).map((t) => t.id)), m = this._mem(b);
      for (const id of [...m.keys()]) if (!live.has(id)) m.delete(id);
      rows = [...m.values()];
    }
    rows.sort((x, y) => (x.n || Infinity) - (y.n || Infinity));
    for (const r of rows) if ((r.n || 0) > (this.high.get(b.id) || 0)) this.high.set(b.id, r.n);
    // Tabs the extension took back from the "Pilot" group have no handle yet. After a reload of the extension the tab ids
    // are the same and this daemon still knows them: they get their handle and name back. After a browser restart the
    // ids are new: they get a new handle and no name.
    const before = this.seen.get(b.id) || new Map();
    for (const r of rows) if (!r.n) {
      const old = before.get(r.tabId);
      if (old && old.n) Object.assign(r, { n: old.n, by: old.by, t: old.t, ...(old.name ? { name: old.name } : {}), ...(old.opener != null ? { opener: old.opener } : {}) });
      else { r.n = (this.high.get(b.id) || 0) + 1; this.high.set(b.id, r.n); }
      if (keepsTabs(b)) { const { tabId, ...meta } = r; await b.request({ type: 'own', op: 'add', tabId, meta }, 8000).catch(() => {}); }
    }
    this.seen.set(b.id, new Map(rows.map((r) => [r.tabId, { ...r }])));
    return rows;
  }
  async get(b, tabId) { return (await this.list(b)).find((e) => e.tabId === tabId) || null; }
  /** By handle (t3) or by name. */
  async find(b, q) {
    const want = String(q).toLowerCase();
    return (await this.list(b)).find((e) => 't' + e.n === want || (e.name && e.name.toLowerCase() === want)) || null;
  }
  /** Give one of pilot's own tabs a name (a tab taken back after a restart, reused by `pilot open --name`). */
  async rename(b, tabId, name) {
    const e = await this.get(b, tabId);
    if (!e) return null;
    const { tabId: _, ...meta } = { ...e, name };
    if (keepsTabs(b)) await b.request({ type: 'own', op: 'add', tabId, meta }, 8000);
    else this._mem(b).set(tabId, { ...e, name });
    return { ...e, name };
  }
  /** by: 'open' (pilot open), 'tab' (opened from a tab pilot was driving), 'work' (a capture's own working tab). */
  async add(b, tabId, { by = 'open', name = null, opener = null } = {}) {
    if (by === 'work') this.works.add(b.id + ':' + tabId);   // at once, before anything is awaited: the tab is about to be used
    await this.list(b);                                    // brings the handle counter up to date
    const n = (this.high.get(b.id) || 0) + 1; this.high.set(b.id, n);
    const entry = { tabId, n, by, t: Date.now(), ...(name ? { name } : {}), ...(opener != null ? { opener } : {}) };
    if (keepsTabs(b)) { const { tabId: _, ...meta } = entry; await b.request({ type: 'own', op: 'add', tabId, meta }, 8000); }
    else this._mem(b).set(tabId, entry);
    return entry;
  }
  async remove(b, tabId) {
    this.works.delete(b.id + ':' + tabId);
    if (keepsTabs(b)) return b.request({ type: 'own', op: 'remove', tabId }, 8000).catch(() => false);
    return this._mem(b).delete(tabId);
  }
  /** Show pilot's tabs as one tab group in the tab strip. Only a courtesy: browsers and windows without groups just skip it. */
  async group(b, tabIds) {
    if (!keepsTabs(b) || !tabIds.length) return false;
    try { await b.request({ type: 'group', tabIds, title: GROUP }, 8000); return true; } catch { return false; }
  }

  /** A tab was opened from `opener`. It is pilot's if the opener is, or if a pilot command was acting on the opener just then. */
  /** A tab opened from `opener` is pilot's own if the opener is, or if a pilot command made the opener open it. */
  async _adopt(b, tabId, opener, mine) {
    const rows = await this.list(b), parent = rows.find((e) => e.tabId === opener);
    if (rows.some((e) => e.tabId === tabId) || (!parent && !mine)) return;             // known already / the user opened it from a tab of their own
    const entry = await this.add(b, tabId, { by: 'tab', opener });
    this._note(b, opener, entry);
    await this.group(b, [tabId]);
  }
  /** What tabs opened from this tab came to, since the last call. Each is reported once, to the command that caused it. */
  async take(b, opener) {
    const k = b.id + ':' + opener, jobs = this.busy.get(k);
    if (jobs && jobs.size) await Promise.race([Promise.allSettled([...jobs]), sleep(2200)]);   // one is being matched right now
    const v = this.news.get(k) || [];
    this.news.delete(k);
    return v;
  }
  /** The pinned target, remembered by the browser so that it outlives a restart of the daemon. */
  async pin(b, tabId) { if (b && keepsTabs(b)) await b.request({ type: 'own', op: 'pin', tabId }, 8000).catch(() => {}); }
  async pinned(b) { return keepsTabs(b) ? b.request({ type: 'own', op: 'pinned' }, 8000).catch(() => null) : null; }
}

export const handleOf = (e) => 't' + e.n;
