'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const { WebSocket } = require('ws');
const H = require('./helpers/harness');
const { buildHandshake, records } = require('./helpers/hellos');

const PORT = 9436;
const HTTP_PORT = 9438;

const helloFor = (name) => records(buildHandshake({ serverName: name }));
const reset = (raw) => { if (!raw.destroyed) raw.resetAndDestroy(); };
const closed = (s, ms = 4000) => new Promise((r) => {
  if (s.destroyed) { r(true); return; }
  const timer = setTimeout(() => r(false), ms);
  s.once('close', () => { clearTimeout(timer); r(true); });
});

function rawTcp(port = PORT) {
  return new Promise((resolve, reject) => {
    const raw = net.connect(port, '127.0.0.1');
    raw.on('error', () => {});
    raw.once('connect', () => resolve(raw));
    raw.once('close', () => reject(new Error('closed')));
  });
}

function rawTls(servername, ca) {
  return new Promise((resolve, reject) => {
    const raw = net.connect(PORT, '127.0.0.1');
    raw.on('error', () => {});
    const sock = tls.connect({ socket: raw, servername, ca });
    sock.on('error', () => {});
    sock.once('secureConnect', () => resolve({ raw, sock }));
    sock.once('close', () => reject(new Error('closed')));
  });
}

function readHead(sock, ms = 5000) {
  return new Promise((resolve) => {
    let head = Buffer.alloc(0);
    const timer = setTimeout(() => done(0), ms);
    const onData = (d) => {
      head = Buffer.concat([head, d]);
      const end = head.indexOf('\r\n\r\n');
      if (end >= 0) {
        done(Number((/^HTTP\/1\.1 (\d+)/.exec(head.toString('latin1')) || [0, 0])[1]));
        if (head.length > end + 4) sock.unshift(head.subarray(end + 4));
      }
    };
    const onClose = () => done(0);
    function done(v) {
      clearTimeout(timer);
      sock.removeListener('data', onData);
      sock.removeListener('close', onClose);
      sock.pause();
      resolve(v);
    }
    sock.on('data', onData);
    sock.on('close', onClose);
  });
}

async function dataUpgrade(ca, { token, upgrade = 'hubpipe-data', urlPath = '/v1/data' }) {
  const c = await rawTls(H.RELAY_HOST, ca);
  c.sock.write(`GET ${urlPath} HTTP/1.1\r\nHost: ${H.RELAY_HOST}\r\nConnection: Upgrade\r\nUpgrade: ${upgrade}\r\nAuthorization: Bearer ${token}\r\n\r\n`);
  c.status = await readHead(c.sock);
  return c;
}

class RawPC extends H.FakePC {
  constructor(opts) {
    super(opts);
    this.held = [];
    this.copying = [];
  }

  openData({ token = this.ready && this.ready.dataToken } = {}) {
    return dataUpgrade(this.ca, { token }).then((c) => {
      this.dataConns.add(c.sock);
      c.sock.on('close', () => this.dataConns.delete(c.sock));
      if (c.status === 101) this.hold(c);
      else c.sock.destroy();
      return c.status;
    }, () => 0);
  }

  async hold(c) {
    try { await H.readN(c.sock, 28, 3600000); } catch { return; }
    if (!this.answerStart) { this.held.push(c); return; }
    c.sock.write(Buffer.from([0x06]));
    this.openData();
    this.copying.push(c);
    this.https.emit('connection', c.sock);
    c.sock.resume();
  }
}

test('resets and garbage at every stage', { timeout: 120000 }, async (t) => {
  const caught = [];
  const record = (err) => caught.push((err && err.code) || String(err));
  process.on('uncaughtException', record);

  const a = H.identity(true);
  const b = H.identity();
  const c = H.identity();
  const d = H.identity();
  const certs = H.testCerts([a.pcid, b.pcid, c.pcid, d.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: HTTP_PORT, certs,
    limits: { signInPerMinute: 1000, streamsPerAddr: 1000, ratePerAddr: { perSecond: 1000, burst: 1000 } },
  });
  const { relay } = env;
  const pcs = [];
  t.after(async () => {
    for (const p of pcs) p.close();
    await env.stop();
    certs.cleanup();
    process.removeListener('uncaughtException', record);
  });

  const pcA = new H.FakePC({ port: PORT, certs, id: a, enrol: relay.admin({ cmd: 'enrol' }).code });
  pcs.push(pcA);
  assert.strictEqual((await pcA.connect()).t, 'ready');
  const pcB = new RawPC({ port: PORT, certs, id: b, enrol: relay.admin({ cmd: 'enrol' }).code });
  pcs.push(pcB);
  assert.strictEqual((await pcB.connect()).t, 'ready');
  await H.until(() => relay.sessions.get(a.pcid).idle.length === 4 && relay.sessions.get(b.pcid).idle.length === 4);

  const only = process.env.RESETS_STAGE;
  const stage = (name, fn) => (!only || name.includes(only) ? t.test(name, { timeout: 20000 }, fn) : null);

  async function stillServes(what) {
    await H.sleep(150);
    assert.deepStrictEqual(caught, [], `${what}: an error nobody handled`);
    assert.strictEqual(relay.ready, true, what);
    assert.strictEqual((await H.relayGet(PORT, certs.ca, '/v1/health')).status, 200, `${what}: health`);
    assert.strictEqual((await H.phoneRequest(PORT, pcA.host, certs.ca)).status, 200, `${what}: phone`);
  }

  await stage('a phone connection before, during and after the ClientHello', async () => {
    reset(await rawTcp());
    await stillServes('reset before the hello');
    const hello = helloFor(pcA.host);
    let raw = await rawTcp();
    raw.write(hello.subarray(0, 20));
    await H.sleep(50);
    reset(raw);
    await stillServes('reset during the hello');
    raw = await rawTcp();
    raw.write(Buffer.concat([Buffer.from([0x16, 0x03, 0x01, 0x00, 0x30]), crypto.randomBytes(200)]));
    assert.ok(await closed(raw), 'closed: raw');
    raw = await rawTcp();
    raw.write(crypto.randomBytes(3000));
    assert.ok(await closed(raw), 'closed: raw');
    await stillServes('garbage hello');
    const noName = await H.rawConnect(PORT, helloFor(null));
    assert.deepStrictEqual([noName.closed, noName.data.length], [true, 0]);
    const p = await rawTls(pcA.host, certs.ca);
    reset(p.raw);
    await stillServes('reset after the hello, routed to a PC');
    raw = await rawTcp();
    raw.write(Buffer.concat([hello, crypto.randomBytes(500)]));
    await H.sleep(200);
    reset(raw);
    await stillServes('garbage after a good hello');
  });

  await stage('a connection handed to the in-process HTTPS server', async () => {
    let raw = await rawTcp();
    raw.write(helloFor(H.RELAY_HOST));
    await H.sleep(100);
    reset(raw);
    await stillServes('reset during the TLS handshake');
    raw = await rawTcp();
    raw.write(Buffer.concat([helloFor(H.RELAY_HOST), crypto.randomBytes(400)]));
    await H.sleep(200);
    reset(raw);
    await stillServes('garbage after the hello');
    let r = await rawTls(H.RELAY_HOST, certs.ca);
    reset(r.raw);
    await stillServes('reset after the handshake');
    r = await rawTls(H.RELAY_HOST, certs.ca);
    r.sock.write('GET /v1/health HTTP/1.1\r\nHost: relay');
    await H.sleep(50);
    reset(r.raw);
    await stillServes('reset in the middle of a request');
    r = await rawTls(H.RELAY_HOST, certs.ca);
    r.sock.write(`GET /v1/health HTTP/1.1\r\nHost: ${H.RELAY_HOST}\r\n\r\n`);
    assert.strictEqual(await readHead(r.sock), 200);
    reset(r.raw);
    await stillServes('reset after the health answer');
    r = await rawTls(H.RELAY_HOST, certs.ca);
    r.sock.write(crypto.randomBytes(300));
    await H.sleep(100);
    reset(r.raw);
    await stillServes('garbage instead of HTTP');
    r = await rawTls(H.RELAY_HOST, certs.ca);
    r.sock.write(`GET /nowhere HTTP/1.1\r\nHost: ${H.RELAY_HOST}\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n`);
    assert.strictEqual(await readHead(r.sock), 404);
    reset(r.raw);
    await stillServes('reset after an upgrade to an unknown path');
  });

  await stage('the control channel before the upgrade, before and after sign-in', async () => {
    let r = await rawTls(H.RELAY_HOST, certs.ca);
    r.sock.write('GET /v1/control HTTP/1.1\r\nHost: relay');
    await H.sleep(50);
    reset(r.raw);
    await stillServes('reset during the upgrade request');
    r = await rawTls(H.RELAY_HOST, certs.ca);
    r.sock.write(`GET /v1/control HTTP/1.1\r\nHost: ${H.RELAY_HOST}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n\r\n`);
    assert.strictEqual(await readHead(r.sock), 101);
    r.sock.resume();
    r.sock.write(crypto.randomBytes(64));
    await H.sleep(100);
    reset(r.raw);
    await stillServes('garbage frames after the upgrade');
    r = await rawTls(H.RELAY_HOST, certs.ca);
    r.sock.write(`GET /v1/control HTTP/1.1\r\nHost: ${H.RELAY_HOST}\r\nConnection: Upgrade\r\nUpgrade: nonsense\r\n\r\n`);
    await H.sleep(100);
    reset(r.raw);
    await stillServes('reset after a refused control upgrade');

    const rawPC = (id, enrol) => {
      const pc = new H.FakePC({ port: PORT, certs, id, enrol });
      pcs.push(pc);
      pc.wsOptions = {
        createConnection: () => {
          pc.raw = net.connect(PORT, '127.0.0.1');
          pc.raw.on('error', () => {});
          return tls.connect({ socket: pc.raw, servername: H.RELAY_HOST, ca: certs.ca });
        },
      };
      return pc;
    };
    const pc1 = rawPC(d, relay.admin({ cmd: 'enrol' }).code);
    pc1.connect();
    await H.until(() => pc1.msgs.some((m) => m.t === 'challenge') || pc1.ready);
    reset(pc1.raw);
    await stillServes('reset before sign-in');
    const pc2 = rawPC(c, relay.admin({ cmd: 'enrol' }).code);
    assert.strictEqual((await pc2.connect()).t, 'ready');
    await H.until(() => relay.sessions.get(c.pcid) && relay.sessions.get(c.pcid).idle.length === 4);
    reset(pc2.raw);
    assert.ok(await H.until(() => !relay.sessions.has(c.pcid)), 'the session ends');
    await stillServes('reset after sign-in');
  });

  await stage('a data connection before the upgrade and when refused (401, 426, 429)', async () => {
    const token = pcA.ready.dataToken;
    let r = await rawTls(H.RELAY_HOST, certs.ca);
    r.sock.write('GET /v1/data HTTP/1.1\r\nHost: relay');
    await H.sleep(50);
    reset(r.raw);
    await stillServes('reset during the data upgrade request');

    r = await dataUpgrade(certs.ca, { token: 'f'.repeat(64) });
    assert.strictEqual(r.status, 401);
    reset(r.raw);
    await stillServes('reset after 401');

    r = await dataUpgrade(certs.ca, { token, upgrade: 'websocket' });
    assert.strictEqual(r.status, 426);
    reset(r.raw);
    await stillServes('reset after 426');

    const extra = [];
    let got = 0;
    for (let i = 0; i < 20 && got !== 429; i++) {
      r = await dataUpgrade(certs.ca, { token });
      got = r.status;
      if (got === 101) extra.push(r);
    }
    assert.strictEqual(got, 429);
    reset(r.raw);
    await stillServes('reset after 429');

    r = await dataUpgrade(certs.ca, { token: 'not a token' });
    assert.strictEqual(r.status, 401);
    r.sock.write(crypto.randomBytes(200));
    await H.sleep(50);
    reset(r.raw);
    await stillServes('garbage after 401');

    reset(extra[0].raw);
    extra[1].sock.write(crypto.randomBytes(10));
    assert.ok(await closed(extra[1].sock), 'closed: extra[1].sock');
    await stillServes('reset and garbage while idle in the pool');
    for (const e of extra) e.sock.destroy();
  });

  await stage('a data connection waiting for the answer to START', async () => {
    pcB.answerStart = false;
    const phone = H.phoneRequest(PORT, pcB.host, certs.ca, { timeoutMs: 8000 }).catch((e) => e);
    for (let i = 0; i < 3; i++) {
      if (!(await H.until(() => pcB.held.length > 0, 3000))) break;
      const c1 = pcB.held.shift();
      if (i === 1) { c1.sock.write(crypto.randomBytes(40)); assert.ok(await closed(c1.sock), 'closed: c1.sock'); } else reset(c1.raw);
    }
    assert.ok(await phone instanceof Error, 'the phone is closed');
    pcB.answerStart = true;
    for (const h of pcB.held.splice(0)) h.sock.destroy();
    await stillServes('reset and garbage instead of the answer');
  });

  await stage('a phone that leaves while its data connection is being chosen', async () => {
    pcB.answerStart = false;
    const p = await rawTcp();
    p.write(helloFor(pcB.host));
    await H.until(() => pcB.held.length > 0, 3000);
    reset(p);
    await H.sleep(600);
    pcB.answerStart = true;
    for (const h of pcB.held.splice(0)) h.sock.destroy();
    await stillServes('phone reset while waiting');
  });

  await stage('both ends of a two-way copy when the other end fails', async () => {
    await H.until(() => relay.sessions.get(b.pcid).idle.length >= 1);
    let phone = await rawTls(pcB.host, certs.ca);
    phone.sock.write(`GET /hello HTTP/1.1\r\nHost: ${pcB.host}\r\n\r\n`);
    assert.strictEqual(await readHead(phone.sock), 200);
    phone.sock.resume();
    let data = pcB.copying[pcB.copying.length - 1];
    reset(phone.raw);
    assert.ok(await closed(data.sock), 'closed: data.sock');
    await stillServes('phone reset while copying');
    await H.until(() => relay.sessions.get(b.pcid).idle.length >= 1);
    phone = await rawTls(pcB.host, certs.ca);
    phone.sock.write(`GET /hello HTTP/1.1\r\nHost: ${pcB.host}\r\n\r\n`);
    assert.strictEqual(await readHead(phone.sock), 200);
    phone.sock.resume();
    data = pcB.copying[pcB.copying.length - 1];
    reset(data.raw);
    assert.ok(await closed(phone.sock), 'closed: phone.sock');
    await stillServes('PC side reset while copying');
    await H.until(() => relay.sessions.get(b.pcid).idle.length >= 1);
    phone = await rawTls(pcB.host, certs.ca);
    phone.sock.write(`GET /hello HTTP/1.1\r\nHost: ${pcB.host}\r\n\r\n`);
    assert.strictEqual(await readHead(phone.sock), 200);
    phone.sock.resume();
    phone.raw.write(crypto.randomBytes(300));
    assert.ok(await closed(phone.sock), 'closed: phone.sock');
    await stillServes('garbage while copying');
  });

  await stage('the HTTP-01 listener', async () => {
    let raw = await rawTcp(HTTP_PORT);
    raw.write('GET /.well-known/acme-chall');
    await H.sleep(50);
    reset(raw);
    raw = await rawTcp(HTTP_PORT);
    raw.write(crypto.randomBytes(500));
    await H.sleep(100);
    reset(raw);
    raw = await rawTcp(HTTP_PORT);
    raw.write('GET /x HTTP/1.1\r\nHost: a\r\n\r\n');
    assert.strictEqual(await readHead(raw), 404);
    reset(raw);
    await stillServes('HTTP-01 listener');
  });

  await stage('the normal PCs are still signed in at the end', async () => {
    assert.ok(relay.sessions.has(a.pcid));
    assert.ok(relay.sessions.has(b.pcid));
    assert.strictEqual(pcA.ws.readyState, WebSocket.OPEN);
  });

  await stage('stopping closes every connection itself and does not hang', async () => {
    await H.until(() => relay.sessions.get(b.pcid).idle.length >= 2);
    const socks = [];
    const copy = await rawTls(pcB.host, certs.ca);
    copy.sock.write(`GET /hello HTTP/1.1\r\nHost: ${pcB.host}\r\n\r\n`);
    assert.strictEqual(await readHead(copy.sock), 200);
    socks.push(copy.sock);
    pcB.answerStart = false;
    const waiting = await rawTcp();
    waiting.write(helloFor(pcB.host));
    assert.ok(await H.until(() => pcB.held.length > 0, 3000));
    socks.push(waiting, pcB.held[0].raw);
    const half = await rawTcp();
    half.write(helloFor(H.RELAY_HOST));
    const refused = await dataUpgrade(certs.ca, { token: 'f'.repeat(64) });
    assert.strictEqual(refused.status, 401);
    const idle = await dataUpgrade(certs.ca, { token: pcA.ready.dataToken });
    const silent = await rawTcp();
    const http01 = await rawTcp(HTTP_PORT);
    http01.write('GET /.well-known/acme');
    socks.push(half, refused.sock, idle.sock, silent, http01);
    for (const s of socks) s.resume();
    const t0 = Date.now();
    await relay.stop();
    const took = Date.now() - t0;
    assert.ok(took < 10000, `stopped in ${took} ms`);
    const all = await Promise.all(socks.map((s) => closed(s, 3000)));
    assert.deepStrictEqual(all, socks.map(() => true), 'every connection closed');
    assert.deepStrictEqual(caught, []);
  });
});
