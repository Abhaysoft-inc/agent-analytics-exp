import { stackedColumns, bucketTable, hbars, segmentedBar, thinBar, legend, fmt, compact, hideTip } from './charts.js';

// ---------- helpers ----------

const $ = (s, r = document) => r.querySelector(s);
const DAY = 86400000;

/** Element builder. Strings become text nodes, so untrusted data (UAs, paths) is never parsed as HTML. */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, val);
        else el.style[prop] = val;
      }
    }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only ever given static or escaped markup
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === undefined || kid === null || kid === false) continue;
    el.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '0%');

function timeAgo(ts) {
  if (!ts) return '–';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
const dateTime = (ts) => new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function toast(msg) {
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    toast('Copy failed — select the text and copy it manually');
  }
}

function shortUa(ua) {
  if (!ua) return '(no user agent)';
  const m = /(Edg|OPR|Chrome|Firefox|Safari|HeadlessChrome)\/([\d.]+)/.exec(ua);
  const os = /Windows|Mac OS X|Android|iPhone|iPad|Linux/.exec(ua);
  if (/HeadlessChrome/.test(ua)) return `HeadlessChrome${os ? ' · ' + os[0] : ''}`;
  const safari = /Version\/([\d.]+).*Safari\//.exec(ua);
  if (m && m[1] === 'Safari' && safari) return `Safari ${safari[1].split('.')[0]}${os ? ' · ' + os[0].replace('Mac OS X', 'macOS') : ''}`;
  if (m) return `${m[1] === 'Edg' ? 'Edge' : m[1]} ${m[2].split('.')[0]}${os ? ' · ' + os[0].replace('Mac OS X', 'macOS') : ''}`;
  return ua.slice(0, 60);
}

// ---------- vocab ----------

const SERIES = [
  { key: 'training', label: 'Training', color: '--s1' },
  { key: 'search', label: 'Search', color: '--s2' },
  { key: 'user-fetch', label: 'User fetch', color: '--s3' },
  { key: 'agent', label: 'Agent', color: '--s4' },
  { key: 'other', label: 'Other', color: '--s5' },
  { key: 'undeclared', label: 'Undeclared', color: '--s6' },
];
const PURPOSE = Object.fromEntries(SERIES.map((s) => [s.key, s]));
const PURPOSE_DESC = {
  training: 'Crawlers collecting pages to train models (GPTBot, ClaudeBot, CCBot, Google-Extended…)',
  search: 'Indexers behind AI search answers and citations (OAI-SearchBot, Claude-SearchBot, PerplexityBot…)',
  'user-fetch': 'Fetches made live because a person asked an assistant about a page (ChatGPT-User, Claude-User…)',
  agent: 'Browsers acting for a user, clicking and filling forms (ChatGPT agent, Google-Agent…)',
  other: 'Other AI-company crawlers (GoogleOther, OAI-AdsBot, Vertex AI…)',
};
const VERIF = {
  verified: { cls: 'good', label: 'Verified' },
  unverifiable: { cls: 'warning', label: 'Unverifiable' },
  spoofed: { cls: 'critical', label: 'Spoofed' },
  none: { cls: 'neutral', label: '—' },
};
const VERDICT = {
  agent: { cls: 'serious', label: 'Likely agent' },
  suspicious: { cls: 'warning', label: 'Suspicious' },
  human: { cls: 'good', label: 'Human' },
  passive: { cls: 'neutral', label: 'No interaction' },
};
const METHOD = { ip: 'IP range', rdns: 'Reverse DNS', signature: 'Web Bot Auth signature' };

const purposeCell = (p) => {
  const s = PURPOSE[p] || { label: p || '—', color: '--axis' };
  return h('span', { class: 'row-flex', style: { gap: '6px', flexWrap: 'nowrap' } }, h('i', { style: { width: '8px', height: '8px', borderRadius: '2px', background: `var(${s.color})`, display: 'inline-block' } }), s.label);
};
const statusPill = (map, key, extra) => {
  const s = map[key] || map.none || { cls: 'neutral', label: key };
  return h('span', { class: `status ${s.cls}`, title: extra || '' }, s.label);
};

// ---------- state & API ----------

const TABS = [
  ['overview', 'Overview'],
  ['bots', 'Bots'],
  ['spoofs', 'Spoofs & stealth'],
  ['pages', 'Pages'],
  ['referrals', 'AI referrals'],
  ['sessions', 'Agent sessions'],
  ['robots', 'robots.txt'],
  ['setup', 'Setup'],
];

const state = {
  sites: [],
  siteId: localStorage.getItem('aa_site') || '',
  days: Number(localStorage.getItem('aa_days')) || 30,
  tab: (location.hash || '#overview').slice(1),
  data: null,
  registry: null,
  token: localStorage.getItem('aa_token') || '',
  sessionFilter: '',
  hitFilter: { kind: 'ai', verification: '', bot: '' },
};

class AuthError extends Error {}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (state.token) headers.authorization = `Bearer ${state.token}`;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) {
    showLogin();
    throw new AuthError('auth');
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      msg = (await res.json()).error || msg;
    } catch { /* not json */ }
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

const site = () => state.sites.find((s) => s.id === state.siteId);

// ---------- shell ----------

function showLogin(error) {
  $('#top').hidden = true;
  const input = h('input', { type: 'password', placeholder: 'Admin token', autocomplete: 'current-password', style: { width: '100%' } });
  const form = h(
    'form',
    {
      class: 'card login',
      onsubmit: (e) => {
        e.preventDefault();
        state.token = input.value.trim();
        localStorage.setItem('aa_token', state.token);
        init();
      },
    },
    h('h2', {}, 'Sign in to Agent Analytics'),
    h('p', { class: 'sub' }, 'This server is protected by ADMIN_TOKEN. Enter it to open the dashboard.'),
    error ? h('p', { class: 'muted' }, error) : null,
    h('div', { class: 'field' }, input),
    h('button', { class: 'btn primary', type: 'submit' }, 'Open dashboard'),
  );
  $('#view').replaceChildren(form);
  input.focus();
}

function renderShell() {
  $('#top').hidden = false;
  const sel = $('#site');
  sel.replaceChildren(...state.sites.map((s) => h('option', { value: s.id, selected: s.id === state.siteId }, s.name + (s.domain ? ` — ${s.domain}` : ''))));
  $('#demo-badge').hidden = !site()?.demo;
  for (const b of document.querySelectorAll('#range button')) b.setAttribute('aria-pressed', String(Number(b.dataset.days) === state.days));
  const t = state.data?.totals;
  $('#tabs').replaceChildren(
    ...TABS.map(([id, label]) => {
      const flagged = id === 'spoofs' && t ? t.spoofed + t.undeclared : 0;
      return h(
        'button',
        { 'aria-current': state.tab === id ? 'page' : null, onclick: () => (location.hash = id) },
        label,
        flagged ? h('span', { class: 'count', title: `${fmt(flagged)} flagged requests` }, compact(flagged)) : null,
      );
    }),
  );
}

async function load() {
  if (!state.siteId) return;
  state.data = await api(`/api/dashboard?site=${state.siteId}&days=${state.days}`);
  render();
}

function render() {
  renderShell();
  const v = $('#view');
  v.replaceChildren();
  const d = state.data;
  if (!d && state.tab !== 'setup') {
    v.append(h('p', { class: 'empty' }, 'Loading…'));
    return;
  }
  const views = { overview: renderOverview, bots: renderBots, spoofs: renderSpoofs, pages: renderPages, referrals: renderReferrals, sessions: renderSessions, robots: renderRobots, setup: renderSetup };
  (views[state.tab] || renderOverview)(v, d);
}

function head(title, lead) {
  return h('div', { class: 'view-head' }, h('h1', {}, title), lead ? h('p', {}, lead) : null);
}

function card(title, sub, ...body) {
  return h('section', { class: 'card' }, title ? h('h2', {}, title) : null, sub ? h('p', { class: 'sub' }, sub) : null, ...body);
}

function table(columns, rows, { onRow, empty = 'Nothing in this period.', selected } = {}) {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.num ? 'num' : '' }, c.label)))),
      h(
        'tbody',
        {},
        rows.map((r) =>
          h(
            'tr',
            { class: [onRow ? 'clickable' : '', selected && selected(r) ? 'selected' : ''].join(' '), onclick: onRow ? () => onRow(r) : null },
            columns.map((c) => {
              const val = c.render ? c.render(r) : r[c.key];
              return h('td', { class: c.num ? 'num' : c.muted ? 'muted' : '' }, c.num && typeof val === 'number' ? fmt(val) : val);
            }),
          ),
        ),
      ),
    ),
  );
}

function delta(cur, prev, good) {
  const el = h('div', { class: 'delta' });
  if (!prev && !cur) return el;
  if (!prev) {
    el.append(`new this period`);
    return el;
  }
  const change = (cur - prev) / prev;
  if (Math.abs(change) < 0.005) {
    el.append(`no change vs previous ${state.days} days`);
    return el;
  }
  const up = change > 0;
  const cls = good ? (up === (good === 'up') ? (up ? 'up-good' : 'down-good') : up ? 'up-bad' : 'down-bad') : '';
  el.append(h('span', { class: cls }, `${up ? '▲' : '▼'} ${Math.abs(Math.round(change * 100))}%`), ` vs previous ${state.days} days`);
  return el;
}

function tile(label, value, deltaEl, title) {
  return h('div', { class: 'card tile', title: title || '' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, fmt(value)), deltaEl);
}

function emptyState() {
  return h(
    'div',
    { class: 'callout' },
    h('b', {}, 'No traffic recorded for this site yet. '),
    'Install a collector on the ',
    h('a', { href: '#setup' }, 'Setup tab'),
    ' (Cloudflare Worker, Express, Next.js, or upload an access log), or run ',
    h('code', {}, 'npm run seed'),
    ' to load a demo site.',
  );
}

// ---------- Overview ----------

function dailyBuckets(d) {
  const first = Math.floor(d.range.from / DAY);
  const last = Math.floor((d.range.to - 1) / DAY);
  const byDay = new Map();
  for (const r of d.daily) {
    if (!byDay.has(r.day)) byDay.set(r.day, {});
    byDay.get(r.day)[r.purpose] = r.n;
  }
  const out = [];
  for (let day = first; day <= last; day++) {
    const date = new Date(day * DAY);
    out.push({
      label: date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
      title: date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      values: byDay.get(day) || {},
    });
  }
  return out;
}

function renderOverview(v, d) {
  const t = d.totals;
  const p = d.prev;
  v.append(head('Overview', `${d.site.name}${d.site.domain ? ' · ' + d.site.domain : ''} · last ${d.range.days} days`));
  if (d.site.demo) {
    v.append(h('div', { class: 'callout warn' }, h('b', {}, 'Sample data. '), 'This demo site holds generated traffic so you can explore the dashboard. Add your own site on the ', h('a', { href: '#setup' }, 'Setup tab'), '.'));
  }
  if (!t.total && !t.sessions) v.append(emptyState());
  const loaded = d.registry.filter((r) => r.loaded).length;
  if (!loaded && !d.site.demo) {
    v.append(
      h('div', { class: 'callout warn' }, h('b', {}, 'Vendor IP lists are not loaded. '), 'Bots that rely on IP lists (GPTBot, ClaudeBot, PerplexityBot…) will show as unverifiable until they are. Refresh them on the ', h('a', { href: '#setup' }, 'Setup tab'), '.'),
    );
  }

  // Hero + verification
  const claimed = t.verified + t.unverifiable + t.spoofed;
  const verifCard = card(
    'Can the AI bots be trusted?',
    'Every request that names an AI bot is checked against the vendor’s published IP ranges, reverse DNS, or a signed Web Bot Auth header.',
    segmentedBar([
      { label: 'Verified', value: t.verified, color: '--good' },
      { label: 'Unverifiable', value: t.unverifiable, color: '--warning', darkText: true },
      { label: 'Spoofed', value: t.spoofed, color: '--critical' },
    ]),
    h(
      'div',
      { class: 'row-flex', style: { gap: '18px' } },
      h('span', { class: 'status good' }, `Verified ${fmt(t.verified)}`),
      h('span', { class: 'status warning', title: 'The vendor publishes no way to check (Meta, ByteDance, DeepSeek, xAI…)' }, `Unverifiable ${fmt(t.unverifiable)}`),
      h('span', { class: 'status critical' }, `Spoofed ${fmt(t.spoofed)}`),
      claimed ? h('span', { class: 'muted' }, `${pct(t.verified, claimed)} of ${fmt(claimed)} bot claims check out`) : null,
    ),
  );
  v.append(
    h(
      'div',
      { class: 'grid hero', style: { marginBottom: '16px' } },
      h('section', { class: 'card' }, h('div', { class: 'label muted' }, 'AI requests'), h('div', { class: 'hero-num' }, fmt(t.ai)), h('div', { class: 'muted' }, `${pct(t.ai, t.total)} of ${fmt(t.total)} server requests`), delta(t.ai, p.ai)),
      verifCard,
    ),
  );

  v.append(
    h(
      'div',
      { class: 'grid tiles', style: { marginBottom: '16px' } },
      tile('Spoofed bot claims', t.spoofed, delta(t.spoofed, p.spoofed, 'down'), 'Requests naming a known AI bot from an address its vendor does not use'),
      tile('Undeclared AI requests', t.undeclared, delta(t.undeclared, p.undeclared, 'down'), 'Requests from an AI vendor’s published IPs that did not identify as a bot'),
      tile('robots.txt violations', t.violations, delta(t.violations, p.violations, 'down'), 'Requests to paths your saved robots.txt disallows for that bot'),
      tile('AI referral visits', t.referrals, delta(t.referrals, p.referrals, 'up'), 'People who clicked through from ChatGPT, Perplexity, Claude, Gemini, Copilot…'),
      tile('Likely agent sessions', t.agentSessions, delta(t.agentSessions, p.agentSessions), 'Browser sessions the detection script scored as an AI agent'),
      tile('Markdown requests', t.markdown, delta(t.markdown, p.markdown), 'AI requests that asked for text/markdown'),
    ),
  );

  // Daily stacked columns
  const buckets = dailyBuckets(d);
  const chartBox = h('div');
  let asTable = false;
  const toggle = h('button', { class: 'btn small', onclick: () => { asTable = !asTable; draw(); } }, 'Table');
  const present = SERIES.filter((s) => d.daily.some((r) => r.purpose === s.key));
  const series = present.length ? present : SERIES.slice(0, 4);
  function draw() {
    toggle.textContent = asTable ? 'Chart' : 'Table';
    chartBox.replaceChildren();
    if (asTable) chartBox.append(bucketTable(buckets, series));
    else {
      const c = h('div');
      chartBox.append(legend(series), c);
      requestAnimationFrame(() => stackedColumns(c, { buckets, series }));
    }
  }
  v.append(
    h(
      'section',
      { class: 'card', style: { marginBottom: '16px' } },
      h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'AI requests per day, by purpose'), h('p', { class: 'sub' }, 'Days in UTC. Hover a column for the breakdown.')), toggle),
      chartBox,
    ),
  );
  draw();

  // Companies + pages
  const companies = d.companies.slice(0, 10);
  const pages = d.pages.slice(0, 10);
  v.append(
    h(
      'div',
      { class: 'grid two' },
      card(
        'AI requests by company',
        'Top 10 in this period.',
        companies.length
          ? hbars(
              companies.map((c) => ({
                label: c.company,
                value: c.n,
                tip: `<div class="t-title">${escapeHtml(c.company)}</div>${SERIES.filter((s) => c[s.key.replace('-', '_')]).map((s) => `<div class="t-row"><span><i style="--c:var(${s.color})"></i>${s.label}</span><span>${fmt(c[s.key.replace('-', '_')])}</span></div>`).join('')}${c.undeclared ? `<div class="t-row"><span>Undeclared</span><span>${fmt(c.undeclared)}</span></div>` : ''}`,
              })),
            )
          : h('p', { class: 'empty' }, 'No AI requests yet.'),
      ),
      card('Most-crawled pages', 'Pages AI bots and agents requested most.', pages.length ? hbars(pages.map((p) => ({ label: p.page, value: p.n })), { color: '--s1' }) : h('p', { class: 'empty' }, 'No AI requests yet.')),
    ),
  );
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// ---------- Bots ----------

function renderBots(v, d) {
  v.append(head('Bots', 'Every AI crawler, fetcher and agent seen in this period. Click a row to see its requests.'));
  v.append(
    card(
      null,
      null,
      table(
        [
          { label: 'Bot', render: (r) => h('b', {}, r.bot_name || r.bot_id) },
          { label: 'Company', key: 'company' },
          { label: 'Purpose', render: (r) => purposeCell(r.bot_id.startsWith('undeclared:') ? 'undeclared' : r.purpose) },
          { label: 'Requests', key: 'n', num: true },
          { label: 'Verified', key: 'verified', num: true },
          { label: 'Spoofed', key: 'spoofed', num: true },
          { label: 'Unverifiable', key: 'unverifiable', num: true },
          { label: 'robots.txt violations', key: 'violations', num: true },
          { label: 'Markdown', key: 'markdown', num: true },
          { label: 'Last seen', render: (r) => timeAgo(r.last), muted: true },
        ],
        d.bots,
        {
          onRow: (r) => {
            state.hitFilter = { kind: 'ai', verification: '', bot: state.hitFilter.bot === r.bot_id ? '' : r.bot_id };
            render();
          },
          selected: (r) => r.bot_id === state.hitFilter.bot,
          empty: 'No AI bots seen in this period.',
        },
      ),
    ),
  );
  v.append(h('div', { style: { height: '16px' } }), hitLog());
}

function hitLog() {
  const f = state.hitFilter;
  const box = h('div', {}, h('p', { class: 'empty' }, 'Loading…'));
  const kind = h('select', { onchange: (e) => { f.kind = e.target.value; refresh(); } },
    [['', 'All requests'], ['ai', 'AI bots & agents'], ['bot', 'Other bots'], ['human', 'Browsers']].map(([val, l]) => h('option', { value: val, selected: f.kind === val }, l)));
  const verif = h('select', { onchange: (e) => { f.verification = e.target.value; refresh(); } },
    [['', 'Any verification'], ['verified', 'Verified'], ['spoofed', 'Spoofed'], ['unverifiable', 'Unverifiable']].map(([val, l]) => h('option', { value: val, selected: f.verification === val }, l)));
  const botLabel = f.bot ? h('span', { class: 'badge' }, f.bot, ' ', h('button', { class: 'icon-btn', style: { padding: '0 2px' }, 'aria-label': 'Clear bot filter', onclick: () => { f.bot = ''; render(); } }, '×')) : null;

  async function refresh() {
    const q = new URLSearchParams({ site: state.siteId, days: state.days, kind: f.kind, verification: f.verification, bot: f.bot, limit: 300 });
    let rows;
    try {
      rows = await api('/api/hits?' + q);
    } catch (e) {
      if (!(e instanceof AuthError)) box.replaceChildren(h('p', { class: 'empty' }, e.message));
      return;
    }
    box.replaceChildren(
      table(
        [
          { label: 'Time', render: (r) => dateTime(r.ts), muted: true },
          { label: 'Who', render: (r) => (r.kind === 'ai' ? h('b', {}, r.bot_name) : r.kind === 'bot' ? 'Other bot' : r.referral ? `Browser (from ${r.referral})` : 'Browser') },
          { label: 'Check', render: (r) => (r.kind === 'ai' ? statusPill(VERIF, r.verification, METHOD[r.method_used] || r.note) : '') },
          { label: 'Request', render: (r) => h('span', { class: 'mono' }, `${r.method} ${r.path}`, r.status ? h('span', { class: 'muted' }, ` → ${r.status}`) : null) },
          { label: 'IP', render: (r) => h('span', { class: 'mono' }, r.ip || '—') },
          { label: 'User agent · note', render: (r) => h('div', {}, h('div', { class: 'ua' }, r.ua), r.note ? h('div', { class: 'muted', style: { fontSize: '12px' } }, r.note) : null) },
        ],
        rows,
        { empty: 'No requests match these filters.' },
      ),
    );
  }
  refresh();
  return card('Recent requests', 'Newest first, up to 300.', h('div', { class: 'row-flex', style: { marginBottom: '10px' } }, kind, verif, botLabel), box);
}

// ---------- Spoofs ----------

function renderSpoofs(v, d) {
  const t = d.totals;
  v.append(head('Spoofs & stealth', `${fmt(t.spoofed)} requests claimed to be a known AI bot but came from somewhere its vendor doesn’t crawl from. ${fmt(t.undeclared)} came from AI vendors’ published IPs without saying so.`));
  v.append(
    card(
      'Fake AI bots',
      'The user agent names a bot whose vendor publishes IP ranges or DNS names, and this request matched neither. Common sources: scrapers borrowing GPTBot or Googlebot to get past blocks.',
      table(
        [
          { label: 'Claimed to be', render: (r) => h('b', {}, r.bot_name) },
          { label: 'From IP', render: (r) => h('span', { class: 'mono' }, r.ip || '—') },
          { label: 'ASN', key: 'asn', muted: true },
          { label: 'User agent', render: (r) => h('div', { class: 'ua' }, r.ua) },
          { label: 'Why flagged', key: 'note', muted: true },
          { label: 'Requests', key: 'n', num: true },
          { label: 'Last seen', render: (r) => timeAgo(r.last), muted: true },
        ],
        d.spoofs,
        { empty: 'No spoofed bot claims in this period.' },
      ),
    ),
    h('div', { style: { height: '16px' } }),
    card(
      'Undeclared AI traffic',
      'Requests from an IP inside an AI company’s own published ranges that used a browser-like user agent. This is the pattern Cloudflare reported for Perplexity in Aug 2025.',
      table(
        [
          { label: 'IP owner', render: (r) => h('b', {}, r.company) },
          { label: 'Network', render: (r) => h('span', { class: 'mono' }, r.network) },
          { label: 'Distinct IPs', key: 'ips', num: true },
          { label: 'User agent', render: (r) => h('div', { class: 'ua' }, r.ua || '(none)') },
          { label: 'Requests', key: 'n', num: true },
          { label: 'First seen', render: (r) => timeAgo(r.first), muted: true },
          { label: 'Last seen', render: (r) => timeAgo(r.last), muted: true },
        ],
        d.undeclared,
        { empty: 'No undeclared AI traffic in this period.' },
      ),
    ),
  );
}

// ---------- Pages ----------

function renderPages(v, d) {
  v.append(head('Pages', 'What AI systems read on your site, and which pages send people back.'));
  v.append(
    card(
      null,
      null,
      table(
        [
          { label: 'Page', render: (r) => h('span', { class: 'mono' }, r.page) },
          { label: 'AI requests', key: 'n', num: true },
          {
            label: 'Purpose mix',
            render: (r) => thinBar(SERIES.filter((s) => s.key !== 'undeclared').map((s) => ({ label: s.label, color: s.color, value: r[s.key.replace('-', '_')] || 0 }))),
          },
          { label: 'Markdown', key: 'markdown', num: true },
          { label: 'Errors to AI', key: 'errors', num: true },
          { label: 'AI referral visits', key: 'referrals', num: true },
        ],
        d.pages,
        { empty: 'No AI requests in this period.' },
      ),
    ),
  );
}

// ---------- Referrals ----------

function renderReferrals(v, d) {
  const r = d.referrals;
  v.append(head('AI referrals', `${fmt(d.totals.referrals)} visits from people who clicked a link in an AI assistant.`));
  const ratio = d.companies.filter((c) => c.training + c.search + c.other > 0 || c.referrals > 0);
  v.append(
    h(
      'div',
      { class: 'grid two', style: { marginBottom: '16px' } },
      card(
        'Visits by assistant',
        'Detected from the referrer or utm_source. ChatGPT Atlas strips the referrer, so some of its visits land in Direct.',
        r.bySource.length ? hbars(r.bySource.map((s) => ({ label: s.name, value: s.n })), { color: '--s3' }) : h('p', { class: 'empty' }, 'No AI referral visits yet.'),
      ),
      card(
        'Crawls per referred visit',
        'How many pages each company’s crawlers fetched for every person it sent you. Lower is a better trade.',
        table(
          [
            { label: 'Company', render: (c) => h('b', {}, c.company) },
            { label: 'Crawls', render: (c) => c.training + c.search + c.other, num: true },
            { label: 'Referred visits', key: 'referrals', num: true },
            { label: 'Crawls per visit', render: (c) => (c.crawls_per_referral === null ? '—' : fmt(c.crawls_per_referral)), num: true },
          ],
          ratio,
          { empty: 'No data yet.' },
        ),
      ),
    ),
    card(
      'Landing pages',
      'Where AI-referred visitors arrive.',
      table(
        [
          { label: 'Page', render: (x) => h('span', { class: 'mono' }, x.page) },
          { label: 'From', key: 'name' },
          { label: 'Visits', key: 'n', num: true },
        ],
        r.landing,
        { empty: 'No AI referral visits yet.' },
      ),
    ),
  );
}

// ---------- Sessions ----------

function renderSessions(v) {
  v.append(head('Agent sessions', 'Browser sessions scored by the detection script. Agent browsers run JavaScript, so behaviour gives them away: clicks without mouse movement, fields filled without keystrokes, page-sized scroll jumps.'));
  const box = h('div', {}, h('p', { class: 'empty' }, 'Loading…'));
  const filters = h(
    'div',
    { class: 'seg', role: 'group', 'aria-label': 'Filter sessions' },
    [['', 'All'], ['agent', 'Likely agent'], ['suspicious', 'Suspicious'], ['human', 'Human'], ['passive', 'No interaction']].map(([val, l]) =>
      h('button', { 'aria-pressed': String(state.sessionFilter === val), onclick: () => { state.sessionFilter = val; render(); } }, l),
    ),
  );
  v.append(card(null, null, h('div', { style: { marginBottom: '12px' } }, filters), box));

  const open = new Set();
  api(`/api/sessions?site=${state.siteId}&days=${state.days}&label=${state.sessionFilter}`)
    .then((rows) => {
      if (!rows.length) {
        box.replaceChildren(
          h('p', { class: 'empty' }, 'No sessions yet. Add the detection script from the ', h('a', { href: '#setup' }, 'Setup tab'), ' to your pages.'),
        );
        return;
      }
      const tbody = h('tbody');
      const draw = () => {
        tbody.replaceChildren();
        for (const s of rows) {
          const color = s.score >= 0.7 ? '--serious' : s.score >= 0.4 ? '--warning' : '--good';
          tbody.append(
            h(
              'tr',
              { class: 'clickable', onclick: () => { open.has(s.sid) ? open.delete(s.sid) : open.add(s.sid); draw(); } },
              h('td', { class: 'muted' }, timeAgo(s.last)),
              h('td', {}, h('span', { class: 'meter' }, h('span', { class: 'track' }, h('span', { class: 'fill', style: { width: `${s.score * 100}%`, '--c': `var(${color})` } })), s.score.toFixed(2))),
              h('td', {}, statusPill(VERDICT, s.label)),
              h('td', { title: s.ua }, shortUa(s.ua)),
              h('td', {}, h('span', { class: 'mono' }, s.landing)),
              h('td', { class: 'num' }, fmt(s.pages)),
              h('td', { class: 'num' }, duration(s.duration)),
              h('td', {}, s.referral || h('span', { class: 'muted' }, '—')),
              h('td', { class: 'num' }, fmt(s.actions.length)),
            ),
          );
          if (open.has(s.sid)) tbody.append(h('tr', {}, h('td', { colspan: 9 }, sessionDetails(s))));
        }
      };
      draw();
      box.replaceChildren(
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            {},
            h('thead', {}, h('tr', {}, ['Last seen', 'Agent score', 'Verdict', 'Browser', 'Landing page', 'Pages', 'Time on site', 'From', 'Actions'].map((l, i) => h('th', { class: i >= 5 && i !== 7 ? 'num' : '' }, l)))),
            tbody,
          ),
        ),
      );
    })
    .catch((e) => {
      if (!(e instanceof AuthError)) box.replaceChildren(h('p', { class: 'empty' }, e.message));
    });
}

function sessionDetails(s) {
  const sig = s.signals.sig || {};
  const env = s.signals.env || {};
  const facts = [
    ['Mouse moves', sig.mm], ['Clicks', sig.clicks], ['Clicks with no mouse movement', sig.clicksNoMove], ['Synthetic events', sig.untrusted],
    ['Keystrokes', sig.keys], ['Fields filled without typing', sig.inputsNoKey], ['Pastes', sig.pastes], ['Scroll events', sig.scrolls],
    ['Scroll jumps', sig.scrollJumps], ['Wheel events', sig.wheels], ['Touches', sig.touches],
  ];
  return h(
    'div',
    { class: 'details' },
    h('div', { class: 'grid two' },
      h('div', {},
        h('b', {}, 'Why this score'),
        s.reasons.length ? h('ul', {}, s.reasons.map((r) => h('li', {}, r))) : h('p', { class: 'muted' }, 'No agent signals.'),
        h('b', {}, 'What the visitor did'),
        s.actions.length
          ? h('ul', {}, s.actions.map((a) => h('li', {}, h('span', { class: 'muted' }, new Date(a.ts).toLocaleTimeString('en-GB') + ' '), `${a.t}: `, h('b', {}, a.l), a.p ? h('span', { class: 'muted mono' }, ' ' + JSON.stringify(a.p)) : null)))
          : h('p', { class: 'muted' }, 'No tracked actions.'),
      ),
      h('div', {},
        h('b', {}, 'Signals'),
        h('table', {}, h('tbody', {}, facts.map(([k, val]) => h('tr', {}, h('td', { class: 'muted' }, k), h('td', { class: 'num' }, fmt(val || 0)))))),
        h('p', { class: 'muted', style: { fontSize: '12px' } }, `webdriver: ${env.webdriver ? 'yes' : 'no'} · headless: ${env.headless ? 'yes' : 'no'} · languages: ${env.languages ?? '?'} · screen: ${env.screen || '?'}${env.automation?.length ? ' · automation: ' + env.automation.join(', ') : ''}`),
        h('p', { class: 'ua' }, s.ua),
      ),
    ),
  );
}

// ---------- robots.txt ----------

const DEFAULT_POLICY = { purposes: { training: 'block', search: 'allow', 'user-fetch': 'allow', agent: 'allow', other: 'allow' }, overrides: {}, disallowPaths: [], sitemap: '', usageToken: true };

async function ensureRegistry() {
  if (!state.registry) state.registry = await api('/api/registry');
  return state.registry;
}

function renderRobots(v, d) {
  const s = site();
  v.append(head('robots.txt', 'Choose which AI systems may crawl, then save. Saved rules are what compliance is checked against.'));
  const policy = structuredClone(s.robots_policy || DEFAULT_POLICY);
  policy.purposes = { ...DEFAULT_POLICY.purposes, ...policy.purposes };
  const preview = h('pre', { class: 'code wrap' }, '…');
  let previewText = '';
  let timer;
  const update = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const r = await api('/api/robots/preview', { method: 'POST', json: { policy } });
      previewText = r.text;
      preview.textContent = r.text;
    }, 120);
  };

  const purposeRows = Object.keys(DEFAULT_POLICY.purposes).map((k) => {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': `${PURPOSE[k].label} crawlers` },
      ['allow', 'block'].map((val) =>
        h('button', {
          'aria-pressed': String(policy.purposes[k] === val),
          onclick: (e) => {
            policy.purposes[k] = val;
            for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
            update();
          },
        }, val === 'allow' ? 'Allow' : 'Block'),
      ),
    );
    return h('div', { class: 'choice' }, h('div', {}, purposeCell(k), h('div', { class: 'desc' }, PURPOSE_DESC[k])), seg);
  });

  const overridesBox = h('div', {}, h('p', { class: 'muted' }, 'Loading bots…'));
  ensureRegistry().then((reg) => {
    const bots = reg.bots.filter((b) => b.robotsToken);
    overridesBox.replaceChildren(
      table(
        [
          { label: 'Bot', render: (b) => h('span', {}, h('b', {}, b.robotsToken), ' ', h('span', { class: 'muted' }, b.company)) },
          { label: 'Purpose', render: (b) => purposeCell(b.purpose) },
          {
            label: 'Rule',
            render: (b) =>
              h('select', { onchange: (e) => { if (e.target.value) policy.overrides[b.id] = e.target.value; else delete policy.overrides[b.id]; update(); } },
                [['', 'Follow purpose'], ['allow', 'Always allow'], ['block', 'Always block']].map(([val, l]) => h('option', { value: val, selected: (policy.overrides[b.id] || '') === val }, l))),
          },
        ],
        bots,
      ),
    );
  });

  const paths = h('textarea', { rows: 3, placeholder: '/admin\n/checkout', oninput: (e) => { policy.disallowPaths = e.target.value.split('\n'); update(); } }, (policy.disallowPaths || []).join('\n'));
  const sitemap = h('input', { type: 'url', placeholder: 'https://example.com/sitemap.xml', value: policy.sitemap || '', oninput: (e) => { policy.sitemap = e.target.value; update(); } });
  const usage = h('input', { type: 'checkbox', id: 'usage', checked: policy.usageToken !== false, onchange: (e) => { policy.usageToken = e.target.checked; update(); } });

  const save = async (body, msg) => {
    const updated = await api(`/api/sites/${s.id}/robots`, { method: 'PUT', json: body });
    Object.assign(s, updated);
    toast(msg);
    await load();
  };

  const robotsUrl = `${location.origin}/r/${s.key}/robots.txt`;
  v.append(
    h(
      'div',
      { class: 'grid two', style: { marginBottom: '16px' } },
      card(
        'Policy',
        null,
        ...purposeRows,
        h('details', { style: { margin: '12px 0' } }, h('summary', {}, 'Per-bot overrides'), overridesBox),
        h('div', { class: 'field' }, h('label', {}, 'Paths no crawler may fetch (one per line)'), paths),
        h('div', { class: 'field' }, h('label', {}, 'Sitemap URL'), sitemap),
        h('label', { class: 'check-label', for: 'usage' }, usage, h('span', {}, 'When training is blocked, also add the shared ', h('code', {}, '__usage_ai-training'), ' token (honoured by Google and Bing from early 2027)')),
      ),
      card(
        'Generated robots.txt',
        null,
        preview,
        h('div', { class: 'row-flex', style: { marginTop: '12px' } },
          h('button', { class: 'btn primary', onclick: () => save({ policy }, 'Saved. Compliance now checks against these rules.') }, 'Save as this site’s robots.txt'),
          h('button', { class: 'btn', onclick: () => copy(previewText) }, 'Copy'),
        ),
        h('p', { class: 'muted', style: { fontSize: '12.5px' } }, 'Publish it at your site’s /robots.txt. Once saved it is also served at ', h('a', { href: robotsUrl, target: '_blank', rel: 'noopener' }, robotsUrl), ', so a Worker or proxy can pass it through.'),
      ),
    ),
  );
  update();

  const existing = h('textarea', { rows: 8, placeholder: 'User-agent: *\nDisallow: /admin' }, s.robots_text || '');
  v.append(
    h('div', { class: 'grid two' },
      card('Already have a robots.txt?', 'Paste it here to check compliance against your current rules instead.', existing,
        h('div', { class: 'row-flex', style: { marginTop: '10px' } }, h('button', { class: 'btn', onclick: () => save({ text: existing.value }, 'Saved your robots.txt.') }, 'Save pasted robots.txt'))),
      card(
        'Compliance',
        s.robots_text ? 'Requests by real (or unverifiable) bots to paths your saved robots.txt disallows for them. Spoofed requests are left out so no vendor is blamed for an impostor.' : 'Save a robots.txt to start checking compliance. Only requests after saving are checked.',
        table(
          [
            { label: 'Bot', render: (r) => h('b', {}, r.bot_name) },
            { label: 'Company', key: 'company' },
            { label: 'Check', render: (r) => statusPill(VERIF, r.verification) },
            { label: 'Disallowed requests', key: 'n', num: true },
            { label: 'Pages', key: 'pages', num: true },
            { label: 'Most-hit page', render: (r) => h('span', { class: 'mono' }, r.top_page || '') },
            { label: 'Last seen', render: (r) => timeAgo(r.last), muted: true },
          ],
          d.compliance,
          { empty: s.robots_text ? 'No violations in this period.' : 'No rules saved yet.' },
        ),
      ),
    ),
  );
}

// ---------- Setup ----------

function renderSetup(v, d) {
  const s = site();
  v.append(head('Setup', 'Connect a site, install a collector, and manage the bot registry.'));

  // Sites
  const name = h('input', { type: 'text', placeholder: 'Site name', required: true });
  const domain = h('input', { type: 'text', placeholder: 'example.com (optional)' });
  const sitesCard = card(
    'Sites',
    'Each site has its own key. The detection script only accepts beacons from the site’s domain and its subdomains.',
    table(
      [
        { label: 'Name', render: (x) => h('b', {}, x.name, x.demo ? h('span', { class: 'badge demo', style: { marginLeft: '6px' } }, 'Demo data') : null) },
        { label: 'Domain', key: 'domain', muted: true },
        { label: 'Site key', render: (x) => h('span', { class: 'row-flex' }, h('code', {}, x.key), h('button', { class: 'btn small', onclick: () => copy(x.key) }, 'Copy')) },
        { label: 'Created', render: (x) => timeAgo(x.created), muted: true },
        {
          label: '',
          render: (x) =>
            h('button', {
              class: 'btn small danger',
              onclick: async () => {
                if (!confirm(`Delete "${x.name}" and all of its data? This cannot be undone.`)) return;
                await api(`/api/sites/${x.id}`, { method: 'DELETE' });
                toast('Site deleted');
                if (state.siteId === x.id) state.siteId = '';
                init();
              },
            }, 'Delete'),
        },
      ],
      state.sites,
    ),
    h('form', {
      class: 'row-flex',
      style: { marginTop: '12px' },
      onsubmit: async (e) => {
        e.preventDefault();
        const created = await api('/api/sites', { method: 'POST', json: { name: name.value, domain: domain.value } });
        state.siteId = created.id;
        localStorage.setItem('aa_site', created.id);
        toast('Site created');
        init();
      },
    }, name, domain, h('button', { class: 'btn primary', type: 'submit' }, 'Add site')),
  );
  v.append(sitesCard, h('div', { style: { height: '16px' } }));
  if (!s) return;

  // Snippets
  const snipBox = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  v.append(card(`Install on ${s.name}`, 'Pick where your site runs. Collectors report every request server-side, which is the only way to see crawlers, since they never run JavaScript.', snipBox), h('div', { style: { height: '16px' } }));
  api(`/api/sites/${s.id}/snippets`).then((list) => {
    let active = list[0].id;
    const draw = () => {
      const sn = list.find((x) => x.id === active);
      snipBox.replaceChildren(
        h('div', { class: 'seg', style: { marginBottom: '12px' } }, list.map((x) => h('button', { 'aria-pressed': String(x.id === active), onclick: () => { active = x.id; draw(); } }, x.title))),
        h('p', { class: 'muted' }, sn.note),
        h('pre', { class: 'code' }, sn.code),
        h('div', { class: 'row-flex', style: { marginTop: '10px' } }, h('button', { class: 'btn', onclick: () => copy(sn.code) }, 'Copy code')),
      );
    };
    draw();
  });

  // Log upload
  const file = h('input', { type: 'file', accept: '.log,.txt,text/plain' });
  const result = h('span', { class: 'muted' });
  v.append(
    h('div', { class: 'grid two', style: { marginBottom: '16px' } },
      card('Upload an access log', 'nginx or Apache “combined” format, up to 50 MB. Each line is verified and classified just like live traffic.',
        h('div', { class: 'row-flex' }, file,
          h('button', {
            class: 'btn primary',
            onclick: async () => {
              if (!file.files[0]) return toast('Choose a log file first');
              result.textContent = 'Importing…';
              try {
                // Send in ~2 MB pieces: hosted functions (Vercel) reject request bodies over 4.5 MB.
                const lines = (await file.files[0].text()).split(/\r?\n/);
                let accepted = 0;
                let skipped = 0;
                let chunk = [];
                let size = 0;
                const flush = async () => {
                  if (!chunk.length) return;
                  const r = await api(`/api/import?site=${s.id}`, { method: 'POST', body: chunk.join('\n'), headers: { 'content-type': 'text/plain' } });
                  accepted += r.accepted;
                  skipped += r.skipped;
                  chunk = [];
                  size = 0;
                  result.textContent = `Importing… ${fmt(accepted)} requests so far`;
                };
                for (const line of lines) {
                  chunk.push(line);
                  size += line.length + 1;
                  if (size > 2_000_000) await flush();
                }
                await flush();
                result.textContent = `Imported ${fmt(accepted)} requests${skipped ? `, skipped ${fmt(skipped)} unreadable lines` : ''}.`;
                load();
              } catch (e) {
                result.textContent = e.message;
              }
            },
          }, 'Import')),
        h('p', {}, result)),
      registryCard(d),
    ),
  );

  // Registry
  const regBox = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  v.append(card('Known AI bots', 'From the vendor table in the research doc. Edit src/registry.js to add bots.', regBox));
  ensureRegistry().then((reg) => {
    regBox.replaceChildren(
      table(
        [
          { label: 'Bot', render: (b) => h('b', {}, b.name, b.control ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'robots.txt token only') : null) },
          { label: 'Company', key: 'company' },
          { label: 'Purpose', render: (b) => purposeCell(b.purpose) },
          { label: 'Follows robots.txt', render: (b) => ({ yes: 'Yes', partial: 'Partly', no: 'Generally not', unknown: 'Not stated' })[b.robots] },
          {
            label: 'Verified by',
            render: (b) => {
              const m = [];
              if (b.verify.ip.length) m.push('IP list');
              if (b.verify.rdns.length) m.push('reverse DNS (' + b.verify.rdns.join(', ') + ')');
              if (b.verify.wba.length) m.push('Web Bot Auth');
              return m.length ? m.join(' · ') : h('span', { class: 'muted' }, 'No method published');
            },
          },
        ],
        reg.bots,
      ),
    );
  });
}

function registryCard(d) {
  const list = d?.registry || [];
  const btn = h('button', {
    class: 'btn',
    onclick: async () => {
      btn.disabled = true;
      btn.textContent = 'Refreshing…';
      try {
        await api('/api/registry/refresh', { method: 'POST' });
        toast('Vendor IP lists refreshed');
        state.registry = null;
        await load();
      } catch (e) {
        if (!(e instanceof AuthError)) toast(e.message);
        btn.disabled = false;
        btn.textContent = 'Refresh now';
      }
    },
  }, 'Refresh now');
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Vendor IP lists'), h('p', { class: 'sub' }, `Refreshed every 24 hours. The last good copy is kept if a download fails. Data is stored in ${d?.storage || 'the database'}.`)), btn),
    d?.dns
      ? h('p', {}, d.dns.healthy
          ? h('span', { class: 'status good' }, `Reverse DNS working (${d.dns.mode})`)
          : h('span', { class: 'status critical' }, 'Reverse DNS not working: Amazonbot and other DNS-verified bots will show as unverifiable. Set DNS_SERVERS.'))
      : null,
    table(
      [
        { label: 'List', render: (r) => h('span', {}, h('b', {}, r.company), ' ', h('span', { class: 'muted mono' }, r.id)) },
        { label: 'Ranges', key: 'count', num: true },
        { label: 'Status', render: (r) => (r.loaded ? h('span', { class: 'status good', title: r.error || '' }, r.error ? 'Loaded (last refresh failed)' : 'Loaded') : h('span', { class: 'status critical', title: r.error || '' }, r.error || 'Not loaded')) },
        { label: 'Fetched', render: (r) => timeAgo(r.fetched), muted: true },
      ],
      list,
    ),
  );
}

// ---------- boot ----------

async function init() {
  try {
    state.sites = await api('/api/sites');
  } catch (e) {
    if (!(e instanceof AuthError)) $('#view').replaceChildren(h('p', { class: 'empty' }, 'Could not reach the server: ' + e.message));
    return;
  }
  if (!state.sites.find((s) => s.id === state.siteId)) state.siteId = state.sites[0]?.id || '';
  if (!state.siteId) {
    state.tab = 'setup';
    state.data = null;
    render();
    return;
  }
  localStorage.setItem('aa_site', state.siteId);
  renderShell();
  try {
    await load();
  } catch (e) {
    if (!(e instanceof AuthError)) $('#view').replaceChildren(h('p', { class: 'empty' }, e.message));
  }
}

$('#site').addEventListener('change', (e) => {
  state.siteId = e.target.value;
  localStorage.setItem('aa_site', state.siteId);
  state.hitFilter.bot = '';
  state.data = null;
  render();
  load();
});
$('#range').addEventListener('click', (e) => {
  const days = Number(e.target.dataset?.days);
  if (!days) return;
  state.days = days;
  localStorage.setItem('aa_days', String(days));
  load();
});
$('#theme').addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === 'dark'
    : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'light' : 'dark';
  localStorage.setItem('aa_theme', document.documentElement.dataset.theme);
  if (state.tab === 'overview') render();
});
window.addEventListener('hashchange', () => {
  state.tab = location.hash.slice(1) || 'overview';
  render();
});
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state.tab === 'overview' && state.data && render(), 150);
});
document.addEventListener('scroll', hideTip, { passive: true });

const savedTheme = localStorage.getItem('aa_theme');
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
init();
// Keep the view fresh while open. Every 5 minutes: each refresh is a set of aggregate queries,
// which a hosted database such as Turso bills by rows read.
setInterval(() => {
  if (document.visibilityState === 'visible' && state.siteId && ['overview', 'bots', 'spoofs', 'pages', 'referrals'].includes(state.tab)) load().catch(() => {});
}, 300000);
