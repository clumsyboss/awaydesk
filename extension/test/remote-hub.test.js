const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const path = require('path')
const fake = require('./fake-vscode')
const hub = require('../lib/hub')
const contract = require('../lib/remote-contract')
const { places } = require('../lib/places')
const { check, until } = w

const PIPE = path.join(w.DATA, 'pipe')
const LABEL = 'abcdefghijklmnopqrstuvwxyz'
const devicesFile = path.join(w.DATA, 'devices.json')
const UA = {
  phone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  tablet: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  computer: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
}

const refused = []
const origSpawn = cp.spawn
cp.spawn = function (cmd, args) {
  if (Array.isArray(args) && args.some((a) => /pipe[\\/]setup\.js$/.test(String(a))) && (args.includes('--service') || args.includes('forget'))) {
    refused.push(args.join(' '))
    return origSpawn.call(this, process.execPath, ['-e', 'process.exit(1)'], arguments[2])
  }
  return origSpawn.apply(this, arguments)
}

const ask = (req) => fake.commands[contract.COMMANDS.awaydesk](req)
const state = async () => (await ask(contract.request('state'))).state
const act = (action, args) => ask(contract.request('act', { action, args: args || {} }))
const accepted = (a) => !!a && a.accepted === true && !a.error
const stateWhen = (fn, ms) => until(async () => { const s = await state(); return fn(s) ? s : null }, ms || 15000)
const devicesRead = () => { try { return JSON.parse(fs.readFileSync(devicesFile, 'utf8')) } catch { return { devices: [], tickets: [], code: null } } }
const config = () => JSON.parse(fs.readFileSync(path.join(PIPE, 'config.json'), 'utf8'))

function ownAccess() {
  const { identity } = require(path.join(w.BUNDLE, 'hub', 'src', 'pipe', 'identity.js')).ensureIdentity(PIPE)
  const { makeCerts } = require(path.join(__dirname, '..', '..', 'test', 'pipe-helpers.js'))
  const certs = makeCerts([{ name: 'pc', sans: ['DNS:*.' + identity.pcid + '.pc.localhost'], days: 90 }])
  fs.writeFileSync(path.join(PIPE, 'tls-key.pem'), certs.leaves.pc.key)
  fs.writeFileSync(path.join(PIPE, 'tls-cert.pem'), certs.leaves.pc.cert)
  certs.cleanup()
  fs.writeFileSync(path.join(PIPE, 'config.json'), JSON.stringify({ mode: 'own', enabled: false, relay: 'wss://relay.localhost:1', label: LABEL, domain: 'pc.localhost' }, null, 2))
}

async function main() {
  const p = places({ version: '0.1.0', extensionPath: w.BUNDLE })
  const win = fake.window({ before: (ext) => ext._test.setRemoteMs({ fastMs: 150, slowMs: 400 }) })
  await win.ready
  await win.ext._test.openedOnInstall()
  await win.ext._test.prompt()
  const SAY = win.ext.SAY

  console.log('-- the command, without and with the Switcher --')
  fake.clear()
  const r0 = await fake.commands['awaydesk.pair']()
  check('Connect without the Switcher: one plain message and nothing else', r0.result === 'no-switcher' && fake.messages.length === 1 && fake.messages[0].text === SAY.noSwitcher, JSON.stringify(fake.messages))
  const pushes = []
  const opens = []
  const stub = fake.vscode.commands.registerCommand(contract.COMMANDS.switcher, async (req) => {
    if (req && req.op === 'changed') { pushes.push(req.state); return { v: 1, ok: true } }
    if (req && req.op === 'open') { opens.push(req); return { v: 1, opened: true } }
    return { v: 1, error: { code: 'unknown-op' } }
  })
  fake.clear()
  const r1 = await fake.commands['awaydesk.pair']()
  check('with the Switcher there: it is asked to open its pop-up for the command, and nothing is said', r1.result === 'opened' && opens.length === 1 &&
    JSON.stringify(opens[0]) === JSON.stringify({ reason: 'command', v: 1, op: 'open' }) && fake.messages.length === 0, JSON.stringify(opens))
  let st = await state()
  check('before setup: stage new, nothing to show, on this system (windows, or mac on a Mac)', st.stage === 'new' && st.problem === null && st.access === false && st.devices.length === 0 && st.pairing === null && st.platform === (w.MAC ? 'mac' : 'windows'), JSON.stringify(st))

  console.log('-- set up, with Remote access set up and off --')
  const su = await fake.setUpPc()
  check('Awaydesk set up for real (the engine; the pop-up is not asked to open by it)', su && su.result === 'done' && opens.length === 1, JSON.stringify(su))
  ownAccess()
  check('the Hub reads Remote access again', (await hub.pipe(p, 'reload')).json.ok === true)
  check('watch on is answered', (await ask(contract.request('watch', { on: true }))).ok === true)
  st = await stateWhen((s) => s.stage === 'ready')
  check('state ready from the real Hub\'s status: Remote access off, no devices, no code, no problem', !!st && st.access === false && st.devices.length === 0 && st.pairing === null && st.problem === null && st.notice === null, JSON.stringify(st))
  check('the state was pushed to the Switcher as it changed', pushes.some((s) => s.stage === 'ready'))

  console.log('-- devices, with their kind, and the new-device notice --')
  const { Devices } = require(path.join(w.BUNDLE, 'hub', 'src', 'devices.js'))
  const dv = new Devices(devicesFile)
  const a = dv.add('iPhone · Safari', UA.phone)
  const b = dv.add('iPad · Safari', UA.tablet)
  st = await stateWhen((s) => s.devices.length === 2)
  const hubList = (await hub.pipe(p, 'devices')).json.devices
  check('the devices from the Hub, each with its id, name, the time it connected and its kind', !!st &&
    JSON.stringify(st.devices) === JSON.stringify(hubList.map((d) => ({ id: d.id, name: d.name, connectedAt: Date.parse(d.createdAt) || d.createdAt, kind: d.kind }))) &&
    st.devices.map((d) => d.kind).join() === 'phone,tablet' && st.devices.every((d) => typeof d.connectedAt === 'number'), JSON.stringify(st && st.devices) + JSON.stringify(hubList))
  check('a device that connected while Awaydesk looked is the notice', !!st && !!st.notice && st.notice.name === 'iPad · Safari', JSON.stringify(st && st.notice))
  check('dismiss ends the notice', accepted(await act('dismiss')) && (await state()).notice === null)

  console.log('-- a real code --')
  const onAt = Date.now()
  let r = await act('connect')
  st = await state()
  const qrOk = (rows) => Array.isArray(rows) && rows.length >= 21 && rows.every((row) => typeof row === 'string' && row.length === rows.length && /^[01]+$/.test(row))
  check('connect turns Remote access on and shows the Hub\'s own code: its link, its picture, its end', accepted(r) && st.access === true && config().enabled === true && !!st.pairing &&
    st.pairing.url.startsWith('https://' + LABEL + '.') && /\.pc\.localhost:1\/#p=[A-Za-z0-9_-]{22}$/.test(st.pairing.url) && qrOk(st.pairing.qr) && st.pairing.expiresAt > Date.now() && devicesRead().tickets.length === 1, JSON.stringify(r) + JSON.stringify(st && st.pairing).slice(0, 300))
  dv.add('Windows · Chrome', UA.computer)
  st = await stateWhen((s) => s.devices.length === 3)
  check('a device that connects while the code shows: the notice, the code ends, and the Hub\'s waiting link is cancelled', !!st && st.notice && st.notice.name === 'Windows · Chrome' && st.pairing === null &&
    st.devices[2].kind === 'computer' && !!(await until(() => devicesRead().tickets.length === 0, 5000)), JSON.stringify(st))

  console.log('-- remove, access off and on, reset --')
  r = await act('remove', { id: a.id })
  st = await state()
  check('remove takes that device off the Hub', accepted(r) && st.devices.length === 2 && !st.devices.some((d) => d.id === a.id) && !dv.read(true).devices.some((d) => d.id === a.id), JSON.stringify(r))
  r = await act('remove', { id: a.id })
  check('a device that is gone already is a bad request', !!r.error && r.error.code === contract.ERRORS.badRequest, JSON.stringify(r))
  r = await act('access', { on: false })
  st = await state()
  check('access off: Remote access off on the Hub too', accepted(r) && st.access === false && config().enabled === false, JSON.stringify(r))
  r = await act('access', { on: true })
  st = await state()
  check('access on again', accepted(r) && st.access === true && config().enabled === true)
  check('connect again shows a new code', accepted(await act('connect')) && !!(await state()).pairing)
  dv.newCode()
  const labelBefore = config().label
  r = await act('reset')
  st = await state()
  const left = devicesRead()
  check('reset: a new address, no device, no code showing, and no code or link waiting at the Hub', accepted(r) && config().label !== labelBefore && st.devices.length === 0 && st.pairing === null && st.notice === null &&
    left.devices.length === 0 && left.tickets.length === 0 && !left.code, JSON.stringify(r) + JSON.stringify(left))
  check('access off again (the Hub keeps Remote access on only for this short while)', accepted(await act('access', { on: false })) && (await state()).access === false)
  check('Remote access was on for less than a minute', Date.now() - onAt < 60000, Date.now() - onAt)

  console.log('-- Disable, the record kept --')
  dv.add('iPhone · Safari', UA.phone)
  await stateWhen((s) => s.devices.length === 1)
  pushes.length = 0
  r = await act('disable', { deleteRecord: false })
  check('disable is accepted at once', accepted(r), JSON.stringify(r))
  st = await stateWhen((s) => s.stage === 'disabled', 60000)
  const dis = pushes.filter((s) => s.stage === 'disabling')
  const steps = dis.map((s) => s.disable.step)
  check('the pushed states show Disable\'s steps as they are reached, in order, to the last', dis.length >= 2 && dis.every((s) => JSON.stringify(s.disable.steps) === '["devices","access","stop"]') &&
    steps.every((x, i) => i === 0 || x >= steps[i - 1]) && steps[steps.length - 1] === 2 && dis.every((s) => s.access === false && s.devices.length === 0 && s.pairing === null), JSON.stringify(steps))
  check('disabled, the record kept; no access, no devices, no problem', !!st && st.disabled && st.disabled.kept === true && st.access === false && st.devices.length === 0 && st.problem === null, JSON.stringify(st))
  check('the Hub stopped and every device removed', !(await w.busy()) && dv.read(true).devices.length === 0)
  r = await act('connect')
  check('while disabled, connect is refused with a sentence', !!r.error && r.error.code === contract.ERRORS.failed && /disabled/.test(r.error.text), JSON.stringify(r))

  console.log('-- Turn on --')
  pushes.length = 0
  const onAgain = Date.now()
  await ask(contract.request('watch', { on: true }))
  r = await act('start')
  check('start (Turn on) is accepted at once', accepted(r), JSON.stringify(r))
  st = await stateWhen((s) => s.stage === 'ready' && !!s.pairing, 90000)
  const ups = pushes.filter((s) => s.stage === 'setup')
  check('the pushed states show Turn on\'s one step', ups.length >= 1 && ups.every((s) => JSON.stringify(s.setup.steps) === '["start"]' && s.setup.step === 0 && s.setup.slow === false), JSON.stringify(ups.map((s) => s.setup)))
  check('Turn on ends ready, with the Hub running and a code to scan', !!st && !!(await w.hubStatus()) && st.access === true && qrOk(st.pairing.qr) && st.problem === null, JSON.stringify(st))
  check('cancel ends the code at the Hub too', accepted(await act('cancel')) && (await state()).pairing === null && devicesRead().tickets.length === 0)
  check('access off again', accepted(await act('access', { on: false })) && Date.now() - onAgain < 60000 + 90000)

  console.log('-- a Hub that is not running, and run --')
  await w.stopHub()
  st = await stateWhen((s) => s.problem && s.problem.kind === 'notRunning')
  check('the Hub stopped: the problem notRunning, still ready', !!st && st.stage === 'ready' && !st.problem.starting, JSON.stringify(st))
  r = await act('connect')
  check('connect while the Hub is not running is refused with a sentence', !!r.error && r.error.code === contract.ERRORS.failed, JSON.stringify(r))
  pushes.length = 0
  r = await act('run')
  check('run is accepted at once', accepted(r), JSON.stringify(r))
  st = await stateWhen((s) => s.stage === 'ready' && s.problem === null, 60000)
  check('while run works the pushed state says starting', pushes.some((s) => s.problem && s.problem.kind === 'notRunning' && s.problem.starting === true), JSON.stringify(pushes.map((s) => s.problem)))
  check('after run: the Hub running, no problem', !!st && !!(await w.hubStatus()))

  console.log('-- a new device while no pop-up is watched --')
  await ask(contract.request('watch', { on: false }))
  fake.clear()
  fake.answer(/^A new device can now reach this PC/, SAY.openRemote)
  const opensBefore = opens.length
  dv.add('Pixel · Chrome', UA.phone)
  await until(() => fake.said(/^A new device can now reach this PC/).length > 0, 15000)
  await until(() => opens.length > opensBefore, 5000)
  await w.sleep(1000)
  const told = fake.said(/^A new device can now reach this PC/)
  check('Awaydesk says so itself, once, with the device\'s name and one button', told.length === 1 && told[0].text === SAY.newDevice('Pixel · Chrome') && JSON.stringify(told[0].buttons) === JSON.stringify([SAY.openRemote]), JSON.stringify(fake.messages))
  check('its button opens Remote access', opens.length === opensBefore + 1 && opens[opens.length - 1].reason === 'command', JSON.stringify(opens))
  check('the act lines in the output channel carry no link', fake.outputs.some((o) => o.lines.some((l) => /remote: act "connect": accepted/.test(l))) && !fake.outputs.some((o) => o.lines.some((l) => /#p=/.test(l))))

  check('the Hub\'s service setup and forget were never run', refused.length === 0, refused.join(' | '))
  await ask(contract.request('watch', { on: false }))
  stub.dispose()
  win.close()
  await w.stopHub()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
