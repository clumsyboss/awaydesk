const cp = require('child_process')
const EventEmitter = require('events')
const fs = require('fs')
const http = require('http')
const net = require('net')
const path = require('path')
const { PlainError, portAllowed, looksLikeDebugger } = require('./localapps')

const IDLE_MS = 2 * 60 * 60 * 1000
const MAX_PIPE = 8
const pipeError = (code) => Object.assign(new PlainError('That couldn’t be shared.'), { pipeCode: code })
const NEVER_TOUCH = [443, 80, 8443, 10000]
const HUB_COOKIES = new Set(['hub', '__host-hub', '__secure-hub', '__host-awaydesk-app'])
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])
const RETRY_MS = [2000, 5000, 15000, 30000, 60000, 300000]

function tailscaleRunner() {
  return (args) => new Promise((resolve, reject) => {
    const bin = require('./https').tailscaleBin()
    if (!bin) { reject(new Error('Tailscale isn’t installed')); return }
    cp.execFile(bin, args, { windowsHide: true, timeout: 20000 }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; reject(err) } else resolve(String(stdout))
    })
  })
}

const inTailnet = (a) => {
  const v4 = /^(?:::ffff:)?100\.(\d+)\.\d+\.\d+$/.exec(a || '')
  if (v4) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127
  return /^fd7a:115c:a1e0:/i.test(a || '') || a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'
}
const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'
const plainAddress = (a) => String(a || '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '').toLowerCase()

function withoutHubCookie(v) {
  const kept = String(v).split(';').map((x) => x.trim()).filter((x) => x && !HUB_COOKIES.has(x.split('=')[0].trim().toLowerCase()))
  return kept.length ? kept.join('; ') : null
}
function blockedFromApp(name, value) {
  const k = String(name).toLowerCase()
  if (k === 'clear-site-data') return true
  if (k === 'set-cookie') return HUB_COOKIES.has(String(value).split(';')[0].split('=')[0].trim().toLowerCase())
  return false
}
function hostOnlyCookie(c) {
  const parts = String(c).split(';')
  const keep = [parts[0]].concat(parts.slice(1).filter((p) => p.split('=')[0].trim().toLowerCase() !== 'domain'))
  if (!keep.slice(1).some((p) => p.trim().toLowerCase() === 'secure')) keep.push(' Secure')
  return keep.join(';')
}
function responseHeaders(h, pipe) {
  const out = {}
  for (const [k, v] of Object.entries(h)) {
    if (k.toLowerCase() === 'set-cookie') { const keep = [].concat(v).filter((c) => !blockedFromApp(k, c)).map((c) => (pipe ? hostOnlyCookie(c) : c)); if (keep.length) out[k] = keep; continue }
    if (!blockedFromApp(k, v)) out[k] = v
  }
  if (pipe) {
    const own = Object.keys(out).find((k) => k.toLowerCase() === 'content-security-policy')
    out[own || 'content-security-policy'] = own ? [].concat(out[own], FRAME_OWN) : FRAME_OWN
  }
  return out
}
const FRAME_OWN = "frame-ancestors 'self'"

function headersFor(req, port, phoneOrigin, upgrade) {
  const h = {}
  const raw = req.rawHeaders
  const named = new Set()
  if (!upgrade) for (let i = 0; i < raw.length; i += 2) if (raw[i].toLowerCase() === 'connection') for (const t of String(raw[i + 1]).split(',')) named.add(t.trim().toLowerCase())
  for (let i = 0; i < raw.length; i += 2) {
    const k = raw[i].toLowerCase()
    if (k === 'host' || k.startsWith('tailscale-')) continue
    if (!upgrade && (HOP.has(k) || named.has(k))) continue
    let v = raw[i + 1]
    if (k === 'cookie') { v = withoutHubCookie(v); if (v === null) continue }
    if ((k === 'origin' || k === 'referer') && phoneOrigin && (v === phoneOrigin || v.startsWith(phoneOrigin + '/'))) v = 'http://localhost:' + port + v.slice(phoneOrigin.length)
    if (h[raw[i]] === undefined) h[raw[i]] = v
    else h[raw[i]] = [].concat(h[raw[i]], v)
  }
  h.Host = 'localhost:' + port
  return h
}

function locationFor(v, port, phoneOrigin) {
  if (typeof v !== 'string' || !phoneOrigin) return v
  for (const base of ['http://localhost:' + port, 'http://127.0.0.1:' + port]) {
    if (v === base || v.startsWith(base + '/') || v.startsWith(base + '?')) return phoneOrigin + v.slice(base.length)
  }
  return v
}

function filterHead(text, pipe) {
  const lines = text.split('\r\n')
  const keep = [lines[0]]
  for (const line of lines.slice(1)) {
    const i = line.indexOf(':')
    if (i > 0 && blockedFromApp(line.slice(0, i).trim(), line.slice(i + 1).trim())) continue
    if (pipe && i > 0 && line.slice(0, i).trim().toLowerCase() === 'set-cookie') { keep.push(line.slice(0, i + 1) + ' ' + hostOnlyCookie(line.slice(i + 1).trim())); continue }
    keep.push(line)
  }
  return keep.join('\r\n')
}

const HEADERS_MS = 60000

function makeProxy(target, touch, phoneOrigin, allowed, guard, pipe) {
  const refusal = async (req) => {
    if (!(await allowed(req))) return [403, 'Only your own devices can open this.']
    const no = guard ? await guard() : null
    return no ? [502, no.why, no.done] : null
  }
  const after = (no) => { if (no && typeof no[2] === 'function') setTimeout(no[2], 50) }
  const srv = http.createServer((req, res) => { onRequest(req, res).catch(() => res.destroy()) })
  async function onRequest(req, res) {
    let no
    try { no = await refusal(req) } catch { no = [502, 'The app on the PC isn’t answering.'] }
    if (no) { res.writeHead(no[0], { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' }).end(no[1], () => after(no)); return }
    touch()
    const up = http.request({ host: target.host, port: target.port, method: req.method, path: req.url, headers: headersFor(req, target.port, phoneOrigin()) }, (ur) => {
      clearTimeout(wait)
      try {
        const headers = responseHeaders(ur.headers, pipe)
        if (headers.location) headers.location = locationFor(headers.location, target.port, phoneOrigin())
        res.writeHead(ur.statusCode, ur.statusMessage, headers)
      } catch { ur.destroy(); res.destroy(); return }
      ur.pipe(res)
      ur.on('error', () => res.destroy())
    })
    const wait = setTimeout(() => up.destroy(new Error('no answer')), HEADERS_MS)
    up.on('error', () => { clearTimeout(wait); if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('The app on the PC isn’t answering.'); else res.destroy() })
    req.pipe(up)
    req.on('error', () => up.destroy())
    res.on('close', () => { clearTimeout(wait); if (!res.writableFinished) up.destroy() })
  }
  srv.on('upgrade', (req, socket, head) => { onUpgrade(req, socket, head).catch(() => socket.destroy()) })
  async function onUpgrade(req, socket, head) {
    socket.on('error', () => socket.destroy())
    let no
    try { no = await refusal(req) } catch { no = [502, 'The app on the PC isn’t answering.'] }
    if (no) { socket.end('HTTP/1.1 ' + no[0] + ' ' + (no[0] === 403 ? 'Forbidden' : 'Bad Gateway') + '\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n' + no[1], () => after(no)); return }
    touch()
    const h = headersFor(req, target.port, phoneOrigin(), true)
    const lines = [req.method + ' ' + req.url + ' HTTP/1.1']
    for (const [k, v] of Object.entries(h)) for (const one of [].concat(v)) lines.push(k + ': ' + one)
    const app = net.connect(target.port, target.host, () => {
      app.write(lines.join('\r\n') + '\r\n\r\n')
      if (head && head.length) app.write(head)
      socket.pipe(app)
    })
    let buf = Buffer.alloc(0)
    const wait = setTimeout(end, HEADERS_MS)
    const onHead = (d) => {
      buf = Buffer.concat([buf, d])
      const at = buf.indexOf('\r\n\r\n')
      if (at < 0) { if (buf.length > 64 * 1024) end(); return }
      clearTimeout(wait)
      app.off('data', onHead)
      const text = buf.slice(0, at).toString('latin1')
      if (!/^HTTP\/1\.[01] 101[ \r]/.test(text + '\r')) {
        refused = true
        socket.unpipe(app)
        app.destroy()
        socket.end(Buffer.concat([Buffer.from(filterHead(text, pipe) + '\r\n\r\n', 'latin1'), buf.slice(at + 4)]), () => socket.destroy())
        setTimeout(() => socket.destroy(), 5000).unref()
        return
      }
      socket.write(filterHead(text, pipe) + '\r\n\r\n', 'latin1')
      if (buf.length > at + 4) socket.write(buf.slice(at + 4))
      app.pipe(socket)
    }
    let refused = false
    app.on('data', onHead)
    function end() { clearTimeout(wait); app.destroy(); if (!refused) socket.destroy() }
    app.on('error', end)
    app.on('close', end)
    socket.on('close', end)
    const keep = setInterval(touch, 60000)
    keep.unref()
    socket.on('close', () => clearInterval(keep))
  }
  srv.on('clientError', (e, socket) => socket.destroy())
  return srv
}

const kindOf = (e) => String((e && e.code) || (e && e.name) || 'error').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40) || 'error'
const watched = new WeakSet()
const listenOn = (srv, port, host, log) => new Promise((resolve, reject) => {
  const fail = (e) => reject(e)
  srv.once('error', fail)
  srv.listen(port, host, () => {
    srv.off('error', fail)
    if (!watched.has(srv)) { watched.add(srv); srv.on('error', (e) => { try { log('a shared app\'s port had a fault (' + kindOf(e) + ')') } catch {  } }) }
    resolve(srv.address().port)
  })
})
const closeServer = (srv) => new Promise((r) => { try { srv.close(() => r()); if (srv.closeAllConnections) srv.closeAllConnections() } catch { r() } })

function servedOn(status, port) {
  const st = status || {}
  const keys = Object.keys(st.Web || {}).filter((k) => k.endsWith(':' + port))
  const handler = keys.length && st.Web[keys[0]] && st.Web[keys[0]].Handlers && st.Web[keys[0]].Handlers['/']
  return { served: !!((st.TCP && st.TCP[String(port)]) || keys.length), proxy: handler && typeof handler.Proxy === 'string' ? handler.Proxy : null }
}
function funnelOrForeground(status, port) {
  const st = status || {}
  if (Object.entries(st.AllowFunnel || {}).some(([k, on]) => on && k.endsWith(':' + port))) return 'internet'
  for (const conf of Object.values(st.Foreground || {})) {
    if (!conf) continue
    if (Object.entries(conf.AllowFunnel || {}).some(([k, on]) => on && k.endsWith(':' + port))) return 'internet'
    if (servedOn(conf, port).served) return 'window'
  }
  return null
}

class Sharing extends EventEmitter {
  constructor(o) {
    super()
    const opts = o || {}
    this.apps = opts.apps
    this.hubPorts = opts.hubPorts || []
    this.mode = opts.mode || 'auto'
    this.ts = opts.tailscale || tailscaleRunner()
    this.identityFn = opts.identity || (() => this.statusIdentity())
    this.tailnetName = opts.tailnetName || (async () => (await this.identity()).name)
    this.addresses = opts.addresses || (() => [])
    this.isDebugger = opts.isDebugger || looksLikeDebugger
    this.statePath = opts.statePath
    this.idleMs = opts.idleMs || IDLE_MS
    this.guardMs = opts.guardMs == null ? 5000 : opts.guardMs
    this.goneMs = opts.goneMs == null ? 60000 : opts.goneMs
    this.retryMs = opts.retryMs || RETRY_MS
    this.now = opts.now || Date.now
    this.log = opts.log || (() => {})
    this.shared = new Map()
    this.setting = new Map()
    this.left = new Map()
    this.busy = new Map()
    this.piped = new Map()
    this.pipeBusy = new Map()
    this.pipeNames = null
    this.tries = 0
    this.closing = false
    this.timer = setInterval(() => this.sweep(), opts.sweepMs || 60000)
    this.timer.unref()
  }

  async statusIdentity() {
    const none = { name: null, login: null, ips: new Set() }
    let st
    try { st = JSON.parse(await this.ts(['status', '--json'])) } catch { return none }
    const self = st && st.Self
    if (!self) return none
    const name = typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') || null : null
    const tagged = (x) => Array.isArray(x.Tags) && x.Tags.length > 0
    const uid = self.UserID
    const user = !tagged(self) && uid != null && st.User ? st.User[String(uid)] : null
    const login = user && typeof user.LoginName === 'string' && user.LoginName ? user.LoginName : null
    const ips = new Set()
    if (login) {
      for (const d of [self, ...Object.values(st.Peer || {})]) {
        if (d && d.UserID === uid && !tagged(d)) for (const a of d.TailscaleIPs || []) ips.add(plainAddress(a))
      }
    }
    return { name, login, ips }
  }

  async identity() {
    if (this.idCache && Date.now() - this.idCache.at < 30000) return this.idCache.p
    const p = Promise.resolve().then(() => this.identityFn()).catch(() => ({ name: null, login: null, ips: new Set() }))
    this.idCache = { at: Date.now(), p }
    return p
  }

  async serveStatus() {
    const out = await this.ts(['serve', 'status', '--json'])
    try { return JSON.parse(String(out).trim() || '{}') || {} } catch { return {} }
  }

  async cleanup() {
    let left = []
    try { left = JSON.parse(fs.readFileSync(this.statePath, 'utf8')).tailscale || [] } catch {  }
    for (const e of Array.isArray(left) ? left : []) {
      const port = typeof e === 'number' ? e : e && e.port
      const proxy = e && typeof e === 'object' && Number.isInteger(e.proxy) ? e.proxy : null
      if (!Number.isInteger(port) || NEVER_TOUCH.includes(port) || this.shared.has(port) || this.setting.has(port)) continue
      this.left.set(port, { port, proxy })
    }
    await this.retryLeft()
  }

  retryLeft() {
    if (this.retrying) return this.retrying
    this.retrying = (async () => {
      if (!this.left.size) return
      let status
      try { status = await this.serveStatus() } catch (e) {
        this.log('Tailscale isn’t ready, so what was shared before is turned off later (' + String((e && (e.stderr || e.message)) || e).trim().split(/\r?\n/).pop() + ')')
        this.save()
        this.planRetry()
        return
      }
      for (const e of [...this.left.values()]) {
        if (this.shared.has(e.port) || this.setting.has(e.port)) { this.left.delete(e.port); continue }
        const on = servedOn(status, e.port)
        if (!on.served) { this.left.delete(e.port); continue }
        if (e.proxy && on.proxy !== 'http://127.0.0.1:' + e.proxy) { this.left.delete(e.port); this.log('left port ' + e.port + ' alone: Tailscale serves something else there now'); continue }
        try {
          await this.ts(['serve', '--https=' + e.port, 'off'])
          this.left.delete(e.port)
          this.log('stopped sharing port ' + e.port + ' (left from before)')
        } catch (err) { this.log('could not turn off Tailscale for port ' + e.port + ' yet: ' + String((err && (err.stderr || err.message)) || err).trim().split(/\r?\n/).pop()) }
      }
      this.save()
      if (this.left.size) this.planRetry(); else this.tries = 0
    })().finally(() => { this.retrying = null })
    return this.retrying
  }

  planRetry() {
    if (this.retryTimer || this.closing || !this.left.size) return
    const ms = this.retryMs[Math.min(this.tries, this.retryMs.length - 1)]
    this.tries++
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.retryLeft() }, ms)
    this.retryTimer.unref()
  }

  save() {
    if (!this.statePath) return
    const byPort = new Map()
    for (const s of [...this.shared.values(), ...this.setting.values()]) if (s.tailscale) byPort.set(s.port, { port: s.port, proxy: s.proxy })
    for (const e of this.left.values()) if (!byPort.has(e.port)) byPort.set(e.port, { port: e.port, proxy: e.proxy })
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true })
      fs.writeFileSync(this.statePath, JSON.stringify({ tailscale: [...byPort.values()] }))
    } catch (e) { this.log('could not note what is shared: ' + e.message) }
  }

  info(s, p) {
    if (!p) return { phoneUrl: s.phoneUrl, since: s.since, until: s.last + this.idleMs }
    if (!s) return { phoneUrl: null, since: p.since, until: p.last + this.idleMs, pipe: true }
    return { phoneUrl: s.phoneUrl, since: Math.min(s.since, p.since), until: Math.max(s.last, p.last) + this.idleMs, pipe: true }
  }
  get(port) { const s = this.shared.get(port); const p = this.piped.get(port); return s || p ? this.info(s, p) : null }
  list() { return [...new Set([...this.shared.keys(), ...this.piped.keys()])].map((port) => Object.assign({ port }, this.get(port))) }

  usePipe(o) { this.pipeNames = o || null }
  pipeProxy(name) { for (const p of this.piped.values()) if (p.name === name) return p.srv; return null }
  pipeNameOf(port) { const p = this.piped.get(port); return p ? p.name : null }
  pipeCount() { return this.piped.size }

  async share(port, o) {
    if (o && o.via === 'pipe') return this.sharePipe(port)
    if (!portAllowed(port, this.hubPorts) || NEVER_TOUCH.includes(port)) throw new PlainError('That port can’t be shared.')
    if (this.closing) throw new PlainError('The hub is stopping.')
    const had = this.shared.get(port)
    if (had) { had.last = this.now(); return this.get(port) }
    if (this.busy.has(port)) return this.busy.get(port)
    const p = this.open(port).finally(() => this.busy.delete(port))
    this.busy.set(port, p)
    return p
  }

  async sharePipe(port) {
    if (!portAllowed(port, this.hubPorts) || NEVER_TOUCH.includes(port)) throw new PlainError('That port can’t be shared.')
    if (this.closing) throw new PlainError('The hub is stopping.')
    const had = this.piped.get(port)
    if (had) { had.last = this.now(); return Object.assign({ name: had.name }, this.get(port)) }
    if (this.pipeBusy.has(port)) return this.pipeBusy.get(port)
    const p = this.openPipe(port).finally(() => this.pipeBusy.delete(port))
    this.pipeBusy.set(port, p)
    return p
  }

  async openPipe(port) {
    const names = this.pipeNames
    if (!names) throw pipeError('not-now')
    const app = await (this.apps.fresh ? this.apps.fresh(port) : this.apps.get(port))
    if (!app) throw new PlainError('Nothing on this PC is showing a web page on port ' + port + ' now.')
    if (await this.isDebugger(port, app.host).catch(() => true)) throw new PlainError('Port ' + port + ' is a debugger, not a web page: it can’t be shared.')
    if (this.piped.size >= MAX_PIPE) throw pipeError('full')
    const r = await names.add()
    if (!r || !r.ok) throw pipeError(r && (r.code === 'old-relay' || r.code === 'full') ? r.code : 'not-now')
    if (this.closing) { names.remove(r.name); throw new PlainError('The hub is stopping.') }
    const p = { port, host: app.host, pid: app.pid == null ? null : app.pid, started: app.started || null, since: this.now(), last: this.now(),
      name: r.name, srv: null, check: null, goneSince: null }
    const touch = () => { p.last = this.now() }
    p.srv = makeProxy({ host: app.host, port }, touch, () => names.origin(p.name), () => true, this.guardFor(p), true)
    this.piped.set(port, p)
    this.log('sharing port ' + port + ' through Remote access')
    this.emit('change')
    return Object.assign({ name: p.name }, this.get(port))
  }

  pipeGone(name) {
    for (const p of [...this.piped.values()]) {
      if (p.name !== name) continue
      this.piped.delete(p.port)
      this.log('stopped sharing port ' + p.port + ' through Remote access (Remote access went off or its address changed)')
      this.emit('change')
    }
  }

  guardFor(s) {
    const stop = (why) => () => { if (this.shared.get(s.port) === s || this.piped.get(s.port) === s) this.stop(s.port, why).catch(() => {}) }
    return () => {
      if (s.check && Date.now() - s.check.at < this.guardMs) return s.check.p
      const p = (async () => {
        const app = await Promise.resolve(this.apps.get(s.port)).catch(() => null)
        if (!app) {
          if (s.goneSince == null) s.goneSince = this.now()
          const why = 'The app on the PC isn’t running now.'
          return this.now() - s.goneSince >= this.goneMs ? { why, done: stop('the app stopped') } : { why }
        }
        s.goneSince = null
        if ((s.pid != null && app.pid != null && app.pid !== s.pid) || (s.started && app.started && app.started !== s.started)) {
          return { why: 'Another program is using this port now, so sharing it stopped.', done: stop('another program took its port') }
        }
        if (await this.isDebugger(s.port, s.host).catch(() => true)) {
          return { why: 'This port is a debugger now, so sharing it stopped.', done: stop('it answers as a debugger') }
        }
        return null
      })()
      s.check = { at: Date.now(), p }
      return p
    }
  }

  async fromOwnerDevice(addr) {
    const a = plainAddress(addr)
    return isLoopback(a) || (inTailnet(a) && (await this.identity()).ips.has(a))
  }

  ownPort(p) { if (!this.hubPorts.includes(p)) this.hubPorts.push(p) }
  freePort(p) { const i = this.hubPorts.indexOf(p); if (i >= 0) this.hubPorts.splice(i, 1) }

  async open(port) {
    if (this.left.size) await this.retryLeft()
    const app = await (this.apps.fresh ? this.apps.fresh(port) : this.apps.get(port))
    if (!app) throw new PlainError('Nothing on this PC is showing a web page on port ' + port + ' now.')
    if (await this.isDebugger(port, app.host).catch(() => true)) throw new PlainError('Port ' + port + ' is a debugger, not a web page: it can’t be shared.')
    const s = { port, host: app.host, pid: app.pid == null ? null : app.pid, started: app.started || null, since: this.now(), last: this.now(),
      phoneUrl: null, servers: [], ports: [], tailscale: false, proxy: null, check: null, goneSince: null }
    const touch = () => { s.last = this.now() }
    const origin = () => s.phoneUrl ? s.phoneUrl.replace(/\/$/, '') : null
    const guard = this.guardFor(s)
    try {
      const name = this.mode === 'proxy' ? null : await this.tailnetName()
      if (this.mode === 'tailscale' && !name) throw new PlainError('Tailscale isn’t ready on this PC.')
      if (name) {
        const me = await this.identity()
        if (!me.login) throw new PlainError('Tailscale doesn’t say which account this PC belongs to, so sharing can’t be kept to your own devices.')
        const status = await this.serveStatus()
        if (servedOn(status, port).served) throw new PlainError('Tailscale already serves something else on port ' + port + '.')
        const other = funnelOrForeground(status, port)
        if (other === 'internet') throw new PlainError('Tailscale Funnel is set up for port ' + port + ', which would put the app on the internet, so it isn’t shared.')
        if (other) throw new PlainError('A Tailscale session in a window uses port ' + port + ', so it isn’t shared.')
        const owner = me.login.toLowerCase()
        const allowed = (req) => isLoopback(req.socket.remoteAddress) && typeof req.headers['tailscale-user-login'] === 'string' &&
          req.headers['tailscale-user-login'].toLowerCase() === owner
        const srv = makeProxy({ host: app.host, port }, touch, origin, allowed, guard)
        const local = await listenOn(srv, 0, '127.0.0.1', this.log)
        s.servers.push(srv)
        s.ports.push(local)
        this.ownPort(local)
        s.phoneUrl = 'https://' + name + ':' + port + '/'
        s.tailscale = true
        s.proxy = local
        this.setting.set(port, s)
        this.save()
        await this.ts(['serve', '--bg', '--https=' + port, 'http://127.0.0.1:' + local])
        let after = null
        try { after = await this.serveStatus() } catch {  }
        if (after && funnelOrForeground(after, port) === 'internet') {
          this.log('Tailscale Funnel was on for port ' + port + ' after sharing it: turned off at once')
          throw new PlainError('Tailscale Funnel turned out to be on for port ' + port + ', which would put the app on the internet, so sharing was turned off at once.')
        }
        this.setting.delete(port)
        this.shared.set(port, s)
        this.save()
      } else {
        const ips = this.addresses()
        if (!ips.length) throw new PlainError('Tailscale isn’t running on this PC, so the device can’t reach it.')
        const me = await this.identity()
        if (!me.ips.size) throw new PlainError('Tailscale doesn’t say which devices are yours, so sharing can’t be kept to your own devices.')
        const srv = makeProxy({ host: app.host, port }, touch, origin, (req) => this.fromOwnerDevice(req.socket.remoteAddress), guard)
        let at
        try { at = await listenOn(srv, port, ips[0], this.log) } catch { at = await listenOn(srv, 0, ips[0], this.log); s.ports.push(at); this.ownPort(at) }
        s.servers.push(srv)
        s.phoneUrl = 'http://' + ips[0] + ':' + at + '/'
        this.shared.set(port, s)
      }
    } catch (e) {
      this.shared.delete(port)
      this.setting.delete(port)
      for (const srv of s.servers) await closeServer(srv)
      for (const p of s.ports) this.freePort(p)
      if (s.tailscale) {
        try { await this.ts(['serve', '--https=' + port, 'off']) } catch {
          this.left.set(port, { port, proxy: s.proxy })
          this.planRetry()
        }
        this.save()
      }
      if (e instanceof PlainError) throw e
      this.log('sharing port ' + port + ' failed: ' + String((e.stderr || e.message || e)).trim().split(/\r?\n/).pop())
      throw new PlainError('That couldn’t be shared.')
    }
    this.log('sharing port ' + port + ' with the phone')
    this.emit('change')
    return this.get(port)
  }

  async stop(port, why, which) {
    if (which !== 'tailnet') {
      if (this.pipeBusy.has(port)) await this.pipeBusy.get(port).catch(() => {})
      const p = this.piped.get(port)
      if (p) {
        this.piped.delete(port)
        if (this.pipeNames) this.pipeNames.remove(p.name)
        this.log('stopped sharing port ' + port + ' through Remote access' + (why ? ' (' + why + ')' : ''))
        this.emit('change')
      }
      if (which === 'pipe') return
    }
    if (this.busy.has(port)) await this.busy.get(port).catch(() => {})
    const s = this.shared.get(port)
    if (!s) return
    this.shared.delete(port)
    if (s.tailscale && !NEVER_TOUCH.includes(port)) {
      try { await this.ts(['serve', '--https=' + port, 'off']) } catch (e) {
        this.log('could not turn off Tailscale for port ' + port + ' (tried again later): ' + e.message)
        this.left.set(port, { port, proxy: s.proxy })
        this.planRetry()
      }
    }
    for (const srv of s.servers) await closeServer(srv)
    for (const p of s.ports) this.freePort(p)
    this.save()
    this.log('stopped sharing port ' + port + (why ? ' (' + why + ')' : ''))
    this.emit('change')
    if (this.left.size && !this.closing) this.retryLeft().catch(() => {})
  }

  async pipeOver(limit) {
    const all = [...this.piped.values()].sort((x, y) => x.last - y.last)
    for (const p of all.slice(0, Math.max(0, all.length - Math.max(0, limit | 0)))) {
      if (this.piped.get(p.port) === p) await this.stop(p.port, limit > 0 ? 'the relay now takes fewer pages' : 'the relay can\'t take pages now', 'pipe')
    }
  }

  async sweep() {
    const idle = new Set()
    for (const p of [...this.piped.values()]) if (this.now() - p.last > this.idleMs) { idle.add(p.port); await this.stop(p.port, 'unused for 2 hours', 'pipe') }
    for (const s of [...this.shared.values()]) if (this.now() - s.last > this.idleMs) { idle.add(s.port); await this.stop(s.port, 'unused for 2 hours', 'tailnet') }
    for (const port of idle) if (!this.shared.has(port) && !this.piped.has(port)) this.emit('ended', { port, why: 'idle' })
    if (![...this.shared.values()].some((s) => s.tailscale)) return
    let status
    try { status = await this.serveStatus() } catch { return }
    for (const s of [...this.shared.values()]) {
      if (s.tailscale && funnelOrForeground(status, s.port) === 'internet') {
        this.log('Tailscale Funnel was turned on for port ' + s.port + ': stopped sharing it at once')
        await this.stop(s.port, 'Tailscale Funnel was turned on for it', 'tailnet')
      }
    }
  }

  async stopAll() {
    this.closing = true
    clearInterval(this.timer)
    await Promise.all([...this.busy.values(), ...this.pipeBusy.values()].map((p) => p.catch(() => {})))
    for (const port of new Set([...this.shared.keys(), ...this.piped.keys()])) await this.stop(port, 'the hub stopped')
    if (this.left.size) await this.retryLeft().catch(() => {})
    clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  dispose() {
    this.closing = true
    clearInterval(this.timer)
    clearTimeout(this.retryTimer)
    this.retryTimer = null
  }
}

async function cleanupLeftovers(o) {
  const sh = new Sharing(Object.assign({ sweepMs: 3600000 }, o))
  try {
    await sh.cleanup()
    return { left: [...sh.left.keys()] }
  } finally { sh.dispose() }
}

module.exports = { Sharing, makeProxy, headersFor, locationFor, withoutHubCookie, responseHeaders, filterHead, hostOnlyCookie, servedOn, funnelOrForeground,
  inTailnet, tailscaleRunner, cleanupLeftovers, IDLE_MS, NEVER_TOUCH, MAX_PIPE }
