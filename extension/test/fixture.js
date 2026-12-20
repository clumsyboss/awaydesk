const cp = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const copy = require('../lib/copy')

const HUB_SRC = path.join(__dirname, '..', '..')

function key() {
  let head = 'nogit'
  try { head = cp.execFileSync('git', ['rev-parse', 'HEAD:src', 'HEAD:package-lock.json', 'HEAD:web'], { cwd: HUB_SRC, encoding: 'utf8', windowsHide: true }).trim() } catch {  }
  const assemble = fs.readFileSync(path.join(HUB_SRC, 'scripts', 'assemble.js'))
  return crypto.createHash('sha256').update(head + process.version).update(assemble).digest('hex').slice(0, 12)
}

function copyTag(src = HUB_SRC) {
  return crypto.createHash('sha256').update(path.resolve(src).toLowerCase()).digest('hex').slice(0, 8)
}

function stale(names, dir, tag = copyTag()) {
  const own = new RegExp('^awaydesk-fixture-' + tag + '-[0-9a-f]{12}$')
  return names.filter((n) => own.test(n) && n !== path.basename(dir))
}

async function bundle() {
  const dir = path.join(os.tmpdir(), 'awaydesk-fixture-' + copyTag() + '-' + key())
  if (fs.existsSync(path.join(dir, copy.MANIFEST))) return dir
  const tmp = dir + '.' + process.pid + '.tmp'
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.mkdirSync(tmp, { recursive: true })
  const r = cp.spawnSync(process.execPath, [path.join(HUB_SRC, 'scripts', 'assemble.js'), path.join(tmp, 'hub'), '--json'], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) throw new Error('assembling the Hub failed: ' + (r.stderr || r.stdout))
  const node = path.join(tmp, ...require('../lib/places').nodeParts())
  fs.mkdirSync(path.dirname(node), { recursive: true })
  fs.copyFileSync(process.execPath, node)
  fs.writeFileSync(path.join(tmp, copy.MANIFEST), JSON.stringify(await copy.makeManifest(tmp, { node: process.version }), null, 1))
  fs.renameSync(tmp, dir)
  for (const n of stale(fs.readdirSync(os.tmpdir()), dir)) fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true })
  return dir
}

async function stopLeftovers(env) {
  const port = Number(env.CLAUDE_HUB_PORT)
  if (!port || port === 7311 || port === 7312) return
  let pid = null
  try { pid = Number(fs.readFileSync(path.join(env.CLAUDE_HUB_HOME, 'hub.pid'), 'utf8').trim().split(/\s+/)[0]) } catch {  }
  let secret = ''
  try { secret = fs.readFileSync(path.join(env.CLAUDE_HUB_HOME, 'hook-secret'), 'utf8').trim() } catch {  }
  if (secret) {
    await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/claude-hub/stop/' + secret, timeout: 3000 }, (res) => { res.resume(); res.on('end', resolve) })
      req.on('error', resolve)
      req.on('timeout', () => { req.destroy(); resolve() })
      req.end()
    })
  }
  if (pid) { try { process.kill(pid) } catch {  } }
  await new Promise((r) => setTimeout(r, 500))
}

module.exports = { bundle, stopLeftovers, copyTag, stale }
