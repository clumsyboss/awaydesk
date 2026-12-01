'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const H = require('./helpers/harness');
const { lastDefence, isConnectionError } = require('../src/main');

const PORT = 9437;

test('which errors count as from a single connection', () => {
  const e = (code) => Object.assign(new Error('x'), { code });
  for (const c of ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_STREAM_PREMATURE_CLOSE']) assert.ok(isConnectionError(e(c)), c);
  for (const c of [undefined, 'EMFILE', 'ENOSPC', 'ERR_INVALID_ARG_TYPE', 'ERR_STREAM_WRITE_AFTER_END', 'ERR_STREAM_DESTROYED']) {
    assert.ok(!isConnectionError(e(c)), String(c));
  }
  assert.ok(!isConnectionError(new TypeError('x')));
  assert.ok(!isConnectionError(null));
});

test('the handler logs a connection error at most once a minute and stops on anything else', () => {
  const lines = [];
  const log = (event, fields) => lines.push({ event, ...fields });
  const byes = [];
  let t = 0;
  const h = lastDefence(log, (code) => byes.push(code), () => t);
  const reset = Object.assign(new Error('read ECONNRESET 10.1.2.3:443'), { code: 'ECONNRESET' });
  h(reset); h(reset); h(reset);
  assert.deepStrictEqual(lines, [{ event: 'error', what: 'uncaught-connection', err: 'ECONNRESET', count: 1 }]);
  t = 61000;
  h(reset);
  assert.deepStrictEqual(lines[1], { event: 'error', what: 'uncaught-connection', err: 'ECONNRESET', count: 3 });
  assert.deepStrictEqual(byes, []);
  h(new TypeError('x'));
  assert.deepStrictEqual(lines[2], { event: 'error', what: 'uncaught', err: 'TypeError' });
  assert.deepStrictEqual(byes, [1]);
});

test('a running relay keeps serving after a connection error and exits 1 after any other', { timeout: 60000 }, async (t) => {
  const certs = H.testCerts([]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-test-last-'));
  const adminSocket = process.platform === 'win32'
    ? `\\\\.\\pipe\\hubpipe-test-${crypto.randomBytes(6).toString('hex')}`
    : path.join(dir, 'admin.sock');
  const cfg = {
    domain: H.DOMAIN, stateDir: dir, adminSocket,
    listen: { host: '127.0.0.1', port: PORT, httpPort: 0 },
    tls: { certFile: certs.leaves.relay.certFile, keyFile: certs.leaves.relay.keyFile },
  };
  const child = spawn(process.execPath, [path.join(__dirname, 'helpers', 'child-relay.js')], { env: { ...process.env, HUBPIPE_TEST_CONFIG: JSON.stringify(cfg) }, stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  t.after(() => { child.kill(); certs.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });

  assert.ok(await H.until(() => out.includes('"event":"start"'), 15000), `started: ${out}`);
  assert.strictEqual((await H.relayGet(PORT, certs.ca, '/v1/health')).status, 200);
  child.stdin.write('conn\n');
  assert.ok(await H.until(() => out.includes('uncaught-connection'), 5000), 'logged');
  child.stdin.write('conn\n');
  await H.sleep(200);
  assert.strictEqual(child.exitCode, null, 'still running');
  assert.strictEqual((await H.relayGet(PORT, certs.ca, '/v1/health')).status, 200, 'still serving');
  assert.strictEqual(out.split('uncaught-connection').length - 1, 1, 'logged once');
  child.stdin.write('bug\n');
  assert.strictEqual(await exited, 1);
  assert.match(out, /"what":"uncaught","err":"TypeError"/);
  assert.match(out, /"event":"stop"/);
  assert.doesNotMatch(out, /127\.0\.0\.1|a bug/);
});
