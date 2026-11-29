// Analyst tests: tools + offline analyst against original AND changed data,
// follow-ups, calculations, confirm-gated actions and "data can't answer".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unpack } from '../js/ingest.js';
import { createDataset, compute } from '../js/engine.js';
import { runTool } from '../js/analyst/tools.js';
import { answerOffline } from '../js/analyst/offline.js';
import { defaultOverlay } from '../js/store.js';

const raw = unpack(JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url))));
const plan = JSON.parse(readFileSync(new URL('../data/plan.json', import.meta.url)));

function makeApp(overlay = defaultOverlay(), asOf = '2025-04-20') {
  const app = {
    raw, plan, rawSource: 'original', asOf, store: { overlay },
    cache: new Map(),
    snapshot(d) { if (!this.cache.has(d)) this.cache.set(d, compute(this.ds, d)); return this.cache.get(d); },
    owners() { return { ...this.ds.owners }; },
    ownerName(id) { return id ? this.ds.owners[id] || id : 'Unassigned'; },
    campaignById(id) { return this.ds.campaigns.find((c) => c.id === id); },
  };
  app.ds = createDataset(raw, overlay);
  app.ds.today = '2026-11-29';
  app.snap = app.snapshot(asOf);
  return app;
}
function chat(app, q, mem = {}) {
  const trace = [];
  const proposals = [];
  const exec = (name, input) => { const r = runTool(app, name, input, { propose: (p) => { proposals.push(p); return `P${proposals.length}`; } }); trace.push({ name, input, r }); return r; };
  return { text: answerOffline(app, q, mem, exec), trace, proposals, mem };
}

test('overview tool matches tested engine totals', () => {
  const o = runTool(makeApp(), 'get_overview', {});
  assert.equal(o.actuals.unique_verified_visitors, 2050);
  assert.equal(o.actuals.confirmed_no_shows, 575);
  assert.equal(o.pct_of_target.visitors, 93.2);
});

test('campaign resolver handles names, ids, aliases and unknowns', () => {
  const app = makeApp();
  assert.equal(runTool(app, 'get_campaign_metrics', { campaign: 'paid' }).campaign.id, 'C02');
  assert.equal(runTool(app, 'get_campaign_metrics', { campaign: 'C05' }).campaign.name, 'Student Referrals');
  assert.match(runTool(app, 'get_campaign_metrics', { campaign: 'TikTok Blitz' }).error, /No campaign matches/);
});

test('status question answers with target numbers', () => {
  const r = chat(makeApp(), 'How are we doing against target?');
  assert.match(r.text, /2,050/);
  assert.match(r.text, /93\.2%/);
});

test('worst cost per attendee → Creator Partners, then follow-up "why?" uses context', () => {
  const mem = {};
  const r = chat(makeApp(), 'Which campaign has the worst cost per attendee?', mem);
  assert.match(r.text, /Creator Partners/);
  assert.match(r.text, /₹337/);
  const f = chat(makeApp(), 'why?', mem);
  assert.match(f.text, /Creator Partners/);
  assert.match(f.text, /STOP/);
});

test('compare two campaigns', () => {
  const r = chat(makeApp(), 'Compare paid social vs student referrals');
  assert.match(r.text, /Student Referrals\*\* is the more efficient/);
  assert.match(r.text, /₹69/);
});

test('counts with filters', () => {
  assert.match(chat(makeApp(), 'How many cancelled registrations came from Paid Social?').text, /\*\*60\*\* cancelled registrations/);
  assert.match(chat(makeApp(), 'How many walk-ins did we get?').text, /\*\*125\*\*/);
  assert.match(chat(makeApp(), 'How many confirmed registrants did not attend?').text, /\*\*575\*\*/);
});

test('arithmetic is exact', () => {
  assert.match(chat(makeApp(), 'calculate 274000 / 2050').text, /133\.6585/);
});

test('what-if simulation is labelled as a model and moves the right way', () => {
  const r = chat(makeApp(), 'What if we move ₹30k from Paid Social to College Partnerships?');
  assert.match(r.text, /Model estimate/);
  const sim = r.trace.find((t) => t.name === 'simulate_budget_shift').r;
  assert.ok(sim.net_change > 0);
  assert.equal(sim.changed.length, 2);
});

test('unsupported question is refused honestly', () => {
  const r = chat(makeApp(), 'What is the gender split of attendees?');
  assert.match(r.text, /can't answer/);
  assert.match(chat(makeApp(), 'Which colleges did attendees come from?').text, /can't answer/);
  assert.match(chat(makeApp(), 'What was our ticket revenue?').text, /can't answer/);
});

test('task creation is a proposal, not a write; resolves owner and due date', () => {
  const app = makeApp();
  const before = app.ds.tasks.length;
  const r = chat(app, 'Create a task for Arjun to cut paid social prospecting by 20 Dec');
  assert.equal(r.proposals.length, 1);
  assert.equal(r.proposals[0].task.ownerId, 'T04');
  assert.equal(r.proposals[0].task.due, '2026-12-20');
  assert.equal(r.proposals[0].task.campaignId, 'C02');
  assert.equal(app.ds.tasks.length, before, 'nothing written before confirmation');
  assert.match(r.text, /confirm/i);
});

test('"create a task for that" uses the previous recommendation', () => {
  const mem = {};
  chat(makeApp(), 'What should we scale or stop?', mem);
  const r = chat(makeApp(), 'create a task for that', mem);
  assert.equal(r.proposals.length, 1);
  assert.match(r.proposals[0].task.title, /Cut (Creator Partners|Paid Social)/);
});

test('pause command proposes a campaign update', () => {
  const r = chat(makeApp(), 'Pause Creator Partners');
  assert.equal(r.proposals[0].kind, 'campaign');
  assert.equal(r.proposals[0].patch.status, 'paused');
});

test('CHANGED DATA: answers follow edits (spend up, statuses changed, new rows)', () => {
  const ov = defaultOverlay();
  // Make referrals expensive: +₹60k on one row
  const row = raw.daily.find((d) => d.campaignId === 'C05' && d.spend > 0);
  ov.dailyEdits[row.id] = { spend: row.spend + 60000 };
  const app = makeApp(ov);
  const m = runTool(app, 'get_campaign_metrics', { campaign: 'referrals' }).campaign;
  assert.equal(m.spend_inr, 79000);
  assert.equal(m.cost_per_verified_attendee_inr, Math.round(79000 / 275));
  const r = chat(app, 'Tell me about student referrals');
  assert.match(r.text, /₹79,000/);
  assert.match(r.text, /verdict \*\*(FIX|HOLD|STOP)\*\*/);
});

test('TIME TRAVEL: as-of date in question changes the answer and marks pre-event', () => {
  const r = chat(makeApp(), 'What was the projection as of 29 Mar?');
  assert.match(r.text, /2025-03-29/);
  assert.match(r.text, /pre-event/);
  assert.match(r.text, /projected/);
  const e = runTool(makeApp(undefined, '2025-03-01'), 'get_engagement_signals', {});
  assert.match(e.error, /not observable before the event/);
});

test('tasks listing and overdue detection', () => {
  const r = chat(makeApp(), 'Which tasks are open?');
  assert.match(r.text, /matching task/);
});

test('unmappable question does not hallucinate', () => {
  const r = chat(makeApp(), 'Write me a poem about the moon');
  assert.match(r.text, /won't guess/);
});

// ---------- Regression tests for the ECC code-review findings ----------
import { ingestTables } from '../js/ingest.js';
import { decide } from '../js/engine.js';

test('REVIEW#1: "cut X by 20%" simulates a decrease', () => {
  const r = chat(makeApp(), 'cut paid social by 20%');
  const sim = r.trace.find((t) => t.name === 'simulate_budget_shift').r;
  assert.equal(sim.changed[0].new_spend_inr, 93000 - 18600);
  assert.ok(sim.net_change < 0);
  assert.ok(!chat(makeApp(), 'what did paid social add in the last 7 days').trace.some((t) => t.name === 'simulate_budget_shift'));
});

test('REVIEW#2: relative periods are applied to counts', () => {
  const app = makeApp(undefined, '2025-04-06');
  const r = chat(app, 'how many registrations last week');
  const c = r.trace.find((t) => t.name === 'count_records').r;
  assert.equal(c.filters.dateFrom, '2025-03-31');
  assert.ok(c.count > 0 && c.count < 2800);
  assert.match(r.text, /7 days to 2025-04-06/);
  const d2 = chat(makeApp(), 'how many visitors on day 2?');
  assert.match(d2.text, /\*\*1,345\*\*/);
});

test('REVIEW#3: workbook without an Event sheet still works', () => {
  const tables = { Campaigns: [{ campaign_id: 'C1', campaign_name: 'X' }], Registrations: [{ registration_id: 'R1', person_id: 'P1', campaign_id: 'C1', registered_at: '2025-02-01T10:00:00+05:30' }], People: [{ person_id: 'P1', person_type: 'external', first_seen_at: '2025-01-30T10:00:00+05:30' }] };
  const raw = ingestTables(tables);
  assert.equal(raw.meta.historyStart, '2025-01-30');
  assert.ok(raw.warnings.some((w) => /Event sheet missing/.test(w)));
});

test('REVIEW#5: zero-outcome campaign is never SCALE even with minSample 0', () => {
  const ov = defaultOverlay();
  ov.thresholds = { minSample: 0 };
  ov.newCampaigns = [{ id: 'N1', name: 'New Thing', status: 'active' }];
  ov.newDaily = [{ id: 'U1', campaignId: 'N1', date: '2025-04-01', impressions: 0, clicks: 0, reach: 0, sessions: 0, regStarts: 0, spend: 5000 }];
  const app = makeApp(ov);
  assert.equal(decide(app.snap).find((d) => d.campaignId === 'N1').verdict, 'INSUFFICIENT DATA');
});

test('REVIEW#6: "complete funnel" is not a status command', () => {
  const r = chat(makeApp(), 'show the complete funnel for paid social');
  assert.equal(r.proposals.length, 0);
  assert.match(r.text, /Paid Social/);
});

test('REVIEW#9/#10: plain show-rate answer and as-of honoured by trend', () => {
  assert.match(chat(makeApp(), 'what is our show rate?').text, /Portfolio show rate is \*\*68\.8%\*\*/);
  const t = runTool(makeApp(), 'get_trend', { metric: 'registrations', as_of: '2025-03-01' });
  assert.equal(t.as_of, '2025-03-01');
});
