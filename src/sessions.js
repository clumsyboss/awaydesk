const cp = require('child_process')
const fs = require('fs')
const crypto = require('crypto')
const { EventEmitter } = require('events')

const forms = require('./questions')
const inuse = require('./inuse')
const { messageContent, shown } = require('./uploads')
const { toolResult, toolEvent, toolSummary } = require('./results')
const claudebin = require('./claudebin')

const MAX_EVENTS = 600

let sdkPromise = null
function loadSdk() {
  if (!sdkPromise) sdkPromise = import('@anthropic-ai/claude-agent-sdk')
  return sdkPromise
}

function promptQueue() {
  const items = []
  let wake = null
  let closed = false
  const poke = () => { if (wake) { const w = wake; wake = null; w() } }
  return {
    push(m) { items.push(m); poke() },
    close() { closed = true; poke() },
    async * [Symbol.asyncIterator]() {
      for (;;) {
        while (items.length) yield items.shift()
        if (closed) return
        await new Promise((resolve) => { wake = resolve })
      }
    },
  }
}

const clip = (s, n) => {
  const t = String(s == null ? '' : s)
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function permissionDetail(name, input) {
  const i = input || {}
  if (typeof i.command === 'string') return clip(i.command, 2000)
  if (typeof i.file_path === 'string') {
    const body = typeof i.content === 'string' ? i.content : typeof i.new_string === 'string' ? i.new_string : ''
    return clip(i.file_path + (body ? '\n\n' + body : ''), 2000)
  }
  try { return clip(JSON.stringify(i, null, 2), 2000) } catch { return '' }
}

function answersOf(result) {
  const u = result && result.behavior === 'allow' && result.updatedInput
  if (!u || !u.answers || typeof u.answers !== 'object') return {}
  const notes = forms.notesOf(u.annotations)
  return notes ? { answers: u.answers, notes } : { answers: u.answers }
}

class Session extends EventEmitter {
  constructor(opts) {
    super()
    this.id = crypto.randomUUID()
    this.cwd = opts.cwd
    this.model = opts.model || null
    this.mode = opts.mode || null
    this.title = opts.title || null
    this.account = opts.account || null
    this.accountName = opts.accountName || null
    this.pinning = opts.pinning || null
    this.spawn = opts.spawn || cp.spawn
    this.marker = null
    this.handedBack = false
    this.fork = !!opts.fork
    this.claudeId = opts.resume && !opts.fork ? opts.resume : null
    this.status = 'starting'
    this.createdAt = Date.now()
    this.updatedAt = this.createdAt
    this.events = []
    this.dropped = false
    this.seq = 0
    this.pending = new Map()
    this.live = ''
    this.lastError = null
    this.queue = promptQueue()
    this.queryFn = opts.queryFn
    this.env = opts.env
    this.resume = opts.resume || null
    this.extraDirs = opts.extraDirs || []
    this.claudePath = opts.claudePath || null
  }

  summary() {
    return {
      id: this.id, title: this.title, cwd: this.cwd, model: this.model, mode: this.mode, status: this.status, account: this.account,
      claudeId: this.claudeId, createdAt: this.createdAt, updatedAt: this.updatedAt,
      asking: this.pending.size,
    }
  }

  record(ev) {
    const e = Object.assign({ seq: ++this.seq, at: Date.now() }, ev)
    this.events.push(e)
    if (this.events.length > MAX_EVENTS) { this.events.splice(0, this.events.length - MAX_EVENTS); this.dropped = true }
    this.updatedAt = e.at
    this.emit('event', e)
    return e
  }

  setStatus(s) {
    if (this.status === s) return
    this.status = s
    this.updatedAt = Date.now()
    this.emit('status', s)
  }

  async start() {
    const queryFn = this.queryFn || (await loadSdk()).query
    const options = {
      cwd: this.cwd,
      env: this.env,
      canUseTool: (name, input, o) => this.ask(name, input, o || {}),
      includePartialMessages: true,
      stderr: (d) => { this.lastError = clip(String(d).trim(), 400) },
    }
    if (this.claudePath) options.pathToClaudeCodeExecutable = this.claudePath
    if (this.model) options.model = this.model
    if (this.mode) options.permissionMode = this.mode
    if (this.resume) options.resume = this.resume
    if (this.resume && this.fork) options.forkSession = true
    if (this.extraDirs.length) options.additionalDirectories = this.extraDirs
    if (this.pinning) {
      if (this.pinning.settings) options.extraArgs = { settings: this.pinning.settings }
      options.spawnClaudeCodeProcess = (o) => this.spawnPinned(o)
    }
    this.q = queryFn({ prompt: this.queue, options })
    this.pump()
  }

  spawnPinned(o) {
    const child = this.spawn(o.command, o.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], signal: o.signal, windowsHide: true })
    if (child.stderr) child.stderr.on('data', (d) => { this.lastError = clip(String(d).trim(), 400) })
    this.marker = inuse.write(this.pinning.root, { name: this.pinning.name, pid: child.pid, sessionId: this.claudeId, cwd: this.cwd })
    const drop = () => this.dropMarker()
    child.once('exit', drop)
    child.once('error', drop)
    return child
  }

  dropMarker() {
    const f = this.marker
    this.marker = null
    if (f) inuse.remove(f)
  }

  async pump() {
    try {
      for await (const m of this.q) this.handle(m)
      this.endPending('The session ended.')
      if (this.status !== 'failed') this.setStatus('ended')
      this.dropMarker()
    } catch (e) {
      this.dropMarker()
      this.endPending('The session stopped.')
      this.record({ kind: 'error', text: clip((e && e.message) || String(e), 600) + (this.lastError ? '\n' + this.lastError : '') })
      this.setStatus('failed')
    }
  }

  noteSession() {
    if (!this.marker || !this.pinning || !this.claudeId) return
    try {
      const j = JSON.parse(fs.readFileSync(this.marker, 'utf8'))
      if (j.by === inuse.BY) inuse.write(this.pinning.root, Object.assign(j, { sessionId: this.claudeId }))
    } catch {  }
  }

  handle(m) {
    if (!m || typeof m !== 'object') return
    if (m.type === 'system' && m.subtype === 'init') {
      this.claudeId = m.session_id || this.claudeId
      this.noteSession()
      this.model = m.model || this.model
      this.emit('status', this.status)
      return
    }
    if (m.parent_tool_use_id) return
    if (m.type === 'stream_event') {
      const ev = m.event || {}
      if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') {
        this.live += ev.delta.text
        this.emit('delta', ev.delta.text)
      }
      return
    }
    if (m.type === 'assistant') {
      this.live = ''
      for (const b of (m.message && m.message.content) || []) {
        if (b.type === 'text' && b.text && b.text.trim()) this.record({ kind: 'assistant', text: clip(b.text, 40000) })
        else if (b.type === 'thinking' && b.thinking && b.thinking.trim()) this.record({ kind: 'thinking', text: clip(b.thinking, 20000) })
        else if (b.type === 'tool_use') this.record(toolEvent(b, true))
      }
      return
    }
    if (m.type === 'user') {
      const blocks = m.message && Array.isArray(m.message.content) ? m.message.content : []
      const only = blocks.filter((b) => b && b.type === 'tool_result').length === 1
      for (const b of blocks) {
        if (b.type === 'tool_result') this.record(toolResult(b.tool_use_id, b.is_error, b.content, only ? m.tool_use_result : undefined))
      }
      return
    }
    if (m.type === 'result') {
      this.live = ''
      const ok = m.subtype === 'success' && !m.is_error
      this.record({ kind: 'done', ok, text: ok ? null : clip(m.result || m.subtype, 400), ms: m.duration_ms || null })
      this.setStatus('idle')
    }
  }

  ask(name, input, o) {
    const reqId = crypto.randomUUID()
    return new Promise((resolve) => {
      const signal = o.signal
      const finish = (result, how) => {
        if (!this.pending.has(reqId)) return
        this.pending.delete(reqId)
        if (signal) signal.removeEventListener('abort', onAbort)
        this.record(Object.assign({ kind: 'answer', reqId, allow: result.behavior === 'allow', how }, answersOf(result)))
        if (!this.pending.size && this.status === 'waiting') this.setStatus('working')
        resolve(result)
      }
      const onAbort = () => finish({ behavior: 'deny', message: 'Cancelled.' }, 'cancelled')
      if (signal) {
        if (signal.aborted) { resolve({ behavior: 'deny', message: 'Cancelled.' }); return }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      this.pending.set(reqId, { input, finish, form: forms.isForm(name, input) })
      if (forms.isForm(name, input)) {
        this.record({ kind: 'questions', reqId, questions: forms.forPhone(input) })
        this.setStatus('waiting')
        return
      }
      const what = toolSummary(name, input)
      const title = o.title || (name === 'Bash' || name === 'PowerShell' ? 'Claude wants to run a command'
        : /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name) && what ? 'Claude wants to change ' + what.split(/[\\/]/).pop()
          : 'Claude wants to use ' + name + (what ? ': ' + what : ''))
      this.record({ kind: 'permission', reqId, tool: name, title: clip(title, 300),
        detail: permissionDetail(name, input) })
      this.setStatus('waiting')
    })
  }

  answerForm(reqId, answers, notes) {
    const p = this.pending.get(reqId)
    if (!p || !p.form) return false
    const a = forms.answer(p.input, answers, notes)
    if (!a) return false
    p.finish(a.decision, 'answered')
    return true
  }

  answer(reqId, allow) {
    const p = this.pending.get(reqId)
    if (!p) return false
    if (p.form && allow) return false
    p.finish(allow
      ? { behavior: 'allow', updatedInput: p.input }
      : { behavior: 'deny', message: p.form ? 'The user chose not to answer, from their phone.' : 'The user turned this down from their phone.' },
    allow ? 'allowed' : 'denied')
    return true
  }

  endPending(why) {
    for (const p of [...this.pending.values()]) p.finish({ behavior: 'deny', message: why }, 'cancelled')
  }

  send(text, uploads) {
    const t = String(text || '').trim()
    const files = uploads || []
    if ((!t && !files.length) || this.status === 'ended' || this.status === 'failed') return false
    if (!this.title) this.title = clip((t || files[0].name).replace(/\s+/g, ' '), 70)
    this.record(files.length ? { kind: 'user', text: t, attachments: files.map(shown) } : { kind: 'user', text: t })
    this.queue.push({ type: 'user', message: { role: 'user', content: messageContent(t, files) }, parent_tool_use_id: null })
    if (this.status !== 'waiting') this.setStatus('working')
    return true
  }

  async stop() {
    try { if (this.q && this.q.interrupt) await this.q.interrupt() } catch {  }
  }

  close() {
    this.endPending('The session was closed.')
    this.queue.close()
  }

  handBack(why) {
    if (this.handedBack) return
    this.handedBack = true
    this.record({ kind: 'line', text: why })
    this.stop().finally(() => this.close())
  }
}

class Hub extends EventEmitter {
  constructor(opts) {
    super()
    this.queryFn = (opts && opts.queryFn) || null
    this.accounts = (opts && opts.accounts) || null
    this.spawn = (opts && opts.spawn) || null
    this.sessions = new Map()
    if (this.accounts && this.accounts.switcherRoot && !(opts && opts.sweep === false)) {
      try { inuse.sweep(this.accounts.switcherRoot) } catch {  }
    }
    this.extraDirs = (opts && opts.extraDirs) || []
    this.claude = (opts && opts.claude) || (() => claudebin.find())
    this.platform = (opts && opts.platform) || process.platform
  }

  claudeProgram() { return this.claude() }

  liveLabel() {
    const l = this.accounts ? this.accounts.list().live : null
    return l ? l.label : null
  }

  list() {
    return [...this.sessions.values()].map((s) => s.summary()).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id) { return this.sessions.get(id) || null }

  resolve(account, o) {
    const A = this.accounts
    const { strict, pinned } = o || {}
    if (!account || !A || typeof A.pinningLogin !== 'function') return { account: null, fallback: null, pinning: null }
    const live = typeof A.liveName === 'function' ? A.liveName() : null
    if (account === live && !pinned) return { account: null, fallback: null, pinning: null }
    const p = typeof A.isSaved === 'function' && !A.isSaved(account) ? null : A.pinningLogin(account)
    if (p && p.usable) return { account, fallback: null, pinning: p }
    const label = A.labelOf(account)
    const why = !p ? 'none' : p.why
    const reason = why === 'none' ? label + ' has no pinning login' : why === 'ending' ? label + '’s pinning login ends within the hour'
      : why === 'missing' ? label + '’s pinning login isn’t on this PC any more' : label + '’s pinning login has ended'
    if (strict) throw Object.assign(new Error(reason + ', so a chat can’t start on it. Add a pinning login from Accounts first.'), { code: 'NOPINNING' })
    return { account: null, pinning: null, fallback: { account, why, reason, live: account === live } }
  }

  pickup(pin) {
    const r = this.resolve(pin ? pin.name : null, { pinned: true })
    const label = r.account ? this.accounts.labelOf(r.account) : this.liveLabel()
    return { account: label, pin: pin ? pin.label : null, why: r.fallback ? r.fallback.why : null }
  }

  envFor(account, strict, pinned) {
    const env = Object.assign({}, process.env, { CLAUDE_AGENT_SDK_CLIENT_APP: 'remote-cc-hub/' + require('../package.json').version })
    delete env.CLAUDE_CONFIG_DIR
    delete env.CLAUDE_SECURESTORAGE_CONFIG_DIR
    delete env.CLAUDE_CODE_ENTRYPOINT
    if (this.platform === 'darwin') {
      const k = Object.keys(env).find((x) => x.toUpperCase() === 'PATH') || 'PATH'
      env[k] = require('./actions').macPath(env[k], '/opt/homebrew/bin')
    }
    const r = this.resolve(account, { strict, pinned })
    if (!r.account) return { env, account: null, pinning: null, fallback: r.fallback }
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR = r.pinning.dir
    delete env.CLAUDE_CODE_OAUTH_TOKEN
    const A = this.accounts
    return { env, account: r.account, pinning: { root: A.switcherRoot, name: r.account, settings: A.settingsFileFor(r.account) }, fallback: null }
  }

  async create(opts) {
    const program = await this.claudeProgram()
    if (!program.found) throw Object.assign(new Error(program.sentence), { code: 'NOCLAUDE' })
    const { env, account, pinning, fallback } = this.envFor(opts.account, opts.strict, opts.pinned)
    const label = account ? this.accounts.labelOf(account) : this.liveLabel()
    const s = new Session({ cwd: opts.cwd, model: opts.model, mode: opts.mode, resume: opts.resume, fork: opts.fork,
      title: opts.title, account: label, accountName: account, env, pinning, spawn: this.spawn, queryFn: this.queryFn, extraDirs: this.extraDirs, claudePath: program.path })
    for (const e of opts.history || []) s.record(e)
    if (opts.history && opts.history.length) s.dropped = true
    if (fallback) {
      s.record({ kind: 'line', text: fallback.reason + (fallback.live
        ? ', so this runs on the live account (' + (label || 'the same one') + ' for now), and moves with it if you switch.'
        : ', so this runs on ' + (label || 'the live account') + '.') })
    }
    this.sessions.set(s.id, s)
    s.on('event', (e) => this.emit('event', s.id, e))
    s.on('delta', (t) => this.emit('delta', s.id, t))
    s.on('status', () => this.emit('changed'))
    await s.start()
    if (opts.text || (opts.uploads && opts.uploads.length)) s.send(opts.text, opts.uploads)
    else if (opts.resume) s.setStatus('idle')
    this.emit('changed')
    return s
  }

  remove(id) {
    const s = this.sessions.get(id)
    if (!s) return
    s.close()
    this.sessions.delete(id)
    this.emit('changed')
  }

  closeAll() { for (const s of this.sessions.values()) s.close() }
}

module.exports = { Hub, Session, promptQueue, toolSummary, toolResult, toolEvent, permissionDetail, loadSdk }
