const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const MARKER = 'uninstall.json'
const LIST = 'editors.json'
const LOG = 'awaydesk-uninstall.log'
const LOCK = 'awaydesk-uninstall.lock'
const LOCK_STALE_MS = 15 * 60 * 1000
const MAX_TRIES = 3
const EDITORS = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.vscode-oss']
const NAME = /^clumsyboss\.awaydesk-/i
const OURS = /^(\d+\.\d+\.\d+|\.incoming-.+|\.lock|current\.json(\.\d+\.tmp)?|uninstall\.json|editors\.json(\.lock|\.\d+-[0-9a-f]+\.tmp)?)$/

function rootOf(env, home, platform) {
  if ((platform || process.platform) === 'darwin') return path.join(home, 'Library', 'Application Support', 'Awaydesk')
  return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Awaydesk')
}

function places(env, platform) {
  env = env || process.env
  const home = os.homedir()
  const root = rootOf(env, home, platform)
  const data = env.CLAUDE_HUB_HOME || path.join(home, '.claude-hub')
  return { home, root, marker: path.join(root, MARKER), list: path.join(root, LIST), data, made: path.join(data, 'made-by-awaydesk'),
    log: path.join(os.tmpdir(), LOG), lock: path.join(os.tmpdir(), LOCK) }
}

const norm = (s) => path.resolve(String(s)).replace(/[\\/]+$/, '').toLowerCase()
const inside = (f, d) => norm(f).startsWith(norm(d) + path.sep)

function going(f) {
  try { return !!(JSON.parse(fs.readFileSync(path.join(path.dirname(f), '.obsolete'), 'utf8')) || {})[path.basename(f)] } catch { return false }
}

function listed(root) {
  let folders = []
  try { const j = JSON.parse(fs.readFileSync(path.join(root, LIST), 'utf8')); if (j && Array.isArray(j.folders)) folders = j.folders } catch {  }
  return folders.filter((f) => {
    if (typeof f !== 'string' || !path.isAbsolute(f) || !NAME.test(path.basename(f))) return false
    try { return fs.statSync(f).isDirectory() && fs.existsSync(path.join(f, 'package.json')) } catch { return false }
  }).map((f) => path.resolve(f))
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

function logger(file) {
  const log = (s) => { try { fs.appendFileSync(file, new Date().toISOString() + '  ' + s + os.EOL) } catch {  } }
  return { log, end: () => { try { fs.appendFileSync(file, os.EOL) } catch {  } } }
}

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return !!(e && e.code === 'EPERM') }
}

function takeLock(file) {
  for (let i = 0; i < 3; i++) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now(), by: 'hub' }), { flag: 'wx' })
      return true
    } catch (e) {
      if (!e || e.code !== 'EEXIST') return true
    }
    let held = null
    try { held = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {  }
    if (held && held.pid && alive(held.pid) && Date.now() - Number(held.at || 0) < LOCK_STALE_MS) return false
    if (!held) {
      const end = Date.now() + 200
      while (Date.now() < end) {  }
      try { held = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {  }
      if (held && held.pid && alive(held.pid)) return false
    }
    try { fs.unlinkSync(file) } catch {  }
  }
  return false
}

function dropLock(file) {
  try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.unlinkSync(file) } catch {  }
}

function triesOf(note) {
  const n = note && Number(note.tries)
  return Number.isInteger(n) && n > 0 ? n : 0
}

function pending(hubDir, env, platform) {
  const sys = platform || process.platform
  if (sys !== 'win32' && sys !== 'darwin') return null
  const p = places(env, sys)
  if (!inside(hubDir, p.root) || !fs.existsSync(p.marker)) return null
  let note = {}
  try { note = JSON.parse(fs.readFileSync(p.marker, 'utf8')) || {} } catch {  }
  return { p, note }
}

function atStart(hubDir) {
  const left = pending(hubDir)
  if (!left) return false
  const others = otherInstalls(left.p.home, left.p.root)
  if (others.length) {
    try { fs.unlinkSync(left.p.marker) } catch {  }
    const L = logger(left.p.log)
    L.log('The Hub was started and found the note of an earlier uninstall, but Awaydesk is installed again (' + others.join(', ') + '), so nothing was removed and the note was deleted; the Hub starts as usual.')
    L.end()
    return false
  }
  if (triesOf(left.note) >= MAX_TRIES) {
    try {
      const s = require('./autostart').signInStep()
      if (s.ok) { const L = logger(left.p.log); L.log('The start at sign-in could not be taken away earlier; now it is: ' + s.text); L.end() }
    } catch {  }
    return true
  }
  cp.spawn(process.execPath, [__filename, '--finish'], { cwd: os.tmpdir(), detached: true, stdio: 'ignore', windowsHide: true }).unref()
  return true
}

function runRemove(keepData) {
  return new Promise((resolve) => {
    const child = cp.spawn(process.execPath, [path.join(__dirname, 'remove.js'), '--yes', '--json'].concat(keepData ? ['--keep-data'] : []),
      { cwd: path.join(__dirname, '..'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    const timer = setTimeout(() => { try { child.kill() } catch {  } }, 180000)
    const done = (code) => {
      clearTimeout(timer)
      const steps = []
      for (const line of out.split(/\r?\n/)) { try { const s = JSON.parse(line); if (s && s.step) steps.push(s) } catch {  } }
      resolve({ code, steps, out })
    }
    child.on('error', (e) => { out += e.message; done(null) })
    child.on('close', done)
  })
}

function deleteAfterExit(root, own, platform) {
  if (!/^\d+\.\d+\.\d+$/.test(own) || path.basename(root) !== 'Awaydesk' || !path.isAbsolute(root) || /^[\\/]{2}/.test(root)) return null
  if ((platform || process.platform) !== 'win32') {
    try { fs.rmSync(path.join(root, own), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { return null }
    try { fs.rmdirSync(root) } catch {  }
    return process.pid
  }
  const line = 'set /p x= & (for /l %i in (1,1,3000) do @if exist ' + own + ' rmdir /s /q ' + own + ' 2>nul) & cd .. & rmdir Awaydesk 2>nul'
  const comspec = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
  const child = cp.spawn(comspec, ['/d', '/q', '/v:off', '/c', line], { cwd: root, detached: true, windowsHide: true, windowsVerbatimArguments: true, stdio: ['pipe', 'ignore', 'ignore'] })
  child.on('error', () => {  })
  child.unref()
  return child.pid || null
}

function deletedSentence(at, root, pid, platform) {
  if ((platform || process.platform) !== 'win32') {
    return pid ? 'Deleted ' + at + ', and then ' + root + ' if it was empty.' : 'Could not delete ' + at + '; it stays, and nothing runs from it any more.'
  }
  return pid ? 'Asked Windows to delete ' + at + ' and then ' + root + ' (when empty) once this program has ended (process ' + pid + ').'
    : 'Could not ask Windows to delete ' + at + ' once this program has ended; it stays, and nothing runs from it any more.'
}

async function finish() {
  const p = places()
  const L = logger(p.log)
  const log = L.log
  let note = {}
  try { note = JSON.parse(fs.readFileSync(p.marker, 'utf8')) || {} } catch {  }
  log('The Hub was started and found that Awaydesk\'s uninstall was not finished (asked ' + (note.at || 'at an unknown time') + ' from ' + (note.extension || 'an unknown folder') +
    '); it does not start, and the removal is finished now (process ' + process.pid + ').')
  if (!takeLock(p.lock)) {
    log('Another removal is already running, so this one stops; the Hub was not started.')
    L.end()
    return
  }
  let left = null
  try {
    if (!fs.existsSync(p.marker)) { log('The note is gone (the other removal finished), so nothing more was done.'); return }
    const others = otherInstalls(p.home, p.root)
    if (others.length) {
      try { fs.unlinkSync(p.marker) } catch {  }
      log('Awaydesk is installed again (' + others.join(', ') + '), so nothing was removed and the note was deleted; the Hub is started as usual.')
      cp.spawn(process.execPath, [path.join(__dirname, 'launch.js')], { cwd: path.join(__dirname, '..'), detached: true, stdio: 'ignore', windowsHide: true }).unref()
      return
    }
    const tries = triesOf(note) + 1
    let counted = true
    try { fs.writeFileSync(p.marker, JSON.stringify(Object.assign({}, note, { tries }))) } catch { counted = false }
    const lastTry = !counted || tries >= MAX_TRIES
    const keepData = !fs.existsSync(p.made)
    const r = await runRemove(keepData)
    log('Ran the Hub\'s remove.js with ' + process.execPath + ' from ' + path.join(__dirname, '..') + ': exit code ' + r.code + '.')
    for (const s of r.steps) if (s.step !== 'done') log('  ' + s.step + ': ' + (s.ok ? 'fine' : 'NOT DONE') + (s.changed ? ', changed' : '') + (s.text ? ': ' + s.text : ''))
    if (r.code !== 0) log('  its output: ' + String(r.out).trim().slice(0, 2000))
    if (keepData) log('Kept the data folder ' + p.data + ': it was there before Awaydesk was set up.')
    const removed = r.code === 0 && r.steps.some((s) => s.step === 'done' && s.ok)
    let signInGone = r.steps.some((s) => s.step === 'sign-in' && s.ok)
    if (!signInGone && lastTry) {
      let s
      try { s = require('./autostart').signInStep() } catch (e) { s = { ok: false, text: 'Could not be done: ' + ((e && e.message) || e) } }
      signInGone = !!s.ok
      log('The removal did not end completely ' + (counted ? tries + ' times' : 'and its tries cannot be counted') + ', so it is not tried again: the start at sign-in was taken away directly (' + (s.ok ? 'fine' : 'NOT DONE') + (s.text ? ': ' + s.text : '') + ').')
    }
    const own = inside(process.execPath, p.root) ? path.relative(p.root, process.execPath).split(path.sep)[0] : null
    let ok = true
    const del = (n) => {
      try { fs.rmSync(path.join(p.root, n), { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }) } catch { ok = false; log('Could not delete ' + path.join(p.root, n) + '.') }
    }
    let names = []
    try { names = fs.readdirSync(p.root) } catch {  }
    for (const n of names) if (OURS.test(n) && n !== own && n !== MARKER && n !== LIST) del(n)
    const done = removed && ok
    const mayRestart = !done && !signInGone
    if (!mayRestart) { del(MARKER); del(LIST) }
    const keepOwn = mayRestart && !!own
    if (own && !keepOwn) left = own
    else if (!own && !mayRestart) { try { fs.rmdirSync(p.root) } catch {  } }
    const except = (own ? ['the copy this program runs from'] : []).concat(mayRestart ? ['the note for the Hub'] : [])
    log((ok ? 'Deleted' : 'Deleted part of') + ' what Awaydesk had in ' + p.root + (except.length ? ', except ' + except.join(' and ') : '') + '.')
    if (!done) {
      log(keepOwn
        ? 'The removal did not end completely, so the note and this copy stay: the start at sign-in still runs this copy, which tries again then (once per start, up to ' + MAX_TRIES + ' tries; this was try ' + tries + ').'
        : 'The removal did not end completely; the start at sign-in is gone, so nothing tries again, and the note and the list were deleted too.')
    }
    log('Result: ' + (done ? 'done' : 'partly') + '.')
  } catch (e) {
    log('Failed: ' + (e && e.stack ? e.stack : e))
  } finally {
    dropLock(p.lock)
  }
  if (left) {
    const at = path.join(p.root, left)
    log(deletedSentence(at, p.root, deleteAfterExit(p.root, left)))
  }
  L.end()
}

module.exports = { MAX_TRIES, MARKER, LIST, LOG, LOCK, OURS, EDITORS, NAME, rootOf, places, otherInstalls, listed, pending, atStart, takeLock, finish, deleteAfterExit, deletedSentence }

if (require.main === module && process.argv[2] === '--finish') {
  const done = () => process.exit(0)
  finish().then(done, done)
}
