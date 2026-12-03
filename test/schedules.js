const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

const HOME = os.homedir()
assert.ok(process.env.CLAUDE_HUB_SCHEDULES_TEST === '1' && inTemp(HOME), 'run this from test/run.js, with a throwaway home folder')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Schedules, CATCH_UP_MS, BUSY_MS, KEEP_MS } = require('../src/schedules')
const { Push, DEFAULT_PREFS } = require('../src/push')
const { Accounts } = require('../src/accounts')
const { SwitcherActions } = require('../src/switcher')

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
const MIN = 60 * 1000
const HOUR = 60 * MIN
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const dir = fs.mkdtempSync(path.join(HOME, 'sched-'))
let n = 0
const fileOf = () => path.join(dir, 'schedules-' + (++n) + '.json')

function rig(file, world) {
  const clock = { t: Date.parse('2030-05-01T09:00:00') }
  const told = []
  const sent = []
  const w = world || { state: 'ready' }
  const s = new Schedules({
    file: file || fileOf(), now: () => clock.t, tell: (it) => told.push(it.status),
    resolve: async (it) => {
      if (w.state === 'ready') return { state: 'ready', send: async () => { sent.push(it.text); return w.result || { ok: true } } }
      return { state: w.state, why: w.why }
    },
  })
  s.start(0)
  return { s, clock, told, sent, w }
}
async function pass(r, ms) {
  const end = r.clock.t + ms
  while (r.clock.t < end) { r.clock.t = Math.min(end, r.clock.t + 30 * 1000); await r.s.tick() }
  await r.s.idle()
}
const add = (r, o) => r.s.add(Object.assign({ sessionId: 'sess-1', title: 'Fix login page', source: 'VS Code', at: r.clock.t + HOUR, text: 'run the tests', files: [] }, o))

async function main() {
  console.log('the store')
  {
    const f = fileOf()
    const r = rig(f)
    const a = add(r)
    check('a message is kept for a later time, waiting', a.ok && a.item.status === 'waiting' && a.item.at === r.clock.t + HOUR)
    const onDisk = read(f)
    check('and written to its file', onDisk.items.length === 1 && onDisk.items[0].text === 'run the tests' && !fs.existsSync(f + '.tmp'))
    check('nothing is kept in the open: the file is for the owner only', process.platform === 'win32' || (fs.statSync(f).mode & 0o077) === 0)
    const again = rig(f)
    again.s.load()
    check('it survives a restart', again.s.list().length === 1 && again.s.list()[0].status === 'waiting' && again.s.list()[0].id === a.item.id)
    check('a time in the past is refused in plain words', /already passed/.test(add(r, { at: r.clock.t - 1000 }).text) && /already passed/.test(add(r, { at: r.clock.t + 1000 }).text))
    check('so is one more than two weeks ahead', /two weeks/.test(add(r, { at: r.clock.t + 15 * 24 * HOUR }).text))
    check('and no time at all', /Pick a time/.test(add(r, { at: NaN }).text))
    check('and an empty message with nothing attached', /nothing to send/.test(add(r, { text: '   ' }).text) && add(r, { text: '', files: ['x'] }).ok)
    const e = r.s.edit(a.item.id, { at: r.clock.t + 3 * HOUR, text: 'run them twice' })
    check('the time and the words can be changed while it waits', e.ok && read(f).items[0].at === r.clock.t + 3 * HOUR && read(f).items[0].text === 'run them twice')
    check('a new time must be ahead too', !r.s.edit(a.item.id, { at: r.clock.t - 5 }).ok)
    check('and it can be cancelled', r.s.remove(a.item.id).ok && !r.s.get(a.item.id) && read(f).items.every((x) => x.id !== a.item.id))
    check('cancelling or changing what isn\'t there says so', /isn.t there/.test(r.s.remove('nope').text) && /isn.t there/.test(r.s.edit('nope', { text: 'x' }).text))
    const bad = fileOf()
    fs.writeFileSync(bad, '{ not json')
    const b = rig(bad)
    b.s.load()
    check('a file that can\'t be read is kept aside, not overwritten, and the list starts empty', b.s.list().length === 0 &&
      fs.readdirSync(dir).some((x) => x.startsWith(path.basename(bad) + '.unreadable-')))
  }

  console.log('sending at the time')
  {
    const r = rig()
    const a = add(r, { at: r.clock.t + 10 * MIN })
    await r.s.tick()
    await r.s.idle()
    check('nothing goes before its time', r.sent.length === 0 && r.s.get(a.item.id).status === 'waiting')
    r.clock.t += 10 * MIN
    await r.s.tick()
    await r.s.idle()
    check('at its time it goes, once, and is marked sent', r.sent.join() === 'run the tests' && r.s.get(a.item.id).status === 'sent' && r.s.get(a.item.id).doneAt === r.clock.t)
    await r.s.tick()
    r.clock.t += HOUR
    await r.s.tick()
    await r.s.idle()
    check('looking again never sends it again', r.sent.length === 1)
    check('and the phone is told it was sent', r.told.join() === 'sent')
  }

  console.log('never twice, even across a stop in the middle')
  {
    const f = fileOf()
    const r = rig(f)
    const a = add(r, { at: r.clock.t + MIN })
    r.clock.t += MIN
    let release
    const sendsOn = new Promise((res) => { release = res })
    r.s.resolve = async (it) => ({ state: 'ready', send: async () => { r.sent.push(it.text); await sendsOn; return { ok: true } } })
    await r.s.tick()
    check('it is written as sending before it goes', read(f).items[0].status === 'sending' && r.sent.length === 1)
    const hasEdit = r.s.edit(a.item.id, { text: 'other' })
    const hasCancel = r.s.remove(a.item.id)
    check('one being sent can\'t be changed or cancelled', !hasEdit.ok && !hasCancel.ok)
    await r.s.tick()
    check('a second look while it is going sends nothing more', r.sent.length === 1)
    const after = rig(f)
    after.clock.t = r.clock.t + 20 * 1000
    after.s.load()
    const it = after.s.list()[0]
    check('after a restart it is marked failed, saying it may have arrived', it.status === 'failed' && /may or may not have arrived/.test(it.why))
    await after.s.tick()
    await after.s.idle()
    check('and it is not sent again', after.sent.length === 0)
    release()
    await r.s.idle()
    check('the first run still ends as sent where it was running', r.s.get(a.item.id).status === 'sent')
  }

  console.log('a hub that was off')
  {
    const f = fileOf()
    const r = rig(f)
    add(r, { at: r.clock.t + 10 * MIN, text: 'a' })
    add(r, { at: r.clock.t + 20 * MIN, text: 'b', sessionId: 'sess-2', title: 'Second' })
    add(r, { at: r.clock.t + 3 * HOUR, text: 'c', sessionId: 'sess-3' })
    const back = rig(f)
    back.clock.t = r.clock.t + 35 * MIN
    back.s.load()
    await back.s.tick()
    await back.s.idle()
    const by = (x) => back.s.list().find((i) => i.text === x)
    check('one less than 30 minutes late goes when the hub starts', by('b').status === 'sent' && back.sent.includes('b'))
    check('one 25 minutes late goes too', by('a').status === 'sent')
    check('one not due yet waits', by('c').status === 'waiting')
    const f2 = fileOf()
    const r2 = rig(f2)
    add(r2, { at: r2.clock.t + 10 * MIN, text: 'a' })
    const back2 = rig(f2)
    back2.clock.t = r2.clock.t + 10 * MIN + CATCH_UP_MS + MIN
    back2.s.load()
    await back2.s.tick()
    await back2.s.idle()
    const m = back2.s.list()[0]
    check('one more than 30 minutes late is marked missed, with why, and not sent', m.status === 'missed' && back2.sent.length === 0 && /wasn.t running/.test(m.why) && /30 minutes/.test(m.why))
    check('and the phone is told it was missed', back2.told.join() === 'missed')
    const edge = rig(fileOf())
    add(edge, { at: edge.clock.t + MIN })
    edge.clock.t += MIN + CATCH_UP_MS - 1000
    await edge.s.tick()
    await edge.s.idle()
    check('just inside the 30 minutes still goes', edge.sent.length === 1)
  }

  console.log('a busy chat')
  {
    const r = rig(null, { state: 'busy' })
    const a = add(r, { at: r.clock.t + MIN })
    r.clock.t += MIN
    await r.s.tick()
    check('a busy chat is waited for', r.sent.length === 0 && r.s.get(a.item.id).status === 'waiting')
    await pass(r, 90 * MIN)
    check('even an hour and a half later, with the hub running all the time', r.s.get(a.item.id).status === 'waiting')
    r.w.state = 'ready'
    await r.s.tick()
    await r.s.idle()
    check('it goes once the chat is idle', r.sent.length === 1 && r.s.get(a.item.id).status === 'sent')

    const r2 = rig(null, { state: 'busy' })
    const b = add(r2, { at: r2.clock.t + MIN })
    r2.clock.t += MIN
    await r2.s.tick()
    await pass(r2, BUSY_MS)
    check('after 2 hours of busy it is missed, and says so', r2.s.get(b.item.id).status === 'missed' && /busy for 2 hours/.test(r2.s.get(b.item.id).why) && r2.told.join() === 'missed')
    r2.w.state = 'ready'
    await r2.s.tick()
    await r2.s.idle()
    check('and goes nowhere afterwards', r2.sent.length === 0)

    const f = fileOf()
    const r3 = rig(f, { state: 'busy' })
    add(r3, { at: r3.clock.t + MIN })
    r3.clock.t += MIN
    await r3.s.tick()
    const restarted = rig(f, { state: 'ready' })
    restarted.clock.t = r3.clock.t + 40 * MIN
    restarted.s.load()
    await restarted.s.tick()
    check('a message that waited for a busy chat, then the hub restarted over 30 minutes late, is missed', restarted.s.list()[0].status === 'missed' && restarted.sent.length === 0)
  }

  console.log('a chat that is closed')
  {
    const r = rig(null, { state: 'closed', why: 'The chat isn’t open any more, so nothing was sent.' })
    const a = add(r, { at: r.clock.t + MIN })
    r.clock.t += MIN
    await r.s.tick()
    check('one look that finds it closed doesn\'t decide (a scan can miss a chat)', r.s.get(a.item.id).status === 'waiting')
    r.w.state = 'ready'
    await r.s.tick()
    await r.s.idle()
    check('it goes if the chat is back on the next look', r.s.get(a.item.id).status === 'sent')

    const r2 = rig(null, { state: 'closed', why: 'The chat isn’t open any more, so nothing was sent.' })
    const b = add(r2, { at: r2.clock.t + MIN })
    r2.clock.t += MIN
    await r2.s.tick()
    await r2.s.tick()
    check('still closed on the next look: failed, in plain words', r2.s.get(b.item.id).status === 'failed' && /isn.t open any more/.test(r2.s.get(b.item.id).why) && r2.sent.length === 0)
    check('and the phone is told', r2.told.join() === 'failed')
  }

  console.log('refused, and a send that fails')
  {
    const r = rig(null, { state: 'refused', why: 'This chat skips permission prompts, so it would hold a message from a device until someone approves it at the PC.' })
    const a = add(r, { at: r.clock.t + MIN })
    r.clock.t += MIN
    await r.s.tick()
    check('a chat that can\'t take it is failed at once, with why', r.s.get(a.item.id).status === 'failed' && /skips permission prompts/.test(r.s.get(a.item.id).why) && r.sent.length === 0)
    const bad = rig(null, { state: 'ready', result: { ok: false, reason: 'it took too long' } })
    const b = add(bad, { at: bad.clock.t + MIN })
    bad.clock.t += MIN
    await bad.s.tick()
    await bad.s.idle()
    check('a send that fails is marked failed with the reason, and not tried again', bad.s.get(b.item.id).status === 'failed' && /it took too long/.test(bad.s.get(b.item.id).why))
    await bad.s.tick()
    await bad.s.idle()
    check('(it isn\'t tried again)', bad.sent.length === 1)
    const boom = rig(null, { state: 'ready' })
    boom.s.resolve = async () => ({ state: 'ready', send: async () => { throw new Error('the sender crashed') } })
    const c = add(boom, { at: boom.clock.t + MIN })
    boom.clock.t += MIN
    await boom.s.tick()
    await boom.s.idle()
    check('a sender that throws is failed, not lost', boom.s.get(c.item.id).status === 'failed' && /crashed/.test(boom.s.get(c.item.id).why))
  }

  console.log('one at a time to a chat')
  {
    const r = rig()
    const order = []
    let gate
    const first = new Promise((res) => { gate = res })
    r.s.resolve = async (it) => ({ state: 'ready', send: async () => { order.push('start ' + it.text); if (it.text === '1') await first; order.push('end ' + it.text); return { ok: true } } })
    add(r, { at: r.clock.t + MIN, text: '1' })
    add(r, { at: r.clock.t + MIN, text: '2' })
    add(r, { at: r.clock.t + MIN, text: 'other', sessionId: 'sess-2' })
    r.clock.t += MIN + 1000
    await r.s.tick()
    await sleep(20)
    check('a second message to the same chat waits for the first; another chat goes at once', order.join() === 'start 1,start other,end other')
    await r.s.tick()
    check('even on the next look', !order.includes('start 2'))
    gate()
    await r.s.idle()
    await r.s.tick()
    await r.s.idle()
    check('then the second goes, in order', order.indexOf('end 1') < order.indexOf('start 2') && r.s.list().every((x) => x.status === 'sent'))
  }

  console.log('finished ones are kept for a week')
  {
    const r = rig()
    const a = add(r, { at: r.clock.t + MIN })
    r.clock.t += MIN
    await r.s.tick()
    await r.s.idle()
    r.clock.t += KEEP_MS - HOUR
    await r.s.tick()
    check('a finished one is still listed after six days', !!r.s.get(a.item.id))
    r.clock.t += 2 * HOUR
    await r.s.tick()
    check('and gone after a week', !r.s.get(a.item.id))
  }

  console.log('a PC that sleeps (a gap between two looks)')
  {
    const r = rig(null, { state: 'busy' })
    const a = add(r, { at: r.clock.t + MIN })
    r.clock.t += MIN
    await r.s.tick()
    r.clock.t += 110 * MIN
    r.w.state = 'ready'
    await r.s.tick()
    await r.s.idle()
    const it = r.s.get(a.item.id)
    check('one waiting for a busy chat when the PC slept, over 30 minutes, is missed, not sent late', it.status === 'missed' && r.sent.length === 0 && /asleep/.test(it.why) && /waiting for the chat/.test(it.why))
    check('and the phone is told', r.told.join() === 'missed')

    const r2 = rig(null, { state: 'busy' })
    const b = add(r2, { at: r2.clock.t + MIN })
    r2.clock.t += MIN
    await r2.s.tick()
    r2.clock.t += 20 * MIN
    r2.w.state = 'ready'
    await r2.s.tick()
    await r2.s.idle()
    check('a short sleep (20 minutes) changes nothing: it goes', r2.s.get(b.item.id).status === 'sent')

    const r3 = rig()
    const c = add(r3, { at: r3.clock.t + 10 * MIN, text: 'during the sleep' })
    const d = add(r3, { at: r3.clock.t + 30 * MIN, text: 'late in the sleep', sessionId: 'sess-2' })
    await r3.s.tick()
    r3.clock.t += 50 * MIN
    await r3.s.tick()
    await r3.s.idle()
    check('one that fell due inside a sleep, 40 minutes before waking, is missed', r3.s.get(c.item.id).status === 'missed' && !r3.sent.includes('during the sleep'))
    check('one 20 minutes before waking goes', r3.s.get(d.item.id).status === 'sent' && r3.sent.includes('late in the sleep'))
  }

  console.log('a second message to a chat waits behind the first')
  {
    const r = rig()
    let gate
    const first = new Promise((res) => { gate = res })
    r.s.resolve = async (it) => ({ state: 'ready', send: async () => { r.sent.push(it.text); if (it.text === 'first') await first; return { ok: true } } })
    const a = add(r, { at: r.clock.t + MIN, text: 'first' })
    const b = add(r, { at: r.clock.t + 2 * MIN, text: 'second' })
    r.clock.t += MIN
    await r.s.tick()
    const end = r.clock.t + 45 * MIN
    while (r.clock.t < end) { r.clock.t += 30 * 1000; await r.s.tick() }
    check('the second keeps waiting, not "missed, the hub wasn’t running"', r.s.get(b.item.id).status === 'waiting')
    gate()
    await r.s.idle()
    await r.s.tick()
    await r.s.idle()
    check('then it goes after the first', r.s.get(a.item.id).status === 'sent' && r.s.get(b.item.id).status === 'sent' && r.sent.join() === 'first,second')
  }

  console.log('a send that may have arrived')
  {
    const r = rig(null, { state: 'ready', result: { ok: false, maybe: true, reason: 'it took too long' } })
    const a = add(r, { at: r.clock.t + MIN })
    r.clock.t += MIN
    await r.s.tick()
    await r.s.idle()
    await pass(r, 5 * MIN)
    const it = r.s.get(a.item.id)
    check('one handed to the chat that then timed out says it may have arrived, with a note to look', it.status === 'failed' && it.maybe === true && /may have arrived/.test(it.why) && /look in the chat/i.test(it.why))
    check('and is never sent again by itself', r.sent.length === 1)
    const again = rig(null, { state: 'ready', result: { ok: false, again: true } })
    const b = add(again, { at: again.clock.t + MIN })
    again.clock.t += MIN
    await again.s.tick()
    await again.s.idle()
    check('a send that found the chat busy after all (nothing went) waits again', again.s.get(b.item.id).status === 'waiting' && again.told.length === 0)
  }

  console.log('a write that fails')
  {
    const f = fileOf()
    const logs = []
    const r = rig(f)
    r.s.log = (t) => logs.push(t)
    const a = add(r, { at: r.clock.t + MIN })
    const realWrite = r.s.writeFile.bind(r.s)
    r.s.writeFile = () => { const e = new Error('operation not permitted'); e.code = 'EPERM'; throw e }
    r.clock.t += MIN
    await r.s.tick()
    await r.s.idle()
    check('if "sending" can’t be written first, it doesn’t go', r.sent.length === 0 && r.s.get(a.item.id).status === 'waiting')
    check('and the failure is in the log', logs.some((t) => /couldn.t write the file/.test(t) && /EPERM/.test(t)))
    let writes = 0
    r.s.writeFile = (d) => { if (++writes === 2) { const e = new Error('busy'); e.code = 'EBUSY'; throw e } return realWrite(d) }
    await r.s.tick()
    await r.s.idle()
    check('a write that fails after the send doesn’t stop the hub; the outcome stays in memory', r.sent.length === 1 && r.s.get(a.item.id).status === 'sent' && r.s.dirty === true && read(f).items[0].status === 'sending')
    r.s.writeFile = realWrite
    check('and is written by the next write that works', r.s.save() === true && read(f).items[0].status === 'sent' && r.s.dirty === false)
    r.s.stop()

    const synced = []
    const realSync = fs.fsyncSync
    fs.fsyncSync = (fd) => { synced.push(fd); return realSync(fd) }
    try { add(rig(fileOf()), {}) } finally { fs.fsyncSync = realSync }
    check('each write is flushed to the disk before the rename', synced.length >= 1)
    check('no temporary file is left over', fs.readdirSync(dir).every((x) => !x.endsWith('.tmp')))
  }

  console.log('a hub that starts again')
  {
    const f = fileOf()
    const r = rig(f)
    add(r, { at: r.clock.t + MIN })
    r.s.items[0].status = 'sending'
    r.s.save()
    const told = []
    const next = new Schedules({ file: f, now: () => r.clock.t, tell: (it) => told.push(it.status + (it.maybe ? ' maybe' : '')), resolve: async () => ({ state: 'busy' }) })
    next.load()
    check('a hub that only read the file (no port yet) writes nothing and tells nothing', read(f).items[0].status === 'sending' && told.length === 0)
    next.begin(0)
    check('once it begins, one cut off by the restart is pushed like other outcomes', told.join() === 'failed maybe' && read(f).items[0].status === 'failed' && read(f).items[0].maybe === true)
  }

  console.log('the limit of 200 counts only waiting ones')
  {
    const r = rig()
    for (let i = 0; i < 200; i++) r.s.items.push({ id: 'old' + i, sessionId: 's' + i, title: 'x', source: null, at: r.clock.t - HOUR, text: 'x', files: [], kind: 'time', status: 'sent', why: null, createdAt: 0, doneAt: r.clock.t - HOUR, busyAt: null })
    check('200 sent ones don’t stop a new one', add(r).ok)
  }

  console.log('through the server')
  {
    const ID = (c) => c.repeat(8) + '-1111-4222-8333-444444444444'
    const clock = { t: Date.now() }
    const chatList = [
      { id: 'c:' + ID('a'), sessionId: ID('a'), name: 'chat-aaaa', title: 'Fix login page', cwd: HOME, status: 'idle', source: 'VS Code', account: 'Work', updatedAt: Date.now(), file: null, inbox: true },
      { id: 'c:' + ID('b'), sessionId: ID('b'), name: 'chat-bbbb', title: 'Busy one', cwd: HOME, status: 'working', source: 'VS Code', account: 'Work', updatedAt: Date.now(), file: null, inbox: true },
      { id: 'c:' + ID('c'), sessionId: ID('c'), name: null, title: 'No inbox', cwd: HOME, status: 'idle', source: 'Terminal', account: 'Work', updatedAt: Date.now(), file: null, inbox: false },
      { id: 'c:' + ID('d'), sessionId: ID('d'), name: 'chat-dddd', title: 'Skips prompts', cwd: HOME, status: 'idle', source: 'VS Code', account: 'Work', updatedAt: Date.now(), file: 'bypass', inbox: true },
    ]
    const closed = { id: 'c:' + ID('e'), sessionId: ID('e'), name: null, title: 'Closed one', cwd: HOME, status: 'closed', source: 'Closed', account: null, updatedAt: Date.now() - HOUR, file: null, inbox: false }
    const chats = { list: () => chatList, recent: () => [closed], permissionModeOf: (f) => (f === 'bypass' ? 'bypassPermissions' : 'default') }
    const prompts = []
    const queryFn = ({ prompt }) => (async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'claude-own-1', model: 'fake' }
      for await (const u of prompt) { prompts.push(u.message.content); yield { type: 'result', subtype: 'success', is_error: false, duration_ms: 1 } }
    })()
    const hub = new Hub({ queryFn })
    const sentPush = []
    const push = new Push(path.join(HOME, 'sched-push.json'), { send: async (sub, p) => { sentPush.push(JSON.parse(p)) } })
    const sub = { endpoint: 'https://push.example/1', keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } }
    push.subscribe('link', sub, { onlyWhenAway: false })
    const sentToInbox = []
    let waiting = []
    const order = []
    const stops = []
    let room = true
    let stopOk = true
    const accounts = new Accounts()
    const realOverview = accounts.overview.bind(accounts)
    accounts.overview = (now) => { const v = realOverview(now); v.accounts = v.accounts.concat([{ name: 'work', label: 'Work', session: { percent: room ? 20 : 100, resetsAt: null }, weekly: null, scoped: null }]); return v }
    const switcher = new SwitcherActions({ home: HOME, root: accounts.switcherRoot })
    switcher.stopWaiting = async (id) => { stops.push(id); order.push('stop'); return stopOk ? { ok: true, text: 'Stopped waiting.' } : { ok: false, text: 'The Switcher was busy.' } }
    const app = createServer({ token: 'a'.repeat(64), hookSecret: 'f'.repeat(64), hub, chats, playground: HOME, scanMs: 30, scheduleMs: 0, now: () => clock.t,
      sendMessage: async (a) => { sentToInbox.push(a); order.push('send'); return { ok: true } }, push, statePath: path.join(HOME, 'sched-state.json'), accounts, switcher,
      limits: { waiting: () => waiting, check: async () => [] }, limitsPath: path.join(HOME, 'sched-limits.json'), remindersPath: path.join(HOME, 'sched-reminders.json'),
      schedulesPath: path.join(dir, 'server-schedules.json'), uploadsDir: path.join(dir, 'uploads') })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'a'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((res) => ws.on('open', res))
    const hello = await until(() => got.find((m) => m.type === 'hello'))
    check('the phone is told the list at hello, and the "Scheduled messages" choice is on', Array.isArray(hello.schedules) && hello.schedules.length === 0 && hello.push.prefs.scheduled === true && DEFAULT_PREFS.scheduled === true)
    const lastList = () => got.filter((m) => m.type === 'schedules').pop()
    const errors = () => got.filter((m) => m.type === 'error').map((m) => m.text)
    const say = (m) => ws.send(JSON.stringify(m))

    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t + 30 * MIN, text: 'Also update the README' })
    const made = await until(() => got.find((m) => m.type === 'scheduled'))
    const l1 = await until(() => lastList() && lastList().schedules.length === 1 && lastList())
    check('a message is scheduled for a VS Code chat and the phone gets the list', !!made && !!l1 && l1.schedules[0].chat === 'c:' + ID('a') && l1.schedules[0].status === 'waiting' &&
      l1.schedules[0].title === 'Fix login page' && l1.schedules[0].text === 'Also update the README' && l1.schedules[0].source === 'VS Code')
    check('and it is kept in the hub\'s data folder', read(path.join(dir, 'server-schedules.json')).items.length === 1)
    await app.schedules.tick()
    await app.schedules.idle()
    check('before its time nothing is sent', sentToInbox.length === 0)
    clock.t += 30 * MIN
    await app.schedules.tick()
    await app.schedules.idle()
    check('at its time it goes through the inbox sender, to the chat by its name, as a phone message would', sentToInbox.length === 1 && sentToInbox[0].to === 'chat-aaaa' && sentToInbox[0].text === 'Also update the README')
    const sentList = await until(() => lastList().schedules[0] && lastList().schedules[0].status === 'sent' && lastList())
    check('the list says sent', !!sentList)
    const ping = await until(() => sentPush.find((p) => p.tag && p.tag.startsWith('schedule:')))
    check('and a notification says it was sent, without the message in it', !!ping && ping.title === 'Fix login page' && /was sent/.test(ping.body) && !JSON.stringify(ping).includes('README'))
    check('the ping opens that chat', ping && ping.url === '/#s=c:' + ID('a'))

    push.setPrefs('link', { scheduled: false })
    const before = sentPush.length
    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t + 10 * MIN, text: 'quiet one' })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 2)
    clock.t += 10 * MIN
    await app.schedules.tick()
    await app.schedules.idle()
    await sleep(100)
    check('with "Scheduled messages" turned off there is no ping', sentToInbox.length === 2 && sentPush.length === before)
    push.setPrefs('link', { scheduled: true })

    say({ type: 'schedule', id: 'c:' + ID('c'), at: clock.t + 10 * MIN, text: 'x' })
    await until(() => errors().length >= 1)
    check('a chat with no inbox is refused when scheduling, with the usual words', /can.t take messages from other sessions/.test(errors()[0]))
    say({ type: 'schedule', id: 'c:' + ID('d'), at: clock.t + 10 * MIN, text: 'x' })
    await until(() => errors().length >= 2)
    check('so is one that skips permission prompts', /skips permission prompts/.test(errors()[1]))
    say({ type: 'schedule', id: 'c:' + ID('e'), at: clock.t + 10 * MIN, text: 'x' })
    await until(() => errors().length >= 3)
    check('and a closed chat, which says to resume it first', /closed/.test(errors()[2]) && /Resume/.test(errors()[2]))
    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t - 60 * 1000, text: 'x' })
    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t + 10 * MIN, text: '  ' })
    await until(() => errors().length >= 5)
    check('a past time and an empty message are refused', /already passed/.test(errors()[3]) && /nothing to send/.test(errors()[4]))
    check('nothing was kept for any refusal', app.schedules.list().filter((x) => x.status === 'waiting').length === 0)

    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t + 10 * MIN, text: 'late refusal' })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 3)
    chatList[0].inbox = false
    clock.t += 10 * MIN
    await app.schedules.tick()
    await app.schedules.idle()
    const refused = app.schedules.list().find((x) => x.text === 'late refusal')
    check('a chat that stopped taking messages by then is failed with the reason', refused.status === 'failed' && /can.t take messages/.test(refused.why) && sentToInbox.length === 2)
    chatList[0].inbox = true
    chatList[3].file = null
    say({ type: 'schedule', id: 'c:' + ID('d'), at: clock.t + 10 * MIN, text: 'bypass later' })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 4)
    chatList[3].file = 'bypass'
    clock.t += 10 * MIN
    await app.schedules.tick()
    const bypass = app.schedules.list().find((x) => x.text === 'bypass later')
    check('one that began skipping permission prompts by then is failed, not sent', bypass.status === 'failed' && /skips permission prompts/.test(bypass.why))

    say({ type: 'schedule', id: 'c:' + ID('b'), at: clock.t + MIN, text: 'when you are free' })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 5)
    clock.t += MIN
    await app.schedules.tick()
    const busy = app.schedules.list().find((x) => x.text === 'when you are free')
    check('a busy VS Code chat is waited for', busy.status === 'waiting' && sentToInbox.length === 2)
    chatList[1].status = 'idle'
    await app.schedules.tick()
    await app.schedules.idle()
    check('and gets it once it is idle', busy.status === 'sent' && sentToInbox[2].to === 'chat-bbbb')

    say({ type: 'schedule', id: 'c:' + ID('b'), at: clock.t + MIN, text: 'to a chat that closes' })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 6)
    chatList.splice(1, 1)
    clock.t += MIN
    await app.schedules.tick()
    await app.schedules.tick()
    const gone = app.schedules.list().find((x) => x.text === 'to a chat that closes')
    check('a chat closed by its time: failed, in plain words, nothing sent', gone.status === 'failed' && /isn.t open any more/.test(gone.why) && sentToInbox.length === 3)

    const own = await hub.create({ cwd: HOME, text: 'hello' })
    await until(() => own.claudeId === 'claude-own-1' && own.status === 'idle')
    say({ type: 'schedule', id: own.id, at: clock.t + 5 * MIN, text: 'from the schedule', attachments: [] })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 7)
    own.status = 'working'
    clock.t += 5 * MIN
    await app.schedules.tick()
    check('a hub chat that is working is waited for', !prompts.includes('from the schedule'))
    own.status = 'idle'
    await app.schedules.tick()
    await app.schedules.idle()
    await until(() => prompts.includes('from the schedule'))
    check('then it goes by Session.send, as a message from the phone, and shows in the chat', prompts.includes('from the schedule') && own.events.some((e) => e.kind === 'user' && e.text === 'from the schedule'))
    const ownItem = app.schedules.list().find((x) => x.text === 'from the schedule')
    check('and is marked sent', ownItem.status === 'sent' && ownItem.source === 'Hub')
    check('the list gives the hub chat\'s own id to open it by', lastList().schedules.find((x) => x.text === 'from the schedule').chat === own.id)
    own.close()
    await until(() => own.status === 'ended')
    say({ type: 'schedule', id: own.id, at: clock.t + 5 * MIN, text: 'to a stopped one' })
    await until(() => errors().length >= 6)
    check('a hub chat that has stopped is refused when scheduling', /stopped/.test(errors()[5]) || /Resume/.test(errors()[5]))

    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t + 2 * HOUR, text: 'first words' })
    const mine = await until(() => got.filter((m) => m.type === 'scheduled').length === 8 && got.filter((m) => m.type === 'scheduled').pop())
    say({ type: 'scheduleEdit', id: mine.id, at: clock.t + 3 * HOUR, text: 'second words' })
    const changed = await until(() => { const it = app.schedules.get(mine.id); return it && it.text === 'second words' && it })
    check('the time and words are changed from the phone', !!changed && changed.at === clock.t + 3 * HOUR)
    say({ type: 'scheduleEdit', id: mine.id, at: clock.t - 1000 })
    await until(() => errors().some((e) => /already passed/.test(e)) && true)
    check('a time in the past is refused when changing too', app.schedules.get(mine.id).at === clock.t + 3 * HOUR)
    say({ type: 'scheduleCancel', id: mine.id })
    await until(() => !app.schedules.get(mine.id))
    check('and it is cancelled, and gone from the list the phone has', !app.schedules.get(mine.id) && (await until(() => lastList().schedules.every((x) => x.id !== mine.id))))

    const wait = { id: 'w1', chat: 'c:' + ID('a'), sessionId: ID('a'), title: 'Fix login page', account: 'Work', waitsFor: '5-hour limit', resetAt: clock.t + 2 * HOUR, to: null }
    waiting = [wait]
    await sleep(120)
    say({ type: 'schedule', id: 'c:' + ID('a'), reset: true, at: 0, text: 'carry on after the reset' })
    const reset = await until(() => got.filter((m) => m.type === 'scheduled').length === 9 && got.filter((m) => m.type === 'scheduled').pop())
    const ri = app.schedules.get(reset.id)
    check('for a chat waiting on a reset: it is set for the reset (a little after), whatever time the phone sent', ri.kind === 'reset' && ri.at === wait.resetAt + 30 * 1000)
    waiting = []
    await sleep(120)
    say({ type: 'schedule', id: 'c:' + ID('a'), reset: true, at: 0, text: 'no longer waiting' })
    await until(() => errors().some((e) => /isn.t waiting for a reset/.test(e)))
    check('and refused when the chat isn\'t waiting for one', true)

    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t + MIN, text: 'not while it asks' })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 10)
    clock.t += MIN
    chatList[0].status = 'open'
    await app.schedules.tick()
    const asks = app.schedules.list().find((x) => x.text === 'not while it asks')
    const inboxBefore = sentToInbox.length
    check('a chat whose state isn’t known (not idle, not working) is waited for', asks.status === 'waiting' && sentToInbox.length === inboxBefore)
    chatList[0].status = 'idle'
    app.remote.needs.set('c:' + ID('a'), { message: 'Answer it at the PC', type: 'question', at: Date.now() + HOUR })
    await app.schedules.tick()
    check('so is one with a question or a permission prompt waiting at the PC', asks.status === 'waiting' && sentToInbox.length === inboxBefore)
    app.remote.needs.set('c:' + ID('a'), { message: 'Waiting for your input', type: 'idle_prompt', at: Date.now() + HOUR })
    await app.schedules.tick()
    await app.schedules.idle()
    check('only "waiting for your input" counts as free', asks.status === 'sent' && sentToInbox.length === inboxBefore + 1)
    check('the chat is told it was scheduled earlier on the phone', sentToInbox[sentToInbox.length - 1].scheduled === true)
    app.remote.needs.delete('c:' + ID('a'))

    waiting = [{ id: 'w2', chat: 'c:' + ID('a'), sessionId: ID('a'), title: 'Fix login page', account: 'Work', waitsFor: '5-hour limit', resetAt: clock.t + 10 * MIN, continueAt: clock.t + 11 * MIN, to: null, roomOn: 'work' }]
    await sleep(120)
    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t + MIN, text: 'at a time, while held' })
    say({ type: 'schedule', id: 'c:' + ID('a'), reset: true, at: 0, text: 'instead of continue' })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 12)
    const timed = app.schedules.list().find((x) => x.text === 'at a time, while held')
    const instead = app.schedules.list().find((x) => x.text === 'instead of continue')
    clock.t += MIN
    await app.schedules.tick()
    check('a chat auto-continue holds for a limit counts as busy', timed.status === 'waiting' && sentToInbox.length === inboxBefore + 1)
    clock.t += 9 * MIN + 30 * 1000
    room = false
    await app.schedules.tick()
    await app.schedules.idle()
    check('at the reset, with the account still out of room, it waits and auto-continue is left alone', instead.status === 'waiting' && stops.length === 0 && sentToInbox.length === inboxBefore + 1)
    stopOk = false
    room = true
    await app.schedules.tick()
    await app.schedules.idle()
    check('if auto-continue can’t be stopped, nothing is sent and it waits', instead.status === 'waiting' && stops.join() === 'w2' && sentToInbox.length === inboxBefore + 1)
    stopOk = true
    await app.schedules.tick()
    await app.schedules.idle()
    check('with room, auto-continue’s wait is stopped first, then the message goes in its place', instead.status === 'sent' && order.slice(-3).join() === 'stop,stop,send' && sentToInbox[sentToInbox.length - 1].text === 'instead of continue')
    check('the timed one still waits while the chat is held', timed.status === 'waiting')
    waiting = [Object.assign({}, waiting[0], { id: 'w3', to: 'Personal', roomOn: 'personal', resetAt: clock.t + 10 * MIN })]
    await sleep(120)
    say({ type: 'schedule', id: 'c:' + ID('a'), reset: true, at: 0, text: 'after the move' })
    await until(() => got.filter((m) => m.type === 'scheduled').length === 13)
    const moved = app.schedules.list().find((x) => x.text === 'after the move')
    clock.t = moved.at
    await app.schedules.tick()
    check('one that moves to another account waits for the Switcher to move it', moved.status === 'waiting' && stops.length === 2)
    waiting = []
    await sleep(120)
    await app.schedules.tick()
    await app.schedules.idle()
    await app.schedules.tick()
    await app.schedules.idle()
    check('and goes once the chat is no longer held', moved.status === 'sent' || timed.status === 'sent')

    say({ type: 'schedule', id: 'c:' + ID('a'), at: clock.t + 10 * MIN, text: 'x'.repeat(20001), req: 'r-long' })
    const long = await until(() => got.find((m) => m.type === 'error' && m.req === 'r-long'))
    check('a message too long is refused when scheduling, answering the phone’s request (so it keeps the draft)', !!long && /too long/.test(long.text))
    const savedItems = read(path.join(dir, 'server-schedules.json')).items.filter((x) => x.status === 'waiting')
    check('what waits is in the file when the hub stops', savedItems.some((x) => x.text === 'carry on after the reset'))
    ws.close()
    await app.close()
    hub.closeAll()
    const app2 = createServer({ token: 'a'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn }), chats, playground: HOME, scanMs: 30, scheduleMs: 0, now: () => clock.t,
      sendMessage: async (a) => { sentToInbox.push(a); return { ok: true } }, push, statePath: path.join(HOME, 'sched-state.json'),
      limits: { waiting: () => [], check: async () => [] }, limitsPath: path.join(HOME, 'sched-limits.json'), remindersPath: path.join(HOME, 'sched-reminders.json'),
      schedulesPath: path.join(dir, 'server-schedules.json'), uploadsDir: path.join(dir, 'uploads') })
    check('a hub started again has them', app2.schedules.list().some((x) => x.text === 'carry on after the reset' && x.status === 'waiting'))
    clock.t = app2.schedules.list().find((x) => x.text === 'carry on after the reset').at + 10 * MIN
    chatList.push({ id: 'c:' + ID('b'), sessionId: ID('b'), name: 'chat-bbbb', title: 'Busy one', cwd: HOME, status: 'idle', source: 'VS Code', account: 'Work', updatedAt: Date.now(), file: null, inbox: true })
    await app2.schedules.tick()
    check('a hub that hasn’t got its port yet sends nothing (a second one started by mistake)', app2.schedules.list().find((x) => x.text === 'carry on after the reset').status === 'waiting')
    await app2.listen(['127.0.0.1'], 0)
    await app2.schedules.tick()
    await app2.schedules.idle()
    const missedAfter = app2.schedules.list().find((x) => x.text === 'carry on after the reset')
    check('one that fell due while the hub was off, 10 minutes late, goes', missedAfter.status === 'sent')
    await app2.close()
    app2.hub.closeAll()
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  fs.rmSync(dir, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
