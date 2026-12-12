import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { signatureBase, parseDictionary, signWithJwk, jwkThumbprint, KeyDirectory, verifyRequest, serializeMember } from '../src/webbotauth.js';

// RFC 9421 Appendix B.1.4 test key (also the Web Bot Auth draft's example key).
const RFC_KEY = {
  kty: 'OKP',
  crv: 'Ed25519',
  d: 'n4Ni-HpISpVObnQMW0wOhCKROaIKqKtW_2ZYb2p9KcU',
  x: 'JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs',
};

test('RFC 9421 B.2.6: signature base and Ed25519 signature match the published vector', () => {
  const req = {
    method: 'POST',
    url: 'https://example.com/foo?param=Value&Pet=dog',
    headers: { date: 'Tue, 20 Apr 2021 02:07:55 GMT', 'content-type': 'application/json', 'content-length': '18' },
  };
  const input = parseDictionary(
    'sig-b26=("date" "@method" "@path" "@authority" "content-type" "content-length");created=1618884473;keyid="test-key-ed25519"',
  ).get('sig-b26');
  const base = signatureBase(req, input);
  assert.equal(
    base,
    [
      '"date": Tue, 20 Apr 2021 02:07:55 GMT',
      '"@method": POST',
      '"@path": /foo',
      '"@authority": example.com',
      '"content-type": application/json',
      '"content-length": 18',
      '"@signature-params": ("date" "@method" "@path" "@authority" "content-type" "content-length");created=1618884473;keyid="test-key-ed25519"',
    ].join('\n'),
  );
  const sig = signWithJwk(RFC_KEY, 'ed25519', Buffer.from(base)).toString('base64');
  assert.equal(sig, 'wqcAqbmYJ2ji2glfAMaRy4gruYYnx2nEFN2HN6jrnDnQCK1u02Gb04v9EDgwUPiu4A0w6vuQv5lIp5WPpBKRCw==');
});

test('JWK thumbprint of the test key matches the Web Bot Auth draft keyid', () => {
  assert.equal(jwkThumbprint(RFC_KEY), 'poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U');
});

/** Signs a request the way a Web Bot Auth agent would. */
function signedRequest({ jwk, origin = 'https://agent.example', url = 'https://shop.example/cart', now = 1797000000, expiresIn = 300, agentDict = false }) {
  const keyid = jwkThumbprint(jwk);
  const agentHeader = agentDict ? `agent1="${origin}"` : `"${origin}"`;
  const agentComponent = agentDict ? '"signature-agent";key="agent1"' : '"signature-agent"';
  const inputStr = `sig1=("@authority" ${agentComponent});created=${now};expires=${now + expiresIn};keyid="${keyid}";alg="ed25519";nonce="abc123";tag="web-bot-auth"`;
  const req = { method: 'GET', url, headers: { 'signature-agent': agentHeader, 'signature-input': inputStr } };
  const input = parseDictionary(inputStr).get('sig1');
  const sig = signWithJwk(jwk, 'ed25519', Buffer.from(signatureBase(req, input)));
  req.headers.signature = `sig1=:${sig.toString('base64')}:`;
  return req;
}

function newKey() {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  return privateKey.export({ format: 'jwk' });
}

test('verifyRequest: a correctly signed request is verified', async () => {
  const jwk = newKey();
  const dir = new KeyDirectory();
  dir.set('https://agent.example', [{ kty: jwk.kty, crv: jwk.crv, x: jwk.x }]);
  const req = signedRequest({ jwk });
  const r = await verifyRequest(req, dir, 1797000010 * 1000);
  assert.equal(r.status, 'verified', r.reason);
  assert.equal(r.origin, 'https://agent.example');
});

test('verifyRequest: dictionary-form Signature-Agent is supported', async () => {
  const jwk = newKey();
  const dir = new KeyDirectory();
  dir.set('https://agent.example', [{ kty: jwk.kty, crv: jwk.crv, x: jwk.x }]);
  const r = await verifyRequest(signedRequest({ jwk, agentDict: true }), dir, 1797000010 * 1000);
  assert.equal(r.status, 'verified', r.reason);
});

test('verifyRequest: tampering, expiry, wrong key and unknown agents are caught', async () => {
  const jwk = newKey();
  const other = newKey();
  const dir = new KeyDirectory();
  dir.set('https://agent.example', [{ kty: other.kty, crv: other.crv, x: other.x }]);

  // keyid not in directory
  let r = await verifyRequest(signedRequest({ jwk }), dir, 1797000010 * 1000);
  assert.equal(r.status, 'invalid');

  dir.set('https://agent.example', [{ kty: jwk.kty, crv: jwk.crv, x: jwk.x }]);

  // tampered authority: signed for shop.example, replayed to another host
  const req = signedRequest({ jwk });
  req.url = 'https://victim.example/cart';
  r = await verifyRequest(req, dir, 1797000010 * 1000);
  assert.equal(r.status, 'invalid');
  assert.match(r.reason, /does not match/);

  // expired
  r = await verifyRequest(signedRequest({ jwk }), dir, (1797000000 + 3600) * 1000);
  assert.equal(r.status, 'invalid');
  assert.match(r.reason, /expired/);

  // origin not on the allowlist is never fetched
  r = await verifyRequest(signedRequest({ jwk, origin: 'https://evil.example' }), dir, 1797000010 * 1000);
  assert.equal(r.status, 'unknown-agent');

  // no signature at all
  r = await verifyRequest({ method: 'GET', url: 'https://a.example/', headers: {} }, dir);
  assert.equal(r.status, 'none');
});

test('structured fields round-trip', () => {
  const s = '("@authority" "signature-agent";key="agent1");created=1;keyid="k";tag="web-bot-auth"';
  const m = parseDictionary('sig1=' + s).get('sig1');
  assert.equal(serializeMember(m), s);
});
