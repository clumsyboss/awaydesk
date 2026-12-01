const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const acme = require('acme-client')

const ROOT = path.resolve(__dirname, '..')
const DEFAULT_OUT = path.join(ROOT, 'test', 'stage2-vectors.json')
const PLANS_COPY = path.resolve(ROOT, '..', 'plans', 'hub-stage2-vectors.json')

const args = process.argv.slice(2)
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null }
const outFile = arg('--out') ? path.resolve(arg('--out')) : DEFAULT_OUT
const keepFrom = arg('--keep-from') ? path.resolve(arg('--keep-from')) : DEFAULT_OUT
const newCsr = args.includes('--new-csr')

const DOMAIN = 'pipe.test'
const ISSUER_HOST = 'issuer.' + DOMAIN
const RELAY_HOST = 'relay.' + DOMAIN
const T0 = Date.UTC(2026, 10, 26, 12, 0, 0)
const DAY = 24 * 60 * 60 * 1000
const CLIENT = 'claude-hub/0.3.0'
const INVITE = 'abcdefghijklmnopqrst'
const ACCOUNT_URL = 'https://acme-v02.api.letsencrypt.org/acme/acct/123456789'

const sha256 = (b) => crypto.createHash('sha256').update(b).digest()
const hex = (b) => sha256(Buffer.from(b, 'utf8')).toString('hex')
const testSeed = (what) => sha256(Buffer.from('hub-stage2-vectors TEST SEED, never use for anything real: ' + what, 'utf8'))

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
function base32(buf) {
  let bits = 0; let value = 0; let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5 }
    value &= (1 << bits) - 1
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out
}
const pcidOf = (raw) => base32(sha256(raw).subarray(0, 13)).slice(0, 20)

const ED_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
function edKey(what) {
  const seed = testSeed(what)
  const key = crypto.createPrivateKey({ key: Buffer.concat([ED_PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
  const raw = Buffer.from(crypto.createPublicKey(key).export({ format: 'jwk' }).x, 'base64url')
  return { seedHex: seed.toString('hex'), key, privateKeyPkcs8Pem: key.export({ format: 'pem', type: 'pkcs8' }), raw, pub: raw.toString('base64url') }
}
const P256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551')
function p256Key(what) {
  const seed = testSeed(what)
  const d = BigInt('0x' + seed.toString('hex'))
  if (d === 0n || d >= P256_N) throw new Error('the test seed is not a P-256 scalar; change its words')
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.setPrivateKey(seed)
  const point = ecdh.getPublicKey()
  const key = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: seed.toString('base64url'), x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' })
  const spki = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' })
  return { seedHex: seed.toString('hex'), key, privateKeyPkcs8Pem: key.export({ format: 'pem', type: 'pkcs8' }), spkiDerHex: spki.toString('hex'), spkiSha256Hex: sha256(spki).toString('hex') }
}

const pc = edKey('pc identity')
const otherPc = edKey('another pc identity')
const passKey = edKey('issuer pass key')
const strangerKey = edKey('a key the issuer does not hold')
const tls = p256Key('pc tls key')
pc.pcid = pcidOf(pc.raw)
otherPc.pcid = pcidOf(otherPc.raw)
const certName = (pcid) => '*.' + pcid + '.' + DOMAIN

const identity = (k) => {
  const o = { seedHex: k.seedHex, privateKeyPkcs8Pem: k.privateKeyPkcs8Pem, pub: k.pub, sha256OfPubHex: sha256(k.raw).toString('hex') }
  if (k.pcid) { o.pcid = k.pcid; o.certName = certName(k.pcid) }
  return o
}

const requestText = (issuerHost, payload) => 'hubissuer-v1\n' + issuerHost + '\n' + hex(payload)
const passText = (pass) => 'hubpipe-pass-v1\n' + pass
const sign = (text, key) => crypto.sign(null, Buffer.from(text, 'utf8'), key).toString('base64url')
const nonce = (what) => testSeed('nonce ' + what).subarray(0, 16).toString('base64url')

async function main() {
  let kept = null
  if (!newCsr && fs.existsSync(keepFrom)) kept = JSON.parse(fs.readFileSync(keepFrom, 'utf8')).csrs
  const csrSpecs = [
    { name: 'csr-good', names: [certName(pc.pcid)], expect: { issuer: 'accept' }, why: 'exactly one DNS name, *.<pcid>.<domain>, subject empty, ECDSA P-256' },
    { name: 'csr-two-names', names: [certName(pc.pcid), pc.pcid + '.' + DOMAIN], expect: { issuer: 'csr-bad' }, why: 'a second DNS name besides *.<pcid>.<domain> (check 12)' },
    { name: 'csr-wrong-name', names: [certName(otherPc.pcid)], expect: { issuer: 'csr-bad' }, why: 'one name, but the wildcard of another pcid (check 12)' },
  ]
  const csrs = []
  for (const s of csrSpecs) {
    const old = kept && kept.find((c) => c.name === s.name)
    let pem
    if (old && JSON.stringify(old.names) === JSON.stringify(s.names) && old.keySpkiSha256Hex === tls.spkiSha256Hex) pem = old.pem
    else if (old && !newCsr) throw new Error(s.name + ': the kept CSR no longer matches its names or key; run with --new-csr')
    else pem = String((await acme.crypto.createCsr({ altNames: s.names.slice() }, tls.privateKeyPkcs8Pem))[1]).replace(/\r\n/g, '\n')
    csrs.push({ name: s.name, why: s.why, names: s.names, subject: 'empty', keySpkiSha256Hex: tls.spkiSha256Hex, pem, expect: s.expect })
  }
  const goodCsr = csrs[0].pem

  const payloadOf = (op, extra) => JSON.stringify(Object.assign({ op, pcid: pc.pcid, ts: T0, nonce: nonce(op), client: CLIENT }, extra))
  const request = (name, why, op, payload, opts) => {
    const o = opts || {}
    const pub = o.pub || pc.pub
    const text = requestText(ISSUER_HOST, payload)
    const sig = o.sig || sign(text, pc.key)
    return {
      name, why, path: '/v1/' + op,
      inputs: { issuerHost: ISSUER_HOST, issuerNow: T0, pub, signingKey: o.signingKey || 'pc' },
      payload, payloadSha256Hex: hex(payload),
      signedText: text, signedTextSha256Hex: hex(text),
      sig,
      body: JSON.stringify({ pub, payload, sig }),
      expect: o.expect || { issuer: 'accept' },
    }
  }
  const requests = [
    request('register', 'a register in invite mode with the good CSR', 'register', payloadOf('register', { csr: goodCsr, invite: INVITE })),
    request('cert', 'a cert with the same CSR (also how a PC polls after a 202)', 'cert', payloadOf('cert', { csr: goodCsr })),
    request('pass', 'a new pass', 'pass', payloadOf('pass')),
    request('forget', 'forget this PC', 'forget', payloadOf('forget')),
  ]
  const wrongText = requestText(ISSUER_HOST, requests[2].payload)
  requests.push(request('pass-wrong-sig', 'the pass request signed over the right text by a key that is not the PC\'s; pub and pcid stay the PC\'s (check 4)', 'pass', requests[2].payload,
    { sig: sign(wrongText, strangerKey.key), signingKey: 'stranger', expect: { issuer: 'bad-proof' } }))

  const passEntry = (name, why, forKey, opts) => {
    const o = opts || {}
    const json = JSON.stringify({ v: 1, domain: DOMAIN, pcid: forKey.pcid, pub: forKey.pub, exp: T0 + 7 * DAY })
    const pass = Buffer.from(json, 'utf8').toString('base64url')
    const text = passText(pass)
    return {
      name, why,
      inputs: { madeAt: T0, relayDomain: DOMAIN, relayNow: T0 + 60 * 60 * 1000, issuerPassKeys: [passKey.pub], signingKey: o.signingKey || 'passKey' },
      passJson: json, pass,
      signedText: text, signedTextSha256Hex: hex(text),
      passSig: sign(text, o.key || passKey.key),
      passExp: T0 + 7 * DAY,
      hello: { v: 1, pcid: o.helloPcid || pc.pcid, pub: o.helloPub || pc.pub },
      expect: o.expect || { relay: 'accept' },
    }
  }
  const passes = [
    passEntry('pass-good', 'the pass the issuer hands this PC, shown in a hello of this PC', pc),
    passEntry('pass-wrong-key', 'the same pass signed by a key not in issuerPassKeys', pc, { key: strangerKey.key, signingKey: 'stranger', expect: { relay: 'pass' } }),
    passEntry('pass-other-pcid', 'a good pass for another pcid, shown in a hello of this PC', otherPc, { expect: { relay: 'pass' } }),
  ]

  const URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const v = URL_ALPHABET.indexOf(pc.pub[pc.pub.length - 1])
  if (pc.pub.length !== 43 || (v & 3) !== 0) throw new Error('the pub is not 43 canonical characters')
  const nonCanonLast = URL_ALPHABET[v | 1]
  const forms = [
    { name: 'pub-padded', why: 'the PC\'s pub with "=" padding', pub: pc.pub + '=' },
    { name: 'pub-noncanonical-last', why: 'the PC\'s pub with its last character changed in the two unused low bits only', pub: pc.pub.slice(0, -1) + nonCanonLast },
  ]
  const pubForms = forms.map((f) => {
    const req = request(f.name, f.why, 'pass', requests[2].payload, { pub: f.pub, expect: { issuer: 'bad-proof' } })
    const p = passEntry(f.name, f.why, pc, { helloPub: f.pub, expect: { relay: 'bad-proof' } })
    return {
      name: f.name, why: f.why, canonicalPub: pc.pub, pub: f.pub,
      decodedHex: Buffer.from(f.pub, 'base64url').toString('hex'),
      request: { body: req.body, payload: req.payload, sig: req.sig, signedText: req.signedText, signedTextSha256Hex: req.signedTextSha256Hex },
      hello: p.hello, pass: p.pass, passSig: p.passSig,
      expect: { issuer: 'bad-proof', relay: 'bad-proof' },
    }
  })

  const infoObj = {
    v: 1, domain: DOMAIN, relay: 'wss://' + RELAY_HOST, registration: 'invite',
    caa: {
      '@': ['0 issue "letsencrypt.org; validationmethods=dns-01; accounturi=' + ACCOUNT_URL + '"', '0 issuewild "letsencrypt.org; validationmethods=dns-01; accounturi=' + ACCOUNT_URL + '"'],
      relay: ['0 issue "letsencrypt.org; validationmethods=http-01"', '0 issuewild ";"'],
    },
    passKeys: [passKey.pub],
  }
  const info = { name: 'info', why: 'GET /v1/info in invite mode, one pass key, the four CAA records of section 3', inputs: { accountUrl: ACCOUNT_URL }, text: JSON.stringify(infoObj), sha256Hex: hex(JSON.stringify(infoObj)), expect: { pc: 'accept' } }

  const out = {
    about: 'Shared test vectors for hub-stage2-contract.md (v2, section 12). TEST KEYS ONLY, made from fixed test seeds, never use for anything real. Made by claude-hub scripts/make-stage2-vectors.js. Open points: plans/hub-stage2-p1-notes.md, "The contract does not say".',
    domain: DOMAIN, issuerHost: ISSUER_HOST, relayHost: RELAY_HOST, t0: T0,
    rules: {
      base64url: 'RFC 4648 section 5, no padding, canonical: decode, re-encode, refuse when not the same string',
      pcid: 'lowercase base32 (RFC 4648, no padding) of the first 100 bits of SHA-256 over the raw 32-byte Ed25519 public key',
      requestSignedText: '"hubissuer-v1\\n" + issuerHost + "\\n" + lower-case hex SHA-256 of the UTF-8 bytes of payload; Ed25519 with the PC key over its UTF-8 bytes',
      passSignedText: '"hubpipe-pass-v1\\n" + pass (the base64url string); Ed25519 with the issuer pass key over its UTF-8 bytes',
      csr: 'the CSRs are kept from the previous file (ECDSA is not deterministic); --new-csr makes them again',
    },
    pc: identity(pc),
    otherPc: identity(otherPc),
    passKey: identity(passKey),
    strangerKey: Object.assign(identity(strangerKey), { note: 'held by nobody: signs the wrong signatures' }),
    tlsKey: { seedHex: tls.seedHex, privateKeyPkcs8Pem: tls.privateKeyPkcs8Pem, spkiDerHex: tls.spkiDerHex, spkiSha256Hex: tls.spkiSha256Hex, curve: 'P-256' },
    invite: INVITE,
    csrs, requests, passes, pubForms, info,
  }
  const text = JSON.stringify(out, null, 2) + '\n'
  fs.writeFileSync(outFile, text)
  console.log('wrote ' + outFile)
  if (!arg('--out') && fs.existsSync(path.dirname(PLANS_COPY))) { fs.writeFileSync(PLANS_COPY, text); console.log('wrote ' + PLANS_COPY) }
}

main().catch((e) => { console.error(e.message || e); process.exit(1) })
