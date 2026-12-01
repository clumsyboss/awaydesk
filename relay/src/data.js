'use strict';
const net = require('node:net');
const crypto = require('node:crypto');

const START_LEN = 28;
const ACK = 0x06;

function normalAddr(addr) {
  if (typeof addr !== 'string') return '';
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  return m ? m[1] : addr;
}

function ipv4Bytes(s) {
  const parts = s.split('.').map(Number);
  return Buffer.from(parts);
}

function ipv6Bytes(s) {
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!net.isIPv6(s)) throw new Error('not an IPv6 address');
  let v4 = null;
  if (s.includes('.')) {
    const last = s.lastIndexOf(':');
    v4 = s.slice(last + 1);
    s = `${s.slice(0, last + 1)}0:0`;
  }
  let groups;
  if (s.includes('::')) {
    const [head, tail] = s.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    groups = [...h, ...new Array(8 - h.length - t.length).fill('0'), ...t];
  } else {
    groups = s.split(':');
  }
  const buf = Buffer.alloc(16);
  groups.forEach((g, i) => buf.writeUInt16BE(parseInt(g, 16), i * 2));
  if (v4) ipv4Bytes(v4).copy(buf, 12);
  return buf;
}

function buildStart(addr, port, stream) {
  const a = normalAddr(addr);
  const frame = Buffer.alloc(START_LEN);
  frame.write('HPS1', 0, 'ascii');
  if (net.isIPv4(a)) {
    frame[4] = 0;
    frame.writeUInt16BE(0xffff, 18);
    ipv4Bytes(a).copy(frame, 20);
  } else {
    frame[4] = 1;
    ipv6Bytes(a).copy(frame, 8);
  }
  frame[5] = 0;
  frame.writeUInt16BE(port & 0xffff, 6);
  frame.writeUInt32BE(stream >>> 0, 24);
  return frame;
}

function limitKey(addr) {
  const a = normalAddr(addr);
  if (net.isIPv4(a)) return a;
  try { return `${ipv6Bytes(a).subarray(0, 8).toString('hex')}::/64`; } catch { return a; }
}

function blockKey(addr) {
  const a = normalAddr(addr);
  if (net.isIPv4(a)) return null;
  try { return `${ipv6Bytes(a).subarray(0, 6).toString('hex')}::/48`; } catch { return null; }
}

function tokenKey(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function refuse(socket, status, text) {
  try {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {  }
  setTimeout(() => socket.destroy(), 1000).unref();
}

function createData(relay) {
  const { config } = relay;

  function handleUpgrade(req, socket, head) {
    socket.on('error', () => socket.destroy());
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    if (req.method !== 'GET' || upgrade !== 'hubpipe-data') return refuse(socket, 426, 'Upgrade Required');
    const m = /^Bearer ([0-9a-f]{64})$/.exec(String(req.headers.authorization || ''));
    const session = m ? relay.tokens.get(tokenKey(m[1])) : null;
    if (!session || session.ended) return refuse(socket, 401, 'Unauthorized');
    if (session.idle.length >= session.pool + config.limits.idleExtra && session.waiters.length === 0) {
      return refuse(socket, 429, 'Too Many Requests');
    }
    if (head && head.length) return socket.destroy();
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: hubpipe-data\r\nConnection: Upgrade\r\n\r\n');
    relay.proved(socket);
    addIdle(session, socket);
  }

  function addIdle(session, socket) {
    const waiter = session.waiters.shift();
    if (waiter) { waiter(socket); return; }
    const onData = () => socket.destroy();
    const onClose = () => {
      const i = session.idle.indexOf(socket);
      if (i >= 0) session.idle.splice(i, 1);
    };
    socket.idleHandlers = { onData, onClose };
    socket.on('data', onData);
    socket.on('close', onClose);
    session.idle.push(socket);
  }

  function takeIdle(socket) {
    if (socket.idleHandlers) {
      socket.removeListener('data', socket.idleHandlers.onData);
      socket.removeListener('close', socket.idleHandlers.onClose);
      socket.idleHandlers = null;
    }
    socket.pause();
    return socket;
  }

  function nextConn(session, aborted) {
    const s = session.idle.shift();
    if (s) return Promise.resolve(takeIdle(s));
    if (session.ended) return Promise.resolve(null);
    return new Promise((resolve) => {
      let done = false;
      const waiter = (sock) => { if (done) return sock.destroy(); done = true; clearTimeout(timer); sock.pause(); resolve(sock); };
      const timer = setTimeout(() => {
        done = true;
        const i = session.waiters.indexOf(waiter);
        if (i >= 0) session.waiters.splice(i, 1);
        resolve(null);
      }, config.session.needWaitMs);
      waiter.cancel = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const i = session.waiters.indexOf(waiter);
        if (i >= 0) session.waiters.splice(i, 1);
        resolve(null);
      };
      session.waiters.push(waiter);
      aborted.cancel = waiter.cancel;
      relay.send(session, { t: 'need', n: 1 });
    });
  }

  function awaitAck(sock) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        sock.removeListener('data', onData);
        sock.removeListener('close', onClose);
        sock.pause();
        resolve(ok);
      };
      const onData = (chunk) => finish(chunk.length === 1 && chunk[0] === ACK);
      const onClose = () => finish(false);
      const timer = setTimeout(() => finish(false), config.session.startAckMs);
      sock.on('data', onData);
      sock.on('close', onClose);
      sock.resume();
    });
  }

  async function connectPhone(session, phone, bytes, addr, port, onEnd) {
    const aborted = { yes: false, cancel: null };
    const onPhoneGone = () => { aborted.yes = true; if (aborted.cancel) aborted.cancel(); };
    phone.on('close', onPhoneGone);
    phone.on('error', onPhoneGone);
    const stream = relay.nextStream();
    const frame = buildStart(addr, port, stream);
    let joined = null;
    for (let tries = 0; tries < config.session.startTries && !aborted.yes; tries++) {
      const sock = await nextConn(session, aborted);
      if (!sock) break;
      if (aborted.yes) { sock.destroy(); break; }
      sock.write(frame);
      const ok = await awaitAck(sock);
      if (ok && !aborted.yes) { joined = sock; break; }
      sock.destroy();
    }
    phone.removeListener('close', onPhoneGone);
    phone.removeListener('error', onPhoneGone);
    if (!joined) {
      phone.destroy();
      onEnd();
      return false;
    }
    join(session.pcid, phone, joined, bytes, onEnd);
    return true;
  }

  function join(pcid, phone, data, bytes, onEnd) {
    const pair = { phone, data };
    relay.addActive(pcid, pair);
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      relay.removeActive(pcid, pair);
      onEnd();
    };
    const closeOther = (other) => {
      if (other.destroyed) return;
      other.end();
      setTimeout(() => other.destroy(), 5000).unref();
    };
    phone.on('error', () => data.destroy());
    data.on('error', () => phone.destroy());
    phone.on('close', () => { closeOther(data); end(); });
    data.on('close', () => { closeOther(phone); end(); });
    if (config.limits.bytesPerDay > 0 || relay.top) {
      const count = (chunk) => {
        if (relay.top) relay.top.bytes(pcid, chunk.length);
        if (!relay.daily.add(pcid, chunk.length)) {
          relay.notice(pcid, 'limit-bytes');
          phone.destroy();
          data.destroy();
        }
      };
      phone.on('data', count);
      data.on('data', count);
    }
    data.write(bytes);
    phone.pipe(data);
    data.pipe(phone);
  }

  function closeIdle(session) {
    for (const s of session.idle.splice(0)) s.destroy();
    for (const w of session.waiters.splice(0)) if (w.cancel) w.cancel();
  }

  return { handleUpgrade, connectPhone, closeIdle, tokenKey };
}

module.exports = { createData, refuse, buildStart, ipv6Bytes, normalAddr, limitKey, blockKey, START_LEN, ACK, tokenKey };
