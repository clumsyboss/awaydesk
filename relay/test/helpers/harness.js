'use strict';
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const tls = require('node:tls');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { WebSocket, WebSocketServer } = require('ws');
const { makeConfig } = require('../../src/config');
const { createRelay } = require('../../src/main');
const { createLog } = require('../../src/log');
const { pcidOf, sha256Hex, signedString, base32 } = require('../../src/ids');
const { makeCerts } = require('./certs');
const { normalAddr, limitKey } = require('../../src/data');
const V = require('../vectors.json');

const DOMAIN = 'pipe.test';
const RELAY_HOST = `relay.${DOMAIN}`;
const lookup = (h, o, cb) => (o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4));

function identity(fromVectors = false) {
  const privateKey = fromVectors ? crypto.createPrivateKey(V.key.privateKeyPkcs8Pem) : crypto.generateKeyPairSync('ed25519').privateKey;
  const pubRaw = Buffer.from(crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url');
  return { privateKey, pubRaw, pub: pubRaw.toString('base64url'), pcid: pcidOf(pubRaw) };
}

function newLabel() { return base32(crypto.randomBytes(16)); }

function testCerts(pcids) {
  return makeCerts([
    { name: 'relay', sans: [`DNS:${RELAY_HOST}`] },
    ...pcids.map((p) => ({ name: `pc-${p}`, sans: [`DNS:*.${p}.${DOMAIN}`] })),
  ]);
}

async function startRelay({ port, httpPort, certs, session = {}, limits = {}, extra = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-test-relay-'));
  const adminSocket = process.platform === 'win32'
    ? `\\\\.\\pipe\\hubpipe-test-${crypto.randomBytes(6).toString('hex')}`
    : path.join(dir, 'admin.sock');
  const config = makeConfig({
    domain: DOMAIN, stateDir: dir, adminSocket,
    listen: { host: '127.0.0.1', port, httpPort },
    tls: { certFile: certs.leaves.relay.certFile, keyFile: certs.leaves.relay.keyFile },
    session: { signInMs: 2000, needWaitMs: 1000, startAckMs: 500, ...session },
    limits,
    ...extra,
  });
  const logs = [];
  const relay = createRelay(config, { log: createLog((line) => logs.push(line)) });
  const seen = new Set();
  const note = (s) => {
    const a = s.remoteAddress;
    if (a) for (const form of [a, normalAddr(a), limitKey(a)]) seen.add(form);
  };
  relay.front.server.prependListener('connection', note);
  relay.http80.prependListener('connection', note);
  await relay.start();
  return {
    relay, config, logs, dir, seen,
    stop: async () => { await relay.stop(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

function readN(sock, n, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => done(new Error('timeout')), timeoutMs);
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length >= n) {
        done(null);
      }
    };
    const onClose = () => done(new Error('closed'));
    function done(err) {
      clearTimeout(timer);
      sock.removeListener('data', onData);
      sock.removeListener('close', onClose);
      sock.pause();
      if (err) return reject(err);
      if (buf.length > n) sock.unshift(buf.subarray(n));
      return resolve(buf.subarray(0, n));
    }
    sock.on('data', onData);
    sock.on('close', onClose);
    sock.resume();
  });
}

class FakePC {
  constructor({ port, certs, id, label = newLabel(), enrol, answerStart = true, relayHost = RELAY_HOST }) {
    this.port = port;
    this.ca = certs.ca;
    this.id = id;
    this.label = label;
    this.enrol = enrol;
    this.answerStart = answerStart;
    this.relayHost = relayHost;
    this.msgs = [];
    this.starts = [];
    this.dataConns = new Set();
    this.closed = null;
    this.ready = null;
    const leaf = certs.leaves[`pc-${id.pcid}`];
    this.https = https.createServer({ key: leaf.key, cert: leaf.cert }, (req, res) => this.serve(req, res));
    this.wss = new WebSocketServer({ server: this.https });
    this.wss.on('connection', (ws) => ws.on('message', (m) => ws.send(`echo ${m}`)));
  }

  get host() { return `${this.label}.${this.id.pcid}.${DOMAIN}`; }

  serve(req, res) {
    if (req.url === '/hello') { res.end('hello from the pc'); return; }
    const dl = /^\/download\?n=(\d+)$/.exec(req.url);
    if (dl) {
      const n = Number(dl[1]);
      const chunk = crypto.createHash('sha256').update('x').digest().toString('hex').repeat(1024);
      res.writeHead(200, { 'content-length': n });
      let sent = 0;
      const pump = () => {
        while (sent < n) {
          const part = chunk.slice(0, Math.min(chunk.length, n - sent));
          sent += part.length;
          if (!res.write(part)) { res.once('drain', pump); return; }
        }
        res.end();
      };
      pump();
      return;
    }
    if (req.url === '/upload' && req.method === 'POST') {
      const h = crypto.createHash('sha256');
      let n = 0;
      req.on('data', (d) => { h.update(d); n += d.length; });
      req.on('end', () => res.end(JSON.stringify({ n, sha256: h.digest('hex') })));
      return;
    }
    res.statusCode = 404;
    res.end();
  }

  send(msg) { this.ws.send(JSON.stringify(msg)); }

  connect({ tamper } = {}) {
    return new Promise((resolve) => {
      const ws = new WebSocket(`wss://${this.relayHost}:${this.port}/v1/control`, { ca: this.ca, servername: this.relayHost, lookup, ...(this.wsOptions || {}) });
      this.ws = ws;
      let settled = false;
      const settle = (v) => { if (!settled) { settled = true; resolve(v); } };
      ws.on('open', () => {
        const hello = { t: 'hello', v: 1, pcid: this.id.pcid, pub: this.id.pub, labelHash: sha256Hex(this.label), client: 'fake-pc/1' };
        if (this.enrol) hello.enrol = this.enrol;
        ws.send(JSON.stringify(tamper && tamper.hello ? tamper.hello(hello) : hello));
      });
      ws.on('message', (m) => {
        const msg = JSON.parse(String(m));
        this.msgs.push(msg);
        if (msg.t === 'challenge') {
          this.lastNonce = msg.nonce;
          const sig = crypto.sign(null, Buffer.from(signedString(this.relayHost, this.id.pcid, msg.nonce)), this.id.privateKey).toString('base64url');
          const prove = { t: 'prove', sig };
          this.lastProve = prove;
          ws.send(JSON.stringify(tamper && tamper.prove ? tamper.prove(prove) : prove));
        } else if (msg.t === 'ready') {
          this.ready = msg;
          for (let i = 0; i < msg.pool; i++) this.openData();
          settle(msg);
        } else if (msg.t === 'need') {
          for (let i = 0; i < msg.n; i++) this.openData();
        } else if (msg.t === 'denied') {
          settle({ denied: true, code: msg.code, msg });
        }
      });
      ws.on('close', (code) => { this.closed = code; settle({ closeCode: code }); });
      ws.on('error', () => {});
    });
  }

  openData({ token = this.ready && this.ready.dataToken, upgrade = 'hubpipe-data' } = {}) {
    return new Promise((resolve) => {
      const sock = tls.connect({ host: '127.0.0.1', port: this.port, servername: this.relayHost, ca: this.ca });
      this.dataConns.add(sock);
      sock.on('close', () => this.dataConns.delete(sock));
      sock.on('error', () => resolve(0));
      sock.on('secureConnect', () => {
        sock.write(`GET /v1/data HTTP/1.1\r\nHost: ${this.relayHost}\r\nConnection: Upgrade\r\nUpgrade: ${upgrade}\r\nAuthorization: Bearer ${token}\r\n\r\n`);
      });
      let head = Buffer.alloc(0);
      const onHead = (d) => {
        head = Buffer.concat([head, d]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) return;
        sock.removeListener('data', onHead);
        sock.pause();
        const status = Number(/^HTTP\/1\.1 (\d+)/.exec(head.toString('latin1'))[1]);
        if (head.length > end + 4) sock.unshift(head.subarray(end + 4));
        resolve(status);
        if (status === 101) this.waitStart(sock);
        else sock.destroy();
      };
      sock.on('data', onHead);
    });
  }

  async waitStart(sock) {
    let frame;
    try { frame = await readN(sock, 28, 3600000); } catch { return; }
    const start = {
      magic: frame.subarray(0, 4).toString('latin1'), flags: frame[4],
      port: frame.readUInt16BE(6), addr: frame.subarray(8, 24), stream: frame.readUInt32BE(24),
    };
    this.starts.push(start);
    if (!this.answerStart) return;
    sock.write(Buffer.from([0x06]));
    if (this.ws && this.ws.readyState === WebSocket.OPEN && !this.noReplace) this.openData();
    this.https.emit('connection', sock);
    sock.resume();
  }

  close() {
    try { this.ws.terminate(); } catch {  }
    for (const s of this.dataConns) s.destroy();
    this.wss.close();
    this.https.close();
  }
}

function phoneRequest(port, host, ca, { method = 'GET', urlPath = '/hello', body = null, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, servername: host, ca, method, path: urlPath, headers: { host }, agent: false, timeout: timeoutMs }, (res) => {
      const h = crypto.createHash('sha256');
      let n = 0;
      const parts = [];
      res.on('data', (d) => { h.update(d); n += d.length; if (n < 100000) parts.push(d); });
      let done = false;
      const finish = (cut) => {
        if (done) return;
        done = true;
        resolve({ status: res.statusCode, n, cut, sha256: h.digest('hex'), body: Buffer.concat(parts).toString() });
      };
      res.on('end', () => finish(false));
      res.on('error', () => finish(true));
      res.on('close', () => finish(!res.complete));
    });
    req.on('socket', (s) => s.on('connect', () => { req.localPortSeen = s.localPort; }));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) {
      let i = 0;
      const step = 1 << 16;
      const write = () => {
        while (i < body.length) {
          const ok = req.write(body.subarray(i, i + step));
          i += step;
          if (!ok) { req.once('drain', write); return; }
        }
        req.end();
      };
      write();
    } else {
      req.end();
    }
  });
}

function rawConnect(port, bytes, { waitMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    const got = [];
    const t0 = Date.now();
    const timer = setTimeout(() => { sock.destroy(); resolve({ data: Buffer.concat(got), closed: false, ms: Date.now() - t0 }); }, waitMs);
    sock.on('connect', () => { if (bytes) sock.write(bytes); });
    sock.on('data', (d) => got.push(d));
    sock.on('error', () => {});
    sock.on('close', () => { clearTimeout(timer); resolve({ data: Buffer.concat(got), closed: true, ms: Date.now() - t0 }); });
  });
}

function tlsAttempt(port, host, ca, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const s = tls.connect({ host: '127.0.0.1', port, servername: host, ca, timeout: timeoutMs });
    s.on('secureConnect', () => { s.destroy(); resolve('ok'); });
    s.on('timeout', () => { s.destroy(); resolve('timeout'); });
    s.on('error', (e) => resolve(e.code || 'error'));
  });
}

function relayGet(port, ca, urlPath) {
  return new Promise((resolve, reject) => {
    https.get({ host: '127.0.0.1', port, servername: RELAY_HOST, ca, path: urlPath, headers: { host: RELAY_HOST }, agent: false }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: s }));
    }).on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(25); }
  return false;
}

module.exports = {
  DOMAIN, RELAY_HOST, lookup, identity, newLabel, testCerts, startRelay, FakePC, phoneRequest,
  rawConnect, tlsAttempt, relayGet, readN, sleep, until, V,
};
