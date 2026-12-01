'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const H = require('./helpers/harness');
const S2 = require('./stage2-vectors.json');
const { State, dayOf } = require('../src/state');
const { makeConfig } = require('../src/config');
const { createRelay } = require('../src/main');
const { createLog } = require('../src/log');
const { runCli } = require('../src/cli');
const { pcidOf } = require('../src/ids');

const DAY = 86400000;
const NOW = Date.parse('2026-11-26T00:00:00.000Z');
const LABEL_HASH = 'ab'.repeat(32);

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-passstate-')); }
function someIds(n) {
  return Array.from({ length: n }, () => {
    const raw = Buffer.from(crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x, 'base64url');
    return { pcid: pcidOf(raw), pub: raw.toString('base64url') };
  });
}
function writeState(file, records, enrol = []) {
  const pcs = {};
  for (const [id, r] of records) pcs[id.pcid] = { pub: id.pub, labelHash: LABEL_HASH, blocked: false, ...r };
  fs.writeFileSync(file, JSON.stringify({ pcs, enrol }, null, 2) + '\n');
}

test('load in pass mode: ms, days and a mix', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'state.json');
    const [a, b, c] = someIds(3);
    const ms = Date.parse('2026-05-01T23:59:59.999Z');
    writeState(file, [
      [a, { created: ms, lastSeen: ms + 1 }],
      [b, { created: '2026-01-02', lastSeen: '2026-11-25' }],
      [c, { created: ms, lastSeen: '2026-11-20', blocked: true }],
    ]);
    const before = fs.readFileSync(file, 'utf8');
    const s = new State(file, { now: () => NOW, days: true }).load();
    assert.deepStrictEqual([s.get(a.pcid).created, s.get(a.pcid).lastSeen], ['2026-05-01', '2026-05-02']);
    assert.deepStrictEqual([s.get(b.pcid).created, s.get(b.pcid).lastSeen], ['2026-01-02', '2026-11-25']);
    assert.deepStrictEqual([s.get(c.pcid).created, s.get(c.pcid).lastSeen, s.get(c.pcid).blocked], ['2026-05-01', '2026-11-20', true]);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'loading writes nothing');
    s.save();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const r of Object.values(saved.pcs)) {
      assert.match(r.created, /^\d{4}-\d{2}-\d{2}$/);
      assert.match(r.lastSeen, /^\d{4}-\d{2}-\d{2}$/);
    }
    const e = new State(path.join(dir, 'none.json'));
    writeState(e.file, [[a, { created: ms, lastSeen: ms }]]);
    e.load();
    assert.deepStrictEqual([e.get(a.pcid).created, e.get(a.pcid).lastSeen], [ms, ms]);
    for (const bad of ['2026-13-01', '2026-02-30', '26-11-26', '', null, undefined, -1, 'x', { d: 1 }]) {
      writeState(file, [[a, { created: '2026-01-01', lastSeen: bad }]]);
      assert.throws(() => new State(file, { days: true }).load(), /bad record/, `lastSeen ${JSON.stringify(bad)}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sign-in and session end write days in pass mode', () => {
  const dir = tmpDir();
  try {
    let t = Date.parse('2026-11-26T23:59:59.000Z');
    const s = new State(path.join(dir, 'state.json'), { now: () => t, days: true });
    const [a] = someIds(1);
    s.signedIn(a.pcid, a.pub, LABEL_HASH);
    assert.deepStrictEqual([s.get(a.pcid).created, s.get(a.pcid).lastSeen], ['2026-11-26', '2026-11-26']);
    t += 2000;
    s.touch(a.pcid);
    assert.deepStrictEqual([s.get(a.pcid).created, s.get(a.pcid).lastSeen], ['2026-11-26', '2026-11-27']);
    s.signedIn(a.pcid, a.pub, LABEL_HASH);
    assert.strictEqual(s.get(a.pcid).created, '2026-11-26', 'created stays');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('retention at the day boundary', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'state.json');
    const ids = someIds(6);
    const d = (n) => dayOf(NOW - n * DAY);
    writeState(file, [
      [ids[0], { created: d(400), lastSeen: d(180) }],
      [ids[1], { created: d(400), lastSeen: d(181) }],
      [ids[2], { created: d(400), lastSeen: d(400), blocked: true }],
      [ids[3], { created: d(1), lastSeen: d(0) }],
      [ids[4], { created: d(5), lastSeen: d(2) }],
      [ids[5], { created: d(400), lastSeen: NOW - 181 * DAY }],
    ]);
    for (const t of [NOW, NOW + DAY - 1]) {
      const s = new State(file, { now: () => t, days: true }).load();
      const r = s.retention();
      assert.deepStrictEqual([r.held, r.count, r.of], [false, 2, 6], new Date(t).toISOString());
      assert.deepStrictEqual(s.list().map((x) => x.pcid).sort(), [ids[0], ids[2], ids[3], ids[4]].map((x) => x.pcid).sort());
      if (t === NOW) assert.strictEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).pcs).length, 4, 'written');
      writeState(file, [
        [ids[0], { created: d(400), lastSeen: d(180) }], [ids[1], { created: d(400), lastSeen: d(181) }],
        [ids[2], { created: d(400), lastSeen: d(400), blocked: true }], [ids[3], { created: d(1), lastSeen: d(0) }],
        [ids[4], { created: d(5), lastSeen: d(2) }], [ids[5], { created: d(400), lastSeen: NOW - 181 * DAY }],
      ]);
    }
    const s = new State(file, { now: () => NOW + DAY, days: true }).load();
    assert.strictEqual(s.retention().count, 3);
    writeState(file, [[ids[1], { created: d(400), lastSeen: d(300) }]]);
    const k = new State(file, { now: () => NOW, days: true }).load();
    assert.strictEqual(k.retention({ keep: (p) => p === ids[1].pcid }).count, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('retention holds when more than half (and at least 5) would go; --force runs it', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'state.json');
    const run = (oldN, newN, opts) => {
      const ids = someIds(oldN + newN);
      writeState(file, ids.map((id, i) => [id, { created: '2025-01-01', lastSeen: i < oldN ? '2025-01-01' : '2026-11-25' }]));
      const before = fs.readFileSync(file, 'utf8');
      const s = new State(file, { now: () => NOW, days: true }).load();
      const r = s.retention(opts);
      return { r, left: s.list().length, unchanged: fs.readFileSync(file, 'utf8') === before };
    };
    let x = run(5, 4);
    assert.deepStrictEqual([x.r.held, x.r.count, x.left, x.unchanged], [true, 5, 9, true], '5 of 9: held, nothing deleted');
    x = run(5, 5);
    assert.deepStrictEqual([x.r.held, x.left], [false, 5], '5 of 10 is not more than half');
    x = run(4, 0);
    assert.deepStrictEqual([x.r.held, x.left], [false, 0], 'fewer than 5 is never held');
    x = run(10, 0);
    assert.deepStrictEqual([x.r.held, x.left], [true, 10], 'a clock far ahead does not empty the relay');
    x = run(10, 0, { force: true });
    assert.deepStrictEqual([x.r.held, x.r.count, x.left], [false, 10, 0], '--force');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a kill between the conversion and the next write', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'state.json');
    const [a, b] = someIds(2);
    const ms = Date.parse('2026-10-01T12:00:00Z');
    writeState(file, [[a, { created: ms, lastSeen: ms }], [b, { created: ms, lastSeen: '2026-11-01' }]]);
    const before = fs.readFileSync(file, 'utf8');
    const child = `
      const fs = require('node:fs');
      const { State } = require(${JSON.stringify(path.resolve(__dirname, '../src/state.js'))});
      const s = new State(process.argv[1], { days: true }).load();
      fs.renameSync = () => { process.kill(process.pid, 'SIGKILL'); };
      s.save();
      process.stdout.write('not killed');`;
    const r = spawnSync(process.execPath, ['-e', child, file], { encoding: 'utf8' });
    assert.notStrictEqual(r.stdout, 'not killed');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'the file is as it was');
    const leftover = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
    assert.strictEqual(leftover.length, 1, 'a temporary file is all that is left');
    const s = new State(file, { days: true }).load();
    assert.deepStrictEqual([s.get(a.pcid).created, s.get(a.pcid).lastSeen, s.get(b.pcid).lastSeen], ['2026-10-01', '2026-10-01', '2026-11-01']);
    s.save();
    const s2 = new State(file, { now: () => NOW, days: true }).load();
    assert.strictEqual(s2.get(a.pcid).lastSeen, '2026-10-01');
    assert.strictEqual(s2.retention().count, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('commands of a pass relay that is not running', async () => {
  const dir = tmpDir();
  try {
    const adminSocket = process.platform === 'win32'
      ? `\\\\.\\pipe\\hubpipe-test-none-${crypto.randomBytes(6).toString('hex')}` : path.join(dir, 'none.sock');
    const config = makeConfig({
      domain: 'pipe.test', stateDir: dir, adminSocket, acmeDirectory: 'https://fake.invalid/',
      admission: 'pass', issuerPassKeys: [S2.passKey.pub],
    });
    const ids = someIds(6);
    const ms = Date.now() - 400 * DAY;
    writeState(config.stateFile, ids.map((id, i) => [id, { created: ms, lastSeen: i ? ms : Date.now() }]));
    const out = [];
    const run = (args) => runCli(args, { out: (s) => out.push(s), err: (s) => out.push(s), config });
    assert.strictEqual(await run(['enrol']), 1);
    assert.deepStrictEqual(out, ["this relay admits PCs by the issuer's pass"]);
    out.length = 0;
    assert.strictEqual(await run(['list']), 0);
    assert.ok(out.every((l) => / {2}first \d{4}-\d{2}-\d{2} {2}last \d{4}-\d{2}-\d{2}$/.test(l)), out.join('\n'));
    out.length = 0;
    assert.strictEqual(await run(['top']), 1);
    assert.deepStrictEqual(out, ['not running']);
    out.length = 0;
    assert.strictEqual(await run(['retention']), 0);
    assert.match(out[0], /^held: it would delete 5 of 6 PCs/);
    assert.strictEqual(Object.keys(JSON.parse(fs.readFileSync(config.stateFile, 'utf8')).pcs).length, 6);
    out.length = 0;
    assert.strictEqual(await run(['retention', 'now']), 2);
    assert.strictEqual(await run(['retention', '--force', 'x']), 2);
    out.length = 0;
    assert.strictEqual(await run(['retention', '--force']), 0);
    assert.deepStrictEqual(out, ['(the relay is not running; the state file was changed directly)', 'deleted 5 of 6 PCs']);
    assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(config.stateFile, 'utf8')).pcs), [ids[0].pcid]);
    out.length = 0;
    assert.strictEqual(await run(['nonsense']), 2);
    assert.match(out[0], /\| top \| retention \[--force\]/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a relay changed from enrol to pass converts its file at start, then holds or runs retention', async (t) => {
  const dir = tmpDir();
  const certs = H.testCerts([]);
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); certs.cleanup(); });
  const adminSocket = process.platform === 'win32'
    ? `\\\\.\\pipe\\hubpipe-test-${crypto.randomBytes(6).toString('hex')}` : path.join(dir, 'admin.sock');
  const over = {
    domain: H.DOMAIN, stateDir: dir, adminSocket, listen: { host: '127.0.0.1', port: 9421, httpPort: 0 },
    tls: { certFile: certs.leaves.relay.certFile, keyFile: certs.leaves.relay.keyFile },
  };
  const config = makeConfig({ ...over, admission: 'pass', issuerPassKeys: [S2.passKey.pub] });
  const start = async () => {
    const logs = [];
    const relay = createRelay(config, { log: createLog((l) => logs.push(JSON.parse(l))) });
    await relay.start();
    return { relay, logs };
  };
  const ids = someIds(7);
  const old = Date.now() - 200 * DAY;
  writeState(config.stateFile, ids.map((id, i) => [id, { created: old, lastSeen: i < 2 ? old : Date.now() }]),
    [{ hash: 'cd'.repeat(32), expiresAt: Date.now() + DAY }]);
  let { relay, logs } = await start();
  let disk = JSON.parse(fs.readFileSync(config.stateFile, 'utf8'));
  assert.strictEqual(Object.keys(disk.pcs).length, 5, 'two old records gone');
  for (const r of Object.values(disk.pcs)) assert.strictEqual(r.created, dayOf(old));
  assert.ok(logs.some((l) => l.event === 'retention' && l.count === 2));
  await relay.stop();
  writeState(config.stateFile, ids.map((id) => [id, { created: old, lastSeen: old }]));
  ({ relay, logs } = await start());
  disk = JSON.parse(fs.readFileSync(config.stateFile, 'utf8'));
  assert.strictEqual(Object.keys(disk.pcs).length, 7, 'held');
  assert.ok(Object.values(disk.pcs).every((r) => r.lastSeen === dayOf(old)), 'but converted');
  assert.deepStrictEqual(logs.filter((l) => l.event === 'retention-held').map((l) => l.count), [7]);
  const st = relay.admin({ cmd: 'status' });
  assert.deepStrictEqual([st.retention.held, st.retention.count, st.retention.of], [true, 7, 7]);
  const out = [];
  await runCli(['status'], { out: (s) => out.push(s), err: (s) => out.push(s), config });
  assert.ok(out.some((l) => /^retention HELD on \d{4}-\d{2}-\d{2}: it would delete 7 of 7 PCs/.test(l)), out.join('\n'));
  out.length = 0;
  assert.strictEqual(await runCli(['retention', '--force'], { out: (s) => out.push(s), err: (s) => out.push(s), config }), 0);
  assert.deepStrictEqual(out, ['deleted 7 of 7 PCs']);
  assert.strictEqual(Object.keys(JSON.parse(fs.readFileSync(config.stateFile, 'utf8')).pcs).length, 0);
  assert.strictEqual(relay.admin({ cmd: 'status' }).retention.held, false);
  await relay.stop();
  writeState(config.stateFile, [[ids[0], { created: '2026-11-01', lastSeen: '2026-11-02' }]]);
  const e = createRelay(makeConfig(over), { log: createLog(() => {}) });
  await e.start();
  assert.strictEqual(e.state.get(ids[0].pcid).created, 0, 'an enrol relay reads a day as v1 does (0)');
  await e.stop();
});
