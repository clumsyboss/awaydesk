const crypto = require('crypto')
const { newLabel, labelHash, LABEL_RE } = require('./pipe/identity')

const MAX_APPS = 8
const TICKET_MS = 60 * 1000
const MAX_TICKETS = 32
const MAX_DEVICE_TICKETS = 8
const MAX_COOKIES = 16
const APP_COOKIE = '__Host-awaydesk-app'
const keyOf = (v) => crypto.createHash('sha256').update(String(v)).digest('hex')
const SECRET_RE = /^[0-9a-f]{64}$/

class PipeApps {
  constructor(o) {
    this.o = o || {}
    this.client = () => null
    this.appsDomain = () => null
    this.live = new Map()
    this.pending = new Map()
    this.era = 0
    this.tickets = new Map()
    this.cookies = new Map()
    this.now = this.o.now || Date.now
  }

  ticket(device, port, name) {
    const n = String(name || '').toLowerCase()
    if (typeof device !== 'string' || !device || !this.has(n)) return null
    this.sweepTickets()
    const own = [...this.tickets].filter(([, t]) => t.device === device)
    for (let i = 0; i <= own.length - MAX_DEVICE_TICKETS; i++) this.tickets.delete(own[i][0])
    while (this.tickets.size >= MAX_TICKETS) this.tickets.delete(this.tickets.keys().next().value)
    const k = crypto.randomBytes(32).toString('hex')
    this.tickets.set(keyOf(k), { device, port, name: n, until: this.now() + TICKET_MS })
    return k
  }

  redeem(k, name) {
    if (typeof k !== 'string' || !SECRET_RE.test(k)) return null
    const h = keyOf(k)
    const t = this.tickets.get(h)
    if (!t) return null
    this.tickets.delete(h)
    if (t.until <= this.now() || t.name !== String(name || '').toLowerCase() || !this.has(t.name)) return null
    return { device: t.device, port: t.port, name: t.name }
  }

  cookie(who) {
    if (!who || !this.has(who.name)) return null
    for (const [k, c] of [...this.cookies]) if (c.name === who.name && c.device === who.device) this.cookies.delete(k)
    const mine = [...this.cookies.entries()].filter(([, c]) => c.name === who.name)
    for (let i = 0; i <= mine.length - MAX_COOKIES; i++) this.cookies.delete(mine[i][0])
    const v = crypto.randomBytes(32).toString('hex')
    this.cookies.set(keyOf(v), { device: who.device, port: who.port, name: who.name })
    return v
  }

  cookieFor(v, name) {
    if (typeof v !== 'string' || !SECRET_RE.test(v)) return null
    const c = this.cookies.get(keyOf(v))
    return c && c.name === String(name || '').toLowerCase() && this.has(c.name) ? c : null
  }

  forgetDevice(device) {
    for (const m of [this.tickets, this.cookies]) for (const [k, v] of [...m]) if (v.device === device) m.delete(k)
  }

  forgetName(name) {
    for (const m of [this.tickets, this.cookies]) for (const [k, v] of [...m]) if (v.name === name) m.delete(k)
  }

  sweepTickets() { for (const [k, t] of [...this.tickets]) if (t.until <= this.now()) this.tickets.delete(k) }

  relayLimit() {
    const c = this.client()
    return c && typeof c.appsLimit === 'function' ? c.appsLimit() : null
  }

  async add() {
    const hub = this.o.hubName ? this.o.hubName() : null
    if (!hub || hub.indexOf('.') < 1) return { ok: false, code: 'off' }
    const limit = this.relayLimit()
    if (limit === null) return { ok: false, code: 'offline' }
    if (!limit) return { ok: false, code: 'old-relay' }
    if (this.live.size + this.pending.size >= Math.min(MAX_APPS, limit)) return { ok: false, code: 'full' }
    const make = this.o.newLabel || newLabel
    const hubLabel = hub.slice(0, hub.indexOf('.'))
    const apps = this.appsDomain()
    const rest = apps ? '.' + hub.split('.')[1] + '.' + apps : hub.slice(hub.indexOf('.'))
    let label
    for (let i = 0; i < 5; i++) {
      const l = make()
      if (LABEL_RE.test(l) && l !== hubLabel && !this.has(l + rest) && !this.pending.has(l + rest)) { label = l; break }
    }
    if (!label) return { ok: false, code: 'unconfirmed' }
    const name = label + rest
    const era = this.era
    this.pending.set(name, labelHash(label))
    const ok = await this.client().setApps(this.hashes(true))
    const still = this.pending.delete(name)
    if (!still || era !== this.era) return { ok: false, code: 'gone' }
    if (!ok) {
      this.sync(false)
      return { ok: false, code: 'unconfirmed' }
    }
    this.live.set(name, labelHash(label))
    return { ok: true, name }
  }

  remove(name) {
    const n = String(name || '').toLowerCase()
    const was = this.live.delete(n) || this.pending.delete(n)
    if (!was) return false
    this.forgetName(n)
    if (this.o.onRemove) this.o.onRemove(n)
    this.sync(true)
    return true
  }

  keepUnder(rest) {
    let n = 0
    for (const name of [...this.live.keys(), ...this.pending.keys()]) if (!name.endsWith(rest) && this.remove(name)) n++
    return n
  }

  has(name) { return typeof name === 'string' && this.live.has(name.toLowerCase()) }

  list() { return [...this.live.keys()] }

  hashes(withPending) { return [...this.live.values()].concat(withPending ? [...this.pending.values()] : []) }

  forget() {
    this.era++
    const names = this.list()
    const had = names.length + this.pending.size
    this.live.clear()
    this.pending.clear()
    this.tickets.clear()
    this.cookies.clear()
    for (const n of names) if (this.o.onRemove) this.o.onRemove(n)
    if (had) this.sync(true)
  }

  over(limit) { if (this.o.onOver) this.o.onOver(limit) }

  sync(send) {
    const c = this.client()
    if (c) c.setApps(this.hashes(true), { send }).catch(() => {})
  }
}

function cookieValues(header, name) {
  const out = []
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) out.push(part.slice(i + 1).trim())
  }
  return out
}

module.exports = { PipeApps, MAX_APPS, APP_COOKIE, TICKET_MS, MAX_TICKETS, MAX_DEVICE_TICKETS, MAX_COOKIES, cookieValues }
