const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const { FileError, key } = require('./files')
const { cleanEnv } = require('./actions')

const WIN = process.platform === 'win32'
const NO_GIT = 'Git isn’t installed on this PC.'
const NOT_REPO = 'This folder isn’t a git repository.'
const CANT_READ = 'Git couldn’t read this folder.'
const TOO_LONG = 'Git took too long to answer.'
const UNSAFE = 'This repository’s settings couldn’t be read safely.'
const HIDDEN = 'This repository keeps its data where a device may not look.'
const TOO_OLD = 'Git on this PC is too old: version 2.31 or later is needed.'
const LFS_NOTE = 'Kept in Git LFS: changes are not shown here.'
const FILTER_NOTE = 'Kept through a filter: changes are not shown here.'
const KEPT_BY = ['lfs']
const NAMES_CAP = 256 * 1024
const MAX_FILTERS = 2000
const MAX_ALTERNATES = 50
const MAX_GIT_ENTRIES = 1000000
const MAX_GIT_LISTINGS = 2000
const FANOUT_LISTINGS = 260
const MAX_GIT_LINKS = 200

class GitFail extends FileError {
  constructor(message, status, stderr, exitCode) { super(message, status); this.stderr = stderr; this.exitCode = exitCode }
}

const NO_HOOKS = path.join(os.tmpdir(), 'remote-cc-hub-no-hooks-' + crypto.randomBytes(8).toString('hex'))
const SAFE = ['--no-pager',
  '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + NO_HOOKS, '-c', 'core.quotepath=false', '-c', 'core.pager=cat',
  '-c', 'diff.external=', '-c', 'diff.relative=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false',
  '-c', 'diff.autoRefreshIndex=false',
  '-c', 'color.ui=false', '-c', 'protocol.allow=never', '-c', 'log.showSignature=false', '-c', 'log.decorate=false',
  '-c', 'log.follow=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'submodule.recurse=false',
  '-c', 'status.submoduleSummary=false', '-c', 'diff.ignoreSubmodules=all', '-c', 'core.virtualFilesystem=',
  '-c', 'i18n.logOutputEncoding=UTF-8']

const MAC_GIT_MORE = ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git']
const MAC_GIT_REAL = ['/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git']
function macGit(t, isFile) {
  if (t !== '/usr/bin/git') return t
  for (const r of MAC_GIT_REAL) if (isFile(r)) return r
  return null
}

function locateGit(env, platform) {
  const MAC = (platform || process.platform) === 'darwin'
  const e = env || process.env
  const pathVar = WIN ? (e.Path || e.PATH || '') : (e.PATH || '')
  const dirs = pathVar.split(path.delimiter).map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => d && path.isAbsolute(d))
  const names = WIN ? ['git.exe'] : ['git']
  const tries = []
  for (const d of dirs) for (const n of names) tries.push(path.join(d, n))
  if (WIN) {
    for (const base of [e.ProgramW6432, e.ProgramFiles, e['ProgramFiles(x86)'], e.LOCALAPPDATA && path.join(e.LOCALAPPDATA, 'Programs')]) {
      if (base) tries.push(path.join(base, 'Git', 'cmd', 'git.exe'))
    }
  }
  if (MAC) for (const t of MAC_GIT_MORE) if (!tries.includes(t)) tries.push(t)
  const isFile = (f) => { try { return fs.statSync(f).isFile() } catch { return false } }
  for (const t of tries) {
    let st
    try { st = fs.statSync(t) } catch { continue }
    if (!st.isFile()) continue
    if (MAC) { const r = macGit(t, isFile); if (r) return r; continue }
    if (WIN && /[\\/](cmd|bin)[\\/]git\.exe$/i.test(t)) {
      for (const sub of ['mingw64', 'clangarm64', 'mingw32']) {
        const inner = path.join(path.dirname(path.dirname(t)), sub, 'bin', 'git.exe')
        try { if (fs.statSync(inner).isFile()) return inner } catch {  }
      }
    }
    return t
  }
  return null
}
let foundGit
function findGit(env) {
  if (foundGit === undefined) foundGit = locateGit(env)
  return foundGit
}

function gitEnv(env, config) {
  const src = env || process.env
  const out = cleanEnv(src)
  let ceiling = null
  for (const k of Object.keys(out)) {
    if (/^GIT_CEILING_DIRECTORIES$/i.test(k)) ceiling = out[k]
    if (/^GIT_/i.test(k) || /^(SSH_ASKPASS|SSH_ASKPASS_REQUIRE|PAGER|LESS|EDITOR|VISUAL|XDG_CONFIG_HOME_GIT)$/i.test(k)) delete out[k]
  }
  Object.assign(out, {
    GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ALLOW_PROTOCOL: 'none', GIT_PAGER: 'cat', PAGER: 'cat', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never', LC_ALL: 'C',
  })
  if (ceiling) out.GIT_CEILING_DIRECTORIES = ceiling
  const list = config || []
  if (list.length) {
    out.GIT_CONFIG_COUNT = String(list.length)
    list.forEach(([k, v], i) => { out['GIT_CONFIG_KEY_' + i] = k; out['GIT_CONFIG_VALUE_' + i] = v })
  }
  return out
}

function endTree(child) {
  if (!child || !child.pid) return
  if (WIN) {
    const tk = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    let k
    try { k = spawn(tk, ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }) } catch { k = null }
    const last = () => { try { child.kill('SIGKILL') } catch {  } }
    if (k) { k.on('error', last); k.on('exit', last) } else last()
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch {  } }
  }
}

function runGit(o) {
  return new Promise((resolve, reject) => {
    if (!o.exe) { reject(new GitFail(NO_GIT, 500)); return }
    let child
    try {
      child = spawn(o.exe, SAFE.concat(o.args), { cwd: o.cwd, env: gitEnv(o.env, o.config), shell: false, windowsHide: true, detached: !WIN, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch { reject(new GitFail(NO_GIT, 500)); return }
    const chunks = []
    let size = 0
    let errText = ''
    let settled = false
    const finish = (fn, end) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (end) {
        endTree(child)
        try { child.stdout.destroy() } catch {  }
        try { child.stderr.destroy() } catch {  }
      }
      fn()
    }
    const timer = setTimeout(() => finish(() => reject(new GitFail(TOO_LONG, 504)), true), o.timeoutMs)
    child.stdout.on('data', (d) => {
      if (settled) return
      const room = o.cap - size
      if (d.length >= room) {
        if (room > 0) chunks.push(d.subarray(0, room))
        finish(() => resolve({ out: Buffer.concat(chunks).toString('utf8'), cut: true }), true)
        return
      }
      chunks.push(d)
      size += d.length
    })
    child.stderr.on('data', (d) => { if (errText.length < 16384) errText += d.toString('utf8') })
    child.stdout.on('error', () => {  })
    child.stderr.on('error', () => {  })
    child.on('error', (e) => finish(() => reject(e && e.code === 'ENOENT' ? new GitFail(NO_GIT, 500) : new GitFail(CANT_READ, 500)), true))
    child.on('close', (code) => finish(() => {
      const out = Buffer.concat(chunks).toString('utf8')
      if (code !== 0) return reject(new GitFail(/not a git repository/i.test(errText) ? NOT_REPO : CANT_READ, 400, errText, code))
      resolve({ out, cut: false })
    }))
  })
}

function real(p) {
  try { return fs.realpathSync.native(p) } catch { return null }
}
function dataHome(p) {
  let home = p
  for (let cur = p; ;) {
    if (path.basename(cur).toLowerCase() === '.git') home = path.dirname(cur)
    const up = path.dirname(cur)
    if (up === cur) break
    cur = up
  }
  return home
}

function alternates(objects) {
  const out = []
  const walk = (dir, depth) => {
    let text
    try { text = fs.readFileSync(path.join(dir, 'info', 'alternates'), 'utf8') } catch (e) {
      if (e && e.code === 'ENOENT') return
      throw new GitFail(UNSAFE, 500)
    }
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\r$/, '')
      if (!line.trim() || line.startsWith('#')) continue
      if (depth >= 5 || out.length >= MAX_ALTERNATES || line.startsWith('"')) throw new GitFail(UNSAFE, 500)
      const r = real(path.resolve(dir, line))
      if (!r) throw new GitFail(UNSAFE, 500)
      out.push(r)
      walk(r, depth + 1)
    }
  }
  walk(objects, 0)
  return out
}

async function openRepo(run, cwd, files) {
  let r
  try { r = await run(['rev-parse', '--path-format=absolute', '--is-inside-work-tree', '--absolute-git-dir', '--git-common-dir', '--show-toplevel', '--show-prefix'], 64 * 1024) } catch (e) {
    if (e.status === 400) throw new GitFail(NOT_REPO, 400)
    throw e
  }
  const lines = r.cut ? [] : r.out.replace(/\n$/, '').split('\n')
  if (lines.length !== 5 || lines[0] !== 'true') {
    let v = null
    try { v = /git version (\d+)\.(\d+)/.exec((await run(['version'], 4096)).out) } catch {  }
    if (v && (Number(v[1]) < 2 || (Number(v[1]) === 2 && Number(v[2]) < 31))) throw new GitFail(TOO_OLD, 500)
    throw new GitFail(NOT_REPO, 400)
  }
  const [, gitDir, commonDir, topLine, prefix] = lines
  const top = real(topLine)
  const gd = real(gitDir)
  const cd = real(commonDir)
  const here = real(cwd)
  if (!top || !gd || !cd || !here) throw new GitFail(CANT_READ, 400)
  if (key(path.join(top, ...prefix.split('/').filter(Boolean))) !== key(here)) throw new GitFail(HIDDEN, 403)
  const objects = real(path.join(cd, 'objects'))
  if (!objects) throw new GitFail(CANT_READ, 400)
  const alts = alternates(objects)
  const links = []
  const budget = walkBudget(1 + alts.length)
  for (const d of new Set([gd, cd])) { linksIn(d, 0, links, budget); linksIn(real(path.join(d, 'refs')) || path.join(d, 'refs'), 64, links, budget) }
  for (const o of [objects].concat(alts)) linksIn(o, 1, links, budget)
  const places = [top, dataHome(gd), dataHome(cd), dataHome(objects)].concat(alts.map(dataHome), links.map(dataHome))
  if (!places.every((p) => files.gitPlaceOk(p, here))) throw new GitFail(HIDDEN, 403)
  let names
  try { names = await run(['config', '-z', '--name-only', '--get-regexp', '^filter\\.'], NAMES_CAP) } catch (e) {
    if (!(e instanceof GitFail && e.status === 400 && e.exitCode === 1 && !(e.stderr || '').trim())) throw new GitFail(UNSAFE, 500)
    names = { out: '', cut: false }
  }
  if (names.cut) throw new GitFail(UNSAFE, 500)
  const seen = new Set()
  for (const rec of names.out.split('\0')) {
    if (!rec) continue
    if (!rec.startsWith('filter.') || /\n/.test(rec)) throw new GitFail(UNSAFE, 500)
    if (rec.indexOf('.', 7) === -1) continue
    seen.add(rec.slice(7, rec.lastIndexOf('.')))
  }
  if (seen.size > MAX_FILTERS) throw new GitFail(UNSAFE, 500)
  const config = []
  for (const n of seen) {
    const f = 'filter.' + n + '.'
    config.push([f + 'clean', ''], [f + 'smudge', ''], [f + 'process', ''], [f + 'required', 'false'])
  }
  return { top: path.resolve(topLine), prefix, config, filters: [...seen] }
}

function walkBudget(objectDirs) {
  return { n: MAX_GIT_ENTRIES, dirs: MAX_GIT_LISTINGS + FANOUT_LISTINGS * objectDirs, links: MAX_GIT_LINKS, seen: new Map() }
}

function linksIn(dir, depth, out, budget) {
  const left = budget || walkBudget(1)
  const k = key(dir)
  if (left.seen.has(k) && left.seen.get(k) >= depth) return
  left.seen.set(k, depth)
  if (--left.dirs < 0) throw new GitFail(UNSAFE, 500)
  let list
  try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return
    throw new GitFail(UNSAFE, 500)
  }
  if ((left.n -= list.length) < 0) throw new GitFail(UNSAFE, 500)
  for (const e of list) {
    const p = path.join(dir, e.name)
    let link = e.isSymbolicLink()
    let folder = e.isDirectory()
    if (link) {
      let st
      try { st = fs.lstatSync(p) } catch { throw new GitFail(HIDDEN, 403) }
      link = st.isSymbolicLink()
      folder = st.isDirectory()
    }
    if (link) {
      if (--left.links < 0) throw new GitFail(UNSAFE, 500)
      const r = real(p)
      if (!r) throw new GitFail(HIDDEN, 403)
      out.push(r)
      if (depth > 0) linksIn(r, depth - 1, out, left)
    } else if (depth > 0 && folder) linksIn(p, depth - 1, out, left)
  }
}

async function filteredPaths(run, paths, filters) {
  const out = new Map()
  if (!filters || !filters.length || !paths.length) return out
  const defined = new Set(filters.filter((n) => KEPT_BY.includes(n)))
  for (let i = 0; i < paths.length;) {
    const chunk = []
    let len = 0
    while (i < paths.length && (chunk.length === 0 || len + paths[i].length < 24000)) { len += paths[i].length + 3; chunk.push(paths[i++]) }
    const r = await run(['check-attr', '-z', 'filter', '--'].concat(chunk))
    const f = r.out.split('\0')
    if (r.cut || f.length !== chunk.length * 3 + 1) throw new GitFail(CANT_READ, 500)
    chunk.forEach((p, j) => { const v = f[j * 3 + 2]; if (defined.has(v)) out.set(p, v) })
  }
  return out
}
const filterNote = (name) => (name === 'lfs' ? LFS_NOTE : FILTER_NOTE)

module.exports = { GitFail, SAFE, locateGit, macGit, MAC_GIT_REAL, findGit, gitEnv, runGit, openRepo, dataHome, filteredPaths, filterNote, NO_GIT, NOT_REPO, CANT_READ, TOO_LONG, UNSAFE, HIDDEN, TOO_OLD }
