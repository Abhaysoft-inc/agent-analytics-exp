// Reads a site's XML sitemaps: the list of pages the site wants read, with their last-modified dates.
// Page coverage compares this list with what AI bots actually fetched.
//
// Only URLs on the site's own domain (or a subdomain) are fetched or kept, so a sitemap cannot point
// this server at another host.

const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const decode = (s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m]).trim();
const cdata = (s) => s.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1');

function tag(block, name) {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i').exec(block);
  return m ? decode(cdata(m[1].trim())) : '';
}

function blocks(xml, name) {
  const re = new RegExp(`<(?:[\\w-]+:)?${name}[\\s>][\\s\\S]*?</(?:[\\w-]+:)?${name}>`, 'gi');
  return xml.match(re) || [];
}

/** Parses one sitemap file: either a list of pages or an index of other sitemaps. */
export function parseSitemap(xml) {
  const text = String(xml || '');
  if (/<(?:[\w-]+:)?sitemapindex[\s>]/i.test(text)) {
    return { type: 'index', sitemaps: blocks(text, 'sitemap').map((b) => tag(b, 'loc')).filter(Boolean) };
  }
  const urls = blocks(text, 'url')
    .map((b) => {
      const lastmod = Date.parse(tag(b, 'lastmod'));
      return { url: tag(b, 'loc'), lastmod: Number.isFinite(lastmod) ? lastmod : null };
    })
    .filter((u) => u.url);
  return { type: 'urlset', urls };
}

/** True when host is the domain itself or one of its subdomains. */
export function onDomain(host, domain) {
  const h = String(host || '').toLowerCase();
  const d = String(domain || '').toLowerCase().replace(/^www\./, '');
  return !!d && (h === d || h.endsWith('.' + d));
}

/** The path a request for this URL is logged under: "/a/b" (no query), as the collectors record it. */
export function pageOf(url) {
  try {
    return new URL(url).pathname || '/';
  } catch {
    return '';
  }
}

/** "/a/" and "/a" are the same page to a reader; both forms, for matching against logged paths. */
export function pageForms(page) {
  if (!page || page === '/') return ['/'];
  return page.endsWith('/') ? [page, page.slice(0, -1)] : [page, page + '/'];
}

async function get(url, fetchImpl) {
  const res = await fetchImpl(url, {
    headers: { 'user-agent': 'AgentAnalytics-SitemapReader/1.0', accept: 'application/xml,text/xml,text/plain,*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new Error(`${url} is larger than 10 MB`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error(`${url} is larger than 10 MB`);
  return text;
}

/** Sitemap URLs a site announces in robots.txt, or the usual locations when it announces none. */
export async function discoverSitemaps(domain, { fetch: fetchImpl = fetch } = {}) {
  const base = `https://${domain}`;
  try {
    const robots = await get(`${base}/robots.txt`, fetchImpl);
    const found = [...robots.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);
    const own = found.filter((u) => {
      try {
        return onDomain(new URL(u).hostname, domain);
      } catch {
        return false;
      }
    });
    if (own.length) return own;
  } catch { /* fall through to the usual places */ }
  return [`${base}/sitemap-index.xml`, `${base}/sitemap.xml`];
}

/**
 * Fetches sitemaps (following sitemap indexes) and returns the site's pages.
 * @returns {Promise<{pages: {url, page, lastmod}[], files: number, errors: string[]}>}
 */
export async function readSitemaps(startUrls, domain, { fetch: fetchImpl = fetch, maxFiles = 30, maxUrls = 5000 } = {}) {
  const queue = [...startUrls];
  const seenFiles = new Set();
  const byPage = new Map();
  const errors = [];
  let files = 0;
  while (queue.length && files < maxFiles && byPage.size < maxUrls) {
    const url = queue.shift();
    if (seenFiles.has(url)) continue;
    seenFiles.add(url);
    let host;
    try {
      const u = new URL(url);
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('not http');
      host = u.hostname;
    } catch {
      errors.push(`${url} is not a web address`);
      continue;
    }
    if (!onDomain(host, domain)) {
      errors.push(`${url} is not on ${domain}, so it was skipped`);
      continue;
    }
    if (/\.gz($|\?)/i.test(url)) {
      errors.push(`${url} is compressed (.gz), which is not supported`);
      continue;
    }
    let xml;
    try {
      xml = await get(url, fetchImpl);
      files++;
    } catch (e) {
      errors.push(e.message);
      continue;
    }
    const parsed = parseSitemap(xml);
    if (parsed.type === 'index') {
      queue.push(...parsed.sitemaps);
      continue;
    }
    for (const u of parsed.urls) {
      let h;
      try {
        h = new URL(u.url).hostname;
      } catch {
        continue;
      }
      if (!onDomain(h, domain)) continue;
      const page = pageOf(u.url);
      if (!page) continue;
      const prev = byPage.get(page);
      if (!prev || (u.lastmod || 0) > (prev.lastmod || 0)) byPage.set(page, { url: u.url, page, lastmod: u.lastmod });
      if (byPage.size >= maxUrls) break;
    }
  }
  return { pages: [...byPage.values()], files, errors };
}

/** Reads a site's sitemap: the configured URL, else whatever robots.txt announces, else the usual places. */
export async function syncSitemap(domain, configuredUrl, opts = {}) {
  if (!domain) throw new Error('Set the site’s domain in Setup first.');
  const start = configuredUrl ? [configuredUrl] : await discoverSitemaps(domain, opts);
  const result = await readSitemaps(start, domain, opts);
  if (!result.pages.length) {
    throw new Error(result.errors[0] ? `No pages found. ${result.errors[0]}` : 'No pages found in the sitemap.');
  }
  return result;
}
