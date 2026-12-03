const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { DEVICE_NAME } = require('./files')

const MAX_BYTES = 25 * 1024 * 1024
const MAX_PER_MESSAGE = 10
const KEEP_MS = 30 * 24 * 60 * 60 * 1000
const IMAGE_MAX_BYTES = 5 * 1024 * 1024
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const ID = /^[0-9a-f-]{36}$/

function safeName(raw) {
  const base = path.basename(String(raw || '')).slice(-200).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '')
  const name = (base || 'file').slice(-100).replace(/^[\udc00-\udfff]/, '')
  return DEVICE_NAME.test(name) ? ('_' + name.slice(0, 99)).replace(/[\ud800-\udbff]$/, '') : name
}

function safeType(raw) {
  const t = String(raw || '').toLowerCase().trim()
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(t) && t.length < 100 ? t : 'application/octet-stream'
}

const isImage = (u) => IMAGE_TYPES.has(u.type)

class Uploads {
  constructor(dir) {
    this.dir = dir
  }

  save(source, name, type) {
    const id = crypto.randomUUID()
    const folder = path.join(this.dir, id)
    const file = path.join(folder, safeName(name))
    fs.mkdirSync(folder, { recursive: true })
    return new Promise((resolve, reject) => {
      const out = fs.createWriteStream(file, { mode: 0o600 })
      let size = 0
      let tooBig = false
      const fail = (e) => { out.destroy(); fs.rm(folder, { recursive: true, force: true }, () => {}); reject(e) }
      source.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BYTES && !tooBig) { tooBig = true; source.pause(); out.destroy(); fs.rm(folder, { recursive: true, force: true }, () => resolve(null)) }
        else if (!tooBig && !out.write(chunk)) { source.pause(); out.once('drain', () => source.resume()) }
      })
      source.on('end', () => {
        if (tooBig) return
        out.end((err) => {
          if (err) { fail(err); return }
          const u = { id, name: path.basename(file), type: safeType(type), size, at: Date.now() }
          try { fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify(u), { mode: 0o600 }) } catch (e) { fail(e); return }
          resolve(Object.assign({ path: file }, u))
        })
      })
      source.on('error', fail)
      out.on('error', fail)
    })
  }

  get(id) {
    if (typeof id !== 'string' || !ID.test(id)) return null
    try {
      const u = JSON.parse(fs.readFileSync(path.join(this.dir, id, 'meta.json'), 'utf8'))
      const file = path.join(this.dir, id, safeName(u.name))
      if (!fs.existsSync(file)) return null
      return { id, name: u.name, type: safeType(u.type), size: u.size, at: u.at, path: file }
    } catch { return null }
  }

  pick(ids) {
    if (!Array.isArray(ids)) return []
    return ids.slice(0, MAX_PER_MESSAGE).map((id) => this.get(id)).filter(Boolean)
  }

  cleanup(now) {
    let names = []
    try { names = fs.readdirSync(this.dir) } catch { return 0 }
    let gone = 0
    for (const n of names) {
      const u = this.get(n)
      if (u && (now || Date.now()) - u.at < KEEP_MS) continue
      if (!u && !ID.test(n)) continue
      try { fs.rmSync(path.join(this.dir, n), { recursive: true, force: true, maxRetries: 2 }) } catch { continue }
      gone++
    }
    return gone
  }
}

function filesNote(uploads) {
  if (!uploads.length) return ''
  return 'Attached from the phone (saved on this PC):\n' + uploads.map((u) => '- ' + u.path).join('\n')
}

function messageContent(text, uploads) {
  const words = [String(text || '').trim(), filesNote(uploads)].filter(Boolean).join('\n\n')
  const images = uploads.filter((u) => isImage(u) && u.size <= IMAGE_MAX_BYTES)
  if (!images.length) return words
  return images.map((u) => ({ type: 'image', source: { type: 'base64', media_type: u.type, data: fs.readFileSync(u.path).toString('base64') } }))
    .concat([{ type: 'text', text: words }])
}

const shown = (u) => ({ id: u.id, name: u.name, type: u.type, size: u.size })

const NOTE_HEAD = 'Attached from the phone (saved on this PC):'
const NOTE_LINE = /^- .*[\\/]uploads[\\/]([0-9a-f-]{36})[\\/]([^\\/]+)$/
const TYPE_OF = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

function fromNote(text) {
  const t = String(text || '')
  const at = t.lastIndexOf(NOTE_HEAD)
  if (at < 0) return { text: t, attachments: [] }
  const lines = t.slice(at + NOTE_HEAD.length).split('\n').map((l) => l.trim()).filter(Boolean)
  const attachments = []
  for (const l of lines) {
    const m = NOTE_LINE.exec(l)
    if (!m) return { text: t, attachments: [] }
    const ext = m[2].split('.').pop().toLowerCase()
    attachments.push({ id: m[1], name: m[2], type: TYPE_OF[ext] || 'application/octet-stream' })
  }
  return { text: t.slice(0, at).trim(), attachments }
}

module.exports = { Uploads, filesNote, fromNote, messageContent, shown, isImage, safeName, MAX_BYTES, MAX_PER_MESSAGE }
