const { readJsonFile, writeJsonFile } = require('./jsonfile')

const KEY = /^[A-Za-z0-9_-]{8,80}$/
const MAX_LABEL = 80
const MAX_ENTRIES = 5000
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const cleanLabel = (s) => Array.from(s.replace(BIDI, '').replace(/\s+/g, ' ').trim()).slice(0, MAX_LABEL).join('').trim()

function cleanEntry(e) {
  if (!isObj(e)) return null
  const out = {}
  if (typeof e.label === 'string') { const l = cleanLabel(e.label); if (l) out.label = l }
  if (e.archived === true) out.archived = true
  if (e.favourite === true) out.favourite = true
  if (!Object.keys(out).length) return null
  out.updatedAt = Number.isFinite(e.updatedAt) ? e.updatedAt : 0
  return out
}

class ChatMeta {
  constructor(file, o) {
    this.file = file
    this.max = (o && o.max) || MAX_ENTRIES
    this.map = null
  }

  all() {
    if (!this.map) {
      this.map = {}
      const j = readJsonFile(this.file, {})
      if (isObj(j)) for (const [k, v] of Object.entries(j)) { const e = KEY.test(k) && cleanEntry(v); if (e) this.map[k] = e }
    }
    return this.map
  }

  set(key, patch) {
    if (typeof key !== 'string' || !KEY.test(key)) return { ok: false, error: 'That chat can’t be named.' }
    if (!isObj(patch)) return { ok: false, error: 'Nothing to change.' }
    const { label, archived, favourite } = patch
    if (label !== undefined && label !== null && typeof label !== 'string') return { ok: false, error: 'The name has to be text.' }
    if (archived !== undefined && typeof archived !== 'boolean') return { ok: false, error: 'Archived has to be on or off.' }
    if (favourite !== undefined && typeof favourite !== 'boolean') return { ok: false, error: 'Starred has to be on or off.' }
    const all = this.all()
    const was = all[key] || {}
    const next = {}
    const lab = label === undefined ? was.label : label === null ? '' : cleanLabel(label)
    if (lab) next.label = lab
    if (archived === undefined ? was.archived : archived) next.archived = true
    if (favourite === undefined ? was.favourite : favourite) next.favourite = true
    const same = ['label', 'archived', 'favourite'].every((f) => next[f] === was[f])
    if (same) return { ok: true, changed: false }
    const map = Object.assign({}, all)
    if (Object.keys(next).length) map[key] = Object.assign(next, { updatedAt: Date.now() })
    else delete map[key]
    const over = Object.keys(map).length - this.max
    if (over > 0) {
      const others = Object.keys(map).filter((k) => k !== key).sort((a, b) => map[a].updatedAt - map[b].updatedAt)
      for (const k of others.slice(0, over)) delete map[k]
    }
    writeJsonFile(this.file, map)
    this.map = map
    return { ok: true, changed: true }
  }
}

module.exports = { ChatMeta, MAX_LABEL, MAX_ENTRIES }
