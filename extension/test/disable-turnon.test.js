const w = require('./world')
const fs = require('fs')
const path = require('path')
const hubLib = require('../lib/hub')
const H = require('./disable-help')
const { check } = w

const V = '0.1.0'

async function withFake(name, make, fn) {
  const orig = hubLib[name]
  hubLib[name] = make(orig)
  try { return await fn() } finally { hubLib[name] = orig }
}

async function allOff(what, t) {
  check(what + ': nothing left on: the answer says so and it is so (Hub stopped, Remote access off, no hooks, no start with Windows, still switched off)',
    t.result === 'failed' && Array.isArray(t.on) && t.on.length === 0 && !(await w.busy()) && H.accessOn() === false && !H.ourHooks() && !w.shortcut() && !!H.rec().disabled && H.rec().startWithWindows === false,
    JSON.stringify({ t, busy: await w.busy(), access: H.accessOn(), hooks: H.ourHooks(), shortcut: !!w.shortcut(), rec: H.rec().disabled }))
}

async function main() {
  console.log('-- set up, Remote access, then Disable --')
  H.ownSettings()
  const L = H.lifeOf(V)
  check('set up', (await L.setup()).result === 'done')
  H.ownAccess()
  check('Disable', (await L.disable()).result === 'done')

  console.log('-- Turn on fails at starting the Hub --')
  const t1 = await withFake('start', () => async () => false, () => L.turnOn())
  check('failed at start', t1.result === 'failed' && t1.step === 'start' && /did not answer/.test(t1.text), JSON.stringify(t1))
  await allOff('start', t1)

  console.log('-- Turn on: the Hub started but answered too late (it runs after all) --')
  const t2 = await withFake('start', (orig) => async (...a) => { await orig(...a); return false }, () => L.turnOn())
  check('failed at start', t2.result === 'failed' && t2.step === 'start', JSON.stringify(t2))
  await allOff('start, late', t2)

  console.log('-- Turn on fails at switching Remote access on --')
  const t3 = await withFake('pipe', (orig) => async (p, action, ms, extra) => (action === 'enable' && extra && extra.on ? { code: 200, json: { ok: false, error: 'Remote access could not be switched on.' } } : orig(p, action, ms, extra)), () => L.turnOn())
  check('failed at access, with the Hub\'s sentence', t3.result === 'failed' && t3.step === 'access' && t3.text === 'Remote access could not be switched on.', JSON.stringify(t3))
  await allOff('access', t3)

  console.log('-- Turn on fails at start with Windows, after the hooks went back in --')
  const t4 = await withFake('signInOn', () => async () => ({ code: 1, out: 'Start with Windows could not be turned on.' }), () => L.turnOn())
  check('failed at windows', t4.result === 'failed' && t4.step === 'windows', JSON.stringify(t4))
  await allOff('windows', t4)
  check('the person\'s own settings still there', /echo mine/.test(H.settingsText()) && /my-own/.test(H.settingsText()))

  console.log('-- Turn on: start with Windows written, but reported as failed --')
  const t5 = await withFake('signInOn', (orig) => async (...a) => { await orig(...a); return { code: 1, out: 'Start with Windows could not be turned on.' } }, () => L.turnOn())
  await allOff('windows, written', t5)

  console.log('-- and then Turn on works --')
  const t6 = await L.turnOn()
  check('done: Hub, Remote access, hooks, start with Windows', t6.result === 'done' && !!(await w.hubStatus()) && H.accessOn() === true && H.ourHooks() && !!w.shortcut() && !H.rec().disabled, JSON.stringify(t6))

  console.log('-- Turn on puts back what the person had: start with Windows and Remote access off before Disable --')
  check('start with Windows turned off by the person', (await L.startWithWindows(false)).result === 'off' && !w.shortcut())
  const off = await hubLib.pipe(require('../lib/places').places({ version: V, extensionPath: w.BUNDLE }), 'enable', 0, { on: false })
  check('Remote access turned off by the person', off.code === 200 && H.accessOn() === false, JSON.stringify(off))
  const d7 = await L.disable()
  check('Disable keeps what was on before', d7.result === 'done' && H.rec().disabled.before.startWithWindows === false && H.rec().disabled.before.accessOn === false, JSON.stringify(H.rec().disabled))
  const steps = []
  const t7 = await L.turnOn({ onStep: (s) => steps.push(s.step + ':' + s.state) })
  check('Turn on: done, the Hub and the hooks back, start with Windows and Remote access skipped', t7.result === 'done' && steps.includes('access:skipped') && steps.includes('windows:skipped') && !!(await w.hubStatus()) && H.ourHooks(), steps.join())
  check('they stay off: no shortcut, the record says start with Windows off, Remote access off', !w.shortcut() && H.rec().startWithWindows === false && H.accessOn() === false, JSON.stringify(H.rec()))
  const d8 = await L.disable()
  const t8 = await L.turnOn()
  check('and again after another Disable', d8.result === 'done' && t8.result === 'done' && !w.shortcut() && H.accessOn() === false && H.rec().startWithWindows === false)
  check('the person turns them on again', (await L.startWithWindows(true)).result === 'on' && !!w.shortcut())

  console.log('-- devices, a pending code and pairing tickets removed with the Hub stopped --')
  check('the Hub stopped', (await L.stopNow()).result === 'stopped' && !(await w.busy()))
  const dv = H.addDevices()
  dv.newCode()
  dv.newTicket()
  dv.newTicket()
  const j0 = H.devicesJson()
  check('before: two devices, a code, two tickets', j0.devices.length === 2 && !!j0.code && j0.tickets.length === 2, JSON.stringify(j0))
  const d9 = []
  const r9 = await L.disable({ onStep: (s) => d9.push(s) })
  const j1 = H.devicesJson()
  const dev = d9.find((s) => s.step === 'devices' && s.state !== 'running')
  check('Disable with the Hub stopped: done, the devices step done by the command line', r9.result === 'done' && dev.state === 'done' && dev.removed === 2 && !(await w.busy()), JSON.stringify(dev))
  check('every device, the code and the tickets gone', j1.devices.length === 0 && j1.code === null && j1.tickets.length === 0, JSON.stringify(j1))

  console.log('-- a start-with-Windows entry that cannot be deleted (Awaydesk.lnk, or a Mac\'s LaunchAgent, is a folder) --')
  check('Turn on', (await L.turnOn()).result === 'done')
  const lnk = path.join(w.STARTUP, w.ENTRY)
  fs.rmSync(lnk, { force: true })
  fs.mkdirSync(path.join(lnk, 'inside'), { recursive: true })
  const d10 = []
  const r10 = await L.disable({ onStep: (s) => d10.push(s) })
  const win = d10.find((s) => s.step === 'windows' && s.state !== 'running')
  check('the windows step fails with its sentence; Disable ends partly, the other steps done', r10.result === 'partly' && r10.failed.join() === 'windows' && win.state === 'failed' &&
    (w.MAC ? /could not be taken out of ~\/Library\/LaunchAgents/ : /could not be taken out of the Startup folder/).test(win.text) && !(await w.busy()) && !H.ourHooks() && H.accessOn() === false, JSON.stringify(r10) + JSON.stringify(win))
  check('the record says not finished', H.rec().disabled.finished === false)
  fs.rmSync(lnk, { recursive: true, force: true })
  const r11 = await L.disable()
  check('once it can be deleted, Disable again ends done', r11.result === 'done' && H.rec().disabled.finished === true, JSON.stringify(r11))

  await w.stopHub()
  w.done()
}

main().catch(async (e) => { console.error(e); try { await w.stopHub() } catch {  } process.exit(1) })
