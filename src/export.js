const crypto = require('crypto')
const fs = require('fs')

const { toEvents } = require('./chats')

const CAP_BYTES = 20 * 1024 * 1024
const BLOCK = 256 * 1024
const SLICE_MS = 12
const MAX_LINE = 16 * 1024 * 1024
const BIG_LINE = 256 * 1024
const KEEP_MS = 60 * 60 * 1000
const KEEP_MAX = 8
const NAME_MAX = 80
const WANTED = ['"type":"user"', '"type":"assistant"', '"type":"attachment"', 'compact_boundary']
const yieldNow = () => new Promise((r) => setImmediate(r))
const pad = (n) => String(n).padStart(2, '0')

function stamp(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

function safeFileName(title, ext) {
  let n = String(title == null ? '' : title)
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\ufeff<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  n = Array.from(n).slice(0, NAME_MAX).join('').replace(/^[.\s]+|[.\s]+$/g, '')
  if (!n || RESERVED.test(n.split('.')[0])) n = n ? '_' + n : 'Claude chat'
  return n + (ext || '.md')
}

const asciiName = (name) => name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\%]/g, '_')

function disposition(raw) {
  const name = String(raw).replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '�')
  return 'attachment; filename="' + asciiName(name) + '"; filename*=UTF-8\'\'' + encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

function toolLine(e) {
  const file = () => {
    const i = e.input || {}
    return String(i.file_path || i.notebook_path || i.path || e.text || '').replace(/\s+/g, ' ').trim()
  }
  const t = String(e.text || '').replace(/\s+/g, ' ').trim()
  switch (e.name) {
    case 'Bash': case 'PowerShell': return 'Ran: ' + t
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return 'Edited ' + file()
    case 'Write': return 'Wrote ' + file()
    case 'Read': return 'Read ' + file()
    case 'Grep': case 'Glob': return 'Searched: ' + t
    case 'WebFetch': case 'WebSearch': return 'Looked up: ' + t
    case 'Task': case 'Agent': return 'Started an agent' + (t ? ': ' + t : '')
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return 'Updated the to-do list'
    default: return 'Used ' + (e.name || 'a tool') + (t ? ': ' + t : '')
  }
}

async function renderMarkdown(file, meta, o) {
  const opts = o || {}
  const cap = opts.cap || CAP_BYTES
  const cancelled = opts.cancelled || (() => false)
  const parts = []
  let bytes = 0
  let messages = 0
  let cut = false
  let who = null
  let tools = false
  const put = (s) => { parts.push(s); bytes += Buffer.byteLength(s) }
  const heading = (role, at) => {
    messages++
    put('\n## ' + (role === 'user' ? 'You' : 'Claude') + (stamp(at) ? ', ' + stamp(at) : '') + '\n\n')
    who = role
  }
  const add = (e, at) => {
    if (e.kind === 'user') {
      heading('user', at)
      if (e.text) put(e.text + '\n')
      for (const a of e.attachments || []) put('\n' + (/^image\//.test(a.type || '') ? '[image]' : '[file: ' + String(a.name || 'file').replace(/[\r\n]/g, ' ') + ']') + '\n')
      for (let i = 0; i < (e.images || 0); i++) put('\n[image]\n')
      tools = false
    } else if (e.kind === 'assistant') {
      if (who !== 'assistant') heading('assistant', at)
      else put('\n')
      put(e.text + '\n')
      tools = false
    } else if (e.kind === 'tool') {
      if (!tools) put('\n')
      put('- ' + toolLine(e) + '\n')
      tools = true
    } else if (e.kind === 'line' || e.kind === 'error') {
      put('\n*' + (e.kind === 'error' ? 'Error: ' : '') + String(e.text || '').replace(/\s+/g, ' ').trim() + '*\n')
      tools = false
    }
  }

  let fh
  try { fh = await fs.promises.open(file, 'r') } catch { return { text: '', messages: 0, cut: false, missing: true } }
  try {
    const size = (await fh.stat()).size
    let pos = 0
    let carry = Buffer.alloc(0)
    let skipping = false
    let sliceAt = Date.now()
    const breathe = async () => { if (Date.now() - sliceAt >= SLICE_MS) { await yieldNow(); sliceAt = Date.now() } }
    const line = (text) => {
      if (!text || text.charCodeAt(0) !== 123) return
      if (!WANTED.some((w) => text.includes(w))) return
      if (text.includes('"type":"tool_result"') && !text.includes('"type":"text"') && !text.includes('"type":"image"')) return
      let r
      try { r = JSON.parse(text) } catch { return }
      const at = Date.parse(r && r.timestamp) || 0
      for (const e of toEvents(r, { full: true })) add(e, at)
    }
    while (pos < size && !cut) {
      if (cancelled()) return { text: '', messages: 0, cut: false, cancelled: true }
      const want = Math.min(BLOCK, size - pos)
      const chunk = Buffer.alloc(want)
      let got = 0
      while (got < want) {
        const { bytesRead } = await fh.read(chunk, got, want - got, pos + got)
        if (!bytesRead) break
        got += bytesRead
      }
      pos += got
      if (!got) break
      let buf = got < want ? chunk.subarray(0, got) : chunk
      if (carry.length) buf = Buffer.concat([carry, buf])
      carry = Buffer.alloc(0)
      const last = pos >= size
      const nl = buf.lastIndexOf(10)
      const whole = last ? buf.length : nl + 1
      let done = buf.subarray(0, whole)
      carry = buf.subarray(whole)
      if (skipping) {
        const i = done.indexOf(10)
        if (i < 0) { done = Buffer.alloc(0); carry = Buffer.alloc(0) } else { done = done.subarray(i + 1); skipping = false }
      }
      if (carry.length > MAX_LINE) { carry = Buffer.alloc(0); skipping = true }
      let from = 0
      while (from < done.length && !cut) {
        let to = done.indexOf(10, from)
        if (to < 0) to = done.length
        if (to - from <= MAX_LINE) {
          if (to - from > BIG_LINE) { await yieldNow(); sliceAt = Date.now() }
          line(done.toString('utf8', from, to))
          if (bytes >= cap) cut = true
          await breathe()
        }
        from = to + 1
      }
    }
  } finally { await fh.close().catch(() => {}) }

  const head = ['# ' + String(meta.title || 'Claude chat').replace(/\s+/g, ' ').trim(), '',
    '- Exported from Awaydesk' + (stamp(meta.now) ? ', ' + stamp(meta.now) : '')]
  if (meta.account) head.push('- Account: ' + meta.account)
  if (meta.cwd) head.push('- Folder: ' + meta.cwd)
  head.push('- Messages: ' + messages + (cut ? ' (the rest is left out)' : ''))
  const tailNote = cut ? '\n---\n\n*The rest of this chat is left out: an export holds at most 20 MB.*\n' : ''
  return { text: head.join('\n') + '\n\n---\n' + parts.join('') + tailNote, messages, cut }
}

class Exports {
  constructor(o) {
    this.keepMs = (o && o.keepMs) || KEEP_MS
    this.max = (o && o.max) || KEEP_MAX
    this.items = new Map()
  }

  sweep() {
    const now = Date.now()
    for (const [id, x] of this.items) if (now - x.at > this.keepMs) this.items.delete(id)
    while (this.items.size > this.max) this.items.delete(this.items.keys().next().value)
  }

  add(name, text) {
    this.sweep()
    const id = crypto.randomUUID()
    const bytes = Buffer.from(text, 'utf8')
    this.items.set(id, { name, bytes, at: Date.now() })
    this.sweep()
    return { id, name, size: bytes.length }
  }

  get(id) {
    this.sweep()
    return typeof id === 'string' ? this.items.get(id) || null : null
  }
}

module.exports = { renderMarkdown, safeFileName, disposition, toolLine, stamp, Exports, CAP_BYTES, KEEP_MS }
