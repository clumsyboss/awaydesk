'use strict';
const crypto = require('node:crypto');

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const PCID_RE = /^[a-z2-7]{20}$/;
const LABEL_RE = /^[a-z2-7]{26}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const ENROL_RE = /^[a-z2-7]{20}$/;

function base32(buf) {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function pcidOf(pubRaw) {
  const digest = crypto.createHash('sha256').update(pubRaw).digest();
  return base32(digest.subarray(0, 13)).slice(0, 20);
}

function sha256Hex(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

function fromB64url(s) {
  if (typeof s !== 'string' || !B64URL_RE.test(s)) return null;
  const buf = Buffer.from(s, 'base64url');
  if (buf.toString('base64url') !== s) return null;
  return buf;
}

function hexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (!HEX64_RE.test(a) || !HEX64_RE.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function signedString(relayHost, pcid, nonce) {
  return `hubpipe-control-v1\n${relayHost}\n${pcid}\n${nonce}`;
}

function verifySignIn(pubRaw, relayHost, pcid, nonce, sigRaw) {
  try {
    const key = crypto.createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: pubRaw.toString('base64url') }, format: 'jwk',
    });
    return crypto.verify(null, Buffer.from(signedString(relayHost, pcid, nonce), 'utf8'), key, sigRaw);
  } catch {
    return false;
  }
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

function newEnrolCode() {
  return base32(crypto.randomBytes(13)).slice(0, 20);
}

module.exports = {
  base32, pcidOf, sha256Hex, fromB64url, hexEqual, signedString, verifySignIn, randomHex,
  newEnrolCode, PCID_RE, LABEL_RE, HEX64_RE, ENROL_RE,
};
