// Downloads each vendor's published IP range file, caches it in the database,
// and answers "is this IP in vendor X's ranges?" from memory.
import { parseCidr, parseIp, cidrContains, Lru } from './ip.js';

const V4 = /\b\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?\b/g;
const V6 = /(?<![0-9a-f:])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}\/\d{1,3}/gi;

/**
 * Pulls every CIDR out of a vendor file. Vendors use different JSON shapes
 * (Google-style {prefixes:[{ipv4Prefix}]}, plain arrays, nested objects), so the
 * text is scanned rather than walked by schema.
 */
export function extractCidrs(text) {
  const out = new Set();
  for (const m of String(text).matchAll(V4)) if (parseCidr(m[0])) out.add(m[0]);
  for (const m of String(text).matchAll(V6)) if (parseCidr(m[0])) out.add(m[0].toLowerCase());
  return [...out];
}

export class RangeStore {
  /**
   * @param {object} opts
   * @param {Array} opts.sources  [{id, company, url}]
   * @param {object} [opts.db]    Db instance for caching (optional)
   */
  constructor({ sources, db = null }) {
    this.sources = sources;
    this.db = db;
    this.ranges = new Map(); // sourceId -> parsed cidrs
    this.meta = new Map(); // sourceId -> {ok, count, fetched, error}
    this.cache = new Lru(20000);
  }

  /** Loads the last saved copy of every list from the database. */
  async init() {
    if (this.db) {
      for (const row of await this.db.loadRanges()) {
        this.#set(row.source, JSON.parse(row.cidrs || '[]'));
        this.meta.set(row.source, { ok: !!row.ok, count: row.count, fetched: row.fetched, error: row.error || '' });
      }
    }
    return this;
  }

  #set(sourceId, cidrs) {
    this.ranges.set(sourceId, cidrs.map(parseCidr).filter(Boolean));
    this.cache.clear();
  }

  /** For tests and manual seeding. */
  load(sourceId, cidrs) {
    this.#set(sourceId, cidrs);
    this.meta.set(sourceId, { ok: true, count: cidrs.length, fetched: Date.now(), error: '' });
  }

  isLoaded(sourceId) {
    return (this.ranges.get(sourceId) || []).length > 0;
  }

  /** True when the ip falls in any of the given sources' ranges. */
  contains(sourceIds, ip) {
    const p = parseIp(ip);
    if (!p) return false;
    return sourceIds.some((id) => (this.ranges.get(id) || []).some((c) => cidrContains(c, p)));
  }

  /** Which vendor source (if any) publishes a range containing this ip. */
  lookup(ip) {
    const hit = this.cache.get(ip);
    if (hit !== undefined) return hit;
    const p = parseIp(ip);
    let found = null;
    if (p) {
      for (const s of this.sources) {
        if ((this.ranges.get(s.id) || []).some((c) => cidrContains(c, p))) {
          found = s;
          break;
        }
      }
    }
    this.cache.set(ip, found);
    return found;
  }

  async refresh({ fetchImpl = fetch, timeoutMs = 15000, log = () => {} } = {}) {
    const results = await Promise.all(
      this.sources.map(async (s) => {
        try {
          const res = await fetchImpl(s.url, {
            signal: AbortSignal.timeout(timeoutMs),
            headers: { 'user-agent': 'agent-analytics/0.1 (+self-hosted bot verifier)', accept: 'application/json' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const cidrs = extractCidrs(await res.text());
          if (!cidrs.length) throw new Error('no IP ranges found in file');
          this.#set(s.id, cidrs);
          const meta = { ok: true, count: cidrs.length, fetched: Date.now(), error: '' };
          this.meta.set(s.id, meta);
          await this.db?.saveRanges(s.id, cidrs, meta);
          return { id: s.id, ...meta };
        } catch (err) {
          // Keep the last good copy; only record the error.
          const prev = this.meta.get(s.id) || { ok: false, count: 0, fetched: 0 };
          const meta = { ...prev, ok: this.isLoaded(s.id), error: String(err.message || err), tried: Date.now() };
          this.meta.set(s.id, meta);
          await this.db?.saveRangesError(s.id, meta.error).catch(() => {});
          return { id: s.id, ...meta };
        }
      }),
    );
    const ok = results.filter((r) => !r.error).length;
    log(`IP ranges: ${ok}/${results.length} vendor files refreshed`);
    return results;
  }

  status() {
    return this.sources.map((s) => ({
      ...s,
      loaded: this.isLoaded(s.id),
      ...(this.meta.get(s.id) || { ok: false, count: 0, fetched: 0, error: 'not fetched yet' }),
    }));
  }
}
