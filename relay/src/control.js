'use strict';
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const { Buckets } = require('./limits');
const { limitKey } = require('./data');
const { PCID_RE, HEX64_RE, pcidOf, fromB64url, verifySignIn, randomHex } = require('./ids');
const { checkPass, passKeyObjects } = require('./pass');

function createControl(relay) {
  const { config, state, log } = relay;
  const wss = new WebSocketServer({
    noServer: true, maxPayload: 4096, clientTracking: false, perMessageDeflate: false,
  });
  const perMinute = config.limits.signInPerMinute;
  const signIns = new Buckets({ perSecond: perMinute / 60, burst: perMinute });
  relay.sweepers.push(signIns);
  const labelChanges = new Buckets(config.limits.labelChanges);
  relay.sweepers.push(labelChanges);
  const open = new Set();
  const byPass = config.admission === 'pass';
  const passKeys = byPass ? passKeyObjects(config.issuerPassKeys) : [];

  function handleUpgrade(req, socket, head) {
    socket.on('error', () => socket.destroy());
    if (!signIns.take(limitKey(socket.remoteAddress))) {
      log.limit('signin-rate');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => { relay.proved(socket); onConnection(ws); });
  }

  function end(ws, code, msg) {
    try {
      if (msg && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      ws.close(code);
    } catch {  }
    setTimeout(() => ws.terminate(), 2000).unref();
  }

  function onConnection(ws) {
    open.add(ws);
    let stage = 'hello';
    let hello = null;
    let nonce = null;
    let session = null;
    let lastFrame = Date.now();
    let pinger = null;
    const signInTimer = setTimeout(() => { if (stage !== 'ready') { stage = 'closed'; end(ws, 4008); } }, config.session.signInMs);
    const deny = (code, extra) => { stage = 'closed'; end(ws, 4003, { t: 'denied', code, ...extra }); };
    const violation = () => { stage = 'closed'; end(ws, 1008); };

    ws.on('error', () => ws.terminate());
    ws.on('ping', () => { lastFrame = Date.now(); });
    ws.on('pong', () => { lastFrame = Date.now(); });
    ws.on('close', () => {
      open.delete(ws);
      clearTimeout(signInTimer);
      clearInterval(pinger);
      if (session) endSession(session);
    });

    ws.on('message', (data, isBinary) => {
      lastFrame = Date.now();
      if (stage === 'closed') return;
      if (relay.stopping) return;
      let msg;
      try {
        if (isBinary) throw new Error('binary');
        msg = JSON.parse(String(data));
      } catch {
        return violation();
      }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string') return violation();
      if (stage === 'hello') return onHello(msg);
      if (stage === 'prove') return onProve(msg);
      if (stage === 'ready') return onReady(msg);
      return undefined;
    });

    function onHello(msg) {
      if (msg.t !== 'hello') return violation();
      if (msg.v !== 1) return deny('version');
      if (relay.sessions.size >= config.limits.maxSessions && !relay.sessions.has(msg.pcid)) {
        return deny('busy', { retry: 60 });
      }
      const pub = fromB64url(msg.pub);
      if (typeof msg.pcid !== 'string' || !PCID_RE.test(msg.pcid) || !pub || pub.length !== 32 || pcidOf(pub) !== msg.pcid) {
        return deny('bad-proof');
      }
      const record = state.get(msg.pcid);
      if (record && record.blocked) return deny('blocked');
      const got = {};
      if (byPass) {
        const cause = checkPass(msg, { keys: passKeys, domain: config.domain, pcid: msg.pcid, pub: msg.pub, now: Date.now() }, got);
        if (cause) {
          relay.passRefused(cause);
          return deny('pass');
        }
      }
      if (record && record.pub !== msg.pub) return deny('bad-proof');
      if (!byPass && !record && !state.enrolValid(msg.enrol)) return deny('unknown-pc');
      if (typeof msg.labelHash !== 'string' || !HEX64_RE.test(msg.labelHash)) return violation();
      hello = {
        pcid: msg.pcid, pub: msg.pub, pubRaw: pub, labelHash: msg.labelHash,
        enrol: record || byPass ? null : msg.enrol, client: typeof msg.client === 'string' ? msg.client : '',
        passExp: got.exp,
      };
      nonce = crypto.randomBytes(32).toString('base64url');
      stage = 'prove';
      ws.send(JSON.stringify({ t: 'challenge', nonce }));
      return undefined;
    }

    function onProve(msg) {
      if (msg.t !== 'prove') return violation();
      const sig = fromB64url(msg.sig);
      if (!sig || sig.length !== 64 || !verifySignIn(hello.pubRaw, config.relayHost, hello.pcid, nonce, sig)) {
        return deny('bad-proof');
      }
      const record = state.get(hello.pcid);
      if (record && record.blocked) return deny('blocked');
      if (record && record.pub !== hello.pub) return deny('bad-proof');
      if (!byPass && !record && !state.useEnrol(hello.enrol)) return deny('unknown-pc');
      const labelChanged = !!record && record.labelHash !== hello.labelHash;
      state.signedIn(hello.pcid, hello.pub, hello.labelHash);
      if (labelChanged) {
        labelChanges.take(hello.pcid);
        relay.cutPhones(hello.pcid);
      }

      const old = relay.sessions.get(hello.pcid);
      if (old) {
        endSession(old);
        end(old.ws, 4001, { t: 'replaced' });
      }
      const dataToken = randomHex(32);
      session = {
        id: randomHex(8), pcid: hello.pcid, ws, tokenKey: relay.data.tokenKey(dataToken),
        pool: config.session.pool, idle: [], waiters: [], ended: false, noticeAt: new Map(),
      };
      relay.sessions.set(session.pcid, session);
      relay.tokens.set(session.tokenKey, session);
      clearTimeout(signInTimer);
      stage = 'ready';
      ws.send(JSON.stringify({
        t: 'ready', session: session.id, dataToken, host: `${session.pcid}.${config.domain}`,
        pool: config.session.pool, maxStreams: config.limits.streamsPerPc, pingEvery: config.session.pingEvery,
      }));
      log('pc-online', { pc: session.pcid.slice(0, 6), session: session.id, client: hello.client });
      lastFrame = Date.now();
      pinger = setInterval(() => {
        if (Date.now() - lastFrame > config.session.deadAfterMs) { ws.terminate(); return; }
        if (hello.passExp !== undefined && !session.ended && Date.now() >= hello.passExp) {
          stage = 'closed';
          clearInterval(pinger);
          endSession(session);
          relay.cutPhones(session.pcid);
          end(ws, 1001, { t: 'notice', code: 'pass' });
          return;
        }
        try { ws.ping(); } catch {  }
      }, config.session.pingEvery * 1000);
      pinger.unref();
      return undefined;
    }

    function onReady(msg) {
      if (session.ended) return undefined;
      if (msg.t === 'label') {
        if (typeof msg.labelHash !== 'string' || !HEX64_RE.test(msg.labelHash)) return violation();
        const before = state.get(session.pcid);
        if (before && before.labelHash === msg.labelHash) return undefined;
        if (!labelChanges.take(session.pcid)) {
          log.limit('limit-label', session.pcid);
          relay.notice(session.pcid, 'limit-label');
          return undefined;
        }
        state.setLabel(session.pcid, msg.labelHash);
        relay.cutPhones(session.pcid);
      } else if (msg.t === 'bye') {
        stage = 'closed';
        end(ws, 1000);
      } else if (msg.t === 'forget') {
        stage = 'closed';
        const r = state.get(session.pcid);
        if (!(byPass && r && r.blocked)) state.forget(session.pcid);
        end(ws, 1000);
      }
      return undefined;
    }
  }

  function endSession(session) {
    if (session.ended) return;
    session.ended = true;
    if (relay.sessions.get(session.pcid) === session) relay.sessions.delete(session.pcid);
    relay.tokens.delete(session.tokenKey);
    relay.data.closeIdle(session);
    state.touch(session.pcid);
    log('pc-offline', { pc: session.pcid.slice(0, 6), session: session.id });
  }

  function kick(pcid, msg) {
    const s = relay.sessions.get(pcid);
    if (!s) return false;
    endSession(s);
    end(s.ws, 4003, msg);
    return true;
  }

  function closeAll() {
    for (const ws of open) {
      try { ws.close(1001); } catch {  }
    }
  }
  function terminateAll() { for (const ws of open) ws.terminate(); }

  return { handleUpgrade, kick, closeAll, terminateAll, endSession, get openCount() { return open.size; } };
}

module.exports = { createControl };
