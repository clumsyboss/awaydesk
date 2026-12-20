const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')

const WORLD = process.env.AWAYDESK_TEST_WORLD
const BUNDLE = process.env.AWAYDESK_TEST_BUNDLE

function refuse(why) {
  console.error('Refusing to run: ' + why + '. Run the tests with npm test (test/run.js), which gives each file a throwaway world.')
  process.exit(3)
}

if (!WORLD || !BUNDLE) refuse('no throwaway world')
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) {
  if (process.env[k]) refuse(k + ' is set')
}
const under = (p) => !!p && path.resolve(p).toLowerCase().startsWith(path.resolve(WORLD).toLowerCase() + path.sep)
for (const k of ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'CLAUDE_HUB_HOME']) {
  if (!under(process.env[k])) refuse(k + ' is not in the throwaway world')
}
if (!under(os.homedir())) refuse('the home folder is not in the throwaway world')
const PORT = Number(process.env.CLAUDE_HUB_PORT)
const PROXY = Number(process.env.CLAUDE_HUB_PROXY_PORT)
if (!PORT || !PROXY || [7311, 7312].includes(PORT) || [7311, 7312].includes(PROXY)) refuse('the ports are not the test\'s own')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra !== undefined ? '  <- ' + String(extra).slice(0, 600) : '')) }
}
function done() {
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  process.exit(failed ? 1 : 0)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 10000)
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(100) }
}
const busy = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port: port || PORT }, () => { s.destroy(); resolve(true) })
  s.on('error', () => resolve(false))
  s.setTimeout(1500, () => { s.destroy(); resolve(false) })
})
const get = (p, port) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port: port || PORT, path: p, agent: false, timeout: 4000 }, (res) => {
    let body = ''
    res.on('data', (d) => (body += d))
    res.on('end', () => resolve({ status: res.statusCode, body }))
  }).on('error', () => resolve({ status: 0, body: '' }))
})
function secret() {
  try { return fs.readFileSync(path.join(process.env.CLAUDE_HUB_HOME, 'hook-secret'), 'utf8').trim() } catch { return '' }
}
async function hubStatus() {
  const r = await get('/claude-hub/status/' + secret())
  try { return r.status === 200 ? JSON.parse(r.body) : null } catch { return null }
}

const LOCAL = process.env.LOCALAPPDATA
const ROOT = require('../lib/places').places({ env: process.env }).root
const MAC = process.platform === 'darwin'
const STARTUP = MAC ? path.join(os.homedir(), 'Library', 'LaunchAgents') : path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
const ENTRY = MAC ? require('../lib/places').MAC_AGENT : 'Awaydesk.lnk'
const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json')
const DATA = process.env.CLAUDE_HUB_HOME

function shortcut() {
  const f = path.join(STARTUP, ENTRY)
  if (!fs.existsSync(f)) return null
  const auto = require(path.join(BUNDLE, 'hub', 'src', 'autostart.js'))
  if (MAC) return (auto.readLaunchAgent && auto.readLaunchAgent(f)) || { error: 'not a LaunchAgent of Awaydesk\'s' }
  try { return auto.readShortcut(f) } catch (e) { return { error: e.message } }
}

const launchArg = (hub) => MAC ? path.join(hub, 'src', 'launch.js') : '"' + path.join(hub, 'src', 'launch.js') + '"'
const nodeIn = (...dir) => path.join(...dir, ...require('../lib/places').nodeParts())

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return !!(e && e.code === 'EPERM') }
}

function hubPid() {
  try { return Number(fs.readFileSync(path.join(DATA, 'hub.pid'), 'utf8').trim().split(/\s+/)[0]) || null } catch { return null }
}

async function stopHub() {
  const pid = hubPid() || (await hubStatus().then((s) => s && s.hub && s.hub.pid, () => null))
  await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method: 'POST', path: '/claude-hub/stop/' + secret(), timeout: 3000 }, (res) => { res.resume(); res.on('end', resolve) })
    req.on('error', resolve)
    req.on('timeout', () => { req.destroy(); resolve() })
    req.end()
  })
  const free = await until(async () => !(await busy()), 30000)
  if (pid) await until(async () => !alive(pid), 30000)
  return free
}

module.exports = { WORLD, BUNDLE, PORT, PROXY, LOCAL, ROOT, MAC, STARTUP, ENTRY, SETTINGS, DATA, check, done, sleep, until, busy, get, secret, hubStatus, shortcut, launchArg, nodeIn, stopHub, alive, hubPid }
