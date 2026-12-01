'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { WebSocket } = require('ws');
const H = require('./helpers/harness');

const PORT = 9426;
const HTTP_PORT = 9427;

function phoneWs(pc, ca) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://${pc.host}:${PORT}/ws`, { ca, servername: pc.host, lookup: H.lookup });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
function echo(ws, text) {
  return new Promise((resolve, reject) => {
    ws.once('message', (m) => resolve(String(m)));
    ws.once('close', () => reject(new Error('closed')));
    ws.send(text);
  });
}

test('rough weather', async (t) => {
  const id = H.identity();
  const certs = H.testCerts([id.pcid]);
  let env = await H.startRelay({ port: PORT, httpPort: HTTP_PORT, certs, session: { pingEvery: 1, deadAfterMs: 1500 } });
  const pcs = [];
  t.after(async () => { for (const p of pcs) p.close(); await env.stop(); certs.cleanup(); });
  const pc = new H.FakePC({ port: PORT, certs, id, enrol: env.relay.admin({ cmd: 'enrol' }).code });
  pcs.push(pc);
  assert.strictEqual((await pc.connect()).t, 'ready');
  await H.until(() => env.relay.sessions.get(id.pcid).idle.length === 4);

  await t.test('control connection drops while a phone is connected', async () => {
    const phone = await phoneWs(pc, certs.ca);
    assert.strictEqual(await echo(phone, 'one'), 'echo one');
    pc.noReplace = true;
    pc.ws.terminate();
    assert.ok(await H.until(() => !env.relay.sessions.has(id.pcid)));
    assert.ok(await H.until(() => pc.dataConns.size === 1), 'idle data connections closed, the busy one kept');
    assert.strictEqual(await echo(phone, 'two'), 'echo two', 'the phone keeps going');
    assert.notStrictEqual(await H.tlsAttempt(PORT, pc.host, certs.ca), 'ok', 'new phones wait for the PC');
    pc.noReplace = false;
    assert.strictEqual((await pc.connect()).t, 'ready');
    assert.strictEqual((await H.phoneRequest(PORT, pc.host, certs.ca)).status, 200);
    assert.strictEqual(await echo(phone, 'three'), 'echo three');
    phone.close();
  });

  await t.test('a PC that goes silent is ended after the dead time', async () => {
    const t0 = Date.now();
    pc.ws._socket.pause();
    assert.ok(await H.until(() => !env.relay.sessions.has(id.pcid), 5000));
    const took = Date.now() - t0;
    assert.ok(took >= 1400 && took < 4000, `ended after ${took} ms`);
    pc.ws.terminate();
    pc.msgs.length = 0;
    assert.strictEqual((await pc.connect()).t, 'ready');
    await H.until(() => env.relay.sessions.get(id.pcid).idle.length === 4);
  });

  await t.test('the relay stops cleanly with connections open', async () => {
    const phone = await phoneWs(pc, certs.ca);
    assert.strictEqual(await echo(phone, 'x'), 'echo x');
    const phoneClosed = new Promise((r) => phone.on('close', r));
    const idleRaw = net.connect(PORT, '127.0.0.1');
    await new Promise((r) => idleRaw.on('connect', r));
    const rawClosed = new Promise((r) => idleRaw.on('close', r));
    const t0 = Date.now();
    await env.relay.stop();
    assert.ok(Date.now() - t0 < 10000);
    assert.ok(await H.until(() => pc.closed === 1001), `control closed with ${pc.closed}`);
    await phoneClosed;
    await rawClosed;
    assert.ok(await H.until(() => pc.dataConns.size === 0));
    assert.match(env.logs.join('\n'), /"event":"stop"/);
    const { createRelay } = require('../src/main');
    const { createLog } = require('../src/log');
    const relay2 = createRelay(env.config, { log: createLog((l) => env.logs.push(l)) });
    await relay2.start();
    const oldStop = env.stop;
    env = { ...env, relay: relay2, stop: async () => { await relay2.stop(); await oldStop(); } };
    pc.msgs.length = 0;
    assert.strictEqual((await pc.connect()).t, 'ready', 'known PC signs in without a code');
    assert.strictEqual((await H.phoneRequest(PORT, pc.host, certs.ca)).status, 200);
  });
});
