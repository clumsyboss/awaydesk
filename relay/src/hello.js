'use strict';

const MAX_RECORD = 16384;
const HOST_RE = /^[a-z0-9.-]{1,253}$/;

class Cursor {
  constructor(buf) { this.buf = buf; this.pos = 0; }
  need(n) { if (this.pos + n > this.buf.length) throw new Error('malformed'); }
  u8() { this.need(1); return this.buf[this.pos++]; }
  u16() { this.need(2); const v = this.buf.readUInt16BE(this.pos); this.pos += 2; return v; }
  bytes(n) { this.need(n); const b = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return b; }
  get left() { return this.buf.length - this.pos; }
}

function parseClientHello(buf, maxBytes = 16384) {
  return new HelloReader(maxBytes).push(buf);
}

const MAX_RECORDS = 16;

class HelloReader {
  constructor(maxBytes = 16384) {
    this.maxBytes = maxBytes;
    this.buf = Buffer.alloc(0);
    this.len = 0;
    this.pos = 0;
    this.fragments = [];
    this.hsLength = 0;
    this.wanted = -1;
    this.work = 0;
  }

  get bytes() { return this.buf.subarray(0, this.len); }

  push(chunk) {
    if (this.len + chunk.length > this.buf.length) {
      const grown = Buffer.allocUnsafe(Math.max(this.buf.length * 2, this.len + chunk.length, 512));
      this.buf.copy(grown, 0, 0, this.len);
      this.work += this.len;
      this.buf = grown;
    }
    chunk.copy(this.buf, this.len);
    this.len += chunk.length;
    this.work += chunk.length;
    return this.parse();
  }

  parse() {
    const buf = this.buf;
    const end = this.len;
    const maxBytes = this.maxBytes;
    if (end === 0) return { status: 'more' };
    if (buf[0] !== 0x16) return { status: 'bad', reason: 'not-tls' };
    for (;;) {
      const pos = this.pos;
      if (end - pos < 5) break;
      this.work += 5;
      if (buf[pos] !== 0x16) return { status: 'bad', reason: 'not-handshake' };
      if (buf[pos + 1] !== 0x03) return { status: 'bad', reason: 'version' };
      const len = buf.readUInt16BE(pos + 3);
      if (len === 0 || len > MAX_RECORD) return { status: 'bad', reason: 'record-length' };
      if (pos + 5 + len > maxBytes) return { status: 'bad', reason: 'too-big' };
      if (end - pos - 5 < len) break;
      if (this.fragments.length >= MAX_RECORDS) return { status: 'bad', reason: 'too-many-records' };
      this.fragments.push(buf.subarray(pos + 5, pos + 5 + len));
      this.hsLength += len;
      this.pos = pos + 5 + len;
      if (this.wanted < 0 && this.hsLength >= 4) {
        const hs = Buffer.concat(this.fragments);
        this.work += hs.length;
        if (hs[0] !== 0x01) return { status: 'bad', reason: 'not-client-hello' };
        this.wanted = 4 + hs.readUIntBE(1, 3);
        if (this.wanted > maxBytes) return { status: 'bad', reason: 'too-big' };
      }
      if (this.wanted >= 0 && this.hsLength >= this.wanted) {
        const hs = Buffer.concat(this.fragments).subarray(4, this.wanted);
        this.work += this.hsLength * 2;
        try {
          return { status: 'ok', serverName: serverNameOf(hs), used: this.pos };
        } catch {
          return { status: 'bad', reason: 'malformed' };
        }
      }
    }
    if (end >= maxBytes) return { status: 'bad', reason: 'too-big' };
    return { status: 'more' };
  }
}

function serverNameOf(body) {
  const c = new Cursor(body);
  c.bytes(2);
  c.bytes(32);
  c.bytes(c.u8());
  const suites = c.u16();
  if (suites < 2 || suites % 2) throw new Error('malformed');
  c.bytes(suites);
  const comp = c.u8();
  if (comp < 1) throw new Error('malformed');
  c.bytes(comp);
  if (c.left === 0) return null;
  const extLen = c.u16();
  if (extLen !== c.left) throw new Error('malformed');
  const seen = new Set();
  let name = null;
  while (c.left > 0) {
    const type = c.u16();
    const data = c.bytes(c.u16());
    if (seen.has(type)) throw new Error('malformed');
    seen.add(type);
    if (type !== 0) continue;
    const e = new Cursor(data);
    const listLen = e.u16();
    if (listLen !== e.left || listLen === 0) throw new Error('malformed');
    while (e.left > 0) {
      const nameType = e.u8();
      const value = e.bytes(e.u16());
      if (nameType !== 0) continue;
      if (name !== null) throw new Error('malformed');
      const lower = value.toString('latin1').toLowerCase();
      name = HOST_RE.test(lower) ? lower : '';
    }
  }
  return name || null;
}

function readClientHello(socket, { maxBytes = 16384, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const reader = new HelloReader(maxBytes);
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('end', onEnd);
      socket.removeListener('close', onEnd);
      socket.removeListener('error', onError);
      socket.pause();
      if (err) reject(err); else resolve(value);
    };
    const onData = (chunk) => {
      const r = reader.push(chunk);
      if (r.status === 'ok') finish(null, { serverName: r.serverName, bytes: reader.bytes });
      else if (r.status === 'bad') finish(new Error(r.reason));
    };
    const onEnd = () => finish(new Error('closed'));
    const onError = () => finish(new Error('closed'));
    const timer = setTimeout(() => finish(new Error('timeout')), timeoutMs);
    socket.on('data', onData);
    socket.on('end', onEnd);
    socket.on('close', onEnd);
    socket.on('error', onError);
  });
}

module.exports = { parseClientHello, readClientHello, HelloReader, MAX_RECORDS };
