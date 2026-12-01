'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const tls = require('node:tls');
const fs = require('node:fs');
const H = require('./helpers/harness');
const { AddrGate } = require('../src/limits');
const { limitKey, blockKey } = require('../src/data');
const { State } = require('../src/state');
const { runCli } = require('../src/cli');
const { sha256Hex } = require('../src/ids');

const PORT = 9439;
const HTTP = 9438;

function silent(host, port, waitMs = 300) {
  return new Promise((resolve) => {
    const s = net.connect(port, host);
    let closed = false;
    s.on('error', () => {});
    s.on('close', () => { closed = true; });
    setTimeout(() => resolve({ s, state: closed ? 'closed' : 'open' }), waitMs);
  });
}

test('IPv6 is also counted per /48', () => {
  assert.strictEqual(blockKey('2001:db8:1:2::1'), blockKey('2001:db8:1:ff00:aaaa::9'));
  assert.notStrictEqual(blockKey('2001:db8:1::1'), blockKey('2001:db8:2::1'));
  assert.strictEqual(blockKey('10.0.0.1'), null);
  assert.strictEqual(blockKey('::ffff:10.0.0.1'), null);
  assert.strictEqual(blockKey(undefined), null);
});

test('connections spread over many /64s inside one /48 stop at the /48 cap; another /48 still gets in', () => {
  let t = 0;
  const gate = new AddrGate({
    perAddr: 50, perBlock: 200, rateAddr: { perSecond: 50, burst: 200 }, rateBlock: { perSecond: 1e6, burst: 1e6 },
  }, () => t);
  const from = (prefix, i) => `${prefix}:${i.toString(16)}::1`;
  let let_in = 0;
  for (let i = 0; i < 1000; i++) {
    const a = from('2001:db8:1', i);
    if (gate.admit(limitKey(a), blockKey(a)) === null) let_in++;
  }
  assert.strictEqual(let_in, 200, 'the /48 cap');
  const other = from('2001:db8:2', 1);
  assert.strictEqual(gate.admit(limitKey(other), blockKey(other)), null, 'another /48');
  const again = from('2001:db8:1', 5000);
  assert.strictEqual(gate.admit(limitKey(again), blockKey(again)), 'block-connections');
  const first = from('2001:db8:1', 0);
  gate.release(limitKey(first), blockKey(first));
  assert.strictEqual(gate.admit(limitKey(again), blockKey(again)), null);
});

test('new connections per second are limited per address and per /48', () => {
  let t = 0;
  const gate = new AddrGate({
    perAddr: 1e6, perBlock: 1e6, rateAddr: { perSecond: 2, burst: 4 }, rateBlock: { perSecond: 5, burst: 10 },
  }, () => t);
  const a = '203.0.113.7';
  for (let i = 0; i < 4; i++) { assert.strictEqual(gate.admit(limitKey(a), blockKey(a)), null); gate.release(limitKey(a), blockKey(a)); }
  assert.strictEqual(gate.admit(limitKey(a), blockKey(a)), 'addr-rate');
  t += 1000;
  assert.strictEqual(gate.admit(limitKey(a), blockKey(a)), null, 'refilled');
  let ok = 0;
  for (let i = 0; i < 50; i++) {
    const v6 = `2001:db8:7:${i.toString(16)}::1`;
    if (gate.admit(limitKey(v6), blockKey(v6)) === null) ok++;
  }
  assert.strictEqual(ok, 10);
  t += 60000;
  gate.sweep();
  assert.strictEqual(gate.rateAddr.size + gate.rateBlock.size, 0, 'swept');
});

test('the defaults let the Hub\'s whole-path test in: 50 phones from their own addresses and a PC refilling 64 data connections', () => {
  const { makeConfig } = require('../src/config');
  const L = makeConfig({ domain: 'pipe.test', tls: { certFile: 'a', keyFile: 'b' } }).limits;
  const gate = new AddrGate({ perAddr: L.connsPerAddr, perBlock: L.connsPerBlock, rateAddr: L.newConnsPerAddr, rateBlock: L.newConnsPerBlock }, () => 0);
  for (let i = 0; i < 50; i++) assert.strictEqual(gate.admit(`127.0.0.${10 + i}`, null), null);
  for (let i = 0; i < 64 + 4 + 4 + 1; i++) { assert.strictEqual(gate.admit('127.0.0.1', null), null); gate.release('127.0.0.1', null); }
});

test('the relay', async (t) => {
  const id = H.identity();
  const certs = H.testCerts([id.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: HTTP, certs,
    limits: {
      connsPerAddr: 50, connsPerBlock: 2, httpConnsPerAddr: 2, httpConnsPerBlock: 2,
    },
    extra: { listen: { host: '::', port: PORT, httpPort: HTTP, httpHost: '::' } },
  });
  const { relay } = env;
  const pcs = [];
  t.after(async () => { pcs.forEach((p) => p.close()); await env.stop(); certs.cleanup(); });

  await t.test('front: the /48 cap is used (::1), IPv4 still gets in', async () => {
    const a = await silent('::1', PORT);
    const b = await silent('::1', PORT);
    const c = await silent('::1', PORT);
    assert.deepStrictEqual([a.state, b.state, c.state], ['open', 'open', 'closed']);
    const d = await silent('127.0.0.1', PORT);
    assert.strictEqual(d.state, 'open');
    [a, b, c, d].forEach((x) => x.s.destroy());
    assert.ok(await H.until(() => relay.unproven.size === 0 && relay.conns.size === 0));
    assert.ok(env.logs.some((l) => l.includes('"code":"block-connections"')));
  });

  await t.test('port 80: a small cap per address (and per /48)', async () => {
    const a = await silent('127.0.0.1', HTTP);
    const b = await silent('127.0.0.1', HTTP);
    const c = await silent('127.0.0.1', HTTP);
    assert.deepStrictEqual([a.state, b.state, c.state], ['open', 'open', 'closed']);
    const d = await silent('::1', HTTP);
    assert.strictEqual(d.state, 'open', 'another address still gets in');
    [a, b, c, d].forEach((x) => x.s.destroy());
    assert.ok(env.logs.some((l) => l.includes('"code":"http-addr-connections"')));
  });

  await t.test('a control upgrade still finds its own raw connection', async () => {
    const pc = new H.FakePC({ port: PORT, certs, id, enrol: relay.admin({ cmd: 'enrol' }).code });
    pcs.push(pc);
    await pc.connect();
    assert.ok(await H.until(() => relay.sessions.get(id.pcid) && relay.sessions.get(id.pcid).idle.length === 4));
    assert.strictEqual(relay.front.waiting.size, 0);
    assert.strictEqual(relay.unproven.size, 0);
  });

  await t.test('the upgrade map: another connection with the same remote address and port is not credited', async () => {
    const victim = tls.connect({ host: '127.0.0.1', port: PORT, servername: H.RELAY_HOST, ca: certs.ca });
    victim.on('error', () => {});
    await new Promise((r) => victim.once('secureConnect', r));
    assert.ok(await H.until(() => relay.front.waiting.size === 1));
    const raw = [...relay.front.waiting.values()][0].socket;
    relay.front.proved({ localAddress: '::ffff:127.0.0.2', localPort: raw.localPort, remoteAddress: raw.remoteAddress, remotePort: raw.remotePort });
    assert.strictEqual(relay.front.waiting.size, 1, 'still waiting');
    assert.strictEqual(relay.unproven.size, 1, 'still counted');
    victim.destroy();
    assert.ok(await H.until(() => relay.front.waiting.size === 0 && relay.unproven.size === 0));
  });

  await t.test('a sign-in with a new label cuts the phones on the old label', async () => {
    const oldHost = pcs[0].host;
    const phone = tls.connect({ host: '127.0.0.1', port: PORT, servername: oldHost, ca: certs.ca });
    phone.on('error', () => {});
    await new Promise((r) => phone.once('secureConnect', r));
    assert.ok(await H.until(() => (relay.active.get(id.pcid) || new Set()).size === 1));
    const closed = new Promise((r) => phone.once('close', r));
    const pc2 = new H.FakePC({ port: PORT, certs, id, label: H.newLabel() });
    pcs.push(pc2);
    await pc2.connect();
    await closed;
    assert.strictEqual(relay.state.get(id.pcid).labelHash, sha256Hex(pc2.label));
    assert.notStrictEqual(await H.tlsAttempt(PORT, oldHost, certs.ca, 2000), 'ok', 'the old label is refused');
    assert.strictEqual(await H.tlsAttempt(PORT, pc2.host, certs.ca, 2000), 'ok', 'the new label works');
  });

  await t.test('while the relay stops, nothing undoes a block given meanwhile', async () => {
    const pc2 = pcs[1];
    const labelBefore = relay.state.get(id.pcid).labelHash;
    const stopped = relay.stop();
    pc2.send({ t: 'label', labelHash: sha256Hex(H.newLabel()) });
    await stopped;
    assert.strictEqual(relay.state.get(id.pcid).labelHash, labelBefore);
    const out = [];
    const code = await runCli(['block', id.pcid], { config: env.config, out: (l) => out.push(l), err: () => {} });
    assert.strictEqual(code, 0);
    relay.state.touch(id.pcid);
    relay.state.save();
    assert.strictEqual(new State(env.config.stateFile).load().get(id.pcid).blocked, true);
  });
});

test('the CLI asks again while the relay answers "stopping", then changes the file', async () => {
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'hubpipe-stopping-'));
  const id = H.identity();
  const { makeConfig } = require('../src/config');
  const config = makeConfig({ domain: H.DOMAIN, stateDir: dir, adminSocket: 'none', tls: { certFile: 'a', keyFile: 'b' } });
  fs.writeFileSync(config.stateFile, JSON.stringify({
    pcs: { [id.pcid]: { pub: id.pub, labelHash: sha256Hex('x'), created: 1, lastSeen: 1, blocked: false } }, enrol: [],
  }));
  let asked = 0;
  const askRelay = async () => {
    asked++;
    if (asked <= 2) return { ok: false, err: 'stopping' };
    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  };
  try {
    const code = await runCli(['block', id.pcid], { config, askRelay, out: () => {}, err: () => {} });
    assert.strictEqual(code, 0);
    assert.ok(asked >= 3);
    assert.strictEqual(new State(config.stateFile).load().get(id.pcid).blocked, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
