const MINUTE = 60 * 1000

const LIMITS = {
  connectionsAtOnce: 64,
  waitingAtOnce: 16,
  waitingPerAddress: 8,
  waitingRequests: 20,
  waitingLifeMs: 30 * 1000,
  newConnections: { max: 30, ms: MINUTE },
  newConnections48: { max: 120, ms: MINUTE },
  unsigned: { max: 60, ms: MINUTE },
  pairPerAddress: { max: 10, ms: 10 * MINUTE },
  ticketsPerAddress: { max: 10, ms: 10 * MINUTE },
  resumePerAddress: { max: 10, ms: 10 * MINUTE },
  pairTotal: { max: 30, ms: 60 * MINUTE },
  pairPauseMs: 15 * MINUTE,
  pairNoticeMs: 24 * 60 * MINUTE,
  failedUpgrades: { max: 20, ms: MINUTE },
  headersMs: 15 * 1000,
  requestMs: 60 * 1000,
}

function addressKey(address) {
  const a = String(address || '').toLowerCase()
  if (!a.includes(':')) return a
  const v4 = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a)
  if (v4) return v4[1]
  let s = a.replace(/%.*$/, '')
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (dotted) s = s.slice(0, dotted.index) + ((+dotted[1] << 8) | +dotted[2]).toString(16) + ':' + ((+dotted[3] << 8) | +dotted[4]).toString(16)
  const halves = s.split('::')
  if (halves.length > 2) return a
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  const groups = head.concat(Array(Math.max(0, fill)).fill('0'), tail)
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return a
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':') + '::/64'
}

function net48(key) {
  const m = /^([0-9a-f]{1,4}:[0-9a-f]{1,4}:[0-9a-f]{1,4}):[0-9a-f]{1,4}::\/64$/.exec(key)
  return m ? m[1] + '::/48' : null
}

class Window {
  constructor(max, ms, now) {
    this.max = max
    this.ms = ms
    this.now = now
    this.hits = new Map()
  }

  recent(key) {
    const since = this.now() - this.ms
    const list = (this.hits.get(key) || []).filter((t) => t > since)
    if (list.length) this.hits.set(key, list); else this.hits.delete(key)
    return list
  }

  full(key) { return this.recent(key).length >= this.max }

  take(key) {
    const list = this.recent(key)
    if (list.length >= this.max) return false
    list.push(this.now())
    this.hits.set(key, list)
    if (this.hits.size > 10000) this.sweep()
    return true
  }

  add(key) {
    const list = this.recent(key)
    list.push(this.now())
    this.hits.set(key, list)
    if (this.hits.size > 10000) this.sweep()
  }

  sweep() { for (const k of [...this.hits.keys()]) this.recent(k) }
}

class Door {
  constructor(opts) {
    const o = opts || {}
    this.now = o.now || Date.now
    this.limits = Object.assign({}, LIMITS, o.limits || {})
    const w = (l) => new Window(l.max, l.ms, this.now)
    this.newConns = w(this.limits.newConnections)
    this.newConns48 = w(this.limits.newConnections48)
    this.unsigned = w(this.limits.unsigned)
    this.pairAddr = w(this.limits.pairPerAddress)
    this.ticketAddr = w(this.limits.ticketsPerAddress)
    this.resumeAddr = w(this.limits.resumePerAddress)
    this.pairAll = w(this.limits.pairTotal)
    this.upgrades = w(this.limits.failedUpgrades)
    this.signed = new Map()
    this.waiting = new Map()
    this.pausedUntil = 0
    this.pauseToldAt = -Infinity
  }

  get open() { return this.signed.size + this.waiting.size }

  waitingFrom(key) { let n = 0; for (const k of this.waiting.values()) if (k === key) n++; return n }

  waitingRoom() { return Math.max(0, Math.min(this.limits.waitingAtOnce, this.limits.connectionsAtOnce - this.signed.size)) }

  connect(address, conn) {
    const key = addressKey(address)
    const c = conn || {}
    if (this.waitingRoom() === 0) return false
    let mine = false
    for (const k of this.signed.values()) if (k === key) { mine = true; break }
    const net = mine ? null : net48(key)
    if (net && this.newConns48.full(net)) return false
    if (!this.newConns.take(key)) return false
    if (net) this.newConns48.take(net)
    if (this.waitingFrom(key) >= this.limits.waitingPerAddress) this.closeOldest((k) => k === key)
    else if (this.waiting.size >= this.waitingRoom()) this.closeOldest(() => true)
    this.waiting.set(c, key)
    return true
  }

  closeOldest(match) {
    for (const [conn, k] of this.waiting) {
      if (!match(k)) continue
      this.waiting.delete(conn)
      if (typeof conn.destroy === 'function') conn.destroy()
      return
    }
  }

  signedIn(conn) {
    if (this.signed.has(conn)) return true
    if (!this.waiting.has(conn) || this.signed.size >= this.limits.connectionsAtOnce - this.limits.waitingAtOnce) return false
    const key = this.waiting.get(conn)
    this.waiting.delete(conn)
    this.signed.set(conn, key)
    return true
  }

  isSignedIn(conn) { return this.signed.has(conn) }

  has(conn) { return this.waiting.has(conn) || this.signed.has(conn) }

  closed(conn) { this.waiting.delete(conn); this.signed.delete(conn) }

  unsignedRequest(address) { return this.unsigned.take(addressKey(address)) }

  pairFailed(address, onPause) {
    const key = addressKey(address)
    if (this.now() < this.pausedUntil) return 'paused'
    if (this.pairAddr.full(key)) return 'address'
    if (!this.pairAll.take('*')) {
      this.pausedUntil = this.now() + this.limits.pairPauseMs
      this.pairAll.hits.delete('*')
      const tell = this.now() - this.pauseToldAt >= this.limits.pairNoticeMs
      if (tell) this.pauseToldAt = this.now()
      if (onPause) onPause(tell)
      return 'paused'
    }
    this.pairAddr.take(key)
    return 'ok'
  }

  pairPaused() { return this.now() < this.pausedUntil }

  ticketFailed(address) { return this.ticketAddr.take(addressKey(address)) }

  resumeFailed(address) { return this.resumeAddr.take(addressKey(address)) }

  upgradesAllowed(address) { return !this.upgrades.full(addressKey(address)) }

  upgradeFailed(address) { this.upgrades.add(addressKey(address)) }
}

module.exports = { Door, Window, LIMITS, addressKey, net48 }
