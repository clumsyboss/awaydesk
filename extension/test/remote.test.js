const w = require('./world')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const remote = require('../lib/remote')
const access = require('../lib/remote-access')
const { engineOf } = require('./fake-hub')
const { check, sleep, until } = w

const VECTORS_SHA256 = 'e22db7db23716157feda7f09b49c44a4d2e54725fdd10f3a471fc9ed9669c7f6'
const FILE = path.join(__dirname, 'remote-vectors.json')
const V = JSON.parse(fs.readFileSync(FILE, 'utf8'))
const FT = remote.firstTimeText()
const RELAY = 'This PC can’t reach the relay. It keeps trying.'
const PROGRESS = path.join(w.WORLD, 'remote-progress.json')

function make(o) {
  o = o || {}
  const h = require('./fake-hub').fakeHub()
  const eng = engineOf(h)
  const store = new Map(Object.entries(o.store || {}))
  const pushed = []
  const opened = []
  const c = remote.createRemote(Object.assign({
    engine: eng, version: '0.1.0', platform: 'windows', now: () => Date.now(),
    store: { get: (k) => store.get(k), update: async (k, v) => { store.set(k, v) } },
    push: o.push || (async (st) => { pushed.push(st) }), progressFile: PROGRESS, log: (l) => logs.push(l),
    fastMs: 20, slowMs: 60000, openDetails: async (file) => { opened.push(file) },
  }, o.opts || {}))
  const logs = []
  const ask = access.handler({ side: 'awaydesk', version: '0.1.0', fields: () => ({ platform: 'windows' }), ops: { state: c.answer, watch: c.answer, act: c.answer } })
  return { h, eng, c, store, pushed, logs, ask, opened }
}

const DEV = {
  'dev-1': { id: 'dev-1', name: 'iPhone', kind: 'phone', createdAt: 1764240800000 },
  'dev-2': { id: 'dev-2', name: 'Windows laptop', kind: 'computer', createdAt: 1764492800000 },
  'dev-3': { id: 'dev-3', name: 'iPad', kind: 'tablet', createdAt: 1764499970000 },
}
const ON = { ok: true, setUp: true, on: true, state: 'on', problem: null, warning: null, notice: null, service: { kind: 'plain', waiting: false, lastError: null } }

const SETUPS = {
  async new(x) { x.h.down = true },
  async 'new-older-text-seen'(x) { x.h.down = true; x.store.set(remote.AGREED, '0') },
  async 'new-text-seen'(x) { x.h.down = true; x.store.set(remote.AGREED, '1') },
  async setup(x) { x.h.down = true; x.store.set(remote.AGREED, '1'); x.h.hold('setup'); await x.c.answer({ v: 1, op: 'act', action: 'start', args: { agreed: '1' } }) },
  async 'setup-slow'(x) {
    x.h.down = true; x.store.set(remote.AGREED, '1'); x.h.hold('cert'); x.h.script = () => []
    await x.c.answer({ v: 1, op: 'act', action: 'start', args: { agreed: '1' } })
    await until(() => x.c.state().setup && x.c.state().setup.step === 2, 3000)
    await sleep(30)
  },
  async 'setup-quick'(x) { x.h.rec = { setUp: true, disabled: { kept: true } }; x.h.down = true; x.store.set(remote.AGREED, '1'); x.h.hold('turnOn'); await x.c.answer({ v: 1, op: 'act', action: 'start', args: {} }) },
  async 'ready-empty'(x) { ready(x, []) },
  async pairing(x) { ready(x, []); x.h.ticketUrl = 'https://example.invalid/pair#k1'; x.h.ticketAt = 1764500300000; await x.c.poll(); await x.c.answer({ v: 1, op: 'act', action: 'connect', args: {} }) },
  async 'ready-devices'(x) { ready(x, ['dev-1', 'dev-2']) },
  async notice(x) { ready(x, ['dev-1']); await x.c.poll(); x.h.devices = [DEV['dev-1'], DEV['dev-3']]; await x.c.poll() },
  async 'access-off'(x) { ready(x, ['dev-1']); x.h.phone = Object.assign({}, ON, { on: false, state: 'off' }) },
  async disabling(x) { ready(x, ['dev-1']); await x.c.poll(); x.h.hold('disable'); await x.c.answer({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: true } }); await until(() => x.c.state().disable && x.c.state().disable.step === 1, 3000); await x.c.poll() },
  async 'disabled-kept'(x) { x.h.rec = { setUp: true, disabled: { kept: true } }; x.h.phone = Object.assign({}, ON, { on: false, state: 'off' }); x.h.down = true; x.store.set(remote.AGREED, '1') },
  async 'disabled-deleted'(x) { x.h.rec = { setUp: true, disabled: { kept: false } }; x.h.down = true; x.store.set(remote.AGREED, '1') },
  async 'problem-unreachable'(x) { ready(x, ['dev-1']); x.h.phone = Object.assign({}, ON, { state: 'problem', problem: RELAY }) },
  async 'problem-refused'(x) {
    x.h.rec = { setUp: true }; x.store.set(remote.AGREED, '1')
    x.h.phone = { ok: true, setUp: false, on: false, state: 'off', problem: 'This week’s places ...', service: { kind: 'waiting', waiting: true, nextAskAt: 1764586400000, lastError: { code: 'ceiling', text: 'This week’s places ...' } } }
  },
  async 'problem-notRunning'(x) { ready(x, ['dev-1']); await x.c.poll(); x.h.down = true },
  async 'problem-starting'(x) { ready(x, ['dev-1']); await x.c.poll(); x.h.down = true; await x.c.poll(); x.h.hold('start'); await x.c.answer({ v: 1, op: 'act', action: 'run', args: {} }) },
  async 'problem-service'(x) { ready(x, []); x.h.phone = Object.assign({}, ON, { state: 'problem', problem: V.states['problem-service'].problem.text, service: { kind: 'plain', waiting: false, lastError: { code: 'clock', text: V.states['problem-service'].problem.text } } }) },
  async 'problem-elsewhere'(x) { x.h.down = true; x.store.set(remote.AGREED, '1'); fs.writeFileSync(PROGRESS, JSON.stringify({ pid: process.pid, id: 'another-window', op: 'setup', at: Date.now() })) },
}
function ready(x, ids) {
  x.h.rec = { setUp: true }; x.store.set(remote.AGREED, '1')
  x.h.phone = Object.assign({}, ON)
  x.h.devices = ids.map((i) => DEV[i])
}

const DIFFER = {
  pairing: (st) => { const q = st.pairing && st.pairing.qr; return Array.isArray(q) && q.length > 20 && q.every((r) => r.length === q.length && /^[01]+$/.test(r)) ? Object.assign({}, st, { pairing: Object.assign({}, st.pairing, { qr: V.states.pairing.pairing.qr }) }) : st },
}

function expected(name) {
  return JSON.parse(JSON.stringify(V.states[name]), (k, v) => (v && typeof v === 'object' && v.$firstTime ? FT : v))
}
const canon = (x) => JSON.stringify(x, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().reduce((o, q) => { o[q] = v[q]; return o }, {}) : v))
const at = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : k === 'length' ? x.length : x[k]), o)

async function inState(name, o) {
  try { fs.rmSync(PROGRESS, { force: true }) } catch {  }
  const x = make(o || (name === 'setup-slow' ? { opts: { slowSetupMs: 10 } } : undefined))
  await x.c.idle()
  await SETUPS[name](x)
  await x.c.poll()
  return x
}
function end(x) {
  for (const k of Object.keys(x.h.held)) x.h.release(k)
  x.c.dispose()
  try { fs.rmSync(PROGRESS, { force: true }) } catch {  }
}

async function main() {
  console.log('-- the words for a Disable that did not finish --')
  check('they end as the pop-up\'s button says: "Try again." and "Try again to delete it."', remote.WORDS.disableUnfinished === 'One step could not be completed. Try again.' &&
    remote.WORDS.disableRecordKept === 'This PC\'s record on the Awaydesk (beta) service was not deleted. Try again to delete it.')
  check('life holds no sentence that calls a disabled Awaydesk "off"', !/Awaydesk is off/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'life.js'), 'utf8')))

  console.log('-- the examples file is the agreed one --')
  const sum = crypto.createHash('sha256').update(fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')).digest('hex')
  check('test/remote-vectors.json has the hash both suites agree on', sum === VECTORS_SHA256, sum)
  check('the first-time text ships with a version, the keys of the example, and no note', typeof FT.version === 'string' && FT.version === V.firstTime.version &&
    Object.keys(V.firstTime).every((k) => k in FT) && !('_note' in FT))

  const fh = require('./fake-hub')
  const base = fh.fakeHub
  fh.fakeHub = () => { const h = base(); const pipe = h.pipe; h.pipe = async (a, e) => { const r = await pipe(a, e); if (a === 'ticket' && h.ticketUrl && r.json && r.json.ok) Object.assign(r.json, { url: h.ticketUrl, expiresAt: h.ticketAt }); return r }; return h }

  console.log('-- every example state, made from a fake Hub in that condition --')
  for (const name of Object.keys(V.states)) {
    const x = await inState(name)
    let st = x.c.state()
    if (DIFFER[name]) st = DIFFER[name](st)
    const want = expected(name)
    check('state ' + name, canon(st) === canon(want), Object.keys(want).filter((k) => canon(st[k]) !== canon(want[k])).map((k) => k + ': ' + canon(st[k])).join(' | '))
    end(x)
  }

  console.log('-- every example request, with its answer and what holds right after --')
  for (const t of V.awaydesk) {
    const x = await inState(t.before)
    for (const k of ['setup', 'cert', 'turnOn', 'disable', 'start']) if (!x.h.held[k]) x.h.hold(k)
    const req = JSON.parse(JSON.stringify(t.request), (k, v) => (v && typeof v === 'object' && v.$state ? expected(v.$state) : v))
    let a = await x.ask(req)
    let want = JSON.parse(JSON.stringify(t.answer), (k, v) => (v && typeof v === 'object' && v.$state ? expected(v.$state) : v))
    if (a && a.state && DIFFER[t.before]) a = Object.assign({}, a, { state: DIFFER[t.before](a.state) })
    const norm = (o) => { const c = JSON.parse(JSON.stringify(o)); for (const f of t.free || []) if (typeof c[f] === 'string') c[f] = ''; if (c.error) c.error.text = ''; return c }
    let ok = canon(norm(a)) === canon(norm(want))
    const st = x.c.state()
    for (const [p, v] of Object.entries(t.expect || {})) {
      const got = at(st, p)
      if (!(v === '$null' ? got === null : v === '$notNull' ? got != null : canon(got) === canon(v))) { ok = false; a = { answer: a, at: p, got } }
    }
    check('request: ' + t.name, ok, JSON.stringify(a).slice(0, 400))
    end(x)
  }

  console.log('-- pushes --')
  {
    const x = await inState('ready-devices')
    await x.c.poke()
    const before = x.pushed.length
    check('the state is pushed as it is, once per change', before >= 1 && canon(x.pushed[before - 1]) === canon(x.c.state()))
    await x.c.poke(); await x.c.poke()
    check('no push when nothing changed', x.pushed.length === before)
    x.h.devices = []
    await x.c.poke()
    check('a change is pushed', x.pushed.length === before + 1 && x.pushed[x.pushed.length - 1].devices.length === 0)
    end(x)
  }
  {
    let calls = 0
    const x = await inState('ready-devices', { push: async () => { calls++; throw new Error('command \'claudeswitcher.remoteAccess\' not found') } })
    x.h.devices = []; await x.c.poke(); x.h.devices = [DEV['dev-1']]; await x.c.poke()
    check('no Switcher: no throw, tried at each change, said once in the log', calls >= 2 && x.logs.filter((l) => /not there/.test(l)).length === 1, JSON.stringify(x.logs))
    end(x)
  }

  console.log('-- watch: every few seconds while the pop-up is open --')
  {
    const x = await inState('ready-devices', { opts: { fastMs: 30, slowMs: 100000 } })
    await sleep(50)
    const n0 = x.h.count('status')
    check('without watch and without work, the next look is the slow one', x.c.delay() === 100000 && x.c.planned() === 100000, x.c.planned())
    await x.ask({ v: 1, op: 'watch', on: true })
    check('with watch on the next looks are the fast ones', x.c.delay() === 30)
    check('... and the Hub is asked again and again', !!(await until(() => x.h.count('status') - n0 >= 4, 5000)), x.h.count('status') - n0)
    await x.ask({ v: 1, op: 'watch', on: false })
    check('watch off: the next look is the slow one again, planned so at once', x.c.delay() === 100000 && x.c.planned() === 100000, x.c.planned())
    end(x)
  }
  {
    let t = 1000000
    const x = await inState('ready-devices', { opts: { now: () => t, fastMs: 30, slowMs: 100000 } })
    const fastNow = () => x.c.delay() === 30
    check('the lease is 90 seconds by default', require('../lib/remote').WATCH_MS === 90000)
    await x.ask({ v: 1, op: 'watch', on: true })
    check('fast while leased', fastNow())
    t += 60000
    await x.ask({ v: 1, op: 'watch', on: true })
    t += 60000
    check('a renewal 60 seconds in keeps it fast 120 seconds in', fastNow())
    t += 31000
    check('slow once 90 seconds passed without a renewal', !fastNow())
    check('... and the looks planned after that are slow', !!(await until(() => x.c.planned() === 100000, 5000)), x.c.planned())
    await x.ask({ v: 1, op: 'watch', on: true })
    check('fast again on the next watch on', fastNow())
    await x.ask({ v: 1, op: 'watch', on: false })
    check('slow at once on watch off', !fastNow() && x.c.planned() === 100000)
    end(x)
  }
  {
    const x = await inState('ready-devices')
    check('extra fields on watch or state are refused', (await x.ask({ v: 1, op: 'watch', on: true, x: 1 })).error.code === 'bad-request' && (await x.ask({ v: 1, op: 'state', x: 1 })).error.code === 'bad-request')
    const extra = await x.ask({ v: 1, op: 'act', action: 'remove', args: { id: 'dev-1' }, also: true })
    check('an extra field on act is refused, and nothing is done', extra.error && extra.error.code === 'bad-request' && x.h.devices.length === 2, JSON.stringify(extra))
    end(x)
  }
  {
    const x = await inState('ready-devices')
    const long = 'x'.repeat(101)
    x.h.devices = x.h.devices.concat([{ id: long, name: 'Long', kind: 'phone', createdAt: 1 }])
    await x.c.poll()
    const r = await x.ask({ v: 1, op: 'act', action: 'remove', args: { id: long } })
    check('remove with an id longer than 100 characters is refused before anything is done', r.error && r.error.code === 'bad-request' && x.h.count('removeDevice') === 0, JSON.stringify(r))
    end(x)
  }
  {
    const x = await inState('setup')
    const r = []
    for (const [action, args] of [['connect', {}], ['reset', {}], ['access', { on: false }], ['cancel', {}], ['remove', { id: 'dev-1' }]]) r.push(await x.ask({ v: 1, op: 'act', action, args }))
    check('connect, reset, access, cancel and remove during this window\'s own setup: busy', r.every((a) => a.error && a.error.code === 'busy'), JSON.stringify(r))
    end(x)
  }
  {
    const x = await inState('ready-devices')
    let n = 0
    const sly = { v: 1, op: 'act', action: 'remove', args: { get id() { n++; return n === 1 ? 'dev-1' : 'x'.repeat(500) } } }
    const r = await x.ask(sly)
    check('the request is read once: the id that was checked is the one removed', r.accepted === true && x.h.calls.some((c) => c[0] === 'removeDevice' && c[1].id === 'dev-1'), JSON.stringify(r))
    end(x)
  }

  console.log('-- the flows end where they should --')
  {
    const x = await inState('new')
    x.h.script = () => require('./fake-hub').GOOD
    await x.ask({ v: 1, op: 'watch', on: true })
    await x.ask({ v: 1, op: 'act', action: 'start', args: { agreed: '1' } })
    await x.c.idle()
    const st = x.c.state()
    check('Get started on a new PC: this PC set up, the certificate, then the code', x.h.life.join() === 'setup' && st.stage === 'ready' && st.pairing && /^https:/.test(st.pairing.url) && st.access === true, canon(st))
    x.h.devices = [DEV['dev-3']]
    await x.c.poll()
    check('a device that connects ends the code and says its name', x.c.state().notice && x.c.state().notice.name === 'iPad' && x.c.state().pairing === null && x.h.count('cancel') >= 1)
    end(x)
  }
  {
    const x = await inState('new')
    x.h.script = () => [{ step: 'done', ok: false, code: 'closed', text: 'New connections are paused for now.' }]
    await x.ask({ v: 1, op: 'act', action: 'start', args: { agreed: '1' } })
    await x.c.idle()
    const st = x.c.state()
    check('a refused setup goes back to new with the service\'s own sentence', st.stage === 'new' && st.problem && st.problem.kind === 'service' && st.problem.text === 'New connections are paused for now.', canon(st))
    end(x)
  }
  {
    const x = await inState('disabled-kept')
    x.h.phone = Object.assign({}, ON, { on: false, state: 'off' })
    await x.ask({ v: 1, op: 'watch', on: true })
    await x.ask({ v: 1, op: 'act', action: 'start', args: {} })
    await x.c.idle()
    check('Turn on with the record kept: no new setup, then the code', x.h.life.join() === 'turnOn' && x.h.setups.length === 0 && x.c.state().stage === 'ready' && x.c.state().pairing, canon(x.c.state()))
    end(x)
  }
  {
    const x = await inState('ready-devices')
    x.h.results.disable = { result: 'partly', failed: ['hooks'], kept: true }
    await x.ask({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: false } })
    await x.c.idle()
    const st = x.c.state()
    check('a Disable that ended partly is not shown as a clean one', st.stage === 'disabled' && st.problem && st.problem.text === remote.WORDS.disableUnfinished, canon(st))
    const refused = await x.ask({ v: 1, op: 'act', action: 'connect', args: {} })
    {
      const z = await inState('ready-devices')
      z.eng.disable = async () => null
      await z.ask({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: false } })
      await z.c.idle()
      const zs = z.c.state()
      check('a Disable that ended with no record of it, shown where no title names it, says what did not finish', zs.stage !== 'disabled' && zs.problem && zs.problem.kind === 'service' && zs.problem.text === remote.WORDS.disableFailed && /^Disable Awaydesk did not finish/.test(remote.WORDS.disableFailed), canon(zs))
      end(z)
    }
    const y = await inState('disabled-kept')
    const again = await y.ask({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: true } })
    end(y)
    check('while disabled every action but start, details and dismiss is refused, and says so', refused.error && refused.error.code === 'failed' && again.error && /disabled/.test(again.error.text), JSON.stringify([refused, again]))
    const rerun = await x.ask({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: false } })
    await x.c.idle()
    check('... except Disable itself while the last one is unfinished: it runs again', rerun.accepted === true && x.h.life.filter((l) => l === 'disable').length === 2, JSON.stringify(rerun))
    const dt = await x.ask({ v: 1, op: 'act', action: 'details', args: {} })
    check('details, even while disabled: the shipped page is opened and the answer is accepted', dt.accepted === true && !dt.error && x.opened.length === 1 && x.opened[0] === remote.DETAILS_FILE && fs.existsSync(remote.DETAILS_FILE), canon(dt))
    end(x)
  }
  console.log('-- clashing work, a silent Switcher --')
  {
    const x = await inState('problem-notRunning')
    x.h.hold('start')
    const run = await x.ask({ v: 1, op: 'act', action: 'run', args: {} })
    const dis = await x.ask({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: false } })
    check('Disable while this window starts the Hub: busy, nothing disabled', run.accepted === true && dis.error && dis.error.code === 'busy' && !x.h.life.includes('disable'), JSON.stringify(dis))
    x.h.release('start'); await x.c.idle()
    end(x)
  }
  {
    const x = await inState('ready-devices', { push: () => new Promise(() => {}), opts: { pushWaitMs: 100, fastMs: 30 } })
    const t0 = Date.now()
    const a = await x.ask({ v: 1, op: 'act', action: 'connect', args: {} })
    check('a Switcher that never answers a push: the act is answered at once all the same', a.accepted === true && Date.now() - t0 < 2000, Date.now() - t0)
    await x.ask({ v: 1, op: 'watch', on: true })
    const n0 = x.h.count('status')
    x.h.devices = []
    check('... and the Hub is still looked at again and again', !!(await until(() => x.h.count('status') - n0 >= 3, 5000)), x.h.count('status') - n0)
    check('... and the push that got no answer is in the log, once', x.logs.filter((l) => /did not answer/.test(l)).length === 1, JSON.stringify(x.logs))
    end(x)
  }
  {
    const x = await inState('ready-devices')
    await x.ask({ v: 1, op: 'act', action: 'connect', args: {} })
    const before = x.h.calls.map((c) => c[0]).filter((a) => a === 'cancel' || a === 'ticket').join()
    check('connect ends any code before it makes a new one, so only one is ever live', before === 'cancel,ticket', before)
    end(x)
  }
  {
    const x = await inState('ready-devices')
    x.h.rec = { setUp: true, disabled: { kept: true } }; x.h.phone = Object.assign({}, ON, { on: false, state: 'off' }); x.h.down = true
    x.h.results.turnOn = { result: 'failed', step: 'copy', text: 'EPERM: operation not permitted, copyfile \'C:\\Users\\someone\\AppData\\Local\\Awaydesk\\x\'', on: [] }
    await x.ask({ v: 1, op: 'act', action: 'start', args: {} })
    await x.c.idle()
    const st = x.c.state()
    check('a failure carrying a file path: a fixed sentence in the state, the detail in the log', st.problem && st.problem.text === remote.WORDS.turnOnFailed && x.logs.some((l) => /someone/.test(l)) && !JSON.stringify(st).includes('someone'), canon(st))
    end(x)
  }
  {
    const x = await inState('disabled-kept')
    x.h.results.turnOn = { hooks: 'left-alone', hooksText: 'Claude Code\'s settings file is not valid JSON.' }
    await x.ask({ v: 1, op: 'act', action: 'start', args: {} })
    await x.c.idle()
    check('Turn on with Claude Code\'s settings not valid JSON: the log says the helpers could not be added, and so does Show status', x.logs.some((l) => /helpers could not be added/.test(l)) && /helpers could not be added/.test(x.c.hooksNote() || '') &&
      require('../lib/summary').lines({ setUp: true, record: { version: '0.1.0', hub: 'hub' }, probe: { state: 'none' }, data: 'data', hooksNote: x.c.hooksNote() }).includes(remote.WORDS.hooksLeftAlone), JSON.stringify(x.logs))
    end(x)
  }

  console.log('-- a PC set up whose Remote access is not set up yet --')
  {
    const x = await inState('new-text-seen')
    x.h.rec = { setUp: true }; x.h.down = false; x.h.noAccess = true
    await x.c.poll()
    const st = x.c.state()
    check('the Hub runs and its Remote access is not set up: stage new, no problem (not "not running")', canon(st) === canon(expected('new-text-seen')), canon(st))
    check('... which the status bar item says as "not finished setting up"', /not finished setting up/.test((require('../lib/summary').bar({ state: st, setUp: true, switcher: 'fine' }) || {}).tooltip || ''))
    x.h.down = true
    await x.c.poll()
    check('... while a Hub that is not there is still the problem not running', x.c.state().problem && x.c.state().problem.kind === 'notRunning')
    end(x)
  }

  console.log('-- a Disable that keeps failing a step never locks Turn on out --')
  {
    const x = await inState('ready-devices')
    x.h.results.disable = { result: 'partly', failed: ['record'], kept: true }
    await x.ask({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: true } })
    await x.c.idle()
    let st = x.c.state()
    check('the record step failed: disabled, the record kept, and the state says it was not deleted', st.stage === 'disabled' && st.disabled.kept === true && st.problem && st.problem.text === remote.WORDS.disableRecordKept && x.h.rec.disabled.finished === false, canon(st))
    const disables = () => x.h.life.filter((l) => l === 'disable').length
    const c2 = remote.createRemote({ engine: x.eng, platform: 'windows', store: { get: () => '1', update: async () => {} }, fastMs: 20, progressFile: PROGRESS })
    await c2.idle()
    const n0 = disables()
    await c2.finish()
    await c2.idle()
    check('the next start finishes it once by itself; the step fails again and the state still says so', disables() === n0 + 1 && c2.state().problem && c2.state().problem.text === remote.WORDS.disableRecordKept, canon(c2.state()))
    await c2.finish()
    const cn = await c2.answer({ v: 1, op: 'act', action: 'connect', args: {} })
    await c2.idle()
    check('... and not again in that window: another action is refused as disabled, not busy, and Disable is not run', cn.error && cn.error.code === 'failed' && disables() === n0 + 1, JSON.stringify(cn))
    const on = await c2.answer({ v: 1, op: 'act', action: 'start', args: {} })
    await c2.idle()
    st = c2.state()
    check('Turn on is accepted and turns Awaydesk on, without running Disable again', on.accepted === true && st.stage === 'ready' && x.h.life[x.h.life.length - 1] === 'turnOn' && disables() === n0 + 1 && !x.h.rec.disabled, JSON.stringify(on) + canon(st))
    c2.dispose(); end(x)
  }
  {
    const x = await inState('ready-devices')
    x.h.rec = { setUp: true, disabled: { kept: true, finished: false } }
    x.h.hold('disable')
    void x.c.finish()
    await until(() => x.c.state().stage === 'disabling', 3000)
    const on = await x.ask({ v: 1, op: 'act', action: 'start', args: {} })
    check('Turn on while the automatic finish runs: accepted, never busy', on.accepted === true && x.c.state().stage === 'setup', JSON.stringify(on))
    x.h.release('disable')
    await x.c.idle()
    await until(() => x.h.life.includes('turnOn'), 3000)
    await x.c.idle()
    check('the finish stopped between its steps and Turn on ran after it: on, the switch-off gone', x.h.life.join() === 'disable,turnOn' && !x.h.rec.disabled && x.c.state().stage === 'ready', x.h.life.join() + ' ' + canon(x.c.state()))
    end(x)
  }
  {
    const x = await inState('ready-devices')
    x.h.rec = { setUp: true, disabled: { kept: true, finished: false } }
    const on = await x.ask({ v: 1, op: 'act', action: 'start', args: {} })
    await x.c.idle()
    const f = await x.c.finish()
    check('Turn on in a window whose automatic finish has not run yet: no Disable at all, before or after', on.accepted === true && f === null && x.h.life.join() === 'turnOn', x.h.life.join())
    end(x)
  }

  console.log('-- start says which first-time text was agreed to --')
  {
    const x = await inState('new-text-seen')
    const a = await x.ask({ v: 1, op: 'act', action: 'start', args: { agreed: '1' } })
    check('a start the Switcher makes by itself once the text is agreed (agreed equal to it): accepted', a.accepted === true && x.c.state().stage === 'setup', JSON.stringify(a))
    end(x)
    const y = await inState('new')
    const b = await y.ask({ v: 1, op: 'act', action: 'start', args: { agreed: 1 } })
    const l = await y.ask({ v: 1, op: 'act', action: 'start', args: { agreed: 'x'.repeat(21) } })
    check('agreed that is not a string of 1 to 20 characters: bad-request, nothing recorded or started', b.error && b.error.code === 'bad-request' && l.error && l.error.code === 'bad-request' && y.c.state().seen === null && y.h.life.length === 0)
    end(y)
    const z = await inState('disabled-kept')
    z.store.delete(remote.AGREED)
    const c = await z.ask({ v: 1, op: 'act', action: 'start', args: { agreed: '0' } })
    check('Turn on (the record kept) does not read agreed and records no agreement', c.accepted === true && z.c.state().seen === null, JSON.stringify(c))
    end(z)
  }
  {
    const x = await inState('ready-devices')
    const eng = x.c
    x.h.hold('disable')
    await x.ask({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: false } })
    const two = await x.ask({ v: 1, op: 'act', action: 'start', args: {} })
    const rm = await x.ask({ v: 1, op: 'act', action: 'remove', args: { id: 'dev-1' } })
    check('while Disable runs, start and the Hub\'s actions are refused as busy', two.error && two.error.code === 'busy' && rm.error && rm.error.code === 'busy', JSON.stringify([two, rm]))
    x.h.release('disable'); await eng.idle()
    end(x)
  }
  {
    const x = await inState('ready-devices')
    fs.writeFileSync(PROGRESS, JSON.stringify({ pid: process.pid, id: 'another-window', op: 'disable', at: Date.now() }))
    const r = await x.ask({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: false } })
    const c2 = await x.ask({ v: 1, op: 'act', action: 'connect', args: {} })
    check('another window disabling: the problem elsewhere, and disable refused here as busy', x.c.state().problem.kind === 'elsewhere' && r.error && r.error.code === 'busy', JSON.stringify(r))
    check('... and an action through the Hub too', c2.error && c2.error.code === 'busy', JSON.stringify(c2))
    fs.writeFileSync(PROGRESS, JSON.stringify({ pid: 999999, id: 'gone-window', op: 'disable', at: Date.now() }))
    check('a progress file left by a closed window counts for nothing', x.c.state().problem === null)
    end(x)
  }
  {
    const x = await inState('ready-devices')
    const real = x.h
    const eng2 = engineOf(real)
    eng2.disable = async () => { const e = new Error('Another VS Code window is still setting up Awaydesk.'); e.code = 'LOCKED'; throw e }
    const c2 = remote.createRemote({ engine: eng2, platform: 'windows', store: { get: () => '1', update: async () => {} }, fastMs: 20 })
    await c2.answer({ v: 1, op: 'act', action: 'disable', args: { deleteRecord: false } })
    await c2.idle()
    check('a lock held elsewhere for too long becomes the problem elsewhere, never a throw', c2.state().problem && c2.state().problem.kind === 'elsewhere', canon(c2.state()))
    c2.dispose(); end(x)
  }

  console.log('-- Awaydesk says so itself when nobody is looking --')
  {
    const SEEN = path.join(w.WORLD, 'awaydesk', 'seen-devices')
    const WATCH = path.join(w.WORLD, 'awaydesk', 'watching')
    fs.rmSync(path.join(w.WORLD, 'awaydesk'), { recursive: true, force: true })
    const said = [[], [], [], []]
    const logs = []
    const x = await inState('ready-devices', { opts: { seenDir: SEEN, watchDir: WATCH, announce: (a) => said[0].push(a) } })
    const win = (i) => remote.createRemote({ engine: x.eng, platform: 'windows', store: { get: () => '1', update: async () => {} }, fastMs: 20, slowMs: 60000, progressFile: PROGRESS, seenDir: SEEN, watchDir: WATCH, announce: (a) => said[i].push(a), log: (l) => logs.push(l) })
    const all = () => said.reduce((n, s) => n + s.length, 0)
    check('the first time, the devices already there count as seen, silently', all() === 0 && fs.readdirSync(SEEN).length === 2, fs.readdirSync(SEEN).join())
    const c1 = win(1)
    await c1.idle()
    x.h.devices = [DEV['dev-1'], DEV['dev-2'], DEV['dev-3']]
    await x.c.poll(); await c1.poll()
    const got = said[0].concat(said[1])
    check('a new device with no pop-up watched: one notification with its name, from one of the two windows', got.length === 1 && got[0].kind === 'device' && got[0].name === 'iPad', JSON.stringify(said))
    x.c.dispose(); c1.dispose()
    x.h.devices = x.h.devices.concat([{ id: 'dev-4', name: 'Pixel', kind: 'phone', createdAt: 1764499990000 }])
    const c2 = win(2)
    await c2.idle()
    check('a device that connected while every window was closed is announced at the next start', said[2].length === 1 && said[2][0].name === 'Pixel', JSON.stringify(said[2]))
    const c3 = win(3)
    await c3.idle()
    await c2.answer({ v: 1, op: 'watch', on: true })
    x.h.devices = x.h.devices.concat([{ id: 'dev-5', name: 'Galaxy Tab', kind: 'tablet', createdAt: 1764499995000 }])
    await c3.poll(); await c2.poll()
    check('while a pop-up is watched in any window nothing is said, and the device counts as seen', said[2].length === 1 && said[3].length === 0 && fs.readdirSync(SEEN).length === 5, JSON.stringify(said))
    await c2.answer({ v: 1, op: 'watch', on: false })
    await c3.poll()
    check('... also after the pop-up closed', said[3].length === 0)
    const r = await c3.answer({ v: 1, op: 'act', action: 'connect', args: {} })
    check('a code made for a caller while no pop-up is watched: Awaydesk says so, once', r.accepted === true && said[3].length === 1 && said[3][0].kind === 'code', JSON.stringify([r, said[3]]))
    await c2.answer({ v: 1, op: 'watch', on: true })
    const r2 = await c2.answer({ v: 1, op: 'act', action: 'connect', args: {} })
    check('... and nothing when the pop-up is watched', r2.accepted === true && said[2].length === 1, JSON.stringify(said[2]))
    check('every act is in the log with how it was answered, and no link or token is', logs.filter((l) => /^remote: act "connect": accepted$/.test(l)).length === 2 && !logs.some((l) => /https?:|#p=|T{10}/.test(l)), JSON.stringify(logs))
    c2.dispose(); c3.dispose()
    check('a closed window leaves no watch behind', fs.readdirSync(WATCH).length === 0, fs.readdirSync(WATCH).join())
    end(x)
  }
  {
    const x = await inState('new')
    x.h.script = () => require('./fake-hub').GOOD
    await x.ask({ v: 1, op: 'act', action: 'start', args: { agreed: '1' } })
    await x.c.idle()
    check('a setup that ends with no pop-up watched makes no code by itself', x.c.state().stage === 'ready' && x.c.state().pairing === null && x.h.count('ticket') === 0, canon(x.c.state()))
    await x.ask({ v: 1, op: 'watch', on: true })
    await until(() => x.c.state().pairing, 3000)
    check('... it does once the pop-up is watched', !!x.c.state().pairing && x.h.count('ticket') === 1)
    end(x)
  }

  console.log('-- what the Hub\'s answers become --')
  const P = remote.problemOf
  check('nothing wrong: null', P(ON) === null)
  check('a registration queued (no error yet): no problem, setup goes on', P({ setUp: false, on: false, state: 'off', service: { waiting: true, lastError: null } }) === null)
  check('the week\'s places taken: refused, with the time it asks again', canon(P({ service: { waiting: true, nextAskAt: 5, lastError: { code: 'ceiling' } } })) === canon({ kind: 'refused', retryAt: 5 }))
  check('the service busy while a registration waits: unreachable', P({ service: { waiting: true, lastError: { code: 'busy' } } }).kind === 'unreachable')
  const T0 = 1764500000000
  check('this connection\'s new PC for the day taken (rate, next try an hour or more away): refused, with that time', canon(P({ service: { waiting: true, nextAskAt: T0 + 3600000, lastError: { code: 'rate' } } }, T0)) === canon({ kind: 'refused', retryAt: T0 + 3600000 }) &&
    canon(P({ service: { waiting: true, nextAskAt: new Date(T0 + 20 * 3600000).toISOString(), lastError: { code: 'rate' } } }, T0)) === canon({ kind: 'refused', retryAt: T0 + 20 * 3600000 }))
  check('a short wait after rate (the request limit): still unreachable', P({ service: { waiting: true, nextAskAt: T0 + 3599000, lastError: { code: 'rate' } } }, T0).kind === 'unreachable' &&
    P({ service: { waiting: true, nextAskAt: null, lastError: { code: 'rate' } } }, T0).kind === 'unreachable')
  {
    const x = await inState('ready-empty')
    x.h.phone = { ok: true, setUp: false, on: false, state: 'off', problem: 'p', service: { kind: 'waiting', waiting: true, nextAskAt: Date.now() + 5 * 3600000, lastError: { code: 'rate', text: 'p' } } }
    await x.c.poll()
    const pr = x.c.state().problem
    check('... and the state the Switcher reads says refused with that time', pr && pr.kind === 'refused' && pr.retryAt === x.h.phone.service.nextAskAt, canon(pr))
    end(x)
  }
  check('the relay out of reach: unreachable', P(Object.assign({}, ON, { state: 'problem', problem: RELAY })).kind === 'unreachable')
  check('a final refusal (invite needed, closed, blocked): the service\'s own sentence', canon(P({ setUp: false, on: false, state: 'off', problem: 'x', service: { kind: 'refused', waiting: false, lastError: { code: 'closed', text: 'Paused.' } } })) === canon({ kind: 'service', text: 'Paused.' }))
  check('a certificate warning or the day\'s data allowance: the Hub\'s sentence', P(Object.assign({}, ON, { warning: 'W.' })).text === 'W.' && P(Object.assign({}, ON, { notice: 'N.' })).text === 'N.')
  check('the Hub source still says the relay sentence this mapping reads', fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'pipe', 'service.js'), 'utf8').includes(RELAY))

  console.log('-- the details page when the editor cannot open it --')
  {
    const x = await inState('ready-devices', { opts: { openDetails: async () => { throw new Error('no editor') } } })
    const dt = await x.ask({ v: 1, op: 'act', action: 'details', args: {} })
    check('a page that cannot be opened is answered failed, never thrown', dt.error && dt.error.code === 'failed')
    const y = await inState('ready-devices', { opts: { openDetails: null } })
    const dy = await y.ask({ v: 1, op: 'act', action: 'details', args: {} })
    check('without an editor to open it, details says so plainly', dy.error && dy.error.code === 'failed')
    end(x)
    end(y)
  }
  console.log('-- off Windows --')
  {
    const c = remote.createRemote({ engine: null, platform: 'other', version: '0.1.0' })
    const st = await c.answer({ v: 1, op: 'state' })
    const a = await c.answer({ v: 1, op: 'act', action: 'start', args: {} })
    check('platform other, stage new, and actions say Windows only', st.state.platform === 'other' && st.state.stage === 'new' && a.error && a.error.code === 'failed')
    c.dispose()
  }
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
