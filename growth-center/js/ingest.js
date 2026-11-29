// ingest.js — converts the RISA attendee workbook (or its CSV copies) into the
// canonical raw dataset used by the engine. Shared by the Node seed builder and
// the in-app "Import dataset" feature so both paths produce identical data.
//
// Time convention: every timestamp is kept as an IST wall-clock ISO string
// "YYYY-MM-DDTHH:MM:SS" (the source states all timestamps are +05:30), so
// snapshot filtering is a plain string comparison with no timezone drift.

const SHEET_ALIASES = {
  event: ['event', 'event.csv'],
  targets: ['targets', 'targets.csv'],
  campaigns: ['campaigns', 'campaigns.csv'],
  daily: ['daily marketing', 'campaign_daily', 'campaign_daily.csv', 'daily'],
  people: ['people', 'people.csv'],
  interactions: ['interest and engagement', 'lead_interactions', 'lead_interactions.csv', 'interactions'],
  registrations: ['registrations', 'registrations.csv'],
  history: ['registration history', 'registration_history', 'registration_history.csv'],
  checkins: ['check-ins', 'checkins', 'checkins.csv', 'check_ins'],
};

export const COLUMNS = {
  campaigns: ['id', 'name', 'channel', 'audience', 'objective', 'ownerId', 'ownerName', 'createdAt', 'plannedStart', 'plannedEnd'],
  targets: ['effectiveAt', 'identifiedGoal', 'registrationGoal', 'visitorsGoal', 'budget', 'version'],
  daily: ['id', 'campaignId', 'date', 'impressions', 'clicks', 'reach', 'sessions', 'regStarts', 'spend', 'platform'],
  people: ['id', 'name', 'type', 'firstSeenAt', 'firstTouch', 'firstCampaignId'],
  interactions: ['id', 'personId', 'campaignId', 'occurredAt', 'type'],
  registrations: ['id', 'personId', 'campaignId', 'registeredAt'],
  history: ['id', 'registrationId', 'effectiveAt', 'status'],
  checkins: ['id', 'personId', 'registrationId', 'campaignId', 'occurredAt', 'result', 'verification', 'source'],
};

const norm = (s) => String(s ?? '').trim().toLowerCase();

/** Convert an Excel serial, Date, or ISO-ish string into IST wall-clock ISO. */
export function toIstIso(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    // Excel serial days since 1899-12-30, stored without timezone (= IST wall time)
    const ms = Math.round((v - 25569) * 86400000);
    return new Date(ms).toISOString().slice(0, 19);
  }
  if (v instanceof Date) {
    return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  }
  const s = String(v).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2}))?)?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return s;
  const date = m[1];
  const time = m[2] ? `${m[2]}:${m[3] || '00'}` : '00:00:00';
  const tz = m[4];
  if (!tz || tz === '+05:30' || tz === '+0530') return `${date}T${time}`;
  // Different offset: convert to IST wall time.
  const offset = tz === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz;
  const d = new Date(`${date}T${time}${offset}`);
  return new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 19);
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(String(v).replace(/[,₹\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const str = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

/** Find a sheet's rows (array of objects keyed by lower-case header). */
function pick(tables, key) {
  const aliases = SHEET_ALIASES[key];
  for (const [name, rows] of Object.entries(tables)) {
    if (aliases.includes(norm(name))) return rows;
  }
  return null;
}

/**
 * tables: { sheetName: [ {header: value} ] } — headers are matched case-insensitively.
 * Returns { meta, owners, campaigns, targets, daily, people, interactions,
 *           registrations, history, checkins, warnings }.
 */
export function ingestTables(tables, sourceLabel = 'Attendee Dataset.xlsx') {
  const warnings = [];
  const lower = {};
  for (const [name, rows] of Object.entries(tables)) {
    lower[name] = (rows || []).map((r) => {
      const o = {};
      for (const [k, v] of Object.entries(r)) o[norm(k)] = v;
      return o;
    });
  }
  const need = (key) => {
    const rows = pick(lower, key);
    if (!rows) warnings.push(`Missing sheet/table: ${key}`);
    return rows || [];
  };

  const ev = need('event')[0] || {};
  const owners = {};
  const addOwner = (id, name) => { if (id && name && !owners[id]) owners[id] = name; };

  const campaigns = need('campaigns').map((r) => {
    addOwner(str(r.owner_id), str(r.owner_name));
    return {
      id: str(r.campaign_id), name: str(r.campaign_name), channel: str(r.channel),
      audience: str(r.target_audience), objective: str(r.objective),
      ownerId: str(r.owner_id), ownerName: str(r.owner_name),
      createdAt: toIstIso(r.created_at), plannedStart: toIstIso(r.planned_start_at), plannedEnd: toIstIso(r.planned_end_at),
    };
  }).filter((c) => c.id);

  const targets = need('targets').map((r) => ({
    effectiveAt: toIstIso(r.effective_at),
    identifiedGoal: num(r.identified_external_people_goal),
    registrationGoal: num(r.registration_goal),
    visitorsGoal: num(r.unique_external_visitors_goal),
    budget: num(r.marketing_budget_inr),
    version: str(r.target_version) || 'Target plan',
  })).filter((t) => t.effectiveAt).sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));

  const daily = need('daily').map((r) => {
    addOwner(str(r.owner_id), str(r.owner_name));
    return {
      id: str(r.activity_id), campaignId: str(r.campaign_id), date: (toIstIso(r.activity_date) || '').slice(0, 10),
      impressions: num(r.impressions), clicks: num(r.clicks), reach: num(r.reported_reach),
      sessions: num(r.landing_page_sessions), regStarts: num(r.registration_starts),
      spend: num(r.marketing_spend_inr), platform: str(r.platform),
    };
  }).filter((d) => d.id && d.date);

  const people = need('people').map((r) => {
    addOwner(str(r.owner_id), str(r.owner_name));
    return {
      id: str(r.person_id), name: str(r.person_name), type: str(r.person_type) || 'external',
      firstSeenAt: toIstIso(r.first_seen_at), firstTouch: str(r.first_touch_source), firstCampaignId: str(r.first_campaign_id),
    };
  }).filter((p) => p.id);

  const interactions = need('interactions').map((r) => ({
    id: str(r.interaction_id), personId: str(r.person_id), campaignId: str(r.campaign_id),
    occurredAt: toIstIso(r.occurred_at), type: str(r.event_type),
  })).filter((i) => i.id);

  const registrations = need('registrations').map((r) => ({
    id: str(r.registration_id), personId: str(r.person_id), campaignId: str(r.campaign_id), registeredAt: toIstIso(r.registered_at),
  })).filter((r) => r.id);

  const history = need('history').map((r) => ({
    id: str(r.history_id), registrationId: str(r.registration_id), effectiveAt: toIstIso(r.effective_at), status: str(r.status),
  })).filter((h) => h.id);

  const checkins = need('checkins').map((r) => ({
    id: str(r.event_id), personId: str(r.person_id), registrationId: str(r.registration_id), campaignId: str(r.campaign_id),
    occurredAt: toIstIso(r.occurred_at), result: str(r.result), verification: str(r.verification), source: str(r.source),
  })).filter((c) => c.id);

  // Fall back to the data date range if the Event sheet is missing.
  const allDates = [...daily.map((d) => d.date), ...people.map((x) => x.firstSeenAt), ...checkins.map((x) => x.occurredAt), ...registrations.map((x) => x.registeredAt)]
    .filter(Boolean).map((x) => x.slice(0, 10)).sort();
  const checkinDates = checkins.map((x) => x.occurredAt).filter(Boolean).sort();
  if (!ev.history_start && allDates.length) warnings.push('Event sheet missing: history window and event dates derived from the data.');
  return {
    meta: {
      source: sourceLabel,
      eventName: str(ev.event_name) || 'CampusFest',
      historyStart: (toIstIso(ev.history_start) || '').slice(0, 10) || allDates[0] || null,
      historyEnd: (toIstIso(ev.history_end) || '').slice(0, 10) || allDates[allDates.length - 1] || null,
      eventStart: toIstIso(ev.event_starts_at) || checkinDates[0] || null,
      eventEnd: toIstIso(ev.event_ends_at) || checkinDates[checkinDates.length - 1] || null,
      currency: str(ev.currency) || 'INR',
    },
    owners, campaigns, targets, daily, people, interactions, registrations, history, checkins, warnings,
  };
}

/** Read a SheetJS workbook into ingestTables input. XLSX is the SheetJS module. */
export function ingestWorkbook(XLSX, workbook, sourceLabel) {
  const tables = {};
  for (const name of workbook.SheetNames) {
    tables[name] = XLSX.utils.sheet_to_json(workbook.Sheets[name], { raw: true, defval: null });
  }
  return ingestTables(tables, sourceLabel);
}

/** Pack to compact columnar JSON for shipping; unpack restores objects. */
export function pack(raw) {
  const out = { meta: raw.meta, owners: raw.owners, warnings: raw.warnings || [] };
  for (const [key, cols] of Object.entries(COLUMNS)) {
    out[key] = { cols, rows: (raw[key] || []).map((o) => cols.map((c) => o[c] ?? null)) };
  }
  return out;
}

export function unpack(packed) {
  const raw = { meta: packed.meta, owners: packed.owners || {}, warnings: packed.warnings || [] };
  for (const key of Object.keys(COLUMNS)) {
    const t = packed[key];
    if (!t) { raw[key] = []; continue; }
    if (Array.isArray(t)) { raw[key] = t; continue; }
    raw[key] = t.rows.map((row) => Object.fromEntries(t.cols.map((c, i) => [c, row[i]])));
  }
  return raw;
}
