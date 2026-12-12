// Data access. Every method is async and runs on either storage adapter (see store.js):
// Node's built-in SQLite locally, Turso in production.
import crypto from 'node:crypto';
import { openStore } from './store.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL UNIQUE,
  robots_text TEXT NOT NULL DEFAULT '',
  robots_policy TEXT NOT NULL DEFAULT '',
  demo INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hits (
  id INTEGER PRIMARY KEY,
  site_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  method TEXT, path TEXT, page TEXT, status INTEGER,
  ua TEXT, ip TEXT, asn TEXT, country TEXT, referrer TEXT,
  accept_md INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL,
  bot_id TEXT, bot_name TEXT, company TEXT, purpose TEXT,
  verification TEXT, method_used TEXT,
  undeclared INTEGER NOT NULL DEFAULT 0,
  referral TEXT,
  robots_allowed INTEGER,
  note TEXT
);
CREATE INDEX IF NOT EXISTS hits_site_ts ON hits(site_id, ts);
CREATE INDEX IF NOT EXISTS hits_site_kind_ts ON hits(site_id, kind, ts);
CREATE TABLE IF NOT EXISTS sessions (
  site_id TEXT NOT NULL,
  sid TEXT NOT NULL,
  started INTEGER NOT NULL,
  last INTEGER NOT NULL,
  ua TEXT, ip TEXT, landing TEXT, referrer TEXT, referral TEXT,
  pages INTEGER NOT NULL DEFAULT 1,
  duration INTEGER NOT NULL DEFAULT 0,
  score REAL NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT 'passive',
  reasons TEXT NOT NULL DEFAULT '[]',
  signals TEXT NOT NULL DEFAULT '{}',
  actions TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (site_id, sid)
);
CREATE INDEX IF NOT EXISTS sessions_site_last ON sessions(site_id, last);
CREATE TABLE IF NOT EXISTS ranges (
  source TEXT PRIMARY KEY,
  cidrs TEXT NOT NULL DEFAULT '[]',
  ok INTEGER NOT NULL DEFAULT 0,
  count INTEGER NOT NULL DEFAULT 0,
  fetched INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT ''
);
`;

const HIT_COLS = [
  'site_id', 'ts', 'method', 'path', 'page', 'status', 'ua', 'ip', 'asn', 'country', 'referrer', 'accept_md', 'kind',
  'bot_id', 'bot_name', 'company', 'purpose', 'verification', 'method_used', 'undeclared', 'referral', 'robots_allowed', 'note',
];
const HIT_ROWS_PER_INSERT = 100; // 2,300 parameters per statement, well under SQLite's limit

const MAX_ACTIONS = 200;

function networkOf(ip) {
  if (!ip) return '';
  if (ip.includes(':')) {
    const parts = ip.split('::')[0].split(':');
    return parts.slice(0, 3).join(':') + '::/48';
  }
  return ip.split('.').slice(0, 3).join('.') + '.0/24';
}

const zeroNulls = (r) => {
  for (const k of Object.keys(r)) r[k] = r[k] || 0;
  return r;
};

export class Db {
  /** Use Db.open(); the constructor only wraps an opened store. */
  constructor(store) {
    this.store = store;
  }

  /**
   * @param {{tursoUrl?: string, tursoToken?: string, dbPath?: string}} opts
   *   dbPath ':memory:' gives a throwaway local database (tests).
   */
  static async open(opts) {
    const db = new Db(await openStore(opts));
    await db.store.exec(SCHEMA);
    return db;
  }

  get kind() {
    return this.store.kind;
  }

  close() {
    return this.store.close();
  }

  // ---------- sites ----------

  async createSite({ name, domain = '', demo = false }) {
    const site = {
      id: crypto.randomBytes(6).toString('hex'),
      name: String(name).slice(0, 100),
      domain: String(domain).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').slice(0, 253),
      key: 'aa_' + crypto.randomBytes(18).toString('base64url'),
      demo: demo ? 1 : 0,
      created: Date.now(),
    };
    await this.store.run('INSERT INTO sites (id, name, domain, key, demo, created) VALUES (?, ?, ?, ?, ?, ?)', [
      site.id, site.name, site.domain, site.key, site.demo, site.created,
    ]);
    return this.getSite(site.id);
  }

  listSites() {
    return this.store.all('SELECT * FROM sites ORDER BY demo ASC, created ASC');
  }

  getSite(id) {
    return this.store.get('SELECT * FROM sites WHERE id = ?', [id]);
  }

  getSiteByKey(key) {
    return this.store.get('SELECT * FROM sites WHERE key = ?', [key]);
  }

  async updateSiteRobots(id, robotsText, policy) {
    await this.store.run('UPDATE sites SET robots_text = ?, robots_policy = ? WHERE id = ?', [
      String(robotsText || ''), policy ? JSON.stringify(policy) : '', id,
    ]);
    return this.getSite(id);
  }

  deleteSite(id) {
    return this.store.batch([
      { sql: 'DELETE FROM hits WHERE site_id = ?', args: [id] },
      { sql: 'DELETE FROM sessions WHERE site_id = ?', args: [id] },
      { sql: 'DELETE FROM sites WHERE id = ?', args: [id] },
    ]);
  }

  // ---------- hits ----------

  async insertHits(siteId, rows) {
    if (!rows.length) return 0;
    const stmts = [];
    for (let i = 0; i < rows.length; i += HIT_ROWS_PER_INSERT) {
      const chunk = rows.slice(i, i + HIT_ROWS_PER_INSERT);
      const args = [];
      for (const r of chunk) {
        const rec = { ...r, site_id: siteId, page: (r.path || '/').split('?')[0] };
        for (const c of HIT_COLS) args.push(rec[c] === undefined ? null : rec[c]);
      }
      const one = `(${HIT_COLS.map(() => '?').join(',')})`;
      stmts.push({ sql: `INSERT INTO hits (${HIT_COLS.join(',')}) VALUES ${chunk.map(() => one).join(',')}`, args });
    }
    await this.store.batch(stmts);
    return rows.length;
  }

  recentHits(siteId, from, to, { kind, verification, botId, limit = 200 } = {}) {
    const where = ['site_id = ?', 'ts >= ?', 'ts < ?'];
    const args = [siteId, from, to];
    if (kind) {
      where.push('kind = ?');
      args.push(kind);
    }
    if (verification) {
      where.push('verification = ?');
      args.push(verification);
    }
    if (botId) {
      where.push('bot_id = ?');
      args.push(botId);
    }
    args.push(Math.min(1000, Math.max(1, Number(limit) || 200)));
    return this.store.all(`SELECT * FROM hits WHERE ${where.join(' AND ')} ORDER BY ts DESC LIMIT ?`, args);
  }

  // ---------- sessions ----------

  async upsertSession(siteId, s) {
    const existing = await this.store.get('SELECT actions FROM sessions WHERE site_id = ? AND sid = ?', [siteId, s.sid]);
    if (!existing) {
      await this.store.run(
        `INSERT INTO sessions (site_id, sid, started, last, ua, ip, landing, referrer, referral, pages, duration, score, label, reasons, signals, actions)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(site_id, sid) DO NOTHING`,
        [
          siteId, s.sid, s.started ?? s.now, s.now, s.ua, s.ip, s.landing, s.referrer, s.referral, s.pages, s.duration, s.score, s.label,
          JSON.stringify(s.reasons), JSON.stringify(s.signals), JSON.stringify(s.actions.slice(-MAX_ACTIONS)),
        ],
      );
      return;
    }
    const actions = JSON.parse(existing.actions || '[]').concat(s.actions).slice(-MAX_ACTIONS);
    await this.store.run(
      `UPDATE sessions SET last = ?, pages = MAX(pages, ?), duration = MAX(duration, ?), score = ?, label = ?, reasons = ?,
       signals = ?, actions = ?, referral = CASE WHEN referral = '' THEN ? ELSE referral END WHERE site_id = ? AND sid = ?`,
      [
        s.now, s.pages, s.duration, s.score, s.label, JSON.stringify(s.reasons), JSON.stringify(s.signals), JSON.stringify(actions),
        s.referral, siteId, s.sid,
      ],
    );
  }

  async listSessions(siteId, from, to, { label, limit = 200 } = {}) {
    const where = ['site_id = ?', 'last >= ?', 'started < ?'];
    const args = [siteId, from, to];
    if (label) {
      where.push('label = ?');
      args.push(label);
    }
    args.push(Math.min(1000, Number(limit) || 200));
    const rows = await this.store.all(`SELECT * FROM sessions WHERE ${where.join(' AND ')} ORDER BY score DESC, last DESC LIMIT ?`, args);
    return rows.map((r) => ({ ...r, reasons: JSON.parse(r.reasons), signals: JSON.parse(r.signals), actions: JSON.parse(r.actions) }));
  }

  // ---------- ranges ----------

  loadRanges() {
    return this.store.all('SELECT * FROM ranges');
  }

  saveRanges(source, cidrs, meta) {
    return this.store.run(
      `INSERT INTO ranges (source, cidrs, ok, count, fetched, error) VALUES (?, ?, 1, ?, ?, '')
       ON CONFLICT(source) DO UPDATE SET cidrs = excluded.cidrs, ok = 1, count = excluded.count, fetched = excluded.fetched, error = ''`,
      [source, JSON.stringify(cidrs), cidrs.length, meta.fetched],
    );
  }

  saveRangesError(source, error) {
    return this.store.run(`INSERT INTO ranges (source, error) VALUES (?, ?) ON CONFLICT(source) DO UPDATE SET error = excluded.error`, [
      source, error,
    ]);
  }

  // ---------- dashboard ----------

  async totals(siteId, from, to) {
    const r = zeroNulls(
      await this.store.get(
        `SELECT COUNT(*) AS total,
          SUM(kind = 'ai') AS ai,
          SUM(kind = 'bot') AS bots,
          SUM(kind = 'human') AS humans,
          SUM(kind = 'ai' AND verification = 'verified' AND undeclared = 0) AS verified,
          SUM(kind = 'ai' AND verification = 'spoofed') AS spoofed,
          SUM(kind = 'ai' AND verification = 'unverifiable') AS unverifiable,
          SUM(undeclared = 1) AS undeclared,
          SUM(kind = 'human' AND referral <> '') AS referrals,
          SUM(kind = 'ai' AND accept_md = 1) AS markdown,
          SUM(kind = 'ai' AND robots_allowed = 0) AS violations
        FROM hits WHERE site_id = ? AND ts >= ? AND ts < ?`,
        [siteId, from, to],
      ),
    );
    const s = await this.store.get(
      `SELECT COUNT(*) AS sessions, SUM(label = 'agent') AS agents, SUM(label = 'suspicious') AS suspicious
       FROM sessions WHERE site_id = ? AND last >= ? AND started < ?`,
      [siteId, from, to],
    );
    r.sessions = s.sessions || 0;
    r.agentSessions = s.agents || 0;
    r.suspiciousSessions = s.suspicious || 0;
    return r;
  }

  daily(siteId, from, to) {
    return this.store.all(
      `SELECT (ts / 86400000) AS day, CASE WHEN undeclared = 1 THEN 'undeclared' ELSE purpose END AS purpose, COUNT(*) AS n
       FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND kind = 'ai' GROUP BY day, 2 ORDER BY day`,
      [siteId, from, to],
    );
  }

  async companies(siteId, from, to) {
    const rows = await this.store.all(
      `SELECT company, COUNT(*) AS n,
        SUM(purpose = 'training') AS training, SUM(purpose = 'search') AS search, SUM(purpose = 'user-fetch') AS user_fetch,
        SUM(purpose = 'agent') AS agent, SUM(purpose = 'other') AS other,
        SUM(verification = 'verified' AND undeclared = 0) AS verified, SUM(verification = 'spoofed') AS spoofed,
        SUM(verification = 'unverifiable') AS unverifiable, SUM(undeclared) AS undeclared, MAX(ts) AS last
       FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND kind = 'ai' GROUP BY company ORDER BY n DESC`,
      [siteId, from, to],
    );
    return rows.map((r) => ({ ...zeroNulls({ ...r, company: 0 }), company: r.company }));
  }

  bots(siteId, from, to) {
    return this.store.all(
      `SELECT bot_id, bot_name, company, purpose, COUNT(*) AS n,
        SUM(verification = 'verified' AND undeclared = 0) AS verified, SUM(verification = 'spoofed') AS spoofed,
        SUM(verification = 'unverifiable') AS unverifiable, SUM(robots_allowed = 0) AS violations,
        SUM(accept_md) AS markdown, COUNT(DISTINCT page) AS pages, MIN(ts) AS first, MAX(ts) AS last
       FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND kind = 'ai' GROUP BY bot_id ORDER BY n DESC`,
      [siteId, from, to],
    );
  }

  /** AI visitors grouped by bot and ID-check result, most recent first: the visitor register. */
  register(siteId, from, to, limit = 200) {
    return this.store.all(
      `SELECT bot_id, bot_name, company, purpose, verification, MAX(undeclared) AS undeclared, MAX(method_used) AS method_used,
        MAX(note) AS note, COUNT(*) AS n, COUNT(DISTINCT page) AS pages, MIN(ts) AS first, MAX(ts) AS last
       FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND kind = 'ai'
       GROUP BY bot_id, verification ORDER BY last DESC LIMIT ?`,
      [siteId, from, to, limit],
    );
  }

  /** Live fetches made for a person's question (spoofed ones left out), newest first. */
  userFetches(siteId, from, to, limit = 5000) {
    return this.store.all(
      `SELECT ts, bot_id, bot_name, company, page, verification FROM hits
       WHERE site_id = ? AND ts >= ? AND ts < ? AND kind = 'ai' AND purpose = 'user-fetch' AND verification <> 'spoofed'
       ORDER BY ts DESC LIMIT ?`,
      [siteId, from, to, limit],
    );
  }

  /** Visits referred by an AI assistant, newest first. */
  referralClicks(siteId, from, to, limit = 5000) {
    return this.store.all(
      `SELECT ts, referral, page FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND kind = 'human' AND referral <> ''
       ORDER BY ts DESC LIMIT ?`,
      [siteId, from, to, limit],
    );
  }

  /** One bot's requests, newest first. */
  botHits(siteId, botId, from, to, limit = 3000) {
    return this.store.all(
      `SELECT ts, page, path, method, status, verification, robots_allowed, ip FROM hits
       WHERE site_id = ? AND bot_id = ? AND ts >= ? AND ts < ? ORDER BY ts DESC LIMIT ?`,
      [siteId, botId, from, to, limit],
    );
  }

  pages(siteId, from, to, limit = 50) {
    return this.store.all(
      `SELECT page, SUM(kind = 'ai') AS n,
        SUM(kind = 'ai' AND purpose = 'training') AS training, SUM(kind = 'ai' AND purpose = 'search') AS search,
        SUM(kind = 'ai' AND purpose = 'user-fetch') AS user_fetch, SUM(kind = 'ai' AND purpose = 'agent') AS agent,
        SUM(kind = 'ai' AND purpose = 'other') AS other,
        SUM(kind = 'ai' AND accept_md = 1) AS markdown, SUM(kind = 'human' AND referral <> '') AS referrals,
        SUM(kind = 'ai' AND status >= 400) AS errors
       FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? GROUP BY page HAVING n > 0 OR referrals > 0
       ORDER BY n DESC LIMIT ?`,
      [siteId, from, to, limit],
    );
  }

  spoofs(siteId, from, to) {
    return this.store.all(
      `SELECT bot_id, bot_name, company, ip, asn, ua, note, COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last
       FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND verification = 'spoofed'
       GROUP BY bot_id, ip, ua ORDER BY n DESC LIMIT 200`,
      [siteId, from, to],
    );
  }

  undeclared(siteId, from, to) {
    return this.store.all(
      `SELECT company, ip, asn, ua, note, COUNT(*) AS n, COUNT(DISTINCT page) AS pages, MIN(ts) AS first, MAX(ts) AS last
       FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND undeclared = 1
       GROUP BY company, ip, ua ORDER BY n DESC LIMIT 5000`,
      [siteId, from, to],
    );
  }

  /** Undeclared traffic rolled up by network (/24 for IPv4, /48 for IPv6), company and user agent. */
  async undeclaredByNetwork(siteId, from, to) {
    const groups = new Map();
    for (const r of await this.undeclared(siteId, from, to)) {
      const net = networkOf(r.ip);
      const k = `${r.company}|${net}|${r.ua}`;
      const g = groups.get(k) || { company: r.company, network: net, ua: r.ua, n: 0, ips: 0, pages: 0, first: r.first, last: r.last };
      g.n += r.n;
      g.ips += 1;
      g.pages = Math.max(g.pages, r.pages);
      g.first = Math.min(g.first, r.first);
      g.last = Math.max(g.last, r.last);
      groups.set(k, g);
    }
    return [...groups.values()].sort((a, b) => b.n - a.n).slice(0, 200);
  }

  async referrals(siteId, from, to) {
    const [bySource, landing] = await Promise.all([
      this.store.all(
        `SELECT referral, COUNT(*) AS n FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND kind = 'human' AND referral <> ''
         GROUP BY referral ORDER BY n DESC`,
        [siteId, from, to],
      ),
      this.store.all(
        `SELECT page, referral, COUNT(*) AS n FROM hits WHERE site_id = ? AND ts >= ? AND ts < ? AND kind = 'human' AND referral <> ''
         GROUP BY page, referral ORDER BY n DESC LIMIT 30`,
        [siteId, from, to],
      ),
    ]);
    return { bySource, landing };
  }

  compliance(siteId, from, to) {
    return this.store.all(
      `SELECT bot_id, bot_name, company, verification, COUNT(*) AS n, COUNT(DISTINCT page) AS pages, MAX(ts) AS last,
        (SELECT page FROM hits h2 WHERE h2.site_id = h.site_id AND h2.bot_id = h.bot_id AND h2.robots_allowed = 0
           AND h2.ts >= ? AND h2.ts < ? GROUP BY page ORDER BY COUNT(*) DESC LIMIT 1) AS top_page
       FROM hits h WHERE site_id = ? AND ts >= ? AND ts < ? AND robots_allowed = 0
       GROUP BY bot_id, verification ORDER BY n DESC`,
      [from, to, siteId, from, to],
    );
  }
}
