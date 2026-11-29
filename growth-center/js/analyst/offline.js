// offline.js — deterministic analyst used when no LLM is available.
// It is NOT a canned-answer bot: it parses intent + entities (campaigns,
// dates, amounts, owners, metrics), calls the same tools as the LLM, and
// composes answers from live results. It keeps short-term memory for
// follow-ups ("why?", "what about creators?", "create a task for that").
import { resolveCampaign } from './tools.js';

const fmt = (n) => (n === null || n === undefined ? '—' : Math.round(n).toLocaleString('en-IN'));
const inr = (n) => (n === null || n === undefined ? '—' : `₹${Math.round(n).toLocaleString('en-IN')}`);
const pc = (n) => (n === null || n === undefined ? '—' : `${n}%`);
const MONTHS = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

const UNSUPPORTED = [
  [/\b(gender|male|female|women|men)\b/, 'gender'], [/\b(age|aged|year of study|freshers?|seniors?)\b/, 'age / year of study'],
  [/\b(which|what) (college|university|institute)|college names?|universit(y|ies)|top colleges/, 'college / university of each person'],
  [/\b(ticket|price|pricing|revenue|profit|roi|sales|paid passes)\b/, 'ticket prices, revenue or profit'],
  [/\b(nps|satisf|survey|feedback|rating|sentiment|enjoy)/, 'post-event survey, NPS or satisfaction'],
  [/\b(weather|rain|competitor|competing|other fests?)\b/, 'weather or competing events'],
  [/\b(sponsor|sponsorship)\b/, 'sponsorship deals (a separate challenge/dataset)'],
  [/\b(capacity|venue size|footfall limit)\b/, 'venue capacity (only the plan uses an assumed 4,000/day)'],
  [/\b(distance|travel|location|city of|where .* live|pin ?code)\b/, 'where attendees live or travel from'],
  [/\b(creative|ad set|adset|which ad|thumbnail|copy variant)\b/, 'creative / ad-set level performance'],
  [/\b(causal|holdout|control group|incremental lift|a\/b)\b/, 'a holdout / control group (needed for causal lift)'],
];

function extract(app, l) {
  const ents = { campaigns: [], asOf: null, amounts: [], owner: null, due: null };
  const names = app.ds.campaigns.map((c) => [c.name.toLowerCase(), c.id]);
  const hits = [];
  for (const [n, id] of names) { const i = l.indexOf(n); if (i >= 0) hits.push([i, id]); }
  const aliasRes = [[/paid( social)?|\bads\b|meta ads|instagram ads/, 'C02'], [/creators?|influencers?/, 'C03'], [/college|partnerships?|clubs?/, 'C04'], [/referrals?/, 'C05'],
    [/organic|seo|\bsearch\b/, 'C06'], [/communit(y|ies)/, 'C07'], [/ambassadors?/, 'C01'], [/walk[- ]?ins?/, '_none']];
  for (const [re, id] of aliasRes) { const m = l.match(re); if (m && !hits.some((h) => h[1] === id)) hits.push([m.index, id]); }
  ents.campaigns = hits.sort((a, b) => a[0] - b[0]).map((h) => h[1]).filter((id, i, a) => a.indexOf(id) === i && (id === '_none' || app.campaignById(id)));
  const iso = l.match(/\b(20\d\d-\d\d-\d\d)\b/);
  const dm = l.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/);
  const md = l.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/);
  const tm = l.match(/\bt\s?-\s?(\d{1,3})\b/);
  const year = (app.ds.meta.historyStart || app.ds.meta.eventStart || '2025').slice(0, 4);
  const asOfCtx = /\b(as of|on|at|by|until|till|before|snapshot)\b/;
  if (iso) ents.date = iso[1];
  else if (dm) ents.date = `${year}-${MONTHS[dm[2]]}-${dm[1].padStart(2, '0')}`;
  else if (md) ents.date = `${year}-${MONTHS[md[1]]}-${md[2].padStart(2, '0')}`;
  if (tm && app.ds.meta.eventStart) ents.asOf = new Date(Date.parse(app.ds.meta.eventStart.slice(0, 10) + 'T00:00:00Z') - Number(tm[1]) * 86400000).toISOString().slice(0, 10);
  else if (ents.date && asOfCtx.test(l) && !/\b(due|deadline|task)\b/.test(l)) ents.asOf = ents.date;
  for (const m of l.matchAll(/₹?\s?(\d[\d,]*(?:\.\d+)?)\s*(k|l|lakh|lac|lakhs)?\b/g)) {
    let v = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(v)) continue;
    if (m[2] === 'k') v *= 1000; else if (m[2]) v *= 100000;
    ents.amounts.push(v);
  }
  for (const [id, n] of Object.entries(app.owners())) { const first = n.toLowerCase().split(' ')[0]; if (l.includes(n.toLowerCase()) || new RegExp(`\\b${first}\\b`).test(l)) { ents.owner = id; break; } }
  return ents;
}

function parseDue(app, l, ents) {
  const today = app.ds.today;
  const add = (d) => new Date(Date.parse(today + 'T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);
  if (/\btomorrow\b/.test(l)) return add(1);
  if (/\bnext week\b/.test(l)) return add(7);
  const inDays = l.match(/\bin (\d+) days?\b/);
  if (inDays) return add(Number(inDays[1]));
  if (/\b(by|due|before|deadline)\b/.test(l) && ents.date) {
    let d = ents.date;
    if (d < today) d = `${Number(today.slice(0, 4)) + (d.slice(5) < today.slice(5) ? 1 : 0)}${d.slice(4)}`; // roll forward to the next occurrence
    return d;
  }
  return null;
}

const METRICS = [
  [/cost per (verified )?attendee|cpa|cost per visitor|cost per head|cost efficien|cheapest|most expensive|efficient/, 'cost_per_verified_attendee_inr', 'cost per verified attendee', true, inr],
  [/cost per reg|cpr|cost per sign/, 'cost_per_registration_inr', 'cost per registration', true, inr],
  [/show[- ]?rate|no[- ]?show|turn ?out|attendance rate/, 'show_rate_pct', 'show rate', false, pc],
  [/cancel/, 'cancel_rate_pct', 'cancellation rate', true, pc],
  [/ctr|click[- ]?through/, 'ctr_pct', 'CTR', false, pc],
  [/attendees|attendance|visitors|footfall|showed up/, 'verified_attendees', 'verified attendees', false, fmt],
  [/registrations|sign[- ]?ups|registered/, 'registrations', 'registrations', false, fmt],
  [/spend|spent|budget|money/, 'spend_inr', 'spend', false, inr],
  [/identified|leads/, 'identified_people', 'identified people', false, fmt],
];
const pickMetric = (l) => METRICS.find(([re]) => re.test(l));

export function answerOffline(app, question, mem, exec) {
  const l = question.toLowerCase().replace(/[’']/g, "'").trim();
  const ents = extract(app, l);
  const followUp = /^(and|what about|how about|same for|why|explain|tell me more|more on|for)\b|\b(it|its|that one|this one|them|those)\b/.test(l);
  if (!ents.campaigns.length && followUp && mem.campaigns?.length) ents.campaigns = mem.campaigns;
  const continuation = /^(and|what about|how about|same for|why|explain|tell me more)\b/.test(l);
  if (!ents.asOf && continuation && mem.asOf) ents.asOf = mem.asOf;
  const asOf = ents.asOf || undefined;
  const say = (text, extra = {}) => { Object.assign(mem, { campaigns: ents.campaigns.length ? ents.campaigns : mem.campaigns, asOf: ents.asOf || mem.asOf }, extra); return text; };
  const cname = (id) => (id === '_none' ? 'Walk-ins (unattributed)' : app.campaignById(id)?.name || id);

  // 0. help
  if (/^(hi|hello|hey|help|what can you do|who are you)\b/.test(l)) {
    return say(`I'm the Growth Analyst running in **offline mode** (no LLM connected): I parse your question, query the live app data with the same tools the dashboard uses, and show my work under "data used". Try:\n- "How are we doing against target?"\n- "Which campaign has the worst cost per attendee, and why?"\n- "Compare paid social vs student referrals"\n- "Where is the funnel leaking?"\n- "What if we move ₹30k from Paid Social to College Partnerships?"\n- "How many cancelled registrations came from Creator Partners?"\n- "Create a task for Arjun to cut paid social prospecting by 20 Dec"\n- "What was the projection as of 29 Mar?"`);
  }
  // 1. honest refusal for data that doesn't exist
  const unsup = UNSUPPORTED.find(([re]) => re.test(l));
  if (unsup && !/\b(task|create|plan)\b/.test(l)) {
    const cat = exec('get_data_catalog', {});
    return say(`**The data can't answer that.** The workspace has no ${unsup[1]}.\n\nWhat it does contain: campaign activity & spend, identified people (first-touch campaign), registrations with status history, and verified check-ins — ${fmt(cat.tables.registrations)} registrations and ${fmt(cat.tables.checkins)} check-in events.\n\nClosest thing I *can* answer: performance by campaign/channel, show rates, costs, timing and engagement signals. To answer your question you would need to collect: ${unsup[1]} (e.g. a field on the registration form or a post-event survey).\n\n*Other gaps:* ${cat.not_in_data.filter((x) => !x.includes(unsup[1].split(' ')[0])).slice(0, 4).join('; ')}.`);
  }
  // 2. confirm-gated actions: tasks
  const wantsTask = /\b(create|add|make|open|log|raise|set up)\b.{0,40}\b(task|todo|to-do|action item|reminder)\b|\bremind\b|\bassign\b|\btask (for|to)\b/.test(l);
  if (wantsTask) {
    let title = question.replace(/^(please\s+)?(can you\s+)?(create|add|make|open|log|raise|set up)\s+(a\s+|an\s+)?(new\s+)?(task|todo|to-do|action item|reminder)\s*/i, '')
      .replace(/^(for\s+\w+(\s+\w+)?\s+)?(to\s+)/i, '').replace(/\s+(by|due|before)\s+.*$/i, '').trim();
    let rationale = 'Requested via the AI analyst chat.';
    let campaignId = ents.campaigns[0] && ents.campaigns[0] !== '_none' ? ents.campaigns[0] : null;
    if ((/\b(that|this|it|the (top )?recommendation|top action|it)\b/.test(l) || title.length < 6) && mem.lastRecommendation) {
      ({ title } = mem.lastRecommendation);
      rationale = mem.lastRecommendation.rationale;
      campaignId = campaignId || mem.lastRecommendation.campaignId;
    } else if (title.length < 4) {
      return say('What should the task say? For example: "Create a task for Meera to sign 10 pilot colleges by 10 Jan".');
    } else if (campaignId) {
      const d = exec('get_decisions', {}).decisions.find((x) => x.id === campaignId);
      if (d) rationale = `${d.campaign}: ${d.verdict}. ${d.reasons.join(' ')}`;
    }
    title = title.charAt(0).toUpperCase() + title.slice(1);
    const due = parseDue(app, l, ents);
    const priority = /\b(urgent|asap|high|critical)\b/.test(l) ? 'high' : /\blow\b/.test(l) ? 'low' : 'medium';
    const r = exec('propose_task', { title, owner: ents.owner || undefined, due: due || undefined, campaign: campaignId || undefined, priority, rationale });
    if (r.error) return say(`I couldn't prepare that task: ${r.error}`);
    return say(`I've prepared this task — **please confirm the card below** to add it to the tracker (nothing is saved until you do).\n\n- **Task:** ${title}\n- **Owner:** ${app.ownerName(ents.owner || (campaignId ? app.campaignById(campaignId)?.ownerId : null))}${due ? `\n- **Due:** ${due}` : '\n- **Due:** not set (say "by 15 Dec" to add one)'}\n- **Why:** ${rationale}`);
  }
  // 3. confirm-gated actions: campaign status / budget
  const statusVerb = l.match(/\b(pause|stop|halt|kill|resume|reactivate|activate|restart)\b|\bmark\b.*\b(complete|completed)\b/);
  const isQuestion = /\b(should|would|could|why|what if|is it|do we|recommend)\b|\?$/.test(l);
  if (statusVerb && ents.campaigns.length && !isQuestion && ents.campaigns[0] !== '_none') {
    const status = statusVerb[2] ? 'completed' : { pause: 'paused', halt: 'paused', stop: 'stopped', kill: 'stopped', resume: 'active', reactivate: 'active', activate: 'active', restart: 'active' }[statusVerb[1]];
    const d = exec('get_decisions', { as_of: asOf }).decisions.find((x) => x.id === ents.campaigns[0]);
    const r = exec('propose_campaign_update', { campaign: ents.campaigns[0], status, rationale: d ? `${d.verdict}: ${d.reasons.join(' ')}` : 'Requested via chat' });
    if (r.error) return say(r.error);
    return say(`Ready to set **${cname(ents.campaigns[0])}** to **${status}** — confirm the card below to apply it.${d ? `\n\nEvidence: current verdict **${d.verdict}** — ${d.reasons.join(' ')}` : ''}`);
  }
  if (/\b(set|change|update|make)\b.*\bbudget\b|\bbudget (to|of)\b/.test(l) && ents.campaigns.length && ents.amounts.length && !isQuestion) {
    const r = exec('propose_campaign_update', { campaign: ents.campaigns[0], budget_inr: ents.amounts[ents.amounts.length - 1], rationale: 'Budget change requested via chat' });
    if (r.error) return say(r.error);
    return say(`Ready to set the planned budget of **${cname(ents.campaigns[0])}** to **${inr(ents.amounts[ents.amounts.length - 1])}** — confirm the card below.`);
  }
  // 4. what-if simulations
  const pctM = l.match(/(\d+(?:\.\d+)?)\s*%/);
  const absAmt = ents.amounts.find((a) => a >= 100) ?? null;
  const simVerb = /\b(move|shift|reallocat\w*|transfer|what if|what happens|increase|raise|cut|reduce|lower|decrease|add|double|halve)\b/.test(l);
  if (simVerb && ents.campaigns.length && ents.campaigns[0] !== '_none' && (absAmt !== null || pctM || /\b(double|halve)\b/.test(l)) && !/\b(last|past|previous) \d*\s*(days?|weeks?)\b/.test(l)) {
    const m = exec('get_campaign_metrics', { as_of: asOf }).campaigns;
    const spendOf = (id) => m.find((c) => c.id === id)?.spend_inr || 0;
    const sign = /\b(cut|reduce|lower|decrease|halve)\b/.test(l) ? -1 : 1;
    const shifts = [];
    const fromTo = l.match(/from (.+?) (?:to|into|towards) (.+)/);
    if (fromTo && ents.campaigns.length >= 2) {
      const from = resolveCampaign(app, fromTo[1]).id || ents.campaigns[0];
      const to = resolveCampaign(app, fromTo[2]).id || ents.campaigns[1];
      const amt = absAmt !== null ? absAmt : Math.round(spendOf(from) * (Number(pctM?.[1] || 0) / 100));
      shifts.push({ campaign: from, amount_inr: -amt }, { campaign: to, amount_inr: amt });
    } else {
      const id = ents.campaigns[0];
      let amt;
      if (/\bdouble\b/.test(l)) amt = spendOf(id);
      else if (/\bhalve\b/.test(l)) amt = -spendOf(id) / 2;
      else if (pctM && (absAmt === null || absAmt <= 100)) amt = sign * Math.round(spendOf(id) * (Number(pctM[1]) / 100));
      else amt = sign * Math.abs(absAmt);
      shifts.push({ campaign: id, amount_inr: amt });
    }
    const r = exec('simulate_budget_shift', { shifts, as_of: asOf });
    if (r.error) return say(r.error);
    const rows = r.changed.map((c) => `| ${c.campaign} | ${inr(c.spend_inr)} → ${inr(c.new_spend_inr)} | ${fmt(c.outcome_before)} → ${fmt(c.outcome_after)} | ${c.delta >= 0 ? '+' : ''}${fmt(c.delta)} |`).join('\n');
    return say(`**Model estimate:** this changes projected ${r.basis} by **${r.net_change >= 0 ? '+' : ''}${fmt(r.net_change)}** (${fmt(r.total_before)} → ${fmt(r.total_after)}).\n\n| Campaign | Spend | Outcome | Δ |\n|---|---|---|---|\n${rows}\n\n- Budget after change: ${inr(r.budget_after_inr)} vs approved ${inr(r.approved_budget_inr)}${r.over_budget ? ' — **over budget**' : ''}.\n- *Assumption:* ${r.model_assumption}${r.warnings.length ? `\n- ⚠ ${r.warnings.join(' ')}` : ''}\n\nThis is a planning estimate, not observed data — test it with a 2-week budget step before committing. Want me to create a task for it?`,
      { lastRecommendation: { title: `Reallocate budget: ${r.changed.map((c) => `${c.campaign} ${inr(c.spend_inr)}→${inr(c.new_spend_inr)}`).join(', ')}`, rationale: `Model estimate ${r.net_change >= 0 ? '+' : ''}${fmt(r.net_change)} ${r.basis}. ${r.model_assumption}`, campaignId: null } });
  }
  // 5. arithmetic
  const expr = l.replace(/^(calculate|compute|what is|what's|whats)\s+/, '').replace(/\?$/, '');
  if (/^[\d\s+\-*/().,%^₹]+$/.test(expr) && /\d/.test(expr) && /[+\-*/^%]/.test(expr)) {
    const r = exec('calculate', { expression: expr });
    return say(r.error ? `I couldn't evaluate that: ${r.error}` : `**${r.expression} = ${r.result.toLocaleString('en-IN', { maximumFractionDigits: 4 })}**`);
  }
  // 6. tasks
  if (/\btasks?\b|\boverdue\b|action items?|\bto-?dos?\b|who owns|what.*(open|pending)/.test(l)) {
    const r = exec('list_tasks', { status: /\bdone|completed\b/.test(l) ? 'done' : 'open', owner: ents.owner ? app.ownerName(ents.owner) : undefined, campaign: ents.campaigns[0] && ents.campaigns[0] !== '_none' ? ents.campaigns[0] : undefined, overdue_only: /overdue|late|missed/.test(l) });
    if (r.error) return say(r.error);
    if (!r.count) return say(`No matching tasks (today is ${r.today}).`);
    return say(`**${r.count} matching task(s)** (today ${r.today}):\n\n| Task | Owner | Due | Status |\n|---|---|---|---|\n${r.tasks.map((t) => `| ${t.title}${t.source === 'ai' ? ' *(AI)*' : ''} | ${t.owner} | ${t.due || '—'}${t.overdue ? ' ⚠ overdue' : ''} | ${t.status} |`).join('\n')}`);
  }
  // 7. counts
  if (/\bhow many\b|\bnumber of\b|\bcount\b/.test(l)) {
    let entity = 'registrations', filters = {}, label = 'registrations (distinct external people)';
    if (/walk[- ]?ins?/.test(l)) { entity = 'visitors'; filters.registered = false; label = 'verified walk-in visitors'; ents.campaigns = ents.campaigns.filter((x) => x !== '_none'); }
    else if (/attend|visitor|showed|came|footfall/.test(l) && !/didn'?t|did not|no[- ]?show/.test(l)) { entity = 'visitors'; label = 'unique verified external visitors'; }
    else if (/check[- ]?ins?|admission|scan/.test(l)) { entity = 'checkins'; label = 'check-in (admission) events'; }
    else if (/people|leads|identified|persons/.test(l)) { entity = 'people'; filters.person_type = 'external'; label = 'identified external people'; }
    else if (/brochure|question|email|opt(ed)?[- ]?out|page visit/.test(l)) { entity = 'interactions'; label = 'identified interactions'; }
    for (const st of ['cancelled', 'confirmed', 'waitlisted', 'interested']) if (l.includes(st.slice(0, 6))) { filters.status = st; label = `${st} registrations`; entity = 'registrations'; }
    if (/no[- ]?show|didn'?t (attend|show|come)|did not/.test(l)) { entity = 'registrations'; filters.attended = false; if (/confirm/.test(l)) filters.status = 'confirmed'; label = `${filters.status || ''} registrations that did not attend`.trim(); }
    for (const [re, t] of [[/brochure/, 'brochure_download'], [/question/, 'event_question_submitted'], [/opened/, 'nurture_email_opened'], [/clicked/, 'nurture_email_clicked'], [/opt(ed)?[- ]?out/, 'opted_out'], [/email/, 'nurture_email_sent']]) if (entity === 'interactions' && re.test(l)) { filters.event_type = t; label = `${t.replace(/_/g, ' ')} actions`; break; }
    if (entity === 'checkins') { if (/denied/.test(l)) filters.result = 'denied'; if (/manual/.test(l)) filters.source = 'manual'; if (/scanner/.test(l)) filters.source = 'scanner'; if (/pending|unverified/.test(l)) filters.verification = 'unverified'; }
    // Relative periods: "last week", "last 14 days", "yesterday", "on day 1/2".
    const ref = asOf || app.snap.asOf;
    const back = (n) => new Date(Date.parse(ref + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
    let period = '';
    const lastN = l.match(/\b(?:last|past|previous) (\d+) (day|week)s?\b/);
    if (lastN) { const days = Number(lastN[1]) * (lastN[2] === 'week' ? 7 : 1); filters.date_from = back(days - 1); filters.date_to = ref; period = ` in the ${days} days to ${ref}`; }
    else if (/\b(last|past|this) week\b/.test(l)) { filters.date_from = back(6); filters.date_to = ref; period = ` in the 7 days to ${ref}`; }
    else if (/\byesterday\b/.test(l)) { filters.date_from = back(1); filters.date_to = back(1); period = ` on ${back(1)}`; }
    const dayN = l.match(/\bday ?([12])\b/);
    if (dayN && app.ds.meta.eventStart) {
      const d = new Date(Date.parse(app.ds.meta.eventStart.slice(0, 10) + 'T00:00:00Z') + (Number(dayN[1]) - 1) * 86400000).toISOString().slice(0, 10);
      filters.date_from = d; filters.date_to = d; period = ` on Day ${dayN[1]} (${d})`;
    } else if (!period && ents.date && !ents.asOf && /\b(on|during)\b/.test(l)) { filters.date_from = ents.date; filters.date_to = ents.date; period = ` on ${ents.date}`; }
    if (entity === 'visitors' && filters.date_from) { entity = 'checkins'; filters.result = 'admitted'; filters.verification = 'verified'; filters.person_type = 'external'; label = 'verified external visitors'; }
    const group = /\b(by|per|each|breakdown|split)\b.*\bcampaign|by campaign|per campaign|each campaign/.test(l) ? 'campaign' : null;
    if (ents.campaigns[0] && !group) filters.campaign = ents.campaigns[0];
    const r = exec('count_records', { entity, filters, group_by: group || undefined, as_of: asOf });
    if (r.error) return say(r.error);
    const distinctVisitors = entity === 'checkins' && filters.result === 'admitted';
    return say(`**${fmt(distinctVisitors ? r.distinctPeople : r.count)}** ${label}${distinctVisitors ? ' (distinct people)' : ''}${filters.campaign ? ` from **${cname(filters.campaign)}**` : ''}${period || ` as of ${r.asOf}`}.${r.groups ? `\n\n| Campaign | Count |\n|---|---|\n${r.groups.map((g) => `| ${g.key} | ${fmt(g.count)} |`).join('\n')}` : ''}${r.note ? `\n\n*${r.note}*` : ''}`);
  }
  // 8. compare
  if (/\b(compare|vs\.?|versus|difference between|better than|against)\b/.test(l) && ents.campaigns.length >= 2) {
    const r = exec('compare_campaigns', { campaigns: ents.campaigns.slice(0, 4), as_of: asOf });
    if (r.error) return say(r.error);
    const rows = [['Spend', 'spend_inr', inr], ['Registrations', 'registrations', fmt], ['Verified attendees', 'verified_attendees', fmt], ['Show rate', 'show_rate_pct', pc], ['Confirm rate', 'confirm_rate_pct', pc], ['Cancel rate', 'cancel_rate_pct', pc], ['Cost / registration', 'cost_per_registration_inr', inr], ['Cost / attendee', 'cost_per_verified_attendee_inr', inr], ['CTR', 'ctr_pct', pc], ['Verdict', 'verdict', (v) => v || '—']];
    const C = r.campaigns;
    const better = C.slice().filter((c) => c.cost_per_verified_attendee_inr || c.cost_per_registration_inr).sort((a, b) => (a.cost_per_verified_attendee_inr ?? a.cost_per_registration_inr) - (b.cost_per_verified_attendee_inr ?? b.cost_per_registration_inr));
    const lead = better.length >= 2 ? `**${better[0].name}** is the more efficient channel: ${inr(better[0].cost_per_verified_attendee_inr ?? better[0].cost_per_registration_inr)} vs ${inr(better[1].cost_per_verified_attendee_inr ?? better[1].cost_per_registration_inr)} per ${better[0].cost_per_verified_attendee_inr ? 'verified attendee' : 'registration'}${better[0].show_rate_pct !== null ? `, with a ${pc(better[0].show_rate_pct)} vs ${pc(better[1].show_rate_pct)} show rate` : ''}.` : '';
    return say(`${lead}\n\n| Metric | ${C.map((c) => c.name).join(' | ')} |\n|---|${C.map(() => '---').join('|')}|\n${rows.map(([lab, k, f]) => `| ${lab} | ${C.map((c) => f(c[k])).join(' | ')} |`).join('\n')}\n\nPortfolio benchmark: show rate ${pc(r.portfolio_benchmarks.show_rate_pct)}, ${inr(r.portfolio_benchmarks.cost_per_verified_visitor_inr)} per verified visitor (as of ${r.as_of}).`);
  }
  // 9. funnel / bottleneck
  if (/bottleneck|leak|funnel|drop[- ]?off|losing|where .* (lose|lost)|weak(est)? stage|conversion/.test(l)) {
    if (ents.campaigns.length && ents.campaigns[0] !== '_none') {
      const r = exec('get_funnel', { campaign: ents.campaigns[0], as_of: asOf });
      if (r.error) return say(r.error);
      const b = r.bottleneck;
      return say(`**${r.scope}** — ${typeof b === 'object' && b ? `biggest gap is **${b.label}**: ${pc(b.value)} vs ${pc(b.benchmark)} portfolio (${b.gap}% relative).` : 'no stage is below the portfolio benchmark.'}\n\n| Stage | Count | Step conv. |\n|---|---|---|\n${r.stages.map((s) => `| ${s.stage} | ${fmt(s.count)} | ${s.conversion_from_previous_pct === null ? '—' : pc(s.conversion_from_previous_pct)} |`).join('\n')}\n\n*${r.caveat}*`);
    }
    const o = exec('get_overview', { as_of: asOf });
    const d = exec('get_decisions', { as_of: asOf });
    const a = o.actuals;
    const post = o.phase === 'post-event';
    const worst = d.decisions.filter((x) => x.bottleneck).sort((x, y) => (y.cost_vs_portfolio_pct || 0) - (x.cost_vs_portfolio_pct || 0))[0];
    return say(`${post ? `**The biggest leak is between "confirmed" and "attended": ${fmt(a.confirmed_no_shows)} of ${fmt(a.confirmed)} confirmed registrants (${pc(Math.round((a.confirmed_no_shows / a.confirmed) * 1000) / 10)}) never showed up.**` : `**Before the event, the main risk is pace:** ${fmt(a.registrations_distinct_people)} registrations vs a ${fmt(o.targets.registrations)} goal, projected ${fmt(o.projection.registrations)} by event day.`}\n\n**Evidence (as of ${o.as_of}):**\n- Identified via campaigns ${fmt(a.identified_via_campaigns)} → registrations ${fmt(a.registrations_distinct_people)} → confirmed ${fmt(a.confirmed)}${post ? ` → attended ${fmt(a.registered_attendees)} (+${fmt(a.walk_ins)} walk-ins = ${fmt(a.unique_verified_visitors)} unique)` : ''}.\n- Lost before the event: ${fmt(a.cancelled)} cancelled, ${fmt(a.waitlisted)} waitlisted, ${fmt(a.interested)} never confirmed.\n${worst ? `- Worst campaign-level leak: **${worst.campaign}** at "${worst.bottleneck}" (${worst.verdict}).\n` : ''}\n**Recommendation:** ${post ? 'attack no-shows (WhatsApp reminders + 72h re-confirmation + waitlist release, with a 10% holdout to measure lift) and shift budget away from channels whose registrants do not show up (see Decide).' : 'protect conversion of interested → confirmed and push the efficient channels; check Decide for verdicts.'}`,
      { lastRecommendation: { title: post ? 'Launch no-show recovery: WhatsApp reminders + 72h reconfirm + 10% holdout' : 'Accelerate registrations in SCALE campaigns', rationale: post ? `${a.confirmed_no_shows} confirmed no-shows of ${a.confirmed} (as of ${o.as_of}).` : `Projected ${o.projection.registrations} vs goal ${o.targets.registrations}.`, campaignId: null } });
  }
  // 10a. plain show-rate question: the number first
  if (/show[- ]?rate|turn ?out/.test(l) && !/\b(why|predict|driver|signal|engag|brochure|email|improve)\b/.test(l)) {
    const r = exec('get_campaign_metrics', { as_of: asOf, sort_by: 'show_rate' });
    if (r.phase === 'pre-event') return say(`Show rate isn't observable yet: the event hasn't happened as of ${r.as_of}. Leading indicator instead: portfolio confirmation rate **${pc(r.portfolio_benchmarks.confirm_rate_pct)}**.`);
    const rows = r.campaigns.filter((c) => c.id !== '_none' && c.show_rate_pct !== null);
    const one = ents.campaigns[0] && rows.find((c) => c.id === ents.campaigns[0]);
    if (one) return say(`**${one.name}** show rate: **${pc(one.show_rate_pct)}** (${fmt(one.verified_attendees)} of ${fmt(one.registrations)} registrants) vs portfolio ${pc(r.portfolio_benchmarks.show_rate_pct)}, as of ${r.as_of}.`, { campaigns: [one.id] });
    return say(`Portfolio show rate is **${pc(r.portfolio_benchmarks.show_rate_pct)}** (registered people verified at the gate ÷ registrations), as of ${r.as_of}.\n\n| Campaign | Show rate | Attended / Regs |\n|---|---|---|\n${rows.map((c) => `| ${c.name} | ${pc(c.show_rate_pct)} | ${fmt(c.verified_attendees)} / ${fmt(c.registrations)} |`).join('\n')}\n\nAsk "what predicts showing up?" for the engagement signals behind it.`);
  }
  // 10. no-shows / engagement
  if (/no[- ]?show|show[- ]?rate|didn'?t (show|attend|come)|predict|brochure|nurture|email|engag|turn ?out/.test(l)) {
    const r = exec('get_engagement_signals', { campaign: ents.campaigns[0] && ents.campaigns[0] !== '_none' ? ents.campaigns[0] : undefined, as_of: asOf });
    if (r.error) return say(r.error);
    const top = r.behaviours[0];
    const email = r.behaviours.find((b) => b.behaviour === 'nurture_email_opened');
    return say(`Base show rate is **${pc(r.base_show_rate_pct)}** across ${fmt(r.registrations)} registrations (${r.scope}). The strongest signal is **${top.behaviour.replace(/_/g, ' ')}**: ${pc(top.show_with_pct)} show rate with vs ${pc(top.show_without_pct)} without (${top.lift_pts >= 0 ? '+' : ''}${top.lift_pts} pts).${email ? ` Nurture email opens show almost no difference (${email.lift_pts >= 0 ? '+' : ''}${email.lift_pts} pts).` : ''}\n\n| Behaviour | People | Show with | Show without | Lift |\n|---|---|---|---|---|\n${r.behaviours.map((b) => `| ${b.behaviour.replace(/_/g, ' ')} | ${fmt(b.people_with)} | ${pc(b.show_with_pct)} | ${pc(b.show_without_pct)} | ${b.lift_pts >= 0 ? '+' : ''}${b.lift_pts} |`).join('\n')}\n\n**Caveat:** ${r.caveat} Treat these as hypotheses — e.g. test brochure/WhatsApp nudges against a holdout before scaling.`);
  }
  // 11. trend
  if (/trend|over time|weekly|daily|by week|by day|last (7|seven|14|two) (days|weeks)|momentum|pace|accelerat|slow(ing)? down/.test(l)) {
    const mm = pickMetric(l);
    const metric = mm ? ({ spend_inr: 'spend', identified_people: 'identified', verified_attendees: 'visitors' }[mm[1]] || 'registrations') : 'registrations';
    const r = exec('get_trend', { metric, campaign: ents.campaigns[0], granularity: /daily|by day|day/.test(l) ? 'day' : 'week', as_of: asOf });
    if (r.error) return say(r.error);
    const pts = r.points.filter((p) => p.value !== 0 || metric === 'spend');
    const last = pts.slice(-3);
    const dir = last.length >= 2 ? (last[last.length - 1].value > last[last.length - 2].value ? 'rising' : last[last.length - 1].value < last[last.length - 2].value ? 'falling' : 'flat') : 'n/a';
    return say(`**${metric} ${r.campaign !== 'all' ? `for ${cname(ents.campaigns[0])} ` : ''}by ${r.granularity}** (as of ${r.as_of}): total ${metric === 'spend' ? inr(r.total) : fmt(r.total)}; peak ${r.peak ? `${r.peak.period} (${metric === 'spend' ? inr(r.peak.value) : fmt(r.peak.value)})` : '—'}; latest movement **${dir}**.\n\n| Period | Value |\n|---|---|\n${pts.slice(-12).map((p) => `| ${p.period} | ${metric === 'spend' ? inr(p.value) : fmt(p.value)} |`).join('\n')}`);
  }
  // 12. recommendations
  if (/recommend|should we|what should|double down|priorit|focus|invest|next step|optimi[sz]e|scale|what to (stop|cut)|where .* money|improve/.test(l) && !ents.campaigns.length) {
    const d = exec('get_decisions', { as_of: asOf });
    const bets = exec('get_strategy_bets', { as_of: asOf });
    const by = (v) => d.decisions.filter((x) => x.verdict === v);
    const stop = by('STOP'), scale = by('SCALE').sort((a, b) => a.cost_inr - b.cost_inr), fix = by('FIX');
    const sim = stop.length && scale.length ? exec('simulate_budget_shift', { shifts: [...stop.map((s) => ({ campaign: s.id, amount_inr: -Math.round(exec('get_campaign_metrics', { campaign: s.id }).campaign.spend_inr * 0.5) })), { campaign: scale[0].id, amount_inr: Math.round(stop.reduce((a, s) => a + exec('get_campaign_metrics', { campaign: s.id }).campaign.spend_inr * 0.5, 0)) }] }) : null;
    const lines = [
      stop.length ? `**Stop / cut:** ${stop.map((s) => `${s.campaign} (${inr(s.cost_inr)} per ${d.basis.startsWith('actual') ? 'attendee' : 'expected attendee'}, ${s.cost_vs_portfolio_pct}% of portfolio)`).join('; ')}.` : null,
      scale.length ? `**Scale:** ${scale.map((s) => `${s.campaign} (${inr(s.cost_inr)})`).join(', ')}.` : null,
      fix.length ? `**Fix:** ${fix.map((s) => `${s.campaign} — ${s.bottleneck || 'quality gap'}`).join('; ')}.` : null,
      sim ? `**Impact estimate (model):** moving 50% of STOP spend into ${scale[0].campaign} → ${sim.net_change >= 0 ? '+' : ''}${fmt(sim.net_change)} ${sim.basis}.` : null,
      `**Strategy bets:** ${bets.bets.map((b) => `${b.name} → ${b.status} (${b.current_value})`).join('; ')}.`,
    ].filter(Boolean);
    const rec = stop[0] ? { title: `Cut ${stop[0].campaign} spend 50% and move it to ${scale[0]?.campaign || 'SCALE campaigns'}`, rationale: `${stop[0].campaign}: ${stop[0].reasons.join(' ')}${sim ? ` Model: ${sim.net_change >= 0 ? '+' : ''}${fmt(sim.net_change)} ${sim.basis}.` : ''}`, campaignId: stop[0].id } : null;
    return say(`Based on ${d.basis} (as of ${d.as_of}):\n\n${lines.map((x) => `- ${x}`).join('\n')}\n\nThresholds: scale ≤ ${d.thresholds.scaleCostRatio}× portfolio cost, stop ≥ ${d.thresholds.stopCostRatio}×. Say **"create a task for that"** and I'll prepare the top action for confirmation.`, { lastRecommendation: rec });
  }
  // 13. rankings
  const rank = l.match(/\b(best|worst|top|highest|lowest|most|least|cheapest|priciest|most expensive|underperform\w*|outperform\w*|weakest|strongest)\b/);
  if (rank) {
    const mm = pickMetric(l) || METRICS[0];
    const [, key, label, lowerIsBetter, f] = mm;
    const r = exec('get_campaign_metrics', { as_of: asOf });
    const rows = r.campaigns.filter((c) => c.id !== '_none' && c[key] !== null && c[key] !== undefined);
    if (!rows.length) return say(`No campaign has ${label} as of ${r.as_of}${r.phase === 'pre-event' ? ' — attendance is only known after the event; ask about cost per registration or confirmation instead' : ''}.`);
    const badFirst = /worst|underperform|weakest/.test(rank[1]) || (lowerIsBetter ? /highest|most|priciest|expensive/.test(rank[1]) : /lowest|least/.test(rank[1]));
    rows.sort((a, b) => (badFirst ? (lowerIsBetter ? b[key] - a[key] : a[key] - b[key]) : (lowerIsBetter ? a[key] - b[key] : b[key] - a[key])));
    const top = rows[0];
    return say(`**${top.name}** ${badFirst ? 'performs worst' : 'leads'} on ${label}: **${f(top[key])}**${top.verdict ? ` (verdict ${top.verdict})` : ''}.\n\n| # | Campaign | ${label} | Spend | Attendees | Show rate |\n|---|---|---|---|---|---|\n${rows.map((c, i) => `| ${i + 1} | ${c.name} | ${f(c[key])} | ${inr(c.spend_inr)} | ${fmt(c.verified_attendees)} | ${pc(c.show_rate_pct)} |`).join('\n')}\n\n${top.verdict_reasons?.length ? `Why: ${top.verdict_reasons.join(' ')}` : ''}`, { campaigns: [top.id] });
  }
  // 14. plan
  if (/bengaluru|bangalore|\bplan\b|stretch|base case|next (edition|year)|\bbets?\b|target model/.test(l)) {
    const p = exec('get_plan', {});
    return say(`**Bengaluru plan (same ₹${fmt(p.budget_cap_inr)} cap):** base **${fmt(p.base.attendees)}** verified visitors at ${inr(p.base.cost_per_attendee_inr)} each (vs ${fmt(p.facts_2025.visitors)} in 2025), stretch **${fmt(p.stretch.attendees)}** at ${inr(p.stretch.cost_per_attendee_inr)}; stretch peak day ${fmt(p.stretch.peak_day)} vs an assumed ${fmt(p.capacity_assumption_per_day)}/day capacity.\n\n| Rank | Bet | +Base | +Stretch | Score |\n|---|---|---|---|---|\n${p.priorities.map((x, i) => `| ${i + 1} | ${x.bet.replace(/^\d\s/, '')} | +${fmt(x.incremental_base)} | +${fmt(x.incremental_stretch)} | ${x.score} |`).join('\n')}\n\nRates are 2025 facts (F) or labelled assumptions (A) — see the Bengaluru plan view.`);
  }
  // 15. single-campaign profile / why
  if (ents.campaigns.length && ents.campaigns[0] !== '_none') {
    const r = exec('get_campaign_metrics', { campaign: ents.campaigns[0], as_of: asOf });
    if (r.error) return say(r.error);
    const c = r.campaign, b = r.portfolio_benchmarks;
    const f = exec('get_funnel', { campaign: ents.campaigns[0], as_of: asOf });
    const bn = typeof f.bottleneck === 'object' && f.bottleneck ? f.bottleneck : null;
    const post = r.phase !== 'pre-event';
    const rec = c.verdict === 'STOP' ? `cut or pause it and move budget to SCALE campaigns` : c.verdict === 'SCALE' ? `add budget in ~20% steps while cost stays under the scale threshold` : c.verdict === 'FIX' ? `fix ${bn ? bn.label.toLowerCase() : 'its weakest stage'} before adding money` : 'hold and monitor weekly';
    return say(`**${c.name}** (${c.owner || 'no owner'}, ${c.status}) — verdict **${c.verdict || 'n/a'}** as of ${r.as_of}.\n\n- Spend ${inr(c.spend_inr)} (${pc(c.spend_share_pct)} of total) → ${fmt(c.identified_people)} identified → ${fmt(c.registrations)} registrations → ${fmt(c.confirmed)} confirmed${post ? ` → **${fmt(c.verified_attendees)} verified attendees**` : ''}.\n- ${post ? `Show rate **${pc(c.show_rate_pct)}** vs portfolio ${pc(b.show_rate_pct)}; cost per verified attendee **${inr(c.cost_per_verified_attendee_inr)}** vs ${inr(b.cost_per_verified_visitor_inr)}.` : `Confirm rate ${pc(c.confirm_rate_pct)} vs ${pc(b.confirm_rate_pct)}; cost per registration ${inr(c.cost_per_registration_inr)} vs ${inr(b.cost_per_registration_inr)}.`}\n- Cancellations ${fmt(c.cancelled)} (${pc(c.cancel_rate_pct)}), waitlisted ${fmt(c.waitlisted)}; last 7 days ${fmt(c.regs_last_7d)} registrations (prev. 7: ${fmt(c.regs_prev_7d)}).\n${bn ? `- Weakest stage vs portfolio: **${bn.label}** (${pc(bn.value)} vs ${pc(bn.benchmark)}).\n` : ''}- Rule reasons: ${c.verdict_reasons.join(' ')}\n\n**Recommendation:** ${rec}. Say "create a task for that" to queue it.`,
      { campaigns: [c.id], lastRecommendation: { title: c.verdict === 'STOP' ? `Cut or pause ${c.name}; move budget to SCALE campaigns` : c.verdict === 'SCALE' ? `Scale ${c.name} in ~20% budget steps while cost stays under threshold` : c.verdict === 'FIX' ? `Fix ${c.name}: improve ${bn ? bn.label.toLowerCase() : 'weakest stage'}` : `Review ${c.name} weekly`, rationale: c.verdict_reasons.join(' '), campaignId: c.id } });
  }
  // 16. overall status / targets / budget
  if (/target|goal|on track|forecast|project|how are we|how('s| is) it going|status|overall|summary|kpi|performance|budget|spend|spent|remaining|burn|cost/.test(l) || ents.asOf) {
    const o = exec('get_overview', { as_of: asOf });
    const a = o.actuals, t = o.targets, p = o.pct_of_target || {};
    const post = o.phase === 'post-event';
    return say(`As of **${o.as_of}** (${o.phase}, ${o.target_version}): ${post ? `**${fmt(a.unique_verified_visitors)} verified unique visitors** — ${pc(p.visitors)} of the ${fmt(t.unique_verified_visitors)} goal.` : `**projected ${fmt(o.projection.visitors)} visitors** (${pc(p.projectedVisitors)} of the ${fmt(t.unique_verified_visitors)} goal) based on run-rate.`}\n\n| Metric | Actual | Target | % |\n|---|---|---|---|\n| Identified external people | ${fmt(a.identified_external_people)} | ${fmt(t.identified_people)} | ${pc(p.identified)} |\n| Registrations | ${fmt(a.registrations_distinct_people)} | ${fmt(t.registrations)} | ${pc(p.registrations)} |\n| Verified visitors | ${fmt(a.unique_verified_visitors)} | ${fmt(t.unique_verified_visitors)} | ${pc(p.visitors)} |\n| Spend | ${inr(a.spend_inr)} | ${inr(t.budget_inr)} | ${pc(p.budgetUsed)} |\n\n- Blended cost: ${inr(o.blended.cost_per_verified_visitor_inr)} per verified visitor, ${inr(o.blended.cost_per_registration_inr)} per registration.\n- ${post ? `Confirmed no-shows: ${fmt(a.confirmed_no_shows)}; walk-ins ${fmt(a.walk_ins)}.` : `Projection: ${o.projection.note}`}\n${o.alerts.length ? `\n**Alerts:** ${o.alerts.join(' · ')}` : ''}`);
  }
  return say(`I couldn't map that question to the data I have, so I won't guess. I can answer questions about targets and pacing, campaigns (spend, registrations, attendance, costs, verdicts), the funnel and its leaks, trends, engagement signals, budget what-ifs, record counts, tasks, and the Bengaluru plan.\n\nTry rephrasing with a campaign or metric, e.g. "show rate of paid social" or "how many walk-ins?". *(Offline mode — connect Claude for open-ended questions.)*`);
}
