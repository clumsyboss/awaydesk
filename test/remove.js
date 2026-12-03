const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const { inTemp, inside } = require('./in-temp')
const path = require('path')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const HOME = os.homedir()
assert.ok(inTemp(HOME) && !!process.env.APPDATA && inside(process.env.APPDATA, HOME) && !!process.env.CLAUDE_HUB_HOME && inside(process.env.CLAUDE_HUB_HOME, HOME),
  'run this from test/run.js, with a throwaway home folder, APPDATA and CLAUDE_HUB_HOME')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 10000)
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(100) }
}
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
const busy = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true) })
  s.on('error', () => resolve(false))
})
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

const SRC = path.join(__dirname, '..', 'src')
const DATA = process.env.CLAUDE_HUB_HOME
const STARTUP = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
const SETTINGS = path.join(HOME, '.claude', 'settings.json')

async function main() {
  console.log('removing the Hub from a PC')
  const PORT = await freePort()
  const PROXY = await freePort()
  const silent = []
  const issuer = http.createServer((req) => { silent.push(req) })
  await new Promise((r) => issuer.listen(0, '127.0.0.1', r))
  const env = Object.assign({}, process.env, { CLAUDE_HUB_PORT: String(PORT), CLAUDE_HUB_PROXY_PORT: String(PROXY), CLAUDE_HUB_REMOVE_WAIT_MS: '10000' })
  const node = (args, input) => new Promise((resolve) => {
    const c = cp.spawn(process.execPath, args, { env, windowsHide: true })
    let stdout = ''
    let stderr = ''
    c.stdout.on('data', (d) => { stdout += d })
    c.stderr.on('data', (d) => { stderr += d })
    c.on('close', (status) => resolve({ status, stdout, stderr }))
    c.stdin.end(input || '')
  })

  console.log('a stale hub.pid')
  fs.mkdirSync(DATA, { recursive: true })
  const autostart = require('../src/autostart')
  const other = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' })
  await until(() => alive(other.pid), 5000)
  const otherInfo = autostart.processInfo(other.pid)
  check('the start time and program of a running process are read', otherInfo && /^\d+$/.test(otherInfo.start) && /^node\.exe$/i.test(otherInfo.name), JSON.stringify(otherInfo))
  for (const [what, text] of [['only its number (as an earlier Hub wrote it)', String(other.pid)], ['its number and another start time', other.pid + '\n' + (BigInt(otherInfo.start) - 1n)]]) {
    fs.writeFileSync(path.join(DATA, 'hub.pid'), text)
    const rs = await node([path.join(SRC, 'autostart.js'), 'stop'])
    check('hub.pid with ' + what + ': autostart.js stop ends nothing and deletes the stale file', alive(other.pid) && !fs.existsSync(path.join(DATA, 'hub.pid')) && /No hub is running in the background/.test(rs.stdout), rs.stdout + rs.stderr)
  }
  const ping = cp.spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'PING.EXE'), ['-n', '60', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' })
  await until(() => alive(ping.pid), 5000)
  fs.writeFileSync(path.join(DATA, 'hub.pid'), ping.pid + '\n' + (autostart.processInfo(ping.pid) || {}).start)
  const rp = await node([path.join(SRC, 'autostart.js'), 'stop'])
  check('hub.pid with the number and start time of a program that is not a node.exe: ended nothing, the file deleted', alive(ping.pid) && !fs.existsSync(path.join(DATA, 'hub.pid')) &&
    /No hub is running in the background/.test(rp.stdout), rp.stdout + rp.stderr)
  try { ping.kill() } catch {  }
  fs.writeFileSync(path.join(DATA, 'hub.pid'), other.pid + '\n' + otherInfo.start)
  const removed = await new Promise((resolve) => { const c = cp.spawn(process.execPath, [path.join(SRC, 'remove.js'), '--yes', '--keep-data'], { env, windowsHide: true }); let o = ''; c.stdout.on('data', (d) => { o += d }); c.on('close', () => resolve(o)) })
  check('with its number and its own start time (it passes as the Hub), the stop ends it, as a Hub that does not answer is ended', !!(await until(() => !alive(other.pid), 10000)), removed)
  try { other.kill() } catch {  }
  fs.rmSync(DATA, { recursive: true, force: true })

  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true })
  fs.writeFileSync(SETTINGS, JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, null, 2))
  let r = await node([path.join(SRC, 'autostart.js'), 'start'])
  const up = await until(() => busy(PORT), 30000)
  const pid = Number(fs.readFileSync(path.join(DATA, 'hub.pid'), 'utf8').trim().split(/\s+/)[0])
  check('first: a Hub runs in the background on its own ports', up && alive(pid), r.stdout + r.stderr)
  check('it wrote its start time beside its process id, so a stop by process id knows it is the Hub', /^\d+\n\d+$/.test(fs.readFileSync(path.join(DATA, 'hub.pid'), 'utf8')) &&
    autostart.backgroundPid(DATA) === pid)
  r = await node([path.join(SRC, 'hooks.js'), 'install'])
  const withHooks = fs.readFileSync(SETTINGS, 'utf8')
  r = await node([path.join(SRC, 'autostart.js'), 'on', '--no-start'])
  fs.writeFileSync(path.join(STARTUP, 'Remote CC Hub.vbs'), 'an earlier install')
  fs.writeFileSync(path.join(STARTUP, 'Remote CC Hub.lnk'), 'an earlier install shortcut')
  fs.writeFileSync(path.join(STARTUP, 'Claude Hub.vbs'), 'an even earlier install')
  fs.writeFileSync(path.join(STARTUP, 'Someone else.lnk'), 'not ours')
  const pipeDir = path.join(DATA, 'pipe')
  require('../src/pipe/identity').ensureIdentity(pipeDir)
  fs.writeFileSync(path.join(pipeDir, 'config.json'), JSON.stringify({ mode: 'service', enabled: true, issuer: 'http://127.0.0.1:' + issuer.address().port, domain: 'pipe.test', relay: 'wss://relay.pipe.test', label: 'abcdefghijklmnopqrstuvwxyz' }))
  fs.writeFileSync(path.join(DATA, 'sharing.json'), JSON.stringify({ tailscale: [] }))
  check('and its hooks, the shortcut, an earlier script and Remote access are in place', /claude-hub\/hooks/.test(withHooks) && fs.existsSync(path.join(STARTUP, 'Awaydesk.lnk')) &&
    fs.existsSync(path.join(pipeDir, 'config.json')))

  r = await node([path.join(SRC, 'remove.js'), '--json'], 'no\n')
  const last = (r.stdout.trim().split(/\r?\n/).pop() || '')
  check('without --yes it asks for a typed yes; any other answer changes nothing (exit 2)', r.status === 2 && /Type yes/.test(r.stdout) && /"ok":false/.test(last) &&
    alive(pid) && fs.existsSync(path.join(STARTUP, 'Awaydesk.lnk')) && /claude-hub\/hooks/.test(fs.readFileSync(SETTINGS, 'utf8')) && fs.existsSync(DATA))

  const t0 = Date.now()
  r = await node([path.join(SRC, 'remove.js'), '--yes', '--json'])
  const lines = r.stdout.trim().split(/\r?\n/).map((l) => { try { return JSON.parse(l) } catch { return { bad: l } } })
  const by = Object.fromEntries(lines.map((l) => [l.step, l]))
  check('--json: one object per step, in order, then done', lines.map((l) => l.step).join() === 'phone-access,stop,sharing,https,hooks,data,sign-in,done' &&
    lines.every((l) => typeof l.ok === 'boolean' && typeof l.text === 'string'), r.stdout.slice(0, 400))
  check('the Awaydesk (beta) service did not answer: said so after the time limit, and the rest went on', by['phone-access'] && by['phone-access'].ok === false &&
    /did not answer in time/.test(by['phone-access'].text) && silent.length >= 1 && Date.now() - t0 < 60000, JSON.stringify(by['phone-access']) + ' asks ' + silent.length)
  check('the shortcut and the earlier script are removed, someone else\'s shortcut is left', by['sign-in'].ok && by['sign-in'].changed && !fs.existsSync(path.join(STARTUP, 'Awaydesk.lnk')) &&
    !fs.existsSync(path.join(STARTUP, 'Remote CC Hub.vbs')) && !fs.existsSync(path.join(STARTUP, 'Remote CC Hub.lnk')) && !fs.existsSync(path.join(STARTUP, 'Claude Hub.vbs')) && fs.existsSync(path.join(STARTUP, 'Someone else.lnk')))
  check('the running Hub is stopped', by.stop.ok && by.stop.changed && !(await busy(PORT)) && (await until(() => !alive(pid), 5000)) === true, by.stop.text)
  check('nothing was left shared, and Tailscale\'s HTTPS is left alone (it does not point at this Hub)', by.sharing.ok && !by.sharing.changed && by.https.ok && !by.https.changed)
  const after = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))
  check('the Hub\'s hooks are out of Claude Code\'s settings; the user\'s own hook and settings stay', by.hooks.ok && by.hooks.changed && !/claude-hub/.test(JSON.stringify(after)) &&
    after.model === 'opus' && after.hooks && after.hooks.Stop && after.hooks.Stop[0].hooks[0].command === 'echo mine')
  check('the data folder is deleted', by.data.ok && by.data.changed && !fs.existsSync(DATA))
  check('exit code 1, since one step could not be done; done says so', r.status === 1 && by.done && by.done.ok === false)

  r = await node([path.join(SRC, 'remove.js'), '--yes', '--json'])
  const again = r.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l))
  check('run again: every step has nothing to do, exit code 0', r.status === 0 && again.length === 8 && again.every((l) => l.ok && !l.changed), r.stdout.slice(0, 400))

  fs.mkdirSync(DATA, { recursive: true })
  fs.writeFileSync(path.join(DATA, 'token'), 'x')
  r = await node([path.join(SRC, 'remove.js'), '--yes', '--keep-data'])
  const plain = r.stdout.trim().split(/\r?\n/)
  check('without --json: one line per step and a last line', r.status === 0 && plain.length === 8 && plain.slice(0, 7).every((l) => /^ok {6}\S/.test(l)) && /removed/.test(plain[7]), r.stdout)
  check('--keep-data keeps the data folder', fs.existsSync(path.join(DATA, 'token')) && /Kept the data folder/.test(plain[5]))
  r = await node([path.join(SRC, 'remove.js')], 'yes\n')
  check('a typed yes goes on', r.status === 0 && !fs.existsSync(DATA))

  issuer.close()
  for (const q of silent) q.socket.destroy()
  console.log('\n' + passed + ' passed, ' + failed + ' failed\nTEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
