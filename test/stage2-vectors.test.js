const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const counts = { passed: 0, failed: 0 }
function check(what, ok, extra) {
  if (ok) { counts.passed++; console.log('  ok   ' + what) } else { counts.failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
function finish() {
  console.log('\n' + counts.passed + ' passed, ' + counts.failed + ' failed\nTEST-FILE-COMPLETE ' + (counts.passed + counts.failed))
  process.exit(counts.failed ? 1 : 0)
}

const FILE = path.join(__dirname, 'stage2-vectors.json')
const V = JSON.parse(fs.readFileSync(FILE, 'utf8'))
const DAY = 86400000

const sha = (s) => crypto.createHash('sha256').update(typeof s === 'string' ? Buffer.from(s, 'utf8') : s).digest()
const shaHex = (s) => sha(s).toString('hex')
const b64 = (s) => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) return null
  const b = Buffer.from(s, 'base64url')
  return b.toString('base64url') === s ? b : null
}
const b32 = (buf) => { let bits = ''; for (const x of buf) bits += x.toString(2).padStart(8, '0'); let o = ''; for (let i = 0; i + 5 <= bits.length; i += 5) o += 'abcdefghijklmnopqrstuvwxyz234567'[parseInt(bits.slice(i, i + 5), 2)]; return o }
const pcidOf = (raw) => b32(sha(raw)).slice(0, 20)
const edPub = (raw) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' })
const edVerify = (text, sigB64, raw) => { const s = b64(sigB64); try { return !!s && s.length === 64 && crypto.verify(null, Buffer.from(text, 'utf8'), edPub(raw), s) } catch { return false } }

function der(buf, off) {
  const tag = buf[off]; let len = buf[off + 1]; let p = off + 2
  if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + buf[p + i]; p += n }
  return { tag, start: p, end: p + len, whole: buf.subarray(off, p + len), body: buf.subarray(p, p + len) }
}
const kids = (buf, node) => { const out = []; let p = node.start; while (p < node.end) { const k = der(buf, p); out.push(k); p = k.end } return out }
const oid = (b) => { const a = [Math.floor(b[0] / 40), b[0] % 40]; let v = 0; for (const x of b.subarray(1)) { v = v * 128 + (x & 0x7f); if (!(x & 0x80)) { a.push(v); v = 0 } } return a.join('.') }

function readCsr(pem) {
  const m = /^-----BEGIN CERTIFICATE REQUEST-----\n([A-Za-z0-9+/=\n]+)-----END CERTIFICATE REQUEST-----\n?$/.exec(pem)
  if (!m) return null
  const buf = Buffer.from(m[1].replace(/\n/g, ''), 'base64')
  const top = der(buf, 0)
  const [info, alg, sigBits] = kids(buf, top)
  const [, subject, spki, attrs] = kids(buf, info)
  const names = []; const others = []
  if (attrs && attrs.tag === 0xa0) {
    for (const attr of kids(buf, attrs)) {
      const [aid, set] = kids(buf, attr)
      if (oid(aid.body) !== '1.2.840.113549.1.9.14') continue
      for (const ext of kids(buf, kids(buf, set)[0])) {
        const parts = kids(buf, ext)
        if (oid(parts[0].body) !== '2.5.29.17') continue
        const oct = parts[parts.length - 1]
        const seq = der(oct.body, 0)
        for (const g of kids(oct.body, seq)) (g.tag === 0x82 ? names : others).push(g.body.toString('latin1'))
      }
    }
  }
  const algOid = oid(kids(buf, alg)[0].body)
  const key = crypto.createPublicKey({ key: spki.whole, format: 'der', type: 'spki' })
  const verifies = algOid === '1.2.840.10045.4.3.2' && crypto.verify('sha256', info.whole, { key, dsaEncoding: 'der' }, sigBits.body.subarray(1))
  let cn = null
  for (const rdn of kids(buf, subject)) for (const atv of kids(buf, rdn)) { const [t, v] = kids(buf, atv); if (oid(t.body) === '2.5.4.3') cn = v.body.toString('latin1'); else cn = '(other attribute)' }
  return { names, others, verifies, curve: key.asymmetricKeyType === 'ec' ? key.asymmetricKeyDetails.namedCurve : key.asymmetricKeyType, spkiSha256Hex: shaHex(spki.whole), subjectEmpty: subject.end === subject.start, cn }
}

function issuerAnswer(bodyText, path, issuerNow) {
  let body; try { body = JSON.parse(bodyText) } catch { return 'bad-request' }
  if (!body || typeof body !== 'object' || Object.keys(body).sort().join() !== 'payload,pub,sig' || !['pub', 'payload', 'sig'].every((k) => typeof body[k] === 'string')) return 'bad-request'
  let p; try { p = JSON.parse(body.payload) } catch { return 'bad-request' }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'bad-request'
  const raw = b64(body.pub)
  if (!raw || raw.length !== 32 || p.pcid !== pcidOf(raw)) return 'bad-proof'
  const text = 'hubissuer-v1\n' + V.issuerHost + '\n' + shaHex(body.payload)
  if (!edVerify(text, body.sig, raw)) return 'bad-proof'
  if (p.op !== path.split('/').pop()) return 'bad-request'
  if (!Number.isInteger(p.ts)) return 'bad-request'
  if (Math.abs(p.ts - issuerNow) > 600000) return 'clock'
  if (typeof p.nonce !== 'string' || p.nonce.length !== 22 || !b64(p.nonce)) return 'replay'
  if (p.op === 'register' || p.op === 'cert') { const c = csrAnswer(p.csr, p.pcid); if (c !== 'accept') return c }
  return 'accept'
}
function csrAnswer(pem, pcid) {
  let c; try { c = typeof pem === 'string' && readCsr(pem) } catch { c = null }
  const want = '*.' + pcid + '.' + V.domain
  if (!c || !c.verifies || c.curve !== 'prime256v1') return 'csr-bad'
  if (c.names.length !== 1 || c.names[0] !== want || c.others.length) return 'csr-bad'
  if (!(c.subjectEmpty || c.cn === want)) return 'csr-bad'
  return 'accept'
}

function relayAnswer(hello, pass, passSig, keys, domain, now) {
  if (hello.v !== 1) return 'version'
  const raw = b64(hello.pub)
  if (!raw || raw.length !== 32 || pcidOf(raw) !== hello.pcid) return 'bad-proof'
  const passBytes = b64(pass)
  if (!passBytes || !keys.some((k) => edVerify('hubpipe-pass-v1\n' + pass, passSig, b64(k)))) return 'pass'
  let j; try { j = JSON.parse(passBytes.toString('utf8')) } catch { return 'pass' }
  if (j.v !== 1 || j.domain !== domain || j.pcid !== hello.pcid || j.pub !== hello.pub || !b64(j.pub)) return 'pass'
  if (!(Number.isInteger(j.exp) && now < j.exp && j.exp <= now + 8 * DAY)) return 'pass'
  return 'accept'
}

console.log('stage 2 vectors')

const ED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
for (const who of ['pc', 'otherPc', 'passKey', 'strangerKey']) {
  const k = V[who]
  const priv = crypto.createPrivateKey({ key: Buffer.concat([ED_PREFIX, Buffer.from(k.seedHex, 'hex')]), format: 'der', type: 'pkcs8' })
  const raw = Buffer.from(crypto.createPublicKey(priv).export({ format: 'jwk' }).x, 'base64url')
  check(who + ': the seed gives the private key and the pub', priv.export({ format: 'pem', type: 'pkcs8' }) === k.privateKeyPkcs8Pem && raw.toString('base64url') === k.pub && b64(k.pub) && b64(k.pub).length === 32)
  check(who + ': sha256 of the pub', shaHex(raw) === k.sha256OfPubHex)
  if (k.pcid) check(who + ': the pcid is the one the pub gives', pcidOf(raw) === k.pcid && /^[a-z2-7]{20}$/.test(k.pcid) && k.certName === '*.' + k.pcid + '.' + V.domain)
}
check('the two PCs differ', V.pc.pcid !== V.otherPc.pcid)
{
  const ecdh = crypto.createECDH('prime256v1'); ecdh.setPrivateKey(Buffer.from(V.tlsKey.seedHex, 'hex'))
  const pt = ecdh.getPublicKey()
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pt.subarray(1, 33).toString('base64url'), y: pt.subarray(33).toString('base64url') }, format: 'jwk' })
  const spki = pub.export({ format: 'der', type: 'spki' })
  check('tlsKey: the seed gives the P-256 key', spki.toString('hex') === V.tlsKey.spkiDerHex && shaHex(spki) === V.tlsKey.spkiSha256Hex &&
    crypto.createPublicKey(V.tlsKey.privateKeyPkcs8Pem).export({ format: 'der', type: 'spki' }).equals(spki))
}

for (const c of V.csrs) {
  const r = readCsr(c.pem)
  check(c.name + ': parses, its signature verifies, its key is the P-256 TLS key', r && r.verifies && r.curve === 'prime256v1' && r.spkiSha256Hex === V.tlsKey.spkiSha256Hex && c.keySpkiSha256Hex === r.spkiSha256Hex)
  check(c.name + ': names exactly ' + c.names.join(', ') + ', subject empty', r && JSON.stringify(r.names) === JSON.stringify(c.names) && !r.others.length && r.subjectEmpty)
  check(c.name + ': the issuer answers ' + c.expect.issuer, csrAnswer(c.pem, V.pc.pcid) === c.expect.issuer)
}
{
  const c = V.csrs[0]; const pem = c.pem.split('\n'); pem[3] = pem[3].slice(0, 10) + (pem[3][10] === 'A' ? 'B' : 'A') + pem[3].slice(11)
  check('csr-good with one character changed no longer verifies', csrAnswer(pem.join('\n'), V.pc.pcid) === 'csr-bad')
}

const pcRaw = b64(V.pc.pub)
const nonces = new Set()
for (const r of V.requests) {
  const body = JSON.parse(r.body)
  const p = JSON.parse(r.payload)
  check(r.name + ': the body holds pub, payload and sig as given', body.pub === r.inputs.pub && body.payload === r.payload && body.sig === r.sig && Buffer.byteLength(r.body) <= 8192)
  check(r.name + ': sha256 of the payload', shaHex(r.payload) === r.payloadSha256Hex)
  check(r.name + ': the signed text and its sha256', r.signedText === 'hubissuer-v1\n' + V.issuerHost + '\n' + r.payloadSha256Hex && shaHex(r.signedText) === r.signedTextSha256Hex && V.issuerHost === V.issuerHost.toLowerCase())
  check(r.name + ': the PC key ' + (r.expect.issuer === 'accept' ? 'signed it' : 'did not sign it'), edVerify(r.signedText, r.sig, pcRaw) === (r.expect.issuer === 'accept'))
  check(r.name + ': payload fields (op, pcid, ts, nonce of 16 bytes, csr where needed)', p.op === r.path.split('/').pop() && p.pcid === V.pc.pcid && Number.isInteger(p.ts) && b64(p.nonce) && b64(p.nonce).length === 16 &&
    ((p.op === 'register' || p.op === 'cert') ? p.csr === V.csrs[0].pem : p.csr === undefined) && (p.op !== 'register' || p.invite === V.invite) && (p.client === undefined || p.client.length <= 40))
  check(r.name + ': the issuer answers ' + r.expect.issuer, issuerAnswer(r.body, r.path, r.inputs.issuerNow) === r.expect.issuer)
  if (r.expect.issuer === 'accept') nonces.add(p.nonce)
}
check('one request per op, each with its own nonce', ['register', 'cert', 'pass', 'forget'].every((op) => V.requests.some((r) => r.name === op && r.expect.issuer === 'accept')) && nonces.size === 4)
check('the wrong request signature verifies with the stranger key (so only the key is wrong)', (() => { const r = V.requests.find((x) => x.name === 'pass-wrong-sig'); return r && edVerify(r.signedText, r.sig, b64(V.strangerKey.pub)) })())
check('a request whose ts is 601 s off answers clock', (() => { const r = V.requests[2]; return issuerAnswer(r.body, r.path, r.inputs.issuerNow + 601000) === 'clock' && issuerAnswer(r.body, r.path, r.inputs.issuerNow + 600000) === 'accept' })())

for (const e of V.passes) {
  const j = JSON.parse(e.passJson)
  check(e.name + ': pass is canonical base64url of the JSON text', b64(e.pass) && b64(e.pass).toString('utf8') === e.passJson && Buffer.from(e.passJson, 'utf8').toString('base64url') === e.pass)
  check(e.name + ': the JSON holds v, domain, pcid, pub, exp 7 days on', Object.keys(j).join() === 'v,domain,pcid,pub,exp' && j.v === 1 && j.domain === V.domain && j.exp === e.inputs.madeAt + 7 * DAY && j.exp === e.passExp && pcidOf(b64(j.pub)) === j.pcid)
  check(e.name + ': the signed text and its sha256', e.signedText === 'hubpipe-pass-v1\n' + e.pass && shaHex(e.signedText) === e.signedTextSha256Hex)
  check(e.name + ': the pass key ' + (e.inputs.signingKey === 'passKey' ? 'signed it' : 'did not sign it'), edVerify(e.signedText, e.passSig, b64(V.passKey.pub)) === (e.inputs.signingKey === 'passKey'))
  check(e.name + ': the relay answers ' + e.expect.relay, relayAnswer(e.hello, e.pass, e.passSig, e.inputs.issuerPassKeys, e.inputs.relayDomain, e.inputs.relayNow) === e.expect.relay)
}
{
  const e = V.passes[0]; const a = (now) => relayAnswer(e.hello, e.pass, e.passSig, e.inputs.issuerPassKeys, e.inputs.relayDomain, now)
  check('the good pass: refused at exp, accepted just before it, refused more than 8 days ahead', a(e.passExp) === 'pass' && a(e.passExp - 1) === 'accept' && a(e.passExp - 8 * DAY - 1) === 'pass')
  check('the good pass: refused by a relay of another domain or without the key', relayAnswer(e.hello, e.pass, e.passSig, e.inputs.issuerPassKeys, 'other.test', e.inputs.relayNow) === 'pass' && relayAnswer(e.hello, e.pass, e.passSig, [V.strangerKey.pub], e.inputs.relayDomain, e.inputs.relayNow) === 'pass')
}

for (const f of V.pubForms) {
  check(f.name + ': decodes to the same 32 bytes as the canonical pub and differs as a string', f.pub !== f.canonicalPub && f.canonicalPub === V.pc.pub && Buffer.from(f.pub, 'base64url').equals(pcRaw) && f.decodedHex === pcRaw.toString('hex') && b64(f.pub) === null)
  check(f.name + ': the request is signed by the PC key and only the pub form is wrong', JSON.parse(f.request.body).pub === f.pub && edVerify(f.request.signedText, f.request.sig, pcRaw) && shaHex(f.request.signedText) === f.request.signedTextSha256Hex)
  check(f.name + ': the issuer answers ' + f.expect.issuer, issuerAnswer(f.request.body, '/v1/pass', V.t0) === f.expect.issuer)
  check(f.name + ': the pass is the good one and the relay answers ' + f.expect.relay, f.pass === V.passes[0].pass && f.passSig === V.passes[0].passSig && f.hello.pub === f.pub &&
    relayAnswer(f.hello, f.pass, f.passSig, [V.passKey.pub], V.domain, V.passes[0].inputs.relayNow) === f.expect.relay)
}
check('the padded and the non-canonical forms are both there', ['pub-padded', 'pub-noncanonical-last'].every((n) => V.pubForms.some((f) => f.name === n)) && /=$/.test(V.pubForms[0].pub))

{
  const i = JSON.parse(V.info.text)
  check('info: the fields of section 4 in its order', Object.keys(i).join() === 'v,domain,relay,registration,caa,passKeys' && i.v === 1 && i.domain === V.domain && i.relay === 'wss://' + V.relayHost && ['invite', 'open', 'closed'].includes(i.registration))
  check('info: sha256 of the text', shaHex(V.info.text) === V.info.sha256Hex)
  check('info: passKeys are canonical 32-byte keys and hold the pass key', i.passKeys.every((k) => b64(k) && b64(k).length === 32) && i.passKeys.includes(V.passKey.pub))
  const rec = /^0 (issue|issuewild) "[^"]*"$/
  const acct = 'accounturi=' + V.info.inputs.accountUrl
  check('info: caa holds the four records of section 3 for @ and relay', Object.keys(i.caa).sort().join() === '@,relay' &&
    i.caa['@'].length === 2 && i.caa['@'].every((r) => rec.test(r) && r.includes('letsencrypt.org; validationmethods=dns-01; ' + acct)) && i.caa['@'].some((r) => r.startsWith('0 issue ')) && i.caa['@'].some((r) => r.startsWith('0 issuewild ')) &&
    JSON.stringify(i.caa.relay.slice().sort()) === JSON.stringify(['0 issue "letsencrypt.org; validationmethods=http-01"', '0 issuewild ";"']))
}

const lf = (p) => Buffer.from(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'), 'utf8')
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stage2-vectors-'))
  const out = path.join(tmp, 'v.json')
  const env = Object.assign({}, process.env)
  for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete env[k]
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'make-stage2-vectors.js'), '--out', out, '--keep-from', FILE], { env, encoding: 'utf8', timeout: 60000 })
  check('the script runs again', r.status === 0, (r.stderr || '').trim())
  check('the script gives the same bytes', fs.existsSync(out) && lf(out).equals(lf(FILE)))
  fs.rmSync(tmp, { recursive: true, force: true })
  const plans = path.resolve(__dirname, '..', '..', 'plans', 'hub-stage2-vectors.json')
  if (fs.existsSync(plans)) check('plans/hub-stage2-vectors.json holds the same bytes', lf(plans).equals(lf(FILE)))
  else console.log('(no plans folder is next to this repo: its copy of the examples is not compared)')
}

finish()
