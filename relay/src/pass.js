'use strict';
const crypto = require('node:crypto');
const { fromB64url } = require('./ids');

const PASS_PREFIX = 'hubpipe-pass-v1\n';
const MAX_AHEAD_MS = 8 * 24 * 60 * 60 * 1000;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function passKeyObjects(list) {
  return list.map((k) => {
    const raw = fromB64url(k);
    if (!raw || raw.length !== 32) throw new Error('config: each issuerPassKeys entry must be a raw 32-byte Ed25519 key in base64url');
    return crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k }, format: 'jwk' });
  });
}

function checkPass({ pass, passSig }, { keys, domain, pcid, pub, now }, got) {
  if (typeof pass !== 'string' || typeof passSig !== 'string' || !pass) return 'other';
  const sig = fromB64url(passSig);
  if (!sig || sig.length !== 64) return 'signature';
  const signed = Buffer.from(PASS_PREFIX + pass, 'utf8');
  let verified = false;
  for (const key of keys) {
    try { if (crypto.verify(null, signed, key, sig)) { verified = true; break; } } catch {  }
  }
  if (!verified) return 'signature';
  const bytes = fromB64url(pass);
  if (!bytes) return 'other';
  let p;
  try { p = JSON.parse(utf8.decode(bytes)); } catch { return 'other'; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'other';
  if (p.v !== 1 || typeof p.domain !== 'string' || typeof p.pcid !== 'string' || typeof p.pub !== 'string' || !Number.isSafeInteger(p.exp)) {
    return 'other';
  }
  if (p.domain !== domain || p.pcid !== pcid || p.pub !== pub) return 'other';
  if (!(now < p.exp)) return 'expired';
  if (p.exp > now + MAX_AHEAD_MS) return 'other';
  if (got) got.exp = p.exp;
  return null;
}

class PassRefusals {
  constructor(now = Date.now) {
    this.now = now;
    this.slots = new Map();
  }

  add(cause) {
    const m = Math.floor(this.now() / 60000);
    let s = this.slots.get(m);
    if (!s) {
      s = { signature: 0, expired: 0, other: 0 };
      this.slots.set(m, s);
      for (const k of this.slots.keys()) if (k <= m - 60) this.slots.delete(k);
    }
    s[cause]++;
  }

  lastHour() {
    const m = Math.floor(this.now() / 60000);
    const out = { signature: 0, expired: 0, other: 0 };
    for (const [k, s] of this.slots) {
      if (k > m - 60 && k <= m) for (const c of Object.keys(out)) out[c] += s[c];
    }
    return out;
  }
}

module.exports = { checkPass, passKeyObjects, PassRefusals, PASS_PREFIX, MAX_AHEAD_MS };
