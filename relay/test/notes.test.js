'use strict';
const test = require('node:test');
const assert = require('node:assert');
const tls = require('node:tls');
const { EventEmitter } = require('node:events');
const H = require('./helpers/harness');
const { sha256Hex } = require('../src/ids');

const PORT = 9439;

function phoneOpen(host, ca) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host: '127.0.0.1', port: PORT, servername: host, ca });
    s.on('error', () => {});
    s.once('secureConnect', () => resolve(s));
    s.once('close', () => reject(new Error('closed')));
  });
}

test('notes from the review', async (t) => {
  const id = H.identity();
  const certs = H.testCerts([id.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: 0, certs,
    limits: { ratePerAddr: { perSecond: 0.001, burst: 2 }, ratePerPc: { perSecond: 0.001, burst: 3 } },
  });
  const pc = new H.FakePC({ port: PORT, certs, id, enrol: env.relay.admin({ cmd: 'enrol' }).code });
  t.after(async () => { pc.close(); await env.stop(); certs.cleanup(); });
  const { relay } = env;
  await pc.connect();
  assert.ok(await H.until(() => relay.sessions.get(id.pcid).idle.length === 4));

  await t.test('an address over its own limit does not use up the PC allowance', async () => {
    assert.strictEqual(await H.tlsAttempt(PORT, pc.host, certs.ca), 'ok');
    assert.strictEqual(await H.tlsAttempt(PORT, pc.host, certs.ca), 'ok');
    assert.notStrictEqual(await H.tlsAttempt(PORT, pc.host, certs.ca), 'ok', 'over the address limit');
    assert.strictEqual(Math.floor(relay.ratePc.map.get(id.pcid).tokens), 1, 'one PC token left');
    assert.ok(!pc.msgs.some((m) => m.t === 'notice' && m.code === 'limit-rate'));
  });

  await t.test('a phone that gives up while waiting leaves nothing behind', async () => {
    const session = { pcid: 'x', idle: [], waiters: [], ended: false, ws: { readyState: 1, OPEN: 1, send() {} }, noticeAt: new Map() };
    const phone = new EventEmitter();
    phone.destroy = () => {};
    let ended = 0;
    const p = relay.data.connectPhone(session, phone, Buffer.alloc(0), '127.0.0.1', 1, () => { ended++; });
    assert.strictEqual(session.waiters.length, 1);
    phone.emit('close');
    assert.strictEqual(await p, false);
    assert.strictEqual(session.waiters.length, 0);
    assert.strictEqual(ended, 1);
  });

  await t.test('a label change cuts phones connected under the old label', async () => {
    relay.config.limits.ratePerAddr.burst = 100;
    relay.rateAddr.burst = 100;
    relay.rateAddr.map.clear();
    relay.ratePc.burst = 100;
    relay.ratePc.map.clear();
    const phone = await phoneOpen(pc.host, certs.ca);
    assert.ok(await H.until(() => (relay.active.get(id.pcid) || new Set()).size === 1));
    const closed = new Promise((resolve) => phone.on('close', resolve));
    const fresh = H.newLabel();
    pc.send({ t: 'label', labelHash: sha256Hex(fresh) });
    await closed;
    assert.strictEqual(relay.state.get(id.pcid).labelHash, sha256Hex(fresh));
    assert.notStrictEqual(await H.tlsAttempt(PORT, pc.host, certs.ca), 'ok', 'the old label is refused');
    pc.label = fresh;
    assert.strictEqual(await H.tlsAttempt(PORT, pc.host, certs.ca), 'ok', 'the new label works');
  });

  await t.test('a PC can change its label a few times at once, then one a minute', async () => {
    const hashes = [];
    for (let i = 0; i < 6; i++) {
      hashes.push(sha256Hex(H.newLabel()));
      pc.send({ t: 'label', labelHash: hashes[i] });
    }
    assert.ok(await H.until(() => pc.msgs.some((m) => m.t === 'notice' && m.code === 'limit-label')));
    assert.strictEqual(relay.state.get(id.pcid).labelHash, hashes[3]);
    assert.match(env.logs.join('\n'), /"code":"limit-label"/);
  });
});
