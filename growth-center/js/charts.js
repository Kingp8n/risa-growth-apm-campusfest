// charts.js — dependency-free SVG charts following the dataviz skill:
// thin marks, recessive grid, one y-axis, direct labels, hover tooltips on every
// mark (data-tip), single-hue by default, colour never the only carrier.
import { esc, int } from './format.js';

const SEQ = ['#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96', '#0e3d7e'];
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600'];
export const STATUS = { good: '#0aac23', warn: '#fbb315', serious: '#f18a59', bad: '#dc3c3d', neutral: '#b8c0cf' };

/** Tooltip content is built from rows of [label, value]; everything escaped. */
export const tip = (title, rows = []) => esc(JSON.stringify({ title, rows }));

function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
const short = (v) => (Math.abs(v) >= 100000 ? `${(v / 100000).toFixed(1)}L` : Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `${Math.round(v * 100) / 100}`);

/**
 * Horizontal bars with direct value labels.
 * rows: [{label, value, display?, color?, tip?, sub?}]
 */
export function hbars(rows, { width = 520, barH = 18, gap = 9, labelW = 150, valueW = 70, max = null, format = int, refLine = null, refLabel = '' } = {}) {
  if (!rows.length) return '<div class="empty">No data for this selection.</div>';
  const plotW = width - labelW - valueW;
  const m = max ?? niceMax(Math.max(...rows.map((r) => Math.abs(r.value || 0)), refLine || 0));
  const h = rows.length * (barH + gap) + 6;
  let s = `<svg class="chart" viewBox="0 0 ${width} ${h + (refLine !== null ? 14 : 0)}" role="img" aria-label="Bar chart">`;
  rows.forEach((r, i) => {
    const y = i * (barH + gap) + 3;
    const w = Math.max(r.value > 0 ? 3 : 0, (Math.max(0, r.value || 0) / m) * plotW);
    const t = r.tip || tip(r.label, [['Value', r.display ?? format(r.value)]]);
    s += `<text x="${labelW - 8}" y="${y + barH / 2 + 4}" text-anchor="end" class="lbl">${esc(r.label)}</text>`;
    s += `<rect class="mark" x="${labelW}" y="${y}" width="${w}" height="${barH}" rx="3" fill="${r.color || SEQ[2]}" data-tip="${t}"/>`;
    s += `<text x="${labelW + w + 6}" y="${y + barH / 2 + 4}" class="val">${esc(r.display ?? format(r.value))}</text>`;
  });
  if (refLine !== null) {
    const x = labelW + (refLine / m) * plotW;
    s += `<line x1="${x}" x2="${x}" y1="0" y2="${h}" stroke="#14203a" stroke-dasharray="3 3" opacity=".55"/>`;
    s += `<text x="${x}" y="${h + 11}" text-anchor="middle">${esc(refLabel)}</text>`;
  }
  return s + '</svg>';
}

/**
 * Line / area chart over dates with a hover column per x.
 * series: [{name, color, values:number[]}], x: string[] (dates), goal: number|null
 */
export function lineChart({ x, series, width = 640, height = 220, goal = null, goalLabel = 'Goal', format = int, area = false, markers = [] }) {
  if (!x.length) return '<div class="empty">No activity up to this date.</div>';
  const padL = 46, padR = 14, padT = 12, padB = 26;
  const W = width - padL - padR, H = height - padT - padB;
  const all = series.flatMap((s) => s.values).concat(goal !== null ? [goal] : []);
  const maxV = niceMax(Math.max(1, ...all));
  const minV = Math.min(0, ...all);
  const X = (i) => padL + (x.length === 1 ? W / 2 : (i / (x.length - 1)) * W);
  const Y = (v) => padT + H - ((v - minV) / (maxV - minV)) * H;
  let s = `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Line chart">`;
  for (let k = 0; k <= 4; k++) {
    const v = minV + ((maxV - minV) * k) / 4;
    s += `<line class="gridline" x1="${padL}" x2="${width - padR}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${padL - 6}" y="${Y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  }
  s += `<line class="axis" x1="${padL}" x2="${width - padR}" y1="${Y(minV)}" y2="${Y(minV)}"/>`;
  const ticks = Math.min(6, x.length);
  for (let k = 0; k < ticks; k++) {
    const i = Math.round((k / Math.max(1, ticks - 1)) * (x.length - 1));
    const d = new Date(x[i].slice(0, 10) + 'T00:00:00Z');
    s += `<text x="${X(i)}" y="${height - 8}" text-anchor="middle">${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</text>`;
  }
  for (const m of markers) {
    const i = x.indexOf(m.x);
    if (i < 0) continue;
    s += `<line x1="${X(i)}" x2="${X(i)}" y1="${padT}" y2="${padT + H}" stroke="#8a93a6" stroke-dasharray="2 3"/><text x="${X(i) + 4}" y="${padT + 10}" style="font-size:10px">${esc(m.label)}</text>`;
  }
  if (goal !== null) {
    s += `<line x1="${padL}" x2="${width - padR}" y1="${Y(goal)}" y2="${Y(goal)}" stroke="#14203a" stroke-width="1.2" stroke-dasharray="5 4" opacity=".6"/>`;
    s += `<text x="${width - padR}" y="${Y(goal) - 5}" text-anchor="end" class="val">${esc(goalLabel)} ${esc(format(goal))}</text>`;
  }
  for (const se of series) {
    const d = se.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
    if (area) s += `<path d="${d}L${X(se.values.length - 1)},${Y(minV)}L${X(0)},${Y(minV)}Z" fill="${se.color}" opacity=".10"/>`;
    s += `<path d="${d}" fill="none" stroke="${se.color}" stroke-width="2" stroke-linejoin="round" ${se.dash ? 'stroke-dasharray="5 4"' : ''}/>`;
    const li = se.values.length - 1;
    s += `<circle cx="${X(li)}" cy="${Y(se.values[li])}" r="3.5" fill="${se.color}" stroke="#fff" stroke-width="2"/>`;
  }
  // Hover columns (hit targets bigger than marks)
  const colW = W / Math.max(1, x.length - 1);
  x.forEach((xd, i) => {
    const rows = series.map((se) => [se.name, format(se.values[i])]);
    s += `<rect class="hit" x="${X(i) - colW / 2}" y="${padT}" width="${colW}" height="${H}" data-tip="${tip(xd.slice(0, 10), rows)}" data-x="${X(i)}"/>`;
  });
  return s + '</svg>';
}

/** Vertical columns (e.g. weekly). rows: [{label, value, tip?, color?}] */
export function columns(rows, { width = 640, height = 200, format = int, color = SEQ[2], highlight = null } = {}) {
  if (!rows.length) return '<div class="empty">No data.</div>';
  const padL = 46, padR = 8, padT = 16, padB = 26;
  const W = width - padL - padR, H = height - padT - padB;
  const maxV = niceMax(Math.max(1, ...rows.map((r) => r.value)));
  const minV = Math.min(0, ...rows.map((r) => r.value));
  const Y = (v) => padT + H - ((v - minV) / (maxV - minV)) * H;
  const bw = W / rows.length;
  let s = `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Column chart">`;
  for (let k = 0; k <= 4; k++) {
    const v = minV + ((maxV - minV) * k) / 4;
    s += `<line class="gridline" x1="${padL}" x2="${width - padR}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${padL - 6}" y="${Y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  }
  rows.forEach((r, i) => {
    const x = padL + i * bw + 2;
    const y0 = Y(Math.max(0, r.value));
    const h = Math.abs(Y(r.value) - Y(0));
    const c = r.color || (highlight !== null && i === highlight ? SEQ[4] : color);
    s += `<rect class="mark" x="${x}" y="${y0}" width="${Math.max(1, bw - 4)}" height="${Math.max(r.value ? 1 : 0, h)}" rx="2" fill="${c}" data-tip="${r.tip || tip(r.label, [['Value', format(r.value)]])}"/>`;
    if (rows.length <= 16 && i % Math.ceil(rows.length / 8) === 0) s += `<text x="${x + bw / 2 - 2}" y="${height - 8}" text-anchor="middle">${esc(r.label)}</text>`;
  });
  s += `<line class="axis" x1="${padL}" x2="${width - padR}" y1="${Y(0)}" y2="${Y(0)}"/>`;
  return s + '</svg>';
}

/**
 * Scatter / bubble with direct labels and optional reference cross-hairs.
 * points: [{x, y, r, label, color, tip}]
 */
export function scatter(points, { width = 560, height = 300, xLabel = '', yLabel = '', xFormat = int, yFormat = (v) => v, xRef = null, yRef = null, yMin = null, yMax = null } = {}) {
  if (!points.length) return '<div class="empty">No data.</div>';
  const padL = 52, padR = 20, padT = 14, padB = 40;
  const W = width - padL - padR, H = height - padT - padB;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const xMax = niceMax(Math.max(...xs, xRef || 0) * 1.08);
  const y0 = yMin ?? Math.max(0, Math.floor((Math.min(...ys) - 0.05) * 10) / 10);
  const y1 = yMax ?? Math.min(1, Math.ceil((Math.max(...ys) + 0.05) * 10) / 10);
  const X = (v) => padL + (v / xMax) * W;
  const Y = (v) => padT + H - ((v - y0) / (y1 - y0 || 1)) * H;
  let s = `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Scatter chart">`;
  for (let k = 0; k <= 4; k++) {
    const yv = y0 + ((y1 - y0) * k) / 4, xv = (xMax * k) / 4;
    s += `<line class="gridline" x1="${padL}" x2="${width - padR}" y1="${Y(yv)}" y2="${Y(yv)}"/><text x="${padL - 6}" y="${Y(yv) + 4}" text-anchor="end">${esc(yFormat(yv))}</text>`;
    s += `<text x="${X(xv)}" y="${padT + H + 16}" text-anchor="middle">${esc(xFormat(xv))}</text>`;
  }
  s += `<line class="axis" x1="${padL}" x2="${width - padR}" y1="${padT + H}" y2="${padT + H}"/>`;
  if (xRef !== null) s += `<line x1="${X(xRef)}" x2="${X(xRef)}" y1="${padT}" y2="${padT + H}" stroke="#14203a" stroke-dasharray="4 4" opacity=".45"/>`;
  if (yRef !== null) s += `<line x1="${padL}" x2="${width - padR}" y1="${Y(yRef)}" y2="${Y(yRef)}" stroke="#14203a" stroke-dasharray="4 4" opacity=".45"/>`;
  s += `<text x="${padL + W / 2}" y="${height - 4}" text-anchor="middle" style="font-weight:600">${esc(xLabel)}</text>`;
  s += `<text transform="translate(12 ${padT + H / 2}) rotate(-90)" text-anchor="middle" style="font-weight:600">${esc(yLabel)}</text>`;
  const sorted = [...points].sort((a, b) => b.r - a.r);
  for (const p of sorted) {
    s += `<circle class="mark" cx="${X(p.x)}" cy="${Y(p.y)}" r="${p.r}" fill="${p.color || SEQ[2]}" fill-opacity=".78" stroke="#fff" stroke-width="2" data-tip="${p.tip || ''}"/>`;
  }
  // Direct labels with simple collision avoidance: nudge vertically when two
  // labels on the same side would overlap.
  const placed = [];
  for (const p of [...points].sort((a, b) => Y(a.y) - Y(b.y))) {
    const right = X(p.x) < padL + W * 0.72;
    const lx = X(p.x) + (right ? p.r + 4 : -p.r - 4);
    const w = p.label.length * 6.2;
    const x0 = right ? lx : lx - w;
    let ly = Y(p.y) + 4;
    for (let guard = 0; guard < 12; guard++) {
      const hit = placed.find((q) => Math.abs(q.y - ly) < 12 && x0 < q.x1 && x0 + w > q.x0);
      if (!hit) break;
      ly = hit.y + 12;
    }
    placed.push({ x0, x1: x0 + w, y: ly });
    if (Math.abs(ly - (Y(p.y) + 4)) > 2) s += `<line x1="${X(p.x)}" y1="${Y(p.y)}" x2="${lx}" y2="${ly - 4}" stroke="#8a93a6" stroke-width="0.8"/>`;
    s += `<text x="${lx}" y="${ly}" text-anchor="${right ? 'start' : 'end'}" class="lbl">${esc(p.label)}</text>`;
  }
  return s + '</svg>';
}

/** 100% stacked horizontal bars. rows: [{label, parts:[{key, value}]}], keys: [{key,label,color}] */
export function stacked(rows, keys, { width = 560, barH = 16, gap = 9, labelW = 150 } = {}) {
  const plotW = width - labelW - 10;
  const h = rows.length * (barH + gap) + 4;
  let s = `<svg class="chart" viewBox="0 0 ${width} ${h}" role="img" aria-label="Stacked bar chart">`;
  rows.forEach((r, i) => {
    const y = i * (barH + gap) + 2;
    const total = r.parts.reduce((a, p) => a + p.value, 0) || 1;
    let x = labelW;
    s += `<text x="${labelW - 8}" y="${y + barH / 2 + 4}" text-anchor="end" class="lbl">${esc(r.label)}</text>`;
    for (const k of keys) {
      const v = r.parts.find((p) => p.key === k.key)?.value || 0;
      const w = (v / total) * plotW;
      if (w <= 0) continue;
      s += `<rect class="mark" x="${x}" y="${y}" width="${Math.max(0, w - 2)}" height="${barH}" rx="2" fill="${k.color}" data-tip="${tip(r.label, [[k.label, `${int(v)} (${((v / total) * 100).toFixed(1)}%)`]])}"/>`;
      if (w > 34) s += `<text x="${x + 4}" y="${y + barH / 2 + 4}" style="fill:${k.ink || '#fff'};font-size:10px;font-weight:600">${((v / total) * 100).toFixed(0)}%</text>`;
      x += w;
    }
  });
  return s + '</svg>' + `<div class="legend">${keys.map((k) => `<span><i style="background:${k.color}"></i>${esc(k.label)}</span>`).join('')}</div>`;
}

/** Diverging heat-table cell colour for a relative gap (−1..+1). */
export function divergeColor(gap) {
  if (gap === null || gap === undefined) return '#f3f4f7';
  const g = Math.max(-0.5, Math.min(0.5, gap)) / 0.5;
  if (Math.abs(g) < 0.08) return '#efefef';
  return g > 0 ? `rgba(37,125,224,${0.15 + 0.55 * g})` : `rgba(220,60,61,${0.15 + 0.55 * -g})`;
}

/** Global tooltip wiring: any element with data-tip shows a tooltip. */
export function installTooltips(root = document) {
  let tt = document.querySelector('.tooltip');
  if (!tt) { tt = document.createElement('div'); tt.className = 'tooltip'; tt.setAttribute('role', 'status'); document.body.appendChild(tt); }
  root.addEventListener('mousemove', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (!el || !el.dataset.tip) { tt.classList.remove('on'); return; }
    let data;
    try { data = JSON.parse(el.dataset.tip); } catch { data = { title: el.dataset.tip, rows: [] }; }
    tt.replaceChildren();
    const b = document.createElement('b'); b.textContent = data.title; tt.appendChild(b);
    for (const [k, v] of data.rows || []) {
      const row = document.createElement('div'); row.className = 'tt-row';
      const a = document.createElement('span'); a.textContent = k;
      const c = document.createElement('span'); c.textContent = v;
      row.append(a, c); tt.appendChild(row);
    }
    const x = Math.min(window.innerWidth - 290, e.clientX + 14);
    const y = Math.min(window.innerHeight - 20 - tt.offsetHeight, e.clientY + 14);
    tt.style.left = `${x}px`; tt.style.top = `${y}px`;
    tt.classList.add('on');
  });
  root.addEventListener('mouseleave', () => tt.classList.remove('on'), true);
}
