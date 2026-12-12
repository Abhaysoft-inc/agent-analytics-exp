// Storage adapters with one async interface, so the same queries run on:
//   - Node's built-in SQLite (local use and tests; no network, no native modules)
//   - Turso / libSQL (production on Vercel, where there is no persistent disk)
//
// Interface: exec(sql) · all(sql, args) · get(sql, args) · run(sql, args) · batch([{sql, args}]) · close()
// batch() is atomic: all statements commit or none do.
import fs from 'node:fs';
import path from 'node:path';

const clean = (args = []) => args.map((v) => (v === undefined ? null : v));

class SqliteStore {
  constructor(file) {
    this.kind = 'sqlite';
    this.file = file;
  }

  async init() {
    const { DatabaseSync } = await import('node:sqlite');
    if (this.file !== ':memory:') fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    return this;
  }

  async exec(sql) {
    this.db.exec(sql);
  }
  // node:sqlite returns null-prototype rows; copy them to plain objects so both adapters match exactly.
  async all(sql, args) {
    return this.db.prepare(sql).all(...clean(args)).map((r) => ({ ...r }));
  }
  async get(sql, args) {
    const r = this.db.prepare(sql).get(...clean(args));
    return r ? { ...r } : undefined;
  }
  async run(sql, args) {
    return this.db.prepare(sql).run(...clean(args));
  }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try {
      for (const s of stmts) this.db.prepare(s.sql).run(...clean(s.args));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  async close() {
    this.db.close();
  }
}

class LibsqlStore {
  constructor(url, authToken) {
    this.kind = 'libsql';
    this.url = url;
    this.authToken = authToken;
  }

  async init() {
    // Remote databases use the pure-JS HTTP client (works in serverless functions);
    // file: URLs use the full client, which is how the test suite exercises this adapter locally.
    const mod = this.url.startsWith('file:') ? await import('@libsql/client') : await import('@libsql/client/web');
    this.client = mod.createClient({ url: this.url, authToken: this.authToken || undefined, intMode: 'number' });
    return this;
  }

  static rows(rs) {
    return rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])));
  }

  async exec(sql) {
    await this.client.executeMultiple(sql);
  }
  async all(sql, args) {
    return LibsqlStore.rows(await this.client.execute({ sql, args: clean(args) }));
  }
  async get(sql, args) {
    return (await this.all(sql, args))[0];
  }
  async run(sql, args) {
    return this.client.execute({ sql, args: clean(args) });
  }
  async batch(stmts) {
    if (!stmts.length) return;
    await this.client.batch(stmts.map((s) => ({ sql: s.sql, args: clean(s.args) })), 'write');
  }
  async close() {
    this.client.close();
  }
}

/**
 * Opens storage from config:
 *   tursoUrl set (libsql:// or https://, or file: for tests) -> LibsqlStore
 *   otherwise                                                -> SqliteStore at dbPath
 */
export async function openStore({ tursoUrl, tursoToken, dbPath }) {
  const store = tursoUrl ? new LibsqlStore(tursoUrl, tursoToken) : new SqliteStore(dbPath);
  return store.init();
}
