const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const { execFileSync } = require('child_process')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
assert.ok(process.env.CLAUDE_HUB_HOME && inTemp(process.env.CLAUDE_HUB_HOME), 'CLAUDE_HUB_HOME must be a temp folder (run from test/run.js)')

function relayDir(opts) {
  const chosen = opts && opts.apps ? process.env.HUB_TEST_APPS_RELAY_DIR : null
  if (chosen) {
    if (fs.existsSync(path.join(chosen, 'src', 'cli.js'))) return path.resolve(chosen)
    throw new Error('HUB_TEST_APPS_RELAY_DIR does not hold a relay (no src/cli.js)')
  }
  const inside = path.resolve(__dirname, '..', 'relay')
  if (fs.existsSync(path.join(inside, 'src', 'cli.js'))) return inside
  const beside = path.resolve(__dirname, '..', '..', 'hub-pipe')
  if (fs.existsSync(path.join(beside, 'src', 'cli.js'))) return beside
  throw new Error('the relay is not here: looked for relay/ in this repository and hub-pipe next to it')
}

const counts = { passed: 0, failed: 0 }
function check(what, ok, extra) {
  if (ok) { counts.passed++; console.log('  ok   ' + what) } else { counts.failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 5000)
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(20) }
}

function fakeTimers(start) {
  let now = start || 1_000_000
  let seq = 0
  const timers = new Map()
  const api = {
    now: () => now,
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, at: now + Math.max(0, ms || 0), every: 0 }); return id },
    clearTimeout(id) { timers.delete(id) },
    setInterval(fn, ms) { const id = ++seq; timers.set(id, { fn, at: now + ms, every: ms }); return id },
    clearInterval(id) { timers.delete(id) },
    pending: () => [...timers.values()].map((t) => t.at - now).sort((a, b) => a - b),
    advance(ms) {
      const end = now + ms
      for (;;) {
        let next = null
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t]
        if (!next) break
        now = next[1].at
        if (next[1].every) next[1].at += next[1].every
        else timers.delete(next[0])
        next[1].fn()
      }
      now = end
    },
  }
  return api
}

function findOpenssl() {
  for (const c of ['C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe']) if (fs.existsSync(c)) return c
  return 'openssl'
}

function makeCerts(leaves) {
  const openssl = findOpenssl()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pipe-certs-'))
  const run = (args) => execFileSync(openssl, args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] })
  run(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'ca.key'])
  run(['req', '-x509', '-new', '-key', 'ca.key', '-sha256', '-days', '2', '-subj', '/CN=hub pipe test CA', '-out', 'ca.pem'])
  const out = { dir, ca: fs.readFileSync(path.join(dir, 'ca.pem'), 'utf8'), leaves: {} }
  out.add = (leaf) => {
    const n = leaf.name
    if (leaf.key) fs.writeFileSync(path.join(dir, n + '.key'), leaf.key)
    else run(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', n + '.key'])
    run(['req', '-new', '-key', n + '.key', '-subj', '/CN=' + n, '-out', n + '.csr'])
    fs.writeFileSync(path.join(dir, n + '.ext'), 'subjectAltName=' + leaf.sans.join(',') + '\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\n')
    run(['x509', '-req', '-in', n + '.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', String(leaf.days || 2), '-sha256', '-extfile', n + '.ext', '-out', n + '.pem'])
    out.leaves[n] = { key: fs.readFileSync(path.join(dir, n + '.key'), 'utf8'), cert: fs.readFileSync(path.join(dir, n + '.pem'), 'utf8'), keyFile: path.join(dir, n + '.key'), certFile: path.join(dir, n + '.pem') }
    return out.leaves[n]
  }
  for (const leaf of leaves) out.add(leaf)
  out.cleanup = () => fs.rmSync(dir, { recursive: true, force: true })
  return out
}

const lookupLocal = (h, o, cb) => (o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4))

function finish() {
  console.log('\n' + counts.passed + ' passed, ' + counts.failed + ' failed\nTEST-FILE-COMPLETE ' + (counts.passed + counts.failed))
  process.exit(counts.failed ? 1 : 0)
}

module.exports = { check, counts, finish, sleep, until, fakeTimers, makeCerts, lookupLocal, relayDir }
