const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const { clockText } = require('./limits')

const CATCH_UP_MS = 30 * 60 * 1000
const BUSY_MS = 2 * 60 * 60 * 1000
const AHEAD_MS = 14 * 24 * 60 * 60 * 1000
const SOON_MS = 5 * 1000
const KEEP_MS = 7 * 24 * 60 * 60 * 1000
const GAP_MS = 60 * 1000
const CLOSED_TICKS = 2
const MAX_PER_CHAT = 20
const MAX_ALL = 200
const MAX_TEXT = 20000
const RETRY_MS = [250, 1000, 4000, 15000, 60000]
const MAYBE_WHY = 'It may have arrived: look in the chat before sending it again.'
const STATES = ['waiting', 'sending', 'sent', 'missed', 'failed']
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const pending = (x) => x.status === 'waiting' || x.status === 'sending'
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {  } }
const heldOpen = (e) => !!e && (e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'EACCES')

class Schedules {
  constructor({ file, resolve, tell, onChange, log, now }) {
    this.file = file
    this.resolve = resolve
    this.tell = tell || (() => {})
    this.onChange = onChange || (() => {})
    this.log = log || (() => {})
    this.now = now || Date.now
    this.items = []
    this.sending = new Set()
    this.inflight = new Set()
    this.closedSeen = new Map()
    this.ticking = false
    this.timer = null
    this.owner = false
    this.unreadable = false
    this.dirty = false
    this.retry = null
    this.retries = 0
    this.lastLook = null
    this.gapFrom = null
    this.news = []
  }

  load() {
    let items = []
    for (let tries = 1; ; tries++) {
      try {
        const j = JSON.parse(fs.readFileSync(this.file, 'utf8'))
        items = Array.isArray(j && j.items) ? j.items.filter((x) => isObj(x) && typeof x.id === 'string' && STATES.includes(x.status) && x.at > 0 && typeof x.sessionId === 'string') : []
        this.unreadable = false
        break
      } catch (e) {
        if (heldOpen(e) && tries < 5) { sleepSync(50 * tries); continue }
        if (e && e.code !== 'ENOENT') { this.unreadable = true; this.log('schedules: the file could not be read (' + (e.code || e.message) + ')') }
        break
      }
    }
    this.items = items.map((x) => ({
      id: x.id, sessionId: x.sessionId, title: String(x.title || 'A chat').slice(0, 80), source: x.source || null, folder: typeof x.folder === 'string' ? x.folder.slice(0, 200) : null,
      at: x.at, text: String(x.text || '').slice(0, MAX_TEXT), files: Array.isArray(x.files) ? x.files.filter((f) => typeof f === 'string').slice(0, 10) : [],
      kind: x.kind === 'reset' ? 'reset' : 'time', status: x.status, why: x.why || null, maybe: x.maybe === true,
      createdAt: x.createdAt || 0, doneAt: x.doneAt || null, busyAt: x.busyAt > 0 ? x.busyAt : null,
    }))
    const now = this.now()
    let changed = false
    this.news = []
    for (const it of this.items) {
      if (it.status === 'sending') {
        it.status = 'failed'
        it.maybe = true
        it.doneAt = now
        it.why = 'The hub stopped while sending this, so it may or may not have arrived. Look in the chat before sending it again.'
        this.news.push(it)
        changed = true
      }
    }
    if (this.prune(now)) changed = true
    if (changed) this.save()
    if (this.owner) this.tellNews()
  }

  begin(ms) {
    if (this.owner) return
    this.owner = true
    if (this.unreadable) {
      try { fs.renameSync(this.file, this.file + '.unreadable-' + this.now()); this.log('schedules: the unreadable file was kept aside') } catch {  }
      this.unreadable = false
    }
    if (this.dirty) this.save()
    this.tellNews()
    if (ms !== 0) { this.timer = setInterval(() => { this.tick().catch((e) => this.log('schedules: ' + (e && e.message))) }, ms || 2000); this.timer.unref && this.timer.unref() }
  }

  tellNews() {
    const news = this.news
    this.news = []
    for (const it of news) { try { this.tell(it) } catch (e) { this.log('schedules: ' + (e && e.message)) } }
  }

  writeFile(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.' + process.pid + '.tmp'
    try {
      const fd = fs.openSync(tmp, 'w', 0o600)
      try { fs.writeSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      for (let tries = 1; ; tries++) {
        try { fs.renameSync(tmp, this.file); break } catch (e) { if (!heldOpen(e) || tries >= 4) throw e; sleepSync(20 * tries) }
      }
    } catch (e) {
      try { fs.unlinkSync(tmp) } catch {  }
      throw e
    }
    try { const d = fs.openSync(path.dirname(this.file), 'r'); try { fs.fsyncSync(d) } finally { fs.closeSync(d) } } catch {  }
  }

  save() {
    this.dirty = true
    if (!this.owner) return false
    const items = this.items.map((x) => ({ id: x.id, sessionId: x.sessionId, title: x.title, source: x.source, folder: x.folder, at: x.at, text: x.text, files: x.files,
      kind: x.kind, status: x.status, why: x.why, maybe: x.maybe || undefined, createdAt: x.createdAt, doneAt: x.doneAt, busyAt: x.busyAt || undefined }))
    try {
      this.writeFile(JSON.stringify({ v: 1, items }, null, 2))
    } catch (e) {
      const wait = RETRY_MS[Math.min(this.retries, RETRY_MS.length - 1)]
      this.retries++
      this.log('schedules: couldn’t write the file (' + ((e && (e.code || e.message)) || e) + '), trying again in ' + Math.round(wait / 1000 * 10) / 10 + ' s')
      if (!this.retry) {
        this.retry = setTimeout(() => { this.retry = null; if (this.dirty) this.save() }, wait)
        this.retry.unref && this.retry.unref()
      }
      return false
    }
    this.dirty = false
    if (this.retries) this.log('schedules: the file was written again')
    this.retries = 0
    if (this.retry) { clearTimeout(this.retry); this.retry = null }
    return true
  }

  prune(now) {
    const before = this.items.length
    this.items = this.items.filter((x) => pending(x) || now - (x.doneAt || x.at) < KEEP_MS)
    return this.items.length !== before
  }

  changed() { try { this.onChange() } catch (e) { this.log('schedules: ' + (e && e.message)) } }

  list() { return this.items.slice().sort((a, b) => a.at - b.at) }

  get(id) { return this.items.find((x) => x.id === id) || null }

  forChat(sessionId) { return this.items.filter((x) => x.sessionId === sessionId) }

  timeProblem(at) {
    const now = this.now()
    if (!Number.isFinite(at)) return 'Pick a time to send it.'
    if (at < now + SOON_MS) return 'That time has already passed. Pick a time ahead.'
    if (at > now + AHEAD_MS) return 'That is too far ahead. Pick a time within the next two weeks.'
    return null
  }

  add(o) {
    const text = String(o.text || '').trim()
    const files = Array.isArray(o.files) ? o.files.slice(0, 10) : []
    if (!text && !files.length) return { ok: false, text: 'There is nothing to send. Type a message first.' }
    if (text.length > MAX_TEXT) return { ok: false, text: 'The message is too long to schedule.' }
    const bad = this.timeProblem(o.at)
    if (bad) return { ok: false, text: bad }
    if (this.items.filter(pending).length >= MAX_ALL || this.forChat(o.sessionId).filter((x) => x.status === 'waiting').length >= MAX_PER_CHAT) {
      return { ok: false, text: 'There are too many scheduled messages. Cancel some first.' }
    }
    const item = { id: crypto.randomUUID(), sessionId: o.sessionId, title: String(o.title || 'A chat').slice(0, 80), source: o.source || null, folder: typeof o.folder === 'string' ? o.folder.slice(0, 200) : null,
      at: Math.round(o.at), text, files, kind: o.kind === 'reset' ? 'reset' : 'time', status: 'waiting', why: null, maybe: false, createdAt: this.now(), doneAt: null, busyAt: null }
    this.items.push(item)
    this.save()
    this.changed()
    return { ok: true, item }
  }

  edit(id, o) {
    const it = this.get(id)
    if (!it) return { ok: false, text: 'That scheduled message isn’t there any more.' }
    if (it.status !== 'waiting') return { ok: false, text: it.status === 'sending' ? 'It is being sent right now.' : 'It has already been dealt with, so it can’t be changed.' }
    const patch = {}
    if (o.at !== undefined) {
      const bad = this.timeProblem(o.at)
      if (bad) return { ok: false, text: bad }
      patch.at = Math.round(o.at)
      patch.kind = o.kind === 'reset' ? 'reset' : 'time'
    }
    if (o.text !== undefined) {
      const text = String(o.text).trim()
      if (!text && !it.files.length) return { ok: false, text: 'There is nothing to send. Type a message first.' }
      if (text.length > (o.maxText || MAX_TEXT)) return { ok: false, text: 'The message is too long to schedule.' }
      patch.text = text
    }
    Object.assign(it, patch)
    if (patch.at !== undefined) { it.busyAt = null; this.closedSeen.delete(it.id) }
    this.save()
    this.changed()
    return { ok: true, item: it }
  }

  remove(id) {
    const it = this.get(id)
    if (!it) return { ok: false, text: 'That scheduled message isn’t there any more.' }
    if (it.status === 'sending') return { ok: false, text: 'It is being sent right now.' }
    this.items = this.items.filter((x) => x !== it)
    this.closedSeen.delete(id)
    this.save()
    this.changed()
    return { ok: true, item: it }
  }

  start(ms) {
    this.load()
    this.begin(ms)
  }

  stop() { clearInterval(this.timer); this.timer = null; if (this.retry) { clearTimeout(this.retry); this.retry = null } }

  async idle() { while (this.inflight.size) await Promise.all([...this.inflight]) }

  finish(it, status, why, maybe) {
    it.status = status
    it.why = why || null
    it.maybe = !!maybe
    it.doneAt = this.now()
    this.closedSeen.delete(it.id)
    this.save()
    this.changed()
    this.log('a scheduled message to "' + it.title + '": ' + status + (maybe ? ', may have arrived' : '') + (why ? ' (' + why + ')' : ''))
    try { this.tell(it) } catch (e) { this.log('schedules: ' + (e && e.message)) }
  }

  async tick() {
    const now = this.now()
    if (this.lastLook !== null && now - this.lastLook > GAP_MS && this.gapFrom === null) this.gapFrom = this.lastLook
    if (this.owner) this.lastLook = now
    if (this.ticking || !this.owner) return
    this.ticking = true
    try {
      const first = this.looked !== true
      this.looked = true
      const gapFrom = first ? -Infinity : this.gapFrom
      this.gapFrom = null
      if (this.prune(now)) { this.save(); this.changed() }
      const due = this.items.filter((x) => x.status === 'waiting' && x.at <= now).sort((a, b) => a.at - b.at)
      const looked = new Set()
      for (const it of due) {
        const late = now - it.at
        if (gapFrom !== null && now - Math.max(it.at, gapFrom) > CATCH_UP_MS) {
          const off = first ? 'the hub wasn’t running then' : 'the PC was asleep or the hub had stopped then'
          this.finish(it, 'missed', 'It was due at ' + clockText(it.at, now) + (it.busyAt ? ' and was waiting for the chat to be free' : '') + ', but ' + off +
            ', and it was more than 30 minutes late when the hub was back, so it wasn’t sent.')
          continue
        }
        if (late >= BUSY_MS) {
          this.finish(it, 'missed', 'The chat stayed busy for 2 hours after ' + clockText(it.at, now) + ', so it wasn’t sent.')
          continue
        }
        if (this.sending.has(it.sessionId) || looked.has(it.sessionId)) { if (!it.busyAt) it.busyAt = now; continue }
        let t
        try { t = await this.resolve(it) } catch (e) { t = { state: 'refused', why: 'Couldn’t reach the chat: ' + ((e && e.message) || e) } }
        if (this.items.indexOf(it) < 0 || it.status !== 'waiting' || it.at > now) continue
        if (!t || t.state === 'busy') {
          if (!it.busyAt) it.busyAt = now
          this.closedSeen.delete(it.id)
          continue
        }
        if (t.state === 'closed') {
          const n = (this.closedSeen.get(it.id) || 0) + 1
          this.closedSeen.set(it.id, n)
          if (n >= CLOSED_TICKS) this.finish(it, 'failed', t.why || 'The chat isn’t open any more, so nothing was sent.')
          continue
        }
        if (t.state === 'refused') { this.finish(it, 'failed', t.why); continue }
        looked.add(it.sessionId)
        it.status = 'sending'
        if (!this.save()) { it.status = 'waiting'; continue }
        this.changed()
        this.sending.add(it.sessionId)
        const run = (async () => {
          let r
          try { r = await t.send() } catch (e) { r = { ok: false, reason: (e && e.message) || String(e) } }
          this.sending.delete(it.sessionId)
          if (r && r.ok) this.finish(it, 'sent')
          else if (r && r.again) {
            it.status = 'waiting'
            if (!it.busyAt) it.busyAt = this.now()
            this.save()
            this.changed()
          } else if (r && r.maybe) this.finish(it, 'failed', 'The chat was handed the message, but no answer came back' + (r.reason ? ' (' + r.reason + ')' : '') + '. ' + MAYBE_WHY, true)
          else this.finish(it, 'failed', 'It couldn’t be sent: ' + ((r && r.reason) || 'the chat didn’t take it') + '.')
        })()
        this.inflight.add(run)
        run.catch((e) => this.log('schedules: ' + (e && e.message))).finally(() => this.inflight.delete(run))
      }
    } finally {
      this.ticking = false
    }
  }
}

module.exports = { Schedules, CATCH_UP_MS, BUSY_MS, AHEAD_MS, SOON_MS, KEEP_MS, GAP_MS, MAX_TEXT, MAYBE_WHY }
