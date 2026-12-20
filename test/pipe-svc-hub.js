const { check, fakeTimers, sleep } = require('./pipe-helpers')
const { fakeIssuer, fakeRelay, fakePublicDns } = require('./pipe-svc-helpers')
const { section, CA, freshDir } = require('./pipe-svc')
const { runCommand } = require('../src/pipe/setup')
const S = require('../src/pipe/service')
const svc = require('../src/pipe/svc')

async function hub(o) {
  const x = o || {}
  const fake = fakeIssuer({ CA })
  if (x.days) fake.answers.push(async (req) => [200, Object.assign(await fake.ready(req.payload, { days: x.days }), { notAfter: Date.now() + x.days * 86400000 })])
  const relay = { deny: [] }
  const dns = fakePublicDns(() => fake.infoBody())
  const dir = freshDir('hub')
  const base = { issuerFetch: fake.fetch, WebSocket: fakeRelay(relay), publicDns: dns, caaWait: { everyMs: 1, timeoutMs: 20 }, sleep: async () => {}, signInWaitMs: 3000, random: () => 0 }
  const code = await runCommand('setup', ['--invite', 'abcdefghijklmnopqrst'], { dir, fresh: 'service', io: { out: () => {}, ask: async () => 'n' }, services: base, hub: async () => null })
  const T = fakeTimers(Date.now())
  const pushes = []
  const logs = []
  relay.deny = x.deny || []
  const p = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (m) => pushes.push(m), log: (l) => logs.push(l),
    services: Object.assign({}, base, { timers: T, search: async () => [], watchFirstMs: 365 * 86400000,
      lookup: (hn, op, cb) => (typeof op === 'function' ? op : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) }) })
  return { fake, relay, dns, dir, code, T, pushes, logs, p }
}
async function drive(T, step, fn, max) {
  for (let i = 0; i < (max || 200); i++) { if (fn && fn()) return true; await sleep(5); T.advance(step) }
  return fn ? !!fn() : true
}

section('the pass: refused once (a new pass, again), twice (message, hourly), then accepted', async () => {
  const h = await hub({ deny: ['pass', 'pass', null] })
  check('set up', h.code === 0)
  h.p.reload()
  await drive(h.T, 0, () => h.relay.sent.filter((m) => m.t === 'hello').length >= 4 && h.p.passProblem, 100)
  const passAsks = () => h.fake.reqs.filter((r) => r.op === 'pass').length
  check('after the first refusal: a new pass asked for at once, and a second sign-in', passAsks() === 1)
  check('after the second: the message, and no other pass asked for', h.p.passProblem === true && h.p.status().state === 'problem' && /tries again every hour/.test(h.p.status().problem) && passAsks() === 1)
  h.T.advance(59 * 60000)
  await sleep(30)
  const hellos = h.relay.sent.filter((m) => m.t === 'hello').length
  h.T.advance(60001)
  await drive(h.T, 0, () => h.p.client && h.p.client.state === 'online', 100)
  check('an hour later: signs in again with the pass it holds (fresh, so no new one asked)', h.relay.sent.filter((m) => m.t === 'hello').length === hellos + 1 && passAsks() === 1)
  check('accepted: the message goes, state on', h.p.status().state === 'on' && !h.p.passProblem)
  check('kind: plain when nothing special is said (on, and the pass refused)', h.p.status().service.kind === 'plain')
  const lastHello = h.relay.sent.filter((m) => m.t === 'hello').pop()
  check('every hello carried the pass held', lastHello.pass === svc.readPass(h.dir).pass)
  h.p.close()
})

section('the pass is renewed when under 4 days are left, at most once in 24 hours', async () => {
  const h = await hub()
  h.p.reload()
  const p = svc.readPass(h.dir)
  svc.savePass(h.dir, Object.assign({}, p, { passExp: h.T.now() + 3 * 86400000 }))
  check('due: asked', (await h.p.refreshPass(false)) === true && h.fake.reqs.filter((r) => r.op === 'pass').length === 1)
  svc.savePass(h.dir, Object.assign({}, p, { passExp: h.T.now() + 3 * 86400000 }))
  check('again within 24 hours: not asked', (await h.p.refreshPass(false)) === false && h.fake.reqs.filter((r) => r.op === 'pass').length === 1)
  h.T.advance(24 * 3600000 + 1)
  check('after 24 hours: asked', (await h.p.refreshPass(false)) === true)
  h.T.advance(24 * 3600000 + 1)
  svc.savePass(h.dir, Object.assign({}, p, { passExp: h.T.now() + 5 * 86400000 }))
  check('with 5 days left: not asked', (await h.p.refreshPass(false)) === false)
  h.p.close()
})

section('renewal through the issuer waits for a quiet time, polls, waits as told', async () => {
  const h = await hub()
  h.p.reload()
  h.p.phones.add({ destroy() {} })
  const n0 = h.fake.reqs.length
  h.fake.answers.push([202, { state: 'queued', retry: 30 }], [503, { error: 'busy', retry: 120 }])
  let done = null
  h.p.renewService().then((i) => { done = i }, (e) => { done = e })
  await drive(h.T, 20000, null, 90)
  check('a phone connected: nothing sent yet (30 minutes later)', h.fake.reqs.length === n0)
  h.p.phones.clear()
  h.p.lastPhoneAt = h.T.now()
  await drive(h.T, 20000, null, 27)
  check('the phone gone under 10 minutes ago: still nothing', h.fake.reqs.length === n0)
  await drive(h.T, 10000, () => done, 300)
  const ops = h.fake.reqs.slice(n0).map((r) => r.op).join()
  check('then cert, polled after 202, asked again after 503 busy, and renewed', done && done.serial && ops === 'cert,cert,cert', ops + ' ' + (done && done.message))
  check('a renewal with 90 days left says nothing to the user', !h.pushes.some((m) => m.tag === 'pipe-service') && h.p.status().problem === null)
  check('kind: plain for a renewal that says nothing', h.p.status().service.kind === 'plain')
  check('the new certificate is in use and known', h.p.certInfo.serial === done.serial && S.readState(h.dir).certs.some((c) => c.serial === done.serial))
  h.p.close()
})

section('a renewal with under 10 days left: no waiting for quiet, and the sentence with the date', async () => {
  const h = await hub({ days: 5 })
  h.p.reload()
  h.p.phones.add({ destroy() {} })
  h.fake.down = true
  h.p.renewService().catch(() => {})
  await drive(h.T, 1000, () => h.p.status().problem, 50)
  const st = h.p.status()
  check('asked at once although a phone is connected; told the date', /^Remote access works until .+\. The service that renews it can’t be reached right now; your PC keeps trying\.$/.test(st.problem || ''), st.problem)
  check('the notification says the same', h.pushes.some((m) => m.tag === 'pipe-service' && m.body === st.problem))
  check('kind: renewal', st.service.kind === 'renewal', st.service.kind)
  await drive(h.T, 0, () => h.p.client && h.p.client.state === 'online', 100)
  check('relayOn: signed in to the relay, so true (the state still says problem for the sentence)', h.p.status().service.relayOn === true && h.p.status().state === 'problem' && h.p.status().service.kind === 'renewal')
  h.p.close()
})

section('a renewal sentence while the relay refuses this PC: relayOn is false, and the state is not made to look on', async () => {
  const h = await hub({ days: 5, deny: ['version'] })
  h.p.reload()
  h.fake.down = true
  h.p.renewService().catch(() => {})
  await drive(h.T, 1000, () => h.p.status().service.kind === 'renewal' && h.p.client && h.p.client.state === 'denied', 100)
  const st = h.p.status()
  check('the sentence is the renewal one, the kind is renewal, the PC is not signed in to the relay', /^Remote access works until /.test(st.problem || '') && st.service.kind === 'renewal' && st.service.relayOn === false && st.state === 'problem', JSON.stringify([st.problem, st.service.kind, st.service.relayOn, st.state]))
  h.p.close()
})

section('the CAA watch: against /v1/info, a fresh fetch before any warning', async () => {
  const h = await hub()
  h.p.reload()
  let r = await h.p.watch.check()
  await sleep(20)
  check('right: no warning', r.caa.state === 'ok' && !h.pushes.some((m) => m.tag === 'pipe-caa'))
  const newCaa = { '@': ['0 issue "letsencrypt.org; validationmethods=dns-01; accounturi=https://ca.test/acct/10"', '0 issuewild "letsencrypt.org; validationmethods=dns-01; accounturi=https://ca.test/acct/10"'], relay: h.fake.infoBody().caa.relay }
  h.fake.info = Object.assign(h.fake.infoBody(), { caa: newCaa })
  const infos = h.fake.infos
  r = await h.p.watch.check()
  await drive(h.T, 0, () => h.fake.infos > infos, 50)
  await sleep(30)
  check('a changed list that public DNS matches: fetched again, logged, not warned', h.fake.infos === infos + 1 && !h.pushes.some((m) => m.tag === 'pipe-caa') && h.logs.some((l) => /list of CAA records changed/.test(l)))
  h.dns.wrong = true
  await h.p.watch.check()
  await sleep(50)
  check('public DNS differs from the fresh info too: the stage 1 warning', h.pushes.some((m) => m.tag === 'pipe-caa') && h.p.status().warning)
  h.dns.wrong = false
  h.fake.info = Object.assign(h.fake.infoBody(), { domain: 'evil.test' })
  await h.p.refreshInfo(true).catch(() => {})
  check('a daily fetch naming another domain: kept what it had, warned', S.readState(h.dir).service.info.domain === 'pipe.test' && /another domain or relay/.test(h.p.status().warning || '') && h.pushes.some((m) => m.tag === 'pipe-info'))
  check('kind: mismatch', h.p.status().service.kind === 'mismatch', h.p.status().service.kind)
  h.p.close()
})

section('blocked by the relay: the sentence in status', async () => {
  const h = await hub({ deny: ['blocked'] })
  h.p.reload()
  await drive(h.T, 0, () => h.p.client && h.p.client.state === 'denied', 100)
  check('the section 8 sentence with the abuse address', h.p.status().problem === svc.sentence('blocked'))
  check('kind: refused (the relay blocked this PC)', h.p.status().service.kind === 'refused')
  h.p.close()
})

const INVITE = 'abcdefghijklmnopqrst'
const WAITS = {
  ceiling: [429, { error: 'ceiling', retry: 3 * 86400 }], rate: [429, { error: 'rate', retry: 7200 }], 'order-failed': [502, { error: 'order-failed', retry: 3600 }],
  busy: [503, { error: 'busy', retry: 3600 }], 'ca-down': [503, { error: 'ca-down', retry: 7200 }], queued: [202, { state: 'queued', retry: 3600 }],
}

async function handed(first, o) {
  const x = o || {}
  const fake = fakeIssuer({ CA })
  for (const a of first) fake.answers.push(a)
  if (x.infoDown) fake.info = () => ({ status: 500, body: {} })
  const relay = { deny: [] }
  const dns = fakePublicDns(() => fake.infoBody())
  const dir = freshDir('handed')
  const lines = []
  const sleeps = []
  const base = { issuerFetch: fake.fetch, WebSocket: fakeRelay(relay), publicDns: dns, caaWait: { everyMs: 1, timeoutMs: 20 }, sleep: async (ms) => { sleeps.push(ms) }, signInWaitMs: 3000, random: () => 0 }
  const code = await runCommand('setup', ['--json'].concat(x.noInvite ? [] : ['--invite', INVITE]), { dir, fresh: 'service', io: { out: (l) => lines.push(l), ask: async () => 'n' }, services: base, hub: async () => null })
  let T = fakeTimers(Date.now())
  const pushes = []
  const logs = []
  const make = () => {
    T = fakeTimers(T.now())
    return new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (m) => pushes.push(m), log: (l) => logs.push(l),
      services: Object.assign({}, base, { timers: T, search: async () => [], watchFirstMs: 365 * 86400000,
        lookup: (hn, op, cb) => (typeof op === 'function' ? op : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) }) })
  }
  return { fake, relay, dir, code, lines, sleeps, pushes, logs, make, T: () => T, ops: () => fake.reqs.map((r) => r.op).join() }
}
async function run(h, fn, step, max) {
  for (let i = 0; i < (max || 400); i++) { if (fn()) return true; await sleep(3); h.T().advance(step || 60000) }
  return !!fn()
}
const svcSt = (dir) => S.readState(dir).service || {}
const hasCert = (dir) => !!S.readText(S.files(dir).cert)

section('a registration that waits is carried on by the Hub, for each kind of waiting answer', async () => {
  for (const [kind, a] of Object.entries(WAITS)) {
    const h = await handed([a, a])
    const done = JSON.parse(h.lines[h.lines.length - 1])
    check(kind + ': setup ends (exit 0) handing over', h.code === 0 && done.step === 'done' && done.ok === true && done.code === 'handed-over', h.lines.slice(-2).join(' | '))
    check(kind + ': no certificate yet, the code and the next ask kept', !hasCert(h.dir) && svcSt(h.dir).pendingInvite === INVITE && Number.isFinite(svcSt(h.dir).retryAt) && S.readConfig(h.dir).enabled === true)
    const p = h.make()
    p.reload()
    const want = kind === 'queued' ? svc.QUEUED : svc.sentence(kind, { at: 'registration', retryAt: svcSt(h.dir).retryAt })
    check(kind + ': status while waiting: the sentence, waiting, Remote access not working', p.status().problem === want && p.status().state === 'problem' && p.status().service.waiting === true && p.status().service.nextAskAt === svcSt(h.dir).retryAt, p.status().problem)
    check(kind + ': kind waiting', p.status().service.kind === 'waiting', p.status().service.kind)
    check(kind + ': askTimeInText ' + (kind === 'ceiling') + ' (only the places-taken sentence carries a time, and it is the time of the next ask)', p.status().service.askTimeInText === (kind === 'ceiling') && (kind !== 'ceiling' || p.status().problem.includes(new Date(p.status().service.nextAskAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))), String(p.status().service.askTimeInText))
    check(kind + ': the Hub does not ask before the time the answer gave', (await run(h, () => h.fake.reqs.length > 1, 60000, 50)) === false)
    await run(h, () => h.fake.reqs.length >= 2, 600000)
    await run(h, () => h.fake.reqs.length >= 3 || hasCert(h.dir), 600000)
    await run(h, () => p.client && p.client.state === 'online', 1000, 200)
    const ops = h.ops()
    const second = kind === 'queued' ? 'cert,cert' : 'register,register'
    check(kind + ': the Hub asked again as told (' + ops + ')', ops === 'register,' + second, ops)
    check(kind + ': the Hub’s register carried the kept invite', h.fake.reqs.filter((r) => r.op === 'register').every((r) => r.payload.invite === INVITE))
    check(kind + ': certificate checked and stored, pass stored, invite and retry gone', hasCert(h.dir) && !!svc.readPass(h.dir) && svcSt(h.dir).pendingInvite === undefined && svcSt(h.dir).retryAt === null && S.readState(h.dir).certs.length === 1)
    check(kind + ': signed in to the relay with the pass, Remote access on', p.status().state === 'on' && h.relay.sent.filter((m) => m.t === 'hello').pop().pass === svc.readPass(h.dir).pass && p.status().problem === null && p.status().service.waiting === false)
    const told = h.pushes.filter((m) => m.tag === 'pipe-service').map((m) => m.body)
    check(kind + ': told on the way and at the end, each once', told.length === 2 && (kind === 'ceiling' ? /^This week’s slots/.test(told[0]) : told[0] === want) && told[1] === svc.FINISHED, told.join(' | '))
    p.close()
  }
})

section('setup that cannot reach the service at all hands over too; the Hub fetches /v1/info first', async () => {
  const h = await handed([], { infoDown: true })
  const done = JSON.parse(h.lines[h.lines.length - 1])
  check('setup waited 1 and 5 minutes itself, then handed over', h.sleeps.join() === '60000,300000' && done.code === 'handed-over' && h.code === 0, h.sleeps.join() + ' ' + done.code)
  check('the config and the typed code are kept for the Hub', S.readConfig(h.dir).mode === 'service' && svcSt(h.dir).pendingInvite === INVITE && svcSt(h.dir).lastError.code === 'unreachable')
  h.fake.info = undefined
  const p = h.make()
  p.reload()
  await run(h, () => hasCert(h.dir), 120000)
  await run(h, () => p.client && p.client.state === 'online', 1000, 200)
  check('the Hub fetched /v1/info, registered with the code, and is on', h.ops() === 'register' && h.fake.reqs[0].payload.invite === INVITE && !!svcSt(h.dir).info && p.status().state === 'on')
  p.close()
})

section('a Hub restart at each step of a registration that waits loses nothing', async () => {
  const h = await handed([WAITS.ceiling, WAITS.busy, WAITS.queued])
  let p = h.make()
  p.reload()
  p.close()
  check('a Hub started and stopped before its first ask asked nothing', h.fake.reqs.length === 1)
  p = h.make()
  p.reload()
  await run(h, () => h.fake.reqs.length >= 2, 600000)
  await sleep(20)
  p.close()
  const r1 = svcSt(h.dir).retryAt
  check('after the Hub’s first ask (busy): the next ask kept for the next Hub', svcSt(h.dir).lastError.code === 'busy' && Number.isFinite(r1) && svcSt(h.dir).pendingInvite === INVITE)
  p = h.make()
  p.reload()
  await run(h, () => h.fake.reqs.length >= 3, 600000)
  await sleep(20)
  p.close()
  check('after the order was queued: registered, so the next Hub polls with cert', !!S.readConfig(h.dir).registeredAt && svcSt(h.dir).retryAt > r1 && svcSt(h.dir).lastError === null)
  p = h.make()
  p.reload()
  check('the new Hub shows the queued sentence', p.status().problem === svc.QUEUED)
  await run(h, () => hasCert(h.dir), 600000)
  await run(h, () => p.client && p.client.state === 'online', 1000, 200)
  check('then the certificate, without setup (' + h.ops() + ')', h.ops() === 'register,register,register,cert' && p.status().state === 'on')
  p.close()
  p = h.make()
  p.reload()
  await run(h, () => p.client && p.client.state === 'online', 1000, 200)
  check('a restart after the end: on, and nothing more asked', p.status().state === 'on' && h.fake.reqs.length === 4)
  p.close()
})

section('a final refusal while the Hub waits stops it with its sentence and keeps nothing to ask again', async () => {
  for (const [err, status] of [['invite-bad', 403], ['closed', 403], ['blocked', 403], ['invite-needed', 403]]) {
    const h = await handed([WAITS.ceiling, [status, { error: err }]])
    const p = h.make()
    p.reload()
    await run(h, () => h.fake.reqs.length >= 2, 600000)
    await sleep(20)
    const st = svcSt(h.dir)
    check(err + ': the sentence of section 8 in status and in the notification', p.status().problem === svc.sentence(err) && h.pushes.some((m) => m.body === svc.sentence(err)), p.status().problem)
    check(err + ': nothing kept that asks again', st.retryAt === null && st.stopped === err && p.status().service.waiting === false && (err !== 'invite-bad' || st.pendingInvite === undefined))
    check(err + ': kind refused', p.status().service.kind === 'refused', p.status().service.kind)
    await run(h, () => false, 3600000, 200)
    p.close()
    const q = h.make()
    q.reload()
    await run(h, () => false, 3600000, 50)
    check(err + ': no ask more, also after a week and a restart', h.fake.reqs.length === 2)
    q.close()
  }
})

section('the Hub does not carry on a registration of a switch left unfinished', async () => {
  const h = await handed([WAITS.ceiling])
  const fs = require('fs')
  const path = require('path')
  fs.mkdirSync(path.join(h.dir, 'previous-own'), { recursive: true })
  fs.writeFileSync(path.join(h.dir, 'previous-own', 'unfinished'), '{"files":[],"enabled":false}')
  const p = h.make()
  p.reload()
  check('nothing asked (pipe:setup undoes or finishes the switch)', (await run(h, () => h.fake.reqs.length > 1, 3600000, 200)) === false)
  p.close()
})

section('the limit-bytes notice: its sentence once, until the UTC day ends', async () => {
  const h = await hub()
  h.p.reload()
  await drive(h.T, 0, () => h.p.client && h.p.client.state === 'online', 100)
  check('before: no notice, and no allowance mark', h.p.status().notice === null && h.p.status().limitNotice === false)
  h.p.client.mono = () => h.T.now()
  const say = () => h.relay.socks[h.relay.socks.length - 1].emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: 'limit-bytes' })), false)
  const end = svc.nextUtcDay(h.T.now() + 3 * 3600000)
  h.T.advance(end - h.T.now() - 2 * 3600000)
  say()
  await sleep(20)
  const text = svc.sentence('limit-bytes', { now: h.T.now() })
  check('the status carries a mark that the notice is the day\'s allowance, so the web app never guesses from words', h.p.status().limitNotice === true)
  check('the sentence of section 8 in status()', h.p.status().notice === text && /^Today’s data allowance for Remote access is used up\. It starts again at .+\.$/.test(text), h.p.status().notice)
  check('the notification says the same', h.pushes.filter((m) => m.tag === 'pipe-limit').length === 1 && h.pushes.find((m) => m.tag === 'pipe-limit').body === text)
  h.T.advance(20000)
  say()
  await sleep(20)
  check('a second notice the same day: no second notification', h.pushes.filter((m) => m.tag === 'pipe-limit').length === 1 && h.p.status().notice === text)
  let changed = 0
  let told = 'none'
  h.p.on('change', (s) => { changed++; told = s.notice })
  h.T.advance(end - h.T.now() - 1)
  check('a moment before 00:00 UTC: still there', h.p.status().notice === text)
  changed = 0
  h.T.advance(2)
  check('at 00:00 UTC: gone, and the change is told (a status without it), the mark with it', h.p.status().notice === null && h.p.status().limitNotice === false && changed >= 1 && told === null)
  h.T.advance(20000)
  say()
  await sleep(20)
  check('a notice on the next day: told again, once', h.pushes.filter((m) => m.tag === 'pipe-limit').length === 2 && h.p.status().notice !== null)
  h.p.close()
})
