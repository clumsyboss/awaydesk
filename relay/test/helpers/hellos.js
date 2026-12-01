'use strict';
const crypto = require('node:crypto');

function u16(n) { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; }
function u24(n) { const b = Buffer.alloc(3); b.writeUIntBE(n, 0, 3); return b; }
function ext(type, data) { return Buffer.concat([u16(type), u16(data.length), data]); }

function sniExt(names) {
  const entries = Buffer.concat(names.map((n) => Buffer.concat([Buffer.from([0]), u16(Buffer.byteLength(n)), Buffer.from(n, 'latin1')])));
  return ext(0, Buffer.concat([u16(entries.length), entries]));
}

function buildHandshake({ serverName = 'relay.pipe.test', padding = 0, noExtensions = false, extraExts = [] } = {}) {
  const parts = [
    Buffer.from([0x03, 0x03]), crypto.randomBytes(32),
    Buffer.from([32]), crypto.randomBytes(32),
    u16(4), Buffer.from([0x13, 0x01, 0x13, 0x02]),
    Buffer.from([1, 0]),
  ];
  if (!noExtensions) {
    const exts = [];
    if (serverName !== null) exts.push(sniExt(Array.isArray(serverName) ? serverName : [serverName]));
    exts.push(ext(43, Buffer.from([2, 0x03, 0x04])));
    for (const e of extraExts) exts.push(e);
    if (padding) exts.push(ext(21, Buffer.alloc(padding)));
    const all = Buffer.concat(exts);
    parts.push(u16(all.length), all);
  }
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([1]), u24(body.length), body]);
}

function records(hs, size = 16384) {
  const out = [];
  for (let i = 0; i < hs.length; i += size) {
    const frag = hs.subarray(i, i + size);
    out.push(Buffer.from([0x16, 0x03, 0x01]), u16(frag.length), frag);
  }
  return Buffer.concat(out);
}

module.exports = { buildHandshake, records, ext, sniExt };
