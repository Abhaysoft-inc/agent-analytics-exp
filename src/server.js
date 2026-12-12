// Agent Analytics HTTP handler: collection endpoints, dashboard API and static dashboard.
// The same handler runs as a local Node server (npm start) and as a Vercel Function (api/index.js).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { config as defaultConfig } from './config.js';
import { Db } from './db.js';
import { RangeStore } from './ipranges.js';
import { ReverseDns } from './rdns.js';
import { KeyDirectory } from './webbotauth.js';
import { SOURCES, BOTS, SIGNATURE_AGENTS, registryView } from './registry.js';
import { classify, normalizeEvent } from './classify.js';
import { scoreSession } from './behavior.js';
import { detectReferral, referralInfo, REFERRAL_SOURCES } from './referrals.js';
import { parseRobots, generateRobots, normalizePolicy, DEFAULT_POLICY, decideBots } from './robots.js';
import { parseLog } from './logparse.js';
import { snippets } from './snippets.js';
import { normalizeIp } from './ip.js';
import { analyzeVisibility, botJourney } from './visibility.js';

const DAY = 86400000;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  const payload = isJson ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, `body larger than ${limit} bytes`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req, limit = 1_000_000) {
  const text = await readBody(req, limit);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-aa-key',
  'access-control-max-age': '86400',
};

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Builds the app. Everything external (database, DNS, key fetches, vendor lists) is injectable for tests.
 * @returns {Promise<{handler, server, db, ranges, rdns, keys, ingest}>}
 */
export async function createApp({ config = defaultConfig, db, ranges, rdns, keys, log = console.log } = {}) {
  db ??= await Db.open({ tursoUrl: config.tursoUrl, tursoToken: config.tursoToken, dbPath: config.dbPath });
  if (!ranges) {
    ranges = new RangeStore({ sources: SOURCES, db });
    await ranges.init();
    // A brand-new database has no vendor lists yet: fetch them now rather than wait for the daily cron.
    if (!config.noRefresh && !SOURCES.some((s) => ranges.isLoaded(s.id))) await ranges.refresh({ log });
  }
  if (!rdns) {
    rdns = new ReverseDns({ timeoutMs: config.dnsTimeoutMs, servers: config.dnsServers });
    rdns.log = log;
  }
  keys ??= new KeyDirectory({
    allow: [...Object.keys(SIGNATURE_AGENTS), ...BOTS.flatMap((b) => b.verify?.wba || []), ...config.extraSignatureAgents],
  });

  const publicDir = path.join(config.root, 'public');
  const robotsCache = new Map(); // siteId -> {text, groups}

  function robotsFor(site) {
    if (!site.robots_text) return null;
    const c = robotsCache.get(site.id);
    if (c && c.text === site.robots_text) return c.groups;
    const groups = parseRobots(site.robots_text);
    robotsCache.set(site.id, { text: site.robots_text, groups });
    return groups;
  }

  function clientIp(req) {
    if (config.trustProxy) {
      const fwd = req.headers['x-real-ip'] || req.headers['x-forwarded-for'];
      if (fwd) return normalizeIp(String(fwd).split(',')[0]);
    }
    return normalizeIp(req.socket?.remoteAddress);
  }

  function baseUrl(req) {
    if (config.publicUrl) return config.publicUrl;
    const proto = config.trustProxy && req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0] : 'http';
    return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host || `localhost:${config.port}`}`;
  }

  function requireAdmin(req) {
    if (!config.adminToken) return;
    const auth = req.headers.authorization || '';
    if (!safeEqual(auth, `Bearer ${config.adminToken}`)) throw new HttpError(401, 'admin token required');
  }

  async function siteFromKey(req, url, body) {
    const key = req.headers['x-aa-key'] || url.searchParams.get('key') || body?.key || body?.k;
    if (!key) throw new HttpError(401, 'missing site key');
    const site = await db.getSiteByKey(String(key));
    if (!site) throw new HttpError(401, 'unknown site key');
    return site;
  }

  async function siteParam(url) {
    const id = url.searchParams.get('site');
    const site = id ? await db.getSite(id) : (await db.listSites())[0];
    if (!site) throw new HttpError(404, 'no such site');
    return site;
  }

  function range(url) {
    // Whole UTC days, today included, so the first day on a chart is never a partial bucket.
    const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30));
    const to = Date.now();
    const todayStart = Math.floor(to / DAY) * DAY;
    return { days, from: todayStart - (days - 1) * DAY, to };
  }

  async function ingest(site, rawEvents) {
    const ctx = { ranges, rdns, keys, robots: robotsFor(site) };
    const events = rawEvents.map((e) => normalizeEvent(e, site.domain || 'localhost')).filter(Boolean);
    const rows = [];
    for (let i = 0; i < events.length; i += 25) {
      rows.push(...(await Promise.all(events.slice(i, i + 25).map((ev) => classify(ev, ctx)))));
    }
    await db.insertHits(site.id, rows);
    return { accepted: rows.length, rejected: rawEvents.length - rows.length, rows };
  }

  // ---------- route handlers ----------

  async function collect(req, url) {
    const body = await readJson(req, 2_000_000);
    const site = await siteFromKey(req, url, body);
    const raw = Array.isArray(body) ? body : Array.isArray(body.events) ? body.events : [body];
    if (raw.length > 1000) throw new HttpError(413, 'at most 1000 events per request');
    const { accepted, rejected } = await ingest(site, raw);
    return { accepted, rejected };
  }

  async function importLog(req, url) {
    // Accepts a site key (for the CLI) or the admin token plus ?site= (for the dashboard upload).
    let site;
    if (req.headers['x-aa-key'] || url.searchParams.get('key')) site = await siteFromKey(req, url);
    else {
      requireAdmin(req);
      site = await siteParam(url);
    }
    // Vercel caps function request bodies at 4.5 MB; the CLI sends logs in chunks well under that.
    const text = await readBody(req, 50_000_000);
    const { events, skipped } = parseLog(text, site.domain || 'localhost');
    let accepted = 0;
    for (let i = 0; i < events.length; i += 1000) accepted += (await ingest(site, events.slice(i, i + 1000))).accepted;
    return { accepted, skipped };
  }

  function smallProps(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return undefined;
    const out = {};
    for (const [k, v] of Object.entries(p).slice(0, 10)) {
      if (['string', 'number', 'boolean'].includes(typeof v)) out[String(k).slice(0, 40)] = typeof v === 'string' ? v.slice(0, 100) : v;
    }
    return out;
  }

  function cleanActions(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, 50).map((a) => ({
      t: String(a?.t || 'event').slice(0, 16),
      l: String(a?.l || '').slice(0, 120),
      ts: Number(a?.ts) || Date.now(),
      p: smallProps(a?.p),
    }));
  }

  async function beacon(req, url) {
    const text = await readBody(req, 64_000);
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'invalid JSON');
    }
    const site = await siteFromKey(req, url, body);
    const origin = req.headers.origin;
    if (site.domain && origin && origin !== 'null') {
      let host = '';
      try {
        host = new URL(origin).hostname.toLowerCase();
      } catch {
        host = '';
      }
      const ok = host === site.domain || host.endsWith('.' + site.domain) || host === 'localhost' || host === '127.0.0.1';
      if (!ok) throw new HttpError(403, 'origin does not match site domain');
    }
    const sid = String(body.sid || '');
    if (!/^[a-z0-9]{8,40}$/i.test(sid)) throw new HttpError(400, 'bad session id');
    const { score, label, reasons } = scoreSession(body);
    let landing = '/';
    try {
      const u = new URL(String(body.url || '/'), 'http://x');
      landing = u.pathname + u.search;
    } catch {
      landing = '/';
    }
    const referrer = String(body.ref || '').slice(0, 512);
    await db.upsertSession(site.id, {
      sid,
      now: Date.now(),
      ua: String(req.headers['user-agent'] || body.ua || '').slice(0, 512),
      ip: clientIp(req),
      landing: landing.slice(0, 500),
      referrer,
      referral: detectReferral(referrer, String(body.url || '')),
      pages: Math.max(1, Math.min(10000, Number(body.pages) || 1)),
      duration: Math.max(0, Math.min(DAY, Number(body.dur) || 0)),
      score,
      label,
      reasons,
      signals: { sig: body.sig || {}, env: body.env || {} },
      actions: cleanActions(body.actions),
    });
  }

  async function dashboard(url) {
    const site = await siteParam(url);
    const { days, from, to } = range(url);
    // Previous period covers the same elapsed time just before this one.
    const prevFrom = from - (to - from);
    const [totals, prev, daily, companies, bots, pages, spoofs, undeclared, referrals, compliance, register, vis, prevVis] = await Promise.all([
      db.totals(site.id, from, to),
      db.totals(site.id, prevFrom, from),
      db.daily(site.id, from, to),
      db.companies(site.id, from, to),
      db.bots(site.id, from, to),
      db.pages(site.id, from, to),
      db.spoofs(site.id, from, to),
      db.undeclaredByNetwork(site.id, from, to),
      db.referrals(site.id, from, to),
      db.compliance(site.id, from, to),
      db.register(site.id, from, to, 100),
      visibility(site.id, from, to),
      visibility(site.id, prevFrom, from),
    ]);
    const refByCompany = {};
    for (const r of referrals.bySource) {
      const c = referralInfo(r.referral).company;
      refByCompany[c] = (refByCompany[c] || 0) + r.n;
    }
    for (const c of companies) {
      c.referrals = refByCompany[c.company] || 0;
      const crawls = c.training + c.search + c.other;
      c.crawls_per_referral = c.referrals ? Math.round(crawls / c.referrals) : null;
    }
    return {
      site: publicSite(site),
      range: { days, from, to },
      totals,
      prev,
      daily,
      companies,
      bots,
      pages,
      spoofs,
      undeclared,
      referrals: {
        bySource: referrals.bySource.map((r) => ({ ...r, ...referralInfo(r.referral) })),
        landing: referrals.landing.map((r) => ({ ...r, name: referralInfo(r.referral).name })),
      },
      compliance,
      register,
      visibility: {
        totals: vis.totals,
        prev: prevVis.totals,
        questions: vis.questions.slice(0, 8),
        assistants: vis.assistants,
      },
      registry: ranges.status().map(({ id, company, loaded, count, fetched, error }) => ({ id, company, loaded, count, fetched, error })),
      dns: rdns.status ? rdns.status() : { mode: 'custom', healthy: true },
      storage: db.kind === 'libsql' ? 'Turso' : 'Local SQLite',
    };
  }

  async function visibility(siteId, from, to) {
    const [fetches, clicks] = await Promise.all([db.userFetches(siteId, from, to), db.referralClicks(siteId, from, to)]);
    return analyzeVisibility(fetches, clicks);
  }

  function publicSite(s) {
    return {
      id: s.id,
      name: s.name,
      domain: s.domain,
      key: s.key,
      demo: !!s.demo,
      created: s.created,
      robots_text: s.robots_text,
      robots_policy: s.robots_policy ? JSON.parse(s.robots_policy) : null,
    };
  }

  async function serveStatic(res, file, cache = 'no-cache') {
    const resolved = path.resolve(publicDir, '.' + path.sep + file);
    if (!resolved.startsWith(publicDir + path.sep)) throw new HttpError(404, 'not found');
    let data;
    try {
      data = await fs.promises.readFile(resolved);
    } catch {
      throw new HttpError(404, 'not found');
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(resolved)] || 'application/octet-stream',
      'cache-control': cache,
      'x-content-type-options': 'nosniff',
    });
    res.end(data);
  }

  // ---------- router ----------

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const m = req.method;

    if (m === 'OPTIONS') return send(res, 204, '', CORS);

    // Public collection endpoints (site key auth)
    if (p === '/api/collect' && m === 'POST') return send(res, 200, await collect(req, url), CORS);
    if (p === '/api/beacon' && m === 'POST') {
      await beacon(req, url);
      return send(res, 204, '', CORS);
    }
    if (p === '/api/import' && m === 'POST') return send(res, 200, await importLog(req, url), CORS);
    // A site's saved robots.txt, so a Worker or server can serve it directly.
    const robotsMatch = /^\/r\/([A-Za-z0-9_-]+)\/robots\.txt$/.exec(p);
    if (robotsMatch && m === 'GET') {
      const site = await db.getSiteByKey(robotsMatch[1]);
      if (!site || !site.robots_text) throw new HttpError(404, 'no robots.txt saved for this site');
      return send(res, 200, site.robots_text, { 'cache-control': 'public, max-age=300' });
    }
    if (p === '/healthz') return send(res, 200, { ok: true, storage: db.kind });

    // Daily vendor IP list refresh, called by Vercel Cron (or any scheduler) with the cron secret.
    if (p === '/api/cron/refresh' && (m === 'GET' || m === 'POST')) {
      const auth = req.headers.authorization || '';
      const okCron = config.cronSecret && safeEqual(auth, `Bearer ${config.cronSecret}`);
      const okAdmin = config.adminToken && safeEqual(auth, `Bearer ${config.adminToken}`);
      if (!okCron && !okAdmin && (config.cronSecret || config.adminToken)) throw new HttpError(401, 'cron secret required');
      const results = await ranges.refresh({ log });
      return send(res, 200, { refreshed: results.filter((r) => !r.error).length, total: results.length });
    }

    // Dashboard API (admin)
    if (p.startsWith('/api/')) {
      requireAdmin(req);
      if (p === '/api/auth' && m === 'GET') return send(res, 200, { ok: true });
      if (p === '/api/sites' && m === 'GET') return send(res, 200, (await db.listSites()).map(publicSite));
      if (p === '/api/sites' && m === 'POST') {
        const body = await readJson(req);
        const name = String(body.name || '').trim();
        if (!name) throw new HttpError(400, 'name is required');
        return send(res, 201, publicSite(await db.createSite({ name, domain: String(body.domain || '').trim() })));
      }
      const siteMatch = /^\/api\/sites\/([a-f0-9]+)(\/[a-z]+)?$/.exec(p);
      if (siteMatch) {
        const site = await db.getSite(siteMatch[1]);
        if (!site) throw new HttpError(404, 'no such site');
        const sub = siteMatch[2] || '';
        if (sub === '' && m === 'DELETE') {
          await db.deleteSite(site.id);
          robotsCache.delete(site.id);
          return send(res, 200, { deleted: site.id });
        }
        if (sub === '/snippets' && m === 'GET') return send(res, 200, snippets(baseUrl(req), site.key));
        if (sub === '/robots' && m === 'PUT') {
          const body = await readJson(req);
          const policy = body.policy ? normalizePolicy(body.policy) : null;
          const text = policy && !body.text ? generateRobots(policy) : String(body.text || '');
          return send(res, 200, publicSite(await db.updateSiteRobots(site.id, text, policy)));
        }
      }
      if (p === '/api/dashboard' && m === 'GET') return send(res, 200, await dashboard(url));
      if (p === '/api/hits' && m === 'GET') {
        const site = await siteParam(url);
        const { from, to } = range(url);
        const q = url.searchParams;
        return send(res, 200, await db.recentHits(site.id, from, to, {
          kind: q.get('kind') || '',
          verification: q.get('verification') || '',
          botId: q.get('bot') || '',
          limit: q.get('limit') || 200,
        }));
      }
      if ((p === '/api/questions' || p === '/api/citations') && m === 'GET') {
        const site = await siteParam(url);
        const { from, to } = range(url);
        const v = await visibility(site.id, from, to);
        if (p === '/api/questions') return send(res, 200, { totals: v.totals, questions: v.questions.slice(0, 300), topics: v.topics.slice(0, 100) });
        return send(res, 200, { totals: v.totals, matches: v.matches.slice(0, 200), assistants: v.assistants, pages: v.pages.slice(0, 100) });
      }
      if (p === '/api/journey' && m === 'GET') {
        const site = await siteParam(url);
        const { from, to } = range(url);
        const bot = url.searchParams.get('bot') || '';
        if (!bot) throw new HttpError(400, 'bot is required');
        return send(res, 200, { bot, ...botJourney(await db.botHits(site.id, bot, from, to)) });
      }
      if (p === '/api/sessions' && m === 'GET') {
        const site = await siteParam(url);
        const { from, to } = range(url);
        return send(res, 200, await db.listSessions(site.id, from, to, { label: url.searchParams.get('label') || '' }));
      }
      if (p === '/api/robots/preview' && m === 'POST') {
        const body = await readJson(req);
        const policy = normalizePolicy(body.policy || DEFAULT_POLICY);
        return send(res, 200, {
          text: generateRobots(policy),
          decisions: decideBots(policy).map((d) => ({ id: d.bot.id, name: d.bot.name, company: d.bot.company, purpose: d.bot.purpose, decision: d.decision })),
        });
      }
      if (p === '/api/registry' && m === 'GET') {
        return send(res, 200, { bots: registryView(), sources: ranges.status(), referrals: REFERRAL_SOURCES, signatureAgents: SIGNATURE_AGENTS });
      }
      if (p === '/api/registry/refresh' && m === 'POST') return send(res, 200, await ranges.refresh({ log }));
      throw new HttpError(404, 'no such endpoint');
    }

    // Dashboard and script (on Vercel these are served as static files and never reach here)
    if (m !== 'GET' && m !== 'HEAD') throw new HttpError(405, 'method not allowed');
    if (p === '/' || p === '/index.html') return serveStatic(res, 'index.html');
    if (p === '/a.js') return serveStatic(res, 'a.js', 'public, max-age=3600');
    if (p.startsWith('/static/')) return serveStatic(res, p.slice(1));
    throw new HttpError(404, 'not found');
  }

  async function handler(req, res) {
    try {
      await route(req, res);
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) log('error:', err);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'internal error' : err.message }, CORS);
      else res.end();
    }
  }

  return { handler, server: http.createServer(handler), db, ranges, rdns, keys, ingest };
}

// ---------- local entry point ----------

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const config = defaultConfig;
  // The refresh below runs in the background, so startup does not wait for the vendor downloads.
  const app = await createApp({ config: { ...config, noRefresh: true } });
  const local = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
  if (!local && !config.adminToken) {
    console.warn('WARNING: listening on a public interface without ADMIN_TOKEN — anyone can open the dashboard.');
  }
  if (!(await app.db.listSites()).length) {
    const site = await app.db.createSite({ name: 'My site', domain: '' });
    console.log(`Created a first site "${site.name}" with key ${site.key}`);
  }
  app.server.listen(config.port, config.host, () => {
    console.log(`Agent Analytics running at http://${local ? 'localhost' : config.host}:${config.port} (storage: ${app.db.kind === 'libsql' ? 'Turso' : 'local SQLite'})`);
  });
  app.rdns.ensureTested();
  if (!config.noRefresh) {
    const refresh = () => app.ranges.refresh({ log: console.log }).catch((e) => console.error('range refresh failed', e));
    refresh();
    setInterval(refresh, config.refreshHours * 3600000).unref();
  }
}
