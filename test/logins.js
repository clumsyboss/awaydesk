const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

const HOME = os.homedir()
assert.ok(process.env.CLAUDE_HUB_LOGINS_TEST === '1' && inTemp(HOME), 'run this from test/run.js, with a throwaway home folder')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Accounts } = require('../src/accounts')
const { SwitcherActions } = require('../src/switcher')
const { Logins } = require('../src/logins')
const { Push } = require('../src/push')
const { installFakeSwitcher, FAKE_CLAUDE } = require('./fake-switcher')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 5000)
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(10) }
}
const DAY = 24 * 3600 * 1000
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)) }

function switcherRoot(home, now) {
  const sw = path.join(home, '.claude-switcher')
  write(path.join(sw, 'profiles', 'work.enc'), 'not read')
  write(path.join(sw, 'profiles', 'side.enc'), 'not read')
  write(path.join(sw, 'profiles', 'work.meta.json'), { email: 'work@example.com', accountUuid: 'uuid-work', loginExpiresAt: now + 2.5 * DAY })
  write(path.join(sw, 'profiles', 'side.meta.json'), { email: 'side@example.com', accountUuid: 'uuid-side', loginExpiresAt: now + 20 * DAY })
  write(path.join(sw, 'pinning', 'work.json'), { v: 1, email: 'work@example.com', accountUuid: 'uuid-work', expiresAt: now - DAY })
  write(path.join(sw, 'registry.json'), { accounts: [], pins: { [path.join(home, 'code', 'app')]: 'work', [path.join(home, 'code', 'site')]: 'gone' } })
  write(path.join(sw, 'chat-pins.tsv'), 'aaaaaaaa-1111-4222-8333-444444444444\twork\tFix the build\nbbbbbbbb-1111-4222-8333-444444444444\twork\t\n')
  write(path.join(home, '.claude.json'), { oauthAccount: { emailAddress: 'work@example.com', accountUuid: 'uuid-work' } })
  return sw
}

async function hubWith(home, sw, extra) {
  const said = []
  const app = createServer(Object.assign({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no chats here') } }),
    accounts: new Accounts({ home, switcherRoot: sw }), chats: { list: () => [], recent: () => [] },
    playground: home, statePath: path.join(home, 'state.json'), devicesPath: path.join(home, 'devices.json'),
    pushPath: path.join(home, 'push.json'), remindersPath: path.join(home, 'login-reminders.json'), log: (m) => said.push(m) }, extra))
  const [{ port }] = await app.listen(['127.0.0.1'], 0)
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'e'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
  const got = []
  ws.on('message', (d) => got.push(JSON.parse(String(d))))
  await new Promise((res) => ws.on('open', res))
  const hello = await until(() => got.find((m) => m.type === 'hello'))
  return { app, ws, got, hello, said, port }
}

async function main() {
  const now = Date.now()
  const fakeClaude = path.join(HOME, 'fake-claude.js')
  fs.writeFileSync(fakeClaude, FAKE_CLAUDE)
  const extDir = installFakeSwitcher(HOME)
  const exe = path.join(HOME, '.vscode', 'extensions', 'anthropic.claude-code-2.0.0-win32-x64', 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude')
  write(exe, '')
  const sw = switcherRoot(HOME, now)
  const lib = (f) => require(path.join(extDir, 'lib', f))

  console.log('logins and pins on the phone')
  {
    const { app, ws, hello } = await hubWith(HOME, sw)
    const ov = hello.overview
    const work = ov.accounts.find((a) => a.name === 'work')
    const side = ov.accounts.find((a) => a.name === 'side')
    check('the phone learns it can show logins and sign in', ov.canLogins === true && ov.canSignIn === true)
    check('each account\'s main login: days left, and amber under 5 days', work.logins.main.daysLeft === 2 && work.logins.main.state === 'soon' &&
      side.logins.main.daysLeft === 19 && side.logins.main.state === 'ok')
    check('its pinning login, red once ended, and none where there isn\'t one', work.logins.pinning.state === 'expired' && work.logins.pinning.daysLeft === 0 &&
      side.logins.pinning === null)
    check('its pins: chats with their titles, and folders', JSON.stringify(work.pinned.chats) === JSON.stringify([
      { id: 'aaaaaaaa-1111-4222-8333-444444444444', title: 'Fix the build' }, { id: 'bbbbbbbb-1111-4222-8333-444444444444', title: null }]) &&
      JSON.stringify(work.pinned.folders) === JSON.stringify([path.join(HOME, 'code', 'app')]) &&
      side.pinned.chats.length === 0 && side.pinned.folders.length === 0)
    check('no login is sent to the phone', !JSON.stringify(hello).includes('fake-rt') && !JSON.stringify(hello).includes('fake-at'))
    ws.close()
    await app.close()
  }

  console.log('an older Switcher')
  {
    const oldHome = fs.mkdtempSync(path.join(HOME, 'old-'))
    installFakeSwitcher(oldHome, { version: '1.3.0', omit: ['logins.js', 'signin.js', 'chatpins.js', 'profiles.js', 'claude.js'] })
    const oldSw = switcherRoot(oldHome, now)
    const { app, ws, got, hello, said } = await hubWith(oldHome, oldSw)
    const work = hello.overview.accounts.find((a) => a.name === 'work')
    check('shows the phone exactly what it did before: no logins, pins or sign-in', hello.overview.canAct === true && !('canLogins' in hello.overview) &&
      !('canSignIn' in hello.overview) && !('logins' in work) && !('pinned' in work) && Array.isArray(work.pins))
    ws.send(JSON.stringify({ type: 'signIn', name: 'work', kind: 'pinning' }))
    const no = await until(() => got.find((m) => m.type === 'signinDone'))
    check('and a sign-in asked for anyway is refused, in words', no && !no.ok && /1\.4 or later/.test(no.text) && !said.some((m) => /signing in/.test(m)))
    ws.close()
    await app.close()
    const halfHome = fs.mkdtempSync(path.join(HOME, 'half-'))
    installFakeSwitcher(halfHome, { extra: { 'chatpins.js': 'module.exports = {}' } })
    const log = []
    const half = new SwitcherActions({ home: halfHome, log: (m) => log.push(m) })
    check('a Switcher lacking one of the functions shows no logins, and the log names it, once', !half.loginsLib() && !half.loginsLib() && half.available() &&
      log.filter((m) => /lacks chatpins\.read/.test(m)).length === 1)
  }

  console.log('login reminders')
  {
    const sent = []
    const push = new Push(path.join(HOME, 'r-push.json'), { send: async (sub, payload) => { sent.push({ to: sub.endpoint, p: JSON.parse(payload) }) } })
    const sub = (n) => ({ endpoint: 'https://push.example/' + n, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } })
    const switcher = new SwitcherActions({ home: HOME })
    const file = path.join(HOME, 'r-state.json')
    const logins = new Logins({ switcher, root: sw, push, file, labelOf: (n) => n.toUpperCase() })
    const accountsAt = (t) => { const ov = new Accounts({ home: HOME, switcherRoot: sw }).overview(t); logins.decorate(ov, t); return ov.accounts }

    let r = await logins.remind(accountsAt(now), now)
    const st = JSON.parse(fs.readFileSync(file, 'utf8'))
    check('with no device to tell, a reminder waits a day (the Switcher\'s "Not now")', r.length === 0 && Object.keys(st.snoozed).length === 2 && Object.keys(st.done).length === 0)
    push.subscribe('phone', sub(1))
    push.subscribe('tablet', sub(2), { logins: false })
    r = await logins.remind(accountsAt(now + 3600e3), now + 3600e3)
    check('and isn\'t sent while put off', r.length === 0 && sent.length === 0)
    const later = now + DAY + 60e3
    r = await logins.remind(accountsAt(later), later)
    check('then goes, at 3 days left and once ended, only to devices that want them', r.length === 2 && sent.length === 2 && sent.every((s) => s.to === 'https://push.example/1') &&
      r.some((x) => x.which === 'main' && x.kind === '3-days') && r.some((x) => x.which === 'pinning' && x.kind === 'expired'))
    const main = sent.find((s) => /main login/.test(s.p.title))
    check('saying which login, and a tap opens that account', main.p.title === 'WORK\'s main login ends in 3 days' && main.p.url === '/#accounts=work' &&
      /Sign in again/.test(main.p.body) && sent.find((s) => /pinning/.test(s.p.title)).p.title === 'WORK\'s pinning login has ended')
    r = await logins.remind(accountsAt(later + 60e3), later + 60e3)
    check('each is sent once', r.length === 0 && sent.length === 2)
    const lastDay = now + 2 * DAY
    r = await logins.remind(accountsAt(lastDay), lastDay)
    check('on the last day, its own reminder, once', r.length === 1 && r[0].kind === 'last-day' && sent.at(-1).p.title === 'WORK\'s main login ends today' &&
      (await logins.remind(accountsAt(lastDay + 1000), lastDay + 1000)).length === 0)
    const ended = now + 3 * DAY
    r = await logins.remind(accountsAt(ended), ended)
    check('and once it has ended', r.length === 1 && r[0].kind === 'expired' && r[0].which === 'main')
    check('the hub keeps its own record, never the Switcher\'s reminders.json', fs.existsSync(file) && !fs.existsSync(path.join(sw, 'reminders.json')))
    const s2 = []
    const push2 = new Push(path.join(HOME, 'r2-push.json'), { send: async (s, p) => { s2.push(JSON.parse(p)) } })
    push2.subscribe('phone', sub(3))
    const { app, ws } = await hubWith(HOME, sw, { push: push2, remindersPath: path.join(HOME, 'r2-state.json'), scanMs: 30, remindMs: 20 })
    await until(() => s2.length === 2)
    await sleep(150)
    check('the hub sends them as it reads your accounts, each once', s2.length === 2 && s2.every((p) => p.url === '/#accounts=work'))
    ws.close()
    await app.close()
  }

  console.log('signing in from the phone')
  {
    const spawned = []
    const signinSpawn = (bin, args, opts) => { spawned.push({ bin, args }); return cp.spawn(process.execPath, [fakeClaude, ...args], opts) }
    const { app, ws, got, said } = await hubWith(HOME, sw, { signinSpawn, signinPollMs: 30 })
    const adopted = lib('logins.js').calls
    const signinDirs = () => { try { return fs.readdirSync(path.join(sw, 'accounts')).filter((n) => n.startsWith('.hub-signin-')) } catch { return [] } }
    const nextDone = async (n) => until(() => got.filter((m) => m.type === 'signinDone').length >= n && got.filter((m) => m.type === 'signinDone')[n - 1], 8000)
    const lastState = () => got.filter((m) => m.type === 'signin').at(-1)

    ws.send(JSON.stringify({ type: 'signIn', name: 'work', kind: 'pinning' }))
    const open = await until(() => { const s = lastState(); return s && s.signin && s.signin.url ? s.signin : null })
    check('the phone gets the link Claude Code printed, to open', open && open.phase === 'open' && open.kind === 'pinning' && open.name === 'work' &&
      open.url.startsWith('https://claude.example/oauth/authorize?'))
    check('claude ran as the .exe inside Claude Code\'s extension (the one on the PATH is a .cmd), with the account\'s email',
      spawned[0].bin === exe && JSON.stringify(spawned[0].args) === JSON.stringify(['auth', 'login', '--email', 'work@example.com']))
    check('in a fresh folder of its own, where the Switcher makes its sign-in folders', signinDirs().length === 1)
    ws.send(JSON.stringify({ type: 'signIn', name: 'side', kind: 'main' }))
    const busy = await nextDone(1)
    check('one sign-in at a time', busy && !busy.ok && busy.refused && /under way/.test(busy.text) && spawned.length === 1)
    ws.send(JSON.stringify({ type: 'signInCode', code: 'good-code' }))
    let done = await nextDone(2)
    check('the pasted code finishes it, and the Switcher takes it as the pinning login', done && done.ok && /Added a pinning login for work\. It lasts 29 days/.test(done.text) &&
      adopted.length === 1 && adopted[0].mode === 'pinning' && adopted[0].active === true)
    check('the pinning login is saved, and the sign-in folder is gone', lib('logins.js').info(sw, 'work').daysLeft === 29 && signinDirs().length === 0 &&
      lastState().signin === null)
    const updated = await until(() => got.filter((m) => m.type === 'accounts').map((m) => m.overview.accounts.find((a) => a.name === 'work')).find((a) => a.logins.pinning && a.logins.pinning.state === 'ok'))
    check('and the phone sees the new pinning login', !!updated && updated.logins.pinning.daysLeft === 29)

    ws.send(JSON.stringify({ type: 'signIn', name: 'work', kind: 'main' }))
    await until(() => lastState().signin && lastState().signin.url)
    ws.send(JSON.stringify({ type: 'signInCode', code: 'good-code' }))
    done = await nextDone(3)
    check('Sign in again on an account that pins keeps the old login for pinning, and warns when it ends soon', done && done.ok && adopted[1].mode === 'main-keep-old-for-pinning' &&
      /Signed work in again\. It lasts 29 days\. It's in use on the PC now\. The previous login is kept for pinning \(2 days left\)\. It ends soon/.test(done.text))
    ws.send(JSON.stringify({ type: 'signIn', name: 'side', kind: 'main' }))
    await until(() => lastState().signin && lastState().signin.url)
    ws.send(JSON.stringify({ type: 'signInCode', code: 'side-code' }))
    done = await nextDone(4)
    check('and on one that doesn\'t pin, just renews the main login (not the live account)', done && done.ok && adopted[2].mode === 'main-only' && adopted[2].active === false &&
      !/in use on the PC/.test(done.text))

    const before = fs.readFileSync(path.join(sw, 'pinning', 'work.json'), 'utf8')
    ws.send(JSON.stringify({ type: 'signIn', name: 'work', kind: 'pinning' }))
    await until(() => lastState().signin && lastState().signin.url)
    ws.send(JSON.stringify({ type: 'signInCode', code: 'other-code' }))
    done = await nextDone(5)
    check('a different account saves nothing, and says which it was', done && !done.ok && done.differentAccount === 'someone@example.com' &&
      /signed in as someone@example\.com, not work, so nothing was saved/.test(done.text) &&
      fs.readFileSync(path.join(sw, 'pinning', 'work.json'), 'utf8') === before && signinDirs().length === 0)

    ws.send(JSON.stringify({ type: 'signIn', name: 'side', kind: 'pinning' }))
    await until(() => lastState().signin && lastState().signin.url)
    const run = lib('signin.js').runs.at(-1)
    ws.send(JSON.stringify({ type: 'signInCancel' }))
    done = await nextDone(6)
    await until(() => run.child.exitCode !== null || run.child.signalCode !== null)
    check('Cancel stops claude, saves nothing, and cleans up', done && !done.ok && /cancelled/.test(done.text) && (run.child.exitCode !== null || run.child.signalCode !== null) &&
      signinDirs().length === 0 && adopted.length === 4 && !fs.existsSync(path.join(sw, 'pinning', 'side.json')))
    ws.send(JSON.stringify({ type: 'signInCode', code: 'good-code' }))
    done = await nextDone(7)
    check('a code with no sign-in waiting is refused', done && !done.ok && /no sign-in waiting/.test(done.text))
    ws.send(JSON.stringify({ type: 'signIn', name: '../../evil', kind: 'pinning' }))
    ws.send(JSON.stringify({ type: 'signIn', name: 'side', kind: 'sideways' }))
    done = await nextDone(8)
    check('only a saved account, and only the two kinds', done && !done.ok && /isn't a kind/.test(done.text) && got.filter((m) => m.type === 'signinDone').length === 8)
    check('the log never has the link\'s query string or a code', said.length > 0 && !said.some((m) => /SECRET-STATE|good-code|other-code|side-code|oauth\/authorize\?/.test(m)), said.join(' | '))

    ws.close()
    await app.close()
    write(path.join(sw, 'accounts', '.hub-signin-deadbeef0000', '.credentials.json'), '{}')
    const again = await hubWith(HOME, sw, { signinSpawn, signinPollMs: 30 })
    again.ws.send(JSON.stringify({ type: 'signIn', name: 'side', kind: 'pinning' }))
    await until(() => { const s = again.got.filter((m) => m.type === 'signin').at(-1); return s && s.signin && s.signin.url })
    check('a sign-in folder a crash left behind is cleared', !fs.existsSync(path.join(sw, 'accounts', '.hub-signin-deadbeef0000')) && signinDirs().length === 1)
    again.ws.close()
    await again.app.close()
    await until(() => signinDirs().length === 0)
    check('closing the hub stops a sign-in under way, and cleans up', signinDirs().length === 0)
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
