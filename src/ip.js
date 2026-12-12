// IP parsing and CIDR matching for IPv4 and IPv6, using BigInt for both.
import net from 'node:net';

/** Normalise an address from a header or log: strips brackets, ports, zone ids and ::ffff: mapping. */
export function normalizeIp(raw) {
  if (!raw) return '';
  let ip = String(raw).trim().split(',')[0].trim();
  if (ip.startsWith('[')) ip = ip.slice(1, ip.indexOf(']'));
  const zone = ip.indexOf('%');
  if (zone > 0) ip = ip.slice(0, zone);
  const v4port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(ip);
  if (v4port) ip = v4port[1];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) ip = mapped[1];
  return net.isIP(ip) ? ip.toLowerCase() : '';
}

function v4ToNum(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function v6ToBigInt(ip) {
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const split = (s) => (s ? s.split(':') : []);
  const expandV4 = (arr) => {
    const last = arr[arr.length - 1];
    if (last && last.includes('.')) {
      const n = v4ToNum(last);
      if (n === null) return null;
      arr.splice(arr.length - 1, 1, (Math.floor(n / 65536)).toString(16), (n % 65536).toString(16));
    }
    return arr;
  };
  const head = expandV4(split(halves[0]));
  const tail = halves.length === 2 ? expandV4(split(halves[1])) : [];
  if (!head || !tail) return null;
  let groups;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = [...head, ...Array(fill).fill('0'), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return n;
}

/** Returns { v: 4 | 6, n: BigInt } or null. */
export function parseIp(ip) {
  const clean = normalizeIp(ip);
  if (!clean) return null;
  if (clean.includes(':')) {
    const n = v6ToBigInt(clean);
    return n === null ? null : { v: 6, n };
  }
  const n = v4ToNum(clean);
  return n === null ? null : { v: 4, n: BigInt(n) };
}

/** Parses "1.2.3.0/24", "2001:db8::/32" or a bare address. Returns { v, net, bits } or null. */
export function parseCidr(cidr) {
  const [addr, bitsRaw] = String(cidr).trim().split('/');
  const ip = parseIp(addr);
  if (!ip) return null;
  const width = ip.v === 4 ? 32 : 128;
  const bits = bitsRaw === undefined ? width : Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > width) return null;
  const mask = bits === 0 ? 0n : ((1n << BigInt(bits)) - 1n) << BigInt(width - bits);
  return { v: ip.v, net: ip.n & mask, mask, bits };
}

export function cidrContains(cidr, ip) {
  return cidr.v === ip.v && (ip.n & cidr.mask) === cidr.net;
}

const PRIVATE = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10', '0.0.0.0/8',
  '::1/128', 'fc00::/7', 'fe80::/10', '::/128',
].map(parseCidr);

export function isPrivateIp(ip) {
  const p = parseIp(ip);
  if (!p) return true;
  return PRIVATE.some((c) => cidrContains(c, p));
}

/** Small LRU cache built on Map insertion order. */
export class Lru {
  constructor(max = 5000) {
    this.max = max;
    this.map = new Map();
  }
  get(k) {
    if (!this.map.has(k)) return undefined;
    const v = this.map.get(k);
    this.map.delete(k);
    this.map.set(k, v);
    return v;
  }
  set(k, v) {
    this.map.delete(k);
    this.map.set(k, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  clear() {
    this.map.clear();
  }
}
