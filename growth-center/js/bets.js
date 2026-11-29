// bets.js — the five strategy bets (Slide 2) with their Slide-3 guardrails,
// evaluated against LIVE data. 2025 campaigns act as proxies for each bet's
// mechanic until the Bengaluru edition generates its own data.
import { safeDiv } from './engine.js';
import { inr, pct, int } from './format.js';

const verdictFor = (v, { scale, stop, higherIsBetter }) => {
  if (v === null || v === undefined) return 'NO DATA';
  if (higherIsBetter) return v >= scale ? 'SCALE' : v < stop ? 'STOP' : 'CHANGE';
  return v <= scale ? 'SCALE' : v >= stop ? 'STOP' : 'CHANGE';
};

export const BETS = [
  {
    id: 'B1', rank: 1, name: 'Club Squad Passes', proxy: 'C04',
    concept: 'Clubs register as squads of 5+; captain perks unlock only when ≥80% of the squad checks in.',
    kpi: 'Cost per verified attendee (College Partnerships proxy)', leading: 'Regs per partner college by T-4 weeks; squad reconfirm rate',
    thresholds: { scale: 90, stop: 150, higherIsBetter: false }, fmt: inr,
    labels: ['≤ ₹90 → add 10 colleges', '₹90–150 → change captain incentive', '≥ ₹150 → stop expansion'],
    risk: 'Club leaders over-promise squad size; overlap with ambassadors on the same campus.',
    measure: (s) => { const c = s.campaigns.find((x) => x.id === 'C04'); return c ? (s.phase === 'pre-event' ? safeDiv(c.spend, c.confirmed * s.assumptions.showRatePrior) : c.costPerAttendee) : null; },
  },
  {
    id: 'B2', rank: 2, name: 'Check-in-triggered referrals', proxy: 'C05',
    concept: 'Referral reward is paid only when the invited friend is verified at the gate.',
    kpi: 'Referral k-factor = referral regs ÷ non-referral regs', leading: 'Invite-share rate in week 1; referral regs per sharer',
    thresholds: { scale: 0.2, stop: 0.12, higherIsBetter: true }, fmt: (v) => (v === null ? '—' : v.toFixed(3)),
    labels: ['k ≥ 0.20 → raise reward tier', 'k 0.12–0.20 → change reward/creative', 'k < 0.12 → stop, fold into ambassadors'],
    risk: 'Reward fraud (fake friends) — mitigated because payout needs verified check-in.',
    measure: (s) => { const c = s.campaigns.find((x) => x.id === 'C05'); return c ? safeDiv(c.registrations, s.totals.registrations - c.registrations) : null; },
  },
  {
    id: 'B3', rank: 3, name: 'Day-2 friend pass + walk-in capture', proxy: 'walk-ins',
    concept: 'Every Day-1 attendee gets a single-use Day-2 pass for a new friend; QR capture for walk-ins.',
    kpi: 'Verified walk-ins (proxy until pass redemptions are tracked)', leading: 'Passes issued and redeemed by Day-1 18:00',
    thresholds: { scale: 150, stop: 75, higherIsBetter: true }, fmt: int,
    labels: ['≥ 150 → push pass via PA + app', '75–150 → change offer (food coupon)', '< 75 → stop, reallocate to reminders'],
    risk: 'Capacity on Day 2; redemption data not captured in 2025 (tracked via task).',
    measure: (s) => (s.phase === 'pre-event' ? null : s.totals.walkIns),
  },
  {
    id: 'B4', rank: 4, name: 'No-show recovery engine', proxy: 'all confirmed',
    concept: 'WhatsApp reminders T-7/T-1/day-of, 72h reconfirm, release unconfirmed seats to waitlist; 10% holdout.',
    kpi: 'Confirmed → verified attendance rate', leading: '72h reconfirm response rate; lift vs holdout',
    thresholds: { scale: 0.85, stop: 0.78, higherIsBetter: true }, fmt: (v) => pct(v),
    labels: ['≥ 85% (≥ +5 pts vs holdout) → scale', '78–85% → change timing/copy', '< 78% / < +2 pts → stop'],
    risk: 'Message fatigue / opt-outs (2025: 229 opt-out events); email showed ~0 lift.',
    measure: (s) => (s.phase === 'pre-event' ? null : safeDiv(s.totals.attendedConfirmed, s.totals.confirmed)),
  },
  {
    id: 'B5', rank: 5, name: 'Ambassadors 2.0 (pay per attendee)', proxy: 'C01',
    concept: '60–80 ambassadors paid ₹50 per verified attendee instead of per sign-up; bottom 20% rotated fortnightly.',
    kpi: 'Cost per verified attendee (Campus Ambassadors proxy)', leading: 'Active ambassadors (≥1 reg in week 1); regs per ambassador per week',
    thresholds: { scale: 90, stop: 150, higherIsBetter: false }, fmt: inr,
    labels: ['≤ ₹90 → recruit 20 more', '₹90–150 → coach / rotate bottom 20%', '≥ ₹150 → stop, move budget to squads'],
    risk: 'Overlap with Squad Passes on the same campus (double-counted credit).',
    measure: (s) => { const c = s.campaigns.find((x) => x.id === 'C01'); return c ? (s.phase === 'pre-event' ? safeDiv(c.spend, c.confirmed * s.assumptions.showRatePrior) : c.costPerAttendee) : null; },
  },
];

export function evaluateBets(snap) {
  return BETS.map((b) => {
    const value = b.measure(snap);
    return { ...b, value, display: b.fmt(value), verdict: verdictFor(value, b.thresholds) };
  });
}
