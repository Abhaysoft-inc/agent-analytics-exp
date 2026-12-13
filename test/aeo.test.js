import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { parseSitemap, readSitemaps, discoverSitemaps, pageForms } from '../src/sitemap.js';
import { coverage, zeroClick, freshness, aiErrorReport, visitorQuality, sourceOf } from '../src/insights.js';
import { parseOpenAI, parsePerplexity, parseClaude, parseGemini, scoreAnswer, runEngine } from '../src/engines.js';
import { duePairs, summarizePrompts, suggestPrompts, siteEngines, runSitePrompts } from '../src/prompts.js';
import { GscClient, parseServiceAccount, gscReport, gscWindow, isQuestion } from '../src/gsc.js';
import { evaluateAlerts, citationChanges, digestText, webhookBody } from '../src/alerts.js';
import { createApp } from '../src/server.js';
import { config as baseConfig } from '../src/config.js';
import { Db } from '../src/db.js';
import { RangeStore } from '../src/ipranges.js';
import { KeyDirectory } from '../src/webbotauth.js';
import { SOURCES } from '../src/registry.js';

const DAY = 86400000;

/** A fetch stand-in that answers from a table of URL -> body (string or object). */
function fakeFetch(routes, calls = []) {
  return async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    const key = Object.keys(routes).find((k) => u === k || u.startsWith(k));
    if (!key) return new Response('not found', { status: 404 });
    const v = typeof routes[key] === 'function' ? routes[key](u, init) : routes[key];
    const body = typeof v === 'string' ? v : JSON.stringify(v);
    return new Response(body, { status: 200, headers: { 'content-type': typeof v === 'string' ? 'application/xml' : 'application/json' } });
  };
}

describe('sitemap', () => {
  test('parses page lists and sitemap indexes', () => {
    const idx = parseSitemap('<?xml version="1.0"?><sitemapindex xmlns="x"><sitemap><loc>https://a.example/s-0.xml</loc></sitemap></sitemapindex>');
    assert.deepEqual(idx, { type: 'index', sitemaps: ['https://a.example/s-0.xml'] });
    const set = parseSitemap('<urlset><url><loc>https://a.example/x?a=1&amp;b=2</loc><lastmod>2026-11-02</lastmod></url><url><loc><![CDATA[https://a.example/y]]></loc></url></urlset>');
    assert.equal(set.urls.length, 2);
    assert.equal(set.urls[0].url, 'https://a.example/x?a=1&b=2');
    assert.equal(set.urls[0].lastmod, Date.parse('2026-11-02'));
    assert.equal(set.urls[1].url, 'https://a.example/y');
    assert.equal(set.urls[1].lastmod, null);
  });

  test('follows indexes, keeps only the site’s own URLs and skips other hosts', async () => {
    const f = fakeFetch({
      'https://a.example/robots.txt': 'User-agent: *\nSitemap: https://a.example/sitemap-index.xml\nSitemap: https://evil.test/s.xml',
      'https://a.example/sitemap-index.xml': '<sitemapindex><sitemap><loc>https://a.example/s-0.xml</loc></sitemap><sitemap><loc>https://evil.test/x.xml</loc></sitemap></sitemapindex>',
      'https://a.example/s-0.xml': '<urlset><url><loc>https://a.example/</loc></url><url><loc>https://www.a.example/guide/</loc><lastmod>2026-12-01</lastmod></url><url><loc>https://other.test/p</loc></url></urlset>',
    });
    const start = await discoverSitemaps('a.example', { fetch: f });
    assert.deepEqual(start, ['https://a.example/sitemap-index.xml']);
    const r = await readSitemaps(start, 'a.example', { fetch: f });
    assert.deepEqual(r.pages.map((p) => p.page).sort(), ['/', '/guide/']);
    assert.ok(r.errors.some((e) => e.includes('evil.test')));
  });

  test('page forms treat a trailing slash as the same page', () => {
    assert.deepEqual(pageForms('/a/'), ['/a/', '/a']);
    assert.deepEqual(pageForms('/a'), ['/a', '/a/']);
    assert.deepEqual(pageForms('/'), ['/']);
  });
});

describe('insights', () => {
  const now = Date.UTC(2026, 11, 10);
  test('coverage marks unread, stale and covered pages and lists pages outside the sitemap', () => {
    const sitemap = [
      { page: '/a', url: 'https://s/a', lastmod: now - 5 * DAY },
      { page: '/b/', url: 'https://s/b/', lastmod: now - 1 * DAY },
      { page: '/c', url: 'https://s/c', lastmod: null },
    ];
    const reads = [
      { page: '/a', purpose: 'search', company: 'OpenAI', n: 3, last: now - 2 * DAY },
      { page: '/b', purpose: 'search', company: 'Perplexity', n: 1, last: now - 3 * DAY },
      { page: '/b', purpose: 'user-fetch', company: 'OpenAI', n: 2, last: now - 3 * DAY },
      { page: '/old', purpose: 'training', company: 'Anthropic', n: 4, last: now - DAY },
    ];
    const c = coverage(sitemap, reads);
    const by = Object.fromEntries(c.pages.map((p) => [p.page, p]));
    assert.equal(by['/a'].status, 'covered');
    assert.equal(by['/b/'].status, 'stale', 'changed after its last search read; trailing slash matched');
    assert.equal(by['/b/'].reads, 3);
    assert.equal(by['/c'].status, 'unread');
    assert.deepEqual(c.totals, { pages: 3, read: 2, unread: 1, stale: 1, searchIndexed: 2, liveFetched: 1, trained: 0, outside: 1 });
    assert.equal(c.outside[0].page, '/old');
    assert.equal(c.pages[0].status, 'unread', 'unread first');
  });

  test('zero-click pages are read for questions but never clicked', () => {
    const z = zeroClick(
      [
        { page: '/x', fetches: 9, questions: 5, clicks: 0, matched: 0 },
        { page: '/y', fetches: 4, questions: 2, clicks: 1, matched: 1 },
        { page: '/z', fetches: 1, questions: 1, clicks: 0, matched: 0 },
      ],
      [{ assistant: 'ChatGPT', company: 'OpenAI', fetches: 14, questions: 8, clicks: 1, matched: 1 }],
    );
    assert.equal(z.totals.zeroClick, 1);
    assert.equal(z.totals.clicksPer100, 12.5);
    assert.equal(z.pages.find((p) => p.page === '/y').clickRate, 50);
    assert.equal(z.totals.zeroClickShare, 62.5);
  });

  test('freshness measures time to the first read after a change', () => {
    const sitemap = [
      { page: '/a', lastmod: now - 4 * DAY },
      { page: '/b', lastmod: now - 2 * DAY },
      { page: '/old', lastmod: now - 90 * DAY },
    ];
    const after = [
      { page: '/a', lastmod: now - 4 * DAY, company: 'OpenAI', purpose: 'search', first: now - 3 * DAY },
      { page: '/a', lastmod: now - 4 * DAY, company: 'OpenAI', purpose: 'training', first: now - 4 * DAY + 3600000 },
      { page: '/a', lastmod: now - 4 * DAY, company: 'Anthropic', purpose: 'training', first: now - 2 * DAY },
    ];
    const f = freshness(sitemap, after, { from: now - 30 * DAY, to: now });
    assert.equal(f.totals.changed, 2);
    assert.equal(f.totals.reread, 1);
    assert.equal(f.totals.waiting, 1);
    const a = f.pages.find((p) => p.page === '/a');
    assert.equal(a.lag, 3600000, 'first read of any kind');
    assert.equal(a.companies.find((c) => c.company === 'OpenAI').lag, DAY, 'search read preferred per company');
    assert.equal(f.companies.find((c) => c.company === 'OpenAI').medianSearch, DAY);
  });

  test('AI error report separates failing pages from robots.txt blocks', () => {
    const r = aiErrorReport([
      { page: '/gone', status: 404, bot_id: 'gptbot', bot_name: 'GPTBot', blocked: 0, n: 5, last: 2 },
      { page: '/gone', status: 404, bot_id: 'claudebot', bot_name: 'ClaudeBot', blocked: 0, n: 2, last: 3 },
      { page: '/admin', status: 200, bot_id: 'gptbot', bot_name: 'GPTBot', blocked: 1, n: 1, last: 1 },
    ]);
    assert.equal(r.totals.requests, 7, 'robots-blocked fetches are not failures');
    assert.equal(r.totals.notFound, 7);
    assert.equal(r.totals.blocked, 1);
    assert.equal(r.pages.length, 1);
    assert.equal(r.pages[0].page, '/gone');
    assert.match(r.pages[0].fix, /redirect/i);
    assert.equal(r.blocked[0].page, '/admin');
    assert.equal(r.blocked[0].bots[0].name, 'GPTBot');
  });

  test('visitor quality groups sessions by source', () => {
    assert.equal(sourceOf({ referral: 'chatgpt' }).source, 'ChatGPT');
    assert.equal(sourceOf({ referral: '', referrer: 'https://www.google.co.in/' }).source, 'Google');
    assert.equal(sourceOf({ referral: '', referrer: '' }).group, 'Direct');
    const q = visitorQuality([
      { referral: 'chatgpt', referrer: '', pages: 4, duration: 120000, label: 'human' },
      { referral: 'perplexity', referrer: '', pages: 1, duration: 3000, label: 'human' },
      { referral: '', referrer: 'https://www.google.com/', pages: 2, duration: 30000, label: 'human' },
      { referral: '', referrer: 'https://site.example/a', pages: 3, duration: 1000, label: 'human' },
    ], 'site.example');
    const ai = q.groups.find((g) => g.group === 'AI assistants');
    assert.equal(ai.sessions, 2);
    assert.equal(ai.pagesPerSession, 2.5);
    assert.equal(ai.bounceRate, 50);
    assert.equal(q.groups[0].group, 'AI assistants');
    assert.ok(!q.groups.some((g) => g.group === 'Internal'));
  });
});

describe('engines', () => {
  test('reads cited sources from each provider’s response', () => {
    const o = parseOpenAI({ output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: 'Answer', annotations: [{ type: 'url_citation', url: 'https://www.rival.test/a', title: 'R' }, { type: 'url_citation', url: 'https://site.example/b' }] }] }] });
    assert.equal(o.answer, 'Answer');
    assert.deepEqual(o.sources.map((s) => s.domain), ['rival.test', 'site.example']);

    const p = parsePerplexity({ choices: [{ message: { content: 'P' } }], citations: ['https://site.example/x'], search_results: [{ url: 'https://site.example/x', title: 'X' }, { url: 'https://b.test/' }] });
    assert.deepEqual(p.sources.map((s) => [s.domain, s.title]), [['site.example', 'X'], ['b.test', '']]);

    const c = parseClaude([
      { type: 'server_tool_use', name: 'web_search' },
      { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://c.test/1', title: 'C' }, { type: 'web_search_result', url: 'https://site.example/z', title: 'Z' }] },
      { type: 'text', text: 'Per ', citations: [{ type: 'web_search_result_location', url: 'https://site.example/z', title: 'Z', cited_text: '…' }] },
      { type: 'text', text: 'source.' },
      { type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } },
    ]);
    assert.equal(c.answer, 'Per source.');
    assert.deepEqual(c.sources.map((s) => s.domain), ['site.example', 'c.test'], 'cited first, then other results');

    const g = parseGemini({ candidates: [{ content: { parts: [{ text: 'G' }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'site.example' } }, { web: { uri: 'https://vertexaisearch.cloud.google.com/r/2', title: 'Some Page Title' } }] } }] });
    assert.equal(g.sources[0].domain, 'site.example');
    assert.equal(g.sources[1].domain, 'vertexaisearch.cloud.google.com');
  });

  test('scores citation, position and mention', () => {
    const sources = [{ domain: 'a.test' }, { domain: 'a.test' }, { domain: 'www.site.example' }];
    assert.deepEqual(scoreAnswer({ answer: 'See RankOtalk for details', sources }, 'site.example', ['rankotalk']), { cited: true, position: 2, mentioned: true });
    assert.deepEqual(scoreAnswer({ answer: 'nothing', sources: [{ domain: 'b.test' }] }, 'site.example'), { cited: false, position: null, mentioned: false });
  });

  test('ChatGPT and Claude requests carry web search and the country', async () => {
    const calls = [];
    const f = fakeFetch({
      'https://api.openai.com/v1/responses': { output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }] },
      'https://api.anthropic.com/v1/messages': () => ({
        id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
        content: [{ type: 'text', text: 'Claude says', citations: [{ type: 'web_search_result_location', url: 'https://site.example/', title: 'S', cited_text: 'x' }] }],
      }),
    }, calls);
    const cfg = { chatgpt: { key: 'k1', model: 'gpt-x' }, claude: { key: 'k2', model: 'claude-opus-5-5' } };
    await runEngine('chatgpt', 'best rank predictor', { cfg, country: 'IN', fetch: f });
    const oa = JSON.parse(calls[0].init.body);
    assert.deepEqual(oa.tools, [{ type: 'web_search', user_location: { type: 'approximate', country: 'IN' } }]);
    assert.equal(oa.model, 'gpt-x');
    const out = await runEngine('claude', 'best rank predictor', { cfg, country: 'IN', fetch: f });
    assert.equal(out.answer, 'Claude says');
    assert.equal(out.sources[0].domain, 'site.example');
    const an = calls.find((c) => c.url.startsWith('https://api.anthropic.com'));
    const body = JSON.parse(an.init.body);
    assert.equal(body.model, 'claude-opus-5-5');
    assert.equal(body.tools[0].type, 'web_search_20260318');
    assert.deepEqual(body.tools[0].user_location, { type: 'approximate', country: 'IN' });
    assert.equal(body.fallbacks, 'default');
    await assert.rejects(runEngine('gemini', 'q', { cfg, fetch: f }), /GEMINI_API_KEY/);
  });
});

describe('prompt tracking', () => {
  const prompts = [{ id: 'p1', text: 'best jee rank predictor', created: 1 }, { id: 'p2', text: 'jee percentile vs rank', created: 2 }];

  test('due pairs skip what ran in the last 20 hours, oldest first', () => {
    const now = 100 * DAY;
    const pairs = duePairs(prompts, ['chatgpt', 'claude'], [
      { prompt_id: 'p1', engine: 'chatgpt', last: now - 3600000 },
      { prompt_id: 'p2', engine: 'chatgpt', last: now - 2 * DAY },
    ], now);
    assert.deepEqual(pairs.map((x) => `${x.prompt.id}/${x.engine}`), ['p1/claude', 'p2/claude', 'p2/chatgpt']);
    assert.equal(duePairs(prompts, ['chatgpt'], [{ prompt_id: 'p1', engine: 'chatgpt', last: now }], now, { force: true }).length, 2);
  });

  test('engines default to every engine with a key, or the saved choice', () => {
    const cfg = { chatgpt: { key: 'a' }, perplexity: { key: '' }, claude: { key: 'b' }, gemini: { key: '' } };
    assert.deepEqual(siteEngines({}, cfg), ['chatgpt', 'claude']);
    assert.deepEqual(siteEngines({ engines: '["claude","gemini"]' }, cfg), ['claude']);
  });

  test('share of voice, competitors and the matrix of latest answers', () => {
    const runs = [
      { prompt_id: 'p1', engine: 'chatgpt', ts: 3 * DAY, cited: 1, position: 2, mentioned: 1, sources: [{ domain: 'rival.test' }, { domain: 'site.example' }], error: '' },
      { prompt_id: 'p1', engine: 'chatgpt', ts: 2 * DAY, cited: 0, position: null, mentioned: 0, sources: [{ domain: 'rival.test' }], error: '' },
      { prompt_id: 'p2', engine: 'chatgpt', ts: 3 * DAY, cited: 0, position: null, mentioned: 0, sources: [{ domain: 'rival.test' }, { domain: 'other.test' }], error: '' },
      { prompt_id: 'p2', engine: 'claude', ts: 3 * DAY, cited: 0, position: null, mentioned: 0, sources: [], error: 'HTTP 500' },
    ];
    const s = summarizePrompts(prompts, runs, 'site.example', ['chatgpt', 'claude']);
    assert.equal(s.totals.answers, 3);
    assert.equal(s.totals.cited, 1);
    assert.equal(s.totals.share, 33.3);
    assert.equal(s.totals.errors, 1);
    assert.equal(s.engines[0].avgPosition, 2);
    assert.equal(s.engines[1].answers, 0);
    assert.equal(s.prompts[0].cells.chatgpt.cited, true, 'latest run wins');
    assert.deepEqual(s.prompts[0].cells.chatgpt.top, ['rival.test']);
    assert.equal(s.prompts[1].cells.claude.error, 'HTTP 500');
    assert.equal(s.competitors[0].domain, 'rival.test');
    assert.equal(s.competitors[0].answers, 3);
    assert.deepEqual(s.trend.map((t) => t.share), [0, 50]);
  });

  test('suggestions come from question-like queries and topics, without duplicates', () => {
    const out = suggestPrompts({
      gscQueries: [{ query: 'how to calculate jee percentile' }, { query: 'rankotalk' }, { query: 'jee percentile vs rank' }],
      topics: [{ topic: 'College predictor' }, { topic: 'Home page' }],
    }, prompts);
    assert.deepEqual(out.map((o) => o.text), ['how to calculate jee percentile', 'College predictor']);
  });
});

describe('search console', () => {
  test('signs a service-account token request and queries a property', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const json = JSON.stringify({ client_email: 'sa@p.iam.gserviceaccount.com', private_key: pem });
    const account = parseServiceAccount(Buffer.from(json).toString('base64'));
    assert.equal(account.email, 'sa@p.iam.gserviceaccount.com');
    const calls = [];
    const f = fakeFetch({
      'https://oauth2.googleapis.com/token': { access_token: 'tok', expires_in: 3600 },
      'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Asite.example/searchAnalytics/query': { rows: [
        { keys: ['https://site.example/a', 'how is jee rank calculated'], clicks: 5, impressions: 100, position: 3 },
        { keys: ['https://site.example/a', 'jee rank'], clicks: 1, impressions: 50, position: 6 },
        { keys: ['https://site.example/b', 'jee rank'], clicks: 0, impressions: 10, position: 12 },
      ] },
    }, calls);
    const gsc = new GscClient(account, { fetch: f });
    const rows = await gsc.query('sc-domain:site.example', { ...gscWindow(7), dimensions: ['page', 'query'] });
    await gsc.query('sc-domain:site.example', { ...gscWindow(7), dimensions: ['page', 'query'] });
    assert.equal(calls.filter((c) => c.url.includes('searchAnalytics')).length, 1, 'cached');
    const assertion = new URLSearchParams(calls[0].init.body.toString()).get('assertion');
    const [h, p, sig] = assertion.split('.');
    assert.equal(JSON.parse(Buffer.from(p, 'base64url')).scope, 'https://www.googleapis.com/auth/webmasters.readonly');
    assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey(privateKey), Buffer.from(sig, 'base64url')));
    assert.equal(calls[1].init.headers.authorization, 'Bearer tok');

    const r = gscReport(rows, [{ page: '/a', fetches: 7, questions: 3, clicks: 2, matched: 1 }], [{ page: '/a', purpose: 'search', company: 'OpenAI', n: 4, last: 9 }]);
    assert.equal(r.totals.clicks, 6);
    assert.equal(r.totals.impressions, 160);
    assert.equal(r.totals.questionQueries, 1);
    assert.equal(r.queries[0].query, 'how is jee rank calculated');
    assert.equal(r.queries[1].position, 7, 'impression-weighted: (6×50 + 12×10) / 60');
    const a = r.pages.find((x) => x.page === '/a');
    assert.equal(a.aiFetches, 7);
    assert.equal(a.aiSearchReads, 4);
    assert.deepEqual(a.topQueries, ['how is jee rank calculated', 'jee rank']);
    assert.ok(isQuestion('JEE main vs advanced'));
    assert.ok(!isQuestion('jee rank'));
  });
});

describe('alerts', () => {
  const now = Date.UTC(2026, 11, 14, 4);
  test('new bots, impostor spikes, drops, errors and citation changes', () => {
    const a = evaluateAlerts({
      now,
      botsRecent: [{ bot_id: 'newbot', bot_name: 'NewBot', company: 'X', n: 3 }, { bot_id: 'gptbot', n: 9 }],
      botsBefore: [{ bot_id: 'gptbot' }],
      recent: { spoofed: 25, undeclared: 5 },
      prior: { spoofed: 14, undeclared: 0 },
      week: { fetches: 10, clicks: 2 },
      prevWeek: { fetches: 40, clicks: 12 },
      errorsRecent: [{ page: '/x', status: 404, n: 12 }],
      promptChanges: [{ promptId: 'p1', engine: 'claude', engineName: 'Claude', prompt: 'q', before: true, after: false }],
    });
    const kinds = a.map((x) => x.kind).sort();
    assert.deepEqual(kinds, ['ai-errors', 'citation-lost', 'clicks-drop', 'fetch-drop', 'impostors', 'new-bot']);
    assert.ok(a.every((x) => x.dedupe && x.title && x.ts === now));
    assert.equal(evaluateAlerts({ now, recent: { spoofed: 3 }, prior: {}, week: { fetches: 5 }, prevWeek: { fetches: 6 } }).length, 0, 'quiet sites stay quiet');
  });

  test('citation changes compare the two latest answers', () => {
    const ch = citationChanges([
      { prompt_id: 'p1', engine: 'claude', ts: 2, cited: 0 },
      { prompt_id: 'p1', engine: 'claude', ts: 1, cited: 1 },
      { prompt_id: 'p1', engine: 'chatgpt', ts: 2, cited: 1 },
      { prompt_id: 'p1', engine: 'chatgpt', ts: 1, cited: 1 },
    ], [{ id: 'p1', text: 'q' }], { claude: 'Claude' });
    assert.deepEqual(ch, [{ promptId: 'p1', engine: 'claude', engineName: 'Claude', prompt: 'q', before: true, after: false }]);
  });

  test('digest text and webhook body', () => {
    const t = digestText({ domain: 'site.example' }, { week: { fetches: 12, questions: 5, clicks: 3 }, prevWeek: { fetches: 10, questions: 5, clicks: 0 }, share: 25, answers: 8, impostors: 2, topAssistant: 'ChatGPT', topTopics: ['A', 'B'] }, 'https://x/report');
    assert.match(t, /Live fetches for questions: 12 \(\+20%\)/);
    assert.match(t, /Likely questions: 5 \(same\)/);
    assert.match(t, /Clicks from AI assistants: 3 \(new\)/);
    assert.match(t, /25% of 8 answers/);
    const b = webhookBody('x'.repeat(3000));
    assert.equal(b.text.length, 3000);
    assert.equal(b.content.length, 1898);
  });
});

for (const STORE of ['sqlite']) describe(`AEO endpoints on ${STORE}`, () => {
  let app, base, db, site;
  const TOKEN = 'aeo-admin';
  const auth = { authorization: `Bearer ${TOKEN}` };
  const engineCalls = [];
  const webhooks = [];
  const runner = async (engine, prompt) => {
    engineCalls.push([engine, prompt]);
    if (engine === 'gemini') throw new Error('quota exceeded');
    return { answer: `About ${prompt}: Shop Example is good`, sources: engine === 'chatgpt' ? [{ url: 'https://rival.test/a', title: 'R', domain: 'rival.test' }, { url: 'https://shop.example/a', title: 'S', domain: 'shop.example' }] : [{ url: 'https://rival.test/b', title: 'R', domain: 'rival.test' }] };
  };
  const fetchImpl = fakeFetch({
    'https://shop.example/robots.txt': 'Sitemap: https://shop.example/sitemap.xml',
    'https://shop.example/sitemap.xml': `<urlset><url><loc>https://shop.example/</loc></url><url><loc>https://shop.example/guide</loc><lastmod>${new Date(Date.now() - DAY).toISOString()}</lastmod></url></urlset>`,
    'https://hooks.test/': (u, init) => {
      webhooks.push(JSON.parse(init.body));
      return { ok: true };
    },
  });
  const get = async (p) => {
    const r = await fetch(base + p, { headers: auth });
    return { status: r.status, body: await r.json() };
  };
  const send = async (method, p, json) => {
    const r = await fetch(base + p, { method, headers: { ...auth, 'content-type': 'application/json' }, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: r.status, body: await r.json() };
  };

  before(async () => {
    db = await Db.open({ dbPath: ':memory:' });
    const ranges = new RangeStore({ sources: SOURCES, db });
    ranges.load('openai-searchbot', ['20.42.10.176/28']);
    const engines = { chatgpt: { key: 'x', model: 'm' }, perplexity: { key: '' }, claude: { key: 'y', model: 'm' }, gemini: { key: 'z', model: 'm' } };
    app = await createApp({
      config: { ...baseConfig, adminToken: TOKEN, noRefresh: true, engines, publicUrl: '' },
      db, ranges, rdns: { verify: async () => 'nomatch' }, keys: new KeyDirectory(), log: () => {},
      engineRunner: runner, gsc: null, fetch: fetchImpl,
    });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${app.server.address().port}`;
    site = await db.createSite({ name: 'Shop', domain: 'shop.example' });
  });
  after(async () => {
    app.server.close();
    await db.close();
  });

  test('site edit and settings validation', async () => {
    let r = await send('PATCH', `/api/sites/${site.id}`, { domain: 'https://Shop.Example/' });
    assert.equal(r.status, 200);
    assert.equal(r.body.domain, 'shop.example');
    r = await send('PUT', `/api/sites/${site.id}/settings`, { webhook_url: 'http://insecure.test/' });
    assert.equal(r.status, 400);
    r = await send('PUT', `/api/sites/${site.id}/settings`, { sitemap_url: 'https://evil.test/s.xml' });
    assert.equal(r.status, 400);
    r = await send('PUT', `/api/sites/${site.id}/settings`, { country: 'in', brand: 'Shop Example', engines: ['chatgpt', 'claude', 'gemini', 'nope'], webhook_url: 'https://hooks.test/' });
    assert.equal(r.status, 200);
    assert.equal(r.body.settings.country, 'IN');
    assert.deepEqual(r.body.settings.engines, ['chatgpt', 'claude', 'gemini']);
    const g = await get(`/api/sites/${site.id}/settings`);
    assert.equal(g.body.engines.find((e) => e.id === 'perplexity').configured, false);
    assert.equal(g.body.gsc.configured, false);
  });

  test('sitemap sync and page coverage', async () => {
    let r = await send('POST', `/api/sites/${site.id}/sitemap`);
    assert.equal(r.status, 200);
    assert.equal(r.body.pages, 2);
    await app.ingest(site, [
      { ts: Date.now() - 3600000, method: 'GET', path: '/guide', status: 200, ua: 'Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)', ip: '20.42.10.180' },
      { ts: Date.now() - 3600000, method: 'GET', path: '/missing', status: 404, ua: 'Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)', ip: '20.42.10.180' },
    ]);
    r = await get(`/api/content?site=${site.id}&days=7`);
    assert.equal(r.status, 200);
    assert.equal(r.body.sitemap.count, 2);
    assert.equal(r.body.coverage.totals.unread, 1);
    assert.equal(r.body.coverage.pages.find((p) => p.page === '/guide').status, 'covered');
    assert.equal(r.body.freshness.totals.reread, 1);
    assert.equal(r.body.errors.totals.notFound, 1);
    assert.equal(r.body.coverage.totals.outside, 0, 'error responses do not count as reads');
  });

  test('prompts: add, run, summarize, detail, delete', async () => {
    let r = await send('POST', '/api/prompts', { site: site.id, texts: ['best shop guide', 'best shop guide', 'x'] });
    assert.equal(r.status, 201);
    assert.equal(r.body.length, 1);
    r = await send('POST', '/api/prompts', { site: site.id, texts: ['Best shop guide'] });
    assert.equal(r.body.length, 0, 'duplicates ignored');
    r = await send('POST', '/api/prompts/run', { site: site.id });
    assert.equal(r.status, 200);
    assert.equal(r.body.ran, 3);
    assert.equal(r.body.failed, 1);
    assert.match(r.body.errors[0], /Gemini: quota exceeded/);
    r = await send('POST', '/api/prompts/run', { site: site.id });
    assert.equal(r.body.ran, 0, 'nothing due again the same day');
    r = await get(`/api/prompts?site=${site.id}&days=7`);
    assert.equal(r.body.totals.answers, 2);
    assert.equal(r.body.totals.share, 50);
    assert.deepEqual(r.body.shown, ['chatgpt', 'claude', 'gemini']);
    assert.equal(r.body.engines.find((e) => e.id === 'perplexity').configured, false, 'engine status is not overwritten by results');
    assert.equal(r.body.engines.find((e) => e.id === 'chatgpt').env, 'OPENAI_API_KEY');
    assert.deepEqual(r.body.byEngine.map((e) => [e.id, e.answers, e.errors]), [['chatgpt', 1, 0], ['claude', 1, 0], ['gemini', 0, 1]]);
    assert.equal(r.body.prompts[0].cells.chatgpt.position, 2);
    assert.equal(r.body.prompts[0].cells.claude.mentioned, true, 'brand term found in the answer');
    assert.equal(r.body.competitors[0].domain, 'rival.test');
    const id = r.body.prompts[0].id;
    r = await get(`/api/prompts/${id}?days=7`);
    assert.equal(r.body.runs.length, 3);
    assert.ok(r.body.runs.some((x) => x.answer.startsWith('About best shop guide')));
    const dash = await get(`/api/dashboard?site=${site.id}&days=7`);
    assert.equal(dash.body.prompts.share, 50);
    r = await send('DELETE', `/api/prompts/${id}`);
    assert.equal(r.status, 200);
    assert.equal((await get(`/api/prompts?site=${site.id}&days=7`)).body.prompts.length, 0);
  });

  test('alerts, webhook test and the daily job', async () => {
    let r = await send('POST', `/api/sites/${site.id}/webhook`);
    assert.equal(r.status, 200);
    assert.match(webhooks.at(-1).text, /Test message/);
    r = await send('POST', `/api/alerts/check?site=${site.id}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.added >= 1, 'the new bot is reported');
    r = await send('POST', `/api/alerts/check?site=${site.id}`);
    assert.equal(r.body.added, 0, 'reported once');
    r = await get(`/api/alerts?site=${site.id}`);
    assert.ok(r.body.alerts.some((a) => a.kind === 'new-bot'));
    assert.equal((await get(`/api/dashboard?site=${site.id}&days=7`)).body.alerts.unseen, r.body.alerts.length);
    await send('POST', `/api/alerts/seen?site=${site.id}`);
    assert.equal((await get(`/api/dashboard?site=${site.id}&days=7`)).body.alerts.unseen, 0);
    const job = await app.dailyJob('http://dash.test', { now: Date.UTC(2026, 11, 14, 4) });
    assert.equal(job.sites.length, 1);
    r = await fetch(base + '/api/cron/daily');
    assert.equal(r.status, 401, 'cron needs the secret or the admin token');
  });

  test('share links give read-only access to one report', async () => {
    let r = await send('POST', '/api/shares', { site: site.id, label: 'Client A', days: 7 });
    assert.equal(r.status, 201);
    assert.match(r.body.url, /\/report\.html#t=sh_/);
    const token = r.body.token;
    let res = await fetch(`${base}/api/report`, { headers: { 'x-aa-share': token } });
    assert.equal(res.status, 200);
    const rep = await res.json();
    assert.equal(rep.site.domain, 'shop.example');
    assert.equal(rep.label, 'Client A');
    assert.equal(rep.range.days, 7);
    assert.equal(rep.site.key, undefined, 'no site key in a client report');
    res = await fetch(`${base}/api/report`, { headers: { 'x-aa-share': 'sh_nope' } });
    assert.equal(res.status, 404);
    res = await fetch(`${base}/api/dashboard?site=${site.id}`, { headers: { 'x-aa-share': token } });
    assert.equal(res.status, 401, 'a share token opens nothing else');
    res = await fetch(`${base}/report.html`);
    assert.equal(res.status, 200);
    r = await send('DELETE', `/api/shares/${token}`);
    assert.equal(r.status, 200);
    res = await fetch(`${base}/api/report`, { headers: { 'x-aa-share': token } });
    assert.equal(res.status, 404);
  });

  test('search console without a service account says so', async () => {
    const r = await get(`/api/gsc?site=${site.id}&days=7`);
    assert.equal(r.status, 200);
    assert.equal(r.body.configured, false);
    const p = await get('/api/gsc/properties');
    assert.equal(p.status, 400);
  });

  test('deleting a site removes its new data too', async () => {
    const s2 = await db.createSite({ name: 'Tmp', domain: 'tmp.example' });
    await db.addPrompts(s2.id, ['q one']);
    await db.saveSettings(s2.id, { brand: 'x' });
    await db.createShare(s2.id, {});
    await send('DELETE', `/api/sites/${s2.id}`);
    for (const t of ['prompts', 'settings', 'shares']) {
      assert.equal((await db.store.get(`SELECT COUNT(*) AS n FROM ${t} WHERE site_id = ?`, [s2.id])).n, 0, t);
    }
  });
});
