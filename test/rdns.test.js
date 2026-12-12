import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReverseDns } from '../src/rdns.js';

const notFound = () => Promise.reject(Object.assign(new Error('nf'), { code: 'ENOTFOUND' }));

function fakeResolver(ptr, a) {
  return {
    reverse: (ip) => (ptr[ip] ? Promise.resolve(ptr[ip]) : notFound()),
    resolve4: (h) => (a[h] ? Promise.resolve(a[h]) : notFound()),
    resolve6: notFound,
  };
}

test('rdns: match needs the right domain and a forward lookup back to the same IP', async () => {
  const r = new ReverseDns({
    resolver: fakeResolver(
      {
        '66.249.66.1': ['crawl-66-249-66-1.googlebot.com'],
        '203.0.113.9': ['crawl.googlebot.com.evil.example'],
        '198.51.100.4': ['fake.googlebot.com'],
      },
      { 'crawl-66-249-66-1.googlebot.com': ['66.249.66.1'], 'fake.googlebot.com': ['192.0.2.1'] },
    ),
  });
  assert.equal(await r.verify('66.249.66.1', ['googlebot.com']), 'match');
  assert.equal(await r.verify('203.0.113.9', ['googlebot.com']), 'nomatch'); // suffix trick
  assert.equal(await r.verify('198.51.100.4', ['googlebot.com']), 'nomatch'); // PTR set by attacker, forward disagrees
  assert.equal(await r.verify('8.8.4.4', ['googlebot.com']), 'nomatch'); // no PTR record
  assert.equal(await r.verify('10.0.0.1', ['googlebot.com']), 'error'); // private address
});

test('rdns: a resolver that cannot do PTR lookups never produces spoof evidence', async () => {
  const r = new ReverseDns({ resolver: fakeResolver({}, {}) });
  r.explicit = true; // no public fallback in tests
  const status = await r.selfTest();
  assert.equal(status.healthy, false);
  assert.equal(await r.verify('66.249.66.1', ['googlebot.com']), 'error');
});

test('rdns: timeouts are errors, not mismatches', async () => {
  const r = new ReverseDns({ timeoutMs: 20, resolver: { reverse: () => new Promise(() => {}), resolve4: notFound, resolve6: notFound } });
  assert.equal(await r.verify('66.249.66.1', ['googlebot.com']), 'error');
});
