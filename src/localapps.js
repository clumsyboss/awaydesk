const cp = require('child_process')
const http = require('http')
const os = require('os')
const path = require('path')
const procs = require('./procs')

const NOT_WEB = new Set([
  21, 22, 23, 25, 53, 110, 135, 137, 138, 139, 143, 389, 443, 445, 465, 587, 636, 993, 995,
  1433, 1434, 2869, 5357, 1521, 2049, 3306, 3389, 5040, 5353, 5355, 5432, 5672, 5900, 5985, 5986, 6379, 7680,
  9042, 9092, 9200, 9300, 11211, 15672, 27017, 27018, 27019, 47001, 49664, 49665, 49666, 49667, 49668, 49669,
  9222, 9229, 9230, 2375, 2376, 5037, 10250, 10255,
  ...Array.from({ length: 64 }, (_, i) => 6000 + i),
])
const EPHEMERAL = 49152

class PlainError extends Error {}

function portAllowed(port, hubPorts) {
  return Number.isInteger(port) && port > 0 && port < 65536 && !NOT_WEB.has(port) && !(hubPorts || []).includes(port)
}

function localUrl(raw, o) {
  const opts = o || {}
  if (typeof raw !== 'string' || raw.length > 4000 || /[\s\\]/.test(raw)) return null
  const m = /^(https?):\/\/([^/?#]*)([/?#].*)?$/i.exec(raw)
  if (!m) return null
  const hm = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,6})(?::(\d{1,5}))?$/i.exec(m[2])
  if (!hm) return null
  const host = hm[1].toLowerCase()
  const pcs = [opts.pcName || os.hostname(), ...(opts.pcNames || [])].filter((n) => typeof n === 'string' && n).map((n) => n.toLowerCase())
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host) && !pcs.includes(host)) return null
  let u
  try { u = new URL(raw) } catch { return null }
  if (u.username || u.password || (u.protocol !== 'http:' && u.protocol !== 'https:')) return null
  if (u.hostname.toLowerCase() !== (host === '[::1]' ? '[::1]' : host)) return null
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80)
  if (!portAllowed(port, opts.hubPorts)) return null
  return { url: u.href, port, path: u.pathname + u.search + u.hash }
}

function webUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 4000 || /[\s\\]/.test(raw) || !/^https?:\/\//i.test(raw)) return null
  let u
  try { u = new URL(raw) } catch { return null }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || !u.hostname) return null
  return u.href
}

const PS_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$l = Get-NetTCPConnection -State Listen | Select-Object LocalAddress, LocalPort, OwningProcess',
  '$p = @{}',
  'Get-CimInstance Win32_Process | ForEach-Object { $p[[int]$_.ProcessId] = $_ }',
  'function Up($id) { $c = @(); $q = $p[[int]$id]; for ($i = 0; $q -and $i -lt 12; $i++) { $pp = $p[[int]$q.ParentProcessId]; if (-not $pp -or $pp.ProcessId -eq $q.ProcessId -or -not $pp.CreationDate -or -not $q.CreationDate -or $pp.CreationDate -gt $q.CreationDate) { break }; $c += [int]$pp.ProcessId; $q = $pp }; ,$c }',
  '@($l | ForEach-Object { $q = $p[[int]$_.OwningProcess]; [pscustomobject]@{ address = $_.LocalAddress; port = $_.LocalPort; pid = $_.OwningProcess; name = $q.Name; cmd = $q.CommandLine; started = $(if ($q.CreationDate) { [string]$q.CreationDate.ToFileTimeUtc() } else { $null }); parents = @(Up $_.OwningProcess) } }) | ConvertTo-Json -Compress',
].join('; ')

function execFileP(file, args, opts) {
  return new Promise((resolve, reject) => {
    cp.execFile(file, args, Object.assign({ windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, opts), (err, stdout) => {
      if (err) reject(err); else resolve(String(stdout))
    })
  })
}

const sys32 = (exe) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe)

function parseLsof(text) {
  const out = []
  let pid = null
  let name = null
  let type = null
  for (const line of String(text || '').split(/\r?\n/)) {
    const k = line[0]
    const v = line.slice(1)
    if (k === 'p') { pid = Number(v); name = null; type = null } else if (k === 'c') name = v || null
    else if (k === 'f') type = null
    else if (k === 't') type = v
    else if (k === 'n' && Number.isInteger(pid)) {
      const m = /^(\*|\[[^\]]*\]|[^:]+):(\d{1,5})$/.exec(v)
      if (!m) continue
      let address = m[1].replace(/^\[|\]$/g, '')
      if (address === '*') address = type === 'IPv6' ? '::' : '0.0.0.0'
      out.push({ address, port: Number(m[2]), pid, name })
    }
  }
  return out
}

async function listeningMac(run) {
  const r = run || execFileP
  let out = ''
  try { out = await r('/usr/sbin/lsof', ['+c', '0', '-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pctn'], { env: Object.assign({}, process.env, procs.C_LOCALE) }) } catch (e) { out = (e && e.stdout) || '' }
  const rows = parseLsof(out)
  let snap = new Map()
  try { snap = await procs.snapshot((f, a, o) => r(f, a, o)) } catch {  }
  return rows.map((x) => {
    const p = snap.get(x.pid)
    const parents = []
    for (let q = p, i = 0; q && i < 12; i++) {
      const pp = snap.get(q.ppid)
      if (!pp || pp.pid === q.pid || pp.start > q.start + 1000) break
      parents.push(pp.pid)
      q = pp
    }
    return Object.assign(x, { name: x.name || (p && p.name) || null, cmd: p ? p.cmd : null, started: p ? String(p.start) : null, parents })
  })
}

const MAC_SYSTEM = new Set(['ControlCenter', 'rapportd', 'sharingd', 'launchd', 'remoted', 'mDNSResponder', 'identityservicesd', 'AirPlayXPCHelper'])

async function listening(run, platform) {
  if ((platform || process.platform) === 'darwin') return listeningMac(run)
  const r = run || execFileP
  try {
    const out = await r(sys32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT])
    const j = JSON.parse(out.trim() || '[]')
    return (Array.isArray(j) ? j : [j]).map((x) => ({ address: String(x.address || ''), port: Number(x.port), pid: Number(x.pid), name: x.name || null, cmd: x.cmd || null,
      started: x.started == null ? null : String(x.started),
      parents: (Array.isArray(x.parents) ? x.parents : x.parents == null ? [] : [x.parents]).map(Number).filter((n) => Number.isInteger(n) && n > 0) }))
  } catch {  }
  const out = await r(sys32('NETSTAT.EXE'), ['-ano', '-p', 'TCP'])
  const out6 = await r(sys32('NETSTAT.EXE'), ['-ano', '-p', 'TCPv6']).catch(() => '')
  const list = parseNetstat(out + '\n' + out6)
  let names = new Map()
  try { names = parseTasklist(await r(sys32('tasklist.exe'), ['/fo', 'csv', '/nh'])) } catch {  }
  return list.map((x) => Object.assign(x, { name: names.get(x.pid) || null, cmd: null, started: null }))
}

function parseNetstat(text) {
  const out = []
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line)
    if (m) out.push({ address: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]), pid: Number(m[3]) })
  }
  return out
}

function parseTasklist(text) {
  const out = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^"([^"]*)","(\d+)"/.exec(line)
    if (m) out.set(Number(m[2]), m[1])
  }
  return out
}

const LOCAL_ADDRESSES = ['127.0.0.1', '0.0.0.0', '::', '::1']

function folderOf(cmd, platform) {
  if (typeof cmd !== 'string' || !cmd) return null
  if ((platform || process.platform) === 'darwin') return folderOfPosix(cmd)
  const args = []
  const re = /"([^"]*)"|(\S+)/g
  let m
  while ((m = re.exec(cmd))) args.push(m[1] != null ? m[1] : m[2])
  for (const a of args.slice(1)) {
    if (!/^[a-z]:[\\/]/i.test(a)) continue
    const nm = /^(.*?)[\\/]node_modules[\\/]/i.exec(a)
    if (nm) return path.win32.normalize(nm[1])
  }
  for (const a of args.slice(1)) {
    if (/^[a-z]:[\\/]/i.test(a) && /\.[a-z0-9]{1,5}$/i.test(a) && !/\\(Program Files|Windows)\\/i.test(a)) return path.win32.dirname(path.win32.normalize(a))
  }
  return null
}

function folderOfPosix(cmd) {
  const args = cmd.split(/\s+/).filter(Boolean).slice(1)
  for (const a of args) {
    if (!a.startsWith('/')) continue
    const nm = /^(.*?)\/node_modules\//.exec(a)
    if (nm && nm[1]) return path.posix.normalize(nm[1])
  }
  for (const a of args) {
    if (a.startsWith('/') && /\.[a-z0-9]{1,5}$/i.test(a) && !/^\/(System|usr|bin|sbin|Library|Applications|opt\/homebrew)\//.test(a)) return path.posix.dirname(path.posix.normalize(a))
  }
  return null
}

function probe(port, host) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v) } }
    const req = http.get({ host: host || '127.0.0.1', port, path: '/', headers: { Host: 'localhost:' + port, Accept: 'text/html' } }, (res) => {
      const parts = []
      let size = 0
      const end = () => {
        const html = Buffer.concat(parts).toString('utf8')
        const tm = /<title[^>]*>([^<]{0,300})<\/title>/i.exec(html)
        finish(tm ? decodeEntities(tm[1]).replace(/\s+/g, ' ').trim() || null : null)
        res.destroy()
      }
      if (!/html/i.test(String(res.headers['content-type'] || ''))) { finish(null); res.destroy(); return }
      res.on('data', (d) => { parts.push(d); size += d.length; if (size > 64 * 1024) end() })
      res.on('end', end)
      res.on('error', () => finish(null))
    })
    req.on('error', () => finish(false))
    const t = setTimeout(() => { req.destroy(); finish(false) }, 1500)
  })
}

function debugPortsOf(cmd) {
  const out = []
  if (typeof cmd !== 'string') return out
  const re = /--inspect(?:-brk|-wait|-port)?(?:[= ](?:[^\s:"]*:)?(\d{1,5}))?(?=[\s"]|$)|--remote-debugging-port[= ](\d{1,5})/gi
  let m
  while ((m = re.exec(cmd))) out.push(Number(m[1] || m[2] || 9229))
  return out
}

function peek(port, host, p, ms) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v) } }
    const req = http.get({ host: host || '127.0.0.1', port, path: p, headers: { Host: 'localhost:' + port, Accept: 'application/json' } }, (res) => {
      const parts = []
      let size = 0
      const end = () => { finish({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: Buffer.concat(parts).toString('utf8') }); res.destroy() }
      res.on('data', (d) => { parts.push(d); size += d.length; if (size > 64 * 1024) end() })
      res.on('end', end)
      res.on('error', () => finish(null))
    })
    req.on('error', () => finish(null))
    const t = setTimeout(() => { req.destroy(); finish(null) }, ms || 1500)
  })
}

async function looksLikeDebugger(port, host) {
  const answers = await Promise.all(['/json/version', '/json/list'].map((p) => peek(port, host, p)))
  for (const a of answers) {
    if (!a || !a.body) continue
    if (/webSocketDebuggerUrl|devtoolsFrontendUrl/.test(a.body)) return true
    let j
    try { j = JSON.parse(a.body) } catch { continue }
    if (j && typeof j === 'object' && !Array.isArray(j) && ['Protocol-Version', 'V8-Version', 'WebKit-Version', 'Browser'].some((k) => k in j)) return true
  }
  return false
}

function decodeEntities(s) {
  return s.replace(/&(amp|lt|gt|quot|#39|apos|#(\d+));/g, (all, n, d) => d ? String.fromCodePoint(Math.min(Number(d), 0x10ffff)) : { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" }[n])
}

class LocalApps {
  constructor(o) {
    const opts = o || {}
    this.hubPorts = opts.hubPorts || []
    this.run = opts.run
    this.platform = opts.platform || process.platform
    this.probe = opts.probe || probe
    this.isDebugger = opts.isDebugger || looksLikeDebugger
    this.cacheMs = opts.cacheMs == null ? 5000 : opts.cacheMs
    this.cache = null
  }

  async list() {
    if (this.cache && Date.now() - this.cache.at < this.cacheMs) return this.cache.apps
    if (!this.pending) {
      this.pending = this.scan().then((apps) => { this.cache = { at: Date.now(), apps }; return apps }).finally(() => { this.pending = null })
    }
    return this.pending
  }

  async scan() {
    const byPort = new Map()
    const rows = await listening(this.run, this.platform)
    const mac = this.platform === 'darwin'
    const debugPorts = new Set()
    for (const s of rows) for (const p of debugPortsOf(s.cmd)) debugPorts.add(p)
    for (const s of rows) {
      if (!LOCAL_ADDRESSES.includes(s.address) || !portAllowed(s.port, this.hubPorts) || s.port >= EPHEMERAL || s.pid === 4 || debugPorts.has(s.port)) continue
      if (mac && MAC_SYSTEM.has(s.name)) continue
      const had = byPort.get(s.port)
      const host = s.address === '::1' ? '::1' : '127.0.0.1'
      if (!had) byPort.set(s.port, Object.assign({}, s, { host }))
      else if (host === '127.0.0.1') had.host = host
    }
    const found = await Promise.all([...byPort.values()].map(async (s) => {
      const [title, debug] = await Promise.all([this.probe(s.port, s.host), this.isDebugger(s.port, s.host).catch(() => true)])
      if (title === false || debug) return null
      return { port: s.port, title, program: programName(s.name), folder: folderOf(s.cmd, this.platform), url: 'http://localhost:' + s.port + '/', host: s.host,
        pid: Number.isInteger(s.pid) ? s.pid : null, started: s.started || null, parents: Array.isArray(s.parents) ? s.parents : [] }
    }))
    return found.filter(Boolean).sort((a, b) => a.port - b.port)
  }

  async get(port) { return (await this.list()).find((a) => a.port === port) || null }

  async fresh(port) {
    this.cache = null
    return this.get(port)
  }
}

const programName = (n) => (typeof n === 'string' && n ? n.replace(/\.exe$/i, '') : 'Unknown program')

module.exports = { LocalApps, PlainError, portAllowed, localUrl, webUrl, folderOf, parseNetstat, parseTasklist, parseLsof, listeningMac, MAC_SYSTEM, probe, listening, execFileP, sys32, NOT_WEB,
  debugPortsOf, looksLikeDebugger }
