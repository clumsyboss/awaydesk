const fs = require('fs')

const PREVIEW_LINES = 3
const PREVIEW_CHARS = 240
const ERROR_CHARS = 300
const FULL_CHARS = 200 * 1024
const IMAGE_MAX_BYTES = 15 * 1024 * 1024
const SCAN_BLOCK = 4 * 1024 * 1024
const SCAN_MAX = 768 * 1024 * 1024
const INPUT_BUDGET = 100 * 1024
const INPUT_PREVIEW = { budget: 2400, text: 800, other: 300 }
const INPUT_FULL = { budget: 400 * 1024, text: 200 * 1024, other: 3000 }
const TASK_INPUT = { budget: 6000, text: 2000, other: 1000 }
const TASK_STEPS = 500
const PATCH_LINES = 4000
const PATCH_CHARS = 200 * 1024
const MISS_MAX = 500
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const ID = /^[A-Za-z0-9_.:-]{1,200}$/

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t }

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n')
}

const isImageBlock = (b) => !!b && b.type === 'image' && isObj(b.source) && typeof b.source.data === 'string'

function imagesOf(content) {
  return Array.isArray(content) ? content.filter(isImageBlock) : []
}

function lineCount(text) {
  if (!text) return 0
  const n = text.split('\n').length
  return text.endsWith('\n') ? n - 1 : n
}

function previewOf(text) {
  const lines = text.split('\n')
  let out = lines.slice(0, PREVIEW_LINES).join('\n')
  let more = lines.length > PREVIEW_LINES && lines.slice(PREVIEW_LINES).some((l) => l.trim())
  if (out.length > PREVIEW_CHARS) { out = out.slice(0, PREVIEW_CHARS - 1) + '…'; more = true }
  return { text: out.replace(/\s+$/, ''), more }
}

function editFacts(tur) {
  if (!isObj(tur)) return null
  const kind = tur.type === 'create' || tur.type === 'update' ? tur.type : null
  const patch = Array.isArray(tur.structuredPatch) ? tur.structuredPatch.filter((h) => isObj(h) && Array.isArray(h.lines)) : null
  if (!kind && !patch) return null
  const f = { kind, replaceAll: tur.replaceAll === true, userModified: tur.userModified === true, patch }
  if (patch && (patch.length || kind !== 'create')) {
    f.added = 0
    f.removed = 0
    for (const h of patch) for (const l of h.lines) { const c = typeof l === 'string' ? l[0] : ''; if (c === '+') f.added++; else if (c === '-') f.removed++ }
  } else if (kind === 'create' && typeof tur.content === 'string') { f.added = lineCount(tur.content); f.removed = 0 }
  return f
}

function boundPatch(patch) {
  let lines = 0
  let chars = 0
  let cut = false
  const out = []
  for (const h of patch) {
    const keep = []
    for (const l of h.lines) {
      const t = typeof l === 'string' ? l : ''
      if (lines >= PATCH_LINES || chars + t.length > PATCH_CHARS) { cut = true; break }
      keep.push(t)
      lines++
      chars += t.length
    }
    out.push({ oldStart: h.oldStart, oldLines: h.oldLines, newStart: h.newStart, newLines: h.newLines, lines: keep })
    if (cut) break
  }
  return { patch: out, cut: cut || out.length < patch.length }
}

function toolResult(id, isError, content, tur) {
  const ev = { kind: 'tool-result', id, ok: !isError }
  const images = imagesOf(content).length
  if (images) ev.images = images
  if (isError) {
    const text = Array.isArray(content) ? content.map((x) => (x && x.text) || '').join(' ') : content
    ev.text = clip(text, ERROR_CHARS)
    return ev
  }
  const full = textOf(content)
  if (full.trim()) {
    const p = previewOf(full)
    ev.text = p.text
    ev.lines = lineCount(full)
    if (p.more) ev.more = true
  }
  const f = editFacts(tur)
  if (f) {
    if (f.kind) ev.change = f.kind
    if (f.replaceAll) ev.replaceAll = true
    if (f.added !== undefined) { ev.added = f.added; ev.removed = f.removed }
  }
  return ev
}

function toolInput(name, input, limits) {
  if (!isObj(input)) return null
  const L = limits || { budget: INPUT_BUDGET, text: 40000, other: 3000 }
  const state = { budget: L.budget, cut: false }
  const big = new Set(['old_string', 'new_string', 'content', 'new_source', 'command', 'text'])
  const shrink = (v, key, depth) => {
    if (typeof v === 'string') {
      const limit = Math.max(0, Math.min(big.has(key) ? L.text : L.other, state.budget))
      state.budget -= Math.min(v.length, limit)
      if (v.length > limit) { state.cut = true; return v.slice(0, limit) }
      return v
    }
    if (Array.isArray(v)) {
      if (depth > 3) { if (v.length) state.cut = true; return [] }
      if (v.length > 100) state.cut = true
      return v.slice(0, 100).map((x) => shrink(x, key, depth + 1))
    }
    if (isObj(v)) {
      const keys = Object.keys(v)
      if (depth > 3) { if (keys.length) state.cut = true; return {} }
      if (keys.length > 40) state.cut = true
      const o = {}
      for (const k of keys.slice(0, 40)) o[k] = shrink(v[k], k, depth + 1)
      return o
    }
    return v
  }
  const out = shrink(input, '', 0)
  return { input: out, cut: state.cut }
}

function toolSummary(name, input) {
  const i = input || {}
  if (name === 'TaskUpdate' && i.taskId) return clip('#' + i.taskId + (i.status ? ' ' + String(i.status).replace(/_/g, ' ') : '') + (i.subject ? ' ' + i.subject : ''), 160)
  const v = i.command || i.file_path || i.path || i.pattern || i.url || i.query || i.description || i.prompt || i.subject || ''
  return clip(String(v).replace(/\s+/g, ' ').trim(), 160)
}

function toolEvent(b, preview) {
  const e = { kind: 'tool', id: b.id, name: b.name, text: toolSummary(b.name, b.input) }
  const t = toolInput(b.name, b.input, preview === true ? INPUT_PREVIEW : preview || undefined)
  if (t) { e.input = t.input; if (t.cut) e.cut = true }
  return e
}

function sniffImage(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'image/gif'
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

function pictureOf(content, index) {
  const b = imagesOf(content)[index]
  if (!b) return null
  if (!IMAGE_TYPES.has(String(b.source.media_type).toLowerCase())) return { error: 415 }
  if (b.source.data.length * 0.75 > IMAGE_MAX_BYTES + 16) return { error: 413 }
  const bytes = Buffer.from(b.source.data, 'base64')
  const type = sniffImage(bytes)
  if (!type) return { error: 415 }
  return { bytes, type }
}

const fsp = fs.promises
const EMPTY = Buffer.alloc(0)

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

async function scanBack(file, needles, onLine, o) {
  const BLOCK = (o && o.block) || SCAN_BLOCK
  const MAX = (o && o.max) || SCAN_MAX
  let fh
  try { fh = await fsp.open(file, 'r') } catch { return null }
  try {
    const size = (await fh.stat()).size
    const wants = needles.map((n) => Buffer.from(n))
    let end = size
    let carry = EMPTY
    while (end > 0 && size - end < MAX) {
      const start = Math.max(0, end - BLOCK)
      const chunk = await readBytes(fh, start, end - start)
      const buf = carry.length ? Buffer.concat([chunk, carry]) : chunk
      let lo = 0
      if (start > 0) {
        const i = buf.indexOf(10)
        if (i < 0) { carry = buf; end = start; continue }
        lo = i + 1
        carry = Buffer.from(buf.subarray(0, i))
      } else carry = EMPTY
      const at = wants.map((w) => buf.length >= w.length ? buf.lastIndexOf(w, buf.length - w.length) : -1)
      for (;;) {
        let best = -1
        for (const p of at) if (p > best) best = p
        if (best < lo) break
        const ls = Math.max(lo, buf.lastIndexOf(10, best) + 1)
        let le = buf.indexOf(10, best)
        if (le < 0) le = buf.length
        const line = buf.subarray(ls, le)
        if (line.length) {
          const value = onLine(line, start + ls)
          if (value) return { start: start + ls, len: line.length, value }
        }
        for (let k = 0; k < wants.length; k++) {
          if (at[k] >= ls) at[k] = ls >= wants[k].length ? buf.lastIndexOf(wants[k], ls - wants[k].length) : -1
        }
      }
      end = start
    }
  } finally { await fh.close() }
  return null
}

function findLineBack(file, needle, accept, block) {
  return scanBack(file, [needle], (line) => {
    try { return accept(JSON.parse(line.toString('utf8'))) } catch { return null }
  }, { block })
}

async function lineAt(file, at, needle, accept) {
  let fh
  try { fh = await fsp.open(file, 'r') } catch { return null }
  try {
    const buf = await readBytes(fh, at.start, at.len)
    if (buf.length !== at.len || !buf.includes(Buffer.from(needle))) return null
    return accept(JSON.parse(buf.toString('utf8')))
  } catch { return null } finally { await fh.close().catch(() => {}) }
}

const resultBlock = (id) => (r) => {
  const c = r && r.type === 'user' && isObj(r.message) && r.message.content
  if (!Array.isArray(c)) return null
  const b = c.find((x) => x && x.type === 'tool_result' && x.tool_use_id === id)
  if (!b) return null
  return r.toolUseResult !== undefined && c.filter((x) => x && x.type === 'tool_result').length === 1 ? Object.assign({}, b, { toolUseResult: r.toolUseResult }) : b
}

const messageContent = (uuid) => (r) => (r && r.type === 'user' && r.uuid === uuid && isObj(r.message) && Array.isArray(r.message.content) ? r.message.content : null)

const useBlock = (id) => (r) => {
  const c = r && r.type === 'assistant' && isObj(r.message) && r.message.content
  return Array.isArray(c) ? c.find((b) => b && b.type === 'tool_use' && b.id === id) || null : null
}

const toolNeedle = (id) => '"tool_use_id":"' + id + '"'
const useNeedle = (id) => '"id":"' + id + '"'
const msgNeedle = (uuid) => '"uuid":"' + uuid + '"'

const inflight = new Map()
const misses = new Map()

async function searchOnce(file, needle, accept, block) {
  let st
  try { st = await fsp.stat(file) } catch { return null }
  const key = file + '\0' + needle
  const miss = misses.get(key)
  if (miss) {
    if (miss.size === st.size && miss.mtimeMs === st.mtimeMs) return null
    misses.delete(key)
  }
  const run = key + '\0' + st.size + ':' + st.mtimeMs
  let p = inflight.get(run)
  if (!p) {
    p = findLineBack(file, needle, accept, block).then((found) => {
      if (!found) {
        misses.delete(key)
        misses.set(key, { size: st.size, mtimeMs: st.mtimeMs })
        while (misses.size > MISS_MAX) misses.delete(misses.keys().next().value)
      }
      return found ? found.value : null
    }).finally(() => inflight.delete(run))
    inflight.set(run, p)
  }
  return p
}

async function findResult(file, id, at, block) {
  if (typeof id !== 'string' || !ID.test(id)) return null
  const hit = at && await lineAt(file, at, toolNeedle(id), resultBlock(id))
  if (hit) return hit
  return searchOnce(file, toolNeedle(id), resultBlock(id), block)
}

async function findMessage(file, uuid, at) {
  if (typeof uuid !== 'string' || !/^[0-9a-f-]{36}$/.test(uuid)) return null
  const hit = at && await lineAt(file, at, msgNeedle(uuid), messageContent(uuid))
  if (hit) return hit
  return searchOnce(file, msgNeedle(uuid), messageContent(uuid))
}

async function findInput(file, id) {
  if (typeof id !== 'string' || !ID.test(id)) return null
  const b = await searchOnce(file, useNeedle(id), useBlock(id))
  return b ? toolInput(b.name, b.input, INPUT_FULL) || { input: {}, cut: false } : null
}

function newest(events, limit) {
  let size = 2
  let i = events.length
  while (i > 0) {
    const n = JSON.stringify(events[i - 1]).length + 1
    if (size + n > limit && i < events.length) break
    size += n
    i--
  }
  return { events: i ? events.slice(i) : events, trimmed: i > 0 }
}

const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite'])
const CREATED = /^Task #(\S+) created successfully/

async function olderTasks(file, have, block) {
  const found = []
  const made = new Map()
  await scanBack(file, ['"name":"TaskCreate"', '"name":"TaskUpdate"', '"name":"TodoWrite"', '"Task #'], (line) => {
    let r
    try { r = JSON.parse(line.toString('utf8')) } catch { return null }
    const c = r && isObj(r.message) && r.message.content
    if (!Array.isArray(c)) return null
    if (r.type === 'user') {
      for (const b of c) {
        const m = b && b.type === 'tool_result' && typeof b.tool_use_id === 'string' && CREATED.exec(textOf(b.content).trim())
        if (m) { made.set(b.tool_use_id, m[1]); if (made.size > 2000) made.delete(made.keys().next().value) }
      }
    } else if (r.type === 'assistant') {
      for (let i = c.length - 1; i >= 0; i--) {
        const b = c[i]
        if (!b || b.type !== 'tool_use' || !TASK_TOOLS.has(b.name) || have.has(b.id)) continue
        const e = toolEvent(b, TASK_INPUT)
        if (b.name === 'TaskCreate' && made.has(b.id)) e.created = made.get(b.id)
        found.push(e)
        if (found.length >= TASK_STEPS) return true
      }
    }
    return null
  }, { block })
  return found.reverse()
}

function fullResult(block) {
  const content = block.content
  const text = textOf(content)
  const out = { ok: !block.is_error, text: text.length > FULL_CHARS ? text.slice(0, FULL_CHARS) : text, lines: lineCount(text) }
  if (text.length > FULL_CHARS) { out.cut = true; out.chars = text.length }
  const images = imagesOf(content)
  if (images.length) out.images = images.map((b) => ({ type: String(b.source.media_type || '') }))
  const f = !block.is_error && editFacts(block.toolUseResult)
  if (f) {
    if (f.kind) out.kind = f.kind
    if (f.replaceAll) out.replaceAll = true
    if (f.userModified) out.userModified = true
    if (f.added !== undefined) { out.added = f.added; out.removed = f.removed }
    if (f.patch && f.patch.length) {
      const b = boundPatch(f.patch)
      out.structuredPatch = b.patch
      if (b.cut) out.patchCut = true
    }
  }
  return out
}

module.exports = {
  toolResult, toolInput, toolEvent, toolSummary, editFacts, previewOf, lineCount, textOf, imagesOf, pictureOf, sniffImage,
  findResult, findMessage, findInput, findLineBack, newest, scanBack, olderTasks, fullResult,
  PREVIEW_LINES, PREVIEW_CHARS, FULL_CHARS, PATCH_LINES, PATCH_CHARS, TASK_STEPS,
}
