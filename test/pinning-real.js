const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')

assert.ok(process.env.CLAUDE_HUB_PINNING_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')

const REAL = process.env.SWITCHER_REQUESTS || path.join(__dirname, '..', '..', 'switcher-for-claude-code', 'lib', 'requests.js')
if (!fs.existsSync(REAL)) { console.log('  skip the real lib/requests.js is not at ' + REAL + '\n\n0 passed, 0 failed'); process.exit(0) }

const { SwitcherActions, NEEDS_REQUESTS, refusal } = require('../src/switcher')
const { PhonePins } = require('../src/pinning')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DAY = 24 * 3600 * 1000
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)) }
const CHAT = 'aaaaaaaa-1111-4222-8333-444444444444'

async function main() {
  const real = require(REAL)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-real-requests-'))
  const root = path.join(home, '.claude-switcher')
  const now = Date.now()
  const account = (n, left) => {
    write(path.join(root, 'profiles', n + '.enc'), 'not read')
    write(path.join(root, 'profiles', n + '.meta.json'), { email: n + '@example.com', accountUuid: 'uuid-' + n })
    if (left !== null) {
      write(path.join(root, 'pinning', n + '.json'), { v: 1, email: n + '@example.com', accountUuid: 'uuid-' + n, expiresAt: now + left })
      write(path.join(root, 'pinning', n, '.credentials.json'), '{}')
    }
  }
  account('work', 20 * DAY)
  account('soon', 30 * 60 * 1000)
  account('gone', -DAY)
  account('plain', null)
  const queued = () => fs.readdirSync(path.join(root, 'requests')).filter((f) => /^[0-9a-f]+\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(root, 'requests', f), 'utf8')))

  const installed = JSON.parse(fs.readFileSync(path.join(path.dirname(REAL), '..', 'package.json'), 'utf8')).version

  console.log('the Hub against the real lib/requests.js')
  check('it has everything the Hub needs of it', NEEDS_REQUESTS.requests.every((n) => typeof real[n] === 'function'))
  const log = []
  const sw = new SwitcherActions({ home, dir: path.join(path.dirname(REAL), '..'), log: (m) => log.push(m) })
  sw.root = root
  check('the Hub loads it from the Switcher folder and can pin', sw.canPin() === true, log.join(' | '))

  const hasAlive = typeof real.alive === 'function' && typeof real.beat === 'function'
  if (hasAlive) {
    const none = sw.requestPin('pinChat', CHAT, 'work', 'a phone')
    check('with no window beating, the Hub refuses at once, in words, and writes nothing', none.ok === false && /isn't open on the PC/.test(none.text) && !fs.existsSync(path.join(root, 'requests')), JSON.stringify(none))
    real.beat(root, { version: '0.0.1' })
    const old = sw.requestPin('pinChat', CHAT, 'work', 'a phone')
    check('a window on an older version than the installed one: "needs a reload"', old.ok === false && /needs a reload/.test(old.text), JSON.stringify(old))
    real.beat(root, { version: installed })
    check('a window on the installed version counts', sw.windows() && sw.windows().current === 1)
  } else console.log('  note this lib/requests.js has no alive: the Hub waits as before')

  const a = sw.requestPin('pinChat', CHAT, 'work', 'a phone')
  const req = queued().find((x) => x.id === a.id)
  check('a pin is written as a request file: kind, chat, account, from the hub, device, time', a.ok && req && req.kind === 'pinChat' &&
    req.sessionId === CHAT && req.account === 'work' && req.from === 'hub' && req.device === 'a phone' && typeof req.at === 'number', JSON.stringify([a, req]))
  const u = sw.requestPin('unpinChat', CHAT, null, 'a phone')
  check('an unpin is written too, with no account', u.ok && queued().some((x) => x.id === u.id && x.kind === 'unpinChat' && !('account' in x)))
  check('no answer yet: pinResult is null', sw.pinResult(a.id) === null && sw.pinResult(u.id) === null)

  check('a window can take it', real.claim(root, a.id, process.pid).id === a.id)
  real.finish(root, a.id, { ok: true, state: 'reopened', text: 'Pinned "Fix the build" to work and reopened it.' }, process.pid)
  const r = sw.pinResult(a.id)
  check('the answer comes back as {ok, state, text}', r && r.ok === true && r.state === 'reopened' && /reopened it/.test(r.text) && typeof r.at === 'number', JSON.stringify(r))

  const old = real.submit(root, { kind: 'unpinChat', sessionId: CHAT, now: now - 3 * 60 * 1000 })
  sw.sweepRequests()
  const ex = sw.pinResult(old.id)
  check('the Hub\'s sweep makes the Switcher answer an untaken request "expired"', ex && ex.ok === false && ex.state === 'expired' && /Is VS Code open/.test(ex.text), JSON.stringify(ex))

  const got = []
  const pins = new PhonePins({ switcher: sw, onResult: (x) => got.push(x), pollMs: 20, sweepMs: 50, giveUpMs: 2000 })
  check('a pin is asked through the waiting loop', pins.start('pinChat', { id: 'c:1', sessionId: CHAT }, 'work', 'a phone').ok)
  const mine = queued().find((x) => x.kind === 'pinChat')
  real.claim(root, mine.id, process.pid)
  real.finish(root, mine.id, { ok: true, state: 'waiting', text: 'Pinned to work. It moves when this reply finishes.' }, process.pid)
  for (let i = 0; i < 100 && !got.length; i++) await sleep(20)
  check('the real answer reaches the waiting loop with the Switcher\'s own words', got.length === 1 && got[0].state === 'waiting' && got[0].ok === true &&
    got[0].text === 'Pinned to work. It moves when this reply finishes.', JSON.stringify(got))

  const orphan = real.submit(root, { kind: 'pinChat', sessionId: CHAT, account: 'work' })
  real.claim(root, orphan.id, 999999)
  sw.sweepRequests()
  const lost = sw.pinResult(orphan.id)
  check('a window that closed with a request answers "failed" through the Hub\'s sweep', lost && lost.ok === false && lost.state === 'failed', JSON.stringify(lost))

  const before = fs.readdirSync(path.join(root, 'requests')).length
  const direct = (x) => real.submit(root, x)
  const codes = {
    'bad-request': direct(null),
    'bad-kind': direct({ kind: 'nope', sessionId: CHAT }),
    'bad-session': direct({ kind: 'unpinChat', sessionId: '../x' }),
    'no-account': direct({ kind: 'pinChat', sessionId: CHAT, account: 'nobody' }),
    'no-pinning-login': direct({ kind: 'pinChat', sessionId: CHAT, account: 'plain' }),
    'login-ended': direct({ kind: 'pinChat', sessionId: CHAT, account: 'soon' }),
  }
  for (const [code, res] of Object.entries(codes)) {
    check('the real code "' + code + '" is as the Hub expects, with words of its own', res.ok === false && res.reason === code && typeof res.text === 'string' && res.text.length > 0, JSON.stringify(res))
  }
  const via = (kind, session, acct) => sw.requestPin(kind, session, acct, 'a phone')
  const viaHub = { 'bad-session': via('unpinChat', '../x'), 'no-account': via('pinChat', CHAT, 'nobody'), 'no-pinning-login': via('pinChat', CHAT, 'plain'), 'login-ended': via('pinChat', CHAT, 'soon') }
  check('the Hub passes the Switcher\'s own text for each refusal', Object.entries(viaHub).every(([c, v]) => v.ok === false && v.text === codes[c].text), JSON.stringify(viaHub))
  check('a login that ended in the last hour, or long ago, is "login-ended", not "no login"', real.checkAccount(root, 'soon').reason === 'login-ended' && real.checkAccount(root, 'gone').reason === 'login-ended')
  check('and none of the refusals wrote a request', fs.readdirSync(path.join(root, 'requests')).length === before)

  check('the Hub\'s fallback words, by the real codes', /^Work's pinning login has ended or ends within the hour: sign it in again from Accounts/.test(refusal('login-ended', 'Work')) &&
    refusal('no-account', 'Work') === 'That account isn\'t saved in the Switcher.' && /^Work has no pinning login/.test(refusal('no-pinning-login', 'Work')))
  check('no code word ever reaches the phone', Object.keys(codes).concat('too-many').every((c) => !refusal(c, 'Work').includes(c)))
  check('the Hub words every reason the real lib has', Object.values(real.REASONS || {}).every((c) => refusal(c, 'Work') !== refusal('unheard-of', 'Work')), JSON.stringify(real.REASONS))
  fs.rmSync(home, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
