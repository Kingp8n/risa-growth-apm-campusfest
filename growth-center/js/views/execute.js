// Tasks & actions — Kanban with owners, deadlines, campaign links, AI-created
// badges, drag & drop, and a full audit log of every change.
import { esc, dateLabel } from '../format.js';
import { taskModal } from './decide.js';

export const title = 'Tasks & actions';
const COLS = [['todo', 'To do'], ['doing', 'In progress'], ['blocked', 'Blocked'], ['done', 'Done']];

export function render(app) {
  const vs = (app.viewState.exec ||= { owner: '', campaign: '' });
  const today = app.ds.today;
  const tasks = app.ds.tasks.filter((t) => (!vs.owner || t.ownerId === vs.owner) && (!vs.campaign || t.campaignId === vs.campaign));
  const log = app.store.overlay.log;

  app.actions['new-task'] = () => taskModal(app, {});
  app.actions['task-move'] = async (el) => { await app.store.updateTask(el.dataset.id, { status: el.dataset.to }); };
  app.actions['task-edit'] = (el) => editTask(app, el.dataset.id);
  app.actions['task-del'] = async (el) => { await app.store.deleteTask(el.dataset.id); app.toast('Task deleted', { label: 'Undo', run: () => app.store.undo() }); };
  app.changes['f-owner'] = (el) => { vs.owner = el.value; app.render(); };
  app.changes['f-campaign'] = (el) => { vs.campaign = el.value; app.render(); };

  const card = (t) => {
    const overdue = t.status !== 'done' && t.due && t.due < today;
    const camp = t.campaignId ? app.campaignById(t.campaignId)?.name || t.campaignId : null;
    const idx = COLS.findIndex(([k]) => k === t.status);
    return `<div class="task ${overdue ? 'overdue' : ''}" draggable="true" data-task="${esc(t.id)}">
      <div class="tt">${esc(t.title)}</div>
      <div class="tm"><span class="prio-${esc(t.priority)}">${esc(t.priority)}</span>·<span>${esc(app.ownerName(t.ownerId))}</span>${t.due ? `·<span class="${overdue ? 'bad-ink' : ''}">due ${dateLabel(t.due)}${overdue ? ' (overdue)' : ''}</span>` : ''}${camp ? `·<span class="tag">${esc(camp)}</span>` : ''}${t.source === 'ai' ? '<span class="chip ai">AI</span>' : ''}</div>
      ${t.rationale ? `<div class="small muted" style="margin-top:4px">${esc(t.rationale.slice(0, 160))}${t.rationale.length > 160 ? '…' : ''}</div>` : ''}
      <div class="acts">${idx > 0 ? `<button class="btn sm" data-action="task-move" data-id="${esc(t.id)}" data-to="${COLS[idx - 1][0]}" aria-label="Move left">←</button>` : ''}${idx < COLS.length - 1 ? `<button class="btn sm" data-action="task-move" data-id="${esc(t.id)}" data-to="${COLS[idx + 1][0]}" aria-label="Move right">→</button>` : ''}<button class="btn sm" data-action="task-edit" data-id="${esc(t.id)}">Edit</button><button class="btn sm danger" data-action="task-del" data-id="${esc(t.id)}" aria-label="Delete">✕</button></div>
    </div>`;
  };
  const open = app.ds.tasks.filter((t) => t.status !== 'done');
  const overdueN = open.filter((t) => t.due && t.due < today).length;

  return `
  <p class="page-intro">Execution tracker for the plan. ${open.length} open task(s), ${overdueN} overdue (deadlines compared with today, ${dateLabel(today)}). Tasks created by the AI analyst carry an <span class="chip ai">AI</span> badge and were confirmed by a person before being saved.</p>
  <div class="toolbar"><button class="btn primary" data-action="new-task">+ New task</button>
    <select class="input" data-change="f-owner" aria-label="Filter by owner"><option value="">All owners</option>${Object.entries(app.owners()).map(([id, n]) => `<option value="${esc(id)}" ${vs.owner === id ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
    <select class="input" data-change="f-campaign" aria-label="Filter by campaign"><option value="">All campaigns</option>${app.ds.campaigns.map((c) => `<option value="${esc(c.id)}" ${vs.campaign === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <span class="small muted">Drag cards between columns or use the arrows.</span></div>
  <div class="board">${COLS.map(([k, l]) => { const list = tasks.filter((t) => t.status === k); return `<div class="col" data-col="${k}"><h3><span>${l}</span><span>${list.length}</span></h3>${list.map(card).join('') || '<div class="small muted">Nothing here.</div>'}</div>`; }).join('')}</div>
  <div class="card" style="margin-top:16px"><h2>Activity log</h2><p class="hint">Every saved change — by people or confirmed AI actions — newest first.</p>
    ${log.length ? `<div class="table-wrap" style="max-height:300px"><table class="t"><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Detail</th></tr></thead><tbody>${log.slice(0, 120).map((l) => `<tr><td class="small">${esc(new Date(l.at).toLocaleString('en-IN'))}</td><td>${l.actor === 'ai' ? '<span class="chip ai">AI (confirmed)</span>' : esc(l.actor)}</td><td>${esc(l.action)}</td><td class="small">${esc(String(l.detail).slice(0, 200))}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No changes yet. Edits anywhere in the app will be recorded here.</div>'}
  </div>`;
}

export function bind(app, root) {
  root.querySelectorAll('.task').forEach((el) => el.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', el.dataset.task)));
  root.querySelectorAll('.col').forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drop'); });
    col.addEventListener('dragleave', () => col.classList.remove('drop'));
    col.addEventListener('drop', async (e) => { e.preventDefault(); col.classList.remove('drop'); const id = e.dataTransfer.getData('text/plain'); if (id) await app.store.updateTask(id, { status: col.dataset.col }); });
  });
}

function editTask(app, id) {
  const t = app.ds.tasks.find((x) => x.id === id);
  if (!t) return;
  app.modal({
    title: 'Edit task',
    body: `<div class="form-grid">
      <label class="field wide"><span>Task</span><input class="input" name="title" required value="${esc(t.title)}"></label>
      <label class="field"><span>Owner</span><select class="input" name="ownerId">${app.ownerOptions(t.ownerId)}</select></label>
      <label class="field"><span>Due</span><input class="input" type="date" name="due" value="${esc(t.due || '')}"></label>
      <label class="field"><span>Status</span><select class="input" name="status">${COLS.map(([k, l]) => `<option value="${k}" ${k === t.status ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field"><span>Priority</span><select class="input" name="priority">${['high', 'medium', 'low'].map((p) => `<option ${p === t.priority ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      <label class="field"><span>Campaign</span><select class="input" name="campaignId">${app.campaignOptions(t.campaignId)}</select></label>
      <label class="field wide"><span>Rationale</span><textarea class="input" name="rationale">${esc(t.rationale || '')}</textarea></label></div>`,
    onSubmit: (f) => app.store.updateTask(id, { ...f, campaignId: f.campaignId || null, ownerId: f.ownerId || null, due: f.due || null }),
  });
}
