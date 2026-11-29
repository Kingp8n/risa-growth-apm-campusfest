// Decide — scale/fix/stop with reasons, a budget what-if simulator, the five
// bets checked against live guardrails, and editable thresholds/assumptions.
import { esc, int, inr, pct, signed } from '../format.js';
import { simulateShift } from '../engine.js';
import { evaluateBets } from '../bets.js';

export const title = 'Decide: scale, change or stop';

const ACTION_FOR = {
  SCALE: (d) => `Scale ${d.campaign}: add budget in 20% steps while cost stays ≤ threshold`,
  FIX: (d) => `Fix ${d.campaign}: improve ${d.bottleneck ? d.bottleneck.label.toLowerCase() : 'weakest stage'}`,
  STOP: (d) => `Stop / cut ${d.campaign} and reallocate budget`,
  HOLD: (d) => `Hold ${d.campaign}: monitor weekly`,
};

export function render(app) {
  const s = app.snap;
  const post = s.phase !== 'pre-event';
  const vs = (app.viewState.decide ||= { shifts: {} });
  const sim = simulateShift(s, vs.shifts);
  const bets = evaluateBets(s);
  const T = s.thresholds, A = s.assumptions;
  const totalShift = Object.values(vs.shifts).reduce((a, b) => a + b, 0);

  app.actions['decision-task'] = (el) => {
    const d = s.decisions.find((x) => x.campaignId === el.dataset.id);
    const c = app.campaignById(d.campaignId);
    taskModal(app, { title: ACTION_FOR[d.verdict]?.(d) || `Review ${d.campaign}`, campaignId: d.campaignId, ownerId: c?.ownerId, priority: d.verdict === 'STOP' ? 'high' : 'medium', rationale: d.reasons.join(' ') });
  };
  app.actions['set-status'] = async (el) => {
    await app.store.updateCampaign(el.dataset.id, { status: el.dataset.status });
    app.toast(`${app.campaignById(el.dataset.id)?.name} marked ${el.dataset.status}`, { label: 'Undo', run: () => app.store.undo() });
  };
  app.actions['sim-reset'] = () => { vs.shifts = {}; app.render(); };
  app.actions['sim-preset'] = () => {
    const stop = s.decisions.filter((d) => d.verdict === 'STOP');
    const scale = s.decisions.filter((d) => d.verdict === 'SCALE');
    vs.shifts = {};
    let pool = 0;
    for (const d of stop) { const c = s.campaigns.find((x) => x.id === d.campaignId); const cut = Math.round((c.spend * 0.5) / 1000) * 1000; vs.shifts[d.campaignId] = -cut; pool += cut; }
    for (const d of scale) vs.shifts[d.campaignId] = Math.round(pool / Math.max(1, scale.length) / 1000) * 1000;
    app.render();
  };
  app.actions['sim-task'] = () => {
    const lines = sim.rows.filter((r) => r.newSpend !== r.spend).map((r) => `${r.campaign}: ${inr(r.spend)} → ${inr(r.newSpend)} (${signed(r.delta)} attendees)`);
    taskModal(app, { title: `Reallocate budget (${signed(sim.net)} projected attendees)`, priority: 'high', rationale: lines.join('; ') + ` | Model: ${sim.assumption}` });
  };
  app.changes['sim'] = (el) => { vs.shifts[el.dataset.id] = Number(el.value); const keep = app.view; app.render(); if (keep) document.querySelector(`[data-change="sim"][data-id="${el.dataset.id}"]`)?.focus(); };
  app.actions['save-thresholds'] = async () => {
    const q = (n) => Number(document.querySelector(`[name="${n}"]`).value);
    await app.store.setThresholds({ scaleCostRatio: q('scaleCostRatio'), stopCostRatio: q('stopCostRatio'), qualityTolerance: q('qualityTolerance') / 100, minSample: q('minSample') });
    await app.store.setAssumptions({ showRatePrior: q('showRatePrior') / 100, walkInPrior: q('walkInPrior'), forecastWindowDays: q('forecastWindowDays'), responseElasticity: q('responseElasticity') });
    app.toast('Rules updated — verdicts and projections recalculated');
  };

  const camps = s.campaigns.filter((c) => c.id !== '_none');
  return `
  <p class="page-intro">Rules turn evidence into decisions. Each verdict lists the numbers behind it; change thresholds below and every verdict, alert and AI answer updates. ${post ? '' : '<b>Pre-event:</b> verdicts use leading indicators because attendance is not yet observable.'}</p>
  <div class="card">
    <div class="card-head"><div><h2>Campaign decisions</h2><p class="hint">Turn any decision into a tracked task, or apply a status change directly.</p></div></div>
    <div class="table-wrap"><table class="t"><thead><tr><th>Campaign</th><th>Verdict</th><th>Evidence</th><th>Bottleneck</th><th>Act</th></tr></thead><tbody>
    ${s.decisions.map((d) => {
      const c = app.campaignById(d.campaignId);
      return `<tr><td><b>${esc(d.campaign)}</b><div class="small muted">status: ${esc(c?.status || '—')}</div></td><td><span class="chip ${esc(d.verdict.split(' ')[0])}">${esc(d.verdict)}</span></td>
      <td class="small">${d.reasons.map(esc).join('<br>')}</td><td class="small">${d.bottleneck ? `${esc(d.bottleneck.label)}<br><span class="bad-ink">${signed(d.bottleneck.gap * 100)}% vs portfolio</span>` : '<span class="muted">none</span>'}</td>
      <td><div style="display:flex;gap:4px;flex-wrap:wrap"><button class="btn sm primary" data-action="decision-task" data-id="${esc(d.campaignId)}">Create task</button>
      ${d.verdict === 'STOP' && c?.status !== 'paused' ? `<button class="btn sm danger" data-action="set-status" data-id="${esc(d.campaignId)}" data-status="paused">Pause</button>` : ''}
      ${c?.status === 'paused' ? `<button class="btn sm" data-action="set-status" data-id="${esc(d.campaignId)}" data-status="active">Resume</button>` : ''}</div></td></tr>`;
    }).join('')}
    </tbody></table></div>
  </div>

  <div class="grid g-21" style="margin-top:14px">
    <div class="card">
      <div class="card-head"><div><h2>Budget what-if</h2><p class="hint">Move money between campaigns and see projected ${esc(sim.basis)}. <span class="tag assume">model</span> ${esc(sim.assumption)}</p></div>
        <button class="btn sm" data-action="sim-preset">Cut STOPs 50% → SCALEs</button><button class="btn sm" data-action="sim-reset">Reset</button></div>
      ${camps.map((c) => {
        const r = sim.rows.find((x) => x.campaignId === c.id) || { delta: 0, newSpend: c.spend };
        const v = vs.shifts[c.id] || 0;
        const lim = Math.max(20000, Math.round(c.spend / 1000) * 1000);
        return `<div class="slider-row"><span><b>${esc(c.name)}</b><br><span class="small muted">${inr(c.spend)} now</span></span>
          <input type="range" data-change="sim" data-id="${esc(c.id)}" min="${-Math.round(c.spend / 1000) * 1000}" max="${lim}" step="1000" value="${v}" aria-label="Budget change for ${esc(c.name)}" ${c.spend <= 0 ? 'disabled title="No spend history to calibrate"' : ''}>
          <span class="num ${v > 0 ? 'good-ink' : v < 0 ? 'bad-ink' : 'muted'}">${v ? signed(v).replace(/^([+−])/, '$1₹') : '±₹0'}</span>
          <span class="num ${r.delta > 0.5 ? 'good-ink' : r.delta < -0.5 ? 'bad-ink' : 'muted'}">${signed(r.delta)} att.</span></div>`;
      }).join('')}
      <div class="toolbar" style="margin-top:10px;justify-content:space-between">
        <span>Net budget change <b class="num">${signed(totalShift).replace(/^([+−])/, '$1₹')}</b> · projected <b class="num">${int(sim.before)} → ${int(sim.after)}</b> (${signed(sim.net)} ${esc(post ? 'attendees' : 'expected attendees')})</span>
        <button class="btn sm primary" data-action="sim-task" ${Object.keys(vs.shifts).length ? '' : 'disabled'}>Save as task</button>
      </div>
      ${sim.warnings.map((w) => `<div class="small warn-ink">⚠ ${esc(w)}</div>`).join('')}
      ${totalShift > 0 && s.target && s.totals.spend + totalShift > s.target.budget ? `<div class="small bad-ink">⚠ This plan exceeds the approved budget of ${inr(s.target.budget)} by ${inr(s.totals.spend + totalShift - s.target.budget)}.</div>` : ''}
    </div>
    <div class="card">
      <h2>Decision rules & assumptions</h2><p class="hint">Saved to the workspace and logged.</p>
      <div class="form-grid" style="grid-template-columns:1fr 1fr">
        <label class="field"><span>SCALE if cost ≤ × portfolio</span><input class="input" name="scaleCostRatio" type="number" step="0.05" min="0.1" value="${Number(T.scaleCostRatio)}"></label>
        <label class="field"><span>STOP if cost ≥ × portfolio</span><input class="input" name="stopCostRatio" type="number" step="0.05" min="1" value="${Number(T.stopCostRatio)}"></label>
        <label class="field"><span>Quality tolerance (pts)</span><input class="input" name="qualityTolerance" type="number" step="1" min="0" value="${Math.round(Number(T.qualityTolerance) * 100)}"></label>
        <label class="field"><span>Min outcomes for a verdict</span><input class="input" name="minSample" type="number" step="1" min="1" value="${Number(T.minSample)}"></label>
        <label class="field"><span>Show-rate prior % <span class="tag assume">A</span></span><input class="input" name="showRatePrior" type="number" step="1" min="1" max="100" value="${Math.round(Number(A.showRatePrior) * 100)}"></label>
        <label class="field"><span>Walk-in prior <span class="tag assume">A</span></span><input class="input" name="walkInPrior" type="number" step="5" min="0" value="${Number(A.walkInPrior)}"></label>
        <label class="field"><span>Run-rate window (days)</span><input class="input" name="forecastWindowDays" type="number" step="1" min="3" max="60" value="${Number(A.forecastWindowDays)}"></label>
        <label class="field"><span>Spend elasticity <span class="tag assume">A</span></span><input class="input" name="responseElasticity" type="number" step="0.05" min="0.1" max="1" value="${Number(A.responseElasticity)}"></label>
      </div>
      <div class="modal-actions"><button class="btn primary" data-action="save-thresholds">Apply rules</button></div>
    </div>
  </div>

  <div class="section-title"><h2>Strategy bets vs live guardrails</h2><p>Slide-3 thresholds evaluated on current data via 2025 proxy campaigns.</p></div>
  <div class="grid g-3">${bets.map((b) => `<div class="bet-card">
    <div class="rank">Bet ${b.rank} · proxy ${esc(b.proxy)}</div><h3>${esc(b.name)}</h3>
    <div class="small">${esc(b.concept)}</div>
    <div class="small"><b>KPI:</b> ${esc(b.kpi)} = <b class="num">${esc(b.display)}</b> <span class="chip ${b.verdict === 'CHANGE' ? 'FIX' : b.verdict.split(' ')[0]}">${esc(b.verdict)}</span></div>
    <div class="thresh"><div class="s ${b.verdict === 'SCALE' ? 'on' : ''}">${esc(b.labels[0])}</div><div class="c ${b.verdict === 'CHANGE' ? 'on' : ''}">${esc(b.labels[1])}</div><div class="x ${b.verdict === 'STOP' ? 'on' : ''}">${esc(b.labels[2])}</div></div>
    <div class="small muted"><b>Leading signals:</b> ${esc(b.leading)}<br><b>Risk:</b> ${esc(b.risk)}</div>
  </div>`).join('')}</div>`;
}

export function taskModal(app, preset = {}) {
  app.modal({
    title: 'Create task',
    submitLabel: 'Create task',
    body: `<div class="form-grid">
      <label class="field wide"><span>Task</span><input class="input" name="title" required value="${esc(preset.title || '')}"></label>
      <label class="field"><span>Owner</span><select class="input" name="ownerId">${app.ownerOptions(preset.ownerId)}</select></label>
      <label class="field"><span>Due</span><input class="input" type="date" name="due" value="${esc(preset.due || '')}"></label>
      <label class="field"><span>Priority</span><select class="input" name="priority">${['high', 'medium', 'low'].map((p) => `<option ${p === (preset.priority || 'medium') ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      <label class="field"><span>Campaign</span><select class="input" name="campaignId">${app.campaignOptions(preset.campaignId)}</select></label>
      <label class="field wide"><span>Rationale / evidence</span><textarea class="input" name="rationale">${esc(preset.rationale || '')}</textarea></label>
    </div>`,
    onSubmit: async (f) => {
      await app.store.addTask({ ...f, campaignId: f.campaignId || null, ownerId: f.ownerId || null, due: f.due || null });
      app.toast('Task created', { label: 'View', run: () => app.go('execute') });
    },
  });
}
