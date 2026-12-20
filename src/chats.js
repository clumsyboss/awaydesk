const fs = require('fs')
const os = require('os')
const path = require('path')

const { toolEvent, toolResult } = require('./results')
const inbox = require('./inbox')
const { fromNote } = require('./uploads')
const { validName } = require('./accounts')

const TAIL_BYTES = 2 * 1024 * 1024
const MAX_PLACES = 4000
const MAX_OPEN_EVENTS = 400
const TOOL_LOOK_BYTES = 1024 * 1024
const TITLE_BYTES = 256 * 1024
const HEAD_BYTES = 64 * 1024
const MISS_RETRY_MS = 30 * 1000
const RECENT_DAYS = 14
const RECENT_MAX = 30
const PIN_ID = /^[A-Za-z0-9-]{8,64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const clip = (s, n) => {
  const t = String(s == null ? '' : s)
  if (t.length <= n) return t
  let end = n - 1
  const c = t.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end--
  return t.slice(0, end) + '…'
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

function readSlice(file, start, length) {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    const n = fs.readSync(fd, buf, 0, length, start)
    return buf.toString('utf8', 0, n)
  } finally { fs.closeSync(fd) }
}

function readBuffer(file, start, length) {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    const n = fs.readSync(fd, buf, 0, length, start)
    return n < length ? buf.subarray(0, n) : buf
  } finally { fs.closeSync(fd) }
}

function records(text) {
  const out = []
  for (const l of text.split('\n')) {
    if (!l || l[0] !== '{') continue
    try { out.push(JSON.parse(l)) } catch {  }
  }
  return out
}

function sameInput(a, b) {
  if (!isObj(a) || !isObj(b)) return false
  if (JSON.stringify(a) === JSON.stringify(b)) return true
  if (typeof a.command === 'string') return a.command === b.command
  if (typeof a.file_path === 'string') return a.file_path === b.file_path && a.old_string === b.old_string && a.content === b.content
  return false
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n')
}

function userEvent(text, extra, full) {
  const said = fromNote(text)
  const e = Object.assign({ kind: 'user', text: full ? said.text : clip(said.text, 20000) }, extra || {})
  if (said.attachments.length) e.attachments = said.attachments
  return e
}

function peerEvent(origin, full) {
  let mine = inbox.textOf(origin.body)
  if (mine === null && inbox.isSender(origin.name)) mine = String(origin.body || '').trim()
  if (mine !== null) return userEvent(mine, { via: 'phone' }, full)
  if (origin.handback) return { kind: 'line', text: 'An agent reported back' }
  return { kind: 'line', text: 'Message from ' + (origin.name || 'another session') + ': ' + clip(origin.body, 300) }
}

function toEvents(r, opts) {
  if (!isObj(r) || (r.isSidechain && !(opts && opts.agent))) return []
  const out = []
  if (r.type === 'attachment') {
    const a = r.attachment
    if (!isObj(a) || a.type !== 'queued_command' || !isObj(a.origin)) return out
    if (a.origin.kind === 'peer') out.push(peerEvent(a.origin, opts && opts.full))
    else if (a.origin.kind === 'human') return toEvents({ type: 'user', message: { content: a.prompt } }, opts)
    return out
  }
  if (r.type === 'user') {
    const c = r.message && r.message.content
    if (r.isMeta) {
      if (r.origin && r.origin.kind === 'peer') out.push(peerEvent(r.origin, opts && opts.full))
      return out
    }
    const t = textOf(c).trim()
    if (t) {
      if (t.startsWith('<task-notification>')) out.push({ kind: 'line', text: 'A background agent reported back' })
      else if (t.startsWith('<command-name>')) {
        const m = /<command-name>([^<]*)<\/command-name>/.exec(t)
        out.push({ kind: 'line', text: 'Ran ' + (m ? m[1] : 'a command') })
      } else if (t.startsWith('<local-command-stdout>') || t.startsWith('<local-command-caveat>')) {  }
      else if (t.startsWith('[Request interrupted')) out.push({ kind: 'line', text: 'Interrupted' })
      else out.push(userEvent(t, undefined, opts && opts.full))
    }
    if (Array.isArray(c)) {
      const fromPhone = out.some((e) => e.kind === 'user' && e.attachments)
      const pics = c.filter((x) => x && x.type === 'image').length
      if (!fromPhone && pics) {
        if (typeof r.uuid !== 'string') out.push({ kind: 'line', text: 'An image was attached' })
        else {
          const said = out.find((e) => e.kind === 'user') || out[out.push({ kind: 'user', text: '' }) - 1]
          said.images = pics
          said.msg = r.uuid
        }
      }
      const only = c.filter((x) => x && x.type === 'tool_result').length === 1
      for (const x of c) {
        if (x && x.type === 'tool_result') out.push(toolResult(x.tool_use_id, x.is_error, x.content, only ? r.toolUseResult : undefined))
      }
    }
    return out
  }
  if (r.type === 'assistant') {
    const m = r.message || {}
    if (r.isApiErrorMessage) { out.push({ kind: 'error', text: clip(textOf(m.content), 400) }); return out }
    if (m.model === '<synthetic>') return out
    const full = !!(opts && opts.full)
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b.type === 'text' && b.text && b.text.trim()) out.push({ kind: 'assistant', text: full ? b.text : clip(b.text, 40000) })
      else if (b.type === 'tool_use' && b.name === 'SubagentHandback' && b.input && typeof b.input.message === 'string') out.push({ kind: 'assistant', text: full ? b.input.message : clip(b.input.message, 40000) })
      else if (b.type === 'thinking' && b.thinking && b.thinking.trim()) out.push({ kind: 'thinking', text: clip(b.thinking, 20000) })
      else if (b.type === 'tool_use') out.push(toolEvent(b))
    }
    return out
  }
  if (r.type === 'system' && r.subtype === 'compact_boundary') out.push({ kind: 'line', text: 'The conversation was compacted' })
  return out
}

const BIG_LINE = 256 * 1024
const BIG_STRING = 16 * 1024
const PAGE = { msgs: 150, events: 600, bytes: 64 * 1024 * 1024, ms: 300, send: 640 * 1024, chunk: 1024 * 1024, lineMax: 32 * 1024 * 1024 }
const QUOTE = Buffer.from('"')

function shrinkLine(buf, from, to, max) {
  const parts = []
  let pos = from
  let copied = from
  for (;;) {
    const open = buf.indexOf(34, pos)
    if (open < 0 || open >= to) break
    let close = open + 1
    for (;;) {
      close = buf.indexOf(34, close)
      if (close < 0 || close >= to) { close = -1; break }
      let k = close - 1
      while (buf[k] === 92) k--
      if ((close - 1 - k) % 2 === 0) break
      close++
    }
    if (close < 0) break
    if (close - open - 1 > max) {
      let cut = open + 1 + max
      while (cut > open + 1 && (buf[cut] & 0xc0) === 0x80) cut--
      for (let i = open + 1; i < cut;) {
        if (buf[i] !== 92) { i++; continue }
        const len = buf[i + 1] === 117 ? 6 : 2
        if (i + len > cut) { cut = i; break }
        i += len
      }
      parts.push(buf.subarray(copied, cut), QUOTE)
      copied = close + 1
    }
    pos = close + 1
  }
  parts.push(buf.subarray(copied, to))
  return Buffer.concat(parts)
}

function lineRecord(buf, from, to) {
  while (to > from && (buf[to - 1] === 13 || buf[to - 1] === 32)) to--
  if (to <= from || buf[from] !== 123) return null
  try {
    if (to - from <= BIG_LINE) return JSON.parse(buf.toString('utf8', from, to))
    const r = JSON.parse(shrinkLine(buf, from, to, BIG_STRING).toString('utf8'))
    if (isObj(r)) Object.defineProperty(r, 'cut', { value: true })
    return r
  } catch { return null }
}

function markCut(evs) {
  for (const e of evs) if (e.kind === 'tool-result' && e.text !== undefined) { delete e.lines; e.more = true }
  return evs
}

async function readAt(fh, start, length) {
  const buf = Buffer.alloc(length)
  let got = 0
  while (got < length) {
    const { bytesRead } = await fh.read(buf, got, length - got, start + got)
    if (!bytesRead) break
    got += bytesRead
  }
  return got < length ? buf.subarray(0, got) : buf
}

async function* linesBack(fh, hi, o) {
  let carry = []
  let carryLen = 0
  let skip = false
  let dropping = !!o.dropTail
  if (!dropping) yield { end: hi }
  const take = (part, start) => {
    const out = { line: skip ? null : carryLen ? Buffer.concat([part].concat(carry)) : part, start }
    carry = []
    carryLen = 0
    skip = false
    return out
  }
  while (hi > 0) {
    const lo = Math.max(0, hi - o.chunk)
    const buf = await readAt(fh, lo, hi - lo)
    let stop = buf.length
    for (;;) {
      const nl = stop > 0 ? buf.lastIndexOf(10, stop - 1) : -1
      if (nl < 0) {
        const part = buf.subarray(0, stop)
        if (dropping) { if (lo === 0) yield { end: 0 } }
        else if (lo === 0) yield take(part, 0)
        else if (!skip) {
          if (carryLen + part.length > o.lineMax) { skip = true; carry = []; carryLen = 0 } else { carry.unshift(part); carryLen += part.length }
        }
        break
      }
      if (dropping) { dropping = false; carry = []; carryLen = 0; skip = false; yield { end: lo + nl + 1 } }
      else yield take(buf.subarray(nl + 1, stop), lo + nl + 1)
      stop = nl
    }
    hi = lo
    yield { tick: true, at: hi }
  }
}

function placeKeys(r) {
  const c = r.type === 'user' && r.message && r.message.content
  if (!Array.isArray(c)) return []
  const keys = []
  for (const b of c) if (b && b.type === 'tool_result' && typeof b.tool_use_id === 'string') keys.push('tool:' + b.tool_use_id)
  if (typeof r.uuid === 'string' && c.some((b) => b && b.type === 'image')) keys.push('msg:' + r.uuid)
  return keys
}

async function readBack(file, o) {
  const L = Object.assign({}, PAGE, o || {})
  const t0 = Date.now()
  const fh = await fs.promises.open(file, 'r')
  const lines = []
  let before = 0
  let end = 0
  let msgs = 0
  let count = 0
  let sent = 2
  try {
    const size = (await fh.stat()).size
    const tail = typeof L.before !== 'number'
    const hi = tail ? size : Math.max(0, Math.min(Math.floor(L.before), size))
    before = hi
    let read = 0
    for await (const x of linesBack(fh, hi, { chunk: L.chunk, lineMax: L.lineMax, dropTail: tail })) {
      if (x.end !== undefined) { end = before = x.end; continue }
      if (x.tick) {
        read = end - x.at
        if (lines.length && (read > L.bytes || Date.now() - t0 > L.ms)) break
        continue
      }
      const r = x.line && lineRecord(x.line, 0, x.line.length)
      if (r) {
        const evs = toEvents(r, { agent: L.agent })
        if (r.cut) markCut(evs)
        let bytes = 0
        for (const ev of evs) bytes += JSON.stringify(ev).length + 1
        if (lines.length && sent + bytes > L.send) break
        sent += bytes
        count += evs.length
        for (const ev of evs) if (ev.kind === 'user' || ev.kind === 'assistant') msgs++
        lines.push({ evs, keys: placeKeys(r), start: x.start, len: x.line.length })
      } else if (!lines.length && x.start < hi) lines.push({ evs: [], keys: [], start: x.start, len: 0 })
      before = x.start
      if (msgs >= L.msgs || count >= L.events) break
      if (lines.length && Date.now() - t0 > L.ms) break
    }
  } finally { await fh.close().catch(() => {}) }
  const events = []
  const places = []
  for (let i = lines.length - 1; i >= 0; i--) {
    for (const k of lines[i].keys) places.push([k, { start: lines[i].start, len: lines[i].len }])
    for (const ev of lines[i].evs) events.push(ev)
  }
  return { events, before, more: before > 0, end, places }
}

function placeKeys(r) {
  const c = r.type === 'user' && r.message && r.message.content
  if (!Array.isArray(c)) return []
  const keys = []
  for (const b of c) if (b && b.type === 'tool_result' && typeof b.tool_use_id === 'string') keys.push('tool:' + b.tool_use_id)
  if (typeof r.uuid === 'string' && c.some((b) => b && b.type === 'image')) keys.push('msg:' + r.uuid)
  return keys
}

class Tail {
  constructor(file, opts) {
    this.file = file
    this.opts = opts || {}
    this.offset = 0
    this.seq = 0
    this.places = new Map()
  }

  stamp(evs) { return evs.map((e) => Object.assign({ seq: ++this.seq }, e)) }

  note(r, start, len) {
    const c = r.type === 'user' && r.message && r.message.content
    if (!Array.isArray(c)) return
    const keys = []
    for (const b of c) if (b && b.type === 'tool_result' && typeof b.tool_use_id === 'string') keys.push('tool:' + b.tool_use_id)
    if (typeof r.uuid === 'string' && c.some((b) => b && b.type === 'image')) keys.push('msg:' + r.uuid)
    for (const k of keys) {
      this.places.delete(k)
      this.places.set(k, { start, len })
    }
    while (this.places.size > MAX_PLACES) this.places.delete(this.places.keys().next().value)
  }

  placeOf(kind, id) { return this.places.get(kind + ':' + id) || null }

  parse(buf, from, to, base) {
    const evs = []
    let pos = from
    while (pos < to) {
      let nl = buf.indexOf(10, pos)
      if (nl < 0 || nl > to) nl = to
      const r = nl > pos ? lineRecord(buf, pos, nl) : null
      if (r) {
        this.note(r, base + pos, nl - pos)
        const got = toEvents(r, this.opts)
        if (r.cut) markCut(got)
        for (const e of got) evs.push(e)
      }
      pos = nl + 1
    }
    return evs
  }

  async open(o) {
    const page = await readBack(this.file, Object.assign({ agent: this.opts.agent }, o || {}))
    this.offset = page.end
    this.places.clear()
    for (const [k, at] of page.places) this.places.set(k, at)
    return { events: this.stamp(page.events), before: page.before, more: page.more }
  }

  async earlier(before, o) {
    const page = await readBack(this.file, Object.assign({ agent: this.opts.agent }, o || {}, { before }))
    for (const [k, at] of page.places) if (!this.places.has(k) && this.places.size < MAX_PLACES) this.places.set(k, at)
    return { events: page.events, before: page.before, more: page.more }
  }

  initial(maxBytes) {
    const size = fs.statSync(this.file).size
    const start = Math.max(0, size - (maxBytes || TAIL_BYTES))
    const buf = readBuffer(this.file, start, size - start)
    let from = 0
    if (start > 0) { const i = buf.indexOf(10); from = i < 0 ? buf.length : i + 1 }
    const end = buf.lastIndexOf(10) + 1
    this.offset = start + end
    this.places.clear()
    return this.stamp(this.parse(buf, from, end, start).slice(-MAX_OPEN_EVENTS))
  }

  poll() {
    let size
    try { size = fs.statSync(this.file).size } catch { return [] }
    if (size < this.offset) return this.initial()
    if (size === this.offset) return []
    const buf = readBuffer(this.file, this.offset, size - this.offset)
    const end = buf.lastIndexOf(10) + 1
    if (!end) return []
    const base = this.offset
    this.offset += end
    return this.stamp(this.parse(buf, 0, end, base))
  }
}

function folderKey(p) {
  let k = path.resolve(String(p))
  while (k.length > 3 && /[\\/]$/.test(k)) k = k.slice(0, -1)
  return process.platform === 'win32' ? k.toLowerCase() : k
}

class Chats {
  constructor(opts) {
    const o = opts || {}
    this.home = o.home || os.homedir()
    this.claudeDir = path.join(this.home, '.claude')
    this.switcherRoot = o.switcherRoot || process.env.CLAUDE_SWITCHER_ROOT || path.join(this.home, '.claude-switcher')
    this.files = new Map()
    this.metaCache = new Map()
    this.recentCache = new Map()
    this.accounts = o.accounts || null
  }

  registry() {
    try { return JSON.parse(fs.readFileSync(path.join(this.switcherRoot, 'registry.json'), 'utf8')) } catch { return {} }
  }

  fileFor(sessionId, cwd) {
    const known = this.files.get(sessionId)
    if (typeof known === 'string' && fs.existsSync(known)) return known
    if (known && known.missAt && Date.now() - known.missAt < MISS_RETRY_MS) return null
    const projects = path.join(this.claudeDir, 'projects')
    const name = sessionId + '.jsonl'
    const guess = path.join(projects, String(cwd || '').replace(/[^A-Za-z0-9]/g, '-'), name)
    let found = fs.existsSync(guess) ? guess : null
    if (!found) {
      let dirs = []
      try { dirs = fs.readdirSync(projects) } catch {  }
      for (const d of dirs) {
        const f = path.join(projects, d, name)
        if (fs.existsSync(f)) { found = f; break }
      }
    }
    this.files.set(sessionId, found || { missAt: Date.now() })
    return found
  }

  titleOf(file, fallback) {
    let st
    try { st = fs.statSync(file) } catch { return fallback }
    const key = st.size + ':' + st.mtimeMs
    const hit = this.metaCache.get(file)
    if (hit && hit.key === key) return hit.title || fallback
    const pick = (recs) => {
      let custom = null
      let ai = null
      for (const r of recs) {
        if (r.type === 'custom-title' && r.customTitle) custom = r.customTitle
        if (r.type === 'ai-title' && (r.aiTitle || r.title)) ai = r.aiTitle || r.title
      }
      return custom || ai
    }
    const tailStart = Math.max(0, st.size - TITLE_BYTES)
    let title = pick(records(readSlice(file, tailStart, st.size - tailStart)))
    if (!title) {
      const head = records(readSlice(file, 0, Math.min(HEAD_BYTES, st.size)))
      title = pick(head)
      if (!title) {
        const first = head.find((r) => r.type === 'user' && !r.isMeta && textOf(r.message && r.message.content).trim())
        if (first) title = textOf(first.message.content).trim().replace(/\s+/g, ' ')
      }
    }
    title = title ? clip(title, 70) : null
    this.metaCache.set(file, { key, title })
    return title || fallback
  }

  chatPins() {
    const file = path.join(this.switcherRoot, 'chat-pins.tsv')
    let st
    try { st = fs.statSync(file) } catch { this.pinsCache = null; return new Map() }
    const key = st.size + ':' + st.mtimeMs
    if (this.pinsCache && this.pinsCache.key === key) return this.pinsCache.map
    const map = new Map()
    try {
      for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const [id, name] = line.split('\t')
        if (PIN_ID.test(id || '') && validName(name)) map.set(id, name)
      }
    } catch { return this.pinsCache ? this.pinsCache.map : map }
    this.pinsCache = { key, map }
    return map
  }

  pinOf(cwd, sessionId, reg) {
    reg = reg || this.registry()
    const A = this.accounts
    const has = (n) => !A || typeof A.pinningLogin !== 'function' || !!A.pinningLogin(n)
    let name = null
    let source = null
    const own = sessionId ? this.chatPins().get(sessionId) : null
    if (own && has(own)) { name = own; source = 'chat' }
    if (!name) {
      const pins = isObj(reg.pins) ? reg.pins : {}
      const k = folderKey(cwd)
      let deepest = -1
      for (const [folder, acct] of Object.entries(pins)) {
        const f = folderKey(folder)
        if (typeof acct === 'string' && validName(acct) && f.length > deepest && (k === f || k.startsWith(f + path.sep)) && has(acct)) { name = acct; deepest = f.length; source = 'folder' }
      }
    }
    if (!name) return null
    const p = A && typeof A.pinningLogin === 'function' ? A.pinningLogin(name) : null
    return { name, label: this.labelOf(name, reg), usable: !A || !p || p.usable, source }
  }

  labelOf(name, reg) {
    const a = (Array.isArray(reg.accounts) ? reg.accounts : []).find((x) => x && x.name === name) || {}
    const d = isObj(reg.display) && isObj(reg.display[name]) ? reg.display[name] : {}
    return a.label || d.label || name
  }

  accountOf(cwd, at, reg, sessionId) {
    const pin = this.pinOf(cwd, sessionId, reg)
    let name = pin && pin.usable ? pin.name : null
    if (!name) {
      const log = Array.isArray(reg.liveLog) ? reg.liveLog : []
      for (const e of log) if (isObj(e) && e.at <= at) name = e.name
    }
    if (!name) return pin ? { name: null, label: null, pin } : null
    return { name, label: this.labelOf(name, reg), pin }
  }

  permissionModeOf(file) {
    try {
      const size = fs.statSync(file).size
      const start = Math.max(0, size - TITLE_BYTES)
      const recs = records(readSlice(file, start, size - start))
      for (let i = recs.length - 1; i >= 0; i--) if (typeof recs[i].permissionMode === 'string') return recs[i].permissionMode
    } catch {  }
    return null
  }

  list() {
    const dir = path.join(this.claudeDir, 'sessions')
    let names = []
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')) } catch { return [] }
    const reg = this.registry()
    const bySession = new Map()
    for (const n of names) {
      let j
      try { j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) } catch { continue }
      if (!isObj(j) || typeof j.sessionId !== 'string' || !pidAlive(j.pid)) continue
      if (inbox.isSender(j.name) && j.entrypoint !== 'claude-vscode' && j.entrypoint !== 'cli') continue
      const prev = bySession.get(j.sessionId)
      const shown = (x) => x.entrypoint === 'claude-vscode' || x.entrypoint === 'cli'
      if (prev && (shown(prev) && !shown(j) || shown(prev) === shown(j) && (prev.statusUpdatedAt || 0) >= (j.statusUpdatedAt || 0))) continue
      bySession.set(j.sessionId, j)
    }
    const out = []
    for (const j of bySession.values()) {
      const file = this.fileFor(j.sessionId, j.cwd)
      let mtime = 0
      try { mtime = file ? fs.statSync(file).mtimeMs : 0 } catch {  }
      const at = Math.max(j.statusUpdatedAt || 0, j.updatedAt || 0, mtime)
      const acct = this.accountOf(j.cwd, at, reg, j.sessionId)
      out.push({
        id: 'c:' + j.sessionId,
        sessionId: j.sessionId,
        name: typeof j.name === 'string' ? j.name : null,
        title: file ? this.titleOf(file, j.name || null) : (j.name || null),
        cwd: j.cwd,
        status: j.status === 'busy' ? 'working' : j.status === 'idle' ? 'idle' : 'open',
        source: j.entrypoint === 'claude-vscode' ? 'VS Code' : j.entrypoint === 'cli' ? 'Terminal' : (j.entrypoint || 'Claude Code'),
        account: acct ? acct.label : null,
        accountName: acct ? acct.name : null,
        pin: acct && acct.pin ? { name: acct.pin.name, label: acct.pin.label } : null,
        inbox: typeof j.messagingSocketPath === 'string' && !!j.messagingSocketPath && typeof j.name === 'string' && !!j.name,
        updatedAt: at,
        readonly: true,
        file,
      })
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  toolCallState(file, name, input) {
    let size
    try { size = fs.statSync(file).size } catch { return null }
    const start = Math.max(0, size - TOOL_LOOK_BYTES)
    const recs = records(readSlice(file, start, size - start))
    let id = null
    for (const r of recs) {
      const c = r.type === 'assistant' && r.message && r.message.content
      if (Array.isArray(c)) for (const b of c) if (b && b.type === 'tool_use' && b.name === name && sameInput(b.input, input)) id = b.id
    }
    if (!id) return null
    const done = recs.some((r) => r.type === 'user' && r.message && Array.isArray(r.message.content) &&
      r.message.content.some((b) => b && b.type === 'tool_result' && b.tool_use_id === id))
    return { id, done }
  }

  modelOf(file) {
    try {
      const size = fs.statSync(file).size
      const start = Math.max(0, size - TITLE_BYTES)
      const recs = records(readSlice(file, start, size - start))
      for (let i = recs.length - 1; i >= 0; i--) {
        const m = recs[i].type === 'assistant' && recs[i].message && recs[i].message.model
        if (typeof m === 'string' && m !== '<synthetic>' && /^[a-z0-9.\-[\]]{1,60}$/i.test(m)) return m
      }
    } catch {  }
    return null
  }

  cwdOf(file) {
    try {
      const st = fs.statSync(file)
      for (const r of records(readSlice(file, 0, Math.min(HEAD_BYTES, st.size)))) if (typeof r.cwd === 'string' && r.cwd) return r.cwd
    } catch {  }
    return null
  }

  recent(opts) {
    const o = opts || {}
    const open = o.open || new Set()
    const since = Date.now() - (o.days || RECENT_DAYS) * 86400e3
    const projects = path.join(this.claudeDir, 'projects')
    const found = []
    let dirs = []
    try { dirs = fs.readdirSync(projects) } catch { return [] }
    for (const d of dirs) {
      let names = []
      try { names = fs.readdirSync(path.join(projects, d)) } catch { continue }
      for (const n of names) {
        const id = n.slice(0, -6)
        if (!n.endsWith('.jsonl') || !UUID.test(id) || open.has(id)) continue
        const file = path.join(projects, d, n)
        let st
        try { st = fs.statSync(file) } catch { continue }
        if (st.mtimeMs >= since) found.push({ id, file, at: st.mtimeMs, key: st.size + ':' + st.mtimeMs })
      }
    }
    found.sort((a, b) => b.at - a.at)
    const reg = this.registry()
    const tmp = folderKey(os.tmpdir())
    const out = []
    for (const f of found) {
      if (out.length >= (o.limit || RECENT_MAX)) break
      let meta = this.recentCache.get(f.file)
      if (!meta || meta.key !== f.key) {
        meta = { key: f.key, cwd: this.cwdOf(f.file), title: this.titleOf(f.file, null) }
        this.recentCache.set(f.file, meta)
      }
      if (!meta.cwd || !meta.title || folderKey(meta.cwd).startsWith(tmp)) continue
      const acct = this.accountOf(meta.cwd, f.at, reg, f.id)
      out.push({
        id: 'c:' + f.id, sessionId: f.id, name: null, title: meta.title, cwd: meta.cwd, status: 'closed', source: 'Closed',
        account: acct ? acct.label : null, accountName: acct ? acct.name : null, pin: acct && acct.pin ? { name: acct.pin.name, label: acct.pin.label } : null, inbox: false, closed: true,
        updatedAt: f.at, readonly: true, file: f.file,
      })
    }
    return out
  }
}

module.exports = { Chats, Tail, toEvents, folderKey, records, readBack, shrinkLine, PAGE }
