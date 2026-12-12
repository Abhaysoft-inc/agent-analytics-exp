// Small hand-rolled SVG/HTML charts. Marks follow one spec: bars <= 24px with 4px rounded data
// ends, 2px surface gaps between stacked segments, hairline grid, hover tooltips, and a table view.

const NS = 'http://www.w3.org/2000/svg';
const tip = () => document.getElementById('tooltip');

export const fmt = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-US'));
export function compact(n) {
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e4) return Math.round(n / 1e3) + 'K';
  if (a >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}

function svg(tag, attrs = {}, parent) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.appendChild(el);
  return el;
}

function niceMax(v) {
  if (v <= 0) return 4;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * exp >= v) return m * exp;
  return 10 * exp;
}

function topRounded(x, y, w, h, r) {
  r = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export function showTip(evt, html) {
  const t = tip();
  t.innerHTML = html;
  t.hidden = false;
  const pad = 14;
  const r = t.getBoundingClientRect();
  let x = evt.clientX + pad;
  let y = evt.clientY + pad;
  if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - pad;
  if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - pad;
  t.style.left = x + 'px';
  t.style.top = y + 'px';
}
export function hideTip() {
  tip().hidden = true;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function legend(series) {
  const el = document.createElement('div');
  el.className = 'legend';
  el.innerHTML = series.map((s) => `<span><i style="--c:var(${s.color})"></i>${esc(s.label)}</span>`).join('');
  return el;
}

/**
 * Stacked columns over time.
 * @param {HTMLElement} el
 * @param {{buckets: {label:string, values:object}[], series: {key, label, color}[], unit?: string}} opts
 */
export function stackedColumns(el, { buckets, series, unit = 'requests' }) {
  el.innerHTML = '';
  el.classList.add('chart');
  const width = Math.max(320, el.clientWidth || 800);
  const height = 240;
  const m = { l: 44, r: 8, t: 10, b: 26 };
  const pw = width - m.l - m.r;
  const ph = height - m.t - m.b;
  const totals = buckets.map((b) => series.reduce((s, se) => s + (b.values[se.key] || 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': `Stacked column chart of ${unit} per day` }, el);

  // Whole-number steps: with a small maximum, one tick per unit instead of repeated rounded labels.
  const ticks = max < 4 ? Math.max(1, Math.round(max)) : 4;
  for (let i = 0; i <= ticks; i++) {
    const v = (max / ticks) * i;
    const y = m.t + ph - (v / max) * ph;
    if (i > 0) svg('line', { class: 'gridline', x1: m.l, x2: width - m.r, y1: y, y2: y }, root);
    const t = svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end' }, root);
    t.textContent = max >= 10000 ? compact(v) : fmt(Math.round(v));
  }
  svg('line', { class: 'baseline', x1: m.l, x2: width - m.r, y1: m.t + ph, y2: m.t + ph }, root);

  const n = buckets.length;
  const band = pw / Math.max(1, n);
  const barW = Math.max(2, Math.min(24, band * 0.68));
  const labelEvery = Math.max(1, Math.ceil(56 / band));

  buckets.forEach((b, i) => {
    const g = svg('g', { class: 'col' }, root);
    const x0 = m.l + i * band;
    svg('rect', { class: 'hover-band', x: x0, y: m.t, width: band, height: ph }, g);
    const x = x0 + (band - barW) / 2;
    let y = m.t + ph;
    const present = series.filter((s) => (b.values[s.key] || 0) > 0);
    present.forEach((s, idx) => {
      const h = ((b.values[s.key] || 0) / max) * ph;
      const isTop = idx === present.length - 1;
      const gap = idx > 0 ? 2 : 0; // 2px surface gap between stacked segments
      const segH = Math.max(0, h - gap);
      if (segH > 0) {
        if (isTop) svg('path', { d: topRounded(x, y - h, barW, segH, 4), fill: `var(${s.color})` }, g);
        else svg('rect', { x, y: y - h, width: barW, height: segH, fill: `var(${s.color})` }, g);
      }
      y -= h;
    });
    if (i % labelEvery === 0) {
      const t = svg('text', { x: x0 + band / 2, y: height - 8, 'text-anchor': 'middle' }, root);
      t.textContent = b.label;
    }
    const hit = svg('rect', { x: x0, y: m.t, width: band, height: ph, fill: 'transparent' }, g);
    hit.addEventListener('mousemove', (evt) => {
      const rows = series
        .filter((s) => b.values[s.key])
        .map((s) => `<div class="t-row"><span><i style="--c:var(${s.color})"></i>${esc(s.label)}</span><span>${fmt(b.values[s.key])}</span></div>`)
        .join('');
      showTip(evt, `<div class="t-title">${esc(b.title || b.label)}</div>${rows || '<div class="muted">No AI requests</div>'}<div class="t-row t-total"><span>Total</span><span>${fmt(totals[i])}</span></div>`);
    });
    hit.addEventListener('mouseleave', hideTip);
  });
  return root;
}

/** Table view of the same buckets (the accessible fallback). */
export function bucketTable(buckets, series) {
  const rows = buckets
    .map((b) => {
      const total = series.reduce((s, se) => s + (b.values[se.key] || 0), 0);
      return `<tr><td>${esc(b.title || b.label)}</td>${series.map((s) => `<td class="num">${fmt(b.values[s.key] || 0)}</td>`).join('')}<td class="num"><b>${fmt(total)}</b></td></tr>`;
    })
    .reverse()
    .join('');
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  wrap.style.maxHeight = '320px';
  wrap.innerHTML = `<table><thead><tr><th>Day (UTC)</th>${series.map((s) => `<th class="num">${esc(s.label)}</th>`).join('')}<th class="num">Total</th></tr></thead><tbody>${rows}</tbody></table>`;
  return wrap;
}

/**
 * Horizontal bars, one series. rows: [{label, value, tip?}]
 */
export function hbars(rows, { color = '--s1', max } = {}) {
  const el = document.createElement('div');
  el.className = 'hbars';
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<div class="name" title="${esc(r.label)}">${esc(r.label)}</div><div class="track"><div class="bar" style="width:${(r.value / top) * 100}%;--c:var(${r.color || color})"></div></div><div class="val">${fmt(r.value)}</div>`;
    if (r.tip) {
      const track = row.querySelector('.track');
      track.addEventListener('mousemove', (evt) => showTip(evt, r.tip));
      track.addEventListener('mouseleave', hideTip);
    }
    el.appendChild(row);
  }
  return el;
}

/**
 * Tall segmented bar: one whole split into parts. parts: [{label, value, color, darkText?}]
 */
export function segmentedBar(parts) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  const el = document.createElement('div');
  el.className = 'segbar';
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', parts.map((p) => `${p.label}: ${fmt(p.value)} (${total ? Math.round((p.value / total) * 100) : 0}%)`).join(', '));
  if (!total) {
    el.innerHTML = '<div style="flex:1;background:var(--grid)"></div>';
    return el;
  }
  for (const p of parts) {
    if (!p.value) continue;
    const share = p.value / total;
    const d = document.createElement('div');
    d.style.flex = `${share} 1 0`;
    d.style.background = `var(${p.color})`;
    if (p.darkText) d.classList.add('dark-text');
    const pct = Math.round(share * 100);
    d.textContent = share > 0.08 ? `${pct}%` : '';
    d.addEventListener('mousemove', (evt) => showTip(evt, `<div class="t-title">${esc(p.label)}</div><div class="t-row"><span>Requests</span><span>${fmt(p.value)}</span></div><div class="t-row"><span>Share</span><span>${pct}%</span></div>`));
    d.addEventListener('mouseleave', hideTip);
    el.appendChild(d);
  }
  return el;
}

/** Thin 8px segmented bar for table rows. */
export function thinBar(parts, width = 140) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  const el = document.createElement('div');
  el.className = 'thinbar';
  el.style.width = width + 'px';
  for (const p of parts) {
    if (!p.value) continue;
    const d = document.createElement('div');
    d.style.flex = `${p.value / total} 1 0`;
    d.style.background = `var(${p.color})`;
    el.appendChild(d);
  }
  el.addEventListener('mousemove', (evt) =>
    showTip(evt, parts.filter((p) => p.value).map((p) => `<div class="t-row"><span><i style="--c:var(${p.color})"></i>${esc(p.label)}</span><span>${fmt(p.value)}</span></div>`).join('')),
  );
  el.addEventListener('mouseleave', hideTip);
  return el;
}
