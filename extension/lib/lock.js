const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const STALE_MS = 5 * 60 * 1000

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

function readOwner(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8')) } catch { return null }
}

async function withLock(dir, fn, o) {
  o = o || {}
  const waitMs = o.waitMs == null ? 180000 : o.waitMs
  const staleMs = o.staleMs || STALE_MS
  const id = process.pid + '-' + crypto.randomBytes(4).toString('hex')
  const end = Date.now() + waitMs
  let waited = false
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  for (;;) {
    try {
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, id, at: Date.now() }))
      break
    } catch (e) {
      if (e.code === 'ENOENT') { fs.mkdirSync(path.dirname(dir), { recursive: true }); continue }
      if (e.code !== 'EEXIST') throw e
      const owner = readOwner(dir)
      let st = null
      try { st = fs.statSync(dir) } catch { continue }
      const age = Date.now() - (owner && owner.at ? owner.at : st.mtimeMs)
      if ((owner && !alive(owner.pid)) || age > staleMs) {
        try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  }
        continue
      }
      waited = true
      if (Date.now() > end) { const err = new Error('Another VS Code window is still setting up Awaydesk.'); err.code = 'LOCKED'; throw err }
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  const own = path.join(dir, 'owner.json')
  const beat = setInterval(() => {
    try {
      const ow = readOwner(dir)
      if (!ow || ow.id !== id) return
      const tmp = own + '.' + id + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, id, at: Date.now() }))
      fs.renameSync(tmp, own)
    } catch {  }
  }, Math.max(20, Math.floor(staleMs / 4)))
  if (beat.unref) beat.unref()
  try {
    return { waited, value: await fn() }
  } finally {
    clearInterval(beat)
    const owner = readOwner(dir)
    if (owner && owner.id === id) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  } }
  }
}

module.exports = { withLock, alive, STALE_MS }
