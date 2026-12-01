'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { errCode } = require('./log');

const MAX_TIMER = 2 ** 31 - 1;
const TOKEN_RE = /^[A-Za-z0-9_-]{1,256}$/;

function writePrivate(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readIf(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function inspect(certPem, keyPem, host) {
  try {
    const x = new crypto.X509Certificate(certPem);
    if (!x.checkHost(host)) return null;
    if (!x.checkPrivateKey(crypto.createPrivateKey(keyPem))) return null;
    const from = Date.parse(x.validFrom);
    const to = Date.parse(x.validTo);
    if (!(to > from)) return null;
    return { from, to, renewAt: from + ((to - from) * 2) / 3 };
  } catch {
    return null;
  }
}

class AcmeCa {
  constructor({ directoryUrl, accountKeyFile, email }) {
    this.directoryUrl = directoryUrl;
    this.accountKeyFile = accountKeyFile;
    this.email = email;
  }

  async issue({ host, keyPem, challenges }) {
    const acme = require('acme-client');
    let accountKey = readIf(this.accountKeyFile);
    if (!accountKey) {
      accountKey = String(await acme.crypto.createPrivateEcdsaKey('P-256'));
      writePrivate(this.accountKeyFile, accountKey);
    }
    const client = new acme.Client({ directoryUrl: this.directoryUrl, accountKey });
    const [, csr] = await acme.crypto.createCsr({ commonName: host, altNames: [host] }, keyPem);
    return client.auto({
      csr,
      email: this.email || undefined,
      termsOfServiceAgreed: true,
      challengePriority: ['http-01'],
      challengeCreateFn: async (authz, challenge, keyAuthorization) => {
        if (challenge.type !== 'http-01') throw new Error('only http-01');
        challenges.set(challenge.token, keyAuthorization);
      },
      challengeRemoveFn: async (authz, challenge) => { challenges.remove(challenge.token); },
    });
  }
}

class OwnCert {
  constructor({ config, ca, log, onChange, now = Date.now, retryMs = 3600000 }) {
    this.host = config.relayHost;
    this.static = config.tls && config.tls.certFile && config.tls.keyFile ? config.tls : null;
    this.dir = path.join(config.stateDir, 'tls');
    this.keyFile = path.join(this.dir, 'key.pem');
    this.certFile = path.join(this.dir, 'cert.pem');
    this.ca = ca || (this.static ? null : new AcmeCa({
      directoryUrl: config.acmeDirectory, accountKeyFile: path.join(this.dir, 'account.pem'), email: config.contactEmail,
    }));
    this.log = log;
    this.onChange = onChange;
    this.now = now;
    this.retryMs = retryMs;
    this.tokens = new Map();
    this.timer = null;
    this.current = null;
    this.stopped = false;
  }

  challenge(token) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
    return this.tokens.has(token) ? this.tokens.get(token) : null;
  }

  async start() {
    if (this.static) {
      const ok = await this.reload();
      this.watch();
      return ok;
    }
    const key = readIf(this.keyFile);
    const cert = readIf(this.certFile);
    const facts = key && cert ? inspect(cert, key, this.host) : null;
    if (facts && this.now() < facts.renewAt) {
      this.use({ key, cert, ...facts });
      return true;
    }
    if (facts && this.now() < facts.to) this.use({ key, cert, ...facts }, false);
    return this.renew();
  }

  watch() {
    const interval = this.static.watchMs || 30000;
    let pending = null;
    this.onFileChange = () => {
      clearTimeout(pending);
      pending = setTimeout(() => { if (!this.stopped) this.reload(); }, 1000);
      pending.unref();
    };
    for (const f of [this.static.certFile, this.static.keyFile]) {
      fs.watchFile(f, { interval, persistent: false }, this.onFileChange);
    }
  }

  async reload() {
    const keyFile = this.static ? this.static.keyFile : this.keyFile;
    const certFile = this.static ? this.static.certFile : this.certFile;
    let key = null;
    let cert = null;
    try { key = readIf(keyFile); cert = readIf(certFile); } catch {  }
    const facts = key && cert ? inspect(cert, key, this.host) : null;
    if (!facts) {
      this.log('error', { what: 'own-cert', err: 'unusable certificate files' });
      return false;
    }
    if (this.current && this.current.cert === cert && this.current.key === key) return true;
    const t = this.now();
    if (this.static && !(facts.from <= t && t < facts.to)) {
      if (this.refused !== cert) {
        this.refused = cert;
        this.log('error', { what: 'own-cert', err: 'certificate not valid now', notAfter: new Date(facts.to).toISOString() });
      }
      return false;
    }
    this.use({ key, cert, ...facts });
    this.log('own-cert', { what: 'loaded', notAfter: new Date(facts.to).toISOString() });
    return true;
  }

  async renew() {
    clearTimeout(this.timer);
    try {
      let key = readIf(this.keyFile);
      if (!key) {
        const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
        key = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
        writePrivate(this.keyFile, key);
      }
      const challenges = {
        set: (token, value) => { if (TOKEN_RE.test(token)) this.tokens.set(token, String(value)); },
        remove: (token) => { this.tokens.delete(token); },
      };
      const cert = String(await this.ca.issue({ host: this.host, keyPem: key, challenges }));
      const facts = inspect(cert, key, this.host);
      if (!facts) throw new Error('the CA returned an unusable certificate');
      writePrivate(this.certFile, cert);
      this.use({ key, cert, ...facts });
      this.log('own-cert', { what: 'renewed', notAfter: new Date(facts.to).toISOString() });
      return true;
    } catch (err) {
      this.log('error', { what: 'own-cert', err: errCode(err) });
      this.later(this.retryMs);
      return false;
    }
  }

  use(c, schedule = true) {
    this.current = c;
    if (this.onChange) this.onChange({ key: c.key, cert: c.cert });
    if (schedule && !this.static) this.later(c.renewAt - this.now());
  }

  later(ms) {
    clearTimeout(this.timer);
    if (this.stopped) return;
    const wait = Math.max(0, ms);
    this.timer = setTimeout(() => {
      if (wait > MAX_TIMER) this.later(wait - MAX_TIMER);
      else this.renew();
    }, Math.min(wait, MAX_TIMER));
    this.timer.unref();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.onFileChange) {
      for (const f of [this.static.certFile, this.static.keyFile]) fs.unwatchFile(f, this.onFileChange);
    }
  }
}

module.exports = { OwnCert, AcmeCa, inspect };
