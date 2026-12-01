'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const crypto = require('node:crypto');
const http = require('node:http');
const { WebSocket } = require('ws');
const H = require('./helpers/harness');

const PORT = 9422;
const HTTP_PORT = 9423;

test('whole program', async (t) => {
  const id = H.identity(true);
  const certs = H.testCerts([id.pcid]);
  const env = await H.startRelay({
    port: PORT, httpPort: HTTP_PORT, certs,
    limits: { streamsPerAddr: 100, ratePerAddr: { perSecond: 100, burst: 100 } },
  });
  const code = env.relay.admin({ cmd: 'enrol' }).code;
  const pc = new H.FakePC({ port: PORT, certs, id, label: H.V.label.label, enrol: code });
  t.after(async () => { pc.close(); await env.stop(); certs.cleanup(); });

  await t.test('health and 404 on the relay host', async () => {
    const h = await H.relayGet(PORT, certs.ca, '/v1/health');
    assert.strictEqual(h.status, 200);
    assert.deepStrictEqual(JSON.parse(h.body), { ok: true }, 'no version for strangers');
    assert.strictEqual((await H.relayGet(PORT, certs.ca, '/v1/healthz')).status, 404);
    assert.strictEqual((await H.relayGet(PORT, certs.ca, '/')).status, 404);
  });

  await t.test('port 80 answers only its own challenges', async () => {
    const get = (p) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: HTTP_PORT, path: p }, (res) => {
      let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve([res.statusCode, s]));
    }));
    env.relay.owncert.tokens.set('tok_1', 'tok_1.thumb');
    assert.deepStrictEqual(await get('/.well-known/acme-challenge/tok_1'), [200, 'tok_1.thumb']);
    assert.strictEqual((await get('/.well-known/acme-challenge/other'))[0], 404);
    assert.strictEqual((await get('/'))[0], 404);
    env.relay.owncert.tokens.clear();
  });

  await t.test('the PC signs in with an enrolment code and fills its pool', async () => {
    const ready = await pc.connect();
    assert.strictEqual(ready.t, 'ready');
    assert.match(ready.session, /^[0-9a-f]{16}$/);
    assert.match(ready.dataToken, /^[0-9a-f]{64}$/);
    assert.strictEqual(ready.host, `${id.pcid}.${H.DOMAIN}`);
    assert.deepStrictEqual([ready.pool, ready.maxStreams, ready.pingEvery], [4, 64, 25]);
    assert.ok(await H.until(() => env.relay.sessions.get(id.pcid).idle.length === 4));
    assert.strictEqual(env.relay.state.enrolValid(code), false, 'the code is used up');
  });

  await t.test('a phone GET reaches the PC, which learns the phone address', async () => {
    const r = await H.phoneRequest(PORT, pc.host, certs.ca);
    assert.deepStrictEqual([r.status, r.body], [200, 'hello from the pc']);
    const s = pc.starts[pc.starts.length - 1];
    assert.strictEqual(s.magic, 'HPS1');
    assert.strictEqual(s.flags, 0);
    assert.strictEqual(s.addr.toString('hex'), '00000000000000000000ffff7f000001');
    assert.ok(s.port > 0);
    assert.ok(await H.until(() => env.relay.sessions.get(id.pcid).idle.length === 4), 'the PC replaced the used connection');
  });

  await t.test('a WebSocket through the pipe', async () => {
    const reply = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`wss://${pc.host}:${PORT}/ws`, { ca: certs.ca, servername: pc.host, lookup: H.lookup });
      ws.on('open', () => ws.send('ping'));
      ws.on('message', (m) => { resolve(String(m)); ws.close(); });
      ws.on('error', reject);
    });
    assert.strictEqual(reply, 'echo ping');
  });

  await t.test('25 MB each way', async () => {
    const n = 25 * 1024 * 1024;
    const down = await H.phoneRequest(PORT, pc.host, certs.ca, { urlPath: `/download?n=${n}`, timeoutMs: 60000 });
    assert.strictEqual(down.status, 200);
    assert.strictEqual(down.n, n);
    const body = crypto.randomBytes(n);
    const up = await H.phoneRequest(PORT, pc.host, certs.ca, { method: 'POST', urlPath: '/upload', body, timeoutMs: 60000 });
    assert.deepStrictEqual(JSON.parse(up.body), { n, sha256: crypto.createHash('sha256').update(body).digest('hex') });
  });

  await t.test('50 phone connections at once', async () => {
    const all = await Promise.all(Array.from({ length: 50 }, () => H.phoneRequest(PORT, pc.host, certs.ca)));
    assert.ok(all.every((r) => r.status === 200 && r.body === 'hello from the pc'));
    const streams = new Set(pc.starts.map((s) => s.stream));
    assert.strictEqual(streams.size, pc.starts.length, 'stream numbers differ');
  });

  await t.test('a new label takes effect at once', async () => {
    const oldHost = pc.host;
    pc.label = H.newLabel();
    pc.send({ t: 'label', labelHash: crypto.createHash('sha256').update(pc.label).digest('hex') });
    assert.ok(await H.until(() => env.relay.state.get(id.pcid).labelHash === crypto.createHash('sha256').update(pc.label).digest('hex')));
    assert.strictEqual((await H.phoneRequest(PORT, pc.host, certs.ca)).status, 200);
    assert.notStrictEqual(await H.tlsAttempt(PORT, oldHost, certs.ca), 'ok');
    pc.oldLabel = H.V.label.label;
  });

  await t.test('status and list through the admin socket', async () => {
    const { runCli } = require('../src/cli');
    const out = [];
    assert.strictEqual(await runCli(['status'], { out: (s) => out.push(s), err: () => {}, config: env.config }), 0);
    assert.match(out.join('\n'), /PCs online 1/);
    out.length = 0;
    assert.strictEqual(await runCli(['list'], { out: (s) => out.push(s), err: () => {}, config: env.config }), 0);
    assert.match(out.join('\n'), new RegExp(`${id.pcid}  online`));
  });

  await t.test('bye ends the session and its idle data connections', async () => {
    pc.send({ t: 'bye' });
    assert.ok(await H.until(() => !env.relay.sessions.has(id.pcid) && pc.dataConns.size === 0));
    assert.notStrictEqual(await H.tlsAttempt(PORT, pc.host, certs.ca), 'ok');
  });

  await t.test('the log and the state file hold no phone address, host name or label', async () => {
    const log = env.logs.join('\n');
    const stateText = fs.readFileSync(env.config.stateFile, 'utf8');
    assert.match(log, /"event":"pc-online"/);
    assert.match(log, /"event":"pc-offline"/);
    assert.ok(env.seen.size > 0);
    for (const text of [log, stateText]) {
      for (const a of env.seen) assert.ok(!text.includes(a), `no address seen in the run (${a})`);
      assert.ok(!text.includes(pc.host) && !text.includes(H.RELAY_HOST), 'no host name used in the run');
      assert.ok(!text.includes(H.V.label.label), 'no first label');
      assert.ok(!text.includes(pc.label), 'no second label');
      assert.ok(!text.includes(`.${H.DOMAIN}`), 'no host names');
    }
    assert.ok(!log.includes(id.pcid), 'only the first 6 characters of the pcid');
    assert.ok(log.includes(`"pc":"${id.pcid.slice(0, 6)}"`));
  });
});
