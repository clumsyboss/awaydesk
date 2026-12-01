const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const acme = require('acme-client')
const { check, finish, makeCerts } = require('./pipe-helpers')
const issuer = require('../src/pipe/issuer')

const B = 'https://ca.fake.test'
const NAME = '*.abcdefghij2345672345.example.test'
const BASE = 'abcdefghij2345672345.example.test'
const P = 'urn:ietf:params:acme:error:'
const OPENSSL = ['C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'].find((p) => fs.existsSync(p)) || 'openssl'
const CA = makeCerts([])
process.on('exit', () => CA.cleanup())
const FOREIGN = CA.add({ name: 'foreign', sans: ['DNS:' + NAME] }).cert + CA.ca

function signCsr(csrPem) {
  const n = 'csr' + Math.random().toString(36).slice(2)
  fs.writeFileSync(path.join(CA.dir, n + '.csr'), csrPem)
  fs.writeFileSync(path.join(CA.dir, n + '.ext'), 'subjectAltName=DNS:' + NAME + '\n')
  execFileSync(OPENSSL, ['x509', '-req', '-in', n + '.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-sha256', '-extfile', n + '.ext', '-out', n + '.pem'], { cwd: CA.dir, stdio: ['ignore', 'ignore', 'pipe'] })
  return fs.readFileSync(path.join(CA.dir, n + '.pem'), 'utf8') + CA.ca
}

function fakeCa(o) {
  const opts = o || {}
  const ev = []
  const n = {}
  const st = { authz: opts.authz || 'pending', chall: opts.authz === 'valid' ? 'valid' : 'pending', cert: null, order: null }
  const authz = () => ({ status: st.authz, identifier: { type: 'dns', value: opts.ident || BASE }, wildcard: true,
    challenges: [Object.assign({ type: 'dns-01', url: B + '/chall/1', token: 'tok', status: st.chall }, st.chall === 'invalid' ? { error: { type: P + 'dns', detail: 'no TXT' } } : {})] })
  const order = (s) => Object.assign({ status: s || st.order || (st.authz === 'valid' ? 'ready' : 'pending'), identifiers: [{ type: 'dns', value: NAME }],
    authorizations: [B + '/authz/1'], finalize: B + '/order/1/fin' }, (s || st.order) === 'valid' ? { certificate: B + '/cert/1' } : {})
  const ok = (data, status, headers) => ({ status: status || 200, data, headers: Object.assign({ 'replay-nonce': 'n' + Math.random() }, headers || {}) })
  async function adapter(config) {
    const u = config.url.replace(B, '')
    let payload = null
    if (config.method === 'post') {
      const jws = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
      payload = jws.payload === '' ? '' : JSON.parse(Buffer.from(jws.payload, 'base64url').toString())
    }
    const route = config.method === 'get' && u === '/dir' ? 'dir' : config.method === 'head' ? 'nonce' : u === '/acct' ? 'account' : u === '/new-order' ? 'order'
      : u === '/authz/1' ? (payload === '' ? 'authz' : 'deactivate') : u === '/chall/1' ? (payload === '' ? 'chall-read' : 'answer')
        : u === '/order/1/fin' ? 'finalize' : u === '/order/1' ? 'order-read' : u === '/cert/1' ? 'cert' : 'unknown'
    n[route] = (n[route] || 0) + 1
    if (!['dir', 'nonce', 'account'].includes(route)) ev.push(route)
    let resp = opts.answer ? opts.answer(route, n[route], payload) : undefined
    if (resp === 'none') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', config })
    if (!resp) {
      if (route === 'dir') resp = ok({ newNonce: B + '/nonce', newAccount: B + '/acct', newOrder: B + '/new-order', revokeCert: B + '/revoke', keyChange: B + '/key' })
      else if (route === 'nonce') resp = ok('')
      else if (route === 'account') resp = ok({ status: 'valid' }, 201, { location: B + '/acct/1' })
      else if (route === 'order') resp = ok(order(), 201, { location: B + '/order/1' })
      else if (route === 'authz') resp = ok(authz())
      else if (route === 'deactivate') { st.authz = 'deactivated'; resp = ok(authz()) }
      else if (route === 'answer') { st.chall = opts.challenge === 'invalid' ? 'invalid' : 'valid'; st.authz = st.chall; resp = ok(authz().challenges[0]) }
      else if (route === 'chall-read') resp = ok(authz().challenges[0])
      else if (route === 'finalize') {
        st.cert = opts.cert || signCsr('-----BEGIN CERTIFICATE REQUEST-----\n' + Buffer.from(payload.csr, 'base64url').toString('base64') + '\n-----END CERTIFICATE REQUEST-----\n')
        st.order = 'valid'
        resp = ok(order())
      } else if (route === 'order-read') {
        const list = opts.orderReads
        const s = list ? list[Math.min(n[route], list.length) - 1] : null
        resp = ok(order(s))
      } else if (route === 'cert') resp = ok(st.cert || FOREIGN, 200, { 'content-type': 'application/pem-certificate-chain' })
      else resp = ok({ type: P + 'malformed' }, 404)
    }
    resp = Object.assign({ config, statusText: '', request: {} }, resp, { headers: Object.assign({ 'replay-nonce': 'n' + Math.random() }, resp.headers || {}) })
    throw Object.assign(new Error('Request failed with status code ' + resp.status), { config, response: resp })
  }
  return { ev, n, st, adapter }
}

let current = null
acme.axios.defaults.adapter = (config) => current.adapter(config)
acme.axios.defaults.acmeSettings.retryMaxAttempts = 0

function zone(ev) {
  const recs = new Map()
  return {
    dns: {
      async createTxt(n, v) { ev.push('txt-create'); recs.set(n, v) },
      async removeTxt(n) { ev.push('txt-remove'); recs.delete(n) },
    },
    txtWait: { resolvers: [async (n) => (recs.has(n) ? [recs.get(n)] : [])], everyMs: 1, timeoutMs: 30 },
  }
}

const want = (title) => { const only = process.env.ISSUE_SVC_ONLY; if (only && !title.includes(only)) return false; console.log(title); return true }

let accountKey = null
let certKey = null
async function run(caOpts, more) {
  const ca = fakeCa(caOpts)
  current = ca
  const z = zone(ca.ev)
  let r = null
  let err = null
  try {
    r = await issuer.issue(Object.assign({ directoryUrl: B + '/dir', accountKey, certKey, name: NAME, dns: z.dns, txtWait: z.txtWait }, more || {}))
  } catch (e) { err = e }
  return { r, err, ev: ca.ev, ca }
}
const problem = (type, status, headers) => ({ status, data: { type, detail: 'x' }, headers: Object.assign({ 'content-type': 'application/problem+json' }, headers || {}) })
const len = (a) => (Array.isArray(a) ? a.length : -1)
const fieldsOf = (e) => e && JSON.stringify([e.code, e.caType, e.httpStatus, e.retryAfter, e.noAnswer])

async function main() {
  accountKey = await issuer.newKey()
  certKey = await issuer.newKey()

  if (want('Without the new options')) {
    const { r, ev } = await run()
    check('an order works through the real acme-client against the fake CA', !!r && r.names[0] === NAME)
    check('the result has no new fields', !!r && !('reused' in r) && !('deactivated' in r) && !('deactivateFailed' in r))
    check('no deactivation is sent', !ev.includes('deactivate') && !ev.includes('order-read'), ev.join(' '))
    const before = JSON.stringify(acme.axios.defaults.acmeSettings) + acme.axios.defaults.timeout
    await run()
    check('issue() leaves acme-client\'s global settings as they were', before === JSON.stringify(acme.axios.defaults.acmeSettings) + acme.axios.defaults.timeout)
  }

  if (want('CA problems on IssueError')) for (const t of ['rateLimited', 'unauthorized', 'dns', 'caa', 'incorrectResponse', 'connection', 'rejectedIdentifier', 'serverInternal', 'malformed', 'badNonce']) {
    const { err } = await run({ answer: (route) => (route === 'order' ? problem(P + t, t === 'serverInternal' ? 500 : 400) : undefined) })
    check('a ' + t + ' problem to the new order: code order, caType ' + t, fieldsOf(err) === JSON.stringify(['order', t, t === 'serverInternal' ? 500 : 400, null, false]), fieldsOf(err))
  }
  if (!process.env.ISSUE_SVC_ONLY || 'CA problems on IssueError'.includes(process.env.ISSUE_SVC_ONLY)) {
    const { err } = await run({ answer: (route) => (route === 'order' ? problem('urn:example:error:odd', 400) : undefined) })
    check('a problem type with another prefix: caType other', fieldsOf(err) === JSON.stringify(['order', 'other', 400, null, false]), fieldsOf(err))
    const { err: e2 } = await run({ answer: (route) => (route === 'finalize' ? { status: 500, data: '' } : undefined) })
    check('a 500 with no problem document at finalize: caType null, httpStatus 500', fieldsOf(e2) === JSON.stringify(['finalize', null, 500, null, false]), fieldsOf(e2))
    const { err: e3 } = await run({ challenge: 'invalid' })
    check('a challenge read as invalid: caType from its error (dns), httpStatus 200', fieldsOf(e3) === JSON.stringify(['challenge', 'dns', 200, null, false]), fieldsOf(e3))
    check('... and the code and sentence are today\'s', !!e3 && e3.message.startsWith('The certificate authority did not accept the DNS check'))
  }

  if (want('A 429 with Retry-After, and a 5xx')) {
    const { err } = await run({ answer: (route) => (route === 'order' ? problem(P + 'rateLimited', 429, { 'retry-after': '3600' }) : undefined) })
    check('429 rateLimited with Retry-After 3600: retryAfter 3600', fieldsOf(err) === JSON.stringify(['order', 'rateLimited', 429, 3600, false]), fieldsOf(err))
    const when = new Date(Date.now() + 120000).toUTCString()
    const { err: e2 } = await run({ answer: (route) => (route === 'order' ? problem(P + 'rateLimited', 429, { 'retry-after': when }) : undefined) })
    check('Retry-After as an HTTP date two minutes ahead: about 120 seconds', !!e2 && Number.isInteger(e2.retryAfter) && e2.retryAfter > 100 && e2.retryAfter <= 121, String(e2 && e2.retryAfter))
    const { err: e3 } = await run({ answer: (route) => (route === 'order' ? problem(P + 'serverInternal', 503, { 'retry-after': '30' }) : undefined) })
    check('503 serverInternal with Retry-After 30', fieldsOf(e3) === JSON.stringify(['order', 'serverInternal', 503, 30, false]), fieldsOf(e3))
    const { err: e4 } = await run({ answer: (route) => (route === 'dir' ? { status: 502, data: '' } : undefined) })
    check('a 502 from the directory (read outside a signed request): code account, httpStatus 502, noAnswer false', fieldsOf(e4) === JSON.stringify(['account', null, 502, null, false]), fieldsOf(e4))
    const { err: e5 } = await run({ answer: (route) => (route === 'nonce' ? { status: 503, data: '', headers: { 'replay-nonce': undefined } } : undefined) })
    check('a 503 to the nonce request: httpStatus 503, noAnswer false', fieldsOf(e5) === JSON.stringify(['account', null, 503, null, false]), fieldsOf(e5))
  }

  if (want('A request with no answer')) {
    const { err } = await run({ answer: (route) => (route === 'order' ? 'none' : undefined) })
    check('no answer to the new order: noAnswer true, httpStatus and caType null', fieldsOf(err) === JSON.stringify(['order', null, null, null, true]), fieldsOf(err))
    const { err: e2 } = await run({ answer: (route) => (route === 'dir' ? 'none' : undefined) })
    check('no answer to the directory (the first request): noAnswer true', fieldsOf(e2) === JSON.stringify(['account', null, null, null, true]), fieldsOf(e2))
    const { err: e3 } = await run({ answer: (route) => (route === 'cert' ? 'none' : undefined) })
    check('no answer to the download: code download, noAnswer true', fieldsOf(e3) === JSON.stringify(['download', null, null, null, true]), fieldsOf(e3))
    const { err: e4 } = await run({ answer: (route, k) => (route === 'answer' && k === 1 ? 'none' : undefined) })
    check('no answer when the challenge is answered: code challenge, noAnswer true', fieldsOf(e4) === JSON.stringify(['challenge', null, null, null, true]), fieldsOf(e4))
  }

  if (want('A retried badNonce leaves nothing behind')) {
    const bad = (route, k) => (route === 'order' && k === 1 ? problem(P + 'badNonce', 400) : undefined)
    const { r, ca } = await run({ answer: bad })
    check('a badNonce the library retried: the order works', !!r && ca.n.order === 2)
    const { err } = await run({ answer: (route, k) => bad(route, k) || (route === 'finalize' ? { status: 500, data: '' } : undefined) })
    check('then a 500 with no type at finalize: caType null, not badNonce', fieldsOf(err) === JSON.stringify(['finalize', null, 500, null, false]), fieldsOf(err))
    const { err: e2 } = await run({ answer: (route, k) => (route === 'order' && k === 1 ? problem(P + 'badNonce', 400) : route === 'order' ? 'none' : undefined) })
    check('a badNonce whose retry gets no answer: noAnswer true, caType null', fieldsOf(e2) === JSON.stringify(['order', null, null, null, true]), fieldsOf(e2))
    const { err: e3 } = await run({ answer: (route, k) => (route === 'finalize' && k === 1 ? problem(P + 'badNonce', 400) : undefined) }, { dns: { createTxt: async () => { throw new Error('down') }, removeTxt: async () => {} } })
    check('a failing DNS step of our own: noAnswer false, CA fields null', fieldsOf(e3) === JSON.stringify(['dns-create', null, null, null, false]), fieldsOf(e3))
    const { err: e4 } = await run({}, { txtWait: { resolvers: [async () => []], everyMs: 1, timeoutMs: 5 } })
    check('txt-not-visible: noAnswer false, CA fields null', fieldsOf(e4) === JSON.stringify(['txt-not-visible', null, null, null, false]), fieldsOf(e4))
  }

  if (want('deactivate')) {
    const { r, ev } = await run({}, { deactivate: true })
    check('after a success: deactivated holds the authorization, nothing failed', !!r && JSON.stringify(r.deactivated) === JSON.stringify([B + '/authz/1']) && JSON.stringify(r.deactivateFailed) === '[]')
    const fi = ev.indexOf('finalize')
    const ce = ev.indexOf('cert')
    const de = ev.indexOf('deactivate')
    check('deactivation after finalize and after the download, never before', fi >= 0 && ce > fi && de > ce && ev.lastIndexOf('deactivate') === de, ev.join(' '))
    const f1 = await run({ answer: (route) => (route === 'deactivate' ? { status: 500, data: '' } : undefined) }, { deactivate: true })
    check('a failed deactivation does not fail the order: deactivateFailed holds it', !!f1.r && JSON.stringify(f1.r.deactivated) === '[]' && JSON.stringify(f1.r.deactivateFailed) === JSON.stringify([B + '/authz/1']))
    const f2 = await run({ answer: (route) => (route === 'deactivate' ? 'none' : undefined) }, { deactivate: true })
    check('a deactivation with no answer: the order still works, deactivateFailed holds it', !!f2.r && len(f2.r.deactivateFailed) === 1)
    const f3 = await run({ answer: (route) => (route === 'deactivate' ? { status: 200, data: { status: 'valid' } } : undefined) }, { deactivate: true })
    check('a 200 that still says valid counts as failed', !!f3.r && len(f3.r.deactivateFailed) === 1 && len(f3.r.deactivated) === 0)
    const g = await run({ answer: (route) => (route === 'finalize' ? problem(P + 'badCSR', 400) : undefined) }, { deactivate: true })
    check('a failed finalize: the error carries deactivated, sent after finalize', !!g.err && g.err.code === 'finalize' && g.err.caType === 'badCSR' && len(g.err.deactivated) === 1 && g.ev.indexOf('deactivate') > g.ev.indexOf('finalize'), g.ev.join(' '))
    const h = await run({ challenge: 'invalid' }, { deactivate: true })
    check('a failed challenge: the authorization is invalid, so none is sent and both lists are empty', !!h.err && h.err.code === 'challenge' && !h.ev.includes('deactivate') && len(h.err.deactivated) === 0 && len(h.err.deactivateFailed) === 0, h.ev.join(' '))
    const k = await run({ answer: (route) => (route === 'answer' ? 'none' : undefined) }, { deactivate: true })
    check('a challenge answer with no reply: the authorization was last seen pending, so it is deactivated', !!k.err && k.err.noAnswer === true && len(k.err.deactivated) === 1, k.ev.join(' '))
    check('... after the TXT record was removed', k.ev.indexOf('deactivate') > k.ev.indexOf('txt-remove'), k.ev.join(' '))
    const m = await run({}, { deactivate: true, dns: { createTxt: async () => { throw new Error('down') }, removeTxt: async () => {} } })
    check('a failed DNS step: the pending authorization is deactivated too', !!m.err && m.err.code === 'dns-create' && len(m.err.deactivated) === 1)
  }

  if (want('onAuthz and reused')) {
    const seen = []
    let evAtHook = null
    const ca = await run({}, { onAuthz: async (url, status) => { seen.push([url, status]); evAtHook = current.ev.slice() } })
    check('a fresh authorization: the hook gets its URL and pending', !!ca.r && JSON.stringify(seen) === JSON.stringify([[B + '/authz/1', 'pending']]))
    check('... before the TXT record and before the challenge is answered', !!evAtHook && !evAtHook.includes('answer') && !evAtHook.includes('txt-create'), String(evAtHook))
    check('... and the result does not say reused', !!ca.r && !('reused' in ca.r))
    const seen2 = []
    const re = await run({ authz: 'valid' }, { deactivate: true, onAuthz: async (url, status) => { seen2.push([url, status, current.ev.slice()]) } })
    check('a reused authorization: the hook gets valid', JSON.stringify(seen2.map((s) => s.slice(0, 2))) === JSON.stringify([[B + '/authz/1', 'valid']]))
    check('... before the order goes on (nothing finalized yet)', seen2.length === 1 && !seen2[0][2].includes('finalize'))
    check('... the result says reused: true, no TXT record, no challenge answered', !!re.r && re.r.reused === true && !re.ev.includes('txt-create') && !re.ev.includes('answer'), re.ev.join(' '))
    check('... and the reused one is deactivated like any other', !!re.r && len(re.r.deactivated) === 1)
    const re2 = await run({ authz: 'valid', answer: (route) => (route === 'finalize' ? problem(P + 'badCSR', 400) : undefined) })
    check('a reused authorization and a failed order: the error says reused: true', !!re2.err && re2.err.reused === true)
    const th = await run({}, { deactivate: true, onAuthz: async () => { throw new Error('disk full') } })
    check('a hook that throws: code state, the order stops there', !!th.err && th.err.code === 'state' && !th.ev.includes('txt-create') && !th.ev.includes('answer') && !th.ev.includes('finalize'), th.ev.join(' '))
    check('... the sentence names no detail beyond a code, and the CA fields are null', !!th.err && /^The state of the order could not be saved \(Error\)\.$/.test(th.err.message) && th.err.noAnswer === false && th.err.httpStatus === null, th.err && th.err.message)
    check('... and the authorization is still deactivated', !!th.err && len(th.err.deactivated) === 1)
    const th2 = await run({}, { onAuthz: async () => { throw new issuer.IssueError('x', 'y') } })
    check('a hook that throws an IssueError: still code state', !!th2.err && th2.err.code === 'state')
  }

  if (want('takenCheck')) {
    const ok = await run({}, { takenCheck: true })
    check('an order that is ready before finalize: it goes on', !!ok.r && ok.ev.indexOf('order-read') < ok.ev.indexOf('finalize'), ok.ev.join(' '))
    const p = await run({ orderReads: ['processing', 'processing', 'valid'] }, { takenCheck: true, deactivate: true, takenWait: { everyMs: 1 } })
    check('processing just before finalize: order-taken, our finalize never sent', !!p.err && p.err.code === 'order-taken' && !p.ev.includes('finalize'), p.ev.join(' '))
    check('... foreignCert is the certificate read once the order is valid', !!p.err && p.err.foreignCert === FOREIGN)
    check('... and deactivation still runs', !!p.err && len(p.err.deactivated) === 1)
    const v = await run({ orderReads: ['valid'] }, { takenCheck: true })
    check('valid just before finalize: order-taken with foreignCert', !!v.err && v.err.code === 'order-taken' && v.err.foreignCert === FOREIGN && !v.ev.includes('finalize'))
    const slow = await run({ orderReads: ['processing'] }, { takenCheck: true, takenWait: { everyMs: 1, timeoutMs: 30 } })
    check('processing to the end of the wait: order-taken with foreignCert null', !!slow.err && slow.err.code === 'order-taken' && slow.err.foreignCert === null)
    const nr = await run({ orderReads: ['ready', 'valid'], answer: (route) => (route === 'finalize' ? problem(P + 'orderNotReady', 403) : undefined) }, { takenCheck: true })
    check('finalize refused with orderNotReady and the order then valid: order-taken', !!nr.err && nr.err.code === 'order-taken' && nr.err.foreignCert === FOREIGN && nr.err.caType === 'orderNotReady', fieldsOf(nr.err))
    const nr2 = await run({ orderReads: ['ready', 'pending'], answer: (route) => (route === 'finalize' ? problem(P + 'orderNotReady', 403) : undefined) }, { takenCheck: true })
    check('orderNotReady and the order then pending: the finalize error as it is', !!nr2.err && nr2.err.code === 'finalize' && nr2.err.caType === 'orderNotReady')
    const nr3 = await run({ orderReads: ['valid'], answer: (route) => (route === 'finalize' ? problem(P + 'orderNotReady', 403) : undefined) })
    check('orderNotReady without takenCheck: the finalize error, no order read', !!nr3.err && nr3.err.code === 'finalize' && !nr3.ev.includes('order-read'))
    const wk = await run({ cert: FOREIGN }, { takenCheck: true, deactivate: true })
    check('a certificate with another key: order-taken with that certificate', !!wk.err && wk.err.code === 'order-taken' && wk.err.foreignCert === FOREIGN && len(wk.err.deactivated) === 1)
    const wk2 = await run({ cert: FOREIGN })
    check('... and without takenCheck: wrong-key as today', !!wk2.err && wk2.err.code === 'wrong-key' && wk2.err.message === 'The certificate does not match this PC’s key.')
  }

  if (want('csr instead of certKey')) {
    const key = await issuer.newKey()
    const [, csr] = await acme.crypto.createCsr({ altNames: [NAME] }, key)
    const ca = fakeCa()
    current = ca
    const z = zone(ca.ev)
    let r = null
    let err = null
    try { r = await issuer.issue({ directoryUrl: B + '/dir', accountKey, csr: String(csr), name: NAME, dns: z.dns, txtWait: z.txtWait }) } catch (e) { err = e }
    const pub = (k) => require('crypto').createPublicKey(k).export({ format: 'der', type: 'spki' }).toString('base64')
    check('an order from a CSR: the certificate holds the CSR\'s key', !!r && pub(acme.crypto.splitPemChain(r.cert)[0]) === pub(key), err && err.message)
    const other = await issuer.newKey()
    const [, csr2] = await acme.crypto.createCsr({ altNames: [NAME] }, other)
    current = fakeCa({ cert: r ? r.cert : FOREIGN })
    try { await issuer.issue({ directoryUrl: B + '/dir', accountKey, csr: String(csr2), name: NAME, dns: z.dns, txtWait: z.txtWait }); err = null } catch (e) { err = e }
    check('a certificate whose key is not the CSR\'s: wrong-key', !!err && err.code === 'wrong-key')
    let e2 = null
    try { await issuer.issue({ directoryUrl: B + '/dir', accountKey, certKey, csr: String(csr), name: NAME, dns: z.dns }) } catch (e) { e2 = e }
    check('both certKey and csr: bad-input', !!e2 && e2.code === 'bad-input')
    current = fakeCa()
    let e3 = null
    try { await issuer.issue({ directoryUrl: B + '/dir', accountKey, csr: '-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----\n', name: NAME, dns: z.dns }) } catch (e) { e3 = e }
    check('a CSR that cannot be read: bad-input, before anything is asked of the CA', !!e3 && e3.code === 'bad-input' && current.ev.length === 0 && !current.n.dir)
  }
}

main().then(finish, (e) => { console.error('FAIL', e && (e.stack || e)); check('the issuer service tests ran to the end', false, String(e && e.message)); finish() })
