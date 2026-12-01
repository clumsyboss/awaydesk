const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const LIST = 'editors.json'
const EDITORS = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.vscode-oss']
const NAME = /^clumsyboss\.awaydesk-/i

const norm = (s) => path.resolve(String(s)).replace(/[\\/]+$/, '').toLowerCase()

function going(f) {
  try { return !!(JSON.parse(fs.readFileSync(path.join(path.dirname(f), '.obsolete'), 'utf8')) || {})[path.basename(f)] } catch { return false }
}

function isOurs(f) {
  if (typeof f !== 'string' || !path.isAbsolute(f) || !NAME.test(path.basename(f))) return false
  try { return fs.statSync(f).isDirectory() && fs.existsSync(path.join(f, 'package.json')) } catch { return false }
}

function readRaw(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (j && typeof j === 'object' && !Array.isArray(j)) return Object.assign({}, j, { folders: Array.isArray(j.folders) ? j.folders : [] })
  } catch {  }
  return { folders: [] }
}

function listed(root) {
  const seen = new Set()
  const out = []
  for (const f of readRaw(path.join(root, LIST)).folders) {
    if (!isOurs(f) || seen.has(norm(f))) continue
    seen.add(norm(f))
    out.push(path.resolve(f))
  }
  return out
}

function tryRecord(root, ext) {
  if (!isOurs(ext) || !fs.existsSync(root)) return 'no'
  if (listed(root).some((f) => norm(f) === norm(ext))) return 'listed'
  const file = path.join(root, LIST)
  const lock = file + '.lock'
  try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }) } catch (e) {
    if (!e || e.code !== 'EEXIST') return 'failed'
    try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.unlinkSync(lock) } catch {  }
    return 'busy'
  }
  const tmp = file + '.' + process.pid + '-' + crypto.randomBytes(3).toString('hex') + '.tmp'
  let failed = false
  try {
    const j = readRaw(file)
    j.folders = listed(root).concat([path.resolve(ext)])
    fs.writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n', { flag: 'wx' })
    fs.renameSync(tmp, file)
  } catch {
    failed = true
    try { fs.unlinkSync(tmp) } catch {  }
  } finally {
    try { fs.unlinkSync(lock) } catch {  }
  }
  if (listed(root).some((f) => norm(f) === norm(ext))) return 'listed'
  return failed ? 'failed' : 'busy'
}

function record(root, ext) { return tryRecord(root, ext) === 'listed' }

function recorder(root, ext) {
  let gaveUp = false
  return function tick() {
    if (gaveUp) return false
    const r = tryRecord(root, ext)
    if (r === 'failed') gaveUp = true
    return r === 'listed'
  }
}

function otherInstalls(home, root, self) {
  const found = []
  const add = (f) => { if (!going(f) && (!self || norm(f) !== norm(self)) && !found.some((g) => norm(g) === norm(f))) found.push(f) }
  for (const e of EDITORS) {
    const dir = path.join(home, e, 'extensions')
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const n of names) if (NAME.test(n)) add(path.join(dir, n))
  }
  if (root) for (const f of listed(root)) add(f)
  return found
}

module.exports = { LIST, EDITORS, NAME, otherInstalls, listed, record, tryRecord, recorder, isOurs }
