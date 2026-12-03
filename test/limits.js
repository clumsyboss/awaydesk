const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

const HOME = os.homedir()
assert.ok(process.env.CLAUDE_HUB_LIMITS_TEST === '1' && inTemp(HOME), 'run this from test/run.js, with a throwaway home folder')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Accounts } = require('../src/accounts')
const { SwitcherActions, NEEDS_WAITING } = require('../src/switcher')
const { Limits, clockText } = require('../src/limits')
const { Notifier } = require('../src/notifier')
const { Push } = require('../src/push')
const { installFakeSwitcher } = require('./fake-switcher')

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
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)) }
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const HOUR = 3600 * 1000

const NOON = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate(), 12, 0, 0).getTime()
const at = (h, m) => new Date(new Date(NOON).setHours(h, m, 0, 0)).getTime()
const iso = (ms) => new Date(ms).toISOString()

function switcherRoot(home, usage) {
  const sw = path.join(home, '.claude-switcher')
  for (const [n, id] of [['work', 'uuid-work'], ['personal', 'uuid-personal']]) {
    write(path.join(sw, 'profiles', n + '.enc'), 'not read')
    write(path.join(sw, 'profiles', n + '.meta.json'), { email: n + '@example.com', accountUuid: id })
  }
  write(path.join(sw, 'registry.json'), { accounts: [{ name: 'work', label: 'Work' }, { name: 'personal', label: 'Personal' }], liveLog: [{ name: 'work', at: NOON - 5 * HOUR }] })
  write(path.join(home, '.claude.json'), { oauthAccount: { emailAddress: 'work@example.com', accountUuid: 'uuid-work' } })
  setUsage(sw, usage || {})
  return sw
}

function setUsage(sw, usage) {
  for (const [n, id] of [['work', 'uuid-work'], ['personal', 'uuid-personal']]) {
    const u = usage[n] || {}
    const limits = []
    if (u.session) limits.push({ kind: 'session', percent: u.session[0], resets_at: iso(u.session[1]) })
    if (u.weekly) limits.push({ kind: 'weekly_all', percent: u.weekly[0], resets_at: iso(u.weekly[1]) })
    write(path.join(sw, 'usage', id + '.json'), { fetchedAtMs: NOON, utilization: { limits } })
  }
}

const setRegistry = (sw, patch) => write(path.join(sw, 'registry.json'), Object.assign(read(path.join(sw, 'registry.json')), patch))
const setState = (sw, state) => write(path.join(sw, 'autocontinue.json'), state)

function transcript(dir, id, stopped) {
  const file = path.join(dir, id + '.jsonl')
  const lines = [{ type: 'user', uuid: 'u1', message: { content: 'go' } }]
  lines.push(stopped
    ? { type: 'assistant', uuid: 'a1', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: 'You\'ve hit your session limit · resets 4:10pm (Asia/Dubai)' }] } }
    : { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'On it.' }] } })
  write(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

const sub = (n) => ({ endpoint: 'https://push.example/' + n, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } })

async function main() {
  const extDir = installFakeSwitcher(HOME)
  const ac = require(path.join(extDir, 'lib', 'autocontinue.js'))
  const sw = switcherRoot(HOME, { work: { session: [40, at(16, 10)], weekly: [30, at(16, 10) + 3 * 24 * HOUR] }, personal: { session: [10, at(17, 0)], weekly: [10, at(17, 0) + 3 * 24 * HOUR] } })
  const chatsDir = path.join(HOME, 'chats')

  console.log('limit news')
  {
    let clock = NOON
    const sent = []
    const push = new Push(path.join(HOME, 'n-push.json'), { send: async (s, p) => { sent.push({ to: s.endpoint, p: JSON.parse(p) }) } })
    push.subscribe('phone', sub(1))
    push.subscribe('tablet', sub(2), { limits: false })
    let away = true
    const visible = new Set()
    const notifier = new Notifier({ push, away: () => away, visible: (id) => visible.has(id), now: () => clock })
    const accounts = new Accounts({ home: HOME, switcherRoot: sw })
    const switcher = new SwitcherActions({ home: HOME, root: sw, labelOf: (n) => accounts.labelOf(n) })
    const file = path.join(HOME, 'n-limits.json')
    const limits = new Limits({ switcher, accounts, notifier, root: sw, file, now: () => clock })
    const run = async () => { const told = await limits.check(new Accounts({ home: HOME, switcherRoot: sw }).overview(clock).accounts); return told }
    const tell = (told) => told.map((t) => t.title).join(' | ')

    let told = await run()
    check('the first look only notes what is true: nothing is sent, so turning this on is quiet', told.length === 0 && sent.length === 0 && read(file).started === NOON)

    setUsage(sw, { work: { session: [91, at(16, 10)], weekly: [30, at(16, 10) + 3 * 24 * HOUR] }, personal: { session: [10, at(17, 0)] } })
    clock += 60e3
    told = await run()
    check('an account reaching 90% of its 5-hour limit: one notification, with the reset time', told.length === 1 && told[0].title === 'Work is at 90% of its 5-hour limit' &&
      told[0].body === 'Resets 4:10 pm.' && sent.length === 1 && sent[0].to === 'https://push.example/1')
    check('a tap opens that account', sent[0].p.url === '/#accounts=work' && sent[0].p.tag === 'limit:work:session:ninety')
    check('a device that turned limit news off hears nothing', !sent.some((s) => s.to === 'https://push.example/2'))
    clock += 20 * 60e3
    check('not said again while the window goes on', (await run()).length === 0 && sent.length === 1)
    setUsage(sw, { work: { session: [93, at(16, 10) + 4000], weekly: [30, at(16, 10) + 3 * 24 * HOUR] } })
    check('and a reset time that drifts a few seconds is still the same window', (await run()).length === 0)

    setUsage(sw, { work: { session: [100, at(16, 10)] } })
    told = await run()
    check('out is its own news, urgent, with when it is back', told.length === 1 && told[0].title === 'Work is out until 4:10 pm' && told[0].body === 'Its 5-hour limit is used up.')
    check('and not said twice', (await run()).length === 0)

    setUsage(sw, { work: { session: [12, at(21, 10)] } })
    await run()
    setUsage(sw, { work: { session: [92, at(21, 10)] } })
    told = await run()
    check('a new window brings its own 90% news', told.length === 1 && told[0].title === 'Work is at 90% of its 5-hour limit' && told[0].body === 'Resets 9:10 pm.')

    const wk = at(16, 10) + 2 * 24 * HOUR
    setUsage(sw, { work: { session: [5, at(21, 10)], weekly: [96, wk] } })
    told = await run()
    check('weekly says so, with the day', told.length === 1 && told[0].title === 'Work is at 90% of its weekly limit' && /^Resets [A-Z][a-z]{2} 4:10 pm\.$/.test(told[0].body), told.map((t) => t.body).join())
    check('straight to out at the same window: only "out", the 90% mark is just noted', (await (async () => {
      setUsage(sw, { personal: { weekly: [100, wk] } })
      const t = await run()
      return t.length === 1 && /^Personal is out until/.test(t[0].title) && /weekly/.test(t[0].body)
    })()))

    setUsage(sw, { work: { session: [5, at(23, 0)] }, personal: { session: [95, at(23, 30)] } })
    sent.length = 0
    away = false
    told = await run()
    check('a device that wants VS Code news only while away hears nothing at the PC, and the news is done with', told.length === 0 && sent.length === 0)
    away = true
    check('and it isn\'t kept for later', (await run()).length === 0)
    setUsage(sw, { personal: { session: [5, at(23, 30)] } })
    await run()
    setUsage(sw, { personal: { session: [91, at(23, 40)] } })
    visible.add('phone')
    told = await run()
    check('a device with the app open is passed over: it sees for itself', told.length === 0 && sent.length === 0)
    visible.delete('phone')

    push.send = async () => { const e = new Error('down'); e.statusCode = 500; throw e }
    setUsage(sw, { work: { session: [5, at(23, 50)] }, personal: { session: [5, at(23, 50)] } })
    await run()
    setUsage(sw, { work: { session: [97, at(23, 59)] } })
    told = await run()
    check('when the push service fails, nothing is marked told', told.length === 0 && !Object.keys(read(file).windows).some((k) => k === 'work|session|ninety' && read(file).windows[k].resetsAt === at(23, 59)))
    push.send = async (s, p) => { sent.push({ to: s.endpoint, p: JSON.parse(p) }) }
    clock += 40e3
    told = await run()
    check('and the next look sends it', told.length === 1 && /^Work is at 90%/.test(told[0].title))

    sent.length = 0
    clock += 3600e3
    const liveAt = clock - 20e3
    setRegistry(sw, { liveLog: [{ name: 'work', at: NOON - 5 * HOUR }, { name: 'personal', at: liveAt }] })
    told = await run()
    check('a switch nothing of auto-continue explains (made at the PC or from the phone) is not news', told.length === 0 && sent.length === 0)
    setState(sw, { stops: { s1: { id: 's1', chat: 'cccccccc-1111-4222-8333-444444444444', title: 'Fix login page', account: 'work', kind: 'session', to: 'personal', state: 'sent', at: clock - 60e3 } }, keepAlive: {}, early: {} })
    clock += 60e3
    setRegistry(sw, { liveLog: [{ name: 'work', at: NOON - 5 * HOUR }, { name: 'personal', at: clock - 20e3 }] })
    told = await run()
    check('auto-continue\'s switch to Personal: who it moved to, who hit the limit, which chat', told.length === 1 && told[0].title === 'Auto-continue switched to Personal: Work hit its limit' &&
      told[0].body === '"Fix login page" stopped at its 5-hour limit and carries on there.' && told[0].url === '/#accounts=personal', tell(told))
    check('once', (await run()).length === 0)
    clock += 60e3
    setRegistry(sw, { liveLog: [{ name: 'personal', at: clock - 20e3 }, { name: 'work', at: clock - 5e3 }] })
    setState(sw, { stops: {}, keepAlive: {}, early: { lastAt: clock - 30e3, handled: { 'personal@x': clock - 30e3 } } })
    told = await run()
    check('an early switch, before any limit stopped anything, says so', told.length === 1 && told[0].title === 'Auto-continue switched to Work early' && /Personal was close to its limit/.test(told[0].body), tell(told))
    clock += 20 * 60e3
    setRegistry(sw, { liveLog: [{ name: 'work', at: clock - 17 * 60e3 }, { name: 'personal', at: clock - 16 * 60e3 }] })
    setState(sw, { stops: { s1: { id: 's1', chat: 'c', title: 't', account: 'work', kind: 'session', to: 'personal', state: 'sent', at: clock - 18 * 60e3 } }, keepAlive: {}, early: {} })
    check('a switch older than 15 minutes is no longer news', (await run()).length === 0)

    sent.length = 0
    clock += 3600e3
    const old = clock - 6 * HOUR
    setRegistry(sw, { liveLog: [{ name: 'work', at: old }, { name: 'personal', at: clock - 20e3 }] })
    setState(sw, { stops: { m1: { id: 'm1', chat: 'c', title: 'Fix login page', account: 'work', kind: 'session', to: 'personal', state: 'continued', at: clock - 60e3 } }, keepAlive: {}, early: {} })
    told = await run()
    check('limit case: the auto-continue own switch is told', told.length === 1 && told[0].title === 'Auto-continue switched to Personal: Work hit its limit', tell(told))
    clock += 3600e3
    setRegistry(sw, { liveLog: [{ name: 'work', at: old }, { name: 'personal', at: clock - 3600e3 - 20e3 }, { name: 'work', at: clock - 20e3 }] })
    check('limit case: you switching back to Work by hand an hour later is not news', (await run()).length === 0)
    clock += 55 * 60e3
    setRegistry(sw, { liveLog: [{ name: 'work', at: old }, { name: 'personal', at: clock - 115 * 60e3 - 20e3 }, { name: 'work', at: clock - 55 * 60e3 - 20e3 }, { name: 'personal', at: clock - 20e3 }] })
    told = await run()
    check('limit case: and switching to Personal again from the phone is not announced as auto-continue (the stop explained its first switch only)', told.length === 0 && sent.length === 1, tell(told))
    check('and it is recorded as told, silently, so it is not looked at again', Object.keys(read(file).events).includes('switch|' + (clock - 20e3)))

    clock += 3600e3
    const early = clock - 90e3
    setRegistry(sw, { liveLog: [{ name: 'work', at: old }, { name: 'personal', at: early + 10e3 }, { name: 'work', at: early + 70e3 }] })
    setState(sw, { stops: {}, keepAlive: {}, early: { lastAt: early, handled: { 'work@2026-01-01T00:00:00Z': early } } })
    told = await run()
    check('early case: the early switch is told, and the Switch Back a minute later is not', told.length === 1 && told[0].title === 'Auto-continue switched to Personal early', tell(told))
    clock += 60e3
    setRegistry(sw, { liveLog: [{ name: 'work', at: old }, { name: 'personal', at: early + 10e3 }, { name: 'work', at: early + 70e3 }, { name: 'personal', at: early + 130e3 }] })
    check('early case: one early record explains one switch: a second one to the same account is not announced', (await run()).length === 0)
    clock += 20 * 60e3

    sent.length = 0
    const acFile = path.join(sw, 'autocontinue.json')
    const goodState = { stops: { r9: { id: 'r9', chat: 'c', title: 'Fix login page', account: 'work', kind: 'session', to: 'personal', state: 'sent', at: clock - 60e3 } }, keepAlive: {}, early: {} }
    setRegistry(sw, { liveLog: [{ name: 'work', at: old }, { name: 'personal', at: clock - 20e3 }] })
    setState(sw, goodState)
    fs.writeFileSync(acFile, '{"stops": { "r9": {')
    told = await run()
    check('S1: an unreadable autocontinue.json: nothing is told and the switch is not marked told', told.length === 0 && !Object.keys(read(file).events).includes('switch|' + (clock - 20e3)))
    let threw = false
    try { limits.waiting() } catch { threw = true }
    check('and the waiting list says "unknown" (it throws, so the hub keeps its last list)', threw)
    setState(sw, goodState)
    told = await run()
    check('once it reads again, the switch is told after all', told.length === 1 && told[0].title === 'Auto-continue switched to Personal: Work hit its limit', tell(told))
    fs.rmSync(acFile)
    check('no file at all is an empty state, not an error', Array.isArray(limits.waiting()) && limits.waiting().length === 0)

    clock += 60e3
    sent.length = 0
    const byHand = transcript(chatsDir, 'abcdabcd-1111-4222-8333-444444444444', false)
    setState(sw, { stops: { h1: { id: 'h1', chat: 'abcdabcd-1111-4222-8333-444444444444', file: byHand, title: 'Continued already', account: 'work', kind: 'session', resetAt: at(18, 0), state: 'waiting', at: clock } }, keepAlive: {}, early: {} })
    check('N3: a chat continued by hand since the Switcher marked it waiting is not announced as waiting', (await run()).length === 0)

    clock += 60e3
    sent.length = 0
    setState(sw, { stops: {
      w1: { id: 'w1', chat: 'cccccccc-1111-4222-8333-444444444444', title: 'Fix login page', account: 'work', kind: 'session', resetAt: at(16, 10), state: 'waiting', at: clock },
      w2: { id: 'w2', chat: 'dddddddd-1111-4222-8333-444444444444', title: 'Weekly report', account: 'work', kind: 'weekly', resetAt: at(16, 10) + 2 * 24 * HOUR, to: 'personal', state: 'waiting', at: clock },
      w3: { id: 'w3', chat: 'eeeeeeee-1111-4222-8333-444444444444', title: 'Asked, not waiting', account: 'work', kind: 'session', resetAt: at(16, 10), state: 'asked', at: clock },
    }, keepAlive: {}, early: {} })
    told = await run()
    check('a chat that starts waiting: which chat, whose reset, when', told.some((t) => t.title === '"Fix login page" waits for Work\'s reset at 4:10 pm' && t.body === 'It continues by itself a minute after.' && t.url === '/#waiting'), tell(told))
    check('M2: one that continues on another account says that account has to have room, not whose reset', told.some((t) => /^"Weekly report" waits for Personal to have room at [A-Z][a-z]{2} 4:10 pm$/.test(t.title) && t.body === 'Then it continues on Personal.') &&
      !told.some((t) => /Weekly report.*Work's reset/.test(t.title)), tell(told))
    check('a chat that is only asked about is not waiting yet', told.length === 2)
    check('each once', (await run()).length === 0)
    const again = new Limits({ switcher, accounts, notifier, root: sw, file, now: () => clock })
    check('and a restarted hub does not say it again', (await again.check(new Accounts({ home: HOME, switcherRoot: sw }).overview(clock).accounts)).length === 0)
    check('the hub keeps its own record, never the Switcher\'s files', fs.existsSync(file) && read(file).v === 1)
    check('the clock reads as the Switcher\'s page reads it', clockText(at(16, 10), NOON) === '4:10 pm' && clockText(at(0, 5), NOON) === '12:05 am' && clockText(at(12, 0), NOON) === '12:00 pm')
  }

  console.log('a record that cannot be saved')
  {
    let clock = NOON + 10 * HOUR
    const sent = []
    const push = new Push(path.join(HOME, 'b-push.json'), { send: async (s, p) => { sent.push(JSON.parse(p)) } })
    push.subscribe('phone', sub(5))
    const notifier = new Notifier({ push, away: () => true, visible: () => false, now: () => clock })
    const accounts = new Accounts({ home: HOME, switcherRoot: sw })
    const blocker = path.join(HOME, 'blocker')
    fs.writeFileSync(blocker, 'a file where a folder should be')
    const limits = new Limits({ switcher: null, accounts, notifier, root: sw, file: path.join(blocker, 'x', 'l.json'), now: () => clock })
    const run = async () => { try { return await limits.check(new Accounts({ home: HOME, switcherRoot: sw }).overview(clock).accounts) } catch { return 'write failed' } }
    setUsage(sw, { work: { session: [10, at(23, 0)] } })
    await run()
    setUsage(sw, { work: { session: [95, at(23, 0)] } })
    clock += 60e3
    await run()
    clock += 120e3
    await run()
    check('N4: news is sent once even though the record cannot be written', sent.filter((p) => /^Work is at 90%/.test(p.title)).length === 1, JSON.stringify(sent.map((p) => p.title)))
  }

  console.log('waiting chats')
  {
    const accounts = new Accounts({ home: HOME, switcherRoot: sw })
    const switcher = new SwitcherActions({ home: HOME, root: sw, labelOf: (n) => accounts.labelOf(n) })
    const limits = new Limits({ switcher, accounts, notifier: null, root: sw, file: path.join(HOME, 'w-limits.json'), now: () => NOON })
    const stoppedFile = transcript(chatsDir, 'cccccccc-1111-4222-8333-444444444444', true)
    const movedOn = transcript(chatsDir, 'dddddddd-1111-4222-8333-444444444444', false)
    setState(sw, { stops: {
      b: { id: 'b', chat: 'dddddddd-1111-4222-8333-444444444444', file: movedOn, title: 'Continued by hand', account: 'work', kind: 'session', resetAt: at(16, 10), state: 'waiting', at: NOON },
      a: { id: 'a', chat: 'cccccccc-1111-4222-8333-444444444444', file: stoppedFile, title: 'Fix login page', account: 'work', kind: 'session', resetAt: at(16, 10), state: 'waiting', pinned: true, at: NOON },
      c: { id: 'c', chat: 'eeeeeeee-1111-4222-8333-444444444444', file: stoppedFile, title: 'Already sent', account: 'work', kind: 'session', resetAt: at(16, 10), state: 'sent', at: NOON },
      d: { id: 'd', chat: 'ffffffff-1111-4222-8333-444444444444', file: path.join(chatsDir, 'gone.jsonl'), title: 'Weekly report', account: 'work', kind: 'weekly', resetAt: at(15, 0), to: 'personal', state: 'waiting', at: NOON },
      e: { id: 'e', chat: '99999999-1111-4222-8333-444444444444', title: 'No reset time', account: 'work', kind: 'session', state: 'waiting', at: NOON },
    }, keepAlive: {}, early: {} })
    const list = limits.waiting()
    check('lists the chats auto-continue holds for a reset, soonest first', list && list.map((w) => w.id).join() === 'd,a', list && list.map((w) => w.id).join())
    const a = list.find((w) => w.id === 'a')
    check('each with its title, account, what it waits for, the reset, and when it continues', a.title === 'Fix login page' && a.account === 'Work' && a.waitsFor === '5-hour limit' &&
      a.kind === 'session' && a.resetAt === at(16, 10) && a.continueAt === at(16, 10) + 60000 && a.to === null && a.pinned === true && a.chat === 'c:cccccccc-1111-4222-8333-444444444444')
    const d = list.find((w) => w.id === 'd')
    check('one that moves on to another account says which, and a weekly limit says weekly', d.to === 'Personal' && d.waitsFor === 'weekly limit')
    check('a chat you continued by hand (its file shows it) is not listed, and nor is one past waiting or with no reset', !list.some((w) => ['b', 'c', 'e'].includes(w.id)))
    const calls = ac.calls.filter((c) => c.fn === 'limitStop').length
    limits.waiting()
    check('the chat\'s file is looked at again only when it changes', ac.calls.filter((c) => c.fn === 'limitStop').length === calls)
    fs.appendFileSync(stoppedFile, JSON.stringify({ type: 'user', uuid: 'u2', message: { content: 'continue' } }) + '\n')
    check('and once it has, the chat drops off', !limits.waiting().some((w) => w.id === 'a'))

    const old = installFakeSwitcher(fs.mkdtempSync(path.join(HOME, 'old-')), { version: '1.4.0', omit: ['autocontinue.js'] })
    const oldHome = path.dirname(path.dirname(path.dirname(old)))
    const oldSwitcher = new SwitcherActions({ home: oldHome, root: sw })
    check('a Switcher without auto-continue\'s code can\'t say: no list, and Stop waiting is refused in words',
      new Limits({ switcher: oldSwitcher, root: sw }).waiting() === null && (await oldSwitcher.stopWaiting('d')).ok === false)
    const half = installFakeSwitcher(fs.mkdtempSync(path.join(HOME, 'half-')), { version: '1.4.0', extra: { 'autocontinue.js': 'module.exports = { readState: () => ({ stops: {} }) }' } })
    const log = []
    const halfSwitcher = new SwitcherActions({ home: path.dirname(path.dirname(path.dirname(half))), root: sw, log: (m) => log.push(m) })
    check('one lacking a function says which, once', !halfSwitcher.waitingLib() && !halfSwitcher.waitingLib() && log.filter((m) => /lacks autocontinue\.updateState, autocontinue\.limitStop/.test(m)).length === 1)
    check('the functions the phone needs are the contract list', JSON.stringify(NEEDS_WAITING.autocontinue) === JSON.stringify(['readState', 'updateState', 'limitStop']))
  }

  console.log('through the hub')
  {
    setUsage(sw, { work: { session: [30, Date.now() + 2 * HOUR] } })
    setRegistry(sw, { liveLog: [{ name: 'work', at: NOON - 5 * HOUR }] })
    const accounts = new Accounts({ home: HOME, switcherRoot: sw })
    const stopped = transcript(chatsDir, '11111111-1111-4222-8333-444444444444', true)
    const stopped2 = transcript(chatsDir, '22222222-1111-4222-8333-444444444444', true)
    setState(sw, { stops: {
      x1: { id: 'x1', chat: '11111111-1111-4222-8333-444444444444', file: stopped, title: 'Fix login page', account: 'work', kind: 'session', resetAt: Date.now() + 2 * HOUR, state: 'waiting', at: Date.now() },
      x2: { id: 'x2', chat: '22222222-1111-4222-8333-444444444444', file: stopped2, title: 'Second one', account: 'work', kind: 'weekly', resetAt: Date.now() + 5 * HOUR, state: 'waiting', at: Date.now() },
    }, keepAlive: {}, early: {} })
    const chat = (n, sid) => ({ id: 'c:' + sid, sessionId: sid, name: n, title: n, cwd: HOME, status: 'idle', source: 'VS Code', updatedAt: Date.now(), file: null })
    const said = []
    const sentPush = []
    const push = new Push(path.join(HOME, 'h-push.json'), { send: async (s, p) => { sentPush.push(JSON.parse(p)) } })
    push.subscribe('phone', sub(9), { onlyWhenAway: false })
    const app = createServer({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no chats here') } }),
      accounts, chats: { list: () => [chat('Fix login page', '11111111-1111-4222-8333-444444444444'), chat('Second one', '22222222-1111-4222-8333-444444444444'), chat('Other', '33333333-1111-4222-8333-444444444444')], recent: () => [] },
      playground: HOME, statePath: path.join(HOME, 'state.json'), devicesPath: path.join(HOME, 'devices.json'), pushPath: path.join(HOME, 'h-push-unused.json'),
      push, limitsPath: path.join(HOME, 'h-limits.json'), remindersPath: path.join(HOME, 'h-reminders.json'), scanMs: 30, limitsMs: 20, log: (m) => said.push(m) })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'e'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((res) => ws.on('open', res))
    const hello = await until(() => got.find((m) => m.type === 'hello'))
    check('the phone is told which chats wait, and for what', hello.waiting.length === 2 && hello.waiting[0].id === 'x1' && hello.waiting[0].title === 'Fix login page' && hello.waiting[0].account === 'Work')
    const row = hello.sessions.find((s) => s.id === 'c:11111111-1111-4222-8333-444444444444')
    check('its row in the chat list carries what it waits for', row.waiting && row.waiting.account === 'Work' && row.waiting.waitsFor === '5-hour limit' && row.waiting.resetAt === hello.waiting[0].resetAt &&
      !hello.sessions.find((s) => s.id === 'c:33333333-1111-4222-8333-444444444444').waiting)
    check('the files stay in the hub: no chat file or Switcher path goes to the phone', !JSON.stringify(hello.waiting).includes('.jsonl') && !JSON.stringify(hello.waiting).includes(sw))
    await sleep(150)
    setUsage(sw, { work: { session: [96, Date.now() + 2 * HOUR] } })
    await until(() => sentPush.length >= 1, 4000)
    check('the hub sends limit news as it reads your accounts', sentPush.some((p) => /^Work is at 90% of its 5-hour limit$/.test(p.title) && p.url === '/#accounts=work'), JSON.stringify(sentPush))

    ac.calls.length = 0
    ws.send(JSON.stringify({ type: 'stopWaiting', id: 'x1' }))
    const done = await until(() => got.find((m) => m.type === 'accountDone'))
    check('Stop waiting goes through the Switcher\'s own state function, under its lock', done && done.ok && /Stopped waiting/.test(done.text) && ac.calls.some((c) => c.fn === 'updateState' && c.root === sw))
    check('and marks only that stop cancelled, like the Switcher\'s Cancel', read(path.join(sw, 'autocontinue.json')).stops.x1.state === 'cancelled' && read(path.join(sw, 'autocontinue.json')).stops.x2.state === 'waiting')
    const after = await until(() => got.filter((m) => m.type === 'waiting').at(-1) && got.filter((m) => m.type === 'waiting').at(-1).waiting.length === 1 && got.filter((m) => m.type === 'waiting').at(-1))
    check('the list on the phone shrinks, and the chat\'s row stops saying it waits', !!after && after.waiting[0].id === 'x2')
    got.length = 0
    ws.send(JSON.stringify({ type: 'stopWaiting', id: 'x1' }))
    const again = await until(() => got.find((m) => m.type === 'accountDone'))
    check('stopping one that isn\'t waiting any more changes nothing, and says so', again && !again.ok && /isn't waiting/.test(again.text))
    got.length = 0
    ws.send(JSON.stringify({ type: 'stopWaiting', id: { evil: true } }))
    const bad = await until(() => got.find((m) => m.type === 'accountDone'))
    check('a made-up id is refused', bad && !bad.ok)
    ws.close()
    await app.close()
  }

  const real = path.join(__dirname, '..', '..', 'switcher-for-claude-code')
  if (fs.existsSync(path.join(real, 'lib', 'autocontinue.js'))) {
    console.log('against the Switcher\'s own auto-continue code')
    const home = fs.mkdtempSync(path.join(HOME, 'real-'))
    const ext = path.join(home, '.vscode', 'extensions', 'me.switcher-9.9.9')
    fs.cpSync(path.join(real, 'lib'), path.join(ext, 'lib'), { recursive: true })
    fs.copyFileSync(path.join(real, 'package.json'), path.join(ext, 'package.json'))
    const root = switcherRoot(home, { work: { session: [30, at(16, 10)] } })
    const accounts = new Accounts({ home, switcherRoot: root })
    const switcher = new SwitcherActions({ home, root, labelOf: (n) => accounts.labelOf(n) })
    const lib = require(path.join(ext, 'lib', 'autocontinue.js'))
    const file = transcript(path.join(home, 'chats'), 'abababab-1111-4222-8333-444444444444', true)
    const claimed = lib.claim(root, { id: 'r1', chat: 'abababab-1111-4222-8333-444444444444', file, title: 'Real stop', account: 'work', kind: 'session', resetAt: at(16, 10), state: 'new' })
    lib.mark(root, 'r1', { state: 'waiting' })
    check('the Switcher\'s own claim and mark make a waiting stop the phone lists', claimed && !!switcher.waitingLib())
    const limits = new Limits({ switcher, accounts, notifier: null, root, file: path.join(home, 'l.json'), now: () => NOON })
    const list = limits.waiting()
    check('its limitStop agrees the chat is still stopped, and its AFTER_RESET_MS sets when it continues', list.length === 1 && list[0].title === 'Real stop' && list[0].continueAt === at(16, 10) + lib.AFTER_RESET_MS)
    const r = await switcher.stopWaiting('r1')
    check('Stop waiting through its updateState cancels the stop', r.ok && lib.readState(root).stops.r1.state === 'cancelled' && limits.waiting().length === 0)
    check('and a second try is refused', (await switcher.stopWaiting('r1')).ok === false)
  } else console.log('(the Switcher\'s source is not next to this repo: its own code is not tried)')

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
