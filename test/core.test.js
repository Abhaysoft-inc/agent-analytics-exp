import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCidr, parseIp, cidrContains, normalizeIp, isPrivateIp } from '../src/ip.js';
import { extractCidrs, RangeStore } from '../src/ipranges.js';
import { parseRobots, isAllowed, generateRobots } from '../src/robots.js';
import { matchBot, isGenericBot } from '../src/registry.js';
import { detectReferral } from '../src/referrals.js';
import { scoreSession } from '../src/behavior.js';
import { parseCombinedLine, parseLogTime } from '../src/logparse.js';

test('ip: normalises headers and log formats', () => {
  assert.equal(normalizeIp('::ffff:66.249.66.1'), '66.249.66.1');
  assert.equal(normalizeIp('203.0.113.9:443'), '203.0.113.9');
  assert.equal(normalizeIp('[2001:db8::1]'), '2001:db8::1');
  assert.equal(normalizeIp('1.2.3.4, 10.0.0.1'), '1.2.3.4');
  assert.equal(normalizeIp('not an ip'), '');
});

test('ip: CIDR matching for v4 and v6', () => {
  const v4 = parseCidr('66.249.64.0/27');
  assert.ok(cidrContains(v4, parseIp('66.249.64.31')));
  assert.ok(!cidrContains(v4, parseIp('66.249.64.32')));
  const v6 = parseCidr('2001:4860:4801:10::/64');
  assert.ok(cidrContains(v6, parseIp('2001:4860:4801:10::abcd')));
  assert.ok(!cidrContains(v6, parseIp('2001:4860:4801:11::1')));
  assert.ok(!cidrContains(v4, parseIp('2001:4860:4801:10::1')));
  assert.equal(parseCidr('1.2.3.4/33'), null);
  assert.ok(isPrivateIp('192.168.1.5'));
  assert.ok(!isPrivateIp('8.8.8.8'));
});

test('ipranges: extracts CIDRs from any vendor JSON shape', () => {
  const google = JSON.stringify({ creationTime: '2026-12-01T00:00:00', prefixes: [{ ipv6Prefix: '2001:4860:4801:10::/64' }, { ipv4Prefix: '66.249.64.0/27' }] });
  assert.deepEqual(extractCidrs(google).sort(), ['2001:4860:4801:10::/64', '66.249.64.0/27']);
  assert.deepEqual(extractCidrs('["20.15.240.64/28","not-an-ip"]'), ['20.15.240.64/28']);
  const store = new RangeStore({ sources: [{ id: 'a', company: 'A', url: '' }] });
  store.load('a', ['20.15.240.64/28']);
  assert.ok(store.contains(['a'], '20.15.240.70'));
  assert.equal(store.lookup('20.15.240.70').company, 'A');
  assert.equal(store.lookup('8.8.8.8'), null);
});

test('robots: parses groups, longest match wins, allow wins ties', () => {
  const groups = parseRobots(`
User-agent: GPTBot
User-agent: ClaudeBot
Disallow: /

User-agent: *
Disallow: /private
Allow: /private/public
Disallow: /*.pdf$
`);
  assert.equal(isAllowed(groups, 'GPTBot', '/blog'), false);
  assert.equal(isAllowed(groups, 'claudebot', '/'), false);
  assert.equal(isAllowed(groups, 'GPTBot', '/robots.txt'), true);
  assert.equal(isAllowed(groups, 'Googlebot', '/blog'), true);
  assert.equal(isAllowed(groups, 'Googlebot', '/private/x'), false);
  assert.equal(isAllowed(groups, 'Googlebot', '/private/public/x'), true);
  assert.equal(isAllowed(groups, 'Googlebot', '/docs/a.pdf'), false);
  assert.equal(isAllowed(groups, 'Googlebot', '/docs/a.pdf?x=1'), true);
  assert.equal(isAllowed([], 'GPTBot', '/'), true);
});

test('robots: generated policy blocks training and keeps search', () => {
  const text = generateRobots({ purposes: { training: 'block' }, disallowPaths: ['/admin'], sitemap: 'https://example.com/sitemap.xml' });
  const groups = parseRobots(text);
  assert.equal(isAllowed(groups, 'GPTBot', '/a'), false);
  assert.equal(isAllowed(groups, 'Google-Extended', '/a'), false);
  assert.equal(isAllowed(groups, 'CCBot', '/a'), false);
  assert.equal(isAllowed(groups, 'OAI-SearchBot', '/a'), true);
  assert.equal(isAllowed(groups, 'OAI-SearchBot', '/admin/x'), false);
  assert.match(text, /User-agent: __usage_ai-training/);
  assert.match(text, /Sitemap: https:\/\/example.com\/sitemap.xml/);
});

test('registry: matches tokens, specific before general', () => {
  assert.equal(matchBot('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)').id, 'gptbot');
  assert.equal(matchBot('Mozilla/5.0 (compatible; Claude-SearchBot/1.0; +claude.com)').id, 'claude-searchbot');
  assert.equal(matchBot('Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)').id, 'claudebot');
  assert.equal(matchBot('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36 Claude-Agent/1.0').id, 'claude-agent');
  assert.equal(matchBot('Mozilla/5.0 (compatible; GoogleOther)').id, 'googleother');
  assert.equal(matchBot('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').id, 'googlebot');
  assert.equal(matchBot('Mozilla/5.0 Chrome/131.0 Safari/537.36'), null);
  assert.ok(isGenericBot('curl/8.4.0'));
  assert.ok(isGenericBot('Mozilla/5.0 (compatible; AhrefsBot/7.0)'));
  assert.ok(!isGenericBot('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'));
});

test('referrals: by referrer host and by utm_source', () => {
  assert.equal(detectReferral('https://chatgpt.com/', 'https://example.com/a'), 'chatgpt');
  assert.equal(detectReferral('https://www.perplexity.ai/search?q=x', 'https://example.com/a'), 'perplexity');
  assert.equal(detectReferral('', 'https://example.com/a?utm_source=chatgpt.com'), 'chatgpt');
  assert.equal(detectReferral('https://gemini.google.com/app', 'https://example.com/'), 'gemini');
  assert.equal(detectReferral('https://www.google.com/', 'https://example.com/'), '');
});

test('behavior: clicks without mouse movement and synthetic events score as agent', () => {
  const agent = scoreSession({ sig: { mm: 0, clicks: 4, clicksNoMove: 4, inputs: 3, inputsNoKey: 3, scrolls: 5, scrollJumps: 3 }, env: { languages: 2 } });
  assert.equal(agent.label, 'agent');
  assert.ok(agent.reasons.length >= 3);
  const synthetic = scoreSession({ sig: { mm: 40, clicks: 1, untrusted: 5 }, env: { webdriver: true, languages: 2 } });
  assert.equal(synthetic.label, 'agent');
});

test('behavior: ordinary human sessions stay human, idle sessions are passive', () => {
  const human = scoreSession({
    sig: { mm: 220, pathLen: 4000, disp: 2600, clicks: 3, clicksNoMove: 0, keys: 30, kiSum: 30 * 140, kiSq: 30 * (140 * 140 + 60 * 60), kiN: 30, inputs: 30, scrolls: 40, wheels: 25 },
    env: { languages: 3 },
  });
  assert.equal(human.label, 'human');
  assert.ok(human.score < 0.4);
  assert.equal(scoreSession({ sig: {}, env: { languages: 2 } }).label, 'passive');
});

test('logparse: reads the combined log format', () => {
  const line = '66.249.66.1 - - [12/Dec/2026:10:00:00 +0100] "GET /blog/post?x=1 HTTP/1.1" 200 5120 "-" "Mozilla/5.0 (compatible; Googlebot/2.1)"';
  const ev = parseCombinedLine(line, 'example.com');
  assert.equal(ev.ip, '66.249.66.1');
  assert.equal(ev.url, 'https://example.com/blog/post?x=1');
  assert.equal(ev.status, 200);
  assert.equal(ev.ts, Date.UTC(2026, 11, 12, 9, 0, 0));
  assert.match(ev.headers['user-agent'], /Googlebot/);
  assert.equal(ev.headers.referer, undefined);
  assert.ok(Number.isNaN(parseLogTime('garbage')));
  assert.equal(parseCombinedLine('not a log line'), null);
});
