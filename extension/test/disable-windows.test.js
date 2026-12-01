const w = require('./world')
const fake = require('./fake-vscode')
const H = require('./disable-help')
const { check } = w

const V = '0.1.0'
const begun = () => w.until(() => !!(H.rec() && H.rec().disabled), 30000)

async function main() {
  H.ownSettings()
  const L = H.lifeOf(V)
  check('set up', (await L.setup()).result === 'done')
  H.ownAccess()
  H.addDevices()
  const d0 = await L.disable()
  const want = await H.picture()
  check('a Disable on its own, for the end to compare with', d0.result === 'done')
  await L.turnOn()

  console.log('-- Disable in one window while another starts --')
  const p1 = L.disable()
  await begun()
  const [other] = await H.windows(1, V)
  const r1 = await p1
  check('Disable ends done; the window that started meanwhile turned nothing on', r1.result === 'done' && other.result === 'disabled' && other.messages.length === 0, JSON.stringify(other))
  check('the end is the same as a Disable on its own', JSON.stringify(await H.picture()) === JSON.stringify(want), JSON.stringify(await H.picture()))

  console.log('-- Disable in one window while another shows its state --')
  await L.turnOn()
  const p2 = L.disable()
  await begun()
  fake.clear()
  const win = fake.window({ version: V })
  const wr = await win.ready
  const r2 = await p2
  await w.sleep(500)
  check('the other window starts nothing and says nothing', wr && wr.result === 'disabled' && fake.messages.length === 0 && r2.result === 'done' && !(await w.busy()), JSON.stringify(wr))
  const ws = win.ext._test.controller().state()
  check('once Disable is done its status bar item is hidden and its Remote access state says disabled', !win.ext._test.item().shown && ws.stage === 'disabled' && ws.disabled.kept === true && ws.problem === null,
    JSON.stringify({ shown: win.ext._test.item().shown, text: win.ext._test.item().text, stage: ws.stage, disabled: ws.disabled, problem: ws.problem }))
  win.close()

  console.log('-- Disable in one window while another runs Turn on --')
  await L.turnOn()
  const p4 = L.disable()
  await begun()
  const t4 = await H.lifeOf(V).turnOn()
  const r4 = await p4
  check('Turn on waits for the Disable, then turns everything on: no half state', r4.result === 'done' && t4.result === 'done' && t4.waited === true &&
    !!(await w.hubStatus()) && H.accessOn() === true && H.ourHooks() && !!w.shortcut() && !H.rec().disabled, JSON.stringify({ r4: r4.result, t4: [t4.result, t4.waited] }))

  console.log('-- an unfinished Disable finished by two windows starting at once --')
  H.addDevices()
  const c = await H.cutOff(V, 'disable', 'hooks', 'running')
  check('Disable ended for real at the hooks step', c.code === 9 && H.rec().disabled.finished === false, c.out)
  const both = await H.windows(2, V)
  check('both windows end with it finished, neither says anything', both.every((r) => r.result === 'disabled' && r.finished === true && r.messages.length === 0), JSON.stringify(both))
  check('the end is the same as a Disable on its own', JSON.stringify(await H.picture()) === JSON.stringify(want), JSON.stringify(await H.picture()))
  const again = await L.disable({ finish: true })
  check('nothing is left to finish', again.result === 'already')

  await w.stopHub()
  w.done()
}

main().catch(async (e) => { console.error(e); try { await w.stopHub() } catch {  } process.exit(1) })
