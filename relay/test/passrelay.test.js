'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const crypto = require('node:crypto');
const H = require('./helpers/harness');
const S2 = require('./stage2-vectors.json');
const { PASS_PREFIX } = require('../src/pass');
const { pcidOf } = require('../src/ids');
const { runCli } = require('../src/cli');

const PORT = 9421;
const DAY = 86400000;
const passKey = crypto.createPrivateKey(S2.passKey.privateKeyPkcs8Pem);
const stranger = crypto.createPrivateKey(S2.strangerKey.privateKeyPkcs8Pem);

function idOf(pem) {
  const privateKey = crypto.createPrivateKey(pem);
  const pubRaw = Buffer.from(crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url');
  return { privateKey, pubRaw, pub: pubRaw.toString('base64url'), pcid: pcidOf(pubRaw) };
}
function makePass(id, { exp = Date.now() + 7 * DAY, key = passKey, domain = H.DOMAIN } = {}) {
  const pass = Buffer.from(JSON.stringify({ v: 1, domain, pcid: id.pcid, pub: id.pub, exp })).toString('base64url');
  return { pass, passSig: crypto.sign(null, Buffer.from(PASS_PREFIX + pass), key).toString('base64url') };
}
const withHello = (pc, add) => pc.connect({ tamper: { hello: (h) => ({ ...h, ...add }) } });
const today = () => new Date().toISOString().slice(0, 10);

test('a pass relay', async (t) => {
  const pc = idOf(S2.pc.privateKeyPkcs8Pem);
  const other = idOf(S2.otherPc.privateKeyPkcs8Pem);
  const fresh = H.identity();
  assert.strictEqual(pc.pcid, S2.pc.pcid);
  const certs = H.testCerts([pc.pcid, other.pcid, fresh.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: 0, certs, limits: { signInPerMinute: 1000 },
    extra: { admission: 'pass', issuerPassKeys: [S2.passKey.pub] },
  });
  const pcs = [];
  const newPC = (id, opts = {}) => { const p = new H.FakePC({ port: PORT, certs, id, ...opts }); pcs.push(p); return p; };
  t.after(async () => { for (const p of pcs) p.close(); await env.stop(); certs.cleanup(); });
  const denied = (r, code) => {
    assert.strictEqual(r.denied, true, `denied, got ${JSON.stringify(r)}`);
    assert.strictEqual(r.code, code);
  };
  const closedWith = async (p, code) => assert.ok(await H.until(() => p.closed === code), `closed ${p.closed}`);

  await t.test('the vectors: each refusal the file names', async () => {
    for (const v of S2.passes.filter((p) => p.expect.relay !== 'accept')) {
      const p = newPC(pc);
      denied(await withHello(p, { pass: v.pass, passSig: v.passSig }), v.expect.relay);
      await closedWith(p, 4003);
    }
    for (const f of S2.pubForms) {
      const p = newPC(pc);
      denied(await withHello(p, { pub: f.pub, pass: f.pass, passSig: f.passSig }), f.expect.relay);
    }
    assert.strictEqual(env.relay.state.list().length, 0, 'nothing recorded');
  });

  await t.test('no pass, an enrolment code instead, a pass signed by an unknown key, an expired one', async () => {
    denied(await newPC(fresh).connect(), 'pass');
    assert.deepStrictEqual(env.relay.admin({ cmd: 'enrol' }), { ok: false, err: "this relay admits PCs by the issuer's pass" });
    denied(await newPC(fresh, { enrol: 'abcdefghijklmnopqrst' }).connect(), 'pass');
    const unknown = crypto.generateKeyPairSync('ed25519').privateKey;
    denied(await withHello(newPC(fresh), makePass(fresh, { key: unknown })), 'pass');
    denied(await withHello(newPC(fresh), makePass(fresh, { exp: Date.now() - 1 })), 'pass');
    denied(await withHello(newPC(fresh), makePass(fresh, { exp: Date.now() + 8 * DAY + 60000 })), 'pass');
    denied(await withHello(newPC(fresh), makePass(fresh, { domain: 'other.test' })), 'pass');
    denied(await withHello(newPC(fresh), makePass(other)), 'pass');
  });

  await t.test('a good pass gets in; the record holds days', async () => {
    const p = newPC(pc);
    const ready = await withHello(p, makePass(pc));
    assert.strictEqual(ready.t, 'ready');
    assert.strictEqual(ready.host, `${pc.pcid}.${H.DOMAIN}`);
    const r = env.relay.state.get(pc.pcid);
    assert.deepStrictEqual([r.created, r.lastSeen, r.blocked], [today(), today(), false]);
    const onDisk = JSON.parse(fs.readFileSync(env.config.stateFile, 'utf8'));
    assert.deepStrictEqual(Object.keys(onDisk.pcs[pc.pcid]).sort(), ['blocked', 'created', 'labelHash', 'lastSeen', 'pub']);
    assert.strictEqual(onDisk.pcs[pc.pcid].created, today());
    const res = await H.phoneRequest(PORT, p.host, certs.ca);
    assert.deepStrictEqual([res.status, res.body], [200, 'hello from the pc']);
    const top = env.relay.admin({ cmd: 'top' });
    assert.strictEqual(top.ok, true);
    assert.strictEqual(top.day, today());
    const row = top.pcs.find((x) => x.pcid === pc.pcid);
    assert.strictEqual(row.phones, 1);
    assert.ok(row.bytes > 0, 'bytes counted');
    assert.strictEqual(row.notices, 0);
  });

  await t.test('one pass, two sign-ins: the second replaces the first', async () => {
    const pass = makePass(pc);
    const a = newPC(pc);
    assert.strictEqual((await withHello(a, pass)).t, 'ready');
    const b = newPC(pc);
    assert.strictEqual((await withHello(b, pass)).t, 'ready');
    await closedWith(a, 4001);
    assert.ok(a.msgs.some((m) => m.t === 'replaced'));
    assert.strictEqual(env.relay.sessions.size >= 1, true);
  });

  await t.test('a blocked PC with a good pass is refused as blocked', async () => {
    assert.strictEqual(env.relay.admin({ cmd: 'block', pcid: pc.pcid }).ok, true);
    denied(await withHello(newPC(pc), makePass(pc)), 'blocked');
    denied(await newPC(pc).connect(), 'blocked');
    assert.strictEqual(env.relay.admin({ cmd: 'unblock', pcid: pc.pcid }).ok, true);
    assert.strictEqual((await withHello(newPC(pc), makePass(pc))).t, 'ready');
  });

  await t.test('a known PC still needs a pass every time', async () => {
    assert.ok(env.relay.state.get(pc.pcid));
    denied(await newPC(pc).connect(), 'pass');
    denied(await withHello(newPC(pc), makePass(pc, { exp: Date.now() - 1000 })), 'pass');
  });

  await t.test('a wrong prove after a good pass is still bad-proof', async () => {
    const p = newPC(fresh);
    const r = await p.connect({ tamper: { hello: (h) => ({ ...h, ...makePass(fresh) }), prove: () => ({ t: 'prove', sig: crypto.randomBytes(64).toString('base64url') }) } });
    denied(r, 'bad-proof');
  });

  await t.test('status counts the refusals by cause; the log has limit lines and no address', async () => {
    const s = env.relay.admin({ cmd: 'status' });
    assert.strictEqual(s.ok, true);
    assert.strictEqual(s.passRefused.signature, 2);
    assert.strictEqual(s.passRefused.expired, 2);
    assert.ok(s.passRefused.other >= 6, JSON.stringify(s.passRefused));
    assert.ok(s.counts && typeof s.v === 'string', 'the v1 part is there');
    const out = [];
    const lines = (cmd) => runCli([cmd], { out: (x) => out.push(x), err: (x) => out.push(x), config: env.config });
    assert.strictEqual(await lines('status'), 0);
    assert.ok(out.some((l) => /^pass refusals in the last hour: signature 2, expired 2, other \d+$/.test(l)), out.join('\n'));
    out.length = 0;
    assert.strictEqual(await lines('top'), 0);
    assert.ok(out.some((l) => l.startsWith(`${pc.pcid}  bytes `)), out.join('\n'));
    out.length = 0;
    assert.strictEqual(await lines('enrol'), 1);
    assert.deepStrictEqual(out, ["this relay admits PCs by the issuer's pass"]);
    const logs = env.logs.map((l) => JSON.parse(l));
    const limits = logs.filter((l) => l.event === 'limit').map((l) => l.code);
    for (const c of ['pass-denied-signature', 'pass-denied-expired', 'pass-denied-other']) assert.ok(limits.includes(c), c);
    assert.strictEqual(limits.filter((c) => c === 'pass-denied-other').length, 1, 'at most once a minute');
    const all = env.logs.join('\n');
    for (const a of env.seen) assert.ok(!all.includes(a), `address ${a} in the log`);
    for (const p of pcs) {
      assert.ok(!all.includes(p.label), 'label in the log');
      assert.ok(!all.includes(p.id.pcid), 'full pcid in the log');
    }
    const state = fs.readFileSync(env.config.stateFile, 'utf8');
    for (const a of env.seen) assert.ok(!state.includes(a), 'address in the state');
  });
});

test('two pass keys during a key change: either one gets in', async (t) => {
  const a = H.identity();
  const b = H.identity();
  const certs = H.testCerts([a.pcid, b.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: 0, certs, extra: { admission: 'pass', issuerPassKeys: [S2.strangerKey.pub, S2.passKey.pub] },
  });
  const pa = new H.FakePC({ port: PORT, certs, id: a });
  const pb = new H.FakePC({ port: PORT, certs, id: b });
  t.after(async () => { pa.close(); pb.close(); await env.stop(); certs.cleanup(); });
  assert.strictEqual((await withHello(pa, makePass(a, { key: passKey }))).t, 'ready', 'the second listed key');
  assert.strictEqual((await withHello(pb, makePass(b, { key: stranger }))).t, 'ready', 'the first listed key');
});

test('a pass shown to an enrol relay is ignored', async (t) => {
  const pc = idOf(S2.pc.privateKeyPkcs8Pem);
  const certs = H.testCerts([pc.pcid]);
  const env = await H.startRelay({ port: PORT, httpPort: 0, certs });
  const pcs = [];
  t.after(async () => { for (const p of pcs) p.close(); await env.stop(); certs.cleanup(); });
  const p1 = new H.FakePC({ port: PORT, certs, id: pc });
  pcs.push(p1);
  const r = await withHello(p1, makePass(pc));
  assert.deepStrictEqual([r.denied, r.code], [true, 'unknown-pc'], 'a pass is no way in');
  const code = env.relay.admin({ cmd: 'enrol' }).code;
  const p2 = new H.FakePC({ port: PORT, certs, id: pc, enrol: code });
  pcs.push(p2);
  assert.strictEqual((await withHello(p2, makePass(pc, { key: stranger }))).t, 'ready', 'enrolled; the pass is not looked at');
  assert.strictEqual(typeof env.relay.state.get(pc.pcid).created, 'number', 'times in ms as v1');
  assert.strictEqual(env.relay.admin({ cmd: 'top' }).err, 'unknown-command');
  assert.strictEqual(env.relay.admin({ cmd: 'retention' }).err, 'unknown-command');
  assert.strictEqual(env.relay.admin({ cmd: 'status' }).passRefused, undefined);
});
