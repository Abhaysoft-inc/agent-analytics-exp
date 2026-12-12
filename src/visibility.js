// AI visibility: what assistants read on the site and what came of it.
//
// No assistant sends the user's prompt. What a site can see is the live fetch an assistant
// makes while answering (ChatGPT-User, Claude-User, Perplexity-User...) and the click a person
// makes from the answer. This module turns those two streams into:
//   - likely questions: fetches by one assistant within seconds of each other answer one
//     question; the pages read together, and their URLs, say what it was about
//   - citation clicks: a click from an assistant onto a page that assistant fetched shortly
//     before, which means the page was cited in the answer and someone followed it
//   - bot journeys: a bot's requests split into visits, in order, with recrawl rates
// Everything here is an inference and the dashboard labels it as one.

import { REFERRAL_SOURCES } from './referrals.js';

export const QUESTION_GAP_MS = 45_000;
export const CLICK_WINDOW_MS = 60 * 60_000;
export const VISIT_GAP_MS = 30 * 60_000;

const NAME_BY_COMPANY = Object.fromEntries(REFERRAL_SOURCES.map((s) => [s.company, s.name]));
const COMPANY_BY_REFERRAL = Object.fromEntries(REFERRAL_SOURCES.map((s) => [s.id, s.company]));

/** The assistant a person talks to, for the company whose fetcher made a request. */
export const assistantName = (company) => NAME_BY_COMPANY[company] || company || 'Unknown';

// Path segments that name a section, not a subject.
const GENERIC = new Set([
  'www', 'index', 'page', 'pages', 'blog', 'blogs', 'post', 'posts', 'article', 'articles', 'docs', 'doc', 'en', 'category',
  'categories', 'tag', 'tags', 'p', 'news', 'products', 'product', 'collections', 'collection', 'shop', 'store', 'item', 'items',
  'amp', 'guides', 'guide', 'resources', 'learn',
]);
// Words too small to count as a topic on their own.
const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'with', 'by', 'at', 'is', 'are', 'your', 'my', 'vs', 'how', 'what', 'why']);

/** The words of a page's meaningful path segments, in order: "/blog/how-to-track-ai.html" gives how, to, track, ai. */
function slugWords(page) {
  const out = [];
  for (const seg of String(page || '/').split('?')[0].split('/')) {
    let s = seg;
    try {
      s = decodeURIComponent(seg);
    } catch { /* keep raw */ }
    s = s.toLowerCase().replace(/\.(html?|php|aspx?|md|txt)$/, '');
    if (!s || GENERIC.has(s) || /^\d+$/.test(s)) continue;
    out.push(...s.split(/[-_.+\s]+/).filter(Boolean));
  }
  return out;
}
const content = (words) => words.filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));
const sentence = (words) => (words.length ? words.join(' ').replace(/^./, (c) => c.toUpperCase()) : '');

/**
 * A topic line for a set of pages, guessed from their URLs. The most specific page (most subject
 * words) gives the phrase; subject words from the other pages that it lacks become keywords.
 */
export function topicFor(pages) {
  const lists = pages.map((p) => ({ page: p, words: slugWords(p) }));
  if (!lists.some((l) => content(l.words).length)) return { topic: pages.includes('/') ? 'Home page' : 'Untitled pages', keywords: [] };
  const main = lists.reduce((a, b) => (content(b.words).length > content(a.words).length ? b : a));
  const seen = new Set(content(main.words));
  const keywords = [];
  for (const l of lists) {
    if (l === main) continue;
    for (const w of content(l.words)) {
      if (!seen.has(w)) {
        seen.add(w);
        keywords.push(w);
      }
    }
  }
  return { topic: sentence(main.words), keywords: keywords.slice(0, 4) };
}

/**
 * @param {Array<{ts:number, company:string, bot_id:string, bot_name:string, page:string, verification:string}>} fetches
 *   live-fetch hits, any order
 * @param {Array<{ts:number, referral:string, page:string}>} clicks  visits referred by an assistant, any order
 */
export function analyzeVisibility(fetches, clicks) {
  const byTime = [...fetches].sort((a, b) => a.ts - b.ts);

  // Questions: per company, consecutive fetches no more than QUESTION_GAP_MS apart.
  const open = new Map();
  const questions = [];
  for (const f of byTime) {
    const company = f.company || 'Unknown';
    let q = open.get(company);
    if (!q || f.ts - q.end > QUESTION_GAP_MS) {
      q = { company, assistant: assistantName(company), bots: new Set(), start: f.ts, end: f.ts, pages: [], fetches: 0, verified: false, clicks: 0 };
      open.set(company, q);
      questions.push(q);
    }
    q.end = f.ts;
    q.fetches += 1;
    q.bots.add(f.bot_name || f.bot_id);
    if (f.verification === 'verified') q.verified = true;
    if (!q.pages.includes(f.page)) q.pages.push(f.page);
  }

  // Index fetches by company and page, to match clicks against.
  const fetchIndex = new Map();
  for (const f of byTime) {
    const k = `${f.company}|${f.page}`;
    if (!fetchIndex.has(k)) fetchIndex.set(k, []);
    fetchIndex.get(k).push(f.ts);
  }
  const questionAt = (company, page, ts) => {
    // The latest question by this company that read this page at or before ts.
    for (let i = questions.length - 1; i >= 0; i--) {
      const q = questions[i];
      if (q.company === company && q.start <= ts && q.pages.includes(page)) return q;
    }
    return null;
  };

  const matches = [];
  const clickList = [...clicks].sort((a, b) => a.ts - b.ts);
  for (const c of clickList) {
    const company = COMPANY_BY_REFERRAL[c.referral];
    const times = company ? fetchIndex.get(`${company}|${c.page}`) : null;
    if (!times) continue;
    let fetchedAt = null;
    for (let i = times.length - 1; i >= 0; i--) {
      if (times[i] <= c.ts) {
        fetchedAt = times[i];
        break;
      }
    }
    if (fetchedAt === null || c.ts - fetchedAt > CLICK_WINDOW_MS) continue;
    const q = questionAt(company, c.page, fetchedAt);
    if (q) q.clicks += 1;
    matches.push({ assistant: assistantName(company), company, page: c.page, fetchedAt, clickedAt: c.ts, gapMs: c.ts - fetchedAt, topic: q ? topicFor(q.pages).topic : '' });
  }

  // Shape the questions and roll up repeats of the same page set.
  const shaped = questions.map((q) => {
    const { topic, keywords } = topicFor(q.pages);
    return {
      assistant: q.assistant,
      company: q.company,
      bots: [...q.bots],
      start: q.start,
      end: q.end,
      pages: q.pages,
      fetches: q.fetches,
      verification: q.verified ? 'verified' : 'unverifiable',
      clicks: q.clicks,
      topic,
      keywords,
    };
  });
  const topics = new Map();
  for (const q of shaped) {
    const key = [...q.pages].sort().join('\n');
    const t = topics.get(key) || { topic: q.topic, keywords: q.keywords, pages: q.pages, count: 0, clicks: 0, assistants: {}, last: 0 };
    t.count += 1;
    t.clicks += q.clicks;
    t.assistants[q.assistant] = (t.assistants[q.assistant] || 0) + 1;
    t.last = Math.max(t.last, q.end);
    topics.set(key, t);
  }

  // Per assistant and per page.
  const assistants = new Map();
  const pages = new Map();
  const bump = (map, key, init, field, n = 1) => {
    const row = map.get(key) || { ...init };
    row[field] += n;
    map.set(key, row);
    return row;
  };
  const aInit = (name, company) => ({ assistant: name, company, fetches: 0, questions: 0, clicks: 0, matched: 0 });
  const pInit = (page) => ({ page, fetches: 0, questions: 0, clicks: 0, matched: 0 });
  for (const f of byTime) {
    bump(assistants, f.company, aInit(assistantName(f.company), f.company), 'fetches');
    bump(pages, f.page, pInit(f.page), 'fetches');
  }
  for (const q of shaped) {
    bump(assistants, q.company, aInit(q.assistant, q.company), 'questions');
    for (const p of q.pages) bump(pages, p, pInit(p), 'questions');
  }
  for (const c of clickList) {
    const company = COMPANY_BY_REFERRAL[c.referral] || c.referral;
    bump(assistants, company, aInit(assistantName(company), company), 'clicks');
    bump(pages, c.page, pInit(c.page), 'clicks');
  }
  for (const m of matches) {
    bump(assistants, m.company, aInit(m.assistant, m.company), 'matched');
    bump(pages, m.page, pInit(m.page), 'matched');
  }

  return {
    totals: { fetches: byTime.length, questions: shaped.length, clicks: clickList.length, matched: matches.length },
    questions: shaped.reverse(),
    topics: [...topics.values()].sort((a, b) => b.count - a.count || b.last - a.last),
    matches: matches.reverse(),
    assistants: [...assistants.values()].sort((a, b) => b.fetches + b.clicks - (a.fetches + a.clicks)),
    pages: [...pages.values()].sort((a, b) => b.questions - a.questions || b.fetches - a.fetches),
  };
}

/**
 * A bot's requests, newest last in each visit. Visits split where the bot was quiet for
 * VISIT_GAP_MS. Pages carry how often the bot came back to them.
 * @param {Array<{ts:number, page:string, path:string, method:string, status:number, verification:string, robots_allowed:number|null, ip:string}>} hits
 */
export function botJourney(hits, { maxVisits = 40, maxHitsPerVisit = 60 } = {}) {
  const byTime = [...hits].sort((a, b) => a.ts - b.ts);
  const visits = [];
  let cur = null;
  for (const h of byTime) {
    if (!cur || h.ts - cur.end > VISIT_GAP_MS) {
      cur = { start: h.ts, end: h.ts, hits: [], requests: 0, pages: new Set(), robotsFirst: h.page === '/robots.txt', disallowed: 0, errors: 0, verification: {} };
      visits.push(cur);
    }
    cur.end = h.ts;
    cur.requests += 1;
    cur.pages.add(h.page);
    if (h.robots_allowed === 0) cur.disallowed += 1;
    if (h.status >= 400) cur.errors += 1;
    cur.verification[h.verification || 'none'] = (cur.verification[h.verification || 'none'] || 0) + 1;
    if (cur.hits.length < maxHitsPerVisit) {
      cur.hits.push({ ts: h.ts, page: h.page, path: h.path, method: h.method, status: h.status, verification: h.verification, robots_allowed: h.robots_allowed });
    }
  }

  const pageStats = new Map();
  for (const h of byTime) {
    const s = pageStats.get(h.page) || { page: h.page, n: 0, first: h.ts, last: h.ts, visits: new Set() };
    s.n += 1;
    s.last = h.ts;
    pageStats.set(h.page, s);
  }
  visits.forEach((v, i) => {
    for (const p of v.pages) pageStats.get(p).visits.add(i);
  });

  const robotsChecked = visits.filter((v) => v.robotsFirst).length;
  const verification = {};
  for (const h of byTime) verification[h.verification || 'none'] = (verification[h.verification || 'none'] || 0) + 1;

  return {
    totals: {
      requests: byTime.length,
      visits: visits.length,
      pages: pageStats.size,
      robotsChecked,
      avgPagesPerVisit: visits.length ? Math.round((visits.reduce((a, v) => a + v.pages.size, 0) / visits.length) * 10) / 10 : 0,
      disallowed: visits.reduce((a, v) => a + v.disallowed, 0),
      errors: visits.reduce((a, v) => a + v.errors, 0),
      first: byTime[0]?.ts || null,
      last: byTime.at(-1)?.ts || null,
    },
    verification,
    visits: visits
      .slice(-maxVisits)
      .reverse()
      .map((v) => ({ ...v, pages: v.pages.size, truncated: v.requests > v.hits.length })),
    pages: [...pageStats.values()]
      .map((s) => ({
        page: s.page,
        n: s.n,
        visits: s.visits.size,
        first: s.first,
        last: s.last,
        // Average time between visits that fetched this page: how often the bot recrawls it.
        recrawlMs: s.visits.size > 1 ? Math.round((s.last - s.first) / (s.visits.size - 1)) : null,
      }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 50),
  };
}
