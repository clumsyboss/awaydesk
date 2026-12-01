const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-desk-'))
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

const PORT = 9471
const DEBUG_PORT = 9381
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
function chatFile(id, title, folder, commands, minutesAgo) {
  const cwd = path.join(HOME, 'code', folder)
  fs.mkdirSync(cwd, { recursive: true })
  const T0 = now - minutesAgo * 60e3
  let t = 0
  const rec = (r) => JSON.stringify(Object.assign({ sessionId: id, cwd, timestamp: new Date(T0 + (t += 1000)).toISOString() }, r)) + '\n'
  let text = rec({ type: 'user', message: { role: 'user', content: title } })
  commands.forEach(([command, output, isError], i) => {
    const tid = 'toolu_' + folder + i
    text += rec({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id: tid, name: 'Bash', input: { command, description: 'Step ' + (i + 1) } }] } })
    text += rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: output, is_error: !!isError }] } })
  })
  text += rec({ type: 'assistant', message: { model: 'm', content: [{ type: 'text', text: 'Done: the tests pass now.' }] } })
  write(path.join(HOME, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl'), text)
  write(path.join(HOME, '.claude', 'sessions', folder + '.json'), { pid: process.pid, sessionId: id, cwd, status: 'idle', name: title, entrypoint: 'claude-vscode', updatedAt: T0 + t, statusUpdatedAt: T0 + t })
}
chatFile(A, 'Fix the login page', 'shop', [
  ['git status --short', ' M src/login.tsx\n M src/login.test.tsx'],
  ['npm test', 'FAIL src/login.test.tsx\n  expected 200, got 401', true],
  ['npm test -- --watch=false', 'PASS src/login.test.tsx\nTests: 12 passed, 12 total\nTime: 2.1 s'],
], 5)
chatFile(B, 'Write the launch email', 'site', [['ls docs', 'launch.md\nprices.md']], 20)
write(path.join(HOME, '.claude-hub', 'schedules.json'), { v: 1, items: [{ id: 'sched-1', sessionId: A, title: 'Fix the login page', source: 'VS Code', at: now + 20 * HOUR, text: 'Run the tests again.', files: [], kind: 'time', status: 'waiting', why: null, createdAt: now - HOUR, doneAt: null }] })

async function startHub() {
  const push = new Push(path.join(tmp, 'push.json'), { send: async () => {} })
  push.devices = () => []
  const app = createServer({ token: TOKEN, hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no Claude here') } }),
    chats: new Chats({ home: HOME, switcherRoot: sw }), accounts: new Accounts({ home: HOME, switcherRoot: sw }), scanMs: 50, tailMs: 50, pcName: 'DESK-TEST-PC',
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
const tabIds = (b) => b.ev('[...document.querySelectorAll("[data-tab]")].map((e) => e.dataset.tab).join(",")')
const focusedTab = (b) => b.ev('(document.querySelector("[role=tab][aria-selected=true]") || {}).dataset?.tab || ""')
const width = (b, sel) => b.ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? Math.round(e.getBoundingClientRect().width) : 0 })()')
const height = (b, sel) => b.ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? Math.round(e.getBoundingClientRect().height) : 0 })()')
const backInTab = (b) => has(b, 'main[aria-label=Tab] header button[aria-label=Back]')
const tabHeading = (b) => b.ev('(document.querySelector("main[aria-label=Tab] header h1") || {}).innerText || ""')
const dialogOpen = (b) => has(b, '[role=alertdialog]')

async function openChatFromSidebar(b, title) {
  await b.click('aside[aria-label=Chats] button[aria-label="Open ' + title + '"]')
}

async function main() {
  const app = await startHub()
  const b = await startEdge()
  try {
    await b.size(390, 844, false)
    await b.go(URL + '?t=' + TOKEN)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in')
    await b.ev('localStorage.removeItem("hub.desk"); localStorage.removeItem("hub.layout"); true')
    await b.go(URL)
    await until(() => b.ev('document.body.innerText.includes("Fix the login page")'), 15000, 'the chats')
    check('phone size: the list screen as today, with no shell', !(await has(b, '[data-desk]')) && (await b.ev('document.querySelector("h1").innerText')) === 'Awaydesk' &&
      !(await has(b, 'nav[aria-label=Activities]')) && !(await has(b, 'footer[aria-label=Status]')))
    check('phone size: the screen is the window\'s height, with its connection dot', await b.ev('document.querySelector("header").parentElement.classList.contains("h-dvh")') && await has(b, 'header [role=status]'))
    await b.shot('phone-list-light')
    await b.click('button[aria-label="Open Fix the login page"]')
    await until(() => hash(b).then((h) => h === '#s=' + A || h.endsWith(A)), 6000, 'phone chat')
    check('phone size: a chat opens as a screen with Back, as today', await has(b, 'header button[aria-label=Back]') && !(await has(b, '[data-desk]')))
    await b.size(390, 844, true)
    await b.shot('phone-chat-dark')
    await b.click('header button[aria-label=Back]')
    await until(() => hash(b).then((h) => h === ''), 4000, 'back to the list')

    await b.size(1440, 900, false)
    await until(() => has(b, '[data-desk]'), 4000, 'the PC layout')
    check('1440x900: the shell shows (icon strip, chats sidebar, status line)', await has(b, 'nav[aria-label=Activities]') && await has(b, 'aside[aria-label=Chats]') && await has(b, 'footer[aria-label=Status]'))
    check('with no tab, the middle says so and offers New chat', await b.ev('document.querySelector("main[aria-label=Tab]").innerText.includes("No chat open")') && await has(b, 'main[aria-label=Tab] button'))
    const status = await b.ev('document.querySelector("footer[aria-label=Status]").innerText')
    check('the status line: connected, the PC\'s name, the live account with its 5-hour and weekly use, the scheduled count, away', /Connected/.test(status) && /DESK-TEST-PC/.test(status) && /Work/.test(status) &&
      /5h 64%/.test(status) && /week 41%/.test(status) && /1 scheduled/.test(status) && /Away/.test(status), status)
    check('the icon strip: Chats, Files, Source control, Search, Agents, Apps, Accounts, Settings, with labels and tooltips', (await b.ev('[...document.querySelectorAll("nav[aria-label=Activities] button")].map((e) => e.dataset.activity).join(",")')) === "Chats,Files of the chat showing,Source control: the git changes and history of the chat's folder,Search inside the chats,Agents,Apps on the PC,Accounts,Settings")
    await b.shot('desk-1440-empty-light')

    await openChatFromSidebar(b, 'Fix the login page')
    await until(() => tabIds(b).then((t) => t.includes(A)), 6000, 'a tab for chat A')
    const tabA = (await tabIds(b)).split(',').find((t) => t.includes(A))
    const hashA = await hash(b)
    check('a chat opens as a tab, focused, and the address names it', (await focusedTab(b)) === tabA && hashA.includes(A) && hashA.startsWith('#s='), hashA)
    check('the chat fills the tab, with no Back (a tab\'s first screen)', !(await backInTab(b)) && !(await b.ev('!!document.querySelector("main[aria-label=Tab] header [role=status]")')))
    check('the row of the chat showing is marked in the sidebar', await has(b, 'aside[aria-label=Chats] [aria-current=true][aria-label="Open Fix the login page"]'))
    await openChatFromSidebar(b, 'Write the launch email')
    await until(() => tabIds(b).then((t) => t.includes(B)), 6000, 'a tab for chat B')
    const tabB = (await tabIds(b)).split(',').find((t) => t.includes(B))
    check('a second chat opens a second tab, focused, and the address follows', (await tabIds(b)) === tabA + ',' + tabB && (await focusedTab(b)) === tabB && (await hash(b)).includes(B))
    await openChatFromSidebar(b, 'Fix the login page')
    check('opening a chat that has a tab focuses it, no new tab', (await tabIds(b)) === tabA + ',' + tabB && (await focusedTab(b)) === tabA && (await hash(b)).includes(A))
    await b.click('[data-tab="' + tabB + '"]')
    check('clicking a tab switches to it, and the address follows', (await focusedTab(b)) === tabB && (await hash(b)).includes(B))
    await until(() => b.ev('document.querySelector("main[aria-label=Tab]").innerText.includes("Write the launch email")'), 6000, 'chat B showing')

    await b.click('[data-tab="' + tabA + '"]')
    await until(() => count(b, '[data-command]').then((n) => n === 3), 8000, 'the commands of chat A')
    const rows = await b.ev('[...document.querySelectorAll("[data-command]")].map((e) => e.dataset.command + "|" + e.innerText.split("\\n").join(" / ")).join("\\n")')
    check('the Commands panel lists the chat\'s commands, oldest first, with how each went and the first line of its output', /^ok\|\$ git status --short \/ M src\/login\.tsx/m.test(rows) && /failed\|\$ npm test \/ FAIL src\/login\.test\.tsx/.test(rows) &&
      rows.split('\n')[2].startsWith('ok|$ npm test -- --watch=false / PASS'), rows)
    await b.click('[data-command]:nth-child(3) button')
    await until(() => b.ev('document.querySelector("[data-command]:nth-child(3)").innerText.includes("Tests: 12 passed")'), 6000, 'the whole output')
    check('opening a command shows its whole output', await b.ev('document.querySelector("[data-command]:nth-child(3) button").getAttribute("aria-expanded") === "true"') &&
      await b.ev('document.querySelector("[data-command]:nth-child(3)").innerText.includes("Time: 2.1 s")'))
    await b.shot('desk-1440-chat-commands-light')
    await b.size(1440, 900, true)
    await b.shot('desk-1440-chat-commands-dark')
    await b.size(1440, 900, false)

    await b.click('button[aria-label="Close Fix the login page"]')
    check('closing the focused tab with its button focuses its neighbour', (await tabIds(b)) === tabB && (await focusedTab(b)) === tabB && (await hash(b)).includes(B))
    check('with the chat closed, the panel lists the one showing', await until(() => count(b, '[data-command]').then((n) => n === 1), 6000, 'B commands'))
    await b.click('[data-tab="' + tabB + '"]', null, 'middle')
    check('a middle click closes a tab; with none left the middle is empty and the address plain', (await count(b, '[data-tab]')) === 0 && (await hash(b)) === '' &&
      await b.ev('document.querySelector("main[aria-label=Tab]").innerText.includes("No chat open")'))
    check('with no chat showing, the panel says so', await b.ev('document.querySelector("[role=log]").innerText.includes("No chat is showing")'))

    await openChatFromSidebar(b, 'Write the launch email')
    await openChatFromSidebar(b, 'Fix the login page')
    await b.reload()
    await until(() => has(b, '[data-tab]'), 8000, 'tabs after the reload')
    check('a reload comes back to the same tabs and the focused one', (await tabIds(b)) === tabB + ',' + tabA && (await focusedTab(b)) === tabA && (await hash(b)).includes(A))
    await b.go(URL + '#s=' + tabB.replace(/^chat:/, ''))
    await until(() => focusedTab(b).then((t) => t === tabB), 6000, 'the linked chat')
    check('opening a phone link (#s=<id>) focuses that chat\'s tab', (await tabIds(b)) === tabB + ',' + tabA)
    await b.click('[data-tab="' + tabA + '"]')

    const sw0 = await width(b, 'aside[aria-label=Chats]')
    await b.drag('[role=separator][aria-label="Sidebar width"]', 80, 0)
    const sw1 = await width(b, 'aside[aria-label=Chats]')
    check('dragging the line beside the sidebar resizes it', sw1 >= sw0 + 70 && sw1 <= sw0 + 90, sw0 + ' -> ' + sw1)
    const ph0 = await height(b, 'section[aria-label=Panel]')
    await b.drag('[role=separator][aria-label="Panel height"]', 0, -60)
    const ph1 = await height(b, 'section[aria-label=Panel]')
    check('dragging the line above the panel resizes it', ph1 >= ph0 + 50 && ph1 <= ph0 + 70, ph0 + ' -> ' + ph1)
    await b.ev('document.querySelector("[role=separator][aria-label=\\"Panel height\\"]").focus(); true')
    await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 })
    await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 })
    await sleep(200)
    const ph2 = await height(b, 'section[aria-label=Panel]')
    check('the line can be moved with the arrow keys too', ph2 === ph1 + 16, ph1 + ' -> ' + ph2)
    await b.reload()
    await until(() => has(b, '[data-desk]'), 8000, 'after the reload')
    check('the sizes stay after a reload', (await width(b, 'aside[aria-label=Chats]')) === sw1 && (await height(b, 'section[aria-label=Panel]')) === ph2)
    await b.click('aside[aria-label=Chats] button[aria-label="Hide the chats"]')
    await b.click('footer button[aria-label="Hide the panel"]')
    check('the sidebar and the panel collapse', !(await has(b, 'aside[aria-label=Chats]')) && !(await has(b, 'section[aria-label=Panel]')))
    await b.shot('desk-1440-collapsed-light')
    await b.reload()
    await until(() => has(b, '[data-desk]'), 8000, 'after the reload')
    check('and stay collapsed after a reload', !(await has(b, 'aside[aria-label=Chats]')) && !(await has(b, 'section[aria-label=Panel]')))
    await b.click('nav[aria-label=Activities] button[aria-label=Chats]')
    await b.click('footer button[aria-label="Show the panel"]')
    check('the Chats icon and the status line bring them back, at their sizes', (await width(b, 'aside[aria-label=Chats]')) === sw1 && (await height(b, 'section[aria-label=Panel]')) === ph2)

    await b.click('nav[aria-label=Activities] button[aria-label=Accounts]')
    await until(() => focusedTab(b).then((t) => t === 'accounts'), 6000, 'the Accounts tab')
    check('Accounts opens as a tab, with no Back on its first screen', (await hash(b)) === '#accounts' && !(await backInTab(b)) && (await tabHeading(b)) === 'Accounts', await tabHeading(b))
    check('the Accounts icon is marked', await has(b, 'nav[aria-label=Activities] button[aria-label=Accounts][aria-pressed=true]'))
    await b.click('main[aria-label=Tab] button[aria-label="Settings for Work"]')
    await until(() => hash(b).then((h) => h === '#account=work'), 6000, 'one account\'s settings')
    check('a screen opened inside the tab is a step in it, with Back, and the tab stays Accounts', await backInTab(b) && (await focusedTab(b)) === 'accounts' && (await count(b, '[data-tab]')) === 3)
    await b.shot('desk-1440-account-step-light')
    await b.click('main[aria-label=Tab] header button[aria-label=Back]')
    check('Back inside the tab goes back to its first screen', (await hash(b)) === '#accounts' && !(await backInTab(b)) && (await focusedTab(b)) === 'accounts')
    await b.click('nav[aria-label=Activities] button[aria-label=Settings]')
    await until(() => focusedTab(b).then((t) => t === 'settings'), 6000, 'the Settings tab')
    check('Settings opens as a tab of its own, with no Back', (await hash(b)) === '#settings' && !(await backInTab(b)) && (await count(b, '[data-tab]')) === 4)
    await b.ev('(() => { const h = [...document.querySelectorAll("main[aria-label=Tab] h2")].find((e) => e.innerText.trim().toLowerCase() === "accounts"); h.closest("section").querySelector("button").dataset.t = "accounts-row"; return true })()')
    await b.click('[data-t=accounts-row]')
    const stepHash = await hash(b)
    check('a step inside Settings stays in its tab, with Back', (await focusedTab(b)) === 'settings' && stepHash !== '#settings' && await backInTab(b), stepHash)
    await b.reload()
    await until(() => has(b, '[data-tab]'), 8000, 'after the reload')
    check('a reload in a step comes back to it, with its Back', (await hash(b)) === stepHash && (await focusedTab(b)) === 'settings' && await backInTab(b))
    await b.click('main[aria-label=Tab] header button[aria-label=Back]')
    check('and Back still goes to the tab\'s first screen', (await hash(b)) === '#settings' && !(await backInTab(b)))
    await b.size(1440, 900, true)
    await b.shot('desk-1440-settings-dark')
    await b.size(1440, 900, false)

    const awayOn = () => b.ev('document.querySelector("footer [role=switch]").getAttribute("aria-checked") === "true"')
    await b.click('footer [role=switch]')
    await until(() => dialogOpen(b), 4000, 'the away confirmation')
    check('the away switch asks first, and nothing changes yet', !(await awayOn()))
    await b.shot('desk-1440-away-ask-light')
    await b.click('[role=alertdialog] button', 'Cancel')
    await sleep(300)
    check('cancelled: still not away', !(await awayOn()) && !(await dialogOpen(b)))
    await b.click('footer [role=switch]')
    await until(() => dialogOpen(b), 4000, 'the away confirmation again')
    await b.ev('(() => { const bs = [...document.querySelectorAll("[role=alertdialog] button")].filter((x) => x.innerText.trim() !== "Cancel"); bs[bs.length - 1].click(); return true })()')
    await until(() => awayOn(), 6000, 'away on')
    check('confirmed: away is on', true)

    await until(async () => !(await dialogOpen(b)), 4000, 'the confirmation closed')
    await sleep(300)
    await b.click('[data-tab="' + tabA + '"]')
    await until(() => focusedTab(b).then((t) => t === tabA), 4000, 'chat A focused')
    await b.size(1024, 768, false)
    check('1024x768: still the shell', await has(b, '[data-desk]') && await has(b, 'aside[aria-label=Chats]'))
    await b.shot('desk-1024-chat-light')
    await b.size(1024, 768, true)
    await b.shot('desk-1024-chat-dark')
    await b.size(1023, 768, false)
    await until(async () => !(await has(b, '[data-desk]')), 4000, 'the phone app at 1023 px').catch(() => {})
    check('1023 px wide: the phone app again, showing the focused chat', !(await has(b, '[data-desk]')) && (await hash(b)).includes(A), (await has(b, '[data-desk]')) + ' ' + (await hash(b)) + ' ' + (await b.ev('innerWidth')))
    await b.size(1440, 900, false)

    const csp = await b.ev('window.__csp')
    check('no CSP reports', Array.isArray(csp) && csp.length === 0, JSON.stringify(csp))
    check('no console errors or exceptions', b.problems.length === 0, b.problems.join(' | '))
  } catch (e) {
    await b.shot('_failure').catch(() => {})
    throw e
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
