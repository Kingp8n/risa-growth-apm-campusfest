// tools.js — the AI Growth Analyst's tool surface. Every number the analyst
// states comes from one of these functions, which call the same tested engine
// the dashboard uses. Write actions never execute directly: they create a
// proposal the user must confirm in the chat UI.
import { queryRecords, calculate, simulateShift, engagementLift, leadTimeBuckets, weekly, findBottleneck, STAGES, safeDiv } from '../engine.js';
import { evaluateBets } from '../bets.js';

const r1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const pctv = (x) => (x === null || x === undefined ? null : r1(x * 100));
const inrv = (x) => (x === null || x === undefined ? null : Math.round(x));

const ALIASES = [
  [/paid|social ads?|meta|instagram ads?|facebook/, 'C02'], [/creator|influencer/, 'C03'], [/college|partnership|club/, 'C04'],
  [/referral|refer|friend/, 'C05'], [/organic|seo|search|google/, 'C06'], [/community|communities/, 'C07'], [/ambassador/, 'C01'],
  [/walk[- ]?in|unattributed/, '_none'],
];

/** Resolve a campaign by id, exact/partial name or alias. Returns {id} or {error}. */
export function resolveCampaign(app, q) {
  if (!q) return { id: null };
  const s = String(q).trim().toLowerCase();
  const camps = app.ds.campaigns;
  const byId = camps.find((c) => c.id.toLowerCase() === s);
  if (byId) return { id: byId.id };
  const exact = camps.find((c) => c.name.toLowerCase() === s);
  if (exact) return { id: exact.id };
  const part = camps.filter((c) => c.name.toLowerCase().includes(s) || s.includes(c.name.toLowerCase()));
  if (part.length === 1) return { id: part[0].id };
  for (const [re, id] of ALIASES) if (re.test(s) && (id === '_none' || camps.some((c) => c.id === id))) return { id };
  return { error: `No campaign matches "${q}". Known campaigns: ${camps.map((c) => `${c.name} (${c.id})`).join(', ')}.` };
}
export function resolveOwner(app, q) {
  if (!q) return null;
  const s = String(q).trim().toLowerCase();
  const owners = app.owners();
  if (owners[q]) return q;
  const hit = Object.entries(owners).find(([, n]) => n.toLowerCase() === s) || Object.entries(owners).find(([, n]) => n.toLowerCase().includes(s) || s.includes(n.toLowerCase().split(' ')[0]));
  return hit ? hit[0] : null;
}

function snapFor(app, asOf) {
  if (!asOf) return app.snap;
  const m = String(asOf).match(/\d{4}-\d{2}-\d{2}/);
  if (!m) return app.snap;
  const lo = app.ds.meta.historyStart, hi = app.ds.meta.historyEnd;
  const d = lo && m[0] < lo ? lo : hi && m[0] > hi ? hi : m[0];
  return app.snapshot(d);
}

function campaignRow(c, s) {
  const post = s.phase !== 'pre-event';
  const d = s.decisions.find((x) => x.campaignId === c.id);
  return {
    id: c.id, name: c.name, status: c.status, owner: c.ownerName, channel: c.channel,
    spend_inr: inrv(c.spend), planned_budget_inr: c.budget ?? null, spend_share_pct: pctv(c.spendShare),
    impressions: c.impressions, clicks: c.clicks, ctr_pct: r1(c.ctr * 100 || 0), landing_sessions: c.sessions, registration_starts_events: c.regStarts,
    identified_people: c.identified, registrations: c.registrations, confirmed: c.confirmed, cancelled: c.cancelled, waitlisted: c.waitlisted, interested: c.interested,
    verified_attendees: post ? c.attendees : null, show_rate_pct: post ? pctv(c.showRate) : null, confirmed_show_rate_pct: post ? pctv(c.confirmedShowRate) : null,
    confirm_rate_pct: pctv(c.confirmRate), cancel_rate_pct: pctv(c.cancelRate),
    cost_per_identified_inr: inrv(c.costPerIdentified), cost_per_registration_inr: inrv(c.costPerRegistration), cost_per_confirmed_inr: inrv(c.costPerConfirmed),
    cost_per_verified_attendee_inr: post ? inrv(c.costPerAttendee) : null,
    regs_last_7d: c.regsLast7, regs_prev_7d: c.regsPrev7, spend_last_7d_inr: inrv(c.spendLast7),
    verdict: d?.verdict || null, verdict_reasons: d?.reasons || [],
  };
}

const NOT_IN_DATA = [
  'demographics (age, gender, year of study)', 'college / university names of people', 'home location or distance to venue', 'ticket price, revenue or profit',
  'venue capacity', 'post-event survey, NPS or satisfaction', 'sponsor deals (separate dataset/track)', 'per-person acquisition cost or multi-touch journeys beyond first-touch + registration source',
  'holdout / control groups (no causal lift can be measured)', 'Day-2 friend-pass redemptions', 'creative / ad-set level data', 'weather or competing events',
  'number of ambassadors or partner colleges (2025)',
];

export const TOOL_DEFS = [
  { name: 'get_overview', description: 'Headline KPIs vs the target version in force, budget, phase (pre-event/event/post-event), projection to event day, alerts and data-quality notes, as of a date (default: the dashboard as-of date).',
    input_schema: { type: 'object', properties: { as_of: { type: 'string', description: 'YYYY-MM-DD (end of day IST). Optional.' } }, additionalProperties: false } },
  { name: 'get_campaign_metrics', description: 'Full-funnel KPIs for one campaign or all campaigns: spend, identified people, registrations, statuses, verified attendees, show rate, costs per stage, last-7-day trend, verdict + reasons.',
    input_schema: { type: 'object', properties: { campaign: { type: 'string', description: 'Campaign name, id (C01..) or alias. Omit for all.' }, as_of: { type: 'string' }, sort_by: { type: 'string', enum: ['spend', 'registrations', 'attendees', 'show_rate', 'cost_per_attendee', 'cost_per_registration'] } }, additionalProperties: false } },
  { name: 'get_funnel', description: 'Stage-by-stage funnel counts and conversion rates (overall or one campaign) and the bottleneck stage vs portfolio.',
    input_schema: { type: 'object', properties: { campaign: { type: 'string' }, as_of: { type: 'string' } }, additionalProperties: false } },
  { name: 'compare_campaigns', description: 'Side-by-side comparison of 2+ campaigns on every KPI with differences.',
    input_schema: { type: 'object', properties: { campaigns: { type: 'array', items: { type: 'string' }, minItems: 2 }, as_of: { type: 'string' } }, required: ['campaigns'], additionalProperties: false } },
  { name: 'get_trend', description: 'Time series (daily or weekly) of a metric overall or for one campaign, up to the as-of date.',
    input_schema: { type: 'object', properties: { metric: { type: 'string', enum: ['registrations', 'spend', 'identified', 'sessions', 'clicks', 'impressions', 'regStarts', 'visitors'] }, campaign: { type: 'string' }, granularity: { type: 'string', enum: ['day', 'week'] }, from: { type: 'string' }, to: { type: 'string' }, as_of: { type: 'string' } }, required: ['metric'], additionalProperties: false } },
  { name: 'get_decisions', description: 'Rule-based SCALE/FIX/STOP/HOLD verdict for every campaign with the numeric reasons, bottleneck and the thresholds used.',
    input_schema: { type: 'object', properties: { as_of: { type: 'string' } }, additionalProperties: false } },
  { name: 'get_engagement_signals', description: 'Show rate of registrants with vs without each pre-event behaviour (brochure, questions, nurture emails, opt-out) and show rate by registration lead time. Post-event only; correlational.',
    input_schema: { type: 'object', properties: { campaign: { type: 'string' }, as_of: { type: 'string' } }, additionalProperties: false } },
  { name: 'get_strategy_bets', description: 'The five strategy bets with their KPI, scale/change/stop thresholds, current value from live proxy data and status.',
    input_schema: { type: 'object', properties: { as_of: { type: 'string' } }, additionalProperties: false } },
  { name: 'get_plan', description: 'The Bengaluru next-edition target model (base & stretch): per-bet reach, registrations, show rate, attendees, budget, assumptions, and prioritisation scores.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'simulate_budget_shift', description: 'What-if: change campaign spend (positive or negative INR) and get projected attendees using a calibrated diminishing-returns model. Returns assumptions — results are a model, not data.',
    input_schema: { type: 'object', properties: { shifts: { type: 'array', items: { type: 'object', properties: { campaign: { type: 'string' }, amount_inr: { type: 'number' } }, required: ['campaign', 'amount_inr'], additionalProperties: false } }, as_of: { type: 'string' } }, required: ['shifts'], additionalProperties: false } },
  { name: 'count_records', description: 'Count (and optionally group) raw records with filters. Entities: people (identified), registrations (with latest status), checkins (admission events), interactions (identified actions), visitors (unique verified external attendees).',
    input_schema: { type: 'object', properties: {
      entity: { type: 'string', enum: ['people', 'registrations', 'checkins', 'interactions', 'visitors'] },
      filters: { type: 'object', properties: {
        campaign: { type: 'string' }, status: { type: 'string', enum: ['interested', 'confirmed', 'waitlisted', 'cancelled'] }, person_type: { type: 'string', enum: ['external', 'internal', 'staff', 'test'] },
        first_touch: { type: 'string', enum: ['campaign', 'walk_in', 'internal_registration', 'event_access'] },
        event_type: { type: 'string', enum: ['page_visit', 'brochure_download', 'registration_start', 'event_question_submitted', 'nurture_email_sent', 'nurture_email_opened', 'nurture_email_clicked', 'opted_out'] },
        result: { type: 'string', enum: ['admitted', 'denied', 'pending'] }, verification: { type: 'string', enum: ['verified', 'unverified'] }, source: { type: 'string', enum: ['scanner', 'manual'] },
        attended: { type: 'boolean' }, registered: { type: 'boolean' }, date_from: { type: 'string' }, date_to: { type: 'string' } }, additionalProperties: false },
      group_by: { type: 'string', description: 'people: campaign|person_type|first_touch|date; registrations: campaign|status|date|attended; checkins: campaign|result|source|date|verification; interactions: campaign|event_type|date; visitors: campaign|registered|days_attended' },
      as_of: { type: 'string' } }, required: ['entity'], additionalProperties: false } },
  { name: 'calculate', description: 'Exact arithmetic on numbers you obtained from other tools. Supports + - * / ^ % and parentheses. Use for every derived number.',
    input_schema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'], additionalProperties: false } },
  { name: 'list_tasks', description: 'List tasks from the execution tracker with owner, due date, status, campaign and whether overdue.',
    input_schema: { type: 'object', properties: { status: { type: 'string', enum: ['todo', 'doing', 'blocked', 'done', 'open'] }, owner: { type: 'string' }, campaign: { type: 'string' }, overdue_only: { type: 'boolean' } }, additionalProperties: false } },
  { name: 'get_data_catalog', description: 'What the data contains, metric definitions/attribution rules, assumptions in use, and what the data does NOT contain. Call this before answering anything that may be outside the data.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_activity_log', description: 'Recent changes made in the app (edits, tasks, imports) — useful to explain why numbers changed.',
    input_schema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false } },
  { name: 'propose_task', description: 'Propose a new task in the execution tracker. Does NOT create it: the user sees a confirmation card and decides. Include evidence in the rationale.',
    input_schema: { type: 'object', properties: { title: { type: 'string' }, owner: { type: 'string', description: 'Owner name or id' }, due: { type: 'string', description: 'YYYY-MM-DD' }, campaign: { type: 'string' }, priority: { type: 'string', enum: ['high', 'medium', 'low'] }, rationale: { type: 'string' } }, required: ['title', 'rationale'], additionalProperties: false } },
  { name: 'propose_campaign_update', description: 'Propose changing a campaign status (active/paused/stopped/planned/completed), planned budget or owner. Does NOT apply it: the user must confirm.',
    input_schema: { type: 'object', properties: { campaign: { type: 'string' }, status: { type: 'string', enum: ['active', 'paused', 'stopped', 'planned', 'completed'] }, budget_inr: { type: 'number' }, owner: { type: 'string' }, rationale: { type: 'string' } }, required: ['campaign', 'rationale'], additionalProperties: false } },
];

/** Execute a tool. ctx.propose(proposal) registers a pending confirmation card. */
export function runTool(app, name, input = {}, ctx = {}) {
  try {
    const fn = HANDLERS[name];
    if (!fn) return { error: `Unknown tool ${name}` };
    return fn(app, input || {}, ctx);
  } catch (e) {
    return { error: e.message || String(e) };
  }
}

const HANDLERS = {
  get_overview(app, { as_of }) {
    const s = snapFor(app, as_of);
    const t = s.target || {};
    const T = s.totals;
    return {
      as_of: s.asOf, phase: s.phase, event: `${app.ds.meta.eventName} ${app.ds.meta.eventStart} → ${app.ds.meta.eventEnd} (IST)`,
      target_version: t.version, targets: { identified_people: t.identifiedGoal, registrations: t.registrationGoal, unique_verified_visitors: t.visitorsGoal, budget_inr: t.budget },
      actuals: { identified_external_people: T.identified, identified_via_campaigns: T.identifiedFromCampaigns, registrations_distinct_people: T.registrations, confirmed: T.confirmed, cancelled: T.cancelled, waitlisted: T.waitlisted, interested: T.interested,
        unique_verified_visitors: T.uniqueVisitors, registered_attendees: T.registeredAttendees, walk_ins: T.walkIns, attended_both_days: T.multiDayVisitors, visitors_by_day: T.visitorsByDay,
        confirmed_no_shows: s.phase === 'post-event' ? T.confirmed - T.attendedConfirmed : null, spend_inr: inrv(T.spend), anonymous: { impressions: T.impressions, clicks: T.clicks, landing_sessions: T.sessions, registration_start_events: T.regStarts } },
      pct_of_target: s.vsTarget && Object.fromEntries(Object.entries(s.vsTarget).map(([k, v]) => [k, pctv(v)])),
      blended: { cost_per_verified_visitor_inr: inrv(safeDiv(T.spend, T.uniqueVisitors)), cost_per_registration_inr: inrv(safeDiv(T.spend, T.registrations)), show_rate_pct: pctv(s.portfolio.showRate), confirmed_show_rate_pct: pctv(safeDiv(T.attendedConfirmed, T.confirmed)) },
      projection: { ...s.projection, regRunRate: r1(s.projection.regRunRate), spendRunRate: inrv(s.projection.spendRunRate) },
      alerts: s.alerts.map((a) => a.text),
    };
  },
  get_campaign_metrics(app, { campaign, as_of, sort_by }) {
    const s = snapFor(app, as_of);
    if (campaign) {
      const r = resolveCampaign(app, campaign);
      if (r.error) return r;
      const c = s.campaigns.find((x) => x.id === r.id);
      if (!c) return { error: `No activity for ${campaign} as of ${s.asOf}.` };
      const meta = app.campaignById(r.id) || {};
      return { as_of: s.asOf, phase: s.phase, campaign: { ...campaignRow(c, s), objective: meta.objective, audience: meta.audience, planned: [meta.plannedStart, meta.plannedEnd], notes: meta.notes || '' }, portfolio_benchmarks: portfolioBench(s) };
    }
    const key = { spend: 'spend', registrations: 'registrations', attendees: 'attendees', show_rate: 'showRate', cost_per_attendee: 'costPerAttendee', cost_per_registration: 'costPerRegistration' }[sort_by || 'spend'];
    const rows = s.campaigns.slice().sort((a, b) => (b[key] ?? -1) - (a[key] ?? -1)).map((c) => campaignRow(c, s));
    return { as_of: s.asOf, phase: s.phase, campaigns: rows, portfolio_benchmarks: portfolioBench(s), note: 'Identified = first-touch campaign; registrations/attendance = recorded registration source; "_none" = walk-ins/unattributed.' };
  },
  get_funnel(app, { campaign, as_of }) {
    const s = snapFor(app, as_of);
    let c = s.totals, label = 'All campaigns';
    let id = null;
    if (campaign) {
      const r = resolveCampaign(app, campaign);
      if (r.error) return r;
      id = r.id;
      c = s.campaigns.find((x) => x.id === id);
      label = c?.name;
      if (!c) return { error: `No data for ${campaign}` };
    }
    const post = s.phase !== 'pre-event';
    const attendees = id ? c.attendees : s.totals.registeredAttendees;
    const ident = id ? c.identified : s.totals.identifiedFromCampaigns;
    const stages = [
      ['impressions (events)', c.impressions], ['clicks (events)', c.clicks], ['landing sessions (events)', c.sessions], ['registration starts (events)', c.regStarts],
      ['identified people', ident], ['registrations (people)', c.registrations], ['confirmed', c.confirmed], ['verified attendees', post ? attendees : null],
    ].map(([stage, count], i, arr) => ({ stage, count, conversion_from_previous_pct: i && arr[i - 1][1] && count !== null && i !== 4 ? r1((count / arr[i - 1][1]) * 100) : null }));
    const der = id ? c : s.portfolio;
    const conv = Object.fromEntries(STAGES.filter((st) => post || !st.post).map((st) => [st.label, { value_pct: pctv(der[st.key]), portfolio_pct: pctv(s.portfolio[st.key]) }]));
    return { as_of: s.asOf, scope: label, phase: s.phase, stages, stage_conversions: conv, bottleneck: id ? (findBottleneck(c, s.portfolio, post) ? { ...findBottleneck(c, s.portfolio, post), value: pctv(findBottleneck(c, s.portfolio, post).value), benchmark: pctv(findBottleneck(c, s.portfolio, post).benchmark), gap: pctv(findBottleneck(c, s.portfolio, post).gap) } : 'none below portfolio') : null,
      walk_ins: id ? undefined : s.totals.walkIns, caveat: 'Anonymous events (impressions→starts) and identified people are different populations; identified/clicks is not a conversion rate.' };
  },
  compare_campaigns(app, { campaigns, as_of }) {
    const s = snapFor(app, as_of);
    const rows = [];
    for (const q of campaigns || []) {
      const r = resolveCampaign(app, q);
      if (r.error) return r;
      const c = s.campaigns.find((x) => x.id === r.id);
      if (c) rows.push(campaignRow(c, s));
    }
    return { as_of: s.asOf, phase: s.phase, campaigns: rows, portfolio_benchmarks: portfolioBench(s) };
  },
  get_trend(app, { metric, campaign, granularity = 'week', from, to, as_of }) {
    const s = snapFor(app, as_of);
    let series = s.series;
    if (campaign) {
      const r = resolveCampaign(app, campaign);
      if (r.error) return r;
      const map = new Map();
      const row = (d) => { if (!map.has(d)) map.set(d, { date: d, registrations: 0, spend: 0, identified: 0, sessions: 0, clicks: 0, impressions: 0, regStarts: 0, visitors: 0 }); return map.get(d); };
      for (const x of app.ds.daily) if (x.campaignId === r.id && x.date <= s.asOf) { const o = row(x.date); o.spend += x.spend; o.sessions += x.sessions; o.clicks += x.clicks; o.impressions += x.impressions; o.regStarts += x.regStarts; }
      for (const x of s.regRows) if ((x.campaignId || '_none') === r.id) row(x.registeredAt.slice(0, 10)).registrations++;
      for (const p of app.ds.people) if (p.type === 'external' && p.firstCampaignId === r.id && p.firstSeenAt <= s.cutoff) row(p.firstSeenAt.slice(0, 10)).identified++;
      for (const [, v] of s.visitors) if ((v.campaignId || '_none') === r.id) row(v.firstAt.slice(0, 10)).visitors++;
      series = [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
    }
    series = series.filter((x) => (!from || x.date >= from) && (!to || x.date <= to));
    const pts = granularity === 'day' ? series.map((x) => ({ period: x.date, value: inrv(x[metric]) })) : weekly(series).map((w) => ({ period: `week of ${w.week}`, value: inrv(w[metric]) }));
    const vals = pts.map((p) => p.value);
    return { as_of: s.asOf, metric, campaign: campaign || 'all', granularity, points: pts.slice(-30), total: vals.reduce((a, b) => a + b, 0), peak: pts.reduce((m, p) => (p.value > (m?.value ?? -Infinity) ? p : m), null), truncated: pts.length > 30 };
  },
  get_decisions(app, { as_of }) {
    const s = snapFor(app, as_of);
    return { as_of: s.asOf, basis: s.phase === 'pre-event' ? 'leading indicators (cost per expected attendee = spend ÷ (confirmed × show-rate prior), confirmation rate)' : 'actual cost per verified attendee and show rate',
      thresholds: s.thresholds, decisions: s.decisions.map((d) => ({ campaign: d.campaign, id: d.campaignId, verdict: d.verdict, cost_inr: inrv(d.cost), cost_vs_portfolio_pct: pctv(d.ratio), quality_pct: pctv(d.quality), reasons: d.reasons, bottleneck: d.bottleneck?.label || null })) };
  },
  get_engagement_signals(app, { campaign, as_of }) {
    const s = snapFor(app, as_of);
    if (s.phase === 'pre-event') return { error: `Attendance is not observable before the event (as-of ${s.asOf}). Move the as-of date to after ${s.eventEndDate} or ask about leading indicators.` };
    let id = null;
    if (campaign) { const r = resolveCampaign(app, campaign); if (r.error) return r; id = r.id; }
    const e = engagementLift(s, id);
    return { as_of: s.asOf, scope: campaign || 'all', base_show_rate_pct: pctv(e.baseShowRate), registrations: e.registrations,
      behaviours: e.rows.map((r) => ({ behaviour: r.type, people_with: r.withCount, show_with_pct: pctv(r.showWith), show_without_pct: pctv(r.showWithout), lift_pts: r1(r.liftPts) })),
      lead_time: id ? undefined : leadTimeBuckets(s).map((l) => ({ bucket: l.label, registrations: l.registrations, show_rate_pct: pctv(l.showRate) })), caveat: e.caveat };
  },
  get_strategy_bets(app, { as_of }) {
    const s = snapFor(app, as_of);
    return { as_of: s.asOf, bets: evaluateBets(s).map((b) => ({ rank: b.rank, name: b.name, concept: b.concept, kpi: b.kpi, proxy: b.proxy, current_value: b.display, status: b.verdict, scale_change_stop: b.labels, leading_signals: b.leading, risk: b.risk })),
      note: '2025 campaigns are proxies for the Bengaluru mechanics; thresholds are pre-committed in the strategy (Slide 3).' };
  },
  get_plan(app) {
    const P = app.plan;
    if (!P) return { error: 'Plan model not loaded.' };
    const slim = (sc) => ({ attendees: sc.attendees, registrations: sc.registrations, cash_spend_inr: sc.spend, reserve_inr: sc.reserve, cost_per_attendee_inr: inrv(sc.cpa), peak_day: sc.peak_day,
      rows: sc.rows.map((r) => ({ bet: r.bet, reach: r.reach, regs: r.regs, show_pct: r.show ? pctv(r.show) : null, attendees: r.attendees, budget_inr: r.budget, basis: r.basis })) });
    return { city: 'Bengaluru', budget_cap_inr: P.budget, facts_2025: P.facts_2025, base: slim(P.base), stretch: slim(P.stretch), capacity_assumption_per_day: P.capacity_assumption_per_day, priorities: P.priorities,
      labels: '(F) = 2025 dataset fact, (A) = assumption' };
  },
  simulate_budget_shift(app, { shifts, as_of }) {
    const s = snapFor(app, as_of);
    const map = {};
    for (const sh of shifts || []) {
      const r = resolveCampaign(app, sh.campaign);
      if (r.error) return r;
      map[r.id] = (map[r.id] || 0) + Number(sh.amount_inr || 0);
    }
    const sim = simulateShift(s, map);
    const budget = s.target?.budget;
    const net = Object.values(map).reduce((a, b) => a + b, 0);
    return { as_of: s.asOf, basis: sim.basis, changed: sim.rows.filter((x) => map[x.campaignId]).map((x) => ({ campaign: x.campaign, spend_inr: inrv(x.spend), new_spend_inr: inrv(x.newSpend), outcome_before: r1(x.outcome), outcome_after: r1(x.projected), delta: r1(x.delta) })),
      total_before: r1(sim.before), total_after: r1(sim.after), net_change: r1(sim.net), net_budget_change_inr: net, budget_after_inr: inrv(s.totals.spend + net), approved_budget_inr: budget,
      over_budget: budget ? s.totals.spend + net > budget : null, warnings: sim.warnings, model_assumption: sim.assumption, label: 'MODEL ESTIMATE — not observed data' };
  },
  count_records(app, { entity, filters = {}, group_by, as_of }) {
    const s = snapFor(app, as_of);
    const f = {};
    if (filters.campaign) { const r = resolveCampaign(app, filters.campaign); if (r.error) return r; f.campaignId = r.id; }
    const map = { status: 'status', person_type: 'personType', first_touch: 'firstTouch', event_type: 'eventType', result: 'result', verification: 'verification', source: 'source', attended: 'attended', registered: 'registered', date_from: 'dateFrom', date_to: 'dateTo' };
    for (const [k, v] of Object.entries(filters)) if (map[k] && v !== undefined && v !== null && v !== '') f[map[k]] = v;
    const res = queryRecords(app.ds, s, { entity, filters: f, groupBy: group_by || null });
    if (entity === 'registrations') res.note = 'Registrations are distinct EXTERNAL people; status = latest version as of the date.';
    if (entity === 'checkins') res.note = 'Check-ins are admission EVENTS (a person can have several). Use entity "visitors" for unique verified external attendees.';
    return res;
  },
  calculate(app, { expression }) {
    return { expression, result: calculate(expression) };
  },
  list_tasks(app, { status, owner, campaign, overdue_only }) {
    const today = app.ds.today;
    let ownerId = null, campId = null;
    if (owner) { ownerId = resolveOwner(app, owner); if (!ownerId) return { error: `Unknown owner "${owner}". Owners: ${Object.values(app.owners()).join(', ')}` }; }
    if (campaign) { const r = resolveCampaign(app, campaign); if (r.error) return r; campId = r.id; }
    const rows = app.ds.tasks.filter((t) => (!status || (status === 'open' ? t.status !== 'done' : t.status === status)) && (!ownerId || t.ownerId === ownerId) && (!campId || t.campaignId === campId))
      .map((t) => ({ id: t.id, title: t.title, owner: app.ownerName(t.ownerId), due: t.due, status: t.status, priority: t.priority, campaign: t.campaignId ? app.campaignById(t.campaignId)?.name : null, source: t.source, overdue: t.status !== 'done' && !!t.due && t.due < today }))
      .filter((t) => !overdue_only || t.overdue);
    return { today, count: rows.length, tasks: rows };
  },
  get_data_catalog(app) {
    const ds = app.ds;
    return {
      dataset: ds.meta.source, event: ds.meta.eventName, window: `${ds.meta.historyStart} → ${ds.meta.historyEnd}`,
      tables: { campaigns: ds.campaigns.map((c) => `${c.name} (${c.id}, ${c.channel || 'n/a'}, owner ${c.ownerName || '—'}, status ${c.status})`), daily_activity_rows: ds.daily.length, people: ds.people.length, interactions: ds.interactions.length, registrations: ds.registrations.length, status_versions: ds.history.length, checkins: ds.checkins.length, targets: ds.targets.map((t) => `${t.version} from ${t.effectiveAt}`) },
      owners: app.owners(),
      definitions: {
        identified_people: 'Distinct external people first seen by end of date; campaign = first-touch campaign.',
        registrations: 'Distinct external people with a registration created by end of date; campaign = recorded acquisition source.',
        status: 'Latest status version effective by end of date (interested/confirmed/waitlisted/cancelled).',
        verified_visitor: 'Distinct EXTERNAL person with an admitted + verified check-in (scanner or manual). Staff/internal/test, denied, pending/unverified excluded.',
        show_rate: 'Registered people who became verified visitors ÷ registrations.', spend: 'Net posted ledger (credits negative), deduplicated.',
        anonymous_counts: 'Impressions, clicks, reach, sessions, registration starts are platform EVENTS, not unique people; summed reach is not unique reach.',
      },
      assumptions_in_use: app.snap.assumptions, thresholds_in_use: app.snap.thresholds,
      not_in_data: NOT_IN_DATA,
      edits_applied: { daily_edits: Object.keys(app.store.overlay.dailyEdits).length, added_daily_rows: app.store.overlay.newDaily.length, deleted_daily_rows: app.store.overlay.dailyDeleted.length, status_changes: app.store.overlay.statusChanges.length, user_campaigns: app.store.overlay.newCampaigns.length, dataset: app.rawSource },
    };
  },
  get_activity_log(app, { limit = 15 }) {
    return { entries: app.store.overlay.log.slice(0, Math.min(50, limit)).map((l) => ({ at: l.at, actor: l.actor, action: l.action, detail: String(l.detail).slice(0, 160) })) };
  },
  propose_task(app, { title, owner, due, campaign, priority = 'medium', rationale }, ctx) {
    let campaignId = null;
    if (campaign) { const r = resolveCampaign(app, campaign); if (r.error) return r; campaignId = r.id === '_none' ? null : r.id; }
    const ownerId = owner ? resolveOwner(app, owner) : (campaignId ? app.campaignById(campaignId)?.ownerId : null);
    if (owner && !ownerId) return { error: `Unknown owner "${owner}". Valid owners: ${Object.values(app.owners()).join(', ')}` };
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return { error: 'due must be YYYY-MM-DD' };
    const proposal = { kind: 'task', task: { title, ownerId, due: due || null, campaignId, priority, rationale } };
    const id = ctx.propose ? ctx.propose(proposal) : null;
    return { status: 'awaiting_user_confirmation', proposal_id: id, summary: `Task "${title}" → ${app.ownerName(ownerId)}${due ? `, due ${due}` : ''}`, instruction: 'Tell the user a confirmation card is shown; do not claim the task exists yet.' };
  },
  propose_campaign_update(app, { campaign, status, budget_inr, owner, rationale }, ctx) {
    const r = resolveCampaign(app, campaign);
    if (r.error) return r;
    if (r.id === '_none') return { error: 'Walk-ins are not a campaign and cannot be updated.' };
    const patch = {};
    if (status) patch.status = status;
    if (budget_inr !== undefined) { if (!(budget_inr >= 0)) return { error: 'budget_inr must be ≥ 0' }; patch.budget = Math.round(budget_inr); }
    if (owner) { const o = resolveOwner(app, owner); if (!o) return { error: `Unknown owner "${owner}"` }; patch.ownerId = o; patch.ownerName = app.ownerName(o); }
    if (!Object.keys(patch).length) return { error: 'Nothing to change — give status, budget_inr or owner.' };
    const id = ctx.propose ? ctx.propose({ kind: 'campaign', campaignId: r.id, patch, rationale }) : null;
    return { status: 'awaiting_user_confirmation', proposal_id: id, summary: `${app.campaignById(r.id).name}: ${Object.entries(patch).filter(([k]) => k !== 'ownerName').map(([k, v]) => `${k} → ${v}`).join(', ')}`, instruction: 'Tell the user a confirmation card is shown; nothing has changed yet.' };
  },
};

function portfolioBench(s) {
  const p = s.portfolio;
  return { show_rate_pct: pctv(p.showRate), confirm_rate_pct: pctv(p.confirmRate), cost_per_registration_inr: inrv(p.costPerRegistration), cost_per_verified_visitor_inr: inrv(safeDiv(s.totals.spend, s.totals.uniqueVisitors)), ctr_pct: pctv(p.ctr) };
}
