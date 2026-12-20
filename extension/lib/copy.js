const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const MANIFEST = 'files.json'
const PARTS = ['hub', 'node']

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    let size = 0
    fs.createReadStream(file)
      .on('data', (d) => { size += d.length; h.update(d) })
      .on('error', reject)
      .on('end', () => resolve({ size, sha256: h.digest('hex') }))
  })
}

function listFiles(dir, base, out) {
  out = out || []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) listFiles(full, base, out)
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'))
  }
  return out
}

async function pool(items, n, fn) {
  let i = 0
  const worker = async () => { while (i < items.length) { const k = i++; await fn(items[k], k) } }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
}

async function makeManifest(dir, extra) {
  const rels = []
  for (const part of PARTS) {
    const p = path.join(dir, part)
    if (fs.existsSync(p)) listFiles(p, dir, rels)
  }
  rels.sort()
  const files = {}
  await pool(rels, 16, async (rel) => { files[rel] = await hashFile(path.join(dir, ...rel.split('/'))) })
  const sorted = {}
  for (const rel of rels) sorted[rel] = files[rel]
  return Object.assign({ files: sorted }, extra || {})
}

function readManifest(file) {
  const m = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!m || typeof m.files !== 'object') throw new Error('The list of files in ' + file + ' is not readable.')
  return m
}

const macNote = (name) => name === '.DS_Store' || name.startsWith('._')

async function checkCopy(dir, manifest) {
  const bad = []
  const rels = Object.keys(manifest.files)
  const toHash = []
  for (const rel of rels) {
    let st = null
    try { st = fs.statSync(path.join(dir, ...rel.split('/'))) } catch {  }
    if (!st || !st.isFile() || st.size !== manifest.files[rel].size) bad.push(rel)
    else toHash.push(rel)
  }
  const listed = new Set(rels)
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = path.relative(dir, path.join(d, e.name)).split(path.sep).join('/')
      if (e.isDirectory()) walk(path.join(d, e.name))
      else if (e.isFile() && macNote(e.name)) continue
      else if (!listed.has(rel)) bad.push(rel)
    }
  }
  for (const part of PARTS) { try { walk(path.join(dir, part)) } catch {  } }
  if (!bad.length) {
    await pool(toHash, 16, async (rel) => {
      try {
        const h = await hashFile(path.join(dir, ...rel.split('/')))
        if (h.sha256 !== manifest.files[rel].sha256) bad.push(rel)
      } catch { bad.push(rel) }
    })
  }
  return { ok: rels.length > 0 && bad.length === 0, bad }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function removeDir(dir, tries) {
  for (let i = 0; ; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); return true } catch (e) {
      if (i >= (tries || 20)) return false
      await sleep(250)
    }
  }
}

async function install(o) {
  const { from, to, manifest } = o
  let repaired = false
  let bad = []
  if (fs.existsSync(to)) {
    const c = await checkCopy(to, manifest)
    if (c.ok) { for (const rel of programs(manifest)) runnable(path.join(to, ...rel.split('/'))); return { copied: false, repaired: false, bad: [] } }
    repaired = true
    bad = c.bad
  }
  const parent = path.dirname(to)
  fs.mkdirSync(parent, { recursive: true })
  const tmp = path.join(parent, '.incoming-' + path.basename(to) + '-' + process.pid + '-' + crypto.randomBytes(3).toString('hex'))
  try {
    const rels = Object.keys(manifest.files)
    const dirs = new Set(rels.map((rel) => path.dirname(path.join(tmp, ...rel.split('/')))))
    for (const d of dirs) fs.mkdirSync(d, { recursive: true })
    await pool(rels, 16, async (rel) => {
      await fs.promises.copyFile(path.join(from, ...rel.split('/')), path.join(tmp, ...rel.split('/')))
    })
    for (const rel of programs(manifest)) runnable(path.join(tmp, ...rel.split('/')))
    const c = await checkCopy(tmp, manifest)
    if (!c.ok) {
      const e = new Error('The Hub that came with the extension does not match its own list of files (' + c.bad.slice(0, 3).join(', ') +
        (c.bad.length > 3 ? ' and ' + (c.bad.length - 3) + ' more' : '') + '). Reinstall the extension.')
      e.code = 'BUNDLE_DAMAGED'
      throw e
    }
    if (fs.existsSync(to) && !(await removeDir(to))) {
      const e = new Error('Could not replace the damaged copy in ' + to + ': a file in it is in use.')
      e.code = 'COPY_BUSY'
      throw e
    }
    fs.renameSync(tmp, to)
  } finally {
    if (fs.existsSync(tmp)) await removeDir(tmp, 4)
  }
  return { copied: true, repaired, bad }
}

function runnable(file, platform) {
  if ((platform || process.platform) === 'win32') return true
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return false
    if ((st.mode & 0o111) !== 0o111) fs.chmodSync(file, (st.mode & 0o777) | 0o555)
    return (fs.statSync(file).mode & 0o100) !== 0
  } catch { return false }
}

const programs = (manifest) => Object.keys(manifest.files).filter((rel) => /^node\/bin\/[^/]+$/.test(rel))

function readCurrent(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!j || typeof j !== 'object') return null
    if ('version' in j && !(typeof j.version === 'string' && /^\d+\.\d+\.\d+$/.test(j.version))) return null
    return j
  } catch { return null }
}

function writeCurrent(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n')
  fs.renameSync(tmp, file)
}

const OURS = /^(\d+\.\d+\.\d+|\.incoming-.+|\.lock|current\.json(\.\d+\.tmp)?|uninstall\.json|editors\.json(\.lock|\.\d+-[0-9a-f]+\.tmp)?)$/

async function removeOlder(root, keep) {
  const gone = []
  let names = []
  try { names = fs.readdirSync(root, { withFileTypes: true }) } catch { return gone }
  for (const e of names) {
    if (!e.isDirectory() || e.name === keep || e.name === '.lock') continue
    if (!OURS.test(e.name)) continue
    if (e.name.startsWith('.incoming-') && e.name.includes('-' + process.pid + '-')) continue
    if (await removeDir(path.join(root, e.name), 8)) gone.push(e.name)
  }
  return gone
}

async function removeOurs(root, keep) {
  let names = []
  try { names = fs.readdirSync(root) } catch { return true }
  let ok = true
  for (const n of names) {
    if (!OURS.test(n) || (keep && keep.includes(n))) continue
    if (!(await removeDir(path.join(root, n), 40))) ok = false
  }
  try { fs.rmdirSync(root) } catch {  }
  return ok
}

module.exports = { MANIFEST, OURS, removeOurs, PARTS, runnable, programs, hashFile, listFiles, makeManifest, readManifest, checkCopy, install, removeDir, readCurrent, writeCurrent, removeOlder }
