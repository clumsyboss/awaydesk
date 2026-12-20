const fs = require('fs')
const path = require('path')
const acme = require('acme-client')
const { check, finish, fakeTimers, sleep } = require('./pipe-helpers')
const { fakeIssuer, testCa, fakeRelay, fakePublicDns } = require('./pipe-svc-helpers')
const { runCommand } = require('../src/pipe/setup')
const S = require('../src/pipe/service')
const svc = require('../src/pipe/svc')
const { PipeApps } = require('../src/pipe-apps')
const { labelHash } = require('../src/pipe/identity')

const HOME = process.env.CLAUDE_HUB_HOME
const CA = testCa()
process.on('exit', () => CA.cleanup())
const DAY = 86400000
const DOMAIN = 'pipe.test'
const APPS = 'pages.test'
let n = 0
const freshDir = (name) => path.join(HOME, 'appsdomain-' + name + '-' + (++n))

function withApps(fake, apps) {
  const base = fake.plainInfo || (fake.plainInfo = fake.infoBody)
  fake.infoBody = () => {
    const i = JSON.parse(JSON.stringify(base()))
    if (apps) { i.caa.apps = i.caa['@'].slice(); i.appsDomain = apps }
    return i
  }
}

function world(o) {
  const x = o || {}
  const fake = fakeIssuer({ CA })
  if (x.offer !== false) withApps(fake, x.apps || APPS)
  const relay = { deny: [], appsDomain: x.relayApps === undefined ? APPS : x.relayApps }
  const base = { issuerFetch: fake.fetch, WebSocket: fakeRelay(relay), publicDns: fakePublicDns(() => fake.infoBody()), caaWait: { everyMs: 1, timeoutMs: 20 }, sleep: async () => {}, signInWaitMs: 3000, random: () => 0 }
  return { fake, relay, base }
}
const setup = (dir, base, out) => runCommand('setup', ['--invite', 'abcdefghijklmnopqrst'], { dir, fresh: 'service', io: { out: (s) => out.push(s), ask: async () => 'n' }, services: base, hub: async () => null })
const namesOf = (dir) => require('../src/pipe/issuer').certInfo(fs.readFileSync(path.join(dir, 'tls-cert.pem'), 'utf8')).names
const stateOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))
const csrNames = (req) => acme.crypto.readCsrDomains(req.payload.csr).altNames

async function running(dir, w, o) {
  const x = o || {}
  const T = fakeTimers(Date.now())
  const logs = []
  const p = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: () => {}, log: (l) => logs.push(l), apps: x.apps,
    services: Object.assign({}, w.base, { timers: T, search: x.search || (async () => []), watchFirstMs: 365 * DAY, random: x.random || (() => 0.5),
      lookup: (h, op, cb) => (typeof op === 'function' ? op : cb)(Object.assign(new Error('x'), { code: 'ENOTFOUND' })) }) })
  p.reload()
  await signedIn(p)
  return { p, T, logs }
}
async function signedIn(p) {
  for (let i = 0; i < 100 && !(p.client && p.client.session); i++) await sleep(5)
  return !!(p.client && p.client.session)
}
async function renewed(p) {
  const r = await p.renewService()
  await signedIn(p)
  return r
}

async function main() {
  console.log('svc: the second domain read from /v1/info')
  const info = (apps, caaApps) => ({ v: 1, domain: DOMAIN, caa: Object.assign({ '@': ['0 issue "a"'], relay: ['0 issue "b"'] }, caaApps === undefined ? { apps: ['0 issue "a"'] } : caaApps === null ? {} : { apps: caaApps }), appsDomain: apps })
  check('a lower-case host name with its CAA list is the second domain', svc.appsDomainOf(info(APPS), DOMAIN) === APPS && svc.appsDomainOf(info('a-b.pages.example'), DOMAIN) === 'a-b.pages.example')
  check('none when info names none, or no info at all', svc.appsDomainOf(info(undefined), DOMAIN) === null && svc.appsDomainOf(null, DOMAIN) === null && svc.appsDomainOf({}, DOMAIN) === null)
  check('none without caa.apps, or with an empty or odd one', svc.appsDomainOf(info(APPS, null), DOMAIN) === null && svc.appsDomainOf(info(APPS, []), DOMAIN) === null && svc.appsDomainOf(info(APPS, [5]), DOMAIN) === null && svc.appsDomainOf(info(APPS, 'x'), DOMAIN) === null)
  check('none beside it under one parent (two names under one example.com)', svc.appsDomainOf(info('pages.example.com'), 'pipe.example.com') === null && svc.appsDomainOf(info('pages.example.net'), 'pipe.example.com') === 'pages.example.net')
  check('none when it is the service domain, under it or above it', svc.appsDomainOf(info(DOMAIN), DOMAIN) === null && svc.appsDomainOf(info('x.' + DOMAIN), DOMAIN) === null && svc.appsDomainOf(info('test'), DOMAIN) === null && svc.appsDomainOf(info(DOMAIN), 'a.' + DOMAIN) === null)
  check('none for a name that is not a lower-case host name', ['Pages.test', 'pages.test.', '.pages.test', 'pages..test', '1.2.3.4', 'pages', 'pa ges.test', '-a.test', 'a-.test', 'x'.repeat(64) + '.test', 5, null].every((a) => svc.appsDomainOf(info(a), DOMAIN) === null))
  check('the infoShape of section 4 still takes an info with the two extra fields', !!svc.infoShape(Object.assign(info(APPS), { relay: 'wss://relay.' + DOMAIN, registration: 'invite', passKeys: [] })))

  console.log('svc: the names asked for and the CAA compared')
  const pcid = 'abcdefghijklmnopqrst'
  check('certNames: one name, or the second domain\'s after it', svc.certNames(pcid, DOMAIN, null).join() === '*.' + pcid + '.' + DOMAIN && svc.certNames(pcid, DOMAIN, APPS).join() === '*.' + pcid + '.' + DOMAIN + ',*.' + pcid + '.' + APPS)
  const plain = svc.caaWantFromInfo(DOMAIN, pcid, info(undefined))
  const both = svc.caaWantFromInfo(DOMAIN, pcid, info(APPS))
  check('CAA without a second domain: the same names as before', Object.keys(plain).sort().join() === [DOMAIN, 'relay.' + DOMAIN, pcid + '.' + DOMAIN, '*.' + pcid + '.' + DOMAIN].sort().join())
  check('CAA with it: the same names, the second domain\'s CAA is left to the operator (review AP4 finding 1)', JSON.stringify(both) === JSON.stringify(plain))

  console.log('svc: the CSR and the certificate with two names')
  const key = String(await acme.crypto.createPrivateEcdsaKey())
  const two = svc.certNames(pcid, DOMAIN, APPS)
  const csr2 = await svc.makeCsr(key, two)
  check('makeCsr takes a list and keeps its order; a single name as before', acme.crypto.readCsrDomains(csr2).altNames.join() === two.join() && acme.crypto.readCsrDomains(await svc.makeCsr(key, two[0])).altNames.join() === two[0])
  const leafBoth = CA.signCsr(csr2, [two[1], two[0]])
  check('checkLeaf: the two names in any order pass', svc.checkLeaf(leafBoth, key, two).names.length === 2)
  const refused = (fn) => { try { fn(); return false } catch (e) { return e.code === 'cert-bad' } }
  check('checkLeaf: a certificate missing one, or with one more, is refused', refused(() => svc.checkLeaf(CA.signCsr(csr2, [two[0]]), key, two)) && refused(() => svc.checkLeaf(leafBoth, key, [two[0]])) && refused(() => svc.checkLeaf(CA.signCsr(csr2, [two[0], two[1], '*.other.' + APPS]), key, two)))
  check('checkLeaf: one name passed as a string still works', svc.checkLeaf(CA.signCsr(csr2, [two[0]]), key, two[0]).names[0] === two[0])

  console.log('pipe-apps: names under the second domain')
  {
    const hub = 'aaaaaaaaaaaaaaaaaaaaaaaaaa.' + pcid + '.' + DOMAIN
    let i = 0
    const labels = ['bbbbbbbbbbbbbbbbbbbbbbbbbb', 'cccccccccccccccccccccccccc', 'dddddddddddddddddddddddddd']
    const removed = []
    const sent = []
    const apps = new PipeApps({ hubName: () => hub, newLabel: () => labels[i++], onRemove: (nm) => removed.push(nm) })
    apps.client = () => ({ appsLimit: () => 8, setApps: async (h, o) => { sent.push({ h: h.slice(), send: !(o && o.send === false) }); return true } })
    const a = await apps.add()
    check('with no second domain in use: `<label>.<pcid>.<domain>` as before', a.ok && a.name === labels[0] + '.' + pcid + '.' + DOMAIN)
    apps.appsDomain = () => APPS
    const b = await apps.add()
    check('with one in use: `<label>.<pcid>.<apps domain>`, told to the relay by its label\'s hash as before', b.ok && b.name === labels[1] + '.' + pcid + '.' + APPS && sent[sent.length - 1].h.includes(labelHash(labels[1])) && apps.has(b.name))
    const gone = apps.keepUnder('.' + pcid + '.' + APPS)
    check('keepUnder: a name under the other address is removed, its connections and share told, the relay sent the rest', gone === 1 && !apps.has(a.name) && apps.has(b.name) && removed.join() === a.name && sent[sent.length - 1].send && sent[sent.length - 1].h.join() === labelHash(labels[1]))
    check('keepUnder: nothing to remove changes nothing', apps.keepUnder('.' + pcid + '.' + APPS) === 0 && removed.length === 1)
    apps.appsDomain = () => null
    check('back to the Hub\'s own address: the name under the second domain goes', apps.keepUnder('.' + pcid + '.' + DOMAIN) === 1 && apps.list().length === 0)
  }

  console.log('setup: a new PC asks for one name even when a second domain is offered')
  const w = world()
  const dir = freshDir('main')
  const out = []
  const code = await setup(dir, w.base, out)
  const regs = w.fake.reqs.filter((r) => r.op === 'register')
  check('setup finished, its certificate names the service domain only', code === 0 && namesOf(dir).length === 1 && regs.length === 1 && csrNames(regs[0]).length === 1, out.slice(-3).join(' | '))

  console.log('the running service: off until the issuer, the relay and the certificate agree')
  {
    const { p, T, logs } = await running(dir, w, { random: () => 0.5 })
    const id = p.identity.pcid
    check('signed in to the relay, which says it routes the second domain', !!(p.client && p.client.session) && p.client.session.appsDomain === APPS)
    check('the certificate lacks the second domain: not in use, status says so', p.appsInUse() === null && p.status().pagesSeparate === false)
    check('the issuer offers it: the next renewal asks for both names', p.askNames().join() === svc.certNames(id, DOMAIN, APPS).join())
    const ri = p.renewInfo()
    const at = stateOf(dir).service.appsAskAt
    check('the renewal is planned early, at a time drawn within 7 days, and kept', Number.isFinite(at) && at > T.now() && at <= T.now() + 7 * DAY && Math.abs(at - (T.now() + 3.5 * DAY)) < 1000 && ri.renewAt === at && ri.renewAt < p.certInfo.renewAt && p.renewInfo().renewAt === at)
    check('the watch looks for certificates under the second domain too', p.watch.o.names().join() === id + '.' + DOMAIN + ',' + id + '.' + APPS)
    const before = w.fake.reqs.length
    await renewed(p)
    const ask = w.fake.reqs.slice(before).filter((r) => r.op === 'cert')
    check('the early renewal asked for exactly the two names, in order', ask.length === 1 && csrNames(ask[0]).join() === svc.certNames(id, DOMAIN, APPS).join())
    check('the certificate now names both; the early time is gone; the renewal plans by the certificate again', namesOf(dir).length === 2 && stateOf(dir).service.appsAskAt === undefined && p.renewInfo().renewAt === p.certInfo.renewAt)
    check('all three agree: in use, status says so, logged without the name', p.appsInUse() === APPS && p.status().pagesSeparate === true && logs.some((l) => /second domain/.test(l)) && !logs.some((l) => l.includes(APPS) || l.includes(id)), [p.appsInUse(), p.status().pagesSeparate, logs.filter((l) => l.includes(APPS) || l.includes(id) || /second/.test(l)).join(' / ')].join(' | '))
    p.client.session.appsDomain = null
    check('the relay routes no second domain: not in use', p.appsInUse() === null)
    p.client.session.appsDomain = 'other.test'
    check('the relay names another one: not in use', p.appsInUse() === null)
    p.client.session.appsDomain = APPS
    w.fake.info = null
    withApps(w.fake, null)
    await p.refreshInfo(true)
    check('the issuer offers none any more: not in use, one name asked, the certificate with two waits for its usual renewal', p.appsInUse() === null && p.askNames().length === 1 && p.renewInfo().renewAt === p.certInfo.renewAt && logs.some((l) => /no longer offers/.test(l)))
    withApps(w.fake, APPS)
    await p.refreshInfo(true)
    check('offered again: in use again', p.appsInUse() === APPS)
    p.close()
  }

  console.log('the running service: a renewal never waits on the second domain')
  for (const [what, answer] of [['the week\'s budget is full (ceiling)', [429, { error: 'ceiling', retry: 3600 }]], ['the order failed (order-failed)', [502, { error: 'order-failed', retry: 600 }]], ['the CSR is refused (csr-bad)', [400, { error: 'csr-bad' }]]]) {
    const wx = world()
    const d = freshDir('held')
    await setup(d, wx.base, [])
    const { p, T } = await running(d, wx)
    const id = p.identity.pcid
    wx.fake.answers.push(answer)
    let r = await renewed(p)
    const st = stateOf(d).service
    check(what + ', early: nothing more asked, the second domain held for 7 days, one name the plan', r === null && wx.fake.reqs.filter((q) => q.op === 'cert').length === 1 && st.appsHeldUntil >= T.now() + 7 * DAY - 1000 && st.appsAskAt === undefined && p.askNames().length === 1 && p.renewInfo().renewAt === st.appsHeldUntil)
    p.setService((x) => { delete x.appsHeldUntil })
    p.certInfo = Object.assign({}, p.certInfo, { renewAt: T.now() - 1000 })
    wx.fake.answers.push(answer)
    const n0 = wx.fake.reqs.length
    r = await renewed(p)
    const asks = wx.fake.reqs.slice(n0).filter((q) => q.op === 'cert')
    check(what + ', due: asked again at once for one name, and renewed', !!r && asks.length === 2 && csrNames(asks[0]).length === 2 && csrNames(asks[1]).join() === '*.' + id + '.' + DOMAIN && namesOf(d).length === 1, [!!r, asks.length, asks.map((q) => csrNames(q).length).join('+'), namesOf(d).length].join(' '))
    p.close()
  }

  console.log('the running service: close to the end of a certificate, one name')
  {
    const wx = world()
    const d = freshDir('late')
    await setup(d, wx.base, [])
    const { p, T } = await running(d, wx)
    T.advance(p.certInfo.notAfter - T.now() - 9 * DAY)
    check('under 10 days left: one name asked, nothing early', p.askNames().length === 1 && p.renewInfo().renewAt === p.certInfo.renewAt)
    p.close()
  }

  console.log('the running service: times kept across a clock set back')
  {
    const wx = world()
    const d = freshDir('clock')
    await setup(d, wx.base, [])
    const { p, T } = await running(d, wx)
    p.setService((x) => { x.appsHeldUntil = T.now() + 30 * DAY })
    check('a hold further away than 7 days counts as over: both names asked', p.askNames().length === 2)
    p.setService((x) => { delete x.appsHeldUntil; x.appsAskAt = T.now() + 30 * DAY })
    const at = p.renewInfo().renewAt
    check('an early time further away than 7 days is drawn again within 7 days', at <= T.now() + 7 * DAY && stateOf(d).service.appsAskAt === at)
    p.close()
  }

  console.log('the running service: app names follow the address in use')
  {
    const wx = world()
    const d = freshDir('names')
    await setup(d, wx.base, [])
    const hubApps = new PipeApps({ hubName: () => 'x', onRemove: () => {} })
    const { p } = await running(d, wx, { apps: hubApps })
    const id = p.identity.pcid
    hubApps.live.set('eeeeeeeeeeeeeeeeeeeeeeeeee.' + id + '.' + DOMAIN, labelHash('eeeeeeeeeeeeeeeeeeeeeeeeee'))
    await renewed(p)
    check('the service gives the app names its second domain once all three agree', hubApps.appsDomain() === APPS)
    check('after the certificate with both names: a name under the Hub\'s own address is removed', hubApps.list().length === 0)
    hubApps.live.set('ffffffffffffffffffffffffff.' + id + '.' + APPS, labelHash('ffffffffffffffffffffffffff'))
    wx.relay.appsDomain = null
    p.restartClient()
    await signedIn(p)
    check('the relay signed in again without the second domain: the name under it is removed, new names use the Hub\'s address', !!(p.client && p.client.session) && hubApps.list().length === 0 && hubApps.appsDomain() === null)
    p.close()
  }

  console.log('the running service: the issuer never offered one')
  {
    const wx = world({ offer: false })
    const d = freshDir('never')
    await setup(d, wx.base, [])
    const { p } = await running(d, wx)
    check('one name, nothing early, not in use, the watch looks under the service domain only', p.askNames().length === 1 && p.renewInfo().renewAt === p.certInfo.renewAt && p.appsInUse() === null && p.watch.o.names().length === 1 && stateOf(d).service.appsAskAt === undefined)
    p.close()
  }

  console.log('setup and the watch: the second domain\'s CAA is the operator\'s, never a reason to stop')
  {
    const wx = world()
    const asked = []
    wx.base.publicDns.caa = async (name) => {
      asked.push(name)
      const i = wx.fake.infoBody()
      const { parseCaa } = require('../src/pipe/caa')
      const list = name === i.domain ? i.caa['@'] : name === 'relay.' + i.domain ? i.caa.relay : name === i.appsDomain ? ['0 issue "other-ca.example"'] : []
      return [list.map(parseCaa), list.map(parseCaa)]
    }
    const o = []
    const d = freshDir('caa')
    const c = await setup(d, wx.base, o)
    check('a wrong CAA set at the second domain\'s apex: setup finishes, and never looked there', c === 0 && !asked.some((nm) => nm === APPS || nm.endsWith('.' + APPS)), o.slice(-2).join(' | '))
    const { p } = await running(d, wx)
    const r = await p.caaCheck()()
    check('... nor does the running Hub\'s CAA check: all well', !!(r.ok || r.clean) && !asked.some((nm) => nm === APPS || nm.endsWith('.' + APPS)))
    p.close()
  }

  console.log('setup run again on a PC whose certificate names the second domain')
  {
    const wx = world()
    const d = freshDir('again')
    await setup(d, wx.base, [])
    const { p } = await running(d, wx)
    await renewed(p)
    p.close()
    check('the certificate names both', namesOf(d).length === 2)
    const n0 = wx.fake.reqs.length
    const o = []
    const c = await setup(d, wx.base, o)
    const asks = wx.fake.reqs.slice(n0).filter((q) => q.op === 'cert' || q.op === 'register')
    check('setup asks for the same two names again and keeps the certificate', c === 0 && asks.length >= 1 && asks.every((q) => csrNames(q).length === 2) && namesOf(d).length === 2, o.slice(-2).join(' | '))
    const setupLib = require('../src/pipe/setup-service')
    const key = fs.readFileSync(path.join(d, 'tls-key.pem'), 'utf8')
    const pcid = namesOf(d)[0].split('.')[1]
    check('the certificate with two names is offered as proof (check 11) when the issuer has lost the PC', !!setupLib.heldProof(d, '*.' + pcid + '.' + DOMAIN, key))
  }

  console.log('the watch: a failed lookup under the second domain never hides the first')
  {
    const { Watch } = require('../src/pipe/watch')
    const results = []
    const wt = new Watch({ name: 'a', names: () => ['a', 'b'], search: async (nm) => { if (nm === 'b') throw new Error('down'); return [] }, known: () => ({}), onResult: (r) => results.push(r) })
    await wt.check()
    const wt2 = new Watch({ name: 'a', names: () => ['a', 'b'], search: async (nm) => { if (nm === 'a') throw new Error('down'); return [] }, known: () => ({}), onResult: (r) => results.push(r) })
    await wt2.check()
    check('the second name failing: the look is ok; the first failing: it fails', results.length === 2 && results[0].ok === true && results[1].ok === false)
  }

  finish()
}

main().catch((e) => { console.error(e); process.exit(1) })
