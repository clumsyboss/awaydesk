const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
assert.ok(inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')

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
const busy = (port) => new Promise((resolve) => { const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true) }); s.on('error', () => resolve(false)) })
const get = (port, p) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => {
    let body = ''
    res.on('data', (d) => (body += d))
    res.on('end', () => resolve({ status: res.statusCode, body }))
  }).on('error', () => resolve({ status: 0, body: '' }))
})
const run = (args, env, input) => new Promise((resolve) => {
  const c = cp.spawn(args[0], args.slice(1), { env, windowsHide: true })
  let stdout = ''
  c.stdout.on('data', (d) => { stdout += d })
  c.stderr.on('data', (d) => { stdout += d })
  c.on('close', (status) => resolve({ status, stdout }))
  c.stdin.end(input || '')
})

async function main() {
  console.log('the ready-to-run copy')
  if (!fs.existsSync(path.join(__dirname, '..', 'web', 'dist', 'index.html'))) {
    check('the phone app is built (npm run build), so the copy can be assembled', false)
    console.log('\n' + passed + ' passed, ' + failed + ' failed\nTEST-FILE-COMPLETE ' + (passed + failed))
    process.exit(1)
  }
  {
    const { staleWebApp } = require('../scripts/assemble.js')
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-stale-'))
    const at = (...p) => path.join(fake, 'web', ...p)
    fs.mkdirSync(at('src', 'deep'), { recursive: true })
    fs.writeFileSync(at('src', 'deep', 'a.tsx'), 'x')
    fs.writeFileSync(at('index.html'), 'x')
    const past = new Date(Date.now() - 60000)
    const future = new Date(Date.now() + 60000)
    const set = (p, d) => fs.utimesSync(p, d, d)
    const one = (s) => typeof s === 'string' && !s.includes('\n') && /npm run build/.test(s)
    check('a web app that is not built is refused with one line', one(staleWebApp(fake)))
    fs.mkdirSync(at('dist'))
    fs.writeFileSync(at('dist', 'index.html'), 'built')
    set(at('src', 'deep', 'a.tsx'), past); set(at('index.html'), past); set(at('src', 'deep'), past); set(at('src'), past)
    check('a built web app newer than its sources passes', staleWebApp(fake) === null)
    set(at('src', 'deep', 'a.tsx'), future)
    check('a source file changed after the build is refused with one line, however deep it is', one(staleWebApp(fake)))
    set(at('src', 'deep', 'a.tsx'), past); set(at('index.html'), future)
    check('the web app\'s first page changed after the build is refused with one line', one(staleWebApp(fake)))
    fs.mkdirSync(at('node_modules', 'x'), { recursive: true })
    fs.writeFileSync(at('node_modules', 'x', 'y.js'), 'x')
    set(at('index.html'), past); set(at('node_modules', 'x', 'y.js'), future)
    check('installed packages do not count as sources', staleWebApp(fake) === null)
    fs.rmSync(fake, { recursive: true, force: true })
  }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-ready copy-'))
  const copy = path.join(base, 'Remote CC Hub')
  const a = await run([process.execPath, path.join(__dirname, '..', 'scripts', 'assemble.js'), copy, '--json'], process.env)
  let made = null
  try { made = JSON.parse(a.stdout.trim().split(/\r?\n/).pop()) } catch {  }
  check('assembled into a path with a space in it, with its size and file count', a.status === 0 && made && made.dir === copy && made.bytes > 1e6 && made.files > 100, a.stdout.slice(0, 300))
  if (made) console.log('       (' + (made.bytes / 1e6).toFixed(1) + ' MB in ' + made.files + ' files, ' + made.packages + ' packages)')
  const nm = path.join(copy, 'node_modules')
  const ai = fs.existsSync(path.join(nm, '@anthropic-ai')) ? fs.readdirSync(path.join(nm, '@anthropic-ai')) : []
  check('the Agent SDK is in it, without its own Claude Code program', ai.includes('claude-agent-sdk') && !ai.some((n) => n.startsWith('claude-agent-sdk-')) && made && made.bytes < 100e6)
  const pkg = JSON.parse(fs.readFileSync(path.join(copy, 'package.json'), 'utf8'))
  check('nothing for tests or builds: no test/, web/src, dev packages, postinstall', !fs.existsSync(path.join(copy, 'test')) && !fs.existsSync(path.join(copy, 'web', 'src')) &&
    !fs.existsSync(path.join(copy, 'web', 'node_modules')) && !fs.existsSync(path.join(nm, 'jsqr')) && !fs.existsSync(path.join(nm, 'pngjs')) && !pkg.devDependencies && !pkg.scripts.postinstall &&
    fs.existsSync(path.join(copy, 'web', 'dist', 'index.html')) && fs.existsSync(path.join(copy, 'src', 'launch.js')))
  const again = await run([process.execPath, path.join(__dirname, '..', 'scripts', 'assemble.js'), copy], process.env)
  check('a folder that is not empty is refused', again.status === 1 && /not empty/.test(again.stdout))

  const home = path.join(base, 'home dir')
  fs.mkdirSync(home)
  const PORT = await freePort()
  const PROXY = await freePort()
  const data = path.join(home, '.claude-hub')
  const env = { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PATH: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), TEMP: os.tmpdir(), TMP: os.tmpdir(),
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    CLAUDE_HUB_HOME: data, CLAUDE_HUB_PORT: String(PORT), CLAUDE_HUB_PROXY_PORT: String(PROXY) }
  if (process.platform !== 'win32') { delete env.SystemRoot; env.PATH = '/usr/bin:/bin' }
  const started = await run([process.execPath, path.join(copy, 'src', 'launch.js')], env)
  const began = Date.now()
  const up = await until(() => busy(PORT), 120000)
  let seen = ''
  if (!up) {
    let log = ''
    try { log = fs.readFileSync(path.join(data, 'hub.log'), 'utf8').slice(-600) } catch {  }
    seen = 'launcher exit ' + started.status + ', waited ' + (Date.now() - began) + ' ms, hub.pid ' + (fs.existsSync(path.join(data, 'hub.pid')) ? 'there' : 'not there') + ', hub.log: ' + (log || 'none') + ' ' + started.stdout
    const fgPort = await freePort()
    const fg = cp.spawn(process.execPath, [path.join(copy, 'src', 'server.js')], { cwd: copy, env: Object.assign({}, env, { CLAUDE_HUB_PORT: String(fgPort), CLAUDE_HUB_PROXY_PORT: String(await freePort()) }), windowsHide: true })
    let said = ''
    fg.stdout.on('data', (d) => { said += d })
    fg.stderr.on('data', (d) => { said += d })
    const fgBegan = Date.now()
    const fgUp = await until(async () => (await busy(fgPort)) || fg.exitCode !== null, 30000)
    seen += ' | in the foreground: ' + (fg.exitCode !== null ? 'ended with ' + fg.exitCode : fgUp ? 'listening after ' + (Date.now() - fgBegan) + ' ms' : 'not listening after 30 s') + ', it said: ' + said.slice(0, 600)
    fg.kill()
  }
  check('the copy\'s launcher starts it in the background and ends', started.status === 0 && !!up, seen)
  let secret = ''
  try { secret = fs.readFileSync(path.join(data, 'hook-secret'), 'utf8').trim() } catch {  }
  const st = await get(PORT, '/claude-hub/status/' + secret)
  let j = null
  try { j = JSON.parse(st.body) } catch {  }
  check('it answers the status address, running from the copy', st.status === 200 && j && j.hub.folder === copy && j.hub.node === process.execPath && j.hub.data === data && j.hub.port === PORT, st.body.slice(0, 300))
  check('with no Claude Code in its throwaway home it says so, with the sentence for the user', j && j.claude.found === false && j.claude.problem === 'none' && /Install Claude Code/.test(j.claude.sentence))
  const page = await get(PORT, '/')
  const asset = (/src="(\/assets\/[^"]+\.js)"/.exec(page.body) || [])[1]
  const js = asset ? await get(PORT, asset) : { status: 0 }
  check('it serves the phone app\'s first page from the built app, and its code', [200, 401].includes(page.status) && /<html|<!doctype/i.test(page.body) && !!asset && js.status === 200, page.status + ' ' + asset)

  const removed = await run([process.execPath, path.join(copy, 'src', 'remove.js'), '--yes', '--json'], env)
  const steps = removed.stdout.trim().split(/\r?\n/).map((l) => { try { return JSON.parse(l) } catch { return { bad: l } } })
  check('the copy removes itself cleanly: every step fine, exit code 0', removed.status === 0 && steps.length === 8 && steps.every((s) => s.ok), removed.stdout.slice(0, 600))
  check('and the Hub is stopped and its data folder gone', !(await busy(PORT)) && !fs.existsSync(data))

  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  console.log('\n' + passed + ' passed, ' + failed + ' failed\nTEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
