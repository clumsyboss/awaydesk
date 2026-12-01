const fs = require('fs')

const { toEvents } = require('./chats')

const MIN_QUERY = 2
const MAX_QUERY = 200
const SNIPPET = 160
const LIMIT_ALL = 50
const LIMIT_ONE = 200
const BUDGET_MS = 3000
const BLOCK = 256 * 1024
const SLICE_MS = 12
const BIG_LINE = 256 * 1024
const MAX_LINE = 16 * 1024 * 1024
const SCAN_MAX = 1024 * 1024 * 1024
const EMPTY = Buffer.alloc(0)

const yieldNow = () => new Promise((r) => setImmediate(r))
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function cleanQuery(q) {
  if (typeof q !== 'string') return { error: 'Type something to search for.' }
  const t = q.trim()
  if (t.length < MIN_QUERY) return { error: 'Type at least ' + MIN_QUERY + ' letters to search.' }
  if (t.length > MAX_QUERY) return { error: 'That is too long to search for (the most is ' + MAX_QUERY + ' letters).' }
  return { query: t }
}

const squash = (s) => s.replace(/\s+/g, ' ')

function sl(text, a, b) {
  const lo = a > 0 && a < text.length && (text.charCodeAt(a) & 0xfc00) === 0xdc00 ? a + 1 : a
  const hi = b < text.length && b > 0 && (text.charCodeAt(b - 1) & 0xfc00) === 0xd800 ? b - 1 : b
  return text.slice(lo, Math.max(lo, hi))
}

function snippetOf(text, start, end) {
  const found = sl(text, start, Math.min(end, start + SNIPPET - 2))
  const room = SNIPPET - 2 - found.length
  const rest = text.length - start - found.length
  let afterN = Math.min(rest, room - Math.min(start, Math.floor(room * 0.4)))
  const beforeN = Math.min(start, room - afterN)
  afterN = Math.min(rest, room - beforeN)
  const lead = (start - beforeN > 0 ? '…' : '') + squash(sl(text, start - beforeN, start)).trimStart()
  const mid = squash(found)
  const tail = squash(sl(text, start + found.length, start + found.length + afterN)).trimEnd() + (afterN < rest ? '…' : '')
  return { snippet: lead + mid + tail, match: { start: lead.length, end: lead.length + mid.length } }
}

async function readBytes(fh, start, length) {
  const buf = Buffer.alloc(length)
  let got = 0
  while (got < length) {
    const { bytesRead } = await fh.read(buf, got, length - got, start + got)
    if (!bytesRead) break
    got += bytesRead
  }
  return got < length ? buf.subarray(0, got) : buf
}

async function searchFile(file, query, o) {
  const opts = o || {}
  const limit = opts.limit || LIMIT_ONE
  const deadline = opts.deadline || Infinity
  const cancelled = opts.cancelled || (() => false)
  const results = []
  let fh
  try { fh = await fs.promises.open(file, 'r') } catch { return { results, cut: false } }
  let cut = false
  try {
    const st = await fh.stat()
    const size = st.size
    const re = new RegExp(escapeRe(query), 'i')
    const needle = JSON.stringify(query).slice(1, -1).toLowerCase()
    let sliceAt = Date.now()
    const breathe = async (force) => {
      if (force || Date.now() - sliceAt >= SLICE_MS) { await yieldNow(); sliceAt = Date.now() }
    }
    let end = size
    let carry = EMPTY
    let skipping = false
    while (end > 0 && size - end < SCAN_MAX && results.length < limit) {
      if (cancelled()) break
      if (Date.now() > deadline) { cut = true; break }
      const start = Math.max(0, end - BLOCK)
      const chunk = await readBytes(fh, start, end - start)
      let buf = chunk
      if (skipping) {
        const nl = chunk.lastIndexOf(10)
        if (nl < 0) { end = start; continue }
        buf = chunk.subarray(0, nl + 1)
        skipping = false
      } else if (carry.length) buf = Buffer.concat([chunk, carry])
      carry = EMPTY
      let lo = 0
      if (start > 0) {
        const i = buf.indexOf(10)
        if (i < 0) {
          if (buf.length > MAX_LINE) skipping = true
          else carry = buf
          end = start
          continue
        }
        lo = i + 1
        carry = Buffer.from(buf.subarray(0, i))
        if (carry.length > MAX_LINE) { carry = EMPTY; skipping = true }
      }
      const text = buf.toString('utf8', lo)
      const lines = text.split('\n')
      const lower = text.toLowerCase().split('\n')
      for (let i = lines.length - 1; i >= 0 && results.length < limit; i--) {
        const line = lines[i]
        if (!line || line.charCodeAt(0) !== 123 || !lower[i].includes(needle)) continue
        await breathe(line.length > BIG_LINE)
        if (cancelled()) break
        let r
        try { r = JSON.parse(line) } catch { continue }
        const at = Date.parse(r && r.timestamp) || st.mtimeMs
        const evs = toEvents(r, { full: true })
        for (let k = evs.length - 1; k >= 0 && results.length < limit; k--) {
          const e = evs[k]
          if ((e.kind !== 'user' && e.kind !== 'assistant') || typeof e.text !== 'string') continue
          const m = re.exec(e.text)
          if (!m) continue
          results.push(Object.assign({ at, role: e.kind }, snippetOf(e.text, m.index, m.index + m[0].length)))
        }
        await breathe(false)
      }
      end = start
      await breathe(false)
    }
  } finally { await fh.close().catch(() => {}) }
  return { results, cut }
}

async function searchChats(chats, query, o) {
  const opts = o || {}
  const limit = opts.limit || LIMIT_ALL
  const deadline = Date.now() + (opts.budgetMs || BUDGET_MS)
  const all = []
  let cut = false
  for (const c of chats) {
    if (opts.cancelled && opts.cancelled()) break
    if (!c.file) continue
    if (all.length >= limit) {
      const kth = all.map((r) => r.at).sort((a, b) => b - a)[limit - 1]
      if (c.updatedAt && c.updatedAt < kth) break
    }
    if (Date.now() > deadline) { cut = true; break }
    const r = await searchFile(c.file, query, { limit, deadline, cancelled: opts.cancelled })
    for (const x of r.results) all.push(Object.assign({ chatId: c.chatId, title: c.title || null, account: c.account || null }, x))
    if (r.cut) { cut = true; break }
  }
  all.sort((a, b) => b.at - a.at)
  return { results: all.slice(0, limit), cut }
}

module.exports = { searchFile, searchChats, cleanQuery, snippetOf, MIN_QUERY, MAX_QUERY, SNIPPET, LIMIT_ALL, LIMIT_ONE, BUDGET_MS }
