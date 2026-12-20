const crypto = require('crypto')
const tls = require('tls')
const acme = require('acme-client')
const issuer = require('./issuer')
const { parseCaa, caaNone } = require('./caa')
const S = require('./service')

const BUILT_IN = { domain: 'awaydeskapp.com', abuse: 'abuse@awaydeskapp.com' }
const issuerUrlOf = (domain) => 'https://issuer.' + domain
const relayOf = (domain) => 'wss://relay.' + domain

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const OWN_BACKOFF_MS = [1 * MIN, 5 * MIN, 15 * MIN, 60 * MIN]
const TIMEOUT_MS = 60 * 1000

const ERRORS = {
  'bad-request': [400], 'csr-bad': [400], clock: [400], 'too-large': [413], 'bad-proof': [401],
  blocked: [403], closed: [403], 'invite-needed': [403], 'invite-bad': [403], 'unknown-pc': [404], replay: [409],
  rate: [429, true], ceiling: [429, true], 'order-failed': [502, true], busy: [503, true], 'ca-down': [503, true],
}
const BUG = new Set(['bad-request', 'csr-bad', 'too-large'])
const STOP = new Set(['bad-proof', 'blocked', 'closed', 'invite-needed', 'invite-bad'])

const b64ok = (s, bytes) => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]+$/.test(s)) return false
  const b = Buffer.from(s, 'base64url')
  return b.toString('base64url') === s && (bytes == null || b.length === bytes)
}
const isInt = (n) => Number.isInteger(n)
const sha256Hex = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex')

const signedText = (issuerHost, payload) => 'hubissuer-v1\n' + issuerHost + '\n' + sha256Hex(payload)

function signBody(identity, issuerHost, payload) {
  const sig = crypto.sign(null, Buffer.from(signedText(issuerHost, payload), 'utf8'), identity.privateKey).toString('base64url')
  return JSON.stringify({ pub: identity.pub, payload, sig })
}

class SvcError extends Error {
  constructor(code, message) { super(message || code); this.code = code }
}

function serviceTarget(flags) {
  const f = flags || {}
  if (f.issuer || f.domain) {
    if (!f.issuer || !f.domain) throw new SvcError('flags', '--issuer and --domain go together.')
    const domain = String(f.domain).toLowerCase()
    return { domain, issuer: String(f.issuer).replace(/\/+$/, ''), relay: relayOf(domain), relayHost: 'relay.' + domain, issuerHost: 'issuer.' + domain }
  }
  const domain = BUILT_IN.domain
  return { domain, issuer: issuerUrlOf(domain), relay: relayOf(domain), relayHost: 'relay.' + domain, issuerHost: 'issuer.' + domain }
}

function infoShape(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.v !== 1 || typeof j.domain !== 'string' || typeof j.relay !== 'string') return null
  if (!['invite', 'open', 'closed'].includes(j.registration)) return null
  const lists = j.caa && typeof j.caa === 'object' ? [j.caa['@'], j.caa.relay] : []
  if (lists.length !== 2 || !lists.every((l) => Array.isArray(l) && l.every((x) => typeof x === 'string'))) return null
  if (!Array.isArray(j.passKeys) || !j.passKeys.every((k) => b64ok(k, 32))) return null
  return j
}

const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/
function appsDomainOf(info, domain) {
  const a = info && typeof info === 'object' ? info.appsDomain : null
  if (typeof a !== 'string' || !HOST_RE.test(a) || typeof domain !== 'string') return null
  if (a === domain || a.endsWith('.' + domain) || domain.endsWith('.' + a)) return null
  const tail = (d) => d.split('.').slice(-2).join('.')
  if (tail(a) === tail(domain)) return null
  const caa = info.caa && info.caa.apps
  return Array.isArray(caa) && caa.length && caa.every((x) => typeof x === 'string') ? a : null
}

const certNames = (pcid, domain, apps) => ['*.' + pcid + '.' + domain].concat(apps ? ['*.' + pcid + '.' + apps] : [])

function caaWantFromInfo(domain, pcid, info) {
  return Object.assign({ [domain]: info.caa['@'].map(parseCaa), ['relay.' + domain]: info.caa.relay.map(parseCaa) }, caaNone(domain, pcid))
}

const MAX_ANSWER = 256 * 1024
async function readCapped(res) {
  const tooLong = () => new SvcError('answer-too-long', 'The issuer’s answer is longer than 256 KB.')
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text()
    if (Buffer.byteLength(t, 'utf8') > MAX_ANSWER) throw tooLong()
    return t
  }
  const reader = res.body.getReader()
  const parts = []
  let n = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    n += value.length
    if (n > MAX_ANSWER) { reader.cancel().catch(() => {}); throw tooLong() }
    parts.push(value)
  }
  return Buffer.concat(parts).toString('utf8')
}

class IssuerClient {
  constructor(o) {
    this.o = o
    this.target = o.target
    this.fetch = o.fetch || ((...a) => fetch(...a))
    this.now = o.now || (() => Date.now())
    this.random = o.random || Math.random
  }

  get offset() {
    const st = S.readState(this.o.dir)
    const v = st.service && st.service.clockOffset
    return isInt(v) ? v : 0
  }
  setService(fn) {
    const st = S.readState(this.o.dir)
    st.service = Object.assign({}, st.service)
    fn(st.service)
    S.writeState(this.o.dir, st)
  }

  async http(method, path, body) {
    const res = await this.fetch(this.target.issuer + path, {
      method, body, headers: body ? { 'Content-Type': 'application/json' } : {}, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error',
    })
    const text = await readCapped(res)
    let j = null
    try { j = JSON.parse(text) } catch { j = null }
    return { status: res.status, j }
  }

  async info() {
    let r
    try { r = await this.http('GET', '/v1/info') } catch (e) { throw new SvcError('unreachable', 'The issuer could not be reached (' + issuer.safeReason(e) + ').') }
    const j = r.status === 200 ? infoShape(r.j) : null
    if (!j) throw new SvcError('unreachable', 'The issuer’s /v1/info answer is not in the agreed form (HTTP ' + r.status + ').')
    if (j.domain !== this.target.domain || j.relay !== this.target.relay) throw new SvcError('info-mismatch', 'The issuer named another domain or relay than the one built into this Hub.')
    return j
  }

  async once(op, fields) {
    const payload = JSON.stringify(Object.assign({ op, pcid: this.o.identity.pcid, ts: this.now() + this.offset, nonce: crypto.randomBytes(16).toString('base64url'), client: this.o.client || 'remote-cc-hub' }, fields || {}))
    let r
    try { r = await this.http('POST', '/v1/' + op, signBody(this.o.identity, this.target.issuerHost, payload)) } catch (e) {
      return { kind: 'wait', code: 'unreachable', own: true, reason: issuer.safeReason(e) }
    }
    return classify(op, r.status, r.j)
  }

  async send(op, fields) {
    let clock = 0
    let replay = 0
    for (;;) {
      const r = await this.once(op, fields)
      if (r.code === 'clock') {
        const offset = r.now - this.now()
        this.setService((s) => { s.clockOffset = offset })
        if (clock++ === 0) continue
        return { kind: 'stop', code: 'clock', minutes: Math.round(Math.abs(offset) / MIN) }
      }
      if (r.code === 'replay' && replay++ === 0) continue
      if (r.code === 'replay') return { kind: 'wait', code: 'replay', own: true }
      return r
    }
  }

  waitMs(r, attempt) {
    if (!r.own && isInt(r.retry)) return Math.round(Math.min(Math.max(r.retry, 60), 86400) * 1000 * (1 + 0.2 * this.random()))
    return attempt < OWN_BACKOFF_MS.length ? OWN_BACKOFF_MS[attempt] : HOUR
  }
}

const pollMs = (retry) => Math.min(Math.max(retry, 60), 86400) * 1000
const timerMs = (ms) => Math.min(Math.max(0, ms), 2147483647)

function classify(op, status, j) {
  if (status === 200) {
    if (op === 'forget') return j && j.ok === true ? { kind: 'done' } : { kind: 'wait', code: 'bad-answer', own: true }
    const passOk = j && b64ok(j.pass) && b64ok(j.passSig, 64) && isInt(j.passExp)
    if (op === 'pass') return passOk ? { kind: 'ready', body: j } : { kind: 'wait', code: 'bad-answer', own: true }
    const ok = passOk && j.state === 'ready' && typeof j.cert === 'string' && isInt(j.notAfter)
    return ok ? { kind: 'ready', body: j } : { kind: 'wait', code: 'bad-answer', own: true }
  }
  if (status === 202 && (op === 'register' || op === 'cert')) {
    if (j && (j.state === 'queued' || j.state === 'working') && isInt(j.retry) && Object.keys(j).length === 2) return { kind: 'poll', state: j.state, retry: j.retry }
    return { kind: 'wait', code: 'bad-answer', own: true }
  }
  const code = j && typeof j === 'object' && !Array.isArray(j) ? j.error : null
  const spec = typeof code === 'string' && Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code] : null
  const allowed = new Set(['error'].concat(spec && spec[1] ? ['retry'] : [], code === 'clock' ? ['now'] : []))
  const exact = spec && spec[0] === status && Object.keys(j).every((k) => allowed.has(k)) && (!spec[1] || (isInt(j.retry) && j.retry >= 0)) && (code !== 'clock' || isInt(j.now))
  if (!exact) return { kind: 'wait', code: status >= 500 || status === 0 ? 'unreachable' : 'bad-answer', own: true, status }
  if (code === 'clock') return { kind: 'clock', code, now: j.now }
  if (code === 'replay') return { kind: 'replay', code }
  if (code === 'unknown-pc') return op === 'forget' ? { kind: 'done', code } : op === 'register' ? { kind: 'wait', code: 'unreachable', own: true, status } : { kind: 'unknown-pc', code }
  if (spec[1]) return { kind: 'wait', code, retry: j.retry }
  if (BUG.has(code)) return { kind: 'stop', code, bug: true }
  if (STOP.has(code)) return { kind: 'stop', code }
  return { kind: 'wait', code: 'bad-answer', own: true }
}

async function makeCsr(keyPem, names) {
  const [, csr] = await acme.crypto.createCsr({ altNames: [].concat(names) }, keyPem)
  return String(csr)
}

const spki = (k) => crypto.createPublicKey(k).export({ format: 'der', type: 'spki' }).toString('base64')

function checkLeaf(certPem, keyPem, names) {
  let info
  try { info = issuer.certInfo(certPem) } catch { throw new SvcError('cert-bad', 'The certificate from the issuer can’t be read.') }
  const want = [].concat(names)
  if (info.names.length !== want.length || new Set(info.names).size !== want.length || !want.every((n) => info.names.includes(n))) {
    throw new SvcError('cert-bad', 'The certificate from the issuer is not for exactly ' + want.join(' and ') + '.')
  }
  if (spki(acme.crypto.splitPemChain(certPem)[0]) !== spki(keyPem)) throw new SvcError('cert-bad', 'The certificate from the issuer does not hold this PC’s key.')
  return info
}

const TEST_ROOTS = []
let publicRoots = null
const roots = () => (publicRoots || (publicRoots = tls.rootCertificates.map((p) => new crypto.X509Certificate(p)))).concat(TEST_ROOTS.map((p) => new crypto.X509Certificate(p)))
const signs = (ca, x) => { try { return ca.ca && x.checkIssued(ca) && x.verify(ca.publicKey) } catch { return false } }

function proveChain(certPem, now) {
  let xs
  try { xs = acme.crypto.splitPemChain(certPem).map((p) => new crypto.X509Certificate(p)) } catch { xs = [] }
  const bad = (why) => new SvcError('cert-bad', 'The certificate from the issuer ' + why + '.')
  if (!xs.length) throw bad('can’t be read')
  const trusted = roots()
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i]
    if (!(now >= new Date(x.validFrom).getTime() - 15 * MIN && now < new Date(x.validTo).getTime())) throw bad('is not within its dates')
    if (trusted.some((r) => signs(r, x))) return xs[0].issuer
    if (i + 1 >= xs.length || !signs(xs[i + 1], x)) break
  }
  throw bad('does not lead to a public root this PC trusts')
}

function saveReady(dir, body, keyPem, name, now) {
  const info = checkLeaf(body.cert, keyPem, name)
  const offset = (S.readState(dir).service || {}).clockOffset
  const issuerName = proveChain(body.cert, now + (isInt(offset) ? offset : 0))
  const F = S.files(dir)
  S.writeText(F.cert, body.cert)
  savePass(dir, body)
  const st = S.readState(dir)
  if (!(st.certs || []).some((c) => c.serial === info.serial && c.issuer === issuerName)) st.certs = (st.certs || []).filter((c) => c.serial !== info.serial).concat([{ serial: info.serial, sha256: info.sha256, issuer: issuerName, notBefore: info.notBefore, notAfter: info.notAfter, at: now }]).slice(-50)
  st.renewal = { lastOk: now, failedAt: null, error: null, cleanupFailed: false }
  st.service = Object.assign({}, st.service, { lastError: null, retryAt: null })
  delete st.service.pendingInvite
  delete st.service.stopped
  S.writeState(dir, st)
  return info
}

const passFile = (dir) => require('path').join(dir, 'pass.json')
function savePass(dir, body) { S.writeText(passFile(dir), JSON.stringify({ pass: body.pass, passSig: body.passSig, passExp: body.passExp }, null, 2) + '\n') }
function readPass(dir) {
  try { const j = JSON.parse(S.readText(passFile(dir))); return j && typeof j.pass === 'string' && typeof j.passSig === 'string' && isInt(j.passExp) ? j : null } catch { return null }
}

const local = (ms, withTime) => {
  const d = new Date(ms)
  return withTime ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { dateStyle: 'medium' })
}

function sentence(code, o) {
  const x = o || {}
  switch (code) {
    case 'invite-needed': return 'Remote access needs an invite code for now. Enter the code you were given.'
    case 'invite-bad': return 'That invite code didn’t work. It may have been used already or have expired. Ask for a new one.'
    case 'closed': return 'New device connections are paused for now. Nothing on your PC was changed. Please try again later.'
    case 'ceiling':
      if (x.at === 'registration' || !x.at) return 'This week’s slots for new device connections are taken. Your PC will try again by itself on ' + local(x.retryAt || Date.now(), true) + '. You don’t need to do anything.'
      return renewalLine(x)
    case 'ca-down': case 'busy': case 'order-failed': case 'unreachable': case 'rate': case 'bad-answer': case 'replay':
      if (x.at === 'renewal') return renewalLine(x)
      return 'The Awaydesk (beta) service is busy or can’t be reached right now. Your PC will keep trying by itself.'
    case 'blocked': return 'Remote access has been switched off for this PC by the service. If you think this is a mistake, write to ' + BUILT_IN.abuse + '.'
    case 'limit-bytes': return 'Today’s data allowance for Remote access is used up. It starts again at ' + new Date(nextUtcDay(x.now || Date.now())).toLocaleTimeString(undefined, { timeStyle: 'short' }) + '.'
    case 'clock': return 'Your PC’s clock is off by about ' + (x.minutes == null ? '?' : x.minutes) + ' minutes. Set the right time, then try again.'
    case 'bad-request': case 'csr-bad': case 'too-large': return 'Remote access could not be set up (' + code + ')'
    default: return null
  }
}
function nextUtcDay(ms) { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) }

const QUEUED = 'The Awaydesk (beta) service is getting this PC’s certificate. Your PC finishes setting up by itself; you don’t need to do anything.'
const FINISHED = 'Remote access is set up and on.'

const endedLine = (notAfter) => 'Remote access stopped on ' + local(notAfter) + ' because its certificate ran out. Your PC keeps trying to renew it.'

const certRefusedLine = (notAfter) => 'The Awaydesk (beta) service sent a certificate this PC could not check, so this PC did not take it. Remote access keeps working until ' + local(notAfter) + ' with the certificate it has.'

function renewalLine(x) {
  if (!x.notAfter || x.notAfter - (x.now || Date.now()) >= 10 * DAY) return null
  if (x.notAfter <= (x.now || Date.now())) return endedLine(x.notAfter)
  return 'Remote access works until ' + local(x.notAfter) + '. The service that renews it can’t be reached right now; your PC keeps trying.'
}

module.exports = {
  BUILT_IN, serviceTarget, IssuerClient, SvcError, classify, signBody, signedText, infoShape, caaWantFromInfo, appsDomainOf, certNames,
  pollMs, timerMs, makeCsr, checkLeaf, proveChain, TEST_ROOTS, endedLine, certRefusedLine, saveReady, savePass, readPass, passFile, sentence, nextUtcDay, QUEUED, FINISHED, b64ok, OWN_BACKOFF_MS, DAY, HOUR, MIN,
}
