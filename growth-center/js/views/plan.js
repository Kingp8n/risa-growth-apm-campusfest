// Bengaluru plan — the Slide-1/2 target model (analysis/model.py → data/plan.json).
import { esc, int, inr, pct } from '../format.js';
import { hbars, tip } from '../charts.js';

export const title = 'Bengaluru plan: target model';

export function render(app) {
  const P = app.plan;
  if (!P) return '<div class="empty">data/plan.json not found. Run <code>python analysis/model.py</code>.</div>';
  const vs = (app.viewState.plan ||= { scenario: 'base' });
  const sc = P[vs.scenario];
  app.actions['scenario'] = (el) => { vs.scenario = el.dataset.s; app.render(); };
  const f = P.facts_2025;
  return `
  <p class="page-intro">Target for the next edition in <b>Bengaluru</b> (India's #1 district by number of colleges, per the AISHE figures in the README). Every rate is a 2025 <span class="tag fact">F</span> fact from this dataset or a labelled <span class="tag assume">A</span> assumption. Same ₹3.0L budget cap as 2025.</p>
  <div class="kpis">
    <div class="kpi"><div class="label">2025 actual</div><div class="value">${int(f.visitors)}</div><div class="meta">${inr(f.spend)} spent · ${inr(f.spend / f.visitors)} / visitor</div></div>
    <div class="kpi"><div class="label">Base case</div><div class="value">${int(P.base.attendees)}</div><div class="meta">${(P.base.attendees / f.visitors).toFixed(2)}× · ${inr(P.base.cpa)} / visitor · ${inr(P.base.reserve)} reserve</div></div>
    <div class="kpi"><div class="label">Stretch</div><div class="value">${int(P.stretch.attendees)}</div><div class="meta">${(P.stretch.attendees / f.visitors).toFixed(2)}× · ${inr(P.stretch.cpa)} / visitor</div></div>
    <div class="kpi"><div class="label">Capacity check (stretch)</div><div class="value">${int(P.stretch.peak_day)} <small>/ ${int(P.capacity_assumption_per_day)}</small></div><div class="meta">peak-day visitors vs venue/day <span class="tag assume">A</span></div></div>
  </div>
  <div class="card" style="margin-top:14px">
    <div class="card-head"><div><h2>Funnel by audience: reach → registrations → attendees</h2><p class="hint">${esc(sc.name)} scenario · ${int(sc.registrations)} registrations · ${int(sc.confirmed)} confirmed · ${int(sc.attendees)} verified visitors · ${inr(sc.spend)} cash.</p></div>
      <button class="btn sm ${vs.scenario === 'base' ? 'primary' : ''}" data-action="scenario" data-s="base">Base</button><button class="btn sm ${vs.scenario === 'stretch' ? 'primary' : ''}" data-action="scenario" data-s="stretch">Stretch</button></div>
    <div class="table-wrap"><table class="t"><thead><tr><th>Bet / channel</th><th>Audience</th><th class="n">Reach</th><th class="n">Regs</th><th class="n">Show</th><th class="n">Attendees</th><th class="n">Budget</th><th>Basis</th></tr></thead><tbody>
    ${sc.rows.map((r) => `<tr><td><b>${esc(r.bet)}</b></td><td class="small">${esc(r.audience)}<div class="muted">${esc(r.reach_basis)}</div></td><td class="n">${int(r.reach)}</td><td class="n">${r.regs ? int(r.regs) : '—'}</td><td class="n">${r.show ? pct(r.show) : '—'}</td><td class="n"><b>${int(r.attendees)}</b></td><td class="n">${inr(r.budget)}</td><td class="small">${esc(r.basis)}</td></tr>`).join('')}
    </tbody><tfoot><tr><td>Total</td><td></td><td></td><td class="n">${int(sc.registrations)}</td><td></td><td class="n">${int(sc.attendees)}</td><td class="n">${inr(sc.spend)}</td><td class="small">Reserve ${inr(sc.reserve)}</td></tr></tfoot></table></div>
  </div>
  <div class="grid g-2" style="margin-top:14px">
    <div class="card"><h2>Prioritisation (score = incremental × confidence ÷ effort)</h2><p class="hint">Incremental attendees vs the same channel's 2025 result. Effort in team person-weeks.</p>
      <div class="table-wrap"><table class="t"><thead><tr><th>#</th><th>Bet</th><th class="n">+Base</th><th class="n">+Stretch</th><th class="n">Conf.</th><th class="n">Effort</th><th class="n">Score</th></tr></thead><tbody>
      ${P.priorities.map((p, i) => `<tr><td>${i + 1}</td><td><b>${esc(p.bet.replace(/^\d\s/, ''))}</b><div class="small muted">${esc(p.evidence)}</div></td><td class="n">+${int(p.incremental_base)}</td><td class="n">+${int(p.incremental_stretch)}</td><td class="n">${p.confidence}</td><td class="n">${p.effort_pw} pw</td><td class="n"><b>${p.score}</b></td></tr>`).join('')}
      </tbody></table></div>
    </div>
    <div class="card"><h2>2025 channel economics (the evidence)</h2><p class="hint">Cost per verified attendee by channel; dashed = 2025 blended.</p>
      ${hbars(Object.entries(P.channels_2025).sort((a, b) => a[1].cpa - b[1].cpa).map(([k, v]) => ({ label: k, value: v.cpa, display: `${inr(v.cpa)} · ${pct(v.show, 0)} show`, color: v.cpa > 200 ? '#dc3c3d' : '#257de0', tip: tip(k, [['Spend', inr(v.spend)], ['Registrations', int(v.regs)], ['Attendees', int(v.att)], ['Show rate', pct(v.show)], ['Cost / attendee', inr(v.cpa)]]) })), { format: inr, valueW: 130, refLine: f.spend / f.registered_attendees, refLabel: '2025 avg' })}
      <p class="small muted">Rejected: broad paid prospecting, paid creator fees (sponsor barter only), email nurture (~0 pt show-rate lift), celebrity headliner (cost & capacity risk, unmeasurable).</p>
    </div>
  </div>`;
}
