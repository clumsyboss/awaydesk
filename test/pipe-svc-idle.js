const path = require('path')
const { check, fakeTimers, sleep } = require('./pipe-helpers')
const { fakeIssuer, fakeRelay, fakePublicDns } = require('./pipe-svc-helpers')
const { section, CA, freshDir } = require('./pipe-svc')
const { runCommand } = require('../src/pipe/setup')
const S = require('../src/pipe/service')
const { remoteOutcome } = require(path.join(__dirname, '..', 'extension', 'lib', 'life.js'))

const DAY = 86400000

async function stopped() {
  const fake = fakeIssuer({ CA })
  const relay = { deny: [] }
  const dns = fakePublicDns(() => fake.infoBody())
  const dir = freshDir('idle')
  const base = { issuerFetch: fake.fetch, WebSocket: fakeRelay(relay), publicDns: dns, caaWait: { everyMs: 1, timeoutMs: 20 }, sleep: async () => {}, signInWaitMs: 3000, random: () => 0 }
  const code = await runCommand('setup', ['--invite', 'abcdefghijklmnopqrst'], { dir, fresh: 'service', io: { out: () => {}, ask: async () => 'n' }, services: base, hub: async () => null })
  const cfg = S.readConfig(dir)
  cfg.enabled = false
  S.writeConfig(dir, cfg)
  const logs = []
  const start = (days) => {
    const T = fakeTimers(Date.now() + days * DAY)
    const p = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: () => {}, log: (l) => logs.push(l),
      services: Object.assign({}, base, { timers: T, search: async () => [], watchFirstMs: 365 * DAY,
        lookup: (hn, op, cb) => (typeof op === 'function' ? op : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) }) })
    return { T, p }
  }
  const turnOn = (h) => { const c = S.readConfig(dir); c.enabled = true; S.writeConfig(dir, c); h.p.reload() }
  const ops = (n0) => fake.reqs.slice(n0 || 0).map((r) => r.op)
  return { fake, relay, dir, code, logs, start, turnOn, ops }
}

function script(fake, byOp) {
  fake.answers.length = 0
  for (let i = 0; i < 200; i++) fake.answers.push(async (req) => (byOp[req.op] ? byOp[req.op](req) : null))
}

async function drive(T, step, fn, max) {
  for (let i = 0; i < (max || 300); i++) { if (fn()) return true; await sleep(5); T.advance(step) }
  return !!fn()
}

const outcome = (p, T) => remoteOutcome(Object.assign({ setUp: true }, p.status()), T.now())

section('stopped 30 days: the certificate still valid, Remote access back with no registration and no renewal', async () => {
  const s = await stopped()
  check('set up in service mode', s.code === 0 && s.ops().join() === 'register', s.ops().join())
  const n0 = s.fake.reqs.length
  const h = s.start(30)
  s.turnOn(h)
  const on = await drive(h.T, 1000, () => h.p.client && h.p.client.state === 'online' && h.p.status().state === 'on')
  const asked = s.ops(n0)
  check('Remote access is on again', on, JSON.stringify(h.p.status()))
  check('no registration and no certificate asked for (a new pass is fine: the old one ran out)', !asked.includes('register') && !asked.includes('cert') && asked.every((o) => o === 'pass' || o === 'info'), asked.join())
  check('what Turn on reads: on', outcome(h.p, h.T).outcome === 'on', JSON.stringify(outcome(h.p, h.T)))
  h.p.close()
})

section('stopped 120 days: the certificate has run out, the PC still known: renewed (cert, never register), then on', async () => {
  const s = await stopped()
  const n0 = s.fake.reqs.length
  s.fake.stored = {}
  const issue = s.fake.issue
  s.fake.issue = (csr, extra) => issue(csr, Object.assign({ days: 200 }, extra))
  const h = s.start(120)
  s.turnOn(h)
  const first = outcome(h.p, h.T)
  check('just after Turn on: renewing (the certificate has ended), not a new setup', first.outcome === 'renewing', JSON.stringify(first))
  const on = await drive(h.T, 60000, () => s.ops(n0).includes('cert') && h.p.client && h.p.client.state === 'online' && h.p.status().state === 'on', 600)
  const asked = s.ops(n0)
  check('a renewal was asked for, and never a registration', asked.includes('cert') && !asked.includes('register'), asked.join())
  check('Remote access is on again once the renewal is done', on, JSON.stringify(h.p.status()) + ' ' + s.logs.slice(-5).join(' | '))
  check('the new certificate is the one in use (valid at the moved clock)', h.p.status().cert && h.p.status().cert.expiresAt > h.T.now(), JSON.stringify(h.p.status().cert))
  check('what Turn on reads now: on', outcome(h.p, h.T).outcome === 'on', JSON.stringify(outcome(h.p, h.T)))
  h.p.close()
})

section('stopped 181 days: the service has forgotten the PC: refused, and Turn on reads a new setup', async () => {
  const s = await stopped()
  const n0 = s.fake.reqs.length
  script(s.fake, { cert: async () => [404, { error: 'unknown-pc' }], pass: async () => [404, { error: 'unknown-pc' }], register: async () => [403, { error: 'invite-needed' }] })
  const h = s.start(181)
  s.turnOn(h)
  const done = await drive(h.T, 60000, () => h.p.status().service && h.p.status().service.kind === 'refused', 600)
  const asked = s.ops(n0)
  const st = h.p.status()
  check('the Hub asked to renew, was told the PC is unknown, and its registration with the old certificate as proof was refused', asked.includes('register') && (asked.includes('cert') || asked.includes('pass')) &&
    s.fake.reqs.slice(n0).filter((r) => r.op === 'register').every((r) => !r.payload.invite && !!r.payload.proofCert), asked.join())
  check('the Hub reports it: service kind refused, with a sentence', done && st.service.kind === 'refused' && !!(st.problem || (st.service.lastError && st.service.lastError.text)), JSON.stringify(st))
  const o = outcome(h.p, h.T)
  check('what Turn on reads: refused, which the extension answers with the whole setup', o.outcome === 'refused' && !!o.text, JSON.stringify(o))
  const n1 = s.fake.reqs.length
  await drive(h.T, 60000, () => false, 20)
  check('and it does not keep asking the service (20 minutes later, nothing more)', s.fake.reqs.slice(n1).every((r) => r.op === 'info'), s.ops(n1).join())
  h.p.close()
})
