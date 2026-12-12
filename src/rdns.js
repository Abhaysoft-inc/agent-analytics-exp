// Reverse-then-forward DNS verification (the method Google, Apple, Bing, Amazon and Common Crawl document):
// look up the IP's hostname, check its domain, then resolve the hostname and confirm it returns the same IP.
//
// Some ISP resolvers do not answer PTR queries at all. That would make every rDNS-verified bot look
// spoofed, so the resolver is tested on start: if the system resolver cannot do reverse lookups we
// fall back to public resolvers, and if those fail too, checks report 'error' (unverifiable), never 'nomatch'.
import dns from 'node:dns';
import { isPrivateIp, normalizeIp, Lru } from './ip.js';

const DAY = 86400000;
const PUBLIC_RESOLVERS = ['1.1.1.1', '8.8.8.8'];
const NOT_FOUND = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN']);

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('DNS timeout'), { code: 'ETIMEOUT' })), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function makeResolver(servers, timeoutMs) {
  const r = new dns.promises.Resolver({ timeout: timeoutMs, tries: 2 });
  if (servers?.length) r.setServers(servers);
  return r;
}

export class ReverseDns {
  /**
   * @param {object} opts
   * @param {string[]} [opts.servers]  explicit DNS servers (DNS_SERVERS); skips auto-detection
   * @param {object}   [opts.resolver] injected resolver with reverse/resolve4/resolve6 (tests)
   */
  constructor({ timeoutMs = 2000, servers = [], resolver = null } = {}) {
    this.timeoutMs = timeoutMs;
    this.explicit = servers.length > 0;
    this.resolver = resolver || makeResolver(servers, timeoutMs);
    this.mode = resolver ? 'injected' : this.explicit ? `servers ${servers.join(', ')}` : 'system';
    this.healthy = true;
    this.cache = new Lru(20000);
    this.log = () => {};
    // Real resolvers are tested on first use (serverless has no startup hook); injected ones are trusted.
    this.testing = null;
    this.testedAt = resolver ? Infinity : 0;
  }

  /** Runs the self-test once, and again every 10 minutes while unhealthy. */
  async ensureTested() {
    const due = this.testedAt === 0 || (!this.healthy && Date.now() - this.testedAt > 600000);
    if (!due) return;
    this.testing ??= this.selfTest(this.log).finally(() => {
      this.testedAt = Date.now();
      this.testing = null;
    });
    await this.testing;
  }

  /** Checks that PTR lookups work; switches to public resolvers if the system one cannot do them. */
  async selfTest(log = () => {}) {
    const probe = async (r) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const names = await withTimeout(r.reverse('8.8.8.8'), this.timeoutMs * 2);
          if (names.some((n) => n.toLowerCase().endsWith('dns.google'))) return true;
        } catch (err) {
          if (NOT_FOUND.has(err.code)) return false; // a definite answer: this resolver has no PTR data
        }
      }
      return false;
    };
    if (await probe(this.resolver)) {
      this.healthy = true;
      log(`Reverse DNS: ${this.mode} resolver OK`);
      return this.status();
    }
    if (!this.explicit) {
      const fallback = makeResolver(PUBLIC_RESOLVERS, this.timeoutMs);
      if (await probe(fallback)) {
        this.resolver = fallback;
        this.mode = `public fallback (${PUBLIC_RESOLVERS.join(', ')})`;
        this.healthy = true;
        this.cache.clear();
        log(`Reverse DNS: system resolver cannot do PTR lookups; using ${PUBLIC_RESOLVERS.join(', ')}. Set DNS_SERVERS to choose others.`);
        return this.status();
      }
    }
    this.healthy = false;
    log('Reverse DNS: no working resolver; bots verified only by reverse DNS will show as unverifiable.');
    return this.status();
  }

  status() {
    return { mode: this.mode, healthy: this.healthy };
  }

  /**
   * @returns {Promise<'match'|'nomatch'|'error'>}
   *   match   – hostname is under one of the suffixes and resolves back to the IP
   *   nomatch – checked, and it is not the vendor's (counts as evidence of spoofing)
   *   error   – could not check (timeout, private IP, no working resolver); not evidence either way
   */
  async verify(rawIp, suffixes) {
    const ip = normalizeIp(rawIp);
    if (!ip || isPrivateIp(ip) || !suffixes?.length) return 'error';
    await this.ensureTested();
    if (!this.healthy) return 'error';
    const key = ip + '|' + suffixes.join(',');
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < DAY) return cached.result;

    let result;
    try {
      let hosts = [];
      try {
        hosts = await withTimeout(this.resolver.reverse(ip), this.timeoutMs);
      } catch (err) {
        if (!NOT_FOUND.has(err.code)) throw err;
      }
      result = 'nomatch';
      for (const host of hosts) {
        const h = host.toLowerCase().replace(/\.$/, '');
        if (!suffixes.some((s) => h === s || h.endsWith('.' + s))) continue;
        const lookup = ip.includes(':') ? this.resolver.resolve6(h) : this.resolver.resolve4(h);
        const addrs = await withTimeout(lookup, this.timeoutMs);
        if (addrs.some((a) => normalizeIp(a) === ip)) {
          result = 'match';
          break;
        }
      }
    } catch {
      result = 'error';
    }
    // Errors are cached for a minute so a DNS outage does not stall every request.
    this.cache.set(key, { result, at: result === 'error' ? Date.now() - DAY + 60000 : Date.now() });
    return result;
  }
}
