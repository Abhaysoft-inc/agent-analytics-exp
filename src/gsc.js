// Google Search Console: the real queries people typed on Google, with clicks and impressions per page.
//
// Signs in as a Google Cloud service account (no browser sign-in, which suits a serverless host):
//   1. Create a service account in Google Cloud, enable the "Google Search Console API", and create a JSON key.
//   2. In Search Console, add the service account's email as a user (Restricted is enough) on the property.
//   3. Put the whole JSON key in the GSC_SERVICE_ACCOUNT environment variable (raw or base64).
// Each site then picks its property (for example "sc-domain:example.com") on the Search Console page.

import crypto from 'node:crypto';

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/webmasters/v3';
const DAY = 86400000;

/** Reads the service account JSON from the environment value (raw JSON or base64 of it). */
export function parseServiceAccount(value) {
  if (!value) return null;
  let text = String(value).trim();
  if (!text.startsWith('{')) {
    try {
      text = Buffer.from(text, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }
  try {
    const j = JSON.parse(text);
    if (!j.client_email || !j.private_key) return null;
    return { email: j.client_email, key: j.private_key.replace(/\\n/g, '\n') };
  } catch {
    return null;
  }
}

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

export class GscClient {
  /** @param {{email: string, key: string}} account */
  constructor(account, { fetch: fetchImpl = fetch } = {}) {
    this.account = account;
    this.fetch = fetchImpl;
    this.token = null;
    this.cache = new Map();
  }

  get email() {
    return this.account.email;
  }

  async accessToken() {
    if (this.token && this.token.exp > Date.now() + 60_000) return this.token.value;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({ iss: this.account.email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
    const sig = crypto.sign('RSA-SHA256', Buffer.from(unsigned), this.account.key).toString('base64url');
    const res = await this.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
      signal: AbortSignal.timeout(15_000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new Error(`Google sign-in failed: ${j.error_description || j.error || `HTTP ${res.status}`}`);
    this.token = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return this.token.value;
  }

  async call(path, body) {
    const res = await this.fetch(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${await this.accessToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = j.error?.message || `HTTP ${res.status}`;
      if (res.status === 403) throw new Error(`No access to this property. Add ${this.account.email} as a user in Search Console. (${msg})`);
      throw new Error(msg);
    }
    return j;
  }

  /** Properties the service account can read. */
  async sites() {
    const j = await this.call('/sites');
    return (j.siteEntry || []).map((s) => ({ property: s.siteUrl, permission: s.permissionLevel })).sort((a, b) => a.property.localeCompare(b.property));
  }

  /** searchAnalytics.query, cached for 30 minutes (Search Console data changes about once a day). */
  async query(property, body) {
    const key = `${property}|${JSON.stringify(body)}`;
    const hit = this.cache.get(key);
    if (hit && hit.exp > Date.now()) return hit.rows;
    const j = await this.call(`/sites/${encodeURIComponent(property)}/searchAnalytics/query`, body);
    const rows = j.rows || [];
    this.cache.set(key, { rows, exp: Date.now() + 30 * 60_000 });
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value);
    return rows;
  }
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Search Console's date window for the last N days. Its data lags by about two days. */
export function gscWindow(days, now = Date.now()) {
  const end = now - 2 * DAY;
  return { startDate: isoDay(end - (days - 1) * DAY), endDate: isoDay(end) };
}

const QUESTION = /^(how|what|which|why|when|where|who|whom|whose|is|are|can|could|does|do|did|should|will|would|best|top)\b|\?$|\bvs\.?\b|\bversus\b/i;
export const isQuestion = (q) => QUESTION.test(String(q || '').trim());

function pathOf(url) {
  try {
    return new URL(url).pathname || '/';
  } catch {
    return url;
  }
}

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

/**
 * Google queries joined with AI activity per page.
 * @param rows        searchAnalytics rows with dimensions [page, query]
 * @param aiPages     analyzeVisibility().pages (fetches, questions, clicks, matched per page)
 * @param pageReads   db.pageReads rows (search-index reads per page)
 */
export function gscReport(rows, aiPages = [], pageReads = []) {
  const queries = new Map();
  const pages = new Map();
  let clicks = 0;
  let impressions = 0;
  let posWeighted = 0;
  for (const r of rows) {
    const [url, query] = r.keys;
    const page = pathOf(url);
    clicks += r.clicks;
    impressions += r.impressions;
    posWeighted += r.position * r.impressions;
    const q = queries.get(query) || { query, clicks: 0, impressions: 0, pos: 0, pages: new Set() };
    q.clicks += r.clicks;
    q.impressions += r.impressions;
    q.pos += r.position * r.impressions;
    q.pages.add(page);
    queries.set(query, q);
    const p = pages.get(page) || { page, clicks: 0, impressions: 0, pos: 0, queries: [] };
    p.clicks += r.clicks;
    p.impressions += r.impressions;
    p.pos += r.position * r.impressions;
    p.queries.push({ query, clicks: r.clicks, impressions: r.impressions });
    pages.set(page, p);
  }
  const ai = new Map(aiPages.map((p) => [p.page, p]));
  const searchReads = new Map();
  for (const r of pageReads) {
    if (r.purpose !== 'search') continue;
    const cur = searchReads.get(r.page) || { n: 0, last: 0 };
    cur.n += r.n;
    cur.last = Math.max(cur.last, r.last);
    searchReads.set(r.page, cur);
  }
  const queryList = [...queries.values()].map((q) => ({
    query: q.query,
    clicks: q.clicks,
    impressions: q.impressions,
    ctr: q.impressions ? round((q.clicks / q.impressions) * 100) : 0,
    position: q.impressions ? round(q.pos / q.impressions) : null,
    pages: [...q.pages].slice(0, 5),
    question: isQuestion(q.query),
  })).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
  const pageList = [...pages.values()].map((p) => {
    const a = ai.get(p.page) || {};
    const s = searchReads.get(p.page);
    return {
      page: p.page,
      clicks: p.clicks,
      impressions: p.impressions,
      ctr: p.impressions ? round((p.clicks / p.impressions) * 100) : 0,
      position: p.impressions ? round(p.pos / p.impressions) : null,
      topQueries: p.queries.sort((x, y) => y.clicks - x.clicks || y.impressions - x.impressions).slice(0, 3).map((q) => q.query),
      aiFetches: a.fetches || 0,
      aiQuestions: a.questions || 0,
      aiClicks: a.clicks || 0,
      aiSearchReads: s?.n || 0,
      lastAiSearchRead: s?.last || null,
    };
  }).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
  return {
    totals: {
      clicks,
      impressions,
      ctr: impressions ? round((clicks / impressions) * 100) : 0,
      position: impressions ? round(posWeighted / impressions) : null,
      queries: queryList.length,
      questionQueries: queryList.filter((q) => q.question).length,
    },
    queries: queryList.slice(0, 500),
    pages: pageList.slice(0, 300),
  };
}
