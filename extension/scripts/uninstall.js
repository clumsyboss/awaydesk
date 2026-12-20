#!/usr/bin/env node
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const LOG = 'awaydesk-uninstall.log'
const LOCK = 'awaydesk-uninstall.lock'
const LOCK_STALE_MS = 15 * 60 * 1000
const CARRY = ['scripts/uninstall.js', 'lib/places.js', 'lib/remove.js', 'lib/copy.js', 'lib/hub.js', 'lib/editors.js']
const KIT = ['hooks.js', 'autostart.js', 'hello.js']
const SYSTEMS = ['win32', 'darwin']

function otherInstalls(home, self, root) {
  return require('../lib/editors').otherInstalls(home, root || null, self)
}

function logger(file) {
  const lines = []
  const log = (s) => {
    const line = new Date().toISOString() + '  ' + s
    lines.push(line)
    try { fs.appendFileSync(file, line + os.EOL) } catch {  }
  }
  return { lines, log, end: () => { try { fs.appendFileSync(file, os.EOL) } catch {  } } }
}

function look(env, extensionPath, self, platform) {
  const { places } = require('../lib/places')
  const copy = require('../lib/copy')
  const p = places({ env, extensionPath, platform })
  const others = otherInstalls(p.home, self || p.extensionPath, p.root)
  const cur = copy.readCurrent(p.current)
  return { p, others, setUp: !!(cur && cur.setUp), cur }
}

function dropMarker(p) {
  try { fs.unlinkSync(p.marker) } catch {  }
}

async function essentials(kit, p) {
  const auto = () => require(path.join(kit, 'autostart.js'))
  const hooks = () => require(path.join(kit, 'hooks.js'))
  const steps = []
  const step = async (name, fn) => {
    let r
    try { r = await fn() } catch (e) { r = { ok: false, changed: false, text: 'Could not be done: ' + ((e && e.message) || e) } }
    steps.push(Object.assign({ step: name }, r))
  }
  await step('sign-in', async () => {
    return auto().signInStep(require('../lib/remove').startupFolder(p))
  })
  await step('stop', async () => {
    const a = auto()
    if (!(await a.portBusy(p.port))) return { ok: true, changed: false, text: 'The Hub was not running.' }
    let secret = null
    try { secret = fs.readFileSync(path.join(p.data, 'hook-secret'), 'utf8').trim() } catch {  }
    if (!secret || !(await a.askToStop(p.port, secret))) return { ok: false, changed: false, text: 'Something on port ' + p.port + ' did not prove it is this Hub, so it was left alone.' }
    const end = Date.now() + 25000
    while (Date.now() < end && (await a.portBusy(p.port))) await new Promise((r) => setTimeout(r, 250))
    const gone = !(await a.portBusy(p.port))
    return { ok: gone, changed: true, text: gone ? 'Stopped the Hub.' : 'Asked the Hub to stop, but it is still running.' }
  })
  await step('hooks', async () => {
    const results = hooks().uninstall({ home: p.home })
    const bad = results.filter((r) => r.error)
    const changed = results.filter((r) => r.changed)
    if (bad.length) return { ok: false, changed: changed.length > 0, text: 'Could not change ' + bad.map((r) => r.file + ' (' + r.error + ')').join(', ') + '.' }
    return { ok: true, changed: changed.length > 0, text: changed.length ? 'Took the Hub\'s hooks out of ' + changed.map((r) => r.file).join(', ') + '.' : 'The Hub\'s hooks were not in Claude Code\'s settings.' }
  })
  return steps
}

function tell(log, p, r) {
  if (r.result === 'kept') log('Awaydesk is still installed in another editor (' + r.others.join(', ') + '), so nothing was removed: the Hub, its data and Remote access stay for it.')
  else if (r.result === 'nothing') log('Nothing was set up (no ' + p.root + '), so nothing was changed.')
  else {
    if (r.ran) log('Ran the Hub\'s remove.js with ' + r.ran.node + ' from ' + r.ran.hub + ': exit code ' + r.code + '.')
    else if (r.essentials) log('No copy of the Hub was left to run its remove.js with, so only the essential steps were done, with the few Hub files carried along:')
    else if (r.setUp) log('No copy of the Hub was left to run its remove.js with, so the Hub, its start at sign-in and its hooks in Claude Code\'s settings could not be removed: only Awaydesk\'s own folder was.')
    else log('Setup was never finished, so only Awaydesk\'s own folder was removed.')
    for (const s of r.essentials || r.steps) log('  ' + s.step + ': ' + (s.ok ? 'fine' : 'NOT DONE') + (s.changed ? ', changed' : '') + (s.text ? ': ' + s.text : ''))
    if (r.essentials) log('Not done without the Hub\'s remove.js: asking the Awaydesk (beta) service to forget this PC, turning off what the Hub shared through Tailscale, and deleting the data folder ' + p.data + ' (it stays).')
    if (r.out) log('  its output: ' + r.out.trim().slice(0, 2000))
    const kept = r.kept || []
    if (!kept.length) log((r.rootGone ? 'Deleted ' : 'Could not delete all of ') + p.root + '.')
    else {
      log((r.rootGone ? 'Deleted what Awaydesk had in ' : 'Could not delete all of what Awaydesk had in ') + p.root + ', except ' + kept.join(', ') + '.')
      if (kept.includes('uninstall.json') && kept.some((n) => /^\d/.test(n))) log('The removal did not end completely, so the note for the Hub stays, with the copy its start at sign-in runs: at the next sign-in that copy finishes the removal.')
    }
    if (r.signIn) log('The removal did not end completely and there is no note for the Hub, so no copy of the Hub was kept; the start at sign-in was taken away directly: ' + (r.signIn.ok ? 'fine' : 'NOT DONE') + (r.signIn.text ? ': ' + r.signIn.text : ''))
    if (r.keptData && !r.essentials) log('Kept the data folder ' + p.data + ': it was there before Awaydesk was set up.')
  }
  log('Result: ' + r.result + '.')
}

async function removeNow(o) {
  o = o || {}
  const env = o.env || process.env
  const logFile = o.logFile || path.join(os.tmpdir(), LOG)
  const L = o.logger || logger(logFile)
  const log = L.log
  let r = null
  try {
    if (!o.logger) log('Awaydesk was uninstalled from VS Code; removing what it set up.')
    if (!SYSTEMS.includes(o.platform || process.platform)) {
      log('Not Windows or macOS: Awaydesk never set anything up here.')
    } else {
      const { removeAll, runner } = require('../lib/remove')
      const { p, others, setUp, cur } = look(env, o.extensionPath || path.join(__dirname, '..'), o.self, o.platform)
      if (others.length) { r = { result: 'kept', others }; dropMarker(p) } else {
        let ess = null
        if (setUp && !runner(p, cur) && o.kit && KIT.every((f) => fs.existsSync(path.join(o.kit, f)))) ess = await essentials(o.kit, p)
        const keepData = !fs.existsSync(p.made)
        r = await removeAll(p, { keepData, uninstall: true })
        r.keptData = keepData
        r.setUp = setUp
        if (ess && r.result === 'no-hub') {
          r.essentials = ess
          r.result = ess.every((s) => s.ok) && r.rootGone ? 'essentials-only' : 'partly'
        }
      }
      tell(log, p, r)
    }
  } catch (e) {
    log('Failed: ' + (e && e.stack ? e.stack : e))
  }
  if (!o.logger) L.end()
  return { result: r, lines: L.lines, logFile }
}

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return !!(e && e.code === 'EPERM') }
}

function readLock(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function takeLock(file, dir) {
  for (let i = 0; i < 3; i++) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now(), dir: dir || null }), { flag: 'wx' })
      return true
    } catch (e) {
      if (!e || e.code !== 'EEXIST') return true
    }
    let held = readLock(file)
    if (held && held.pid && alive(held.pid) && Date.now() - Number(held.at || 0) < LOCK_STALE_MS) return false
    if (!held) {
      const end = Date.now() + 200
      while (Date.now() < end) {  }
      held = readLock(file)
      if (held && held.pid && alive(held.pid)) return false
    }
    try { fs.unlinkSync(file) } catch {  }
  }
  return false
}

function dropLock(file) {
  const held = readLock(file)
  try { if (held && held.pid === process.pid) fs.unlinkSync(file) } catch {  }
}

function tidy(dir) {
  try { process.chdir(os.tmpdir()) } catch {  }
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch {  }
}

const readJob = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8'))

async function doer(dir) {
  let job
  try { job = readJob(dir) } catch { tidy(dir); return }
  const L = logger(job.logFile)
  const lock = path.join(path.dirname(job.logFile), LOCK)
  if (!takeLock(lock, dir)) {
    const held = readLock(lock)
    const same = !!(held && held.dir && path.resolve(held.dir).toLowerCase() === path.resolve(dir).toLowerCase())
    L.log('Another removal is already running (process ' + (held && held.pid) + '), so this one (process ' + process.pid + ') stops' +
      (same ? ', and leaves the folder that one works from.' : '.'))
    L.end()
    if (!same) tidy(dir)
    return
  }
  try {
    L.log('Removing now (process ' + process.pid + ').')
    const kit = path.join(dir, 'kit')
    await removeNow({ extensionPath: dir, self: job.extensionPath, platform: job.platform, kit: fs.existsSync(kit) ? kit : null, logFile: job.logFile, logger: L })
  } catch (e) {
    L.log('Failed: ' + (e && e.stack ? e.stack : e))
  } finally {
    dropLock(lock)
    L.end()
    tidy(dir)
  }
}

function writeMarker(p, ext, log) {
  if (!fs.existsSync(p.root)) return false
  try {
    fs.writeFileSync(p.marker, JSON.stringify({ at: new Date().toISOString(), extension: ext }))
    return true
  } catch (e) {
    log('Could not leave the note for the Hub in ' + p.marker + ' (' + (e.code || e.message) + '); a removal cut off would not be finished at its next start.')
    return false
  }
}

function hook(o) {
  o = o || {}
  const env = o.env || process.env
  const logFile = o.logFile || path.join(os.tmpdir(), LOG)
  const L = logger(logFile)
  const log = L.log
  log('Awaydesk was uninstalled from VS Code; removing what it set up.')
  let result = 'failed'
  let dir = null
  let child = null
  let marked = false
  try {
    if (!SYSTEMS.includes(o.platform || process.platform)) {
      log('Not Windows or macOS: Awaydesk never set anything up here.')
      result = 'other-system'
    } else {
      const ext = path.resolve(o.extensionPath || path.join(__dirname, '..'))
      const { places } = require('../lib/places')
      marked = writeMarker(places({ env, extensionPath: ext, platform: o.platform }), ext, log)
      const { p, others, setUp, cur } = look(env, ext, null, o.platform)
      if (others.length) { dropMarker(p); marked = false; tell(log, p, { result: 'kept', others }); result = 'kept' }
      else if (!setUp && !fs.existsSync(p.root)) { tell(log, p, { result: 'nothing' }); result = 'nothing' }
      else {
        dir = fs.mkdtempSync(path.join(o.tmp || os.tmpdir(), 'awaydesk-uninstall-'))
        for (const f of CARRY) {
          fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
          fs.copyFileSync(path.join(ext, f), path.join(dir, f))
        }
        const hubSrc = path.join(ext, 'hub', 'src')
        if (setUp && !require('../lib/remove').runner(Object.assign({}, p, { bundle: null }), cur) && fs.existsSync(path.join(hubSrc, 'remove.js'))) {
          try {
            fs.mkdirSync(path.join(dir, 'kit'))
            for (const f of KIT) fs.copyFileSync(path.join(hubSrc, f), path.join(dir, 'kit', f))
          } catch (e) {
            fs.rmSync(path.join(dir, 'kit'), { recursive: true, force: true })
            log('Could not carry the Hub\'s files for the essential steps (' + (e.code || e.message) + ').')
          }
          try {
            fs.renameSync(path.join(ext, 'hub'), path.join(dir, 'hub'))
            log('Moved the extension\'s own Hub along: no copy of it is left in ' + p.root + '.')
          } catch (e) {
            log('Could not move the extension\'s own Hub along (' + (e.code || e.message) + ')' + (fs.existsSync(path.join(dir, 'kit'))
              ? ', so its remove.js cannot run: only the essential steps will be done, with a few of its files carried along.'
              : ', and none of its files could be carried, so only Awaydesk\'s own folder can be removed.'))
          }
        }
        const job = { extensionPath: ext, logFile: path.resolve(logFile), platform: o.platform || process.platform }
        fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job))
        const denv = Object.assign({}, env)
        if (process.versions.electron) denv.ELECTRON_RUN_AS_NODE = '1'
        child = cp.spawn(o.program || process.execPath, [path.join(dir, 'scripts', 'uninstall.js'), '--doer', dir], { cwd: os.tmpdir(), env: denv, detached: true, stdio: 'ignore', windowsHide: true })
        child.on('error', () => {  })
        if (child.pid) {
          child.unref()
          log('Handed the removal to a program of its own (process ' + child.pid + '), carried to ' + dir + '.')
          result = 'handed'
        } else {
          child = null
          log('Could not start the program to do the removal, so nothing was removed now.')
          tidy(dir)
        }
      }
    }
  } catch (e) {
    log('Failed: ' + (e && e.stack ? e.stack : e))
    if (dir && !child) tidy(dir)
  }
  if (result === 'failed') {
    if (marked) log('The note for the Hub stays: when Awaydesk\'s copy of the Hub starts again (at sign-in), it finishes the removal.')
    log('Result: failed.')
  }
  L.end()
  return { result, lines: L.lines, logFile, dir, doer: child && child.pid }
}

module.exports = { hook, removeNow, doer, essentials, otherInstalls, takeLock, readLock, LOG, LOCK, CARRY, KIT, SYSTEMS }

if (require.main === module) {
  const a = process.argv.slice(2)
  const done = () => process.exit(0)
  if (a[0] === '--doer' && a[1]) doer(path.resolve(a[1])).then(done, done)
  else { try { hook() } catch {  } done() }
}
