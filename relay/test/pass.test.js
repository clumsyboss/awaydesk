'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const S2 = require('./stage2-vectors.json');
const { checkPass, passKeyObjects, PassRefusals, PASS_PREFIX } = require('../src/pass');
const { makeConfig } = require('../src/config');
const { fromB64url, pcidOf } = require('../src/ids');

const DAY = 86400000;
const passKey = crypto.createPrivateKey(S2.passKey.privateKeyPkcs8Pem);
const stranger = crypto.createPrivateKey(S2.strangerKey.privateKeyPkcs8Pem);
const keys = passKeyObjects([S2.passKey.pub]);
const good = S2.passes.find((p) => p.name === 'pass-good');

function makePass(fields, key = passKey) {
  const json = typeof fields === 'string' ? fields : JSON.stringify(fields);
  const pass = Buffer.from(json, 'utf8').toString('base64url');
  const passSig = crypto.sign(null, Buffer.from(PASS_PREFIX + pass, 'utf8'), key).toString('base64url');
  return { pass, passSig };
}
const ctx = (over = {}) => ({ keys, domain: S2.domain, pcid: S2.pc.pcid, pub: S2.pc.pub, now: good.inputs.relayNow, ...over });
const fields = (over = {}) => ({ v: 1, domain: S2.domain, pcid: S2.pc.pcid, pub: S2.pc.pub, exp: good.passExp, ...over });

test('vectors: the keys and the pass texts are what the file says', () => {
  assert.strictEqual(pcidOf(fromB64url(S2.pc.pub)), S2.pc.pcid);
  assert.strictEqual(crypto.createPublicKey(passKey).export({ format: 'jwk' }).x, S2.passKey.pub);
  for (const p of S2.passes) {
    assert.strictEqual(Buffer.from(p.pass, 'base64url').toString('utf8'), p.passJson, p.name);
    assert.strictEqual(PASS_PREFIX + p.pass, p.signedText, p.name);
    assert.strictEqual(crypto.createHash('sha256').update(p.signedText, 'utf8').digest('hex'), p.signedTextSha256Hex, p.name);
  }
});

test('vectors: each pass gets the answer the file names', () => {
  for (const p of S2.passes) {
    const cause = checkPass({ pass: p.pass, passSig: p.passSig }, {
      keys: passKeyObjects(p.inputs.issuerPassKeys), domain: p.inputs.relayDomain,
      pcid: p.hello.pcid, pub: p.hello.pub, now: p.inputs.relayNow,
    });
    const answer = cause === null ? 'accept' : 'pass';
    assert.strictEqual(answer, p.expect.relay, p.name);
  }
  const wrongKey = S2.passes.find((p) => p.name === 'pass-wrong-key');
  assert.strictEqual(checkPass(wrongKey, ctx()), 'signature');
  const other = S2.passes.find((p) => p.name === 'pass-other-pcid');
  assert.strictEqual(checkPass(other, ctx()), 'other');
});

test('expired, not yet valid, at the edges', () => {
  const exp = good.passExp;
  assert.strictEqual(checkPass(good, ctx({ now: exp - 1 })), null, '1 ms before exp');
  assert.strictEqual(checkPass(good, ctx({ now: exp })), 'expired', 'at exp');
  assert.strictEqual(checkPass(good, ctx({ now: exp + DAY })), 'expired');
  assert.strictEqual(checkPass(good, ctx({ now: exp - 8 * DAY })), null, 'exp exactly 8 days ahead');
  assert.strictEqual(checkPass(good, ctx({ now: exp - 8 * DAY - 1 })), 'other', 'more than 8 days ahead');
  const far = makePass(fields({ exp: good.inputs.relayNow + 30 * DAY }));
  assert.strictEqual(checkPass(far, ctx()), 'other', 'a pass for 30 days');
});

test('a clock a little off on either side', () => {
  const made = good.inputs.madeAt;
  for (const off of [-60000, -3600000, -DAY + 1, -DAY]) {
    assert.strictEqual(checkPass(good, ctx({ now: made + off })), null, `relay ${off} ms off`);
  }
  assert.strictEqual(checkPass(good, ctx({ now: made - DAY - 1 })), 'other');
  for (const off of [60000, 3600000, DAY, 7 * DAY - 1]) {
    assert.strictEqual(checkPass(good, ctx({ now: made + off })), null, `relay ${off} ms ahead`);
  }
  assert.strictEqual(checkPass(good, ctx({ now: made + 7 * DAY })), 'expired');
});

test('another pcid, pub or domain, an unknown key, the second of two keys', () => {
  assert.strictEqual(checkPass(good, ctx({ pcid: S2.otherPc.pcid, pub: S2.otherPc.pub })), 'other');
  assert.strictEqual(checkPass(good, ctx({ domain: 'other.test' })), 'other');
  assert.strictEqual(checkPass(makePass(fields(), stranger), ctx()), 'signature', 'unknown key');
  const two = passKeyObjects([S2.strangerKey.pub, S2.passKey.pub]);
  assert.strictEqual(checkPass(good, ctx({ keys: two })), null, 'signed by the second of two keys');
  assert.strictEqual(checkPass(makePass(fields(), stranger), ctx({ keys: two })), null, 'and by the first');
  assert.strictEqual(checkPass(good, ctx({ keys: [] })), 'signature', 'no keys');
  const wrongText = crypto.sign(null, Buffer.from(PASS_PREFIX + good.passJson), passKey).toString('base64url');
  assert.strictEqual(checkPass({ pass: good.pass, passSig: wrongText }, ctx()), 'signature');
});

test('non-canonical encodings and wrong types', () => {
  assert.strictEqual(checkPass({ pass: good.pass, passSig: `${good.passSig}==` }, ctx()), 'signature');
  const last = good.passSig.slice(-1);
  const alt = String.fromCharCode(last.charCodeAt(0) + 1);
  const sigBytes = Buffer.from(good.passSig.slice(0, -1) + alt, 'base64url');
  if (sigBytes.toString('base64url') !== good.passSig.slice(0, -1) + alt) {
    assert.strictEqual(checkPass({ pass: good.pass, passSig: good.passSig.slice(0, -1) + alt }, ctx()), 'signature');
  }
  const json = good.passJson;
  const canon = Buffer.from(json).toString('base64url');
  const padded = Buffer.from(json).toString('base64');
  const signedPadded = { pass: padded, passSig: crypto.sign(null, Buffer.from(PASS_PREFIX + padded), passKey).toString('base64url') };
  assert.notStrictEqual(padded, canon);
  assert.strictEqual(checkPass(signedPadded, ctx()), 'other');
  const pubPadded = S2.pubForms.find((f) => f.name === 'pub-padded').pub;
  assert.strictEqual(checkPass(makePass(fields({ pub: pubPadded })), ctx()), 'other');
  assert.strictEqual(checkPass(makePass(fields({ v: 2 })), ctx()), 'other');
  assert.strictEqual(checkPass(makePass(fields({ v: '1' })), ctx()), 'other');
  assert.strictEqual(checkPass(makePass(fields({ exp: String(good.passExp) })), ctx()), 'other');
  assert.strictEqual(checkPass(makePass(fields({ exp: good.passExp + 0.5 })), ctx()), 'other');
  assert.strictEqual(checkPass(makePass('[1]'), ctx()), 'other');
  assert.strictEqual(checkPass(makePass('not json'), ctx()), 'other');
  const bad = Buffer.from([0x7b, 0xff, 0x7d]).toString('base64url');
  assert.strictEqual(checkPass({ pass: bad, passSig: crypto.sign(null, Buffer.from(PASS_PREFIX + bad), passKey).toString('base64url') }, ctx()), 'other');
  assert.strictEqual(checkPass(makePass(fields({ extra: 'x' })), ctx()), null);
  const f = fields();
  assert.strictEqual(checkPass(makePass({ exp: f.exp, pub: f.pub, pcid: f.pcid, domain: f.domain, v: 1 }), ctx()), null);
  assert.strictEqual(checkPass({}, ctx()), 'other');
  assert.strictEqual(checkPass({ pass: good.pass }, ctx()), 'other');
  assert.strictEqual(checkPass({ pass: 5, passSig: good.passSig }, ctx()), 'other');
});

test('refusals are counted by cause for the last hour only', () => {
  let t = 1795694400000;
  const r = new PassRefusals(() => t);
  r.add('signature'); r.add('signature'); r.add('expired');
  t += 30 * 60000;
  r.add('other');
  assert.deepStrictEqual(r.lastHour(), { signature: 2, expired: 1, other: 1 });
  t += 31 * 60000;
  assert.deepStrictEqual(r.lastHour(), { signature: 0, expired: 0, other: 1 });
  t += 60 * 60000;
  assert.deepStrictEqual(r.lastHour(), { signature: 0, expired: 0, other: 0 });
});

test('config: admission and issuerPassKeys', () => {
  const base = { domain: 'pipe.test', acmeDirectory: 'https://fake.invalid/' };
  const c = makeConfig(base);
  assert.strictEqual(c.admission, 'enrol', 'enrol by default');
  assert.deepStrictEqual(c.issuerPassKeys, []);
  assert.strictEqual(makeConfig({ ...base, admission: 'pass', issuerPassKeys: [S2.passKey.pub] }).admission, 'pass');
  makeConfig({ ...base, admission: 'pass', issuerPassKeys: [S2.passKey.pub, S2.strangerKey.pub] });
  assert.throws(() => makeConfig({ ...base, admission: 'pass' }), /needs issuerPassKeys/);
  assert.throws(() => makeConfig({ ...base, admission: 'Pass', issuerPassKeys: [S2.passKey.pub] }), /admission/);
  assert.throws(() => makeConfig({ ...base, admission: 'pass', issuerPassKeys: S2.passKey.pub }), /list/);
  assert.throws(() => makeConfig({ ...base, admission: 'pass', issuerPassKeys: [S2.passKey.pub, S2.strangerKey.pub, S2.pc.pub] }), /at most two/);
  assert.throws(() => makeConfig({ ...base, admission: 'pass', issuerPassKeys: [`${S2.passKey.pub}=`] }), /raw 32-byte/);
  const spki = crypto.createPublicKey(passKey).export({ format: 'der', type: 'spki' }).toString('base64url');
  assert.throws(() => makeConfig({ ...base, admission: 'pass', issuerPassKeys: [spki] }), /raw 32-byte/, 'not DER');
  assert.strictEqual(makeConfig({ ...base, admission: 'pass', issuerPassKeys: [S2.passKey.pub], limits: { bytesPerDay: 2e9 } }).limits.bytesPerDay, 2e9);
});
