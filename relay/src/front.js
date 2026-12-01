'use strict';
const net = require('node:net');
const { readClientHello } = require('./hello');
const { sha256Hex, hexEqual } = require('./ids');
const { normalAddr, limitKey, blockKey } = require('./data');
const { AddrGate } = require('./limits');

const LABEL_PART = /^[a-z2-7]{26}$/;
const PCID_PART = /^[a-z2-7]{20}$/;

function pcHostParts(name, domain) {
  const suffix = `.${domain}`;
  if (!name || !name.endsWith(suffix)) return null;
  const parts = name.slice(0, -suffix.length).split('.');
  if (parts.length !== 2 || !LABEL_PART.test(parts[0]) || !PCID_PART.test(parts[1])) return null;
  return { label: parts[0], pcid: parts[1] };
}

function createFront(relay) {
  const { config, state, log } = relay;
  const L = config.limits;

  const unproven = new AddrGate({
    perAddr: L.connsPerAddr, perBlock: L.connsPerBlock, rateAddr: L.newConnsPerAddr, rateBlock: L.newConnsPerBlock,
  });
  relay.unproven = unproven;
  relay.sweepers.push(unproven);
  const waiting = new Map();
  const peerKey = (s) => `${s.localAddress}|${s.localPort}|${s.remoteAddress}|${s.remotePort}`;

  const server = net.createServer({ allowHalfOpen: false }, (socket) => {
    if (relay.conns.size >= L.maxConnections) {
      log.limit('connections');
      socket.destroy();
      return;
    }
    const key = limitKey(normalAddr(socket.remoteAddress));
    const block = blockKey(socket.remoteAddress);
    const hit = unproven.admit(key, block);
    if (hit) {
      log.limit(hit);
      socket.destroy();
      return;
    }
    relay.conns.add(socket);
    let counted = true;
    socket.hubpipeProved = () => {
      if (!counted) return;
      counted = false;
      unproven.release(key, block);
    };
    socket.on('close', () => { relay.conns.delete(socket); socket.hubpipeProved(); });
    socket.on('error', () => socket.destroy());
    readClientHello(socket, { maxBytes: L.helloBytes, timeoutMs: L.helloMs })
      .then(({ serverName, bytes }) => route(socket, serverName, bytes))
      .catch(() => { relay.counts.helloFailed++; socket.destroy(); });
  });

  function route(socket, serverName, bytes) {
    if (socket.destroyed) return;
    if (serverName === config.relayHost) {
      if (!relay.ready || !relay.haveCert) { socket.destroy(); return; }
      const k = peerKey(socket);
      const timer = setTimeout(() => socket.destroy(), L.requestMs);
      waiting.set(k, { socket, timer });
      socket.once('close', () => {
        clearTimeout(timer);
        if (waiting.has(k) && waiting.get(k).socket === socket) waiting.delete(k);
      });
      socket.unshift(bytes);
      relay.https.emit('connection', socket);
      return;
    }
    const parts = pcHostParts(serverName, config.domain);
    if (!parts) { relay.counts.unknownName++; socket.destroy(); return; }
    phone(socket, parts, bytes);
  }

  function phone(socket, { label, pcid }, bytes) {
    const record = state.get(pcid);
    if (!record || record.blocked) { relay.counts.refused++; socket.destroy(); return; }
    if (!hexEqual(sha256Hex(label), record.labelHash)) { relay.counts.refused++; socket.destroy(); return; }
    const session = relay.sessions.get(pcid);
    if (!session || session.ended) { relay.counts.refused++; socket.destroy(); return; }

    const addr = normalAddr(socket.remoteAddress);
    const key = limitKey(addr);
    if (relay.streamsAddr.get(key) >= L.streamsPerAddr) return limited(socket, null, 'limit-addr-streams');
    if (!relay.rateAddr.take(key)) return limited(socket, null, 'limit-addr-rate');
    if (relay.streamsPc.get(pcid) >= L.streamsPerPc) return limited(socket, pcid, 'limit-streams');
    if (!relay.ratePc.take(pcid)) return limited(socket, pcid, 'limit-rate');
    if (relay.daily.over(pcid)) return limited(socket, pcid, 'limit-bytes');

    relay.streamsPc.inc(pcid);
    relay.streamsAddr.inc(key);
    socket.hubpipeProved();
    let counted = true;
    const release = () => {
      if (!counted) return;
      counted = false;
      relay.streamsPc.dec(pcid);
      relay.streamsAddr.dec(key);
    };
    socket.setKeepAlive(true, 60000);
    relay.counts.phones++;
    if (relay.top) relay.top.phone(pcid);
    relay.data.connectPhone(session, socket, bytes, addr, socket.remotePort || 0, release)
      .catch(() => { socket.destroy(); release(); });
  }

  function limited(socket, pcid, code) {
    socket.destroy();
    if (pcid) relay.notice(pcid, code);
    log.limit(code, pcid);
  }

  function proved(tlsSocket) {
    const k = peerKey(tlsSocket);
    const w = waiting.get(k);
    if (!w) return;
    waiting.delete(k);
    clearTimeout(w.timer);
    w.socket.hubpipeProved();
    w.socket.setKeepAlive(true, 30000);
  }

  return { server, pcHostParts, proved, waiting };
}

module.exports = { createFront, pcHostParts };
