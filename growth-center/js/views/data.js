// Data — provenance, import/export, reset, and record-level editing of the
// tables a reviewer is most likely to change (spend/activity, statuses, targets).
import { esc, int, inr, dateLabel } from '../format.js';
import { ingestWorkbook, pack, unpack } from '../ingest.js';
import { REG_STATUSES, statusAt } from '../engine.js';

export const title = 'Data & settings';
const PAGE = 25;

function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  // Local vendored SheetJS 0.20.3 first; inside the claude.ai artifact (CDN-only CSP)
  // fall back to the pinned cdnjs build.
  const load = (src) => new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => (window.XLSX ? res(window.XLSX) : rej(new Error('parser missing')));
    s.onerror = () => rej(new Error(`Could not load ${src}`));
    document.head.appendChild(s);
  });
  return load('vendor/xlsx.full.min.js').catch(() => load('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'))
    .catch(() => { throw new Error('Could not load the Excel parser.'); });
}
// Inside the claude.ai artifact, files are handed over via the `downloads`
// capability (resolved ahead of time so save() runs inside the click handler).
let downloadsNs = null;
if (typeof window !== 'undefined' && typeof window.claude?.use === 'function') window.claude.use('downloads').then((d) => { downloadsNs = d; }).catch(() => {});

function download(name, text, type = 'application/json') {
  if (downloadsNs) {
    downloadsNs.save({ filename: name, data: text }).catch((e) => { if (e?.code !== 'dismissed' && e?.code !== 'viewer_declined') console.warn('Download not saved:', e?.code); });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function render(app) {
  const vs = (app.viewState.data ||= { tab: 'daily', page: 0, q: '', campaign: '', status: '' });
  const ds = app.ds;
  const q = ds.quality;

  app.actions['data-tab'] = (el) => { vs.tab = el.dataset.t; vs.page = 0; app.render(); };
  app.actions['page'] = (el) => { vs.page = Math.max(0, vs.page + Number(el.dataset.d)); app.render(); };
  app.changes['dq'] = (el) => { vs.q = el.value; vs.page = 0; app.render(); const i = document.querySelector('[data-change="dq"]'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } };
  app.changes['dcamp'] = (el) => { vs.campaign = el.value; vs.page = 0; app.render(); };
  app.changes['dstatus'] = (el) => { vs.status = el.value; vs.page = 0; app.render(); };
  app.changes['cell'] = async (el) => {
    const row = ds.daily.find((r) => r.id === el.dataset.id);
    const v = Number(el.value);
    if (!Number.isFinite(v)) { app.toast('Enter a number'); return; }
    await app.store.editDaily(row.id, { [el.dataset.k]: v }, !!row.userAdded);
    app.toast(`${row.id} ${el.dataset.k} = ${v.toLocaleString('en-IN')} — analytics updated`, { label: 'Undo', run: () => app.store.undo() });
  };
  app.changes['regstatus'] = async (el) => {
    const versions = app.ds.histByReg.get(el.dataset.id) || [];
    const last = versions.length ? versions[versions.length - 1].effectiveAt : '';
    let eff = `${app.asOf}T23:00:00`;
    if (last >= eff) eff = new Date(Date.parse(last + 'Z') + 60000).toISOString().slice(0, 19); // after the latest version
    await app.store.changeRegistrationStatus(el.dataset.id, el.value, eff);
    app.toast(`Status version added effective ${eff.replace('T', ' ')} (history preserved)`, { label: 'Undo', run: () => app.store.undo() });
  };
  app.changes['regcamp'] = async (el) => { await app.store.changeRegistrationCampaign(el.dataset.id, el.value); app.toast('Registration re-attributed'); };
  app.actions['save-targets'] = async () => {
    const rows = [...document.querySelectorAll('[data-target-row]')].map((tr) => {
      const g = (n) => tr.querySelector(`[name="${n}"]`).value;
      return { effectiveAt: g('effectiveAt') + 'T09:00:00', version: g('version'), identifiedGoal: Number(g('identifiedGoal')), registrationGoal: Number(g('registrationGoal')), visitorsGoal: Number(g('visitorsGoal')), budget: Number(g('budget')) };
    });
    await app.store.setTargets(rows);
    app.toast('Targets saved — progress bars & alerts updated');
  };
  app.actions['add-target'] = async () => {
    const last = ds.targets[ds.targets.length - 1];
    await app.store.setTargets([...ds.targets, { ...last, effectiveAt: `${app.asOf}T09:00:00`, version: 'New target version' }]);
  };
  app.actions['import-xlsx'] = () => document.getElementById('xlsx-file').click();
  app.actions['import-ws'] = () => document.getElementById('ws-file').click();
  app.changes['xlsx-file'] = async (el) => {
    const file = el.files[0];
    if (!file) return;
    try {
      const XLSX = await loadXlsx();
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
      const raw = ingestWorkbook(XLSX, wb, file.name);
      if (!raw.campaigns.length || !raw.registrations.length) throw new Error(`Workbook missing required sheets. ${raw.warnings.join('; ')}`);
      const packed = pack(raw);
      await app.store.saveImportedRaw(packed);
      app.raw = unpack(packed); app.rawSource = 'imported';
      app.store.mutate(`Imported workbook ${file.name}`, () => `${raw.registrations.length} registrations, ${raw.daily.length} daily rows${raw.warnings.length ? '; warnings: ' + raw.warnings.join('; ') : ''}`);
      app.toast(`Imported ${file.name}${raw.warnings.length ? ' (with warnings)' : ''}`);
    } catch (e) { app.toast(`Import failed: ${e.message}`); }
  };
  app.changes['ws-file'] = async (el) => {
    const file = el.files[0];
    if (!file) return;
    try { const o = JSON.parse(await file.text()); await app.store.replaceOverlay(o); app.toast('Workspace imported'); } catch (e) { app.toast(`Invalid workspace file: ${e.message}`); }
  };
  app.actions['restore-original'] = async () => {
    await app.store.saveImportedRaw(null);
    app.raw = app.originalRaw; app.rawSource = 'original';
    app.store.mutate('Restored original RISA dataset', () => 'Imported workbook removed');
  };
  app.actions['reset-edits'] = () => app.modal({ title: 'Reset all edits?', danger: true, submitLabel: 'Reset edits', body: '<p>This removes every edit, added record, status change, target/threshold change and custom task, and restores the default plan tasks. The original dataset is untouched. You can undo once afterwards.</p>', onSubmit: () => app.store.reset() });
  app.actions['export-ws'] = () => download(`growth-center-workspace-${app.ds.today}.json`, JSON.stringify(app.store.overlay, null, 1));
  app.actions['export-csv'] = () => {
    const s = app.snap;
    const cols = ['name', 'status', 'spend', 'identified', 'registrations', 'confirmed', 'cancelled', 'waitlisted', 'attendees', 'showRate', 'costPerRegistration', 'costPerAttendee'];
    const csv = [['as_of', ...cols].join(','), ...s.campaigns.map((c) => [s.asOf, ...cols.map((k) => (typeof c[k] === 'number' ? Math.round(c[k] * 10000) / 10000 : `"${String(c[k] ?? '').replace(/"/g, '""')}"`))].join(','))].join('\n');
    download(`campaign-metrics-${s.asOf}.csv`, csv, 'text/csv');
  };

  const tabs = [['daily', 'Daily activity & spend'], ['regs', 'Registrations'], ['targets', 'Targets'], ['quality', 'Dataset & quality']];
  let body = '';
  if (vs.tab === 'daily') body = dailyTable(app, vs);
  if (vs.tab === 'regs') body = regTable(app, vs);
  if (vs.tab === 'targets') body = targetTable(app);
  if (vs.tab === 'quality') body = `<dl class="kv">
    <dt>Source</dt><dd>${esc(app.rawSource === 'imported' ? 'Imported workbook' : ds.meta.source)} ${app.rawSource === 'imported' ? '<button class="btn sm" data-action="restore-original">Restore original</button>' : ''}</dd>
    <dt>Event</dt><dd>${esc(ds.meta.eventName)} · ${esc(ds.meta.eventStart)} → ${esc(ds.meta.eventEnd)} (IST)</dd>
    <dt>History window</dt><dd>${esc(ds.meta.historyStart)} → ${esc(ds.meta.historyEnd)}</dd>
    <dt>Rows</dt><dd>${int(ds.campaigns.length)} campaigns · ${int(ds.daily.length)} daily · ${int(ds.people.length)} people · ${int(ds.interactions.length)} interactions · ${int(ds.registrations.length)} registrations · ${int(ds.history.length)} status versions · ${int(ds.checkins.length)} check-ins</dd>
    <dt>Duplicates removed</dt><dd>${Object.entries(q).map(([k, v]) => `${esc(k.replace('DuplicatesDropped', ''))}: ${int(v)}`).join(' · ')}</dd>
    <dt>Rules applied</dt><dd>End-of-day IST snapshots · latest status version ≤ cutoff · verified = admitted + verified + external · distinct people, not events · spend = net posted ledger</dd>
    <dt>Not in the data</dt><dd>Demographics, college/university names, ticket prices, venue capacity, survey/NPS, per-person acquisition cost, holdout groups, Day-2 pass redemptions, sponsor revenue (separate track).</dd>
    <dt>Storage</dt><dd>${app.store.mode === 'server' ? 'Shared server file (data/state.json)' : 'This browser (localStorage + IndexedDB)'}</dd>
  </dl>`;

  return `
  <p class="page-intro">The original RISA workbook stays untouched; every edit is a logged overlay you can export, undo or reset. To test with changed data, edit records here or import a modified copy of the workbook.</p>
  <div class="toolbar">
    <button class="btn" data-action="import-xlsx">Import modified workbook (.xlsx)</button><input type="file" id="xlsx-file" accept=".xlsx,.xls" hidden data-change="xlsx-file">
    <button class="btn" data-action="export-ws">Export workspace (JSON)</button>
    <button class="btn" data-action="import-ws">Import workspace</button><input type="file" id="ws-file" accept=".json" hidden data-change="ws-file">
    <button class="btn" data-action="export-csv">Export campaign metrics (CSV)</button>
    <span class="spacer"></span><button class="btn danger" data-action="reset-edits">Reset all edits</button>
  </div>
  <div class="toolbar">${tabs.map(([k, l]) => `<button class="btn sm ${vs.tab === k ? 'primary' : ''}" data-action="data-tab" data-t="${k}">${l}</button>`).join('')}</div>
  <div class="card">${body}</div>`;
}

function pager(vs, total) {
  const pages = Math.max(1, Math.ceil(total / PAGE));
  return `<div class="pager">${int(total)} rows · page ${vs.page + 1} / ${pages} <button class="btn sm" data-action="page" data-d="-1" ${vs.page ? '' : 'disabled'}>‹ Prev</button><button class="btn sm" data-action="page" data-d="1" ${vs.page + 1 < pages ? '' : 'disabled'}>Next ›</button></div>`;
}

function dailyTable(app, vs) {
  const rows = app.ds.daily.filter((r) => (!vs.campaign || r.campaignId === vs.campaign) && (!vs.q || r.id.toLowerCase().includes(vs.q.toLowerCase()) || r.date.includes(vs.q)))
    .sort((a, b) => b.date.localeCompare(a.date) || a.campaignId.localeCompare(b.campaignId));
  const page = rows.slice(vs.page * PAGE, vs.page * PAGE + PAGE);
  const cell = (r, k) => `<input class="cell" data-change="cell" data-id="${esc(r.id)}" data-k="${k}" type="number" value="${Number(r[k]) || 0}" aria-label="${k} for ${esc(r.id)}">`;
  return `<div class="toolbar"><input class="input" data-change="dq" placeholder="Search activity ID or date…" value="${esc(vs.q)}" style="width:240px"><select class="input" data-change="dcamp"><option value="">All campaigns</option>${app.campaignOptions(vs.campaign, { includeNone: false })}</select><span class="small muted">Edit a number and press Enter/Tab — totals, verdicts and the AI analyst use the new value immediately.</span></div>
  <div class="table-wrap"><table class="t"><thead><tr><th>Activity ID</th><th>Date</th><th>Campaign</th><th class="n">Impressions</th><th class="n">Clicks</th><th class="n">Sessions</th><th class="n">Reg starts</th><th class="n">Spend ₹</th></tr></thead><tbody>
  ${page.map((r) => `<tr class="${r.edited || r.userAdded ? 'edited' : ''}"><td class="small">${esc(r.id)}</td><td>${esc(r.date)}</td><td>${esc(app.campaignById(r.campaignId)?.name || r.campaignId)}</td><td class="n">${cell(r, 'impressions')}</td><td class="n">${cell(r, 'clicks')}</td><td class="n">${cell(r, 'sessions')}</td><td class="n">${cell(r, 'regStarts')}</td><td class="n">${cell(r, 'spend')}</td></tr>`).join('')}
  </tbody></table></div>${pager(vs, rows.length)}`;
}

function regTable(app, vs) {
  const s = app.snap;
  const ql = vs.q.toLowerCase();
  const rows = app.ds.registrations.filter((r) => {
    if (vs.campaign && r.campaignId !== vs.campaign) return false;
    const p = app.ds.personById.get(r.personId);
    if (ql && !(r.id.toLowerCase().includes(ql) || r.personId.toLowerCase().includes(ql) || (p?.name || '').toLowerCase().includes(ql))) return false;
    if (vs.status && statusAt(app.ds, r.id, s.cutoff) !== vs.status) return false;
    return true;
  });
  const page = rows.slice(vs.page * PAGE, vs.page * PAGE + PAGE);
  return `<div class="toolbar"><input class="input" data-change="dq" placeholder="Search name, person or registration ID…" value="${esc(vs.q)}" style="width:260px">
    <select class="input" data-change="dcamp"><option value="">All campaigns</option>${app.campaignOptions(vs.campaign, { includeNone: false })}</select>
    <select class="input" data-change="dstatus"><option value="">Any status</option>${REG_STATUSES.map((x) => `<option ${vs.status === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
    <span class="small muted">Status changes append a new history version effective ${dateLabel(app.asOf)} 23:00 — earlier snapshots stay unchanged.</span></div>
  <div class="table-wrap"><table class="t"><thead><tr><th>Registration</th><th>Person</th><th>Type</th><th>Registered</th><th>Campaign (source)</th><th>Status as of ${dateLabel(app.asOf)}</th><th>Attended</th></tr></thead><tbody>
  ${page.map((r) => { const p = app.ds.personById.get(r.personId); const st = statusAt(app.ds, r.id, s.cutoff); const future = r.registeredAt > s.cutoff; return `<tr class="${r.edited ? 'edited' : ''}"><td class="small">${esc(r.id)}</td><td>${esc(p?.name || '')} <span class="small muted">${esc(r.personId)}</span></td><td class="small">${esc(p?.type || '')}</td><td class="small">${esc(r.registeredAt.replace('T', ' ').slice(0, 16))}</td>
    <td><select class="input" style="width:170px" data-change="regcamp" data-id="${esc(r.id)}">${app.campaignOptions(r.campaignId, { includeNone: false })}</select></td>
    <td>${future ? '<span class="muted small">not yet registered</span>' : `<select class="input" style="width:130px" data-change="regstatus" data-id="${esc(r.id)}">${REG_STATUSES.map((x) => `<option ${x === st ? 'selected' : ''}>${x}</option>`).join('')}</select>`}</td>
    <td>${s.visitors.has(r.personId) ? '✓' : '<span class="muted">—</span>'}</td></tr>`; }).join('')}
  </tbody></table></div>${pager(vs, rows.length)}`;
}

function targetTable(app) {
  return `<p class="hint">Each version takes effect at its date; the version in force at the selected as-of date drives progress bars, alerts and the analyst's "vs target" answers.</p>
  <div class="table-wrap"><table class="t"><thead><tr><th>Effective</th><th>Version</th><th class="n">Identified goal</th><th class="n">Registration goal</th><th class="n">Visitor goal</th><th class="n">Budget ₹</th></tr></thead><tbody>
  ${app.ds.targets.map((t) => `<tr data-target-row><td><input class="input" type="date" name="effectiveAt" value="${esc(t.effectiveAt.slice(0, 10))}"></td><td><input class="input" name="version" value="${esc(t.version)}"></td>
    ${['identifiedGoal', 'registrationGoal', 'visitorsGoal', 'budget'].map((k) => `<td class="n"><input class="input" type="number" min="0" name="${k}" value="${Number(t[k]) || 0}" style="width:120px;text-align:right"></td>`).join('')}</tr>`).join('')}
  </tbody></table></div><div class="modal-actions"><button class="btn" data-action="add-target">+ Add version</button><button class="btn primary" data-action="save-targets">Save targets</button></div>
  <p class="small muted">Current budget in force: ${inr(app.snap.target?.budget)}.</p>`;
}
