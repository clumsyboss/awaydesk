'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const H = require('./helpers/harness');
const { OwnCert, inspect } = require('../src/owncert');
const { makeConfig } = require('../src/config');
const { createRelay } = require('../src/main');
const { createLog } = require('../src/log');

const PORT = 9433;
const HTTP_PORT = 9430;

function opensslPath() {
  const c = 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe';
  return process.platform === 'win32' && fs.existsSync(c) ? c : 'openssl';
}

class FakeCa {
  constructor(certs, { days = 1, fail = false, httpPort = null } = {}) {
    this.certs = certs; this.days = days; this.fail = fail; this.httpPort = httpPort; this.calls = 0; this.checked = [];
  }
  async issue({ host, keyPem, challenges }) {
    this.calls++;
    if (this.fail) throw Object.assign(new Error('fake CA says no'), { code: 'FAKE_CA' });
    const token = crypto.randomBytes(16).toString('base64url');
    const keyAuth = `${token}.fakethumbprint`;
    challenges.set(token, keyAuth);
    if (this.httpPort) {
      const got = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: this.httpPort, path: `/.well-known/acme-challenge/${token}` }, (res) => {
        let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve(s));
      }).on('error', reject));
      this.checked.push(got === keyAuth);
      if (got !== keyAuth) throw new Error('challenge not answered');
    }
    challenges.remove(token);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-fakeca-'));
    try {
      const o = opensslPath();
      fs.writeFileSync(path.join(dir, 'k.pem'), keyPem);
      fs.writeFileSync(path.join(dir, 'ca.pem'), this.certs.ca);
      fs.writeFileSync(path.join(dir, 'ca.key'), fs.readFileSync(path.join(this.certs.dir, 'ca.key')));
      fs.writeFileSync(path.join(dir, 'ext'), `subjectAltName=DNS:${host}\n`);
      const run = (args) => execFileSync(o, args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
      run(['req', '-new', '-key', 'k.pem', '-subj', `/CN=${host}`, '-out', 'r.csr']);
      run(['x509', '-req', '-in', 'r.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', String(this.days), '-extfile', 'ext', '-out', 'c.pem']);
      return fs.readFileSync(path.join(dir, 'c.pem'), 'utf8');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

test('own certificate', async (t) => {
  const certs = H.testCerts([]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-owncert-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); certs.cleanup(); });
  const base = { domain: H.DOMAIN, stateDir: dir, acmeDirectory: 'https://fake.invalid/directory' };

  await t.test('first start issues, stores the key and certificate, schedules renewal at two thirds', async () => {
    const ca = new FakeCa(certs);
    const logs = [];
    let changed = 0;
    const oc = new OwnCert({ config: makeConfig(base), ca, log: createLog((l) => logs.push(l)), onChange: () => { changed++; } });
    assert.strictEqual(await oc.start(), true);
    oc.stop();
    assert.deepStrictEqual([ca.calls, changed], [1, 1]);
    const key = fs.readFileSync(path.join(dir, 'tls', 'key.pem'), 'utf8');
    const cert = fs.readFileSync(path.join(dir, 'tls', 'cert.pem'), 'utf8');
    const facts = inspect(cert, key, H.RELAY_HOST);
    assert.ok(facts);
    assert.strictEqual(facts.renewAt, facts.from + (facts.to - facts.from) * 2 / 3);
    assert.ok(crypto.createPrivateKey(key).asymmetricKeyDetails.namedCurve === 'prime256v1');
    assert.match(logs.join('\n'), /"what":"renewed"/);
  });

  await t.test('a kept certificate before two thirds is reused; after, it is renewed with the same key', async () => {
    const ca = new FakeCa(certs);
    const oc = new OwnCert({ config: makeConfig(base), ca, log: createLog(() => {}) });
    assert.strictEqual(await oc.start(), true);
    oc.stop();
    assert.strictEqual(ca.calls, 0);
    const keyBefore = fs.readFileSync(path.join(dir, 'tls', 'key.pem'), 'utf8');
    const later = Date.now() + 20 * 3600 * 1000;
    const oc2 = new OwnCert({ config: makeConfig(base), ca, log: createLog(() => {}), now: () => later });
    assert.strictEqual(await oc2.start(), true);
    oc2.stop();
    assert.strictEqual(ca.calls, 1);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'tls', 'key.pem'), 'utf8'), keyBefore);
  });

  await t.test('a failing CA keeps the old certificate, logs a code and retries later', async () => {
    const ca = new FakeCa(certs, { fail: true });
    const logs = [];
    const later = Date.now() + 20 * 3600 * 1000;
    let changed = 0;
    const oc = new OwnCert({ config: makeConfig(base), ca, log: createLog((l) => logs.push(l)), now: () => later, retryMs: 3600000, onChange: () => { changed++; } });
    assert.strictEqual(await oc.start(), false);
    assert.strictEqual(changed, 1, 'the still-valid certificate is served');
    assert.ok(oc.timer, 'a retry is scheduled');
    oc.stop();
    assert.match(logs.join('\n'), /"what":"own-cert","err":"FAKE_CA"/);
  });

  await t.test('the relay gets its certificate over port 80 at start and serves health with it', async () => {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-owncert2-'));
    const config = makeConfig({ ...base, stateDir: dir2, adminSocket: null, listen: { host: '127.0.0.1', port: PORT, httpPort: HTTP_PORT } });
    const ca = new FakeCa(certs, { httpPort: HTTP_PORT });
    const relay = createRelay(config, { log: createLog(() => {}), ca });
    try {
      await relay.start();
      assert.deepStrictEqual(ca.checked, [true]);
      const h = await H.relayGet(PORT, certs.ca, '/v1/health');
      assert.strictEqual(h.status, 200);
    } finally {
      await relay.stop();
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });

  await t.test('a configured certificate is used as is and reloaded on request', async () => {
    const config = makeConfig({ domain: H.DOMAIN, stateDir: dir, tls: { certFile: certs.leaves.relay.certFile, keyFile: certs.leaves.relay.keyFile } });
    let changed = 0;
    const oc = new OwnCert({ config, log: createLog(() => {}), onChange: () => { changed++; } });
    assert.strictEqual(oc.ca, null, 'no CA is made');
    assert.strictEqual(await oc.start(), true);
    assert.strictEqual(await oc.reload(), true);
    assert.strictEqual(changed, 1, 'unchanged files are not loaded again');
    oc.stop();
  });

  await t.test('file mode refuses a certificate that is expired or not yet valid, and logs it once', async () => {
    const config = makeConfig({ domain: H.DOMAIN, stateDir: dir, tls: { certFile: certs.leaves.relay.certFile, keyFile: certs.leaves.relay.keyFile } });
    const lines = [];
    let clock = Date.now() + 400 * 86400000;
    let changed = 0;
    const oc = new OwnCert({ config, log: createLog((l) => lines.push(l)), onChange: () => { changed++; }, now: () => clock });
    assert.strictEqual(await oc.start(), false);
    assert.strictEqual(await oc.reload(), false);
    clock = Date.now() - 400 * 86400000;
    assert.strictEqual(await oc.reload(), false);
    assert.strictEqual(changed, 0, 'not loaded');
    assert.strictEqual(lines.filter((l) => l.includes('not valid now')).length, 1, 'logged once');
    clock = Date.now();
    assert.strictEqual(await oc.reload(), true);
    assert.strictEqual(changed, 1);
    oc.stop();
  });

  await t.test('file mode on other ports: the relay serves new files once they change, and keeps the old on a bad pair', async () => {
    const two = H.testCerts([]);
    const extra = require('./helpers/certs').makeCerts([{ name: 'relay', sans: [`DNS:${H.RELAY_HOST}`] }]);
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-filemode-'));
    const certFile = path.join(dir3, 'cert.pem');
    const keyFile = path.join(dir3, 'key.pem');
    fs.writeFileSync(certFile, two.leaves.relay.cert);
    fs.writeFileSync(keyFile, two.leaves.relay.key);
    const config = makeConfig({ domain: H.DOMAIN, stateDir: dir3, adminSocket: null, publicPort: 443,
      listen: { host: '127.0.0.1', port: 9435, httpPort: 0 }, tls: { certFile, keyFile, watchMs: 100 } });
    const relay = createRelay(config, { log: createLog(() => {}) });
    const serial = (ca) => new Promise((resolve) => {
      const s = require('node:tls').connect({ host: '127.0.0.1', port: 9435, servername: H.RELAY_HOST, ca });
      s.on('secureConnect', () => { resolve(s.getPeerCertificate().serialNumber); s.destroy(); });
      s.on('error', () => resolve(null));
    });
    try {
      await relay.start();
      assert.strictEqual(relay.http80.listening, false, 'no port 80 in file mode with httpPort 0');
      const first = await serial(two.ca);
      assert.ok(first);
      assert.strictEqual((await H.relayGet(9435, two.ca, '/v1/health')).status, 200);
      assert.strictEqual(relay.admin({ cmd: 'status' }).publicPort, 443);
      const cfgFile = path.join(dir3, 'config.json');
      fs.writeFileSync(cfgFile, JSON.stringify({ domain: H.DOMAIN, stateDir: dir3, listen: { host: '127.0.0.1', port: 9435, httpPort: 0 }, tls: { certFile, keyFile } }));
      const code = await new Promise((resolve) => {
        require('node:child_process').execFile(process.execPath, [path.join(__dirname, '..', 'src', 'healthcheck.js')],
          { env: { ...process.env, HUBPIPE_CONFIG: cfgFile }, timeout: 10000 }, (err) => resolve(err ? err.code : 0));
      });
      assert.strictEqual(code, 0, 'health check passes');
      fs.writeFileSync(certFile, extra.leaves.relay.cert);
      await H.sleep(1500);
      assert.strictEqual(await serial(two.ca), first);
      fs.writeFileSync(keyFile, extra.leaves.relay.key);
      assert.ok(await H.until(async () => (await serial(extra.ca)) !== null, 5000));
      assert.notStrictEqual(await serial(extra.ca), first);
    } finally {
      await relay.stop();
      fs.rmSync(dir3, { recursive: true, force: true });
      two.cleanup();
      extra.cleanup();
    }
  });
});
