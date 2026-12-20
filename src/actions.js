const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const EventEmitter = require('events')
const { spawn, execFile } = require('child_process')
const { StringDecoder } = require('string_decoder')
const { POWERSHELL, CMD, writeAtomic } = require('./pc')

const WIN = process.platform === 'win32'
const MAC = process.platform === 'darwin'
const procs = require('./procs')
const NAME = /^[\w:.\-]{1,64}$/
const MAX_RUNNING = 3
const KEEP_OUTPUT = 2 * 1024 * 1024
const KEEP_RUNS = 20
const PACKAGE_MAX = 1024 * 1024
const FLUSH_MS = 50
const RATE = 256 * 1024
const BATCH_MAX = 64 * 1024
const PENDING_MAX = 256 * 1024
const GRACE_MS = 2000
const FILETIME_EPOCH_MS = 11644473600000

const okName = (n) => typeof n === 'string' && NAME.test(n) && !n.startsWith('-')

function looksLong(name, command) {
  if (/(^|[:._-])(dev|start|serve|watch|preview)($|[:._-])/i.test(name)) return true
  const c = String(command || '')
  return /\bvite\b(?!\s+build)/i.test(c) || /\bnext\s+dev\b/i.test(c) || /\bwebpack\s+serve\b/i.test(c) || /webpack-dev-server/i.test(c) || /\bnodemon\b/i.test(c)
}

function readAllScripts(folder) {
  let text
  try {
    const f = path.join(folder, 'package.json')
    if (fs.statSync(f).size > PACKAGE_MAX) return null
    text = fs.readFileSync(f, 'utf8')
  } catch { return null }
  let pkg
  try { pkg = JSON.parse(text.replace(/^﻿/, '')) } catch { return null }
  const out = {}
  const s = pkg && typeof pkg.scripts === 'object' && pkg.scripts && !Array.isArray(pkg.scripts) ? pkg.scripts : {}
  for (const k of Object.keys(s)) if (typeof s[k] === 'string') out[k] = s[k]
  return out
}

function readScripts(folder) {
  const all = readAllScripts(folder)
  if (!all) return null
  const out = {}
  for (const k of Object.keys(all)) if (okName(k)) out[k] = all[k]
  return out
}

function cleanEnv(env) {
  const out = {}
  for (const [k, v] of Object.entries(env || process.env)) {
    if (/^(CLAUDE|ANTHROPIC)_/i.test(k) || /^CLAUDECODE$/i.test(k)) continue
    if (/^npm_/i.test(k) || /^NODE_OPTIONS$/i.test(k) || /^INIT_CWD$/i.test(k)) continue
    out[k] = v
  }
  return out
}

function macPath(p, nodeDir) {
  const parts = String(p || '').split(':').filter(Boolean)
  for (const d of [nodeDir || path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) if (!parts.includes(d)) parts.push(d)
  return parts.join(':')
}

function findNpmCli() {
  const dir = path.dirname(process.execPath)
  const tries = [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
  for (const t of tries) if (fs.existsSync(t)) return t
  return null
}
function findNpmCmd() {
  const f = path.join(path.dirname(process.execPath), 'npm.cmd')
  return fs.existsSync(f) ? f : null
}

function processStart(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(null)
  if (MAC) return procs.processInfo(pid).then((p) => (p ? p.start : null), () => null)
  if (!WIN) {
    try {
      const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8')
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      return Promise.resolve(f[19] || null)
    } catch { return Promise.resolve(null) }
  }
  const script = '$p = Get-Process -Id ([int]$env:HUB_PID) -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToFileTimeUtc() }'
  return new Promise((resolve) => {
    execFile(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { env: Object.assign({}, process.env, { HUB_PID: String(pid) }), timeout: 10000, windowsHide: true, encoding: 'utf8' },
      (err, out) => { const v = !err && String(out).trim(); resolve(v && /^\d+$/.test(v) ? v : null) })
  })
}
const fileTimeMs = (ft) => { try { return Number(BigInt(ft) / 10000n) - FILETIME_EPOCH_MS } catch { return NaN } }

const TREE = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$root = [int]$env:HUB_PID',
  '$want = $env:HUB_START',
  '$since = $null; if ($env:HUB_SINCE) { $since = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:HUB_SINCE).UtcDateTime }',
  '$gp = Get-Process -Id $root',
  '$rootOk = $false',
  'if ($gp) { if ($want) { $rootOk = ($gp.StartTime.ToFileTimeUtc() -eq [long]$want) } elseif ($since) { $rootOk = ($gp.StartTime.ToUniversalTime() -ge $since) } }',
  '$rootMade = $null; if ($want) { $rootMade = [DateTime]::FromFileTimeUtc([long]$want) } elseif ($since) { $rootMade = $since }',
  '$cap = [DateTime]::MaxValue; if ($gp -and -not $rootOk) { $cap = $gp.StartTime.ToUniversalTime() }',
  '$made = @{}',
  'if ($rootMade -and ($rootOk -or $env:HUB_STRICT -ne "1")) { $made[$root] = $rootMade }',
  'function Snap { @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CreationDate) }',
  'function Add-Children($all) { $found = @(); $more = $true',
  '  while ($more) { $more = $false; foreach ($p in $all) { $id = [int]$p.ProcessId; $pp = [int]$p.ParentProcessId',
  '    if ($made.ContainsKey($id) -or -not $made.ContainsKey($pp) -or -not $p.CreationDate) { continue }',
  '    $c = $p.CreationDate.ToUniversalTime()',
  '    if ($c -lt $made[$pp]) { continue }',
  '    if ($pp -eq $root -and $c -ge $script:cap) { continue }',
  '    $made[$id] = $c; $found += $id; $more = $true } }',
  '  return $found }',
  'if ($env:HUB_MODE -eq "list") {',
  '  $out = @(foreach ($id in @(Add-Children (Snap))) { $q = Get-Process -Id $id; if ($q) { [pscustomobject]@{ pid = $id; start = [string]$q.StartTime.ToFileTimeUtc() } } })',
  '  ConvertTo-Json -Compress -InputObject @{ root = $rootOk; left = $out }; exit }',
  'Add-Children (Snap) | Out-Null',
  'if ($rootOk) { Stop-Process -Id $root -Force; $script:cap = [DateTime]::UtcNow }',
  '$n = 0; foreach ($k in @($made.Keys)) { if ($k -ne $root) { Stop-Process -Id $k -Force; $n++ } }',
  'if ($made.Count -gt 0) { for ($i = 0; $i -lt 4; $i++) { Start-Sleep -Milliseconds 250; foreach ($k in @(Add-Children (Snap))) { Stop-Process -Id $k -Force; $n++ } } }',
  'ConvertTo-Json -Compress -InputObject @{ root = $rootOk; killed = $n }',
].join('\n')

function killTree(pid, o) {
  const opts = o || {}
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0) { resolve(opts.list ? { root: false, left: [] } : { root: false, killed: 0 }); return }
    if (MAC) { procs.killTree(pid, opts).then(resolve, () => resolve(opts.list ? { root: false, left: [] } : { root: false, killed: 0, failed: true })); return }
    if (!WIN) {
      if (opts.list) { resolve({ root: false, left: [] }); return }
      try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch {  } }
      resolve({ root: true, killed: 0 })
      return
    }
    const env = Object.assign({}, process.env, { HUB_PID: String(pid), HUB_START: opts.start ? String(opts.start) : '', HUB_SINCE: opts.since ? String(Math.floor(opts.since)) : '',
      HUB_STRICT: opts.strict ? '1' : '', HUB_MODE: opts.list ? 'list' : '' })
    execFile(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(TREE, 'utf16le').toString('base64')],
      { env, timeout: 30000, windowsHide: true, encoding: 'utf8' }, (err, out) => {
        let r = null
        try { r = JSON.parse(String(out).trim()) } catch {  }
        if (!r || typeof r !== 'object') { resolve(opts.list ? { root: false, left: [] } : { root: false, killed: 0, failed: true }); return }
        if (opts.list) {
          const left = (Array.isArray(r.left) ? r.left : r.left ? [r.left] : []).filter((x) => x && Number.isInteger(x.pid) && /^\d+$/.test(String(x.start)))
            .map((x) => ({ pid: x.pid, start: String(x.start) }))
          resolve({ root: r.root === true, left })
        } else resolve({ root: r.root === true, killed: Number(r.killed) || 0 })
      })
  })
}

class ActionError extends Error {}

const HUB_FOLDER = 'Scripts don’t run in the hub’s own folders.'

class Actions extends EventEmitter {
  constructor(o) {
    super()
    this.folderOf = o.folderOf
    this.inHub = o.inHub || (() => false)
    this.access = o.access
    this.runsPath = o.runsPath
    this.npmCli = o.npmCli !== undefined ? o.npmCli : findNpmCli()
    this.npmCmd = o.npmCmd !== undefined ? o.npmCmd : findNpmCmd()
    this.env = o.env || process.env
    this.processStart = o.processStart || processStart
    this.killTree = o.killTree || killTree
    this.graceMs = o.graceMs != null ? o.graceMs : GRACE_MS
    this.log = o.log || (() => {})
    this.runs = []
    this.stale = this.readNoted()
    this.noted = new Map()
    this.writeNoted()
  }

  need() { if (!this.access.on('actions')) throw new ActionError('Turned off in Settings') }

  folder(chatId, asked) {
    let f = null
    try { f = typeof chatId === 'string' ? this.folderOf(chatId) : null } catch (e) { throw new ActionError((e && e.message) || HUB_FOLDER) }
    if (!f) throw new ActionError('This chat has no folder of its own to run scripts in.')
    if (this.inHub(f)) throw new ActionError(HUB_FOLDER)
    if (asked != null && asked !== '' && (typeof asked !== 'string' || path.resolve(asked).toLowerCase() !== path.resolve(f).toLowerCase())) {
      throw new ActionError('Scripts run only in the chat’s own folder.')
    }
    return f
  }

  actionsFor(chatId) {
    this.need()
    const folder = this.folder(chatId)
    const all = readAllScripts(folder) || {}
    const actions = Object.keys(all).filter(okName).map((name) => {
      const a = { id: name, label: name, kind: 'script', script: all[name], long: looksLong(name, all[name]) }
      if (Object.prototype.hasOwnProperty.call(all, 'pre' + name)) a.pre = all['pre' + name]
      if (Object.prototype.hasOwnProperty.call(all, 'post' + name)) a.post = all['post' + name]
      return a
    })
    return { folder, actions, running: this.runs.filter((r) => r.status === 'running' && same(r.folder, folder)).map(shown) }
  }

  actionRun(chatId, script, asked) {
    this.need()
    if (!okName(script)) throw new ActionError('That isn’t a script this folder has.')
    const folder = this.folder(chatId, asked)
    const scripts = readScripts(folder)
    if (!scripts || !Object.prototype.hasOwnProperty.call(scripts, script)) throw new ActionError('That isn’t a script this folder has.')
    const running = this.runs.filter((r) => r.status === 'running')
    if (running.some((r) => same(r.folder, folder) && r.script === script)) throw new ActionError('That script is already running in this folder.')
    if (running.length >= MAX_RUNNING) throw new ActionError('Three scripts are running on the PC already. Stop one first.')

    const env = cleanEnv(this.env)
    if (MAC) env.PATH = macPath(env.PATH)
    const stdio = ['ignore', 'pipe', 'pipe']
    let child
    if (this.npmCli) {
      child = spawn(process.execPath, [this.npmCli, 'run', script], { cwd: folder, env, windowsHide: true, stdio, detached: !WIN })
    } else if (WIN) {
      if (!this.npmCmd || /["%^&|<>\r\n]/.test(this.npmCmd)) throw new ActionError('npm wasn’t found next to the hub’s Node, so scripts can’t run.')
      child = spawn(CMD, ['/d', '/s', '/c', '""' + this.npmCmd + '" run ' + script + '"'], { cwd: folder, env, windowsHide: true, stdio, windowsVerbatimArguments: true })
    } else {
      child = spawn('npm', ['run', script], { cwd: folder, env, stdio, detached: true })
    }
    const run = {
      runId: crypto.randomBytes(8).toString('hex'), chatId, folder, script, command: scripts[script], long: looksLong(script, scripts[script]),
      status: 'running', code: null, signal: null, startedAt: Date.now(), endedAt: null, ms: null, pid: child.pid || null,
      out: [], outLen: 0, pending: '', skipped: 0, allow: RATE, allowAt: Date.now(), timer: null, child, stopping: false,
      exited: false, exitCode: null, exitSignal: null, left: [], afterExit: null,
    }
    this.runs.push(run)
    this.trim()
    this.log('a script was run from the phone: npm run ' + script + ' in ' + path.basename(folder))
    const take = (dec) => (d) => this.output(run, dec.write(d))
    const d1 = new StringDecoder('utf8')
    const d2 = new StringDecoder('utf8')
    child.stdout.on('data', take(d1))
    child.stderr.on('data', take(d2))
    child.stdout.on('error', () => {})
    child.stderr.on('error', () => {})
    child.on('error', (e) => { this.output(run, '\n' + (e && e.message ? e.message : 'It couldn’t start.') + '\n'); this.finish(run, null, null) })
    child.on('close', (code, signal) => this.finish(run, code, signal))
    child.on('exit', (code, signal) => {
      run.exited = true
      run.exitCode = code
      run.exitSignal = signal
      setTimeout(() => { this.afterExit(run).catch(() => {}) }, run.stopping ? Math.min(1000, this.graceMs) : this.graceMs).unref()
    })
    if (run.pid) {
      this.noted.set(run.runId, [{ pid: run.pid, start: null, since: run.startedAt }])
      this.writeNoted()
      this.processStart(run.pid).then((start) => {
        if (start && run.status === 'running' && !run.exited) { run.start = start; this.noted.set(run.runId, [{ pid: run.pid, start }]); this.writeNoted() }
      }, () => {})
    }
    return { runId: run.runId }
  }

  afterExit(run) {
    if (run.status !== 'running') return Promise.resolve()
    if (run.afterExit) return run.afterExit
    run.afterExit = (async () => {
      const found = await this.killTree(run.pid, { since: run.startedAt - 2000, start: run.start || null, list: true }).catch(() => null)
      if (run.status !== 'running') return
      let left = (found && Array.isArray(found.left) ? found.left : [])
      if (run.child) { run.child.stdout.destroy(); run.child.stderr.destroy() }
      if (run.stopping) { for (const l of left) await this.killTree(l.pid, { start: l.start, strict: true }); left = [] }
      run.left = left
      if (left.length) this.output(run, '\n[npm has finished, but something the script started is still running. Stop ends it.]\n')
      else if (!run.stopping) this.output(run, '\n[npm has finished, but something the script started still held its output open. The hub has let go of it; it may still be running on the PC.]\n')
      this.finish(run, run.exitCode, run.exitSignal)
    })()
    return run.afterExit
  }

  output(run, chunk) {
    if (!chunk) return
    const b = Buffer.from(chunk, 'utf8')
    run.out.push(b)
    run.outLen += b.length
    while (run.outLen > KEEP_OUTPUT && run.out.length > 1) run.outLen -= run.out.shift().length
    if (run.outLen > KEEP_OUTPUT) { run.out[0] = run.out[0].subarray(run.outLen - KEEP_OUTPUT); run.outLen = KEEP_OUTPUT }
    run.pending += chunk
    if (run.pending.length > PENDING_MAX) { run.skipped += run.pending.length - PENDING_MAX; run.pending = run.pending.slice(-PENDING_MAX) }
    if (!run.timer) run.timer = setTimeout(() => this.flush(run), FLUSH_MS)
  }
  flush(run, last) {
    clearTimeout(run.timer)
    run.timer = null
    if (!run.pending && !run.skipped) return
    const now = Date.now()
    run.allow = Math.min(RATE, run.allow + (now - run.allowAt) * RATE / 1000)
    run.allowAt = now
    if (last && run.pending.length > BATCH_MAX) { run.skipped += run.pending.length - BATCH_MAX; run.pending = run.pending.slice(-BATCH_MAX) }
    const n = last ? run.pending.length : Math.min(run.pending.length, BATCH_MAX, Math.floor(run.allow))
    if (n <= 0 && !last) { run.timer = setTimeout(() => this.flush(run), FLUSH_MS); return }
    let chunk = run.pending.slice(0, n)
    run.pending = run.pending.slice(n)
    run.allow -= n
    if (run.skipped) { chunk = skippedNote(run.skipped) + chunk; run.skipped = 0 }
    if (run.pending && !last) run.timer = setTimeout(() => this.flush(run), FLUSH_MS)
    if (chunk) this.emit('output', run, chunk)
  }
  finish(run, code, signal) {
    if (run.status !== 'running') return
    this.flush(run, true)
    run.pending = ''
    run.status = run.stopping ? 'stopped' : code === 0 ? 'done' : 'failed'
    run.code = code
    run.signal = signal
    run.endedAt = Date.now()
    run.ms = run.endedAt - run.startedAt
    run.child = null
    if (run.left.length) this.noted.set(run.runId, run.left.slice())
    else this.noted.delete(run.runId)
    this.writeNoted()
    this.emit('end', run)
  }
  trim() {
    while (this.runs.length > KEEP_RUNS) {
      const i = this.runs.findIndex((r) => r.status !== 'running' && !r.left.length)
      if (i < 0) break
      this.runs.splice(i, 1)
    }
  }

  async actionStop(runId) {
    const run = this.runs.find((r) => r.runId === runId)
    if (!run) throw new ActionError('That run isn’t known.')
    if (run.status === 'running') {
      run.stopping = true
      if (run.exited) await this.afterExit(run)
      else if (run.pid) await this.killTree(run.pid, { since: run.startedAt - 2000, start: run.start || null, strict: true })
      return {}
    }
    if (run.left.length) {
      const left = run.left
      run.left = []
      for (const l of left) await this.killTree(l.pid, { start: l.start, strict: true })
      this.noted.delete(run.runId)
      this.writeNoted()
      this.emit('end', run)
    }
    return {}
  }

  actionRuns() { return { runs: this.runs.slice().reverse().map(shown) } }
  actionLog(runId) {
    const run = this.runs.find((r) => r.runId === runId)
    if (!run) throw new ActionError('That run isn’t known.')
    let output = Buffer.concat(run.out).toString('utf8').replace(/^�+/, '')
    if (run.pending && output.endsWith(run.pending)) output = output.slice(0, output.length - run.pending.length)
    return Object.assign(shown(run), { output })
  }
  known(runId) { return this.runs.some((r) => r.runId === runId) }

  ownerOf(pids) {
    const ids = new Set((pids || []).filter((n) => Number.isInteger(n) && n > 0))
    if (!ids.size) return null
    for (let i = this.runs.length - 1; i >= 0; i--) {
      const r = this.runs[i]
      const mine = (r.status === 'running' && !r.exited && r.pid && ids.has(r.pid)) || (r.left || []).some((l) => ids.has(l.pid))
      if (mine) return { runId: r.runId, script: r.script, chatId: r.chatId || null }
    }
    return null
  }

  readNoted() {
    try {
      const list = JSON.parse(fs.readFileSync(this.runsPath, 'utf8'))
      return Array.isArray(list) ? list.filter((x) => x && Number.isInteger(x.pid) && x.pid > 0 &&
        ((typeof x.start === 'string' && /^\d+$/.test(x.start)) || (Number.isInteger(x.since) && x.since > 0)))
        .map((x) => (x.start ? { pid: x.pid, start: x.start } : { pid: x.pid, since: x.since })) : []
    } catch { return [] }
  }
  writeNoted() {
    if (!this.runsPath) return
    const list = []
    for (const l of this.noted.values()) for (const x of l) list.push(x.start ? { pid: x.pid, start: x.start } : { pid: x.pid, since: x.since })
    for (const s of this.stale) list.push(s)
    try { writeAtomic(this.runsPath, JSON.stringify(list)) } catch (e) { this.log('could not note the running scripts: ' + e.message) }
  }
  async cleanupStale() {
    let n = 0
    for (const s of this.stale.slice()) {
      const now = await this.processStart(s.pid)
      let start = null
      if (now && s.start && now === s.start) start = now
      else if (now && !s.start && s.since && (WIN || MAC)) { const ms = WIN ? fileTimeMs(now) : Number(now); if (ms >= s.since - 2000 && ms <= s.since + 5000) start = now }
      if (start) { await this.killTree(s.pid, { start, strict: true }); n++ }
      this.stale = this.stale.filter((x) => x !== s)
    }
    this.writeNoted()
    if (n) this.log('stopped ' + n + ' script' + (n > 1 ? 's' : '') + ' left running from before')
    return n
  }

  async close() {
    const running = this.runs.filter((r) => r.status === 'running')
    const leftovers = this.runs.filter((r) => r.status !== 'running' && r.left.length)
    await Promise.all(running.map((r) => new Promise((resolve) => {
      const done = (x) => { if (x === r) { clearTimeout(t); this.removeListener('end', done); resolve() } }
      const t = setTimeout(() => { this.removeListener('end', done); resolve() }, 5000)
      this.on('end', done)
      this.actionStop(r.runId).catch(() => {})
    })).concat(leftovers.map((r) => this.actionStop(r.runId).catch(() => {}))))
  }
}

const skippedNote = (n) => '\n[... ' + Math.max(1, Math.round(n / 1024)) + ' KB of output skipped here: too much at once. The run’s log keeps the last 2 MB ...]\n'
const same = (a, b) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b)
function shown(r) {
  const s = { runId: r.runId, chatId: r.chatId, folder: r.folder, script: r.script, long: r.long, status: r.status, code: r.code, signal: r.signal,
    startedAt: r.startedAt, endedAt: r.endedAt, ms: r.ms }
  if (r.left && r.left.length) { s.left = true; s.note = 'Something the script started is still running. Stop ends it.' }
  return s
}

module.exports = { Actions, ActionError, looksLong, readScripts, readAllScripts, cleanEnv, macPath, okName, processStart, killTree, findNpmCli, findNpmCmd, fileTimeMs,
  MAX_RUNNING, KEEP_OUTPUT, RATE, BATCH_MAX, HUB_FOLDER, shown }
