const w = require('./world')
const fake = require('./fake-vscode')
const H = require('./disable-help')
const { check } = w

const V = '0.1.0'

async function nextStart() {
  fake.clear()
  const win = fake.window({ version: V })
  const r = await win.ready
  win.close()
  return { r, said: fake.messages.map((m) => m.text) }
}

async function main() {
  console.log('-- set up, with the person\'s own settings, two devices and Remote access --')
  H.ownSettings()
  const L = H.lifeOf(V)
  check('set up', (await L.setup()).result === 'done')
  H.ownAccess()
  H.addDevices()

  console.log('-- a Disable that is not cut off: the end every cut-off one must reach --')
  const d0 = await L.disable()
  const want = await H.picture()
  check('done, and everything off', d0.result === 'done' && want.access === false && want.devices === 0 && !want.hub && !want.shortcut && !H.ourHooks() && want.disabled.finished === true, JSON.stringify(want))

  for (const step of ['access', 'windows', 'devices', 'hooks', 'stop']) {
    console.log('-- cut off as the ' + step + ' step starts --')
    const on = await L.turnOn()
    H.addDevices()
    check(step + ': on again first, with devices and Remote access', on.result === 'done' && H.accessOn() === true && H.deviceCount() === 2 && !!(await w.hubStatus()), JSON.stringify(on))
    const c = await H.cutOff(V, 'disable', step, 'running')
    check(step + ': the window\'s process ended there', c.code === 9 && !c.result, c.out)
    check(step + ': the switch-off was written first: disabled, not finished', H.rec().disabled && H.rec().disabled.finished === false && H.rec().startWithWindows === false, JSON.stringify(H.rec()))
    if (step !== 'access') check(step + ': nothing can connect any more: Remote access is off', H.accessOn() === false)
    if (['devices', 'hooks', 'stop'].includes(step)) check(step + ': and start with Windows is off', !w.shortcut())
    if (['hooks', 'stop'].includes(step)) check(step + ': and the devices are gone', H.deviceCount() === 0)
    const e = await H.lifeOf(V).ensure()
    check(step + ': a start of VS Code in between turns nothing on (disabled, unfinished)', e.result === 'disabled' && e.unfinished === true && (step === 'access' || H.accessOn() === false), JSON.stringify(e))
    const n = await nextStart()
    check(step + ': the next start of VS Code finishes it, quietly', n.r && n.r.result === 'disabled' && n.r.finished === true && n.said.length === 0, JSON.stringify(n))
    const got = await H.picture()
    check(step + ': the end is the same as a Disable never cut off', JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got) + ' <> ' + JSON.stringify(want))
  }

  for (const step of ['start', 'access']) {
    console.log('-- Turn on cut off once its ' + step + ' step is done --')
    const c = await H.cutOff(V, 'turnOn', step, 'done')
    check('turn on, ' + step + ': the window\'s process ended there', c.code === 9 && !c.result, c.out)
    check('turn on, ' + step + ': the record still says switched off', !!H.rec().disabled, JSON.stringify(H.rec()))
    const e = await H.lifeOf(V).ensure()
    check('turn on, ' + step + ': a start of VS Code does not take it for on', e.result === 'disabled', JSON.stringify(e))
    const t = await L.turnOn()
    check('turn on, ' + step + ': the next Turn on ends done: Hub, Remote access, hooks, start with Windows, the switch-off cleared', t.result === 'done' && !!(await w.hubStatus()) && H.accessOn() === true && H.ourHooks() && !!w.shortcut() && !H.rec().disabled, JSON.stringify(t))
    const d = await L.disable()
    check('turn on, ' + step + ': and Disable after it ends as ever', d.result === 'done' && JSON.stringify(await H.picture()) === JSON.stringify(want), JSON.stringify(await H.picture()))
  }

  await w.stopHub()
  w.done()
}

main().catch(async (e) => { console.error(e); try { await w.stopHub() } catch {  } process.exit(1) })
