const cp = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const net = require('net')
const path = require('path')
const { inside } = require('./places')

const DROP = [/^VSCODE_/i, /^ELECTRON_/i, /^CLAUDE_CODE_/i, /^CLAUDECODE$/i, /^CLAUDE_CONFIG_DIR$/i, /^CLAUDE_SECURESTORAGE_CONFIG_DIR$/i,
  /^CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR$/i, /^NODE_OPTIONS$/i, /^APPLICATION_INSIGHTS_/i]

function childEnv(p) {
  const env = {}
  for (const [k, v] of Object.entries(p.env)) if (!DROP.some((re) => re.test(k))) env[k] = v
  return env
}

function run(p, v, script, args, o) {
  o = o || {}
  return new Promise((resolve) => {
    const node = o.node || p.nodeOf(v)
    const hub = o.hub || p.hubOf(v)
    let out = ''
    let child
    const env = childEnv(p)
    if (node === process.execPath && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
    try {
      child = cp.spawn(node, [path.join(hub, 'src', script), ...(args || [])], { cwd: hub, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) { resolve({ code: null, out: e.message }); return }
    const timer = setTimeout(() => { try { child.kill() } catch {  } }, o.timeoutMs || 90000)
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, out: out + e.message }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }) })
  })
}

function runLines(p, v, script, args, onLine, o) {
  o = o || {}
  const node = o.node || p.nodeOf(v)
  const hub = o.hub || p.hubOf(v)
  let child = null
  let out = ''
  let rest = ''
  const done = new Promise((resolve) => {
    const env = childEnv(p)
    try {
      child = cp.spawn(node, [path.join(hub, 'src', script), ...(args || [])], { cwd: hub, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) { resolve({ code: null, out: e.message }); return }
    const timer = setTimeout(() => { try { child.kill() } catch {  } }, o.timeoutMs || 15 * 60 * 1000)
    const feed = (d) => {
      out += d
      rest += d
      let i
      while ((i = rest.indexOf('\n')) >= 0) { const line = rest.slice(0, i).replace(/\r/g, '') + ''; rest = rest.slice(i + 1); if (line.trim()) onLine(line) }
    }
    child.stdout.on('data', feed)
    child.stderr.on('data', (d) => { out += d })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, out: out + e.message }) })
    child.on('close', (code) => { clearTimeout(timer); if (rest.trim()) onLine(rest); rest = ''; resolve({ code, out }) })
  })
  return { done, kill: () => { try { child && child.kill() } catch {  } } }
}

const MAX_HEAD = 16 * 1024
const MAX_BODY = 4 * 1024 * 1024
const MAX_PROOF = 1024

function line(port) {
  const s = new net.Socket()
  return { s, open: () => s.connect({ host: '127.0.0.1', port }) }
}

function portBusy(port) {
  return new Promise((resolve) => {
    const { s, open } = line(port)
    s.once('connect', () => { s.destroy(); resolve(true) })
    s.on('error', () => resolve(false))
    s.setTimeout(1500, () => { s.destroy(); resolve(false) })
    open()
  })
}

function parseAnswer(buf, ended, maxBody) {
  const most = Number.isInteger(maxBody) && maxBody >= 0 ? Math.min(maxBody, MAX_BODY) : MAX_BODY
  const headEnd = buf.indexOf('\r\n\r\n')
  if (headEnd < 0) return buf.length > MAX_HEAD || ended ? false : null
  if (headEnd > MAX_HEAD) return false
  const lines = buf.toString('latin1', 0, headEnd).split('\r\n')
  const m = /^HTTP\/1\.([01]) (\d{3})(?: .*)?$/.exec(lines[0])
  if (!m) return false
  const code = Number(m[2])
  if (code < 200) return false
  const headers = {}
  for (const l of lines.slice(1)) {
    const i = l.indexOf(':')
    if (i <= 0) return false
    const name = l.slice(0, i).trim().toLowerCase()
    if ((name === 'content-length' || name === 'transfer-encoding') && headers[name] !== undefined) return false
    headers[name] = l.slice(i + 1).trim()
  }
  const start = headEnd + 4
  const connection = headers.connection || ''
  const last = /(^|[\s,])close([\s,]|$)/i.test(connection) || (m[1] === '0' && !/keep-alive/i.test(connection))
  const te = headers['transfer-encoding']
  if (te !== undefined) {
    if (te.toLowerCase() !== 'chunked' || headers['content-length'] !== undefined) return false
    const parts = []
    let at = start
    let total = 0
    for (;;) {
      const eol = buf.indexOf('\r\n', at)
      if (eol < 0) return buf.length - at > 32 || ended ? false : null
      const size = buf.toString('latin1', at, eol).split(';')[0].trim()
      if (!/^[0-9a-f]{1,7}$/i.test(size)) return false
      const n = parseInt(size, 16)
      at = eol + 2
      if (n === 0) {
        let end = -1
        if (buf.length >= at + 2 && buf[at] === 13 && buf[at + 1] === 10) end = at + 2
        else if (buf.length >= at + 2) { const t = buf.indexOf('\r\n\r\n', at); if (t >= 0) end = t + 4 }
        if (end < 0) return buf.length - at > MAX_HEAD || ended ? false : null
        return { code, body: Buffer.concat(parts).toString('utf8'), used: end, last }
      }
      total += n
      if (total > most) return false
      if (buf.length < at + n + 2) return ended ? false : null
      if (buf[at + n] !== 13 || buf[at + n + 1] !== 10) return false
      parts.push(buf.subarray(at, at + n))
      at += n + 2
    }
  }
  if (headers['content-length'] !== undefined) {
    if (!/^\d{1,8}$/.test(headers['content-length'])) return false
    const n = Number(headers['content-length'])
    if (n > most) return false
    if (buf.length < start + n) return ended ? false : null
    return { code, body: buf.toString('utf8', start, start + n), used: start + n, last }
  }
  if (code === 204 || code === 304) return { code, body: '', used: start, last }
  if (buf.length - start > most) return false
  if (!ended) return null
  return { code, body: buf.toString('utf8', start), used: buf.length, last: true }
}

function secret(p) {
  try {
    const t = fs.readFileSync(path.join(p.data, 'hook-secret'), 'utf8').trim()
    return /^[a-f0-9]{64}$/.test(t) ? t : null
  } catch { return null }
}

function helloProof(s, nonce) {
  return crypto.createHmac('sha256', s).update('awaydesk-hello\n' + nonce).digest('hex')
}

function request(p, s, method, url, timeoutMs, body) {
  return new Promise((resolve) => {
    const { s: sock, open } = line(p.port)
    let buf = Buffer.alloc(0)
    let ended = false
    let waiting = null
    let proven = false
    let settled = false
    const none = { code: 0, body: '' }
    const finish = (r) => { if (settled) return; settled = true; waiting = null; sock.destroy(); resolve(r) }
    const feed = () => {
      if (!waiting) return
      const a = parseAnswer(buf, ended, proven ? MAX_BODY : MAX_PROOF)
      if (a === null) return
      const to = waiting
      waiting = null
      if (a === false) { to(none); return }
      buf = buf.subarray(a.used)
      to(a)
    }
    const gone = () => {
      ended = true
      feed()
      if (waiting) { const to = waiting; waiting = null; to(none) }
      finish(none)
    }
    const ask = (method, where, body, last, then) => {
      waiting = then
      const text = body || ''
      sock.write(method + ' ' + where + ' HTTP/1.1\r\nHost: 127.0.0.1:' + p.port + '\r\nConnection: ' + (last ? 'close' : 'keep-alive') + '\r\n' +
        (body ? 'Content-Type: application/json\r\n' : '') + (body || method !== 'GET' ? 'Content-Length: ' + Buffer.byteLength(text) + '\r\n' : '') + '\r\n' + text)
    }
    sock.setTimeout(timeoutMs || 4000, () => sock.destroy())
    sock.on('data', (d) => {
      if (!waiting) { finish(none); return }
      buf = Buffer.concat([buf, d])
      feed()
    })
    sock.on('end', gone)
    sock.on('close', gone)
    sock.on('error', gone)
    const nonce = crypto.randomBytes(32).toString('hex')
    sock.once('connect', () => {
      ask('GET', '/claude-hub/hello/' + nonce, null, false, (h) => {
        if (h.code === 0) { finish(none); return }
        const want = Buffer.from(helloProof(s, nonce))
        const got = Buffer.from(String(h.body).trim())
        if (h.code !== 200 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) { finish({ code: -1, body: '' }); return }
        if (h.last || buf.length || ended || sock.destroyed) { finish(none); return }
        proven = true
        ask(method, url(s), body, true, (r) => finish({ code: r.code, body: r.body }))
      })
    })
    open()
  })
}

async function pipe(p, action, timeoutMs, extra) {
  const s = secret(p)
  if (!s) return { code: 0, json: null }
  const r = await request(p, s, 'POST', (x) => '/claude-hub/pipe/' + x, timeoutMs || 30000, JSON.stringify(Object.assign({}, extra || {}, { action })))
  let json = null
  try { json = JSON.parse(r.body) } catch {  }
  return { code: r.code, json }
}

async function status(p) {
  const s = secret(p)
  if (!s) return null
  const r = await request(p, s, 'GET', (x) => '/claude-hub/status/' + x)
  if (r.code !== 200) return null
  try { const j = JSON.parse(r.body); return j && j.ok && j.hub ? j : null } catch { return null }
}

async function probe(p) {
  if (!(await portBusy(p.port))) return { state: 'none', status: null }
  const st = await status(p)
  if (!st) return { state: 'other', status: null }
  const folder = st.hub.folder
  if (inside(folder, p.root)) {
    const version = path.basename(path.dirname(path.resolve(folder)))
    return { state: 'ours', version, status: st }
  }
  return { state: 'other-hub', folder, status: st }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, every) {
  const end = Date.now() + ms
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(every || 200) }
}

async function start(p, v, waitMs) {
  const r = await run(p, v, 'launch.js', [], { timeoutMs: 20000 })
  if (r.code !== 0) return false
  return !!(await until(async () => { const pr = await probe(p); return pr.state === 'ours' && pr.version === v }, waitMs || 30000, 250))
}

async function stop(p, v, waitMs) {
  await run(p, v, 'autostart.js', ['stop'], { timeoutMs: 40000 })
  if (await portBusy(p.port)) {
    const s = secret(p)
    if (s) await request(p, s, 'POST', (x) => '/claude-hub/stop/' + x, 5000)
  }
  return !!(await until(async () => !(await portBusy(p.port)), waitMs || 30000, 250))
}

function signInOn(p, v) { return run(p, v, 'autostart.js', ['on', '--node', p.nodeOf(v), '--hub', p.hubOf(v), '--no-start'], { timeoutMs: 20000 }) }
function signInOff(p, v) { return run(p, v, 'autostart.js', ['off'], { timeoutMs: 20000 }) }
function hooksInstall(p, v) { return run(p, v, 'hooks.js', ['install', '--json'], { timeoutMs: 20000 }) }
function hooksUninstall(p, v) { return run(p, v, 'hooks.js', ['uninstall', '--json'], { timeoutMs: 20000 }) }

async function remove(p, v, o) {
  o = o || {}
  const r = await run(p, v, 'remove.js', ['--yes', '--json'].concat(o.keepData ? ['--keep-data'] : []), { node: o.node, hub: o.hub, timeoutMs: 180000 })
  const steps = []
  for (const line of String(r.out).split(/\r?\n/)) {
    if (!line.trim()) continue
    try { steps.push(JSON.parse(line)) } catch {  }
  }
  return { code: r.code, steps, out: r.out }
}

module.exports = { childEnv, run, runLines, portBusy, parseAnswer, secret, status, pipe, probe, start, stop, signInOn, signInOff, hooksInstall, hooksUninstall, remove, until, sleep }
