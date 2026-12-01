const fs = require('fs')
const path = require('path')
const { check } = require('./pipe-helpers')
const { fakeIssuer, fakeRelay, fakePublicDns } = require('./pipe-svc-helpers')
const { section, CA, freshDir } = require('./pipe-svc')
const { runCommand } = require('../src/pipe/setup')
const S = require('../src/pipe/service')
const svc = require('../src/pipe/svc')
const { ensureIdentity } = require('../src/pipe/identity')

function world(o) {
  const x = o || {}
  const fake = x.fake || fakeIssuer({ CA, registration: x.registration })
  const relay = x.relay || { deny: [] }
  const out = []
  const answers = x.answers || []
  const hubCalls = []
  const sleeps = []
  const clock = { t: Date.now() }
  const services = Object.assign({ issuerFetch: fake.fetch, WebSocket: fakeRelay(relay), publicDns: fakePublicDns(() => fake.infoBody()), caaWait: { everyMs: 1, timeoutMs: 20 },
    sleep: async (ms) => { sleeps.push(ms); clock.t += ms }, now: () => clock.t, signInWaitMs: 3000, random: () => 0 }, x.services || {})
  const ctx = { dir: x.dir || freshDir('setup'), fresh: 'service', io: { out: (s) => out.push(s), ask: async (q) => { out.push(q); return answers.shift() }, askHidden: async () => answers.shift() },
    services, hub: async (a) => { hubCalls.push(a); return null } }
  const run = (args) => runCommand(args[0], args.slice(1), ctx)
  return { fake, relay, out, answers, hubCalls, sleeps, services, ctx, run, dir: ctx.dir }
}
const exists = (dir, f) => fs.existsSync(path.join(dir, f))
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8') } catch { return null } }
const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir).filter((f) => !fs.statSync(path.join(dir, f)).isDirectory()).sort().map((f) => [f, read(dir, f)]))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

section('pipe:setup on a fresh PC: service mode, nothing to type but the invite', async () => {
  const w = world()
  const code = await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  check('runs to the end', code === 0, w.out.slice(-3).join(' | '))
  const c = S.readConfig(w.dir)
  const id = JSON.parse(read(w.dir, 'identity.json'))
  check('config: the fields of section 8, no acme, no dns', c.mode === 'service' && c.enabled === true && c.issuer === 'https://issuer.pipe.test' && c.domain === 'pipe.test' && c.relay === 'wss://relay.pipe.test' && c.relayHost === 'relay.pipe.test' && /^[a-z2-7]{26}$/.test(c.label) && c.host === c.label + '.' + id.pcid + '.pipe.test' && Number.isInteger(c.registeredAt) && !('acme' in c) && !('dns' in c))
  check('files: identity, TLS key and certificate, pass; never dns-token or acme-account.pem', ['identity.json', 'tls-key.pem', 'tls-cert.pem', 'pass.json', 'state.json'].every((f) => exists(w.dir, f)) && !exists(w.dir, 'dns-token') && !exists(w.dir, 'acme-account.pem'))
  const reg = w.fake.reqs.find((r) => r.op === 'register')
  check('register sent the invite and a CSR, signed', reg && reg.payload.invite === 'abcdefghijklmnopqrst' && /BEGIN CERTIFICATE REQUEST/.test(reg.payload.csr) && reg.sigOk)
  const st = S.readState(w.dir)
  check('state.json service: info, lastAsk, no pendingInvite, no error', st.service.info && st.service.info.domain === 'pipe.test' && Number.isInteger(st.service.lastAsk) && !('pendingInvite' in st.service) && st.service.lastError === null)
  check('the certificate is recorded as known', st.certs.length === 1)
  const hello = w.relay.sent.find((m) => m.t === 'hello')
  check('the relay sign-in carried the pass', hello && hello.pass === svc.readPass(w.dir).pass && hello.passSig === svc.readPass(w.dir).passSig && !hello.enrol)
  check('the running Hub was told', w.hubCalls.includes('reload'))
  const before = { id: read(w.dir, 'identity.json'), key: read(w.dir, 'tls-key.pem'), label: c.label }
  const n = w.fake.reqs.length
  check('run again: fine', (await w.run(['setup'])) === 0, w.out.slice(-2).join(' | '))
  const again = w.fake.reqs.slice(n)
  check('run again: same identity, key and label; asks with cert and its CSR, not register', read(w.dir, 'identity.json') === before.id && read(w.dir, 'tls-key.pem') === before.key && S.readConfig(w.dir).label === before.label && again.length === 1 && again[0].op === 'cert' && /BEGIN CERTIFICATE REQUEST/.test(again[0].payload.csr))
  check('run again: the same certificate is not recorded twice', S.readState(w.dir).certs.length === 1)
  const n2 = w.fake.reqs.length
  check('--service on a PC already in service mode: no new identity, no switch', (await w.run(['setup', '--service'])) === 0 && read(w.dir, 'identity.json') === before.id && !exists(w.dir, 'previous-service') && w.fake.reqs.slice(n2).every((r) => r.op === 'cert'))
})

section('pipe:setup asks for the code only when /v1/info says invite', async () => {
  const w = world({ answers: ['typedcodetypedcode22'] })
  check('asked, then used', (await w.run(['setup'])) === 0 && w.out.some((s) => /invite code/.test(s)) && w.fake.reqs.find((r) => r.op === 'register').payload.invite === 'typedcodetypedcode22')
  const o = world({ registration: 'open' })
  check('open mode: nothing asked, no invite sent', (await o.run(['setup'])) === 0 && !o.out.some((s) => /invite code/.test(s)) && !('invite' in o.fake.reqs.find((r) => r.op === 'register').payload))
  const e = world({ answers: [''] })
  check('no code typed: invite-needed, said', (await e.run(['setup'])) === 1 && e.out.includes(svc.sentence('invite-needed')) && e.fake.reqs.length === 0)
})

section('pipe:setup --json: one JSON line per step', async () => {
  const w = world()
  const code = await w.run(['setup', '--json', '--invite', 'abcdefghijklmnopqrst'])
  const lines = w.out.map((s) => { try { return JSON.parse(s) } catch { return null } })
  check('exit 0, every line is JSON with step, ok, code, text', code === 0 && lines.every((l) => l && typeof l.step === 'string' && typeof l.ok === 'boolean' && 'code' in l && typeof l.text === 'string'), w.out.join('\n'))
  check('the steps in order, ending with done', lines.map((l) => l.step).filter((s) => ['identity', 'key', 'info', 'register', 'cert', 'caa', 'relay', 'on', 'done'].includes(s)).join() === 'identity,key,info,register,cert,caa,relay,on,done')
  const j = world()
  const c2 = await j.run(['setup', '--json'])
  const last = JSON.parse(j.out[j.out.length - 1])
  check('--json with no code: nothing asked, a done line with invite-needed and its sentence', c2 === 1 && last.step === 'done' && last.ok === false && last.code === 'invite-needed' && last.text === svc.sentence('invite-needed') && !j.out.some((s) => /Your invite code/.test(s)))
  const own = world({ dir: freshDir('jsonown') })
  fs.mkdirSync(own.dir, { recursive: true })
  fs.writeFileSync(path.join(own.dir, 'dns-token'), 'x')
  const c3 = await own.run(['setup', '--json'])
  check('--json on an own-mode PC: refused with code own-json, nothing asked', c3 === 1 && JSON.parse(own.out[own.out.length - 1]).code === 'own-json' && own.fake.reqs.length === 0)
})

section('a registration that waits is polled with cert', async () => {
  const w = world()
  w.fake.answers.push([202, { state: 'queued', retry: 90 }], [202, { state: 'working', retry: 120 }])
  const code = await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  const ops = w.fake.reqs.map((r) => r.op).join()
  check('register, then cert, cert as told', code === 0 && ops === 'register,cert,cert', ops)
  check('waited the seconds the answers said (a retry above 60 is obeyed, even inside the first 3 minutes)', w.sleeps.slice(0, 2).join() === '90000,120000')
  check('the polls carry the same CSR', w.fake.reqs[1].payload.csr === w.fake.reqs[0].payload.csr && w.fake.reqs[2].payload.csr === w.fake.reqs[0].payload.csr)
})

section('the wait for the certificate: one line, asks 10 s apart for 3 minutes, then a minute apart', async () => {
  const WAIT = 'Getting this PC’s certificate. This process may take a few minutes.'
  const queue = (w, n, retry) => { for (let i = 0; i < n; i++) w.fake.answers.push([202, { state: i % 2 ? 'working' : 'queued', retry }]) }
  const w = world()
  queue(w, 22, 60)
  const code = await w.run(['setup', '--json', '--invite', 'abcdefghijklmnopqrst'])
  check('22 queued/working answers, then the certificate: exit 0', code === 0 && w.fake.reqs.filter((r) => r.op === 'cert').length === 22, w.out.slice(-2).join(' | '))
  check('the asks: 10 s apart for the first 3 minutes (18 asks), then 60 s apart', w.sleeps.slice(0, 22).join() === Array(18).fill(10000).concat(Array(4).fill(60000)).join(), w.sleeps.join())
  check('at most 18 asks sooner than a minute', w.sleeps.filter((ms) => ms < 60000).length === 18 && w.sleeps.every((ms) => ms >= 10000))
  const lines = w.out.map((l) => JSON.parse(l))
  const waits = lines.filter((l) => l.step === 'wait')
  check('--json: the wait line is there exactly once, with the state of the first answer, ok', waits.length === 1 && waits[0].text === WAIT && waits[0].ok === true && waits[0].code === 'queued', JSON.stringify(waits))
  check('--json: no "Asking the Awaydesk (beta) service..." and no "asking again in N s" lines', !lines.some((l) => /Asking the Awaydesk \(beta\) service|asking again in|The service is getting/.test(l.text)))
  const steps = lines.map((l) => l.step)
  check('--json: register, the one wait line, then cert, with nothing in between', steps.join() === 'identity,key,info,register,wait,cert,caa,relay,on,done', steps.join())
  check('the step names and states the program reads are unchanged: every line still {step, ok, code, text}', lines.every((l) => Object.keys(l).join() === 'step,ok,code,text'))
  const p = world()
  queue(p, 5, 30)
  await p.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  check('plain terminal: the line once, the earlier lines as before, none of the old ones', p.out.filter((l) => l === WAIT).length === 1 && p.out.includes('Registering this PC with the Awaydesk (beta) service…') && !p.out.some((l) => /Asking the Awaydesk \(beta\) service|asking again in|The service is getting/.test(l)), p.out.join(' | '))
  check('plain terminal: the wait line comes straight after the registration line', p.out.indexOf(WAIT) === p.out.indexOf('Registering this PC with the Awaydesk (beta) service…') + 1)
  const c0 = world()
  queue(c0, 4, 60)
  c0.fake.answers.splice(1, 0, [202, { state: 'queued', retry: 120 }])
  await c0.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  check('a retry above 60 in the middle is obeyed (120 s), the others are 10 s; the 120 s counts toward the 3 minutes', c0.sleeps.slice(0, 5).join() === '10000,120000,10000,10000,10000', c0.sleeps.join())
  const s = world()
  s.fake.answers.push([202, { state: 'queued', retry: 61 }], [202, { state: 'queued', retry: 60 }], [202, { state: 'queued', retry: 0 }])
  await s.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  check('retry 61 is waited as 61 s; retry 60 and 0 as 10 s', s.sleeps.slice(0, 3).join() === '61000,10000,10000', s.sleeps.join())
  const e = world()
  e.fake.answers.push([202, { state: 'queued', retry: 200 }], [202, { state: 'queued', retry: 5 }])
  await e.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  check('the 3 minutes are counted from the first queued/working answer: a first answer asking 200 s uses up most of them (200 s, then 60 s)', e.sleeps.slice(0, 2).join() === '200000,60000', e.sleeps.join())
  const n = world()
  n.fake.answers.push([429, { error: 'rate', retry: 5 }], [202, { state: 'queued', retry: 5 }], [404, { error: 'unknown-pc' }])
  await n.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  check('the other waits keep the minute: a rate limit (60 s at least), unknown-pc (60 s); only the 202 poll is 10 s', n.sleeps.slice(0, 3).join() === '60000,10000,60000', n.sleeps.join())
  check('a wait line is said once even with an unknown-pc and a second registration in between', n.out.filter((l) => l === WAIT).length === 1, n.out.join(' | '))
})

section('pendingInvite: kept while a registration waits, used again on unknown-pc, gone at the first 200', async () => {
  const w = world()
  let seen = null
  w.fake.answers.push([202, { state: 'queued', retry: 1 }], (req) => { seen = S.readState(w.dir).service.pendingInvite; return [404, { error: 'unknown-pc' }] })
  const code = await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  const ops = w.fake.reqs.map((r) => r.op).join()
  check('register, cert (404 unknown-pc), register again with the same code, then the certificate', code === 0 && ops === 'register,cert,register' && w.fake.reqs[2].payload.invite === 'abcdefghijklmnopqrst', ops)
  check('the code was kept in state.json while waiting', seen === 'abcdefghijklmnopqrst')
  check('and deleted at the first 200', !('pendingInvite' in S.readState(w.dir).service))
  const b = world()
  b.fake.answers.push([403, { error: 'invite-bad' }])
  check('invite-bad: stops with its sentence, the code deleted, recorded', (await b.run(['setup', '--invite', 'abcdefghijklmnopqrst'])) === 1 && b.out.includes(svc.sentence('invite-bad')) && !('pendingInvite' in S.readState(b.dir).service) && S.readState(b.dir).service.lastError.code === 'invite-bad')
  const p = world()
  p.fake.answers.push([202, { state: 'queued', retry: 1 }], [503, { error: 'busy', retry: 60 }])
  p.services.maxWaits = 0
  check('cut short while waiting: the code stays for the next run', (await p.run(['setup', '--invite', 'abcdefghijklmnopqrst'])) === 1 && S.readState(p.dir).service.pendingInvite === 'abcdefghijklmnopqrst')
  check('the next run asks with cert (registered), not register', (await p.run(['setup'])) === 0 && p.fake.reqs[p.fake.reqs.length - 1].op === 'cert', p.out.slice(-2).join(' | '))
})

section('every stop and wait of section 5.2 at registration, with its sentence', async () => {
  for (const [status, body, sent] of [[403, { error: 'closed' }, 'closed'], [403, { error: 'blocked' }, 'blocked'], [400, { error: 'csr-bad' }, 'csr-bad'], [401, { error: 'bad-proof' }, null]]) {
    const w = world()
    w.fake.answers.push([status, body])
    const code = await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
    const st = S.readState(w.dir).service
    check(body.error + ': stops (one request), recorded, said', code === 1 && w.fake.reqs.length === 1 && st.lastError.code === body.error && st.stopped === body.error && (!sent || w.out.includes(svc.sentence(sent))), w.out.slice(-1)[0])
    check(body.error + ': Remote access not turned on, no certificate', !exists(w.dir, 'tls-cert.pem') && !S.readConfig(w.dir).enabled)
  }
  for (const [status, err] of [[429, 'rate'], [429, 'ceiling'], [502, 'order-failed'], [503, 'busy'], [503, 'ca-down']]) {
    const w = world()
    w.fake.answers.push([status, { error: err, retry: 120 }])
    const code = await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
    check(err + ': waits retry seconds (at least 60), asks again, then gets through', code === 0 && w.sleeps[0] === 120000 && w.fake.reqs.length === 2, w.sleeps.join())
    check(err + ': the sentence of section 8 was shown', w.out.some((s) => s === svc.sentence(err, { at: 'registration', retryAt: 0 }) || (err === 'ceiling' && /This week’s slots for new device connections are taken\. Your PC will try again by itself on .+\. You don’t need to do anything\./.test(s))))
  }
  const n = world()
  let k = 0
  const real = n.fake.fetch
  n.services.issuerFetch = async (u, i) => { if (/v1\/register/.test(u) && k++ < 2) throw Object.assign(new Error('x'), { code: 'ETIMEDOUT' }); return real(u, i) }
  check('network errors: the PC’s own back-off (1 then 5 minutes)', (await n.run(['setup', '--invite', 'abcdefghijklmnopqrst'])) === 0 && n.sleeps.slice(0, 2).join() === '60000,300000', n.sleeps.join())
})

section('the certificate is checked; an /v1/info naming another domain stops everything', async () => {
  const w = world()
  w.fake.answers.push(async (req) => [200, Object.assign(await w.fake.ready(req.payload), { cert: CA.signCsr(req.payload.csr, ['*.' + req.payload.pcid + '.pipe.test', 'extra.pipe.test']) })])
  check('a certificate with a second name: refused, nothing saved', (await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])) === 1 && !exists(w.dir, 'tls-cert.pem') && !exists(w.dir, 'pass.json'))
  const m = world()
  m.fake.info = Object.assign(m.fake.infoBody(), { relay: 'wss://relay.evil.test' })
  const code = await m.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  check('info-mismatch: stops, no request, no config, the warning said and recorded', code === 1 && m.fake.reqs.length === 0 && !S.readConfig(m.dir) && m.out.some((s) => /another domain or relay/.test(s)) && S.readState(m.dir).service.lastError.code === 'info-mismatch')
})

section('a pass refused at the relay during setup: a new pass, one more try', async () => {
  const w = world({ relay: { deny: ['pass'] } })
  const code = await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  check('a new pass was asked for, and the second sign-in worked', code === 0 && w.fake.reqs.some((r) => r.op === 'pass') && w.relay.sent.filter((m) => m.t === 'hello').length === 2)
  const b = world({ relay: { deny: ['blocked'] } })
  check('blocked by the relay: the sentence with the abuse address', (await b.run(['setup', '--invite', 'abcdefghijklmnopqrst'])) === 1 && b.out.includes(svc.sentence('blocked')) && svc.sentence('blocked').includes(svc.BUILT_IN.abuse))
})

section('pipe:forget in service mode', async () => {
  const w = world()
  await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  w.fake.answers.push([404, { error: 'unknown-pc' }])
  const code = await w.run(['forget'])
  check('a forget answered 404 (the first answer lost) counts as done', code === 0 && w.fake.reqs[w.fake.reqs.length - 1].op === 'forget')
  check('the relay was asked to forget, with the pass', w.relay.sent.some((m) => m.t === 'forget'))
  check('certificate, pass and settings removed; keys kept', !exists(w.dir, 'config.json') && !exists(w.dir, 'pass.json') && !exists(w.dir, 'tls-cert.pem') && exists(w.dir, 'identity.json') && exists(w.dir, 'tls-key.pem'))
  const a = world()
  await a.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  a.fake.down = true
  check('the issuer unreachable: stops, files kept for another try', (await a.run(['forget'])) === 1 && exists(a.dir, 'config.json'))
  a.fake.down = false
  check('--all deletes everything', (await a.run(['forget', '--all'])) === 0 && !fs.existsSync(a.dir))
})

async function ownPc(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const { identity } = ensureIdentity(dir)
  const key = await require('../src/pipe/issuer').newKey()
  S.writeText(path.join(dir, 'tls-key.pem'), key)
  S.writeText(path.join(dir, 'acme-account.pem'), await require('../src/pipe/issuer').newKey())
  S.writeText(path.join(dir, 'dns-token'), 'own-test-token-not-real')
  S.writeText(path.join(dir, 'tls-cert.pem'), CA.signCsr(await svc.makeCsr(key, '*.' + identity.pcid + '.example.test'), ['*.' + identity.pcid + '.example.test']))
  S.writeConfig(dir, { enabled: true, domain: 'example.test', relay: 'wss://relay.example.test', relayHost: 'relay.example.test', label: 'a'.repeat(26), host: 'a'.repeat(26) + '.' + identity.pcid + '.example.test', acme: { directory: 'https://ca.test/dir', accountUrl: 'https://ca.test/acct/1' }, dns: { provider: 'cloudflare', zoneId: 'z' } })
  S.writeState(dir, { certs: [{ serial: '01', sha256: 'aa' }] })
  return identity
}

section('own mode unchanged: stage 1 files, and a PC with only dns-token', async () => {
  const w = world()
  await ownPc(w.dir)
  const before = snapshot(w.dir)
  w.answers.push('not a domain')
  const code = await w.run(['setup'])
  check('a stage 1 config (no mode): own setup runs (asks the domain), never the issuer', code === 1 && w.out[0].startsWith('Your tunnel domain') && w.fake.reqs.length === 0 && w.fake.infos === 0)
  check('its files are untouched by that run', same(snapshot(w.dir), before))
  const t = world({ dir: freshDir('tokenonly') })
  fs.mkdirSync(t.dir, { recursive: true })
  fs.writeFileSync(path.join(t.dir, 'dns-token'), 'own-test-token-not-real')
  t.answers.push('not a domain')
  check('only a dns-token (stage 1 stopped half way): own mode, not fresh', (await t.run(['setup'])) === 1 && t.out[0].startsWith('Your tunnel domain') && t.fake.infos === 0)
  const a = world({ dir: freshDir('acctonly') })
  fs.mkdirSync(a.dir, { recursive: true })
  fs.writeFileSync(path.join(a.dir, 'acme-account.pem'), 'x')
  a.answers.push('not a domain')
  check('only an acme-account.pem: own mode too', (await a.run(['setup'])) === 1 && a.out[0].startsWith('Your tunnel domain') && a.fake.infos === 0)
  const f = world()
  delete f.ctx.fresh
  f.answers.push('not a domain')
  check('runCommand without a `fresh` choice (as the stage 1 tests call it): own mode', (await f.run(['setup'])) === 1 && f.out[0].startsWith('Your tunnel domain'))
  const o = world()
  o.answers.push('not a domain')
  check('--own on a fresh PC: own mode', (await o.run(['setup', '--own'])) === 1 && o.out[0].startsWith('Your tunnel domain') && o.fake.infos === 0)
  check('the command line chooses service mode for a fresh PC', /fresh: 'service'/.test(fs.readFileSync(path.join(__dirname, '..', 'src', 'pipe', 'setup.js'), 'utf8')))
})

section('switching own to service: works, keeps the old files, asks before deleting them', async () => {
  const w = world({ answers: ['n'] })
  const oldId = await ownPc(w.dir)
  const before = snapshot(w.dir)
  const code = await w.run(['setup', '--service', '--invite', 'abcdefghijklmnopqrst'])
  const prev = path.join(w.dir, 'previous-own')
  check('runs to the end', code === 0, w.out.slice(-3).join(' | '))
  check('a new identity, TLS key and label', JSON.parse(read(w.dir, 'identity.json')).pcid !== oldId.pcid && read(w.dir, 'tls-key.pem') !== before['tls-key.pem'] && S.readConfig(w.dir).label !== 'a'.repeat(26))
  const kept = snapshot(prev)
  check('the old files are in previous-own, byte for byte (config.json with Remote access off, as the switch set it first); no unfinished', same(Object.keys(kept), Object.keys(before)) && Object.keys(before).every((f) => f === 'config.json' || kept[f] === before[f]) && JSON.parse(kept['config.json']).enabled === false && !exists(prev, 'unfinished'))
  check('dns-token and acme-account.pem are not at the top any more', !exists(w.dir, 'dns-token') && !exists(w.dir, 'acme-account.pem'))
  check('Remote access was turned off first (the Hub told), and is on at the end', w.hubCalls[0] === 'reload' && S.readConfig(w.dir).enabled === true)
  check('asked before deleting; "no" keeps the folder', w.out.some((s) => /Delete the files kept from own mode/.test(s)) && fs.existsSync(prev))
  w.answers.push('y')
  check('the next run asks again; "yes" deletes it', (await w.run(['setup'])) === 0 && !fs.existsSync(prev))
})

section('a switch that fails at each step undoes itself', async () => {
  const fails = {
    'info unreachable': (w) => { w.fake.info = () => ({ status: 500, body: {} }); w.services.maxWaits = 0 },
    'info-mismatch': (w) => { w.fake.info = Object.assign(w.fake.infoBody(), { domain: 'evil.test' }) },
    'invite-bad': (w) => { w.fake.answers.push([403, { error: 'invite-bad' }]) },
    'a wait cut short': (w) => { w.fake.answers.push([503, { error: 'busy', retry: 60 }]); w.services.maxWaits = 0 },
    'a wrong certificate': (w) => { w.fake.answers.push(async (req) => [200, Object.assign(await w.fake.ready(req.payload), { cert: CA.signCsr(req.payload.csr, ['*.other.pipe.test']) })]) },
  }
  for (const [what, arm] of Object.entries(fails)) {
    const w = world()
    await ownPc(w.dir)
    const before = snapshot(w.dir)
    arm(w)
    const code = await w.run(['setup', '--service', '--invite', 'abcdefghijklmnopqrst'])
    check(what + ': fails, and own mode is back byte for byte (Remote access on again)', code === 1 && same(snapshot(w.dir), before) && !fs.existsSync(path.join(w.dir, 'previous-own')) && S.readConfig(w.dir).enabled === true, JSON.stringify(Object.keys(snapshot(w.dir))))
  }
  const s = world()
  await s.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  const before = snapshot(s.dir)
  s.answers.push('not a domain')
  check('--own on a service PC that fails: service mode is back byte for byte', (await s.run(['setup', '--own'])) === 1 && same(snapshot(s.dir), before) && !fs.existsSync(path.join(s.dir, 'previous-service')))
})

section('a switch cut off at each step, then run again', async () => {
  const steps = ['off', 'folder', 'unfinished', 'moved:identity.json', 'moved:tls-key.pem', 'moved:tls-cert.pem', 'moved:config.json', 'moved:state.json', 'moved:dns-token', 'moved:acme-account.pem', 'identity', 'key', 'info', 'answer:register', 'cert-written']
  for (const step of steps) {
    const w = world()
    await ownPc(w.dir)
    const before = snapshot(w.dir)
    w.services.cut = (at) => { if (at === step) throw Object.assign(new Error('cut'), { cutOff: true }) }
    const code = await w.run(['setup', '--service', '--invite', 'abcdefghijklmnopqrst'])
    delete w.services.cut
    w.answers.push('not a domain')
    const again = await w.run(['setup'])
    const now = snapshot(w.dir)
    const restored = step === 'off' || step === 'folder'
      ? same(Object.keys(now), Object.keys(before)) && Object.keys(before).every((f) => f === 'config.json' || now[f] === before[f])
      : same(now, before)
    check('cut at ' + step + ': the next run (no flags) leaves own mode as before', code === 9 && again === 1 && restored && !fs.existsSync(path.join(w.dir, 'previous-own', 'unfinished')) && w.fake.infos <= 1 && w.out.some((s) => s.startsWith('Your tunnel domain')), Object.keys(now).join())
    w.answers.length = 0
    w.answers.push('n')
    const third = await w.run(['setup', '--service', '--invite', 'abcdefghijklmnopqrst'])
    check('cut at ' + step + ': then --service again works', third === 0 && S.readConfig(w.dir).mode === 'service', w.out.slice(-2).join(' | '))
  }
})

section('previous-<mode> in the way: non-empty stops, empty is used', async () => {
  const w = world()
  await ownPc(w.dir)
  const before = snapshot(w.dir)
  fs.mkdirSync(path.join(w.dir, 'previous-own'))
  fs.writeFileSync(path.join(w.dir, 'previous-own', 'something'), 'x')
  const code = await w.run(['setup', '--service', '--invite', 'abcdefghijklmnopqrst', '--json'])
  const last = JSON.parse(w.out[w.out.length - 1])
  check('non-empty: previous-exists naming the folder, nothing changed, Remote access still on', code === 1 && last.code === 'previous-exists' && last.text.includes('previous-own') && same(snapshot(w.dir), before) && w.fake.infos === 0)
  fs.rmSync(path.join(w.dir, 'previous-own', 'something'))
  w.answers.push('n')
  check('empty: used as it is', (await w.run(['setup', '--service', '--invite', 'abcdefghijklmnopqrst'])) === 0 && exists(path.join(w.dir, 'previous-own'), 'dns-token'))
})

section('pipe:setup --json hands a long wait to the running Hub', async () => {
  const w = world()
  w.fake.answers.push([429, { error: 'ceiling', retry: 3 * 86400 }])
  const code = await w.run(['setup', '--json', '--invite', 'abcdefghijklmnopqrst'])
  const lines = w.out.map((l) => JSON.parse(l))
  check('every line is {step, ok, code, text}', lines.every((j) => Object.keys(j).join() === 'step,ok,code,text'))
  const ho = lines.find((j) => j.step === 'handover')
  check('a handover line with the code and the sentence of section 8', ho && ho.ok === true && ho.code === 'ceiling' && ho.text.startsWith(svc.sentence('ceiling', { at: 'registration', retryAt: S.readState(w.dir).service.retryAt })) && /Start the Hub/.test(ho.text), ho && ho.text)
  const last = lines[lines.length - 1]
  check('the last line: done, ok, handed-over; exit 0; nothing slept', code === 0 && last.step === 'done' && last.ok === true && last.code === 'handed-over' && w.sleeps.length === 0)
  const st = S.readState(w.dir).service
  check('kept: the code, the next ask (3 days asked, at most 24 hours kept: section 5.2), the error; config on, no certificate', st.pendingInvite === 'abcdefghijklmnopqrst' && Math.abs(st.retryAt - (Date.now() + 86400000)) < 60000 && st.lastError.code === 'ceiling' && S.readConfig(w.dir).enabled === true && !exists(w.dir, 'tls-cert.pem'))
  check('the running Hub was told to look', w.hubCalls.includes('reload'))
  const q = world()
  q.fake.answers.push([202, { state: 'queued', retry: 3600 }])
  await q.run(['setup', '--json', '--invite', 'abcdefghijklmnopqrst'])
  const qh = q.out.map((l) => JSON.parse(l)).find((j) => j.step === 'handover')
  check('a queued order of an hour: handed over with the queued sentence, registered', qh && qh.code === 'queued' && qh.text.startsWith(svc.QUEUED) && !!S.readConfig(q.dir).registeredAt)
  const s = world()
  s.fake.answers.push([503, { error: 'busy', retry: 120 }], [503, { error: 'busy', retry: 120 }])
  check('short waits (2 minutes twice) are still waited by setup itself', (await s.run(['setup', '--invite', 'abcdefghijklmnopqrst'])) === 0 && s.sleeps.join() === '120000,120000' && exists(s.dir, 'tls-cert.pem'))
})

section('a switch never hands over: setup waits itself, so the switch finishes or is undone', async () => {
  const w = world()
  const own = path.join(w.dir)
  fs.mkdirSync(own, { recursive: true })
  fs.writeFileSync(path.join(own, 'dns-token'), 'not-a-real-token')
  w.fake.answers.push([429, { error: 'ceiling', retry: 3 * 86400 }])
  const code = await w.run(['setup', '--service', '--invite', 'abcdefghijklmnopqrst'])
  check('the switch waited the wait itself (24 hours at most) and finished', code === 0 && w.sleeps[0] === 86400000 && exists(w.dir, 'tls-cert.pem') && !exists(path.join(w.dir, 'previous-own'), 'unfinished'), w.sleeps.join() + ' ' + w.out.slice(-2).join(' | '))
})

section('pipe:status in service mode, in each state, with nothing secret', async () => {
  const lines = async (w, live) => { w.out.length = 0; w.ctx.hub = async (a) => (a === 'status' ? live || null : null); await w.run(['status']); return w.out.slice() }
  const secrets = (w) => {
    const list = []
    const p = svc.readPass(w.dir)
    if (p) list.push(p.pass, p.passSig)
    list.push('abcdefghijklmnopqrst', S.readConfig(w.dir).label)
    const key = read(w.dir, 'tls-key.pem')
    if (key) list.push(...key.split('\n').filter((l) => l.length > 20 && !l.startsWith('-----')))
    const id = JSON.parse(read(w.dir, 'identity.json'))
    for (const v of Object.values(id)) if (typeof v === 'string' && v.length > 20 && v !== id.pcid && v !== id.pub) list.push(...v.split('\n').filter((l) => l.length > 20 && !l.startsWith('-----')))
    return list
  }
  const clean = (w, out) => { const all = out.join('\n'); return !secrets(w).some((s) => s && all.includes(s)) && !/PRIVATE KEY/.test(all) }
  const field = (out, name) => (out.find((l) => l.startsWith(name + ': ')) || '').slice(name.length + 2)

  const w = world()
  w.fake.answers.push([429, { error: 'ceiling', retry: 3 * 86400 }])
  await w.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  let out = await lines(w)
  check('waiting, Hub not running: mode, domain, waiting until, no certificate, no pass, the error with its sentence', field(out, 'Mode') === 'service' && field(out, 'Service domain') === 'pipe.test' && /^waiting; the Hub asks again on .+ \(once the Hub is running\)$/.test(field(out, 'Registration')) && field(out, 'Certificate ends') === 'no certificate yet' && field(out, 'Pass ends') === 'no pass yet' && field(out, 'Last error').startsWith('ceiling: This week’s slots'), out.join(' | '))
  check('waiting: nothing secret in the output', clean(w, out))

  const d = world()
  await d.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  out = await lines(d, { state: 'on', problem: null, service: { waiting: false }, notice: svc.sentence('limit-bytes') })
  check('set up and on: registration done, the certificate’s and the pass’s end, no error, the notice from the Hub', field(out, 'Registration') === 'done' && field(out, 'Certificate ends') !== 'no certificate yet' && field(out, 'Pass ends') !== 'no pass yet' && field(out, 'Last error') === 'none' && field(out, 'Notice') === svc.sentence('limit-bytes'), out.join(' | '))
  check('set up: nothing secret in the output (pass, signature, code, label, keys)', clean(d, out))

  const r = world()
  r.fake.answers.push([403, { error: 'invite-bad' }])
  await r.run(['setup', '--invite', 'abcdefghijklmnopqrst'])
  out = await lines(r)
  check('stopped by a final refusal: not waiting, the code and its sentence', field(out, 'Registration') === 'not waiting; run npm run pipe:setup' && field(out, 'Last error') === 'invite-bad: ' + svc.sentence('invite-bad'), out.join(' | '))
  check('stopped: nothing secret in the output', clean(r, out))
})
