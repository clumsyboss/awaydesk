const crypto = require('crypto')
const { readJsonFile, writeJsonFile } = require('./jsonfile')

const MAX_PROMPTS = 200
const MAX_TEXT_BYTES = 20 * 1024
const MAX_TITLE = 80
const ID = /^[A-Za-z0-9-]{8,64}$/
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const cutTo = (s, n) => Array.from(s.replace(BIDI, '').replace(/\s+/g, ' ').trim()).slice(0, n).join('').trim()
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

function cleanPrompt(p) {
  if (!isObj(p) || typeof p.id !== 'string' || !ID.test(p.id) || typeof p.title !== 'string' || typeof p.text !== 'string') return null
  if (!p.text.trim() || Buffer.byteLength(p.text) > MAX_TEXT_BYTES) return null
  return { id: p.id, title: cutTo(p.title, MAX_TITLE), text: p.text, createdAt: Number(p.createdAt) || 0, updatedAt: Number(p.updatedAt) || 0 }
}

const titleFrom = (text) => cutTo(text, 40)

class Prompts {
  constructor(file) {
    this.file = file
    this.list = null
  }

  all() {
    if (!this.list) {
      const j = readJsonFile(this.file, [])
      this.list = Array.isArray(j) ? j.map(cleanPrompt).filter(Boolean).slice(0, MAX_PROMPTS) : []
    }
    return this.list
  }

  save(input) {
    if (!isObj(input)) return { ok: false, error: 'Nothing to save.' }
    const { id, title, text } = input
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'Write the prompt first.' }
    if (Buffer.byteLength(text) > MAX_TEXT_BYTES) return { ok: false, error: 'That prompt is too long to save (the most is 20 KB).' }
    if (title !== undefined && title !== null && typeof title !== 'string') return { ok: false, error: 'The title has to be text.' }
    if (id !== undefined && id !== null && (typeof id !== 'string' || !ID.test(id))) return { ok: false, error: 'That saved prompt is not there any more.' }
    const name = (typeof title === 'string' ? cutTo(title, MAX_TITLE) : '') || titleFrom(text)
    const all = this.all()
    const now = Date.now()
    let prompt
    let next
    if (id) {
      const old = all.find((p) => p.id === id)
      if (!old) return { ok: false, error: 'That saved prompt is not there any more.' }
      prompt = Object.assign({}, old, { title: name, text, updatedAt: now })
      next = all.map((p) => (p.id === id ? prompt : p))
    } else {
      if (all.length >= MAX_PROMPTS) return { ok: false, error: 'You can keep up to ' + MAX_PROMPTS + ' saved prompts. Delete one first.' }
      prompt = { id: crypto.randomUUID(), title: name, text, createdAt: now, updatedAt: now }
      next = all.concat([prompt])
    }
    writeJsonFile(this.file, next)
    this.list = next
    return { ok: true, prompt }
  }

  remove(id) {
    const all = this.all()
    if (typeof id !== 'string' || !all.some((p) => p.id === id)) return false
    const next = all.filter((p) => p.id !== id)
    writeJsonFile(this.file, next)
    this.list = next
    return true
  }
}

module.exports = { Prompts, MAX_PROMPTS, MAX_TEXT_BYTES, MAX_TITLE }
