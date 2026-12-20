const cp = require('child_process')

const PS = '/bin/ps'
const C_LOCALE = { LC_ALL: 'C', LANG: 'C', TZ: 'UTC0' }

function execText(file, args, opts) {
  return new Promise((resolve, reject) => {
    cp.execFile(file, args, Object.assign({ windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, opts || {}), (err, stdout) => {
      if (err) reject(err); else resolve(String(stdout))
    })
  })
}

const LSTART = /^([A-Z][a-z]{2})\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function parseLstart(s) {
  const m = LSTART.exec(String(s || '').trim())
  if (!m) return null
  const mon = MONTHS.indexOf(m[2])
  if (mon < 0) return null
  const t = Date.UTC(Number(m[7]), mon, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
  return Number.isFinite(t) ? t : null
}

const ROW = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)\s+)?([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s?(.*)$/

function parsePs(text) {
  const out = new Map()
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = ROW.exec(line)
    if (!m) continue
    const start = parseLstart(m[4])
    if (start == null) continue
    const cmd = m[5] || ''
    const first = cmd.split(/\s+/)[0] || ''
    out.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), pgid: m[3] != null ? Number(m[3]) : null, start, cmd, name: first.slice(first.lastIndexOf('/') + 1) || null })
  }
  return out
}

async function snapshot(run) {
  return parsePs(await (run || execText)(PS, ['-axww', '-o', 'pid=,ppid=,pgid=,lstart=,command='], { env: Object.assign({}, process.env, C_LOCALE) }))
}

async function processInfo(pid, run) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  let text
  try { text = await (run || execText)(PS, ['-ww', '-o', 'pid=,ppid=,lstart=,command=', '-p', String(pid)], { env: Object.assign({}, process.env, C_LOCALE) }) } catch { return null }
  const p = parsePs(text).get(pid)
  return p ? { start: String(p.start), name: p.name, cmd: p.cmd } : null
}

const COMM_ROW = /^\s*(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s?(.*)$/

function processInfoSync(pid, exec) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const out = (exec || cp.execFileSync)(PS, ['-o', 'pid=,lstart=,comm=', '-p', String(pid)],
      { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'], env: Object.assign({}, process.env, C_LOCALE) })
    for (const line of String(out).split(/\r?\n/)) {
      const m = COMM_ROW.exec(line)
      if (!m || Number(m[1]) !== pid) continue
      const start = parseLstart(m[2])
      const comm = (m[3] || '').trim()
      if (start == null || !comm) return null
      return { start: String(start), name: comm.slice(comm.lastIndexOf('/') + 1) }
    }
  } catch {  }
  return null
}

async function killTree(pid, o, deps) {
  const opts = o || {}
  const d = deps || {}
  const kill = d.kill || ((id, sig) => process.kill(id, sig))
  const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)))
  const none = opts.list ? { root: false, left: [] } : { root: false, killed: 0 }
  if (!Number.isInteger(pid) || pid <= 0) return none
  let snap
  try { snap = await snapshot(d.run) } catch { return opts.list ? none : Object.assign(none, { failed: true }) }
  const now = snap.get(pid)
  const want = opts.start != null && /^\d+$/.test(String(opts.start)) ? Number(opts.start) : null
  let rootOk = false
  if (now) {
    if (want != null) rootOk = now.start === want
    else if (opts.since) rootOk = now.start >= Math.floor(opts.since / 1000) * 1000 - 1000
  }
  const rootMade = want != null ? want : opts.since || null
  let cap = now && !rootOk ? now.start : Infinity
  const made = new Map()
  if (rootMade != null && (rootOk || !opts.strict)) made.set(pid, rootMade)
  const addChildren = (all) => {
    const found = []
    if (!all.has(pid) && rootMade != null) {
      for (const p of all.values()) {
        if (made.has(p.pid) || p.pgid !== pid || p.pid === pid) continue
        if (p.start < Math.floor(rootMade / 1000) * 1000 - 1000) continue
        made.set(p.pid, p.start)
        found.push(p.pid)
      }
    }
    for (let more = true; more;) {
      more = false
      for (const p of all.values()) {
        if (made.has(p.pid) || !made.has(p.ppid) || p.pid === p.ppid) continue
        if (p.start < made.get(p.ppid) - 1000) continue
        if (p.ppid === pid && p.start >= cap) continue
        made.set(p.pid, p.start)
        found.push(p.pid)
        more = true
      }
    }
    return found
  }
  if (opts.list) return { root: rootOk, left: addChildren(snap).map((id) => ({ pid: id, start: String(snap.get(id).start) })) }
  addChildren(snap)
  const stop = (id) => { try { kill(id, 'SIGKILL'); return true } catch { return false } }
  if (rootOk) {
    try { kill(-pid, 'SIGKILL') } catch {  }
    stop(pid)
    cap = Date.now()
  }
  let n = 0
  for (const id of made.keys()) if (id !== pid && stop(id)) n++
  if (made.size) {
    for (let i = 0; i < 4; i++) {
      await sleep(250)
      let again
      try { again = await snapshot(d.run) } catch { break }
      for (const id of addChildren(again)) if (stop(id)) n++
    }
  }
  return { root: rootOk, killed: n }
}

module.exports = { PS, C_LOCALE, execText, parseLstart, parsePs, snapshot, processInfo, processInfoSync, killTree }
