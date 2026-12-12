// Turns one raw request into an analytics row: who it is, whether the claim checks out,
// whether it obeyed robots.txt, and whether a human arrived from an AI assistant.
import { matchBot, isGenericBot, SIGNATURE_AGENTS } from './registry.js';
import { verifyRequest } from './webbotauth.js';
import { detectReferral } from './referrals.js';
import { isAllowed } from './robots.js';
import { normalizeIp } from './ip.js';

/** Lower-cases header names and keeps string values. */
export function normalizeHeaders(h = {}) {
  const out = {};
  for (const [k, v] of Object.entries(h || {})) {
    if (v === undefined || v === null) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

/** Validates and fills in a raw collector event. Returns null if unusable. */
export function normalizeEvent(raw, fallbackHost = 'localhost') {
  if (!raw || typeof raw !== 'object') return null;
  const headers = normalizeHeaders(raw.headers);
  if (raw.ua && !headers['user-agent']) headers['user-agent'] = String(raw.ua);
  if (raw.referrer && !headers.referer) headers.referer = String(raw.referrer);
  let url;
  try {
    url = new URL(raw.url || raw.path || '/', `https://${fallbackHost}`);
  } catch {
    return null;
  }
  const ts = Number(raw.ts) || Date.now();
  return {
    ts: ts < 1e12 ? ts * 1000 : ts, // accept seconds or ms
    ip: normalizeIp(raw.ip),
    asn: raw.asn ? String(raw.asn).slice(0, 32) : '',
    country: raw.country ? String(raw.country).slice(0, 8) : '',
    method: String(raw.method || 'GET').toUpperCase().slice(0, 10),
    url: url.href,
    status: Number(raw.status) || 0,
    headers,
  };
}

/**
 * @param {object} ev     normalised event
 * @param {object} ctx    { ranges: RangeStore, rdns: ReverseDns, keys: KeyDirectory, robots: parsed groups | null }
 */
export async function classify(ev, ctx) {
  const ua = ev.headers['user-agent'] || '';
  const url = new URL(ev.url);
  const path = url.pathname + url.search;
  const row = {
    ts: ev.ts,
    method: ev.method,
    path: path.slice(0, 2000),
    status: ev.status,
    ua: ua.slice(0, 512),
    ip: ev.ip,
    asn: ev.asn,
    country: ev.country,
    referrer: (ev.headers.referer || '').slice(0, 512),
    accept_md: /text\/markdown/i.test(ev.headers.accept || '') ? 1 : 0,
    kind: 'human',
    bot_id: '',
    bot_name: '',
    company: '',
    purpose: '',
    verification: 'none',
    method_used: '',
    undeclared: 0,
    referral: '',
    robots_allowed: null,
    note: '',
  };

  const bot = matchBot(ua);
  const wba = await verifyRequest({ method: ev.method, url: ev.url, headers: ev.headers }, ctx.keys, ev.ts);

  if (bot) {
    Object.assign(row, { kind: 'ai', bot_id: bot.id, bot_name: bot.name, company: bot.company, purpose: bot.purpose });
    const v = bot.verify || {};
    let checkable = false;

    if (wba.status === 'verified' && (v.wba || []).includes(wba.origin)) {
      row.verification = 'verified';
      row.method_used = 'signature';
    }
    if (row.verification !== 'verified' && v.ip?.length) {
      const loaded = v.ip.filter((id) => ctx.ranges.isLoaded(id));
      if (loaded.length) {
        checkable = true;
        if (ctx.ranges.contains(loaded, ev.ip)) {
          row.verification = 'verified';
          row.method_used = 'ip';
        }
      }
    }
    if (row.verification !== 'verified' && v.rdns?.length && ev.ip) {
      const r = await ctx.rdns.verify(ev.ip, v.rdns);
      if (r === 'match') {
        row.verification = 'verified';
        row.method_used = 'rdns';
      } else if (r === 'nomatch') checkable = true;
    }
    if (row.verification !== 'verified' && wba.status === 'invalid' && (v.wba || []).includes(wba.origin)) {
      checkable = true;
      row.note = 'bad signature: ' + (wba.reason || '');
    }
    if (row.verification !== 'verified') {
      row.verification = checkable ? 'spoofed' : 'unverifiable';
      if (checkable && !row.note) {
        const vendor = ev.ip ? ctx.ranges.lookup(ev.ip) : null;
        row.note = vendor && vendor.company !== bot.company ? `IP belongs to ${vendor.company}` : 'IP not in vendor ranges';
      }
    }
    // Compliance is only judged for real (or unverifiable) bots: an impostor's behaviour says nothing about the vendor.
    if (ctx.robots && bot.robotsToken && row.verification !== 'spoofed') {
      row.robots_allowed = isAllowed(ctx.robots, bot.robotsToken, path) ? 1 : 0;
    }
    return row;
  }

  if (wba.status === 'verified') {
    const known = SIGNATURE_AGENTS[wba.origin] || { company: new URL(wba.origin).hostname, name: 'Signed agent' };
    Object.assign(row, {
      kind: 'ai',
      bot_id: 'signed:' + new URL(wba.origin).hostname,
      bot_name: known.name,
      company: known.company,
      purpose: 'agent',
      verification: 'verified',
      method_used: 'signature',
    });
    return row;
  }

  // An AI vendor's published IP sending a browser-like or blank UA: crawling without saying so.
  const vendor = ev.ip ? ctx.ranges.lookup(ev.ip) : null;
  if (vendor) {
    Object.assign(row, {
      kind: 'ai',
      bot_id: 'undeclared:' + vendor.company.toLowerCase().replace(/\s+/g, '-'),
      bot_name: `Undeclared (${vendor.company} IP)`,
      company: vendor.company,
      purpose: 'other',
      verification: 'verified',
      method_used: 'ip',
      undeclared: 1,
      note: `IP in ${vendor.id} ranges, UA does not declare a bot`,
    });
    return row;
  }

  if (wba.status === 'invalid') row.note = 'unverified signature: ' + (wba.reason || '');

  if (isGenericBot(ua)) {
    row.kind = 'bot';
    return row;
  }

  row.referral = detectReferral(row.referrer, ev.url);
  return row;
}
