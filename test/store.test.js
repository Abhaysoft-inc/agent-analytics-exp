import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { openStore } from '../src/store.js';

async function eachStore(fn) {
  const tmp = path.join(os.tmpdir(), `aa-store-${process.pid}-${Date.now()}.db`);
  const stores = [await openStore({ dbPath: ':memory:' }), await openStore({ tursoUrl: 'file:' + tmp.split(path.sep).join('/') })];
  try {
    for (const s of stores) await fn(s);
  } finally {
    for (const s of stores) await s.close();
    // Windows can keep the file locked briefly after close; a leftover temp file is harmless.
    for (const f of [tmp, tmp + '-wal', tmp + '-shm']) try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
  }
}

test('store: both adapters return the same plain rows', async () => {
  await eachStore(async (s) => {
    await s.exec('CREATE TABLE t (a INTEGER, b TEXT, c REAL); CREATE INDEX t_a ON t(a);');
    await s.run('INSERT INTO t VALUES (?, ?, ?)', [1, 'x', 0.5]);
    await s.run('INSERT INTO t VALUES (?, ?, ?)', [2, undefined, null]);
    const rows = await s.all('SELECT a, b, c, SUM(a = 1) OVER () AS ones FROM t ORDER BY a');
    assert.deepEqual(rows, [
      { a: 1, b: 'x', c: 0.5, ones: 1 },
      { a: 2, b: null, c: null, ones: 1 },
    ], s.kind);
    assert.deepEqual(await s.get('SELECT COUNT(*) AS n FROM t'), { n: 2 }, s.kind);
  });
});

test('store: batch is all-or-nothing on both adapters', async () => {
  await eachStore(async (s) => {
    await s.exec('CREATE TABLE u (id INTEGER PRIMARY KEY)');
    await assert.rejects(
      s.batch([
        { sql: 'INSERT INTO u VALUES (?)', args: [1] },
        { sql: 'INSERT INTO u VALUES (?)', args: [1] }, // duplicate key fails
      ]),
    );
    assert.deepEqual(await s.get('SELECT COUNT(*) AS n FROM u'), { n: 0 }, s.kind);
  });
});
