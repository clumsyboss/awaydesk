const crypto = require('crypto')
const dns = require('dns')
const acme = require('acme-client')
const { parseRetryAfterHeader } = require('acme-client/src/util')

const LE_STAGING = acme.directory.letsencrypt.staging
const LE_PRODUCTION = acme.directory.letsencrypt.production
const PUBLIC_RESOLVERS = ['1.1.1.1', '8.8.8.8', '9.9.9.9']
const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const newKey = async () => String(await acme.crypto.createPrivateEcdsaKey('P-256'))

function certInfo(pem) {
  const first = acme.crypto.splitPemChain(String(pem))[0]
  const x = new crypto.X509Certificate(first)
  const notBefore = new Date(x.validFrom).getTime()
  const notAfter = new Date(x.validTo).getTime()
  const names = String(x.subjectAltName || '').split(',').map((s) => s.trim()).filter((s) => s.startsWith('DNS:')).map((s) => s.slice(4).toLowerCase())
  return {
    serial: normSerial(x.serialNumber), sha256: x.fingerprint256.replace(/:/g, '').toLowerCase(), names,
    notBefore, notAfter, renewAt: notBefore + Math.round(((notAfter - notBefore) * 2) / 3),
  }
}
const normSerial = (s) => String(s || '').replace(/[^0-9a-f]/gi, '').replace(/^0+(?=.)/, '').toUpperCase()

function publicTxtResolvers(servers) {
  return (servers || PUBLIC_RESOLVERS).map((ip) => {
    const r = new dns.promises.Resolver({ timeout: 5000, tries: 1 })
    r.setServers([ip])
    return (name) => r.resolveTxt(name).then((recs) => recs.map((chunks) => chunks.join('')), () => [])
  })
}

async function waitForTxt(name, value, o) {
  const opts = o || {}
  const resolvers = opts.resolvers || publicTxtResolvers(opts.servers)
  const timeoutMs = opts.timeoutMs == null ? 10 * 60 * 1000 : opts.timeoutMs
  const everyMs = opts.everyMs == null ? 10 * 1000 : opts.everyMs
  const wait = opts.sleep || sleep
  const now = opts.now || Date.now
  const end = now() + timeoutMs
  for (;;) {
    const seen = await Promise.all(resolvers.map((r) => Promise.resolve().then(() => r(name)).then((v) => v.includes(value), () => false)))
    if (seen.every(Boolean)) return
    if (now() >= end) throw new IssueError('txt-not-visible', 'The DNS record for the certificate did not become visible on public DNS in ' + Math.round(timeoutMs / 1000) + ' seconds.')
    await wait(everyMs)
  }
}

class IssueError extends Error {
  constructor(code, message) { super(message); this.code = code; this.caType = null; this.httpStatus = null; this.retryAfter = null; this.noAnswer = false }
}

const PROBLEM = 'urn:ietf:params:acme:error:'

function watchCa(client) {
  const seen = {}
  const reset = () => Object.assign(seen, { type: null, status: null, retryAfter: null, noAnswer: false, invalid: false })
  reset()
  const read = (resp) => {
    seen.status = Number.isInteger(resp.status) ? resp.status : null
    const ra = parseRetryAfterHeader(resp.headers ? resp.headers['retry-after'] : undefined)
    seen.retryAfter = ra > 0 ? ra : null
    const body = resp.data && typeof resp.data === 'object' ? resp.data : null
    seen.invalid = !!body && body.status === 'invalid'
    let type = null
    if (body && typeof body.type === 'string' && seen.status >= 400) type = body.type
    else if (seen.invalid) {
      const bad = [body].concat(Array.isArray(body.challenges) ? body.challenges : []).find((x) => x && x.error && typeof x.error.type === 'string')
      if (bad) type = bad.error.type
    }
    seen.type = type
  }
  const http = client && client.http
  for (const fname of ['request', 'signedRequest']) {
    if (!http || typeof http[fname] !== 'function') continue
    const orig = http[fname]
    http[fname] = async function (...args) {
      reset()
      try { const resp = await orig.apply(this, args); if (resp) read(resp); return resp } catch (e) {
        if (e && e.response) read(e.response)
        else if (seen.status == null) seen.noAnswer = true
        throw e
      }
    }
  }
  const fields = () => ({
    caType: seen.type == null ? null : seen.type.startsWith(PROBLEM) ? seen.type.slice(PROBLEM.length) : 'other',
    httpStatus: seen.noAnswer ? null : seen.status, retryAfter: seen.retryAfter, noAnswer: seen.noAnswer,
  })
  return { reset, fields, invalid: () => seen.invalid }
}

function csrPublicKey(pem) {
  try {
    const der = Buffer.from(String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
    const tlv = (at, tag) => {
      if (der[at] !== tag) throw new Error('tag')
      let len = der[at + 1]
      let p = at + 2
      if (len & 0x80) { const n = len & 0x7f; if (n < 1 || n > 3) throw new Error('length'); len = 0; for (let i = 0; i < n; i++) len = len * 256 + der[p++] }
      if (p + len > der.length) throw new Error('short')
      return { at, body: p, end: p + len }
    }
    const info = tlv(tlv(0, 0x30).body, 0x30)
    const spki = tlv(tlv(tlv(info.body, 0x02).end, 0x30).end, 0x30)
    return crypto.createPublicKey({ key: der.subarray(spki.at, spki.end), format: 'der', type: 'spki' })
  } catch {
    throw new IssueError('bad-input', 'The certificate request could not be read.')
  }
}

const defaultMakeClient = (o) => new acme.Client(o)

async function joinAccount(client, data) {
  try { await client.createAccount(data) } catch (e) {
    try { await client.createAccount({ onlyReturnExisting: true }) } catch { throw e }
  }
}

async function ensureAccount({ directoryUrl, accountKey, accountUrl, email, makeClient }) {
  const client = (makeClient || defaultMakeClient)({ directoryUrl, accountKey, accountUrl })
  await joinAccount(client, { termsOfServiceAgreed: true, contact: email ? ['mailto:' + email] : undefined })
  return client.getAccountUrl()
}

async function issue(o) {
  const { directoryUrl, accountKey, certKey, dns: adapter } = o
  const names = Array.isArray(o.names) && o.names.length ? o.names : [o.name]
  const name = names[0]
  if (!adapter || typeof adapter.createTxt !== 'function' || typeof adapter.removeTxt !== 'function') throw new IssueError('bad-input', 'No DNS adapter.')
  if (o.csr && certKey) throw new IssueError('bad-input', 'A key or a certificate request, not both.')
  const csrKey = o.csr ? csrPublicKey(o.csr) : null
  const client = (o.makeClient || defaultMakeClient)({ directoryUrl, accountKey, accountUrl: o.accountUrl })
  const log = o.log || (() => {})
  const ca = watchCa(client)
  const step = async (code, sentence, fn) => {
    ca.reset()
    try { return await fn() } catch (e) {
      if (e instanceof IssueError) throw e
      throw Object.assign(new IssueError(code, sentence.replace(/.$/, '') + ' (' + safeReason(e) + ').'), ca.fields())
    }
  }
  await step('account', 'The certificate authority did not accept the account.', () => joinAccount(client, { termsOfServiceAgreed: true }))
  const accountUrl = client.getAccountUrl()
  const csr = o.csr ? o.csr : (await acme.crypto.createCsr({ altNames: names }, certKey))[1]
  const order = await step('order', 'The certificate authority did not take the order.', () => client.createOrder({ identifiers: names.map((value) => ({ type: 'dns', value })) }))
  const authzs = await step('order', 'The certificate authority did not say what to prove.', () => client.getAuthorizations(order))
  const status = new Map((authzs || []).map((a) => [a, a.status]))
  let reused = false
  let result = null
  let failure = null
  try {
    const made = []
    let cleanupFailed = false
    try {
      for (const authz of authzs) {
        const ident = String((authz.identifier && authz.identifier.value) || '').toLowerCase()
        if (!names.some((n) => ident === n.replace(/^\*\./, '').toLowerCase())) throw new IssueError('wrong-authz', 'The certificate authority asked to prove another name.')
        if (o.onAuthz) {
          try { await o.onAuthz(authz.url, authz.status) } catch (e) { throw new IssueError('state', 'The state of the order could not be saved (' + safeReason(e) + ').') }
        }
        if (authz.status === 'valid') { reused = true; continue }
        const challenge = (authz.challenges || []).find((c) => c.type === 'dns-01')
        if (!challenge) throw new IssueError('no-dns-01', 'The certificate authority offered no DNS check.')
        const keyAuth = await client.getChallengeKeyAuthorization(challenge)
        const txtName = '_acme-challenge.' + authz.identifier.value
        await step('dns-create', 'The DNS provider did not take the record for the certificate.', () => adapter.createTxt(txtName, keyAuth))
        made.push([txtName, keyAuth])
        log('issuer: waiting for the DNS record to show on public DNS')
        await waitForTxt(txtName, keyAuth, o.txtWait)
        try {
          await step('challenge', 'The certificate authority did not accept the DNS check.', async () => {
            await client.completeChallenge(challenge)
            await client.waitForValidStatus(challenge)
          })
        } catch (e) {
          if (ca.invalid()) status.set(authz, 'invalid')
          throw e
        }
        status.set(authz, 'valid')
      }
    } finally {
      for (const [n, v] of made) {
        try { await adapter.removeTxt(n, v) } catch (e) { cleanupFailed = true; log('issuer: could not remove the DNS record for the certificate (' + safeReason(e) + ')') }
      }
    }
    const taken = (st) => st && (st.status === 'processing' || st.status === 'valid')
    if (o.takenCheck) {
      const now = await step('finalize', 'The certificate authority did not finish the order.', () => client.getOrder(order))
      if (taken(now)) throw await orderTaken(client, order, now, ca.fields(), o.takenWait)
    }
    const done = await step('finalize', 'The certificate authority did not finish the order.', () => client.finalizeOrder(order, csr)).catch(async (e) => {
      if (o.takenCheck && e.caType === 'orderNotReady') {
        let now = null
        try { now = await client.getOrder(order) } catch { throw e }
        if (taken(now)) throw await orderTaken(client, order, now, { caType: e.caType, httpStatus: e.httpStatus, retryAfter: e.retryAfter, noAnswer: e.noAnswer }, o.takenWait)
      }
      throw e
    })
    const cert = String(await step('download', 'The certificate could not be fetched.', () => client.getCertificate(done && done.finalize ? done : order)))
    const got = ca.fields()
    const info = certInfo(cert)
    const want = names.map((n) => n.toLowerCase())
    if (info.names.length !== want.length || new Set(info.names).size !== want.length || !want.every((n) => info.names.includes(n))) {
      throw Object.assign(new IssueError('wrong-names', 'The certificate is not for exactly ' + names.join(' and ') + '.'), got)
    }
    const pub = (k) => (k instanceof crypto.KeyObject && k.type === 'public' ? k : crypto.createPublicKey(k)).export({ format: 'der', type: 'spki' }).toString('base64')
    if (pub(acme.crypto.splitPemChain(cert)[0]) !== pub(csrKey || certKey)) {
      if (o.takenCheck) throw Object.assign(new IssueError('order-taken', TAKEN), got, { foreignCert: cert })
      throw Object.assign(new IssueError('wrong-key', 'The certificate does not match this PC’s key.'), got)
    }
    result = Object.assign({ cert, accountUrl, cleanupFailed }, info, reused ? { reused } : {})
  } catch (e) {
    failure = e
  }
  const ended = o.deactivate ? await deactivateAll(client, authzs, status, log) : null
  if (failure) {
    if (failure && typeof failure === 'object') Object.assign(failure, ended || {}, reused ? { reused } : {})
    throw failure
  }
  return Object.assign(result, ended || {})
}

const TAKEN = 'Someone else with this account finished the order first.'

async function orderTaken(client, order, st, fields, wait) {
  const w = wait || {}
  const everyMs = w.everyMs == null ? 5000 : w.everyMs
  const end = Date.now() + (w.timeoutMs == null ? 60000 : w.timeoutMs)
  let foreignCert = null
  try {
    let now = st
    while (now && now.status === 'processing' && Date.now() < end) {
      await (w.sleep || sleep)(everyMs)
      now = await client.getOrder(order)
    }
    if (now && now.status === 'valid' && now.certificate) foreignCert = String(await client.getCertificate(now))
  } catch { foreignCert = null }
  return Object.assign(new IssueError('order-taken', TAKEN), fields, { foreignCert })
}

async function deactivateAll(client, authzs, status, log) {
  const deactivated = []
  const deactivateFailed = []
  for (const authz of authzs || []) {
    const st = status.get(authz)
    if (!authz || !authz.url || (st !== 'pending' && st !== 'valid')) continue
    try {
      const r = await client.deactivateAuthorization(authz)
      if (r && ['deactivated', 'invalid', 'expired', 'revoked'].includes(r.status)) deactivated.push(authz.url)
      else throw new Error('status')
    } catch (e) {
      deactivateFailed.push(authz.url)
      log('issuer: could not deactivate a check of the order (' + safeReason(e) + ')')
    }
  }
  return { deactivated, deactivateFailed }
}

function safeReason(e) {
  if (!e) return 'unknown'
  if (e.code && typeof e.code === 'string') return e.code.slice(0, 40)
  const status = e.response && e.response.status
  if (status) return 'HTTP ' + status
  if (e.safeMessage) return String(e.safeMessage).slice(0, 120)
  return (e.name || 'Error').slice(0, 40)
}

class Renewal {
  constructor(o) {
    this.o = o
    this.t = o.timers || { setTimeout, clearTimeout, now: () => Date.now() }
    this.mono = this.t.mono || (o.timers ? this.t.now : () => performance.now())
    this.retryMs = o.retryMs || DAY
    this.minGapMs = o.minGapMs || HOUR
    this.timer = null
    this.nextAt = null
    this.running = false
    this.failedAt = null
    this.triedMono = null
  }
  start() { this.plan() }
  stop() { if (this.timer) this.t.clearTimeout(this.timer); this.timer = null; this.nextAt = null }
  gapLeft() { return this.triedMono == null ? 0 : Math.max(0, this.minGapMs - (this.mono() - this.triedMono)) }
  plan(at) {
    this.stop()
    const info = this.o.info()
    const now = this.t.now()
    const want = at != null ? at : info ? info.renewAt : now
    const when = Math.max(want, now + this.gapLeft())
    this.nextAt = when
    const delay = Math.min(Math.max(0, when - this.t.now()), 20 * DAY)
    this.timer = this.t.setTimeout(() => {
      this.timer = null
      if (this.t.now() >= when) this.run()
      else this.plan(when)
    }, delay)
    if (this.timer && this.timer.unref) this.timer.unref()
  }
  async run() {
    if (this.running) return
    if (this.gapLeft() > 0) { this.plan(); return }
    this.running = true
    this.triedMono = this.mono()
    try {
      await this.o.renew()
      this.running = false
      const info = this.o.info()
      if (info && info.renewAt <= this.t.now()) {
        this.failedAt = this.t.now()
        if (this.o.onResult) this.o.onResult(true)
        if (this.o.log) this.o.log('issuer: the new certificate is already due for renewal; the next try is in a day')
        this.plan(this.t.now() + this.retryMs)
        return
      }
      this.failedAt = null
      if (this.o.onResult) this.o.onResult(true)
      this.plan()
    } catch (e) {
      this.failedAt = this.t.now()
      this.running = false
      if (this.o.onResult) this.o.onResult(false, e)
      this.plan(this.t.now() + this.retryMs)
    }
  }
}

module.exports = { issue, ensureAccount, newKey, certInfo, normSerial, waitForTxt, publicTxtResolvers, Renewal, IssueError, safeReason, LE_STAGING, LE_PRODUCTION }
