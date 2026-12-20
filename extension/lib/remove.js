const fs = require('fs')
const path = require('path')
const copy = require('./copy')
const hub = require('./hub')

function runner(p, cur) {
  const nodes = []
  const hubs = []
  const add = (list, f) => { if (f && fs.existsSync(f) && !list.includes(f)) list.push(f) }
  const versions = []
  if (cur && /^\d+\.\d+\.\d+$/.test(String(cur.version))) versions.push(cur.version)
  try {
    for (const e of fs.readdirSync(p.root, { withFileTypes: true })) if (e.isDirectory() && /^\d+\.\d+\.\d+$/.test(e.name) && !versions.includes(e.name)) versions.push(e.name)
  } catch {  }
  for (const v of versions) {
    add(nodes, p.nodeOf(v))
    if (fs.existsSync(path.join(p.hubOf(v), 'src', 'remove.js'))) add(hubs, p.hubOf(v))
  }
  if (p.bundle) {
    add(nodes, p.bundle.node)
    if (fs.existsSync(path.join(p.bundle.hub, 'src', 'remove.js'))) add(hubs, p.bundle.hub)
  }
  add(nodes, process.execPath)
  if (!hubs.length) return null
  if (nodes[0] !== process.execPath) copy.runnable(nodes[0], p.platform)
  return { node: nodes[0], hub: hubs[0] }
}

const LAST = ['uninstall.json', 'editors.json']

const isFile = (f) => { try { return fs.statSync(f).isFile() } catch { return false } }

function startupFolder(p) {
  if ((p.platform || process.platform) !== 'win32') return path.join(p.home, 'Library', 'LaunchAgents')
  return path.join(p.env.APPDATA || path.join(p.home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
}

function signInOffNow(p, ran) {
  const startup = startupFolder(p)
  for (const hubDir of [ran && ran.hub, p.bundle && p.bundle.hub]) {
    if (!hubDir || !fs.existsSync(path.join(hubDir, 'src', 'autostart.js'))) continue
    try { return require(path.join(hubDir, 'src', 'autostart.js')).signInStep(startup) } catch (e) { return { ok: false, changed: false, text: 'Could not be done: ' + ((e && e.message) || e) } }
  }
  return { ok: false, changed: false, text: 'No copy of the Hub was left to take it away with.' }
}

async function removeAll(p, o) {
  o = o || {}
  const cur = copy.readCurrent(p.current)
  const setUp = !!(cur && cur.setUp)
  if (!setUp && !fs.existsSync(p.root)) return { result: 'nothing', steps: [], code: null, ran: null, rootGone: true }
  let steps = []
  let code = null
  let ran = null
  let out = ''
  if (setUp) {
    ran = runner(p, cur)
    if (ran) {
      const r = await hub.remove(p, null, { node: ran.node, hub: ran.hub, keepData: !!o.keepData })
      steps = r.steps
      code = r.code
      out = r.out
    }
  }
  let result = 'done'
  if (setUp && !ran) result = 'no-hub'
  else if (setUp && (code !== 0 || !steps.some((s) => s.step === 'done'))) result = 'partly'
  const keep = []
  let signIn = null
  if (o.uninstall) {
    keep.push(...LAST)
    const signInGone = steps.some((s) => s.step === 'sign-in' && s.ok)
    if (result !== 'done' && ran && !signInGone) {
      if (isFile(p.marker)) { if (cur && /^\d+\.\d+\.\d+$/.test(String(cur.version)) && fs.existsSync(p.hubOf(cur.version))) keep.push(cur.version) }
      else signIn = signInOffNow(p, ran)
    }
  }
  let rootGone = await copy.removeOurs(p.root, keep)
  if (!rootGone) result = result === 'done' ? 'partly' : result
  let kept = []
  if (o.uninstall) {
    if (result === 'done' || !keep.some((n) => !LAST.includes(n))) {
      for (const n of LAST) { if (!(await copy.removeDir(path.join(p.root, n), 8))) rootGone = false }
      try { fs.rmdirSync(p.root) } catch {  }
      if (!rootGone && result === 'done') result = 'partly'
    }
    kept = keep.filter((n) => fs.existsSync(path.join(p.root, n)))
  }
  return { result, steps, code, ran, rootGone, kept, signIn, out: code === 0 ? '' : out }
}

module.exports = { removeAll, runner, startupFolder, LAST }
