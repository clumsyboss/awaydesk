const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const CODE_MS = 10 * 60 * 1000
const CODE_TRIES = 5
const SEEN_EVERY_MS = 60 * 1000
const TICKET_MS = 10 * 60 * 1000
const TICKETS_OUT = 3

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex')
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

function nameFor(userAgent) {
  const ua = String(userAgent || '')
  const os = /Android/i.test(ua) ? 'Android' : /iPhone/i.test(ua) ? 'iPhone' : /iPad/i.test(ua) ? 'iPad' : /Windows/i.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'A device'
  const app = /EdgA?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /OPR\//.test(ua) ? 'Opera' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : null
  return app ? os + ' · ' + app : os
}

const KINDS = ['phone', 'tablet', 'computer']

function kindFor(userAgent) {
  const ua = String(userAgent || '')
  if (/iPad/i.test(ua)) return 'tablet'
  if (/iPhone|iPod|Windows Phone/i.test(ua)) return 'phone'
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'phone' : 'tablet'
  if (/Windows|Mac OS X|Macintosh|CrOS|Linux|X11/i.test(ua)) return 'computer'
  return 'phone'
}

function kindOfName(name) {
  const n = String(name || '')
  if (/iPad/i.test(n)) return 'tablet'
  if (/^(Windows|Mac|Linux|ChromeOS)\b/i.test(n)) return 'computer'
  return 'phone'
}

const LOCK_WAIT_MS = 2000
const LOCK_STALE_MS = 5000
const pause = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {  } }

class Devices {
  constructor(file, opts) {
    this.file = file
    this.now = (opts && opts.now) || Date.now
    this.cache = null
    this.mtime = -1
    this.size = -1
    this.held = false
  }

  locked(fn) {
    if (this.held) return fn()
    const lock = this.file + '.lock'
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }) } catch {  }
    const start = Date.now()
    let got = false
    for (;;) {
      try { fs.closeSync(fs.openSync(lock, 'wx')); got = true; break } catch (e) {
        if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(e && e.code)) break
        let age = 0
        try { age = Date.now() - fs.statSync(lock).mtimeMs } catch { continue }
        if (age > LOCK_STALE_MS || Date.now() - start > LOCK_WAIT_MS) { try { fs.unlinkSync(lock) } catch {  } }
        if (Date.now() - start > LOCK_WAIT_MS * 2) break
        pause(5)
      }
    }
    this.held = true
    try { return fn() } finally { this.held = false; if (got) { try { fs.unlinkSync(lock) } catch {  } } }
  }

  read(fresh) {
    let st = null
    try { st = fs.statSync(this.file) } catch {  }
    if (!fresh && this.cache && st && st.mtimeMs === this.mtime && st.size === this.size) return this.cache
    let d = {}
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch {  }
    this.cache = { devices: Array.isArray(d.devices) ? d.devices.filter(isObj) : [], code: isObj(d.code) ? d.code : null,
      tickets: Array.isArray(d.tickets) ? d.tickets.filter((t) => isObj(t) && typeof t.hash === 'string') : [] }
    this.mtime = st ? st.mtimeMs : -1
    this.size = st ? st.size : -1
    return this.cache
  }

  write(d) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp-' + process.pid
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, this.file)
    this.cache = d
    try { const st = fs.statSync(this.file); this.mtime = st.mtimeMs; this.size = st.size } catch { this.mtime = -1; this.size = -1 }
  }

  list() {
    return this.read().devices.map((x) => ({ id: x.id, name: x.name, kind: KINDS.includes(x.kind) ? x.kind : kindOfName(x.name), createdAt: x.createdAt, lastSeen: x.lastSeen || x.createdAt }))
  }

  add(name, userAgent) {
    return this.locked(() => {
      const d = this.read(true)
      const token = crypto.randomBytes(32).toString('hex')
      const nm = String(name || 'A device').slice(0, 60)
      const dev = { id: crypto.randomUUID(), name: nm, kind: userAgent ? kindFor(userAgent) : kindOfName(nm), hash: hash(token), createdAt: this.now(), lastSeen: this.now() }
      this.write(Object.assign({}, d, { devices: d.devices.concat([dev]) }))
      return { id: dev.id, token }
    })
  }

  check(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null
    const h = hash(token)
    const dev = this.read().devices.find((x) => x.hash === h)
    if (!dev) return null
    if (this.now() - (dev.lastSeen || 0) > SEEN_EVERY_MS) {
      this.locked(() => {
        const d = this.read(true)
        if (!d.devices.some((x) => x.id === dev.id)) return
        this.write(Object.assign({}, d, { devices: d.devices.map((x) => (x.id === dev.id ? Object.assign({}, x, { lastSeen: this.now() }) : x)) }))
      })
    }
    return { id: dev.id, name: dev.name }
  }

  checkAny(tokens, peek) {
    const ok = (tokens || []).filter((t) => typeof t === 'string' && /^[a-f0-9]{64}$/.test(t))
    if (!ok.length) return null
    const devices = this.read().devices
    const known = new Map(devices.map((x) => [x.hash, x]))
    for (const t of ok) {
      const dev = known.get(hash(t))
      if (!dev) continue
      const device = peek ? { id: dev.id, name: dev.name } : this.check(t)
      if (device) return { device, token: t }
    }
    return null
  }

  remove(id) {
    return this.locked(() => {
      const d = this.read(true)
      if (!d.devices.some((x) => x.id === id)) return false
      this.write(Object.assign({}, d, { devices: d.devices.filter((x) => x.id !== id) }))
      return true
    })
  }

  removeAll() {
    return this.locked(() => {
      const d = this.read(true)
      if (!d.devices.length) return []
      this.write(Object.assign({}, d, { devices: [] }))
      return d.devices.map((x) => x.id)
    })
  }

  newCode() {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
    const expiresAt = this.now() + CODE_MS
    this.locked(() => {
      const d = this.read(true)
      this.write(Object.assign({}, d, { code: { hash: hash(code), expiresAt, tries: 0 } }))
    })
    return { code, expiresAt }
  }

  newTicket() {
    const ticket = crypto.randomBytes(16).toString('base64url')
    const expiresAt = this.now() + TICKET_MS
    this.locked(() => {
      const d = this.read(true)
      const live = d.tickets.filter((t) => t.expiresAt > this.now()).slice(-(TICKETS_OUT - 1))
      this.write(Object.assign({}, d, { tickets: live.concat([{ hash: hash(ticket), expiresAt }]) }))
    })
    return { ticket, expiresAt }
  }

  cancelTickets() {
    this.locked(() => {
      const d = this.read(true)
      if (!d.tickets.length) return
      this.write(Object.assign({}, d, { tickets: [] }))
    })
  }

  endCodes() {
    this.locked(() => {
      const d = this.read(true)
      if (!d.code && !d.tickets.length) return
      this.write(Object.assign({}, d, { code: null, tickets: [] }))
    })
  }

  redeemTicket(ticket, name, userAgent) {
    if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(ticket)) return null
    return this.locked(() => {
      const d = this.read(true)
      const h = Buffer.from(hash(ticket))
      const live = d.tickets.filter((t) => t.expiresAt > this.now())
      const hit = live.find((t) => t.hash.length === h.length && crypto.timingSafeEqual(Buffer.from(t.hash), h))
      if (!hit) {
        if (live.length !== d.tickets.length) this.write(Object.assign({}, d, { tickets: live }))
        return null
      }
      this.write(Object.assign({}, d, { tickets: live.filter((t) => t !== hit) }))
      return this.add(name, userAgent)
    })
  }

  redeem(code, name, userAgent) {
    return this.redeemCode(code, name, userAgent).dev || null
  }

  redeemCode(code, name, userAgent) {
    return this.locked(() => {
      const d = this.read(true)
      const c = d.code
      if (!c || this.now() > c.expiresAt) return { reason: 'ended' }
      if (c.tries >= CODE_TRIES) return { reason: 'tooMany' }
      const given = String(code || '').replace(/\D/g, '')
      if (given.length !== 6 || !crypto.timingSafeEqual(Buffer.from(hash(given)), Buffer.from(c.hash))) {
        this.write(Object.assign({}, d, { code: Object.assign({}, c, { tries: c.tries + 1 }) }))
        return c.tries + 1 >= CODE_TRIES ? { reason: 'tooMany', expiresAt: c.expiresAt } : { reason: 'wrong' }
      }
      this.write(Object.assign({}, d, { code: null }))
      return { dev: this.add(name, userAgent), expiresAt: c.expiresAt }
    })
  }
}

function removeAllIn(dataDir, o) {
  if (typeof dataDir !== 'string' || !dataDir) return { ok: false, error: 'No data folder was given.' }
  let root
  try { root = fs.realpathSync.native(dataDir) } catch { return { ok: true, removed: 0 } }
  const refuse = { ok: false, error: 'That is not the Hub’s own data folder, so nothing was changed.' }
  const files = ['devices.json', 'push.json'].map((n) => path.join(root, n))
  for (const f of files) {
    let st = null
    try { st = fs.lstatSync(f) } catch { continue }
    if (st.isSymbolicLink() || !st.isFile()) return refuse
    let real
    try { real = fs.realpathSync.native(f) } catch { return refuse }
    if (path.dirname(real) !== root) return refuse
  }
  if (!fs.existsSync(files[0])) return { ok: true, removed: 0 }
  const dv = new Devices(files[0])
  const ids = dv.removeAll()
  if (o && o.codes) dv.endCodes()
  if (ids.length && fs.existsSync(files[1])) {
    const push = new (require('./push').Push)(files[1])
    for (const id of ids) push.unsubscribe(id)
  }
  return { ok: true, removed: ids.length }
}

module.exports = { Devices, nameFor, kindFor, kindOfName, removeAllIn, CODE_MS, CODE_TRIES, TICKET_MS, TICKETS_OUT }

if (require.main === module) {
  const { DATA, PORT, PROXY_PORT, tailscaleAddresses } = require('./server')
  const devices = new Devices(path.join(DATA, 'devices.json'))
  const cmd = process.argv[2]
  if (cmd === 'remove-all') {
    let r
    try { r = removeAllIn(DATA, { codes: process.argv.includes('--codes') }) } catch (e) { r = { ok: false, error: 'The devices could not be removed: ' + ((e && e.message) || e) } }
    if (process.argv.includes('--json')) console.log(JSON.stringify(r))
    else console.log(r.ok ? (r.removed ? r.removed + (r.removed === 1 ? ' device was' : ' devices were') + ' removed.' : 'There were no devices to remove.') : r.error)
    process.exitCode = r.ok ? 0 : 1
  } else if (cmd === 'pair') {
    const c = devices.newCode()
    const tls = require('./https').status(PROXY_PORT)
    const where = tls.on ? tls.url : tailscaleAddresses().map((a) => 'http://' + a + ':' + PORT)[0] || 'http://127.0.0.1:' + PORT
    console.log('On the new device, open ' + where + ' and type this code:')
    console.log('')
    console.log('    ' + c.code.slice(0, 3) + ' ' + c.code.slice(3))
    console.log('')
    console.log('It works once, until ' + new Date(c.expiresAt).toLocaleTimeString() + '. The hub needs to be running.')
  } else if (cmd === 'list') {
    const list = devices.list()
    if (!list.length) console.log('No devices are signed in yet.')
    for (const d of list) console.log(d.name.padEnd(28) + ' last used ' + new Date(d.lastSeen).toLocaleString())
  } else {
    console.log('Usage: node src/devices.js pair | list | remove-all [--json]')
    process.exitCode = 1
  }
}
