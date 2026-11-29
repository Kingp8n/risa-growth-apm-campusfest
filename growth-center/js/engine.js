// engine.js — the single source of truth for every number in the Growth Center.
// The dashboard, decision rules and the AI analyst's tools all call into this
// module, so a figure shown on screen and a figure quoted by the chatbot can
// never disagree.
//
// Source rules implemented (from the dataset "Read me"):
//  • Deduplicate identical stable IDs (import retries).
//  • A selected date means end-of-day IST; nothing later may leak into it.
//  • Registration status = latest history version effective at/before cutoff.
//  • Verified attendance = admitted + verified check-in by an EXTERNAL person;
//    distinct people, not admission events.
//  • Daily reach/sessions are anonymous counts, never unique people.

export const DEFAULT_ASSUMPTIONS = {
  showRatePrior: 0.75,      // used only for pre-event projections (assumption)
  walkInPrior: 100,         // expected unregistered walk-ins (assumption)
  forecastWindowDays: 14,   // run-rate window for projections
  responseElasticity: 0.7,  // diminishing returns exponent for budget what-ifs (assumption)
};

export const DEFAULT_THRESHOLDS = {
  scaleCostRatio: 0.85,   // cost per attendee ≤ 85% of portfolio → candidate to SCALE
  stopCostRatio: 1.75,    // cost per attendee ≥ 175% of portfolio → STOP / cut
  qualityTolerance: 0.05, // show-rate (or confirm-rate) gap vs portfolio that triggers FIX
  minSample: 20,          // fewer outcomes than this → insufficient data
};

export const CAMPAIGN_STATUSES = ['active', 'paused', 'stopped', 'planned', 'completed'];
export const REG_STATUSES = ['interested', 'confirmed', 'waitlisted', 'cancelled'];
export const INTERACTION_TYPES = ['page_visit', 'brochure_download', 'registration_start', 'event_question_submitted',
  'nurture_email_sent', 'nurture_email_opened', 'nurture_email_clicked', 'opted_out'];

const DAY = 86400000;
const dedupe = (rows) => {
  const seen = new Set();
  const out = [];
  let dropped = 0;
  for (const r of rows) {
    if (seen.has(r.id)) { dropped++; continue; }
    seen.add(r.id);
    out.push(r);
  }
  return { rows: out, dropped };
};
export const safeDiv = (a, b) => (b ? a / b : null);
export const addDays = (isoDate, n) => new Date(Date.parse(isoDate + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);

/**
 * Merge immutable source data with the user's persisted overlay (edits).
 * Returns a dataset object with indexes, ready for compute().
 */
export function createDataset(raw, overlay = {}) {
  const ov = overlay || {};
  const quality = {};

  const campaigns = raw.campaigns.map((c) => ({
    status: 'active', budget: null, notes: '', source: 'dataset', ...c, ...(ov.campaignEdits?.[c.id] || {}),
  }));
  for (const nc of ov.newCampaigns || []) campaigns.push({ source: 'user', status: 'planned', budget: null, notes: '', ...nc });
  for (const c of campaigns) {
    if (c.ownerId && !c.ownerName) c.ownerName = raw.owners?.[c.ownerId] || ov.owners?.[c.ownerId] || c.ownerId;
  }

  // Daily marketing: dedupe, apply edits/deletions, append user rows.
  const d = dedupe(raw.daily);
  quality.dailyDuplicatesDropped = d.dropped;
  const deleted = new Set(ov.dailyDeleted || []);
  const daily = d.rows.filter((r) => !deleted.has(r.id)).map((r) => (ov.dailyEdits?.[r.id] ? { ...r, ...ov.dailyEdits[r.id], edited: true } : r));
  for (const r of ov.newDaily || []) if (!deleted.has(r.id)) daily.push({ ...r, userAdded: true });

  const p = dedupe(raw.people);
  const i = dedupe(raw.interactions);
  const reg = dedupe(raw.registrations);
  const regEdits = ov.registrationEdits || {};
  const registrations = reg.rows.map((r) => (regEdits[r.id] ? { ...r, ...regEdits[r.id], edited: true } : r));
  const h = dedupe([...raw.history, ...(ov.statusChanges || [])]);
  const ch = dedupe(raw.checkins);
  Object.assign(quality, {
    peopleDuplicatesDropped: p.dropped, interactionDuplicatesDropped: i.dropped,
    registrationDuplicatesDropped: reg.dropped, historyDuplicatesDropped: h.dropped, checkinDuplicatesDropped: ch.dropped,
  });

  const targets = (ov.targets && ov.targets.length ? ov.targets : raw.targets).slice()
    .sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));

  const personById = new Map(p.rows.map((x) => [x.id, x]));
  const regById = new Map(registrations.map((x) => [x.id, x]));
  const histByReg = new Map();
  for (const x of h.rows) {
    if (!histByReg.has(x.registrationId)) histByReg.set(x.registrationId, []);
    histByReg.get(x.registrationId).push(x);
  }
  for (const list of histByReg.values()) list.sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt) || a.id.localeCompare(b.id));

  return {
    meta: raw.meta, owners: { ...(raw.owners || {}), ...(ov.owners || {}) },
    campaigns, targets, daily, people: p.rows, interactions: i.rows, registrations, history: h.rows, checkins: ch.rows,
    personById, regById, histByReg, quality,
    assumptions: { ...DEFAULT_ASSUMPTIONS, ...(ov.assumptions || {}) },
    thresholds: { ...DEFAULT_THRESHOLDS, ...(ov.thresholds || {}) },
    tasks: ov.tasks || [],
  };
}

export function campaignName(ds, id) {
  if (!id || id === '_none') return 'Unattributed / walk-in';
  return ds.campaigns.find((c) => c.id === id)?.name || id;
}

export function statusAt(ds, registrationId, cutoff) {
  const list = ds.histByReg.get(registrationId);
  if (!list) return 'interested';
  let s = null;
  for (const x of list) { if (x.effectiveAt <= cutoff) s = x.status; else break; }
  return s || 'interested';
}

export function targetAt(ds, cutoff) {
  let t = ds.targets[0] || null;
  for (const x of ds.targets) if (x.effectiveAt <= cutoff) t = x;
  return t;
}

export function defaultAsOf(ds) {
  return ds.meta.historyEnd || ds.daily.reduce((m, r) => (r.date > m ? r.date : m), '2000-01-01');
}

const blankCampaign = (id, name) => ({
  id, name, impressions: 0, clicks: 0, reach: 0, sessions: 0, regStarts: 0, spend: 0,
  identified: 0, registrations: 0, confirmed: 0, cancelled: 0, waitlisted: 0, interested: 0,
  attendees: 0, attendedConfirmed: 0, interactions: {}, regsLast7: 0, regsPrev7: 0, spendLast7: 0,
});

/**
 * Compute the full analytics snapshot as of the end of `asOf` (YYYY-MM-DD, IST).
 */
export function compute(ds, asOf = defaultAsOf(ds)) {
  const cut = `${asOf}T23:59:59`;
  const A = ds.assumptions;
  const eventStartDate = (ds.meta.eventStart || '').slice(0, 10);
  const eventEndDate = (ds.meta.eventEnd || '').slice(0, 10);
  const phase = !eventStartDate ? 'unknown' : asOf < eventStartDate ? 'pre-event' : asOf <= eventEndDate ? 'event' : 'post-event';

  const byC = new Map();
  for (const c of ds.campaigns) byC.set(c.id, blankCampaign(c.id, c.name));
  const getC = (id) => {
    const key = id || '_none';
    if (!byC.has(key)) byC.set(key, blankCampaign(key, campaignName(ds, key)));
    return byC.get(key);
  };
  const last7 = addDays(asOf, -6);
  const prev7 = addDays(asOf, -13);

  // ---- Anonymous campaign activity (daily) ----
  const dailySeries = new Map();
  const seriesRow = (date) => {
    if (!dailySeries.has(date)) dailySeries.set(date, { date, spend: 0, impressions: 0, clicks: 0, sessions: 0, regStarts: 0, registrations: 0, identified: 0, confirmedNew: 0, visitors: 0 });
    return dailySeries.get(date);
  };
  for (const r of ds.daily) {
    if (r.date > asOf) continue;
    const c = getC(r.campaignId);
    c.impressions += r.impressions; c.clicks += r.clicks; c.reach += r.reach;
    c.sessions += r.sessions; c.regStarts += r.regStarts; c.spend += r.spend;
    if (r.date >= last7) c.spendLast7 += r.spend;
    const s = seriesRow(r.date);
    s.spend += r.spend; s.impressions += r.impressions; s.clicks += r.clicks; s.sessions += r.sessions; s.regStarts += r.regStarts;
  }

  // ---- Identified people ----
  let identifiedExternal = 0;
  const personType = (id) => ds.personById.get(id)?.type || 'unknown';
  for (const p of ds.people) {
    if (p.type !== 'external' || !p.firstSeenAt || p.firstSeenAt > cut) continue;
    identifiedExternal++;
    getC(p.firstCampaignId).identified++;
    seriesRow(p.firstSeenAt.slice(0, 10)).identified++;
  }

  // ---- Registrations & latest status ----
  const regPersons = new Set();
  const statusTotals = { interested: 0, confirmed: 0, waitlisted: 0, cancelled: 0 };
  const regOfPerson = new Map();
  const regRows = [];
  let internalRegs = 0;
  for (const r of ds.registrations) {
    if (!r.registeredAt || r.registeredAt > cut) continue;
    if (personType(r.personId) !== 'external') { internalRegs++; continue; }
    if (regPersons.has(r.personId)) continue; // a second registration is not a new person
    regPersons.add(r.personId);
    const status = statusAt(ds, r.id, cut);
    const c = getC(r.campaignId);
    c.registrations++;
    c[status] = (c[status] || 0) + 1;
    statusTotals[status] = (statusTotals[status] || 0) + 1;
    regOfPerson.set(r.personId, { ...r, status });
    regRows.push({ ...r, status });
    const date = r.registeredAt.slice(0, 10);
    seriesRow(date).registrations++;
    if (date >= last7) c.regsLast7++;
    else if (date >= prev7) c.regsPrev7++;
  }

  // ---- Verified attendance ----
  const visitors = new Map(); // personId -> {campaignId, days:Set, registered}
  const checkinStats = { admittedVerified: 0, denied: 0, pendingUnverified: 0, nonExternalAdmissions: 0, manual: 0, scanner: 0 };
  for (const x of ds.checkins) {
    if (!x.occurredAt || x.occurredAt > cut) continue;
    const verified = x.result === 'admitted' && x.verification === 'verified';
    if (x.result === 'denied') checkinStats.denied++;
    if (x.result === 'pending' || x.verification !== 'verified') checkinStats.pendingUnverified++;
    if (!verified) continue;
    if (personType(x.personId) !== 'external') { checkinStats.nonExternalAdmissions++; continue; }
    checkinStats.admittedVerified++;
    checkinStats[x.source] = (checkinStats[x.source] || 0) + 1;
    const reg = regOfPerson.get(x.personId);
    const campaignId = reg ? reg.campaignId : x.campaignId || null;
    if (!visitors.has(x.personId)) visitors.set(x.personId, { campaignId, days: new Set(), registered: !!reg, firstAt: x.occurredAt });
    visitors.get(x.personId).days.add(x.occurredAt.slice(0, 10));
  }
  const visitorsByDay = {};
  let registeredAttendees = 0;
  let walkIns = 0;
  for (const [pid, v] of visitors) {
    for (const day of v.days) visitorsByDay[day] = (visitorsByDay[day] || 0) + 1;
    seriesRow(v.firstAt.slice(0, 10)).visitors++;
    const c = getC(v.campaignId);
    c.attendees++;
    if (v.registered) {
      registeredAttendees++;
      if (regOfPerson.get(pid)?.status === 'confirmed') c.attendedConfirmed++;
    } else walkIns++;
  }
  const multiDayVisitors = [...visitors.values()].filter((v) => v.days.size > 1).length;

  // ---- Identified interactions ----
  const interactionTotals = {};
  const engagedPeople = {}; // type -> Set(personId)
  for (const x of ds.interactions) {
    if (!x.occurredAt || x.occurredAt > cut) continue;
    interactionTotals[x.type] = (interactionTotals[x.type] || 0) + 1;
    const c = getC(x.campaignId);
    c.interactions[x.type] = (c.interactions[x.type] || 0) + 1;
    (engagedPeople[x.type] ||= new Set()).add(x.personId);
  }

  // ---- Totals ----
  const campaigns = [...byC.values()];
  const sum = (k) => campaigns.reduce((a, c) => a + (c[k] || 0), 0);
  const totals = {
    impressions: sum('impressions'), clicks: sum('clicks'), reach: sum('reach'), sessions: sum('sessions'),
    regStarts: sum('regStarts'), spend: sum('spend'), identified: identifiedExternal,
    identifiedFromCampaigns: campaigns.filter((c) => c.id !== '_none').reduce((a, c) => a + c.identified, 0),
    registrations: regPersons.size, ...statusTotals, internalRegistrations: internalRegs,
    uniqueVisitors: visitors.size, registeredAttendees, walkIns, multiDayVisitors, visitorsByDay,
    attendedConfirmed: sum('attendedConfirmed'),
  };
  const target = targetAt(ds, cut);

  // ---- Derived campaign metrics ----
  const portfolio = derive(totals, totals);
  for (const c of campaigns) {
    Object.assign(c, derive(c, totals));
    const meta = ds.campaigns.find((x) => x.id === c.id);
    c.status = meta?.status || (c.id === '_none' ? 'n/a' : 'active');
    c.budget = meta?.budget ?? null;
    c.ownerId = meta?.ownerId || null;
    c.ownerName = meta?.ownerName || null;
    c.channel = meta?.channel || (c.id === '_none' ? 'walk-in' : null);
    c.regTrend = safeDiv(c.regsLast7 - c.regsPrev7, c.regsPrev7);
  }

  // ---- Projection to event day ----
  const windowStart = addDays(asOf, -(A.forecastWindowDays - 1));
  const series = [...dailySeries.values()].sort((a, b) => a.date.localeCompare(b.date));
  const winRegs = series.filter((s) => s.date >= windowStart && s.date <= asOf).reduce((a, s) => a + s.registrations, 0);
  const winSpend = series.filter((s) => s.date >= windowStart && s.date <= asOf).reduce((a, s) => a + s.spend, 0);
  const regRunRate = winRegs / A.forecastWindowDays;
  const spendRunRate = winSpend / A.forecastWindowDays;
  const daysToEvent = phase === 'pre-event' ? Math.max(0, daysBetween(asOf, eventStartDate)) : 0;
  const confirmShare = safeDiv(totals.confirmed, totals.registrations) ?? 0.85;
  let projection;
  if (phase === 'post-event') {
    projection = {
      basis: 'actual', registrations: totals.registrations, confirmed: totals.confirmed, visitors: totals.uniqueVisitors,
      spend: totals.spend, note: 'Event finished — figures are actuals.',
    };
  } else {
    const projRegs = Math.round(totals.registrations + regRunRate * daysToEvent);
    const projConfirmed = Math.round(projRegs * confirmShare);
    const projVisitors = phase === 'event'
      ? Math.max(totals.uniqueVisitors, Math.round(projConfirmed * A.showRatePrior + A.walkInPrior))
      : Math.round(projConfirmed * A.showRatePrior + A.walkInPrior);
    projection = {
      basis: 'run-rate', registrations: projRegs, confirmed: projConfirmed, visitors: projVisitors,
      spend: Math.round(totals.spend + spendRunRate * daysToEvent), regRunRate, spendRunRate, daysToEvent,
      note: `Registrations extrapolated at the last-${A.forecastWindowDays}-day run rate (${regRunRate.toFixed(1)}/day); visitors = projected confirmed × show-rate prior ${(A.showRatePrior * 100).toFixed(0)}% + ${A.walkInPrior} walk-ins (assumptions, editable).`,
    };
  }

  const vsTarget = target ? {
    identified: safeDiv(totals.identified, target.identifiedGoal),
    registrations: safeDiv(totals.registrations, target.registrationGoal),
    visitors: safeDiv(totals.uniqueVisitors, target.visitorsGoal),
    budgetUsed: safeDiv(totals.spend, target.budget),
    projectedVisitors: safeDiv(projection.visitors, target.visitorsGoal),
    projectedRegistrations: safeDiv(projection.registrations, target.registrationGoal),
  } : null;

  const snapshot = {
    asOf, cutoff: cut, phase, eventStartDate, eventEndDate, target, totals, portfolio, vsTarget, projection,
    campaigns, series, checkinStats, interactionTotals, regRows, visitors, engagedPeople, quality: ds.quality,
    assumptions: A, thresholds: ds.thresholds,
  };
  snapshot.decisions = decide(snapshot);
  snapshot.alerts = buildAlerts(snapshot, ds);
  return snapshot;
}

/** Ratios for one campaign (or totals) — null when the denominator is zero. */
function derive(c, totals) {
  const outcomes = c.attendees ?? c.uniqueVisitors;
  return {
    ctr: safeDiv(c.clicks, c.impressions),
    clickToSession: safeDiv(c.sessions, c.clicks),
    sessionToStart: safeDiv(c.regStarts, c.sessions),
    identifiedToReg: safeDiv(c.registrations, c.identified ?? totals.identified),
    confirmRate: safeDiv(c.confirmed, c.registrations),
    cancelRate: safeDiv(c.cancelled, c.registrations),
    // registered people who attended ÷ registrations (walk-ins have no registration)
    showRate: safeDiv(c.attendees !== undefined ? c.attendees : c.registeredAttendees, c.registrations),
    confirmedShowRate: safeDiv(c.attendedConfirmed, c.confirmed),
    costPerIdentified: safeDiv(c.spend, c.identified),
    costPerRegistration: safeDiv(c.spend, c.registrations),
    costPerConfirmed: safeDiv(c.spend, c.confirmed),
    costPerAttendee: safeDiv(c.spend, outcomes),
    spendShare: safeDiv(c.spend, totals.spend),
    attendeeShare: safeDiv(outcomes, totals.uniqueVisitors),
    registrationShare: safeDiv(c.registrations, totals.registrations),
  };
}

/** Scale / Fix / Stop / Hold rules. Every verdict carries its numeric reasons. */
export function decide(snap) {
  const T = snap.thresholds;
  const post = snap.phase === 'post-event' || snap.phase === 'event';
  const outcomeOf = (c) => (post ? c.attendees : c.confirmed * snap.assumptions.showRatePrior);
  const qualityOf = (c) => (post ? c.showRate : c.confirmRate);
  const live = snap.campaigns.filter((c) => c.id !== '_none' && c.spend > 0);
  const totSpend = live.reduce((a, c) => a + c.spend, 0);
  const totOutcome = live.reduce((a, c) => a + outcomeOf(c), 0);
  const portfolioCost = safeDiv(totSpend, totOutcome);
  const totRegs = live.reduce((a, c) => a + c.registrations, 0);
  const portfolioQuality = post ? safeDiv(live.reduce((a, c) => a + c.attendees, 0), totRegs) : safeDiv(live.reduce((a, c) => a + c.confirmed, 0), totRegs);
  const qualityLabel = post ? 'show rate' : 'confirmation rate';
  const costLabel = post ? 'cost per verified attendee' : 'cost per expected attendee';

  return snap.campaigns.filter((c) => c.id !== '_none').map((c) => {
    const outcome = outcomeOf(c);
    const cost = safeDiv(c.spend, outcome);
    const quality = qualityOf(c);
    const ratio = cost !== null && portfolioCost ? cost / portfolioCost : null;
    const reasons = [];
    let verdict;
    if (!c.spend && !c.registrations) {
      verdict = 'NO DATA';
      reasons.push('No spend or registrations recorded yet.');
    } else if (outcome < T.minSample) {
      verdict = 'INSUFFICIENT DATA';
      reasons.push(`Only ${Math.round(outcome)} outcomes (< ${T.minSample} minimum sample).`);
    } else if (!c.spend) {
      verdict = 'SCALE';
    } else if (cost === null || ratio === null) {
      verdict = 'INSUFFICIENT DATA';
      reasons.push('Spend recorded but no measurable outcomes yet.');
      reasons.push(`Produces outcomes with ₹0 recorded spend — protect and amplify.`);
    } else {
      const qGap = quality !== null && portfolioQuality !== null ? quality - portfolioQuality : 0;
      if (ratio <= T.scaleCostRatio && qGap >= -T.qualityTolerance) verdict = 'SCALE';
      else if (ratio >= T.stopCostRatio) verdict = 'STOP';
      else if (ratio > 1 || qGap < -T.qualityTolerance) verdict = 'FIX';
      else verdict = 'HOLD';
      reasons.push(`${costLabel} ₹${Math.round(cost)} vs portfolio ₹${Math.round(portfolioCost)} (${(ratio * 100).toFixed(0)}%).`);
      if (quality !== null) reasons.push(`${qualityLabel} ${(quality * 100).toFixed(1)}% vs portfolio ${(portfolioQuality * 100).toFixed(1)}%.`);
    }
    const bottleneck = findBottleneck(c, snap.portfolio, post);
    if (verdict === 'FIX' && bottleneck) reasons.push(`Biggest gap: ${bottleneck.label} (${(bottleneck.value * 100).toFixed(1)}% vs ${(bottleneck.benchmark * 100).toFixed(1)}%).`);
    return { campaignId: c.id, campaign: c.name, verdict, cost, ratio, quality, outcome, reasons, bottleneck, basis: post ? 'actual attendance' : 'leading indicators (pre-event)' };
  });
}

export const STAGES = [
  { key: 'ctr', label: 'Impression → click (CTR)', short: 'CTR' },
  { key: 'clickToSession', label: 'Click → landing session', short: 'Click→sess.' },
  { key: 'sessionToStart', label: 'Session → registration start', short: 'Sess.→start' },
  { key: 'identifiedToReg', label: 'Identified person → registration', short: 'Ident.→reg' },
  { key: 'confirmRate', label: 'Registration → confirmed', short: 'Confirmed' },
  { key: 'confirmedShowRate', label: 'Confirmed → verified attendance', short: 'Showed up', post: true },
];

export function findBottleneck(c, portfolio, post = true) {
  let worst = null;
  for (const s of STAGES) {
    if (s.post && !post) continue;
    const v = c[s.key];
    const b = portfolio[s.key];
    if (v === null || v === undefined || !b) continue;
    const gap = v / b - 1;
    if (!worst || gap < worst.gap) worst = { stage: s.key, label: s.label, value: v, benchmark: b, gap };
  }
  return worst && worst.gap < 0 ? worst : null;
}

function buildAlerts(snap, ds) {
  const out = [];
  const t = snap.target;
  const pct = (x) => `${(x * 100).toFixed(0)}%`;
  if (t && snap.vsTarget) {
    const v = snap.phase === 'post-event' ? snap.vsTarget.visitors : snap.vsTarget.projectedVisitors;
    if (v !== null && v < 1) out.push({ level: v < 0.9 ? 'bad' : 'warn', text: `${snap.phase === 'post-event' ? 'Verified visitors' : 'Projected visitors'} at ${pct(v)} of the ${t.visitorsGoal.toLocaleString('en-IN')} goal.` });
    if (snap.vsTarget.budgetUsed > 1) out.push({ level: 'bad', text: `Spend ₹${snap.totals.spend.toLocaleString('en-IN')} exceeds the ₹${t.budget.toLocaleString('en-IN')} approved budget.` });
    else if (snap.projection.spend > t.budget) out.push({ level: 'warn', text: `Spend run-rate projects ₹${snap.projection.spend.toLocaleString('en-IN')} by event day — above the ₹${t.budget.toLocaleString('en-IN')} budget.` });
  }
  const noShows = snap.totals.confirmed - snap.totals.attendedConfirmed;
  if (snap.phase === 'post-event' && noShows > 0) out.push({ level: 'warn', text: `${noShows.toLocaleString('en-IN')} confirmed registrants (${pct(noShows / snap.totals.confirmed)}) did not attend — the largest single leak.` });
  for (const d of snap.decisions) {
    if (d.verdict === 'STOP') out.push({ level: 'bad', text: `${d.campaign}: ${d.reasons[0]}` });
  }
  // Task deadlines are real-world dates, so compare with today (not the time-machine date).
  const ref = ds.today || snap.asOf;
  const overdue = ds.tasks.filter((x) => x.status !== 'done' && x.due && x.due < ref).length;
  if (overdue) out.push({ level: 'warn', text: `${overdue} open task(s) past their deadline (today ${ref}).` });
  return out;
}

/** Weekly roll-up of the daily series (weeks start Monday). */
export function weekly(series) {
  const map = new Map();
  for (const s of series) {
    const d = new Date(s.date + 'T00:00:00Z');
    const monday = addDays(s.date, -((d.getUTCDay() + 6) % 7));
    if (!map.has(monday)) map.set(monday, { week: monday, spend: 0, registrations: 0, identified: 0, sessions: 0, clicks: 0, impressions: 0, regStarts: 0, visitors: 0 });
    const w = map.get(monday);
    for (const k of Object.keys(w)) if (k !== 'week') w[k] += s[k] || 0;
  }
  return [...map.values()].sort((a, b) => a.week.localeCompare(b.week));
}

/** Show-rate lift by engagement behaviour (correlational, post-event only). */
export function engagementLift(snap, campaignId = null) {
  const regs = snap.regRows.filter((r) => !campaignId || r.campaignId === campaignId);
  const attended = (r) => snap.visitors.has(r.personId);
  const base = regs.length ? regs.filter(attended).length / regs.length : null;
  const out = [];
  for (const type of INTERACTION_TYPES) {
    const set = snap.engagedPeople[type];
    if (!set) continue;
    const yes = regs.filter((r) => set.has(r.personId));
    const no = regs.filter((r) => !set.has(r.personId));
    if (!yes.length || !no.length) continue;
    const ry = yes.filter(attended).length / yes.length;
    const rn = no.filter(attended).length / no.length;
    out.push({ type, withCount: yes.length, withoutCount: no.length, showWith: ry, showWithout: rn, liftPts: (ry - rn) * 100 });
  }
  return { baseShowRate: base, registrations: regs.length, rows: out.sort((a, b) => b.liftPts - a.liftPts), caveat: 'Correlation, not causation: engaged people may simply be more committed.' };
}

/** Show rate by days between registration and event start. */
export function leadTimeBuckets(snap) {
  const buckets = [[0, 3], [4, 7], [8, 14], [15, 28], [29, 60], [61, 999]];
  const start = snap.eventStartDate;
  return buckets.map(([lo, hi]) => {
    const rows = snap.regRows.filter((r) => { const d = daysBetween(r.registeredAt.slice(0, 10), start); return d >= lo && d <= hi; });
    const att = rows.filter((r) => snap.visitors.has(r.personId)).length;
    return { label: hi === 999 ? `${lo}+ days` : `${lo}–${hi} days`, registrations: rows.length, showRate: safeDiv(att, rows.length) };
  });
}

/**
 * Budget what-if using a calibrated power curve per campaign:
 * outcome(spend) = k · spend^e, calibrated so the curve passes through the
 * campaign's actual (spend, outcome). e < 1 encodes diminishing returns.
 * This is a MODEL (assumption), not observed data.
 */
export function simulateShift(snap, shifts, elasticity = snap.assumptions.responseElasticity) {
  const post = snap.phase !== 'pre-event';
  const outcomeOf = (c) => (post ? c.attendees : c.confirmed * snap.assumptions.showRatePrior);
  const rows = [];
  let before = 0;
  let after = 0;
  const warnings = [];
  for (const c of snap.campaigns) {
    if (c.id === '_none') continue;
    const o = outcomeOf(c);
    const delta = shifts[c.id] || 0;
    const newSpend = Math.max(0, c.spend + delta);
    let projected = o;
    if (delta) {
      if (c.spend <= 0) { warnings.push(`${c.name} has no spend history — cannot calibrate a response curve.`); }
      else projected = o * Math.pow(newSpend / c.spend, elasticity);
    }
    before += o; after += projected;
    rows.push({ campaignId: c.id, campaign: c.name, spend: c.spend, newSpend, outcome: o, projected, delta: projected - o });
  }
  return {
    basis: post ? 'verified attendees' : 'expected attendees (confirmed × show-rate prior)',
    elasticity, rows, before, after, net: after - before, warnings,
    assumption: `Response curve outcome ∝ spend^${elasticity} (diminishing returns) calibrated on each campaign's own results; channel saturation, creative fatigue and audience overlap are not observed in the data.`,
  };
}

/** Generic filtered count for the analyst's `count_records` tool. */
export function queryRecords(ds, snap, { entity, filters = {}, groupBy = null }) {
  const f = filters;
  const cut = snap.cutoff;
  const inRange = (ts) => (!f.dateFrom || ts.slice(0, 10) >= f.dateFrom) && (!f.dateTo || ts.slice(0, 10) <= f.dateTo) && ts <= cut;
  const camp = (id) => !f.campaignId || (f.campaignId === '_none' ? !id : id === f.campaignId);
  let rows;
  let keyOf;
  switch (entity) {
    case 'people':
      rows = ds.people.filter((p) => p.firstSeenAt && inRange(p.firstSeenAt) && camp(p.firstCampaignId)
        && (!f.personType || p.type === f.personType) && (!f.firstTouch || p.firstTouch === f.firstTouch));
      keyOf = { campaign: (p) => campaignName(ds, p.firstCampaignId), person_type: (p) => p.type, first_touch: (p) => p.firstTouch, date: (p) => p.firstSeenAt.slice(0, 10) };
      break;
    case 'registrations':
      rows = snap.regRows.filter((r) => inRange(r.registeredAt) && camp(r.campaignId) && (!f.status || r.status === f.status)
        && (f.attended === undefined || f.attended === null || snap.visitors.has(r.personId) === f.attended));
      keyOf = { campaign: (r) => campaignName(ds, r.campaignId), status: (r) => r.status, date: (r) => r.registeredAt.slice(0, 10), attended: (r) => (snap.visitors.has(r.personId) ? 'attended' : 'did not attend') };
      break;
    case 'checkins':
      rows = ds.checkins.filter((x) => x.occurredAt && inRange(x.occurredAt) && camp(x.campaignId) && (!f.result || x.result === f.result)
        && (!f.verification || x.verification === f.verification) && (!f.source || x.source === f.source)
        && (!f.personType || (ds.personById.get(x.personId)?.type === f.personType)));
      keyOf = { campaign: (x) => campaignName(ds, x.campaignId), result: (x) => x.result, source: (x) => x.source, date: (x) => x.occurredAt.slice(0, 10), verification: (x) => x.verification };
      break;
    case 'interactions':
      rows = ds.interactions.filter((x) => x.occurredAt && inRange(x.occurredAt) && camp(x.campaignId) && (!f.eventType || x.type === f.eventType));
      keyOf = { campaign: (x) => campaignName(ds, x.campaignId), event_type: (x) => x.type, date: (x) => x.occurredAt.slice(0, 10) };
      break;
    case 'visitors': {
      rows = [...snap.visitors.entries()].map(([personId, v]) => ({ personId, ...v }))
        .filter((v) => camp(v.campaignId) && (f.registered === undefined || f.registered === null || v.registered === f.registered));
      keyOf = { campaign: (v) => campaignName(ds, v.campaignId), registered: (v) => (v.registered ? 'registered' : 'walk-in'), days_attended: (v) => `${v.days.size} day(s)` };
      break;
    }
    default:
      return { error: `Unknown entity "${entity}". Use people, registrations, checkins, interactions or visitors.` };
  }
  const result = { entity, filters: f, count: rows.length, distinctPeople: new Set(rows.map((r) => r.personId || r.id)).size, asOf: snap.asOf };
  if (groupBy) {
    const fn = keyOf[groupBy];
    if (!fn) return { ...result, error: `Cannot group ${entity} by "${groupBy}". Options: ${Object.keys(keyOf).join(', ')}` };
    const g = {};
    for (const r of rows) { const k = fn(r) ?? 'none'; g[k] = (g[k] || 0) + 1; }
    result.groups = Object.entries(g).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count }));
  }
  return result;
}

/** Safe arithmetic evaluator (numbers, + - * / ^ %, parentheses). No eval(). */
export function calculate(expression) {
  const src = String(expression).replace(/,/g, '').replace(/₹/g, '');
  let i = 0;
  const peek = () => src[i];
  const skip = () => { while (src[i] === ' ') i++; };
  function number() {
    skip();
    const m = src.slice(i).match(/^\d+(\.\d+)?/);
    if (!m) throw new Error(`Unexpected token at "${src.slice(i, i + 10)}"`);
    i += m[0].length;
    skip();
    if (peek() === '%') { i++; return Number(m[0]) / 100; }
    return Number(m[0]);
  }
  function factor() {
    skip();
    if (peek() === '-') { i++; return -factor(); }
    if (peek() === '(') { i++; const v = expr(); skip(); if (peek() !== ')') throw new Error('Missing )'); i++; return v; }
    return number();
  }
  function power() { let v = factor(); skip(); while (peek() === '^') { i++; v = Math.pow(v, factor()); skip(); } return v; }
  function term() { let v = power(); skip(); while (peek() === '*' || peek() === '/') { const op = src[i++]; const r = power(); v = op === '*' ? v * r : v / r; skip(); } return v; }
  function expr() { let v = term(); skip(); while (peek() === '+' || peek() === '-') { const op = src[i++]; const r = term(); v = op === '+' ? v + r : v - r; skip(); } return v; }
  const v = expr();
  skip();
  if (i < src.length) throw new Error(`Unexpected "${src.slice(i)}"`);
  if (!Number.isFinite(v)) throw new Error('Result is not a finite number (division by zero?)');
  return v;
}
