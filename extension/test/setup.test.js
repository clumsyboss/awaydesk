const w = require('./world')
const fs = require('fs')
const path = require('path')
const fake = require('./fake-vscode')
const { check } = w

const COPY = path.join(w.ROOT, '0.1.0')
const HUB = path.join(COPY, 'hub')
const NODE = path.join(COPY, 'node', 'node.exe')
const LNK = path.join(w.STARTUP, 'Awaydesk.lnk')

function settingsHooks() {
  try { return JSON.stringify(JSON.parse(fs.readFileSync(w.SETTINGS, 'utf8')).hooks || {}) } catch { return '' }
}

async function main() {
  console.log('-- installed, not set up --')
  const w1 = fake.window()
  const r1 = await w1.ready
  check('after install there is no offer to set up in a notification (the Switcher\'s pop-up opens instead)', r1.result === 'not-set-up' && fake.said(/Set it up now/).length === 0)
  check('installing changed nothing on the PC: no copy, no hooks, no Startup entry, no Hub', !fs.existsSync(w.ROOT) && !fs.existsSync(w.SETTINGS) &&
    fs.readdirSync(w.STARTUP).length === 0 && !(await w.busy()) && !fs.existsSync(w.DATA))
  w1.close()
  const w2 = fake.window()
  await w2.ready
  check('a second window offers nothing either', fake.said(/Set it up now/).length === 0 &&!fs.existsSync(w.ROOT))
  fake.clear()
  const s0 = await fake.commands['awaydesk.start']()
  check('Start before setup says it is not set up, with a Set up button, and changes nothing', s0.result === 'not-set-up' &&
    fake.said(/isn't set up on this PC yet/).length === 1 && fake.said(/isn't set up/)[0].buttons.join() === 'Set up' && !fs.existsSync(w.ROOT))
  await fake.commands['awaydesk.stop']()
  check('Stop before setup says the same and changes nothing', fake.said(/isn't set up on this PC yet/).length === 2 && !fs.existsSync(w.ROOT))

  console.log('-- Awaydesk: Set up --')
  fake.clear()
  const t = Date.now()
  const r = await fake.setUpPc()
  console.log('       (setup took ' + ((Date.now() - t) / 1000).toFixed(1) + ' s)')
  check('setup is done', r.result === 'done', JSON.stringify(r) + JSON.stringify(fake.messages))
  const copy = require('../lib/copy')
  const m = copy.readManifest(path.join(w.BUNDLE, 'files.json'))
  check('the Hub and node.exe are copied to %LOCALAPPDATA%\\Awaydesk\\0.1.0 and the copy checks out', (await copy.checkCopy(COPY, m)).ok && fs.existsSync(NODE))
  const cur = copy.readCurrent(path.join(w.ROOT, 'current.json'))
  check('current.json records setup and the copy in use', cur && cur.setUp === true && cur.version === '0.1.0' && cur.hub === HUB && cur.node === NODE && cur.startWithWindows === true)
  const st = await w.hubStatus()
  check('the Hub runs from the copy, with the carried Node, the data folder and the test\'s ports', st && st.hub.folder === HUB && st.hub.node === NODE &&
    st.hub.data === w.DATA && st.hub.port === w.PORT && st.hub.proxyPort === w.PROXY, JSON.stringify(st && st.hub))
  check('the hooks are in Claude Code\'s settings, pointing at this Hub', st && st.hooks.installed === true && settingsHooks().includes('127.0.0.1:' + w.PORT + '/'))
  const sc = w.shortcut()
  check('start with Windows is on: the shortcut runs the copy\'s launch.js with the carried Node', sc && sc.target === NODE && sc.cwd === HUB &&
    sc.args === '"' + path.join(HUB, 'src', 'launch.js') + '"', JSON.stringify(sc))
  check('nothing else in the Startup folder, nothing left half-made', fs.readdirSync(w.STARTUP).join() === 'Awaydesk.lnk' &&
    fs.readdirSync(w.ROOT).sort().join() === '0.1.0,current.json')
  const pid = st && st.hub.pid
  const stamp = fs.statSync(path.join(HUB, 'src', 'server.js')).mtimeMs

  console.log('-- a second activation does nothing new --')
  fake.clear()
  const w3 = fake.window()
  const r3 = await w3.ready
  const st3 = await w.hubStatus()
  check('a new window finds the Hub running and changes nothing', r3.result === 'running' && st3 && st3.hub.pid === pid &&
    fs.statSync(path.join(HUB, 'src', 'server.js')).mtimeMs === stamp && fake.messages.length === 0, JSON.stringify(r3) + JSON.stringify(fake.messages))
  const again = await fake.setUpPc()
  check('Set up again says it is already set up, and the Hub keeps running', again.result === 'already' && (await w.hubStatus()).hub.pid === pid)

  console.log('-- Stop and Start --')
  fake.clear()
  await fake.commands['awaydesk.stop']()
  check('Stop stops the Hub and says it starts again with VS Code or Start', !(await w.busy()) && fake.said(/^Stopped the Awaydesk Hub, so your devices can't reach this PC for now\. It starts again the next time VS Code starts, or with Awaydesk: Start\.$/).length === 1)
  check('start with Windows and the hooks stay as they were', !!w.shortcut() && settingsHooks().includes('127.0.0.1:' + w.PORT + '/'))
  await fake.commands['awaydesk.stop']()
  check('Stop when it is not running says so', fake.said(/^The Awaydesk Hub isn't running\.$/).length === 1)
  const s1 = await fake.commands['awaydesk.start']()
  const st4 = await w.hubStatus()
  check('Start starts it again from the copy and says so', s1.result === 'started' && st4 && st4.hub.folder === HUB && fake.said(/^The Awaydesk Hub is running\.$/).length === 1)
  await fake.commands['awaydesk.start']()
  check('Start when it runs says it is already running', fake.said(/^The Awaydesk Hub is already running\.$/).length === 1)

  console.log('-- a start of VS Code with the Hub stopped --')
  await w.stopHub()
  fake.clear()
  const w4 = fake.window()
  const r4 = await w4.ready
  check('the Hub is started, quietly', r4.result === 'started' && (await w.hubStatus()).hub.folder === HUB && fake.messages.length === 0, JSON.stringify(r4))

  console.log('-- a damaged copy --')
  await w.stopHub()
  const victim = path.join(HUB, 'src', 'server.js')
  const good = fs.readFileSync(victim)
  fs.appendFileSync(victim, '\n// changed\n')
  fake.clear()
  const w5 = fake.window()
  const r5 = await w5.ready
  check('a changed file is found, the copy is refused and copied again, and the Hub started', r5.result === 'started' && r5.repaired === true &&
    r5.bad.includes('hub/src/server.js') && fs.readFileSync(victim).equals(good) && (await w.hubStatus()).hub.folder === HUB, JSON.stringify(r5))
  check('and the user is told in one sentence', fake.said(/found a changed file in its copy of the Hub, so it copied the Hub again and started it\./).length === 1)
  check('no copy is left half-made', fs.readdirSync(w.ROOT).sort().join() === '0.1.0,current.json')

  await w.stopHub()
  for (const x of [w2, w3, w4, w5]) x.close()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
