// Overview — "are we on track, and what needs attention right now?"
import { esc, int, inr, pct, dateLabel } from '../format.js';
import { lineChart, tip } from '../charts.js';
import { safeDiv } from '../engine.js';

export const title = 'Command center';

function kpi(label, value, goal, { sub = '', fmt = int, badge = '', projected = null } = {}) {
  const ratio = goal ? value / goal : null;
  const pr = projected !== null && goal ? projected / goal : null;
  return `<div class="kpi">
    <div class="label"><span>${esc(label)}</span>${badge}</div>
    <div class="value">${fmt(value)}${goal ? ` <small>/ ${fmt(goal)}</small>` : ''}</div>
    ${goal ? `<div class="meter" title="${pct(ratio, 0)} of goal"><i style="width:${Math.min(100, (ratio || 0) * 100)}%;background:${ratio >= 1 ? 'var(--good)' : 'var(--series-1)'}"></i>${pr !== null ? `<b style="left:${Math.min(99.5, pr * 100)}%" title="Projected ${pct(pr, 0)}"></b>` : ''}</div>` : ''}
    <div class="meta">${goal ? `${pct(ratio, 0)} of goal` : ''}${sub ? (goal ? ' · ' : '') + sub : ''}</div>
  </div>`;
}

export function funnelHtml(snap, c = null) {
  const T = c || snap.totals;
  const post = snap.phase !== 'pre-event';
  const attendees = c ? c.attendees : T.registeredAttendees;
  const anon = [
    ['Impressions', T.impressions, 'platform events'],
    ['Clicks', T.clicks, 'events, not people'],
    ['Landing sessions', T.sessions, 'incl. repeats'],
    ['Registration starts', T.regStarts, 'form-start events'],
  ];
  const known = [
    ['Identified people', c ? c.identified : T.identifiedFromCampaigns, 'first-touch attributed'],
    ['Registrations', T.registrations, 'distinct people'],
    ['Confirmed', T.confirmed, 'latest status'],
    ['Verified attendees', attendees, post ? 'admitted + verified' : 'event not started'],
  ];
  const bar = (rows, max, color) => rows.map(([l, v, s], i) => {
    const conv = i ? safeDiv(v, rows[i - 1][1]) : null;
    const low = conv !== null && conv < 0.5 && rows === known;
    return `${i ? `<div class="funnel-row"><span></span><div class="funnel-conv ${low ? 'low' : ''}">↓ ${pct(conv)} ${low ? '— leak' : ''}</div><span></span></div>` : ''}
      <div class="funnel-row"><div class="fl">${esc(l)}<small>${esc(s)}</small></div>
      <div class="funnel-bar"><i style="width:${max ? Math.max(0.6, (v / max) * 100) : 0}%;background:${color}" data-tip="${tip(l, [['Count', int(v)], ['Step conversion', conv === null ? '—' : pct(conv)]])}"></i></div>
      <div class="fv">${int(v)}</div></div>`;
  }).join('');
  return `<div class="funnel-divider">Anonymous campaign activity (counts of events)</div>${bar(anon, anon[0][1], 'var(--seq-250)')}
    <div class="funnel-divider" style="margin-top:12px">Identified people → attendance</div>${bar(known, known[0][1], 'var(--seq-550)')}
    ${!c && post ? `<div class="small muted" style="margin-top:8px">+ ${int(T.walkIns)} verified walk-ins without registration → <b>${int(T.uniqueVisitors)}</b> unique external visitors. Clicks → identified (${pct(safeDiv(known[0][1], T.clicks))}) is not a true conversion: anonymous events vs people.</div>` : ''}`;
}

export function render(app) {
  const s = app.snap;
  const t = s.target || {};
  const T = s.totals;
  const post = s.phase !== 'pre-event';
  const proj = s.projection;
  const cpa = safeDiv(T.spend, T.uniqueVisitors);
  const series = s.series;
  let cum = 0;
  const cumRegs = series.map((x) => (cum += x.registrations));
  let cs = 0;
  const cumSpend = series.map((x) => (cs += x.spend));
  const decisions = s.decisions;
  const order = { STOP: 0, FIX: 1, SCALE: 2, HOLD: 3 };

  app.actions['open-campaign'] = (el) => { app.viewState.openCampaign = el.dataset.id; app.go('campaigns'); };
  app.actions['ask'] = (el) => { app.toggleAnalyst(true); app.analyst.ask(el.dataset.q); };

  return `
  ${app.rawSource === 'imported' ? '<div class="banner info">Viewing an imported workbook. Reset in Data → Dataset to return to the original RISA data.</div>' : ''}
  <p class="page-intro">Everything below is recomputed from the source records as of <b>${dateLabel(s.asOf)} 23:59 IST</b> (${esc(t.version || 'no target')} in force). Move the date to replay the campaign and see what was knowable at the time.</p>
  <div class="kpis">
    ${kpi('Verified unique visitors', T.uniqueVisitors, t.visitorsGoal, { projected: proj.visitors, sub: post ? `${int(T.registeredAttendees)} registered + ${int(T.walkIns)} walk-ins` : `projected ${int(proj.visitors)}`, badge: '<span class="tag">north star</span>' })}
    ${kpi('Registrations (distinct people)', T.registrations, t.registrationGoal, { projected: proj.registrations, sub: post ? `${pct(safeDiv(T.confirmed, T.registrations), 0)} confirmed` : `projected ${int(proj.registrations)}` })}
    ${kpi('Identified external people', T.identified, t.identifiedGoal, { sub: `${int(T.identified - T.identifiedFromCampaigns)} without campaign` })}
    ${kpi('Marketing spend', T.spend, t.budget, { fmt: inr, projected: proj.spend, sub: post ? `${inr((t.budget || 0) - T.spend)} unspent` : `run-rate ${inr(proj.spend)}` })}
    ${kpi(post ? 'Cost per verified visitor' : 'Cost per registration', post ? cpa : safeDiv(T.spend, T.registrations), null, { fmt: inr, sub: post ? 'spend ÷ unique visitors' : 'spend ÷ registrations' })}
    ${kpi('Confirmed → attended', post ? safeDiv(T.attendedConfirmed, T.confirmed) : null, null, { fmt: (v) => (v === null ? '—' : pct(v)), sub: post ? `${int(T.confirmed - T.attendedConfirmed)} confirmed no-shows` : 'available after the event' })}
  </div>

  <div class="grid g-21" style="margin-top:14px">
    <div class="card">
      <div class="card-head"><div><h2>Growth funnel</h2><p class="hint">Two populations: anonymous platform events and identified people. They are not divided into each other as a conversion rate.</p></div>
      <button class="btn sm" data-action="ask" data-q="Where is the biggest bottleneck in our funnel right now, and what should we do about it?">Diagnose with AI</button></div>
      ${funnelHtml(s)}
    </div>
    <div class="card">
      <h2>What needs attention</h2>
      <p class="hint">Rule-based alerts from the current data.</p>
      <ul class="alerts">${s.alerts.length ? s.alerts.map((a) => `<li class="${a.level}"><span class="ic">${a.level === 'bad' ? '!' : '•'}</span><span>${esc(a.text)}</span></li>`).join('') : '<li class="good"><span class="ic">✓</span><span>No alerts — all tracked metrics are within thresholds.</span></li>'}</ul>
      <h3 style="margin-top:14px">Projection to event day</h3>
      <dl class="kv small" style="margin-top:6px">
        <dt>Basis</dt><dd>${esc(proj.basis)}</dd>
        <dt>Registrations</dt><dd>${int(proj.registrations)} ${t.registrationGoal ? `(${pct(proj.registrations / t.registrationGoal, 0)} of goal)` : ''}</dd>
        <dt>Visitors</dt><dd>${int(proj.visitors)} ${t.visitorsGoal ? `(${pct(proj.visitors / t.visitorsGoal, 0)} of goal)` : ''}</dd>
        <dt>Spend</dt><dd>${inr(proj.spend)}</dd>
      </dl>
      <p class="small muted" style="margin:6px 0 0">${esc(proj.note)}</p>
    </div>
  </div>

  <div class="grid g-2" style="margin-top:14px">
    <div class="card"><h2>Cumulative registrations vs goal</h2><p class="hint">Distinct external people, by registration date.</p>
      ${lineChart({ x: series.map((x) => x.date), series: [{ name: 'Registrations', color: '#257de0', values: cumRegs }], goal: t.registrationGoal ?? null, goalLabel: 'Goal', area: true, markers: [{ x: '2025-03-15', label: 'target revised' }] })}
    </div>
    <div class="card"><h2>Cumulative spend vs approved budget</h2><p class="hint">Net posted ledger (credits reduce spend).</p>
      ${lineChart({ x: series.map((x) => x.date), series: [{ name: 'Spend', color: '#1b64be', values: cumSpend }], goal: t.budget ?? null, goalLabel: 'Budget', format: inr, area: true })}
    </div>
  </div>

  <div class="card" style="margin-top:14px">
    <div class="card-head"><div><h2>Decision board</h2><p class="hint">Scale / Fix / Stop / Hold from ${post ? 'cost per verified attendee and show rate' : 'leading indicators (cost per expected attendee, confirmation rate)'} vs the portfolio. Thresholds are editable in Decide.</p></div>
    <button class="btn sm" data-action="go" data-view="decide">Open Decide</button></div>
    <div class="table-wrap"><table class="t"><thead><tr><th>Campaign</th><th>Verdict</th><th class="n">Spend</th><th class="n">${post ? 'Attendees' : 'Confirmed'}</th><th class="n">Cost / ${post ? 'attendee' : 'exp. attendee'}</th><th class="n">${post ? 'Show rate' : 'Confirm rate'}</th><th>Why</th></tr></thead><tbody>
    ${decisions.slice().sort((a, b) => (order[a.verdict] ?? 9) - (order[b.verdict] ?? 9)).map((d) => {
      const c = s.campaigns.find((x) => x.id === d.campaignId);
      return `<tr class="click" data-action="open-campaign" data-id="${esc(d.campaignId)}"><td><b>${esc(d.campaign)}</b></td><td><span class="chip ${d.verdict.split(' ')[0]}">${esc(d.verdict)}</span></td><td class="n">${inr(c.spend)}</td><td class="n">${int(post ? c.attendees : c.confirmed)}</td><td class="n">${inr(d.cost)}</td><td class="n">${pct(d.quality)}</td><td class="small">${esc(d.reasons.slice(1).join(' ') || d.reasons[0])}</td></tr>`;
    }).join('')}
    </tbody></table></div>
  </div>`;
}
