// Client report. Opened from a share link (report.html#t=<token>, read-only, one site) or, by an
// admin, as a preview (report.html?site=<id>&days=<n>, using the dashboard's saved admin token).
import { fmt } from './charts.js';

const root = document.getElementById('report');

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === undefined || kid === null || kid === false) continue;
    el.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const PCT = (v) => (v === null || v === undefined ? '–' : `${fmt(v)}%`);
const day = (ts) => new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

function change(cur, prev) {
  if (!prev) return cur ? 'new this period' : 'none in either period';
  const c = Math.round(((cur - prev) / prev) * 100);
  if (c === 0) return 'same as the period before';
  return `${c > 0 ? '▲' : '▼'} ${Math.abs(c)}% vs the period before`;
}

const figure = (label, value, sub) => h('div', { class: 'fig' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, typeof value === 'number' ? fmt(value) : value), sub ? h('div', { class: 'delta' }, sub) : null);

function table(columns, rows, empty = 'Nothing in this period.') {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, columns.map((c) => h('th', { class: c.num ? 'num' : '' }, c.label)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, columns.map((c) => {
      const v = c.render ? c.render(r) : r[c.key];
      return h('td', { class: c.num ? 'num' : c.muted ? 'muted' : '' }, c.num && typeof v === 'number' ? fmt(v) : v);
    }))))));
}

const section = (title, lede, ...body) => h('section', {}, h('h2', {}, title), lede ? h('p', { class: 'lede' }, lede) : null, ...body);

function render(r) {
  const v = r.visibility;
  const domain = r.site.domain || r.site.name;
  document.title = `AI visibility report · ${domain}`;
  const out = [];
  out.push(h('header', { class: 'report-head' },
    h('div', {},
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'Agent Analytics'),
      h('h1', {}, `AI visibility report: ${domain}`),
      h('p', { class: 'meta' }, `${day(r.range.from)} to ${day(r.range.to)} (last ${r.range.days} days)${r.label ? ` · Prepared for ${r.label}` : ''}`)),
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => window.print() }, 'Print or save as PDF'))));

  if (r.site.demo) out.push(h('div', { class: 'note demo' }, h('div', {}, h('b', {}, 'Sample data. '), 'This report shows generated traffic.')));

  out.push(h('div', { class: 'figs' },
    figure('Live fetches for people’s questions', v.totals.fetches, change(v.totals.fetches, v.prev.fetches)),
    figure('Likely questions answered', v.totals.questions, change(v.totals.questions, v.prev.questions)),
    figure('Clicks from AI assistants', r.totals.referrals, change(r.totals.referrals, r.prev.referrals)),
    r.prompts ? figure('Share of voice', PCT(r.prompts.totals.share), `${fmt(r.prompts.totals.cited)} of ${fmt(r.prompts.totals.answers)} tracked answers cite ${domain}`)
      : figure('AI bot requests', r.totals.ai, change(r.totals.ai, r.prev.ai))));

  out.push(h('div', { class: 'two' },
    section('AI assistants', 'Live fetches are requests an assistant made while answering someone. Clicks are people who followed a link from the answer.',
      table([
        { label: 'Assistant', render: (a) => h('b', {}, a.assistant) },
        { label: 'Live fetches', key: 'fetches', num: true },
        { label: 'Questions', key: 'questions', num: true },
        { label: 'Clicks', key: 'clicks', num: true },
      ], v.assistants, 'No assistant activity in this period.')),
    section('What people asked about', 'Assistants never share the question. Topics are inferred from the pages an assistant read together.',
      table([
        { label: 'Topic', render: (t) => h('div', {}, h('b', {}, t.topic), t.keywords?.length ? h('span', { class: 'sub-line' }, t.keywords.join(', ')) : null) },
        { label: 'Times', key: 'count', num: true },
        { label: 'Clicks', key: 'clicks', num: true },
      ], v.topics, 'No questions inferred in this period.'))));

  if (r.prompts) {
    const engines = r.prompts.engines.filter((e) => e.answers);
    out.push(section('Tracked questions', `Each question was asked to AI assistants with web search on. “Cited” means the answer linked to ${domain}; the number is its position among the sources.`,
      table([
        { label: 'Question', render: (p) => h('b', {}, p.text) },
        ...engines.map((e) => ({
          label: e.name,
          render: (p) => {
            const c = p.cells[e.id];
            if (!c || c.error) return h('span', { class: 'no' }, '–');
            return c.cited ? h('span', { class: 'yes' }, `✓ Cited #${c.position}`) : h('span', { class: 'no' }, c.mentioned ? 'Named, no link' : '✕ Not cited');
          },
        })),
        { label: 'Share', render: (p) => PCT(p.share), num: true },
      ], r.prompts.prompts),
      h('div', { class: 'two', style: { marginTop: '18px' } },
        h('div', {}, h('h2', { style: { fontSize: '14px', marginBottom: '8px' } }, 'By assistant'),
          table([
            { label: 'Assistant', key: 'name' },
            { label: 'Share of voice', render: (e) => h('span', { class: 'nowrap' }, h('span', { class: 'bar', style: { width: `${Math.max(2, (e.share || 0) * 0.8)}px` } }), PCT(e.share)) },
            { label: 'Answers', key: 'answers', num: true },
          ], engines)),
        h('div', {}, h('h2', { style: { fontSize: '14px', marginBottom: '8px' } }, 'Sites cited most instead'),
          table([
            { label: 'Site', render: (c) => h('span', { class: 'mono' }, c.domain) },
            { label: 'Answers', key: 'answers', num: true },
            { label: 'Share', render: (c) => PCT(c.share), num: true },
          ], r.prompts.competitors, 'No other sites cited.')))));
  }

  if (r.search) {
    out.push(section('Google Search', `${fmt(r.search.totals.clicks)} clicks from ${fmt(r.search.totals.impressions)} impressions, average position ${r.search.totals.position ?? '–'}. Question-style searches are the ones AI assistants answer directly.`,
      h('div', { class: 'two' },
        table([
          { label: 'Top queries', render: (q) => q.query },
          { label: 'Clicks', key: 'clicks', num: true },
          { label: 'Pos.', key: 'position', num: true },
        ], r.search.queries),
        table([
          { label: 'Question queries', render: (q) => q.query },
          { label: 'Clicks', key: 'clicks', num: true },
          { label: 'Impr.', key: 'impressions', num: true },
        ], r.search.questionQueries, 'No question-style queries.'))));
  }

  out.push(h('div', { class: 'two' },
    section('Pages AI reads most', r.coverage ? `${fmt(r.coverage.read)} of ${fmt(r.coverage.pages)} sitemap pages were read by AI in this period; ${fmt(r.coverage.unread)} were not read at all.` : null,
      table([
        { label: 'Page', render: (p) => h('span', { class: 'mono' }, p.page) },
        { label: 'AI requests', key: 'n', num: true },
        { label: 'Live fetches', key: 'user_fetch', num: true },
        { label: 'AI clicks', key: 'referrals', num: true },
      ], r.pages)),
    section('Visitors by source', 'Browser visits from AI assistants compared with search engines and other sources.',
      table([
        { label: 'Source', render: (g) => h('b', {}, g.group) },
        { label: 'Visits', key: 'sessions', num: true },
        { label: 'Pages/visit', key: 'pagesPerSession', num: true },
        { label: 'Bounce', render: (g) => `${fmt(g.bounceRate)}%`, num: true },
      ], r.quality, 'No browser visits recorded.'))));

  out.push(section('Trust and safety', null,
    h('p', {}, `${fmt(r.totals.verified)} AI bot requests were verified against the vendors’ published lists. ${fmt(r.totals.impostors)} requests faked a known bot or hid AI traffic behind a browser${r.totals.impostors ? ' and were flagged' : ''}.`)));

  out.push(h('p', { class: 'foot' }, `Generated ${new Date(r.generated).toLocaleString('en-GB')}. Live fetches, clicks and verification come from server logs of ${domain}. Questions and topics are inferred from page URLs, because assistants do not share what people asked. Tracked-question answers come from each assistant's API with web search on and can differ from what a signed-in person sees.`));

  root.replaceChildren(...out);
  root.removeAttribute('aria-busy');
}

function fail(msg) {
  root.replaceChildren(h('div', { class: 'center' }, h('div', {}, h('h1', { style: { fontSize: '22px', marginBottom: '6px' } }, 'This report is not available'), h('p', { class: 'muted' }, msg))));
  root.removeAttribute('aria-busy');
}

async function main() {
  const token = new URLSearchParams(location.hash.slice(1)).get('t');
  const q = new URLSearchParams(location.search);
  let res;
  if (token) {
    res = await fetch('/api/report', { headers: { 'x-aa-share': token } });
  } else if (q.get('site')) {
    const admin = localStorage.getItem('aa_token') || '';
    res = await fetch(`/api/report?site=${encodeURIComponent(q.get('site'))}&days=${encodeURIComponent(q.get('days') || '30')}`, { headers: admin ? { authorization: `Bearer ${admin}` } : {} });
  } else {
    return fail('The link is incomplete. Ask for a new one.');
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      msg = (await res.json()).error || msg;
    } catch { /* not json */ }
    return fail(res.status === 401 ? 'Sign in to the dashboard first, then open the preview again.' : msg);
  }
  render(await res.json());
}

main().catch((e) => fail(e.message));
