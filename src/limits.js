const fs = require('fs')
const path = require('path')

const MIN = 60 * 1000
const DAY = 24 * 3600 * 1000
const FRESH_MS = 15 * MIN
const SAME_WINDOW_MS = 5 * MIN
const EARLY_LEAD_MS = 3 * MIN
const DIRECT_MS = 3 * MIN
const KEEP_MS = 8 * DAY
const AFTER_RESET_MS = 60 * 1000
const SWITCHED = ['switching', 'sending', 'sent', 'continued', 'replied', 'trust', 'manual', 'moved', 'closed', 'failed']
const LIMIT_WORDS = { session: '5-hour limit', weekly: 'weekly limit', model: 'weekly model limit' }
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

function clockText(ms, now) {
  const d = new Date(ms)
  const t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s?([AP])M$/i, (m, x) => ' ' + x.toLowerCase() + 'm')
  return d.toDateString() === new Date(now || Date.now()).toDateString() ? t : d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + t
}

class Limits {
  constructor(opts) {
    const o = opts || {}
    this.switcher = o.switcher
    this.accounts = o.accounts
    this.notifier = o.notifier
    this.root = o.root
    this.file = o.file
    this.log = o.log || (() => {})
    this.now = o.now || Date.now
    this.checking = false
    this.stopCache = new Map()
    this.told = null
  }

  labelOf(name) { return this.accounts ? this.accounts.labelOf(name) : name }

  lib() { return this.switcher ? this.switcher.waitingLib() : null }

  acState(lib) {
    const ac = lib.autocontinue
    const file = typeof ac.statePath === 'function' ? ac.statePath(this.root) : path.join(this.root, 'autocontinue.json')
    let text
    try { text = fs.readFileSync(file, 'utf8') } catch (e) {
      if (e && e.code === 'ENOENT') return { stops: {}, early: {} }
      throw e
    }
    const j = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (!isObj(j)) throw new Error('autocontinue.json is not an object')
    return { stops: isObj(j.stops) ? j.stops : {}, early: isObj(j.early) ? j.early : {} }
  }

  stillStopped(lib, file) {
    if (typeof file !== 'string' || !file) return true
    let st
    try { st = fs.statSync(file) } catch { return true }
    const hit = this.stopCache.get(file)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.stopped
    let stopped = true
    try { stopped = !!lib.autocontinue.limitStop(file) } catch {  }
    this.stopCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, stopped })
    if (this.stopCache.size > 200) this.stopCache.delete(this.stopCache.keys().next().value)
    return stopped
  }

  waiting() {
    const lib = this.lib()
    if (!lib) return null
    const stops = this.acState(lib).stops
    const after = typeof lib.autocontinue.AFTER_RESET_MS === 'number' ? lib.autocontinue.AFTER_RESET_MS : AFTER_RESET_MS
    const out = []
    for (const [id, e] of Object.entries(stops)) {
      if (!isObj(e) || e.state !== 'waiting' || !(e.resetAt > 0) || typeof e.chat !== 'string') continue
      if (!this.stillStopped(lib, e.file)) continue
      out.push({
        id,
        chat: 'c:' + e.chat,
        sessionId: e.chat,
        title: String(e.title || 'A chat').slice(0, 80),
        account: e.account ? this.labelOf(e.account) : null,
        kind: LIMIT_WORDS[e.kind] ? e.kind : 'session',
        waitsFor: LIMIT_WORDS[e.kind] || LIMIT_WORDS.session,
        resetAt: e.resetAt,
        continueAt: e.resetAt + after,
        to: e.to ? this.labelOf(e.to) : null,
        roomOn: typeof (e.to || e.account) === 'string' ? (e.to || e.account) : null,
        pinned: !!e.pinned,
      })
    }
    return out.sort((a, b) => a.resetAt - b.resetAt)
  }

  readState() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (isObj(j)) return { v: 1, started: j.started || 0, windows: isObj(j.windows) ? j.windows : {}, events: isObj(j.events) ? j.events : {} }
    } catch {  }
    const t = this.told
    return t ? { v: 1, started: t.started, windows: Object.assign({}, t.windows), events: Object.assign({}, t.events) } : { v: 1, started: 0, windows: {}, events: {} }
  }

  writeState(s) {
    this.told = s
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  collect(accounts, state, now) {
    const news = []
    for (const a of accounts || []) {
      const label = a.label || this.labelOf(a.name)
      for (const key of ['session', 'weekly']) {
        const l = a[key]
        const at = l && l.resetsAt ? Date.parse(l.resetsAt) : NaN
        if (!l || !Number.isFinite(at) || at <= now || typeof l.percent !== 'number') continue
        const words = LIMIT_WORDS[key]
        const reset = clockText(at, now)
        const marks = l.percent >= 100 ? ['ninety', 'out'] : l.percent >= 90 ? ['ninety'] : []
        for (const level of marks) {
          const k = [a.name, key, level].join('|')
          const seen = state.windows[k]
          if (seen && Math.abs(seen.resetsAt - at) <= SAME_WINDOW_MS) continue
          const item = { key: k, kind: 'window', record: { resetsAt: at, at: now } }
          if (level === 'ninety' && l.percent >= 100) { news.push(Object.assign(item, { silent: true })); continue }
          news.push(Object.assign(item, level === 'out'
            ? { title: label + ' is out until ' + reset, body: 'Its ' + words + ' is used up.', urgent: true }
            : { title: label + ' is at 90% of its ' + words, body: 'Resets ' + reset + '.' },
          { tag: 'limit:' + a.name + ':' + key + ':' + level, url: '/#accounts=' + encodeURIComponent(a.name) }))
        }
      }
    }
    const ac = this.lib()
    let acs = { stops: {}, early: {} }
    let known = true
    if (ac) { try { acs = this.acState(ac) } catch (e) { known = false; this.log('auto-continue state: ' + (e && e.message)) } }
    if (!known) return news
    const stops = acs.stops
    const liveLog = this.accounts ? (this.accounts.registry().liveLog || []) : []
    const used = new Set()
    for (let i = 1; i < liveLog.length; i++) {
      const e = liveLog[i]
      if (!isObj(e) || typeof e.name !== 'string' || !(e.at > 0) || !isObj(liveLog[i - 1])) continue
      const from = liveLog[i - 1].name
      const why = this.switchReason(e, from, stops, acs.early, used)
      if (now - e.at > FRESH_MS) continue
      const k = 'switch|' + e.at
      if (state.events[k]) continue
      if (!why) { news.push({ key: k, kind: 'event', record: now, silent: true }); continue }
      const body = why.kind === 'early'
        ? this.labelOf(from) + ' was close to its limit. Work carries on from the next message.'
        : '"' + why.title + '" stopped at its ' + LIMIT_WORDS[why.limit] + ' and carries on there.'
      news.push({ key: k, kind: 'event', record: now,
        title: why.kind === 'early' ? 'Auto-continue switched to ' + this.labelOf(e.name) + ' early' : 'Auto-continue switched to ' + this.labelOf(e.name) + ': ' + this.labelOf(from) + ' hit its limit',
        body, tag: 'limit:switch:' + e.at, url: '/#accounts=' + encodeURIComponent(e.name) })
    }
    for (const [id, e] of Object.entries(stops)) {
      if (!isObj(e) || e.state !== 'waiting' || !(e.resetAt > 0)) continue
      const k = 'wait|' + id + '|' + e.resetAt
      if (state.events[k]) continue
      if (ac && !this.stillStopped(ac, e.file)) continue
      const title = String(e.title || 'A chat').slice(0, 60)
      const reset = clockText(e.resetAt, now)
      const wait = e.to
        ? { title: '"' + title + '" waits for ' + this.labelOf(e.to) + ' to have room at ' + reset, body: 'Then it continues on ' + this.labelOf(e.to) + '.' }
        : { title: '"' + title + '" waits for ' + (e.account ? this.labelOf(e.account) + "'s" : 'the') + ' reset at ' + reset, body: 'It continues by itself a minute after.' }
      news.push(Object.assign({ key: k, kind: 'event', record: now, tag: 'limit:wait:' + id, url: '/#waiting' }, wait))
    }
    return news
  }

  switchReason(entry, from, stops, early, used) {
    used = used || new Set()
    const cands = []
    for (const [id, e] of Object.entries(stops)) {
      if (!isObj(e) || e.to !== entry.name || !SWITCHED.includes(e.state) || !(e.at > 0) || used.has('stop|' + id)) continue
      if (e.account && e.account !== from) continue
      if (e.at > entry.at + 10000 || entry.at - e.at > DAY + 10 * MIN) continue
      const direct = entry.at - e.at <= DIRECT_MS
      const afterWait = e.resetAt > 0 && entry.at >= e.resetAt - 10000
      if (!direct && !afterWait) continue
      cands.push([id, e])
    }
    if (cands.length) {
      let best = cands[0][1]
      for (const [id, e] of cands) { used.add('stop|' + id); if (e.at > best.at) best = e }
      return { kind: 'limit', limit: LIMIT_WORDS[best.kind] ? best.kind : 'session', title: String(best.title || 'A chat').slice(0, 60) }
    }
    if (isObj(early) && early.lastAt > 0 && !used.has('early|' + early.lastAt) && entry.at >= early.lastAt - 10000 && entry.at - early.lastAt <= EARLY_LEAD_MS && isObj(early.handled)) {
      const key = Object.keys(early.handled).find((x) => early.handled[x] === early.lastAt)
      const was = key ? key.slice(0, key.lastIndexOf('@')) : ''
      if (was && was === from && entry.name !== from) { used.add('early|' + early.lastAt); return { kind: 'early' } }
    }
    return null
  }

  async check(accounts) {
    if (this.checking || !Array.isArray(accounts)) return []
    this.checking = true
    try {
      const now = this.now()
      const state = this.readState()
      const priming = !state.started
      const told = []
      for (const n of this.collect(accounts, state, now)) {
        let done = true
        if (!n.silent && !priming) {
          let r
          try { r = await this.notifier.news('limits', { title: n.title, body: n.body, tag: n.tag, url: n.url }, { urgent: !!n.urgent }) } catch (e) { this.log('limit news: ' + (e && e.message)); r = { meant: 1, delivered: 0 } }
          done = !(r.meant > 0 && r.delivered === 0)
          if (r.delivered) told.push({ key: n.key, title: n.title, body: n.body, tag: n.tag, url: n.url })
        }
        if (done) {
          if (n.kind === 'window') state.windows[n.key] = n.record
          else state.events[n.key] = n.record
        }
      }
      if (priming) state.started = now
      this.writeState(prune(state, now))
      return told
    } finally {
      this.checking = false
    }
  }
}

const safe = (fn) => { try { return fn() } catch { return null } }

function prune(s, now) {
  const windows = {}
  const events = {}
  for (const [k, v] of Object.entries(s.windows)) if (isObj(v) && now - (v.at || 0) < KEEP_MS) windows[k] = v
  for (const [k, v] of Object.entries(s.events)) if (typeof v === 'number' && now - v < KEEP_MS) events[k] = v
  return { v: 1, started: s.started, windows, events }
}

module.exports = { Limits, clockText, LIMIT_WORDS }
