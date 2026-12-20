const cp = require('child_process')
const fs = require('fs')
const net = require('net')
const os = require('os')
const path = require('path')

const FILES = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js')).sort()
const only = process.argv.slice(2)
const FORBIDDEN_PORTS = [7311, 7312]

const freePort = () => new Promise((resolve) => {
  const s = net.createServer()
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
})

async function twoPorts() {
  for (;;) {
    const a = await freePort()
    const b = await freePort()
    if (a !== b && !FORBIDDEN_PORTS.includes(a) && !FORBIDDEN_PORTS.includes(b)) return [a, b]
  }
}

async function main() {
  if (process.platform === 'darwin') process.env.TMPDIR = fs.realpathSync.native(os.tmpdir())
  const fixture = require('./fixture')
  const t0 = Date.now()
  const bundle = await fixture.bundle()
  console.log('fixture bundle: ' + bundle + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)')
  let passed = 0
  let failed = 0
  const bad = []
  const skipped = []
  for (const f of FILES) {
    if (only.length && !only.some((o) => f.includes(o))) continue
    const world = fs.mkdtempSync(path.join(os.tmpdir(), 'awaydesk-test-'))
    const home = path.join(world, 'home')
    const env = { ...process.env }
    for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_HUB_CLAUDE']) delete env[k]
    const [port, proxy] = await twoPorts()
    Object.assign(env, {
      AWAYDESK_TEST_WORLD: world,
      AWAYDESK_TEST_BUNDLE: bundle,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      CLAUDE_HUB_HOME: path.join(world, 'hub data'),
      CLAUDE_HUB_PORT: String(port),
      CLAUDE_HUB_PROXY_PORT: String(proxy),
      CLAUDE_HUB_REMOVE_WAIT_MS: '5000',
    })
    fs.mkdirSync(env.LOCALAPPDATA, { recursive: true })
    fs.mkdirSync(path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'), { recursive: true })
    if (process.platform === 'darwin') fs.mkdirSync(path.join(home, 'Library', 'LaunchAgents'), { recursive: true })
    console.log('\n== ' + f)
    const r = cp.spawnSync(process.execPath, [path.join(__dirname, f)], { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 280000, windowsHide: true })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stdout.write(r.stderr)
    const m = /(\d+) passed, (\d+) failed/.exec(r.stdout || '')
    if (!m) console.log('  (no result line; exit status ' + r.status + ', signal ' + r.signal + (r.error ? ', ' + r.error.message : '') + ')')
    const p = m ? Number(m[1]) : 0
    const fl = m ? Number(m[2]) : 1
    passed += p
    failed += fl
    if (r.status !== 0 || fl || !m) bad.push(f + (r.error ? ' (' + r.error.code + ')' : ''))
    const sk = /^\s*SKIPPED (.*)$/m.exec(r.stdout || '')
    if (sk) skipped.push(f + ': ' + sk[1])
    await fixture.stopLeftovers(env)
    try { fs.rmSync(world, { recursive: true, force: true, maxRetries: 60, retryDelay: 500 }) } catch (e) { console.log('  (could not delete the world ' + world + ': ' + e.code + ')') }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed' + (bad.length ? '\nfiles with failures: ' + bad.join(', ') : '') +
    (skipped.length ? '\nskipped: ' + skipped.join('; ') : ''))
  process.exit(failed || bad.length ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
