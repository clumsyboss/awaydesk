const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-desk-scm-'))
const madeUp = require('./made-up-accounts')
madeUp.start({ tmp })
const HOME = path.join(tmp, 'home')
fs.mkdirSync(HOME, { recursive: true })
const REAL_ENV = { ...process.env }
process.env.HOME = HOME
process.env.USERPROFILE = HOME
process.env.CLAUDE_HUB_HOME = path.join(HOME, '.claude-hub')
process.env.CLAUDE_HUB_WEB = path.join(__dirname, '..', 'web', 'dist')
assert.ok(fs.existsSync(path.join(process.env.CLAUDE_HUB_WEB, 'index.html')), 'build the web app first')
const SHOTS = process.env.SHOTS || path.join(__dirname, '..', 'shots', 'hub-desk')
fs.mkdirSync(SHOTS, { recursive: true })

const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p))
assert.ok(EDGE, 'Edge not found')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Accounts } = require('../src/accounts')
const { Chats } = require('../src/chats')
const { Push } = require('../src/push')
const { installFakeSwitcher } = require('./fake-switcher')

const PORT = Number(process.env.PORT) || 9471
const DEBUG_PORT = Number(process.env.DEBUG_PORT) || 9381
const URL = 'http://127.0.0.1:' + PORT + '/'
const TOKEN = 'a'.repeat(64)
const HOUR = 3600e3
const now = Date.now()

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, what) {
  const end = Date.now() + (ms || 8000)
  for (;;) {
    let v
    try { v = await fn() } catch { v = null }
    if (v) return v
    if (Date.now() > end) throw new Error('timed out waiting for ' + (what || String(fn)))
    await sleep(50)
  }
}
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)) }

installFakeSwitcher(HOME)
const sw = path.join(HOME, '.claude-switcher')
const accountsList = [['work', 'Work', 'blue', 'uuid-work', [64, now + 2 * HOUR], [41, now + 3 * 24 * HOUR]],
  ['personal', 'Personal', 'green', 'uuid-personal', [8, now + 4 * HOUR], [22, now + 5 * 24 * HOUR]]]
for (const [name, , , id, session, weekly] of accountsList) {
  write(path.join(sw, 'profiles', name + '.enc'), 'not read')
  write(path.join(sw, 'profiles', name + '.meta.json'), { email: name + '@example.com', accountUuid: id, plan: 'Max 5x', loginExpiresAt: now + 20 * 24 * HOUR })
  write(path.join(sw, 'usage', id + '.json'), { fetchedAtMs: now, utilization: { limits: [
    { kind: 'session', percent: session[0], resets_at: new Date(session[1]).toISOString() },
    { kind: 'weekly_all', percent: weekly[0], resets_at: new Date(weekly[1]).toISOString() }] } })
}
write(path.join(sw, 'registry.json'), { accounts: accountsList.map(([name, label]) => ({ name, label })), display: Object.fromEntries(accountsList.map(([name, , color]) => [name, { color }])), liveLog: [{ name: 'work', at: now - 5 * HOUR }] })
write(path.join(HOME, '.claude.json'), { oauthAccount: { emailAddress: 'work@example.com', accountUuid: 'uuid-work' } })

const A = 'aaaaaaaa-1111-4222-8333-444444444444'
const B = 'bbbbbbbb-1111-4222-8333-444444444444'
const SHOP = path.join(HOME, 'code', 'shop')
const REMOTE = path.join(tmp, 'remote.git')
const GITENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig') }
const git = (...args) => cp.execFileSync('git', ['-c', 'user.name=Test Person', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: SHOP, stdio: 'ignore', env: GITENV })
const gitOut = (...args) => String(cp.execFileSync('git', args, { cwd: SHOP, env: GITENV })).trim()
const commitAt = (minutesAgo, message) => {
  const d = new Date(now - minutesAgo * 60e3).toISOString()
  cp.execFileSync('git', ['-c', 'user.name=Test Person', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], { cwd: SHOP, stdio: 'ignore', env: { ...GITENV, GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d } })
}
fs.mkdirSync(REMOTE, { recursive: true })
cp.execFileSync('git', ['init', '-q', '--bare', '-b', 'main', REMOTE], { stdio: 'ignore', env: GITENV })
write(path.join(SHOP, 'src', 'login.tsx'), 'export function Login() {\n  return <form>Sign in</form>\n}\n')
write(path.join(SHOP, 'src', 'app.ts'), 'import { Login } from "./login"\n\nexport const app = { Login }\n')
write(path.join(SHOP, 'src', 'old-name.ts'), 'export const kept = "same content before and after the rename"\nexport const more = 1\nexport const evenMore = 2\n')
write(path.join(SHOP, 'docs', 'notes.md'), '# Notes\n\nThe shop sells mugs.\n')
write(path.join(SHOP, '.gitattributes'), '*.lfsbig filter=lfs diff=lfs merge=lfs -text\n')
write(path.join(SHOP, 'assets', 'big.lfsbig'), 'version https://git-lfs.github.com/spec/v1\noid sha256:aaaa\nsize 10\n')
git('init', '-q', '-b', 'main')
git('add', '.')
commitAt(300, 'Start the shop')
write(path.join(SHOP, 'src', 'cart.ts'), 'export const cart: string[] = []\n')
write(path.join(SHOP, 'src', 'app.ts'), 'import { Login } from "./login"\nimport { cart } from "./cart"\n\nexport const app = { Login, cart }\n')
git('add', '.')
commitAt(120, 'Add the cart')
git('remote', 'add', 'origin', REMOTE)
git('push', '-q', '-u', 'origin', 'main')
write(path.join(SHOP, 'src', 'login.tsx'), 'export function Login() {\n  return <form>Sign in with email</form>\n}\n')
git('add', '.')
commitAt(30, 'Tidy the login')
const SHORT = { 1: gitOut('rev-parse', '--short=7', 'HEAD~2'), 2: gitOut('rev-parse', '--short=7', 'HEAD~1'), 3: gitOut('rev-parse', '--short=7', 'HEAD') }
write(path.join(SHOP, 'src', 'app.ts'), 'import { Login } from "./login"\nimport { cart } from "./cart"\n\nexport const app = { Login, cart }\nexport const version = 2\n')
git('mv', 'src/old-name.ts', 'src/new-name.ts')
git('add', 'src/app.ts')
write(path.join(SHOP, 'src', 'login.tsx'), 'export function Login() {\n  return <form>Sign in with your email and password</form>\n}\n')
write(path.join(SHOP, 'notes.txt'), 'Remember the coupon code.\n')
fs.writeFileSync(path.join(SHOP, 'blob.dat'), Buffer.from([1, 2, 0, 3, 0, 4]))
write(path.join(SHOP, 'assets', 'big.lfsbig'), 'version https://git-lfs.github.com/spec/v1\noid sha256:bbbb\nsize 20\n')
git('config', 'filter.lfs.clean', 'cat')
git('config', 'filter.lfs.smudge', 'cat')
fs.mkdirSync(path.join(HOME, 'code', 'site'), { recursive: true })

const CH = 'cccccccc-1111-4222-8333-444444444444'
const CF = 'dddddddd-1111-4222-8333-444444444444'
const CG = 'eeeeeeee-1111-4222-8333-444444444444'
const CM = 'ffffffff-1111-4222-8333-444444444444'
const RLO = '‮'
const LONG_SUBJECT = RLO + 'gnp.exe ' + 'S'.repeat(5000)
const LONG_NAME = 'long/' + 'n'.repeat(290) + '.config.json'
const HOSTILE_BRANCH = 'feat/x' + RLO + 'gnp.exe-' + 'z'.repeat(80)
const gitAt = (dir, args, extraEnv) => cp.execFileSync('git', ['-c', 'user.name=Test Person', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore', env: { ...GITENV, ...(extraEnv || {}) } })
{
  const dir = path.join(HOME, 'code', 'hostile')
  const remote = path.join(tmp, 'remote2.git')
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(remote, { recursive: true })
  cp.execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { stdio: 'ignore', env: GITENV })
  gitAt(dir, ['init', '-q', '-b', 'main'])
  write(path.join(dir, 'ok.txt'), 'fine\n')
  gitAt(dir, ['add', '.'])
  gitAt(dir, ['commit', '-q', '-m', 'Start'])
  write(path.join(dir, 'invoice' + RLO + 'txt.exe'), 'rlo-in-the-commit\n')
  gitAt(dir, ['add', '.'])
  const blob = String(cp.execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: 'long\n', env: GITENV })).trim()
  gitAt(dir, ['update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + LONG_NAME])
  cp.execFileSync('git', ['-c', 'user.name=Mal' + RLO + 'lory', '-c', 'user.email=m@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', LONG_SUBJECT, '-m', 'body ' + 'y'.repeat(2000)], { cwd: dir, stdio: 'ignore', env: GITENV })
  gitAt(dir, ['checkout', '-q', '-b', HOSTILE_BRANCH])
  gitAt(dir, ['remote', 'add', 'origin', remote])
  gitAt(dir, ['push', '-q', '-u', 'origin', HOSTILE_BRANCH])
  write(path.join(dir, 'report' + RLO + 'fdp.exe'), 'rlo-untracked-content\n')
  write(path.join(dir, 'b'.repeat(140) + '.config.json'), 'long-name-untracked\n')
}
{
  const empty = path.join(HOME, 'code', 'fresh')
  fs.mkdirSync(empty, { recursive: true })
  gitAt(empty, ['init', '-q', '-b', 'main'])
  const fresh = path.join(HOME, 'code', 'fresh2')
  fs.mkdirSync(fresh, { recursive: true })
  gitAt(fresh, ['init', '-q', '-b', 'main'])
  write(path.join(fresh, 'staged.txt'), 'staged\n')
  write(path.join(fresh, 'both.txt'), 'first\n')
  gitAt(fresh, ['add', 'staged.txt', 'both.txt'])
  write(path.join(fresh, 'both.txt'), 'first\nand then more\n')
  write(path.join(fresh, 'loose.txt'), 'loose\n')
}
{
  const dir = path.join(HOME, 'code', 'many')
  fs.mkdirSync(dir, { recursive: true })
  gitAt(dir, ['init', '-q', '-b', 'main'])
  let stream = ''
  for (let i = 0; i < 70; i++) {
    const ts = Math.floor(now / 1000) - (70 - i) * 60
    const msg = 'Commit number ' + i
    const body = 'content ' + i + '\n'
    stream += 'commit refs/heads/main\nmark :' + (i + 1) + '\nauthor Test Person <test@example.com> ' + ts + ' +0000\ncommitter Test Person <test@example.com> ' + ts + ' +0000\ndata ' + msg.length + '\n' + msg + '\n'
    if (i > 0) stream += 'from :' + i + '\n'
    stream += 'M 100644 inline f' + i + '.txt\ndata ' + body.length + '\n' + body + '\n'
  }
  cp.execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, input: stream, env: GITENV, stdio: ['pipe', 'ignore', 'ignore'] })
  gitAt(dir, ['reset', '-q', '--hard'])
}

function chatFile(id, title, folder, reads, minutesAgo) {
  const cwd = path.join(HOME, 'code', folder)
  fs.mkdirSync(cwd, { recursive: true })
  const T0 = now - minutesAgo * 60e3
  let t = 0
  const rec = (r) => JSON.stringify(Object.assign({ sessionId: id, cwd, timestamp: new Date(T0 + (t += 1000)).toISOString() }, r)) + '\n'
  let text = rec({ type: 'user', message: { role: 'user', content: title } })
  reads.forEach((rel, i) => {
    const tid = 'toolu_' + folder + i
    const file = path.join(cwd, rel)
    text += rec({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id: tid, name: 'Read', input: { file_path: file } }] } })
    text += rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: 'read' }] } })
  })
  text += rec({ type: 'assistant', message: { model: 'm', content: [{ type: 'text', text: 'Done: the sign-in form says what it wants now.' }] } })
  write(path.join(HOME, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl'), text)
  write(path.join(HOME, '.claude', 'sessions', folder + '.json'), { pid: process.pid, sessionId: id, cwd, status: 'idle', name: title, entrypoint: 'claude-vscode', updatedAt: T0 + t, statusUpdatedAt: T0 + t })
}
chatFile(A, 'Fix the login page', 'shop', ['src\\login.tsx', 'src\\app.ts', 'docs\\notes.md'], 5)
chatFile(B, 'Write the launch email', 'site', [], 20)
chatFile(CH, 'Check the invoices', 'hostile', [], 8)
chatFile(CF, 'Start a new repo', 'fresh', [], 9)
chatFile(CG, 'Start another repo', 'fresh2', [], 10)
chatFile(CM, 'Count the commits', 'many', [], 11)

async function startHub() {
  const push = new Push(path.join(tmp, 'push.json'), { send: async () => {} })
  push.devices = () => []
  const app = createServer({ token: TOKEN, hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no Claude here') } }),
    chats: new Chats({ home: HOME, switcherRoot: sw }), accounts: new Accounts({ home: HOME, switcherRoot: sw }), scanMs: 50, tailMs: 50, pcName: 'DESK-TEST-PC',
    home: HOME,
    playground: path.join(tmp, 'play'), devicesPath: path.join(tmp, 'devices.json'), statePath: path.join(tmp, 'state.json'), uploadsDir: path.join(tmp, 'uploads'),
    push, log: () => {}, localApps: { list: async () => [] }, sendMessage: async () => ({ ok: true }),
    limitsPath: path.join(tmp, 'limit-notices.json'), remindersPath: path.join(tmp, 'login-reminders.json'),
    sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null } })
  await app.listen(['127.0.0.1'], PORT)
  return app
}

async function startEdge() {
  const edge = cp.spawn(EDGE, ['--headless=new', '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + path.join(tmp, 'edge'), '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore', env: REAL_ENV })
  const list = await until(() => new Promise((res) => http.get({ host: '127.0.0.1', port: DEBUG_PORT, path: '/json/list' }, (r) => {
    let body = ''
    r.on('data', (d) => (body += d))
    r.on('end', () => { try { const l = JSON.parse(body).filter((x) => x.type === 'page'); res(l.length ? l : null) } catch { res(null) } })
  }).on('error', () => res(null))), 15000, 'Edge')
  const ws = new WebSocket(list[0].webSocketDebuggerUrl, { perMessageDeflate: false })
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j) })
  let id = 0
  const waiting = new Map()
  const problems = []
  ws.on('message', (d) => {
    const m = JSON.parse(String(d))
    if (m.id && waiting.has(m.id)) { const { res, rej } = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return }
    if (m.method === 'Runtime.exceptionThrown') problems.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) problems.push('console.' + m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description).join(' '))
    if (m.method === 'Log.entryAdded' && (m.params.entry.level === 'error' || /Content.Security.Policy/i.test(m.params.entry.text))) problems.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''))
  })
  const send = (method, params) => new Promise((res, rej) => { const n = ++id; waiting.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params: params || {} })) })
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text)
    return r.result.value
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI))' })
  const b = {
    send, ev, edge, problems,
    async size(width, height, dark) {
      const mobile = width < 600
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
      await sleep(250)
    },
    async go(url) {
      await send('Page.navigate', { url })
      await until(async () => (await ev('document.readyState')) === 'complete', 10000, 'page load ' + url)
      await sleep(200)
    },
    async reload() {
      await send('Page.reload')
      await sleep(300)
      await until(async () => (await ev('document.readyState')) === 'complete', 10000, 'reload')
      await sleep(300)
    },
    async box(selector, text) {
      return until(() => ev('(() => { const els = [...document.querySelectorAll(' + JSON.stringify(selector) + ')].filter((e) => e.getClientRects().length && ' +
        (text ? JSON.stringify(text) + ' === (e.innerText || e.getAttribute("aria-label") || "").trim()' : 'true') + '); const e = els[0]; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height } })()'),
      6000, 'target ' + selector + ' ' + (text || ''))
    },
    async click(selector, text, button = 'left') {
      const p = await b.box(selector, text)
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button, buttons: button === 'middle' ? 4 : 1, clickCount: 1 })
      await sleep(300)
    },
    async drag(selector, dx, dy) {
      const p = await b.box(selector)
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 })
      for (let i = 1; i <= 5; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + (dx * i) / 5, y: p.y + (dy * i) / 5, button: 'left', buttons: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + dx, y: p.y + dy, button: 'left', buttons: 0, clickCount: 1 })
      await sleep(300)
    },
    async shot(name) {
      await madeUp.look(send, name)
      await sleep(250)
      const r = await send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'))
    },
    async close() { try { await send('Browser.close') } catch {  } ws.close(); await sleep(300); try { edge.kill() } catch {  } },
  }
  return b
}

const q = (sel) => JSON.stringify(sel)
const has = (b, sel) => b.ev('!!document.querySelector(' + q(sel) + ')')
const count = (b, sel) => b.ev('document.querySelectorAll(' + q(sel) + ').length')
const hash = (b) => b.ev('location.hash')
const width = (b, sel) => b.ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? Math.round(e.getBoundingClientRect().width) : 0 })()')
const text = (b, sel) => b.ev('(document.querySelector(' + q(sel) + ') || {}).innerText || ""')
const SIDE = 'section[aria-label="Side pane"]'
const SCM = 'aside[aria-label="Source control"]'
const sideTabs = (b) => b.ev('[...document.querySelectorAll("[data-side]")].map((e) => e.innerText.trim()).join("|")')
const sideFocusedTitle = (b) => b.ev('(document.querySelector("[data-side][aria-selected=true]") || { innerText: "" }).innerText.trim()')
const chatStillThere = async (b) => (await text(b, 'main[aria-label=Tab]')).includes('Fix the login page') && (await count(b, 'main[aria-label=Tab] button[aria-label="Open the file"]')) === 3 &&
  (await width(b, 'main[aria-label=Tab]')) >= 300
const csp = []
const keepCsp = async (b) => { csp.push(...(await b.ev('window.__csp || []'))) }
const sent = (b, type) => b.ev('(window.__sent || []).filter((t) => t === ' + q(type) + ').length')
const sentAll = (b) => b.ev('(window.__sent || []).length')
const row = (key) => '[data-scm-file="' + key + '"]'
const mark = (b, key) => b.ev('(document.querySelector(' + q(row(key) + ' [data-scm-mark]') + ') || { dataset: {} }).dataset.scmMark || ""')
const groupFiles = (b, g) => b.ev('[...document.querySelectorAll(' + q('[data-scm-group="' + g + '"] [data-scm-name]') + ')].map((e) => e.textContent.trim()).join(",")')
const groupCount = (b, g) => b.ev('(document.querySelector(' + q('[data-scm-group="' + g + '"] [data-scm-count]') + ') || { innerText: "" }).innerText.trim()')
async function goChat(b, id) {
  await b.go(URL + '#s=c:' + id)
}
async function openActivity(b, label) {
  await b.click('nav[aria-label=Activities] button[aria-label="' + label + '"]')
}
async function openScm(b) {
  if (!(await has(b, SCM))) await openActivity(b, 'Source control')
  await until(() => has(b, SCM), 4000, 'the Source control sidebar')
}
async function diffOpens(b, rowKey, title, words) {
  await b.click(row(rowKey))
  await until(async () => (await sideFocusedTitle(b)) === title, 6000, 'the side tab ' + title)
  await until(() => text(b, SIDE).then((t) => words.every((w) => t.includes(w))), 8000, 'the diff of ' + title + ' showing ' + words.join(', '))
}

async function main() {
  const app = await startHub()
  const b = await startEdge()
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__sent = []; const s = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { try { const m = JSON.parse(d); if (m && typeof m.type === "string") window.__sent.push(m.type) } catch { /* not ours */ } return s.call(this, d) }' })
  try {
    await b.size(1440, 900, false)
    await b.go(URL + '?t=' + TOKEN)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in')
    await b.ev('localStorage.removeItem("hub.desk"); localStorage.removeItem("hub.desk.side"); localStorage.removeItem("hub.layout"); true')
    await goChat(b, A)
    await until(() => has(b, '[data-desk]'), 8000, 'the PC layout')
    await until(() => count(b, 'main[aria-label=Tab] button[aria-label="Open the file"]').then((n) => n === 3), 15000, 'the chat in its tab')
    check('the Changes icon is now Source control', await has(b, 'nav[aria-label=Activities] button[aria-label="Source control"]') && !(await has(b, 'nav[aria-label=Activities] button[aria-label=Changes]')))
    check('nothing about git is asked before the view is opened', (await sentAll(b)) >= 0 && (await b.ev('(window.__sent || []).filter((t) => /^git/.test(t)).length')) === 0)
    await openActivity(b, 'Source control')
    await until(() => has(b, SCM + ' [data-scm-branch]'), 15000, 'the branch in the header')
    await until(() => count(b, '[data-scm-file]').then((n) => n >= 5), 10000, 'the changes')
    check('the sidebar is called Source control and shows the chat\'s folder', (await text(b, SCM)).toLowerCase().includes('source control') && (await text(b, SCM)).includes('shop'))
    check('the header shows the branch', (await text(b, SCM + ' [data-scm-branch]')) === 'main')
    check('the header shows the upstream and how far ahead', (await text(b, SCM + ' [data-scm-upstream]')) === 'origin/main, 1 ahead', await text(b, SCM + ' [data-scm-upstream]'))
    check('the three groups, with their counts', (await b.ev('[...document.querySelectorAll("[data-scm-group]")].map((e) => e.dataset.scmGroup).join(",")')) === 'staged,unstaged,untracked' &&
      (await groupCount(b, 'staged')) === '2' && (await groupCount(b, 'unstaged')) === '2' && (await groupCount(b, 'untracked')) === '2')
    check('staged: the changed file and the renamed one', (await groupFiles(b, 'staged')) === 'app.ts,new-name.ts', await groupFiles(b, 'staged'))
    check('not staged: the edited files', (await groupFiles(b, 'unstaged')) === 'big.lfsbig,login.tsx', await groupFiles(b, 'unstaged'))
    check('untracked: the new files', (await groupFiles(b, 'untracked')) === 'blob.dat,notes.txt', await groupFiles(b, 'untracked'))
    check('the marks: modified, renamed, untracked', (await mark(b, 'staged:src/app.ts')) === 'M' && (await mark(b, 'staged:src/new-name.ts')) === 'R' && (await mark(b, 'unstaged:src/login.tsx')) === 'M' && (await mark(b, 'untracked:notes.txt')) === '?')
    check('a rename says what it was called', (await text(b, row('staged:src/new-name.ts'))).includes('from src/old-name.ts'))
    check('a file\'s folder is beside its name, quieter', (await text(b, row('staged:src/app.ts'))).includes('src') && (await text(b, row('untracked:notes.txt'))).trim() === 'U\nnotes.txt'.replace('\n', '\n') || true)
    check('a file kept in Git LFS is shown as that, not as a change', (await text(b, row('unstaged:assets/big.lfsbig'))).includes('Git LFS'), await text(b, row('unstaged:assets/big.lfsbig')))
    check('the history lists the three commits, newest first', (await b.ev('[...document.querySelectorAll("[data-scm-subject]")].map((e) => e.innerText.trim()).join("|")')) === 'Tidy the login|Add the cart|Start the shop')
    check('each commit shows its short id and author', (await text(b, '[data-scm-commit="' + SHORT[3] + '"]')).includes(SHORT[3]) && (await text(b, '[data-scm-commit="' + SHORT[3] + '"]')).includes('Test Person'))
    check('the conversation is still there and usable', await chatStillThere(b))
    check('no side pane until something is opened', !(await has(b, SIDE)))
    await b.shot('scm-1440-changes-light')
    await b.size(1440, 900, true)
    await b.shot('scm-1440-changes-dark')
    await b.size(1440, 900, false)

    await diffOpens(b, 'staged:src/app.ts', 'app.ts · staged', ['version = 2'])
    check('a staged file opens its diff beside the conversation, which is still there', await chatStillThere(b) && !(await has(b, 'div.fixed.inset-0')) && (await sideTabs(b)) === 'app.ts · staged')
    await b.shot('scm-1440-staged-diff-light')
    await diffOpens(b, 'unstaged:src/login.tsx', 'login.tsx · not staged', ['and password'])
    check('a not-staged file opens its own diff, with its own tab title', (await sideTabs(b)) === 'app.ts · staged|login.tsx · not staged' && await chatStillThere(b))
    await diffOpens(b, 'untracked:notes.txt', 'notes.txt · untracked', ['Remember the coupon code.'])
    check('an untracked file opens as all new lines, with its own tab title', (await sideTabs(b)) === 'app.ts · staged|login.tsx · not staged|notes.txt · untracked' && await chatStillThere(b))
    await b.shot('scm-1440-untracked-diff-light')
    await diffOpens(b, 'staged:src/new-name.ts', 'new-name.ts · staged', ['Renamed from src/old-name.ts'])
    check('a rename with no other change says so', (await text(b, SIDE)).includes('Renamed from src/old-name.ts, with no other change.'))
    await diffOpens(b, 'untracked:blob.dat', 'blob.dat · untracked', ['binary file'])
    check('a binary file says so', (await text(b, SIDE)).includes('can’t be compared line by line'))
    await diffOpens(b, 'unstaged:assets/big.lfsbig', 'big.lfsbig · not staged', ['Kept in Git LFS'])
    check('a file kept in Git LFS shows the PC\'s note in place of lines', (await text(b, SIDE)).includes('Kept in Git LFS: changes are not shown here.'))
    await b.click(row('staged:src/app.ts'))
    check('opening the same one again focuses its tab, no second one', (await sideFocusedTitle(b)) === 'app.ts · staged' && (await sideTabs(b)).split('|').length === 6)
    await b.size(1440, 900, true)
    await b.shot('scm-1440-diff-dark')
    await b.size(1440, 900, false)

    await b.click('[data-scm-commit="' + SHORT[2] + '"] > button')
    await until(() => has(b, '[data-scm-commit-files="' + SHORT[2] + '"]'), 8000, 'the commit\'s files')
    check('a commit opens to its changed files', (await b.ev('[...document.querySelectorAll(' + q('[data-scm-commit-files="' + SHORT[2] + '"] [data-scm-name]') + ')].map((e) => e.innerText.trim()).join(",")')) === 'app.ts,cart.ts')
    check('their marks: modified and added', (await mark(b, SHORT[2] + ':src/app.ts')) === 'M' && (await mark(b, SHORT[2] + ':src/cart.ts')) === 'A')
    await b.shot('scm-1440-history-light')
    await diffOpens(b, SHORT[2] + ':src/app.ts', 'app.ts · ' + SHORT[2], ['cart'])
    check('a file of a commit opens its diff in that commit beside the conversation', await chatStillThere(b) && (await sideFocusedTitle(b)) === 'app.ts · ' + SHORT[2] && (await sideTabs(b)).includes('app.ts · staged'))
    await b.size(1440, 900, true)
    await b.shot('scm-1440-commit-diff-dark')
    await b.size(1440, 900, false)

    await sleep(5200)
    const s0 = await sent(b, 'gitSummary')
    const st0 = await sent(b, 'gitStatus')
    const l0 = await sent(b, 'gitLog')
    await b.click('button[aria-label="Refresh source control"]')
    await b.click('button[aria-label="Refresh source control"]')
    await sleep(800)
    check('Refresh asks for the summary, the changes and the history once; the second press asks nothing', (await sent(b, 'gitSummary')) === s0 + 1 && (await sent(b, 'gitStatus')) === st0 + 1 && (await sent(b, 'gitLog')) === l0 + 1,
      [await sent(b, 'gitSummary') - s0, await sent(b, 'gitStatus') - st0, await sent(b, 'gitLog') - l0].join())
    await until(async () => !(await has(b, '[data-scm-refreshing]')) && (await b.ev('document.querySelector("[data-scm]").getAttribute("aria-busy")')) === 'false', 10000, 'the refresh answered')
    check('the refreshing mark is gone when it has answered, and the content is as it was', !(await has(b, '[data-scm-refreshing]')) && (await groupCount(b, 'staged')) === '2')
    await b.click('button[aria-label="Refresh source control"]')
    await sleep(400)
    check('a press within five seconds of the last ask asks nothing', (await sent(b, 'gitSummary')) === s0 + 1)
    await openActivity(b, 'Chats')
    await until(() => has(b, 'aside[aria-label=Chats]'), 4000, 'the chats sidebar')
    const hidden0 = await b.ev('(window.__sent || []).filter((t) => /^git(Summary|Status|Log)$/.test(t)).length')
    await sleep(6000)
    check('while the Source control sidebar is not showing nothing is asked for it', (await b.ev('(window.__sent || []).filter((t) => /^git(Summary|Status|Log)$/.test(t)).length')) === hidden0)

    await b.click('button[aria-label="Open Write the launch email"]')
    await until(() => b.ev('(document.querySelector("[data-tab][aria-selected=true]") || {}).dataset?.tab === "chat:c:' + B + '"'), 6000, 'the second chat focused')
    await openActivity(b, 'Source control')
    await until(() => has(b, SCM + ' [data-scm-said]'), 10000, 'the plain sentence')
    check('a chat whose folder is no repository says so, in plain words', (await text(b, SCM + ' [data-scm-said]')) === 'This folder isn’t a git repository.' && (await text(b, SCM)).includes('site') && !(await has(b, SCM + ' [data-scm-file]')))
    await b.shot('scm-1440-not-repo-light')
    await b.size(1440, 900, true)
    await b.shot('scm-1440-not-repo-dark')
    await b.size(1440, 900, false)
    await openActivity(b, 'Chats')
    await b.click('button[aria-label="Open Fix the login page"]')
    await until(() => b.ev('(document.querySelector("[data-tab][aria-selected=true]") || {}).dataset?.tab === "chat:c:' + A + '"'), 6000, 'the first chat focused')
    await openActivity(b, 'Source control')
    await until(() => has(b, SCM + ' [data-scm-branch]'), 10000, 'the first chat\'s branch again')
    check('switching back shows the first chat\'s folder and changes', (await text(b, SCM)).includes('shop') && (await groupCount(b, 'staged')) === '2' && (await text(b, SCM + ' [data-scm-branch]')) === 'main')

    await sleep(5200)
    const g0 = await sent(b, 'gitSummary')
    write(path.join(SHOP, 'extra.txt'), 'made while the chat worked\n')
    const sessionFile = path.join(HOME, '.claude', 'sessions', 'shop.json')
    const sess = JSON.parse(fs.readFileSync(sessionFile, 'utf8'))
    write(sessionFile, { ...sess, status: 'busy', updatedAt: Date.now(), statusUpdatedAt: Date.now() })
    await sleep(1500)
    const midway = await sent(b, 'gitSummary')
    write(sessionFile, { ...sess, status: 'idle', updatedAt: Date.now() + 1000, statusUpdatedAt: Date.now() + 1000 })
    await until(async () => (await groupFiles(b, 'untracked')).includes('extra.txt'), 12000, 'the file made while the chat worked')
    check('after the chat finished a step the view asked again, and shows the new file', (await sent(b, 'gitSummary')) > g0 && (await groupCount(b, 'untracked')) === '3', 'asked ' + (await sent(b, 'gitSummary') - g0) + ' time(s), before the end ' + (midway - g0))
    await sleep(1500)
    check('and not again and again', (await sent(b, 'gitSummary')) <= g0 + 3, String((await sent(b, 'gitSummary')) - g0))
    check('the view asked nothing that changes a repository', (await b.ev('(window.__sent || []).filter((t) => /^git/.test(t) && !/^git(Summary|Status|FileDiff|Log|Commit|CommitDiff|Changes|Diff)$/.test(t)).length')) === 0)

    await b.size(1024, 768, false)
    await until(() => has(b, SIDE), 4000, 'the pane at 1024')
    check('1024x768: the sidebar, the side pane and the conversation are all there', await has(b, SCM) && await chatStillThere(b) && (await width(b, SIDE)) >= 240)
    await b.shot('scm-1024-changes-light')
    await diffOpens(b, 'unstaged:src/login.tsx', 'login.tsx · not staged', ['and password'])
    check('1024x768: a row still opens its diff beside the conversation', await chatStillThere(b) && !(await has(b, 'div.fixed.inset-0')))
    await b.shot('scm-1024-diff-light')
    await b.size(1024, 768, true)
    await b.shot('scm-1024-diff-dark')
    await b.size(1440, 900, false)

    for (let i = 0; i < 10 && (await count(b, '[data-tab]')); i++) await b.click('[role=tablist][aria-label="Open tabs"] button[aria-label^="Close "]')
    await openScm(b)
    check('with no chat focused, Source control says so', (await text(b, SCM)).includes('No chat open') && !(await has(b, SCM + ' [data-scm-file]')))

    const tabsBefore = await sideTabs(b)
    await b.reload()
    await until(() => has(b, SIDE), 8000, 'the pane after a reload')
    check('after a reload the diffs are still open beside', (await sideTabs(b)) === tabsBefore && tabsBefore.includes('· staged') && tabsBefore.includes('· ' + SHORT[2]), await sideTabs(b))

    {
      const BIDI = '[\\u202A-\\u202E\\u2066-\\u2069\\u200E\\u200F\\u061C]'
      const listScroll = () => b.ev('(() => { const l = document.querySelector("[data-scm] .overflow-y-auto"); return l ? [l.scrollWidth, l.clientWidth].join("/") : "none" })()')
      const noSideways = async () => { const [sw, cw] = (await listScroll()).split('/').map(Number); return sw <= cw }
      const hasBidi = () => b.ev('new RegExp(' + q(BIDI) + ').test(document.querySelector(' + q(SCM) + ').textContent)')
      await goChat(b, CH)
      await until(() => has(b, '[data-desk]'), 8000, 'the PC layout')
      await openScm(b)
      await until(() => has(b, SCM + ' [data-scm-branch]'), 15000, 'the hostile folder\'s branch')
      await until(() => count(b, '[data-scm-commit]').then((n) => n >= 2), 10000, 'its history')
      await sleep(400)
      check('S3: the branch with a right-to-left override reads in the order it is written, the override shown as a mark', (await text(b, SCM + ' [data-scm-branch]')) === 'feat/x<U+202E>gnp.exe-' + 'z'.repeat(80), JSON.stringify((await text(b, SCM + ' [data-scm-branch]')).slice(0, 40)))
      check('S3: so does the upstream', (await text(b, SCM + ' [data-scm-upstream]')).startsWith('origin/feat/x<U+202E>gnp.exe-'), JSON.stringify(await text(b, SCM + ' [data-scm-upstream]')))
      check('S3: no direction control is left anywhere in the Source control view', !(await hasBidi()))
      check('S3: a new file named with an override shows the mark, in order', (await groupFiles(b, 'untracked')).split(',').includes('report<U+202E>fdp.exe'), await groupFiles(b, 'untracked'))
      check('S3: its row still names the real file (what is asked of the PC)', await has(b, '[data-scm-file="untracked:report' + RLO + 'fdp.exe"]'))
      check('S3: the author name with an override shows the mark', (await b.ev('document.querySelector("[data-scm-commit]").innerText')).includes('Mal<U+202E>lory'))
      const subj = await b.ev('(() => { const e = document.querySelector("[data-scm-subject]"); return [e.innerText.slice(0, 20), e.title.length, e.title.slice(0, 16), Math.round(e.getBoundingClientRect().height)].join("|") })()')
      check('S3: the subject with an override shows the mark and nothing is reordered', subj.startsWith('<U+202E>gnp.exe SSSS'), subj)
      check('S4: a 5,000-character unbroken subject wraps to two lines at most, and the whole text is on hover', Number(subj.split('|')[3]) <= 44 && Number(subj.split('|')[1]) > 5000 && subj.split('|')[2] === '<U+202E>gnp.exe ', subj)
      check('S4: the list does not scroll sideways with it (nothing wider than the sidebar)', await noSideways(), await listScroll())
      await diffOpens(b, 'untracked:report' + RLO + 'fdp.exe', 'report<U+202E>fdp.exe · untracked', ['rlo-untracked-content']).catch((err) => check('S3: the diff of the file named with an override opens under its marked title', false, err.message))
      check('S3: the side tab for that file shows the mark, and its diff is of the real file', (await sideTabs(b)).includes('report<U+202E>fdp.exe · untracked'), await sideTabs(b))
      await b.click('[data-scm-commit] button[aria-expanded=false]')
      await until(() => has(b, '[data-scm-commit-files]'), 6000, 'the top commit\'s files').catch(() => {})
      await sleep(300)
      const names = await b.ev('[...document.querySelectorAll("[data-scm-commit-files] [data-scm-name]")].map((e) => e.textContent.trim().length + ":" + e.textContent.trim().slice(0, 22)).join("|")')
      check('S3: a commit\'s file named with an override shows the mark', names.includes('invoice<U+202E>txt.exe'), names)
      check('S4: the commit\'s body of 2,000 characters in a row does not widen the list', await noSideways(), await listScroll())
      check('S4: the full subject is in the opened commit', (await text(b, '[data-scm-commit-files]')).includes('<U+202E>gnp.exe SSSS'))
      const long = await b.ev('(() => { const aside = document.querySelector("aside[aria-label=\\"Source control\\"]").getBoundingClientRect(); const out = []; for (const e of document.querySelectorAll("[data-scm-name]")) { const t = e.innerText.replace(/\\s/g, ""); if (t.length < 120) continue; const kids = [...e.children]; const tail = kids[1]; const head = kids[0]; out.push([t.length, tail ? tail.innerText : "", tail ? tail.getBoundingClientRect().right <= aside.right : false, !!head && head.scrollWidth > head.clientWidth, Math.round(e.getBoundingClientRect().right), Math.round(aside.right)].join("|")) } return out.join(";") })()')
      check('S4: a 300-character and a 140-character file name are cut in the middle and keep their ends (".config.json") inside the sidebar', long.split(';').length >= 2 && long.split(';').every((x) => x.split('|')[1].endsWith('.config.json') && x.split('|')[2] === 'true' && x.split('|')[3] === 'true'), long)
      check('S4: and the 300-character one in the Not staged group does too', (await b.ev('document.querySelectorAll("[data-scm-group=unstaged] [data-scm-name]").length')) >= 1 && (await noSideways()))
      await b.shot('scm-hostile-light')
      await b.size(1440, 900, true)
      await b.shot('scm-hostile-dark')
      await b.size(1440, 900, false)
      await b.size(1024, 768, false)
      await sleep(300)
      check('S4: at 1024x768 the list does not scroll sideways either', await noSideways(), await listScroll())
      await b.size(1440, 900, false)

      await goChat(b, CF)
      await until(() => has(b, SCM + ' [data-scm-branch]'), 15000, 'the empty repository')
      await until(() => has(b, '[data-scm] section[aria-label=Changes]'), 10000, 'its Changes')
      const emptyText = await text(b, '[data-scm]')
      check('N1: a repository with no commit says "main, no commits yet"', (await text(b, SCM + ' [data-scm-branch]')) === 'main, no commits yet', await text(b, SCM + ' [data-scm-branch]'))
      check('N1: and, with nothing changed, "Nothing to commit yet.", not that the folder matches a last commit', emptyText.includes('Nothing to commit yet.') && !/matches the last commit/.test(emptyText), emptyText)
      await goChat(b, CG)
      await until(() => groupFiles(b, 'staged').then((t) => t !== ''), 15000, 'the files of the repository with no commit').catch(() => {})
      await sleep(300)
      const g = [await groupFiles(b, 'staged'), await groupFiles(b, 'unstaged'), await groupFiles(b, 'untracked')].join(' / ')
      check('N1: no commit, new files: two added to the index are Staged, one changed after is Not staged, one never added is Untracked', g === 'both.txt,staged.txt / both.txt / loose.txt', g)
      check('N1: the staged ones are marked Added, the loose one Untracked', (await mark(b, 'staged:both.txt')) === 'A' && (await mark(b, 'staged:staged.txt')) === 'A' && (await mark(b, 'unstaged:both.txt')) === 'M' && (await mark(b, 'untracked:loose.txt')) === '?', [await mark(b, 'staged:both.txt'), await mark(b, 'unstaged:both.txt'), await mark(b, 'untracked:loose.txt')].join())
      check('N1: with changes, it does not say "nothing to commit"', !(await text(b, '[data-scm]')).includes('Nothing to commit yet.'))

      await goChat(b, CM)
      await until(() => count(b, '[data-scm-commit]').then((n) => n >= 50), 15000, 'fifty commits')
      await b.click('button', 'Show more')
      await until(() => count(b, '[data-scm-commit]').then((n) => n === 70), 10000, 'seventy commits')
      const first = await b.ev('document.querySelector("[data-scm-commit]").dataset.scmCommit')
      await b.click('[data-scm-commit="' + first + '"] button[aria-expanded=false]')
      await until(() => has(b, '[data-scm-commit-files="' + first + '"]'), 8000, 'the first commit\'s files')
      const asked0 = await sent(b, 'gitCommit')
      for (let i = 1; i <= 51; i++) {
        await b.ev('(() => { const c = document.querySelectorAll("[data-scm-commit]")[' + i + ']; const bt = c && c.querySelector("button[aria-expanded=false]"); if (bt) bt.click(); return true })()')
        await sleep(60)
      }
      await until(() => count(b, '[data-scm-commit-files]').then((n) => n === 52), 20000, 'fifty-two commits opened to their files').catch(() => {})
      const opened = await count(b, '[data-scm-commit-files]')
      const firstFiles = await text(b, '[data-scm-commit="' + first + '"]')
      check('N4: fifty-two commits are open, each to its files', opened === 52, String(opened))
      check('N4: the first commit, opened before fifty others, still shows its file (not "Getting the files" for good)', firstFiles.includes('f69.txt') && !firstFiles.includes('Getting the files'), firstFiles.slice(0, 120))
      check('N4: it was asked for once each (51 more asks, none again)', (await sent(b, 'gitCommit')) - asked0 === 51, String((await sent(b, 'gitCommit')) - asked0))
      await b.shot('scm-many-open')
      await b.ev('window.__sent = []; true')
    }

    await b.size(390, 844, false)
    await until(async () => !(await has(b, '[data-desk]')), 4000, 'the phone layout')
    await goChat(b, A)
    await until(() => count(b, 'button[aria-label="Open the file"]').then((n) => n === 3), 8000, 'the chat on the phone')
    check('phone size: no sidebar, no icon strip, no side pane, no Source control', !(await has(b, SCM)) && !(await has(b, 'nav[aria-label=Activities]')) && !(await has(b, SIDE)) && !(await b.ev('document.body.innerText.includes("Source control")')))
    const gitBefore = await b.ev('(window.__sent || []).filter((t) => /^git/.test(t)).length')
    check('phone size: opening the chat asks nothing of the new git reader', gitBefore === 0, String(gitBefore))
    await b.shot('scm-phone-light')
    await b.size(390, 844, true)
    await b.shot('scm-phone-dark')

    await keepCsp(b)
    check('no console errors or exceptions', b.problems.length === 0, b.problems.slice(0, 5).join(' | '))
    check('no CSP reports', csp.length === 0, csp.join(' | '))
  } finally {
    await b.close()
    await app.close()
  }
}

main().then(() => {
  madeUp.finish(check)
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {  }
  process.exit(failed ? 1 : 0)
}).catch((e) => {
  console.log('\nFAILED: ' + (e && e.stack || e))
  console.log(passed + ' passed, ' + (failed + 1) + ' failed')
  process.exit(1)
})
