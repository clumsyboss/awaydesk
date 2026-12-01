const fs = require('fs')
const path = require('path')

const BY = 'claude-hub'

function dirOf(root) { return path.join(root, 'pinning', '.inuse') }

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

function write(root, info) {
  try {
    if (!Number.isInteger(info.pid) || info.pid <= 0) return null
    const dir = dirOf(root)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, info.pid + '.json')
    const tmp = file + '.' + process.pid + '.tmp'
    const body = { v: 1, name: info.name, pid: info.pid, sessionId: info.sessionId || null, cwd: info.cwd || null,
      startedAt: info.startedAt || Date.now(), by: BY }
    fs.writeFileSync(tmp, JSON.stringify(body) + '\n')
    fs.renameSync(tmp, file)
    return file
  } catch { return null }
}

function remove(file) {
  if (!file) return
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (j && j.by !== BY) return
  } catch {  }
  try { fs.rmSync(file, { force: true }) } catch {  }
}

function sweep(root, alive) {
  const isAlive = alive || pidAlive
  let names = []
  try { names = fs.readdirSync(dirOf(root)) } catch { return 0 }
  let n = 0
  for (const f of names) {
    const m = /^(\d+)\.json$/.exec(f)
    if (!m) continue
    const file = path.join(dirOf(root), f)
    let j = null
    try { j = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { continue }
    if (!j || j.by !== BY || isAlive(Number(m[1]))) continue
    try { fs.rmSync(file, { force: true }); n++ } catch {  }
  }
  return n
}

module.exports = { write, remove, sweep, dirOf, BY }
