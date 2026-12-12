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
    } else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === undefined || kid === null || kid === false) continue;
    el.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// One stroke icon set, drawn from static path data only.
const ICONS = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.2 9.2a3 3 0 0 1 5.6 1c0 2-2.8 2.6-2.8 2.6M12 16.5h.01"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  up: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  down: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  right: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  hidden: '<path d="M9.9 4.2A10.7 10.7 0 0 1 12 4c7 0 10 8 10 8a13 13 0 0 1-1.7 2.7M6.6 6.6A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.4-1.6M2 2l20 20"/>',
  click: '<path d="M4 4l7 16 2.5-6.5L20 11z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  // Navigation
  'nav-overview': '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  'nav-questions': '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M9.8 8.2a2.3 2.3 0 0 1 4.4.8c0 1.5-2.2 2-2.2 2M12 13.6h.01"/>',
  'nav-citations': '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  'nav-referrals': '<path d="M7 17 17 7M8 7h9v9"/>',
  'nav-register': '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M8 11h8M8 15h5"/>',
  'nav-journeys': '<circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/><path d="M8.5 19H17a3.5 3.5 0 0 0 0-7H7a3.5 3.5 0 0 1 0-7h8.5"/>',
  'nav-impostors': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM12 8v4M12 16h.01"/>',
  'nav-sessions': '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  'nav-pages': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5"/>',
  'nav-robots': '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 4v4M9 13v2M15 13v2M2 14h2M20 14h2"/>',
  'nav-setup': '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
};
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'icon');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] || '';
  return s;
}

const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '0%');
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const timeOnly = (ts) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const dayOnly = (ts) => new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const dateTime = (ts) => new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** "14:02" today, "Yesterday", or "3 Dec". */
function when(ts) {
  if (!ts) return '–';
  const now = Date.now();
  if (sameDay(ts, now)) return timeOnly(ts);
  if (sameDay(ts, now - DAY)) return 'Yesterday';
  return dayOnly(ts);
}
function timeAgo(ts) {
  if (!ts) return '–';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  const d = Math.round(s / 8640) / 10;
  return `${d} day${d === 1 ? '' : 's'}`;
}

function toast(msg) {
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2400);
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    toast('Copy failed: select the text and copy it yourself');
  }
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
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

// ---------- vocabulary ----------

const SERIES = [
  { key: 'training', label: 'Training', color: '--s1' },
  { key: 'search', label: 'Search index', color: '--s2' },
  { key: 'user-fetch', label: 'Live fetch', color: '--s3' },
  { key: 'agent', label: 'Agent', color: '--s4' },
  { key: 'other', label: 'Other', color: '--s5' },
  { key: 'undeclared', label: 'Undeclared', color: '--s6' },
];
const PURPOSE = Object.fromEntries(SERIES.map((s) => [s.key, s]));
const STAMP = { training: 'Training', search: 'Search index', 'user-fetch': 'User question', agent: 'Acting for user', other: 'Other', undeclared: 'Undeclared' };
const PURPOSE_DESC = {
  training: 'Crawlers collecting pages to train models (GPTBot, ClaudeBot, CCBot, Google-Extended…)',
  search: 'Indexers behind AI search answers and citations (OAI-SearchBot, Claude-SearchBot, PerplexityBot…)',
  'user-fetch': 'Fetches made live because a person asked an assistant something (ChatGPT-User, Claude-User…)',
  agent: 'Browsers acting for a person, clicking and filling forms (ChatGPT agent, Google-Agent…)',
  other: 'Other AI-company crawlers (GoogleOther, OAI-AdsBot, Vertex AI…)',
};
const METHOD = { ip: 'IP list', rdns: 'Reverse DNS', signature: 'Signature' };
const VERDICT = {
  agent: { cls: 'serious', icon: 'alert', label: 'Likely agent' },
  suspicious: { cls: 'warning', icon: 'help', label: 'Suspicious' },
  human: { cls: 'good', icon: 'check', label: 'Human' },
  passive: { cls: 'neutral', icon: null, label: 'No interaction' },
};

/** The purpose-of-visit stamp. */
const stamp = (purpose, undeclared) => h('span', { class: 'stamp', title: PURPOSE_DESC[purpose] || '' }, undeclared ? STAMP.undeclared : STAMP[purpose] || purpose || 'Unknown');

/** The ID check: what verifying the visitor's claim found. */
function idCheck(verification, method, undeclared) {
  if (undeclared) return h('span', { class: 'idcheck critical', title: 'From an AI company’s published IPs, but the user agent claims to be a browser' }, icon('hidden'), 'Hidden bot');
  if (verification === 'verified') return h('span', { class: 'idcheck good', title: 'Checked against the vendor’s published list' }, icon('check'), 'Verified', method && METHOD[method] ? h('small', {}, METHOD[method]) : null);
  if (verification === 'spoofed') return h('span', { class: 'idcheck critical', title: 'Claims to be this bot, but comes from an address its vendor does not use' }, icon('x'), 'Spoofed');
  if (verification === 'unverifiable') return h('span', { class: 'idcheck warning', title: 'The vendor publishes no way to check this bot' }, icon('help'), 'No check', h('small', {}, 'published'));
  return h('span', { class: 'idcheck neutral' }, '–');
}
const pill = (cls, iconName, ...text) => h('span', { class: `pill ${cls}` }, iconName ? icon(iconName) : null, ...text);
const swatch = (p) => h('i', { class: 'swatch', style: { '--c': `var(${(PURPOSE[p] || { color: '--axis' }).color})` } });

/** Pages read in order, as stops on a route. */
function route(stops, { limit = 10 } = {}) {
  const el = h('div', { class: 'route' });
  const draw = (all) => {
    el.replaceChildren();
    const shown = all ? stops : stops.slice(0, limit);
    shown.forEach((s, i) => {
      if (i) el.append(h('span', { class: 'hop', 'aria-hidden': 'true' }));
      const st = typeof s === 'string' ? { page: s } : s;
      el.append(h('span', { class: `stop ${st.cls || ''}`, title: st.title || st.page }, st.icon ? icon(st.icon) : null, st.page));
    });
    if (!all && stops.length > limit) {
      el.append(h('button', { class: 'btn ghost small more', onclick: () => draw(true) }, `+${stops.length - limit} more`));
    }
  };
  draw(false);
  return el;
}

// ---------- state & API ----------

const NAV = [
  { group: 'AI visibility', items: [
    ['overview', 'Overview'],
    ['questions', 'Questions', (d) => d.visibility.totals.questions],
    ['citations', 'Citations', (d) => d.visibility.totals.matched],
    ['referrals', 'AI referrals', (d) => d.totals.referrals],
  ] },
  { group: 'Visitors', items: [
    ['register', 'Register', (d) => d.bots.length],
    ['journeys', 'Journeys'],
    ['impostors', 'Impostors', (d) => d.totals.spoofed + d.totals.undeclared, true],
    ['sessions', 'Agent sessions', (d) => d.totals.agentSessions],
  ] },
  { group: 'Site', items: [
    ['pages', 'Pages'],
    ['robots', 'robots.txt'],
    ['setup', 'Setup'],
  ] },
];
const TITLES = {
  overview: ['Overview', (d) => `How AI assistants and crawlers used ${d.site.domain || d.site.name}, ${rangeText()}`],
  questions: ['Likely questions', () => `What people asked assistants that sent them to your pages, ${rangeText()}`],
  citations: ['Citations', () => `Pages that were cited in an answer and then clicked, ${rangeText()}`],
  referrals: ['AI referrals', () => `People who clicked through from an AI assistant, ${rangeText()}`],
  register: ['Visitor register', () => `Every AI visitor, its purpose and whether its ID checked out, ${rangeText()}`],
  journeys: ['Journeys', () => `What a bot did on your site, visit by visit, ${rangeText()}`],
  impostors: ['Impostors', () => `Fake bot claims and AI traffic hiding behind a browser, ${rangeText()}`],
  sessions: ['Agent sessions', () => `Browser sessions scored for agent behaviour, ${rangeText()}`],
  pages: ['Pages', () => `What AI systems read on your site, ${rangeText()}`],
  robots: ['robots.txt', () => 'Choose which AI systems may crawl. Saved rules are what compliance is checked against.'],
  setup: ['Setup', () => 'Connect a site, install a collector and manage the bot lists.'],
};
const rangeText = () => `last ${state.days} days`;

const state = {
  sites: [],
  siteId: new URLSearchParams(location.search).get('site') || localStorage.getItem('aa_site') || '',
  days: Number(localStorage.getItem('aa_days')) || 30,
  view: 'overview',
  arg: '',
  data: null,
  registry: null,
  token: localStorage.getItem('aa_token') || '',
  cache: new Map(),
  sessionFilter: '',
  hitFilter: { kind: 'ai', verification: '', bot: '' },
  questionsTab: 'recent',
};
function readHash() {
  const [view, ...rest] = location.hash.slice(1).split('/');
  state.view = TITLES[view] ? view : 'overview';
  state.arg = rest.length ? decodeURIComponent(rest.join('/')) : '';
}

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
    showLogin(state.token ? 'That token was not accepted.' : '');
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
/** GET once per site and range; cleared whenever the dashboard reloads. */
function cached(path) {
  const key = `${path}|${state.siteId}|${state.days}`;
  if (!state.cache.has(key)) {
    const p = api(`${path}${path.includes('?') ? '&' : '?'}site=${state.siteId}&days=${state.days}`);
    p.catch(() => state.cache.delete(key));
    state.cache.set(key, p);
  }
  return state.cache.get(key);
}
const site = () => state.sites.find((s) => s.id === state.siteId);

// ---------- shell ----------

function showLogin(error) {
  $('#side').hidden = true;
  $('#topbar').hidden = true;
  $('#app').classList.add('bare');
  $('#app').style.gridTemplateColumns = '1fr';
  const input = h('input', { type: 'password', placeholder: 'Admin token', autocomplete: 'current-password', 'aria-label': 'Admin token' });
  const form = h(
    'form',
    {
      class: 'panel login',
      onsubmit: (e) => {
        e.preventDefault();
        state.token = input.value.trim();
        localStorage.setItem('aa_token', state.token);
        init();
      },
    },
    h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'Agent Analytics'),
    h('h1', {}, 'Sign in'),
    h('p', { class: 'muted' }, 'Enter the ADMIN_TOKEN this server was deployed with.'),
    h('div', { class: 'field' }, input, error ? h('p', { class: 'error' }, error) : null),
    h('button', { class: 'btn primary', type: 'submit' }, 'Open dashboard'),
  );
  $('#view').replaceChildren(h('div', { class: 'login-wrap' }, form));
  input.focus();
}

function renderShell() {
  $('#app').classList.remove('bare');
  $('#app').style.gridTemplateColumns = '';
  $('#side').hidden = false;
  $('#topbar').hidden = false;
  const d = state.data;
  $('#nav').replaceChildren(
    ...NAV.map((g) =>
      h('div', {},
        h('div', { class: 'nav-group' }, g.group),
        g.items.map(([id, label, count, alert]) => {
          const n = d && count ? count(d) : 0;
          return h('a', { class: 'nav-link', href: `#${id}`, 'aria-current': state.view === id ? 'page' : null },
            icon(`nav-${id}`), h('span', { class: 'nav-label' }, label), n ? h('span', { class: `nav-count${alert ? ' alert' : ''}`, title: `${fmt(n)} in this period` }, compact(n)) : null);
        }),
      ),
    ),
  );
  const sel = $('#site');
  sel.replaceChildren(...state.sites.map((s) => h('option', { value: s.id, selected: s.id === state.siteId }, s.domain || s.name)));
  sel.hidden = !state.sites.length;
  $('#range').value = String(state.days);
  const [title, lead] = TITLES[state.view];
  $('#title').textContent = title;
  $('#lead').textContent = d ? lead(d) : '';
  document.title = `${title} · Agent Analytics`;
  $('#storage').textContent = d ? `Updated ${timeOnly(Date.now())}` : '';
  $('#storage').title = d ? `Data stored in ${d.storage}` : '';
  const dark = document.documentElement.dataset.theme === 'dark';
  $('#theme-icon').innerHTML = dark ? ICONS.sun : ICONS.moon;
  $('#theme').setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
}

async function load() {
  if (!state.siteId) return;
  state.cache.clear();
  state.data = await api(`/api/dashboard?site=${state.siteId}&days=${state.days}`);
  render();
}

function render() {
  renderShell();
  hideTip();
  const v = $('#view');
  v.replaceChildren();
  const d = state.data;
  if (!d && state.view !== 'setup') {
    v.append(skeleton());
    return;
  }
  const views = { overview, questions, citations, referrals, register, journeys, impostors, sessions, pages, robots, setup };
  const wrap = h('div', { class: 'stack' });
  v.append(wrap);
  views[state.view](wrap, d);
}

function skeleton() {
  return h('div', { class: 'stack', 'aria-busy': 'true', 'aria-label': 'Loading' },
    h('div', { class: 'figs' }, [1, 2, 3, 4].map(() => h('div', { class: 'skeleton', style: { height: '108px' } }))),
    h('div', { class: 'skeleton', style: { height: '320px' } }));
}

// ---------- building blocks ----------

function panel({ title, sub, actions, cls } = {}, ...body) {
  return h('section', { class: `panel ${cls || ''}` },
    title || actions ? h('div', { class: 'panel-head' }, h('div', {}, title ? h('h2', {}, title) : null, sub ? h('p', { class: 'sub' }, sub) : null), actions || null) : null,
    ...body);
}
const viewLink = (href, text) => h('a', { class: 'panel-link', href }, text, icon('right'));

function table(columns, rows, { onRow, empty = 'Nothing in this period.', selected } = {}) {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  return h('div', { class: 'table-wrap' },
    h('table', {},
      h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.num ? 'num' : '' }, c.label)))),
      h('tbody', {},
        rows.map((r) =>
          h('tr', {
            class: [onRow ? 'clickable' : '', selected && selected(r) ? 'selected' : ''].join(' '),
            onclick: onRow ? () => onRow(r) : null,
            tabindex: onRow ? '0' : null,
            onkeydown: onRow ? (e) => { if (e.key === 'Enter') onRow(r); } : null,
          },
          columns.map((c) => {
            const val = c.render ? c.render(r) : r[c.key];
            return h('td', { class: c.num ? 'num' : c.muted ? 'muted' : '' }, c.num && typeof val === 'number' ? fmt(val) : val);
          })),
        ),
      ),
    ),
  );
}

/** Change against the previous period. good: which direction is good news ('up' or 'down'). */
function delta(cur, prev, good) {
  const el = h('div', { class: 'delta' });
  if (!prev && !cur) return el.append('none in either period'), el;
  if (!prev) return el.append('new this period'), el;
  const change = (cur - prev) / prev;
  if (Math.abs(change) < 0.005) return el.append(`same as the previous ${state.days} days`), el;
  const up = change > 0;
  const cls = good ? (up === (good === 'up') ? 'good' : 'bad') : '';
  el.append(h('b', { class: cls }, icon(up ? 'up' : 'down'), `${Math.abs(Math.round(change * 100))}%`), `vs previous ${state.days} days`);
  return el;
}
const figure = (label, value, deltaEl, title, extra) =>
  h('div', { class: 'fig', title: title || '' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, typeof value === 'number' ? fmt(value) : value, extra || null), deltaEl || null);
const note = (kind, iconName, ...body) => h('div', { class: `note ${kind || ''}`, role: kind === 'warn' ? 'status' : null }, icon(iconName), h('div', {}, ...body));

function notices(v, d) {
  if (d.site.demo) v.append(note('demo', 'info', h('b', {}, 'Sample data. '), 'This demo site holds generated traffic so you can explore. Add your own site in ', h('a', { href: '#setup' }, 'Setup'), '.'));
  if (!d.totals.total && !d.totals.sessions) {
    v.append(note('', 'info', h('b', {}, 'No traffic recorded yet. '), 'Install a collector from ', h('a', { href: '#setup' }, 'Setup'), ' (Vercel middleware, Cloudflare Worker, Express, Next.js) or upload an access log.'));
  }
  if (!d.registry.some((r) => r.loaded) && !d.site.demo) {
    v.append(note('warn', 'alert', h('b', {}, 'Vendor IP lists are not loaded. '), 'Bots that rely on them (GPTBot, ClaudeBot, PerplexityBot…) show as unchecked until they are. Refresh them in ', h('a', { href: '#setup' }, 'Setup'), '.'));
  }
}

function asyncBox(promise, draw) {
  const box = h('div', {}, h('div', { class: 'skeleton', style: { height: '220px' } }));
  promise.then((data) => box.replaceChildren(...[draw(data)].flat())).catch((e) => {
    if (!(e instanceof AuthError)) box.replaceChildren(h('p', { class: 'empty' }, e.message));
  });
  return box;
}

const goJourney = (botId) => (location.hash = `journeys/${encodeURIComponent(botId)}`);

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

function registerTable(rows, { limit } = {}) {
  return table(
    [
      { label: 'Last seen', render: (r) => h('span', { class: 'nowrap' }, when(r.last)), muted: true },
      { label: 'Visitor', render: (r) => h('div', {}, h('span', { class: 'strong' }, r.bot_name || r.bot_id), h('span', { class: 'sub-line' }, r.company || 'Unknown')) },
      { label: 'Purpose of visit', render: (r) => stamp(r.purpose, r.undeclared) },
      { label: 'ID check', render: (r) => idCheck(r.verification, r.method_used, r.undeclared) },
      { label: 'Pages', key: 'pages', num: true },
      { label: 'Requests', key: 'n', num: true },
    ],
    limit ? rows.slice(0, limit) : rows,
    { onRow: (r) => goJourney(r.bot_id), empty: 'No AI visitors in this period.' },
  );
}

function questionItem(q) {
  return h('div', { class: 'q-item' },
    h('div', { class: 'topic' }, q.topic, q.keywords.length ? h('span', { class: 'muted', style: { fontWeight: 500 } }, ` · ${q.keywords.join(', ')}`) : null),
    h('div', { class: 'meta' },
      h('span', { class: 'who' }, q.assistant),
      h('span', {}, `${q.pages.length} page${q.pages.length === 1 ? '' : 's'}`),
      q.clicks ? pill('accent', 'click', `${q.clicks} click${q.clicks === 1 ? '' : 's'}`) : null,
      h('span', {}, timeAgo(q.end))),
  );
}

function overview(v, d) {
  const t = d.totals;
  const p = d.prev;
  const vis = d.visibility;
  notices(v, d);

  v.append(h('div', { class: 'figs' },
    figure('Live fetches for users', vis.totals.fetches, delta(vis.totals.fetches, vis.prev.fetches, 'up'), 'Requests an assistant made while answering someone: ChatGPT-User, Claude-User, Perplexity-User and others'),
    figure('Likely questions', vis.totals.questions, delta(vis.totals.questions, vis.prev.questions, 'up'), 'Bursts of live fetches by one assistant: each one is a person’s question'),
    figure('Clicks from AI assistants', t.referrals, delta(t.referrals, p.referrals, 'up'), 'People who clicked a link in ChatGPT, Perplexity, Claude, Gemini, Copilot…'),
    figure('Impostors', t.spoofed + t.undeclared, delta(t.spoofed + t.undeclared, p.spoofed + p.undeclared, 'down'), 'Requests faking a known bot, plus AI-company traffic posing as a browser'),
  ));

  v.append(h('div', { class: 'grid split' },
    panel({ title: 'Visitor register', sub: 'Every AI visitor, newest first. Select one to see its journey.', actions: viewLink('#register', 'Full register') }, registerTable(d.register, { limit: 8 })),
    panel({ title: 'Likely questions', sub: 'Guessed from the pages an assistant read together.', actions: viewLink('#questions', 'All') },
      vis.questions.length ? h('div', { class: 'q-list' }, vis.questions.slice(0, 5).map(questionItem))
        : h('div', { class: 'empty-block' }, h('h3', {}, 'No live fetches yet'), h('p', {}, 'They appear when someone asks ChatGPT, Claude or Perplexity about something your pages answer.'))),
  ));

  v.append(purposeChart(d));

  const companies = d.companies.slice(0, 8);
  v.append(h('div', { class: 'grid two' },
    panel({ title: 'Assistants', sub: 'Live fetches, likely questions and clicks per assistant.', actions: viewLink('#citations', 'Citations') },
      table(
        [
          { label: 'Assistant', render: (a) => h('span', { class: 'strong' }, a.assistant) },
          { label: 'Live fetches', key: 'fetches', num: true },
          { label: 'Questions', key: 'questions', num: true },
          { label: 'Clicks', key: 'clicks', num: true },
        ],
        vis.assistants.slice(0, 8),
        { empty: 'No assistant activity in this period.' },
      )),
    panel({ title: 'AI requests by company', sub: 'Top 8 in this period. Hover a bar for the split.' },
      companies.length
        ? hbars(companies.map((c) => ({
            label: c.company,
            value: c.n,
            tip: `<div class="t-title">${escapeHtml(c.company)}</div>${SERIES.filter((s) => c[s.key.replace('-', '_')]).map((s) => `<div class="t-row"><span><i style="--c:var(${s.color})"></i>${s.label}</span><span>${fmt(c[s.key.replace('-', '_')])}</span></div>`).join('')}${c.undeclared ? `<div class="t-row"><span><i style="--c:var(--s6)"></i>Undeclared</span><span>${fmt(c.undeclared)}</span></div>` : ''}`,
          })), { color: '--s1' })
        : h('p', { class: 'empty' }, 'No AI requests yet.')),
  ));
}

function purposeChart(d) {
  const buckets = dailyBuckets(d);
  const box = h('div');
  let asTable = false;
  const present = SERIES.filter((s) => d.daily.some((r) => r.purpose === s.key));
  const series = present.length ? present : SERIES.slice(0, 4);
  const toggle = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show as' },
    ['Chart', 'Table'].map((label, i) => h('button', { type: 'button', 'aria-pressed': String(i === 0), onclick: (e) => {
      asTable = i === 1;
      for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      draw();
    } }, label)));
  function draw() {
    box.replaceChildren();
    if (asTable) box.append(bucketTable(buckets, series));
    else {
      const c = h('div');
      box.append(legend(series), c);
      requestAnimationFrame(() => stackedColumns(c, { buckets, series }));
    }
  }
  draw();
  return panel({ title: 'AI requests per day', sub: 'By purpose of visit. Days in UTC; hover a column for the breakdown.', actions: toggle }, box);
}

// ---------- Questions ----------

function questions(v) {
  v.append(note('', 'info', h('b', {}, 'Assistants never share the prompt. '),
    'When someone asks ChatGPT, Claude or Perplexity something, the assistant fetches a few pages within seconds. Each burst below is one likely question, and its topic is guessed from the page URLs.'));
  v.append(asyncBox(cached('/api/questions'), (data) => {
    const qs = data.questions;
    const withClick = qs.filter((q) => q.clicks > 0).length;
    const avgPages = qs.length ? Math.round((qs.reduce((a, q) => a + q.pages.length, 0) / qs.length) * 10) / 10 : 0;
    const tabs = h('div', { class: 'seg', role: 'group', 'aria-label': 'View' },
      [['recent', 'Recent'], ['topics', 'Recurring topics']].map(([id, label]) =>
        h('button', { type: 'button', 'aria-pressed': String(state.questionsTab === id), onclick: () => { state.questionsTab = id; render(); } }, label)));
    const body = state.questionsTab === 'topics'
      ? table(
          [
            { label: 'Topic', render: (t) => h('div', {}, h('span', { class: 'strong' }, t.topic), t.keywords.length ? h('span', { class: 'sub-line' }, t.keywords.join(', ')) : null) },
            { label: 'Pages read', render: (t) => route(t.pages, { limit: 4 }) },
            { label: 'Asked via', render: (t) => Object.entries(t.assistants).map(([a, n]) => `${a} ${n}`).join(' · '), muted: true },
            { label: 'Times', key: 'count', num: true },
            { label: 'Clicks', key: 'clicks', num: true },
            { label: 'Last', render: (t) => when(t.last), muted: true },
          ],
          data.topics,
          { empty: 'No questions in this period.' },
        )
      : questionRows(qs);
    return [
      h('div', { class: 'figs' },
        figure('Likely questions', data.totals.questions),
        figure('Live fetches', data.totals.fetches),
        figure('Questions that led to a click', withClick, h('div', { class: 'delta' }, `${pct(withClick, qs.length)} of questions`)),
        figure('Pages per question', avgPages)),
      h('div', { style: { height: '18px' } }),
      panel({ title: state.questionsTab === 'topics' ? 'Recurring topics' : 'Recent questions', sub: state.questionsTab === 'topics' ? 'The same set of pages read for different people.' : 'Newest first.', actions: tabs }, body),
    ];
  }));
}

function questionRows(qs) {
  if (!qs.length) {
    return h('div', { class: 'empty-block' }, h('h3', {}, 'No likely questions in this period'),
      h('p', {}, 'They appear when an assistant fetches your pages live for someone. Check that your collector is installed, or widen the date range.'));
  }
  const list = h('div', { class: 'q-list' });
  let shown = 0;
  const more = h('button', { class: 'btn', type: 'button', onclick: () => draw(50) }, 'Show more');
  function draw(n) {
    for (const q of qs.slice(shown, shown + n)) {
      list.append(h('div', { class: 'q-row' },
        h('div', { class: 'when' }, h('b', {}, timeOnly(q.start)), dayOnly(q.start)),
        h('div', { class: 'body' },
          h('div', { class: 'topic strong', style: { fontSize: '14.5px' } }, q.topic, q.keywords.length ? h('span', { class: 'muted', style: { fontWeight: 500 } }, ` · ${q.keywords.join(', ')}`) : null),
          route(q.pages),
          h('div', { class: 'muted', style: { fontSize: '12.5px' } }, `${q.assistant} · ${q.bots.join(', ')} · ${q.fetches} request${q.fetches === 1 ? '' : 's'} over ${duration(q.end - q.start)}`)),
        h('div', { class: 'right' }, idCheck(q.verification, 'ip'), q.clicks ? pill('accent', 'click', `${q.clicks} click${q.clicks === 1 ? '' : 's'}`) : null),
      ));
    }
    shown += n;
    more.hidden = shown >= qs.length;
  }
  draw(40);
  return h('div', {}, list, h('div', { class: 'row-flex', style: { justifyContent: 'center', marginTop: '12px' } }, more));
}

// ---------- Citations ----------

function citations(v) {
  v.append(note('', 'info', h('b', {}, 'How citations are found. '),
    'A citation click is a visit from an assistant to a page that the same assistant fetched in the hour before. The page was in its answer and the person followed the link. Clicks with no fetch before them usually came from the assistant’s search index.'));
  v.append(asyncBox(cached('/api/citations'), (data) => {
    const t = data.totals;
    const cited = data.pages.filter((p) => p.matched > 0 || p.questions > 0);
    return [
      h('div', { class: 'figs' },
        figure('Citation clicks', t.matched, null, 'Clicks matched to a live fetch of the same page'),
        figure('All clicks from assistants', t.clicks),
        figure('Clicks matched to a fetch', pct(t.matched, t.clicks)),
        figure('Clicks per 100 questions', t.questions ? Math.round((t.matched / t.questions) * 1000) / 10 : 0, null, 'How often an answer that read your pages sent someone to you')),
      h('div', { style: { height: '18px' } }),
      h('div', { class: 'stack' },
        panel({ title: 'By assistant' },
          table(
            [
              { label: 'Assistant', render: (a) => h('span', { class: 'strong' }, a.assistant) },
              { label: 'Live fetches', key: 'fetches', num: true },
              { label: 'Questions', key: 'questions', num: true },
              { label: 'Citation clicks', key: 'matched', num: true },
              { label: 'All clicks', key: 'clicks', num: true },
              { label: 'Clicks per 100 questions', render: (a) => (a.questions ? fmt(Math.round((a.matched / a.questions) * 1000) / 10) : '–'), num: true },
            ],
            data.assistants,
            { empty: 'No assistant activity in this period.' },
          )),
        h('div', { class: 'grid two' },
          panel({ title: 'Pages assistants read for questions', sub: 'Sorted by questions.' },
            table(
              [
                { label: 'Page', render: (p) => h('span', { class: 'mono' }, p.page) },
                { label: 'Questions', key: 'questions', num: true },
                { label: 'Citation clicks', key: 'matched', num: true },
                { label: 'All clicks', key: 'clicks', num: true },
              ],
              cited.slice(0, 25),
              { empty: 'No pages read for questions yet.' },
            )),
          panel({ title: 'Recent citation clicks', sub: 'Newest first.' },
            data.matches.length
              ? h('div', { class: 'q-list' }, data.matches.slice(0, 12).map((m) =>
                  h('div', { class: 'q-item' },
                    h('div', { class: 'topic' }, h('span', { class: 'mono', style: { fontWeight: 500, fontSize: '13px' } }, m.page)),
                    h('div', { class: 'meta' },
                      h('span', { class: 'who' }, m.assistant),
                      h('span', {}, `clicked ${duration(m.gapMs)} after the fetch`),
                      m.topic ? h('span', {}, `· ${m.topic}`) : null,
                      h('span', {}, `· ${dateTime(m.clickedAt)}`)))))
              : h('div', { class: 'empty-block' }, h('h3', {}, 'No citation clicks yet'), h('p', {}, 'When someone clicks a link to your page in an answer, it shows here.'))),
        ),
      ),
    ];
  }));
}

// ---------- Referrals ----------

function referrals(v, d) {
  const r = d.referrals;
  const ratio = d.companies.filter((c) => c.training + c.search + c.other > 0 || c.referrals > 0);
  v.append(h('div', { class: 'figs three' },
    figure('Clicks from AI assistants', d.totals.referrals, delta(d.totals.referrals, d.prev.referrals, 'up')),
    figure('Assistants sending visits', r.bySource.length),
    figure('Landing pages', new Set(r.landing.map((x) => x.page)).size)));
  v.append(h('div', { class: 'grid two' },
    panel({ title: 'Visits by assistant', sub: 'From the referrer or utm_source. ChatGPT Atlas strips the referrer, so some of its visits count as direct.' },
      r.bySource.length ? hbars(r.bySource.map((s) => ({ label: s.name, value: s.n })), { color: '--s3' }) : h('p', { class: 'empty' }, 'No AI referral visits yet.')),
    panel({ title: 'Crawls per referred visit', sub: 'Pages each company’s crawlers fetched for every person it sent. Lower is a better trade.' },
      table(
        [
          { label: 'Company', render: (c) => h('span', { class: 'strong' }, c.company) },
          { label: 'Crawls', render: (c) => c.training + c.search + c.other, num: true },
          { label: 'Referred visits', key: 'referrals', num: true },
          { label: 'Crawls per visit', render: (c) => (c.crawls_per_referral === null ? '–' : fmt(c.crawls_per_referral)), num: true },
        ],
        ratio,
        { empty: 'No data yet.' },
      )),
  ));
  v.append(panel({ title: 'Landing pages', sub: 'Where AI-referred visitors arrive.' },
    table(
      [
        { label: 'Page', render: (x) => h('span', { class: 'mono' }, x.page) },
        { label: 'From', key: 'name' },
        { label: 'Visits', key: 'n', num: true },
      ],
      r.landing,
      { empty: 'No AI referral visits yet.' },
    )));
}

// ---------- Register ----------

function register(v, d) {
  const t = d.totals;
  const claimed = t.verified + t.unverifiable + t.spoofed;
  v.append(h('div', { class: 'grid two' },
    panel({ title: 'Can the bots be trusted?', sub: 'Every request naming an AI bot is checked against the vendor’s published IP ranges, reverse DNS or a signed Web Bot Auth header.' },
      segmentedBar([
        { label: 'Verified', value: t.verified, color: '--good' },
        { label: 'No published check', value: t.unverifiable, color: '--warning' },
        { label: 'Spoofed', value: t.spoofed, color: '--critical' },
      ]),
      h('div', { class: 'row-flex' },
        idCheck('verified'), h('span', { class: 'muted' }, fmt(t.verified)),
        idCheck('unverifiable'), h('span', { class: 'muted' }, fmt(t.unverifiable)),
        idCheck('spoofed'), h('span', { class: 'muted' }, fmt(t.spoofed))),
      claimed ? h('p', { class: 'muted', style: { marginTop: '10px', fontSize: '13px' } }, `${pct(t.verified, claimed)} of ${fmt(claimed)} bot claims checked out.`) : null),
    panel({ title: 'Purpose of visit', sub: 'AI requests in this period, by why the bot came.' },
      hbars(SERIES.map((s) => ({
        label: s.label,
        value: s.key === 'undeclared' ? t.undeclared : d.daily.filter((r) => r.purpose === s.key).reduce((a, r) => a + r.n, 0),
        color: s.color,
      })).filter((x) => x.value))),
  ));

  v.append(panel({ title: 'Visitors', sub: 'One row per bot and ID-check result. Select a row to filter the requests below.' },
    table(
      [
        { label: 'Visitor', render: (r) => h('div', {}, h('span', { class: 'strong' }, r.bot_name || r.bot_id), h('span', { class: 'sub-line' }, r.company || 'Unknown')) },
        { label: 'Purpose of visit', render: (r) => stamp(r.purpose, r.undeclared) },
        { label: 'ID check', render: (r) => idCheck(r.verification, r.method_used, r.undeclared) },
        { label: 'Pages', key: 'pages', num: true },
        { label: 'Requests', key: 'n', num: true },
        { label: 'Last seen', render: (r) => timeAgo(r.last), muted: true },
        { label: '', render: (r) => h('button', { class: 'btn small', type: 'button', onclick: (e) => { e.stopPropagation(); goJourney(r.bot_id); } }, 'Journey') },
      ],
      d.register,
      {
        onRow: (r) => {
          state.hitFilter = { kind: 'ai', verification: '', bot: state.hitFilter.bot === r.bot_id ? '' : r.bot_id };
          render();
        },
        selected: (r) => r.bot_id === state.hitFilter.bot,
        empty: 'No AI visitors in this period.',
      },
    )));
  v.append(hitLog());
}

function hitLog() {
  const f = state.hitFilter;
  const box = h('div', {}, h('div', { class: 'skeleton', style: { height: '200px' } }));
  const kind = h('select', { 'aria-label': 'Kind of request', onchange: (e) => { f.kind = e.target.value; refresh(); } },
    [['', 'All requests'], ['ai', 'AI bots and agents'], ['bot', 'Other bots'], ['human', 'Browsers']].map(([val, l]) => h('option', { value: val, selected: f.kind === val }, l)));
  const verif = h('select', { 'aria-label': 'ID check', onchange: (e) => { f.verification = e.target.value; refresh(); } },
    [['', 'Any ID check'], ['verified', 'Verified'], ['spoofed', 'Spoofed'], ['unverifiable', 'No published check']].map(([val, l]) => h('option', { value: val, selected: f.verification === val }, l)));
  const botChip = f.bot ? h('button', { class: 'btn small', type: 'button', onclick: () => { f.bot = ''; render(); } }, `Bot: ${f.bot}`, icon('x')) : null;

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
          { label: 'Time', render: (r) => h('span', { class: 'nowrap' }, dateTime(r.ts)), muted: true },
          { label: 'Who', render: (r) => (r.kind === 'ai' ? h('span', { class: 'strong' }, r.bot_name) : r.kind === 'bot' ? 'Other bot' : r.referral ? `Browser, from ${r.referral}` : 'Browser') },
          { label: 'ID check', render: (r) => (r.kind === 'ai' ? idCheck(r.verification, r.method_used, r.undeclared) : '') },
          { label: 'Request', render: (r) => h('span', { class: 'mono' }, `${r.method} ${r.path}`, r.status ? h('span', { class: 'muted' }, ` → ${r.status}`) : null) },
          { label: 'IP', render: (r) => h('span', { class: 'mono' }, r.ip || '–') },
          { label: 'User agent', render: (r) => h('div', {}, h('div', { class: 'ua' }, r.ua), r.note ? h('div', { class: 'muted', style: { fontSize: '12px' } }, r.note) : null) },
        ],
        rows,
        { empty: 'No requests match these filters.' },
      ),
    );
  }
  refresh();
  return panel({ title: 'Requests', sub: 'Newest first, up to 300.', actions: h('div', { class: 'row-flex' }, kind, verif, botChip) }, box);
}

// ---------- Journeys ----------

function journeys(v, d) {
  const bots = d.bots.filter((b) => b.n > 0);
  if (!bots.length) {
    v.append(panel({}, h('div', { class: 'empty-block' }, h('h3', {}, 'No AI visitors in this period'), h('p', {}, 'Journeys appear once bots have visited.'))));
    return;
  }
  const botId = bots.some((b) => b.bot_id === state.arg) ? state.arg : bots[0].bot_id;
  const bot = bots.find((b) => b.bot_id === botId);
  const picker = h('select', { 'aria-label': 'Bot', onchange: (e) => goJourney(e.target.value) },
    bots.map((b) => h('option', { value: b.bot_id, selected: b.bot_id === botId }, `${b.bot_name || b.bot_id} · ${fmt(b.n)}`)));

  v.append(h('div', { class: 'row-flex' }, h('label', { class: 'strong', for: 'journey-bot' }, 'Bot'), Object.assign(picker, { id: 'journey-bot' }),
    stamp(bot.purpose, bot.bot_id.startsWith('undeclared:')), h('span', { class: 'muted' }, bot.company)));

  v.append(asyncBox(cached(`/api/journey?bot=${encodeURIComponent(botId)}`), (j) => {
    const t = j.totals;
    const visits = j.visits.map((vis) => {
      const stops = [];
      for (const hit of vis.hits) {
        if (stops.length && stops.at(-1).page === hit.page) continue;
        const blocked = hit.robots_allowed === 0;
        const err = hit.status >= 400;
        stops.push({
          page: hit.page,
          cls: hit.page === '/robots.txt' ? 'robots' : blocked ? 'blocked' : err ? 'error' : '',
          icon: hit.page === '/robots.txt' ? 'file' : blocked ? 'x' : err ? 'alert' : null,
          title: `${hit.method} ${hit.path}${hit.status ? ` → ${hit.status}` : ''}${blocked ? ' · disallowed by your robots.txt' : ''} · ${timeOnly(hit.ts)}`,
        });
      }
      return h('div', { class: 'visit' },
        h('div', { class: 'when' }, h('b', {}, `${dayOnly(vis.start)}, ${timeOnly(vis.start)}`), h('span', {}, vis.end > vis.start ? `for ${duration(vis.end - vis.start)}` : 'single request')),
        h('div', {},
          h('div', { class: 'facts' },
            pill('neutral', null, `${fmt(vis.requests)} request${vis.requests === 1 ? '' : 's'}`),
            pill('neutral', null, `${fmt(vis.pages)} page${vis.pages === 1 ? '' : 's'}`),
            vis.robotsFirst ? pill('good', 'check', 'Read robots.txt first') : null,
            vis.disallowed ? pill('critical', 'x', `${vis.disallowed} disallowed`) : null,
            vis.errors ? pill('warning', 'alert', `${vis.errors} error${vis.errors === 1 ? '' : 's'}`) : null),
          route(stops, { limit: 14 }),
          vis.truncated ? h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' } }, `Showing the first ${vis.hits.length} of ${fmt(vis.requests)} requests.`) : null),
      );
    });
    return [
      h('div', { class: 'figs' },
        figure('Visits', t.visits, h('div', { class: 'delta' }, `${t.avgPagesPerVisit} pages per visit`), 'Requests split wherever the bot was quiet for 30 minutes'),
        figure('Requests', t.requests, h('div', { class: 'delta' }, `${fmt(t.pages)} different pages`)),
        figure('Read robots.txt first', t.robotsChecked, h('div', { class: 'delta' }, `of ${fmt(t.visits)} visits`)),
        figure('Disallowed requests', t.disallowed, h('div', { class: 'delta' }, t.disallowed ? 'to paths your robots.txt blocks' : 'none: it kept to your rules'))),
      h('div', { style: { height: '18px' } }),
      h('div', { class: 'grid split' },
        panel({ title: 'Visits', sub: 'Newest first. Pages in the order the bot requested them.' },
          visits.length ? h('div', {}, visits) : h('p', { class: 'empty' }, 'No visits in this period.')),
        panel({ title: 'Pages it returns to', sub: 'How often it comes back to each page.' },
          table(
            [
              { label: 'Page', render: (p) => h('span', { class: 'mono' }, p.page) },
              { label: 'Visits', key: 'visits', num: true },
              { label: 'Returns every', render: (p) => (p.recrawlMs ? duration(p.recrawlMs) : '–'), num: true },
            ],
            j.pages.slice(0, 20),
          ))),
    ];
  }));
}

// ---------- Impostors ----------

function impostors(v, d) {
  const t = d.totals;
  v.append(h('div', { class: 'figs three' },
    figure('Spoofed bot claims', t.spoofed, delta(t.spoofed, d.prev.spoofed, 'down'), 'Named a known AI bot, from an address its vendor does not use'),
    figure('Hidden AI requests', t.undeclared, delta(t.undeclared, d.prev.undeclared, 'down'), 'From an AI company’s published IPs, with a browser user agent'),
    figure('robots.txt violations', t.violations, delta(t.violations, d.prev.violations, 'down'), 'Requests to paths your saved robots.txt disallows for that bot')));
  v.append(panel({ title: 'Fake AI bots', sub: 'The user agent names a bot whose vendor publishes its IPs or DNS names, and this request matched neither. Usually scrapers borrowing GPTBot or Googlebot to get past blocks.' },
    table(
      [
        { label: 'Claimed to be', render: (r) => h('span', { class: 'strong' }, r.bot_name) },
        { label: 'From IP', render: (r) => h('span', { class: 'mono' }, r.ip || '–') },
        { label: 'Network', key: 'asn', muted: true },
        { label: 'User agent', render: (r) => h('div', { class: 'ua' }, r.ua) },
        { label: 'Why flagged', key: 'note', muted: true },
        { label: 'Requests', key: 'n', num: true },
        { label: 'Last seen', render: (r) => timeAgo(r.last), muted: true },
      ],
      d.spoofs,
      { empty: 'No spoofed bot claims in this period.' },
    )));
  v.append(panel({ title: 'Hidden AI traffic', sub: 'Requests from inside an AI company’s own published ranges that used a browser user agent: the pattern Cloudflare reported for Perplexity in August 2025.' },
    table(
      [
        { label: 'IP owner', render: (r) => h('span', { class: 'strong' }, r.company) },
        { label: 'Network', render: (r) => h('span', { class: 'mono' }, r.network) },
        { label: 'IPs', key: 'ips', num: true },
        { label: 'User agent', render: (r) => h('div', { class: 'ua' }, r.ua || '(none)') },
        { label: 'Requests', key: 'n', num: true },
        { label: 'Last seen', render: (r) => timeAgo(r.last), muted: true },
      ],
      d.undeclared,
      { empty: 'No hidden AI traffic in this period.' },
    )));
}

// ---------- Sessions ----------

function sessions(v) {
  const filters = h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter sessions' },
    [['', 'All'], ['agent', 'Likely agent'], ['suspicious', 'Suspicious'], ['human', 'Human'], ['passive', 'No interaction']].map(([val, l]) =>
      h('button', { type: 'button', 'aria-pressed': String(state.sessionFilter === val), onclick: () => { state.sessionFilter = val; render(); } }, l)));
  v.append(note('', 'info', 'Agent browsers run JavaScript, so their behaviour gives them away: clicks with no mouse movement, fields filled without keystrokes, page-sized scroll jumps. Sessions come from the detection script on your pages.'));
  v.append(panel({ title: 'Sessions', sub: 'Highest agent score first.', actions: filters },
    asyncBox(api(`/api/sessions?site=${state.siteId}&days=${state.days}&label=${state.sessionFilter}`), (rows) => {
      if (!rows.length) return h('div', { class: 'empty-block' }, h('h3', {}, 'No sessions yet'), h('p', {}, 'Add the detection script from ', h('a', { href: '#setup' }, 'Setup'), ' to your pages.'));
      const open = new Set();
      const tbody = h('tbody');
      const draw = () => {
        tbody.replaceChildren();
        for (const s of rows) {
          const color = s.score >= 0.7 ? '--serious' : s.score >= 0.4 ? '--warning' : '--good';
          const verdict = VERDICT[s.label] || VERDICT.passive;
          const toggle = () => { open.has(s.sid) ? open.delete(s.sid) : open.add(s.sid); draw(); };
          tbody.append(h('tr', { class: 'clickable', tabindex: '0', onclick: toggle, onkeydown: (e) => { if (e.key === 'Enter') toggle(); } },
            h('td', { class: 'muted nowrap' }, timeAgo(s.last)),
            h('td', {}, h('span', { class: 'meter' }, h('span', { class: 'track' }, h('span', { class: 'fill', style: { width: `${s.score * 100}%`, '--c': `var(${color})` } })), s.score.toFixed(2))),
            h('td', {}, pill(verdict.cls, verdict.icon, verdict.label)),
            h('td', { title: s.ua }, shortUa(s.ua)),
            h('td', {}, h('span', { class: 'mono' }, s.landing)),
            h('td', { class: 'num' }, fmt(s.pages)),
            h('td', { class: 'num' }, duration(s.duration)),
            h('td', {}, s.referral || h('span', { class: 'muted' }, '–')),
            h('td', { class: 'num' }, fmt(s.actions.length))));
          if (open.has(s.sid)) tbody.append(h('tr', {}, h('td', { colspan: 9 }, sessionDetails(s))));
        }
      };
      draw();
      return h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Last seen', 'Agent score', 'Verdict', 'Browser', 'Landing page', 'Pages', 'Time on site', 'From', 'Actions'].map((l, i) => h('th', { class: i >= 5 && i !== 7 ? 'num' : '' }, l)))),
        tbody));
    })));
}

function sessionDetails(s) {
  const sig = s.signals.sig || {};
  const env = s.signals.env || {};
  const facts = [
    ['Mouse moves', sig.mm], ['Clicks', sig.clicks], ['Clicks with no mouse movement', sig.clicksNoMove], ['Synthetic events', sig.untrusted],
    ['Keystrokes', sig.keys], ['Fields filled without typing', sig.inputsNoKey], ['Pastes', sig.pastes], ['Scroll events', sig.scrolls],
    ['Scroll jumps', sig.scrollJumps], ['Wheel events', sig.wheels], ['Touches', sig.touches],
  ];
  return h('div', { class: 'details' },
    h('div', { class: 'grid two' },
      h('div', {},
        h('b', {}, 'Why this score'),
        s.reasons.length ? h('ul', {}, s.reasons.map((r) => h('li', {}, r))) : h('p', { class: 'muted' }, 'No agent signals.'),
        h('b', {}, 'What the visitor did'),
        s.actions.length
          ? h('ul', {}, s.actions.map((a) => h('li', {}, h('span', { class: 'muted' }, new Date(a.ts).toLocaleTimeString('en-GB') + ' '), `${a.t}: `, h('b', {}, a.l), a.p ? h('span', { class: 'muted mono' }, ' ' + JSON.stringify(a.p)) : null)))
          : h('p', { class: 'muted' }, 'No tracked actions.')),
      h('div', {},
        h('b', {}, 'Signals'),
        h('table', {}, h('tbody', {}, facts.map(([k, val]) => h('tr', {}, h('td', { class: 'muted' }, k), h('td', { class: 'num' }, fmt(val || 0)))))),
        h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } }, `webdriver: ${env.webdriver ? 'yes' : 'no'} · headless: ${env.headless ? 'yes' : 'no'} · languages: ${env.languages ?? '?'} · screen: ${env.screen || '?'}${env.automation?.length ? ' · automation: ' + env.automation.join(', ') : ''}`),
        h('p', { class: 'ua' }, s.ua))));
}

// ---------- Pages ----------

function pages(v, d) {
  v.append(panel({ title: 'Pages AI reads', sub: 'Purpose mix per page; hover a bar for the split.' },
    table(
      [
        { label: 'Page', render: (r) => h('span', { class: 'mono' }, r.page) },
        { label: 'AI requests', key: 'n', num: true },
        { label: 'Purpose mix', render: (r) => thinBar(SERIES.filter((s) => s.key !== 'undeclared').map((s) => ({ label: s.label, color: s.color, value: r[s.key.replace('-', '_')] || 0 }))) },
        { label: 'Markdown', key: 'markdown', num: true },
        { label: 'Errors to AI', key: 'errors', num: true },
        { label: 'AI referral visits', key: 'referrals', num: true },
      ],
      d.pages,
      { empty: 'No AI requests in this period.' },
    )));
}

// ---------- robots.txt ----------

const DEFAULT_POLICY = { purposes: { training: 'block', search: 'allow', 'user-fetch': 'allow', agent: 'allow', other: 'allow' }, overrides: {}, disallowPaths: [], sitemap: '', usageToken: true };

async function ensureRegistry() {
  if (!state.registry) state.registry = await api('/api/registry');
  return state.registry;
}

function robots(v, d) {
  const s = site();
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
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': `${STAMP[k]} crawlers` },
      ['allow', 'block'].map((val) =>
        h('button', {
          type: 'button',
          'aria-pressed': String(policy.purposes[k] === val),
          onclick: (e) => {
            policy.purposes[k] = val;
            for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
            update();
          },
        }, val === 'allow' ? 'Allow' : 'Block')));
    return h('div', { class: 'choice' }, h('div', {}, stamp(k), h('div', { class: 'desc' }, PURPOSE_DESC[k])), seg);
  });

  const overridesBox = h('div', {}, h('p', { class: 'muted' }, 'Loading bots…'));
  ensureRegistry().then((reg) => {
    overridesBox.replaceChildren(table(
      [
        { label: 'Bot', render: (b) => h('span', {}, h('span', { class: 'strong' }, b.robotsToken), ' ', h('span', { class: 'muted' }, b.company)) },
        { label: 'Purpose', render: (b) => stamp(b.purpose) },
        {
          label: 'Rule',
          render: (b) => h('select', { 'aria-label': `Rule for ${b.robotsToken}`, onchange: (e) => { if (e.target.value) policy.overrides[b.id] = e.target.value; else delete policy.overrides[b.id]; update(); } },
            [['', 'Follow purpose'], ['allow', 'Always allow'], ['block', 'Always block']].map(([val, l]) => h('option', { value: val, selected: (policy.overrides[b.id] || '') === val }, l))),
        },
      ],
      reg.bots.filter((b) => b.robotsToken),
    ));
  });

  const paths = h('textarea', { rows: 3, placeholder: '/admin\n/checkout', oninput: (e) => { policy.disallowPaths = e.target.value.split('\n'); update(); } }, (policy.disallowPaths || []).join('\n'));
  const sitemap = h('input', { type: 'url', placeholder: 'https://example.com/sitemap.xml', value: policy.sitemap || '', style: { width: '100%' }, oninput: (e) => { policy.sitemap = e.target.value; update(); } });
  const usage = h('input', { type: 'checkbox', id: 'usage', checked: policy.usageToken !== false, onchange: (e) => { policy.usageToken = e.target.checked; update(); } });
  const save = async (body, msg) => {
    const updated = await api(`/api/sites/${s.id}/robots`, { method: 'PUT', json: body });
    Object.assign(s, updated);
    toast(msg);
    await load();
  };
  const robotsUrl = `${location.origin}/r/${s.key}/robots.txt`;

  v.append(h('div', { class: 'grid two' },
    panel({ title: 'Policy', sub: 'Allow or block each purpose of visit.' },
      ...purposeRows,
      h('details', { style: { margin: '14px 0' } }, h('summary', {}, 'Per-bot overrides'), overridesBox),
      h('div', { class: 'field' }, h('label', { for: 'rp-paths' }, 'Paths no crawler may fetch, one per line'), Object.assign(paths, { id: 'rp-paths' })),
      h('div', { class: 'field' }, h('label', { for: 'rp-sitemap' }, 'Sitemap URL'), Object.assign(sitemap, { id: 'rp-sitemap' })),
      h('label', { class: 'check-label', for: 'usage' }, usage, h('span', {}, 'When training is blocked, also add the shared ', h('code', {}, '__usage_ai-training'), ' token (honoured by Google and Bing from early 2027)'))),
    panel({ title: 'Generated robots.txt' },
      preview,
      h('div', { class: 'row-flex', style: { marginTop: '12px' } },
        h('button', { class: 'btn primary', type: 'button', onclick: () => save({ policy }, 'Saved. Compliance now checks against these rules.') }, 'Save as this site’s robots.txt'),
        h('button', { class: 'btn', type: 'button', onclick: () => copy(previewText) }, icon('copy'), 'Copy')),
      h('p', { class: 'muted', style: { fontSize: '12.5px', marginTop: '10px' } }, 'Publish it at your site’s /robots.txt. Once saved it is also served at ', h('a', { href: robotsUrl, target: '_blank', rel: 'noopener' }, robotsUrl), ', so a Worker or proxy can pass it through.')),
  ));
  update();

  const existing = h('textarea', { rows: 8, placeholder: 'User-agent: *\nDisallow: /admin', 'aria-label': 'Your robots.txt' }, s.robots_text || '');
  v.append(h('div', { class: 'grid two' },
    panel({ title: 'Already have a robots.txt?', sub: 'Paste it to check compliance against your current rules instead.' }, existing,
      h('div', { class: 'row-flex', style: { marginTop: '10px' } }, h('button', { class: 'btn', type: 'button', onclick: () => save({ text: existing.value }, 'Saved your robots.txt.') }, 'Save pasted robots.txt'))),
    panel({ title: 'Compliance', sub: s.robots_text ? 'Requests by real (or unchecked) bots to paths your saved robots.txt disallows for them. Spoofed requests are left out, so no vendor is blamed for an impostor.' : 'Save a robots.txt to start checking. Only requests after saving are checked.' },
      table(
        [
          { label: 'Bot', render: (r) => h('div', {}, h('span', { class: 'strong' }, r.bot_name), h('span', { class: 'sub-line' }, r.company)) },
          { label: 'ID check', render: (r) => idCheck(r.verification) },
          { label: 'Disallowed requests', key: 'n', num: true },
          { label: 'Most-hit page', render: (r) => h('span', { class: 'mono' }, r.top_page || '') },
          { label: 'Last seen', render: (r) => timeAgo(r.last), muted: true },
        ],
        d.compliance,
        { empty: s.robots_text ? 'No violations in this period.' : 'No rules saved yet.' },
      )),
  ));
}

// ---------- Setup ----------

function setup(v, d) {
  const s = site();
  const name = h('input', { type: 'text', placeholder: 'Site name', required: true, 'aria-label': 'Site name' });
  const domain = h('input', { type: 'text', placeholder: 'example.com', 'aria-label': 'Domain' });
  v.append(panel({ title: 'Sites', sub: 'Each site has its own key. The detection script only accepts beacons from the site’s domain and its subdomains.' },
    table(
      [
        { label: 'Name', render: (x) => h('span', {}, h('span', { class: 'strong' }, x.name), x.demo ? h('span', { class: 'pill accent', style: { marginLeft: '8px' } }, 'Sample data') : null) },
        { label: 'Domain', key: 'domain', muted: true },
        { label: 'Site key', render: (x) => h('span', { class: 'row-flex', style: { flexWrap: 'nowrap' } }, h('code', {}, x.key), h('button', { class: 'btn small', type: 'button', onclick: () => copy(x.key) }, icon('copy'), 'Copy')) },
        { label: 'Created', render: (x) => timeAgo(x.created), muted: true },
        {
          label: '',
          render: (x) => h('button', {
            class: 'btn small danger',
            type: 'button',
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
      { empty: 'No sites yet. Add your first one below.' },
    ),
    h('form', {
      class: 'row-flex',
      style: { marginTop: '14px' },
      onsubmit: async (e) => {
        e.preventDefault();
        const created = await api('/api/sites', { method: 'POST', json: { name: name.value, domain: domain.value } });
        state.siteId = created.id;
        localStorage.setItem('aa_site', created.id);
        toast('Site added');
        init();
      },
    }, name, domain, h('button', { class: 'btn primary', type: 'submit' }, 'Add site'))));
  if (!s) return;

  const snipBox = h('div', {}, h('div', { class: 'skeleton', style: { height: '200px' } }));
  v.append(panel({ title: `Install on ${s.domain || s.name}`, sub: 'Pick where your site runs. Collectors report every request server-side, the only way to see crawlers, since they never run JavaScript.' }, snipBox));
  api(`/api/sites/${s.id}/snippets`).then((list) => {
    let active = list[0].id;
    const draw = () => {
      const sn = list.find((x) => x.id === active);
      snipBox.replaceChildren(
        h('div', { class: 'seg', style: { marginBottom: '12px' } }, list.map((x) => h('button', { type: 'button', 'aria-pressed': String(x.id === active), onclick: () => { active = x.id; draw(); } }, x.title))),
        h('p', { class: 'muted', style: { marginBottom: '10px' } }, sn.note),
        h('pre', { class: 'code' }, sn.code),
        h('div', { class: 'row-flex', style: { marginTop: '10px' } }, h('button', { class: 'btn', type: 'button', onclick: () => copy(sn.code) }, icon('copy'), 'Copy code')));
    };
    draw();
  }).catch(() => {});

  const file = h('input', { type: 'file', accept: '.log,.txt,text/plain', 'aria-label': 'Access log file' });
  const result = h('span', { class: 'muted' });
  v.append(h('div', { class: 'grid two' },
    panel({ title: 'Upload an access log', sub: 'nginx or Apache “combined” format, up to 50 MB. Each line is verified and classified like live traffic.' },
      h('div', { class: 'row-flex' }, file,
        h('button', {
          class: 'btn primary',
          type: 'button',
          onclick: async () => {
            if (!file.files[0]) return toast('Choose a log file first');
            result.textContent = 'Importing…';
            try {
              // Sent in ~2 MB pieces: hosted functions (Vercel) reject request bodies over 4.5 MB.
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
      h('p', { style: { marginTop: '10px' } }, result)),
    registryPanel(d),
  ));

  const regBox = h('div', {}, h('div', { class: 'skeleton', style: { height: '200px' } }));
  v.append(panel({ title: 'Known AI bots', sub: 'Edit src/registry.js to add bots.' }, regBox));
  ensureRegistry().then((reg) => {
    regBox.replaceChildren(table(
      [
        { label: 'Bot', render: (b) => h('span', {}, h('span', { class: 'strong' }, b.name), b.control ? h('span', { class: 'chip', style: { marginLeft: '8px' } }, 'robots.txt token only') : null) },
        { label: 'Company', key: 'company' },
        { label: 'Purpose', render: (b) => stamp(b.purpose) },
        { label: 'Follows robots.txt', render: (b) => ({ yes: 'Yes', partial: 'Partly', no: 'Generally not', unknown: 'Not stated' })[b.robots] },
        {
          label: 'Checked by',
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
    ));
  }).catch(() => {});
}

function registryPanel(d) {
  const list = d?.registry || [];
  const btn = h('button', {
    class: 'btn',
    type: 'button',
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
  return panel({ title: 'Vendor IP lists', sub: `Refreshed every 24 hours; the last good copy is kept if a download fails. Stored in ${d?.storage || 'the database'}.`, actions: btn },
    d?.dns
      ? h('p', { style: { marginBottom: '10px' } }, d.dns.healthy
          ? pill('good', 'check', `Reverse DNS working (${d.dns.mode})`)
          : pill('critical', 'x', 'Reverse DNS not working: DNS-verified bots show as unchecked. Set DNS_SERVERS.'))
      : null,
    table(
      [
        { label: 'List', render: (r) => h('div', {}, h('span', { class: 'strong' }, r.company), h('span', { class: 'sub-line mono' }, r.id)) },
        { label: 'Ranges', key: 'count', num: true },
        { label: 'Status', render: (r) => (r.loaded ? pill(r.error ? 'warning' : 'good', r.error ? 'alert' : 'check', r.error ? 'Loaded, last refresh failed' : 'Loaded') : pill('critical', 'x', r.error || 'Not loaded')) },
        { label: 'Fetched', render: (r) => timeAgo(r.fetched), muted: true },
      ],
      list,
    ));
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
    state.data = null;
    if (state.view !== 'setup') location.hash = 'setup';
    render();
    return;
  }
  localStorage.setItem('aa_site', state.siteId);
  state.data = null;
  render();
  try {
    await load();
  } catch (e) {
    if (!(e instanceof AuthError)) $('#view').replaceChildren(h('p', { class: 'empty' }, e.message));
  }
}

const closeNav = () => {
  $('#app').classList.remove('nav-open');
  $('#menu').setAttribute('aria-expanded', 'false');
};
$('#menu').addEventListener('click', () => {
  const open = $('#app').classList.toggle('nav-open');
  $('#menu').setAttribute('aria-expanded', String(open));
});
$('#scrim').addEventListener('click', closeNav);
$('#nav').addEventListener('click', (e) => e.target.closest('a') && closeNav());
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeNav());

$('#site').addEventListener('change', (e) => {
  state.siteId = e.target.value;
  localStorage.setItem('aa_site', state.siteId);
  state.hitFilter.bot = '';
  state.data = null;
  render();
  load().catch(() => {});
});
$('#range').addEventListener('change', (e) => {
  state.days = Number(e.target.value);
  localStorage.setItem('aa_days', String(state.days));
  load().catch(() => {});
});
$('#theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('aa_theme', next);
  renderShell();
});
$('#signout').addEventListener('click', () => {
  localStorage.removeItem('aa_token');
  state.token = '';
  state.data = null;
  showLogin();
});
window.addEventListener('hashchange', () => {
  readHash();
  render();
  window.scrollTo(0, 0);
});
let resizeTimer;
let lastWidth = window.innerWidth;
window.addEventListener('resize', () => {
  if (window.innerWidth === lastWidth) return;
  lastWidth = window.innerWidth;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state.view === 'overview' && state.data && render(), 150);
});
document.addEventListener('scroll', hideTip, { passive: true });

readHash();
init();
// Keep the view fresh while open. Every 5 minutes: each refresh is a set of aggregate queries,
// which a hosted database such as Turso bills by rows read.
setInterval(() => {
  if (document.visibilityState === 'visible' && state.siteId && !['robots', 'setup'].includes(state.view)) load().catch(() => {});
}, 300000);
