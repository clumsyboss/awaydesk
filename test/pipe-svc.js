const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const acme = require('acme-client')
const { check, finish } = require('./pipe-helpers')
const { fakeIssuer, testCa, REAL_BUILT_IN: REAL, useTestService, useRealService } = require('./pipe-svc-helpers')
const V = require('./stage2-vectors.json')
const svc = require('../src/pipe/svc')
const S = require('../src/pipe/service')
const { fromPrivateKey, newIdentity } = require('../src/pipe/identity')
const { caaWanted, caaExact } = require('../src/pipe/caa')

const HOME = process.env.CLAUDE_HUB_HOME
const CA = testCa()
process.on('exit', () => CA.cleanup())
const sections = []
const section = (name, fn) => sections.push([name, fn])
let n = 0
const freshDir = (name) => path.join(HOME, 'svc-' + name + '-' + (++n))
const TARGET = svc.serviceTarget({})

section('built in: the domain, the issuer address and the relay (section 8)', async () => {
  check('the built-in domain is awaydeskapp.com and the abuse address abuse@awaydeskapp.com', REAL.domain === 'awaydeskapp.com' && REAL.abuse === 'abuse@awaydeskapp.com')
  useRealService()
  try {
    const real = svc.serviceTarget({})
    check('the built-in target is awaydeskapp.com with issuer.awaydeskapp.com and relay.awaydeskapp.com', real.domain === 'awaydeskapp.com' && real.issuer === 'https://issuer.awaydeskapp.com' && real.relay === 'wss://relay.awaydeskapp.com' && real.relayHost === 'relay.awaydeskapp.com')
    check('the sentence for a blocked PC names abuse@awaydeskapp.com', svc.sentence('blocked').endsWith('write to abuse@awaydeskapp.com.'))
  } finally { useTestService() }
  check('the tests run with a test domain of their own, which never resolves (.test)', /\.test$/.test(svc.BUILT_IN.domain) && TARGET.domain === 'pipe.test')
  check('issuer and relay come from the domain', TARGET.issuer === 'https://issuer.' + TARGET.domain && TARGET.relay === 'wss://relay.' + TARGET.domain && TARGET.issuerHost === 'issuer.' + TARGET.domain)
  let e = null
  try { svc.serviceTarget({ issuer: 'https://issuer.x.test' }) } catch (x) { e = x }
  check('--issuer without --domain is refused', e && e.code === 'flags')
  const t = svc.serviceTarget({ issuer: 'https://issuer.other.test/', domain: 'Other.test' })
  check('--issuer with --domain changes both together', t.domain === 'other.test' && t.issuer === 'https://issuer.other.test' && t.relay === 'wss://relay.other.test')
})

section('the vectors: the PC signs exactly as the issuer checks (section 12)', async () => {
  const id = fromPrivateKey(V.pc.privateKeyPkcs8Pem)
  check('the vector PC key gives its pub and pcid', id.pub === V.pc.pub && id.pcid === V.pc.pcid)
  for (const r of V.requests.filter((x) => x.expect && x.expect.issuer === 'accept')) {
    const body = JSON.parse(svc.signBody(id, V.issuerHost, r.payload))
    check('request ' + r.name + ': the signed text and sig are the vector’s', svc.signedText(V.issuerHost, r.payload) === r.signedText && body.sig === r.sig && body.pub === V.pc.pub && body.payload === r.payload)
  }
  const info = JSON.parse(V.info.text)
  check('the vector /v1/info answer is in the agreed form', svc.infoShape(info) === info)
  const dir = freshDir('vinfo')
  const c = new svc.IssuerClient({ target: svc.serviceTarget({ issuer: 'https://issuer.pipe.test', domain: V.domain }), identity: id, dir, fetch: async () => ({ status: 200, text: async () => V.info.text }) })
  check('the PC accepts it (vector: accept)', (await c.info()).domain === V.domain)
  const want = svc.caaWantFromInfo(V.domain, V.pc.pcid, info)
  const own = caaWanted(V.domain, V.info.inputs.accountUrl)
  check('its caa object gives the four records of section 3, per name', caaExact(want[V.domain], own[V.domain]) && caaExact(want['relay.' + V.domain], own['relay.' + V.domain]) && want[V.pc.pcid + '.' + V.domain] === null)
  const csr = await svc.makeCsr(V.tlsKey.privateKeyPkcs8Pem, V.pc.certName)
  const d = acme.crypto.readCsrDomains(csr)
  const good = acme.crypto.readCsrDomains(V.csrs.find((x) => x.name === 'csr-good').pem)
  check('the CSR the PC makes names exactly its wildcard, as the good vector CSR does', d.altNames.length === 1 && d.altNames[0] === V.pc.certName && JSON.stringify(d) === JSON.stringify(good))
  const spki = csrKey(csr)
  check('its key is the PC’s TLS key', crypto.createHash('sha256').update(spki).digest('hex') === V.tlsKey.spkiSha256Hex)
})

function csrKey(csrPem) {
  const der = Buffer.from(csrPem.replace(/-----[^-]+-----/g, '').replace(/\s/g, ''), 'base64')
  const i = der.indexOf(Buffer.from('301306072a8648ce3d0201', 'hex'))
  const len = der[i - 1]
  return der.subarray(i - 2, i + len)
}

section('every answer of section 5.2, sorted into what the PC does', async () => {
  const k = (op, status, body) => svc.classify(op, status, body)
  for (const c of ['bad-request', 'csr-bad']) check('400 ' + c + ': stops, a bug', k('cert', 400, { error: c }).kind === 'stop' && k('cert', 400, { error: c }).bug === true)
  check('413 too-large: stops, a bug', k('cert', 413, { error: 'too-large' }).kind === 'stop')
  check('400 clock with now: the clock path', k('cert', 400, { error: 'clock', now: 5 }).kind === 'clock')
  check('400 clock without now: not as section 4 says, own back-off', k('cert', 400, { error: 'clock' }).own === true)
  check('401 bad-proof: stops', k('cert', 401, { error: 'bad-proof' }).kind === 'stop')
  for (const c of ['blocked', 'closed', 'invite-needed', 'invite-bad']) check('403 ' + c + ': stops with its code', k('register', 403, { error: c }).kind === 'stop' && k('register', 403, { error: c }).code === c)
  check('404 unknown-pc to forget: done', k('forget', 404, { error: 'unknown-pc' }).kind === 'done')
  check('404 unknown-pc to cert and pass: register again', k('cert', 404, { error: 'unknown-pc' }).kind === 'unknown-pc' && k('pass', 404, { error: 'unknown-pc' }).kind === 'unknown-pc')
  check('409 replay: the replay path', k('cert', 409, { error: 'replay' }).kind === 'replay')
  for (const [s, c] of [[429, 'rate'], [429, 'ceiling'], [502, 'order-failed'], [503, 'busy'], [503, 'ca-down']]) {
    const r = k('register', s, { error: c, retry: 120 })
    check(s + ' ' + c + ' with retry: waits retry seconds', r.kind === 'wait' && r.retry === 120 && !r.own)
    check(s + ' ' + c + ' without retry: own back-off', k('register', s, { error: c }).own === true)
  }
  check('another 5xx: as 503 with own back-off', k('cert', 500, null).own === true && k('cert', 500, null).code === 'unreachable')
  check('an error body with an extra field: own back-off', k('cert', 429, { error: 'rate', retry: 5, why: 'x' }).own === true)
  check('an error code at the wrong status: own back-off', k('cert', 503, { error: 'rate', retry: 5 }).own === true)
  check('202 queued: poll with retry', k('register', 202, { state: 'queued', retry: 30 }).kind === 'poll' && k('cert', 202, { state: 'working', retry: 5 }).retry === 5)
  check('a 200 without a certificate: own back-off', k('cert', 200, { state: 'ready' }).own === true)
  const c = new svc.IssuerClient({ target: TARGET, identity: newIdentity(), dir: freshDir('w'), random: () => 1 })
  check('retry is at least 60 s, at most 24 h, plus up to 20%', c.waitMs({ retry: 1 }, 0) === 72000 && c.waitMs({ retry: 999999 }, 0) === 86400 * 1200)
  check('the PC’s own back-off: 1, 5, 15, 60 minutes, then hourly', [0, 1, 2, 3, 4, 9].map((a) => c.waitMs({ own: true }, a) / 60000).join() === '1,5,15,60,60,60')
})

section('the clock offset: learnt from `clock`, used, kept (section 5.2)', async () => {
  const dir = freshDir('clock')
  const id = newIdentity()
  const fake = fakeIssuer({ CA })
  const issuerNow = Date.now() + 20 * 60000
  fake.answers.push([400, { error: 'clock', now: issuerNow }])
  fake.answers.push([200, { ok: true }])
  const c = new svc.IssuerClient({ target: TARGET, identity: id, dir, fetch: fake.fetch })
  const r = await c.send('forget', {})
  const off = S.readState(dir).service.clockOffset
  check('retried once at once and got through', r.kind === 'done' && fake.reqs.length === 2)
  check('the offset is stored in state.json service.clockOffset', Math.abs(off - 20 * 60000) < 2000)
  check('the retry carried own clock + offset', Math.abs(fake.reqs[1].payload.ts - issuerNow) < 2000)
  check('every request is signed, with a fresh nonce', fake.reqs.every((q) => q.sigOk) && fake.reqs[0].payload.nonce !== fake.reqs[1].payload.nonce && fake.reqs[0].payload.nonce.length === 22)
  const c2 = new svc.IssuerClient({ target: TARGET, identity: id, dir, fetch: fake.fetch })
  await c2.send('forget', {})
  check('a later client keeps using the offset', Math.abs(fake.reqs[2].payload.ts - (Date.now() + off)) < 2000)
  fake.answers.push([400, { error: 'clock', now: Date.now() - 7 * 60000 }], [400, { error: 'clock', now: Date.now() - 7 * 60000 }])
  const r2 = await c2.send('cert', { csr: 'x' })
  check('a second clock in a row stops, with the minutes', r2.kind === 'stop' && r2.code === 'clock' && r2.minutes === 7)
  check('the sentence', svc.sentence('clock', { minutes: 7 }) === 'Your PC’s clock is off by about 7 minutes. Set the right time, then try again.')
  check('the offset was replaced by the later clock answer', Math.abs(S.readState(dir).service.clockOffset + 7 * 60000) < 2000)
  fake.answers.push([409, { error: 'replay' }])
  const r3 = await c2.send('forget', {})
  const last = fake.reqs.slice(-2)
  check('409 replay: once more with a new nonce', r3.kind === 'done' && last[0].payload.nonce !== last[1].payload.nonce)
})

section('/v1/info: another domain or relay is refused (info-mismatch)', async () => {
  const id = newIdentity()
  const fake = fakeIssuer({ CA })
  const c = new svc.IssuerClient({ target: TARGET, identity: id, dir: freshDir('info'), fetch: fake.fetch })
  check('the right one is taken', (await c.info()).domain === TARGET.domain)
  const tries = [Object.assign(fake.infoBody(), { domain: 'evil.test' }), Object.assign(fake.infoBody(), { relay: 'wss://relay.evil.test' }), Object.assign(fake.infoBody(), { relay: 'wss://relay.' + TARGET.domain + ':8443' })]
  for (const bad of tries) {
    fake.info = bad
    let e = null
    try { await c.info() } catch (x) { e = x }
    check('refused: ' + bad.domain + ' ' + bad.relay, e && e.code === 'info-mismatch')
  }
  fake.info = { v: 1, domain: TARGET.domain }
  let e = null
  try { await c.info() } catch (x) { e = x }
  check('an answer not in the agreed form is "unreachable", not taken', e && e.code === 'unreachable')
  fake.info = null
  fake.down = true
  e = null
  try { await c.info() } catch (x) { e = x }
  check('a network error is "unreachable"', e && e.code === 'unreachable')
})

section('the certificate is checked, and known serials come from the leaf, never the answer', async () => {
  const dir = freshDir('leaf')
  const id = newIdentity()
  const key = await require('../src/pipe/issuer').newKey()
  const name = '*.' + id.pcid + '.' + TARGET.domain
  const fake = fakeIssuer({ CA })
  const body = await fake.ready({ csr: await svc.makeCsr(key, name), pcid: id.pcid, pub: id.pub }, { body: { serial: '0123ABCD' } })
  const info = svc.saveReady(dir, body, key, name, Date.now())
  const st = S.readState(dir)
  check('the serial kept is the leaf’s own, not the answer’s field', st.certs.length === 1 && st.certs[0].serial === info.serial && st.certs[0].serial !== '0123ABCD')
  check('the SHA-256 kept is the leaf’s', st.certs[0].sha256 === new crypto.X509Certificate(body.cert).fingerprint256.replace(/:/g, '').toLowerCase())
  check('the pass is in pass.json', svc.readPass(dir).pass === body.pass)
  const other = await require('../src/pipe/issuer').newKey()
  let e = null
  try { svc.checkLeaf(body.cert, other, name) } catch (x) { e = x }
  check('a certificate with another key is refused', e && e.code === 'cert-bad')
  e = null
  const wrong = CA.signCsr(await svc.makeCsr(key, name), [name, id.pcid + '.' + TARGET.domain])
  try { svc.checkLeaf(wrong, key, name) } catch (x) { e = x }
  check('a certificate with a second name is refused', e && e.code === 'cert-bad')
})

module.exports = { section, sections, CA, freshDir, TARGET }

if (require.main === module) {
  ;(async () => {
    for (const f of ['pipe-svc-setup.js', 'pipe-svc-hub.js', 'pipe-svc-idle.js']) if (fs.existsSync(path.join(__dirname, f))) require('./' + f)
    for (const [name, fn] of sections.filter(([n]) => !process.env.ONLY || n.includes(process.env.ONLY))) {
      console.log('\n' + name)
      try { await fn() } catch (e) { check(name + ' ran without an exception', false, e && e.stack) }
    }
    finish()
  })()
}
