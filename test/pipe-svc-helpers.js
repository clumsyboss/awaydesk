const EventEmitter = require('events')
const crypto = require('crypto')
const acme = require('acme-client')
const { makeCerts } = require('./pipe-helpers')
const svc = require('../src/pipe/svc')

const REAL_BUILT_IN = Object.assign({}, svc.BUILT_IN)
const useTestService = () => Object.assign(svc.BUILT_IN, { domain: 'pipe.test', abuse: 'abuse@pipe.test' })
const useRealService = () => Object.assign(svc.BUILT_IN, REAL_BUILT_IN)
useTestService()

function fakeIssuer(o) {
  const x = o || {}
  const domain = x.domain || 'pipe.test'
  const CA = x.CA
  const fake = { stored: {}, reqs: [], infos: 0, info: x.info, answers: [], down: false }
  fake.passKey = crypto.generateKeyPairSync('ed25519')
  fake.passKeyPub = Buffer.from(fake.passKey.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64url')
  fake.infoBody = () => fake.info || { v: 1, domain, relay: 'wss://relay.' + domain, registration: x.registration || 'invite', caa: { '@': ['0 issue "letsencrypt.org; validationmethods=dns-01; accounturi=https://ca.test/acct/9"', '0 issuewild "letsencrypt.org; validationmethods=dns-01; accounturi=https://ca.test/acct/9"'], relay: ['0 issue "letsencrypt.org; validationmethods=http-01"', '0 issuewild ";"'] }, passKeys: [fake.passKeyPub] }
  fake.pass = (pcid, pub, exp) => {
    const pass = Buffer.from(JSON.stringify({ v: 1, domain, pcid, pub, exp })).toString('base64url')
    return { pass, passSig: crypto.sign(null, Buffer.from('hubpipe-pass-v1\n' + pass), fake.passKey.privateKey).toString('base64url'), passExp: exp }
  }
  fake.issue = async (csr, extra) => {
    const names = acme.crypto.readCsrDomains(csr).altNames
    const leaf = CA.signCsr(csr, names, (extra && extra.days) || 90)
    return leaf
  }
  fake.ready = async (p, extra) => Object.assign({ state: 'ready', cert: await fake.issue(p.csr, extra), notAfter: Date.now() + 90 * 86400000 }, fake.pass(p.pcid, p.pub, Date.now() + 7 * 86400000), (extra && extra.body) || {})
  fake.fetch = async (url, init) => {
    if (fake.down) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    const u = new URL(url)
    const reply = (status, body) => ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) })
    if (u.pathname === '/v1/info') { fake.infos++; const i = typeof fake.info === 'function' ? fake.info() : fake.infoBody(); return i && i.status ? reply(i.status, i.body) : reply(200, i) }
    const b = JSON.parse(init.body)
    const p = JSON.parse(b.payload)
    p.pub = b.pub
    const hash = crypto.createHash('sha256').update(b.payload).digest('hex')
    const pubKey = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b.pub }, format: 'jwk' })
    const sigOk = crypto.verify(null, Buffer.from('hubissuer-v1\nissuer.' + domain + '\n' + hash), pubKey, Buffer.from(b.sig, 'base64url'))
    const req = { op: u.pathname.slice(4), payload: p, sigOk, raw: b }
    fake.reqs.push(req)
    const scripted = fake.answers.length ? fake.answers.shift() : null
    const a = typeof scripted === 'function' ? await scripted(req) : scripted
    if (a) return reply(a[0], a[1])
    if (req.op === 'forget') return reply(200, { ok: true })
    if (req.op === 'pass') return reply(200, fake.pass(p.pcid, p.pub, Date.now() + 7 * 86400000))
    const k = csrKeyHex(p.csr)
    const names = acme.crypto.readCsrDomains(p.csr).altNames.join(',')
    const kept = fake.stored[p.pcid]
    if (kept && kept.key === k && (kept.names == null || kept.names === names)) return reply(200, kept.body)
    const body = await fake.ready(p)
    fake.stored[p.pcid] = { key: k, names, body }
    return reply(200, body)
  }
  return fake
}

function csrKeyHex(csrPem) {
  const der = Buffer.from(String(csrPem).replace(/-----[^-]+-----/g, '').replace(/\s/g, ''), 'base64')
  const i = der.indexOf(Buffer.from('301306072a8648ce3d0201', 'hex'))
  return i < 2 ? null : der.subarray(i - 2, i + der[i - 1]).toString('hex')
}

function testCa() {
  const fs = require('fs')
  const path = require('path')
  const { execFileSync } = require('child_process')
  const certs = makeCerts([])
  const svc = require('../src/pipe/svc')
  if (svc.TEST_ROOTS) svc.TEST_ROOTS.push(certs.ca)
  const openssl = ['C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'].find((p) => fs.existsSync(p)) || 'openssl'
  certs.signCsr = (csrPem, names, days) => {
    const n = 'csr' + crypto.randomBytes(6).toString('hex')
    fs.writeFileSync(path.join(certs.dir, n + '.csr'), csrPem)
    fs.writeFileSync(path.join(certs.dir, n + '.ext'), 'subjectAltName=' + names.map((x) => 'DNS:' + x).join(',') + '\n')
    execFileSync(openssl, ['x509', '-req', '-in', n + '.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', String(days || 90), '-sha256', '-extfile', n + '.ext', '-out', n + '.pem'], { cwd: certs.dir, stdio: ['ignore', 'ignore', 'pipe'] })
    return fs.readFileSync(path.join(certs.dir, n + '.pem'), 'utf8')
  }
  return certs
}

function fakeRelay(ctl) {
  ctl.sent = ctl.sent || []
  ctl.deny = ctl.deny || []
  return class extends EventEmitter {
    constructor() { super(); (ctl.socks = ctl.socks || []).push(this); this.readyState = 0; setImmediate(() => { this.readyState = 1; this.emit('open') }) }
    send(s) {
      const m = JSON.parse(s)
      ctl.sent.push(m)
      const reply = (o) => setImmediate(() => this.emit('message', Buffer.from(JSON.stringify(o)), false))
      if (m.t === 'hello') {
        const d = ctl.deny.length ? ctl.deny.shift() : null
        if (d) { reply({ t: 'denied', code: d }); setImmediate(() => this.close(4003)) } else reply({ t: 'challenge', nonce: 'n' })
      }
      if (m.t === 'prove') reply(Object.assign({ t: 'ready', session: '0123456789abcdef', dataToken: 'a'.repeat(64), host: 'x', pool: 1 }, ctl.appsDomain ? { appsDomain: ctl.appsDomain } : {}))
      if (m.t === 'forget') setImmediate(() => this.close(1000))
    }
    ping() { setImmediate(() => this.emit('pong')) }
    close(code) { if (this.readyState === 3) return; this.readyState = 3; setImmediate(() => this.emit('close', code || 1000)) }
    terminate() { this.close(1006) }
  }
}

function fakePublicDns(getInfo, o) {
  const { parseCaa } = require('../src/pipe/caa')
  return {
    wrong: false,
    async caa(name) {
      const info = getInfo()
      const d = info.domain
      let list = []
      if (name === d) list = info.caa['@'].map(parseCaa)
      else if (name === 'relay.' + d) list = info.caa.relay.map(parseCaa)
      else if (info.appsDomain && name === info.appsDomain && info.caa.apps) list = info.caa.apps.map(parseCaa)
      if (this.wrong && name === d) list = list.concat([parseCaa('0 issue "other-ca.example"')])
      return [list, list]
    },
    async addresses() { return { A: ['192.0.2.1'], AAAA: [] } },
  }
}

module.exports = { fakeIssuer, testCa, fakeRelay, fakePublicDns, REAL_BUILT_IN, useTestService, useRealService }
