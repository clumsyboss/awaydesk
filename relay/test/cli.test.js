'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { runCli } = require('../src/cli');
const { makeConfig } = require('../src/config');
const { State } = require('../src/state');
const V = require('./vectors.json');

test('commands without a running relay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-cli-'));
  try {
    const adminSocket = process.platform === 'win32'
      ? `\\\\.\\pipe\\hubpipe-test-none-${crypto.randomBytes(6).toString('hex')}` : path.join(dir, 'none.sock');
    const config = makeConfig({ domain: 'pipe.test', stateDir: dir, adminSocket, acmeDirectory: 'https://fake.invalid/' });
    const out = [];
    const err = [];
    const run = (args) => runCli(args, { out: (s) => out.push(s), err: (s) => err.push(s), config });
    assert.strictEqual(await run(['enrol']), 0);
    const code = out[0];
    assert.match(code, /^[a-z2-7]{20}$/);
    assert.ok(new State(config.stateFile).load().enrolValid(code));
    const s = new State(config.stateFile).load();
    s.signedIn(V.key.pcid, V.key.pub, V.label.labelHash);
    out.length = 0;
    assert.strictEqual(await run(['list']), 0);
    assert.match(out[0], new RegExp(`^${V.key.pcid}  offline`));
    assert.strictEqual(await run(['block', V.key.pcid]), 0);
    assert.strictEqual(new State(config.stateFile).load().get(V.key.pcid).blocked, true);
    assert.strictEqual(await run(['unblock', V.key.pcid]), 0);
    assert.strictEqual(new State(config.stateFile).load().get(V.key.pcid).blocked, false);
    assert.strictEqual(await run(['forget', V.key.pcid]), 0);
    assert.strictEqual(new State(config.stateFile).load().get(V.key.pcid), null);
    assert.strictEqual(await run(['forget', V.key.pcid]), 1);
    assert.strictEqual(await run(['block', 'NOT-A-PCID']), 2);
    assert.strictEqual(await run(['status']), 1);
    assert.match(err.join('\n'), /not running/);
    assert.strictEqual(await run(['frobnicate']), 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function knownPc(H, id, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-cli-start-'));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    pcs: { [id.pcid]: { pub: id.pub, labelHash: require('../src/ids').sha256Hex(label), created: 1, lastSeen: 1, blocked: false } }, enrol: [],
  }));
  const adminSocket = process.platform === 'win32'
    ? `\\\\.\\pipe\\hubpipe-test-start-${crypto.randomBytes(6).toString('hex')}` : path.join(dir, 'admin.sock');
  return { dir, adminSocket };
}

test('a block typed while the relay starts still holds after the start', async () => {
  const H = require('./helpers/harness');
  const { createRelay } = require('../src/main');
  const { createLog } = require('../src/log');
  const id = H.identity();
  const certs = H.testCerts([id.pcid]);
  const label = H.newLabel();
  const { dir, adminSocket } = knownPc(H, id, label);
  fs.mkdirSync(path.join(dir, 'tls'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tls', 'key.pem'), certs.leaves.relay.key);
  const config = makeConfig({
    domain: H.DOMAIN, stateDir: dir, adminSocket, acmeDirectory: 'https://fake.invalid/directory',
    listen: { host: '127.0.0.1', port: 9431, httpPort: 9434 },
    session: { signInMs: 2000, needWaitMs: 1000, startAckMs: 500 },
  });
  const ca = { issue: async () => { await H.sleep(2000); return certs.leaves.relay.cert; } };
  const relay = createRelay(config, { log: createLog(() => {}), ca });
  let pc = null;
  try {
    const starting = relay.start();
    await H.sleep(300);
    assert.strictEqual(relay.ready, false, 'still starting');
    const said = [];
    assert.strictEqual(await runCli(['block', id.pcid], { config, out: (s) => said.push(s), err: (s) => said.push(s) }), 0);
    assert.deepStrictEqual(said, ['done'], 'given to the relay, not to the file behind its back');
    await starting;
    pc = new H.FakePC({ port: 9431, certs, id, label });
    const r = await pc.connect();
    assert.strictEqual(r.code, 'blocked');
    assert.strictEqual(relay.sessions.size, 0);
    assert.strictEqual(JSON.parse(fs.readFileSync(config.stateFile, 'utf8')).pcs[id.pcid].blocked, true);
  } finally {
    if (pc) pc.close();
    await relay.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    certs.cleanup();
  }
});

test('a command that changed the file just as the relay read it is given to the relay as well', async () => {
  const H = require('./helpers/harness');
  const id = H.identity();
  const certs = H.testCerts([id.pcid]);
  const env = await H.startRelay({ port: 9431, httpPort: 0, certs });
  try {
    env.relay.state.signedIn(id.pcid, id.pub, 'a'.repeat(64));
    let first = true;
    const askRelay = (sock, req) => {
      if (first) { first = false; return Promise.reject(Object.assign(new Error('none'), { code: 'ENOENT' })); }
      return Promise.resolve(env.relay.admin(req));
    };
    const said = [];
    const run = (args) => runCli(args, { config: env.config, askRelay, out: (s) => said.push(s), err: (s) => said.push(s) });
    assert.strictEqual(await run(['block', id.pcid]), 0);
    assert.strictEqual(env.relay.state.get(id.pcid).blocked, true, 'the running relay has the block');
    env.relay.state.save();
    assert.strictEqual(JSON.parse(fs.readFileSync(env.config.stateFile, 'utf8')).pcs[id.pcid].blocked, true);
    first = true;
    assert.strictEqual(await run(['forget', id.pcid]), 0);
    assert.strictEqual(env.relay.state.get(id.pcid), null);
  } finally {
    await env.stop();
    certs.cleanup();
  }
});
