// Web Bot Auth verification: RFC 9421 HTTP Message Signatures with the IETF webbotauth profile.
// The bot sends Signature, Signature-Input and Signature-Agent. We fetch the JWK set from
// <Signature-Agent>/.well-known/http-message-signatures-directory, pick the key whose RFC 7638
// thumbprint equals keyid, rebuild the signature base and check it.
import crypto from 'node:crypto';

// ---------- RFC 8941 structured fields (the subset signatures use) ----------

class Parser {
  constructor(s) {
    this.s = s;
    this.i = 0;
  }
  ws() {
    while (this.s[this.i] === ' ' || this.s[this.i] === '\t') this.i++;
  }
  peek() {
    return this.s[this.i];
  }
  fail(msg) {
    throw new Error(`structured field: ${msg} at ${this.i}`);
  }
  key() {
    const m = /^[a-z*][a-z0-9_\-.*]*/.exec(this.s.slice(this.i));
    if (!m) this.fail('expected key');
    this.i += m[0].length;
    return m[0];
  }
  bareItem() {
    const c = this.peek();
    if (c === '"') {
      this.i++;
      let out = '';
      while (this.i < this.s.length) {
        const ch = this.s[this.i++];
        if (ch === '\\') {
          const next = this.s[this.i++];
          if (next !== '"' && next !== '\\') this.fail('bad escape');
          out += next;
        } else if (ch === '"') {
          return { type: 'string', value: out };
        } else {
          out += ch;
        }
      }
      this.fail('unterminated string');
    }
    if (c === ':') {
      const end = this.s.indexOf(':', this.i + 1);
      if (end < 0) this.fail('unterminated byte sequence');
      const b64 = this.s.slice(this.i + 1, end);
      this.i = end + 1;
      return { type: 'bytes', value: Buffer.from(b64, 'base64') };
    }
    if (c === '?') {
      const v = this.s[this.i + 1];
      if (v !== '0' && v !== '1') this.fail('bad boolean');
      this.i += 2;
      return { type: 'boolean', value: v === '1' };
    }
    const num = /^-?\d+(\.\d+)?/.exec(this.s.slice(this.i));
    if (num) {
      this.i += num[0].length;
      return { type: num[1] ? 'decimal' : 'integer', value: Number(num[0]) };
    }
    const tok = /^[A-Za-z*][!#$%&'*+\-.^_`|~0-9A-Za-z:/]*/.exec(this.s.slice(this.i));
    if (tok) {
      this.i += tok[0].length;
      return { type: 'token', value: tok[0] };
    }
    this.fail('expected item');
  }
  params() {
    const params = [];
    while (this.peek() === ';') {
      this.i++;
      this.ws();
      const k = this.key();
      let v = { type: 'boolean', value: true };
      if (this.peek() === '=') {
        this.i++;
        v = this.bareItem();
      }
      params.push([k, v]);
    }
    return params;
  }
  itemOrInnerList() {
    if (this.peek() === '(') {
      this.i++;
      const items = [];
      for (;;) {
        this.ws();
        if (this.peek() === ')') {
          this.i++;
          break;
        }
        if (this.i >= this.s.length) this.fail('unterminated inner list');
        const item = this.bareItem();
        items.push({ ...item, params: this.params() });
      }
      return { type: 'innerlist', items, params: this.params() };
    }
    const item = this.bareItem();
    return { ...item, params: this.params() };
  }
}

/** Parses an RFC 8941 dictionary into a Map of key -> member. */
export function parseDictionary(str) {
  const p = new Parser(String(str || '').trim());
  const out = new Map();
  while (p.i < p.s.length) {
    p.ws();
    const k = p.key();
    let member;
    if (p.peek() === '=') {
      p.i++;
      member = p.itemOrInnerList();
    } else {
      member = { type: 'boolean', value: true, params: p.params() };
    }
    out.set(k, member);
    p.ws();
    if (p.i >= p.s.length) break;
    if (p.peek() !== ',') p.fail('expected comma');
    p.i++;
  }
  return out;
}

export function parseItem(str) {
  const p = new Parser(String(str || '').trim());
  const item = p.itemOrInnerList();
  return item;
}

function serializeBare(item) {
  switch (item.type) {
    case 'string':
      return '"' + item.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    case 'bytes':
      return ':' + Buffer.from(item.value).toString('base64') + ':';
    case 'boolean':
      return item.value ? '?1' : '?0';
    default:
      return String(item.value);
  }
}

export function serializeParams(params = []) {
  return params
    .map(([k, v]) => (v.type === 'boolean' && v.value === true ? `;${k}` : `;${k}=${serializeBare(v)}`))
    .join('');
}

export function serializeMember(m) {
  if (m.type === 'innerlist') {
    return '(' + m.items.map((it) => serializeBare(it) + serializeParams(it.params)).join(' ') + ')' + serializeParams(m.params);
  }
  return serializeBare(m) + serializeParams(m.params);
}

const paramValue = (params, key) => {
  const p = params.find(([k]) => k === key);
  return p ? p[1].value : undefined;
};

// ---------- JWK helpers ----------

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** RFC 7638 JWK thumbprint (SHA-256, base64url). */
export function jwkThumbprint(jwk) {
  let members;
  if (jwk.kty === 'OKP') members = { crv: jwk.crv, kty: jwk.kty, x: jwk.x };
  else if (jwk.kty === 'EC') members = { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
  else if (jwk.kty === 'RSA') members = { e: jwk.e, kty: jwk.kty, n: jwk.n };
  else throw new Error('unsupported kty ' + jwk.kty);
  return b64url(crypto.createHash('sha256').update(JSON.stringify(members)).digest());
}

function publicJwk(jwk) {
  const { d, p, q, dp, dq, qi, ...pub } = jwk; // eslint-disable-line no-unused-vars
  return pub;
}

function algFor(jwk, alg) {
  if (alg) return alg;
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') return 'ed25519';
  if (jwk.kty === 'EC' && jwk.crv === 'P-256') return 'ecdsa-p256-sha256';
  if (jwk.kty === 'RSA') return 'rsa-pss-sha512';
  return '';
}

function cryptoVerify(jwk, alg, data, sig) {
  const key = crypto.createPublicKey({ key: publicJwk(jwk), format: 'jwk' });
  switch (algFor(jwk, alg)) {
    case 'ed25519':
      return crypto.verify(null, data, key, sig);
    case 'rsa-pss-sha512':
      return crypto.verify('sha512', data, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 64 }, sig);
    case 'rsa-v1_5-sha256':
      return crypto.verify('sha256', data, key, sig);
    case 'ecdsa-p256-sha256':
      return crypto.verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig);
    default:
      throw new Error('unsupported alg ' + alg);
  }
}

export function signWithJwk(jwk, alg, data) {
  const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  switch (algFor(jwk, alg)) {
    case 'ed25519':
      return crypto.sign(null, data, key);
    case 'rsa-pss-sha512':
      return crypto.sign('sha512', data, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 64 });
    case 'ecdsa-p256-sha256':
      return crypto.sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' });
    default:
      return crypto.sign('sha256', data, key);
  }
}

// ---------- signature base (RFC 9421 section 2.5) ----------

function componentValue(name, params, req) {
  const url = new URL(req.url);
  switch (name) {
    case '@method':
      return String(req.method || 'GET').toUpperCase();
    case '@authority':
      return url.host.toLowerCase();
    case '@scheme':
      return url.protocol.replace(':', '').toLowerCase();
    case '@target-uri':
      return url.href;
    case '@path':
      return url.pathname || '/';
    case '@query':
      return url.search || '?';
    case '@request-target':
      return (url.pathname || '/') + url.search;
    default: {
      if (name.startsWith('@')) throw new Error('unsupported derived component ' + name);
      const raw = req.headers[name];
      if (raw === undefined || raw === null) throw new Error('missing covered header ' + name);
      const value = (Array.isArray(raw) ? raw.join(', ') : String(raw)).trim();
      const key = paramValue(params, 'key');
      if (key !== undefined) {
        const member = parseDictionary(value).get(key);
        if (!member) throw new Error(`missing dictionary member ${name};key=${key}`);
        return serializeMember(member);
      }
      if (paramValue(params, 'sf')) return serializeMember(parseItem(value));
      return value;
    }
  }
}

/**
 * Builds the signature base for one signature.
 * @param {{method, url, headers}} req  headers keyed by lower-case name
 * @param {object} input  the parsed Signature-Input member (an inner list with params)
 */
export function signatureBase(req, input) {
  const lines = input.items.map((it) => {
    const name = it.value.toLowerCase();
    return `"${name}"${serializeParams(it.params)}: ${componentValue(name, it.params, req)}`;
  });
  lines.push(`"@signature-params": ${serializeMember(input)}`);
  return lines.join('\n');
}

// ---------- key directory ----------

export class KeyDirectory {
  /**
   * @param {object} opts
   * @param {string[]} opts.allow  origins whose directories may be fetched
   */
  constructor({ allow = [], fetchImpl = fetch, ttlMs = 3600000, timeoutMs = 3000 } = {}) {
    this.allow = new Set(allow.map((o) => new URL(o).origin));
    this.fetchImpl = fetchImpl;
    this.ttlMs = ttlMs;
    this.timeoutMs = timeoutMs;
    this.cache = new Map(); // origin -> {at, promise}
  }

  allowed(origin) {
    return this.allow.has(origin);
  }

  /** For tests: pre-load an origin's keys. */
  set(origin, keys) {
    this.allow.add(origin);
    this.cache.set(origin, { at: Date.now(), promise: Promise.resolve(keys) });
  }

  async keys(origin) {
    const hit = this.cache.get(origin);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.promise;
    const promise = (async () => {
      const res = await this.fetchImpl(origin + '/.well-known/http-message-signatures-directory', {
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { accept: 'application/http-message-signatures-directory+json, application/json' },
        redirect: 'error',
      });
      if (!res.ok) throw new Error(`key directory HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > 65536) throw new Error('key directory too large');
      const body = JSON.parse(text);
      return Array.isArray(body.keys) ? body.keys : [];
    })();
    this.cache.set(origin, { at: Date.now(), promise });
    promise.catch(() => this.cache.delete(origin));
    return promise;
  }
}

function signatureAgentOrigin(headerValue, coveredItem) {
  if (!headerValue) return '';
  const v = String(headerValue).trim();
  let url = '';
  try {
    if (v.startsWith('"')) url = parseItem(v).value;
    else {
      // Newer drafts send a dictionary; the covered component names the member with ;key=.
      const dict = parseDictionary(v);
      const key = coveredItem ? paramValue(coveredItem.params, 'key') : undefined;
      const member = key !== undefined ? dict.get(key) : dict.values().next().value;
      url = member?.value || '';
    }
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/**
 * Verifies a request's Web Bot Auth signature.
 * @param {{method, url, headers}} req  headers keyed by lower-case name
 * @param {KeyDirectory} directory
 * @param {number} nowMs  the time the request was seen
 * @returns {Promise<{status: 'none'|'verified'|'invalid'|'unknown-agent', origin?, keyid?, reason?}>}
 */
export async function verifyRequest(req, directory, nowMs = Date.now()) {
  const h = req.headers || {};
  if (!h['signature-input'] || !h['signature']) return { status: 'none' };
  let label, input, sigBytes;
  try {
    const inputs = parseDictionary(h['signature-input']);
    const sigs = parseDictionary(h['signature']);
    for (const [k, v] of inputs) {
      if (v.type === 'innerlist' && paramValue(v.params, 'tag') === 'web-bot-auth' && sigs.has(k)) {
        label = k;
        break;
      }
    }
    if (!label) label = [...inputs.keys()].find((k) => sigs.has(k));
    if (!label) return { status: 'invalid', reason: 'no matching signature label' };
    input = inputs.get(label);
    const sig = sigs.get(label);
    if (input.type !== 'innerlist' || sig.type !== 'bytes') return { status: 'invalid', reason: 'malformed signature headers' };
    sigBytes = sig.value;
  } catch (err) {
    return { status: 'invalid', reason: err.message };
  }

  const covered = input.items.map((it) => it.value.toLowerCase());
  const agentItem = input.items.find((it) => it.value.toLowerCase() === 'signature-agent');
  const origin = signatureAgentOrigin(h['signature-agent'], agentItem);
  if (!origin) return { status: 'invalid', reason: 'missing or bad Signature-Agent' };
  if (!directory.allowed(origin)) return { status: 'unknown-agent', origin };

  const keyid = paramValue(input.params, 'keyid');
  const created = paramValue(input.params, 'created');
  const expires = paramValue(input.params, 'expires');
  const alg = paramValue(input.params, 'alg');
  const tag = paramValue(input.params, 'tag');
  const skew = 60;
  const now = Math.floor(nowMs / 1000);

  if (tag !== 'web-bot-auth') return { status: 'invalid', origin, reason: 'tag is not web-bot-auth' };
  if (!covered.includes('@authority')) return { status: 'invalid', origin, reason: '@authority not covered' };
  if (h['signature-agent'] && !covered.includes('signature-agent')) return { status: 'invalid', origin, reason: 'signature-agent not covered' };
  if (typeof created === 'number' && created > now + skew) return { status: 'invalid', origin, reason: 'created in the future' };
  if (typeof expires !== 'number') return { status: 'invalid', origin, reason: 'no expires' };
  if (expires < now - skew) return { status: 'invalid', origin, reason: 'signature expired' };
  if (!keyid) return { status: 'invalid', origin, reason: 'no keyid' };

  let keys;
  try {
    keys = await directory.keys(origin);
  } catch (err) {
    return { status: 'unknown-agent', origin, reason: 'key directory unavailable: ' + err.message };
  }
  const key = keys.find((k) => {
    try {
      return k.kid === keyid || jwkThumbprint(k) === keyid;
    } catch {
      return false;
    }
  });
  if (!key) return { status: 'invalid', origin, keyid, reason: 'keyid not in directory' };

  try {
    const base = signatureBase(req, input);
    const ok = cryptoVerify(key, alg, Buffer.from(base), sigBytes);
    return ok ? { status: 'verified', origin, keyid } : { status: 'invalid', origin, keyid, reason: 'signature does not match' };
  } catch (err) {
    return { status: 'invalid', origin, keyid, reason: err.message };
  }
}
