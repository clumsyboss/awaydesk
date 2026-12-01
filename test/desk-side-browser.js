const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-desk-side-'))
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

const PORT = Number(process.env.PORT) || 9472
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
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const SHOP = path.join(HOME, 'code', 'shop')
write(path.join(SHOP, 'src', 'login.tsx'), 'export function Login() {\n  return <form>Sign in</form>\n}\n')
write(path.join(SHOP, 'src', 'app.ts'), 'import { Login } from "./login"\n\nexport const app = { Login }\n')
fs.mkdirSync(path.join(SHOP, 'docs'), { recursive: true })
fs.writeFileSync(path.join(SHOP, 'docs', 'shot.png'), PNG)
const git = (...args) => cp.execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: SHOP, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig') } })
git('init', '-q')
git('add', '.')
git('commit', '-q', '-m', 'First')
write(path.join(SHOP, 'src', 'login.tsx'), 'export function Login() {\n  return <form>Sign in with your email</form>\n}\n')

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
chatFile(A, 'Fix the login page', 'shop', ['src\\login.tsx', 'src\\app.ts', 'docs\\shot.png'], 5)
chatFile(B, 'Write the launch email', 'site', [], 20)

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
const focusedTab = (b) => b.ev('(document.querySelector("[data-tab][aria-selected=true]") || {}).dataset?.tab || ""')
const width = (b, sel) => b.ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? Math.round(e.getBoundingClientRect().width) : 0 })()')

const SIDE = 'section[aria-label="Side pane"]'
const sideTabs = (b) => b.ev('[...document.querySelectorAll("[data-side]")].map((e) => e.dataset.side).join("|")')
const sideFocused = (b) => b.ev('(document.querySelector("[data-side][aria-selected=true]") || {}).dataset?.side || ""')
const sideHeading = (b) => b.ev('(document.querySelector(' + q(SIDE + ' h1') + ') || document.querySelector(' + q(SIDE + ' [data-viewer] p') + ') || {}).innerText || ""')
const text = (b, sel) => b.ev('(document.querySelector(' + q(sel) + ') || {}).innerText || ""')
const chatStillThere = async (b) => (await text(b, 'main[aria-label=Tab]')).includes('Fix the login page') && (await count(b, 'main[aria-label=Tab] button[aria-label="Open the file"]')) === 3 &&
  (await width(b, 'main[aria-label=Tab]')) >= 300
async function clickAt(b, p) {
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 })
  await sleep(300)
}
async function clickNth(b, sel, n) {
  const p = await until(() => b.ev('(() => { const e = [...document.querySelectorAll(' + q(sel) + ')].filter((e) => e.getClientRects().length)[' + n + ']; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()'), 6000, sel + ' #' + n)
  await clickAt(b, p)
}
async function clickRow(b, scope, name) {
  const p = await until(() => b.ev('(() => { const e = [...document.querySelectorAll(' + q(scope + ' button') + ')].find((e) => e.getClientRects().length && (e.querySelector("[data-slot=item-title]") || {}).innerText === ' + q(name) + '); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()'), 8000, 'row ' + name)
  await clickAt(b, p)
}
const hasRow = (b, scope, name) => b.ev('[...document.querySelectorAll(' + q(scope + ' [data-slot=item-title]') + ')].some((e) => e.innerText === ' + q(name) + ')')
async function typeIn(b, sel, words) {
  await b.click(sel)
  await b.send('Input.insertText', { text: words })
  await sleep(100)
  for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) })
  await sleep(300)
}
const csp = []
const keepCsp = async (b) => { csp.push(...(await b.ev('window.__csp || []'))) }

async function main() {
  const app = await startHub()
  const b = await startEdge()
  try {
    await b.size(390, 844, false)
    await b.go(URL + '?t=' + TOKEN)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in')
    await b.ev('localStorage.removeItem("hub.desk"); localStorage.removeItem("hub.desk.side"); localStorage.removeItem("hub.layout"); true')
    await b.go(URL)
    await until(() => b.ev('document.body.innerText.includes("Fix the login page")'), 15000, 'the chats')
    await b.click('button[aria-label="Open Fix the login page"]')
    await until(() => count(b, 'button[aria-label="Open the file"]').then((n) => n === 3), 8000, 'the chat\'s steps')
    await clickNth(b, 'button[aria-label="Open the file"]', 0)
    await until(() => text(b, 'div.fixed.inset-0 h1').then((t) => t === 'login.tsx'), 8000, 'the phone\'s file layer')
    check('phone size: a file from a chat step opens full-screen over the chat, with Back, as before', !(await has(b, '[data-desk]')) && (await hash(b)).includes('&o=file') &&
      await has(b, 'div.fixed.inset-0 header button[aria-label=Back]') && (await b.ev('document.querySelector("div.fixed.inset-0").getBoundingClientRect().width')) === 390)
    await b.shot('side-phone-file-light')
    await b.click('div.fixed.inset-0 header button[aria-label=Back]')
    await until(async () => !(await has(b, 'div.fixed.inset-0 h1')), 4000, 'the layer closed')
    check('phone size: Back closes it and the chat is there', (await hash(b)).endsWith('#s=c:' + A) && await has(b, 'button[aria-label="Open the file"]'), await hash(b))

    await b.size(1440, 900, false)
    await until(() => has(b, '[data-desk]'), 4000, 'the PC layout')
    await until(() => count(b, 'main[aria-label=Tab] button[aria-label="Open the file"]').then((n) => n === 3), 8000, 'the chat in its tab')
    check('1440x900: no side pane while nothing is open beside', !(await has(b, SIDE)))
    check('the icon strip has Files, Source control and Search after Chats', (await b.ev('[...document.querySelectorAll("nav[aria-label=Activities] button")].slice(0, 4).map((e) => e.getAttribute("aria-label")).join(",")')) === 'Hide the chats,Files,Source control,Search')
    await clickNth(b, 'main[aria-label=Tab] button[aria-label="Open the file"]', 0)
    await until(() => sideHeading(b).then((t) => t === 'login.tsx'), 8000, 'login.tsx beside')
    check('a file from a chat step opens in the side pane, beside the conversation, which is still there', await chatStillThere(b) && !(await has(b, 'div.fixed.inset-0')) && !(await hash(b)).includes('&v='))
    check('the file shows its text in the pane', (await text(b, SIDE)).includes('Sign in with your email'))
    await clickNth(b, 'main[aria-label=Tab] button[aria-label="Open the file"]', 1)
    await until(() => sideHeading(b).then((t) => t === 'app.ts'), 8000, 'app.ts beside')
    let tabs = (await sideTabs(b)).split('|')
    check('a second file is a second side tab, focused', tabs.length === 2 && (await sideFocused(b)).endsWith('app.ts'))
    await clickNth(b, 'main[aria-label=Tab] button[aria-label="Open the file"]', 0)
    await until(() => sideHeading(b).then((t) => t === 'login.tsx'), 6000, 'login.tsx again')
    check('opening the first again focuses its tab, no third one', (await sideTabs(b)).split('|').length === 2 && (await sideFocused(b)).endsWith('login.tsx'))
    await b.click('[data-side$="app.ts"]')
    check('a side tab click focuses it', (await sideFocused(b)).endsWith('app.ts') && (await sideHeading(b)) === 'app.ts')
    await b.shot('side-1440-two-files-light')
    await b.click('button[aria-label="Close app.ts"]')
    check('its X closes it, and the other one shows', (await sideTabs(b)).split('|').length === 1 && (await sideHeading(b)) === 'login.tsx')
    await clickNth(b, 'main[aria-label=Tab] button[aria-label="Open the file"]', 2)
    await until(() => has(b, SIDE + ' [data-viewer] img'), 8000, 'the picture beside')
    check('a picture opens in the viewer in the side pane, not over the window', !(await has(b, '[role=dialog]')) && await chatStillThere(b) && (await sideTabs(b)).split('|').length === 2 &&
      (await sideFocused(b)).startsWith('viewer:'))
    await b.size(1440, 900, true)
    await b.shot('side-1440-viewer-dark')
    await b.size(1440, 900, false)

    await b.click('nav[aria-label=Activities] button[aria-label="Source control"]')
    await until(() => has(b, 'aside[aria-label="Source control"]'), 4000, 'the Changes sidebar')
    await until(() => b.ev('[...document.querySelectorAll("aside[aria-label=\\"Source control\\"] [data-scm-name]")].some((e) => e.innerText === "login.tsx")'), 10000, 'the change in Source control')
    check('Changes shows what changed in the focused chat\'s folder', (await text(b, 'aside[aria-label="Source control"]')).includes('shop') && !(await has(b, 'aside[aria-label=Chats]')))
    await b.click('aside[aria-label="Source control"] [data-scm-file="unstaged:src/login.tsx"]')
    await until(() => sideFocused(b).then((t) => t.startsWith('gitdiff:')), 6000, 'the diff beside')
    await until(() => text(b, SIDE).then((t) => t.includes('Sign in with your email')), 8000, 'the diff\'s lines')
    check('a row of Changes opens its diff in the side pane, with the chat still there', await chatStillThere(b) && (await sideTabs(b)).split('|').length === 3)
    await b.shot('side-1440-changes-light')
    await b.size(1440, 900, true)
    await b.shot('side-1440-changes-dark')
    await b.size(1440, 900, false)

    await b.click('nav[aria-label=Activities] button[aria-label=Files]')
    await until(() => has(b, 'aside[aria-label=Files]'), 4000, 'the Files sidebar')
    await until(() => hasRow(b, 'aside[aria-label=Files]', 'src'), 10000, 'the chat\'s folder')
    check('Files shows the focused chat\'s folder', await hasRow(b, 'aside[aria-label=Files]', 'docs') && (await text(b, 'aside[aria-label=Files]')).includes('shop'))
    await clickRow(b, 'aside[aria-label=Files]', 'src')
    await until(() => hasRow(b, 'aside[aria-label=Files]', 'app.ts'), 8000, 'the src folder')
    await clickRow(b, 'aside[aria-label=Files]', 'app.ts')
    await until(() => sideHeading(b).then((t) => t === 'app.ts'), 8000, 'app.ts from Files')
    check('a folder opens in the sidebar and a file from it in the side pane', (await sideTabs(b)).split('|').length === 4 && await chatStillThere(b))
    await b.click('aside[aria-label=Files] [role=tab]', 'Recent')
    await until(() => hasRow(b, 'aside[aria-label=Files]', 'shot.png'), 6000, 'the recent files')
    check('Recent lists the files Claude touched in the chat', await hasRow(b, 'aside[aria-label=Files]', 'login.tsx') && await hasRow(b, 'aside[aria-label=Files]', 'app.ts'))
    await b.click('aside[aria-label=Files] [role=tab]', 'Folder')
    await until(() => hasRow(b, 'aside[aria-label=Files]', 'login.tsx'), 6000, 'back in src')
    check('the Folder tab comes back to the folder it was in', await hasRow(b, 'aside[aria-label=Files]', 'app.ts') && !(await hasRow(b, 'aside[aria-label=Files]', 'docs')))
    await b.shot('side-1440-files-light')
    await b.size(1440, 900, true)
    await b.shot('side-1440-files-dark')
    await b.size(1440, 900, false)

    const w0 = await width(b, SIDE)
    await b.drag('[role=separator][aria-label="Side pane width"]', -120, 0)
    const w1 = await width(b, SIDE)
    check('dragging its edge widens the side pane', Math.abs(w1 - w0 - 120) <= 4 && await chatStillThere(b), w0 + ' -> ' + w1)
    await b.click('button[aria-label="Hide the side pane"]')
    check('it folds to a strip that says how many are open', !(await has(b, SIDE)) && await has(b, 'button[aria-label="Show the side pane (4 open)"]'))
    await keepCsp(b)
    await b.reload()
    await until(() => count(b, 'main[aria-label=Tab] button[aria-label="Open the file"]').then((n) => n === 3), 10000, 'the chat after a reload')
    check('a reload comes back to the focused chat, with the pane still folded', (await focusedTab(b)) === 'chat:c:' + A && !(await has(b, SIDE)) && await has(b, 'button[aria-label^="Show the side pane ("]'))
    await b.click('button[aria-label^="Show the side pane ("]')
    await until(() => has(b, SIDE), 4000, 'the pane again')
    tabs = (await sideTabs(b)).split('|')
    check('shown again: at its width, with the files and the diff (the viewer is not kept over a reload)', (await width(b, SIDE)) === w1 && tabs.length === 3 && !tabs.some((t) => t.startsWith('viewer:')) &&
      (await sideHeading(b)) === 'app.ts', w1 + ' ' + tabs.join(' '))

    await b.click('nav[aria-label=Activities] button[aria-label=Settings]')
    await until(() => focusedTab(b).then((t) => t === 'settings'), 4000, 'Settings')
    await b.click('nav[aria-label=Activities] button[aria-label=Search]')
    await until(() => has(b, 'aside[aria-label=Search]'), 4000, 'the Search sidebar')
    check('with no chat in the focused tab, Search says it looks through every chat', (await text(b, 'aside[aria-label=Search]')).includes('No chat open, so this looks through every chat') &&
      await b.ev('[...document.querySelectorAll("aside[aria-label=Search] [role=tab]")].find((e) => e.innerText === "This chat").hasAttribute("data-disabled") || [...document.querySelectorAll("aside[aria-label=Search] [role=tab]")].find((e) => e.innerText === "This chat").disabled'))
    await typeIn(b, 'aside[aria-label=Search] input[aria-label="Search inside the chats"]', 'sign-in form')
    await until(() => b.ev('[...document.querySelectorAll("aside[aria-label=Search] button")].some((e) => e.innerText.includes("Fix the login page"))'), 10000, 'a search result')
    await b.shot('side-1440-search-light')
    await b.ev('[...document.querySelectorAll("aside[aria-label=Search] button")].find((e) => e.innerText.includes("Fix the login page")).setAttribute("data-hit", "")')
    await b.click('aside[aria-label=Search] button[data-hit]')
    await until(() => focusedTab(b).then((t) => t === 'chat:c:' + A), 6000, 'the chat from the result')
    check('a result opens its chat', (await hash(b)) === '#s=c:' + A)
    check('with a chat focused, Search can look in it alone', !(await b.ev('[...document.querySelectorAll("aside[aria-label=Search] [role=tab]")].find((e) => e.innerText === "This chat").hasAttribute("data-disabled")')))
    await b.size(1440, 900, true)
    await b.shot('side-1440-search-dark')

    await b.size(1024, 768, false)
    await until(() => has(b, SIDE), 4000, 'the pane at 1024')
    check('1024x768: the side pane is beside the conversation, which keeps room', await chatStillThere(b) && (await width(b, SIDE)) >= 240)
    await clickNth(b, 'main[aria-label=Tab] button[aria-label="Open the file"]', 1)
    await until(() => sideFocused(b).then((t) => t.endsWith('app.ts')), 6000, 'app.ts at 1024')
    check('1024x768: a file from a step still lands beside', await chatStillThere(b) && !(await has(b, 'div.fixed.inset-0')))
    await b.shot('side-1024-light')
    await b.size(1024, 768, true)
    await b.shot('side-1024-dark')
    await b.size(1440, 900, false)

    for (let i = 0; i < 10 && (await count(b, '[data-tab]')); i++) await b.click('[role=tablist][aria-label="Open tabs"] button[aria-label^="Close "]')
    check('every tab closed', (await count(b, '[data-tab]')) === 0)
    await b.click('nav[aria-label=Activities] button[aria-label=Files]')
    check('Files with no chat focused says so', (await text(b, 'aside[aria-label=Files]')).includes('No chat open'))
    await b.click('nav[aria-label=Activities] button[aria-label="Source control"]')
    check('Source control with no chat focused says so', (await text(b, 'aside[aria-label="Source control"]')).includes('No chat open'))
    await b.shot('side-1440-no-chat-light')
    await b.click('nav[aria-label=Activities] button[aria-label=Search]')
    check('Search with no chat focused says so', (await text(b, 'aside[aria-label=Search]')).includes('No chat open, so this looks through every chat'))
    await b.click('nav[aria-label=Activities] button[aria-label="Hide the search"]')
    check('the icon showing hides the sidebar again', !(await has(b, 'aside')))
    check('side items stay when the tabs close', (await sideTabs(b)).split('|').length === 3)

    await b.size(390, 844, false)
    await until(async () => !(await has(b, '[data-desk]')), 4000, 'the phone layout')
    await b.go(URL + '#s=c:' + A)
    await until(() => count(b, 'button[aria-label="Open the file"]').then((n) => n === 3), 8000, 'the chat on the phone')
    check('phone size: no side pane', !(await has(b, SIDE)))
    await clickNth(b, 'button[aria-label="Open the file"]', 1)
    await until(() => text(b, 'div.fixed.inset-0 h1').then((t) => t === 'app.ts'), 8000, 'the phone\'s file layer again')
    check('phone size: a file still opens full-screen, exactly as before', (await hash(b)).includes('&o=file') && (await b.ev('document.querySelector("div.fixed.inset-0").getBoundingClientRect().height')) === 844)
    await b.size(390, 844, true)
    await b.shot('side-phone-file-dark')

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
