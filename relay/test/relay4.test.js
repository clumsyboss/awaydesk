'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { AddrGate, Buckets } = require('../src/limits');
const { limitKey, blockKey } = require('../src/data');
const { makeConfig, DEFAULTS } = require('../src/config');

const defaultGate = (now) => {
  const L = DEFAULTS.limits;
  return new AddrGate({ perAddr: L.connsPerAddr, perBlock: L.connsPerBlock, rateAddr: L.newConnsPerAddr, rateBlock: L.newConnsPerBlock }, now);
};

test('one /64 that hammers does not empty its /48 neighbours\' rate', () => {
  let t = 1e6;
  const g = defaultGate(() => t);
  const atk = '2001:db8:0:1::1';
  const hon = '2001:db8:0:2::1';
  const tryOnce = (a) => {
    const h = g.admit(limitKey(a), blockKey(a));
    if (!h) g.release(limitKey(a), blockKey(a));
    return h;
  };
  const hits = {};
  for (let i = 0; i < 1000; i++) { const h = tryOnce(atk) || 'in'; hits[h] = (hits[h] || 0) + 1; }
  assert.deepStrictEqual(hits, { in: 200, 'addr-rate': 800 });
  assert.strictEqual(tryOnce(hon), null, 'the neighbour gets in at once');
  let honOk = 0;
  for (let s = 0; s < 10; s++) {
    for (let i = 0; i < 300; i++) { t += 1000 / 300; tryOnce(atk); }
    if (tryOnce(hon) === null) honOk++;
  }
  assert.strictEqual(honOk, 10);
});

test('a /48 refusal costs the /48 nothing more', () => {
  const t = 0;
  const g = new AddrGate({ perAddr: 1e6, perBlock: 1e6, rateAddr: { perSecond: 1, burst: 1 }, rateBlock: { perSecond: 1, burst: 2 } }, () => t);
  const a = (i) => `2001:db8:9:${i}::1`;
  assert.strictEqual(g.admit(limitKey(a(1)), blockKey(a(1))), null);
  assert.strictEqual(g.admit(limitKey(a(1)), blockKey(a(1))), 'addr-rate');
  assert.strictEqual(g.admit(limitKey(a(2)), blockKey(a(2))), null, 'the /48 still had its second token');
  assert.strictEqual(g.admit(limitKey(a(3)), blockKey(a(3))), 'block-rate');
});

test('a clock that steps back leaves no bucket below zero', () => {
  let t = 100000;
  const b = new Buckets({ perSecond: 1, burst: 2 }, () => t);
  assert.ok(b.take('k'));
  assert.ok(b.take('k'));
  assert.ok(!b.take('k'), 'empty');
  t -= 3600000;
  assert.ok(!b.take('k'), 'a step back gives nothing');
  t += 1000;
  assert.ok(b.take('k'), 'one second later there is a token again');
  t += 2000;
  b.sweep();
  assert.strictEqual(b.size, 0, 'full buckets are dropped after a step back too');
  const real = new Buckets({ perSecond: 1, burst: 1 });
  assert.ok(real.take('x'));
  assert.ok(!real.take('x'));
});

test('limit settings: a wrong type stops the config from loading, naming the setting', () => {
  const base = { domain: 'pipe.test', tls: { certFile: 'a', keyFile: 'b' } };
  const bad = [
    [{ newConnsPerAddr: 50 }, /limits\.newConnsPerAddr/],
    [{ newConnsPerBlock: { perSecond: '200', burst: 800 } }, /limits\.newConnsPerBlock/],
    [{ ratePerAddr: { perSecond: 5, burst: [20] } }, /limits\.ratePerAddr/],
    [{ ratePerPc: { perSecond: 0 } }, /limits\.ratePerPc/],
    [{ connsPerAddr: '50' }, /limits\.connsPerAddr/],
    [{ maxConnections: null }, /limits\.maxConnections/],
    [{ httpConnsPerBlock: -1 }, /limits\.httpConnsPerBlock/],
    [{ requestMs: Number.NaN }, /limits\.requestMs/],
  ];
  for (const [limits, re] of bad) assert.throws(() => makeConfig({ ...base, limits }), re, JSON.stringify(limits));
  assert.throws(() => makeConfig({ ...base, limits: 5 }), /limits must be an object/);
  const c = makeConfig(base);
  assert.deepStrictEqual(c.limits, DEFAULTS.limits);
  assert.strictEqual(makeConfig({ ...base, limits: { connsPerAddr: 0, bytesPerDay: 1e9 } }).limits.connsPerAddr, 0);
});

test('hubpipe run with a mistyped limit stops at once with a plain message', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-relay4-'));
  try {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({
      domain: 'pipe.test', tls: { certFile: 'a', keyFile: 'b' }, stateDir: dir, limits: { newConnsPerAddr: 50 },
    }));
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'cli.js'), 'run', '--config', file], { encoding: 'utf8', timeout: 15000 });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /config: limits\.newConnsPerAddr must be/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
