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
const { runCli } = require('../src/cli');

const PORT = 9432;
const DAY = 86400000;
const passKey = crypto.createPrivateKey(S2.passKey.privateKeyPkcs8Pem);
const today = () => new Date().toISOString().slice(0, 10);

function makePass(id, { exp = Date.now() + 7 * DAY } = {}) {
  const pass = Buffer.from(JSON.stringify({ v: 1, domain: H.DOMAIN, pcid: id.pcid, pub: id.pub, exp })).toString('base64url');
  return { pass, passSig: crypto.sign(null, Buffer.from(PASS_PREFIX + pass), passKey).toString('base64url') };
}
const withPass = (p, opts) => p.connect({ tamper: { hello: (h) => ({ ...h, ...makePass(p.id, opts) }) } });
const passRelay = (certs, more = {}) => H.startRelay({
  port: PORT, httpPort: 0, certs, limits: { signInPerMinute: 1000 },
  extra: { admission: 'pass', issuerPassKeys: [S2.passKey.pub] }, ...more,
});
async function cli(config, ...args) {
  const o = [];
  const code = await runCli(args, { out: (x) => o.push(x), err: (x) => o.push(x), config });
  return { code, o };
}

test('S1: a pass relay blocks a PC it has not met', async (t) => {
  const never = H.identity();
  const leaver = H.identity();
  const certs = H.testCerts([never.pcid, leaver.pcid]);
  const env = await passRelay(certs);
  const pcs = [];
  const newPC = (id) => { const p = new H.FakePC({ port: PORT, certs, id }); pcs.push(p); return p; };
  t.after(async () => { for (const p of pcs) p.close(); await env.stop(); certs.cleanup(); });

  await t.test('a PC that never connected: the block works, its pass does not get it in', async () => {
    assert.deepStrictEqual(await cli(env.config, 'block', never.pcid), { code: 0, o: ['done'] });
    assert.deepStrictEqual(env.relay.state.get(never.pcid), { created: today(), blocked: true });
    const onDisk = JSON.parse(fs.readFileSync(env.config.stateFile, 'utf8')).pcs[never.pcid];
    assert.deepStrictEqual(onDisk, { created: today(), blocked: true }, 'only the block and its day');
    const r = await withPass(newPC(never));
    assert.deepStrictEqual([r.denied, r.code], [true, 'blocked']);
    const bad = crypto.generateKeyPairSync('ed25519').privateKey;
    const p0 = newPC(never);
    const r0 = await p0.connect({ tamper: { hello: (h) => { const g = makePass(never); return { ...h, pass: g.pass, passSig: crypto.sign(null, Buffer.from(PASS_PREFIX + g.pass), bad).toString('base64url') }; } } });
    assert.deepStrictEqual([r0.denied, r0.code], [true, 'blocked']);
    const l = await cli(env.config, 'list');
    assert.ok(l.o.some((x) => x.startsWith(`${never.pcid}  offline  BLOCKED  first ${today()}  last -`)), l.o.join('\n'));
  });

  await t.test('a PC that forgot itself: the block works and holds', async () => {
    const p = newPC(leaver);
    assert.strictEqual((await withPass(p)).t, 'ready');
    p.send({ t: 'forget' });
    assert.ok(await H.until(() => p.closed !== null && !env.relay.state.get(leaver.pcid)), 'record gone');
    assert.deepStrictEqual(await cli(env.config, 'block', leaver.pcid), { code: 0, o: ['done'] });
    const r = await withPass(newPC(leaver));
    assert.deepStrictEqual([r.denied, r.code], [true, 'blocked']);
  });

  await t.test('unblock removes a record of the block alone: the PC gets in with its pass', async () => {
    assert.deepStrictEqual(await cli(env.config, 'unblock', leaver.pcid), { code: 0, o: ['done'] });
    assert.strictEqual(env.relay.state.get(leaver.pcid), null);
    assert.strictEqual((await withPass(newPC(leaver))).t, 'ready');
    assert.strictEqual(env.relay.state.get(leaver.pcid).pub, leaver.pub);
  });

  await t.test("a blocked record stays when the PC asks to forget it", async () => {
    const p = pcs[pcs.length - 1];
    env.relay.state.setBlocked(leaver.pcid, true);
    p.send({ t: 'forget' });
    assert.ok(await H.until(() => p.closed !== null), 'closed');
    assert.strictEqual(env.relay.state.get(leaver.pcid).blocked, true);
  });

  await t.test('unblock of a PC with no record is still unknown-pc', async () => {
    const x = H.identity();
    assert.deepStrictEqual(await cli(env.config, 'unblock', x.pcid), { code: 1, o: ['unknown-pc'] });
  });
});

test('S1: the record of a block alone survives a restart and retention, and works offline', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-test-fix2-'));
  try {
    const file = path.join(dir, 'state.json');
    const a = H.identity();
    let now = Date.now();
    const s = new State(file, { days: true, now: () => now });
    assert.strictEqual(s.setBlocked(a.pcid, true), true);
    now += 400 * DAY;
    const again = new State(file, { days: true, now: () => now }).load();
    assert.deepStrictEqual(again.retention({ force: true }), { held: false, count: 0, of: 1 });
    assert.strictEqual(again.get(a.pcid).blocked, true);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    raw.pcs[a.pcid].blocked = false;
    fs.writeFileSync(file, JSON.stringify(raw));
    assert.throws(() => new State(file, { days: true }).load(), /bad record/);
    assert.strictEqual(new State(path.join(dir, 'e.json')).setBlocked(a.pcid, true), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S1: hubpipe block with the relay stopped, on a pass relay and on an enrol relay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-test-fix2-'));
  try {
    const a = H.identity();
    const base = { stateFile: path.join(dir, 'p.json'), adminSocket: path.join(dir, 'none.sock') };
    const gone = async () => { const e = new Error('none'); e.code = 'ENOENT'; throw e; };
    const o = [];
    const run = (config, ...args) => runCli(args, { out: (x) => o.push(x), err: (x) => o.push(x), config, askRelay: gone });
    assert.strictEqual(await run({ ...base, admission: 'pass' }, 'block', a.pcid), 0);
    assert.strictEqual(JSON.parse(fs.readFileSync(base.stateFile, 'utf8')).pcs[a.pcid].blocked, true);
    o.length = 0;
    assert.strictEqual(await run({ ...base, stateFile: path.join(dir, 'e.json'), admission: 'enrol' }, 'block', a.pcid), 1);
    assert.deepStrictEqual(o, ['unknown-pc']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S2: a session ends with its pass', async (t) => {
  const a = H.identity();
  const b = H.identity();
  const c = H.identity();
  const d = H.identity();
  const certs = H.testCerts([a.pcid, b.pcid, c.pcid, d.pcid]);
  let env = await passRelay(certs, { session: { pingEvery: 1 } });
  const pcs = [];
  const newPC = (id) => { const p = new H.FakePC({ port: PORT, certs, id }); pcs.push(p); return p; };
  const realNow = Date.now;
  let extra = null;
  t.after(async () => {
    Date.now = realNow;
    for (const p of pcs) p.close();
    if (extra) await extra.stop();
    await env.stop();
    certs.cleanup();
  });
  const ended = (p) => p.msgs.some((m) => m.t === 'notice' && m.code === 'pass');

  await t.test('a PC that holds no newer pass is gone at exp and stays out', async () => {
    const p = newPC(a);
    const exp = Date.now() + 1500;
    assert.strictEqual((await withPass(p, { exp })).t, 'ready');
    assert.strictEqual((await H.phoneRequest(PORT, p.host, certs.ca)).status, 200);
    const held = require('node:tls').connect({ host: '127.0.0.1', port: PORT, servername: p.host, ca: certs.ca });
    let heldClosed = false;
    held.on('error', () => {});
    held.on('close', () => { heldClosed = true; });
    await new Promise((ok) => held.once('secureConnect', ok));
    held.write('GET /hello HTTP/1.1\r\nHost: x\r\n');
    assert.ok(await H.until(() => p.closed !== null, 6000), 'closed');
    assert.ok(await H.until(() => heldClosed, 3000), 'the phone was cut');
    assert.ok(Date.now() >= exp, 'not before exp');
    assert.strictEqual(p.closed, 1001);
    assert.ok(ended(p), 'notice pass first');
    assert.strictEqual(env.relay.sessions.has(a.pcid), false);
    assert.ok(await H.until(() => p.dataConns.size === 0), 'data connections closed');
    const again = await withPass(newPC(a), { exp });
    assert.deepStrictEqual([again.denied, again.code], [true, 'pass']);
    const res = await H.phoneRequest(PORT, p.host, certs.ca, { timeoutMs: 3000 }).catch((e) => ({ status: 0, e }));
    assert.notStrictEqual(res.status, 200);
  });

  await t.test('a PC that signs in again with a newer pass before exp keeps going', async () => {
    const p1 = newPC(b);
    assert.strictEqual((await withPass(p1, { exp: Date.now() + 1500 })).t, 'ready');
    p1.ws._socket.pause();
    const cut = [];
    const cutPhones = env.relay.cutPhones;
    env.relay.cutPhones = (pcid) => { cut.push(pcid); cutPhones(pcid); };
    const p2 = newPC(b);
    p2.label = p1.label;
    assert.strictEqual((await withPass(p2)).t, 'ready');
    await new Promise((ok) => setTimeout(ok, 3000));
    env.relay.cutPhones = cutPhones;
    assert.deepStrictEqual(cut, [], 'nothing cut by the old session');
    assert.strictEqual(p2.closed, null, 'the new session has the new exp');
    assert.ok(!ended(p2));
    assert.strictEqual((await H.phoneRequest(PORT, p2.host, certs.ca)).status, 200);
  });

  await t.test('a PC that signs in again at the notice sees a gap no longer than its reconnect', async () => {
    const p1 = newPC(c);
    assert.strictEqual((await withPass(p1, { exp: Date.now() + 1200 })).t, 'ready');
    assert.ok(await H.until(() => p1.closed !== null, 6000));
    const t0 = Date.now();
    const p2 = newPC(c);
    p2.label = p1.label;
    assert.strictEqual((await withPass(p2)).t, 'ready');
    assert.strictEqual((await H.phoneRequest(PORT, p2.host, certs.ca)).status, 200);
    assert.ok(Date.now() - t0 < 2000, `gap ${Date.now() - t0} ms`);
  });

  await t.test("the relay's clock ahead: the session ends by the relay's clock", async () => {
    const p = newPC(d);
    assert.strictEqual((await withPass(p, { exp: Date.now() + 30000 })).t, 'ready');
    await new Promise((ok) => setTimeout(ok, 1500));
    assert.strictEqual(p.closed, null, 'still in');
    Date.now = () => realNow() + 40000;
    try {
      assert.ok(await H.until(() => p.closed !== null, 4000), 'closed');
      assert.ok(ended(p));
    } finally {
      Date.now = realNow;
    }
  });

  await t.test('a restart with sessions open: the PC signs in again with its pass and the session still ends at exp', async () => {
    const { createRelay } = require('../src/main');
    const { createLog } = require('../src/log');
    const p1 = newPC(a);
    const exp = Date.now() + 4000;
    const pass = makePass(a, { exp });
    assert.strictEqual((await p1.connect({ tamper: { hello: (h) => ({ ...h, ...pass }) } })).t, 'ready');
    await env.relay.stop();
    assert.ok(await H.until(() => p1.closed !== null), 'closed by the stop');
    const relay2 = createRelay(env.config, { log: createLog(() => {}) });
    await relay2.start();
    extra = { stop: () => relay2.stop() };
    const p2 = newPC(a);
    p2.label = p1.label;
    assert.strictEqual((await p2.connect({ tamper: { hello: (h) => ({ ...h, ...pass }) } })).t, 'ready');
    assert.ok(await H.until(() => p2.closed !== null, 8000), 'ended at exp');
    assert.ok(Date.now() >= exp);
    assert.ok(ended(p2));
  });
});

test('N6: an enrol relay never runs retention, however old its records', async (t) => {
  const { createRelay } = require('../src/main');
  const { createLog } = require('../src/log');
  const certs = H.testCerts([]);
  const env = await H.startRelay({ port: PORT, httpPort: 0, certs });
  await env.relay.stop();
  const old = Date.now() - 300 * DAY;
  const pcs = {};
  for (let i = 0; i < 4; i++) {
    const id = H.identity();
    pcs[id.pcid] = { pub: id.pub, labelHash: 'a'.repeat(64), created: old, lastSeen: old, blocked: false };
  }
  fs.writeFileSync(env.config.stateFile, JSON.stringify({ pcs, enrol: [] }));
  const relay2 = createRelay(env.config, { log: createLog(() => {}) });
  await relay2.start();
  t.after(async () => { await relay2.stop(); fs.rmSync(env.dir, { recursive: true, force: true }); certs.cleanup(); });
  assert.strictEqual(relay2.admin({ cmd: 'list' }).pcs.length, 4);
  assert.strictEqual(Object.keys(JSON.parse(fs.readFileSync(env.config.stateFile, 'utf8')).pcs).length, 4);
});
