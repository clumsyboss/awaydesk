'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const V = require('./vectors.json');
const ids = require('../src/ids');
const { buildStart, ipv6Bytes, limitKey, normalAddr } = require('../src/data');
const { Buckets, Counters, DailyBytes } = require('../src/limits');
const { State } = require('../src/state');
const { pcHostParts } = require('../src/front');
const { makeConfig } = require('../src/config');

test('vectors: pcid, label hash, signed string, signature', () => {
  const pub = ids.fromB64url(V.key.pub);
  assert.strictEqual(pub.length, 32);
  assert.strictEqual(crypto.createHash('sha256').update(pub).digest('hex'), V.key.sha256OfPubHex);
  assert.strictEqual(ids.pcidOf(pub), V.key.pcid);
  assert.match(V.key.pcid, ids.PCID_RE);
  assert.match(V.label.label, ids.LABEL_RE);
  assert.strictEqual(ids.sha256Hex(V.label.label), V.label.labelHash);
  assert.strictEqual(ids.signedString(V.relayHost, V.key.pcid, V.signIn.nonce), V.signIn.signedString);
  assert.strictEqual(Buffer.from(V.signIn.signedString, 'utf8').toString('hex'), V.signIn.signedStringHex);
  const sig = ids.fromB64url(V.signIn.sig);
  assert.strictEqual(ids.verifySignIn(pub, V.relayHost, V.key.pcid, V.signIn.nonce, sig), true);
  const priv = crypto.createPrivateKey(V.key.privateKeyPkcs8Pem);
  assert.strictEqual(crypto.sign(null, Buffer.from(V.signIn.signedString), priv).toString('base64url'), V.signIn.sig);
});

test('sign-in check refuses every changed part', () => {
  const pub = ids.fromB64url(V.key.pub);
  const sig = ids.fromB64url(V.signIn.sig);
  assert.strictEqual(ids.verifySignIn(pub, 'relay.other.test', V.key.pcid, V.signIn.nonce, sig), false);
  assert.strictEqual(ids.verifySignIn(pub, V.relayHost, 'aaaaaaaaaaaaaaaaaaaa', V.signIn.nonce, sig), false);
  assert.strictEqual(ids.verifySignIn(pub, V.relayHost, V.key.pcid, `${V.signIn.nonce}x`, sig), false);
  const bad = Buffer.from(sig); bad[10] ^= 1;
  assert.strictEqual(ids.verifySignIn(pub, V.relayHost, V.key.pcid, V.signIn.nonce, bad), false);
  const other = crypto.generateKeyPairSync('ed25519').publicKey;
  const otherRaw = Buffer.from(other.export({ format: 'jwk' }).x, 'base64url');
  assert.strictEqual(ids.verifySignIn(otherRaw, V.relayHost, V.key.pcid, V.signIn.nonce, sig), false);
  assert.strictEqual(ids.verifySignIn(Buffer.alloc(5), V.relayHost, V.key.pcid, V.signIn.nonce, sig), false);
});

test('strict base64url and constant-time hex compare', () => {
  assert.strictEqual(ids.fromB64url('AAAA='), null);
  assert.strictEqual(ids.fromB64url('AA+A'), null);
  assert.strictEqual(ids.fromB64url('AB'), null);
  assert.strictEqual(ids.fromB64url(''), null);
  assert.ok(ids.hexEqual(V.label.labelHash, V.label.labelHash));
  assert.ok(!ids.hexEqual(V.label.labelHash, '0'.repeat(64)));
  assert.ok(!ids.hexEqual(V.label.labelHash, 'x'));
  assert.ok(!ids.hexEqual(V.label.labelHash.toUpperCase(), V.label.labelHash));
});

test('base32 against RFC 4648 test strings', () => {
  const cases = { '': '', f: 'my', fo: 'mzxq', foo: 'mzxw6', foob: 'mzxw6yq', fooba: 'mzxw6ytb', foobar: 'mzxw6ytboi' };
  for (const [k, v] of Object.entries(cases)) assert.strictEqual(ids.base32(Buffer.from(k)), v);
  assert.match(ids.newEnrolCode(), ids.ENROL_RE);
});

test('START frames match the vectors', () => {
  for (const k of ['ipv4', 'ipv6']) {
    const v = V.start[k];
    const f = buildStart(v.address, v.port, v.stream);
    assert.strictEqual(f.length, 28);
    assert.strictEqual(f.toString('hex'), v.hex);
  }
  assert.strictEqual(buildStart('::ffff:203.0.113.7', 51234, 1).toString('hex'), V.start.ipv4.hex);
  assert.strictEqual(buildStart('::1', 1, 2)[4], 1);
  assert.strictEqual(ipv6Bytes('::ffff:1.2.3.4').toString('hex'), '00000000000000000000ffff01020304');
  assert.strictEqual(ipv6Bytes('fe80::1%eth0').toString('hex'), 'fe800000000000000000000000000001');
  assert.strictEqual(ipv6Bytes('1:2:3:4:5:6:7:8').toString('hex'), '00010002000300040005000600070008');
  assert.strictEqual(normalAddr('::FFFF:10.0.0.1'), '10.0.0.1');
  assert.strictEqual(limitKey('2001:db8:1:2:aaaa::1'), limitKey('2001:db8:1:2:bbbb::9'));
  assert.notStrictEqual(limitKey('2001:db8:1:3::1'), limitKey('2001:db8:1:2::1'));
  assert.strictEqual(limitKey('10.0.0.1'), '10.0.0.1');
});

test('PC host names', () => {
  const d = 'pipe.test';
  assert.deepStrictEqual(pcHostParts(V.label.pcHost, d), { label: V.label.label, pcid: V.key.pcid });
  assert.strictEqual(pcHostParts(`${V.key.pcid}.${d}`, d), null);
  assert.strictEqual(pcHostParts(`x.${V.label.label}.${V.key.pcid}.${d}`, d), null);
  assert.strictEqual(pcHostParts(`${V.label.label}.${V.key.pcid}.other.test`, d), null);
  assert.strictEqual(pcHostParts(`${V.label.label}1.${V.key.pcid}.${d}`, d), null);
  assert.strictEqual(pcHostParts(`${V.label.label}.${V.key.pcid}x${d}`, d), null);
  assert.strictEqual(pcHostParts(null, d), null);
});

test('config defaults follow the contract', () => {
  const c = makeConfig({ domain: 'Pipe.Test', tls: { certFile: 'a', keyFile: 'b' } });
  assert.strictEqual(c.relayHost, 'relay.pipe.test');
  assert.strictEqual(c.limits.helloBytes, 16384);
  assert.strictEqual(c.limits.helloMs, 5000);
  assert.strictEqual(c.limits.streamsPerPc, 64);
  assert.deepStrictEqual(c.limits.ratePerPc, { perSecond: 20, burst: 60 });
  assert.strictEqual(c.limits.streamsPerAddr, 20);
  assert.deepStrictEqual(c.limits.ratePerAddr, { perSecond: 5, burst: 20 });
  assert.strictEqual(c.limits.idleExtra, 4);
  assert.strictEqual(c.limits.bytesPerDay, 0);
  assert.strictEqual(c.limits.signInPerMinute, 10);
  assert.strictEqual(c.limits.maxConnections, 6000);
  assert.deepStrictEqual([c.limits.connsPerAddr, c.limits.connsPerBlock, c.limits.httpConnsPerAddr, c.limits.httpConnsPerBlock], [50, 200, 8, 16]);
  assert.deepStrictEqual(c.limits.newConnsPerAddr, { perSecond: 50, burst: 200 });
  assert.deepStrictEqual(c.limits.newConnsPerBlock, { perSecond: 200, burst: 800 });
  assert.deepStrictEqual([c.session.pool, c.session.pingEvery, c.session.signInMs], [4, 25, 10000]);
  assert.throws(() => makeConfig({ domain: 'pipe.test' }), /acmeDirectory/);
  assert.throws(() => makeConfig({ domain: 'pipe.test', relayHost: 'relay.other.test', acmeDirectory: 'x' }), /under domain/);
});

test('token buckets refill and sweep; counters; daily bytes', () => {
  let t = 0;
  const b = new Buckets({ perSecond: 5, burst: 20 }, () => t);
  for (let i = 0; i < 20; i++) assert.ok(b.take('a'));
  assert.ok(!b.take('a'));
  assert.ok(b.take('b'));
  t += 200;
  assert.ok(b.take('a'));
  assert.ok(!b.take('a'));
  t += 10000;
  b.sweep();
  assert.strictEqual(b.size, 0);
  const c = new Counters();
  c.inc('x'); c.inc('x'); c.dec('x');
  assert.strictEqual(c.get('x'), 1);
  c.dec('x');
  assert.strictEqual(c.size, 0);
  let now = 0;
  const d = new DailyBytes(100, () => now);
  assert.ok(d.add('p', 60));
  assert.ok(!d.add('p', 60));
  assert.ok(d.over('p'));
  now += 86400000;
  assert.ok(!d.over('p'));
  assert.ok(new DailyBytes(0).add('p', 1e12));
});

test('state file: written whole, only contract fields, enrolment codes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-state-'));
  try {
    let t = 1000;
    const file = path.join(dir, 'state.json');
    const s = new State(file, { now: () => t }).load();
    const code = s.newEnrol();
    assert.match(code, /^[a-z2-7]{20}$/);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(code), 'the code itself is not stored');
    assert.ok(s.enrolValid(code));
    assert.ok(!s.enrolValid(code.toUpperCase()));
    assert.ok(!s.useEnrol('a'.repeat(20)));
    assert.ok(s.useEnrol(code));
    assert.ok(!s.useEnrol(code), 'used once only');
    const old = s.newEnrol();
    t += 24 * 3600 * 1000 + 1;
    assert.ok(!s.useEnrol(old), 'expired');
    s.signedIn(V.key.pcid, V.key.pub, V.label.labelHash);
    assert.ok(s.setBlocked(V.key.pcid, true));
    const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepStrictEqual(Object.keys(disk), ['pcs', 'enrol']);
    assert.deepStrictEqual(Object.keys(disk.pcs[V.key.pcid]).sort(), ['blocked', 'created', 'labelHash', 'lastSeen', 'pub']);
    assert.strictEqual(disk.enrol.length, 0, 'expired codes dropped');
    const again = new State(file).load();
    assert.strictEqual(again.get(V.key.pcid).blocked, true);
    assert.ok(again.forget(V.key.pcid));
    assert.strictEqual(new State(file).load().get(V.key.pcid), null);
    assert.deepStrictEqual(fs.readdirSync(dir), ['state.json'], 'no temporary files left');
    fs.writeFileSync(file, '{"pcs":{"BAD":{}}}');
    assert.throws(() => new State(file).load());
    fs.writeFileSync(file, 'not json');
    assert.throws(() => new State(file).load());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
