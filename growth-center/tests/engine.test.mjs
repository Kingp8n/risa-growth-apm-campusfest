// Engine tests. Expected values were computed independently with pandas
// (analysis/audit.py, analysis/funnel.py) from the original workbook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unpack } from '../js/ingest.js';
import { createDataset, compute, calculate, simulateShift, queryRecords, engagementLift, decide, weekly } from '../js/engine.js';

const raw = unpack(JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url))));
const ds = createDataset(raw, {});
const snap = compute(ds, '2025-04-20');
const byName = (n) => snap.campaigns.find((c) => c.name === n);

test('import-retry duplicates are dropped by stable ID', () => {
  assert.equal(ds.quality.dailyDuplicatesDropped, 2);
  assert.equal(ds.quality.historyDuplicatesDropped, 4);
  assert.equal(ds.quality.checkinDuplicatesDropped, 20);
});

test('headline totals match the pandas audit', () => {
  const t = snap.totals;
  assert.equal(t.spend, 274000);
  assert.equal(t.identified, 3625);
  assert.equal(t.identifiedFromCampaigns, 3500);
  assert.equal(t.registrations, 2800);
  assert.equal(t.internalRegistrations, 40);
  assert.equal(t.confirmed, 2500);
  assert.equal(t.cancelled, 183);
  assert.equal(t.waitlisted, 88);
  assert.equal(t.interested, 29);
  assert.equal(t.uniqueVisitors, 2050);
  assert.equal(t.registeredAttendees, 1925);
  assert.equal(t.walkIns, 125);
  assert.equal(t.visitorsByDay['2025-04-12'], 1430);
  assert.equal(t.visitorsByDay['2025-04-13'], 1345);
  assert.equal(t.multiDayVisitors, 1430 + 1345 - 2050);
});

test('per-campaign funnel matches pandas', () => {
  const exp = {
    'Campus Ambassadors': [520, 480, 390, 600, 42000],
    'College Partnerships': [450, 420, 385, 500, 31000],
    'Community Groups': [200, 185, 165, 250, 16000],
    'Creator Partners': [350, 290, 175, 490, 59000],
    'Organic Search': [250, 225, 195, 290, 14000],
    'Paid Social': [680, 580, 340, 960, 93000],
    'Student Referrals': [350, 320, 275, 410, 19000],
  };
  for (const [name, [regs, conf, att, ident, spend]] of Object.entries(exp)) {
    const c = byName(name);
    assert.equal(c.registrations, regs, name + ' regs');
    assert.equal(c.confirmed, conf, name + ' confirmed');
    assert.equal(c.attendees, att, name + ' attendees');
    assert.equal(c.identified, ident, name + ' identified');
    assert.equal(c.spend, spend, name + ' spend');
  }
  assert.equal(Math.round(byName('Paid Social').costPerAttendee), 274);
  assert.equal(byName('College Partnerships').showRate.toFixed(3), '0.856');
});

test('target version switches on 15 March', () => {
  assert.equal(compute(ds, '2025-03-14').target.visitorsGoal, 1800);
  assert.equal(compute(ds, '2025-03-15').target.visitorsGoal, 2200);
  assert.equal(snap.target.budget, 300000);
});

test('no future leakage: pre-event snapshot has no attendance and fewer registrations', () => {
  const mid = compute(ds, '2025-03-01');
  assert.equal(mid.totals.uniqueVisitors, 0);
  assert.ok(mid.totals.registrations < 2800 && mid.totals.registrations > 0);
  assert.equal(mid.phase, 'pre-event');
  assert.equal(mid.projection.basis, 'run-rate');
  assert.ok(mid.projection.visitors > 0);
});

test('overlay edits flow into analytics', () => {
  const firstPaid = raw.daily.find((d) => d.campaignId === 'C02');
  const ds2 = createDataset(raw, { dailyEdits: { [firstPaid.id]: { spend: firstPaid.spend + 10000 } } });
  assert.equal(compute(ds2, '2025-04-20').totals.spend, 284000);
  const ds3 = createDataset(raw, { newDaily: [{ id: 'U1', campaignId: 'C05', date: '2025-04-01', impressions: 0, clicks: 0, reach: 0, sessions: 0, regStarts: 0, spend: 5000 }] });
  assert.equal(compute(ds3, '2025-04-20').campaigns.find((c) => c.id === 'C05').spend, 24000);
  // status change appended as a new history version after the event
  const r = raw.registrations.find((x) => x.campaignId === 'C02');
  const ds4 = createDataset(raw, { statusChanges: [{ id: 'UH1', registrationId: r.id, effectiveAt: '2025-04-19T10:00:00', status: 'cancelled' }] });
  const s4 = compute(ds4, '2025-04-20');
  assert.equal(s4.totals.cancelled, 184);
  assert.equal(compute(ds4, '2025-04-18').totals.cancelled, 183, 'change must not leak backwards');
});

test('decisions flag paid social & creators, scale referrals', () => {
  const d = Object.fromEntries(decide(snap).map((x) => [x.campaign, x.verdict]));
  assert.equal(d['Paid Social'], 'STOP');
  assert.equal(d['Creator Partners'], 'STOP');
  assert.equal(d['Student Referrals'], 'SCALE');
  assert.equal(d['College Partnerships'], 'SCALE');
});

test('calculator is safe and correct', () => {
  assert.equal(calculate('274000 / 2050'), 274000 / 2050);
  assert.equal(calculate('(2 + 3) * 4 ^ 2'), 80);
  assert.equal(calculate('20% * 300000'), 60000);
  assert.throws(() => calculate('process.exit()'));
  assert.throws(() => calculate('1/0'));
});

test('simulation conserves totals when no shift', () => {
  const s = simulateShift(snap, {});
  assert.equal(Math.round(s.before), 1925);
  assert.equal(Math.round(s.after), 1925);
  const moved = simulateShift(snap, { C02: -30000, C05: 30000 });
  assert.ok(moved.net > 0, 'moving money from paid social to referrals should help');
});

test('queryRecords counts & groups', () => {
  const q = queryRecords(ds, snap, { entity: 'registrations', filters: { campaignId: 'C02', status: 'cancelled' } });
  assert.equal(q.count, 60);
  const g = queryRecords(ds, snap, { entity: 'visitors', groupBy: 'registered' });
  assert.deepEqual(Object.fromEntries(g.groups.map((x) => [x.key, x.count])), { registered: 1925, 'walk-in': 125 });
  assert.ok(queryRecords(ds, snap, { entity: 'tickets' }).error);
});

test('engagement lift: brochure positive, email ~zero', () => {
  const e = engagementLift(snap);
  const row = (t) => e.rows.find((r) => r.type === t);
  assert.ok(row('brochure_download').liftPts > 10);
  assert.ok(Math.abs(row('nurture_email_opened').liftPts) < 2);
});

test('weekly rollup sums to totals', () => {
  const w = weekly(snap.series);
  assert.equal(w.reduce((a, x) => a + x.spend, 0), 274000);
  assert.equal(w.reduce((a, x) => a + x.registrations, 0), 2800);
});
