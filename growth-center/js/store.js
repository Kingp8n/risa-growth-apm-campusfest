// store.js — persistence + all mutations. The original dataset is never
// modified: user changes live in an "overlay" (edits, new rows, tasks, log)
// that createDataset() merges on top. Backends, in order of preference:
//   1. server  — node server.mjs  (shared JSON file, survives browsers)
//   2. local   — browser localStorage / IndexedDB (static hosting, artifact)
import { uid, todayIso } from './format.js';

const LS_KEY = 'campusfest.gc.overlay.v1';
const IDB_NAME = 'campusfest-gc';
const DB_DOC = 'workspace/main'; // artifact db document (shared, ≤256 KiB)

export function defaultOverlay() {
  const t = (title, ownerId, due, campaignId, priority, rationale, status = 'todo') => ({
    id: uid('T'), title, ownerId, due, campaignId, priority, rationale, status, source: 'plan', createdAt: new Date().toISOString(),
  });
  return {
    version: 1,
    campaignEdits: {}, newCampaigns: [], dailyEdits: {}, dailyDeleted: [], newDaily: [],
    statusChanges: [], registrationEdits: {}, targets: null, assumptions: {}, thresholds: {},
    owners: { GL: 'Growth Lead' },
    tasks: [
      t('Cut Paid Social to retargeting-only; cap at ₹35k', 'T04', '2026-12-15', 'C02', 'high', 'Paid Social: ₹274 per verified attendee vs ₹134 portfolio; 50% show rate (2025).'),
      t('Move creator spend to sponsor-funded barter deals', 'T05', '2026-12-20', 'C03', 'high', 'Creator Partners: ₹337 per attendee — worst in portfolio.'),
      t('Sign 10 pilot colleges for Club Squad Passes', 'T03', '2027-01-10', 'C04', 'high', 'College Partnerships had the best show rate (85.6%). Pilot gate: ≥22 regs per college.'),
      t('Switch referral reward to trigger on friend check-in', 'T06', '2027-01-05', 'C05', 'medium', 'Referrals: ₹69/attendee (best). Target k-factor ≥ 0.20 (2025: 0.143).'),
      t('Build WhatsApp reminder + 72h re-confirm flow with 10% holdout', 'GL', '2026-12-30', null, 'high', '575 confirmed no-shows in 2025; email nurture showed ~0 pt lift.', 'doing'),
      t('Recruit 60 ambassadors on pay-per-verified-attendee terms', 'T03', '2027-01-20', 'C01', 'medium', 'Ambassadors: ₹108/attendee, 75% show — pay on outcome, not sign-ups.'),
      t('Design Day-2 friend pass redemption tracking (QR)', 'T04', '2027-02-01', null, 'low', 'Day-2 friend redemptions are not captured in the 2025 data — needed to measure Bet 3.'),
      t('Post-mortem: deduplicate check-in imports & document attribution', 'GL', '2026-11-25', null, 'low', '20 duplicate check-in rows and 2 duplicate spend rows found in source.', 'done'),
    ],
    log: [],
  };
}

function idb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key) {
  try {
    const db = await idb();
    return await new Promise((res, rej) => { const r = db.transaction('kv').objectStore('kv').get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  } catch { return undefined; }
}
async function idbSet(key, value) {
  const db = await idb();
  return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(value, key); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
}

export class Store {
  constructor() {
    this.mode = 'local';
    this.overlay = defaultOverlay();
    this.undoStack = [];
    this.listeners = new Set();
    this.saving = false;
    this.lastSaved = null;
    this.error = null;
  }

  async init() {
    if (/^https?:/.test(location.protocol)) {
      try {
        const r = await fetch('api/state', { headers: { accept: 'application/json' } });
        if (r.ok && (r.headers.get('content-type') || '').includes('json')) {
          const body = await r.json();
          if (body && body.ok) {
            this.mode = 'server';
            this.overlay = body.overlay ? migrate(body.overlay) : defaultOverlay();
            this.serverHasRaw = !!body.hasRaw;
            this.serverLlm = body.llm || null;
            return this;
          }
        }
      } catch { /* static hosting — fall through */ }
    }
    // claude.ai artifact: shared workspace document via the `db` capability.
    if (typeof window !== 'undefined' && typeof window.claude?.use === 'function') {
      try {
        const db = await Promise.race([window.claude.use('db'), new Promise((r) => setTimeout(() => r(null), 8000))]);
        if (db) {
          const snap = await Promise.race([db.doc(DB_DOC).get(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))]);
          this.db = db;
          this.mode = 'artifact';
          if (snap.exists && typeof snap.data()?.json === 'string') this.overlay = migrate(JSON.parse(snap.data().json));
          return this;
        }
      } catch { /* fall back to browser storage */ }
    }
    try {
      const s = localStorage.getItem(LS_KEY);
      if (s) this.overlay = migrate(JSON.parse(s));
    } catch (e) { this.error = 'Browser storage unavailable — changes will last only for this session.'; }
    return this;
  }

  /** Imported (replacement) raw dataset, if any. */
  async loadImportedRaw() {
    if (this.mode === 'server' && this.serverHasRaw) {
      try { const r = await fetch('api/raw'); if (r.ok) return await r.json(); } catch { /* ignore */ }
    }
    return (await idbGet('raw')) || null;
  }
  async saveImportedRaw(packed) {
    if (this.mode === 'server') {
      const r = await fetch('api/raw', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packed) });
      if (!r.ok) throw new Error('Server rejected dataset');
      this.serverHasRaw = !!packed;
      return;
    }
    await idbSet('raw', packed);
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(meta) { for (const fn of this.listeners) fn(meta); }

  async persist() {
    this.saving = true;
    this.emit({ saving: true });
    try {
      if (this.mode === 'server') {
        const r = await fetch('api/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(this.overlay) });
        if (!r.ok) throw new Error(`Save failed (${r.status})`);
      } else if (this.mode === 'artifact') {
        try {
          await this.db.doc(DB_DOC).set({ json: JSON.stringify(this.overlay), savedAt: new Date().toISOString() });
        } catch (e) {
          // View-only viewers cannot write the shared workspace: keep a private copy instead.
          try { localStorage.setItem(LS_KEY, JSON.stringify(this.overlay)); } catch { /* sandboxed */ }
          throw new Error(e?.code === 'quota_exceeded' ? 'Workspace too large to save' : 'View-only: changes kept for this session only');
        }
      } else {
        localStorage.setItem(LS_KEY, JSON.stringify(this.overlay));
      }
      this.lastSaved = new Date();
      this.error = null;
    } catch (e) {
      this.error = e.message || 'Save failed';
    } finally {
      this.saving = false;
      this.emit({ saved: true });
    }
  }

  /** Apply a mutation with undo + audit log, then persist. */
  mutate(label, fn, actor = 'user') {
    this.undoStack.push(JSON.stringify(this.overlay));
    if (this.undoStack.length > 40) this.undoStack.shift();
    const detail = fn(this.overlay);
    this.overlay.log.unshift({ at: new Date().toISOString(), actor, action: label, detail: detail || '' });
    this.overlay.log = this.overlay.log.slice(0, 300);
    this.emit({ changed: true, label });
    return this.persist();
  }

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.overlay = JSON.parse(prev);
    this.emit({ changed: true, label: 'Undo' });
    this.persist();
    return true;
  }

  async reset() {
    this.mutate('Reset all edits', (o) => { const fresh = defaultOverlay(); Object.keys(o).forEach((k) => delete o[k]); Object.assign(o, fresh); return 'Restored original dataset view and default plan tasks'; });
  }

  // ---------------- Domain mutations ----------------
  updateCampaign(id, patch, actor) {
    return this.mutate(`Updated campaign ${id}`, (o) => {
      const nc = o.newCampaigns.find((c) => c.id === id);
      if (nc) Object.assign(nc, patch);
      else o.campaignEdits[id] = { ...(o.campaignEdits[id] || {}), ...patch };
      return Object.entries(patch).map(([k, v]) => `${k} → ${v}`).join(', ');
    }, actor);
  }
  addCampaign(c, actor) {
    const id = c.id || `N${String(Date.now()).slice(-5)}`;
    return this.mutate(`Created campaign ${c.name}`, (o) => { o.newCampaigns.push({ ...c, id, createdAt: todayIso() + 'T09:00:00' }); return `${id} (${c.channel || 'n/a'})`; }, actor).then(() => id);
  }
  editDaily(id, patch, isUserRow) {
    return this.mutate(`Edited daily record ${id}`, (o) => {
      if (isUserRow) Object.assign(o.newDaily.find((r) => r.id === id) || {}, patch);
      else o.dailyEdits[id] = { ...(o.dailyEdits[id] || {}), ...patch };
      return Object.entries(patch).map(([k, v]) => `${k} = ${v}`).join(', ');
    });
  }
  addDaily(row) {
    return this.mutate(`Added daily record for ${row.campaignId}`, (o) => { o.newDaily.push({ ...row, id: row.id || uid('AD-USR') }); return `${row.date}: spend ₹${row.spend}`; });
  }
  deleteDaily(id) {
    return this.mutate(`Deleted daily record ${id}`, (o) => {
      o.newDaily = o.newDaily.filter((r) => r.id !== id);
      if (!o.dailyDeleted.includes(id)) o.dailyDeleted.push(id);
    });
  }
  restoreDaily(id) {
    return this.mutate(`Restored daily record ${id}`, (o) => { o.dailyDeleted = o.dailyDeleted.filter((x) => x !== id); delete o.dailyEdits[id]; });
  }
  changeRegistrationStatus(registrationId, status, effectiveAt) {
    return this.mutate(`Registration ${registrationId} → ${status}`, (o) => { o.statusChanges.push({ id: uid('UH'), registrationId, effectiveAt, status }); return `effective ${effectiveAt}`; });
  }
  changeRegistrationCampaign(registrationId, campaignId) {
    return this.mutate(`Registration ${registrationId} re-attributed`, (o) => { o.registrationEdits[registrationId] = { ...(o.registrationEdits[registrationId] || {}), campaignId }; return `campaign → ${campaignId}`; });
  }
  setTargets(targets) { return this.mutate('Edited targets', (o) => { o.targets = targets; return `${targets.length} version(s)`; }); }
  setAssumptions(a) { return this.mutate('Edited assumptions', (o) => { o.assumptions = { ...o.assumptions, ...a }; return JSON.stringify(a); }); }
  setThresholds(t) { return this.mutate('Edited decision thresholds', (o) => { o.thresholds = { ...o.thresholds, ...t }; return JSON.stringify(t); }); }
  addTask(task, actor) {
    const full = { id: uid('T'), status: 'todo', priority: 'medium', createdAt: new Date().toISOString(), source: actor === 'ai' ? 'ai' : 'manual', ...task };
    return this.mutate(`Created task "${full.title}"`, (o) => { o.tasks.push(full); return full.rationale || ''; }, actor).then(() => full);
  }
  updateTask(id, patch, actor) {
    return this.mutate(`Updated task ${id}`, (o) => { const t = o.tasks.find((x) => x.id === id); if (t) Object.assign(t, patch, { updatedAt: new Date().toISOString() }); return Object.entries(patch).map(([k, v]) => `${k} → ${v}`).join(', '); }, actor);
  }
  deleteTask(id) { return this.mutate(`Deleted task ${id}`, (o) => { o.tasks = o.tasks.filter((t) => t.id !== id); }); }
  addOwner(id, name) { return this.mutate(`Added owner ${name}`, (o) => { o.owners[id] = name; }); }
  replaceOverlay(next) { return this.mutate('Imported workspace', (o) => { const m = migrate(next); Object.keys(o).forEach((k) => delete o[k]); Object.assign(o, m); }); }
}

function migrate(o) {
  const d = defaultOverlay();
  if (!o || typeof o !== 'object' || Array.isArray(o)) return d;
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const arr = (v) => (Array.isArray(v) ? v : []);
  const nums = (v) => Object.fromEntries(Object.entries(obj(v)).filter(([, x]) => typeof x === 'number' && Number.isFinite(x)));
  return {
    ...d, ...o,
    campaignEdits: obj(o.campaignEdits), newCampaigns: arr(o.newCampaigns), dailyEdits: obj(o.dailyEdits), dailyDeleted: arr(o.dailyDeleted).map(String),
    newDaily: arr(o.newDaily), statusChanges: arr(o.statusChanges), registrationEdits: obj(o.registrationEdits),
    targets: Array.isArray(o.targets) ? o.targets : null, assumptions: nums(o.assumptions), thresholds: nums(o.thresholds),
    owners: { ...d.owners, ...obj(o.owners) }, tasks: Array.isArray(o.tasks) ? o.tasks : d.tasks, log: arr(o.log),
  };
}
