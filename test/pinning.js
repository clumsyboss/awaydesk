const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

const HOME = os.homedir()
assert.ok(process.env.CLAUDE_HUB_PINNING_TEST === '1' && inTemp(HOME), 'run this from test/run.js, with a throwaway home folder')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Accounts } = require('../src/accounts')
const { SwitcherActions } = require('../src/switcher')
const { installFakeSwitcher } = require('./fake-switcher')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 4000)
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(10) }
}
const DAY = 24 * 3600 * 1000
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)) }

const CHAT = 'aaaaaaaa-1111-4222-8333-444444444444'
const TERM = 'bbbbbbbb-1111-4222-8333-444444444444'

function switcherRoot(home, now) {
  const sw = path.join(home, '.claude-switcher')
  for (const n of ['work', 'side']) {
    write(path.join(sw, 'profiles', n + '.enc'), 'not read')
    write(path.join(sw, 'profiles', n + '.meta.json'), { email: n + '@example.com', accountUuid: 'uuid-' + n, loginExpiresAt: now + 20 * DAY })
  }
  write(path.join(sw, 'pinning', 'work.json'), { v: 1, email: 'work@example.com', accountUuid: 'uuid-work', expiresAt: now + 20 * DAY })
  write(path.join(sw, 'pinning', 'work', '.credentials.json'), '{}')
  write(path.join(sw, 'registry.json'), { accounts: [], pins: {} })
  write(path.join(home, '.claude.json'), { oauthAccount: { emailAddress: 'side@example.com', accountUuid: 'uuid-side' } })
  return sw
}

async function hubWith(home, sw, extra) {
  const said = []
  const chat = (id, sessionId, source, pin) => ({ id, sessionId, name: null, title: 'Fix the build', cwd: path.join(home, 'code'), status: 'idle', source,
    account: 'side', accountName: 'side', pin, inbox: false, updatedAt: Date.now(), readonly: true })
  const state = { pin: null }
  const app = createServer(Object.assign({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no chats here') } }),
    accounts: new Accounts({ home, switcherRoot: sw }),
    chats: { list: () => [chat('c:' + CHAT, CHAT, 'VS Code', state.pin), chat('c:' + TERM, TERM, 'Terminal', null)], recent: () => [] },
    playground: home, statePath: path.join(home, 'state.json'), devicesPath: path.join(home, 'devices.json'),
    pushPath: path.join(home, 'push.json'), remindersPath: path.join(home, 'login-reminders.json'), log: (m) => said.push(m) }, extra))
  const [{ port }] = await app.listen(['127.0.0.1'], 0)
  const phone = async () => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'e'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((res) => ws.on('open', res))
    await until(() => got.find((m) => m.type === 'hello'))
    return { ws, got, hello: got.find((m) => m.type === 'hello'), send: (m) => ws.send(JSON.stringify(m)) }
  }
  return { app, phone, said, state }
}

const requestFiles = (sw) => { try { return fs.readdirSync(path.join(sw, 'requests')).filter((f) => !f.endsWith('.result.json')) } catch { return [] } }
const readRequest = (sw, f) => JSON.parse(fs.readFileSync(path.join(sw, 'requests', f), 'utf8'))

async function main() {
  const now = Date.now()
  const extDir = installFakeSwitcher(HOME, { version: '1.5.0', requests: true })
  const sw = switcherRoot(HOME, now)
  const fake = require(path.join(extDir, 'lib', 'requests.js'))

  console.log('pinning a chat from the phone')
  {
    const { app, phone, state, said } = await hubWith(HOME, sw, { pinPollMs: 20, pinSweepMs: 50, pinGiveUpMs: 1500 })
    const p = await phone()
    check('the phone learns pinning is possible', p.hello.overview.canPin === true && p.hello.pinning.length === 0)
    check('a chat tells the phone what it is pinned to', p.hello.sessions.find((s) => s.id === 'c:' + CHAT).pinned === null)

    p.send({ type: 'pinChat', chatId: 'c:' + CHAT, account: 'work' })
    const asked = await until(() => requestFiles(sw)[0])
    const req = asked && readRequest(sw, asked)
    check('asks the Switcher: kind, chat, account, from the hub, with the phone\'s name',
      req && req.kind === 'pinChat' && req.sessionId === CHAT && req.account === 'work' && req.from === 'hub' && typeof req.device === 'string' && req.device.length > 0 && typeof req.at === 'number', JSON.stringify(req))
    const pending = await until(() => p.got.filter((m) => m.type === 'pinning').at(-1))
    const late = await phone()
    check('every phone is told it is waiting, and a phone that connects later too', pending.pinning.length === 1 && pending.pinning[0].chatId === 'c:' + CHAT && pending.pinning[0].account === 'work' &&
      late.hello.pinning.length === 1)
    late.ws.close()
    p.send({ type: 'pinChat', chatId: 'c:' + CHAT, account: 'work' })
    const twice = await until(() => p.got.find((m) => m.type === 'pinResult' && m.state === 'refused'))
    check('a second request for the same chat is refused while the first waits, and nothing more is written', twice && /still waiting/.test(twice.text) && requestFiles(sw).length === 1)
    await sleep(120)
    check('the hub asks the Switcher to tidy up old requests as it waits', fake.sweeps() >= 1)

    state.pin = { name: 'work', label: 'work' }
    write(path.join(sw, 'requests', req.id + '.result.json'), { ok: true, state: 'reopened', text: 'Pinned "Fix the build" to work and reopened it.', at: Date.now() })
    const done = await until(() => p.got.find((m) => m.type === 'pinResult' && m.state === 'reopened'))
    check('the Switcher\'s answer reaches the phone in its words', done && done.ok === true && done.chatId === 'c:' + CHAT && done.kind === 'pinChat' && /reopened/.test(done.text))
    const sessions = await until(() => { const s = p.got.filter((m) => m.type === 'sessions').at(-1); return s && s.sessions.find((x) => x.id === 'c:' + CHAT).pinned ? s : null })
    check('the chat list follows: it now says which account it is pinned to', sessions && sessions.sessions.find((x) => x.id === 'c:' + CHAT).pinned.name === 'work')
    const after = await phone()
    check('and nothing is waiting any more', after.hello.pinning.length === 0)
    after.ws.close()

    p.send({ type: 'unpinChat', chatId: 'c:' + CHAT })
    const un = await until(() => requestFiles(sw).map((f) => readRequest(sw, f)).find((r) => r.kind === 'unpinChat'))
    check('unpinning asks too, with no account', un && un.sessionId === CHAT && !('account' in un))
    write(path.join(sw, 'requests', un.id + '.result.json'), { ok: true, state: 'unpinned', text: 'Unpinned.', at: Date.now() })
    const unDone = await until(() => p.got.find((m) => m.type === 'pinResult' && m.state === 'unpinned'))
    check('and the answer comes back', unDone && unDone.ok && unDone.kind === 'unpinChat')

    for (const [state, ok] of [['waiting', true], ['needs-reopen', true], ['expired', false]]) {
      const before = requestFiles(sw).length
      p.send({ type: 'pinChat', chatId: 'c:' + CHAT, account: 'work' })
      await until(() => requestFiles(sw).length > before)
      const r = fake.submitted.at(-1)
      write(path.join(sw, 'requests', r.id + '.result.json'), { ok, state, text: 'text for ' + state, at: Date.now() })
      const m = await until(() => p.got.find((x) => x.type === 'pinResult' && x.state === state))
      check('the state "' + state + '" is passed on with its words', m && m.ok === ok && m.text === 'text for ' + state)
    }

    const written = requestFiles(sw).length
    const refusals = []
    const next = async (what, msg, re) => {
      const n = p.got.filter((m) => m.type === 'pinResult').length
      p.send(msg)
      const m = await until(() => p.got.filter((x) => x.type === 'pinResult')[n])
      refusals.push([what, !!m && m.ok === false && m.state === 'refused' && re.test(m.text), m && m.text])
    }
    await next('an account with no usable pinning login', { type: 'pinChat', chatId: 'c:' + CHAT, account: 'side' }, /no pinning login/)
    await next('an account that isn\'t saved', { type: 'pinChat', chatId: 'c:' + CHAT, account: '../../evil' }, /isn't one of your saved accounts/)
    await next('a terminal chat', { type: 'pinChat', chatId: 'c:' + TERM, account: 'work' }, /chats in VS Code/)
    await next('a chat nobody knows', { type: 'pinChat', chatId: 'c:nope', account: 'work' }, /chats in VS Code/)
    await next('unpinning a terminal chat', { type: 'unpinChat', chatId: 'c:' + TERM }, /chats in VS Code/)
    for (const [what, ok, text] of refusals) check('refused in words: ' + what, ok, text)
    check('and none of them wrote a request', requestFiles(sw).length === written)

    const before = requestFiles(sw).length
    p.send({ type: 'pinChat', chatId: 'c:' + CHAT, account: 'work' })
    await until(() => requestFiles(sw).length > before)
    const gone = await until(() => p.got.find((m) => m.type === 'pinResult' && m.state === 'timeout'), 4000)
    check('with no answer the phone is told, in words, after the wait', gone && gone.ok === false && /Is it open on the PC/.test(gone.text))
    check('the log never has a session id or a login', said.length > 0 && !said.some((m) => m.includes(CHAT) || /credentials/.test(m)), said.join(' | '))
    p.ws.close()
    await app.close()
  }

  console.log('a Switcher that tells which VS Code windows are open (requests.alive)')
  {
    const awHome = fs.mkdtempSync(path.join(HOME, 'alive-'))
    installFakeSwitcher(awHome, { version: '1.5.1', requests: true, alive: true })
    const awSw = switcherRoot(awHome, now)
    const { app, phone } = await hubWith(awHome, awSw, { pinPollMs: 20, pinSweepMs: 50, pinGiveUpMs: 1500 })
    const p = await phone()
    const alivePath = path.join(awSw, 'alive-test.json')
    const asks = async (msg) => {
      const n = p.got.filter((m) => m.type === 'pinResult').length
      p.send(msg)
      return until(() => p.got.filter((x) => x.type === 'pinResult')[n], 1500)
    }
    const pin = { type: 'pinChat', chatId: 'c:' + CHAT, account: 'work' }
    const none = await asks(pin)
    check('no VS Code window open: answered at once, in words, nothing written', none && none.ok === false && none.state === 'refused' && /isn't open on the PC/.test(none.text) && requestFiles(awSw).length === 0, JSON.stringify(none))
    const noUn = await asks({ type: 'unpinChat', chatId: 'c:' + CHAT })
    check('unpinning is held to the same rule', noUn && noUn.state === 'refused' && /isn't open on the PC/.test(noUn.text) && requestFiles(awSw).length === 0, JSON.stringify(noUn))
    write(alivePath, [{ pid: 1, at: Date.now(), version: '1.5.0' }])
    const old = await asks(pin)
    check('windows still on an older Switcher: "VS Code needs a reload to use this", nothing written', old && old.ok === false && /needs a reload/.test(old.text) && requestFiles(awSw).length === 0, JSON.stringify(old))
    write(alivePath, [{ pid: 1, at: Date.now(), version: '1.5.0' }, { pid: 2, at: Date.now(), version: '1.5.1' }])
    p.send(pin)
    const sent = await until(() => requestFiles(awSw)[0])
    check('one window on the installed version is enough: the request is written', !!sent)
    p.ws.close()
    await app.close()
  }

  console.log('a Switcher before 1.5')
  {
    const oldHome = fs.mkdtempSync(path.join(HOME, 'old-'))
    installFakeSwitcher(oldHome, { version: '1.4.2' })
    const oldSw = switcherRoot(oldHome, now)
    const { app, phone } = await hubWith(oldHome, oldSw)
    const p = await phone()
    check('the phone is told pinning is not possible, and nothing else changes', p.hello.overview.canPin === false && p.hello.overview.canAct === true && p.hello.overview.canLogins === true)
    p.send({ type: 'pinChat', chatId: 'c:' + CHAT, account: 'work' })
    const no = await until(() => p.got.find((m) => m.type === 'pinResult'))
    check('a request anyway is refused, in words, and writes nothing', no && !no.ok && /Switcher 1\.5/.test(no.text) && requestFiles(oldSw).length === 0)
    p.ws.close()
    await app.close()
    const halfHome = fs.mkdtempSync(path.join(HOME, 'half-'))
    installFakeSwitcher(halfHome, { version: '1.5.0', requests: true, extra: { 'requests.js': 'module.exports = { submit() {}, result() {} }' } })
    const log = []
    const half = new SwitcherActions({ home: halfHome, log: (m) => log.push(m) })
    check('a requests.js lacking a function is off, and the log names it, once', !half.canPin() && !half.canPin() && log.filter((m) => /lacks requests\.sweep/.test(m)).length === 1)
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
