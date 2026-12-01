const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-desk-fix-'))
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

const PORT = Number(process.env.PORT) || 9473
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
async function soon(fn, ms) {
  try { await until(fn, ms); return true } catch { return false }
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
const L = 'cccccccc-1111-4222-8333-444444444444'
const LATE1 = 'dddddddd-1111-4222-8333-444444444444'
const LATE2 = 'eeeeeeee-1111-4222-8333-444444444444'

function chatFile(id, title, folder, steps, minutesAgo) {
  const cwd = path.join(HOME, 'code', folder)
  fs.mkdirSync(cwd, { recursive: true })
  const T0 = now - minutesAgo * 60e3
  let t = 0
  const rec = (r) => JSON.stringify(Object.assign({ sessionId: id, cwd, timestamp: new Date(T0 + (t += 1000)).toISOString() }, r)) + '\n'
  let text = rec({ type: 'user', message: { role: 'user', content: title } })
  for (const s of steps(cwd)) text += rec(s)
  write(path.join(HOME, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl'), text)
  write(path.join(HOME, '.claude', 'sessions', folder + '.json'), { pid: process.pid, sessionId: id, cwd, status: 'idle', name: title, entrypoint: 'claude-vscode', updatedAt: T0 + t, statusUpdatedAt: T0 + t })
}
const say = (text) => ({ type: 'assistant', message: { model: 'm', content: [{ type: 'text', text }] } })
const ask = (text) => ({ type: 'user', message: { role: 'user', content: text } })
const edit = (cwd, rel, from, to, n) => [
  { type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id: 'toolu_edit' + n, name: 'Edit', input: { file_path: path.join(cwd, rel), old_string: from, new_string: to } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_edit' + n, content: 'The file has been updated.' }] } },
]
chatFile(A, 'Fix the login page', 'shop', (cwd) => [...edit(cwd, 'src\\login.tsx', 'Sign in', 'Sign in with your email', 1), say('Done: the form says what it wants now.')], 5)
chatFile(B, 'Write the launch email', 'site', (cwd) => [...edit(cwd, 'email.md', 'Hello', 'Hello, early users', 2), say('The email is ready.')], 20)
chatFile(L, 'A long talk', 'long', () => {
  const out = []
  for (let i = 1; i <= 70; i++) out.push(ask('Question number ' + i + '. ' + 'Some more words to give it height. '.repeat(6)), say('Answer number ' + i + '. ' + 'And a reply that runs on for a while. '.repeat(8)))
  return out
}, 30)
const late = (id, title, folder) => chatFile(id, title, folder, () => [say('Here at last: ' + title + '.')], 1)
fs.mkdirSync(path.join(tmp, 'play'), { recursive: true })

async function startHub() {
  const push = new Push(path.join(tmp, 'push.json'), { send: async () => {} })
  push.devices = () => []
  const hub = new Hub({ queryFn: () => (async function* () {})() })
  const create = hub.create.bind(hub)
  hub.create = async (o) => { await sleep(1500); return create(o) }
  const app = createServer({ token: TOKEN, hookSecret: 'f'.repeat(64), hub,
    chats: new Chats({ home: HOME, switcherRoot: sw }), accounts: new Accounts({ home: HOME, switcherRoot: sw }), scanMs: 50, tailMs: 50, pcName: 'DESK-TEST-PC',
    home: HOME, historyPage: { msgs: 30 },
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
const text = (b, sel) => b.ev('(document.querySelector(' + q(sel) + ') || {}).innerText || ""')
const hash = (b) => b.ev('location.hash')
const tabIds = (b) => b.ev('[...document.querySelectorAll("[data-tab]")].map((e) => e.dataset.tab).join("|")')
const focusedTab = (b) => b.ev('(document.querySelector("[data-tab][aria-selected=true]") || {}).dataset?.tab || ""')
const sideIds = (b) => b.ev('[...document.querySelectorAll("[data-side]")].map((e) => e.dataset.side).join("|")')
const SIDE = 'section[aria-label="Side pane"]'
const MAIN = 'main[aria-label=Tab]'
const active = (b) => b.ev('(() => { const a = document.activeElement; if (!a || a === document.body) return "BODY"; if (a.dataset.tab) return "tab:" + a.dataset.tab; if (a.dataset.side) return "side:" + a.dataset.side; return a.tagName + ":" + (a.getAttribute("aria-label") || a.innerText || "").trim().slice(0, 40) })()')
const coversWindow = (b) => b.ev('[...document.querySelectorAll("body *")].some((e) => { const s = getComputedStyle(e); if (s.position !== "fixed" || e.closest("[role=dialog], [role=alertdialog], [data-slot=toast-viewport]")) return false; const r = e.getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1 && e.getClientRects().length })')
async function clickAt(b, p) {
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 })
  await sleep(300)
}
async function clickStarting(b, sel, label) {
  const p = await until(() => b.ev('(() => { const e = [...document.querySelectorAll(' + q(sel) + ')].find((e) => e.getClientRects().length && (e.getAttribute("aria-label") || e.innerText || "").trim().startsWith(' + q(label) + ')); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()'), 6000, sel + ' ' + label)
  await clickAt(b, p)
}
async function press(b, code, key, vk, o) {
  o = o || {}
  const modifiers = (o.alt ? 1 : 0) | (o.ctrl ? 2 : 0) | (o.shift ? 8 : 0)
  await b.send('Input.dispatchKeyEvent', Object.assign({ type: o.text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers }, o.text ? { text: o.text } : {}))
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
  await sleep(250)
}
const escape = (b) => press(b, 'Escape', 'Escape', 27)
const blur = (b) => b.ev('document.activeElement && document.activeElement.blur(); true')
const viewport = MAIN + ' [data-slot=message-scroller-viewport]'
const firstInSight = (b) => b.ev('(() => { const v = document.querySelector(' + q(viewport) + '); if (!v) return null; const top = v.getBoundingClientRect().top; for (const r of v.querySelectorAll("[data-message-id]")) { const x = r.getBoundingClientRect(); if (x.bottom > top && /^-?\\d+$/.test(r.dataset.messageId)) return { words: r.textContent.trim().split(".")[0], offset: Math.round(x.top - top) } } return null })()')
const atEnd = (b) => b.ev('(() => { const v = document.querySelector(' + q(viewport) + '); return !!v && v.scrollHeight - v.scrollTop - v.clientHeight < 40 })()')
const scrollToWords = (b, words, offset) => b.ev('(async () => { const v = document.querySelector(' + q(viewport) + '); const r = [...v.querySelectorAll("[data-message-id]")].find((r) => r.textContent.trim().startsWith(' + q(words) + ')); if (!r) return false; ' +
  'for (let k = 0; k < 6; k++) { v.scrollTop += r.getBoundingClientRect().top - v.getBoundingClientRect().top - ' + (offset || 0) + '; await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))) } return true })()')
const openTab = (b, id) => b.click('[data-tab="' + id + '"]')
const csp = []
const keepCsp = async (b) => { csp.push(...(await b.ev('window.__csp || []'))) }
const TA = 'chat:c:' + A
const TB = 'chat:c:' + B
const TL = 'chat:c:' + L

async function main() {
  const app = await startHub()
  const b = await startEdge()
  try {
    try {
      await b.size(390, 844, false)
      await b.go(URL + '?t=' + TOKEN)
      await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in')
      await b.ev('localStorage.removeItem("hub.desk"); localStorage.removeItem("hub.desk.side"); localStorage.removeItem("hub.layout"); true')
      await b.go(URL)
      await until(() => b.ev('document.body.innerText.includes("Fix the login page")'), 15000, 'the chats')
      await b.go(URL + '#s=c:' + LATE1)
      await sleep(1200)
      check('phone size: a chat not on the PC yet says so', (await b.ev('document.body.innerText')).match(/isn't here any more|couldn't be found yet/) !== null)
      late(LATE1, 'Arrived on the phone', 'late1')
      check('phone size: once the chat appears it opens by itself', await soon(() => b.ev('document.body.innerText.includes("Here at last: Arrived on the phone.")'), 6000),
        (await b.ev('document.body.innerText')).slice(0, 200))
    } catch (e) {
      check('part 1 ran to its end', false, e.message)
    }
    try {
      await b.go(URL + '#s=c:' + A)
      await clickStarting(b, 'header button', 'Files changed')
      await until(() => text(b, 'div.fixed.inset-0 h1').then((t) => t === 'Files changed'), 6000, 'the phone\'s Files changed')
      check('phone size: Files changed is a full-window layer with Back, as before', await has(b, 'div.fixed.inset-0 header button[aria-label=Back]') && (await hash(b)).includes('&o=files'))
      await clickStarting(b, 'div.fixed.inset-0 button', 'login.tsx')
      await until(() => text(b, 'div.fixed.inset-0 h1').then((t) => t === 'login.tsx'), 6000, 'one file of it')
      await b.size(1440, 900, false)
      await until(() => has(b, '[data-desk]'), 4000, 'the PC layout')
      await until(() => has(b, SIDE), 6000, 'the side pane')
      await sleep(500)
      check('1440: the open layer moved beside the chat', !(await coversWindow(b)) && (await sideIds(b)) === 'files:c:' + A, (await coversWindow(b)) + ' ' + (await sideIds(b)))
      await b.ev('history.back(); true')
      await sleep(600)
      check('1440: Back to the phone\'s Files changed shows it beside the chat, not over the window', !(await coversWindow(b)) &&
        (await text(b, SIDE + ' h1')) === 'Files changed' && (await focusedTab(b)) === TA, await text(b, SIDE + ' h1'))
      await b.shot('fix-note1-desk-after-back')
    } catch (e) {
      check('part 2 ran to its end', false, e.message)
    }
    try {
      await b.click('[data-side="files:c:' + A + '"] + button')
      await until(async () => !(await has(b, SIDE)), 4000, 'the side item closed by its X')
      check('its X closes it', !(await has(b, '[data-side^="files:"]')))
      await clickStarting(b, MAIN + ' header button', 'Files changed')
      await until(() => has(b, '[data-side="files:c:' + A + '"]'), 4000, 'Files changed beside')
      check('Files changed opens beside the conversation, not over the window', !(await coversWindow(b)) && (await text(b, MAIN)).includes('Fix the login page') &&
        (await b.ev('document.querySelector(' + q(MAIN) + ').getBoundingClientRect().width')) >= 300 && (await text(b, SIDE)).includes('login.tsx'))
      check('it has a visible way to close it (its tab\'s X)', await b.ev('(() => { const x = document.querySelector(' + q('[data-side="files:c:' + A + '"] + button') + '); return !!x && getComputedStyle(x).opacity === "1" && x.getClientRects().length > 0 })()'))
      check('it adds nothing to the history', !(await hash(b)).includes('&v='), await hash(b))
      await b.shot('fix-files-beside')
      await clickStarting(b, SIDE + ' button', 'login.tsx')
      await until(() => text(b, SIDE + ' h1').then((t) => t === 'login.tsx'), 4000, 'one file in the pane')
      check('a file of it opens in the same item, with a way back to the list', (await sideIds(b)) === 'files:c:' + A && await soon(() => text(b, SIDE).then((t) => t.includes('All files changed')), 2000))
      await clickStarting(b, SIDE + ' button', 'All files changed')
      check('and back to the list', await soon(() => text(b, SIDE + ' h1').then((t) => t === 'Files changed'), 3000))
      await blur(b)
      await escape(b)
      check('Escape closes it', await soon(async () => !(await has(b, '[data-side^="files:"]')), 3000))
      await clickStarting(b, MAIN + ' header button', 'Files changed')
      await until(() => has(b, '[data-side="files:c:' + A + '"]'), 4000, 'Files changed again')
      await b.go(URL + '#s=c:' + B)
      await until(() => focusedTab(b).then((t) => t === TB), 6000, 'the second chat focused')
      await sleep(400)
      check('another chat\'s tab focused: the first chat\'s Files changed is gone, nothing over the window', !(await has(b, '[data-side^="files:"]')) && !(await coversWindow(b)))
      await clickStarting(b, MAIN + ' header button', 'Files changed')
      await until(() => has(b, '[data-side="files:c:' + B + '"]'), 4000, 'the second chat\'s Files changed')
      check('the second chat\'s own Files changed lists its own file only', await soon(() => text(b, SIDE).then((t) => t.includes('email.md') && !t.includes('login.tsx')), 3000), await text(b, SIDE))
      await press(b, 'Period', '.', 190, { alt: true })
      await sleep(400)
      check('the next tab by the keyboard: it goes too', (await focusedTab(b)) !== TB && !(await has(b, '[data-side^="files:"]')))
    } catch (e) {
      check('part 3 ran to its end', false, e.message)
    }
    try {
      for (const [what, tail] of [['the changed files', '&v=1&o=files'], ['a folder of Files', '&v=1&o=browse&t=folder'], ['a file', '&v=1&o=file&p=' + encodeURIComponent(path.join(HOME, 'code', 'shop', 'src', 'login.tsx'))],
        ['a diff', '&v=1&o=diff&r=' + encodeURIComponent(path.join(HOME, 'code', 'shop')) + '&p=src%2Flogin.tsx']]) {
        await b.go('about:blank')
        await b.go(URL + '#s=c:' + A + tail)
        await until(() => focusedTab(b).then((t) => t === TA), 6000, 'the chat\'s tab')
        await sleep(500)
        check('an address with ' + what + ' over the chat: nothing over the window, the tabs usable', !(await coversWindow(b)) && !(await b.ev('!!document.querySelector("[inert]")')) && !(await hash(b)).includes('&v='), await hash(b))
      }
      await b.go(URL + '#s=c:' + A)
      for (let i = 0; i < 6 && (await has(b, '[data-side]')); i++) await b.click('[data-side] + button')
    } catch (e) {
      check('part 4 ran to its end', false, e.message)
    }
    try {
      await b.go(URL + '#s=c:' + LATE2)
      await until(() => focusedTab(b).then((t) => t === 'chat:c:' + LATE2), 6000, 'the late chat\'s tab')
      await sleep(1000)
      late(LATE2, 'Arrived on the PC', 'late2')
      check('1440: once the chat appears its tab opens it by itself', await soon(() => text(b, MAIN).then((t) => t.includes('Here at last: Arrived on the PC.')), 6000), (await text(b, MAIN)).slice(0, 200))
      await b.click('[data-tab="chat:c:' + LATE2 + '"] + button')
    } catch (e) {
      check('part 5 ran to its end', false, e.message)
    }
    try {
      await b.go(URL + '#s=c:' + A)
      await until(() => focusedTab(b).then((t) => t === TA), 6000, 'chat A')
      await b.go(URL + '#new')
      await until(() => focusedTab(b).then((t) => t === 'new'), 6000, 'the New chat tab')
      const before = (await tabIds(b)).split('|')
      await b.click(MAIN + ' textarea')
      await b.send('Input.insertText', { text: 'Start something new' })
      await sleep(200)
      await clickStarting(b, MAIN + ' button[type=submit]', 'Start')
      if (!(await soon(() => has(b, '[role=alertdialog]'), 4000)) && !(await b.shot('fix-debug-new'))) throw new Error('no confirmation: ' + (await b.ev('document.querySelector("[role=dialog], [role=alertdialog]")?.outerHTML.slice(0, 300) || ""')) + ' | ' + (await text(b, MAIN)).slice(0, 400))
      await b.ev('(() => { const bs = [...document.querySelectorAll("[role=alertdialog] button")].filter((x) => x.innerText.trim() !== "Cancel"); bs[bs.length - 1].click(); return true })()')
      await sleep(200)
      await openTab(b, TA)
      check('another tab clicked while it starts', (await focusedTab(b)) === TA)
      await soon(() => tabIds(b).then((t) => t.split('|').length === before.length && t.split('|').some((x) => x.startsWith('chat:') && !before.includes(x))), 8000)
      await sleep(300)
      const after = (await tabIds(b)).split('|')
      const at = before.indexOf('new')
      check('the started chat took the New chat tab\'s place, and chat A\'s tab is still there and focused', after.length === before.length && after.includes(TA) && after[at].startsWith('chat:') &&
        !before.includes(after[at]) && (await focusedTab(b)) === TA, before.join(',') + ' -> ' + after.join(','))
      check('chat A shows its own conversation', (await text(b, MAIN + ' header')).includes('Fix the login page'))
      await b.click('[data-tab="' + after[at] + '"] + button')
    } catch (e) {
      check('part 6 ran to its end', false, e.message)
    }
    try {
      await b.go(URL + '#s=c:' + B)
      await b.go(URL + '#s=c:' + L)
      await b.go(URL + '#s=c:' + B)
      await until(() => focusedTab(b).then((t) => t === TB), 6000, 'chat B')
      await b.click('[data-tab="' + TB + '"] + button')
      await sleep(300)
      check('closed by its X: the focus is on the tab focused now, not the page', (await active(b)) === 'tab:' + (await focusedTab(b)) && (await focusedTab(b)) !== '', await active(b))
      await b.go(URL + '#s=c:' + B)
      await until(() => focusedTab(b).then((t) => t === TB), 6000, 'chat B again')
      await b.click(MAIN + ' textarea')
      await press(b, 'KeyW', 'w', 87, { alt: true })
      await sleep(300)
      check('closed by Alt+W from the message box: the focus is on the tab focused now', (await active(b)) === 'tab:' + (await focusedTab(b)) && !(await tabIds(b)).includes(TB), await active(b))
      await b.go(URL + '#s=c:' + A)
      await until(() => focusedTab(b).then((t) => t === TA), 6000, 'chat A')
      await clickStarting(b, MAIN + ' header button', 'Files changed')
      await until(() => has(b, '[data-side^="files:"]'), 4000, 'a side item')
      await b.click('[data-side^="files:"] + button')
      await sleep(300)
      check('a side tab closed by its X: the focus is on the tab beside it, not the page', (await active(b)).startsWith('tab:'), await active(b))
      await clickStarting(b, MAIN + ' header button', 'Files changed')
      await until(() => has(b, SIDE), 4000, 'the side pane')
      await clickStarting(b, SIDE + ' button', 'Hide the side pane')
      check('the side pane hidden: the focus is on the button that shows it again', (await active(b)).startsWith('BUTTON:Show the side pane'), await active(b))
      await clickStarting(b, 'button', 'Show the side pane')
      check('and shown again: on its focused side tab', (await active(b)).startsWith('side:files:'), await active(b))
      await b.click('[data-side^="files:"] + button')
      check('the tab strip holds only tabs as stops, one tab stop for the row', await b.ev('(() => { const l = document.querySelector("[role=tablist][aria-label=\'Open tabs\']"); const stops = [...l.querySelectorAll("button, [tabindex]")].filter((e) => e.tabIndex >= 0); return stops.length === 1 && stops[0].getAttribute("role") === "tab" && stops[0].getAttribute("aria-selected") === "true" && [...l.children].every((c) => c.getAttribute("role") === "presentation") })()'))
      await b.go(URL + '#s=c:' + B)
      await until(() => focusedTab(b).then((t) => t === TB), 6000, 'chat B once more')
      await b.ev('document.querySelector(\'[data-tab="' + TB + '"]\').focus(); true')
      await press(b, 'ArrowLeft', 'ArrowLeft', 37)
      const moved = await active(b)
      check('the arrow keys move between the tabs', moved.startsWith('tab:') && moved !== 'tab:' + TB, moved)
      await press(b, 'Enter', 'Enter', 13, { text: '\r' })
      check('Enter focuses the one it is on', 'tab:' + (await focusedTab(b)) === moved, await focusedTab(b))
      const n = (await tabIds(b)).split('|').length
      await press(b, 'Delete', 'Delete', 46)
      check('Delete closes it, and the focus stays in the strip', (await tabIds(b)).split('|').length === n - 1 && (await active(b)).startsWith('tab:'), await active(b))
    } catch (e) {
      check('part 7 ran to its end', false, e.message)
    }
    try {
      await b.go(URL + '#s=c:' + L)
      await until(() => text(b, MAIN).then((t) => t.includes('Answer number 70')), 8000, 'the long chat')
      await sleep(600)
      check('the long chat opens at its end', await atEnd(b))
      const found = await scrollToWords(b, 'Question number 64', -10)
      await sleep(300)
      const was = await firstInSight(b)
      check('scrolled up to a message well before the end', found && was?.words === 'Question number 64' && !(await atEnd(b)), JSON.stringify(was))
      await b.go(URL + '#s=c:' + A)
      await until(() => text(b, MAIN).then((t) => t.includes('Done: the form')), 6000, 'chat A')
      await openTab(b, TL)
      await until(() => text(b, MAIN).then((t) => t.includes('Answer number 70')), 8000, 'the long chat again')
      await sleep(800)
      const now1 = await firstInSight(b)
      check('back to its tab: the conversation is where it was left', !!was && !!now1 && now1.words === was.words && Math.abs(now1.offset - was.offset) <= 4, JSON.stringify([was, now1]))
      for (let i = 0; i < 12 && !(await text(b, MAIN)).includes('Question number 8.'); i++) {
        await b.ev('document.querySelector(' + q(viewport) + ').scrollTop = 0; true')
        await sleep(700)
      }
      check('earlier pages came in at the top', (await text(b, MAIN)).includes('Question number 8.'))
      await scrollToWords(b, 'Answer number 10', 10)
      await sleep(300)
      const early = await firstInSight(b)
      await openTab(b, TA)
      await sleep(500)
      await openTab(b, TL)
      check('back again: the earlier page it was in comes again, and the place in it', await soon(async () => { const p = await firstInSight(b); return p && p.words === early?.words && Math.abs(p.offset - early.offset) <= 4 }, 10000),
        JSON.stringify([early, await firstInSight(b)]))
      await sleep(500)
      await b.ev('(() => { const v = document.querySelector(' + q(viewport) + '); v.scrollTop = v.scrollHeight; return true })()')
      await sleep(500)
      await openTab(b, TA)
      await sleep(400)
      await openTab(b, TL)
      await until(() => text(b, MAIN).then((t) => t.includes('Answer number 70')), 8000, 'the long chat at its end')
      await sleep(800)
      check('left at its end: back at its end', await atEnd(b))
      await b.size(1440, 500, false)
      await b.go(URL + '#settings')
      await until(() => focusedTab(b).then((t) => t === 'settings'), 6000, 'Settings')
      await sleep(400)
      const tall = await b.ev('(() => { const m = document.querySelector(' + q(MAIN + ' main') + '); return m ? m.scrollHeight - m.clientHeight : 0 })()')
      await b.ev('document.querySelector(' + q(MAIN + ' main') + ').scrollTop = 200; document.querySelector(' + q(MAIN + ' main') + ').dispatchEvent(new Event("scroll")); true')
      await sleep(200)
      await openTab(b, TA)
      await sleep(300)
      await openTab(b, 'settings')
      await sleep(400)
      const top = await b.ev('document.querySelector(' + q(MAIN + ' main') + ').scrollTop')
      check('a Settings tab keeps its place across a tab switch too', tall > 200 && Math.abs(top - 200) <= 2, 'room ' + tall + ', at ' + top)
      await b.size(1440, 900, false)
    } catch (e) {
      check('part 8 ran to its end', false, e.message)
    }
    try {
      await openTab(b, TA)
      await until(() => text(b, MAIN + ' header').then((t) => t.includes('Fix the login page')), 6000, 'chat A')
      await b.click(MAIN + ' textarea')
      await b.send('Input.insertText', { text: 'Only for the login page' })
      await sleep(300)
      await openTab(b, TL)
      await until(() => text(b, MAIN + ' header').then((t) => t.includes('A long talk')), 6000, 'the long chat')
      check('another chat\'s message box does not have the draft', (await b.ev('document.querySelector(' + q(MAIN + ' textarea') + ').value')) === '')
      await openTab(b, TA)
      await until(() => text(b, MAIN + ' header').then((t) => t.includes('Fix the login page')), 6000, 'chat A again')
      check('the draft is back in its own chat', (await b.ev('document.querySelector(' + q(MAIN + ' textarea') + ').value')) === 'Only for the login page')
    } catch (e) {
      check('part 9 ran to its end', false, e.message)
    }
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
