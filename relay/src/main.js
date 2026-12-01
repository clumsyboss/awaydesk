'use strict';
const fs = require('node:fs');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const { State } = require('./state');
const { createLog, errCode } = require('./log');
const { Buckets, Counters, AddrGate, DailyBytes, DayTop } = require('./limits');
const { PassRefusals } = require('./pass');
const { createData, refuse, limitKey, blockKey, normalAddr } = require('./data');
const { createControl } = require('./control');
const { createFront } = require('./front');
const { OwnCert } = require('./owncert');
const { PCID_RE } = require('./ids');

const VERSION = require('../package.json').version;
const NOTICE_EVERY_MS = 10000;
const RETENTION_CHECK_MS = 10 * 60 * 1000;
const PASS_ONLY = "this relay admits PCs by the issuer's pass";

function isLoopback(host) {
  const a = normalAddr(host || '');
  return a === '::1' || a === 'localhost' || /^127\./.test(a);
}

function createRelay(config, { log = createLog(), ca } = {}) {
  const L = config.limits;
  const relay = {
    config, log, version: VERSION,
    state: new State(config.stateFile, { days: config.admission === 'pass' }),
    sessions: new Map(),
    tokens: new Map(),
    conns: new Set(),
    active: new Map(),
    streamsPc: new Counters(),
    streamsAddr: new Counters(),
    ratePc: new Buckets(L.ratePerPc),
    rateAddr: new Buckets(L.ratePerAddr),
    daily: new DailyBytes(L.bytesPerDay),
    sweepers: [],
    counts: { phones: 0, refused: 0, unknownName: 0, helloFailed: 0 },
    ready: false,
    haveCert: false,
    startedAt: 0,
    passRefusals: null,
    top: null,
    retention: null,
  };
  const byPass = config.admission === 'pass';
  if (byPass) {
    relay.passRefusals = new PassRefusals();
    relay.top = new DayTop();
  }
  relay.passRefused = (cause) => {
    relay.passRefusals.add(cause);
    log.limit(`pass-denied-${cause}`);
  };
  let heldLoggedDay = null;
  relay.runRetention = (force = false) => {
    const r = relay.state.retention({ force, keep: (pcid) => relay.sessions.has(pcid) });
    const day = new Date().toISOString().slice(0, 10);
    relay.retention = { day, ...r };
    if (r.held && heldLoggedDay !== day) {
      heldLoggedDay = day;
      log('retention-held', { count: r.count });
    } else if (!r.held && r.count) {
      log('retention', { count: r.count });
    }
    return r;
  };
  relay.sweepers.push(relay.ratePc, relay.rateAddr);
  let stream = 0;
  relay.nextStream = () => { stream = (stream + 1) >>> 0; return stream; };
  relay.send = (session, msg) => {
    if (session.ws.readyState === session.ws.OPEN) session.ws.send(JSON.stringify(msg));
  };
  relay.notice = (pcid, code) => {
    if (relay.top) relay.top.notice(pcid);
    const s = relay.sessions.get(pcid);
    if (!s) return;
    const t = Date.now();
    if (t - (s.noticeAt.get(code) || 0) < NOTICE_EVERY_MS) return;
    s.noticeAt.set(code, t);
    relay.send(s, { t: 'notice', code });
  };
  relay.addActive = (pcid, pair) => {
    if (!relay.active.has(pcid)) relay.active.set(pcid, new Set());
    relay.active.get(pcid).add(pair);
  };
  relay.removeActive = (pcid, pair) => {
    const set = relay.active.get(pcid);
    if (!set) return;
    set.delete(pair);
    if (!set.size) relay.active.delete(pcid);
  };
  const cutPhones = (pcid) => {
    for (const p of relay.active.get(pcid) || []) { p.phone.destroy(); p.data.destroy(); }
  };
  relay.cutPhones = cutPhones;

  relay.https = https.createServer({ minVersion: 'TLSv1.2', handshakeTimeout: 10000 }, (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true }));

      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found\n');
  });
  relay.https.headersTimeout = 10000;
  relay.https.requestTimeout = 30000;
  relay.https.keepAliveTimeout = 5000;
  relay.https.on('tlsClientError', (err, socket) => socket.destroy());
  relay.https.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (req.url === '/v1/control') return relay.control.handleUpgrade(req, socket, head);
    if (req.url === '/v1/data') return relay.data.handleUpgrade(req, socket, head);
    return refuse(socket, 404, 'Not Found');
  });

  relay.data = createData(relay);
  relay.control = createControl(relay);
  const front = createFront(relay);
  relay.proved = (socket) => front.proved(socket);

  const owncert = new OwnCert({
    config, ca, log,
    onChange: ({ key, cert }) => {
      relay.https.setSecureContext({ key, cert, minVersion: 'TLSv1.2' });
      relay.haveCert = true;
    },
  });
  relay.owncert = owncert;

  const http80 = http.createServer((req, res) => {
    const m = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]+)$/.exec(req.url || '');
    const answer = req.method === 'GET' && m ? owncert.challenge(m[1]) : null;
    if (answer) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(answer);
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found\n');
    }
  });
  http80.headersTimeout = 10000;
  http80.requestTimeout = 15000;
  http80.maxConnections = L.httpConnections;
  const http80Gate = new AddrGate({
    perAddr: L.httpConnsPerAddr, perBlock: L.httpConnsPerBlock, rateAddr: L.newConnsPerAddr, rateBlock: L.newConnsPerBlock,
  });
  relay.http80Gate = http80Gate;
  relay.sweepers.push(http80Gate);
  const http80Local = isLoopback(config.listen.httpHost);
  http80.on('connection', (socket) => {
    let release = () => {};
    if (!http80Local) {
      const key = limitKey(socket.remoteAddress);
      const block = blockKey(socket.remoteAddress);
      const hit = http80Gate.admit(key, block);
      if (hit) {
        log.limit(`http-${hit}`);
        socket.destroy();
        return;
      }
      release = () => http80Gate.release(key, block);
    }
    const timer = setTimeout(() => socket.destroy(), L.requestMs);
    socket.once('close', () => { clearTimeout(timer); release(); });
  });

  let stateLoaded = false;
  let stateFrozen = false;
  const admin = net.createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('error', () => sock.destroy());
    sock.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 1024) { sock.destroy(); return; }
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      let reply;
      if (!stateLoaded) reply = { ok: false, err: 'starting' };
      else if (stateFrozen) reply = { ok: false, err: 'stopping' };
      else try { reply = relay.admin(JSON.parse(buf.slice(0, nl))); } catch (err) { reply = { ok: false, err: errCode(err) }; }
      sock.end(JSON.stringify(reply) + '\n');
    });
  });

  relay.admin = (req) => {
    const pcid = req && req.pcid;
    const needPc = ['block', 'unblock', 'forget'].includes(req && req.cmd);
    if (needPc && !(typeof pcid === 'string' && PCID_RE.test(pcid))) return { ok: false, err: 'bad-pcid' };
    if (byPass) {
      const r = passAdmin(req);
      if (r) return r;
    }
    switch (req && req.cmd) {
      case 'enrol': {
        const code = relay.state.newEnrol();
        return { ok: true, code };
      }
      case 'list':
        return {
          ok: true,
          pcs: relay.state.list().map((r) => ({
            pcid: r.pcid, online: relay.sessions.has(r.pcid), created: r.created, lastSeen: r.lastSeen, blocked: r.blocked,
          })),
        };
      case 'block': {
        if (!relay.state.setBlocked(pcid, true)) return { ok: false, err: 'unknown-pc' };
        relay.control.kick(pcid, { t: 'denied', code: 'blocked' });
        cutPhones(pcid);
        log('pc-blocked', { pc: pcid.slice(0, 6) });
        return { ok: true };
      }
      case 'unblock':
        if (!relay.state.setBlocked(pcid, false)) return { ok: false, err: 'unknown-pc' };
        log('pc-unblocked', { pc: pcid.slice(0, 6) });
        return { ok: true };
      case 'forget': {
        if (!relay.state.forget(pcid)) return { ok: false, err: 'unknown-pc' };
        relay.control.kick(pcid, { t: 'denied', code: 'unknown-pc' });
        cutPhones(pcid);
        log('pc-forgotten', { pc: pcid.slice(0, 6) });
        return { ok: true };
      }
      case 'status-v1':
        if (!byPass) return { ok: false, err: 'unknown-command' };
      case 'status': {
        let phones = 0;
        for (const set of relay.active.values()) phones += set.size;
        let idle = 0;
        for (const s of relay.sessions.values()) idle += s.idle.length;
        return {
          ok: true, v: VERSION, port: config.listen.port, publicPort: config.publicPort, uptime: Math.round((Date.now() - relay.startedAt) / 1000),
          connections: relay.conns.size, sessions: relay.sessions.size, controlSockets: relay.control.openCount,
          phones, idleData: idle, counts: { ...relay.counts },
        };
      }
      default:
        return { ok: false, err: 'unknown-command' };
    }
  };

  function passAdmin(req) {
    switch (req && req.cmd) {
      case 'enrol': return { ok: false, err: PASS_ONLY };
      case 'top': return { ok: true, day: new Date().toISOString().slice(0, 10), pcs: relay.top.list() };
      case 'retention': return { ok: true, ...relay.runRetention(req.force === true) };
      case 'status': {
        const r = relay.admin({ ...req, cmd: 'status-v1' });
        return { ...r, passRefused: relay.passRefusals.lastHour(), retention: relay.retention };
      }
      default: return null;
    }
  }

  const listen = (server, ...args) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(...args, () => {
      server.removeListener('error', reject);
      server.on('error', (err) => log('error', { what: 'listener', err: errCode(err) }));
      resolve();
    });
  });

  let sweepTimer = null;
  let retentionTimer = null;
  relay.start = async () => {
    relay.startedAt = Date.now();
    if (config.adminSocket) {
      if (!config.adminSocket.startsWith('\\\\')) {
        try { if (fs.statSync(config.adminSocket).isSocket()) fs.unlinkSync(config.adminSocket); } catch {  }
      }
      await listen(admin, config.adminSocket);
      if (!config.adminSocket.startsWith('\\\\')) fs.chmodSync(config.adminSocket, 0o600);
    }
    relay.state.load();
    relay.state.save();
    if (byPass) {
      relay.runRetention();
      retentionTimer = setInterval(() => {
        if (relay.retention && relay.retention.day === new Date().toISOString().slice(0, 10)) return;
        try { relay.runRetention(); } catch (err) { log('error', { what: 'retention', err: errCode(err) }); }
      }, RETENTION_CHECK_MS);
      retentionTimer.unref();
    }
    stateLoaded = true;
    await listen(front.server, config.listen.port, config.listen.host);
    if (config.listen.httpPort) await listen(http80, config.listen.httpPort, config.listen.httpHost);
    await owncert.start();
    sweepTimer = setInterval(() => relay.sweepers.forEach((b) => b.sweep()), 5000);
    sweepTimer.unref();
    relay.ready = true;
    log('start', { v: VERSION });
  };

  let stopping = null;
  relay.stop = () => {
    if (stopping) return stopping;
    stopping = (async () => {
      relay.ready = false;
      relay.stopping = true;
      clearInterval(sweepTimer);
      clearInterval(retentionTimer);
      owncert.stop();
      front.server.close();
      http80.close();
      relay.control.closeAll();
      for (const s of [...relay.sessions.values()]) relay.control.endSession(s);
      const until = Date.now() + 2000;
      while (relay.control.openCount > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      relay.control.terminateAll();
      for (const s of relay.conns) s.destroy();
      http80.closeAllConnections();
      relay.https.close();
      stateFrozen = true;
      relay.state.freeze();
      admin.close();
      log('stop', {});
    })();
    return stopping;
  };

  relay.front = front;
  relay.http80 = http80;
  return relay;
}

const CONNECTION_CODES = new Set([
  'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNABORTED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EPROTO',
  'ERR_STREAM_PREMATURE_CLOSE', 'ERR_TLS_HANDSHAKE_TIMEOUT',
]);
function isConnectionError(err) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  return CONNECTION_CODES.has(code) || code.startsWith('ERR_SSL_');
}
function lastDefence(log, bye, now = Date.now) {
  let loggedAt = -Infinity;
  let unlogged = 0;
  return (err) => {
    if (isConnectionError(err)) {
      unlogged++;
      if (now() - loggedAt >= 60000) {
        log('error', { what: 'uncaught-connection', err: errCode(err), count: unlogged });
        loggedAt = now();
        unlogged = 0;
      }
      return;
    }
    log('error', { what: 'uncaught', err: errCode(err) });
    bye(1);
  };
}

async function runMain(config) {
  const log = createLog();
  const relay = createRelay(config, { log });
  const bye = (code) => {
    const hard = setTimeout(() => process.exit(code), 10000);
    hard.unref();
    relay.stop().then(() => process.exit(code), () => process.exit(code));
  };
  process.on('SIGTERM', () => bye(0));
  process.on('SIGINT', () => bye(0));
  process.on('SIGHUP', () => { relay.owncert.reload(); });
  process.on('uncaughtException', lastDefence(log, bye));
  try {
    await relay.start();
  } catch (err) {
    log('error', { what: 'start', err: errCode(err) });
    await relay.stop();
    process.exit(1);
  }
  return relay;
}

module.exports = { createRelay, runMain, lastDefence, isConnectionError, VERSION };
