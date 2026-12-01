const w = require('./world')
const fs = require('fs')
const path = require('path')
const copy = require('../lib/copy')
const fake = require('./fake-vscode')
const { check } = w

const at = (v) => ({ copy: path.join(w.ROOT, v), hub: path.join(w.ROOT, v, 'hub'), node: path.join(w.ROOT, v, 'node', 'node.exe') })
const current = () => copy.readCurrent(path.join(w.ROOT, 'current.json'))

async function brokenBundle() {
  const dir = path.join(w.WORLD, 'broken bundle')
  fs.cpSync(w.BUNDLE, dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'hub', 'src', 'launch.js'), 'process.exit(0)\n')
  fs.writeFileSync(path.join(dir, 'files.json'), JSON.stringify(await copy.makeManifest(dir)))
  return dir
}

function watch(oldV, newV) {
  const seen = { oldGone: null, newAnswers: null, stop: false }
  ;(async () => {
    while (!seen.stop) {
      if (seen.oldGone === null && !fs.existsSync(at(oldV).copy)) seen.oldGone = Date.now()
      if (seen.newAnswers === null) { const s = await w.hubStatus(); if (s && s.hub.folder === at(newV).hub) seen.newAnswers = Date.now() }
      await w.sleep(50)
    }
  })()
  return seen
}

async function main() {
  console.log('-- set up at 0.1.0 --')
  const w0 = fake.window({ version: '0.1.0' })
  await w0.ready
  const r0 = await fake.setUpPc()
  const st0 = await w.hubStatus()
  check('set up and running from the 0.1.0 copy', r0.result === 'done' && st0 && st0.hub.folder === at('0.1.0').hub)
  const pid0 = st0 && st0.hub.pid
  w0.close()

  console.log('-- an update whose new Hub does not answer --')
  const broken = await brokenBundle()
  fake.clear()
  const wb = fake.window({ version: '0.1.1', bundle: broken })
  const rb = await wb.ready
  const stb = await w.hubStatus()
  check('the update is given up: the old copy runs again and stays the one in use', rb.result === 'update-failed' && rb.back === true && stb && stb.hub.folder === at('0.1.0').hub &&
    current().version === '0.1.0', JSON.stringify(rb))
  check('the old copy is not deleted, and start with Windows still points at it', fs.existsSync(at('0.1.0').node) && w.shortcut() && w.shortcut().target === at('0.1.0').node)
  check('the user is told in one sentence', fake.said(/could not start the Hub of its new version, so the earlier one runs again/).length === 1)
  wb.close()

  console.log('-- the update to 0.1.1 --')
  fake.clear()
  const seen = watch('0.1.0', '0.1.1')
  const w1 = fake.window({ version: '0.1.1' })
  const r1 = await w1.ready
  await w.sleep(400)
  seen.stop = true
  const st1 = await w.hubStatus()
  check('the new copy is made and checks out', (await copy.checkCopy(at('0.1.1').copy, copy.readManifest(path.join(w.BUNDLE, 'files.json')))).ok)
  check('the old Hub is stopped and the new one runs from the 0.1.1 copy', r1.result === 'updated' && r1.from === '0.1.0' && st1 && st1.hub.folder === at('0.1.1').hub &&
    st1.hub.node === at('0.1.1').node && st1.hub.pid !== pid0, JSON.stringify(r1))
  const sc = w.shortcut()
  check('start with Windows points at the new copy', sc && sc.target === at('0.1.1').node && sc.cwd === at('0.1.1').hub && fs.readdirSync(w.STARTUP).join() === 'Awaydesk.lnk')
  const cur = current()
  check('current.json records 0.1.1', cur.version === '0.1.1' && cur.hub === at('0.1.1').hub && cur.node === at('0.1.1').node && cur.from === '0.1.0' && cur.setUp === true)
  check('the old copy is deleted, and only after the new Hub answered', !fs.existsSync(at('0.1.0').copy) && seen.newAnswers && seen.oldGone && seen.newAnswers <= seen.oldGone,
    JSON.stringify(seen))
  check('nothing else is left in %LOCALAPPDATA%\\Awaydesk', fs.readdirSync(w.ROOT).sort().join() === '0.1.1,current.json', fs.readdirSync(w.ROOT).join())
  check('an update is quiet: no message', fake.messages.length === 0, JSON.stringify(fake.messages))
  const pid1 = st1 && st1.hub.pid

  console.log('-- a window still on 0.1.0 --')
  fake.clear()
  const wo = fake.window({ version: '0.1.0' })
  const ro = await wo.ready
  check('changes nothing: the 0.1.1 copy stays in use and running', ro.result === 'older' && current().version === '0.1.1' && (await w.hubStatus()).hub.pid === pid1 &&
    !fs.existsSync(at('0.1.0').copy), JSON.stringify(ro))
  wo.close()
  const w2 = fake.window({ version: '0.1.1' })
  const r2 = await w2.ready
  check('a second window on 0.1.1 does nothing new', r2.result === 'running' && (await w.hubStatus()).hub.pid === pid1)
  w2.close()

  console.log('-- start with Windows off stays off through an update --')
  const life = w1.ext._test.life()
  const off = await life.startWithWindows(false)
  check('turned off', off.result === 'off' && !w.shortcut() && current().startWithWindows === false)
  const w3 = fake.window({ version: '0.1.2' })
  const r3 = await w3.ready
  check('the update to 0.1.2 runs the new copy and leaves start with Windows off', r3.result === 'updated' && (await w.hubStatus()).hub.folder === at('0.1.2').hub &&
    !w.shortcut() && current().startWithWindows === false && fs.readdirSync(w.ROOT).sort().join() === '0.1.2,current.json', JSON.stringify(r3))
  w3.close()
  w1.close()

  await w.stopHub()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
