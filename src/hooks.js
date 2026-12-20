const fs = require('fs')
const os = require('os')
const path = require('path')

const MARK = '/claude-hub/hooks/'
const PERMISSION_TIMEOUT_S = 30 * 60
const QUESTION_TIMEOUT_S = 15 * 60
const NOTIFY_TIMEOUT_S = 10
const KINDS = ['permission', 'pretooluse', 'notification']

function settingsPath(home) { return path.join(home || os.homedir(), '.claude', 'settings.json') }

const ours = (h) => !!h && typeof h.url === 'string' && h.url.startsWith('http://127.0.0.1:') && h.url.includes(MARK)
const relay = (h) => !!h && h.type === 'command' && /claude comms[\\/]+relay[\\/]+relay\.bat/i.test(String(h.command || ''))

function without(settings, drop) {
  const s = JSON.parse(JSON.stringify(settings))
  if (!s.hooks || typeof s.hooks !== 'object' || Array.isArray(s.hooks)) return s
  let touched = false
  for (const ev of Object.keys(s.hooks)) {
    const list = s.hooks[ev]
    if (!Array.isArray(list)) continue
    let cut = false
    const next = []
    for (const m of list) {
      if (!(m && typeof m === 'object' && Array.isArray(m.hooks))) { next.push(m); continue }
      const kept = m.hooks.filter((h) => !drop(h))
      if (kept.length === m.hooks.length) { next.push(m); continue }
      cut = true
      if (kept.length) next.push(Object.assign({}, m, { hooks: kept }))
    }
    if (!cut) continue
    touched = true
    if (next.length) s.hooks[ev] = next
    else delete s.hooks[ev]
  }
  if (touched && !Object.keys(s.hooks).length) delete s.hooks
  return s
}

function locate(text) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const bad = () => { const e = new Error('not JSON'); e.notJson = true; throw e }
  const ws = () => { while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r' || text[i] === '\n')) i++ }
  const STR = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y
  const LIT = /(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y
  const str = () => { STR.lastIndex = i; const m = STR.exec(text); if (!m) bad(); i = STR.lastIndex; return JSON.parse(m[0]) }
  function value() {
    ws()
    const start = i
    if (text[i] === '{' || text[i] === '[') {
      const obj = text[i] === '{'
      const list = []
      i++
      ws()
      if (text[i] === (obj ? '}' : ']')) { i++; return obj ? { type: 'object', start, end: i, members: list } : { type: 'array', start, end: i, items: list } }
      for (;;) {
        ws()
        if (obj) {
          const at = i
          if (text[i] !== '"') bad()
          const key = str()
          ws()
          if (text[i] !== ':') bad()
          i++
          const v = value()
          if (list.some((m) => m.key === key)) bad()
          list.push({ key, start: at, end: v.end, value: v })
        } else list.push(value())
        ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === (obj ? '}' : ']')) { i++; break }
        bad()
      }
      return obj ? { type: 'object', start, end: i, members: list } : { type: 'array', start, end: i, items: list }
    }
    if (text[i] === '"') { str(); return { type: 'string', start, end: i } }
    LIT.lastIndex = i
    if (!LIT.exec(text)) bad()
    i = LIT.lastIndex
    return { type: 'other', start, end: i }
  }
  const root = value()
  ws()
  if (i !== text.length) bad()
  return root
}

function cuts(node, gone) {
  const list = node.members || node.items
  if (gone.length === list.length) return [{ start: node.start + 1, end: node.end - 1, text: '' }]
  const at = gone.map((g) => list.indexOf(g)).sort((a, b) => a - b)
  const out = []
  for (let k = 0; k < at.length;) {
    let b = at[k]
    const a = b
    while (k + 1 < at.length && at[k + 1] === b + 1) { k++; b = at[k] }
    k++
    out.push(b < list.length - 1 ? { start: list[a].start, end: list[b + 1].start, text: '' } : { start: list[a - 1].end, end: list[b].end, text: '' })
  }
  return out
}

function apply(text, edits) {
  let out = text
  for (const e of edits.slice().sort((x, y) => y.start - x.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end)
  return out
}

function cutHooks(text, drop) {
  const root = locate(text)
  if (root.type !== 'object') return null
  const hm = root.members.find((m) => m.key === 'hooks')
  if (!hm || hm.value.type !== 'object') return text
  const val = (n) => JSON.parse(text.slice(n.start, n.end))
  const edits = []
  const evGone = []
  let touched = false
  for (const ev of hm.value.members) {
    if (ev.value.type !== 'array') continue
    const groupsGone = []
    let cut = false
    for (const g of ev.value.items) {
      if (g.type !== 'object') continue
      const inner = g.members.find((m) => m.key === 'hooks')
      if (!inner || inner.value.type !== 'array') continue
      const gone = inner.value.items.filter((h) => drop(val(h)))
      if (!gone.length) continue
      cut = true
      if (gone.length === inner.value.items.length) groupsGone.push(g)
      else edits.push(...cuts(inner.value, gone))
    }
    if (!cut) continue
    touched = true
    if (groupsGone.length && groupsGone.length === ev.value.items.length) evGone.push(ev)
    else if (groupsGone.length) edits.push(...cuts(ev.value, groupsGone))
  }
  if (touched && evGone.length === hm.value.members.length) edits.push(...cuts(root, [hm]))
  else if (evGone.length) edits.push(...cuts(hm.value, evGone))
  return apply(text, edits)
}

function addHooks(text, groups, unit, nl) {
  const root = locate(text)
  if (root.type !== 'object') return null
  const lineIndent = (pos) => { const ls = text.lastIndexOf('\n', pos - 1) + 1; return /^[ \t]*/.exec(text.slice(ls))[0] }
  const pretty = (v, ind) => JSON.stringify(v, null, unit).split('\n').join(nl + ind)
  const append = (node, pieces, compact) => {
    const list = node.members || node.items
    const outer = lineIndent(node.start)
    if (!list.length) {
      const ind = outer + unit
      return { start: node.start + 1, end: node.end - 1, text: nl + pieces.map((f) => ind + f(ind)).join(',' + nl) + nl + outer }
    }
    const last = list[list.length - 1]
    if (!text.slice(node.start, list[0].start).includes('\n')) return { start: last.end, end: last.end, text: compact.map((c) => ', ' + c).join('') }
    const ind = lineIndent(list[0].start)
    return { start: last.end, end: last.end, text: pieces.map((f) => ',' + nl + ind + f(ind)).join('') }
  }
  const member = (key, v) => (ind) => JSON.stringify(key) + ': ' + pretty(v, ind)
  const names = Object.keys(groups)
  const hm = root.members.find((m) => m.key === 'hooks')
  if (!hm) {
    const all = {}
    for (const n of names) all[n] = [groups[n]]
    return apply(text, [append(root, [member('hooks', all)], [JSON.stringify('hooks') + ': ' + JSON.stringify(all)])])
  }
  if (hm.value.type !== 'object') return null
  const edits = []
  const missing = []
  for (const n of names) {
    const ev = hm.value.members.find((m) => m.key === n)
    if (!ev) { missing.push(n); continue }
    if (ev.value.type !== 'array') return null
    edits.push(append(ev.value, [(ind) => pretty(groups[n], ind)], [JSON.stringify(groups[n])]))
  }
  if (missing.length) edits.push(append(hm.value, missing.map((n) => member(n, [groups[n]])), missing.map((n) => JSON.stringify(n) + ': ' + JSON.stringify([groups[n]]))))
  return apply(text, edits)
}

const withoutOurs = (settings) => without(settings, ours)

function ourGroups(port, secret) {
  const base = 'http://127.0.0.1:' + port + MARK + secret + '/'
  return {
    PermissionRequest: { matcher: '*', hooks: [{ type: 'http', url: base + 'permission', timeout: PERMISSION_TIMEOUT_S }] },
    PreToolUse: { matcher: 'AskUserQuestion', hooks: [{ type: 'http', url: base + 'pretooluse', timeout: QUESTION_TIMEOUT_S }] },
    Notification: { matcher: '*', hooks: [{ type: 'http', url: base + 'notification', timeout: NOTIFY_TIMEOUT_S }] },
  }
}

const oursOrRelay = (h) => ours(h) || relay(h)

function withOurs(settings, port, secret) {
  const s = without(settings, oursOrRelay)
  s.hooks = s.hooks || {}
  const g = ourGroups(port, secret)
  for (const ev of Object.keys(g)) s.hooks[ev] = (s.hooks[ev] || []).concat([g[ev]])
  return s
}

const editWithOurs = (port, secret) => (raw, unit, nl) => {
  const cut = cutHooks(raw, oursOrRelay)
  return cut === null ? null : addHooks(cut, ourGroups(port, secret), unit, nl)
}
const editWithoutOurs = (raw) => cutHooks(raw, ours)

function kinds(settings) {
  const s = settings && settings.hooks
  const out = new Set()
  if (!s || typeof s !== 'object') return out
  for (const list of Object.values(s)) {
    if (!Array.isArray(list)) continue
    for (const m of list) for (const h of (m && Array.isArray(m.hooks) ? m.hooks : [])) if (ours(h)) out.add(h.url.split('/').pop())
  }
  return out
}

const installed = (settings) => kinds(settings).size > 0

function update(file, change, edit) {
  let raw = null
  try { raw = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code !== 'ENOENT') throw e }
  let mode = 0o600
  try { mode = fs.statSync(file).mode & 0o777 } catch {  }
  const write = (f, text) => { fs.writeFileSync(f, text, { mode }); try { fs.chmodSync(f, mode) } catch {  } }
  let settings = {}
  const empty = raw !== null && raw.trim() === ''
  if (raw !== null && !empty) {
    try { settings = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw) } catch (e) {
      throw new Error('it is not valid JSON, so it was left as it is: ' + e.message)
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('it is not a JSON object, so it was left as it is')
  }
  const next = change(settings)
  if (JSON.stringify(next) === JSON.stringify(settings)) return { changed: false }
  let backup = null
  if (raw !== null && !empty) {
    backup = file + '.before-claude-hub-' + new Date().toISOString().replace(/[:.]/g, '-')
    write(backup, raw)
  }
  const indent = raw ? ((/^﻿?\{\r?\n([ \t]+)"/.exec(raw) || [])[1] || '  ') : '  '
  const nl = raw && raw.includes('\r\n') ? '\r\n' : '\n'
  let out = null
  if (edit && raw !== null && !empty) {
    try {
      const t = edit(raw, indent, nl)
      if (t !== null && JSON.stringify(JSON.parse(t.charCodeAt(0) === 0xfeff ? t.slice(1) : t)) === JSON.stringify(next)) out = t
    } catch { out = null }
  }
  if (out === null) {
    out = JSON.stringify(next, null, indent)
    if (nl === '\r\n') out = out.replace(/\n/g, '\r\n')
    if (!raw || /\r?\n$/.test(raw)) out += nl
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  write(tmp, out)
  fs.renameSync(tmp, file)
  return { changed: true, backup }
}

function targets(o) {
  if (o.file) return [o.file]
  return [settingsPath(o.home)]
}

function leftovers(o) {
  if (o.file) return []
  const home = o.home || os.homedir()
  const wins = path.join(o.switcherRoot || process.env.CLAUDE_SWITCHER_ROOT || path.join(home, '.claude-switcher'), 'windows')
  let names = []
  try { names = fs.readdirSync(wins) } catch { return [] }
  return names.map((n) => path.join(wins, n, 'settings.json')).filter((f) => fs.existsSync(f))
}

function each(o, change, more, edit) {
  const main = targets(o)
  return main.concat(more || []).map((file, i) => {
    const extra = i >= main.length ? { leftover: true } : {}
    try { return Object.assign({ file }, update(file, change, edit), extra) } catch (e) { return Object.assign({ file, error: e.message }, extra) }
  })
}

function install(opts) {
  const o = opts || {}
  const r = each(o, (s) => withOurs(s, o.port, o.secret), [], editWithOurs(o.port, o.secret))
  return o.file ? r[0] : r
}

function uninstall(opts) {
  const o = opts || {}
  const r = each(o, withoutOurs, leftovers(o), editWithoutOurs)
  return o.file ? r[0] : r
}

if (require.main === module) {
  const { loadHookSecret, PORT, DATA } = require('./server')
  const cmd = process.argv[2]
  const report = (results, did) => {
    if (process.argv.includes('--json')) { console.log(JSON.stringify({ results: results.map((r) => ({ file: r.file, changed: !!r.changed, error: r.error || null, leftover: !!r.leftover })) })); return }
    for (const r of results) {
      console.log((r.error ? 'left alone  ' : r.changed ? did.padEnd(12) : 'unchanged   ') + r.file + (r.error ? '  (' + r.error + ')' : ''))
      if (r.backup) console.log('            a copy of it as it was: ' + r.backup)
    }
  }
  if (cmd === 'install') {
    report(install({ port: PORT, secret: loadHookSecret(DATA) }), 'updated')
    if (!process.argv.includes('--json')) console.log('Chats pick the change up by themselves; nothing needs a reload.')
  } else if (cmd === 'uninstall') {
    report(uninstall({}), 'removed')
  } else if (cmd === 'status') {
    const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} } }
    for (const file of targets({})) {
      const k = kinds(read(file))
      console.log((KINDS.every((x) => k.has(x)) ? 'installed   ' : k.size ? 'out of date ' : 'not there   ') + file)
    }
    for (const file of leftovers({})) {
      if (kinds(read(file)).size) console.log('left over   ' + file + '  (npm run hooks:uninstall takes it out)')
    }
  } else {
    console.log('Usage: node src/hooks.js install | uninstall | status')
    process.exitCode = 1
  }
}

module.exports = { KINDS, install, uninstall, installed, kinds, withOurs, withoutOurs, settingsPath, targets, leftovers, MARK, locate, cutHooks, addHooks }
