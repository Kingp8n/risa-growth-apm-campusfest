// Diagnose — which campaigns work, where the funnel leaks, and what drives it.
import { esc, int, inr, pct, pts, signed, dateLabel } from '../format.js';
import { scatter, columns, stacked, hbars, divergeColor, tip, STATUS } from '../charts.js';
import { STAGES, weekly, engagementLift, leadTimeBuckets, safeDiv } from '../engine.js';

export const title = 'Diagnose performance';

const ENG_LABEL = {
  brochure_download: 'Downloaded brochure', event_question_submitted: 'Asked a question', page_visit: 'Visited info page',
  registration_start: 'Started registration form', nurture_email_sent: 'Was sent nurture email', nurture_email_opened: 'Opened nurture email',
  nurture_email_clicked: 'Clicked nurture email', opted_out: 'Opted out of messages',
};

export function render(app) {
  const s = app.snap;
  const post = s.phase !== 'pre-event';
  const camps = s.campaigns.filter((c) => c.id !== '_none' && (c.spend || c.registrations));
  const verdict = Object.fromEntries(s.decisions.map((d) => [d.campaignId, d.verdict]));
  const vcolor = (v) => (v === 'SCALE' ? STATUS.good : v === 'STOP' ? STATUS.bad : v === 'FIX' ? STATUS.warn : '#257de0');
  const portfolioCpa = safeDiv(camps.reduce((a, c) => a + c.spend, 0), camps.reduce((a, c) => a + (post ? c.attendees : c.confirmed), 0));
  const maxSpend = Math.max(1, ...camps.map((c) => c.spend));
  const pts1 = camps.filter((c) => c.spend > 0 && (post ? c.attendees : c.confirmed) > 0).map((c) => ({
    x: post ? c.costPerAttendee : c.costPerConfirmed, y: post ? c.showRate : c.confirmRate, r: 6 + 16 * Math.sqrt(c.spend / maxSpend),
    label: c.name, color: vcolor(verdict[c.id]),
    tip: tip(c.name, [['Spend', inr(c.spend)], [post ? 'Cost / attendee' : 'Cost / confirmed', inr(post ? c.costPerAttendee : c.costPerConfirmed)], [post ? 'Show rate' : 'Confirm rate', pct(post ? c.showRate : c.confirmRate)], ['Verdict', verdict[c.id] || '—']]),
  }));
  const wk = weekly(s.series);
  const stages = STAGES.filter((st) => post || !st.post);
  const lift = post ? engagementLift(s) : null;
  const lead = post ? leadTimeBuckets(s) : [];
  const cs = s.checkinStats;
  const days = Object.entries(s.totals.visitorsByDay).sort();

  app.actions['ask'] = (el) => { app.toggleAnalyst(true); app.analyst.ask(el.dataset.q); };
  app.actions['open-campaign'] = (el) => { app.viewState.openCampaign = el.dataset.id; app.go('campaigns'); };

  return `
  <p class="page-intro">Evidence for cause and effect. Bubble size = spend; colour = current verdict, always labelled. ${post ? 'Attendance-based view (event complete).' : 'Pre-event view: attendance is not yet known, so leading indicators (confirmation, cost per confirmed) stand in.'}</p>
  <div class="grid g-2">
    <div class="card"><div class="card-head"><div><h2>Efficiency vs quality</h2><p class="hint">${post ? 'Cost per verified attendee (x) vs show rate (y)' : 'Cost per confirmed registration (x) vs confirmation rate (y)'}. Bottom-right = expensive and leaky.</p></div>
      <button class="btn sm" data-action="ask" data-q="Which campaigns are underperforming and why? Compare them with the best performer using the data.">Explain with AI</button></div>
      ${scatter(pts1, { xLabel: post ? 'Cost per verified attendee (₹)' : 'Cost per confirmed (₹)', yLabel: post ? 'Show rate' : 'Confirm rate', xFormat: (v) => inr(v), yFormat: (v) => pct(v, 0), xRef: portfolioCpa })}
      <div class="legend"><span><i style="background:${STATUS.good}"></i>Scale</span><span><i style="background:#257de0"></i>Hold</span><span><i style="background:${STATUS.warn}"></i>Fix</span><span><i style="background:${STATUS.bad}"></i>Stop</span><span>Dashed line = portfolio cost</span></div>
    </div>
    <div class="card"><h2>Where each campaign leaks</h2><p class="hint">Stage conversion relative to the portfolio. Red = below portfolio, blue = above. Darkest cell in a row = that campaign's bottleneck.</p>
      <div class="table-wrap"><table class="t"><thead><tr><th>Campaign</th>${stages.map((st) => `<th class="n" title="${esc(st.label)}">${esc(st.short)}</th>`).join('')}</tr></thead><tbody>
      ${camps.map((c) => `<tr class="click" data-action="open-campaign" data-id="${esc(c.id)}"><td><b>${esc(c.name)}</b></td>${stages.map((st) => {
        const v = c[st.key], b = s.portfolio[st.key];
        const gap = v !== null && b ? v / b - 1 : null;
        return `<td class="n" style="background:${divergeColor(gap)}" data-tip="${tip(`${c.name} · ${st.label}`, [['Campaign', pct(v)], ['Portfolio', pct(b)], ['Relative gap', gap === null ? '—' : signed(gap * 100) + '%']])}">${pct(v, 0)}</td>`;
      }).join('')}</tr>`).join('')}
      <tr><td class="muted">Portfolio</td>${stages.map((st) => `<td class="n muted">${pct(s.portfolio[st.key], 0)}</td>`).join('')}</tr>
      </tbody></table></div>
    </div>
  </div>

  <div class="grid g-2" style="margin-top:14px">
    <div class="card"><h2>New registrations per week</h2><p class="hint">Distinct external people by registration week.</p>
      ${columns(wk.map((w) => ({ label: dateLabel(w.week), value: w.registrations, tip: tip(`Week of ${dateLabel(w.week)}`, [['Registrations', int(w.registrations)], ['Spend', inr(w.spend)], ['Cost / reg', inr(safeDiv(w.spend, w.registrations))]]) })))}
    </div>
    <div class="card"><h2>Marketing spend per week</h2><p class="hint">Separate chart (never a dual axis). Negative = vendor credits posted.</p>
      ${columns(wk.map((w) => ({ label: dateLabel(w.week), value: w.spend, color: w.spend < 0 ? STATUS.serious : '#1b64be', tip: tip(`Week of ${dateLabel(w.week)}`, [['Spend', inr(w.spend)], ['Registrations', int(w.registrations)]]) })), { format: inr })}
    </div>
  </div>

  <div class="grid g-2" style="margin-top:14px">
    <div class="card"><h2>Registration status mix</h2><p class="hint">Latest status per registration as of ${dateLabel(s.asOf)}. Cancellations & waitlists are lost attendance.</p>
      ${stacked(camps.map((c) => ({ label: c.name, parts: [{ key: 'confirmed', value: c.confirmed }, { key: 'interested', value: c.interested }, { key: 'waitlisted', value: c.waitlisted }, { key: 'cancelled', value: c.cancelled }] })),
        [{ key: 'confirmed', label: 'Confirmed', color: '#257de0' }, { key: 'interested', label: 'Interested', color: '#84b9f3', ink: '#0b0b0b' }, { key: 'waitlisted', label: 'Waitlisted', color: '#f2a600', ink: '#0b0b0b' }, { key: 'cancelled', label: 'Cancelled', color: '#dc3c3d' }])}
    </div>
    <div class="card"><h2>What predicts showing up?</h2><p class="hint">${post ? `Show rate of registrants with vs without each behaviour (base ${pct(lift.baseShowRate)}). <b>Correlation, not causation.</b>` : 'Available after the event, when attendance is known.'}</p>
      ${post ? `<div class="table-wrap"><table class="t"><thead><tr><th>Behaviour before event</th><th class="n">People</th><th class="n">Show (with)</th><th class="n">Show (without)</th><th class="n">Lift</th></tr></thead><tbody>
      ${lift.rows.map((r) => `<tr><td>${esc(ENG_LABEL[r.type] || r.type)}</td><td class="n">${int(r.withCount)}</td><td class="n">${pct(r.showWith)}</td><td class="n">${pct(r.showWithout)}</td><td class="n ${r.liftPts > 3 ? 'good-ink' : r.liftPts < -3 ? 'bad-ink' : 'muted'}"><b>${pts(r.liftPts)}</b></td></tr>`).join('')}
      </tbody></table></div><p class="small muted" style="margin:6px 0 0">Reading: content engagement (brochure, questions) travels with attendance; nurture email does not — a reason to test WhatsApp reminders instead of more email.</p>` : '<div class="empty">Event not yet held at this date.</div>'}
    </div>
  </div>

  <div class="grid g-2" style="margin-top:14px">
    <div class="card"><h2>Show rate by registration lead time</h2><p class="hint">Days between registering and event start.</p>
      ${post ? hbars(lead.map((l) => ({ label: l.label, value: l.showRate || 0, display: `${pct(l.showRate)} · n=${int(l.registrations)}`, tip: tip(l.label, [['Registrations', int(l.registrations)], ['Show rate', pct(l.showRate)]]) })), { max: 1, format: (v) => pct(v), valueW: 110, refLine: s.portfolio.showRate, refLabel: 'avg' }) : '<div class="empty">Available after the event.</div>'}
    </div>
    <div class="card"><h2>Attendance quality</h2><p class="hint">Only admitted + verified admissions by external people count.</p>
      <dl class="kv">
        <dt>Unique verified external visitors</dt><dd><b>${int(s.totals.uniqueVisitors)}</b></dd>
        ${days.map(([d, n]) => `<dt>Visitors on ${dateLabel(d)}</dt><dd>${int(n)}</dd>`).join('')}
        <dt>Attended both days</dt><dd>${int(s.totals.multiDayVisitors)}</dd>
        <dt>Walk-ins (no registration)</dt><dd>${int(s.totals.walkIns)}</dd>
        <dt>Admissions: scanner / manual</dt><dd>${int(cs.scanner)} / ${int(cs.manual)}</dd>
        <dt>Denied · pending/unverified</dt><dd>${int(cs.denied)} · ${int(cs.pendingUnverified)}</dd>
        <dt>Staff / internal / test admissions excluded</dt><dd>${int(cs.nonExternalAdmissions)}</dd>
        <dt>Import duplicates removed</dt><dd>${int(s.quality.checkinDuplicatesDropped)} check-ins · ${int(s.quality.dailyDuplicatesDropped)} spend rows · ${int(s.quality.historyDuplicatesDropped)} status rows</dd>
      </dl>
    </div>
  </div>`;
}
