// Campaigns — manage campaigns (status, budget, owner, dates) and their daily
// activity records. Every save flows through Store → engine → all analytics.
import { esc, int, inr, pct, signed, dateLabel } from '../format.js';
import { columns, tip } from '../charts.js';
import { CAMPAIGN_STATUSES, STAGES, findBottleneck, weekly, safeDiv } from '../engine.js';
import { funnelHtml } from './overview.js';

export const title = 'Campaigns';

const COLS = [
  ['name', 'Campaign'], ['status', 'Status'], ['ownerName', 'Owner'], ['spend', 'Spend', 'n'], ['budget', 'Budget', 'n'],
  ['identified', 'Identified', 'n'], ['registrations', 'Regs', 'n'], ['confirmed', 'Confirmed', 'n'], ['attendees', 'Attended', 'n'],
  ['showRate', 'Show rate', 'n'], ['costPerRegistration', '₹ / reg', 'n'], ['costPerAttendee', '₹ / attendee', 'n'], ['regsLast7', 'Regs 7d', 'n'], ['verdict', 'Verdict'],
];

export function render(app) {
  const s = app.snap;
  const vs = (app.viewState.campaigns ||= { sort: 'spend', dir: -1 });
  const verdict = Object.fromEntries(s.decisions.map((d) => [d.campaignId, d.verdict]));
  const rows = s.campaigns.map((c) => ({ ...c, verdict: verdict[c.id] || '—' }));
  rows.sort((a, b) => {
    const x = a[vs.sort], y = b[vs.sort];
    if (typeof x === 'string' || typeof y === 'string') return String(x ?? '').localeCompare(String(y ?? '')) * vs.dir;
    return ((x ?? -Infinity) - (y ?? -Infinity)) * vs.dir;
  });
  const T = s.totals;

  app.actions.sort = (el) => { const k = el.dataset.k; vs.dir = vs.sort === k ? -vs.dir : -1; vs.sort = k; app.render(); };
  app.actions['open-campaign'] = (el) => openDrawer(app, el.dataset.id);
  app.actions['new-campaign'] = () => campaignForm(app, null);

  return `
  <p class="page-intro">All campaigns with full-funnel KPIs as of ${dateLabel(s.asOf)}. Click a row to diagnose it, edit it, or manage its daily spend and activity records. Changes save immediately and update every chart and the AI analyst.</p>
  <div class="toolbar"><button class="btn primary" data-action="new-campaign">+ New campaign</button><span class="small muted">Attribution: identified = first-touch campaign · registrations & attendance = recorded registration source · walk-ins unattributed.</span></div>
  <div class="table-wrap"><table class="t"><thead><tr>${COLS.map(([k, l, n]) => `<th class="sortable ${n || ''}" data-action="sort" data-k="${k}" aria-sort="${vs.sort === k ? (vs.dir > 0 ? 'ascending' : 'descending') : 'none'}">${l}${vs.sort === k ? (vs.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((c) => `<tr class="click" data-action="open-campaign" data-id="${esc(c.id)}">
    <td><b>${esc(c.name)}</b><div class="small muted">${esc(c.channel || '')}</div></td>
    <td>${c.id === '_none' ? '<span class="muted">—</span>' : `<span class="chip st-${esc(c.status)}">${esc(c.status)}</span>`}</td>
    <td class="small">${esc(c.ownerName || '—')}</td>
    <td class="n">${inr(c.spend)}</td><td class="n">${c.budget ? inr(c.budget) : '<span class="muted">—</span>'}</td>
    <td class="n">${int(c.identified)}</td><td class="n">${int(c.registrations)}</td><td class="n">${int(c.confirmed)}</td><td class="n">${int(c.attendees)}</td>
    <td class="n">${pct(c.showRate)}</td><td class="n">${inr(c.costPerRegistration)}</td><td class="n"><b>${inr(c.costPerAttendee)}</b></td>
    <td class="n" title="vs previous 7 days">${int(c.regsLast7)} <span class="small ${c.regTrend > 0 ? 'good-ink' : c.regTrend < 0 ? 'bad-ink' : 'muted'}">${c.regTrend === null ? '' : signed(c.regTrend * 100) + '%'}</span></td>
    <td>${c.verdict === '—' ? '<span class="muted">—</span>' : `<span class="chip ${esc(c.verdict.split(' ')[0])}">${esc(c.verdict)}</span>`}</td></tr>`).join('')}</tbody>
  <tfoot><tr><td>Total</td><td></td><td></td><td class="n">${inr(T.spend)}</td><td class="n">${inr(s.target?.budget)}</td><td class="n">${int(T.identified)}</td><td class="n">${int(T.registrations)}</td><td class="n">${int(T.confirmed)}</td><td class="n">${int(T.uniqueVisitors)}</td><td class="n">${pct(s.portfolio.showRate)}</td><td class="n">${inr(s.portfolio.costPerRegistration)}</td><td class="n">${inr(safeDiv(T.spend, T.uniqueVisitors))}</td><td></td><td></td></tr></tfoot>
  </table></div>`;
}

export function bind(app) {
  if (app.viewState.openCampaign) { const id = app.viewState.openCampaign; app.viewState.openCampaign = null; openDrawer(app, id); }
}

export function campaignForm(app, id) {
  const c = id ? app.campaignById(id) : { status: 'planned', channel: '', name: '' };
  app.modal({
    title: id ? `Edit ${c.name}` : 'New campaign',
    submitLabel: id ? 'Save changes' : 'Create campaign',
    body: `<div class="form-grid">
      <label class="field wide"><span>Name</span><input class="input" name="name" required value="${esc(c.name)}" ${c.source === 'dataset' ? 'readonly title="Dataset campaign names are fixed"' : ''}></label>
      <label class="field"><span>Channel</span><input class="input" name="channel" value="${esc(c.channel || '')}" placeholder="e.g. whatsapp"></label>
      <label class="field"><span>Status</span><select class="input" name="status">${CAMPAIGN_STATUSES.map((st) => `<option ${st === c.status ? 'selected' : ''}>${st}</option>`).join('')}</select></label>
      <label class="field"><span>Owner</span><select class="input" name="ownerId">${app.ownerOptions(c.ownerId)}</select></label>
      <label class="field"><span>Planned budget (₹)</span><input class="input" type="number" min="0" step="500" name="budget" value="${c.budget === null || c.budget === undefined ? '' : Number(c.budget) || 0}"></label>
      <label class="field"><span>Planned start</span><input class="input" type="date" name="plannedStart" value="${(c.plannedStart || '').slice(0, 10)}"></label>
      <label class="field"><span>Planned end</span><input class="input" type="date" name="plannedEnd" value="${(c.plannedEnd || '').slice(0, 10)}"></label>
      <label class="field wide"><span>Target audience</span><input class="input" name="audience" value="${esc(c.audience || '')}"></label>
      <label class="field wide"><span>Objective</span><input class="input" name="objective" value="${esc(c.objective || '')}"></label>
      <label class="field wide"><span>Notes</span><textarea class="input" name="notes">${esc(c.notes || '')}</textarea></label>
    </div>`,
    onSubmit: async (f) => {
      const patch = { ...f, budget: f.budget === '' ? null : Number(f.budget), ownerName: app.ownerName(f.ownerId || null), ownerId: f.ownerId || null,
        plannedStart: f.plannedStart ? f.plannedStart + 'T09:00:00' : null, plannedEnd: f.plannedEnd ? f.plannedEnd + 'T20:00:00' : null };
      if (c.source === 'dataset') delete patch.name;
      if (id) { await app.store.updateCampaign(id, patch); app.toast('Campaign saved'); }
      else { await app.store.addCampaign(patch); app.toast(`Created ${patch.name}`); }
    },
  });
}

function dailyForm(app, campaignId, row) {
  const r = row || { date: app.asOf, impressions: 0, clicks: 0, reach: 0, sessions: 0, regStarts: 0, spend: 0 };
  const fields = [['impressions', 'Impressions'], ['clicks', 'Clicks'], ['reach', 'Reported reach'], ['sessions', 'Landing sessions'], ['regStarts', 'Registration starts'], ['spend', 'Spend ₹ (net)']];
  app.modal({
    title: row ? `Edit ${row.id}` : 'Add daily activity record',
    body: `<p class="hint small">Counts are anonymous platform events. Spend may be negative for vendor credits.</p><div class="form-grid">
      <label class="field"><span>Date</span><input class="input" type="date" name="date" value="${esc(r.date)}" ${row && !row.userAdded ? 'readonly' : ''} required></label>
      ${fields.map(([k, l]) => `<label class="field"><span>${l}</span><input class="input" type="number" step="1" name="${k}" value="${Number(r[k]) || 0}" ${k === 'spend' ? '' : 'min="0"'}></label>`).join('')}</div>`,
    onSubmit: async (f) => {
      const patch = Object.fromEntries(fields.map(([k]) => [k, Number(f[k] || 0)]));
      if (row) await app.store.editDaily(row.id, row.userAdded ? { ...patch, date: f.date } : patch, !!row.userAdded);
      else await app.store.addDaily({ campaignId, date: f.date, platform: 'manual entry', ...patch });
      app.toast('Activity saved — analytics updated');
      openDrawer(app, campaignId);
    },
  });
}

export function openDrawer(app, id) {
  const s = app.snap;
  const c = s.campaigns.find((x) => x.id === id);
  if (!c) return;
  const meta = app.campaignById(id) || {};
  const d = s.decisions.find((x) => x.campaignId === id);
  const post = s.phase !== 'pre-event';
  const bn = findBottleneck(c, s.portfolio, post);
  const wk = weekly(s.series.length ? seriesFor(app, id) : []);
  const daily = app.ds.daily.filter((r) => r.campaignId === id).sort((a, b) => b.date.localeCompare(a.date));
  const deleted = new Set(app.store.overlay.dailyDeleted);
  const tasks = app.ds.tasks.filter((t) => t.campaignId === id);
  const stageRows = STAGES.filter((st) => post || !st.post).map((st) => {
    const v = c[st.key], b = s.portfolio[st.key];
    const gap = v !== null && b ? v / b - 1 : null;
    return `<tr><td>${esc(st.label)}</td><td class="n">${pct(v)}</td><td class="n">${pct(b)}</td><td class="n ${gap < -0.1 ? 'bad-ink' : gap > 0.1 ? 'good-ink' : ''}">${gap === null ? '—' : signed(gap * 100) + '%'}</td></tr>`;
  }).join('');

  app.drawer(`
    <div class="card-head"><div><h2>${esc(c.name)}</h2><p class="hint">${esc(meta.objective || '')}</p></div>
      ${id !== '_none' ? '<button class="btn" data-dr="edit">Edit campaign</button>' : ''}<button class="btn primary" data-dr="ask">Ask AI about it</button><button class="btn ghost" data-close aria-label="Close">✕</button></div>
    <div class="kpis" style="margin-bottom:12px">
      <div class="kpi"><div class="label">Spend</div><div class="value">${inr(c.spend)}</div><div class="meta">${c.budget ? `budget ${inr(c.budget)}` : 'no planned budget'} · ${pct(c.spendShare, 0)} of total</div></div>
      <div class="kpi"><div class="label">Registrations</div><div class="value">${int(c.registrations)}</div><div class="meta">${int(c.regsLast7)} in last 7 days</div></div>
      <div class="kpi"><div class="label">Verified attendees</div><div class="value">${int(c.attendees)}</div><div class="meta">show rate ${pct(c.showRate)}</div></div>
      <div class="kpi"><div class="label">Cost / attendee</div><div class="value">${inr(c.costPerAttendee)}</div><div class="meta">portfolio ${inr(safeDiv(s.totals.spend, s.totals.uniqueVisitors))}</div></div>
    </div>
    ${d ? `<div class="banner ${d.verdict === 'SCALE' ? 'info' : ''}"><span class="chip ${esc(d.verdict.split(' ')[0])}">${esc(d.verdict)}</span><span>${esc(d.reasons.join(' '))}</span></div>` : ''}
    <div class="grid g-2">
      <div class="card"><h3>Funnel</h3>${funnelHtml(s, c)}</div>
      <div class="card"><h3>Stage conversion vs portfolio</h3><p class="hint">${bn ? `Bottleneck: <b>${esc(bn.label)}</b> (${signed(bn.gap * 100)}% vs portfolio)` : 'No stage below portfolio.'}</p>
        <div class="table-wrap"><table class="t"><thead><tr><th>Stage</th><th class="n">This</th><th class="n">Portfolio</th><th class="n">Gap</th></tr></thead><tbody>${stageRows}</tbody></table></div>
        <h3 style="margin-top:12px">Registrations by week</h3>${columns(wk.map((w) => ({ label: dateLabel(w.week), value: w.registrations, tip: tip(`Week of ${w.week}`, [['Registrations', int(w.registrations)], ['Spend', inr(w.spend)]]) })), { height: 150 })}
      </div>
    </div>
    <div class="card" style="margin-top:14px">
      <div class="card-head"><div><h3>Daily activity & spend records</h3><p class="hint">${daily.length} records (import duplicates removed). Edited rows are highlighted; deleting excludes a row from all analytics.</p></div>${id !== '_none' ? '<button class="btn sm primary" data-dr="add-daily">+ Add record</button>' : ''}</div>
      <div class="table-wrap" style="max-height:320px"><table class="t"><thead><tr><th>Date</th><th class="n">Impr.</th><th class="n">Clicks</th><th class="n">Sessions</th><th class="n">Reg starts</th><th class="n">Spend</th><th>Source</th><th></th></tr></thead><tbody>
      ${daily.map((r) => `<tr class="${r.edited || r.userAdded ? 'edited' : ''}"><td>${esc(r.date)}</td><td class="n">${int(r.impressions)}</td><td class="n">${int(r.clicks)}</td><td class="n">${int(r.sessions)}</td><td class="n">${int(r.regStarts)}</td><td class="n">${inr(r.spend)}</td><td class="small muted">${esc(r.userAdded ? 'manual' : r.edited ? 'edited' : r.platform || '')}</td>
        <td><button class="btn sm" data-dr="edit-daily" data-id="${esc(r.id)}">Edit</button> <button class="btn sm danger" data-dr="del-daily" data-id="${esc(r.id)}" aria-label="Delete record">✕</button></td></tr>`).join('')}
      ${[...deleted].filter((x) => app.raw.daily.some((r) => r.id === x && r.campaignId === id)).map((x) => `<tr class="muted"><td colspan="7">Deleted: ${esc(x)}</td><td><button class="btn sm" data-dr="restore-daily" data-id="${esc(x)}">Restore</button></td></tr>`).join('')}
      </tbody></table></div>
    </div>
    <div class="card" style="margin-top:14px"><h3>Linked tasks</h3>${tasks.length ? `<ul class="alerts">${tasks.map((t) => `<li><span class="ic">${t.status === 'done' ? '✓' : '•'}</span><span><b>${esc(t.title)}</b> — ${esc(app.ownerName(t.ownerId))}, due ${esc(t.due || 'n/a')} · ${esc(t.status)}</span></li>`).join('')}</ul>` : '<p class="hint">No tasks yet.</p>'}</div>
  `, (root) => {
    root.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-dr]');
      if (!b) return;
      const act = b.dataset.dr;
      if (act === 'edit') campaignForm(app, id);
      if (act === 'ask') { app.closeOverlay(); app.toggleAnalyst(true); app.analyst.ask(`Diagnose ${c.name}: what is driving its performance and what should we do?`); }
      if (act === 'add-daily') dailyForm(app, id, null);
      if (act === 'edit-daily') dailyForm(app, id, app.ds.daily.find((r) => r.id === b.dataset.id));
      if (act === 'del-daily') { await app.store.deleteDaily(b.dataset.id); app.toast('Record excluded from analytics', { label: 'Undo', run: () => app.store.undo() }); openDrawer(app, id); }
      if (act === 'restore-daily') { await app.store.restoreDaily(b.dataset.id); openDrawer(app, id); }
    });
  });
}

/** Per-campaign daily series (registrations + spend) up to as-of. */
function seriesFor(app, id) {
  const s = app.snap;
  const map = new Map();
  const row = (d) => { if (!map.has(d)) map.set(d, { date: d, registrations: 0, spend: 0 }); return map.get(d); };
  for (const r of app.ds.daily) if (r.campaignId === id && r.date <= s.asOf) row(r.date).spend += r.spend;
  for (const r of s.regRows) if ((r.campaignId || '_none') === id) row(r.registeredAt.slice(0, 10)).registrations++;
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}
