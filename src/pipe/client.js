const EventEmitter = require('events')
const https = require('https')
const tls = require('tls')
const { Duplex } = require('stream')
const { WebSocket } = require('ws')

const START_LEN = 28
const START_MAGIC = Buffer.from('HPS1', 'ascii')
const ACK = Buffer.from([0x06])
const DELAYS_S = [1, 2, 4, 8, 15, 30, 60]
const MAX_STREAMS = 64
const START_RATE = 20
const START_BURST = 60
const CONTROL_RATE = 50
const CONTROL_BURST = 200
const NOTICE_EVERY_MS = 10 * 1000
const APPS_WAIT_MS = 5000
const RESEND_MS = 6000
const MAX_APP_ID = 2147483647
const plain = (v, n) => String(v == null ? '' : v).replace(/[^a-z-]/g, '').slice(0, n)
const sayNow = (n) => n % 1000 === 1

function decodeStart(b) {
  if (!b || b.length < START_LEN || !b.subarray(0, 4).equals(START_MAGIC) || b[5] !== 0 || (b[4] & 0xfe) !== 0) return null
  const v6 = (b[4] & 1) === 1
  const a = b.subarray(8, 24)
  const port = b.readUInt16BE(6)
  const stream = b.readUInt32BE(24)
  const mapped = a.subarray(0, 10).every((x) => x === 0) && a[10] === 0xff && a[11] === 0xff
  if (!v6) {
    if (!mapped) return null
    return { address: Array.from(a.subarray(12)).join('.'), port, family: 'IPv4', stream }
  }
  const groups = []
  for (let i = 0; i < 16; i += 2) groups.push(a.readUInt16BE(i).toString(16))
  return { address: new URL('http://[' + groups.join(':') + ']/').hostname.slice(1, -1), port, family: 'IPv6', stream }
}

function parseRelay(address) {
  let u
  try { u = new URL(String(address).includes('://') ? String(address) : 'wss://' + address) } catch { throw new Error('The relay’s address isn’t a web address.') }
  if (u.protocol !== 'wss:' || u.username || u.password || (u.pathname && u.pathname !== '/') || u.search || u.hash) throw new Error('The relay’s address must look like wss://relay.<domain> or wss://relay.<domain>:<port>.')
  const host = u.hostname.toLowerCase()
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^[0-9]+$/.test(host.split('.').pop())) throw new Error('The relay’s address must be a name, not a number.')
  const port = u.port ? Number(u.port) : 443
  return { url: 'wss://' + host + (port === 443 ? '' : ':' + port), host, port, hostHeader: host + (port === 443 ? '' : ':' + port) }
}

function wrapDuplex(sock, first) {
  const d = new Duplex({
    read() { sock.resume() },
    write(chunk, enc, cb) { sock.write(chunk, cb) },
    final(cb) { sock.end(); cb() },
    destroy(err, cb) { sock.destroy(); cb(err) },
  })
  if (first && first.length) d.push(first)
  sock.on('data', (c) => { if (!d.push(c)) sock.pause() })
  sock.on('end', () => d.push(null))
  sock.on('close', () => d.destroy())
  sock.on('error', () => {})
  return d
}

function innerTls(o) {
  const empty = tls.createSecureContext({ minVersion: 'TLSv1.2' })
  const handshakeMs = o.handshakeMs || 5000
  const accepts = o.accepts || ((name) => { const want = o.hostname(); return !!want && name === want })
  const SNICallback = (name, cb) => {
    const ctx = o.context()
    if (ctx && typeof name === 'string' && name && accepts(name.toLowerCase())) cb(null, ctx)
    else cb(new Error('unknown server name'))
  }
  return function handOff(sock, rest, peer) {
    const t = new tls.TLSSocket(wrapDuplex(sock, rest), {
      isServer: true, secureContext: empty, SNICallback, ALPNProtocols: ['http/1.1'], minVersion: 'TLSv1.2',
    })
    t.pipePeer = peer
    Object.defineProperty(t, 'remoteAddress', { value: peer.address, configurable: true })
    Object.defineProperty(t, 'remotePort', { value: peer.port, configurable: true })
    Object.defineProperty(t, 'remoteFamily', { value: peer.family, configurable: true })
    const timer = setTimeout(() => t.destroy(), handshakeMs)
    t.on('error', () => t.destroy())
    t.once('close', () => clearTimeout(timer))
    t.once('secure', () => { clearTimeout(timer); o.accept(t, peer) })
    return t
  }
}

const realTimers = { setTimeout, clearTimeout, setInterval, clearInterval, now: () => Date.now() }

class PipeClient extends EventEmitter {
  constructor(o) {
    super()
    this.o = o
    this.relay = parseRelay(o.relay)
    this.identity = o.identity
    this.labelHash = o.labelHash
    this.enrol = o.enrol || null
    this.pass = o.pass || null
    this.t = o.timers || realTimers
    this.random = o.random || Math.random
    this.signInMs = o.signInMs || 10000
    this.idleMs = o.idleMs || 5 * 60 * 1000
    this.deadMs = o.deadMs || 60 * 1000
    this.state = 'off'
    this.detail = null
    this.attempt = 0
    this.ws = null
    this.session = null
    this.idle = new Set()
    this.opening = 0
    this.busy = 0
    this.pendingNeed = 0
    this.mono = this.t.mono || (() => performance.now())
    this.starts = { tokens: START_BURST, at: this.mono() }
    this.control = { tokens: CONTROL_BURST, at: this.mono() }
    this.noticeAt = { label: -Infinity, apps: -Infinity, other: -Infinity }
    this.appHashes = Array.isArray(o.appHashes) ? o.appHashes.slice() : []
    this.appsId = 0
    this.appsWaits = new Set()
    this.retryTimer = null
    this.retryAt = null
    this.wanted = false
  }

  set(state, detail) {
    this.state = state
    this.detail = detail || null
    this.emit('state', state, this.detail)
  }
  log(text) { this.emit('log', text) }

  start() {
    this.wanted = true
    if (this.ws || this.retryTimer) return
    this.connect()
  }

  connect() {
    this.retryTimer = null
    this.retryAt = null
    if (!this.wanted) return
    this.set('connecting')
    const WS = this.o.WebSocket || WebSocket
    const ws = new WS(this.relay.url + '/v1/control', {
      servername: this.relay.host, ca: this.o.ca, lookup: this.o.lookup, maxPayload: 4096, handshakeTimeout: this.signInMs,
      headers: { 'User-Agent': this.o.clientName || 'remote-cc-hub' },
    })
    this.ws = ws
    const s = { ws, readyAt: null, lastFrame: this.t.now(), closeInfo: null }
    const signIn = this.t.setTimeout(() => { if (!s.readyAt) ws.terminate() }, this.signInMs)
    const sendJson = (obj) => { try { ws.send(JSON.stringify(obj)) } catch {  } }
    ws.on('open', () => {
      s.labelHash = this.labelHash
      const hello = { t: 'hello', v: 1, pcid: this.identity.pcid, pub: this.identity.pub, labelHash: this.labelHash, client: this.o.clientName || 'remote-cc-hub' }
      if (this.enrol) hello.enrol = this.enrol
      if (this.pass) { hello.pass = this.pass.pass; hello.passSig = this.pass.passSig }
      s.passExp = this.pass ? this.pass.passExp : null
      sendJson(hello)
    })
    const frame = () => {
      if (s.cut) return false
      if (this.takeControl()) { s.lastFrame = this.t.now(); return true }
      s.cut = true
      s.error = 'too-many-messages'
      this.flooded = (this.flooded || 0) + 1
      if (sayNow(this.flooded)) this.log('pipe: the relay sent more than ' + CONTROL_RATE + ' messages a second; the control connection was closed (' + this.flooded + ' so far)')
      ws.terminate()
      return false
    }
    ws.on('message', (data, isBinary) => {
      if (!frame() || isBinary) return
      let m
      try { m = JSON.parse(String(data)) } catch { return }
      if (!m || typeof m.t !== 'string') return
      if (m.t === 'challenge' && !s.readyAt && typeof m.nonce === 'string') {
        sendJson({ t: 'prove', sig: this.identity.sign(this.relay.host, m.nonce) })
      } else if (m.t === 'ready' && !s.readyAt && typeof m.dataToken === 'string') {
        this.t.clearTimeout(signIn)
        s.readyAt = this.t.now()
        this.enrol = null
        this.session = {
          id: String(m.session || ''), token: m.dataToken, host: String(m.host || ''),
          pool: clampInt(m.pool, 1, 32, 4), maxStreams: clampInt(m.maxStreams, 1, 10000, 64), pingEvery: clampInt(m.pingEvery, 5, 300, 25),
          labelHash: s.labelHash,
          passExp: Number.isInteger(s.passExp) ? s.passExp : null,
          apps: clampInt(m.apps, 0, 32, 0),
          appsDomain: typeof m.appsDomain === 'string' && m.appsDomain.length <= 253 ? m.appsDomain.toLowerCase() : null,
        }
        this.emit('ready', this.session)
        if (this.session && !this.session.appsSent) this.resendApps()
        this.set('online', { host: this.session.host })
        this.log('pipe: signed in to the relay (session ' + this.session.id.replace(/[^0-9a-f]/g, '').slice(0, 6) + ')')
        s.ping = this.t.setInterval(() => {
          if (this.t.now() - s.lastFrame > this.deadMs) { ws.terminate(); return }
          try { ws.ping() } catch {  }
        }, this.session.pingEvery * 1000)
        this.refill()
      } else if (m.t === 'need' && s.readyAt) {
        this.need(clampInt(m.n, 1, 64, 1))
      } else if (m.t === 'apps-ok' && s.readyAt) {
        if (Number.isInteger(m.id) && m.id >= 1 && m.id <= MAX_APP_ID) this.appsConfirmed(m.id)
      } else if (m.t === 'notice') {
        const code = plain(m.code, 40)
        if (code === 'limit-apps' && s.readyAt) this.endAppsWaits(false)
        if (this.takeNotice(code)) this.emit('notice', code)
        else {
          this.noticesDropped = (this.noticesDropped || 0) + 1
          if (sayNow(this.noticesDropped)) this.log('pipe: the relay sent notices more often than once every 10 seconds; the extra ones were not handled (' + this.noticesDropped + ' so far)')
        }
      } else if (m.t === 'denied' || m.t === 'replaced') {
        s.closeInfo = m
      }
    })
    ws.on('ping', frame)
    ws.on('pong', frame)
    ws.on('error', (e) => { s.error = e && e.code })
    ws.on('close', (code) => {
      this.t.clearTimeout(signIn)
      if (s.ping) this.t.clearInterval(s.ping)
      if (this.ws === ws) { this.ws = null; this.session = null }
      this.dropIdle()
      this.emit('closed', code)
      if (!this.wanted) { if (this.state !== 'denied') this.set('off'); return }
      const lasted = s.readyAt ? this.t.now() - s.readyAt : 0
      if (lasted >= 60 * 1000) this.attempt = 0
      const info = s.closeInfo
      if (info && info.t === 'denied' && info.code !== 'busy') {
        this.wanted = false
        this.log('pipe: the relay refused this PC (' + plain(info.code, 20) + ')')
        this.set('denied', { code: plain(info.code, 20) })
        return
      }
      let wait = this.nextDelay()
      if (info && info.t === 'replaced') wait = Math.max(wait, 60 * 1000)
      if (info && info.t === 'denied' && info.code === 'busy') wait = Math.max(wait, clampInt(info.retry, 1, 3600, 60) * 1000)
      this.retryAt = this.t.now() + wait
      this.set('retrying', { code: info ? (plain(info.code, 20) || info.t) : (s.error || 'closed:' + code), retryAt: this.retryAt })
      this.retryTimer = this.t.setTimeout(() => this.connect(), wait)
    })
  }

  nextDelay() {
    const base = DELAYS_S[Math.min(this.attempt, DELAYS_S.length - 1)] * 1000
    this.attempt++
    return Math.round(base * (1 + 0.2 * this.random()))
  }

  stop(opts) {
    this.wanted = false
    if (this.retryTimer) { this.t.clearTimeout(this.retryTimer); this.retryTimer = null }
    const ws = this.ws
    if (ws) {
      if (opts && opts.bye && ws.readyState === 1) { try { ws.send(JSON.stringify({ t: 'bye' })) } catch {  } }
      try { ws.close(1000) } catch {  }
      const kill = this.t.setTimeout(() => ws.terminate(), 2000)
      ws.once('close', () => this.t.clearTimeout(kill))
    }
    this.dropIdle()
    this.endAppsWaits(false)
    if (!ws && this.state !== 'denied') this.set('off')
  }

  appsLimit() { return this.session ? this.session.apps : null }

  setApps(hashes, opts) {
    this.appHashes = Array.isArray(hashes) ? hashes.slice() : []
    if (opts && opts.send === false) return Promise.resolve(false)
    const id = this.sendApps()
    if (!id) return Promise.resolve(false)
    return new Promise((resolve) => {
      const w = { id, resolve }
      w.timer = this.t.setTimeout(() => { this.appsWaits.delete(w); resolve(false) }, this.o.appsWaitMs || APPS_WAIT_MS)
      if (w.timer && w.timer.unref) w.timer.unref()
      this.appsWaits.add(w)
    })
  }

  sendApps() {
    if (!(this.session && this.ws && this.ws.readyState === 1)) return 0
    if (!this.session.apps || this.appHashes.length > this.session.apps) return 0
    this.appsId = this.appsId >= MAX_APP_ID ? 1 : this.appsId + 1
    try { this.ws.send(JSON.stringify({ t: 'apps', id: this.appsId, hashes: this.appHashes })) } catch { return 0 }
    this.session.appsSent = true
    this.session.sentId = this.appsId
    return this.appsId
  }

  resendApps() {
    const s = this.session
    if (!s) return
    s.appsSent = true
    if (!this.appHashes.length) { this.endAppsWaits(true); return }
    const over = this.appHashes.length > s.apps
    if (over) this.emit('apps-over', s.apps)
    else this.sendApps()
    if (!s.apps || s.resendArmed) return
    s.resendArmed = true
    const armed = s.sentId || 0
    const timer = this.t.setTimeout(() => {
      if (s !== this.session || !this.appHashes.length || this.appHashes.length > s.apps || (s.sentId && s.okId === s.sentId)) return
      if (!over && (s.sentId || 0) !== armed) return
      this.sendApps()
    }, RESEND_MS)
    if (timer && timer.unref) timer.unref()
  }

  appsConfirmed(id) {
    if (this.session && (!this.session.okId || id >= this.session.okId)) this.session.okId = id
    for (const w of [...this.appsWaits]) if (w.id <= id) { this.appsWaits.delete(w); this.t.clearTimeout(w.timer); w.resolve(true) }
  }

  endAppsWaits(ok) {
    for (const w of this.appsWaits) { this.t.clearTimeout(w.timer); w.resolve(ok) }
    this.appsWaits.clear()
  }

  setLabel(hash) {
    this.labelHash = hash
    if (!(this.session && this.ws && this.ws.readyState === 1)) return false
    try { this.ws.send(JSON.stringify({ t: 'label', labelHash: hash })) } catch { return false }
    this.resendApps()
    return true
  }

  forget(timeoutMs) {
    return new Promise((resolve) => {
      const go = () => {
        const ws = this.ws
        if (!ws) { resolve(false); return }
        this.wanted = false
        ws.once('close', () => resolve(true))
        ws.send(JSON.stringify({ t: 'forget' }))
      }
      if (this.session) { go(); return }
      const timer = this.t.setTimeout(() => { this.removeListener('ready', go); resolve(false) }, timeoutMs || 15000)
      this.once('ready', () => { this.t.clearTimeout(timer); go() })
      this.start()
    })
  }

  dropIdle() {
    for (const c of this.idle) { this.t.clearTimeout(c.timer); c.sock.destroy() }
    this.idle.clear()
  }

  refill() {
    if (!this.session || this.o.noData) return
    this.openSome(this.session.pool - this.idle.size - this.opening)
  }

  need(n) {
    if (!this.session || this.o.noData || this.busy >= this.streamCap()) return
    this.pendingNeed = Math.min(this.pendingNeed + n, this.session.pool + 4)
    this.openMore(n)
  }

  openMore(n) {
    const room = this.session.pool + 4 - this.idle.size - this.opening
    this.openSome(Math.min(n, room))
  }

  openSome(want) {
    for (let i = 0; i < want; i++) {
      if (!this.takeOpen()) { this.refillSoon(); return }
      this.openData()
    }
  }

  takeOpen() {
    const pool = this.session ? this.session.pool : 4
    const rate = pool + START_RATE
    const burst = pool + 4 + START_BURST
    const now = this.mono()
    const b = this.opens || (this.opens = { tokens: burst, at: now })
    if (now > b.at) { b.tokens += (now - b.at) * rate / 1000; b.at = now }
    b.tokens = Math.min(burst, b.tokens)
    if (b.tokens < 1) return false
    b.tokens -= 1
    return true
  }

  openData() {
    const session = this.session
    this.opening++
    let settled = false
    const settle = () => { if (settled) return false; settled = true; this.opening--; return true }
    const req = https.request({
      host: this.relay.host, port: this.relay.port, servername: this.relay.host, path: '/v1/data', method: 'GET',
      ca: this.o.ca, lookup: this.o.lookup, agent: false,
      headers: { Host: this.relay.hostHeader, Connection: 'Upgrade', Upgrade: 'hubpipe-data', Authorization: 'Bearer ' + session.token },
    })
    req.setTimeout(15000, () => req.destroy())
    req.on('upgrade', (res, sock, head) => {
      settle()
      if (this.session !== session) { sock.destroy(); return }
      this.addIdle(sock, head)
    })
    req.on('response', (res) => {
      settle()
      res.resume()
      this.dataRefused = (this.dataRefused || 0) + 1
      if (sayNow(this.dataRefused)) this.log('pipe: the relay refused a data connection (' + res.statusCode + ', ' + this.dataRefused + ' so far)')
    })
    req.on('error', () => { settle() })
    req.on('close', () => { if (settle()) this.refillSoon() })
    req.end()
  }

  streamCap() { return Math.min(this.session ? this.session.maxStreams : 64, MAX_STREAMS) }

  refillSoon() {
    if (this.refillTimer || !this.session) return
    this.refillTimer = this.t.setTimeout(() => {
      this.refillTimer = null
      this.refill()
      if (this.session && this.pendingNeed > 0 && this.busy < this.streamCap()) this.openMore(this.pendingNeed)
    }, 1000)
  }

  addIdle(sock, head) {
    try { sock.setKeepAlive(true, 30000); sock.setNoDelay(true) } catch {  }
    if (this.idle.size >= this.session.pool && this.pendingNeed <= 0) { sock.destroy(); return }
    const conn = { sock, buf: head || Buffer.alloc(0), timer: null }
    this.idle.add(conn)
    const onData = (c) => { conn.buf = Buffer.concat([conn.buf, c]); check() }
    const onClose = () => {
      if (!this.idle.delete(conn)) return
      this.t.clearTimeout(conn.timer)
      this.refillSoon()
    }
    conn.timer = this.t.setTimeout(() => { sock.destroy() }, this.idleMs)
    const check = () => {
      if (conn.buf.length < START_LEN) return
      sock.removeListener('data', onData)
      sock.removeListener('close', onClose)
      sock.pause()
      this.idle.delete(conn)
      this.t.clearTimeout(conn.timer)
      this.pendingNeed = Math.max(0, this.pendingNeed - 1)
      const peer = decodeStart(conn.buf.subarray(0, START_LEN))
      if (!peer) { sock.destroy(); this.refillSoon(); return }
      if (this.busy >= this.streamCap()) { sock.destroy(); this.atCap(); return }
      if (!this.takeStart()) { sock.destroy(); this.overRate(); this.refillSoon(); return }
      this.refill()
      sock.write(ACK)
      this.busy++
      sock.once('close', () => { this.busy--; this.refillSoon() })
      this.o.onPhone(sock, conn.buf.subarray(START_LEN), peer)
    }
    sock.on('data', onData)
    sock.on('close', onClose)
    sock.on('error', () => {})
    check()
  }

  atCap() {
    this.refused = (this.refused || 0) + 1
    if (this.refused === 1 || this.refused % 1000 === 0) this.log('pipe: ' + this.busy + ' phone connections at once, the most this PC takes; the relay asked for more (' + this.refused + ' refused)')
  }

  takeStart() {
    const now = this.mono()
    const b = this.starts
    if (now > b.at) { b.tokens = Math.min(START_BURST, b.tokens + (now - b.at) * START_RATE / 1000); b.at = now }
    if (b.tokens < 1) return false
    b.tokens -= 1
    return true
  }

  takeControl() {
    const now = this.mono()
    const b = this.control
    if (now > b.at) { b.tokens = Math.min(CONTROL_BURST, b.tokens + (now - b.at) * CONTROL_RATE / 1000); b.at = now }
    if (b.tokens < 1) return false
    b.tokens -= 1
    return true
  }

  takeNotice(code) {
    const slot = code === 'limit-label' ? 'label' : code === 'limit-apps' ? 'apps' : 'other'
    const now = this.mono()
    if (now - this.noticeAt[slot] < NOTICE_EVERY_MS - (slot === 'other' ? 0 : 1000)) return false
    this.noticeAt[slot] = now
    return true
  }

  overRate() {
    this.slowed = (this.slowed || 0) + 1
    if (this.slowed === 1 || this.slowed % 1000 === 0) this.log('pipe: the relay sent phone connections faster than ' + START_RATE + ' a second; the extra ones were closed (' + this.slowed + ' so far)')
  }

  stats() { return { state: this.state, idle: this.idle.size, opening: this.opening, busy: this.busy, refused: this.refused || 0, slowed: this.slowed || 0,
      flooded: this.flooded || 0, noticesDropped: this.noticesDropped || 0, dataRefused: this.dataRefused || 0 } }
}

function clampInt(v, lo, hi, dflt) {
  const n = Number(v)
  return Number.isInteger(n) && n >= lo && n <= hi ? n : dflt
}

module.exports = { PipeClient, decodeStart, parseRelay, wrapDuplex, innerTls, START_LEN, DELAYS_S, MAX_STREAMS, START_RATE, START_BURST, CONTROL_RATE, CONTROL_BURST, NOTICE_EVERY_MS, APPS_WAIT_MS, RESEND_MS }
