const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { execFileSync } = require('child_process')
const { check, finish, fakeTimers, sleep } = require('./pipe-helpers')
const { fakeIssuer, testCa, fakeRelay, fakePublicDns } = require('./pipe-svc-helpers')
const { runCommand } = require('../src/pipe/setup')
const S = require('../src/pipe/service')
const svc = require('../src/pipe/svc')
const { compare, publicSearch } = require('../src/pipe/watch')
const { newIdentity } = require('../src/pipe/identity')

const HOME = process.env.CLAUDE_HUB_HOME
const CA = testCa()
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-svc-fix2-'))
process.on('exit', () => { CA.cleanup(); fs.rmSync(WORK, { recursive: true, force: true }) })
const OPENSSL = ['C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe'].find((p) => fs.existsSync(p)) || 'openssl'
const sections = []
const section = (name, fn) => sections.push([name, fn])
let n = 0
const freshDir = (name) => path.join(HOME, 'fix2-' + name + '-' + (++n))
const DAY = 86400000

let k = 0
const ossl = (args) => execFileSync(OPENSSL, args, { cwd: WORK, stdio: ['ignore', 'ignore', 'pipe'] })
const file = (f) => fs.readFileSync(path.join(WORK, f), 'utf8')
function makeCa(subj, o) {
  const x = o || {}
  const id = 'c' + (++k)
  ossl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', id + '.key'])
  const ext = x.ca === false ? 'basicConstraints=critical,CA:FALSE\n' + (x.noKeyUsage ? '' : 'keyUsage=critical,digitalSignature\n') :'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n'
  fs.writeFileSync(path.join(WORK, id + '.ext'), ext + (x.san ? 'subjectAltName=DNS:' + x.san + '\n' : ''))
  if (!x.by) ossl(['req', '-x509', '-new', '-key', id + '.key', '-sha256', '-days', String(x.days || 30), '-subj', subj, '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-out', id + '.pem'])
  else {
    ossl(['req', '-new', '-key', id + '.key', '-subj', subj, '-out', id + '.csr'])
    ossl(['x509', '-req', '-in', id + '.csr', '-CA', x.by.certFile, '-CAkey', x.by.keyFile, '-set_serial', '0x' + crypto.randomBytes(8).toString('hex'), '-days', String(x.days || 30), '-sha256', '-extfile', id + '.ext', '-out', id + '.pem'])
  }
  return { cert: file(id + '.pem'), certFile: path.join(WORK, id + '.pem'), keyFile: path.join(WORK, id + '.key') }
}
function leaf(csrPem, name, by, o) {
  const x = o || {}
  const id = 'l' + (++k)
  fs.writeFileSync(path.join(WORK, id + '.csr'), csrPem)
  fs.writeFileSync(path.join(WORK, id + '.ext'), 'subjectAltName=DNS:' + name + '\nbasicConstraints=CA:FALSE\n')
  ossl(['x509', '-req', '-in', id + '.csr', '-CA', by.certFile, '-CAkey', by.keyFile, '-set_serial', '0x' + (x.serial || crypto.randomBytes(16).toString('hex')), '-days', String(x.days || 90), '-sha256', '-extfile', id + '.ext', '-out', id + '.pem'])
  return file(id + '.pem')
}

const MITM_SERIAL = '04A1B2C3D4E5F60718293A4B5C6D7E8F9A0B'
const LE_R11 = 'C=US, O=Let\'s Encrypt, CN=R11'
function forge(csrPem, name) {
  const fakeR11 = makeCa('/C=US/O=Let\'s Encrypt/CN=R11', { days: 2 })
  return leaf(csrPem, name, fakeR11, { serial: MITM_SERIAL })
}

function world() {
  const fake = fakeIssuer({ CA })
  const relay = { deny: [] }
  const base = { issuerFetch: fake.fetch, WebSocket: fakeRelay(relay), publicDns: fakePublicDns(() => fake.infoBody()), caaWait: { everyMs: 1, timeoutMs: 20 }, sleep: async () => {}, signInWaitMs: 3000, random: () => 0 }
  return { fake, relay, base }
}
const setup = (dir, base, out) => runCommand('setup', ['--invite', 'abcdefghijklmnopqrst'], { dir, fresh: 'service', io: { out: (s) => out.push(s), ask: async () => 'n' }, services: base, hub: async () => null })
async function watchOnce(dir, base, found) {
  const T = fakeTimers(Date.now())
  const p = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: () => {}, log: () => {},
    services: Object.assign({}, base, { timers: T, search: async () => found, watchFirstMs: 1000, lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('x'), { code: 'ENOTFOUND' })) }) })
  p.reload()
  for (let i = 0; i < 10; i++) { await sleep(5); T.advance(500) }
  const s = p.status()
  p.close()
  return s
}
const forgedAnswer = (fake) => async (req) => [200, Object.assign({ state: 'ready', cert: forge(req.payload.csr, '*.' + req.payload.pcid + '.pipe.test'), notAfter: Date.now() + 90 * DAY }, fake.pass(req.payload.pcid, req.payload.pub, Date.now() + 7 * DAY))]

section('M1: the reviewer’s attack as it ran: a home-made certificate with a real serial is refused', async () => {
  const w = world()
  w.fake.answers.push(forgedAnswer(w.fake))
  const dir = freshDir('d1')
  const out = []
  const code = await setup(dir, w.base, out)
  const st = S.readState(dir)
  check('pipe:setup is refused (not exit 0), with code cert-bad', code !== 0 && (st.service || {}).lastError && st.service.lastError.code === 'cert-bad', 'exit ' + code + ': ' + out.slice(-2).join(' / '))
  check('no serial is recorded as known', (st.certs || []).length === 0, JSON.stringify(st.certs))
  check('no certificate is installed and Remote access is not on', !fs.existsSync(path.join(dir, 'tls-cert.pem')) && !(S.readConfig(dir) || {}).enabled)
  check('what it said names the refusal', out.some((l) => /certificate from the issuer/.test(l)), out.slice(-2).join(' / '))
})

section('M1: a PC set up honestly keeps its certificate and its serials when the issuer later hands it the forgery, and the watch reports the attacker’s certificate', async () => {
  const w = world()
  const dir = freshDir('d1b')
  const out = []
  check('set up with a real certificate', (await setup(dir, w.base, out)) === 0, out.slice(-2).join(' / '))
  const before = fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8')
  const certsBefore = JSON.stringify(S.readState(dir).certs)
  w.fake.stored = {}
  w.fake.answers.push(forgedAnswer(w.fake))
  const code = await setup(dir, w.base, out)
  check('pipe:setup again is refused', code !== 0)
  check('the certificate held stays as it was', fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8') === before)
  check('the serials known stay as they were', JSON.stringify(S.readState(dir).certs) === certsBefore)
  const T = fakeTimers(Date.now())
  const p = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: () => {}, log: () => {},
    services: Object.assign({}, w.base, { timers: T, search: async () => [], watchFirstMs: 365 * DAY, lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('x'), { code: 'ENOTFOUND' })) }) })
  p.reload()
  w.fake.stored = {}
  w.fake.answers.push(forgedAnswer(w.fake))
  let e = null
  try { await p.renewService() } catch (x) { e = x }
  p.close()
  check('the running Hub’s renewal refuses it (cert-bad)', e && e.code === 'cert-bad', e && e.message)
  check('and keeps the certificate and serials', fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8') === before && JSON.stringify(S.readState(dir).certs) === certsBefore)
  for (const [label, found] of [['the attacker’s certificate as crt.sh shows it (serial and issuer)', [{ serial: MITM_SERIAL.toLowerCase(), issuer: LE_R11, notBefore: '2026-11-26' }]],
    ['the attacker’s certificate, serial only (as the reviewer’s run had it)', [{ serial: MITM_SERIAL.toLowerCase(), notBefore: '2026-11-26' }]]]) {
    const s = await watchOnce(dir, w.base, found)
    check('the watch reports ' + label, s.watch && s.watch.unknown === 1 && /did not ask for/.test(s.warning || ''), JSON.stringify(s.watch))
  }
  const own = S.readState(dir).certs[0]
  const s = await watchOnce(dir, w.base, [{ serial: own.serial, issuer: 'CN=hub pipe test CA' }])
  check('control: the PC’s own certificate (serial and issuer) is not reported as one it did not ask for (the refused renewal above is its own, separate warning)', s.watch && s.watch.unknown === 0 && !/did not ask for/.test(s.warning || ''), JSON.stringify(s.watch))
})

section('M1: what proves a chain, and what does not', async () => {
  const dir = freshDir('chain')
  const id = newIdentity()
  const key = await require('../src/pipe/issuer').newKey()
  const name = '*.' + id.pcid + '.pipe.test'
  const csr = await svc.makeCsr(key, name)
  const fake = fakeIssuer({ CA })
  const body = (cert) => Object.assign({ state: 'ready', cert, notAfter: Date.now() + 90 * DAY }, fake.pass(id.pcid, id.pub, Date.now() + 7 * DAY))
  const tryIt = (cert, now) => { try { svc.saveReady(dir, body(cert), key, name, now || Date.now()); return 'ok' } catch (e) { return e.code } }
  const root = makeCa('/C=US/O=Test Roots/CN=Test Root X1')
  svc.TEST_ROOTS.push(root.cert)
  const inter = makeCa('/C=US/O=Test CA/CN=T11', { by: root })
  const other = makeCa('/C=US/O=Elsewhere/CN=Untrusted Root')
  const cross = makeCa('/C=US/O=Test Roots/CN=Test Root X1', { by: other })
  const l = leaf(csr, name, inter)
  check('leaf + intermediate (root trusted): proven', tryIt(l + inter.cert) === 'ok')
  check('the issuer name recorded is the intermediate’s', S.readState(dir).certs.slice(-1)[0].issuer === new crypto.X509Certificate(inter.cert).subject)
  check('leaf + intermediate + a cross-signed certificate after the root is reached: proven (the extra one is ignored)', tryIt(l + inter.cert + cross.cert) === 'ok')
  check('leaf + intermediate + the root itself: proven', tryIt(l + inter.cert + root.cert) === 'ok')
  check('the leaf alone, its intermediate missing: refused', tryIt(l) === 'cert-bad')
  check('a self-signed leaf with the PC’s key and name: refused', tryIt(selfSigned(key, name)) === 'cert-bad')
  const theirs = makeCa('/CN=attacker.test', { by: inter, ca: false, san: 'attacker.test' })
  const byTheirs = leaf(csr, name, theirs, { serial: MITM_SERIAL })
  check('a leaf signed by an end-entity certificate that does chain to a trusted root: refused', tryIt(byTheirs + theirs.cert + inter.cert) === 'cert-bad')
  const bare = makeCa('/CN=attacker2.test', { by: inter, ca: false, noKeyUsage: true, san: 'attacker2.test' })
  check('the same with an end-entity certificate that has no key usage at all: refused (only a CA certificate signs)', tryIt(leaf(csr, name, bare) + bare.cert + inter.cert) === 'cert-bad')
  const before = JSON.stringify(S.readState(dir).certs)
  check('a leaf past its end by the PC’s clock: refused', tryIt(l + inter.cert, Date.now() + 91 * DAY) === 'cert-bad')
  check('a leaf not yet valid by the PC’s clock: refused', tryIt(l + inter.cert, Date.now() - DAY) === 'cert-bad')
  check('a leaf made a moment ago, the PC’s clock 5 minutes behind: proven (15 minutes allowed at the start)', tryIt(l + inter.cert, Date.now() - 5 * 60000) === 'ok')
  const shortInter = makeCa('/C=US/O=Test CA/CN=T12', { by: root, days: 1 })
  const l2 = leaf(csr, name, shortInter)
  check('an intermediate past its end (the leaf still within its dates): refused', tryIt(l2 + shortInter.cert, Date.now() + 2 * DAY) === 'cert-bad')
  check('a refused certificate changes no serial', JSON.stringify(S.readState(dir).certs) === before)
  const st = S.readState(dir)
  st.service = Object.assign({}, st.service, { clockOffset: -100 * DAY })
  S.writeState(dir, st)
  check('the PC’s clock 100 days ahead, corrected by the clock offset: proven', tryIt(l + inter.cert, Date.now() + 100 * DAY) === 'ok')
  check('the same clock without the offset would be refused', (() => { const s2 = S.readState(dir); s2.service.clockOffset = 0; S.writeState(dir, s2); return tryIt(l + inter.cert, Date.now() + 100 * DAY) })() === 'cert-bad')
  svc.TEST_ROOTS.splice(svc.TEST_ROOTS.indexOf(root.cert), 1)
  check('with that test root gone (Node’s own list only), the same chain is refused', tryIt(l + inter.cert) === 'cert-bad')
})

function selfSigned(keyPem, name) {
  const id = 's' + (++k)
  fs.writeFileSync(path.join(WORK, id + '.key'), keyPem)
  ossl(['req', '-x509', '-new', '-key', id + '.key', '-sha256', '-days', '30', '-subj', '/CN=' + name, '-addext', 'subjectAltName=DNS:' + name, '-out', id + '.pem'])
  fs.rmSync(path.join(WORK, id + '.key'))
  return file(id + '.pem')
}

section('M1: the watch matches on serial and issuer name; records kept before this change', async () => {
  const known = { pairs: [{ serial: '00ABC1', issuer: 'C=US\nO=Let\'s Encrypt\nCN=R11' }], sha256s: ['ff00'] }
  check('serial and issuer as crt.sh writes them: known', compare([{ serial: 'abc1', issuer: LE_R11 }], known).unknown.length === 0)
  check('the same serial from another issuer: unknown', compare([{ serial: 'abc1', issuer: 'C=US, O=Let\'s Encrypt, CN=R10' }], known).unknown.length === 1)
  check('the serial with no issuer name: unknown', compare([{ serial: 'abc1' }], known).unknown.length === 1)
  check('a known SHA-256: known', compare([{ sha256: 'FF00' }], known).unknown.length === 0)
  const st = { certs: [{ serial: 'AA01', sha256: 'aa', issuer: 'CN=x' }, { serial: 'BB02', sha256: 'bb' }] }
  const svcKnown = S.knownOf(st, true)
  check('service mode: a record from before the proof (no issuer name) is not known by its serial', compare([{ serial: 'bb02' }], svcKnown).unknown.length === 1 && compare([{ serial: 'bb02', issuer: 'CN=x' }], svcKnown).unknown.length === 1)
  check('service mode: such a record is still known by its SHA-256', compare([{ sha256: 'BB' }], svcKnown).unknown.length === 0)
  const ownKnown = S.knownOf(st, false)
  check('own mode: a record from before this change is known by its serial (the PC ordered it itself)', compare([{ serial: 'bb02', issuer: LE_R11 }], ownKnown).unknown.length === 0)
  check('own mode: a record with an issuer name needs it to match', compare([{ serial: 'aa01', issuer: LE_R11 }], ownKnown).unknown.length === 1 && compare([{ serial: 'aa01', issuer: 'CN=x' }], ownKnown).unknown.length === 0)
  const search = publicSearch({ fetch: async () => ({ ok: true, json: async () => [{ serial_number: 'abc1', issuer_name: LE_R11, not_before: '2026-11-26', name_value: 'x' }] }) })
  const got = await search('p.pipe.test')
  check('the crt.sh search passes on the issuer name', got.length === 1 && got[0].issuer === LE_R11)
})

section('M1: own mode records the issuer name of the certificate it ordered itself', async () => {
  const dir = freshDir('own')
  const certs = CA
  const l = certs.add({ name: 'own' + (++n), sans: ['DNS:*.p.example.test'] })
  S.writeText(S.files(dir).key, l.key)
  await S.obtainCertificate(dir, { domain: 'example.test', acme: { directory: 'https://ca.test/dir' } }, 'p', { issue: async () => Object.assign(require('../src/pipe/issuer').certInfo(l.cert), { cert: l.cert }), dns: () => ({}) }, () => {})
  const c = S.readState(dir).certs[0]
  check('the record has the issuer name of the leaf', c.issuer === new crypto.X509Certificate(l.cert).issuer)
})

async function hubWith(o) {
  const x = o || {}
  const w = world()
  const dir = freshDir('hub')
  const sleeps = []
  const base = Object.assign({}, w.base, { sleep: async (ms) => { sleeps.push(ms) } })
  const out = []
  const code = x.noSetup ? null : await setup(dir, base, out)
  w.relay.deny = x.relayUp ? [] : ['unknown-pc']
  const T = fakeTimers(Date.now())
  const at = []
  const realFetch = w.fake.fetch
  base.issuerFetch = async (u, i) => { at.push([new URL(u).pathname.slice(4), T.now()]); return realFetch(u, i) }
  const pushes = []
  const p = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (m) => pushes.push(m), log: (l) => { if (process.env.DBG) console.log('   log ' + T.now() + ' ' + l) },
    services: Object.assign({}, base, { timers: T, search: async () => [], watchFirstMs: 365 * DAY, lookup: (h, op, cb) => (typeof op === 'function' ? op : cb)(Object.assign(new Error('x'), { code: 'ENOTFOUND' })) }) })
  return Object.assign(w, { dir, base, code, out, T, at, p, pushes, sleeps })
}
async function drive(T, step, fn, max) {
  for (let i = 0; i < (max || 200); i++) { if (fn && fn()) return true; await sleep(2); T.advance(step) }
  return fn ? !!fn() : true
}
const minGap = (at) => { const t = at.filter(([op]) => op !== 'info').map(([, ms]) => ms); let g = Infinity; for (let i = 1; i < t.length; i++) g = Math.min(g, t[i] - t[i - 1]); return g }

section('S1: no answer makes the PC ask without end', async () => {
  const k = (op, status, j) => svc.classify(op, status, j)
  const r = k('register', 404, { error: 'unknown-pc' })
  check('404 unknown-pc to register: unreachable, with the PC’s own back-off', r.kind === 'wait' && r.code === 'unreachable' && r.own === true, JSON.stringify(r))
  check('404 unknown-pc to cert and pass: still register again', k('cert', 404, { error: 'unknown-pc' }).kind === 'unknown-pc' && k('pass', 404, { error: 'unknown-pc' }).kind === 'unknown-pc')

  const a = world()
  const sleeps = []
  for (let i = 0; i < 400; i++) a.fake.answers.push([404, { error: 'unknown-pc' }])
  a.fake.answers.push([403, { error: 'blocked' }])
  const codeA = await runCommand('setup', ['--invite', 'abcdefghijklmnopqrst'], { dir: freshDir('s1a'), fresh: 'service', io: { out: () => {}, ask: async () => 'n' }, services: Object.assign({}, a.base, { sleep: async (ms) => { sleeps.push(ms) } }), hub: async () => null })
  const regs = a.fake.reqs.filter((q) => q.op === 'register').length
  check('setup: a handful of asks, each after a wait of a minute or more, then handed to the Hub', regs <= 5 && sleeps.length >= regs - 1 && sleeps.every((ms) => ms >= 60000), regs + ' asks, waits ' + sleeps.join())
  check('setup ends (handed over), not looping', codeA === 0 || codeA === 1)

  const b = world()
  const sb = []
  b.fake.answers.push([202, { state: 'queued', retry: 0 }], [202, { state: 'working', retry: 5 }])
  await runCommand('setup', ['--invite', 'abcdefghijklmnopqrst'], { dir: freshDir('s1b'), fresh: 'service', io: { out: () => {}, ask: async () => 'n' }, services: Object.assign({}, b.base, { sleep: async (ms) => { sb.push(ms) } }), hub: async () => null })
  check('setup (started by a person): a 202 with retry 0 or 5 is asked again after 10 s, inside the first 3 minutes', sb.slice(0, 2).join() === '10000,10000', sb.join())
  const u = world()
  const su = []
  u.fake.answers.push([202, { state: 'queued', retry: 90 }], [404, { error: 'unknown-pc' }])
  await runCommand('setup', ['--invite', 'abcdefghijklmnopqrst'], { dir: freshDir('s1u'), fresh: 'service', io: { out: () => {}, ask: async () => 'n' }, services: Object.assign({}, u.base, { sleep: async (ms) => { su.push(ms) } }), hub: async () => null })
  check('setup: cert answered unknown-pc: register again a minute later, not at once', u.fake.reqs.map((q) => q.op).slice(0, 3).join() === 'register,cert,register' && su.slice(0, 2).join() === '90000,60000', u.fake.reqs.map((q) => q.op).join() + ' / ' + su.join())
  const c = world()
  const dirC = freshDir('s1c')
  c.fake.answers.push([202, { state: 'queued', retry: 3000000 }])
  const t0 = Date.now()
  await runCommand('setup', ['--invite', 'abcdefghijklmnopqrst'], { dir: dirC, fresh: 'service', io: { out: () => {}, ask: async () => 'n' }, services: c.base, hub: async () => null })
  const ahead = S.readState(dirC).service.retryAt - t0
  check('setup hands over with the next ask at most 24 hours ahead (retry 3,000,000 s)', ahead > 0 && ahead <= DAY + 5000, Math.round(ahead / 3600000) + ' h')
})

section('S1: the running Hub: a huge retry, unknown-pc to register, and a retryAt kept by an older version', async () => {
  const h = await hubWith()
  check('set up', h.code === 0)
  h.p.reload()
  for (let i = 0; i < 400; i++) h.fake.answers.push([404, { error: 'unknown-pc' }])
  h.fake.answers.push([403, { error: 'blocked' }])
  const n0 = h.at.length
  let done = false
  h.p.renewService().then(() => { done = true }, () => { done = true })
  await drive(h.T, 60000, null, 120)
  const asks = h.at.slice(n0).filter(([op]) => op !== 'info')
  check('renewal: a few asks in two hours, not hundreds', asks.length <= 8, asks.length + ' asks: ' + asks.map(([op]) => op).join())
  check('renewal: never two asks less than 60 s apart', minGap(h.at.slice(n0)) >= 60000, String(minGap(h.at.slice(n0))))
  h.fake.answers.length = 0
  h.fake.answers.push([403, { error: 'blocked' }])
  await drive(h.T, 3600000, () => done, 30)
  h.p.close()

  const d = await hubWith()
  d.p.reload()
  for (let i = 0; i < 50; i++) d.fake.answers.push([202, { state: 'working', retry: 3000000 }])
  const nd = d.at.length
  d.p.renewService().catch((x) => console.log('   renewService ended: ' + x.message))
  await drive(d.T, 0, () => d.T.pending().some((ms) => ms > 23 * 3600000 && ms <= DAY), 500)
  await drive(d.T, 3600000, null, 23)
  check('renewal: a 202 with retry 3,000,000 s: one ask in 23 hours', d.at.slice(nd).filter(([op]) => op !== 'info').length === 1, d.at.slice(nd).map(([op]) => op).join())
  await drive(d.T, 60000, () => d.at.slice(nd).filter(([op]) => op !== 'info').length >= 2, 120)
  check('and the next one at 24 hours', d.at.slice(nd).filter(([op]) => op !== 'info').length === 2, JSON.stringify(d.at.slice(nd).map(([op, t]) => [op, t - d.at[nd][1]])) + ' pending ' + d.T.pending().slice(0, 5))
  d.p.close()

  const e = await hubWith()
  e.p.reload()
  e.fake.answers.push([404, { error: 'unknown-pc' }], [202, { state: 'queued', retry: 60 }], [202, { state: 'queued', retry: 60 }])
  const ne = e.at.length
  e.p.renewService().catch(() => {})
  await drive(e.T, 30000, () => e.at.slice(ne).filter(([op]) => op !== 'info').length >= 4, 40)
  check('renewal: cert, register, then cert as told (section 5.1 polling)', e.at.slice(ne).filter(([op]) => op !== 'info').map(([op]) => op).slice(0, 4).join() === 'cert,register,cert,cert', e.at.slice(ne).map(([op]) => op).join())
  e.p.close()

  const f = await hubWith({ noSetup: true })
  f.fake.answers.push([202, { state: 'queued', retry: 3600 }])
  await setup(f.dir, f.base, [])
  const st = S.readState(f.dir)
  st.service.retryAt = Date.now() + 3000000 * 1000
  S.writeState(f.dir, st)
  const nf = f.at.length
  f.p.reload()
  await drive(f.T, 1000, null, 30)
  check('a retryAt 35 days ahead: the Hub does not ask at once (no timer overflow)', f.at.length === nf && f.T.pending().every((ms) => ms <= 2147483647), f.at.slice(nf).map(([op]) => op).join())
  f.p.close()

  const g = await hubWith({ noSetup: true })
  g.fake.answers.push([202, { state: 'queued', retry: 3600 }])
  await setup(g.dir, g.base, [])
  for (let i = 0; i < 400; i++) g.fake.answers.push([404, { error: 'unknown-pc' }])
  { const s = S.readState(g.dir); s.service.retryAt = Date.now(); S.writeState(g.dir, s) }
  const ng = g.at.length
  g.p.reload()
  await drive(g.T, 10000, null, 360)
  const gAsks = g.at.slice(ng).filter(([op]) => op !== 'info')
  check('a registration carried on by the Hub: a few asks in an hour, never two within 60 s', gAsks.length >= 2 && gAsks.length <= 6 && minGap(g.at.slice(ng)) >= 60000, gAsks.map(([op, t]) => op + '@' + Math.round((t - g.at[ng][1]) / 1000)).join())
  g.p.close()

  check('the poll wait is a minute at least whatever retry says (0, 5, 60), a day at most', [0, 5, 60].every((r) => svc.pollMs(r) === 60000) && svc.pollMs(61) === 61000 && svc.pollMs(9999999) === DAY)
  const q = await hubWith({ noSetup: true })
  q.fake.answers.push([202, { state: 'queued', retry: 3600 }])
  await setup(q.dir, q.base, [])
  for (let i = 0; i < 30; i++) q.fake.answers.push([202, { state: i % 2 ? 'working' : 'queued', retry: i % 3 === 0 ? 0 : 5 }])
  { const s = S.readState(q.dir); s.service.retryAt = Date.now(); S.writeState(q.dir, s) }
  const nq = q.at.length
  q.p.reload()
  await drive(q.T, 5000, null, 360)
  const qAsks = q.at.slice(nq).filter(([op]) => op !== 'info')
  check('the running Hub polling a registration whose answers say retry 0 or 5: never two asks within 60 s (not the 10 s of pipe:setup)', qAsks.length >= 5 && minGap(q.at.slice(nq)) >= 60000, qAsks.map(([op, t]) => op + '@' + Math.round((t - q.at[nq][1]) / 1000)).join())
  q.p.close()
})

section('S2: unknown-pc to pass registers again with the held certificate, saves what comes back and signs in again', async () => {
  const h = await hubWith({ relayUp: true })
  check('set up', h.code === 0)
  const held = fs.readFileSync(path.join(h.dir, 'tls-cert.pem'), 'utf8')
  const p0 = svc.readPass(h.dir)
  svc.savePass(h.dir, Object.assign({}, p0, { passExp: h.T.now() + DAY }))
  h.fake.stored = {}
  h.fake.answers.push([404, { error: 'unknown-pc' }])
  h.p.reload()
  await drive(h.T, 0, () => h.p.client && h.p.client.state === 'online', 300)
  const hellos = () => h.relay.sent.filter((m) => m.t === 'hello').length
  const h0 = hellos()
  const n0 = h.fake.reqs.length
  await h.p.refreshPass(false)
  await drive(h.T, 0, () => hellos() > h0, 300)
  const ops = h.fake.reqs.slice(n0).map((q) => q.op)
  const reg = h.fake.reqs.slice(n0).find((q) => q.op === 'register')
  check('after unknown-pc to pass, a register follows', ops.indexOf('register') > ops.indexOf('pass') && ops.includes('pass'), ops.join() + ' at ' + JSON.stringify(h.at) + ' state ' + (h.p.client && h.p.client.state) + ' pending ' + h.T.pending().slice(0, 6))
  check('with the held certificate as proofCert and no invite', reg && reg.payload.proofCert === held && !reg.payload.invite)
  const certNow = fs.readFileSync(path.join(h.dir, 'tls-cert.pem'), 'utf8')
  check('the answer’s certificate and pass are saved', certNow !== held && S.readState(h.dir).certs.length === 2 && svc.readPass(h.dir).passExp > h.T.now() + 5 * DAY)
  check('and the PC signs in again with that pass', hellos() > h0 && h.relay.sent.filter((m) => m.t === 'hello').slice(-1)[0].pass === svc.readPass(h.dir).pass, String(hellos() - h0))
  h.p.close()
})

section('S4: an answer is read up to 256 KB; a longer one is cut off and counts as unreachable', async () => {
  const target = svc.serviceTarget({})
  const dir = freshDir('s4')
  const fake = fakeIssuer({ CA })
  const info = fake.infoBody()
  const streamed = (status, head, total) => {
    const got = { pulled: 0 }
    let sent = 0
    const body = new ReadableStream({
      pull(c) {
        if (sent >= total) return c.close()
        const piece = Buffer.alloc(Math.min(65536, total - sent), 0x20)
        if (sent === 0) Buffer.from(head).copy(piece)
        sent += piece.length
        got.pulled += piece.length
        c.enqueue(piece)
      },
    })
    got.fetch = async () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
    return got
  }
  const client = (f) => new svc.IssuerClient({ target, identity: newIdentity(), dir, fetch: f })
  const err = async (fn) => { try { await fn(); return null } catch (e) { return e } }

  const big = streamed(200, '{"pad":"', 8 * 1024 * 1024)
  const e1 = await err(() => client(big.fetch).info())
  check('a /v1/info answer of 8 MB: unreachable', e1 && e1.code === 'unreachable', e1 && e1.message)
  check('and reading stops soon after 256 KB (the stream reads a little ahead by itself)', big.pulled <= 512 * 1024, big.pulled + ' bytes read')
  const padded = JSON.stringify(info) + ' '.repeat(300 * 1024)
  const e2 = await err(() => client(async () => new Response(padded, { status: 200 })).info())
  check('a good /v1/info answer made 300 KB long with spaces: unreachable', e2 && e2.code === 'unreachable', e2 ? e2.message : 'it was taken')
  const fitting = JSON.stringify(info) + ' '.repeat(250 * 1024)
  const e3 = await err(() => client(async () => new Response(fitting, { status: 200 })).info())
  check('the same answer at just under 256 KB: taken', e3 === null, e3 && e3.message)
  const r = await client(streamed(200, '{"state":"ready","cert":"', 1024 * 1024).fetch).once('register', {})
  check('a 1 MB answer to register: wait, unreachable, own back-off', r.kind === 'wait' && r.code === 'unreachable' && r.own === true, JSON.stringify(r))
  const r2 = await client(async () => ({ status: 200, text: async () => padded })).once('pass', {})
  check('an answer with no stream, 300 KB long: unreachable as well', r2.kind === 'wait' && r2.code === 'unreachable', JSON.stringify(r2))
})

async function forgetWorld(o) {
  const x = o || {}
  const fake = fakeIssuer({ CA, registration: 'open' })
  const relay = { deny: [] }
  let before = null
  let search = async () => []
  const base = { issuerFetch: async (u, i) => { const g = before && before(u); if (g) await g; return fake.fetch(u, i) }, WebSocket: fakeRelay(relay), publicDns: fakePublicDns(() => fake.infoBody()), caaWait: { everyMs: 1, timeoutMs: 20 }, sleep: async () => {}, signInWaitMs: 500, random: () => 0 }
  const dir = freshDir('s5')
  if (x.queued) fake.answers.push([202, { state: 'queued', retry: 3600 }])
  const code = await runCommand('setup', [], { dir, fresh: 'service', io: { out: () => {}, ask: async () => 'n' }, services: base, hub: async () => null })
  const T = fakeTimers(Date.now() + (x.ahead || 0))
  const p = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: () => {}, log: () => {},
    services: Object.assign({}, base, { timers: T, search: (n) => search(n), watchFirstMs: 365 * DAY, lookup: (h, op, cb) => (typeof op === 'function' ? op : cb)(Object.assign(new Error('x'), { code: 'ENOTFOUND' })) }) })
  p.reload()
  const said = []
  const forget = () => runCommand('forget', [], { dir, io: { out: (l) => said.push(l), ask: async () => 'n' }, services: base, hub: async () => { p.reload(); return true } })
  const after = (n0) => fake.reqs.slice(n0).map((r) => r.op + (r.payload.invite ? '(invite)' : r.payload.proofCert ? '(proofCert)' : ''))
  const files = () => fs.readdirSync(dir).sort().join(',')
  const hold = (answer) => { let release; const gate = new Promise((r) => { release = r }); fake.answers.push(async (req) => { await gate; return typeof answer === 'function' ? answer(req) : answer }); return () => release() }
  return { fake, relay, said, dir, code, T, p, forget, after, files, hold, before: (fn) => { before = fn }, search: (fn) => { search = fn } }
}
const KEYS_ONLY = 'identity.json,tls-key.pem'

section('S5: pipe:forget ends everything that is waiting, and nothing writes the files back or asks the issuer again', async () => {
  const a = await forgetWorld({ ahead: 82 * DAY })
  check('set up (open mode)', a.code === 0)
  a.fake.answers.push([503, { error: 'busy', retry: 3600 }])
  let ended = false
  a.p.renewService().then(() => { ended = true }, () => { ended = true })
  for (let i = 0; i < 10; i++) { await sleep(5); a.T.advance(0) }
  const n0 = a.fake.reqs.length
  check('pipe:forget: exit 0', (await a.forget()) === 0)
  check('pipe:forget: only the keys are left', a.files() === KEYS_ONLY, a.files())
  for (let i = 0; i < 5; i++) await sleep(5)
  check('the waiting renewal has ended at once (not at its next wake)', ended)
  a.fake.answers.push([404, { error: 'unknown-pc' }])
  for (let i = 0; i < 40; i++) { await sleep(5); a.T.advance(10 * 60000) }
  check('after pipe:forget the issuer is asked nothing but forget', a.after(n0).join() === 'forget', a.after(n0).join())
  check('and no file is written back', a.files() === KEYS_ONLY, a.files())
  check('no timer of the renewal is left', a.T.pending().every((ms) => ms > 300 * DAY), a.T.pending().slice(0, 5).join())
  a.p.close()

  const b = await forgetWorld({ queued: true })
  check('a registration was handed over to the Hub', !fs.existsSync(path.join(b.dir, 'tls-cert.pem')) && Number.isFinite((S.readState(b.dir).service || {}).retryAt))
  const nb = b.fake.reqs.length
  check('pipe:forget: exit 0', (await b.forget()) === 0)
  for (let i = 0; i < 40; i++) { await sleep(5); b.T.advance(10 * 60000) }
  check('the registration asks nothing after pipe:forget', b.after(nb).join() === 'forget', b.after(nb).join())
  check('and writes nothing back', b.files() === KEYS_ONLY, b.files())
  b.p.close()
  const g = await forgetWorld({ queued: true })
  const ng = g.fake.reqs.length
  g.p.setEnabled(false)
  for (let i = 0; i < 20; i++) { await sleep(5); g.T.advance(10 * 60000) }
  check('Remote access off: the registration asks nothing', g.after(ng).join() === '', g.after(ng).join())
  g.p.setEnabled(true)
  await drive(g.T, 1000, () => fs.existsSync(path.join(g.dir, 'tls-cert.pem')), 100)
  check('Remote access on again: it goes on and finishes', g.after(ng).join() === 'cert' && fs.existsSync(path.join(g.dir, 'tls-cert.pem')), g.after(ng).join())
  g.p.close()
  const f = await forgetWorld({ queued: true })
  const releaseF = f.hold(async (req) => [200, await f.fake.ready(req.payload)])
  await drive(f.T, 600000, () => f.fake.reqs.length > 0 && f.fake.reqs.slice(-1)[0].op === 'cert', 20)
  const nf = f.fake.reqs.length
  check('a registration’s ask is in flight', f.fake.reqs.slice(-1)[0].op === 'cert', f.after(0).join())
  check('pipe:forget meanwhile: exit 0', (await f.forget()) === 0)
  releaseF()
  for (let i = 0; i < 20; i++) { await sleep(5); f.T.advance(10 * 60000) }
  check('the certificate that comes back after is not saved', f.files() === KEYS_ONLY, f.files())
  check('and nothing more is asked', f.after(nf).join() === 'forget', f.after(nf).join())
  f.p.close()

  const c = await forgetWorld({ ahead: 82 * DAY })
  const releaseC = c.hold(async (req) => [200, await c.fake.ready(req.payload)])
  const renewal = c.p.renewService().catch(() => {})
  for (let i = 0; i < 10; i++) { await sleep(5); c.T.advance(0) }
  const nc = c.fake.reqs.length
  check('pipe:forget while a renewal’s cert ask is in flight: exit 0', (await c.forget()) === 0)
  releaseC()
  await renewal
  for (let i = 0; i < 20; i++) { await sleep(5); c.T.advance(10 * 60000) }
  check('the certificate that comes back after is not saved', c.files() === KEYS_ONLY, c.files())
  check('and nothing more is asked', c.after(nc).join() === 'forget', c.after(nc).join())
  c.p.close()

  const d = await forgetWorld()
  const releaseD = d.hold((req) => [200, d.fake.pass(req.payload.pcid, req.payload.pub, Date.now() + 7 * DAY)])
  const refresh = d.p.refreshPass(true).catch(() => {})
  for (let i = 0; i < 10; i++) { await sleep(5); d.T.advance(0) }
  check('pipe:forget while a pass ask is in flight: exit 0', (await d.forget()) === 0)
  releaseD()
  await refresh
  check('the pass that comes back after is not saved', d.files() === KEYS_ONLY, d.files())
  d.p.close()

  const e = await forgetWorld()
  const releaseE = e.hold([404, { error: 'unknown-pc' }])
  const refreshE = e.p.refreshPass(true).catch(() => {})
  for (let i = 0; i < 10; i++) { await sleep(5); e.T.advance(0) }
  const ne = e.fake.reqs.length
  check('pipe:forget while a pass ask is in flight that will say unknown-pc: exit 0', (await e.forget()) === 0)
  releaseE()
  await refreshE
  for (let i = 0; i < 20; i++) { await sleep(5); e.T.advance(10 * 60000) }
  check('it does not register again', e.after(ne).join() === 'forget', e.after(ne).join())
  check('and writes nothing back', e.files() === KEYS_ONLY, e.files())
  e.p.close()
})

section('S5: what else ends with Remote access: the quiet wait, the pass and info asks, a log look, the registration timer, a register without proof', async () => {
  const a = await forgetWorld({ ahead: 70 * DAY })
  const sock = new (require('events'))(); sock.destroy = () => {}
  a.p.phones.add(sock)
  let ended = false
  a.p.renewService().then(() => { ended = true }, () => { ended = true })
  for (let i = 0; i < 10; i++) { await sleep(5); a.T.advance(0) }
  const na = a.fake.reqs.length
  check('a renewal waits for a quiet moment (no ask yet)', !ended && a.after(na).join() === '')
  check('pipe:forget: exit 0', (await a.forget()) === 0)
  for (let i = 0; i < 5; i++) await sleep(5)
  check('the quiet wait ends at once and the renewal with it', ended)
  check('nothing asked after', a.after(na).join() === 'forget', a.after(na).join())
  a.p.close()

  const b = await forgetWorld()
  check('pipe:forget: exit 0', (await b.forget()) === 0)
  const nb = b.fake.reqs.length
  const infos = b.fake.infos
  await b.p.refreshPass(true).catch(() => {})
  await b.p.refreshInfo(true).catch(() => {})
  check('afterwards a pass refresh and an info fetch ask nothing', b.fake.reqs.length === nb && b.fake.infos === infos, b.after(nb).join() + ' infos ' + (b.fake.infos - infos))
  check('and write nothing', b.files() === KEYS_ONLY, b.files())
  b.p.close()

  const c = await forgetWorld()
  let releaseC
  const gateC = new Promise((r) => { releaseC = r })
  c.before((u) => (u.endsWith('/v1/info') ? gateC : null))
  const info = c.p.refreshInfo(true).catch(() => {})
  for (let i = 0; i < 5; i++) await sleep(5)
  c.before(null)
  check('pipe:forget while an info fetch is in flight: exit 0', (await c.forget()) === 0)
  releaseC()
  await info
  check('the info answer that comes after is not written', c.files() === KEYS_ONLY, c.files())
  c.p.close()
  const c2 = await forgetWorld()
  let releaseC2
  const gateC2 = new Promise((r) => { releaseC2 = r })
  c2.before((u) => (u.endsWith('/v1/info') ? gateC2 : null))
  const info2 = c2.p.refreshInfo(true).catch(() => {})
  for (let i = 0; i < 5; i++) await sleep(5)
  c2.before(null)
  check('pipe:forget while an info fetch is in flight that will name another domain: exit 0', (await c2.forget()) === 0)
  const body2 = c2.fake.infoBody()
  c2.fake.info = () => Object.assign({}, body2, { domain: 'other.test' })
  releaseC2()
  await info2
  check('the other domain that comes after writes nothing', c2.files() === KEYS_ONLY, c2.files())
  c2.p.close()

  const d = await forgetWorld()
  let releaseD
  const gateD = new Promise((r) => { releaseD = r })
  d.search(() => gateD.then(() => []))
  const look = d.p.watch.check()
  check('pipe:forget while a log look is under way: exit 0', (await d.forget()) === 0)
  releaseD()
  await look
  for (let i = 0; i < 5; i++) await sleep(5)
  check('its result is not written', d.files() === KEYS_ONLY, d.files())
  d.p.close()

  const e = await forgetWorld({ queued: true })
  check('a registration timer is set', !!e.p.regTimer)
  e.p.setEnabled(false)
  check('Remote access off: no registration timer left', !e.p.regTimer)
  e.p.close()

  const f = await forgetWorld()
  fs.rmSync(path.join(f.dir, 'tls-cert.pem'))
  const nf = f.fake.reqs.length
  let err = null
  try { await f.p.renewService(true) } catch (x) { err = x }
  check('no certificate held: the renewal stops before asking, and sends no register', err && f.after(nf).join() === '', f.after(nf).join())
  f.p.close()
})

async function onlineHub(o) {
  const x = o || {}
  const h = await hubWith({ relayUp: true })
  const p0 = svc.readPass(h.dir)
  svc.savePass(h.dir, Object.assign({}, p0, { passExp: h.T.now() + (x.passLeftMs || 7 * DAY) }))
  h.p.reload()
  await drive(h.T, 0, () => h.p.client && h.p.client.state === 'online', 300)
  const n0 = h.relay.sent.filter((m) => m.t === 'hello').length - 1
  h.hellos = () => h.relay.sent.filter((m) => m.t === 'hello').slice(n0)
  h.held = () => svc.readPass(h.dir)
  h.newer = async () => {
    const was = h.held()
    svc.savePass(h.dir, Object.assign({}, was, { passExp: Math.min(was.passExp, h.T.now() + 3 * DAY) }))
    h.fake.answers.push((req) => [200, h.fake.pass(req.payload.pcid, req.payload.pub, was.passExp + 6 * DAY)])
    return h.p.refreshPass(false)
  }
  h.phoneOn = () => { const t = new (require('events'))(); t.destroy = () => {}; h.p.phones.add(t); h.p.lastPhoneAt = h.T.now(); return () => { h.p.phones.delete(t); h.p.lastPhoneAt = h.T.now() } }
  h.relayEnds = () => { const sock = h.relay.socks[h.relay.socks.length - 1]; sock.emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: 'pass' })), false); sock.close(1001) }
  return h
}
const STEP = 20000

section('rev-C S2: once it holds a newer pass, the Hub signs in again with it at a quiet time', async () => {
  const a = await onlineHub()
  check('signed in, one hello', a.p.client.state === 'online' && a.hellos().length === 1, a.hellos().length + ' hellos')
  const sessionPass = a.hellos()[0].pass
  check('a newer pass is got by the hourly look', await a.newer())
  await drive(a.T, 1000, () => a.hellos().length > 1, 30)
  check('no phone connected (ever): it signs in again with the newer pass at once', a.hellos().length === 2 && a.hellos()[1].pass === a.held().pass && a.hellos()[1].pass !== sessionPass, a.hellos().length + ' hellos')
  await drive(a.T, 1000, () => a.p.client.state === 'online', 30)
  check('and is online again', a.p.client.state === 'online')
  await drive(a.T, STEP, null, 180)
  check('only once in the hour after (the session’s pass is now the newest)', a.hellos().length === 2, a.hellos().length + ' hellos')
  a.p.close()

  const b = await onlineHub()
  const off = b.phoneOn()
  await b.newer()
  await drive(b.T, STEP, null, 540)
  check('a phone connected: no new sign-in while it is', b.hellos().length === 1, b.hellos().length + ' hellos')
  off()
  await drive(b.T, STEP, () => b.hellos().length > 1, 27)
  check('the phone gone: still none before 10 quiet minutes', b.hellos().length === 1, b.hellos().length + ' hellos')
  await drive(b.T, STEP, () => b.hellos().length > 1, 9)
  check('then it signs in again with the newer pass', b.hellos().length === 2 && b.hellos()[1].pass === b.held().pass, b.hellos().length + ' hellos')
  b.p.close()

  const c = await onlineHub({ passLeftMs: 25 * 3600000 })
  const oldExp = c.held().passExp
  c.phoneOn()
  await c.newer()
  const deadline = oldExp - DAY
  await drive(c.T, STEP, () => c.T.now() >= deadline - 120000 || c.hellos().length > 1, 200)
  check('a phone always connected: no new sign-in until 24 hours before the old pass ends', c.hellos().length === 1, c.hellos().length + ' hellos, ' + Math.round((c.T.now() - oldExp) / 60000) + ' min from the old exp')
  await drive(c.T, STEP, () => c.hellos().length > 1, 30)
  check('then it signs in again with the newer pass, 24 hours or more before', c.hellos().length === 2 && c.hellos()[1].pass === c.held().pass && c.T.now() <= deadline + STEP, Math.round((c.T.now() - oldExp) / 60000) + ' min from the old exp')
  c.p.close()
})

section('rev-C S2: the relay ends the session with its pass: the Hub signs in again, no failure shown', async () => {
  const a = await onlineHub()
  const pushes0 = a.pushes.length
  const n0 = a.hellos().length
  const logs = []
  a.p.log = (l) => logs.push(l)
  const states = []
  a.p.on('change', (s) => states.push(s.state))
  a.relayEnds()
  await drive(a.T, 500, () => a.hellos().length > n0 && a.p.client && a.p.client.state === 'online', 60)
  check('it signs in again with the pass it holds', a.hellos().length === n0 + 1 && a.hellos()[n0].pass === a.held().pass)
  check('and is online again', a.p.client.state === 'online')
  check('the screen never showed a problem meanwhile', !states.includes('problem'), states.join())
  check('nothing was notified', a.pushes.length === pushes0, JSON.stringify(a.pushes.slice(pushes0)))
  check('the log does not call it a limit', !logs.some((l) => /limit/.test(l)), logs.join(' | '))
  a.p.close()

  const b = await onlineHub()
  const ended = Object.assign({}, b.held(), { passExp: b.T.now() - 60000 })
  svc.savePass(b.dir, ended)
  b.p.client.pass = ended
  const nb = b.hellos().length
  const r0 = b.fake.reqs.length
  const bStates = []
  b.p.on('change', (s) => bStates.push(s.state))
  b.relayEnds()
  await drive(b.T, 500, () => b.hellos().length > nb && b.p.client && b.p.client.state === 'online', 60)
  const after = b.fake.reqs.slice(r0).map((q) => q.op)
  check('a new pass is asked for first', after[0] === 'pass', after.join())
  check('the first sign-in after carries the new pass, not the ended one', b.hellos().length > nb && b.hellos()[nb].pass === b.held().pass && b.hellos()[nb].pass !== ended.pass, (b.hellos().length - nb) + ' hellos')
  check('online again, and no problem shown meanwhile', b.p.client.state === 'online' && !bStates.includes('problem'), bStates.join())
  b.p.close()

  const c = await onlineHub()
  c.relay.deny = ['pass', 'pass']
  c.relayEnds()
  await drive(c.T, 1000, () => c.p.status().state === 'problem', 120)
  check('a sign-in refused twice after the relay ended the session: the problem is shown', c.p.status().state === 'problem' && /did not take this PC’s pass/.test(c.p.status().problem || ''), JSON.stringify(c.p.status().problem))
  c.p.close()
})

section('rev-C S2: a newer pass got while signed out or by a renewal, a slow pass ask, an issuer out of reach, a relay that repeats itself', async () => {
  const a = await onlineHub()
  a.relay.socks[a.relay.socks.length - 1].close(1006)
  const was = a.held()
  svc.savePass(a.dir, Object.assign({}, was, a.fake.pass(a.p.identity.pcid, a.p.identity.pub, was.passExp + 6 * DAY)))
  await drive(a.T, 500, () => a.hellos().length >= 3, 60)
  check('back online with the pass the client had, then at once again with the newer one', a.hellos().length === 3 && a.hellos()[1].pass === was.pass && a.hellos()[2].pass === a.held().pass, a.hellos().length + ' hellos')
  a.p.close()

  const b = await onlineHub({ passLeftMs: 2 * DAY })
  await b.p.renewService()
  await drive(b.T, 500, () => b.hellos().length > 1, 30)
  check('after a renewal it signs in again with the new pass', b.hellos().length === 2 && b.hellos()[1].pass === b.held().pass, b.hellos().length + ' hellos')
  b.p.close()

  const c = await onlineHub()
  const ended = Object.assign({}, c.held(), { passExp: c.T.now() - 60000 })
  svc.savePass(c.dir, ended)
  c.p.client.pass = ended
  let release
  const gate = new Promise((r) => { release = r })
  c.fake.answers.push(async (req) => { await gate; return [200, c.fake.pass(req.payload.pcid, req.payload.pub, Date.now() + 7 * DAY)] })
  const nc = c.hellos().length
  c.relayEnds()
  await drive(c.T, 500, null, 20)
  check('while the new pass is asked for (10 s), no sign-in with the ended pass', c.hellos().length === nc, (c.hellos().length - nc) + ' hellos')
  release()
  await drive(c.T, 500, () => c.hellos().length > nc, 30)
  check('then the sign-in with the new pass', c.hellos().length === nc + 1 && c.hellos()[nc].pass === c.held().pass)
  c.p.close()

  const d = await onlineHub()
  const endedD = Object.assign({}, d.held(), { passExp: d.T.now() - 60000 })
  svc.savePass(d.dir, endedD)
  d.p.client.pass = endedD
  for (let i = 0; i < 20; i++) d.fake.answers.push([503, { error: 'busy', retry: 3600 }])
  d.relay.deny = ['pass', 'pass', 'pass']
  const r0 = d.fake.reqs.length
  d.relayEnds()
  await drive(d.T, 500, () => d.p.status().state === 'problem', 60)
  const passAsks = () => d.fake.reqs.slice(r0).filter((q) => q.op === 'pass').length
  check('one pass ask, then the refused sign-in shows its message', passAsks() === 1 && /did not take this PC’s pass/.test(d.p.status().problem || ''), passAsks() + ' asks, ' + d.p.status().problem)
  await drive(d.T, 1000, null, 50)
  check('and no second pass ask within a minute', passAsks() === 1, passAsks() + ' asks')
  for (let i = 0; i < 4; i++) { d.p.passEnded(); await drive(d.T, 1000, null, 11) }
  check('the relay saying it four times in 45 s: no more than one more ask', passAsks() <= 2, passAsks() + ' asks')
  d.p.close()
})

section('S3: a certificate past its end is a problem whatever the relay says', async () => {
  const h = await hubWith({ relayUp: true })
  check('set up', h.code === 0)
  for (let i = 0; i < 500; i++) h.fake.answers.push([503, { error: 'busy', retry: 3600 }])
  h.p.reload()
  await drive(h.T, 0, () => h.p.client && h.p.client.state === 'online', 300)
  const end = h.p.certInfo.notAfter
  h.T.advance(end - 8 * DAY - h.T.now())
  await drive(h.T, 1000, () => h.p.client && h.p.client.state === 'online', 60)
  h.p.svcError('busy', 'renewal', h.T.now() + 3600000)
  let s = h.p.status()
  check('8 days left, renewal busy, signed in: the renewal sentence with kind renewal (as before)', s.state === 'problem' && s.service.kind === 'renewal' && /works until/.test(s.problem || ''), JSON.stringify([s.state, s.service.kind, s.problem]))
  h.T.advance(end + 5 * DAY - h.T.now())
  await drive(h.T, 1000, () => h.p.client && h.p.client.state === 'online', 60)
  h.p.svcError('busy', 'renewal', h.T.now() + 3600000)
  s = h.p.status()
  check('the certificate ended, relay signed in, issuer busy: a problem, not the renewal kind', s.state === 'problem' && s.service.kind !== 'renewal' && s.service.relayOn === true, JSON.stringify([s.state, s.service.kind, s.service.relayOn]))
  check('and its sentence does not say Remote access works until a date gone by', !/works until/.test(s.problem || '') && /stopped/.test(s.problem || ''), s.problem)
  h.p.svcError(null)
  s = h.p.status()
  check('the certificate ended, no issuer error kept, relay signed in: still a problem', s.state === 'problem' && /stopped/.test(s.problem || ''), JSON.stringify([s.state, s.problem]))
  check('the renewal sentence asked for with a date gone by is not "works until"', !/works until/.test(svc.sentence('busy', { at: 'renewal', notAfter: Date.now() - DAY, now: Date.now() }) || ''))
  h.p.close()
})

section('Note 4: pipe:status says when own mode’s old files (with the DNS token) are still kept', async () => {
  const w = world()
  const dir = freshDir('n4')
  check('set up', (await setup(dir, w.base, [])) === 0)
  const status = async () => { const out = []; await runCommand('status', [], { dir, io: { out: (s) => out.push(s), ask: async () => 'n' }, services: w.base, hub: async () => null }); return out.join('\n') }
  check('no previous-own folder: nothing said', !/Kept from own mode/.test(await status()))
  fs.mkdirSync(path.join(dir, 'previous-own'))
  fs.writeFileSync(path.join(dir, 'previous-own', 'dns-token'), 'made-up')
  check('a previous-own folder: pipe:status says where it is and how to be asked about it', /Kept from own mode: .*previous-own.*pipe:setup on the console/.test(await status()))
})

section('e2e2 W2: the service’s last word wins over the relay’s: a refused PC is never told it tries again every hour', async () => {
  for (const code of ['blocked', 'closed', 'invite-needed', 'invite-bad']) {
    const h = await onlineHub()
    const ended = Object.assign({}, h.held(), { passExp: h.T.now() - 60000 })
    svc.savePass(h.dir, ended)
    h.p.client.pass = ended
    h.fake.answers.push([403, { error: code }])
    h.relay.deny = ['pass']
    h.relayEnds()
    await drive(h.T, 500, () => h.p.passProblem === true, 80)
    const s = h.p.status()
    check(code + ': the relay refused the pass and the issuer’s refusal is held', h.p.passProblem === true && s.service.lastError && s.service.lastError.code === code, JSON.stringify(s.service.lastError))
    check(code + ': the problem is that refusal’s sentence', s.state === 'problem' && s.problem === svc.sentence(code), JSON.stringify(s.problem))
    check(code + ': it is not told that the PC tries again every hour by itself', !/every hour/.test(s.problem || ''), JSON.stringify(s.problem))
    h.p.close()
  }
  const c = await onlineHub()
  const endedC = Object.assign({}, c.held(), { passExp: c.T.now() - 60000 })
  svc.savePass(c.dir, endedC)
  c.p.client.pass = endedC
  c.fake.answers.push([503, { error: 'busy', retry: 3600 }])
  c.relay.deny = ['pass']
  c.relayEnds()
  await drive(c.T, 500, () => c.p.passProblem === true, 80)
  check('control: no refusal from the service: the relay’s hourly sentence stands', /tries again every hour by itself/.test(c.p.status().problem || ''), JSON.stringify(c.p.status().problem))
  c.p.close()
})

section('e2e2 W3: a certificate the running Hub refused is said: cert-bad, a log line, one notification, a warning with the date', async () => {
  const w = world()
  const dir = freshDir('w3')
  check('set up with a real certificate', (await setup(dir, w.base, [])) === 0)
  const T = fakeTimers(Date.now())
  const logs = []
  const pushes = []
  const p = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (m) => pushes.push(m), log: (l) => logs.push(l),
    services: Object.assign({}, w.base, { timers: T, search: async () => [], watchFirstMs: 365 * DAY, lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('x'), { code: 'ENOTFOUND' })) }) })
  p.reload()
  const before = fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8')
  const end = p.status().cert.expiresAt
  check('before: no warning, no problem', p.status().warning === null && p.status().problem === null && p.status().service.lastError === null)
  const forged = async () => { w.fake.stored = {}; w.fake.answers.push(forgedAnswer(w.fake)); try { await p.renewService() } catch (x) { return x } return null }
  const e = await forged()
  const s = p.status()
  const line = 'The Awaydesk (beta) service sent a certificate this PC could not check, so this PC did not take it. Remote access keeps working until ' + new Date(end).toLocaleDateString(undefined, { dateStyle: 'medium' }) + ' with the certificate it has.'
  check('the renewal refuses it (cert-bad) and the certificate held stays', e && e.code === 'cert-bad' && fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8') === before, e && e.message)
  check('the last error is cert-bad', s.service.lastError && s.service.lastError.code === 'cert-bad', JSON.stringify(s.service.lastError))
  check('the warning is the agreement’s sentence with the date the certificate it has ends', s.warning === line, JSON.stringify(s.warning))
  check('it is a warning, not a problem: no problem, state not problem', s.problem === null && s.state !== 'problem', s.state + ' / ' + s.problem)
  check('a log line says the certificate was refused', logs.some((l) => /certificate from the issuer was refused/.test(l)), logs.join(' | '))
  check('one notification, with the sentence', pushes.length === 1 && pushes[0].body === line, pushes.length + ' pushes')
  await forged()
  check('refused again: still one notification', pushes.length === 1, pushes.length + ' pushes')
  check('the screen can tell this warning apart: kind cert-refused', p.status().service.kind === 'cert-refused', p.status().service.kind)
  w.fake.stored = {}
  await p.renewService()
  const g = p.status()
  check('a later certificate taken: the warning, the last error and the kind are gone', g.warning === null && g.service.lastError === null && g.service.kind === 'plain', JSON.stringify([g.warning, g.service.lastError, g.service.kind]))
  check('and the certificate now held is the new one', fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8') !== before)
  await forged()
  const unknown = await watchOnce(dir, w.base, [{ serial: '04a1b2c3d4e5f60718293a4b5c6d7e8f9a0b', issuer: LE_R11, notBefore: '2026-11-26' }])
  check('the certificate-log warning, with the refusal standing, is that warning and not this kind', /did not ask for/.test(unknown.warning || '') && unknown.service.kind !== 'cert-refused', unknown.service.kind + ' / ' + unknown.warning)
  p.close()
})

section('e2e2 N6: pipe:forget of a PC that never signed in to the relay says what is true for that PC', async () => {
  const a = await forgetWorld({ queued: true })
  check('a registration was handed over: no pass, no certificate', !fs.existsSync(path.join(a.dir, 'pass.json')) && !fs.existsSync(path.join(a.dir, 'tls-cert.pem')))
  a.relay.deny = ['unknown-pc', 'unknown-pc', 'unknown-pc']
  check('pipe:forget: exit 0', (await a.forget()) === 0)
  const said = a.said.join(' / ')
  check('it says that this PC never signed in to the relay, so the relay has nothing to forget', a.said.includes('This PC never signed in to the relay, so the relay has nothing to forget.'), said)
  check('it does not say that the relay drops it by itself once the pass runs out', !/drops it by itself|pass runs out/.test(said), said)
  a.p.close()
  const b = await forgetWorld({})
  check('a set up PC has a pass', fs.existsSync(path.join(b.dir, 'pass.json')))
  b.relay.deny = ['unknown-pc', 'unknown-pc', 'unknown-pc']
  check('pipe:forget: exit 0', (await b.forget()) === 0)
  check('control: a PC with a pass that could not reach the relay: the pass sentence stands', b.said.includes('Could not reach the relay to make it forget this PC; it drops it by itself once the pass runs out.'), b.said.join(' / '))
  b.p.close()
})

module.exports = { section, sections, CA, freshDir, world, setup, watchOnce }

if (require.main === module) {
  ;(async () => {
    for (const [name, fn] of sections.filter(([x]) => !process.env.ONLY || x.includes(process.env.ONLY))) {
      console.log('\n' + name)
      try { await fn() } catch (e) { check(name + ' ran without an exception', false, e && e.stack) }
    }
    finish()
  })()
}
