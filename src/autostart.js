const cp = require('child_process')
const fs = require('fs')
const net = require('net')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const SERVER = path.join(__dirname, 'server.js')

const STARTUP_NAME = 'Awaydesk.lnk'
const FORMER_STARTUP_NAMES = ['Remote CC Hub.lnk', 'Remote CC Hub.vbs', 'Claude Hub.vbs']

const MAC_LABEL = 'com.awaydeskapp.hub'
const MAC_PLIST = MAC_LABEL + '.plist'
const LAUNCHCTL = '/bin/launchctl'
const isMac = (o) => ((o && o.platform) || process.platform) === 'darwin'

function startupDir(o) {
  if (isMac(o)) return path.join(require('os').homedir(), 'Library', 'LaunchAgents')
  return path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
}

function startupScript(dir, o) {
  return path.join(dir || startupDir(o), isMac(o) ? MAC_PLIST : STARTUP_NAME)
}

function startupEntries(dir, o) {
  const d = dir || startupDir(o)
  const names = isMac(o) ? [MAC_PLIST] : [STARTUP_NAME, ...FORMER_STARTUP_NAMES]
  return names.map((n) => path.join(d, n)).filter((f) => fs.existsSync(f))
}

function signInStatus(dir, o) {
  const files = startupEntries(dir, o)
  if (isMac(o)) return { on: files.length > 0, kind: files.length ? 'launchagent' : null, files }
  const kind = files.some((f) => path.basename(f) === STARTUP_NAME) ? 'shortcut' : files.length ? 'script' : null
  return { on: files.length > 0, kind, files }
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unxml = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

function launchAgent(o) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n<dict>\n' +
    '  <key>Label</key>\n  <string>' + MAC_LABEL + '</string>\n' +
    '  <key>ProgramArguments</key>\n  <array>\n    <string>' + xml(o.node) + '</string>\n    <string>' + xml(path.posix.join(o.hub, 'src', 'launch.js')) + '</string>\n  </array>\n' +
    '  <key>WorkingDirectory</key>\n  <string>' + xml(o.hub) + '</string>\n' +
    '  <key>RunAtLoad</key>\n  <true/>\n' +
    '  <key>AbandonProcessGroup</key>\n  <true/>\n' +
    '  <key>LimitLoadToSessionType</key>\n  <string>Aqua</string>\n' +
    '</dict>\n</plist>\n'
}

function readLaunchAgent(file) {
  let t
  try { t = fs.readFileSync(file, 'utf8') } catch { return null }
  const args = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>\s*<string>([^<]*)<\/string>/.exec(t)
  const cwd = /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(t)
  if (!args || !t.includes('<string>' + MAC_LABEL + '</string>')) return null
  return { target: unxml(args[1]), args: unxml(args[2]), cwd: cwd ? unxml(cwd[1]) : null }
}

function launchctl(args) {
  try { cp.execFileSync(LAUNCHCTL, args, { stdio: 'ignore', timeout: 15000 }); return true } catch { return false }
}
const guiDomain = () => 'gui/' + (typeof process.getuid === 'function' ? process.getuid() : 0)
function ctlFor(d, o) {
  if (o && o.launchctl) return o.launchctl
  let own = null
  try { own = path.join(require('os').userInfo().homedir, 'Library', 'LaunchAgents') } catch {  }
  const same = (p) => { let r = path.resolve(p); try { r = fs.realpathSync.native(r) } catch {  } return r.toLowerCase() }
  return own && same(d) === same(own) ? launchctl : () => false
}

function installStartup(dir, o) {
  const d = dir || startupDir(o)
  const node = path.resolve((o && o.node) || process.execPath)
  const hub = path.resolve((o && o.hub) || ROOT)
  if (!fs.existsSync(path.join(hub, 'src', 'launch.js'))) throw new Error('No Hub in ' + hub + ' (src/launch.js is missing).')
  if (!fs.existsSync(node)) throw new Error('No Node program at ' + node + '.')
  fs.mkdirSync(d, { recursive: true })
  if (isMac(o)) {
    const run = ctlFor(d, o)
    const file = startupScript(d, o)
    const tmp = file + '.' + process.pid + '.tmp'
    fs.writeFileSync(tmp, launchAgent({ node, hub }), { mode: 0o644 })
    fs.renameSync(tmp, file)
    run(['bootout', guiDomain() + '/' + MAC_LABEL])
    const loaded = o && o.load ? run(['bootstrap', guiDomain(), file]) : false
    return { file, replaced: [], node, hub, loaded }
  }
  const file = startupScript(d)
  fs.writeFileSync(file, shortcut({ target: node, args: '"' + path.join(hub, 'src', 'launch.js') + '"', cwd: hub,
    description: 'Starts Awaydesk in the background' }))
  const replaced = []
  for (const n of FORMER_STARTUP_NAMES) {
    try { fs.unlinkSync(path.join(d, n)); replaced.push(path.join(d, n)) } catch {  }
  }
  return { file, replaced, node, hub }
}

function removeStartup(dir, o) {
  const removed = []
  if (isMac(o)) ctlFor(dir || startupDir(o), o)(['bootout', guiDomain() + '/' + MAC_LABEL])
  for (const f of startupEntries(dir, o)) {
    try { fs.unlinkSync(f); removed.push(f) } catch {  }
  }
  return removed
}

function startupOff(dir, o) {
  const removed = removeStartup(dir, o)
  return { removed, left: startupEntries(dir, o) }
}

function signInStep(dir, o) {
  const { removed, left } = startupOff(dir, o)
  const where = isMac(o) ? ' from LaunchAgents' : ' from the Startup folder'
  const text = removed.length ? 'Removed ' + removed.map((f) => path.basename(f)).join(' and ') + where + '.' : 'It was not set to start at sign-in.'
  if (left.length) return { ok: false, changed: removed.length > 0, text: (removed.length ? text + ' ' : '') + 'Could not delete ' + left.map((f) => path.basename(f)).join(' and ') + where + ', so Awaydesk still starts at sign-in.' }
  return { ok: true, changed: removed.length > 0, text }
}

function shortcut(o) {
  const str = (s) => { const n = Buffer.alloc(2); n.writeUInt16LE(s.length); return Buffer.concat([n, Buffer.from(s, 'utf16le')]) }
  if (o.target.length > 259) throw new Error('The Node program’s path is too long for a shortcut: ' + o.target)
  const head = Buffer.alloc(76)
  head.writeUInt32LE(0x4c, 0)
  Buffer.from('0114020000000000c000000000000046', 'hex').copy(head, 4)
  head.writeUInt32LE(0x04 | 0x10 | 0x20 | 0x80 | 0x200, 20)
  head.writeUInt32LE(0x80, 24)
  head.writeUInt32LE(7, 60)
  const env = Buffer.alloc(788)
  env.writeUInt32LE(788, 0)
  env.writeUInt32LE(0xa0000001, 4)
  Buffer.from(o.target, 'latin1').copy(env, 8, 0, 259)
  Buffer.from(o.target, 'utf16le').copy(env, 268, 0, 518)
  return Buffer.concat([head, str(o.description || ''), str(o.cwd), str(o.args), env, Buffer.alloc(4)])
}

function readShortcut(file) {
  try {
    const b = fs.readFileSync(file)
    if (b.readUInt32LE(0) !== 0x4c) return null
    let at = 76
    const str = () => { const n = b.readUInt16LE(at); const s = b.toString('utf16le', at + 2, at + 2 + n * 2); at += 2 + n * 2; return s }
    str()
    const cwd = str()
    const args = str()
    if (b.readUInt32LE(at + 4) !== 0xa0000001) return null
    const target = b.toString('utf16le', at + 268, at + 268 + 520).split(String.fromCharCode(0))[0]
    return { target, cwd, args, show: b.readUInt32LE(60) }
  } catch { return null }
}

function portBusy(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true) })
    s.on('error', () => resolve(false))
    s.setTimeout(1500, () => { s.destroy(); resolve(false) })
  })
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

function processInfo(pid) {
  if (process.platform === 'darwin') return require('./procs').processInfoSync(pid)
  if (!Number.isInteger(pid) || pid <= 0 || process.platform !== 'win32') return null
  try {
    const out = cp.execFileSync(require('./pc').POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$p = Get-CimInstance Win32_Process -Filter "ProcessId=' + pid + '"; if ($p) { $p.CreationDate.ToUniversalTime().Ticks; $p.Name }'],
    { encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] })
    const [start, name] = out.trim().split(/\r?\n/).map((s) => s.trim())
    return /^\d+$/.test(start || '') && name ? { start, name } : null
  } catch { return null }
}

function backgroundPid(data, o) {
  const file = path.join(data, 'hub.pid')
  let lines
  try { lines = fs.readFileSync(file, 'utf8').trim().split(/\s+/) } catch { return null }
  const pid = Number(lines[0])
  const info = ((o && o.alive) || pidAlive)(pid) ? ((o && o.info) || processInfo)(pid) : null
  const program = isMac(o) ? /^node$/ : /^node\.exe$/i
  if (!info || lines[1] !== info.start || !program.test(info.name)) { try { fs.unlinkSync(file) } catch {  } return null }
  return pid
}

function startBackground(node, hub) {
  const child = cp.spawn(node || process.execPath, [hub ? path.join(hub, 'src', 'server.js') : SERVER, '--background'], { cwd: hub || ROOT, detached: true, stdio: 'ignore', windowsHide: true })
  child.unref()
  return child.pid
}

async function askToStop(port, secret) {
  const r = await require('./hello').provenRequest(port, secret, 'POST', (s) => '/claude-hub/stop/' + s)
  return r.code === 200
}

async function stopBackground(o) {
  const ask = o.ask || askToStop
  const alive = o.alive || pidAlive
  const kill = o.kill || ((pid) => process.kill(pid))
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)))
  const waitMs = o.waitMs == null ? 25000 : o.waitMs
  if (await ask(o.port, o.secret)) {
    for (let waited = 0; waited < waitMs; waited += 250) {
      if (!alive(o.pid)) return { clean: true, killed: false, left: [] }
      await sleep(250)
    }
  }
  if (alive(o.pid)) { try { kill(o.pid) } catch {  } }
  let left = []
  try { left = (await o.cleanup()).left } catch {  }
  return { clean: false, killed: true, left }
}

module.exports = { STARTUP_NAME, FORMER_STARTUP_NAMES, MAC_LABEL, MAC_PLIST, launchAgent, readLaunchAgent, startupDir, startupScript, startupEntries, signInStatus, installStartup, removeStartup, startupOff, signInStep, shortcut, readShortcut, processInfo, backgroundPid, portBusy, startBackground, askToStop, stopBackground }

if (require.main === module) {
  const { DATA, PORT } = require('./server')
  const cmd = process.argv[2]
  const argv = process.argv.slice(3)
  const val = (f) => { const i = argv.indexOf(f); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null }
  const win = process.platform === 'win32'
  const mac = process.platform === 'darwin'
  const system = mac ? 'your Mac' : 'Windows'
  ;(async () => {
    if (cmd === 'on') {
      if (!win && !mac) { console.log('Starting with the computer is only set up for Windows and macOS so far.'); process.exitCode = 1; return }
      let made
      try { made = installStartup(null, { node: val('--node'), hub: val('--hub') }) } catch (e) { console.log(e.message); process.exitCode = 1; return }
      console.log('Awaydesk will start in the background whenever you sign in to ' + system + '.')
      console.log('  ' + made.file)
      if (made.replaced.length) console.log('Removed the script an earlier install put there: ' + made.replaced.map((f) => path.basename(f)).join(', '))
      if (argv.includes('--no-start')) return
      if (await portBusy(PORT)) console.log('The hub is running now already. To move it to the background, stop it (Ctrl+C in its window), then run npm run start:bg.')
      else { startBackground(made.node, made.hub); console.log('Started it in the background now too. Its log: ' + path.join(DATA, 'hub.log')) }
    } else if (cmd === 'off') {
      const off = startupOff()
      if (off.left.length) {
        console.log('Could not delete ' + off.left.map((f) => path.basename(f)).join(' and ') + (mac ? ' from LaunchAgents' : ' from the Startup folder') + ', so Awaydesk still starts with ' + system + '.')
        process.exitCode = 1
      } else if (off.removed.length) { console.log('Awaydesk won\'t start with ' + system + ' any more.') } else { console.log('It wasn\'t set to start with ' + system + '.') }
      if (backgroundPid(DATA)) console.log('It\'s still running in the background for now; npm run stop stops it.')
    } else if (cmd === 'start') {
      if (await portBusy(PORT)) { console.log('The hub is already running.'); return }
      startBackground()
      console.log('Started in the background. Its log: ' + path.join(DATA, 'hub.log'))
    } else if (cmd === 'stop') {
      const pid = backgroundPid(DATA)
      if (!pid) { console.log('No hub is running in the background' + ((await portBusy(PORT)) ? ' (one is running in a window: Ctrl+C there stops it).' : '.')); return }
      let secret = null
      try { secret = fs.readFileSync(path.join(DATA, 'hook-secret'), 'utf8').trim() } catch {  }
      const { cleanupLeftovers } = require('./sharing')
      const r = await stopBackground({ pid, port: PORT, secret, cleanup: () => cleanupLeftovers({ statePath: path.join(DATA, 'sharing.json') }) })
      console.log(r.clean ? 'Stopped the hub that was running in the background.' : 'Stopped the hub that was running in the background (it had to be ended; what it shared was turned off here).')
      if (r.left.length) console.log('Tailscale may still serve port ' + r.left.join(', ') + '; the hub turns that off when it starts again, or run tailscale serve --https=<port> off.')
    } else if (cmd === 'status') {
      const pid = backgroundPid(DATA)
      const busy = await portBusy(PORT)
      console.log('Running:            ' + (pid ? 'yes, in the background' : busy ? 'yes, in a window' : 'no'))
      const at = win || mac ? signInStatus() : { on: false, kind: null, files: [] }
      if (argv.includes('--json')) {
        const sc = at.kind === 'shortcut' ? readShortcut(startupScript()) : at.kind === 'launchagent' ? readLaunchAgent(startupScript()) : null
        console.log(JSON.stringify({ running: !!(pid || busy), background: !!pid, pid: pid || null, signIn: { on: at.on, kind: at.kind, files: at.files,
          node: sc ? sc.target : null, hub: sc ? sc.cwd : null } }))
        return
      }
      if (mac) { console.log('Starts with your Mac: ' + (at.on ? 'yes (a LaunchAgent, ' + MAC_PLIST + ')' : 'no')); if (pid) console.log('Log:                ' + path.join(DATA, 'hub.log')); return }
      console.log('Starts with Windows: ' + (at.kind === 'shortcut' ? 'yes (a shortcut in the Startup folder)' : at.on ? 'yes (an earlier install’s shortcut or script in the Startup folder)' : 'no'))
      if (at.kind === 'script') console.log('                    (npm run autostart:on replaces it with the new shortcut)')
      if (pid) console.log('Log:                ' + path.join(DATA, 'hub.log'))
    } else {
      console.log('Usage: node src/autostart.js on [--node <node.exe>] [--hub <folder>] [--no-start] | off | start | stop | status [--json]')
      process.exitCode = 1
    }
  })()
}
