const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { WebSocketServer } = require('ws')

const { Hub, loadSdk } = require('./sessions')
const { Accounts } = require('./accounts')
const inbox = require('./inbox')
const { Agents } = require('./agents')
const { Chats, Tail, readBack } = require('./chats')
const results = require('./results')
const { Remote } = require('./remote')
const { Devices, nameFor } = require('./devices')
const { Door } = require('./door')
const { GitReader, GIT_REQUESTS, answer: gitAnswer } = require('./git')
const { Notifier, MIN_TURN_MS } = require('./notifier')
const { Push } = require('./push')
const { Uploads, filesNote, isImage, shown, MAX_BYTES } = require('./uploads')
const { SwitcherActions } = require('./switcher')
const { Logins } = require('./logins')
const { Limits } = require('./limits')
const { Schedules } = require('./schedules')
const { PhoneSignIn } = require('./signin')
const { PhonePins } = require('./pinning')
const forms = require('./questions')
const { Files, FileError, Jobs } = require('./files')
const { PcAccess, PcScreen, PcError } = require('./pc')
const { Actions, ActionError } = require('./actions')
const { pipeline } = require('stream')
const { LocalApps, PlainError, localUrl, webUrl, looksLikeDebugger } = require('./localapps')
const features = require('./features')
const { Sharing } = require('./sharing')
const { Snapshots } = require('./snapshot')
const { ChatMeta } = require('./chatmeta')
const { Prompts } = require('./prompts')
const { searchFile, searchChats, cleanQuery, LIMIT_ALL, LIMIT_ONE } = require('./search')
const chatExport = require('./export')
const { PipeService } = require('./pipe/service')
const { PipeApps, APP_COOKIE, MAX_APPS, cookieValues } = require('./pipe-apps')
const hooksLib = require('./hooks')
const autostart = require('./autostart')

const PORT = Number(process.env.CLAUDE_HUB_PORT) || 7311
const PROXY_PORT = Number(process.env.CLAUDE_HUB_PROXY_PORT) || PORT + 1
const DATA = process.env.CLAUDE_HUB_HOME || path.join(os.homedir(), '.claude-hub')
const WEB = process.env.CLAUDE_HUB_WEB || path.join(__dirname, '..', 'web', 'dist')
const PUBLIC = new Set(['/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/sw.js'])
const ASSET = /^\/assets\/[\w-][\w.-]*$/
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
const RESET_MARGIN_MS = 30 * 1000
const HISTORY_BYTES = 1536 * 1024
const CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; font-src 'self'; frame-ancestors 'none'"
const PIPE_HEADER_BYTES = 1024 * 1024
const LOCAL_CONNECTIONS = 256
const LOCAL_CONNECTIONS_PER_ADDRESS = 32
const UPLOAD_REQUEST_MS = 5 * 60 * 1000
const WS_PROTOCOL = 'awaydesk'
const WS_KEY_PREFIX = 'awaydesk-key.'
const LOCAL_COOKIE_VALUES = 64
const COPY_TAKEN_LOG_MS = 24 * 60 * 60 * 1000
const COOKIE_BACK_LOG_MS = 60 * 1000
const TIDY_LINES = 180
const TIDY_PARTS = 400
const TIDY_FOLDERS = 2
const DEVICE_LIVE_MAX = 16
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/

function loadToken(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, 'token')
  try {
    const t = fs.readFileSync(f, 'utf8').trim()
    if (/^[a-f0-9]{64}$/.test(t)) return t
  } catch {  }
  const t = crypto.randomBytes(32).toString('hex')
  fs.writeFileSync(f, t, { mode: 0o600 })
  return t
}

function ownDataFolder(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') { try { if ((fs.statSync(dir).mode & 0o077) !== 0) fs.chmodSync(dir, 0o700) } catch {  } }
}

function loadHookSecret(dir) {
  ownDataFolder(dir)
  const f = path.join(dir, 'hook-secret')
  try {
    const t = fs.readFileSync(f, 'utf8').trim()
    if (/^[a-f0-9]{64}$/.test(t)) return t
  } catch {  }
  const t = crypto.randomBytes(32).toString('hex')
  fs.writeFileSync(f, t, { mode: 0o600 })
  return t
}

function loadState(file) {
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return s && typeof s === 'object' ? s : {} } catch { return {} }
}
function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n')
  fs.renameSync(tmp, file)
}

const loopback = (req) => ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.localAddress)
function plainLocal(req) {
  if (req.headers.origin !== undefined) return false
  return req.headers.host === '127.0.0.1:' + req.socket.localPort
}

function readJson(req, max) {
  return new Promise((resolve) => {
    let size = 0
    const parts = []
    req.on('data', (d) => { size += d.length; if (size > max) { req.destroy(); resolve(null) } else parts.push(d) })
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))) } catch { resolve(null) } })
    req.on('error', () => resolve(null))
  })
}

function tailscaleAddresses() {
  const out = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue
      const [x, y] = a.address.split('.').map(Number)
      if (x === 100 && y >= 64 && y <= 127) out.push(a.address)
    }
  }
  return out
}

function same(a, b) {
  const x = Buffer.from(String(a || ''))
  const y = Buffer.from(String(b || ''))
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

const kindOf = (e) => String((e && e.code) || (e && e.name) || 'error').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40) || 'error'

const UNEXPECTED = 'That didn’t work. Try again.'

function assetNamesIn(dir) {
  try { return new Set(fs.readdirSync(path.join(dir, 'assets'), { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name)) } catch { return new Set() }
}

function keepRunning(log) {
  if (keepRunning.on) return
  keepRunning.on = true
  process.on('unhandledRejection', (e) => { try { log('a background task failed (' + kindOf(e) + ')') } catch {  } })
}

function cookieTokens(req) {
  const pipe = req.via === 'pipe'
  return cookieValues(req.headers.cookie, pipe ? '__Host-hub' : 'hub').filter((v) => /^[a-f0-9]{64}$/.test(v)).slice(0, pipe ? 4 : LOCAL_COOKIE_VALUES)
}

const isLoopback = (a) => a === '::1' || /^(?:::ffff:)?127\./i.test(String(a || ''))

function capConnections(srv, max, perAddress, counted = (a) => !isLoopback(a)) {
  srv.maxConnections = max
  const open = new Map()
  srv.on('connection', (socket) => {
    const a = socket.remoteAddress
    if (!a || !counted(a)) return
    const n = (open.get(a) || 0) + 1
    if (n > perAddress) { socket.destroy(); return }
    open.set(a, n)
    socket.once('close', () => { const m = open.get(a) - 1; if (m > 0) open.set(a, m); else open.delete(a) })
  })
  return open
}

function protocolKey(header) {
  if (typeof header !== 'string') return null
  const keys = header.split(',').map((p) => p.trim()).filter((p) => p.startsWith(WS_KEY_PREFIX))
  if (keys.length !== 1) return null
  const k = keys[0].slice(WS_KEY_PREFIX.length)
  return /^[a-f0-9]{64}$/.test(k) ? k : null
}

const VIA = ['local', 'tailnet', 'pipe']
const PIPE_REFUSALS = {
  'old-relay': 'Opening pages from this PC through Remote access needs an update of the Awaydesk (beta) service.',
  full: 'Up to 8 pages can be shared through Remote access at once. Stop sharing one first.',
  'not-now': 'The page couldn\'t be shared just now. Try again in a minute.',
}
const pipeRefusal = (reason) => Object.assign(new PlainError(PIPE_REFUSALS[reason] || PIPE_REFUSALS['not-now']), { reason: PIPE_REFUSALS[reason] ? reason : 'not-now' })
const GATE_STYLE = 'body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}h1{font-size:1.25rem}'
const GATE_CSP = "default-src 'none'; style-src 'sha256-" + crypto.createHash('sha256').update(GATE_STYLE).digest('base64') + "'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const gatePage = (title, text) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<meta name="color-scheme" content="light dark"><title>' + title + '</title><style>' + GATE_STYLE + '</style></head><body><h1>' + title + '</h1>' + (text ? '<p>' + text + '</p>' : '') + '</body></html>'
const GATE_NO_SIGN_IN = gatePage('Open this from Awaydesk', 'This page is on your PC. To see it, open it from Awaydesk on a device you have signed in.')
const GATE_OLD_TICKET = gatePage('This link has been used or is too old', 'Open the page again from Awaydesk.')
const GATE_NOT_SHARED = gatePage('This page isn\'t shared any more.', '')
const fromOtherSite = (req) => { const site = req.headers['sec-fetch-site']; return site === 'cross-site' || site === 'same-site' }
function onlyCookie(req, name) {
  if (req.headers.cookie == null) return
  const v = cookieValues(req.headers.cookie, name)
  if (v.length) req.headers.cookie = v.map((x) => name + '=' + x).join('; ')
  else delete req.headers.cookie
}
function foreignCookieNames(header, keep, most) {
  if (header == null) return []
  const seen = new Map()
  const h = String(header)
  for (let at = 0, k = 0; at < h.length && k < TIDY_PARTS; k++) {
    let end = h.indexOf(';', at)
    if (end < 0) end = h.length
    const part = h.slice(at, end)
    at = end + 1
    const i = part.indexOf('=')
    const n = (i < 0 ? part : part.slice(0, i)).trim()
    if (!n || n === keep || /^__host-/i.test(n) || !COOKIE_NAME_RE.test(n)) continue
    seen.set(n, (seen.get(n) || 0) + part.length)
  }
  return [...seen].sort((a, b) => b[1] - a[1]).slice(0, most).map((x) => x[0])
}
function tidyFor(header, name, reqPath, keep) {
  const labels = typeof name === 'string' ? name.split('.') : []
  if (header == null || labels.length < 4) return []
  const domains = []
  for (let i = labels.length - 2; i >= 1; i--) domains.push(labels.slice(i).join('.'))
  const paths = ['/']
  const parts = String(reqPath || '/').split('/').slice(1, -1)
  for (let i = 0; i < Math.min(parts.length, TIDY_FOLDERS) && /^[A-Za-z0-9._~!$&'()*+,=:@%-]{1,64}$/.test(parts[i]); i++) {
    const p = '/' + parts.slice(0, i + 1).join('/')
    paths.push(p, p + '/')
  }
  const names = foreignCookieNames(header, keep, Math.max(1, Math.floor(TIDY_LINES / (domains.length * paths.length))))
  return names.flatMap((n) => domains.flatMap((d) => paths.map((p) => n + '=; Domain=' + d + '; Path=' + p + '; Max-Age=0; Secure')))
}
const FRAME_DESTS = new Set(['iframe', 'frame', 'embed', 'object', 'fencedframe'])
function pathOnly(url) {
  if (typeof url !== 'string' || url[0] !== '/') return false
  for (const part of url.split('?')[0].split(/[/\\]/)) {
    let plain = part
    try { plain = decodeURIComponent(part) } catch {  }
    if (part === '..' || plain.split(/[/\\]/).includes('..')) return false
  }
  return true
}

function createServer(opts) {
  const o = opts || {}
  const token = o.token || loadToken(DATA)
  const assetNames = assetNamesIn(WEB)
  const accounts = o.accounts || new Accounts()
  const uploads = o.uploads || new Uploads(o.uploadsDir || path.join(DATA, 'uploads'))
  uploads.cleanup()
  const hub = o.hub || new Hub({ accounts, extraDirs: [uploads.dir] })
  const startedAt = Date.now()
  const chats = o.chats || new Chats({ accounts })
  if (chats instanceof Chats && !chats.accounts) chats.accounts = accounts
  const agents = o.agents || new Agents()
  const remote = o.remote || new Remote()
  const push = o.push || new Push(o.pushPath || path.join(DATA, 'push.json'))
  const hookSecret = o.hookSecret || loadHookSecret(DATA)
  const log = o.log || (() => {})
  const chatName = (c) => (c ? '"' + String(c.title || c.name || c.sessionId).slice(0, 40) + '"' : 'an unknown chat')
  const playground = o.playground || path.join(DATA, 'playground')
  fs.mkdirSync(playground, { recursive: true })
  const devices = o.devices || new Devices(o.devicesPath || path.join(DATA, 'devices.json'))
  const byCookie = (req) => {
    const values = cookieTokens(req)
    if (!values.length) return null
    const link = req.via === 'pipe' ? -1 : values.findIndex((c) => same(c, token))
    const found = devices.checkAny(link < 0 ? values : values.slice(0, link))
    if (found) return { who: found.device, token: found.token }
    return link < 0 ? null : { who: { id: 'link', name: 'Signed in with the link', link: true }, token: null }
  }
  const signedInBy = (req) => req.signedInWith || byCookie(req)
  const whoIs = (req) => { const s = signedInBy(req); return s ? s.who : null }
  const authed = (req) => !!whoIs(req)
  const signIn = (dev, via) =>
    via === 'pipe' ? '__Host-hub=' + dev.token + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000; Priority=High'
      : 'hub=' + dev.token + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000' + (via === 'tailnet' ? '; Secure' : '') + '; Priority=High'
  const copyLogged = new Map()
  const logOnce = (kind, id, every, text) => {
    const k = kind + ':' + id + ':' + text
    const now = Date.now()
    if (now - (copyLogged.get(k) || -Infinity) < every) return
    copyLogged.set(k, now)
    if (copyLogged.size > 1000) for (const [x, at] of copyLogged) if (now - at > COPY_TAKEN_LOG_MS) copyLogged.delete(x)
    log(text)
  }
  const chatMeta = o.chatMeta || new ChatMeta(o.chatMetaPath || path.join(DATA, 'chat-meta.json'))
  const prompts = o.prompts || new Prompts(o.promptsPath || path.join(DATA, 'prompts.json'))
  const MAX_EXPORTS_AT_ONCE = 2
  const exports_ = o.exports || new chatExport.Exports({ keepMs: o.exportKeepMs })
  const statePath = o.statePath || path.join(DATA, 'state.json')
  const state = loadState(statePath)
  remote.setAway(state.away === true)
  remote.on('away', (on) => {
    state.away = on
    log('I\'m away: ' + (on ? 'on, Claude\'s questions come to the phone' : 'off, Claude\'s questions stay at the PC'))
    try { saveState(statePath, state) } catch (e) { log('could not save the away switch: ' + e.message) }
  })

  async function hook(kind, req, res) {
    const done = (obj) => { if (!res.writableEnded) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj || {})) }
    const body = await readJson(req, 2 * 1024 * 1024)
    if (!body || typeof body.session_id !== 'string') { done(null); return }
    if (kind === 'notification') {
      log('notification (' + String(body.notification_type || '?') + ') from ' + chatName(lastChats.find((c) => c.sessionId === body.session_id)))
      remote.notify(body)
      done(null)
      return
    }
    if (hub.list().some((x) => x.claudeId === body.session_id)) { done(null); return }
    let chat = lastChats.find((c) => c.sessionId === body.session_id)
    if (!chat) { rescan(false); chat = lastChats.find((c) => c.sessionId === body.session_id) }
    const tool = String(body.tool_name || '?')
    const form = forms.isForm(tool, body.tool_input)
    if (kind === 'pretooluse') {
      if (!form || !chat || !remote.away) {
        if (form) log(tool + ' from ' + chatName(chat) + ': at the PC (' + (chat ? 'you\'re not away' : 'chat not found') + ')')
        done(null)
        return
      }
      log(tool + ' from ' + chatName(chat) + ': on the phone (you\'re away)')
      const reqId = remote.ask(body, done, (gone) => res.on('close', () => { if (!res.writableEnded) gone() }), 'pretooluse')
      remote.once('settled:' + reqId, (how) => log(tool + ' from ' + chatName(chat) + ': ' + how))
      return
    }
    if (form) {
      if (chat) remote.atThePc(body.session_id)
      log(tool + ' from ' + chatName(chat) + ': at the PC')
      done(null)
      return
    }
    if (!chat || chat.source === 'Terminal') {
      log(tool + ' question from ' + chatName(chat) + ': left to the PC (' + (chat ? 'a terminal chat' : 'chat not found') + ')')
      done(null)
      return
    }
    log(tool + ' question from ' + chatName(chat) + ': on the phone')
    const reqId = remote.ask(body, done, (gone) => res.on('close', () => { if (!res.writableEnded) gone() }))
    remote.once('settled:' + reqId, (how) => log(tool + ' question from ' + chatName(chat) + ': ' + how))
  }

  const sameOrigin = (req, via) => {
    const origin = req.headers.origin || ''
    if (via === 'pipe') return !!pipeHost && origin === 'https://' + pipeHost
    const hosts = [req.headers.host, via === 'tailnet' ? req.headers['x-forwarded-host'] : null].filter((h) => typeof h === 'string')
    return hosts.some((h) => origin === 'http://' + h || origin === 'https://' + h)
  }

  function newDevice(dev, name, via) {
    broadcastDevices()
    all({ type: 'deviceAdded', device: { id: dev.id, name }, via })
    for (const d of push.devices()) {
      if (d.id === dev.id) continue
      push.notify(d.id, { title: 'Awaydesk', body: 'A new device was connected: ' + name, tag: 'device:' + dev.id, url: '/' }, false).catch(() => {})
    }
  }

  const normHost = (h) => (typeof h === 'string' && h ? h.toLowerCase().replace(/:443$/, '') : null)
  let pipeHost = normHost(o.pipeHost)
  const pipeName = () => (pipeHost ? pipeHost.replace(/:\d+$/, '') : null)
  const door = o.door || new Door({ now: o.doorNow, limits: o.doorLimits })
  const pipeSockets = new Set()
  const armHead = (socket) => {
    clearTimeout(socket.headTimer)
    if (socket.destroyed) return
    socket.headTimer = setTimeout(() => socket.destroy(), door.limits.headersMs)
    socket.headTimer.unref()
  }
  const armWaiting = (socket) => {
    clearTimeout(socket.headTimer)
    if (socket.destroyed) return
    socket.headTimer = setTimeout(() => socket.destroy(), Math.max(0, Math.min(door.limits.headersMs, socket.waitingUntil - Date.now())))
    socket.headTimer.unref()
  }
  const pairingPaused = (tell) => {
    const text = 'Pairing over the internet is paused for 15 minutes: there were too many tries.'
    log('pairing over the pipe paused for 15 minutes: more than ' + door.limits.pairTotal.max + ' wrong tries in an hour')
    if (!tell) return
    all({ type: 'notice', text })
    for (const d of push.devices()) push.notify(d.id, { title: 'Awaydesk', body: text, tag: 'pair-paused', url: '/' }, false).catch(() => {})
  }

  function pipeGate(req, res, url) {
    const socket = req.socket
    clearTimeout(socket.headTimer)
    if (!pipeHost || req.headers.host !== pipeHost) { socket.destroy(); return false }
    res.setHeader('Strict-Transport-Security', 'max-age=63072000')
    if (url.pathname !== '/upload') {
      const t = setTimeout(() => { if (!req.complete) socket.destroy() }, door.limits.requestMs)
      t.unref()
      res.once('close', () => clearTimeout(t))
      req.once('end', () => clearTimeout(t))
    }
    const who = whoIs(req)
    if (who) door.signedIn(socket)
    const waiting = !door.isSignedIn(socket)
    if (waiting) socket.waitingRequests = (socket.waitingRequests || 0) + 1
    if (!who && !door.unsignedRequest(socket.pipeAddress)) {
      res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60', Connection: 'close' }).end('Too many requests. Wait a minute.')
      return false
    }
    if (waiting && socket.waitingRequests >= door.limits.waitingRequests) res.setHeader('Connection', 'close')
    res.once('finish', () => (waiting ? armWaiting(socket) : armHead(socket)))
    return true
  }

  function oneConnection(what, fn) {
    return (req, resOrSocket, head) => {
      try { fn(req, resOrSocket, head) } catch (e) {
        log(what + ' could not be handled and its connection was closed (' + kindOf(e) + ')')
        try { (req.socket || resOrSocket).destroy() } catch {  }
      }
    }
  }
  function urlOf(req) { try { return new URL(req.url, 'http://x') } catch { return null } }

  function handle(req, res, via) {
    req.via = via
    const cookies = via === 'pipe' ? req.headers.cookie : undefined
    if (via === 'pipe') onlyCookie(req, '__Host-hub')
    const url = urlOf(req)
    if (!url) { if (via === 'pipe') req.socket.destroy(); else res.writeHead(400, { Connection: 'close' }).end(); return }
    if (via === 'pipe' && !pipeGate(req, res, url)) return
    if (via === 'pipe' && cookies != null && whoIs(req)) {
      const lines = tidyFor(cookies, pipeName(), url.pathname, '__Host-hub')
      if (lines.length) res.setHeader('Set-Cookie', lines)
    }
    const fromAfar = via !== 'local'
    const hm = /^\/claude-hub\/hooks\/([a-f0-9]{64})\/(permission|pretooluse|notification)$/.exec(url.pathname)
    const hellom = /^\/claude-hub\/hello\/([a-f0-9]{64})$/.exec(url.pathname)
    if (hellom) {
      if (fromAfar || req.method !== 'GET' || !loopback(req) || !plainLocal(req) || !hookSecret) { res.writeHead(404).end(); return }
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(require('./hello').helloProof(hookSecret, hellom[1]))
      return
    }
    const stopm = /^\/claude-hub\/stop\/([a-f0-9]{64})$/.exec(url.pathname)
    if (stopm) {
      if (fromAfar || req.method !== 'POST' || !loopback(req) || !plainLocal(req) || !same(stopm[1], hookSecret) || typeof o.onStop !== 'function') { res.writeHead(404).end(); return }
      log('stopping (asked by npm run stop)')
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('stopping')
      setImmediate(() => o.onStop())
      return
    }
    const statusm = /^\/claude-hub\/status\/([a-f0-9]{64})$/.exec(url.pathname)
    if (statusm) {
      if (fromAfar || req.method !== 'GET' || !loopback(req) || !plainLocal(req) || !same(statusm[1], hookSecret)) { res.writeHead(404).end(); return }
      hubStatus().then((obj) => res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(obj)),
        (e) => { log('status failed: ' + ((e && e.message) || e)); res.writeHead(500).end() })
      return
    }
    const pipem = /^\/claude-hub\/pipe\/([a-f0-9]{64})$/.exec(url.pathname)
    if (pipem) {
      if (fromAfar || req.method !== 'POST' || !loopback(req) || !plainLocal(req) || !same(pipem[1], hookSecret) || !pipe) { res.writeHead(404).end(); return }
      readJson(req, 1024).then((body) => {
        const action = body && body.action
        const answer = (obj) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj))
        if (action === 'reload') { pipe.reload(); answer(Object.assign({ ok: true }, pipe.status(), { live: pipe.client ? pipe.client.stats() : null })) } else if (action === 'status') answer(Object.assign({ ok: true }, pipe.status(), { live: pipe.client ? pipe.client.stats() : null }))
        else if (action === 'ticket') {
          if (!pipeHost) { answer({ ok: false, error: 'Remote access is off, so there is no pairing link.' }); return }
          const t = devices.newTicket()
          log('a pairing link was made (npm run pipe:link)')
          answer({ ok: true, url: 'https://' + pipeHost + '/#p=' + t.ticket, expiresAt: t.expiresAt })
        } else if (action === 'devices') answer({ ok: true, devices: devices.list() })
        else if (action === 'cancel') { devices.cancelTickets(); log('pairing links were cancelled (from the extension)'); answer({ ok: true }) }
        else if (action === 'removeDevice') {
          const id = body.id
          if (typeof id !== 'string' || !devices.remove(id)) { answer({ ok: false, error: 'That device is not connected any more.' }); return }
          push.unsubscribe(id)
          appDeviceGone(id)
          log('a device was removed (from the extension)')
          for (const other of wss.clients) if (other.deviceId === id) { send(other, { type: 'signedOut' }); other.close() }
          broadcastDevices()
          answer({ ok: true, devices: devices.list() })
        } else if (action === 'removeAllDevices') {
          const removed = removeEveryDevice()
          log(removed + (removed === 1 ? ' device was' : ' devices were') + ' removed (all at once, from the extension)')
          answer({ ok: true, removed, devices: devices.list() })
        } else if (action === 'enable') {
          const on = body.on === true
          if (!pipe.setEnabled(on)) { answer(Object.assign({ ok: false, error: 'Remote access isn’t set up on this PC.' }, pipe.status())); return }
          log('Remote access turned ' + (on ? 'on' : 'off') + ' (from the extension)')
          answer(Object.assign({ ok: true }, pipe.status()))
        } else if (action === 'reset') {
          if (!pipe.resetAddress()) { answer(Object.assign({ ok: false, error: 'Remote access isn’t set up on this PC.' }, pipe.status())); return }
          const removed = removeEveryDevice()
          devices.endCodes()
          log('Remote access: a new address was made, and ' + removed + (removed === 1 ? ' device was' : ' devices were') + ' removed (from the extension)')
          answer(Object.assign({ ok: true }, pipe.status()))
        } else res.writeHead(400).end()
      }, () => res.writeHead(400).end()).catch((e) => { log('a pipe command could not be handled (' + kindOf(e) + ')'); if (!res.headersSent) res.writeHead(500).end(); else res.destroy() })
      return
    }
    if (hm || url.pathname.startsWith('/claude-hub/')) {
      if (!hm || fromAfar || req.method !== 'POST' || !loopback(req) || !same(hm[1], hookSecret)) { res.writeHead(404).end(); return }
      hook(hm[2], req, res).catch((e) => {
        log('a hook could not be handled (' + kindOf(e) + ')')
        if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
      })
      return
    }
    if (url.pathname === '/' && url.searchParams.has('t')) {
      if (via === 'pipe') { res.writeHead(404).end(); return }
      if (!same(url.searchParams.get('t'), token)) { res.writeHead(403).end('That link is not valid.'); return }
      const name = nameFor(req.headers['user-agent'])
      const dev = devices.add(name, req.headers['user-agent'])
      newDevice(dev, name, via)
      res.writeHead(302, { 'Set-Cookie': signIn(dev, via), Location: '/' }).end()
      return
    }
    if (url.pathname === '/via') {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        .end(req.method === 'HEAD' ? undefined : JSON.stringify({ via }))
      return
    }
    if (url.pathname === '/pair') {
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      if (!sameOrigin(req, via)) { res.writeHead(403).end(); return }
      const json = (status, obj, extra) => res.writeHead(status, Object.assign({ 'Content-Type': 'application/json' }, extra || {})).end(JSON.stringify(obj))
      const failed = (reason) => {
        const d = door.pairFailed(req.socket.pipeAddress, pairingPaused)
        if (d !== 'ok') json(429, { ok: false, reason: d === 'paused' ? 'paused' : 'tooMany' }, { 'Retry-After': d === 'paused' ? '900' : '600' })
        else json(403, { ok: false, reason })
      }
      readJson(req, 1024).then((body) => {
        const name = nameFor(req.headers['user-agent'])
        const ticket = body && typeof body.ticket === 'string' ? body.ticket : null
        const code = body && (typeof body.code === 'string' || typeof body.code === 'number') ? body.code : null
        if (!ticket && via === 'pipe') { failed(body && body.code != null ? 'ticketOnly' : 'invalid'); return }
        const tried = ticket ? null : body ? devices.redeemCode(code, name, req.headers['user-agent']) : { reason: 'wrong' }
        const dev = ticket ? devices.redeemTicket(ticket, name, req.headers['user-agent']) : tried.dev || null
        if (tried && tried.expiresAt) all({ type: 'pairCodeEnded', expiresAt: tried.expiresAt, why: tried.dev ? 'used' : 'tooMany' })
        if (!dev) {
          if (via === 'pipe') failed('invalid')
          else json(403, ticket ? { ok: false, reason: 'invalid' } : { ok: false, reason: tried.reason })
          return
        }
        log('a new device signed in with a pairing ' + (ticket ? 'link' : 'code') + ' (' + via + '): ' + name)
        newDevice(dev, name, via)
        json(200, { ok: true }, { 'Set-Cookie': signIn(dev, via) })
      }).catch((e) => { log('a pairing request could not be handled (' + kindOf(e) + ')'); if (!res.headersSent) res.writeHead(500).end(); else res.destroy() })
      return
    }
    if (url.pathname === '/resume') {
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      const site = req.headers['sec-fetch-site']
      const json = /^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || ''))
      if (!sameOrigin(req, via) || (site !== undefined && site !== 'same-origin') || !json) { res.writeHead(403, { 'Cache-Control': 'no-store' }).end(); return }
      readJson(req, 1024).then((body) => {
        const key = body && typeof body.key === 'string' && /^[a-f0-9]{64}$/.test(body.key) ? body.key : null
        const dev = key && !same(key, token) ? devices.check(key) : null
        const answer = (status, obj, extra) => res.writeHead(status, Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, extra || {})).end(JSON.stringify(obj))
        if (!dev) {
          if (via === 'pipe' && !door.resumeFailed(req.socket.pipeAddress)) answer(429, { ok: false, reason: 'tooMany' }, { 'Retry-After': '600' })
          else answer(403, { ok: false, reason: 'unknown' })
          return
        }
        const had = cookieTokens(req).some((c) => same(c, key))
        if (!had) logOnce('back', dev.id, COOKIE_BACK_LOG_MS, 'a device\'s sign-in cookie was put back (' + via + ')')
        const lines = via === 'pipe' && cookies != null ? tidyFor(cookies, pipeName(), url.pathname, '__Host-hub') : []
        answer(200, { ok: true, restored: !had }, { 'Set-Cookie': lines.concat(signIn({ token: key }, via)) })
      }, () => res.writeHead(400).end()).catch((e) => { log('a sign-in request could not be handled (' + kindOf(e) + ')'); if (!res.headersSent) res.writeHead(500).end(); else res.destroy() })
      return
    }
    if (url.pathname === '/upload') {
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      if (!whoIs(req) || !sameOrigin(req, via)) { res.writeHead(403).end(); return }
      if (Number(req.headers['content-length'] || 0) > MAX_BYTES) { res.writeHead(413, { Connection: 'close' }).end(); req.destroy(); return }
      uploads.save(req, url.searchParams.get('name'), url.searchParams.get('type')).then((u) => {
        if (!u) { res.writeHead(413, { Connection: 'close' }).end(); req.destroy(); return }
        log('a file from the phone (' + u.type + ', ' + u.size + ' bytes)')
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(shown(u)))
      }, () => { if (!res.headersSent) res.writeHead(500).end() })
      return
    }
    const um = /^\/uploads\/([0-9a-f-]{36})$/.exec(url.pathname)
    if (um) {
      if (fromOtherSite(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end('That can’t be opened from another site.'); return }
      const u = whoIs(req) && uploads.get(um[1])
      if (!u) { res.writeHead(404).end(); return }
      res.writeHead(200, {
        'Content-Type': isImage(u) ? u.type : 'application/octet-stream',
        'Content-Length': u.size,
        'Content-Disposition': (isImage(u) ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(u.name),
        'Cache-Control': 'private, max-age=86400',
        'Content-Security-Policy': "default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      })
      pipeline(fs.createReadStream(u.path), res, () => {})
      return
    }
    const sm = /^\/snapshot\/([0-9a-f]{32})\.png$/.exec(url.pathname)
    if (sm) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
      if (fromOtherSite(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end('That can’t be opened from another site.'); return }
      const f = whoIs(req) && snapshots.file(sm[1])
      if (!f) { res.writeHead(404).end(); return }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': f.size, 'Cache-Control': 'private, max-age=3600',
        'Content-Security-Policy': "default-src 'none'", 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' })
      if (req.method === 'HEAD') { res.end(); return }
      pipeline(fs.createReadStream(f.path), res, () => {})
      return
    }
    if (url.pathname === '/file') {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
      const who = whoIs(req)
      if (!who) { res.writeHead(401).end(); return }
      const plain = { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }
      if (fromOtherSite(req)) { res.writeHead(403, plain).end('That file can’t be opened from another site.'); return }
      ;(async () => {
        let release = null
        let f
        try {
          release = await fileJobs.acquire(who.id)
          f = await files.forDownload(url.searchParams.get('chat'), url.searchParams.get('path'), url.searchParams.get('download') === '1')
        } catch (e) {
          if (release) release()
          const status = e instanceof FileError ? e.status : 500
          if (!(e instanceof FileError)) log('file download failed: ' + ((e && e.message) || e))
          if (!res.headersSent && !res.destroyed) res.writeHead(status, plain).end(e instanceof FileError ? e.message : 'That file couldn’t be read.')
          return
        }
        let handed = false
        try {
          const headers = {
            'Content-Type': f.type,
            'Content-Length': f.size,
            'Content-Disposition': (f.inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(f.name),
            'Cache-Control': 'private, no-store',
            'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
            'Cross-Origin-Resource-Policy': 'same-origin',
            'X-Content-Type-Options': 'nosniff',
          }
          if (req.method === 'HEAD' || f.size === 0 || res.destroyed) {
            handed = true
            fs.close(f.fd, () => {})
            release()
            if (!res.destroyed) res.writeHead(200, headers).end()
            return
          }
          res.writeHead(200, headers)
          const stream = fs.createReadStream(null, { fd: f.fd, start: 0, end: f.size - 1 })
          handed = true
          pipeline(stream, res, () => release())
        } catch (e) {
          if (!handed) { fs.close(f.fd, () => {}); release() }
          throw e
        }
      })().catch((e) => { log('a file download could not be handled (' + kindOf(e) + ')'); if (!res.headersSent) res.writeHead(500).end(); else res.destroy() })
      return
    }
    const xm = /^\/export\/([0-9a-f-]{36})$/.exec(url.pathname)
    if (xm) {
      if (!whoIs(req)) { res.writeHead(401).end(); return }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
      if (fromOtherSite(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end('That can’t be opened from another site.'); return }
      const x = exports_.get(xm[1])
      if (!x) { res.writeHead(404).end(); return }
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Length': x.bytes.length,
        'Content-Disposition': chatExport.disposition(x.name),
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : x.bytes)
      return
    }
    if (url.pathname === '/chat-image') {
      if (!whoIs(req)) { res.writeHead(401).end(); return }
      if (fromOtherSite(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end('That can’t be opened from another site.'); return }
      const file = fileOfChat(url.searchParams.get('chat'))
      const n = Number(url.searchParams.get('n') || 0)
      const tool = url.searchParams.get('tool')
      const msg = url.searchParams.get('msg')
      const found = file && Number.isInteger(n) && n >= 0 && n < 100
        ? tool ? results.findResult(file, tool, placeOf(file, 'tool', tool)).then((b) => b && b.content)
          : msg ? results.findMessage(file, msg, placeOf(file, 'msg', msg)) : Promise.resolve(null)
        : Promise.resolve(null)
      found.then((content) => {
        const pic = content && results.pictureOf(content, n)
        if (!pic) { res.writeHead(404).end(); return }
        if (pic.error) { res.writeHead(pic.error).end(); return }
        res.writeHead(200, {
          'Content-Type': pic.type,
          'Content-Length': pic.bytes.length,
          'Content-Disposition': 'inline',
          'Cache-Control': 'private, max-age=86400',
          'Content-Security-Policy': "default-src 'none'",
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(pic.bytes)
      }).catch(() => { if (!res.headersSent) res.writeHead(500).end(); else res.end() })
      return
    }
    const pm = /^\/(screen|clip)\/([a-f0-9]{32})\.png$/.exec(url.pathname)
    if (pm) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
      if (!whoIs(req)) { res.writeHead(401).end(); return }
      if (fromOtherSite(req)) { res.writeHead(403).end(); return }
      if (!pcAccess.on(pm[1] === 'screen' ? 'screen' : 'clipboard', req.via)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end('Turned off in Settings'); return }
      const file = pcScreen.pictures.get(pm[1], pm[2])
      let size = -1
      try { size = file ? fs.statSync(file).size : -1 } catch {  }
      if (size < 0) { res.writeHead(404, { 'Cache-Control': 'no-store' }).end(); return }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': size,
        'Content-Disposition': 'inline',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      })
      if (req.method === 'HEAD') { res.end(); return }
      pipeline(fs.createReadStream(file), res, () => {})
      return
    }
    if (PUBLIC.has(url.pathname) || (ASSET.test(url.pathname) && assetNames.has(url.pathname.slice('/assets/'.length)))) {
      const hashed = url.pathname.startsWith('/assets/')
      fs.readFile(path.join(WEB, url.pathname), (err, body) => {
        if (err) { res.writeHead(404).end(); return }
        res.writeHead(200, {
          'Content-Type': TYPES[path.extname(url.pathname)] || 'application/octet-stream',
          'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        }).end(body)
      })
      return
    }
    if (url.pathname !== '/') { res.writeHead(404).end(); return }
    const who = whoIs(req)
    const page = who ? 'index.html' : 'pair.html'
    const headers = {}
    if (who && who.link) {
      const name = nameFor(req.headers['user-agent'])
      const dev = devices.add(name, req.headers['user-agent'])
      headers['Set-Cookie'] = signIn(dev, via)
      newDevice(dev, name, via)
    }
    fs.readFile(path.join(WEB, page), (err, body) => {
      if (err) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end('The web app isn’t built yet. On the PC, run: npm run build (in the hub’s folder), then reload.')
        return
      }
      res.writeHead(who ? 200 : 401, Object.assign(headers, {
        'Content-Type': TYPES['.html'],
        'Cache-Control': 'no-store',
        'Content-Security-Policy': CSP,
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      })).end(body)
    })
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, handleProtocols: (offered) => (offered.has(WS_PROTOCOL) ? WS_PROTOCOL : false) })
  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)) }
  const all = (msg) => { for (const ws of wss.clients) send(ws, msg) }

  let lastChats = []
  let recentChats = []
  let recentAt = 0
  let openKey = ''
  const findChat = (id) => typeof id === 'string' && (lastChats.find((x) => x.id === id) || recentChats.find((x) => x.id === id))
  const running = (s) => s.status !== 'ended' && s.status !== 'failed'
  const modeOf = (file) => {
    const pm = chats.permissionModeOf ? chats.permissionModeOf(file) : null
    return ['default', 'acceptEdits', 'plan', 'auto'].includes(pm) ? pm : null
  }
  const pinOfChat = (cwd, sessionId) => {
    const p = chats.pinOf ? chats.pinOf(cwd, sessionId) : null
    return p ? { name: p.name, label: p.label } : null
  }
  const inboxRefusal = (c) => {
    if (!c.inbox) return 'This chat can’t take messages from other sessions. Continue here picks it up in Awaydesk instead.'
    if (c.file && !inbox.canReceive(chats.permissionModeOf(c.file))) {
      return 'This chat skips permission prompts, so it would hold a message from a device until someone approves it at the PC. Continue here picks it up in Awaydesk instead.'
    }
    return null
  }
  function everything() {
    const own = hub.list().map((s) => {
      const resumable = !running(s) && !!s.claudeId && !lastChats.some((c) => c.sessionId === s.claudeId)
      return Object.assign({ source: 'Hub', account: null, readonly: false }, s, { resumable },
        resumable ? { pickup: hub.pickup(pinOfChat(s.cwd, s.claudeId)) } : {}, waitingFor(s.claudeId) ? { waiting: waitingFor(s.claudeId) } : {})
    })
    const live = new Set(own.filter(running).map((s) => s.claudeId).filter(Boolean))
    const mine = new Set(own.map((s) => s.claudeId).filter(Boolean))
    const asking = remote.waitingChats()
    const open = lastChats.filter((c) => !live.has(c.sessionId))
    const closed = recentChats.filter((c) => !mine.has(c.sessionId) && !open.some((x) => x.sessionId === c.sessionId))
    const others = open.concat(closed).map((c) => {
      const v = Object.assign({ pickup: hub.pickup(c.pin), pinned: c.pin || null }, c, waitingFor(c.sessionId) ? { waiting: waitingFor(c.sessionId) } : {})
      delete v.file
      delete v.pin
      if (remote.clearNeeds(c.id, c.updatedAt)) notifier.settled(c.id)
      const need = remote.needs.get(c.id)
      if (asking.has(c.id)) { v.status = 'waiting'; v.note = remote.waitingKind(c.id) === 'questions' ? 'Asking you a question' : 'Asking for permission' }
      else if (need) { v.status = 'waiting'; v.note = need.message }
      return v
    })
    return own.concat(others).sort((a, b) => b.updatedAt - a.updatedAt)
  }
  function transcriptOf(id) {
    const s = hub.get(id)
    const c = s ? lastChats.find((x) => x.sessionId === s.claudeId) : findChat(id)
    return c && c.file ? { file: c.file, sessionId: c.sessionId, open: lastChats.includes(c) } : null
  }

  function fileOfChat(id) {
    if (typeof id !== 'string' || id.length > 300) return null
    const am = /^a:(.+)\/([^/]+)$/.exec(id)
    if (am) {
      const t = transcriptOf(am[1])
      const found = t && agents.find(t.file, t.sessionId, am[2], t.open)
      return found ? found.file : null
    }
    const s = hub.get(id)
    if (s) return s.claudeId ? chats.fileFor(s.claudeId, s.cwd) : null
    const c = findChat(id)
    return c && c.file ? c.file : null
  }
  function placeOf(file, kind, id) {
    for (const ws of wss.clients) {
      const at = ws.tail && ws.tail.file === file && ws.tail.placeOf(kind, id)
      if (at) return at
    }
    return null
  }

  const files = new Files({
    home: o.home,
    chat: (id) => {
      if (typeof id !== 'string' || id.length > 300) return null
      const am = /^a:(.+)\/([^/]+)$/.exec(id)
      const base = am ? am[1] : id
      const s = hub.get(base)
      const c = s ? null : findChat(base)
      if (!s && !c) return null
      return { cwd: s ? s.cwd : c.cwd, file: fileOfChat(id) }
    },
    extraRoots: [{ path: uploads.dir, label: 'Sent from a device' }],
    hubDir: DATA,
    switcherRoots: [accounts.switcherRoot],
  })
  const fileJobs = o.fileJobs || new Jobs()
  async function fileRequest(m) {
    switch (m.type) {
      case 'fileRoots': return files.fileRoots(m.chatId)
      case 'fileList': return files.fileList(m.chatId, m.dir)
      case 'fileRead': return files.fileRead(m.chatId, m.path, m.from, m.to)
      case 'gitChanges': return files.gitChanges(m.chatId, m.root)
      case 'gitDiff': return files.gitDiff(m.chatId, m.root, m.path)
    }
    if (GIT_REQUESTS.includes(m.type)) return gitAnswer(gitReader, m)
    return null
  }
  const gitReader = o.gitReader || new GitReader({ files })
  const FILE_REQUESTS = ['fileRoots', 'fileList', 'fileRead', 'gitChanges', 'gitDiff'].concat(GIT_REQUESTS)

  const hubPorts = o.hubPorts || [PORT, PROXY_PORT]
  const localApps = o.localApps || new LocalApps({ hubPorts })
  const sharing = o.sharing || new Sharing({ apps: localApps, hubPorts, tailscale: o.tailscale, mode: o.shareMode, identity: o.identity, isDebugger: o.isDebugger,
    addresses: o.tailscaleAddresses || tailscaleAddresses, statePath: o.sharingPath || path.join(DATA, 'sharing.json'), log })
  sharing.on('change', () => all({ type: 'sharing', apps: sharing.list() }))
  sharing.on('ended', (e) => all({ type: 'sharingEnded', port: e.port, why: e.why }))
  const snapshots = o.snapshots || new Snapshots({ dir: o.snapshotDir || path.join(DATA, 'snapshots'), log })
  const opener = o.opener || require('./opener')
  const pcName = o.pcName || os.hostname()
  let tailnet = null
  const names = () => ({ host: pcName, tailnet })
  const pcNames = () => (tailnet ? [tailnet, tailnet.split('.')[0]] : [])
  const learnNames = () => Promise.resolve(sharing.tailnetName ? sharing.tailnetName() : null).then((n) => { if (typeof n === 'string' && n) tailnet = n.toLowerCase() }, () => {})
  learnNames()
  const isDebugger = o.isDebugger || looksLikeDebugger
  async function localRequest(m, ws) {
    switch (m.type) {
      case 'localApps': {
        const [apps] = await Promise.all([localApps.list(), learnNames()])
        const fromPhone = (a) => (a.pid ? actions.ownerOf([a.pid].concat(a.parents || [])) : null)
        return { pcName: names(), apps: apps.map((a) => ({ port: a.port, title: a.title, program: a.program, folder: a.folder, url: a.url, shared: sharing.get(a.port), fromPhone: fromPhone(a) })) }
      }
      case 'shareApp': return ws && ws.via === 'pipe' ? sharePipe(Number(m.port), ws) : sharing.share(Number(m.port))
      case 'stopSharing': await sharing.stop(Number(m.port), 'stopped from the phone'); return {}
      case 'openLink': {
        const lu = localUrl(m.url, { hubPorts, pcName, pcNames: pcNames() })
        if (!lu) return { external: true }
        if (ws && ws.via === 'pipe') {
          const name = typeof sharing.pipeNameOf === 'function' ? sharing.pipeNameOf(lu.port) : null
          if (name) {
            const k = pipeApps.ticket(ws.deviceId, lu.port, name)
            if (!k) throw pipeRefusal('not-now')
            return { phoneUrl: enterUrl(name, k, lu.path) }
          }
          if (pipeApps.relayLimit() === 0) throw pipeRefusal('old-relay')
          return { needsShare: true, port: lu.port }
        }
        const s = sharing.get(lu.port)
        if (s && s.phoneUrl) return { phoneUrl: s.phoneUrl.replace(/\/$/, '') + lu.path }
        return { needsShare: true, port: lu.port }
      }
      case 'snapshot': {
        const lu = localUrl(m.url, { hubPorts, pcName, pcNames: pcNames() })
        if (!lu) throw new PlainError('Only pages of apps on this PC can be pictured.')
        if (await isDebugger(lu.port, '127.0.0.1').catch(() => true)) throw new PlainError('That port is a debugger, not a web page.')
        return snapshots.take(new URL(lu.url).protocol + '//localhost:' + lu.port + lu.path, Number(m.width))
      }
      case 'openOnPc': {
        if (m.kind === 'url') {
          const href = webUrl(m.url)
          if (!href) throw new PlainError('Only web addresses (http or https) can be opened on the PC.')
          await opener.openUrl(href)
          return {}
        }
        if (m.kind !== 'file') throw new PlainError('That can’t be opened on the PC.')
        const line = m.line == null ? 1 : Number(m.line)
        if (!Number.isInteger(line) || line < 1 || line > 10000000) throw new PlainError('That line number isn’t right.')
        const h = await files.open(m.chatId, m.path)
        try { fs.closeSync(h.fd) } catch {  }
        if (!h.isFile) throw new PlainError('That isn’t a file.')
        await opener.openFile(h.real, line)
        return {}
      }
    }
    return null
  }
  async function sharePipe(port, ws) {
    const limit = pipeApps.relayLimit()
    if (limit === 0) throw pipeRefusal('old-relay')
    if (limit == null || typeof sharing.pipeNameOf !== 'function') throw pipeRefusal('not-now')
    if (!sharing.pipeNameOf(port) && sharing.pipeCount() >= MAX_APPS) throw pipeRefusal('full')
    let r
    try { r = await sharing.share(port, { via: 'pipe' }) } catch (e) { throw e && e.pipeCode ? pipeRefusal(e.pipeCode) : e }
    const k = r && r.name ? pipeApps.ticket(ws.deviceId, port, r.name) : null
    if (!k) throw pipeRefusal('not-now')
    return { openUrl: enterUrl(r.name, k, '/'), since: r.since, until: r.until, pipe: true }
  }

  const pcAccess = o.pcAccess || new PcAccess(o.pcAccessPath || path.join(DATA, 'pc-access.json'), { log })
  const pcScreen = o.pcScreen || new PcScreen({ access: pcAccess, dir: o.pcDir || path.join(DATA, 'pc'), run: o.pcRun, windows: o.pcWindows,
    keepMs: o.pcKeepMs, shotEveryMs: o.shotEveryMs, clipEveryMs: o.clipEveryMs, keepPictures: o.keepPictures })
  const hubFolders = [DATA, uploads.dir, playground].map((d) => { try { return fs.realpathSync.native(d) } catch { return path.resolve(d) } })
  const inHub = (f) => files.inHub(f) || hubFolders.some((d) => { const a = path.resolve(f).toLowerCase(); const b = d.toLowerCase(); return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep) })
  const actions = o.actions || new Actions({ access: pcAccess, folderOf: (id) => files.ownFolder(id, { scripts: true }), inHub, runsPath: o.runsPath || path.join(DATA, 'runs.json'),
    npmCli: o.npmCli, npmCmd: o.npmCmd, graceMs: o.graceMs, log })
  actions.cleanupStale().catch((e) => log('could not check for scripts left running: ' + ((e && e.message) || e)))
  const BEHIND_BYTES = o.behindBytes || 1024 * 1024
  const SLOW_NOTE = '\n[... output skipped while the connection was slow. The run’s log has it ...]\n'
  actions.on('output', (run, chunk) => {
    for (const ws of wss.clients) {
      if (ws.readyState !== 1 || !ws.watchRuns || !ws.watchRuns.has(run.runId)) continue
      if (ws.bufferedAmount > BEHIND_BYTES) { ws.behindRuns.add(run.runId); continue }
      const behind = ws.behindRuns.delete(run.runId)
      send(ws, { type: 'actionOutput', runId: run.runId, chunk: (behind ? SLOW_NOTE : '') + chunk })
    }
  })
  actions.on('end', (run) => all(Object.assign({ type: 'actionEnd', runId: run.runId, code: run.code, signal: run.signal, ms: run.ms, status: run.status },
    run.left && run.left.length ? { left: true, note: 'Something the script started is still running. Stop ends it.' } : {})))
  const watchRun = (ws, runId, on) => {
    if (typeof runId !== 'string' || !actions.known(runId)) return
    if (on) { if (ws.watchRuns.size < 50) ws.watchRuns.add(runId) } else { ws.watchRuns.delete(runId); ws.behindRuns.delete(runId) }
  }
  async function pcRequest(m, ws) {
    switch (m.type) {
      case 'pcAccess': return pcAccess.get()
      case 'pcAccessSet': {
        if (!ws.deviceId) throw new PcError('Only a signed-in device can change this.')
        const hadNote = !!pcAccess.get().note
        const changed = pcAccess.set(m, ws.via)
        pcScreen.switched(changed)
        for (const k of Object.keys(changed)) log('This PC: ' + (k === 'clipboardPipe' ? 'clipboard over the internet connection' : k) + ' turned ' + (changed[k] ? 'on' : 'off') + ' from ' + (ws.deviceName ? '"' + String(ws.deviceName).slice(0, 40) + '"' : 'the phone'))
        if (Object.keys(changed).length || (hadNote && !pcAccess.get().note)) all(Object.assign({ type: 'pcAccess' }, pcAccess.get()))
        return pcAccess.get()
      }
      case 'screenList': return pcScreen.screenList()
      case 'screenShot': return pcScreen.screenShot(ws.deviceId, m.screen)
      case 'clipGet': return pcScreen.clipGet(ws.deviceId, ws.via)
      case 'clipSet': {
        const r = await pcScreen.clipSet(m.text, ws.via)
        log('text copied to the PC’s clipboard from the phone')
        return r
      }
      case 'actionsFor': return actions.actionsFor(m.chatId)
      case 'actionRun': {
        const r = actions.actionRun(m.chatId, m.script, m.folder)
        watchRun(ws, r.runId, true)
        return r
      }
      case 'actionStop': return actions.actionStop(m.runId)
      case 'actionRuns': return actions.actionRuns()
      case 'actionLog': {
        if (m.watch === true) watchRun(ws, m.runId, true)
        return actions.actionLog(m.runId)
      }
      case 'actionWatch': {
        if (!actions.known(m.runId)) throw new ActionError('That run isn’t known.')
        watchRun(ws, m.runId, m.on !== false)
        return {}
      }
    }
    return null
  }
  const LOCAL_REQUESTS = ['localApps', 'shareApp', 'stopSharing', 'openLink', 'snapshot', 'openOnPc']
  const PC_REQUESTS = ['pcAccess', 'pcAccessSet', 'screenList', 'screenShot', 'clipGet', 'clipSet', 'actionsFor', 'actionRun', 'actionStop', 'actionRuns', 'actionLog', 'actionWatch']

  function agentsNow() {
    const hubIdOf = new Map([...hub.sessions.values()].filter((s) => running(s) && s.claudeId).map((s) => [s.claudeId, s.id]))
    const list = []
    for (const c of lastChats) {
      if (!c.file) continue
      const chatId = hubIdOf.get(c.sessionId) || c.id
      try {
        for (const a of agents.list(c.file, c.sessionId, true)) list.push(Object.assign({ chatId }, a))
      } catch {  }
    }
    return list
  }

  let lastJson = ''
  let lastAgents = []
  let lastAgentsJson = ''
  let lastAccountsJson = ''
  const switcher = o.switcher || new SwitcherActions({ home: accounts.home, root: accounts.switcherRoot, labelOf: (n) => accounts.labelOf(n), log })
  if (!accounts.loginsLib) accounts.loginsLib = () => switcher.loginsLib()
  const accountsNow = () => {
    try {
      const overview = Object.assign(accounts.overview(), { canAct: switcher.available(), canSetPreferences: switcher.hasPreferences(), canPin: switcher.canPin() })
      if (logins.decorate(overview)) Object.assign(overview, { canLogins: true, canSignIn: overview.canAct })
      return { accounts: accounts.list(), overview }
    } catch { return null }
  }
  const logins = o.logins || new Logins({ switcher, root: accounts.switcherRoot, push, log, labelOf: (n) => accounts.labelOf(n),
    file: o.remindersPath || path.join(DATA, 'login-reminders.json') })
  let remindedAt = 0
  const remindMaybe = (acc) => {
    if (!acc || Date.now() - remindedAt < (o.remindMs || 60000)) return
    remindedAt = Date.now()
    logins.remind(acc.overview.accounts).catch((e) => log('login reminders: ' + (e && e.message)))
  }
  const signins = o.signins || new PhoneSignIn({ switcher, logins, root: accounts.switcherRoot, home: accounts.home, log,
    labelOf: (n) => accounts.labelOf(n), spawn: o.signinSpawn, pollMs: o.signinPollMs, graceMs: o.signinGraceMs,
    onChange: (st) => all({ type: 'signin', signin: st }),
    onDone: (r) => { all({ type: 'signinDone', name: r.name, ok: r.ok, text: r.text, differentAccount: r.differentAccount || null }); rescan(true) } })
  const pins = o.pins || new PhonePins({ switcher, log, pollMs: o.pinPollMs, giveUpMs: o.pinGiveUpMs, sweepMs: o.pinSweepMs,
    onResult: (r) => { all(Object.assign({ type: 'pinResult' }, r)); rescan(true) } })
  const notifier = o.notifier || new Notifier({ push, log,
    away: () => remote.away,
    visible: (deviceId) => [...wss.clients].some((ws) => ws.deviceId === deviceId && ws.visible) })
  const limits = o.limits || new Limits({ switcher, accounts, notifier, root: accounts.switcherRoot, log,
    file: o.limitsPath || path.join(DATA, 'limit-notices.json') })
  let lastWaiting = null
  let lastWaitingJson = 'null'
  let limitsAt = 0
  const limitsMaybe = (acc) => {
    if (!acc || Date.now() - limitsAt < (o.limitsMs || 15000)) return
    limitsAt = Date.now()
    limits.check(acc.overview.accounts).catch((e) => log('limit news: ' + (e && e.message)))
  }
  const waitingFor = (sessionId) => {
    const w = sessionId && lastWaiting ? lastWaiting.find((x) => x.sessionId === sessionId) : null
    return w ? { account: w.account, waitsFor: w.waitsFor, resetAt: w.resetAt, to: w.to } : null
  }
  const phoneIdOf = (sessionId) => {
    for (const s of hub.sessions.values()) if (s.claudeId === sessionId && running(s)) return s.id
    const c = lastChats.find((x) => x.sessionId === sessionId) || recentChats.find((x) => x.sessionId === sessionId)
    return c ? c.id : 'c:' + sessionId
  }
  const needsOwner = (id) => {
    const need = remote.needs.get(id)
    return !!need && need.type !== 'idle_prompt'
  }
  const hasRoom = (name) => {
    let a = null
    try { a = name ? accounts.overview(clock()).accounts.find((x) => x.name === name) : null } catch {  }
    if (!a) return false
    return ['session', 'weekly', 'scoped'].every((k) => !a[k] || typeof a[k].percent !== 'number' || a[k].percent < 100)
  }
  const clock = () => (o.now || Date.now)()
  async function scheduleTarget(it) {
    const files = uploads.pick(it.files)
    if (files.length < it.files.length) return { state: 'refused', why: 'A photo or file attached to it isn’t on this PC any more, so nothing was sent.' }
    const own = [...hub.sessions.values()].find((x) => x.claudeId === it.sessionId && running(x))
    const c = own ? null : lastChats.find((x) => x.sessionId === it.sessionId)
    if (!own && !c) return { state: 'closed', why: (it.source === 'Hub' ? 'The chat stopped (the hub restarted, or it was stopped) before its time, so nothing was sent. ' : 'The chat isn’t open any more, so nothing was sent. ') + 'Resume it, then schedule the message again.' }
    if (c) {
      const refusal = inboxRefusal(c)
      if (refusal) return { state: 'refused', why: refusal }
      if (c.status !== 'idle' || remote.waitingChats().has(c.id) || needsOwner(c.id)) return { state: 'busy' }
    } else if (own.status !== 'idle' || own.pending.size) return { state: 'busy' }
    const hold = lastWaiting ? lastWaiting.find((x) => x.sessionId === it.sessionId) : null
    let takeOver = null
    if (hold) {
      if (it.kind !== 'reset' || hold.to || !hold.id || !hasRoom(hold.roomOn) || clock() < hold.resetAt) return { state: 'busy' }
      takeOver = hold.id
    }
    const stopAutoContinue = async () => {
      if (!takeOver) return true
      const r = await switcher.stopWaiting(takeOver)
      log('a scheduled message to ' + chatName(own || c) + ' takes the place of auto-continue: ' + (r.ok ? 'it stopped waiting' : 'it couldn’t (' + r.text + '), so the message waits'))
      if (r.ok) rescan(true)
      return r.ok
    }
    if (own) {
      return { state: 'ready', send: async () => {
        if (!(await stopAutoContinue())) return { ok: false, again: true }
        if (own.status !== 'idle' || !running(own)) return { ok: false, again: true }
        return own.send(it.text, files) ? { ok: true } : { ok: false, reason: 'the chat didn’t take it' }
      } }
    }
    const words = [it.text, filesNote(files)].filter(Boolean).join('\n\n')
    return { state: 'ready', send: async () => {
      if (!(await stopAutoContinue())) return { ok: false, again: true }
      log('a scheduled message to ' + chatName(c))
      const r = await (o.sendMessage || inbox.send)({ to: c.name, text: words, scheduled: true, queryFn: hub.queryFn || (await loadSdk()).query, env: hub.envFor(null).env, claude: await hub.claudeProgram() })
      log('a scheduled message to ' + chatName(c) + ': ' + (r.ok ? 'sent' : (r.maybe ? 'may have arrived (' : 'not sent (') + r.reason + ')'))
      return r
    } }
  }
  const schedulesNow = () => schedules.list().map((it) => ({ id: it.id, chat: phoneIdOf(it.sessionId), title: it.title, source: it.source, folder: it.folder || null, at: it.at, text: it.text,
    attachments: uploads.pick(it.files).map(shown), kind: it.kind, status: it.status, why: it.why, maybe: !!it.maybe, doneAt: it.doneAt }))
  let lastSchedules = '[]'
  const pushSchedules = (force) => {
    const list = schedulesNow()
    const json = JSON.stringify(list)
    if (!force && json === lastSchedules) return
    lastSchedules = json
    all({ type: 'schedules', schedules: list })
  }
  const schedules = o.schedules || new Schedules({ file: o.schedulesPath || path.join(DATA, 'schedules.json'), log, now: o.now,
    resolve: scheduleTarget, onChange: () => pushSchedules(false),
    tell: (it) => {
      if (it.status === 'sent' || it.status === 'missed' || it.status === 'failed') {
        const sent = it.status === 'sent'
        const lead = sent ? 'Your scheduled message was sent.' : it.maybe ? 'A scheduled message may have been sent. ' : 'A scheduled message wasn’t sent. '
        notifier.news('scheduled', { title: it.title, body: sent ? lead : lead + String(it.why || '').slice(0, 140),
          tag: 'schedule:' + it.id, url: '/#s=' + phoneIdOf(it.sessionId) }, { own: true, urgent: !sent }).catch((e) => log('scheduled news: ' + (e && e.message)))
      }
    } })

  const chatFor = (id) => {
    const s = hub.get(id)
    if (s) return { id: s.id, title: s.title || 'A chat from a device', own: true }
    const c = findChat(id)
    return c ? { id: c.id, title: c.title, own: false } : null
  }
  const askText = (event) => (event.kind === 'questions' ? 'Has a question for you' : event.title || 'Asking for permission')
  const busySince = new Map()
  function noticeFinished() {
    const now = Date.now()
    const hubRuns = new Set([...hub.sessions.values()].filter(running).map((s) => s.claudeId))
    for (const c of lastChats) {
      if (hubRuns.has(c.sessionId)) continue
      if (c.status === 'working') { if (!busySince.has(c.id)) busySince.set(c.id, now); continue }
      const since = busySince.get(c.id)
      if (since === undefined) continue
      busySince.delete(c.id)
      if (c.status === 'idle' && now - since >= (o.minTurnMs ?? MIN_TURN_MS)) notifier.finished(chatFor(c.id))
    }
    for (const id of busySince.keys()) if (!lastChats.some((c) => c.id === id)) busySince.delete(id)
  }

  function settleAnsweredElsewhere() {
    for (const q of remote.pendingPermissions()) {
      const c = lastChats.find((x) => x.id === q.chatId)
      if (!c) { remote.settle(q.reqId, null, 'stopped'); continue }
      let state = null
      try { state = c.file && chats.toolCallState ? chats.toolCallState(c.file, q.tool, q.input) : null } catch {  }
      if (state && state.done) remote.settle(q.reqId, null, 'elsewhere')
    }
  }

  function rescan(force) {
    try { lastChats = chats.list() } catch {  }
    const key = lastChats.map((c) => c.sessionId).sort().join(',')
    if (key !== openKey || Date.now() - recentAt > (o.recentMs || 15000)) {
      openKey = key
      recentAt = Date.now()
      try { recentChats = chats.recent ? chats.recent({ open: new Set(lastChats.map((c) => c.sessionId)) }) : [] } catch {  }
    }
    handBack()
    noticeFinished()
    settleAnsweredElsewhere()
    let waitingNow = null
    try { waitingNow = limits.waiting() } catch {  waitingNow = lastWaiting }
    const waitingJson = JSON.stringify(waitingNow)
    const waitingChanged = waitingJson !== lastWaitingJson
    lastWaiting = waitingNow
    lastWaitingJson = waitingJson
    const list = everything()
    const json = JSON.stringify(list)
    if (force || json !== lastJson) { lastJson = json; all({ type: 'sessions', sessions: list }) }
    const now = agentsNow()
    const agentsJson = JSON.stringify(now)
    if (force || agentsJson !== lastAgentsJson) { lastAgentsJson = agentsJson; lastAgents = now; all({ type: 'agents', agents: now }) }
    const acc = accountsNow()
    const accountsJson = JSON.stringify(acc)
    if (acc && (force || accountsJson !== lastAccountsJson)) { lastAccountsJson = accountsJson; all(Object.assign({ type: 'accounts' }, acc)) }
    if (force || waitingChanged) all({ type: 'waiting', waiting: lastWaiting })
    pushSchedules(force)
    remindMaybe(acc)
    limitsMaybe(acc)
  }
  function handBack() {
    for (const s of hub.sessions.values()) {
      if (!running(s) || !s.claudeId || s.handedBack) continue
      const there = lastChats.find((c) => c.sessionId === s.claudeId && (c.source === 'VS Code' || c.source === 'Terminal'))
      if (!there) continue
      log(chatName(s) + ' was opened in ' + there.source + ': the hub let go of it')
      s.handBack('Opened in ' + there.source + ', so it carries on there. The hub has let go of it.')
    }
  }

  let scanFaultAt = 0
  const scanTimer = setInterval(() => {
    try { rescan(false) } catch (e) {
      if (Date.now() - scanFaultAt < 60 * 1000) return
      scanFaultAt = Date.now()
      log('the scan of the chats failed (' + kindOf(e) + ')')
    }
  }, o.scanMs || 2000)
  rescan(false)
  schedules.load()

  hub.on('changed', () => rescan(true))
  hub.on('event', (id, event) => {
    all({ type: 'event', id, event })
    if (event.kind === 'permission' || event.kind === 'questions') notifier.needsYou(chatFor(id), askText(event))
    else if (event.kind === 'done') notifier.finished(chatFor(id))
    else if (event.kind === 'answer' && !(hub.get(id) && hub.get(id).pending.size)) notifier.settled(id)
  })
  hub.on('delta', (id, text) => all({ type: 'delta', id, text }))
  remote.on('changed', () => rescan(true))
  remote.on('away', (on) => all({ type: 'away', on }))
  remote.on('event', (id, event) => {
    for (const ws of wss.clients) if (ws.watchId === id) send(ws, { type: 'event', id, event })
    if (event.kind === 'permission' || event.kind === 'questions') notifier.needsYou(chatFor(id), askText(event))
    else if (event.kind === 'answer' && !remote.waitingChats().has(id)) notifier.settled(id)
  })
  remote.on('needs', (id, need) => { if (need.type !== 'idle_prompt') notifier.needsYou(chatFor(id), need.message) })

  const pushState = (deviceId) => Object.assign({ key: push.publicKey() }, push.stateFor(deviceId))
  const tellPush = (deviceId) => { for (const ws of wss.clients) if (ws.deviceId === deviceId) send(ws, Object.assign({ type: 'push' }, pushState(deviceId))) }

  function chatInfo(id) {
    const s = hub.get(id)
    const c = s || findChat(id)
    const sessionId = s ? s.claudeId : c ? c.sessionId : null
    const label = sessionId && chatMeta.all()[sessionId] ? chatMeta.all()[sessionId].label : null
    return { id, file: fileOfChat(id), title: label || (c && (c.title || c.name)) || null, account: (c && c.account) || null, cwd: (c && c.cwd) || null, updatedAt: (c && c.updatedAt) || 0 }
  }
  const searchable = () => everything().map((c) => Object.assign(chatInfo(c.id), { chatId: c.id, updatedAt: c.updatedAt })).filter((c) => c.file)

  function broadcastDevices() {
    const list = devices.list()
    for (const ws of wss.clients) send(ws, { type: 'devices', devices: list, me: ws.deviceId })
  }

  function removeEveryDevice() {
    const ids = devices.removeAll()
    for (const id of ids) { push.unsubscribe(id); appDeviceGone(id) }
    const gone = new Set(ids)
    for (const other of wss.clients) if (gone.has(other.deviceId)) { send(other, { type: 'signedOut' }); other.close() }
    broadcastDevices()
    return ids.length
  }

  wss.on('connection', (ws, req) => {
    const signed = signedInBy(req)
    const who = signed ? signed.who : null
    ws.deviceId = who ? who.id : null
    ws.deviceName = who ? who.name : null
    const planted = !!signed && !who.link && !req.signedInWith && (() => {
      const others = cookieTokens(req).filter((c) => c !== signed.token)
      const other = others.length ? devices.checkAny(others, true) : null
      return !!other && other.device.id !== who.id
    })()
    Object.defineProperty(ws, 'signInToken', { value: signed && !who.link && !planted ? signed.token : null, enumerable: false })
    const cookieToo = (() => { const c = req.signedInWith ? byCookie(req) : signed; return !!(c && who && c.who.id === who.id) })()
    ws.via = VIA.includes(req.via) ? req.via : 'local'
    ws.lastPong = Date.now()
    if (ws.deviceId && ws.deviceId !== 'link') {
      const mine = [...wss.clients].filter((c) => c !== ws && c.deviceId === ws.deviceId && c.readyState === c.OPEN)
      for (const old of mine.slice(0, Math.max(0, mine.length + 1 - DEVICE_LIVE_MAX))) { try { old.terminate() } catch {  } }
    }
    ws.on('error', (e) => log('a live connection was closed after a fault (' + kindOf(e) + ')'))
    ws.on('pong', () => { ws.lastPong = Date.now() })
    ws.watchRuns = new Set()
    ws.behindRuns = new Set()
    send(ws, { type: 'hello', sessions: everything(), defaults: { cwd: playground }, away: remote.away, accounts: accounts.list(), overview: (accountsNow() || {}).overview || null,
      devices: devices.list(), me: ws.deviceId, agents: lastAgents, push: pushState(ws.deviceId), signin: signins.state(), sharing: sharing.list(), pcName: names(), pc: pcAccess.get(),
      chatMeta: chatMeta.all(), waiting: lastWaiting, schedules: schedulesNow(), pinning: pins.pending(), via: ws.via, pipe: !!pipeHost, signInCookie: cookieToo,
        features: features.enabled(),
        acks: true,
        timeZone: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null } catch { return null } })() })
    let watch = null
    const unwatch = () => { if (watch) { clearInterval(watch.timer); watch = null; ws.watchId = null; ws.tail = null } }
    const sendTasks = (sock, id, file, events) => {
      const have = new Set(events.filter((e) => e.kind === 'tool').map((e) => e.id))
      results.olderTasks(file, have).then((steps) => {
        if (steps.length && sock.readyState === 1 && sock.openId === id) send(sock, { type: 'tasks', id, steps })
      }).catch(() => {})
    }
    const follow = async (id, tail, more) => {
      let page
      try { page = await tail.open(o.historyPage) } catch { page = { events: [], before: 0, more: false } }
      if (ws.openId !== id || ws.readyState !== 1) return
      unwatch()
      const events = page.events
      send(ws, Object.assign({ type: 'history', id, events: events.concat(more.pending || []), readonly: true, before: page.before, more: page.more }, more.agent ? { agent: more.agent } : {}))
      sendTasks(ws, id, tail.file, events)
      ws.watchId = id
      ws.tail = tail
      watch = { id, timer: setInterval(() => {
        let events = []
        try { events = tail.poll() } catch {  }
        for (const event of events) send(ws, { type: 'event', id, event })
      }, o.tailMs || 1000) }
    }
    ws.on('close', unwatch)
    const reply = (name, m, body) => send(ws, Object.assign({ type: name + 'Result', reqId: typeof m.reqId === 'string' || typeof m.reqId === 'number' ? m.reqId : undefined, ok: true }, body))
    ws.on('message', async (raw) => {
      let m
      try { m = JSON.parse(String(raw)) } catch { return }
      if (!m || typeof m.type !== 'string') return
      if (typeof m.ack === 'string' && /^[a-z0-9]{1,40}$/.test(m.ack)) send(ws, { type: 'ack', ack: m.ack })
      const text = typeof m.text === 'string' ? m.text.slice(0, 100000) : ''
      const attached = uploads.pick(m.attachments)
      try {
        if (PC_REQUESTS.includes(m.type)) {
          const reqId = typeof m.reqId === 'string' || typeof m.reqId === 'number' ? m.reqId : null
          try {
            send(ws, Object.assign({ type: m.type + 'Result', reqId, ok: true }, await pcRequest(m, ws)))
          } catch (e) {
            const plain = e instanceof PcError || e instanceof ActionError ? e.message : 'That didn’t work on the PC.'
            if (!(e instanceof PcError || e instanceof ActionError)) log('PC request failed: ' + ((e && e.message) || e))
            send(ws, { type: m.type + 'Result', reqId, ok: false, error: plain })
          }
          return
        }
        if (FILE_REQUESTS.includes(m.type)) {
          const reqId = typeof m.reqId === 'string' || typeof m.reqId === 'number' ? m.reqId : null
          try {
            send(ws, Object.assign({ type: m.type + 'Result', reqId, ok: true }, await fileJobs.run(ws.deviceId, () => fileRequest(m))))
          } catch (e) {
            const plain = e instanceof FileError ? e.message : 'That couldn’t be read.'
            if (!(e instanceof FileError)) log('file request failed: ' + ((e && e.message) || e))
            send(ws, { type: m.type + 'Result', reqId, ok: false, error: plain })
          }
          return
        }
        if (LOCAL_REQUESTS.includes(m.type)) {
          const reqId = typeof m.reqId === 'string' || typeof m.reqId === 'number' ? m.reqId : null
          try {
            send(ws, Object.assign({ type: m.type + 'Result', reqId, ok: true }, await localRequest(m, ws)))
          } catch (e) {
            const known = e instanceof PlainError || e instanceof FileError
            if (!known) log(m.type + ' failed: ' + ((e && e.message) || e))
            send(ws, Object.assign({ type: m.type + 'Result', reqId, ok: false, error: known ? e.message : 'That didn’t work.' }, e && e.reason ? { reason: e.reason } : {}))
          }
          return
        }
        if (m.type === 'open') {
          unwatch()
          const s = hub.get(m.id)
          if (s) {
            ws.openId = s.id
            const sent = results.newest(s.events, HISTORY_BYTES)
            const hubFile = s.claudeId ? chats.fileFor(s.claudeId, s.cwd) : null
            const anchor = hubFile && (sent.trimmed || s.dropped) ? (sent.events.find((e) => e.kind === 'tool' && typeof e.id === 'string') || {}).id : null
            send(ws, Object.assign({ type: 'history', id: s.id, events: sent.events, live: s.live }, sent.trimmed ? { trimmed: true } : {}, anchor ? { more: true, anchor } : {}))
            if (hubFile) sendTasks(ws, s.id, hubFile, sent.events)
            return
          }
          const c = findChat(m.id)
          ws.openId = m.id
          if (!c || !c.file) { send(ws, { type: 'history', id: m.id, events: [], readonly: true, missing: true }); return }
          ws.openId = c.id
          await follow(c.id, new Tail(c.file), { pending: remote.pendingFor(c.id) })
        } else if (m.type === 'historyBefore') {
          if (typeof m.chatId !== 'string' || m.chatId !== ws.openId) return
          const answer = (body) => send(ws, Object.assign({ type: 'earlier', id: m.chatId, reqId: m.reqId }, body))
          const file = fileOfChat(m.chatId)
          if (!file) { answer({ events: [], before: 0, more: false }); return }
          let before = Number.isSafeInteger(m.before) && m.before >= 0 ? m.before : null
          let anchor = null
          if (before === null && typeof m.anchor === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(m.anchor)) {
            const at = await results.findLineBack(file, '"id":"' + m.anchor + '"', (r) => r && r.type === 'assistant' && Array.isArray(r.message && r.message.content) &&
              r.message.content.some((b) => b && b.type === 'tool_use' && b.id === m.anchor))
            if (at) { before = at.start; anchor = m.anchor }
          }
          if (before === null) { answer({ events: [], before: 0, more: false }); return }
          const page = ws.tail && ws.watchId === m.chatId && ws.tail.file === file
            ? await ws.tail.earlier(before, o.historyPage)
            : await readBack(file, Object.assign({ agent: m.chatId.startsWith('a:') }, o.historyPage, { before }))
          if (ws.openId !== m.chatId) return
          answer(Object.assign({ events: page.events, before: page.before, more: page.more }, anchor ? { anchor } : {}))
        } else if (m.type === 'toolResult') {
          if (typeof m.chatId !== 'string' || typeof m.id !== 'string') return
          const file = fileOfChat(m.chatId)
          const block = file && await results.findResult(file, m.id, placeOf(file, 'tool', m.id))
          send(ws, Object.assign({ type: 'toolResult', chatId: m.chatId, id: m.id }, block ? results.fullResult(block) : { missing: true }))
        } else if (m.type === 'toolInput') {
          if (typeof m.chatId !== 'string' || typeof m.id !== 'string') return
          const file = fileOfChat(m.chatId)
          const found = file && await results.findInput(file, m.id)
          send(ws, Object.assign({ type: 'toolInput', chatId: m.chatId, id: m.id }, found ? { input: found.input, cut: found.cut || undefined } : { missing: true }))
        } else if (m.type === 'openAgent') {
          unwatch()
          if (typeof m.chatId !== 'string' || typeof m.ref !== 'string') return
          const id = 'a:' + m.chatId + '/' + m.ref
          ws.openId = id
          const t = transcriptOf(m.chatId)
          const found = t && agents.find(t.file, t.sessionId, m.ref, t.open)
          if (!found) { send(ws, { type: 'history', id, events: [], readonly: true, missing: true }); return }
          await follow(id, new Tail(found.file, { agent: true }), { agent: Object.assign({ chatId: m.chatId }, found.agent) })
        } else if (m.type === 'start') {
          const cwd = typeof m.cwd === 'string' && m.cwd.trim() ? path.resolve(m.cwd.trim()) : playground
          if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) { send(ws, { type: 'error', text: 'No such folder: ' + cwd }); return }
          const model = typeof m.model === 'string' && /^[a-z0-9.\-[\]]{1,60}$/i.test(m.model) ? m.model : null
          const mode = ['default', 'acceptEdits', 'plan', 'auto'].includes(m.mode) ? m.mode : null
          const account = typeof m.account === 'string' && m.account ? m.account : null
          const s = await hub.create({ cwd, model, mode, account, strict: true, text, uploads: attached })
          send(ws, { type: 'started', id: s.id })
        } else if (m.type === 'say') {
          const c = typeof m.id === 'string' && lastChats.find((x) => x.id === m.id)
          const words = [text.trim(), filesNote(attached)].filter(Boolean).join('\n\n')
          if (!c || !words) return
          const tell = (t, bad) => send(ws, { type: 'event', id: c.id, event: { kind: 'line', text: t, bad: !!bad } })
          const refusal = inboxRefusal(c)
          if (refusal) { tell(refusal, true); return }
          tell('Sending to the chat in ' + c.source + '…')
          log('a message from the phone to ' + chatName(c))
          const r = await (o.sendMessage || inbox.send)({ to: c.name, text: words,
            queryFn: hub.queryFn || (await loadSdk()).query, env: hub.envFor(null).env, claude: await hub.claudeProgram() })
          log('a message from the phone to ' + chatName(c) + ': ' + (r.ok ? 'sent' : 'not sent (' + r.reason + ')'))
          if (r.ok) tell('Sent. It shows in ' + c.source + ' as a message from ' + inbox.SENDER_NAME + '.')
          else if (r.maybe) tell('It may have arrived (' + r.reason + '). Look in the chat before sending it again.', true)
          else tell('Couldn’t send it: ' + r.reason, true)
        } else if (m.type === 'continue') {
          const c = findChat(m.id)
          if (!c || !c.file) return
          const history = (await new Tail(c.file).open()).events
          history.push({ kind: 'line', text: 'Continued here from ' + c.source + '. This is a copy: the chat in ' + c.source + ' stays as it was.' })
          const s = await hub.create({ cwd: c.cwd, resume: c.sessionId, fork: true, account: c.pin ? c.pin.name : null, pinned: true, title: c.title, history,
            mode: modeOf(c.file), model: chats.modelOf ? chats.modelOf(c.file) : null, text, uploads: attached })
          log('continued ' + chatName(c) + ' on the phone')
          send(ws, { type: 'started', id: s.id })
        } else if (m.type === 'resume') {
          const old = hub.get(m.id)
          const c = old ? (!running(old) && old.claudeId ? { sessionId: old.claudeId, cwd: old.cwd, title: old.title, pin: pinOfChat(old.cwd, old.claudeId), file: chats.fileFor(old.claudeId, old.cwd) } : null)
            : findChat(m.id)
          if (!c || !c.file) return
          rescan(false)
          if (lastChats.some((x) => x.sessionId === c.sessionId)) {
            send(ws, { type: 'error', text: 'That chat is open in another program now. Close it there first, or use Continue here for a copy.' })
            return
          }
          if (!fs.existsSync(c.cwd)) { send(ws, { type: 'error', text: 'Its folder isn’t there any more: ' + c.cwd }); return }
          const history = old ? old.events.slice() : (await new Tail(c.file).open()).events
          history.push({ kind: 'line', text: 'Resumed here. It’s the same chat: VS Code can open it again later from its history, with everything added here.' })
          const s = await hub.create({ cwd: c.cwd, resume: c.sessionId, account: c.pin ? c.pin.name : null, pinned: true, title: c.title, history,
            mode: modeOf(c.file), model: chats.modelOf ? chats.modelOf(c.file) : null, text, uploads: attached })
          if (old) hub.remove(old.id)
          log('resumed ' + chatName(c) + ' on the phone')
          send(ws, { type: 'started', id: s.id })
        } else if (m.type === 'send') {
          const s = hub.get(m.id)
          if (s) s.send(text, attached)
        } else if (m.type === 'schedule') {
          if (!ws.deviceId) return
          const req = typeof m.req === 'string' ? m.req.slice(0, 64) : null
          const own = hub.get(m.id)
          const c = own ? null : typeof m.id === 'string' && lastChats.find((x) => x.id === m.id)
          let sessionId = null
          let problem = null
          if (own) {
            if (!running(own)) problem = 'This chat has stopped. Resume it first, then schedule the message.'
            else if (!own.claudeId) problem = 'This chat is still starting. Try again in a moment.'
            else sessionId = own.claudeId
          } else if (c) {
            problem = inboxRefusal(c)
            sessionId = c.sessionId
          } else problem = 'This chat is closed. Resume it first, then schedule the message.'
          let at = Number(m.at)
          let kind = 'time'
          if (!problem && m.reset === true) {
            const w = waitingFor(sessionId)
            if (!w) problem = 'This chat isn’t waiting for a reset any more. Pick a time instead.'
            else { at = w.resetAt + RESET_MARGIN_MS; kind = 'reset' }
          }
          if (problem) { send(ws, { type: 'error', text: problem, req }); return }
          const words = text.trim()
          if (c && [words, filesNote(attached)].filter(Boolean).join('\n\n').length > inbox.MAX_TEXT) {
            send(ws, { type: 'error', text: 'The message' + (attached.length ? ' with what is attached' : '') + ' is too long to send to a chat in ' + c.source + '. Make it shorter.', req }); return
          }
          const r = schedules.add({ sessionId, title: own ? own.title : c.title, source: own ? 'Hub' : c.source, folder: (own || c).cwd || null,
            at, text: words, files: attached.map((f) => f.id), kind })
          if (!r.ok) { send(ws, { type: 'error', text: r.text, req }); return }
          log('a message was scheduled for ' + chatName(own || c))
          send(ws, { type: 'scheduled', id: r.item.id, at: r.item.at, req })
        } else if (m.type === 'scheduleEdit' || m.type === 'scheduleCancel') {
          if (!ws.deviceId || typeof m.id !== 'string') return
          const req = typeof m.req === 'string' ? m.req.slice(0, 64) : null
          const cur = schedules.get(m.id)
          let r
          if (m.type === 'scheduleCancel') r = schedules.remove(m.id)
          else {
            const patch = {}
            if (m.at !== undefined) { patch.at = Number(m.at); patch.kind = cur && cur.kind === 'reset' && patch.at === cur.at ? 'reset' : 'time' }
            if (typeof m.text === 'string') patch.text = m.text
            if (cur && cur.source !== 'Hub') patch.maxText = inbox.MAX_TEXT - filesNote(uploads.pick(cur.files)).length - 2
            r = schedules.edit(m.id, patch)
          }
          if (!r.ok) send(ws, { type: 'error', text: r.text, req })
          else if (m.type === 'scheduleEdit') send(ws, { type: 'scheduleSaved', id: r.item.id, at: r.item.at, req })
        } else if (m.type === 'answer') {
          const s = hub.get(m.id)
          if (s && typeof m.reqId === 'string') s.answer(m.reqId, m.allow === true)
          else if (typeof m.id === 'string' && typeof m.reqId === 'string') remote.answer(m.id, m.reqId, m.allow === true)
        } else if (m.type === 'answerForm') {
          if (typeof m.reqId !== 'string') return
          const s = hub.get(m.id)
          if (s) s.answerForm(m.reqId, m.answers, m.notes)
          else if (typeof m.id === 'string') remote.answerForm(m.id, m.reqId, m.answers, m.notes)
        } else if (m.type === 'chatMeta') {
          const r = chatMeta.set(m.key, { label: m.label, archived: m.archived, favourite: m.favourite })
          if (!r.ok) { reply('chatMeta', m, r); return }
          reply('chatMeta', m, { ok: true, meta: chatMeta.all() })
          if (r.changed) all({ type: 'chatMeta', meta: chatMeta.all() })
        } else if (m.type === 'prompts') {
          reply('prompts', m, { ok: true, prompts: prompts.all() })
        } else if (m.type === 'promptSave') {
          const r = prompts.save({ id: m.id, title: m.title, text: m.text })
          if (!r.ok) { reply('promptSave', m, r); return }
          reply('promptSave', m, { ok: true, prompt: r.prompt })
          all({ type: 'prompts', prompts: prompts.all() })
        } else if (m.type === 'promptDelete') {
          if (prompts.remove(m.id)) all({ type: 'prompts', prompts: prompts.all() })
          reply('promptDelete', m, { ok: true })
        } else if (m.type === 'search') {
          const q = cleanQuery(m.query)
          if (q.error) { reply('search', m, { ok: false, error: q.error }); return }
          const mine = {}
          ws.searching = mine
          const cancelled = () => ws.searching !== mine || ws.readyState !== 1
          const limitOf = (max) => (Number.isInteger(m.limit) && m.limit > 0 ? Math.min(m.limit, max) : max)
          let found
          if (m.chatId !== undefined && m.chatId !== null) {
            const c = typeof m.chatId === 'string' ? chatInfo(m.chatId) : null
            if (!c || !c.file) { reply('search', m, { ok: false, error: 'That chat isn\u2019t here any more.' }); return }
            const r = await searchFile(c.file, q.query, { limit: limitOf(LIMIT_ONE), deadline: Date.now() + (o.searchBudgetMs || 3000), cancelled })
            found = { cut: r.cut, results: r.results.map((x) => Object.assign({ chatId: c.id, title: c.title, account: c.account }, x)) }
          } else found = await searchChats(searchable(), q.query, { limit: limitOf(LIMIT_ALL), budgetMs: o.searchBudgetMs, cancelled })
          const stopped = cancelled()
          if (ws.searching === mine) ws.searching = null
          if (stopped) { if (ws.readyState === 1) reply('search', m, { ok: false, error: 'A newer search replaced this one.', replaced: true }); return }
          reply('search', m, Object.assign({ ok: true, results: found.results.map((x) => ({ chatId: x.chatId, title: x.title, account: x.account, at: x.at, snippet: x.snippet, role: x.role, match: x.match })) }, found.cut ? { cut: true } : {}))
        } else if (m.type === 'exportChat') {
          if (m.format !== undefined && m.format !== 'md') { reply('exportChat', m, { ok: false, error: 'Only Markdown is available.' }); return }
          const c = typeof m.chatId === 'string' ? chatInfo(m.chatId) : null
          if (!c || !c.file) { reply('exportChat', m, { ok: false, error: 'That chat has no saved conversation to export.' }); return }
          if ((ws.makingExports || 0) >= MAX_EXPORTS_AT_ONCE) { reply('exportChat', m, { ok: false, error: 'Two copies are already being made. Wait for one to finish.' }); return }
          ws.makingExports = (ws.makingExports || 0) + 1
          let r
          try { r = await chatExport.renderMarkdown(c.file, { title: c.title, cwd: c.cwd, account: c.account, now: Date.now() }, { cancelled: () => ws.readyState !== 1 }) } finally { ws.makingExports-- }
          if (r.missing) { reply('exportChat', m, { ok: false, error: 'That chat has no saved conversation to export.' }); return }
          if (r.cancelled) return
          const x = exports_.add(chatExport.safeFileName(c.title), r.text)
          log('a chat was exported as Markdown (' + x.size + ' bytes)')
          reply('exportChat', m, Object.assign({ ok: true }, x, r.cut ? { cut: true } : {}))
        } else if (m.type === 'pairCode') {
          const c = devices.newCode()
          log('a pairing code was made (on ' + (who ? who.name : 'a device') + ')')
          send(ws, { type: 'pairCode', code: c.code, expiresAt: c.expiresAt })
        } else if (m.type === 'pairTicket') {
          const reqId = typeof m.reqId === 'string' || typeof m.reqId === 'number' ? m.reqId : null
          if (!pipeHost) { send(ws, { type: 'pairTicket', reqId, ok: false, error: 'The internet connection isn’t set up on this PC, so there is no pairing link. Use a code instead.' }); return }
          const t = devices.newTicket()
          log('a pairing link was made (on ' + (who ? who.name : 'a device') + ')')
          send(ws, { type: 'pairTicket', reqId, ok: true, ticket: t.ticket, url: 'https://' + pipeHost + '/#p=' + t.ticket, expiresAt: t.expiresAt })
        } else if (m.type === 'pipe') {
          send(ws, Object.assign({ type: 'pipe', reqId: typeof m.reqId === 'string' || typeof m.reqId === 'number' ? m.reqId : undefined }, pipeStatus(ws)))
        } else if (m.type === 'pipeSet') {
          const reqId = typeof m.reqId === 'string' || typeof m.reqId === 'number' ? m.reqId : undefined
          const on = m.on === true
          if (on && ws.via === 'pipe') { send(ws, Object.assign({ type: 'pipe', reqId, ok: false, error: 'Remote access can be turned on only at the PC or over Tailscale.' }, pipeStatus(ws))); return }
          if (!pipe || !pipe.setEnabled(on)) { send(ws, Object.assign({ type: 'pipe', reqId, ok: false, error: 'Remote access isn’t set up on this PC. Run npm run pipe:setup on the PC.' }, pipeStatus(ws))); return }
          log('Remote access turned ' + (on ? 'on' : 'off') + ' from ' + (who ? '"' + String(who.name).slice(0, 40) + '"' : 'a device'))
          send(ws, Object.assign({ type: 'pipe', reqId, ok: true }, pipeStatus(ws)))
        } else if (m.type === 'pipeReset') {
          const reqId = typeof m.reqId === 'string' || typeof m.reqId === 'number' ? m.reqId : undefined
          if (!pipe || !pipe.resetAddress()) { send(ws, Object.assign({ type: 'pipe', reqId, ok: false, error: 'Remote access isn’t set up on this PC.' }, pipeStatus(ws))); return }
          log('Remote access: a new address was made from ' + (who ? '"' + String(who.name).slice(0, 40) + '"' : 'a device') + ', and every device was removed')
          send(ws, Object.assign({ type: 'pipe', reqId, ok: true }, pipeStatus(ws)))
          removeEveryDevice()
          devices.endCodes()
        } else if (m.type === 'removeDevice') {
          if (typeof m.id !== 'string' || !devices.remove(m.id)) return
          push.unsubscribe(m.id)
          appDeviceGone(m.id)
          log('a device was removed')
          for (const other of wss.clients) if (other.deviceId === m.id) { send(other, { type: 'signedOut' }); other.close() }
          broadcastDevices()
        } else if (m.type === 'signInKey') {
          if (!ws.deviceId || ws.deviceId === 'link' || !ws.signInToken) { send(ws, { type: 'signInKey', ok: false }); return }
          logOnce('copy', ws.deviceId, COPY_TAKEN_LOG_MS, 'a device took its sign-in copy (' + ws.via + ')')
          send(ws, { type: 'signInKey', ok: true, device: ws.deviceId, key: ws.signInToken })
        } else if (m.type === 'visible') {
          ws.visible = !!m.on
          if (ws.visible) notifier.seen(ws.deviceId)
        } else if (m.type === 'pushOn') {
          if (!ws.deviceId || !push.subscribe(ws.deviceId, m.subscription, m.prefs)) { send(ws, { type: 'error', text: 'Couldn’t turn notifications on for this device.' }); return }
          log('notifications turned on for a device')
          tellPush(ws.deviceId)
        } else if (m.type === 'pushOff') {
          if (ws.deviceId && push.unsubscribe(ws.deviceId)) log('notifications turned off for a device')
          tellPush(ws.deviceId)
        } else if (m.type === 'pushPrefs') {
          if (ws.deviceId) push.setPrefs(ws.deviceId, m.prefs)
          tellPush(ws.deviceId)
        } else if (m.type === 'pushTest') {
          const ok = ws.deviceId ? await notifier.test(ws.deviceId) : false
          send(ws, { type: 'pushTested', ok })
        } else if (['switchAccount', 'startSession', 'accountSetting'].includes(m.type)) {
          if (typeof m.name !== 'string' || !accounts.saved().some((a) => a.name === m.name)) return
          const r = m.type === 'switchAccount' ? await switcher.switchTo(m.name)
            : m.type === 'startSession' ? await switcher.startSession(m.name)
              : await switcher.setAccount(m.name, m.key, m.value)
          send(ws, { type: 'accountDone', name: m.name, ok: r.ok, text: r.text })
          rescan(true)
        } else if (m.type === 'signIn' || m.type === 'signInCode' || m.type === 'signInCancel') {
          if (!ws.deviceId) return
          let r
          if (m.type === 'signIn') {
            if (typeof m.name !== 'string' || !accounts.saved().some((a) => a.name === m.name)) return
            if (!switcher.available()) r = { ok: false, text: 'The Switcher in VS Code is too old to sign in from here.' }
            else r = signins.start(m.name, m.kind)
          } else r = m.type === 'signInCode' ? signins.sendCode(m.code) : signins.cancel()
          if (!r.ok) send(ws, { type: 'signinDone', name: typeof m.name === 'string' ? m.name : null, ok: false, text: r.text, differentAccount: null, refused: true })
        } else if (m.type === 'pinChat' || m.type === 'unpinChat') {
          if (!ws.deviceId) return
          const c = findChat(m.chatId)
          const refuse = (text) => send(ws, { type: 'pinResult', chatId: typeof m.chatId === 'string' ? m.chatId : null, kind: m.type, account: null, ok: false, state: 'refused', text })
          if (!c || c.source !== 'VS Code' || !c.sessionId) return refuse('Pinning works for chats in VS Code.')
          if (m.type === 'pinChat' && !(typeof m.account === 'string' && accounts.saved().some((a) => a.name === m.account))) return refuse('That isn\'t one of your saved accounts.')
          const dev = devices.list().find((d) => d.id === ws.deviceId)
          const r = pins.start(m.type, { id: c.id, sessionId: c.sessionId }, m.type === 'pinChat' ? m.account : null, dev ? dev.name : 'a device')
          if (!r.ok) return refuse(r.text)
          all({ type: 'pinning', pinning: pins.pending() })
        } else if (m.type === 'autoContinue' || m.type === 'updateUsage') {
          const r = m.type === 'autoContinue' ? await switcher.setAutoContinue(m.settings) : await switcher.updateUsage()
          send(ws, { type: 'accountDone', name: null, ok: r.ok, text: r.text })
          rescan(true)
        } else if (m.type === 'stopWaiting') {
          if (!ws.deviceId) return
          const r = await switcher.stopWaiting(m.id)
          send(ws, { type: 'accountDone', name: null, ok: r.ok, text: r.text })
          rescan(true)
        } else if (m.type === 'away') {
          remote.setAway(m.on === true)
        } else if (m.type === 'stop') {
          const s = hub.get(m.id)
          if (s) await s.stop()
        }
      } catch (e) {
        if (['chatMeta', 'prompts', 'promptSave', 'promptDelete', 'search', 'exportChat'].includes(m.type)) reply(m.type, m, { ok: false, error: 'That did not work. Try again.' })
        else {
          log('a ' + String(m.type).replace(/[^A-Za-z]/g, '').slice(0, 30) + ' request from a device failed (' + kindOf(e) + ')')
          send(ws, { type: 'error', text: UNEXPECTED })
        }
      }
    })
  })

  function upgrade(req, socket, head, via) {
    req.via = via
    if (via === 'pipe') onlyCookie(req, '__Host-hub')
    const url = urlOf(req)
    if (!url) { socket.destroy(); return }
    if (via === 'pipe') {
      clearTimeout(socket.headTimer)
      if (!pipeHost || req.headers.host !== pipeHost || !door.upgradesAllowed(socket.pipeAddress)) { socket.destroy(); return }
    }
    const origin = req.headers.origin || ''
    const okOrigin = via === 'pipe' ? origin === 'https://' + pipeHost
      : via === 'tailnet'
        ? [req.headers['x-forwarded-host'], req.headers.host].some((h) => typeof h === 'string' && origin === 'https://' + h)
        : origin === 'http://' + req.headers.host || origin === 'https://' + req.headers.host
    const key = okOrigin && url.pathname === '/ws' ? protocolKey(req.headers['sec-websocket-protocol']) : null
    const dev = key ? devices.check(key) : null
    if (dev) req.signedInWith = { who: dev, token: key }
    if (url.pathname !== '/ws' || !authed(req) || !okOrigin) {
      if (via === 'pipe') door.upgradeFailed(socket.pipeAddress)
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    if (via === 'pipe') door.signedIn(socket)
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  }

  const HEARTBEAT_MS = o.heartbeatMs || 25 * 1000
  const HEARTBEAT_DEAD_MS = o.heartbeatDeadMs || 60 * 1000
  const heartbeat = setInterval(() => {
    const now = Date.now()
    try {
      const known = new Set(devices.list().map((d) => d.id))
      let dropped = false
      for (const ws of wss.clients) if (ws.deviceId && ws.deviceId !== 'link' && !known.has(ws.deviceId)) { send(ws, { type: 'signedOut' }); ws.close(); dropped = true }
      if (dropped) broadcastDevices()
      for (const s of pipeSockets) if (s.appDevice && !known.has(s.appDevice)) appDeviceGone(s.appDevice)
    } catch {  }
    for (const ws of wss.clients) {
      if (now - (ws.lastPong || 0) > HEARTBEAT_DEAD_MS) { ws.terminate(); continue }
      try { ws.ping() } catch {  }
    }
  }, HEARTBEAT_MS)
  heartbeat.unref()

  const pipeHttp = http.createServer({ maxHeaderSize: PIPE_HEADER_BYTES }, oneConnection('a request', (req, res) => handle(req, res, 'pipe')))
  pipeHttp.on('upgrade', oneConnection('an upgrade', (req, socket, head) => upgrade(req, socket, head, 'pipe')))
  pipeHttp.on('clientError', (e, socket) => socket.destroy())

  const pipeApps = o.pipeApps || new PipeApps({ hubName: pipeName, onRemove: (name) => { dropApp(name); if (typeof sharing.pipeGone === 'function') sharing.pipeGone(name) },
    onOver: (limit) => { if (typeof sharing.pipeOver === 'function') sharing.pipeOver(limit).catch(() => {}) } })
  if (typeof sharing.usePipe === 'function') sharing.usePipe({ add: () => pipeApps.add(), remove: (n) => pipeApps.remove(n), origin: (n) => appOrigin(n) })
  function dropApp(name) {
    for (const s of pipeSockets) if (s.appName === name) s.destroy()
  }
  function appDeviceGone(id) {
    pipeApps.forgetDevice(id)
    for (const s of pipeSockets) if (s.appDevice === id) s.destroy()
  }
  const appHost = (name) => name + ((pipeHost && /:\d+$/.exec(pipeHost)) || [''])[0]
  const appOrigin = (name) => 'https://' + appHost(name)
  const enterUrl = (name, ticket, to) => appOrigin(name) + '/__awaydesk/enter?k=' + ticket + '&to=' + encodeURIComponent(to || '/')
  const safeTo = (to) => (typeof to === 'string' && to.length <= 2048 && to[0] === '/' && to[1] !== '/' && !/[^\x21-\x7e]|\\/.test(to) ? to : '/')
  function appSignIn(req, name) {
    const known = new Set(devices.list().map((d) => d.id))
    for (const v of cookieValues(req.headers.cookie, APP_COOKIE)) {
      const c = pipeApps.cookieFor(v, name)
      if (c && known.has(c.device)) return c
    }
    return null
  }
  const STRICT = 'max-age=63072000'
  const gateHeaders = (extra) => Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': GATE_CSP, 'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'Strict-Transport-Security': STRICT, Connection: 'close' }, extra || {})
  function appGate(req, res) {
    const socket = req.socket
    clearTimeout(socket.headTimer)
    const name = socket.appName
    if (!pipeHost || typeof name !== 'string' || req.headers.host !== appHost(name)) { socket.destroy(); return null }
    const answer = (status, headers, body) => {
      if (res) { res.writeHead(status, headers).end(body); return null }
      const lines = ['HTTP/1.1 ' + status + ' ' + http.STATUS_CODES[status]]
      for (const [k, v] of Object.entries(Object.assign({}, headers, { 'Content-Length': String(Buffer.byteLength(body || '')), Connection: 'close' }))) lines.push(k + ': ' + v)
      socket.end(lines.join('\r\n') + '\r\n\r\n' + (body || ''), () => socket.destroy())
      return null
    }
    const plain400 = () => answer(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Strict-Transport-Security': STRICT, Connection: 'close' }, '')
    if (!pathOnly(req.url)) return plain400()
    if (!res && String(req.headers.upgrade || '').trim().toLowerCase() !== 'websocket') return plain400()
    const who = pipeApps.has(name) ? appSignIn(req, name) : null
    if (res && !who) {
      const t = setTimeout(() => { if (!req.complete) socket.destroy() }, door.limits.requestMs)
      t.unref()
      res.once('close', () => clearTimeout(t))
      req.once('end', () => clearTimeout(t))
    }
    if (!who && !door.unsignedRequest(socket.pipeAddress)) {
      return answer(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60', 'Strict-Transport-Security': STRICT, Connection: 'close' }, 'Too many requests. Wait a minute.')
    }
    const proxy = pipeApps.has(name) && typeof sharing.pipeProxy === 'function' ? sharing.pipeProxy(name) : null
    if (!proxy) return answer(404, gateHeaders(), GATE_NOT_SHARED)
    const rawPath = String(req.url).split('?')[0]
    let plainPath = rawPath
    try { plainPath = decodeURIComponent(rawPath) } catch {  }
    if (/^\/+__awaydesk(\/|$)/i.test(plainPath) || /^\/+__awaydesk(\/|$)/i.test(rawPath)) {
      if (!res || rawPath !== '/__awaydesk/enter' || req.method !== 'GET') return answer(404, gateHeaders(), '')
      const query = new URLSearchParams(String(req.url).slice(rawPath.length + 1))
      const got = pipeApps.redeem(query.get('k'), name)
      if (!got || !devices.list().some((d) => d.id === got.device)) {
        if (!door.ticketFailed(socket.pipeAddress)) return answer(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '600', 'Strict-Transport-Security': STRICT, Connection: 'close' }, 'Too many requests. Wait a minute.')
        return answer(403, gateHeaders(), GATE_OLD_TICKET)
      }
      const value = pipeApps.cookie(got)
      door.signedIn(socket)
      socket.appDevice = got.device
      res.once('finish', () => armHead(socket))
      res.writeHead(303, { Location: appOrigin(name) + safeTo(query.get('to')), 'Set-Cookie': APP_COOKIE + '=' + value + '; Secure; HttpOnly; SameSite=Lax; Path=/; Priority=High',
        'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'Strict-Transport-Security': STRICT, 'Content-Length': '0' }).end()
      return null
    }
    if (!who) return answer(403, gateHeaders(), GATE_NO_SIGN_IN)
    door.signedIn(socket)
    socket.appDevice = who.device
    const site = req.headers['sec-fetch-site']
    const fromElsewhere = site === 'same-site' || site === 'cross-site'
    if ((fromElsewhere && (req.headers['sec-fetch-mode'] !== 'navigate' || (req.method !== 'GET' && req.method !== 'HEAD'))) ||
      (FRAME_DESTS.has(req.headers['sec-fetch-dest']) && site !== 'same-origin')) {
      return answer(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Strict-Transport-Security': STRICT, 'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "frame-ancestors 'none'", Connection: 'close' }, '')
    }
    if (!res && req.headers.origin != null && req.headers.origin !== appOrigin(name)) {
      return answer(403, { 'Strict-Transport-Security': STRICT }, '')
    }
    if (res && site == null && req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin != null && req.headers.origin !== appOrigin(name)) {
      return answer(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Strict-Transport-Security': STRICT, Connection: 'close' }, '')
    }
    if (res) {
      res.setHeader('Strict-Transport-Security', STRICT)
      res.once('finish', () => armHead(socket))
    }
    return { proxy, who }
  }
  const appsHttp = http.createServer({ maxHeaderSize: PIPE_HEADER_BYTES }, oneConnection('a request to a shared page', (req, res) => {
    const ok = appGate(req, res)
    if (ok) ok.proxy.emit('request', req, res)
  }))
  appsHttp.on('upgrade', oneConnection('an upgrade to a shared page', (req, socket, head) => {
    const ok = appGate(req, null)
    if (ok) ok.proxy.emit('upgrade', req, socket, head)
  }))
  appsHttp.on('clientError', (e, socket) => socket.destroy())
  let closing = false
  function acceptPipe(socket, info) {
    const i = info || {}
    const address = typeof i.address === 'string' && i.address ? i.address.slice(0, 100) : null
    const servername = typeof i.servername === 'string' ? i.servername : socket.servername
    const admitted = socket.pipeAdmitted === true
    const name = typeof servername === 'string' ? servername.toLowerCase() : null
    const app = !!name && name !== pipeName() && pipeApps.has(name)
    if (closing || !pipeHost || !address || !name || (name !== pipeName() && !app) ||
      (admitted ? socket.destroyed || !door.has(socket) || socket.pipeAddress !== address : !door.connect(address, socket))) {
      socket.destroy()
      return false
    }
    if (!admitted) counted(socket, address)
    armHead(socket)
    if (app) {
      socket.appName = name
      appsHttp.emit('connection', socket)
      return true
    }
    pipeHttp.emit('connection', socket)
    return true
  }
  function admitPipe(socket, address) {
    const a = typeof address === 'string' && address ? address.slice(0, 100) : null
    if (closing || !pipeHost || !a || socket.destroyed || !door.connect(a, socket)) { socket.destroy(); return false }
    socket.pipeAdmitted = true
    counted(socket, a)
    return true
  }
  function counted(socket, address) {
    socket.pipeAddress = address
    socket.waitingUntil = Date.now() + door.limits.waitingLifeMs
    pipeSockets.add(socket)
    socket.once('close', () => { door.closed(socket); pipeSockets.delete(socket); clearTimeout(socket.headTimer) })
    socket.on('error', () => {})
  }
  function setPipeHost(host) {
    const h = normHost(host)
    if (h === pipeHost) return
    pipeHost = h
    pipeApps.forget()
    for (const s of pipeSockets) s.destroy()
    for (const ws of wss.clients) if (ws.via === 'pipe') ws.terminate()
  }

  async function hubStatus() {
    let settings = {}
    const file = hooksLib.settingsPath()
    try { settings = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {  }
    const kinds = [...hooksLib.kinds(settings)]
    const signIn = process.platform === 'win32' || process.platform === 'darwin' ? autostart.signInStatus(o.startupDir) : { on: false, kind: null, files: [] }
    let version = null
    try { version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version } catch {  }
    return {
      ok: true,
      hub: { version, pid: process.pid, startedAt, folder: path.resolve(__dirname, '..'), node: process.execPath, nodeVersion: process.version, data: DATA, port: PORT, proxyPort: PROXY_PORT },
      claude: await hub.claudeProgram(),
      hooks: { installed: kinds.length === hooksLib.KINDS.length, kinds, file },
      signIn: { on: signIn.on, kind: signIn.kind, files: signIn.files },
      phone: pipe ? Object.assign({ ok: true }, pipe.status(), { live: pipe.client ? pipe.client.stats() : null }) : null,
    }
  }
  const pipe = o.pipeDir === null ? null : new PipeService({
    dir: o.pipeDir || path.join(DATA, 'pipe'), app: { acceptPipe, admitPipe, setPipeHost }, apps: pipeApps, log, services: o.pipeServices,
    version: require('../package.json').version,
    notify: (payload) => { for (const d of push.devices()) push.notify(d.id, payload, false).catch(() => {}) },
  })
  const pipeStatus = (ws) => Object.assign(pipe ? pipe.status() : { setUp: false, on: false, state: 'off', problem: null, host: null, phoneAddress: null, cert: null, watch: null, warning: null, pagesSeparate: false },
    { canTurnOn: !ws || ws.via !== 'pipe' })
  if (pipe) {
    pipe.on('change', () => { for (const ws of wss.clients) send(ws, Object.assign({ type: 'pipe' }, pipeStatus(ws))) })
    pipe.on('notice', (text) => all({ type: 'notice', text }))
    if (fs.existsSync(path.join(pipe.dir, 'config.json'))) pipe.reload()
  }

  const servers = []
  function inTime(req, res) {
    const url = urlOf(req)
    if (url && url.pathname === '/upload') return
    const t = setTimeout(() => { if (!req.complete) req.socket.destroy() }, door.limits.requestMs)
    t.unref()
    res.once('close', () => clearTimeout(t))
    req.once('end', () => clearTimeout(t))
  }
  function listen(hosts, port, opts) {
    const proxied = !!(opts && opts.proxied)
    const via = proxied ? 'tailnet' : 'local'
    return Promise.all(hosts.map((host) => new Promise((resolve, reject) => {
      const srv = http.createServer({ maxHeaderSize: PIPE_HEADER_BYTES, headersTimeout: door.limits.headersMs, requestTimeout: UPLOAD_REQUEST_MS,
        connectionsCheckingInterval: Math.min(1000, door.limits.headersMs) }, oneConnection('a request', (req, res) => { inTime(req, res); handle(req, res, via) }))
      capConnections(srv, LOCAL_CONNECTIONS, LOCAL_CONNECTIONS_PER_ADDRESS)
      srv.on('upgrade', oneConnection('an upgrade', (req, socket, head) => upgrade(req, socket, head, via)))
      srv.once('error', reject)
      srv.listen(port, host, () => {
        srv.on('error', (e) => log('a port of the Hub had a fault (' + kindOf(e) + ')'))
        servers.push(srv)
        if (!hubPorts.includes(srv.address().port)) hubPorts.push(srv.address().port)
        if (!proxied) schedules.begin(o.scheduleMs)
        resolve({ host, port: srv.address().port })
      })
    })))
  }
  function close() {
    closing = true
    clearInterval(heartbeat)
    if (pipe) pipe.close()
    for (const s of pipeSockets) s.destroy()
    clearInterval(scanTimer)
    schedules.stop()
    signins.close()
    pcScreen.close()
    pins.close()
    remote.closeAll()
    hub.closeAll()
    for (const ws of wss.clients) ws.terminate()
    return Promise.all([sharing.stopAll().catch(() => {}).then(() => Promise.all(servers.map((s) => new Promise((r) => s.close(() => r())))))].concat(actions.close()))
  }
  return { hub, chats, remote, schedules, token, hookSecret, listen, close, acceptPipe, admitPipe, setPipeHost, pipeHost: () => pipeHost, pipeApps, appsHttp, pipe, door, playground, rescan, files, gitReader, sharing, localApps, snapshots, pcAccess, pcScreen, actions }
}

function fileLog(file, max) {
  const RETRY_MS = 60 * 1000
  let size = 0
  let nextTry = 0
  let off = false
  try { size = fs.statSync(file).size } catch { size = 0 }
  const rotate = () => {
    if (Date.now() >= nextTry) {
      try { fs.renameSync(file, file + '.1'); size = 0; off = false; return } catch {  }
      nextTry = Date.now() + RETRY_MS
    }
    if (size <= 2 * max) return
    try {
      const note = new Date().toLocaleString() + '  (log emptied here: it could not be moved aside, perhaps another program has it open)\n'
      fs.writeFileSync(file, note)
      size = Buffer.byteLength(note)
      off = false
    } catch { off = true }
  }
  if (size > max) rotate()
  return (s) => {
    if (off && Date.now() < nextTry) return
    const line = new Date().toLocaleString() + '  ' + s + '\n'
    try { fs.appendFileSync(file, line); size += Buffer.byteLength(line) } catch {  }
    if (size > max) rotate()
  }
}

if (require.main === module) {
  const background = process.argv.includes('--background')
  let out = (s) => console.log(s)
  if (background) {
    ownDataFolder(DATA)
    const logFile = path.join(DATA, 'hub.log')
    out = fileLog(logFile, 1024 * 1024)
    const info = require('./autostart').processInfo(process.pid)
    fs.writeFileSync(path.join(DATA, 'hub.pid'), String(process.pid) + (info ? '\n' + info.start : ''))
    process.on('exit', () => { try { if (fs.readFileSync(path.join(DATA, 'hub.pid'), 'utf8').trim().split(/\s+/)[0] === String(process.pid)) fs.unlinkSync(path.join(DATA, 'hub.pid')) } catch {  } })
  }
  const stamp = () => new Date().toLocaleTimeString()
  let quit = () => {}
  const app = createServer({ log: (s) => out(background ? s : stamp() + '  ' + s), onStop: () => quit() })
  const hosts = ['127.0.0.1', ...tailscaleAddresses()]
  app.sharing.cleanup().catch(() => {})
  Promise.all([app.listen(hosts, PORT), app.listen(['127.0.0.1'], PROXY_PORT, { proxied: true })]).then(([bound]) => {
    keepRunning((s) => out(background ? s : stamp() + '  ' + s))
    const tls = require('./https').status(PROXY_PORT)
    const link = (base) => base + (background ? '' : '/?t=' + app.token)
    out(features.logLine())
    out('Awaydesk is running.' + (background ? ' New devices sign in with a code from npm run pair.' : ' Open one of these on your device or this PC (keep the link private):'))
    if (tls.on) out('  ' + link(tls.url) + '   (HTTPS, installs as an app)')
    for (const b of bound) out('  ' + link('http://' + b.host + ':' + b.port))
    if (bound.length === 1) out('(Tailscale isn\'t running, so only this PC can reach it for now.)')
    else if (!tls.on && tls.name) out('(For HTTPS at ' + tls.url + ', run npm run https:on once.)')
    if (!background) out('(A device already signed in can add another: Add a device, at the bottom of the list. Or run npm run pair.)')
  }, (e) => {
    out(e.code === 'EADDRINUSE'
      ? 'Awaydesk is already running (npm run status says where). Only one can run at a time.'
      : 'Could not start: ' + e.message)
    process.exit(1)
  })
  let quitting = false
  quit = () => {
    if (quitting) return
    quitting = true
    setTimeout(() => process.exit(0), 25000).unref()
    app.close().then(() => process.exit(0), () => process.exit(0))
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, quit)
}

module.exports = { createServer, UNEXPECTED, tidyFor, protocolKey, capConnections, keepRunning, fileLog, tailscaleAddresses, loadToken, loadHookSecret, ownDataFolder, PORT, PROXY_PORT, DATA }
