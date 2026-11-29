// panel.js — AI Growth Analyst chat UI: provider switcher, suggestions,
// transparent tool trace ("data used"), and confirm-before-execute cards.
import { esc, md, uid } from '../format.js';
import { ask, detectProviders, noteConfirmation } from './agent.js';

const SUGGESTIONS = [
  'How are we doing against target?',
  'Where is the funnel leaking, and what should we do?',
  'Which campaign has the worst cost per attendee, and why?',
  'Compare Paid Social vs Student Referrals',
  'What if we move ₹30k from Paid Social to College Partnerships?',
  'How many confirmed registrants did not attend?',
  'What should we scale or stop?',
  'What is the gender split of attendees?',
];

export function mountAnalyst(app, el) {
  const state = { providers: [{ id: 'offline', label: 'Offline analyst (no LLM)' }], provider: null, session: {}, busy: false, proposals: new Map(), messages: [] };

  el.innerHTML = `
    <div class="an-head">
      <div style="flex:1"><b>AI Growth Analyst</b><div class="prov" id="an-ctx"></div></div>
      <select class="input" id="an-provider" style="width:auto;font-size:12px" aria-label="Model provider"></select>
      <button class="btn sm ghost" id="an-new" title="New conversation">New</button>
      <button class="btn sm ghost" id="an-close" aria-label="Close analyst">✕</button>
    </div>
    <div class="an-body" id="an-body" aria-live="polite"></div>
    <form class="an-input" id="an-form"><textarea id="an-q" rows="2" placeholder="Ask about performance, diagnose a campaign, or ask me to create a task…" aria-label="Question"></textarea><button class="btn primary" id="an-send">Ask</button></form>`;
  const body = el.querySelector('#an-body');
  const q = el.querySelector('#an-q');
  const sel = el.querySelector('#an-provider');

  function welcome() {
    body.innerHTML = '';
    addBot(`I answer from the **live app data** (including your edits) using the same calculations as the dashboard, and I'll tell you when the data can't answer something. Actions I suggest only happen after you confirm them.`, null, true);
    const s = document.createElement('div');
    s.className = 'suggest';
    s.innerHTML = SUGGESTIONS.map((x) => `<button type="button">${esc(x)}</button>`).join('');
    s.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) send(b.textContent); });
    body.appendChild(s);
  }

  function addUser(text) {
    const d = document.createElement('div');
    d.className = 'msg user';
    d.textContent = text;
    body.appendChild(d);
    scroll();
  }
  function addBot(text, result, isWelcome = false) {
    const d = document.createElement('div');
    d.className = 'msg bot';
    d.innerHTML = md(text);
    if (result?.trace?.length) {
      const det = document.createElement('details');
      det.className = 'trace';
      det.innerHTML = `<summary>Data used: ${result.trace.length} tool call(s) · ${esc(providerLabel(result.provider))} · as of ${esc(app.snap.asOf)}</summary>${result.trace.map((t) => `<pre><b>${esc(t.name)}</b>(${esc(JSON.stringify(t.input))})\n→ ${esc(JSON.stringify(t.result).slice(0, 1400))}${JSON.stringify(t.result).length > 1400 ? '…' : ''}</pre>`).join('')}`;
      d.appendChild(det);
    } else if (result && !isWelcome) {
      const n = document.createElement('div'); n.className = 'trace'; n.textContent = `No data tools used · ${providerLabel(result.provider)}`; d.appendChild(n);
    }
    body.appendChild(d);
    scroll();
    return d;
  }
  const providerLabel = (id) => state.providers.find((p) => p.id === id)?.label || id;
  const scroll = () => { body.scrollTop = body.scrollHeight; };

  function renderProposal(id) {
    const p = state.proposals.get(id);
    const card = document.createElement('div');
    card.className = 'proposal';
    card.dataset.proposal = id;
    if (p.kind === 'task') {
      const t = p.task;
      card.innerHTML = `<div class="ph">Proposed task · needs your confirmation</div><b>${esc(t.title)}</b>
        <dl><dt>Owner</dt><dd>${esc(app.ownerName(t.ownerId))}</dd><dt>Due</dt><dd>${esc(t.due || 'not set')}</dd><dt>Priority</dt><dd>${esc(t.priority)}</dd><dt>Campaign</dt><dd>${esc(t.campaignId ? app.campaignById(t.campaignId)?.name : '—')}</dd><dt>Evidence</dt><dd>${esc(t.rationale || '')}</dd></dl>
        <div class="pa"><button class="btn sm primary" data-p="confirm">Confirm & create</button><button class="btn sm" data-p="edit">Edit first</button><button class="btn sm ghost" data-p="dismiss">Dismiss</button></div>`;
    } else {
      const c = app.campaignById(p.campaignId);
      card.innerHTML = `<div class="ph">Proposed campaign change · needs your confirmation</div><b>${esc(c?.name)}</b>
        <dl>${Object.entries(p.patch).filter(([k]) => k !== 'ownerName').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(c?.[k] ?? '—')} → <b>${esc(k === 'ownerId' ? app.ownerName(v) : v)}</b></dd>`).join('')}<dt>Evidence</dt><dd>${esc(p.rationale || '')}</dd></dl>
        <div class="pa"><button class="btn sm primary" data-p="confirm">Confirm & apply</button><button class="btn sm ghost" data-p="dismiss">Dismiss</button></div>`;
    }
    card.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-p]');
      if (!b || p.done) return;
      if (b.dataset.p === 'dismiss') { finish(card, p, 'Dismissed — nothing was changed.'); noteConfirmation(state.session, `user DISMISSED proposal ${id}; nothing changed`); return; }
      if (b.dataset.p === 'edit') { editProposal(p, card, id); return; }
      if (p.kind === 'task') {
        const t = await app.store.addTask({ ...p.task, source: 'ai' }, 'ai');
        finish(card, p, `✓ Task created and assigned to ${app.ownerName(t.ownerId)}. It's on the Tasks board.`);
        noteConfirmation(state.session, `user CONFIRMED proposal ${id}; task "${t.title}" created with id ${t.id}`);
      } else {
        await app.store.updateCampaign(p.campaignId, p.patch, 'ai');
        finish(card, p, '✓ Campaign updated — verdicts and analytics recalculated.');
        noteConfirmation(state.session, `user CONFIRMED proposal ${id}; campaign ${p.campaignId} updated ${JSON.stringify(p.patch)}`);
      }
    });
    body.appendChild(card);
    scroll();
  }
  function finish(card, p, text) {
    p.done = true;
    card.classList.add('done');
    card.querySelector('.pa').innerHTML = `<span class="small">${esc(text)}</span>${text.startsWith('✓') ? ' <button class="btn sm" data-goto>Open</button>' : ''}`;
    card.querySelector('[data-goto]')?.addEventListener('click', () => app.go(p.kind === 'task' ? 'execute' : 'campaigns'));
  }
  function editProposal(p, card, id) {
    const t = p.task;
    app.modal({
      title: 'Edit proposed task',
      submitLabel: 'Create task',
      body: `<div class="form-grid"><label class="field wide"><span>Task</span><input class="input" name="title" value="${esc(t.title)}" required></label>
        <label class="field"><span>Owner</span><select class="input" name="ownerId">${app.ownerOptions(t.ownerId)}</select></label>
        <label class="field"><span>Due</span><input class="input" type="date" name="due" value="${esc(t.due || '')}"></label>
        <label class="field"><span>Priority</span><select class="input" name="priority">${['high', 'medium', 'low'].map((x) => `<option ${x === t.priority ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label class="field"><span>Campaign</span><select class="input" name="campaignId">${app.campaignOptions(t.campaignId)}</select></label>
        <label class="field wide"><span>Rationale</span><textarea class="input" name="rationale">${esc(t.rationale || '')}</textarea></label></div>`,
      onSubmit: async (f) => {
        const task = await app.store.addTask({ ...f, campaignId: f.campaignId || null, ownerId: f.ownerId || null, due: f.due || null, source: 'ai' }, 'ai');
        finish(card, p, `✓ Task created (edited) for ${app.ownerName(task.ownerId)}.`);
        noteConfirmation(state.session, `user CONFIRMED an edited version of proposal ${id}; task "${task.title}" created`);
      },
    });
  }

  async function send(text) {
    text = (text || '').trim();
    if (!text || state.busy) return;
    state.busy = true;
    el.querySelector('#an-send').disabled = true;
    addUser(text);
    const pending = document.createElement('div');
    pending.className = 'msg bot';
    pending.innerHTML = '<span class="typing"><i></i><i></i><i></i></span> <span class="small muted" id="an-step">Analysing…</span>';
    body.appendChild(pending);
    scroll();
    const newProposals = [];
    try {
      const result = await ask(app, state.session, text, {
        provider: state.provider, view: app.view,
        propose: (p) => { const id = uid('P'); state.proposals.set(id, p); newProposals.push(id); return id; },
        onStep: (name) => { const s = pending.querySelector('#an-step'); if (s) s.textContent = `Querying ${name.replace(/_/g, ' ')}…`; },
      });
      pending.remove();
      addBot(result.text, result);
      newProposals.forEach(renderProposal);
    } catch (e) {
      pending.remove();
      addBot(`**${esc(providerLabel(state.provider.id))} failed:** ${e.message}\n\nSwitching to the offline analyst for this question.`, null);
      const fallback = state.providers.find((p) => p.id === 'offline');
      try {
        const result = await ask(app, state.session, text, { provider: fallback, view: app.view, propose: (p) => { const id = uid('P'); state.proposals.set(id, p); newProposals.push(id); return id; } });
        addBot(result.text, result);
        newProposals.forEach(renderProposal);
      } catch (e2) { addBot(`Offline analyst error: ${e2.message}`); }
    } finally {
      state.busy = false;
      el.querySelector('#an-send').disabled = false;
      q.focus();
    }
  }

  el.querySelector('#an-form').addEventListener('submit', (e) => { e.preventDefault(); const v = q.value; q.value = ''; send(v); });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.querySelector('#an-form').requestSubmit(); } });
  el.querySelector('#an-close').addEventListener('click', () => app.toggleAnalyst(false));
  el.querySelector('#an-new').addEventListener('click', () => { state.session = {}; state.proposals.clear(); welcome(); });
  sel.addEventListener('change', () => { state.provider = state.providers.find((p) => p.id === sel.value); state.session = {}; addBot(`Switched to **${providerLabel(state.provider.id)}** — new conversation context.`); });

  function renderProviders() {
    sel.innerHTML = state.providers.map((p) => `<option value="${esc(p.id)}" ${p.id === state.provider?.id ? 'selected' : ''}>${esc(p.label)}</option>`).join('');
  }
  state.provider = state.providers[0];
  renderProviders();
  welcome();
  detectProviders(app).then((list) => {
    state.providers = list;
    state.provider = list[0];
    renderProviders();
  });

  return {
    ask(text) { send(text); },
    focus() { setTimeout(() => q.focus(), 50); },
    refreshContext() {
      const c = el.querySelector('#an-ctx');
      if (c) c.textContent = `Grounded in live data · as of ${app.snap.asOf} · ${app.snap.phase}`;
    },
  };
}
