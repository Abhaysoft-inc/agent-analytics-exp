// Page-level AEO/GEO analysis built from data the tracker already has:
//   - coverage:   which sitemap pages each kind of AI bot read, and which no AI read at all
//   - zero-click: pages assistants read for people's questions that almost never send a visitor
//   - freshness:  how long after a page changed each AI company read it again
//   - errors:     error responses and robots.txt blocks served to AI bots
//   - quality:    how visitors from AI assistants behave compared with search and other sources
// All functions are pure: they take rows from db.js and return plain objects for the API.

import { pageForms } from './sitemap.js';
import { assistantName } from './visibility.js';
import { REFERRAL_SOURCES } from './referrals.js';

const DAY = 86400000;
export const PURPOSES = ['training', 'search', 'user-fetch', 'agent', 'other'];

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Company names, most recent reader first. */
const byRecent = (m) => [...m.entries()].filter(([c]) => c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);

/** Read stats per logged page: {page -> {purpose -> {n, last}, companies:Set, total, last}}. */
function readsByPage(reads) {
  const map = new Map();
  for (const r of reads) {
    const p = map.get(r.page) || { byPurpose: {}, companies: new Map(), total: 0, last: 0 };
    const b = p.byPurpose[r.purpose] || { n: 0, last: 0 };
    b.n += r.n;
    b.last = Math.max(b.last, r.last);
    p.byPurpose[r.purpose] = b;
    p.companies.set(r.company, Math.max(p.companies.get(r.company) || 0, r.last));
    p.total += r.n;
    p.last = Math.max(p.last, r.last);
    map.set(r.page, p);
  }
  return map;
}

function mergeForms(map, page) {
  const out = { byPurpose: {}, companies: new Map(), total: 0, last: 0 };
  for (const form of pageForms(page)) {
    const p = map.get(form);
    if (!p) continue;
    for (const [k, v] of Object.entries(p.byPurpose)) {
      const b = out.byPurpose[k] || { n: 0, last: 0 };
      b.n += v.n;
      b.last = Math.max(b.last, v.last);
      out.byPurpose[k] = b;
    }
    for (const [c, last] of p.companies) out.companies.set(c, Math.max(out.companies.get(c) || 0, last));
    out.total += p.total;
    out.last = Math.max(out.last, p.last);
  }
  return out;
}

/**
 * Coverage of the sitemap by AI bots in the period.
 * status: 'unread' (no AI read it), 'stale' (changed after the last search-index read), 'covered'.
 */
export function coverage(sitemap, reads) {
  const map = readsByPage(reads);
  const inSitemap = new Set();
  const pages = sitemap.map((s) => {
    for (const f of pageForms(s.page)) inSitemap.add(f);
    const r = mergeForms(map, s.page);
    const last = (p) => r.byPurpose[p]?.last || null;
    const searchLast = last('search');
    let status = 'covered';
    if (!r.total) status = 'unread';
    else if (s.lastmod && (!searchLast || searchLast < s.lastmod)) status = 'stale';
    return {
      page: s.page,
      url: s.url,
      lastmod: s.lastmod,
      reads: r.total,
      last: r.last || null,
      training: last('training'),
      search: searchLast,
      userFetch: last('user-fetch'),
      agent: last('agent'),
      companies: byRecent(r.companies),
      status,
    };
  });
  // Pages AI read that the sitemap does not list (often old URLs, parameters or missing pages).
  const outside = [];
  for (const [page, p] of map) {
    if (!inSitemap.has(page)) outside.push({ page, reads: p.total, last: p.last, companies: byRecent(p.companies) });
  }
  outside.sort((a, b) => b.reads - a.reads);
  const companies = new Map();
  for (const p of pages) for (const c of p.companies) companies.set(c, (companies.get(c) || 0) + 1);
  const count = (st) => pages.filter((p) => p.status === st).length;
  return {
    totals: {
      pages: pages.length,
      read: pages.length - count('unread'),
      unread: count('unread'),
      stale: count('stale'),
      searchIndexed: pages.filter((p) => p.search).length,
      liveFetched: pages.filter((p) => p.userFetch).length,
      trained: pages.filter((p) => p.training).length,
      outside: outside.length,
    },
    pages: pages.sort((a, b) => ({ unread: 0, stale: 1, covered: 2 })[a.status] - ({ unread: 0, stale: 1, covered: 2 })[b.status] || b.reads - a.reads || a.page.localeCompare(b.page)),
    outside: outside.slice(0, 200),
    companies: [...companies.entries()].map(([company, pages]) => ({ company, pages })).sort((a, b) => b.pages - a.pages),
  };
}

/**
 * Zero-click pages: read live for people's questions, but rarely or never clicked from the answer.
 * Uses analyzeVisibility().pages and .assistants (fetches, questions, clicks, matched per page).
 */
export function zeroClick(visPages, visAssistants, { minQuestions = 2 } = {}) {
  const pages = visPages
    .filter((p) => p.questions > 0 || p.clicks > 0)
    .map((p) => ({ ...p, clickRate: p.questions ? Math.round((p.clicks / p.questions) * 1000) / 10 : null }))
    .sort((a, b) => b.questions - a.questions || a.clicks - b.clicks);
  const zero = pages.filter((p) => p.questions >= minQuestions && p.clicks === 0);
  const questions = pages.reduce((a, p) => a + p.questions, 0);
  const clicks = visAssistants.reduce((a, x) => a + x.clicks, 0);
  const totalQuestions = visAssistants.reduce((a, x) => a + x.questions, 0);
  return {
    totals: {
      pages: pages.length,
      zeroClick: zero.length,
      questions: totalQuestions,
      clicks,
      clicksPer100: totalQuestions ? Math.round((clicks / totalQuestions) * 1000) / 10 : null,
      zeroClickShare: questions ? Math.round((zero.reduce((a, p) => a + p.questions, 0) / questions) * 1000) / 10 : null,
    },
    pages: pages.slice(0, 300),
    assistants: visAssistants
      .filter((a) => a.questions || a.clicks)
      .map((a) => ({ ...a, clicksPer100: a.questions ? Math.round((a.clicks / a.questions) * 1000) / 10 : null })),
  };
}

/**
 * Update speed: for pages whose sitemap lastmod falls in the period, how long until each AI company
 * read them again (search-index reads first, any read as the fallback).
 */
export function freshness(sitemap, afterChange, { from, to }) {
  const changed = sitemap.filter((s) => s.lastmod && s.lastmod >= from && s.lastmod < to);
  const byPage = new Map();
  for (const r of afterChange) {
    const rows = byPage.get(r.page) || [];
    rows.push(r);
    byPage.set(r.page, rows);
  }
  const companyLags = new Map();
  const pages = changed.map((s) => {
    const rows = pageForms(s.page).flatMap((f) => byPage.get(f) || []);
    const firstBy = new Map(); // company -> {search, any}
    for (const r of rows) {
      const c = firstBy.get(r.company) || { search: null, any: null };
      if (r.purpose === 'search') c.search = c.search ? Math.min(c.search, r.first) : r.first;
      c.any = c.any ? Math.min(c.any, r.first) : r.first;
      firstBy.set(r.company, c);
    }
    const companies = [...firstBy.entries()].map(([company, f]) => {
      const lag = (f.search || f.any) - s.lastmod;
      const list = companyLags.get(company) || { search: [], any: [] };
      if (f.search) list.search.push(f.search - s.lastmod);
      list.any.push(f.any - s.lastmod);
      companyLags.set(company, list);
      return { company, first: f.search || f.any, lag, searchRead: !!f.search };
    }).sort((a, b) => a.lag - b.lag);
    const firstAny = rows.length ? Math.min(...rows.map((r) => r.first)) : null;
    return { page: s.page, lastmod: s.lastmod, firstRead: firstAny, lag: firstAny ? firstAny - s.lastmod : null, companies };
  }).sort((a, b) => b.lastmod - a.lastmod);
  const lags = pages.filter((p) => p.lag !== null).map((p) => p.lag);
  return {
    totals: {
      changed: pages.length,
      reread: lags.length,
      waiting: pages.length - lags.length,
      medianLag: median(lags),
    },
    pages: pages.slice(0, 300),
    companies: [...companyLags.entries()].map(([company, l]) => ({
      company,
      pages: l.any.length,
      medianSearch: median(l.search),
      medianAny: median(l.any),
    })).sort((a, b) => b.pages - a.pages),
  };
}

/** Errors and robots.txt blocks served to AI bots, rolled up per page. */
export function aiErrorReport(rows) {
  // Two different problems: pages that fail (4xx/5xx: fix the site) and pages bots fetch
  // although robots.txt disallows them (a policy question, not a broken page).
  const failing = new Map();
  const blockedPages = new Map();
  const byStatus = new Map();
  let failed = 0;
  let blocked = 0;
  const bump = (map, r) => {
    const p = map.get(r.page) || { page: r.page, n: 0, statuses: new Set(), bots: new Map(), last: 0 };
    p.n += r.n;
    if (r.status >= 400) p.statuses.add(r.status);
    const name = r.bot_name || r.bot_id || 'Unknown';
    p.bots.set(name, (p.bots.get(name) || 0) + r.n);
    p.last = Math.max(p.last, r.last);
    map.set(r.page, p);
  };
  for (const r of rows) {
    if (r.status >= 400) {
      bump(failing, r);
      failed += r.n;
      const k = r.status >= 500 ? '5xx' : String(r.status);
      byStatus.set(k, (byStatus.get(k) || 0) + r.n);
    }
    if (r.blocked) {
      bump(blockedPages, r);
      blocked += r.n;
    }
  }
  const finish = (p) => ({
    page: p.page,
    n: p.n,
    statuses: [...p.statuses].sort(),
    bots: [...p.bots.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n })),
    last: p.last,
  });
  const pages = [...failing.values()].map((p) => ({ ...finish(p), fix: fixFor([...p.statuses]) })).sort((a, b) => b.n - a.n);
  const blockedList = [...blockedPages.values()].map(finish).sort((a, b) => b.n - a.n);
  return {
    totals: { requests: failed, pages: pages.length, blocked, blockedPages: blockedList.length, notFound: byStatus.get('404') || 0, serverErrors: byStatus.get('5xx') || 0 },
    byStatus: [...byStatus.entries()].map(([status, n]) => ({ status, n })).sort((a, b) => b.n - a.n),
    pages: pages.slice(0, 300),
    blocked: blockedList.slice(0, 300),
  };
}

function fixFor(statuses) {
  if (statuses.some((s) => s >= 500)) return 'Server error: check the page renders without errors for bots.';
  if (statuses.includes(404) || statuses.includes(410)) return 'Not found: redirect it to the right page, or remove links to it.';
  if (statuses.includes(403) || statuses.includes(401)) return 'Access denied: a firewall or bot protection may be blocking AI bots.';
  if (statuses.includes(429)) return 'Rate limited: AI bots are being throttled.';
  return 'Check why this page fails for bots.';
}

const SEARCH_ENGINES = [
  ['Google', /(^|\.)google\.[a-z.]+$/],
  ['Bing', /(^|\.)bing\.com$/],
  ['DuckDuckGo', /(^|\.)duckduckgo\.com$/],
  ['Yahoo', /(^|\.)yahoo\.com$/],
  ['Yandex', /(^|\.)yandex\.[a-z.]+$/],
];
const AI_NAME = Object.fromEntries(REFERRAL_SOURCES.map((s) => [s.id, s.name]));

/** Groups a session under the source that sent it. */
export function sourceOf(s, ownDomain = '') {
  if (s.referral) return { group: 'AI assistants', source: AI_NAME[s.referral] || s.referral };
  let host = '';
  try {
    host = new URL(s.referrer).hostname.toLowerCase();
  } catch { /* none */ }
  if (!host) return { group: 'Direct', source: 'Direct or unknown' };
  for (const [name, re] of SEARCH_ENGINES) if (re.test(host)) return { group: 'Search engines', source: name };
  if (ownDomain && (host === ownDomain || host.endsWith('.' + ownDomain))) return { group: 'Internal', source: 'Your own pages' };
  return { group: 'Other websites', source: host.replace(/^www\./, '') };
}

/** Engagement of browser sessions by source: AI assistants against search engines and the rest. */
export function visitorQuality(sessions, ownDomain = '') {
  const groups = new Map();
  const sources = new Map();
  const add = (map, key, init, s) => {
    const g = map.get(key) || { ...init, sessions: 0, pages: 0, durations: [], bounced: 0, agents: 0 };
    g.sessions++;
    g.pages += s.pages || 1;
    g.durations.push(s.duration || 0);
    if ((s.pages || 1) <= 1 && (s.duration || 0) < 10_000) g.bounced++;
    if (s.label === 'agent') g.agents++;
    map.set(key, g);
  };
  for (const s of sessions) {
    const { group, source } = sourceOf(s, ownDomain);
    if (group === 'Internal') continue;
    add(groups, group, { group }, s);
    add(sources, source, { source, group }, s);
  }
  const shape = (g) => ({
    ...g,
    durations: undefined,
    pagesPerSession: g.sessions ? Math.round((g.pages / g.sessions) * 10) / 10 : 0,
    medianDuration: median(g.durations) || 0,
    bounceRate: g.sessions ? Math.round((g.bounced / g.sessions) * 1000) / 10 : 0,
    agentShare: g.sessions ? Math.round((g.agents / g.sessions) * 1000) / 10 : 0,
  });
  const order = ['AI assistants', 'Search engines', 'Other websites', 'Direct'];
  return {
    groups: [...groups.values()].map(shape).sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group)),
    sources: [...sources.values()].map(shape).sort((a, b) => b.sessions - a.sessions).slice(0, 30),
  };
}

export { assistantName, DAY };
