const fs = require('fs')
const path = require('path')

const CMDS = { contributes: { commands: [{ command: 'claudeswitcher.globalSwitch' }] } }

const LIB = {
  'switch.js': 'module.exports = { switchAccount: async () => ({ switched: false }) }',
  'kickoff.js': 'module.exports = { startSession: async () => ({ ok: true }) }',
  'tracker.js': 'module.exports = { renew: () => {}, poll: async () => {}, tick: async () => [] }',
  'store.js': `
const fs = require('fs')
const path = require('path')
const reg = (root) => { try { return JSON.parse(fs.readFileSync(path.join(root, 'registry.json'), 'utf8')) } catch { return {} } }
module.exports = {
  setDisplay: () => {}, setKeepAlive: () => {}, setAutoContinue: (root, p) => p,
  getPins: (root) => ({ ...(reg(root).pins || {}) }),
}`,
  'chatpins.js': `
const fs = require('fs')
const path = require('path')
function read(root) {
  let text = ''
  try { text = fs.readFileSync(path.join(root, 'chat-pins.tsv'), 'utf8') } catch { return [] }
  return text.split(/\\r?\\n/).filter(Boolean).map((l) => { const [id, name, title] = l.split('\\t'); return { id, name, title: title || null } })
}
module.exports = { read }`,
  'autocontinue.js': `
const fs = require('fs')
const path = require('path')
const calls = []
const file = (root) => path.join(root, 'autocontinue.json')
function readState(root) {
  let s = {}
  try { s = JSON.parse(fs.readFileSync(file(root), 'utf8')) } catch { /* none */ }
  return { stops: s.stops && typeof s.stops === 'object' ? s.stops : {}, keepAlive: s.keepAlive || {}, early: s.early && typeof s.early === 'object' ? s.early : {} }
}
function updateState(root, fn) {
  calls.push({ fn: 'updateState', root })
  const s = readState(root)
  const out = fn(s)
  fs.writeFileSync(file(root), JSON.stringify(s))
  return out
}
function limitStop(f) {
  calls.push({ fn: 'limitStop', file: f })
  let lines = []
  try { lines = fs.readFileSync(f, 'utf8').split(/\\r?\\n/).filter(Boolean).map((l) => JSON.parse(l)) } catch { return null }
  for (let i = lines.length - 1; i >= 0; i--) {
    const j = lines[i]
    if (j.type === 'user') return null
    if (j.type === 'assistant') return j.isApiErrorMessage && j.error === 'rate_limit' ? { id: j.uuid } : null
  }
  return null
}
module.exports = { readState, updateState, limitStop, AFTER_RESET_MS: 60 * 1000, calls }`,
  'profiles.js': `
const fs = require('fs')
const os = require('os')
const path = require('path')
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
function readMeta(root, name) { return json(path.join(root, 'profiles', name + '.meta.json')) || {} }
function activeProfile(root) {
  const live = json(path.join(os.homedir(), '.claude.json'))
  const id = live && live.oauthAccount && live.oauthAccount.accountUuid
  if (!id) return null
  const names = fs.readdirSync(path.join(root, 'profiles')).filter((f) => f.endsWith('.enc')).map((f) => f.slice(0, -4))
  return names.find((n) => readMeta(root, n).accountUuid === id) || null
}
module.exports = { readMeta, activeProfile }`,
  'claude.js': `
const path = require('path')
const os = require('os')
// As on a PC where claude is the npm .cmd: the hub must use the .exe inside Claude Code's extension instead.
module.exports = {
  resolveBin: () => path.join(os.homedir(), 'npm', 'claude.cmd'),
  bundled: (home, hints, platform) => ['3.0.0', '2.0.0'].map((v) =>
    path.join(home, '.vscode', 'extensions', 'anthropic.claude-code-' + v + '-win32-x64', 'resources', 'native-binary', platform === 'win32' ? 'claude.exe' : 'claude')),
}`,
  'logins.js': `
const fs = require('fs')
const path = require('path')
const DAY = 24 * 3600 * 1000
const calls = []
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
function daysLeft(e, now) { return e ? Math.max(0, Math.floor((e - now) / DAY)) : null }
function stateOf(e, now) { if (!e) return 'ok'; const l = e - now; return l <= 0 ? 'expired' : l < DAY ? 'last-day' : l < 5 * DAY ? 'soon' : 'ok' }
function info(root, name, now) {
  const m = json(path.join(root, 'pinning', name + '.json'))
  if (!m) return null
  const t = now || Date.now()
  return { expiresAt: m.expiresAt, daysLeft: daysLeft(m.expiresAt, t), state: stateOf(m.expiresAt, t), email: m.email || null, accountUuid: m.accountUuid || null }
}
// The Switcher's own rule, as in its lib/logins.js.
function kindFor(e, now) { const l = e - now; return l <= 0 ? 'expired' : l < DAY ? 'last-day' : l < 3 * DAY ? '3-days' : null }
function dueReminders({ now, accounts, state }) {
  const s = state || {}
  const done = s.done || {}
  const snoozed = s.snoozed || {}
  const out = []
  for (const a of accounts || []) for (const which of ['main', 'pinning']) {
    const end = a && a[which] && a[which].expiresAt
    if (!end) continue
    const kind = kindFor(end, now)
    if (!kind) continue
    const login = a.name + '|' + which + '|' + end
    const key = login + '|' + kind
    if (done[key] || (snoozed[login] || 0) > now) continue
    out.push({ name: a.name, which, kind, key })
  }
  return out
}
async function adoptNewLogin(root, name, dir, opts) {
  calls.push({ name, dir, mode: opts.mode, active: opts.active })
  const id = (json(path.join(dir, '.claude.json')) || {}).oauthAccount || {}
  const creds = json(path.join(dir, '.credentials.json'))
  if (!creds) return { ok: false, reason: 'no-login' }
  const saved = json(path.join(root, 'profiles', name + '.meta.json')) || {}
  if (saved.accountUuid && id.accountUuid !== saved.accountUuid) return { ok: false, reason: 'different-account', who: { email: id.emailAddress, accountUuid: id.accountUuid } }
  const expiresAt = creds.claudeAiOauth.refreshTokenExpiresAt
  fs.rmSync(path.join(dir, '.credentials.json'))   // moved, never copied
  if (opts.mode === 'pinning') {
    fs.mkdirSync(path.join(root, 'pinning', name), { recursive: true })
    fs.writeFileSync(path.join(root, 'pinning', name, '.credentials.json'), JSON.stringify(creds))
    fs.writeFileSync(path.join(root, 'pinning', name + '.json'), JSON.stringify({ v: 1, email: id.emailAddress, accountUuid: id.accountUuid, expiresAt }))
    return { ok: true, mode: opts.mode, main: null, pinning: { expiresAt }, kept: null, oldDaysLeft: null }
  }
  fs.writeFileSync(path.join(root, 'profiles', name + '.meta.json'), JSON.stringify(Object.assign(saved, { loginExpiresAt: expiresAt })))
  const keep = opts.mode === 'main-keep-old-for-pinning'
  return { ok: true, mode: opts.mode, main: { expiresAt }, pinning: keep ? { expiresAt: Date.now() + 2 * DAY } : null, kept: keep ? 'old-main' : null, oldDaysLeft: keep ? 2 : null }
}
// What the wrapper uses: the login's end and where it is (the Switcher's logins.wrapperLogin / hasLogin).
function wrapperLogin(root, name) { const i = info(root, name); return i && i.expiresAt ? { expiresAt: i.expiresAt, dir: path.join(root, 'pinning', name) } : null }
function hasLogin(root, name) { return fs.existsSync(path.join(root, 'pinning', name, '.credentials.json')) }
module.exports = { info, daysLeft, stateOf, dueReminders, adoptNewLogin, wrapperLogin, hasLogin, calls, names: () => [], readMeta: () => null }`,
  'requests.js': `
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const logins = require('./logins.js')
const submitted = []
let sweeps = 0
const dir = (root) => path.join(root, 'requests')
// The real reason codes and words of lib/requests.js (check / checkAccount).
function check(root, req) {
  if (!req || typeof req !== 'object') return { ok: false, reason: 'bad-request', text: 'Not a request.' }
  if (req.kind !== 'pinChat' && req.kind !== 'unpinChat') return { ok: false, reason: 'bad-kind', text: 'Not something the Switcher can do: ' + String(req.kind).slice(0, 40) + '.' }
  if (!/^[A-Za-z0-9-]{8,64}$/.test(String(req.sessionId))) return { ok: false, reason: 'bad-session', text: 'Not a chat id.' }
  if (req.kind === 'unpinChat') return { ok: true }
  const a = String(req.account)
  if (!fs.existsSync(path.join(root, 'profiles', a + '.enc'))) return { ok: false, reason: 'no-account', text: 'There is no saved account called "' + a.slice(0, 40) + '".' }
  const w = logins.wrapperLogin(root, a)
  if (!w) return { ok: false, reason: 'no-pinning-login', text: a + ' has no pinning login. Add one in VS Code first.' }
  if (!(w.expiresAt > Date.now() + 3600 * 1000)) return { ok: false, reason: 'login-ended', text: a + "'s pinning login has ended. Sign it in again in VS Code first." }
  return { ok: true }
}
function submit(root, req) {
  const c = check(root, req)
  if (!c.ok) return c
  const id = crypto.randomBytes(8).toString('hex')
  fs.mkdirSync(dir(root), { recursive: true })
  const full = Object.assign({ v: 1, id }, req)
  fs.writeFileSync(path.join(dir(root), id + '.json'), JSON.stringify(full))
  submitted.push(full)
  return { ok: true, id }
}
function result(root, id) { try { return JSON.parse(fs.readFileSync(path.join(dir(root), id + '.result.json'), 'utf8')) } catch { return null } }
function sweep() { sweeps++ }
module.exports = { submit, result, sweep, submitted, sweeps: () => sweeps }`,
  'signin.js': `
const fs = require('fs')
const path = require('path')
const runs = []
function start(o) {
  let resolveUrl, resolveDone
  const url = new Promise((r) => { resolveUrl = r })
  const done = new Promise((r) => { resolveDone = r })
  let finished = false
  let exited = false
  const env = { ...process.env, CLAUDE_CONFIG_DIR: o.configDir }
  delete env.CLAUDE_SECURESTORAGE_CONFIG_DIR
  delete env.CLAUDE_CODE_OAUTH_TOKEN
  const args = ['auth', 'login'].concat(o.email ? ['--email', o.email] : [])
  const child = o.spawn(o.bin, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: o.configDir })
  runs.push({ bin: o.bin, args, child })
  let timer
  const finish = (r) => { if (finished) return; finished = true; clearInterval(timer); resolveUrl(null); if (!exited) child.kill(); resolveDone(r) }
  let buf = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d) => { buf += d; const m = /visit:\\s*(https?:\\/\\/\\S+)/.exec(buf); if (m) resolveUrl(m[1]) })
  child.stdin.on('error', () => {})
  child.on('exit', (code) => { exited = true; setTimeout(() => { check(); if (!finished) finish({ ok: false, reason: 'exited', detail: 'claude exited (' + code + ')' }) }, 50) })
  function check() {
    if (finished) return
    const cfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(o.configDir, '.claude.json'), 'utf8')) } catch { return null } })()
    if (fs.existsSync(path.join(o.configDir, '.credentials.json')) && cfg && cfg.oauthAccount) finish({ ok: true, email: cfg.oauthAccount.emailAddress, accountUuid: cfg.oauthAccount.accountUuid })
  }
  timer = setInterval(check, o.pollMs || 50)
  return {
    url, done,
    sendCode(code) { if (finished || exited) return false; child.stdin.write(code + '\\n'); return true },
    cancel() { finish({ ok: false, reason: 'cancelled', detail: null }) },
  }
}
module.exports = { start, runs, prepareDir: () => {}, finishDir: () => {} }`,
}

const FAKE_CLAUDE = `
const fs = require('fs')
const path = require('path')
const dir = process.env.CLAUDE_CONFIG_DIR
process.stdout.write('Opening browser to sign in\\u2026\\n')
process.stdout.write("If the browser didn't open, visit: https://claude.example/oauth/authorize?code=true&state=SECRET-STATE-123\\n")
process.stdout.write('Paste code here if prompted > ')
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  input += d
  if (!input.includes('\\n')) return
  const code = input.trim()
  const who = code === 'good-code' ? { emailAddress: 'work@example.com', accountUuid: 'uuid-work' }
    : code === 'side-code' ? { emailAddress: 'side@example.com', accountUuid: 'uuid-side' }
      : code === 'other-code' ? { emailAddress: 'someone@example.com', accountUuid: 'uuid-someone' } : null
  if (!who) { process.stdout.write('\\nInvalid code\\n'); process.exit(1) }
  fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake-at', refreshToken: 'fake-rt', refreshTokenExpiresAt: Date.now() + 30 * 86400000 } }))
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: who }))
  process.stdout.write('\\nLogin successful.\\n')
  process.exit(0)
})
setTimeout(() => process.exit(2), 60000)
`

const ALIVE_TEXT = `
module.exports.alive = (root) => { try { return JSON.parse(fs.readFileSync(path.join(root, 'alive-test.json'), 'utf8')) } catch { return [] } }
`

function installFakeSwitcher(home, opts) {
  const o = opts || {}
  const dir = path.join(home, '.vscode', 'extensions', 'me.switcher-' + (o.version || '1.4.0'))
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(Object.assign({ version: o.version || '1.4.0' }, CMDS)))
  for (const [f, text] of Object.entries(Object.assign({}, LIB, o.extra || {}))) {
    if ((o.omit || []).includes(f) || (f === 'requests.js' && !o.requests)) continue
    const extra = o.alive && f === 'requests.js' ? ALIVE_TEXT : ''
    fs.writeFileSync(path.join(dir, 'lib', f), text + extra)
  }
  return dir
}

module.exports = { installFakeSwitcher, FAKE_CLAUDE }
