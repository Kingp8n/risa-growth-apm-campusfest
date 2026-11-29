// agent.js — the AI Growth Analyst's reasoning loop.
// Providers (auto-detected, user can switch in the panel):
//   claude-server : Claude via our server (official @anthropic-ai/sdk; key stays server-side)
//   claude-artifact: Claude via the claude.ai artifact runtime (`sample` capability)
//   gemini-server : Gemini via our server (free Google AI Studio key)
//   offline       : deterministic analyst (no LLM) — always available
// In every mode the model only sees numbers returned by tools (tools.js),
// which call the same tested engine as the dashboard.
import { TOOL_DEFS, runTool } from './tools.js';
import { answerOffline } from './offline.js';

export const SYSTEM_PROMPT = `You are the AI Growth Analyst embedded in the CampusFest Growth Center — the command center a festival growth team uses to maximise VERIFIED ATTENDANCE (Challenge A: attendee growth).

Ground rules
1. Use the tools for every number. Never state a metric, count, cost or rate that did not come from a tool result in this conversation, and never do arithmetic in your head — use the calculate tool for derived numbers (differences, ratios, percentages, what-ifs).
2. The data is the team's live application data (it may have been edited). Answer from it, not from general marketing knowledge. Say which as-of date the numbers refer to.
3. Separate clearly: **Evidence** (tool data), **Assumption** (model priors, simulations — label them), **Recommendation** (your judgement). Correlation is not causation: engagement lifts and attribution are observational.
4. If the question needs data the app does not have (call get_data_catalog when unsure — e.g. demographics, college names, ticket price, revenue, capacity, surveys, holdout groups), say plainly that the data cannot answer it, explain what you can say instead, and name the data that would be needed. Never invent.
5. Definitions matter: impressions/clicks/sessions/registration starts are anonymous EVENTS, not people; registrations and visitors are distinct people; "verified visitor" = admitted + verified external person; status = latest version at the date. Before the event, attendance is unknown — use leading indicators and label projections as projections.
6. Recommendations should be specific and tied to the decision rules (SCALE / FIX / STOP / HOLD and the strategy-bet thresholds), with the numbers that justify them, the expected impact (use simulate_budget_shift when money moves) and the risk.
7. Execution: when the user wants an action (or you recommend one and they agree), call propose_task or propose_campaign_update. These only create a confirmation card — tell the user to confirm it; never claim something was created or changed until a later message says it was confirmed.
8. Handle follow-ups using the conversation so far ("it", "that campaign", "why?").
9. Style: lead with the direct answer in 1–2 sentences, then compact evidence (bullets or a small markdown table), then the recommended next step. Use ₹ with Indian digit grouping (e.g. ₹2,74,000). Be concise; no filler.`;

const MAX_STEPS = 10;

export async function detectProviders(app) {
  const list = [];
  const llm = app.store.serverLlm;
  if (llm?.anthropic) list.push({ id: 'claude-server', label: `Claude (${llm.anthropicModel})` });
  try {
    if (typeof window.claude?.use === 'function') {
      const sample = await Promise.race([window.claude.use('sample'), new Promise((r) => setTimeout(() => r(null), 4000))]);
      if (sample) list.push({ id: 'claude-artifact', label: 'Claude (claude.ai)', sample });
    }
  } catch { /* not in an artifact */ }
  if (llm?.gemini) list.push({ id: 'gemini-server', label: `Gemini (${llm.geminiModel})` });
  list.push({ id: 'offline', label: 'Offline analyst (no LLM)' });
  return list;
}

function contextLine(app, view) {
  const s = app.snap;
  return `[App context — dashboard as-of date: ${s.asOf} (${s.phase}); event ${s.eventStartDate}–${s.eventEndDate}; today: ${app.ds.today}; user is on the "${view}" view; dataset: ${app.rawSource}; logged edits: ${app.store.overlay.log.length}]`;
}

/**
 * Ask a question. `session` keeps provider-specific history for follow-ups.
 * Returns { text, trace:[{name,input,result}], provider }.
 */
export async function ask(app, session, question, { provider, view, propose, onStep }) {
  const trace = [];
  const exec = (name, input) => {
    const result = runTool(app, name, input, { propose });
    trace.push({ name, input, result });
    onStep?.(name);
    return result;
  };
  if (provider.id === 'offline') {
    const out = answerOffline(app, question, session.offline ||= {}, exec);
    return { text: out, trace, provider: provider.id };
  }
  const userText = `${contextLine(app, view)}\n\n${question}`;
  if (provider.id === 'claude-server') return { text: await claudeServer(session, userText, exec), trace, provider: provider.id };
  if (provider.id === 'claude-artifact') return { text: await claudeArtifact(provider.sample, session, userText, exec), trace, provider: provider.id };
  if (provider.id === 'gemini-server') return { text: await geminiServer(session, userText, exec), trace, provider: provider.id };
  throw new Error('Unknown provider');
}

// ---------- Claude via server (SDK on server, manual tool loop here) ----------
async function claudeServer(session, userText, exec) {
  const messages = (session.claude ||= []);
  const base = messages.length; // roll back to here on any failure so history stays valid
  messages.push({ role: 'user', content: userText });
  try {
  for (let step = 0; step < MAX_STEPS; step++) {
    // The server supplies the system prompt, tools and model; we send only the conversation.
    const r = await fetch('api/llm/anthropic', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages }) });
    const msg = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(msg?.error?.message || msg?.error || `Claude request failed (${r.status})`);
    messages.push({ role: 'assistant', content: msg.content }); // pass back unchanged (incl. thinking blocks)
    if (msg.stop_reason === 'refusal') return 'I can’t help with that request. Ask me about campaign performance, the funnel, targets, budget or tasks.';
    if (msg.stop_reason !== 'tool_use') return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || '(no answer)';
    const results = msg.content.filter((b) => b.type === 'tool_use').map((b) => {
      const out = exec(b.name, b.input);
      return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out), ...(out?.error ? { is_error: true } : {}) };
    });
    messages.push({ role: 'user', content: results }); // all results in ONE message
  }
  } catch (e) { messages.length = base; throw e; }
  messages.length = base; // incomplete tool loop: drop it so the next turn starts clean
  return 'I stopped after too many analysis steps. Please narrow the question.';
}

// ---------- Claude inside the claude.ai artifact runtime ----------
async function claudeArtifact(sample, session, userText, exec) {
  const hist = (session.artifact ||= []);
  hist.push({ role: 'user', content: userText });
  const tools = TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema, execute: async (input) => exec(t.name, input) }));
  const res = await sample([{ role: 'user', content: SYSTEM_PROMPT }, { role: 'assistant', content: 'Understood. I will use the tools for every number.' }, ...hist], { tools, cache: false, modelTier: 'default' });
  const text = (res?.text || '').trim() || '(no answer)';
  hist.push({ role: 'assistant', content: text });
  return text;
}

// ---------- Gemini via server (server adds system prompt + tools) ----------
async function geminiServer(session, userText, exec) {
  const contents = (session.gemini ||= []);
  const base = contents.length;
  contents.push({ role: 'user', parts: [{ text: userText }] });
  try {
  for (let step = 0; step < MAX_STEPS; step++) {
    const r = await fetch('api/llm/gemini', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contents }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body?.error?.message || body?.error || `Gemini request failed (${r.status})`);
    const content = body.candidates?.[0]?.content;
    if (!content) { contents.length = base; return 'The model returned no answer.'; }
    contents.push(content);
    const calls = (content.parts || []).filter((p) => p.functionCall);
    if (!calls.length) return (content.parts || []).map((p) => p.text || '').join('').trim() || '(no answer)';
    contents.push({ role: 'user', parts: calls.map((p) => ({ functionResponse: { name: p.functionCall.name, response: { result: exec(p.functionCall.name, p.functionCall.args || {}) } } })) });
  }
  } catch (e) { contents.length = base; throw e; }
  contents.length = base;
  return 'I stopped after too many analysis steps. Please narrow the question.';
}

/** Tell the model about a confirmation outcome so follow-ups stay coherent. */
export function noteConfirmation(session, text) {
  const note = `[System note: ${text}]`;
  if (session.claude?.length) session.claude.push({ role: 'user', content: note }, { role: 'assistant', content: [{ type: 'text', text: 'Noted.' }] });
  if (session.artifact?.length) session.artifact.push({ role: 'user', content: note }, { role: 'assistant', content: 'Noted.' });
  if (session.gemini?.length) session.gemini.push({ role: 'user', parts: [{ text: note }] }, { role: 'model', parts: [{ text: 'Noted.' }] });
  if (session.offline) session.offline.lastConfirmation = text;
}
