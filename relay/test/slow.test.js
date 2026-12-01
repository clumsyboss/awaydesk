'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const H = require('./helpers/harness');
const { buildHandshake, records } = require('./helpers/hellos');

const PORT = 9428;
const HTTP_PORT = 9429;

function closedWithin(sock, waitMs) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    if (sock.destroyed) { resolve(0); return; }
    const timer = setTimeout(() => resolve(-1), waitMs);
    sock.on('close', () => { clearTimeout(timer); resolve(Date.now() - t0); });
  });
}

function tlsOpen(ca, opts = {}) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host: '127.0.0.1', port: PORT, servername: H.RELAY_HOST, ca, ...opts });
    s.on('error', () => {});
    s.once('secureConnect', () => resolve(s));
    s.once('close', () => reject(new Error('closed before TLS')));
  });
}

function rawOpen(port, localAddress) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ port, host: '127.0.0.1', localAddress });
    s.on('error', reject);
    s.once('connect', () => { s.removeListener('error', reject); s.on('error', () => {}); resolve(s); });
  });
}

test('silent and slow connections are closed in time and their slots freed', async (t) => {
  const certs = H.testCerts([]);
  const env = await H.startRelay({ port: PORT, httpPort: HTTP_PORT, certs, limits: { helloMs: 800, requestMs: 1500 } });
  t.after(async () => { await env.stop(); certs.cleanup(); });
  const { relay } = env;

  await t.test('silent before the greeting', async () => {
    const s = await rawOpen(PORT);
    const ms = await closedWithin(s, 4000);
    assert.ok(ms >= 0 && ms < 2500, `closed after ${ms} ms`);
  });

  await t.test('a greeting sent one byte at a time', async () => {
    const hello = records(buildHandshake());
    const s = await rawOpen(PORT);
    let i = 0;
    const trickle = setInterval(() => { if (!s.destroyed && i < hello.length) s.write(hello.subarray(i, ++i)); }, 100);
    const ms = await closedWithin(s, 4000);
    clearInterval(trickle);
    assert.ok(ms >= 0 && ms < 2500, `closed after ${ms} ms`);
  });

  await t.test('silent after TLS on the relay host', async () => {
    const s = await tlsOpen(certs.ca);
    const ms = await closedWithin(s, 5000);
    assert.ok(ms >= 0 && ms < 3000, `closed after ${ms} ms`);
  });

  await t.test('a request sent one byte at a time on the relay host', async () => {
    const s = await tlsOpen(certs.ca);
    s.write('GET /v1/health HTTP/1.1\r\nHost: relay.pipe.test\r\n');
    const trickle = setInterval(() => { if (!s.destroyed) s.write('X'); }, 200);
    const ms = await closedWithin(s, 5000);
    clearInterval(trickle);
    assert.ok(ms >= 0 && ms < 3000, `closed after ${ms} ms`);
  });

  await t.test('an unknown upgrade gets 404 and is closed even if the client stays', async () => {
    assert.ok(await H.until(() => relay.conns.size === 0));
    const s = await tlsOpen(certs.ca, { allowHalfOpen: true });
    let got = '';
    s.on('data', (d) => { got += d; });
    s.write('GET /v1/other HTTP/1.1\r\nHost: relay.pipe.test\r\nUpgrade: other\r\nConnection: Upgrade\r\n\r\n');
    assert.ok(await H.until(() => /^HTTP\/1\.1 404 /.test(got), 2000), 'a 404 came back');
    const t0 = Date.now();
    assert.ok(await H.until(() => relay.conns.size === 0, 4000), 'the relay let go of it');
    assert.ok(Date.now() - t0 < 2000, `closed after ${Date.now() - t0} ms`);
    s.destroy();
  });

  await t.test('port 80: silent and half a request line are closed in time', async () => {
    const a = await rawOpen(HTTP_PORT);
    const b = await rawOpen(HTTP_PORT);
    b.write('GET /.well-known/acme-');
    const [ma, mb] = await Promise.all([closedWithin(a, 5000), closedWithin(b, 5000)]);
    assert.ok(ma >= 0 && ma < 3000, `silent closed after ${ma} ms`);
    assert.ok(mb >= 0 && mb < 3000, `half request closed after ${mb} ms`);
  });

  await t.test('every slot is free again and a normal request succeeds', async () => {
    assert.ok(await H.until(() => relay.conns.size === 0 && relay.unproven.size === 0 && relay.front.waiting.size === 0));
    assert.strictEqual((await H.relayGet(PORT, certs.ca, '/v1/health')).status, 200);
  });
});

test('one address cannot take more than its cap', async (t) => {
  const id = H.identity();
  const certs = H.testCerts([id.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: HTTP_PORT, certs,
    limits: { helloMs: 4000, requestMs: 1500, connsPerAddr: 6, httpConnections: 3 },
  });
  const pc = new H.FakePC({ port: PORT, certs, id, enrol: env.relay.admin({ cmd: 'enrol' }).code });
  const held = [];
  t.after(async () => { held.forEach((s) => s.destroy()); pc.close(); await env.stop(); certs.cleanup(); });
  const { relay } = env;

  await t.test('a PC that has signed in does not count against its address', async () => {
    await pc.connect();
    assert.ok(await H.until(() => relay.sessions.get(id.pcid) && relay.sessions.get(id.pcid).idle.length === 4));
    await H.sleep(2000);
    assert.strictEqual(relay.sessions.get(id.pcid).idle.length, 4);
    assert.strictEqual(relay.unproven.size, 0);
  });

  await t.test('the cap is reached from one address, another address still gets in', async () => {
    for (let i = 0; i < 6; i++) held.push(await rawOpen(PORT));
    await H.sleep(100);
    const over = await rawOpen(PORT);
    assert.ok((await closedWithin(over, 1000)) >= 0, 'the seventh is closed at once');
    let other = null;
    try { other = await rawOpen(PORT, '127.0.0.2'); } catch {  }
    if (other) {
      assert.strictEqual(await closedWithin(other, 500), -1, 'another address is let in');
      other.destroy();
    }
    held.splice(0).forEach((s) => s.destroy());
    assert.ok(await H.until(() => relay.unproven.size === 0));
    const r = await H.phoneRequest(PORT, pc.host, certs.ca);
    assert.strictEqual(r.status, 200);
  });

  await t.test('port 80 has its own cap', async () => {
    for (let i = 0; i < 3; i++) held.push(await rawOpen(HTTP_PORT));
    await H.sleep(100);
    const over = await rawOpen(HTTP_PORT);
    assert.ok((await closedWithin(over, 1000)) >= 0, 'the fourth is closed at once');
    held.splice(0).forEach((s) => s.destroy());
    await H.sleep(100);
    const status = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port: HTTP_PORT, path: '/' }, (res) => { res.resume(); resolve(res.statusCode); })
        .on('error', (e) => resolve(e.code));
    });
    assert.strictEqual(status, 404);
  });
});
