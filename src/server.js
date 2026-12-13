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
import { cleanDomain } from './db.js';
import { syncSitemap } from './sitemap.js';
import { coverage, zeroClick, freshness, aiErrorReport, visitorQuality } from './insights.js';
import { ENGINES, ENGINE_BY_ID, engineStatus, runEngine } from './engines.js';
import { runSitePrompts, summarizePrompts, siteEngines, suggestPrompts } from './prompts.js';
import { GscClient, parseServiceAccount, gscWindow, gscReport } from './gsc.js';
import { evaluateAlerts, citationChanges, alertsText, digestText, postWebhook } from './alerts.js';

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
  'access-control-allow-headers': 'content-type, x-aa-key, x-aa-share',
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
export async function createApp({ config = defaultConfig, db, ranges, rdns, keys, log = console.log, engineRunner = runEngine, gsc, fetch: fetchImpl = fetch } = {}) {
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

  const engineCfg = config.engines || {};
  if (gsc === undefined) {
    const account = parseServiceAccount(config.gscServiceAccount);
    gsc = account ? new GscClient(account) : null;
  }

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
    const [totals, prev, daily, companies, bots, pages, spoofs, undeclared, referrals, compliance, register, vis, prevVis, unseen, runs, promptList] = await Promise.all([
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
      db.unseenAlerts(site.id),
      db.promptRuns(site.id, from, to),
      db.listPrompts(site.id),
    ]);
    const okRuns = runs.filter((r) => !r.error);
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
      alerts: { unseen },
      prompts: {
        tracked: promptList.length,
        answers: okRuns.length,
        cited: okRuns.filter((r) => r.cited).length,
        share: okRuns.length ? Math.round((okRuns.filter((r) => r.cited).length / okRuns.length) * 1000) / 10 : null,
        engines: ENGINES.map((e) => {
          const rs = okRuns.filter((r) => r.engine === e.id);
          return { id: e.id, name: e.name, answers: rs.length, cited: rs.filter((r) => r.cited).length };
        }).filter((e) => e.answers),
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

  // ---------- AEO features ----------

  const ENGINE_NAMES = Object.fromEntries(ENGINES.map((e) => [e.id, e.name]));
  const SETTING_KEYS = ['sitemap_url', 'gsc_property', 'webhook_url', 'engines', 'country', 'brand', 'digest'];

  async function siteSettings(site) {
    const st = await db.settings(site.id);
    let engines = null;
    try {
      engines = st.engines ? JSON.parse(st.engines) : null;
    } catch {
      engines = null;
    }
    return {
      sitemap_url: st.sitemap_url || '',
      sitemap_synced: Number(st.sitemap_synced) || null,
      sitemap_error: st.sitemap_error || '',
      sitemap_count: Number(st.sitemap_count) || 0,
      gsc_property: st.gsc_property || '',
      webhook_url: st.webhook_url || '',
      engines,
      country: st.country || '',
      brand: st.brand || '',
      digest: st.digest || 'weekly',
      last_digest: Number(st.last_digest) || null,
    };
  }

  async function saveSiteSettings(site, body) {
    const values = {};
    for (const k of SETTING_KEYS) {
      if (!(k in body)) continue;
      let v = body[k];
      if (k === 'engines') v = Array.isArray(v) ? JSON.stringify(v.filter((id) => ENGINE_BY_ID[id])) : '';
      else v = String(v ?? '').trim();
      if (k === 'webhook_url' && v && !/^https:\/\//i.test(v)) throw new HttpError(400, 'The webhook must start with https://');
      if (k === 'sitemap_url' && v) {
        let host = '';
        try {
          host = new URL(v).hostname;
        } catch {
          throw new HttpError(400, 'The sitemap URL is not a valid web address.');
        }
        const d = site.domain.replace(/^www\./, '');
        if (!d || !(host === d || host.endsWith('.' + d))) throw new HttpError(400, `The sitemap must be on ${site.domain || 'the site’s domain'}.`);
      }
      if (k === 'country' && v && !/^[A-Za-z]{2}$/.test(v)) throw new HttpError(400, 'Country must be a two-letter code, such as IN or US.');
      if (k === 'country') v = v.toUpperCase();
      if (k === 'digest' && !['weekly', 'off'].includes(v)) v = 'weekly';
      values[k] = v;
    }
    await db.saveSettings(site.id, values);
    return siteSettings(site);
  }

  async function runSitemapSync(site) {
    const st = await db.settings(site.id);
    try {
      const { pages, errors } = await syncSitemap(site.domain, st.sitemap_url || '', { fetch: fetchImpl });
      await db.replaceSitemap(site.id, pages);
      await db.saveSettings(site.id, { sitemap_synced: Date.now(), sitemap_count: pages.length, sitemap_error: errors.length ? errors.slice(0, 3).join(' · ') : '' });
      return { pages: pages.length, warnings: errors };
    } catch (e) {
      await db.saveSettings(site.id, { sitemap_synced: Date.now(), sitemap_error: e.message });
      throw new HttpError(422, e.message);
    }
  }

  async function content(site, from, to) {
    const [sitemap, reads, after, errors, vis, st] = await Promise.all([
      db.sitemapPages(site.id),
      db.pageReads(site.id, from, to),
      db.readsAfterChange(site.id, from, to),
      db.aiErrors(site.id, from, to),
      visibility(site.id, from, to),
      siteSettings(site),
    ]);
    return {
      sitemap: { count: sitemap.length, synced: st.sitemap_synced, error: st.sitemap_error, url: st.sitemap_url },
      coverage: coverage(sitemap, reads),
      zeroClick: zeroClick(vis.pages, vis.assistants),
      freshness: freshness(sitemap, after, { from, to }),
      errors: aiErrorReport(errors),
    };
  }

  async function promptsView(site, from, to) {
    const [prompts, runs, st, vis] = await Promise.all([
      db.listPrompts(site.id),
      db.promptRuns(site.id, from, to),
      siteSettings(site),
      visibility(site.id, from, to),
    ]);
    const active = siteEngines({ engines: st.engines ? JSON.stringify(st.engines) : '' }, engineCfg);
    const shown = [...new Set([...active, ...runs.map((r) => r.engine)])].filter((id) => ENGINE_BY_ID[id]);
    shown.sort((a, b) => ENGINES.findIndex((e) => e.id === a) - ENGINES.findIndex((e) => e.id === b));
    let gscQueries = [];
    if (gsc && st.gsc_property) {
      try {
        gscQueries = gscReport(await gsc.query(st.gsc_property, { ...gscWindow(28), dimensions: ['page', 'query'], rowLimit: 2000 })).queries;
      } catch { /* suggestions are optional */ }
    }
    const { engines: byEngine, ...summary } = summarizePrompts(prompts, runs, site.domain, shown);
    return {
      ...summary,
      byEngine,
      engines: engineStatus(engineCfg).map((e) => ({ ...e, active: active.includes(e.id) })),
      shown,
      settings: { country: st.country, brand: st.brand, engines: st.engines },
      suggestions: suggestPrompts({ gscQueries, topics: vis.topics }, prompts),
    };
  }

  async function gscView(site, from, to, days) {
    const st = await siteSettings(site);
    const base = { configured: !!gsc, email: gsc?.email || '', property: st.gsc_property };
    if (!gsc || !st.gsc_property) return base;
    const [rows, vis, reads] = await Promise.all([
      gsc.query(st.gsc_property, { ...gscWindow(days), dimensions: ['page', 'query'], rowLimit: 25000 }),
      visibility(site.id, from, to),
      db.pageReads(site.id, from, to),
    ]);
    return { ...base, window: gscWindow(days), ...gscReport(rows, vis.pages, reads) };
  }

  async function quality(site, from, to) {
    return visitorQuality(await db.sessionSources(site.id, from, to), site.domain.replace(/^www\./, ''));
  }

  /** A compact, client-facing summary of one site, used by share links and the weekly summary. */
  async function report(site, days) {
    const to = Date.now();
    const from = Math.floor(to / DAY) * DAY - (days - 1) * DAY;
    const prevFrom = from - (to - from);
    const [totals, prev, vis, prevVis, referrals, companies, pages, prompts, runs, sitemap, reads, q, st] = await Promise.all([
      db.totals(site.id, from, to),
      db.totals(site.id, prevFrom, from),
      visibility(site.id, from, to),
      visibility(site.id, prevFrom, from),
      db.referrals(site.id, from, to),
      db.companies(site.id, from, to),
      db.pages(site.id, from, to, 10),
      db.listPrompts(site.id),
      db.promptRuns(site.id, from, to),
      db.sitemapPages(site.id),
      db.pageReads(site.id, from, to),
      quality(site, from, to),
      siteSettings(site),
    ]);
    const engineIds = [...new Set(runs.map((r) => r.engine))].filter((id) => ENGINE_BY_ID[id])
      .sort((a, b) => ENGINES.findIndex((e) => e.id === a) - ENGINES.findIndex((e) => e.id === b));
    const sov = summarizePrompts(prompts, runs, site.domain, engineIds);
    let search = null;
    if (gsc && st.gsc_property) {
      try {
        const g = gscReport(await gsc.query(st.gsc_property, { ...gscWindow(days), dimensions: ['page', 'query'], rowLimit: 25000 }));
        search = { totals: g.totals, queries: g.queries.slice(0, 10), questionQueries: g.queries.filter((x) => x.question).slice(0, 10) };
      } catch { /* left out of the report */ }
    }
    const cov = sitemap.length ? coverage(sitemap, reads).totals : null;
    return {
      site: { name: site.name, domain: site.domain, demo: !!site.demo },
      range: { days, from, to },
      generated: Date.now(),
      totals: { ai: totals.ai, referrals: totals.referrals, impostors: totals.spoofed + totals.undeclared, verified: totals.verified },
      prev: { ai: prev.ai, referrals: prev.referrals, impostors: prev.spoofed + prev.undeclared },
      visibility: { totals: vis.totals, prev: prevVis.totals, assistants: vis.assistants.slice(0, 8), topics: vis.topics.slice(0, 8) },
      referrals: referrals.bySource.map((r) => ({ ...referralInfo(r.referral), n: r.n })),
      companies: companies.slice(0, 8).map((c) => ({ company: c.company, n: c.n, training: c.training, search: c.search, user_fetch: c.user_fetch, agent: c.agent })),
      pages: pages.map((p) => ({ page: p.page, n: p.n, user_fetch: p.user_fetch, referrals: p.referrals })),
      prompts: prompts.length ? { totals: sov.totals, engines: sov.engines, prompts: sov.prompts.slice(0, 25), competitors: sov.competitors.slice(0, 8) } : null,
      coverage: cov,
      quality: q.groups,
      search,
    };
  }

  async function sendWebhook(site, text) {
    const st = await db.settings(site.id);
    if (!st.webhook_url) return false;
    await postWebhook(st.webhook_url, text, { fetch: fetchImpl });
    return true;
  }

  async function siteAlerts(site, now = Date.now()) {
    const dayAgo = now - DAY;
    const weekAgo = now - 7 * DAY;
    const [botsRecent, botsBefore, recent, prior, week, prevWeek, errorsRecent, runs, prompts] = await Promise.all([
      db.bots(site.id, dayAgo, now),
      db.bots(site.id, dayAgo - 30 * DAY, dayAgo),
      db.totals(site.id, dayAgo, now),
      db.totals(site.id, dayAgo - 14 * DAY, dayAgo),
      visibility(site.id, weekAgo, now),
      visibility(site.id, weekAgo - 7 * DAY, weekAgo),
      db.aiErrors(site.id, dayAgo, now),
      db.promptRuns(site.id, now - 3 * DAY, now + 1),
      db.listPrompts(site.id),
    ]);
    return evaluateAlerts({
      now,
      botsRecent,
      botsBefore,
      recent,
      prior,
      week: week.totals,
      prevWeek: prevWeek.totals,
      errorsRecent,
      promptChanges: citationChanges(runs.filter((r) => r.ts >= dayAgo - DAY), prompts, ENGINE_NAMES),
    });
  }

  async function weeklyDigest(site, base) {
    const r = await report(site, 7);
    const prevWeek = r.visibility.prev;
    const share = r.prompts?.totals.share ?? null;
    const shares = await db.listShares(site.id);
    const text = digestText(site, {
      week: r.visibility.totals,
      prevWeek,
      share,
      answers: r.prompts?.totals.answers || 0,
      impostors: r.totals.impostors,
      topAssistant: r.visibility.assistants[0]?.assistant || '',
      topTopics: r.visibility.topics.slice(0, 3).map((t) => t.topic),
    }, shares[0] ? `${base}/report.html#t=${shares[0].token}` : `${base}/#overview`);
    return text;
  }

  /** The daily job: sitemaps, prompt runs, alerts and (on Mondays) the weekly summary. */
  async function dailyJob(base, { budgetMs = 180_000, now = Date.now() } = {}) {
    const started = Date.now();
    const sites = (await db.listSites()).filter((s) => !s.demo);
    const out = [];
    for (const site of sites) {
      const r = { site: site.id, sitemap: null, prompts: null, alerts: 0, digest: false, errors: [] };
      const st = await db.settings(site.id);
      if (site.domain && now - (Number(st.sitemap_synced) || 0) > 20 * 3600000) {
        try {
          r.sitemap = (await runSitemapSync(site)).pages;
        } catch (e) {
          r.errors.push(`sitemap: ${e.message}`);
        }
      }
      out.push(r);
    }
    // Prompt runs share what is left of the time budget, site by site.
    for (const r of out) {
      const left = budgetMs - (Date.now() - started);
      if (left < 5_000) break;
      const site = sites.find((s) => s.id === r.site);
      try {
        const res = await runSitePrompts(db, site, { cfg: engineCfg, runner: engineRunner, budgetMs: left, fetch: fetchImpl });
        r.prompts = { ran: res.ran, failed: res.failed, remaining: res.remaining };
      } catch (e) {
        r.errors.push(`prompts: ${e.message}`);
      }
    }
    for (const r of out) {
      const site = sites.find((s) => s.id === r.site);
      try {
        const added = await db.addAlerts(site.id, await siteAlerts(site, now));
        r.alerts = added.length;
        if (added.length) await sendWebhook(site, alertsText(site, added, base)).catch((e) => r.errors.push(`webhook: ${e.message}`));
        const st = await db.settings(site.id);
        const monday = new Date(now).getUTCDay() === 1;
        if (monday && st.webhook_url && (st.digest || 'weekly') === 'weekly' && now - (Number(st.last_digest) || 0) > 6 * DAY) {
          await sendWebhook(site, await weeklyDigest(site, base));
          await db.saveSettings(site.id, { last_digest: now });
          r.digest = true;
        }
      } catch (e) {
        r.errors.push(`alerts: ${e.message}`);
      }
    }
    return { sites: out, ms: Date.now() - started };
  }

  function cronAuthorized(req) {
    const auth = req.headers.authorization || '';
    const okCron = config.cronSecret && safeEqual(auth, `Bearer ${config.cronSecret}`);
    const okAdmin = config.adminToken && safeEqual(auth, `Bearer ${config.adminToken}`);
    return okCron || okAdmin || (!config.cronSecret && !config.adminToken);
  }

  const shareTokenOf = (req, url) => String(req.headers['x-aa-share'] || url.searchParams.get('share') || '');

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
      if (!cronAuthorized(req)) throw new HttpError(401, 'cron secret required');
      const results = await ranges.refresh({ log });
      return send(res, 200, { refreshed: results.filter((r) => !r.error).length, total: results.length });
    }
    // Daily sitemap sync, prompt runs, alerts and weekly summary.
    if (p === '/api/cron/daily' && (m === 'GET' || m === 'POST')) {
      if (!cronAuthorized(req)) throw new HttpError(401, 'cron secret required');
      return send(res, 200, await dailyJob(baseUrl(req)));
    }
    // Client report through a share link: read-only, one site, no admin token.
    if (p === '/api/report' && m === 'GET' && shareTokenOf(req, url)) {
      const share = await db.getShare(shareTokenOf(req, url));
      if (!share) throw new HttpError(404, 'This report link is not valid any more.');
      const site = await db.getSite(share.site_id);
      if (!site) throw new HttpError(404, 'This report link is not valid any more.');
      return send(res, 200, { ...(await report(site, share.days)), label: share.label });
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
        if (sub === '' && m === 'PATCH') {
          const body = await readJson(req);
          const name = body.name === undefined ? undefined : String(body.name).trim();
          if (name !== undefined && !name) throw new HttpError(400, 'name is required');
          const updated = await db.updateSite(site.id, { name, domain: body.domain === undefined ? undefined : cleanDomain(body.domain) });
          robotsCache.delete(site.id);
          return send(res, 200, publicSite(updated));
        }
        if (sub === '/settings' && m === 'GET') {
          return send(res, 200, { settings: await siteSettings(site), engines: engineStatus(engineCfg), gsc: { configured: !!gsc, email: gsc?.email || '' } });
        }
        if (sub === '/settings' && m === 'PUT') return send(res, 200, { settings: await saveSiteSettings(site, await readJson(req)) });
        if (sub === '/sitemap' && m === 'POST') return send(res, 200, await runSitemapSync(site));
        if (sub === '/webhook' && m === 'POST') {
          const st = await db.settings(site.id);
          if (!st.webhook_url) throw new HttpError(400, 'Save a webhook URL first.');
          try {
            await postWebhook(st.webhook_url, `*Agent Analytics*\nTest message for ${site.domain || site.name}. Alerts and the weekly summary will arrive here.`, { fetch: fetchImpl });
          } catch (e) {
            throw new HttpError(422, e.message);
          }
          return send(res, 200, { sent: true });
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
      if (p === '/api/content' && m === 'GET') {
        const site = await siteParam(url);
        const { from, to } = range(url);
        return send(res, 200, await content(site, from, to));
      }
      if (p === '/api/quality' && m === 'GET') {
        const site = await siteParam(url);
        const { from, to } = range(url);
        return send(res, 200, await quality(site, from, to));
      }
      if (p === '/api/prompts' && m === 'GET') {
        const site = await siteParam(url);
        const { from, to } = range(url);
        return send(res, 200, await promptsView(site, from, to));
      }
      if (p === '/api/prompts' && m === 'POST') {
        const body = await readJson(req);
        const site = await db.getSite(String(body.site || ''));
        if (!site) throw new HttpError(404, 'no such site');
        const texts = (Array.isArray(body.texts) ? body.texts : [body.text])
          .map((t) => String(t || '').trim()).filter((t) => t.length >= 3).slice(0, 100);
        if (!texts.length) throw new HttpError(400, 'Write a question to track.');
        const existing = new Set((await db.listPrompts(site.id)).map((x) => x.text.toLowerCase()));
        const fresh = [...new Set(texts)].filter((t) => !existing.has(t.toLowerCase()));
        if (existing.size + fresh.length > 200) throw new HttpError(400, 'A site can track up to 200 questions.');
        return send(res, 201, await db.addPrompts(site.id, fresh));
      }
      if (p === '/api/prompts/run' && m === 'POST') {
        const body = await readJson(req);
        const site = await db.getSite(String(body.site || ''));
        if (!site) throw new HttpError(404, 'no such site');
        const r = await runSitePrompts(db, site, {
          cfg: engineCfg,
          runner: engineRunner,
          budgetMs: 45_000,
          promptId: body.prompt ? String(body.prompt) : undefined,
          force: !!body.force,
          fetch: fetchImpl,
        });
        return send(res, 200, { ran: r.ran, failed: r.failed, remaining: r.remaining, error: r.error || '', errors: r.results.filter((x) => x.error).slice(0, 5).map((x) => `${ENGINE_NAMES[x.engine]}: ${x.error}`) });
      }
      const promptMatch = /^\/api\/prompts\/([a-f0-9]+)$/.exec(p);
      if (promptMatch) {
        const prompt = await db.getPrompt(promptMatch[1]);
        if (!prompt) throw new HttpError(404, 'no such prompt');
        if (m === 'DELETE') {
          await db.deletePrompt(prompt.id);
          return send(res, 200, { deleted: prompt.id });
        }
        if (m === 'GET') {
          const site = await db.getSite(prompt.site_id);
          const { from, to } = range(url);
          const runs = await db.promptRuns(site.id, from, to, { promptId: prompt.id, withAnswers: true, limit: 60 });
          const engineIds = [...new Set(runs.map((r) => r.engine))];
          return send(res, 200, { prompt, domain: site.domain, runs, summary: summarizePrompts([prompt], runs, site.domain, engineIds) });
        }
      }
      if (p === '/api/gsc' && m === 'GET') {
        const site = await siteParam(url);
        const { from, to, days } = range(url);
        try {
          return send(res, 200, await gscView(site, from, to, days));
        } catch (e) {
          if (e instanceof HttpError) throw e;
          return send(res, 200, { configured: !!gsc, email: gsc?.email || '', property: (await db.settings(site.id)).gsc_property || '', error: e.message });
        }
      }
      if (p === '/api/gsc/properties' && m === 'GET') {
        if (!gsc) throw new HttpError(400, 'GSC_SERVICE_ACCOUNT is not set.');
        try {
          return send(res, 200, await gsc.sites());
        } catch (e) {
          throw new HttpError(422, e.message);
        }
      }
      if (p === '/api/alerts' && m === 'GET') {
        const site = await siteParam(url);
        return send(res, 200, { alerts: await db.listAlerts(site.id), settings: await siteSettings(site) });
      }
      if (p === '/api/alerts/seen' && m === 'POST') {
        const site = await siteParam(url);
        await db.markAlertsSeen(site.id);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/alerts/check' && m === 'POST') {
        const site = await siteParam(url);
        const added = await db.addAlerts(site.id, await siteAlerts(site));
        if (added.length) await sendWebhook(site, alertsText(site, added, baseUrl(req))).catch(() => {});
        return send(res, 200, { added: added.length });
      }
      if (p === '/api/shares' && m === 'GET') {
        const site = await siteParam(url);
        return send(res, 200, (await db.listShares(site.id)).map((x) => ({ ...x, url: `${baseUrl(req)}/report.html#t=${x.token}` })));
      }
      if (p === '/api/shares' && m === 'POST') {
        const body = await readJson(req);
        const site = await db.getSite(String(body.site || ''));
        if (!site) throw new HttpError(404, 'no such site');
        const sh = await db.createShare(site.id, { label: body.label, days: body.days });
        return send(res, 201, { ...sh, url: `${baseUrl(req)}/report.html#t=${sh.token}` });
      }
      const shareMatch = /^\/api\/shares\/(sh_[A-Za-z0-9_-]+)$/.exec(p);
      if (shareMatch && m === 'DELETE') {
        await db.deleteShare(shareMatch[1]);
        return send(res, 200, { deleted: true });
      }
      if (p === '/api/report' && m === 'GET') {
        const site = await siteParam(url);
        const { days } = range(url);
        return send(res, 200, await report(site, days));
      }
      if (p === '/api/digest/preview' && m === 'GET') {
        const site = await siteParam(url);
        return send(res, 200, { text: await weeklyDigest(site, baseUrl(req)) });
      }
      if (p === '/api/digest/send' && m === 'POST') {
        const site = await siteParam(url);
        try {
          if (!(await sendWebhook(site, await weeklyDigest(site, baseUrl(req))))) throw new Error('Save a webhook URL first.');
        } catch (e) {
          throw new HttpError(422, e.message);
        }
        return send(res, 200, { sent: true });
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
    if (p === '/report.html') return serveStatic(res, 'report.html');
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

  return { handler, server: http.createServer(handler), db, ranges, rdns, keys, ingest, dailyJob };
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
