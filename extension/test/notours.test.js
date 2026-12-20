const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const net = require('net')
const path = require('path')
const fake = require('./fake-vscode')
const { check } = w

const OTHER = path.join(w.BUNDLE, 'hub')
const OURS = path.join(w.ROOT, '0.1.0', 'hub')
const VBS = path.join(w.STARTUP, 'Remote CC Hub.vbs')
const OLD_VBS = path.join(w.STARTUP, 'Claude Hub.vbs')

async function otherInWindow() {
  const c = cp.spawn(process.execPath, [path.join(OTHER, 'src', 'server.js')], { cwd: OTHER, env: process.env, windowsHide: true, stdio: 'ignore' })
  c.exited = false
  c.on('exit', () => { c.exited = true })
  const st = await w.until(async () => { const s = await w.hubStatus(); return s && s.hub.folder === OTHER && s }, 30000)
  return { child: c, st }
}

async function otherInBackground() {
  cp.spawnSync(process.execPath, [path.join(OTHER, 'src', 'launch.js')], { cwd: OTHER, env: process.env, windowsHide: true })
  return w.until(async () => { const s = await w.hubStatus(); return s && s.hub.folder === OTHER && s }, 30000)
}

function earlierScripts() {
  if (w.MAC) return
  fs.writeFileSync(VBS, '\' an earlier install\'s start-at-sign-in script\n')
  fs.writeFileSync(OLD_VBS, '\' an even earlier one\n')
}

async function main() {
  console.log('-- set up --')
  const w1 = fake.window()
  await w1.ready
  const r3 = await fake.setUpPc()
  const st3 = await w.hubStatus()
  check('(this PC is set up by the engine: our Hub runs from the copy)', r3.result === 'done' && st3 && st3.hub.folder === OURS, JSON.stringify(r3))

  console.log('-- set up, another Hub started in the background --')
  await fake.commands['awaydesk.stop']()
  earlierScripts()
  const o2 = await otherInBackground()
  check('(the other Hub runs in the background)', !!o2)
  fake.clear()
  const w2 = fake.window()
  const r4 = await w2.ready
  check('a start of VS Code leaves it alone and says so once', r4.result === 'other' && fake.said(/^Another Hub is already running/).length === 1 &&
    (await w.hubStatus()).hub.pid === o2.hub.pid && (w.MAC || fs.existsSync(VBS)))
  fake.clear()
  const r5 = await fake.commands['awaydesk.stop']()
  check('Stop does not stop a Hub that is not ours', r5.result === 'other' && (await w.hubStatus()).hub.pid === o2.hub.pid)
  fake.clear()
  fake.answer(/^Another Hub is already running/, 'Replace it')
  fake.answer(/^Replace the other Hub/, 'Replace it')
  const r6 = await fake.commands['awaydesk.start']()
  const st6 = await w.hubStatus()
  check('Start, "Replace it", confirmed: the other Hub is stopped and ours runs', r6.result === 'started' && st6 && st6.hub.folder === OURS && st6.hub.pid !== o2.hub.pid,
    JSON.stringify(r6))
  check('the user is told', fake.said(/^Awaydesk replaced the other Hub\. Its own Hub is running now\.$/).length === 1)
  check('its scripts are gone and our shortcut stays', !fs.existsSync(VBS) && !fs.existsSync(OLD_VBS) && w.shortcut() && w.shortcut().cwd === OURS)
  w2.close()

  console.log('-- another program on the port --')
  await fake.commands['awaydesk.stop']()
  const srv = net.createServer((s) => { s.on('error', () => {}); s.end('not a hub\n') })
  await new Promise((r) => srv.listen(w.PORT, '127.0.0.1', r))
  fake.clear()
  const w3 = fake.window()
  const r7 = await w3.ready
  const pt = fake.said(/^Another program on this PC is using port /)
  check('says the port is taken, offers nothing, and leaves it be', r7.result === 'other' && pt.length === 1 && pt[0].buttons.length === 0 &&
    pt[0].text.includes(String(w.PORT)) && srv.listening, JSON.stringify(fake.messages))
  w3.close()
  srv.close()
  await w.sleep(300)
  const w4 = fake.window()
  const r8 = await w4.ready
  check('once the port is free, the next start of VS Code runs ours', r8.result === 'started' && (await w.hubStatus()).hub.folder === OURS)
  w4.close()
  w1.close()

  await w.stopHub()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
