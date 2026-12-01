'use strict';
const test = require('node:test');
const assert = require('node:assert');
const tls = require('node:tls');
const { WebSocket } = require('ws');
const H = require('./helpers/harness');
const { Buckets } = require('../src/limits');
const { buildHandshake, records } = require('./helpers/hellos');

const PORT = 9424;
const HTTP_PORT = 9425;
const PORT_SIGNIN = 9432;

const helloFor = (name, opts = {}) => records(buildHandshake({ serverName: name, ...opts }));

function holdPhone(host, ca) {
  return new Promise((resolve) => {
    const s = tls.connect({ host: '127.0.0.1', port: PORT, servername: host, ca });
    s.on('secureConnect', () => resolve(s));
    s.on('error', () => resolve(null));
    s.on('close', () => resolve(null));
  });
}

test('hostile', async (t) => {
  const a = H.identity(true);
  const b = H.identity();
  const c = H.identity();
  const certs = H.testCerts([a.pcid, b.pcid, c.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: HTTP_PORT, certs,
    limits: { signInPerMinute: 1000, streamsPerAddr: 1000, ratePerAddr: { perSecond: 1000, burst: 1000 } },
  });
  const { relay } = env;
  const L = env.config.limits;
  const pcs = [];
  const newPC = (opts) => { const p = new H.FakePC({ port: PORT, certs, ...opts }); pcs.push(p); return p; };
  t.after(async () => { for (const p of pcs) p.close(); await env.stop(); certs.cleanup(); });

  const pcA = newPC({ id: a, enrol: relay.admin({ cmd: 'enrol' }).code });
  assert.strictEqual((await pcA.connect()).t, 'ready');
  await H.until(() => relay.sessions.get(a.pcid).idle.length === 4);

  await t.test('wrong label, unknown pcid, unknown names and no name: closed, nothing sent', async () => {
    const wrongLabel = `${H.newLabel()}.${a.pcid}.${H.DOMAIN}`;
    const unknown = `${H.newLabel()}.${H.identity().pcid}.${H.DOMAIN}`;
    for (const name of [wrongLabel, unknown, `${a.pcid}.${H.DOMAIN}`, 'example.com', `x.relay.${H.DOMAIN}`, null]) {
      const r = await H.rawConnect(PORT, helloFor(name));
      assert.deepStrictEqual([r.closed, r.data.length], [true, 0], String(name));
    }
    assert.notStrictEqual(await H.tlsAttempt(PORT, wrongLabel, certs.ca), 'ok');
    assert.strictEqual(pcA.starts.length, 0, 'no data connection was used');
  });

  await t.test('plain HTTP and a forged START from the phone side close at once', async () => {
    const r1 = await H.rawConnect(PORT, Buffer.from('GET / HTTP/1.1\r\nHost: x\r\n\r\n'));
    const forged = Buffer.concat([Buffer.from('HPS1'), Buffer.alloc(24)]);
    const r2 = await H.rawConnect(PORT, forged);
    for (const r of [r1, r2]) {
      assert.deepStrictEqual([r.closed, r.data.length], [true, 0]);
      assert.ok(r.ms < 1000);
    }
  });

  await t.test('slow and oversized hellos', async () => {
    relay.config.limits.helloMs = 300;
    const slow = await H.rawConnect(PORT, helloFor(pcA.host).subarray(0, 20), { waitMs: 3000 });
    assert.ok(slow.closed && slow.ms >= 250 && slow.ms < 2000, `closed after ${slow.ms} ms`);
    relay.config.limits.helloMs = 5000;
    const big = await H.rawConnect(PORT, helloFor(pcA.host, { padding: 17000 }));
    assert.ok(big.closed && big.ms < 1000);
    assert.strictEqual(big.data.length, 0);
  });

  await t.test('another PC\'s pcid with a different key', async () => {
    const p = newPC({ id: b });
    const r = await p.connect({ tamper: { hello: (h) => ({ ...h, pcid: a.pcid }) } });
    assert.strictEqual(r.code, 'bad-proof');
    assert.ok(await H.until(() => p.closed === 4003));
    const q = newPC({ id: { ...b, pcid: a.pcid, pub: a.pub } });
    const r2 = await q.connect();
    assert.strictEqual(r2.code, 'bad-proof');
    assert.ok(relay.sessions.get(a.pcid).id === pcA.ready.session, 'the real session is untouched');
  });

  await t.test('a replayed sign-in', async () => {
    const old = pcA.lastProve;
    const p = newPC({ id: a, label: pcA.label });
    const r = await p.connect({ tamper: { prove: () => old } });
    assert.strictEqual(r.code, 'bad-proof');
    assert.ok(await H.until(() => p.closed === 4003));
    assert.ok(relay.sessions.get(a.pcid).id === pcA.ready.session);
  });

  await t.test('wrong, missing, reused and expired enrolment codes', async () => {
    assert.strictEqual((await newPC({ id: b, enrol: 'a'.repeat(20) }).connect()).code, 'unknown-pc');
    assert.strictEqual((await newPC({ id: b }).connect()).code, 'unknown-pc');
    const code = relay.admin({ cmd: 'enrol' }).code;
    const pb = newPC({ id: b, enrol: code });
    assert.strictEqual((await pb.connect()).t, 'ready');
    assert.strictEqual((await newPC({ id: c, enrol: code }).connect()).code, 'unknown-pc', 'reused');
    const code2 = relay.admin({ cmd: 'enrol' }).code;
    relay.state.enrol.forEach((e) => { e.expiresAt = Date.now() - 1; });
    assert.strictEqual((await newPC({ id: c, enrol: code2 }).connect()).code, 'unknown-pc', 'expired');
    pb.send({ t: 'forget' });
    assert.ok(await H.until(() => !relay.state.get(b.pcid) && !relay.sessions.has(b.pcid)));
  });

  await t.test('wrong version, a stalled sign-in, a frame over 4 KB, binary frames', async () => {
    assert.strictEqual((await newPC({ id: a }).connect({ tamper: { hello: (h) => ({ ...h, v: 2 }) } })).code, 'version');
    const stalled = await new Promise((resolve) => {
      const ws = new WebSocket(`wss://${H.RELAY_HOST}:${PORT}/v1/control`, { ca: certs.ca, servername: H.RELAY_HOST, lookup: H.lookup });
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => {});
    });
    assert.strictEqual(stalled, 4008);
    const big = await newPC({ id: a }).connect({ tamper: { hello: (h) => ({ ...h, client: 'x'.repeat(5000) }) } });
    assert.strictEqual(big.closeCode, 1009);
    const bin = await new Promise((resolve) => {
      const ws = new WebSocket(`wss://${H.RELAY_HOST}:${PORT}/v1/control`, { ca: certs.ca, servername: H.RELAY_HOST, lookup: H.lookup });
      ws.on('open', () => ws.send(Buffer.from('{"t":"hello"}')));
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => {});
    });
    assert.strictEqual(bin, 1008);
  });

  await t.test('data connections: wrong token, wrong upgrade, too many', async () => {
    assert.strictEqual(await pcA.openData({ token: 'f'.repeat(64) }), 401);
    assert.strictEqual(await pcA.openData({ token: 'nope' }), 401);
    assert.strictEqual(await pcA.openData({ upgrade: 'websocket' }), 426);
    const s = relay.sessions.get(a.pcid);
    while (s.idle.length < s.pool + L.idleExtra) assert.strictEqual(await pcA.openData(), 101);
    assert.strictEqual(await pcA.openData(), 429);
  });

  await t.test('a PC that never answers START', async () => {
    const pc = newPC({ id: c, enrol: relay.admin({ cmd: 'enrol' }).code, answerStart: false });
    assert.strictEqual((await pc.connect()).t, 'ready');
    await H.until(() => relay.sessions.get(c.pcid).idle.length === 4);
    const r = await H.rawConnect(PORT, helloFor(pc.host), { waitMs: 5000 });
    assert.deepStrictEqual([r.closed, r.data.length], [true, 0]);
    assert.strictEqual(pc.starts.length, 3, 'three tries');
    assert.ok(r.ms >= 1400, `took ${r.ms} ms`);
  });

  await t.test('a second session for the same pcid replaces the first', async () => {
    const first = newPC({ id: c, label: pcs[pcs.length - 1].label });
    assert.strictEqual((await first.connect()).t, 'ready');
    const second = newPC({ id: c, label: first.label });
    assert.strictEqual((await second.connect()).t, 'ready');
    assert.ok(await H.until(() => first.closed === 4001));
    assert.ok(first.msgs.some((m) => m.t === 'replaced'));
    assert.strictEqual(relay.sessions.get(c.pcid).ws.readyState, 1);
    assert.strictEqual((await H.phoneRequest(PORT, second.host, certs.ca)).status, 200);
    assert.ok(first.dataConns.size === 0 || await H.until(() => first.dataConns.size === 0), 'old idle connections closed');
  });

  await t.test('a blocked PC', async () => {
    const phone = await holdPhone(pcA.host, certs.ca);
    assert.ok(phone);
    assert.deepStrictEqual(relay.admin({ cmd: 'block', pcid: a.pcid }), { ok: true });
    assert.ok(await H.until(() => pcA.closed === 4003));
    assert.ok(pcA.msgs.some((m) => m.t === 'denied' && m.code === 'blocked'));
    assert.ok(await H.until(() => phone.destroyed || phone.readyState === 'closed'), 'its phones are cut');
    assert.strictEqual((await newPC({ id: a, label: pcA.label }).connect()).code, 'blocked');
    assert.notStrictEqual(await H.tlsAttempt(PORT, pcA.host, certs.ca), 'ok');
    relay.admin({ cmd: 'unblock', pcid: a.pcid });
    pcA.msgs.length = 0;
    pcA.closed = null;
    assert.strictEqual((await pcA.connect()).t, 'ready');
    await H.until(() => relay.sessions.get(a.pcid).idle.length >= 4);
  });

  await t.test('limit: phone connections at once per pcid', async () => {
    L.streamsPerPc = 3;
    const held = await Promise.all([1, 2, 3].map(() => holdPhone(pcA.host, certs.ca)));
    assert.ok(held.every(Boolean));
    const r = await H.rawConnect(PORT, helloFor(pcA.host));
    assert.deepStrictEqual([r.closed, r.data.length], [true, 0]);
    assert.ok(await H.until(() => pcA.msgs.some((m) => m.t === 'notice' && m.code === 'limit-streams')));
    held.forEach((s) => s.destroy());
    await H.until(() => relay.streamsPc.get(a.pcid) === 0);
    L.streamsPerPc = 64;
  });

  await t.test('limit: new phone connections per pcid', async () => {
    relay.ratePc = new Buckets({ perSecond: 0.001, burst: 5 });
    const got = [];
    for (let i = 0; i < 7; i++) got.push((await H.phoneRequest(PORT, pcA.host, certs.ca).catch(() => ({ status: 0 }))).status);
    assert.deepStrictEqual(got, [200, 200, 200, 200, 200, 0, 0]);
    assert.ok(await H.until(() => pcA.msgs.some((m) => m.t === 'notice' && m.code === 'limit-rate')));
    relay.ratePc = new Buckets(L.ratePerPc);
  });

  await t.test('limits per phone address: at once and new per second', async () => {
    L.streamsPerAddr = 2;
    const held = await Promise.all([1, 2].map(() => holdPhone(pcA.host, certs.ca)));
    const r = await H.rawConnect(PORT, helloFor(pcA.host));
    assert.deepStrictEqual([r.closed, r.data.length], [true, 0]);
    held.forEach((s) => s.destroy());
    await H.until(() => relay.streamsAddr.size === 0);
    L.streamsPerAddr = 1000;
    relay.rateAddr = new Buckets({ perSecond: 0.001, burst: 3 });
    const got = [];
    for (let i = 0; i < 5; i++) got.push((await H.phoneRequest(PORT, pcA.host, certs.ca).catch(() => ({ status: 0 }))).status);
    assert.deepStrictEqual(got, [200, 200, 200, 0, 0]);
    relay.rateAddr = new Buckets({ perSecond: 1000, burst: 1000 });
  });

  await t.test('limit: bytes a day per pcid', async () => {
    L.bytesPerDay = 300000;
    relay.daily.limit = 300000;
    const r = await H.phoneRequest(PORT, pcA.host, certs.ca, { urlPath: '/download?n=2000000' }).catch((e) => ({ status: 0, err: e }));
    assert.ok(r.status === 0 || r.n < 2000000, 'the transfer was cut');
    assert.ok(await H.until(() => pcA.msgs.some((m) => m.t === 'notice' && m.code === 'limit-bytes')));
    assert.notStrictEqual(await H.tlsAttempt(PORT, pcA.host, certs.ca), 'ok', 'new phones refused for the day');
    L.bytesPerDay = 0;
    relay.daily.limit = 0;
  });

  await t.test('limit: all connections on the relay', async () => {
    const before = relay.conns.size;
    L.maxConnections = before + 3;
    const net = require('node:net');
    const idle = await Promise.all([1, 2, 3].map(() => new Promise((resolve) => {
      const s = net.connect(PORT, '127.0.0.1', () => resolve(s));
    })));
    await H.until(() => relay.conns.size >= before + 3);
    const r = await H.rawConnect(PORT, helloFor(H.RELAY_HOST));
    assert.ok(r.closed && r.ms < 1000);
    idle.forEach((s) => s.destroy());
    await H.until(() => relay.conns.size <= before);
    L.maxConnections = 10000;
  });

  await t.test('busy: over the relay\'s own session limit', async () => {
    L.maxSessions = relay.sessions.size;
    const r = await newPC({ id: b, enrol: relay.admin({ cmd: 'enrol' }).code }).connect();
    assert.strictEqual(r.code, 'busy');
    assert.strictEqual(r.msg.retry, 60);
    L.maxSessions = 1000;
  });

  await t.test('limit: control sign-in attempts per source address', async () => {
    const env2 = await H.startRelay({ port: PORT_SIGNIN, httpPort: 0, certs });
    try {
      const codes = [];
      for (let i = 0; i < 12; i++) {
        codes.push(await new Promise((resolve) => {
          const ws = new WebSocket(`wss://${H.RELAY_HOST}:${PORT_SIGNIN}/v1/control`, { ca: certs.ca, servername: H.RELAY_HOST, lookup: H.lookup });
          ws.on('open', () => { ws.close(); resolve('open'); });
          ws.on('error', () => resolve('refused'));
        }));
      }
      assert.deepStrictEqual(codes, [...new Array(10).fill('open'), 'refused', 'refused']);
      assert.match(env2.logs.join('\n'), /"code":"signin-rate"/);
    } finally {
      await env2.stop();
    }
  });

  await t.test('the log of the hostile run holds no phone address, host name or label', () => {
    const log = env.logs.join('\n');
    assert.ok(env.seen.size > 0);
    for (const addr of env.seen) assert.ok(!log.includes(addr), `no address seen in the run (${addr})`);
    assert.ok(!log.includes(`.${H.DOMAIN}`));
    for (const p of pcs) assert.ok(!log.includes(p.label) && !log.includes(p.host));
    for (const id of [a, b, c]) assert.ok(!log.includes(id.pcid));
  });
});
