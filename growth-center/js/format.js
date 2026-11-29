// format.js — formatting + escaping helpers. Every data value that reaches
// innerHTML goes through esc(); numbers use Indian digit grouping.

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const int = (n) => (n === null || n === undefined || Number.isNaN(n) ? '—' : Math.round(n).toLocaleString('en-IN'));
export const inr = (n) => (n === null || n === undefined || Number.isNaN(n) ? '—' : `₹${Math.round(n).toLocaleString('en-IN')}`);
export const inrK = (n) => {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const a = Math.abs(n);
  if (a >= 100000) return `₹${(n / 100000).toFixed(a >= 1000000 ? 1 : 2)}L`;
  if (a >= 1000) return `₹${(n / 1000).toFixed(a >= 10000 ? 0 : 1)}k`;
  return `₹${Math.round(n)}`;
};
export const pct = (x, d = 1) => (x === null || x === undefined || Number.isNaN(x) ? '—' : `${(x * 100).toFixed(d)}%`);
export const pts = (x, d = 1) => (x === null || x === undefined ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(d)} pts`);
export const signed = (n) => (n === null || n === undefined ? '—' : `${n >= 0 ? '+' : '−'}${Math.abs(Math.round(n)).toLocaleString('en-IN')}`);
export const dateLabel = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso.slice(0, 10) + 'T00:00:00Z');
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};
export const dateLong = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso.slice(0, 10) + 'T00:00:00Z');
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
export const uid = (prefix = 'id') => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
export const todayIso = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

/** Minimal, safe markdown → HTML for analyst answers (escape first, then format). */
export function md(text) {
  const lines = esc(text).split(/\r?\n/);
  const out = [];
  let list = null;
  let table = null;
  const inline = (s) => s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const closeTable = () => {
    if (table) {
      const [head, ...body] = table.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
      const cells = (r) => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => inline(c.trim()));
      out.push(`<table><thead><tr>${cells(head).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      table = null;
    }
  };
  for (const line of lines) {
    if (/^\s*\|.*\|\s*$/.test(line)) { closeList(); (table ||= []).push(line); continue; }
    closeTable();
    const h = line.match(/^#{1,4}\s+(.*)/);
    const ul = line.match(/^\s*[-•*]\s+(.*)/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)/);
    if (h) { closeList(); out.push(`<h4>${inline(h[1])}</h4>`); }
    else if (ul) { if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(ul[1])}</li>`); }
    else if (ol) { if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(ol[1])}</li>`); }
    else if (!line.trim()) { closeList(); }
    else { closeList(); out.push(`<p>${inline(line)}</p>`); }
  }
  closeList(); closeTable();
  return out.join('');
}
