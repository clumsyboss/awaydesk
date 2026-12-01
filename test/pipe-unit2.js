const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const tls = require('tls')
const net = require('net')
const { execFileSync } = require('child_process')
const { check, fakeTimers, makeCerts, sleep } = require('./pipe-helpers')
const issuer = require('../src/pipe/issuer')
const { compare, Watch } = require('../src/pipe/watch')
const { cloudflare } = require('../src/pipe/dns-cloudflare')
const { innerTls } = require('../src/pipe/client')
const { runCommand, caaWanted, caaExact, consoleIo, askHiddenTty } = require('../src/pipe/setup')
const S = require('../src/pipe/service')

const sections = []
const section = (name, fn) => sections.push([name, fn])
const TOKEN = 'tEsT-Dns-T0ken-' + 'x7Q2'.repeat(6)
const OPENSSL = ['C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'].find((p) => fs.existsSync(p)) || 'openssl'
const CA = makeCerts([])
process.on('exit', () => CA.cleanup())

function signCsr(csrPem, names, days) {
  const n = 'csr' + Math.random().toString(36).slice(2)
  fs.writeFileSync(path.join(CA.dir, n + '.csr'), csrPem)
  fs.writeFileSync(path.join(CA.dir, n + '.ext'), 'subjectAltName=' + names.map((x) => 'DNS:' + x).join(',') + '\n')
  execFileSync(OPENSSL, ['x509', '-req', '-in', n + '.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', String(days || 90), '-sha256', '-extfile', n + '.ext', '-out', n + '.pem'], { cwd: CA.dir, stdio: ['ignore', 'ignore', 'pipe'] })
  return fs.readFileSync(path.join(CA.dir, n + '.pem'), 'utf8') + CA.ca
}

function fakeCa(o) {
  const opts = o || {}
  const calls = []
  return { calls, makeClient: () => ({
    async createAccount() { calls.push('account'); if (opts.fail === 'account') throw Object.assign(new Error('x'), { response: { status: 400 } }) },
    getAccountUrl: () => 'https://ca.test/acct/1',
    async createOrder(o2) { calls.push('order'); if (opts.fail === 'order') throw Object.assign(new Error('x'), { response: { status: 403 } }); return { id: 1, name: o2.identifiers[0].value } },
    async getAuthorizations(order) { return [{ status: 'pending', identifier: { value: order.name.replace(/^\*\./, '') }, wildcard: true, challenges: [{ type: 'http-01' }, { type: 'dns-01', token: 't' }] }] },
    async getChallengeKeyAuthorization() { return 'digest-123' },
    async completeChallenge() { calls.push('complete'); if (opts.fail === 'challenge') throw new Error('invalid') },
    async waitForValidStatus() {},
    async finalizeOrder(order, csr) { calls.push('finalize'); order.csr = csr },
    async getCertificate(order) { calls.push('cert'); return signCsr(String(order.csr), [opts.wrongName || order.name], opts.days) },
  }) }
}

function fakeZone(o) {
  const opts = o || {}
  const recs = new Map()
  const k = (n, t) => n.toLowerCase() + '|' + t
  const calls = []
  const dns = {
    async createTxt(n, v) { calls.push('createTxt ' + n); if (opts.failCreate) throw new Error('down'); recs.set(k(n, 'TXT'), (recs.get(k(n, 'TXT')) || []).concat([v])) },
    async removeTxt(n, v) { calls.push('removeTxt ' + n); if (opts.failRemove) throw new Error('down'); recs.set(k(n, 'TXT'), (recs.get(k(n, 'TXT')) || []).filter((x) => x !== v)) },
    async list(n, t) { return (recs.get(k(n, t)) || []).map((value) => ({ name: n, type: t, value })) },
    async replace(n, t, values) { calls.push('replace ' + t + ' ' + n); recs.set(k(n, t), values.slice()) },
    async remove(n, t) { calls.push('remove ' + t + ' ' + n); recs.delete(k(n, t)) },
    async removeValues(n, t, values) { calls.push('removeValues ' + t + ' ' + n); recs.set(k(n, t), (recs.get(k(n, t)) || []).filter((r) => !values.some((v) => JSON.stringify(v) === JSON.stringify(r)))) },
  }
  const extraCaa = opts.extraCaa || []
  return {
    recs, calls, dns,
    resolvers: [0, 1].map(() => async (n) => (opts.hidden ? [] : recs.get(k(n, 'TXT')) || [])),
    publicDns: {
      async caa(n) { const l = (recs.get(k(n, 'CAA')) || []).concat(n.startsWith('relay.') ? [] : extraCaa); return [l, l] },
      async addresses(n) { return { A: recs.get(k(n, 'A')) || [], AAAA: recs.get(k(n, 'AAAA')) || [] } },
    },
  }
}

const NAME = '*.abcdefghij2345672345.example.test'
const quickWait = { everyMs: 1, timeoutMs: 30 }

section('the issuer with a fake CA and a fake DNS adapter', async () => {
  const certKey = await issuer.newKey()
  const accountKey = await issuer.newKey()
  const base = { directoryUrl: 'https://ca.test/dir', accountKey, certKey, name: NAME }
  const z = fakeZone()
  const ca = fakeCa()
  const r = await issuer.issue(Object.assign({ dns: z.dns, makeClient: ca.makeClient, txtWait: Object.assign({ resolvers: z.resolvers }, quickWait) }, base))
  check('a certificate for exactly the wildcard name, with serial, fingerprint and dates', r.names.join() === NAME && /^[0-9A-F]+$/.test(r.serial) && r.sha256.length === 64 && r.notAfter > r.notBefore && r.accountUrl === 'https://ca.test/acct/1')
  check('renewal is at two thirds of the lifetime, read from the certificate', r.renewAt === r.notBefore + Math.round((r.notAfter - r.notBefore) * 2 / 3))
  check('the TXT record is made at _acme-challenge.<pcid>.<domain> and removed again', z.calls.join() === 'createTxt _acme-challenge.abcdefghij2345672345.example.test,removeTxt _acme-challenge.abcdefghij2345672345.example.test' && !r.cleanupFailed)
  const fail = async (zo, cao, name) => {
    const z2 = fakeZone(zo)
    try { await issuer.issue(Object.assign({ dns: z2.dns, makeClient: fakeCa(cao).makeClient, txtWait: Object.assign({ resolvers: z2.resolvers }, quickWait) }, base, name ? { name } : {})); return { z: z2, err: null } } catch (e) { return { z: z2, err: e } }
  }
  let f = await fail({ hidden: true })
  check('the record never becomes visible: a plain error, and the record is removed', f.err && f.err.code === 'txt-not-visible' && f.z.calls.includes('removeTxt _acme-challenge.abcdefghij2345672345.example.test'))
  f = await fail({}, { fail: 'order' })
  check('the order fails: a plain error naming no request', f.err && f.err.code === 'order' && /did not take the order \(HTTP 403\)/.test(f.err.message) && f.z.calls.length === 0)
  f = await fail({}, { fail: 'challenge' })
  check('the CA refuses the DNS check: error, and the record is removed', f.err && f.err.code === 'challenge' && f.z.calls.some((c) => c.startsWith('removeTxt')))
  f = await fail({ failCreate: true })
  check('the DNS provider fails to make the record: error, nothing to remove', f.err && f.err.code === 'dns-create' && !f.z.calls.some((c) => c.startsWith('removeTxt')))
  const z3 = fakeZone({ failRemove: true })
  const logs = []
  const r3 = await issuer.issue(Object.assign({ dns: z3.dns, makeClient: fakeCa().makeClient, txtWait: Object.assign({ resolvers: z3.resolvers }, quickWait), log: (s) => logs.push(s) }, base))
  check('the clean-up fails: the certificate still comes, marked cleanupFailed, and it is logged', !!r3.cert && r3.cleanupFailed === true && logs.some((l) => /could not remove/.test(l)))
  f = await fail({}, { wrongName: 'other.example.test' })
  check('a certificate for another name is refused', f.err && f.err.code === 'wrong-names')
  const one = { calls: 0 }
  const waits = []
  await issuer.waitForTxt('n', 'v', { resolvers: [async () => (++one.calls > 2 ? ['v'] : [])], everyMs: 5, timeoutMs: 1000, sleep: async (ms) => waits.push(ms) })
  check('the wait asks again until every resolver sees the value', one.calls === 3 && waits.length === 2)
})

section('renewal timing on a fake clock', async () => {
  const T = fakeTimers(1_000_000)
  let info = { renewAt: T.now() + 60 * 1000, notAfter: T.now() + 90 * 1000 }
  const seen = []
  let failNext = 2
  const r = new issuer.Renewal({ timers: T, info: () => info, renew: async () => { seen.push(T.now()); if (failNext-- > 0) throw new Error('dns down'); info = { renewAt: T.now() + 10 * 24 * 60 * 60 * 1000 } }, onResult: (ok) => seen.push(ok) })
  r.start()
  T.advance(59 * 1000)
  check('nothing before the renewal time', seen.length === 0)
  T.advance(1000)
  await sleep(5)
  check('renewal at the time the certificate gives', seen[0] === 1_060_000 && seen[1] === false)
  T.advance(24 * 60 * 60 * 1000 - 1)
  await sleep(5)
  check('after a failure, nothing until a day later', seen.length === 2)
  T.advance(1); await sleep(5)
  T.advance(24 * 60 * 60 * 1000); await sleep(5)
  check('a retry each day until it works', seen.filter((x) => x === true).length === 1 && seen.filter((x) => x === false).length === 2)
  check('then planned for the new certificate’s time', r.nextAt === info.renewAt)
  r.stop()
})

section('a minimum gap between renewals, whatever the CA answers and whatever the clock says', async () => {
  const H = 60 * 60 * 1000
  const D = 24 * H
  const T = fakeTimers(Date.now() + 2 * D)
  const certKey = await issuer.newKey()
  const z = fakeZone()
  let info = { renewAt: T.now(), notAfter: T.now() + H }
  const tries = []
  const logs = []
  const r = new issuer.Renewal({ timers: T, info: () => info, log: (s) => logs.push(s), renew: async () => {
    tries.push(T.now())
    const got = await issuer.issue(Object.assign({ dns: z.dns, makeClient: fakeCa({ days: 1 }).makeClient, txtWait: Object.assign({ resolvers: z.resolvers }, quickWait) }, { directoryUrl: 'https://ca.test/dir', accountKey: certKey, certKey, name: NAME }))
    info = issuer.certInfo(got.cert)
  } })
  const settle = async () => { await sleep(2); while (r.running) await sleep(10) }
  r.start()
  T.advance(0); await settle()
  check('the due certificate is renewed at once', tries.length === 1 && info.renewAt < T.now())
  for (let h = 0; h < 72; h++) { T.advance(H); await settle() }
  check('a CA handing out certificates already due: once a day, not in a loop (4 tries in 3 days)', tries.length === 4 && tries.every((t, i) => i === 0 || t - tries[i - 1] >= D))
  check('and it is logged', logs.some((l) => /already due/.test(l)))
  r.stop()

  const T2 = fakeTimers(1_000_000)
  let skew = 0
  const clock = { setTimeout: T2.setTimeout, clearTimeout: T2.clearTimeout, now: () => T2.now() + skew, mono: T2.now }
  let info2 = { renewAt: clock.now(), notAfter: clock.now() + 90 * D }
  const tries2 = []
  const r2 = new issuer.Renewal({ timers: clock, info: () => info2, renew: async () => { tries2.push(T2.now()); info2 = { renewAt: clock.now() + 60 * D, notAfter: clock.now() + 90 * D } } })
  r2.start()
  T2.advance(0); await sleep(5)
  skew = 61 * D
  r2.plan()
  T2.advance(H - 1000); await sleep(5)
  check('a clock jumping ahead does not bring a renewal sooner than an hour after the last', tries2.length === 1)
  T2.advance(1000); await sleep(5)
  check('an hour after the last try it may run again', tries2.length === 2 && tries2[1] - tries2[0] === H)
  r2.stop()

  const T3 = fakeTimers(1_000_000)
  let info3 = { renewAt: T3.now(), notAfter: T3.now() + D }
  const tries3 = []
  const r3 = new issuer.Renewal({ timers: T3, info: () => info3, renew: async () => { tries3.push(T3.now()); info3 = { renewAt: T3.now() + 5 * 60 * 1000, notAfter: T3.now() + 8 * 60 * 1000 } } })
  r3.start()
  for (let m = 0; m < 180; m++) { T3.advance(60 * 1000); await sleep(1) }
  check('certificates due five minutes after they come: at most one try an hour (4 in 3 hours)', tries3.length === 4 && tries3.every((t, i) => i === 0 || t - tries3[i - 1] >= H))
  r3.stop()

  const z4 = fakeZone()
  const bad = fakeCa()
  const mk = () => Object.assign(bad.makeClient(), { async getAuthorizations() { return [{ status: 'pending', identifier: { value: 'victim.example.test' }, challenges: [{ type: 'dns-01', token: 't' }] }] } })
  let err = null
  try { await issuer.issue(Object.assign({ dns: z4.dns, makeClient: mk, txtWait: Object.assign({ resolvers: z4.resolvers }, quickWait) }, { directoryUrl: 'https://ca.test/dir', accountKey: certKey, certKey, name: NAME })) } catch (e) { err = e }
  check('a check for another name is refused and no DNS record is made', err && err.code === 'wrong-authz' && z4.calls.length === 0)
})

section('the CAA read-back', () => {
  const want = caaWanted('example.test', 'https://ca.test/acct/1')
  check('the zone gets issue and issuewild with dns-01 and the account', want['example.test'].map((r) => r.tag + ' ' + r.value).join('|') === 'issue letsencrypt.org; validationmethods=dns-01; accounturi=https://ca.test/acct/1|issuewild letsencrypt.org; validationmethods=dns-01; accounturi=https://ca.test/acct/1')
  check('the relay gets http-01 only and no wildcards', want['relay.example.test'].map((r) => r.tag + ' ' + r.value).join('|') === 'issue letsencrypt.org; validationmethods=http-01|issuewild ;')
  const z = want['example.test']
  check('exactly ours: accepted, in any order', caaExact([z[1], z[0]], z))
  check('one more record (a partner CA): refused', !caaExact(z.concat([{ flags: 0, tag: 'issue', value: 'pki.goog' }]), z))
  check('one missing: refused', !caaExact([z[0]], z))
  check('another account: refused', !caaExact([z[0], Object.assign({}, z[1], { value: z[1].value.replace('/1', '/2') })], z))
})

section('the certificate watch with canned answers', async () => {
  const known = { serials: ['00ABC1'], sha256s: ['ff00'] }
  check('a known serial (leading zero, other case) is not a warning', compare([{ serial: 'abc1' }], known).unknown.length === 0)
  check('a known fingerprint is not a warning', compare([{ sha256: 'FF00' }], known).unknown.length === 0)
  check('an unknown serial is', compare([{ serial: 'abc1' }, { serial: '0d0e' }], known).unknown.map((u) => u.serial).join() === 'D0E')
  const T = fakeTimers()
  const results = []
  let answer = async () => [{ serial: '0d0e' }]
  const w = new Watch({ name: 'p.example.test', search: (n) => answer(n), known: () => known, timers: T, onResult: (r) => results.push(r) })
  w.start(1000)
  T.advance(1000); await sleep(5)
  check('the watch reports the unknown one', results[0] && results[0].ok && results[0].unknown.length === 1)
  answer = async () => { throw new Error('crt.sh answered 502') }
  T.advance(6 * 60 * 60 * 1000); await sleep(5)
  check('every 6 hours; a failed lookup is noted, not thrown', results.length === 2 && results[1].ok === false && /502/.test(results[1].error))
  w.stop()
})

section('the Cloudflare adapter with a fake fetch', async () => {
  const seen = []
  const records = [{ id: 'r1', type: 'TXT', name: '_acme-challenge.p.example.test', content: '"digest-123"' }, { id: 'r2', type: 'A', name: '*.p.example.test', content: '192.0.2.1', proxied: true }]
  const fakeFetch = async (url, init) => {
    seen.push({ url, method: init.method, auth: init.headers.Authorization, body: init.body })
    const u = new URL(url)
    if (u.pathname === '/client/v4/zones') return { ok: true, status: 200, json: async () => ({ success: true, result: [{ id: 'zone1' }] }) }
    if (init.method === 'GET') return { ok: true, status: 200, json: async () => ({ success: true, result: records.filter((r) => r.name === u.searchParams.get('name') && (!u.searchParams.get('type') || r.type === u.searchParams.get('type'))) }) }
    if (init.method === 'DELETE') { const id = u.pathname.split('/').pop(); const at = records.findIndex((r) => r.id === id); if (at >= 0) records.splice(at, 1) }
    return { ok: true, status: 200, json: async () => ({ success: true, result: {} }) }
  }
  const cf = cloudflare({ domain: 'example.test', readToken: () => TOKEN, fetch: fakeFetch })
  await cf.removeTxt('_acme-challenge.p.example.test', 'digest-123')
  check('the zone is looked up, and a quoted TXT value is matched and removed', seen[0].url.endsWith('/zones?name=example.test') && seen.some((s) => s.method === 'DELETE' && s.url.endsWith('/zones/zone1/dns_records/r1')))
  check('the token goes only in the Authorization header to Cloudflare', seen.every((s) => s.auth === 'Bearer ' + TOKEN && s.url.startsWith('https://api.cloudflare.com/client/v4/') && !s.url.includes(TOKEN)))
  seen.length = 0
  await cf.replace('*.p.example.test', 'A', ['192.0.2.1'])
  check('a proxied A record is replaced by one with the proxy off', seen.some((s) => s.method === 'DELETE') && seen.some((s) => s.method === 'POST' && JSON.parse(s.body).proxied === false))
  await cf.replace('example.test', 'CAA', [{ flags: 0, tag: 'issue', value: 'letsencrypt.org' }])
  check('CAA records go as data with flags, tag and value', seen.some((s) => s.method === 'POST' && JSON.parse(s.body).data && JSON.parse(s.body).data.tag === 'issue'))
  const bad = cloudflare({ zoneId: 'z', readToken: () => TOKEN, fetch: async () => ({ ok: false, status: 403, json: async () => ({ success: false, errors: [{ code: 9109, message: 'Invalid access token ' + TOKEN }] }) }) })
  let err = null
  try { await bad.createTxt('a.example.test', 'v') } catch (e) { err = e }
  check('a refusal is a plain sentence without the token (even when the answer repeats it)', err && /403 \(error 9109\)/.test(err.message) && !err.message.includes(TOKEN) && !String(err.stack).includes(TOKEN))
  const down = cloudflare({ zoneId: 'z', readToken: () => TOKEN, fetch: async () => { throw new Error('connect failed for Bearer ' + TOKEN) } })
  err = null
  try { await down.createTxt('a.example.test', 'v') } catch (e) { err = e }
  check('a network failure is a plain sentence without the token', err && /Could not reach Cloudflare/.test(err.message) && !err.message.includes(TOKEN))
})

section('the inner TLS refuses hellos with no name or a wrong name', async () => {
  const certs = makeCerts([{ name: 'pc', sans: ['DNS:*.p.example.test'] }])
  const ctx = tls.createSecureContext({ key: certs.leaves.pc.key, cert: certs.leaves.pc.cert })
  const accepted = []
  const handOff = innerTls({ context: () => ctx, hostname: () => 'lbl.p.example.test', accept: (t) => { accepted.push(t.servername); t.end() } })
  const srv = net.createServer((s) => handOff(s, Buffer.alloc(0), { address: '203.0.113.7', port: 1, family: 'IPv4' }))
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const hello = (servername) => new Promise((resolve) => {
    const c = tls.connect({ host: '127.0.0.1', port: srv.address().port, servername, ca: certs.ca, ALPNProtocols: ['http/1.1'] }, () => { resolve('ok'); setTimeout(() => c.destroy(), 300) })
    c.on('error', (e) => resolve('refused ' + (e.code || '')))
  })
  const good = await hello('lbl.p.example.test')
  for (let i = 0; i < 100 && !accepted.length; i++) await sleep(20)
  check('the right name is served', good === 'ok' && accepted[0] === 'lbl.p.example.test', good + ' ' + accepted.join())
  check('another name under the wildcard is refused', (await hello('evil.p.example.test')).startsWith('refused'))
  check('a hello with no server name is refused', (await hello('')).startsWith('refused'))
  await sleep(200)
  check('only the right one reached the Hub', accepted.length === 1)
  srv.close()
  certs.cleanup()
})

function fakeRelayWs(sentLog, deny) {
  return class extends EventEmitter {
    constructor() { super(); this.readyState = 0; setImmediate(() => { this.readyState = 1; this.emit('open') }) }
    send(s) {
      const m = JSON.parse(s)
      sentLog.push(m)
      const reply = (o) => setImmediate(() => this.emit('message', Buffer.from(JSON.stringify(o)), false))
      if (m.t === 'hello') reply(deny ? { t: 'denied', code: deny } : { t: 'challenge', nonce: 'n' })
      if (m.t === 'hello' && deny) setImmediate(() => this.close(4003))
      if (m.t === 'prove') reply({ t: 'ready', session: '0123456789abcdef', dataToken: 'a'.repeat(64), host: 'x', pool: 4 })
      if (m.t === 'forget') setImmediate(() => this.close(1000))
    }
    ping() {}
    close(code) { if (this.readyState === 3) return; this.readyState = 3; setImmediate(() => this.emit('close', code || 1000)) }
    terminate() { this.close(1006) }
  }
}

section('every command with fakes (and the token never shows)', async () => {
  const dir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe-cmd')
  const out = []
  const answers = []
  const io = { out: (s) => out.push(s), ask: async (q) => { out.push(q); return answers.shift() }, askHidden: async (q) => { out.push(q); return answers.shift() } }
  const z = fakeZone()
  const ca = fakeCa()
  const relaySent = []
  const hubCalls = []
  const services = { makeClient: ca.makeClient, dns: () => z.dns, publicDns: z.publicDns, txtWait: Object.assign({ resolvers: z.resolvers }, quickWait), caaWait: { everyMs: 1, timeoutMs: 20 }, directoryUrl: 'https://ca.test/dir', WebSocket: fakeRelayWs(relaySent), signInWaitMs: 3000 }
  const hub = async (action) => { hubCalls.push(action); return action === 'ticket' ? { ok: true, url: 'https://lbl.p.example.test:8443/#p=TICKET', expiresAt: 1 } : { ok: true, state: 'on' } }
  const ctx = { dir, io, services, hub, open: async () => { hubCalls.push('open') } }
  answers.push('example.test', 'wss://relay.example.test:8443', 'ENROLCODE', TOKEN, '192.0.2.10, 2001:db8::10')
  const code = await runCommand('setup', [], ctx)
  check('pipe:setup runs to the end', code === 0, out.slice(-3).join(' | '))
  const config = S.readConfig(dir)
  const pcid = JSON.parse(fs.readFileSync(path.join(dir, 'identity.json'), 'utf8')).pcid
  check('config: on, domain, the full relay address with its port, label, host with the port, account, zone', config.enabled === true && config.domain === 'example.test' && config.relay === 'wss://relay.example.test:8443' && /^[a-z2-7]{26}$/.test(config.label) && config.host === config.label + '.' + pcid + '.example.test:8443' && config.acme.accountUrl === 'https://ca.test/acct/1' && config.relayAddresses.join() === '192.0.2.10,2001:db8::10')
  check('the relay records, *.<pcid> A and AAAA, and both CAA sets were written', ['replace A relay.example.test', 'replace A *.' + pcid + '.example.test', 'replace AAAA *.' + pcid + '.example.test', 'replace CAA example.test', 'replace CAA relay.example.test'].every((c) => z.calls.includes(c)))
  check('the relay got the enrolment code once and a signature', relaySent[0].t === 'hello' && relaySent[0].enrol === 'ENROLCODE' && relaySent[1].t === 'prove' && relaySent.some((m) => m.t === 'bye'))
  check('the certificate, its key, the account key and the token are in their files', /BEGIN CERTIFICATE/.test(fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8')) && fs.readFileSync(path.join(dir, 'dns-token'), 'utf8') === TOKEN && fs.existsSync(path.join(dir, 'acme-account.pem')) && fs.existsSync(path.join(dir, 'tls-key.pem')))
  check('state.json has the serial', S.readState(dir).certs.length === 1)
  check('the running Hub was told', hubCalls.includes('reload'))
  answers.push('', '', '', '')
  const before = { label: config.label, cert: fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8') }
  check('pipe:setup again keeps the label, the token and the certificate', (await runCommand('setup', [], ctx)) === 0 && S.readConfig(dir).label === before.label && fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8') === before.cert && fs.readFileSync(path.join(dir, 'dns-token'), 'utf8') === TOKEN, out.slice(-2).join(' | '))
  const z2 = fakeZone({ extraCaa: [{ flags: 0, tag: 'issue', value: 'pki.goog' }] })
  answers.push('', '', '', '', '192.0.2.10')
  out.length = 0
  const c2 = await runCommand('setup', [], Object.assign({}, ctx, { services: Object.assign({}, services, { dns: () => z2.dns, publicDns: z2.publicDns }) }))
  check('a CAA set that is not exactly ours stops setup with a sentence', c2 === 1 && out.some((l) => /not exactly the ones/.test(l) && /pki\.goog/.test(l)))
  check('stopping there turns Remote access off, and tells the running Hub', S.readConfig(dir).enabled === false && hubCalls[hubCalls.length - 1] === 'reload' && out.some((l) => /Remote access is off/.test(l)))
  await runCommand('on', [], ctx)
  answers.push('', '', '', '')
  out.length = 0
  const c3 = await runCommand('setup', [], Object.assign({}, ctx, { services: Object.assign({}, services, { WebSocket: fakeRelayWs([], 'unknown-pc') }) }))
  check('an unknown PC at the relay says a fresh enrolment code is needed', c3 === 1 && out.some((l) => /fresh enrolment code/.test(l)))
  out.length = 0
  await runCommand('status', [], ctx)
  check('pipe:status shows on, connected, the address with the label masked, the certificate and the watch', out[0] === 'Remote access: on' && /Connected to the relay: yes/.test(out[1]) && out[2] === 'Address: ••••••.' + pcid + '.example.test:8443' && /Certificate: valid until/.test(out[3]) && /Certificate watch: not run yet/.test(out[4]) && !out.join('\n').includes(config.label), out.join(' | '))
  await runCommand('off', [], ctx)
  check('pipe:off', S.readConfig(dir).enabled === false && out[out.length - 1] === 'Remote access is off.')
  await runCommand('on', [], ctx)
  check('pipe:on', S.readConfig(dir).enabled === true && out[out.length - 1] === 'Remote access is on.')
  await runCommand('link', [], ctx)
  check('pipe:link prints the running Hub’s pairing link and opens the Hub', out.some((l) => l.includes('https://lbl.p.example.test:8443/#p=TICKET')) && hubCalls.includes('open'))
  const c4 = await runCommand('link', [], Object.assign({}, ctx, { hub: async () => null }))
  check('pipe:link without a running Hub says to start it', c4 === 1 && /isn’t running/.test(out[out.length - 1]))
  const oldLabel = S.readConfig(dir).label
  const { Devices } = require('../src/devices')
  const dataDir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe-cmd-data')
  const dvs = new Devices(path.join(dataDir, 'devices.json'))
  dvs.add('iPhone · Safari'); dvs.newCode(); dvs.newTicket()
  const callsBefore = hubCalls.length
  await runCommand('reset', [], Object.assign({}, ctx, { dataDir }))
  check('pipe:reset makes a new label and tells the Hub', S.readConfig(dir).label !== oldLabel && S.readConfig(dir).host.startsWith(S.readConfig(dir).label + '.') && hubCalls.filter((x) => x === 'reload').length >= 4)
  const after = dvs.read(true)
  check('pipe:reset with the Hub running removes every device through the Hub, and the code and links still waiting end', hubCalls.slice(callsBefore).join() === 'reload,removeAllDevices' && after.devices.length === 0 && after.code === null && after.tickets.length === 0, hubCalls.slice(callsBefore).join() + JSON.stringify(after))
  dvs.add('Android · Chrome'); dvs.newTicket()
  const callsStopped = []
  await runCommand('reset', [], Object.assign({}, ctx, { dataDir, hub: async (a) => { callsStopped.push(a); return null } }))
  const after2 = dvs.read(true)
  check('pipe:reset with the Hub stopped removes every device on disk and ends the links', callsStopped.join() === 'reload' && after2.devices.length === 0 && after2.tickets.length === 0 && /Every device was removed/.test(out[out.length - 1]), JSON.stringify(after2) + out[out.length - 1])
  relaySent.length = 0
  await runCommand('forget', [], ctx)
  check('pipe:forget turns off, asks the relay to forget, removes the DNS records, keeps the keys', S.readConfig(dir).enabled === false && relaySent.some((m) => m.t === 'forget') && z.calls.includes('remove A *.' + pcid + '.example.test') && z.calls.includes('removeValues CAA example.test') && fs.existsSync(path.join(dir, 'identity.json')))
  await runCommand('forget', ['--all'], ctx)
  check('pipe:forget --all deletes the folder', !fs.existsSync(dir))
  check('the DNS token appears in no output', !out.concat(answers).join('\n').includes(TOKEN) && !hubCalls.join().includes(TOKEN))
})

function fakeConsole(replies) {
  const { PassThrough, Writable } = require('stream')
  const input = new PassThrough()
  input.isTTY = true
  const raw = []
  input.setRawMode = (on) => { raw.push(on); return input }
  let screen = ''
  const output = new Writable({ write(chunk, enc, cb) {
    const s = String(chunk)
    screen += s
    const r = replies.find((x) => !x.done && s.includes(x.prompt))
    if (r) { r.done = true; setImmediate(() => input.write(r.keys)) }
    cb()
  } })
  return { std: { input, output, exit: (c) => { throw new Error('exit ' + c) } }, raw, screen: () => screen }
}

section('the hidden DNS-token prompt, typed on a fake console', async () => {
  const c = fakeConsole([{ prompt: 'Token: ', keys: 'xy\u0008\u007f' + TOKEN + '\r' }])
  const got = await askHiddenTty('Token: ', c.std)
  check('the prompt returns what was typed, with backspaces applied', got === TOKEN)
  check('the keyboard is in raw mode while typing (no echo by the terminal), and back after', c.raw.join() === 'true,false')
  check('the screen shows the question and a new line only, no character of the token', c.screen() === 'Token: \n')
  const dir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe-tty')
  const z = fakeZone()
  const services = { makeClient: fakeCa().makeClient, dns: () => z.dns, publicDns: z.publicDns, txtWait: Object.assign({ resolvers: z.resolvers }, quickWait), caaWait: { everyMs: 1, timeoutMs: 20 }, directoryUrl: 'https://ca.test/dir', WebSocket: fakeRelayWs([]), signInWaitMs: 3000 }
  const k = fakeConsole([
    { prompt: 'Your tunnel domain', keys: 'example.test\n' },
    { prompt: 'The relay’s address', keys: '\n' },
    { prompt: 'enrolment code', keys: 'CODE\n' },
    { prompt: 'The DNS token (typed hidden', keys: TOKEN + '\r' },
    { prompt: 'The server’s IP address(es)', keys: '192.0.2.10\n' },
  ])
  const io = consoleIo(k.std)
  const hidden = []
  const askHidden = io.askHidden
  io.askHidden = (q) => { hidden.push(q); return askHidden(q) }
  const code = await runCommand('setup', [], { dir, io, services, hub: async () => null })
  check('pipe:setup on the fake console runs to the end', code === 0, k.screen().slice(-200))
  check('only the DNS token is asked for hidden', hidden.length === 1 && /^The DNS token \(typed hidden/.test(hidden[0]))
  check('the keyboard went to raw mode once, for the token, and back', k.raw.join() === 'true,false')
  check('the token is stored alone in its own file', fs.readFileSync(path.join(dir, 'dns-token'), 'utf8') === TOKEN)
  check('no other file in the folder holds it', fs.readdirSync(dir).filter((f) => f !== 'dns-token').every((f) => !fs.readFileSync(path.join(dir, f), 'utf8').includes(TOKEN)))
  check('the token appears nowhere on the screen', !k.screen().includes(TOKEN) && !k.screen().includes(TOKEN.slice(0, 8)) && /The DNS token \(typed hidden\): \nSaved the DNS token/.test(k.screen()))
})

section('the token is never in a file but its own, nor in the Hub’s log', async () => {
  const dir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe-tok')
  const out = []
  const answers = ['example.test', '', 'CODE', TOKEN, '192.0.2.10']
  const z = fakeZone()
  const services = { makeClient: fakeCa().makeClient, dns: () => z.dns, publicDns: z.publicDns, txtWait: Object.assign({ resolvers: z.resolvers }, quickWait), caaWait: { everyMs: 1, timeoutMs: 20 }, directoryUrl: 'https://ca.test/dir', WebSocket: fakeRelayWs([]) }
  const io = { out: (s) => out.push(s), ask: async () => answers.shift(), askHidden: async () => answers.shift() }
  await runCommand('setup', [], { dir, io, services, hub: async () => null })
  const files = fs.readdirSync(dir).filter((f) => f !== 'dns-token')
  check('no other file in the pipe folder holds the token', files.length > 4 && files.every((f) => !fs.readFileSync(path.join(dir, f), 'utf8').includes(TOKEN)))
  const logs = []
  const pushes = []
  const svc = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, log: (s) => logs.push(s), notify: (p) => pushes.push(p),
    services: { makeClient: fakeCa().makeClient, txtWait: quickWait, search: async () => [], watchFirstMs: 3600000,
      dns: (config) => cloudflare({ zoneId: 'z', readToken: () => fs.readFileSync(path.join(dir, 'dns-token'), 'utf8'), fetch: async () => ({ ok: false, status: 403, json: async () => ({ success: false, errors: [{ code: 10000, message: 'bad token ' + TOKEN }] }) }) }),
      WebSocket: fakeRelayWs([]) } })
  svc.reload()
  svc.certInfo = Object.assign({}, svc.certInfo, { notAfter: Date.now() + 5 * 24 * 60 * 60 * 1000 })
  await svc.renewal.run()
  check('a failed renewal is logged in plain words', logs.some((l) => /renewal failed: The DNS provider did not take the record/.test(l)))
  check('with under 10 days left it notifies', pushes.some((p) => /could not be renewed and ends in 4 days|ends in 5 days/.test(p.body)))
  check('the token is in no log line, notification or state', !logs.concat(pushes.map((p) => p.body)).join('\n').includes(TOKEN) && !fs.readFileSync(path.join(dir, 'state.json'), 'utf8').includes(TOKEN))
  svc.close()
})

function flakyRelayWs(ctl) {
  return class extends EventEmitter {
    constructor() {
      super()
      this.readyState = 0
      ctl.all.push(this)
      setImmediate(() => {
        if (!ctl.up) { this.readyState = 3; this.emit('error', new Error('connect ECONNREFUSED')); this.emit('close', 1006); return }
        this.readyState = 1
        this.emit('open')
      })
    }
    send(s) {
      const m = JSON.parse(s)
      const reply = (o) => setImmediate(() => this.emit('message', Buffer.from(JSON.stringify(o)), false))
      if (m.t === 'hello') reply({ t: 'challenge', nonce: 'n' })
      if (m.t === 'prove') reply({ t: 'ready', session: '0123456789abcdef', dataToken: 'a'.repeat(64), host: 'x', pool: 1 })
    }
    ping() {}
    close(code) { if (this.readyState === 3) return; this.readyState = 3; setImmediate(() => this.emit('close', code || 1000)) }
    terminate() { this.close(1006) }
  }
}

section('the "down for 5 minutes" and "back" notifications, on a fake clock', async () => {
  const dir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe-down')
  const answers = ['example.test', '', 'CODE', TOKEN, '192.0.2.10']
  const z = fakeZone()
  const services = { makeClient: fakeCa().makeClient, dns: () => z.dns, publicDns: z.publicDns, txtWait: Object.assign({ resolvers: z.resolvers }, quickWait), caaWait: { everyMs: 1, timeoutMs: 20 }, directoryUrl: 'https://ca.test/dir', WebSocket: fakeRelayWs([]) }
  const io = { out: () => {}, ask: async () => answers.shift(), askHidden: async () => answers.shift() }
  await runCommand('setup', [], { dir, io, services, hub: async () => null })
  const T = fakeTimers(Date.now())
  const ctl = { up: true, all: [] }
  const pushes = []
  const svc = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (p) => pushes.push(p),
    services: { timers: T, makeClient: fakeCa().makeClient, search: async () => [], watchFirstMs: 24 * 3600000, WebSocket: flakyRelayWs(ctl),
      lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) } })
  const turn = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)) }
  const pass = async (ms) => { for (let t = 0; t < ms; t += 1000) { T.advance(Math.min(1000, ms - t)); await turn() } }
  const down = () => pushes.filter((p) => p.tag === 'pipe-down' && /down/.test(p.body))
  const back = () => pushes.filter((p) => p.tag === 'pipe-down' && /back/.test(p.body))
  svc.reload()
  await turn()
  check('on at first', svc.status().state === 'on', svc.status().state)
  const statusFor = (relay) => {
    const d = dir + '-' + (relay.split(':')[2] || '443')
    fs.cpSync(dir, d, { recursive: true })
    S.writeConfig(d, Object.assign({}, S.readConfig(d), { relay }))
    const x = new S.PipeService({ dir: d, app: { acceptPipe: () => false, setPipeHost: () => {} }, services: { timers: fakeTimers(Date.now()), makeClient: fakeCa().makeClient, search: async () => [], WebSocket: flakyRelayWs({ up: false, all: [] }) } })
    x.reload()
    const st = x.status()
    x.close()
    return st
  }
  const withPort = statusFor('wss://relay.example.test:8443')
  check('status: phoneAddress carries the relay port, the label dotted out', withPort.setUp === true && /^••••••.[a-z0-9]+.example.test:8443$/.test(withPort.phoneAddress) && withPort.phoneAddress === withPort.host, withPort.phoneAddress)
  const noPort = statusFor('wss://relay.example.test')
  check('status: with the relay on port 443 the phoneAddress has no port', noPort.setUp === true && /^••••••.[a-z0-9]+.example.test$/.test(noPort.phoneAddress) && noPort.phoneAddress === noPort.host, noPort.phoneAddress)
  check('status: the other fields are all still there', ['setUp', 'on', 'state', 'problem', 'host', 'cert', 'watch', 'warning'].every((k) => k in withPort && k in noPort) && !!withPort.cert)
  const none = new S.PipeService({ dir: path.join(process.env.CLAUDE_HUB_HOME, 'pipe-none'), app: { acceptPipe: () => false, setPipeHost: () => {} }, services: {} }).status()
  check('status: not set up, phoneAddress is null', none.setUp === false && none.phoneAddress === null && none.host === null)
  ctl.up = false
  ctl.all[ctl.all.length - 1].close(1006)
  await turn()
  check('the relay gone: connecting, no notification yet', svc.status().state === 'connecting' && pushes.length === 0, svc.status().state)
  await pass(4 * 60000 + 50000)
  check('after 4 minutes 50 seconds still nothing', down().length === 0 && svc.status().state === 'connecting')
  await pass(15000)
  check('after 5 minutes: one notification "Remote access is down..."', down().length === 1 && /hasn’t reached the relay for 5 minutes/.test(down()[0].body) && down()[0].url === '/')
  check('... and the state says it in words', svc.status().state === 'problem' && /can’t reach the relay/.test(svc.status().problem))
  await pass(20 * 60000)
  check('20 minutes more: no second notification', down().length === 1 && back().length === 0)
  ctl.up = true
  await pass(75000)
  check('the relay back: on again, and one notification "Remote access is back."', svc.status().state === 'on' && back().length === 1 && back()[0].body === 'Remote access is back.')
  ctl.up = false
  ctl.all[ctl.all.length - 1].close(1006)
  await pass(2 * 60000)
  ctl.up = true
  await pass(75000)
  check('down for 2 minutes and back: no notification either way', svc.status().state === 'on' && down().length === 1 && back().length === 1)
  ctl.up = false
  ctl.all[ctl.all.length - 1].close(1006)
  await pass(5 * 60000 + 5000)
  ctl.up = true
  await pass(75000)
  check('a second long outage: told down and back once more', down().length === 2 && back().length === 2)
  ctl.up = false
  ctl.all[ctl.all.length - 1].close(1006)
  await pass(60000)
  svc.off()
  await pass(10 * 60000)
  check('turned off while down: nothing more', down().length === 2 && back().length === 2)
  svc.close()
})

module.exports = { sections, fakeZone, fakeCa, fakeRelayWs, quickWait, TOKEN }
