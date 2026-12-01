'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const H = require('./helpers/harness');
const S2 = require('./stage2-vectors.json');
const { PASS_PREFIX } = require('../src/pass');
const { State } = require('../src/state');
const { createLog, errCode } = require('../src/log');

const PORT = 9434;
const DAY = 86400000;
const passKey = crypto.createPrivateKey(S2.passKey.privateKeyPkcs8Pem);
const today = () => new Date().toISOString().slice(0, 10);

function makePass(id) {
  const pass = Buffer.from(JSON.stringify({ v: 1, domain: H.DOMAIN, pcid: id.pcid, pub: id.pub, exp: Date.now() + 7 * DAY })).toString('base64url');
  return { pass, passSig: crypto.sign(null, Buffer.from(PASS_PREFIX + pass), passKey).toString('base64url') };
}

test('R1: a label in transit after forget and then block is ignored, and the state file still loads', async (t) => {
  const id = H.identity();
  const certs = H.testCerts([id.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: 0, certs, limits: { signInPerMinute: 1000 },
    extra: { admission: 'pass', issuerPassKeys: [S2.passKey.pub] },
  });
  const p = new H.FakePC({ port: PORT, certs, id });
  t.after(async () => { p.close(); await env.stop(); certs.cleanup(); });

  assert.strictEqual((await p.connect({ tamper: { hello: (h) => ({ ...h, ...makePass(id) }) } })).t, 'ready');
  p.send({ t: 'label', labelHash: 'c'.repeat(64) });
  assert.deepStrictEqual(env.relay.admin({ cmd: 'forget', pcid: id.pcid }), { ok: true });
  assert.deepStrictEqual(env.relay.admin({ cmd: 'block', pcid: id.pcid }), { ok: true });
  assert.ok(await H.until(() => p.closed !== null), 'closed');
  await new Promise((r) => setTimeout(r, 300));
  const onDisk = JSON.parse(fs.readFileSync(env.config.stateFile, 'utf8')).pcs[id.pcid];
  assert.deepStrictEqual(onDisk, { created: today(), blocked: true }, 'only the block and its day');
  assert.deepStrictEqual(new State(env.config.stateFile, { days: true }).load().get(id.pcid), { created: today(), blocked: true });
});

test('R1: a state file that already holds a block with a label and no key loads as the block alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-test-touch-'));
  try {
    const file = path.join(dir, 'state.json');
    const a = H.identity();
    fs.writeFileSync(file, JSON.stringify({ pcs: { [a.pcid]: { created: '2026-11-26', blocked: true, labelHash: 'c'.repeat(64) } } }));
    const s = new State(file, { days: true }).load();
    assert.deepStrictEqual(s.get(a.pcid), { created: '2026-11-26', blocked: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R2: an enrol relay given a pass relay\'s state file says what is wrong and what to do', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-test-touch-'));
  try {
    const file = path.join(dir, 'state.json');
    const a = H.identity();
    assert.strictEqual(new State(file, { days: true }).setBlocked(a.pcid, true), true);
    const why = 'bad record in state file: a block that only a pass relay keeps; set admission to pass, or remove that record';
    assert.throws(() => new State(file).load(), (err) => {
      assert.strictEqual(err.message, why);
      const lines = [];
      createLog((l) => lines.push(l))('error', { what: 'start', err: errCode(err) });
      assert.strictEqual(JSON.parse(lines[0]).err, why);
      return true;
    });
    assert.strictEqual(new State(file, { days: true }).load().get(a.pcid).blocked, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
