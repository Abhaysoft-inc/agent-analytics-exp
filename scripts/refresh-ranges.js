// Downloads every vendor IP range file into the database (Turso if TURSO_DATABASE_URL is set,
// otherwise the local file) and prints what loaded.
import { config } from '../src/config.js';
import { Db } from '../src/db.js';
import { RangeStore } from '../src/ipranges.js';
import { SOURCES } from '../src/registry.js';

const db = await Db.open({ tursoUrl: config.tursoUrl, tursoToken: config.tursoToken, dbPath: config.dbPath });
const store = await new RangeStore({ sources: SOURCES, db }).init();
const results = await store.refresh();
for (const r of results) {
  const status = r.error ? `FAILED (${r.error})${r.ok ? ', keeping last good copy' : ''}` : 'ok';
  console.log(`${r.id.padEnd(30)} ${String(r.count || 0).padStart(6)} ranges  ${status}`);
}
console.log(`storage: ${db.kind === 'libsql' ? 'Turso' : config.dbPath}`);
await db.close();
