import { describe, test, before, after } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createApp } from '../src/server.js';
import { config as baseConfig } from '../src/config.js';
import { Db } from '../src/db.js';
import { RangeStore } from '../src/ipranges.js';
import { KeyDirectory, signatureBase, parseDictionary, signWithJwk, jwkThumbprint } from '../src/webbotauth.js';
import { SOURCES } from '../src/registry.js';
import { generateRobots } from '../src/robots.js';

const OPENAI_IP = '20.15.240.70'; // inside the test range below
const GOOGLE_IP = '66.249.66.1';
const RANDOM_IP = '203.0.113.50';

// DNS stub: only the Google IP reverse-resolves to googlebot.com
const rdns = {
  async verify(ip, suffixes) {
    if (ip === GOOGLE_IP && suffixes.includes('googlebot.com')) return 'match';
    return 'nomatch';
  },
};

// The whole suite runs on both storage adapters: built-in SQLite (local) and the Turso client
// (in file mode), which is the code path production uses on Vercel.
for (const STORE of ['sqlite', 'libsql']) describe(`server on ${STORE}`, () => {
let app, base, site, agentJwk, db, tmpFile;
const TOKEN = 'test-admin-token';

before(async () => {
  if (STORE === 'libsql') {
    tmpFile = path.join(os.tmpdir(), `aa-test-${process.pid}-${Date.now()}.db`);
    db = await Db.open({ tursoUrl: 'file:' + tmpFile.split(path.sep).join('/') });
  } else {
    db = await Db.open({ dbPath: ':memory:' });
  }
  assert.equal(db.kind, STORE);
  const ranges = new RangeStore({ sources: SOURCES, db });
  ranges.load('openai-gptbot', ['20.15.240.64/28']);
  ranges.load('anthropic', ['160.79.104.0/23']);
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  agentJwk = privateKey.export({ format: 'jwk' });
  const keys = new KeyDirectory();
  keys.set('https://chatgpt.com', [{ kty: 'OKP', crv: 'Ed25519', x: agentJwk.x }]);

  app = await createApp({ config: { ...baseConfig, adminToken: TOKEN, noRefresh: true }, db, ranges, rdns, keys, log: () => {} });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  site = await db.createSite({ name: 'Test', domain: 'shop.example' });
  await db.updateSiteRobots(site.id, generateRobots({ purposes: { training: 'block' } }), null);
});

after(async () => {
  app.server.close();
  await db.close();
  // Windows can keep the file locked briefly after close; a leftover temp file is harmless.
  if (tmpFile) for (const f of [tmpFile, tmpFile + '-wal', tmpFile + '-shm']) try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
});

const admin = { authorization: `Bearer ${TOKEN}` };
const collect = (events, key = site.key) =>
  fetch(`${base}/api/collect`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aa-key': key }, body: JSON.stringify({ events }) });

function signedChatgptEvent(now) {
  const created = Math.floor(now / 1000);
  const inputStr = `sig1=("@authority" "signature-agent");created=${created};expires=${created + 60};keyid="${jwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x: agentJwk.x })}";alg="ed25519";tag="web-bot-auth"`;
  const req = { method: 'GET', url: 'https://shop.example/checkout', headers: { 'signature-agent': '"https://chatgpt.com"', 'signature-input': inputStr } };
  const sig = signWithJwk(agentJwk, 'ed25519', Buffer.from(signatureBase(req, parseDictionary(inputStr).get('sig1'))));
  return {
    ts: now,
    method: 'GET',
    url: req.url,
    status: 200,
    ip: RANDOM_IP,
    headers: { ...req.headers, signature: `sig1=:${sig.toString('base64')}:`, 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/131.0 Safari/537.36' },
  };
}

test('collect: rejects unknown keys', async () => {
  const res = await collect([{ url: '/' }], 'aa_nope');
  assert.equal(res.status, 401);
});

test('collect + dashboard: verified, spoofed, undeclared, signed, referral and robots violations', async () => {
  const now = Date.now();
  const gptUa = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
  const res = await collect([
    // Real GPTBot from OpenAI's range, on a path robots.txt blocks for training bots
    { ts: now, url: 'https://shop.example/blog', ip: OPENAI_IP, status: 200, headers: { 'user-agent': gptUa } },
    // Fake GPTBot from a random IP
    { ts: now, url: 'https://shop.example/blog', ip: RANDOM_IP, status: 200, headers: { 'user-agent': gptUa } },
    // Googlebot verified by reverse DNS
    { ts: now, url: 'https://shop.example/', ip: GOOGLE_IP, status: 200, headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' } },
    // Meta publishes no verification method
    { ts: now, url: 'https://shop.example/', ip: RANDOM_IP, status: 200, headers: { 'user-agent': 'meta-externalagent/1.1' } },
    // Browser UA from an Anthropic IP: undeclared AI traffic
    { ts: now, url: 'https://shop.example/pricing', ip: '160.79.104.10', status: 200, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36' } },
    // ChatGPT agent, signed, no UA token
    signedChatgptEvent(now),
    // Human from ChatGPT, asking for markdown? no — a person
    { ts: now, url: 'https://shop.example/pricing?utm_source=chatgpt.com', ip: '198.51.100.7', status: 200, headers: { 'user-agent': 'Mozilla/5.0 (iPhone) Safari/604.1', referer: 'https://chatgpt.com/' } },
    // Generic bot
    { ts: now, url: 'https://shop.example/', ip: '198.51.100.8', status: 200, headers: { 'user-agent': 'curl/8.4.0' } },
    // Unusable event (bad URL type) is rejected, not fatal
    null,
  ]);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { accepted: 8, rejected: 1 });

  const hits = await (await fetch(`${base}/api/hits?site=${site.id}&days=1`, { headers: admin })).json();
  const find = (pred) => hits.find(pred);
  const realGpt = find((h) => h.bot_id === 'gptbot' && h.ip === OPENAI_IP);
  assert.equal(realGpt.verification, 'verified');
  assert.equal(realGpt.method_used, 'ip');
  assert.equal(realGpt.robots_allowed, 0);
  assert.equal(find((h) => h.bot_id === 'gptbot' && h.ip === RANDOM_IP).verification, 'spoofed');
  assert.equal(find((h) => h.bot_id === 'googlebot').method_used, 'rdns');
  assert.equal(find((h) => h.bot_id === 'meta-externalagent').verification, 'unverifiable');
  const undeclared = find((h) => h.undeclared === 1);
  assert.equal(undeclared.company, 'Anthropic');
  const signed = find((h) => h.method_used === 'signature');
  assert.equal(signed.company, 'OpenAI');
  assert.equal(signed.purpose, 'agent');
  assert.equal(find((h) => h.kind === 'human').referral, 'chatgpt');
  assert.equal(find((h) => h.ua === 'curl/8.4.0').kind, 'bot');

  const dash = await (await fetch(`${base}/api/dashboard?site=${site.id}&days=7`, { headers: admin })).json();
  assert.equal(dash.totals.total, 8);
  assert.equal(dash.totals.ai, 6);
  assert.equal(dash.totals.spoofed, 1);
  assert.equal(dash.totals.undeclared, 1);
  assert.equal(dash.totals.referrals, 1);
  // Real GPTBot and meta-externalagent (both training) broke the training block; the fake GPTBot is not counted.
  assert.equal(dash.totals.violations, 2);
  assert.equal(find((h) => h.bot_id === 'gptbot' && h.ip === RANDOM_IP).robots_allowed, null);
  assert.equal(dash.spoofs[0].bot_id, 'gptbot');
  const openai = dash.companies.find((c) => c.company === 'OpenAI');
  assert.equal(openai.referrals, 1);
  assert.deepEqual(dash.compliance.map((c) => c.bot_id).sort(), ['gptbot', 'meta-externalagent']);

  // The register splits a bot by ID-check result, so the impostor gets its own row.
  assert.deepEqual(dash.register.filter((r) => r.bot_id === 'gptbot').map((r) => r.verification).sort(), ['spoofed', 'verified']);
  assert.deepEqual(dash.visibility.totals, { fetches: 0, questions: 0, clicks: 1, matched: 0 });

  const journey = await (await fetch(`${base}/api/journey?site=${site.id}&days=7&bot=gptbot`, { headers: admin })).json();
  assert.equal(journey.totals.requests, 2);
  assert.equal(journey.totals.disallowed, 1);
  assert.equal((await fetch(`${base}/api/journey?site=${site.id}&days=7`, { headers: admin })).status, 400);
  const questions = await (await fetch(`${base}/api/questions?site=${site.id}&days=7`, { headers: admin })).json();
  assert.deepEqual(questions.questions, []);
  const citations = await (await fetch(`${base}/api/citations?site=${site.id}&days=7`, { headers: admin })).json();
  assert.equal(citations.totals.clicks, 1);
  assert.equal(citations.assistants.find((a) => a.assistant === 'ChatGPT').clicks, 1);
});

test('beacon: scores a session and records actions; checks origin', async () => {
  const body = {
    k: site.key,
    sid: 'abcdef0123456789',
    url: 'https://shop.example/product/1',
    ref: 'https://perplexity.ai/',
    pages: 2,
    dur: 8000,
    sig: { mm: 0, clicks: 3, clicksNoMove: 3, inputs: 2, inputsNoKey: 2 },
    env: { webdriver: false, languages: 1, automation: [] },
    actions: [{ t: 'click', l: 'add_to_cart', ts: Date.now(), p: { sku: 'A1', nested: { no: 1 } } }],
  };
  let res = await fetch(`${base}/api/beacon`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://shop.example' }, body: JSON.stringify(body) });
  assert.equal(res.status, 204);
  res = await fetch(`${base}/api/beacon`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body: JSON.stringify(body) });
  assert.equal(res.status, 403);

  const sessions = await (await fetch(`${base}/api/sessions?site=${site.id}&days=1`, { headers: admin })).json();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].label, 'agent');
  assert.equal(sessions[0].referral, 'perplexity');
  assert.deepEqual(sessions[0].actions[0].p, { sku: 'A1' });
});

test('admin API requires the token; robots preview and site creation work', async () => {
  assert.equal((await fetch(`${base}/api/sites`)).status, 401);
  const created = await (await fetch(`${base}/api/sites`, { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Blog', domain: 'https://blog.example/path' }) })).json();
  assert.equal(created.domain, 'blog.example');
  assert.match(created.key, /^aa_/);
  const preview = await (await fetch(`${base}/api/robots/preview`, { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ policy: { purposes: { training: 'block' } } }) })).json();
  assert.match(preview.text, /User-agent: GPTBot/);
  const snippets = await (await fetch(`${base}/api/sites/${created.id}/snippets`, { headers: admin })).json();
  assert.ok(snippets.some((s) => s.code.includes(created.key)));
});

test('import: parses an access log with a site key', async () => {
  const log = [
    '20.15.240.66 - - [12/Dec/2026:10:00:00 +0000] "GET /docs HTTP/1.1" 200 512 "-" "Mozilla/5.0 (compatible; GPTBot/1.2)"',
    'garbage line',
  ].join('\n');
  const res = await fetch(`${base}/api/import`, { method: 'POST', headers: { 'x-aa-key': site.key }, body: log });
  assert.deepEqual(await res.json(), { accepted: 1, skipped: 1 });
});

test('static: dashboard and script are served, traversal is not', async () => {
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/a.js`)).status, 200);
  assert.equal((await fetch(`${base}/static/app.js`)).status, 200);
  // the cron endpoint is not open to the public
  assert.equal((await fetch(`${base}/api/cron/refresh`)).status, 401);
  assert.equal((await fetch(`${base}/static/..%2f..%2fpackage.json`)).status, 404);
});
});
