import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeVisibility, botJourney, topicFor, QUESTION_GAP_MS, CLICK_WINDOW_MS, VISIT_GAP_MS } from '../src/visibility.js';

const T = Date.UTC(2026, 11, 1, 10);
const f = (sec, company, page, extra = {}) => ({ ts: T + sec * 1000, company, bot_id: 'x', bot_name: `${company}-User`, page, verification: 'verified', ...extra });

test('topic comes from the most specific page, other pages add keywords', () => {
  assert.deepEqual(topicFor(['/pricing', '/blog/rankotalk-vs-semrush', '/features']), { topic: 'Rankotalk vs semrush', keywords: ['pricing', 'features'] });
  assert.equal(topicFor(['/']).topic, 'Home page');
  assert.equal(topicFor(['/blog/2025/10/how-to-track-ai-crawlers.html']).topic, 'How to track ai crawlers');
  assert.equal(topicFor(['/caf%C3%A9-menu']).topic, 'Café menu');
  assert.deepEqual(topicFor(['/blog/how-to-choose-running-shoes', '/products/trail-runner-2']), { topic: 'How to choose running shoes', keywords: ['trail', 'runner'] });
});

test('fetches close together by one assistant are one question; a gap or another assistant starts a new one', () => {
  const v = analyzeVisibility(
    [
      f(0, 'OpenAI', '/pricing'),
      f(3, 'OpenAI', '/features'),
      f(4, 'Anthropic', '/pricing'),
      f(6, 'OpenAI', '/pricing'), // repeat page inside the same question
      f(6 + QUESTION_GAP_MS / 1000 + 1, 'OpenAI', '/blog/ai-crawlers'),
    ],
    [],
  );
  assert.equal(v.totals.fetches, 5);
  assert.equal(v.totals.questions, 3);
  const [newest, claude, first] = v.questions;
  assert.equal(first.assistant, 'ChatGPT');
  assert.deepEqual(first.pages, ['/pricing', '/features']);
  assert.equal(first.fetches, 3);
  assert.equal(claude.assistant, 'Claude');
  assert.deepEqual(newest.pages, ['/blog/ai-crawlers']);
});

test('a click from an assistant soon after it fetched that page is a citation click', () => {
  const v = analyzeVisibility(
    [f(0, 'OpenAI', '/pricing'), f(2, 'OpenAI', '/features'), f(0, 'Perplexity', '/docs')],
    [
      { ts: T + 5 * 60_000, referral: 'chatgpt', page: '/features' }, // matched
      { ts: T + 10 * 60_000, referral: 'chatgpt', page: '/about' }, // never fetched
      { ts: T + CLICK_WINDOW_MS + 60_000, referral: 'perplexity', page: '/docs' }, // too late
      { ts: T - 60_000, referral: 'chatgpt', page: '/pricing' }, // before the fetch
    ],
  );
  assert.equal(v.totals.clicks, 4);
  assert.equal(v.totals.matched, 1);
  assert.equal(v.matches[0].assistant, 'ChatGPT');
  assert.equal(v.matches[0].page, '/features');
  assert.equal(v.matches[0].gapMs, 5 * 60_000 - 2000);
  assert.equal(v.matches[0].topic, 'Pricing'); // the question's topic, not the clicked page's
  const q = v.questions.find((x) => x.assistant === 'ChatGPT');
  assert.equal(q.clicks, 1);
  const chatgpt = v.assistants.find((a) => a.assistant === 'ChatGPT');
  assert.deepEqual({ f: chatgpt.fetches, q: chatgpt.questions, c: chatgpt.clicks, m: chatgpt.matched }, { f: 2, q: 1, c: 3, m: 1 });
});

test('repeated page sets roll up into one topic', () => {
  const v = analyzeVisibility(
    [f(0, 'OpenAI', '/a'), f(1, 'OpenAI', '/b'), f(1000, 'Anthropic', '/b'), f(1001, 'Anthropic', '/a'), f(5000, 'OpenAI', '/c')],
    [],
  );
  assert.equal(v.topics[0].count, 2);
  assert.deepEqual(v.topics[0].assistants, { ChatGPT: 1, Claude: 1 });
});

test('bot journey splits visits on quiet gaps and measures recrawl', () => {
  const h = (sec, page, extra = {}) => ({ ts: T + sec * 1000, page, path: page, method: 'GET', status: 200, verification: 'verified', robots_allowed: 1, ip: '1.2.3.4', ...extra });
  const gap = VISIT_GAP_MS / 1000 + 60;
  const j = botJourney([
    h(0, '/robots.txt'),
    h(5, '/a'),
    h(9, '/b', { robots_allowed: 0 }),
    h(gap, '/a', { status: 404 }),
    h(gap * 2, '/robots.txt'),
    h(gap * 2 + 2, '/a'),
  ]);
  assert.equal(j.totals.visits, 3);
  assert.equal(j.totals.requests, 6);
  assert.equal(j.totals.robotsChecked, 2);
  assert.equal(j.totals.disallowed, 1);
  assert.equal(j.totals.errors, 1);
  assert.equal(j.visits[0].robotsFirst, true); // newest first
  assert.deepEqual(j.visits.at(-1).hits.map((x) => x.page), ['/robots.txt', '/a', '/b']);
  const a = j.pages.find((p) => p.page === '/a');
  assert.equal(a.visits, 3);
  assert.equal(a.recrawlMs, Math.round(((gap * 2 + 2 - 5) * 1000) / 2));
});
