// app.js — shell: boot, state, time machine, navigation, shared UI helpers.
// Every edit goes Store.mutate → recompute() → re-render, so analytics are
// always derived from the current data (nothing is cached across edits).
import { unpack } from './ingest.js';
import { createDataset, compute, defaultAsOf, addDays, daysBetween } from './engine.js';
import { Store } from './store.js';
import { esc, dateLong, todayIso } from './format.js';
import { installTooltips } from './charts.js';
import * as overview from './views/overview.js';
import * as campaigns from './views/campaigns.js';
import * as diagnose from './views/diagnose.js';
import * as decide from './views/decide.js';
import * as plan from './views/plan.js';
import * as execute from './views/execute.js';
import * as data from './views/data.js';
import { mountAnalyst } from './analyst/panel.js';

const ICON = {
  overview: '<path d="M3 13h8V3H3zm0 8h8v-6H3zm10 0h8V11h-8zm0-18v6h8V3z"/>',
  campaigns: '<path d="M3 11v2h3l5 4V7L6 11zm13.5 1A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/>',
  diagnose: '<path d="M15.5 14h-.8l-.3-.3A6.5 6.5 0 1 0 14 15.5l.3.3v.8l5 5 1.5-1.5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"/>',
  decide: '<path d="M14 6l-1-2H5v17h2v-7h5l1 2h7V6z"/>',
  plan: '<path d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5z"/>',
  execute: '<path d="M19 3h-4.2A3 3 0 0 0 9.2 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm-9 14-4-4 1.4-1.4L10 14.2l6.6-6.6L18 9z"/>',
  data: '<path d="M12 3C7 3 3 4.8 3 7v10c0 2.2 4 4 9 4s9-1.8 9-4V7c0-2.2-4-4-9-4zm0 2c4.4 0 7 1.4 7 2s-2.6 2-7 2-7-1.4-7-2 2.6-2 7-2z"/>',
  chat: '<path d="M4 4h16v12H7l-3 3z"/>',
};
const VIEWS = { overview, campaigns, diagnose, decide, plan, execute, data };
const NAV = [
  ['overview', 'Overview'], ['campaigns', 'Campaigns'], ['diagnose', 'Diagnose'], ['decide', 'Decide'],
  ['plan', 'Bengaluru plan'], ['execute', 'Tasks & actions'], ['data', 'Data'],
];

export const app = {
  raw: null, rawSource: 'original', plan: null, store: null, ds: null, snap: null, asOf: null,
  view: 'overview', actions: {}, changes: {}, viewState: {}, snapCache: new Map(),

  async boot() {
    const root = document.getElementById('root');
    root.innerHTML = '<div class="empty" style="padding:80px">Loading CampusFest Growth Center…</div>';
    try {
      const seed = window.__SEED__ || (await (await fetch('data/seed.json')).json());
      this.originalRaw = unpack(seed);
      this.plan = window.__PLAN__ || (await fetch('data/plan.json').then((r) => (r.ok ? r.json() : null)).catch(() => null));
      this.store = await new Store().init();
      const imported = await this.store.loadImportedRaw();
      this.raw = imported ? unpack(imported) : this.originalRaw;
      this.rawSource = imported ? 'imported' : 'original';
      this.store.subscribe((m) => { if (m.changed) { this.recompute(); this.render(); } else this.renderSaveState(); });
      const hash = location.hash.replace('#', '');
      if (VIEWS[hash]) this.view = hash;
      this.recompute();
      this.asOf = defaultAsOf(this.ds);
      this.shell(root);
      installTooltips(document);
      this.analyst = mountAnalyst(this, document.getElementById('analyst'));
      this.render();
      window.addEventListener('hashchange', () => { const h = location.hash.replace('#', ''); if (VIEWS[h] && h !== this.view) this.go(h); });
    } catch (e) {
      console.error(e);
      root.innerHTML = `<div class="empty" style="padding:80px"><b>Could not load the dataset.</b><br>${esc(e.message)}<br><br>If you opened index.html directly from disk, run <code>npm start</code> or open <code>dist/index.html</code> instead.</div>`;
    }
  },

  recompute() {
    this.ds = createDataset(this.raw, this.store.overlay);
    this.ds.today = todayIso();
    this.snapCache.clear();
    if (this.asOf) this.snap = this.snapshot(this.asOf);
  },
  snapshot(asOf) {
    if (!this.snapCache.has(asOf)) this.snapCache.set(asOf, compute(this.ds, asOf));
    return this.snapCache.get(asOf);
  },
  setAsOf(d) {
    const lo = this.ds.meta.historyStart, hi = this.ds.meta.historyEnd;
    if (!d) return;
    this.asOf = d < lo ? lo : d > hi ? hi : d;
    this.snap = this.snapshot(this.asOf);
    this.render();
  },

  shell(root) {
    root.innerHTML = `
    <div class="app" id="app">
      <nav class="sidebar" aria-label="Main">
        <div class="brand"><div class="brand-mark">GC</div><div><b>Growth Center</b><small>CampusFest · Attendee growth</small></div></div>
        ${NAV.map(([k, l]) => `<button class="nav-btn" data-action="go" data-view="${k}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICON[k]}</svg>${l}</button>`).join('')}
        <div class="nav-sep"></div>
        <button class="nav-btn" data-action="toggle-analyst"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICON.chat}</svg>AI Growth Analyst</button>
        <div class="sidebar-foot" id="side-foot"></div>
      </nav>
      <header class="topbar" id="topbar"></header>
      <main class="main" id="main" tabindex="-1"></main>
      <aside class="analyst" id="analyst" aria-label="AI Growth Analyst"></aside>
    </div>
    <div class="toasts" id="toasts" aria-live="polite"></div>`;
    root.addEventListener('click', (e) => {
      const el = e.target.closest('[data-action]');
      if (!el || el.disabled) return;
      const fn = this.actions[el.dataset.action];
      if (fn) { e.preventDefault(); fn(el, e); }
    });
    root.addEventListener('change', (e) => {
      const el = e.target.closest('[data-change]');
      if (!el) return;
      const fn = this.changes[el.dataset.change];
      if (fn) fn(el, e);
    });
    root.addEventListener('input', (e) => {
      const el = e.target.closest('[data-input]');
      if (!el) return;
      const fn = this.changes[el.dataset.input];
      if (fn) fn(el, e);
    });
    this.actions.go = (el) => this.go(el.dataset.view);
    this.actions['toggle-analyst'] = () => this.toggleAnalyst();
    this.actions.preset = (el) => this.setAsOf(el.dataset.date);
    this.actions.undo = () => { if (this.store.undo()) this.toast('Undid last change'); else this.toast('Nothing to undo'); };
    this.changes.asof = (el) => this.setAsOf(el.value);
    this.changes['asof-range'] = (el) => this.setAsOf(addDays(this.ds.meta.historyStart, Number(el.value)));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeOverlay();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !/input|textarea|select/i.test(document.activeElement?.tagName)) { e.preventDefault(); this.actions.undo(); }
    });
  },

  go(view) {
    if (!VIEWS[view]) return;
    this.view = view;
    if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
    this.render();
    document.getElementById('main').scrollTop = 0;
  },
  toggleAnalyst(force) {
    const el = document.getElementById('app');
    const on = force ?? !el.classList.contains('with-analyst');
    el.classList.toggle('with-analyst', on);
    if (on) this.analyst?.focus();
  },

  renderTopbar() {
    const m = this.ds.meta;
    const span = daysBetween(m.historyStart, m.historyEnd);
    const presets = [
      ['2025-02-15', 'Feb 15'], ['2025-03-15', 'Target revised'], ['2025-03-29', 'T-14'], ['2025-04-12', 'Day 1'], [m.historyEnd, 'Final'],
    ].filter(([d]) => d >= m.historyStart && d <= m.historyEnd);
    const phase = this.snap.phase;
    document.getElementById('topbar').innerHTML = `
      <div><h1>${esc(VIEWS[this.view].title)}</h1><div class="sub">${esc(m.eventName)} · ${dateLong(m.eventStart)}–${dateLong(m.eventEnd)} · data: ${esc(this.rawSource === 'imported' ? 'imported workbook' : m.source)}</div></div>
      <div class="spacer"></div>
      <div class="timemachine" title="View every metric exactly as it was known at the end of this day (IST). No later outcome leaks in.">
        <label for="asof">As of</label>
        <input type="date" id="asof" data-change="asof" value="${esc(this.asOf)}" min="${esc(m.historyStart)}" max="${esc(m.historyEnd)}">
        <input type="range" aria-label="Scrub date" data-change="asof-range" min="0" max="${span}" value="${daysBetween(m.historyStart, this.asOf)}">
        ${presets.map(([d, l]) => `<button class="preset" data-action="preset" data-date="${esc(d)}">${l}</button>`).join('')}
        <span class="phase ${phase}">${phase.replace('-', ' ')}</span>
      </div>
      <button class="btn sm" data-action="undo" title="Undo last change (Ctrl+Z)">Undo</button>
      <span class="save-state" id="save-state"></span>
      <button class="btn primary" data-action="toggle-analyst">Ask the analyst</button>`;
    this.renderSaveState();
  },
  renderSaveState() {
    const el = document.getElementById('save-state');
    if (!el) return;
    const s = this.store;
    el.className = 'save-state' + (s.error ? ' dirty' : '');
    el.textContent = s.saving ? 'Saving…' : s.error ? `⚠ ${s.error}` : `Saved · ${s.mode === 'server' ? 'shared server' : s.mode === 'artifact' ? 'shared workspace' : 'this browser'}`;
    const foot = document.getElementById('side-foot');
    if (foot) foot.innerHTML = `<b>Storage:</b> ${s.mode === 'server' ? 'server file (shared)' : 'browser (local)'}<br><b>Edits:</b> ${s.overlay.log.length} logged change(s)<br><b>Dataset:</b> ${this.rawSource}`;
  },

  render() {
    if (!this.snap) this.snap = this.snapshot(this.asOf);
    this.actions = { go: this.actions.go, 'toggle-analyst': this.actions['toggle-analyst'], preset: this.actions.preset, undo: this.actions.undo, ...(this.analystActions || {}) };
    this.changes = { asof: this.changes.asof, 'asof-range': this.changes['asof-range'], ...(this.analystChanges || {}) };
    document.querySelectorAll('.nav-btn[data-view]').forEach((b) => b.setAttribute('aria-current', b.dataset.view === this.view ? 'page' : 'false'));
    this.renderTopbar();
    const main = document.getElementById('main');
    const V = VIEWS[this.view];
    main.innerHTML = V.render(this);
    V.bind?.(this, main);
    this.analyst?.refreshContext?.();
  },

  // ---------- shared UI helpers ----------
  toast(text, action) {
    const host = document.getElementById('toasts');
    const t = document.createElement('div');
    t.className = 'toast';
    const span = document.createElement('span'); span.textContent = text; t.appendChild(span);
    if (action) { const b = document.createElement('button'); b.textContent = action.label; b.onclick = () => { action.run(); t.remove(); }; t.appendChild(b); }
    host.appendChild(t);
    setTimeout(() => t.remove(), action ? 7000 : 3500);
  },
  closeOverlay() { document.querySelectorAll('.overlay').forEach((o) => o.remove()); },
  /** Modal form. fields html must contain named inputs; onSubmit gets FormData object. */
  modal({ title, body, submitLabel = 'Save', onSubmit, danger = false, wide = false }) {
    this.closeOverlay();
    const ov = document.createElement('div');
    ov.className = 'overlay center';
    ov.innerHTML = `<form class="modal" ${wide ? 'style="width:min(820px,96vw)"' : ''} role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${body}<div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button>${onSubmit ? `<button class="btn ${danger ? 'danger' : 'primary'}" type="submit">${esc(submitLabel)}</button>` : ''}</div></form>`;
    document.body.appendChild(ov);
    const form = ov.querySelector('form');
    ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('[data-close]')) ov.remove(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(form).entries());
      const res = await onSubmit?.(fd, form);
      if (res !== false) ov.remove();
    });
    form.querySelector('input,select,textarea,button')?.focus();
    return form;
  },
  drawer(html, bind) {
    this.closeOverlay();
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = `<div class="drawer" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(ov);
    ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('[data-close]')) ov.remove(); });
    bind?.(ov.querySelector('.drawer'));
    return ov;
  },

  // ---------- lookups ----------
  owners() { return { ...this.ds.owners }; },
  ownerName(id) { return id ? this.ds.owners[id] || id : 'Unassigned'; },
  campaignById(id) { return this.ds.campaigns.find((c) => c.id === id); },
  campaignOptions(selected, { includeNone = true } = {}) {
    return (includeNone ? `<option value="">— none —</option>` : '') + this.ds.campaigns.map((c) => `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  },
  ownerOptions(selected) {
    return `<option value="">Unassigned</option>` + Object.entries(this.owners()).map(([id, n]) => `<option value="${esc(id)}" ${id === selected ? 'selected' : ''}>${esc(n)}</option>`).join('');
  },
};

window.GrowthCenter = app; // handy for debugging & browser QA
app.boot();
