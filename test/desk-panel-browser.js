const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-panel-'))
const madeUp = require('./made-up-accounts')
madeUp.start({ tmp })
fs.mkdirSync(path.join(__dirname, '..', 'shots'), { recursive: true })
const WORK = fs.mkdtempSync(path.join(__dirname, '..', 'shots', 'panel-work-'))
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

const PORT = Number(process.env.PORT) || 9476
const DEBUG_PORT = Number(process.env.DEBUG_PORT) || 9382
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
  const cwd = path.join(WORK, folder)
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

write(path.join(WORK, 'shop', 'package.json'), { name: 'shop', version: '1.0.0', scripts: {
  hello: 'node -e "console.log(\'hello from the shop script\')"',
  count: 'node -e "for (let i = 1; i <= 5; i++) console.log(\'counting \' + i)"' } })
const EXTRA = []
for (let i = 1; i <= 10; i++) {
  const id = String(10 + i).repeat(4) + '-1111-4222-8333-444444444444'
  EXTRA.push('Extra chat ' + i)
  chatFile(id, 'Extra chat ' + i, 'extra' + i, [['echo ' + i, String(i)]], 30 + i)
}
const TITLES = ['Fix the login page', 'Write the launch email'].concat(EXTRA)

const q = (sel) => JSON.stringify(sel)
const has = (b, sel) => b.ev('!!document.querySelector(' + q(sel) + ')')
const count = (b, sel) => b.ev('document.querySelectorAll(' + q(sel) + ').length')
const hash = (b) => b.ev('location.hash')
const text = (b, sel) => b.ev('(document.querySelector(' + q(sel) + ') || {}).innerText || ""')
const width = (b, sel) => b.ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? Math.round(e.getBoundingClientRect().width) : 0 })()')
const tabIds = (b) => b.ev('[...document.querySelectorAll("[data-tab]")].map((e) => e.dataset.tab).join(",")')
const focusedTab = (b) => b.ev('(document.querySelector("[data-tab][aria-selected=true]") || {}).dataset?.tab || ""')
const panelTabNow = (b) => b.ev('(document.querySelector("[data-panel-tab][aria-selected=true]") || {}).dataset?.panelTab || ""')
const dialogOpen = (b) => has(b, '[role=alertdialog]')
const sheetOpen = (b) => has(b, '[role=dialog]')
const PANEL = 'section[aria-label=Panel]'
const sidebarOpen = (b) => has(b, 'aside[aria-label=Chats]')
const panelOpen = (b) => has(b, PANEL)
const messageFocused = (b) => b.ev('!!document.activeElement && document.activeElement.tagName === "TEXTAREA"')

async function openChatFromSidebar(b, title) {
  await b.click('aside[aria-label=Chats] button[aria-label="Open ' + title + '"]')
}

async function press(b, code, key, vk, o) {
  o = o || {}
  const modifiers = (o.alt ? 1 : 0) | (o.ctrl ? 2 : 0) | (o.shift ? 8 : 0)
  await b.send('Input.dispatchKeyEvent', Object.assign({ type: o.text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers }, o.text ? { text: o.text } : {}))
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
  await sleep(250)
}
const KEYS = { B: ['KeyB', 'b', 66], J: ['KeyJ', 'j', 74], W: ['KeyW', 'w', 87], N: ['KeyN', 'n', 78], M: ['KeyM', 'm', 77], Period: ['Period', '.', 190], Comma: ['Comma', ',', 188],
  PageDown: ['PageDown', 'PageDown', 34], PageUp: ['PageUp', 'PageUp', 33], D1: ['Digit1', '1', 49], D2: ['Digit2', '2', 50], Slash: ['Slash', '/', 191] }
const altKey = (b, name) => press(b, ...KEYS[name], { alt: true })
const typeLetter = (b, ch) => press(b, 'Key' + ch.toUpperCase(), ch, ch.toUpperCase().charCodeAt(0), { text: ch })
const blur = (b) => b.ev('document.activeElement && document.activeElement.blur(); true')
const confirmButton = (b) => b.ev('(() => { const bs = [...document.querySelectorAll("[role=alertdialog] button")].filter((x) => x.innerText.trim() !== "Cancel"); bs[bs.length - 1].click(); return true })()')
const selectValue = (b, id, value) => b.ev('(() => { const s = document.getElementById(' + q(id) + '); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(s, ' + q(value) + '); s.dispatchEvent(new Event("change", { bubbles: true })); return true })()')

async function main() {
  const app = await startHub()
  const b = await startEdge()
  await b.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__ws = []; const W = window.WebSocket; window.WebSocket = class extends W { constructor(...a) { super(...a); window.__ws.push(this) } }" })
  try {
    await b.size(1440, 900, false)
    await b.go(URL + '?t=' + TOKEN)
    await until(() => b.ev('document.body.innerText.includes("Fix the login page")'), 15000, 'the chats')
    await b.ev('localStorage.removeItem("hub.desk"); localStorage.removeItem("hub.layout"); localStorage.removeItem("hub.deskPanelTab"); true')
    await b.go(URL)
    await until(() => has(b, '[data-desk]'), 8000, 'the PC layout')
    await until(() => b.ev('document.body.innerText.includes("Fix the login page")'), 15000, 'the chats again')

    await openChatFromSidebar(b, 'Fix the login page')
    await until(() => count(b, '[data-command]').then((n) => n === 3), 8000, 'the commands of chat A')
    const tabLabels = await b.ev('[...document.querySelectorAll("[data-panel-tab]")].map((e) => e.dataset.panelTab + ":" + e.getAttribute("aria-selected")).join(",")')
    check('the panel has two tabs, Commands and Scripts, with Commands showing', tabLabels === 'commands:true,scripts:false', tabLabels)
    check('Commands lists the chat\'s commands as before', await has(b, '[role=log]'))

    await b.click('[data-panel-tab=scripts]')
    await until(() => text(b, PANEL).then((t) => /turned off/i.test(t)), 6000, 'the turned-off notice')
    check('Scripts with the PC\'s scripts switched off says "turned off", with a way to Settings', (await panelTabNow(b)) === 'scripts' && /turned off/i.test(await text(b, PANEL)) && /Open Settings/.test(await text(b, PANEL)))
    await b.shot('panel-scripts-off-light')

    app.pcAccess.set({ actions: true })
    await b.reload()
    await until(() => has(b, '[data-desk]'), 8000, 'after the reload')
    await until(() => text(b, PANEL).then((t) => /hello/.test(t) && /count/.test(t)), 8000, 'the scripts listed')
    const listed = await text(b, PANEL)
    check('Scripts lists the chat\'s scripts (hello, count) with a Run button each', /hello/.test(listed) && /count/.test(listed) && (await count(b, PANEL + ' button[aria-label^="Run "]')) === 2 && /shop/.test(listed), listed)
    check('and no run yet, so no "Recent runs"', !/Recent runs/i.test(listed))

    await b.click(PANEL + ' button[aria-label^="Run "]')
    await until(() => dialogOpen(b), 4000, 'the run confirmation')
    check('Run asks first, and nothing has run yet', (await count(b, '[role=alertdialog]')) === 1 && !/Recent runs/i.test(await text(b, PANEL)) && app.actions.actionRuns().runs.length === 0, JSON.stringify(app.actions.actionRuns()))
    await b.shot('panel-run-ask-light')
    await b.click('[role=alertdialog] button', 'Cancel')
    await sleep(300)
    check('Cancel: still nothing run, the list stays', !(await dialogOpen(b)) && app.actions.actionRuns().runs.length === 0 && (await count(b, PANEL + ' button[aria-label^="Run "]')) === 2)
    await b.click(PANEL + ' button[aria-label^="Run "]')
    await until(() => dialogOpen(b), 4000, 'the run confirmation again')
    await confirmButton(b)
    await until(() => has(b, PANEL + ' pre[aria-label=Output]'), 8000, 'the run in the panel')
    await until(() => text(b, PANEL + ' pre[aria-label=Output]').then((t) => /hello from the shop script|counting 5/.test(t)), 15000, 'the output')
    const out = await text(b, PANEL + ' pre[aria-label=Output]')
    check('confirming runs it, and its output shows in the panel itself (no new tab)', /hello from the shop script|counting 5/.test(out) && (await count(b, '[data-tab]')) === 1 && app.actions.actionRuns().runs.length === 1, out)
    await sleep(800)
    await b.shot('panel-run-output-light')
    await b.size(1440, 900, true)
    await b.shot('panel-run-output-dark')
    await b.size(1440, 900, false)
    await b.click(PANEL + ' button[aria-label="Back to the scripts"]')
    await until(() => text(b, PANEL).then((t) => /Recent runs/i.test(t)), 6000, 'Recent runs')
    check('Back to the scripts shows the list again, with the earlier run under "Recent runs"', /Recent runs/i.test(await text(b, PANEL)) && (await count(b, PANEL + ' button[aria-label^="Run "]')) === 2)
    await b.ev('(() => { const h = [...document.querySelectorAll("section[aria-label=Panel] h2")].find((e) => /recent runs/i.test(e.innerText)); h.closest("section").querySelector("button").dataset.t = "earlier-run"; return true })()')
    await b.click('[data-t=earlier-run]')
    await until(() => has(b, PANEL + ' pre[aria-label=Output]'), 6000, 'the earlier run opened')
    check('an earlier run opens in the panel with its output', /hello from the shop script|counting 5/.test(await text(b, PANEL + ' pre[aria-label=Output]')))
    await b.click(PANEL + ' button[aria-label="Back to the scripts"]')
    await b.shot('panel-scripts-runs-light')
    await b.size(1440, 900, true)
    await b.shot('panel-scripts-runs-dark')
    await b.size(1440, 900, false)

    await openChatFromSidebar(b, 'Write the launch email')
    await until(() => focusedTab(b).then((t) => t.includes(B)), 6000, 'chat B')
    await until(() => text(b, PANEL).then((t) => !/hello/.test(t) && t.trim().length > 12), 8000, 'the scripts of chat B')
    check('another chat (a folder with no package.json) lists none of shop\'s scripts and has no runs', !/hello/.test(await text(b, PANEL)) && !/Recent runs/i.test(await text(b, PANEL)), await text(b, PANEL))
    await openChatFromSidebar(b, 'Fix the login page')
    await until(() => text(b, PANEL).then((t) => /hello/.test(t)), 8000, 'shop\'s scripts again')

    await b.reload()
    await until(() => has(b, '[data-desk]'), 8000, 'after the reload')
    check('a reload comes back to the Scripts tab', (await panelTabNow(b)) === 'scripts' && (await hash(b)).includes(A))
    await b.click('[data-panel-tab=commands]')
    await b.reload()
    await until(() => has(b, '[data-desk]'), 8000, 'after the second reload')
    check('and, once Commands is chosen, to Commands', (await panelTabNow(b)) === 'commands')
    await b.click('[data-panel-tab=scripts]')
    await b.ev('document.querySelector("[data-panel-tab=scripts]").focus(); true')
    await press(b, 'ArrowLeft', 'ArrowLeft', 37)
    check('the left arrow key moves from Scripts to Commands', (await panelTabNow(b)) === 'commands')

    await b.click('[data-panel-tab=scripts]')
    app.pcAccess.set({ actions: false })
    await b.reload()
    await until(() => has(b, '[data-desk]'), 8000, 'after the reload')
    await until(() => text(b, PANEL).then((t) => /turned off/i.test(t)), 8000, 'turned off again')
    check('switching scripts off at the PC shows the notice again', /turned off/i.test(await text(b, PANEL)))
    app.pcAccess.set({ actions: true })
    await b.reload()
    await until(() => has(b, '[data-desk]'), 8000, 'after the reload')
    await until(() => text(b, PANEL).then((t) => /hello/.test(t)), 8000, 'on again')
    for (const t of (await tabIds(b)).split(',')) await b.click('[data-tab-box="' + t + '"] button[aria-label^="Close"]')
    await until(() => count(b, '[data-tab]').then((n) => n === 0), 6000, 'no tabs')
    check('with no chat showing, Scripts says so', /No chat is showing/.test(await text(b, PANEL)), await text(b, PANEL))

    await openChatFromSidebar(b, 'Fix the login page')
    await openChatFromSidebar(b, 'Write the launch email')
    await until(() => count(b, '[data-tab]').then((n) => n === 2), 6000, 'two tabs')
    const [t1, t2] = (await tabIds(b)).split(',')
    await blur(b)
    await altKey(b, 'B')
    check('Alt+B hides the sidebar', !(await sidebarOpen(b)))
    await altKey(b, 'B')
    check('and shows it again', await sidebarOpen(b))
    await altKey(b, 'J')
    check('Alt+J hides the bottom panel', !(await panelOpen(b)))
    await altKey(b, 'J')
    check('and shows it again', await panelOpen(b))
    check('the chat showing is the second tab', (await focusedTab(b)) === t2)
    await altKey(b, 'Period')
    check('Alt+. goes to the next tab (wrapping round)', (await focusedTab(b)) === t1 && (await hash(b)).includes(t1.replace('chat:', '')))
    await altKey(b, 'Comma')
    check('Alt+, goes to the previous tab (wrapping round)', (await focusedTab(b)) === t2)
    await altKey(b, 'PageUp')
    check('Alt+PageUp goes to the previous tab', (await focusedTab(b)) === t1)
    await altKey(b, 'PageDown')
    check('Alt+PageDown goes to the next tab', (await focusedTab(b)) === t2)
    await altKey(b, 'D2')
    check('Alt+2 shows the Scripts tab of the panel', (await panelTabNow(b)) === 'scripts')
    await altKey(b, 'D1')
    check('Alt+1 shows the Commands tab', (await panelTabNow(b)) === 'commands')
    await altKey(b, 'J')
    await altKey(b, 'D2')
    check('Alt+2 with the panel hidden shows the panel as well', (await panelOpen(b)) && (await panelTabNow(b)) === 'scripts')
    await altKey(b, 'D1')
    await until(() => has(b, 'main[aria-label=Tab] textarea'), 6000, 'the message box')
    await blur(b)
    await altKey(b, 'M')
    check('Alt+M puts the cursor in the message box', await messageFocused(b))

    const state = async () => JSON.stringify([await sidebarOpen(b), await panelOpen(b), await tabIds(b), await focusedTab(b), await hash(b), await panelTabNow(b)])
    const before = await state()
    for (const ch of 'bjwnm12') await typeLetter(b, ch)
    await press(b, 'Period', '.', 190, { text: '.' })
    await press(b, 'Comma', ',', 188, { text: ',' })
    await press(b, 'Slash', '?', 191, { shift: true, text: '?' })
    const typed = await b.ev('document.activeElement.value')
    const after = await state()
    check('plain letters (and . , ?) typed in the message box land in it and fire no shortcut', typed === 'bjwnm12.,?' && before === after && !(await sheetOpen(b)), typed + ' ' + before + ' ' + after)
    await b.ev('(() => { const t = document.activeElement; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(t, ""); t.dispatchEvent(new Event("input", { bubbles: true })); return true })()')
    await altKey(b, 'B')
    check('an Alt shortcut does work while the cursor is in the message box', !(await sidebarOpen(b)) && (await messageFocused(b)))
    await altKey(b, 'B')
    await press(b, 'KeyW', 'w', 87, { ctrl: true })
    await press(b, 'KeyN', 'n', 78, { ctrl: true })
    await press(b, 'KeyB', 'b', 66, { ctrl: true, alt: true })
    check('Ctrl with a shortcut key does nothing (the browser keeps Ctrl+W, Ctrl+N)', (await sidebarOpen(b)) && (await tabIds(b)) === t1 + ',' + t2 && !(await sheetOpen(b)))

    await blur(b)
    await altKey(b, 'N')
    await until(() => focusedTab(b).then((t) => t === 'new'), 6000, 'the new chat tab')
    check('Alt+N opens New chat as a tab', (await focusedTab(b)) === 'new' && (await hash(b)) === '#new')
    await altKey(b, 'W')
    await until(() => focusedTab(b).then((t) => t !== 'new'), 6000, 'the tab closed')
    check('Alt+W closes the focused tab, and a neighbour is focused', (await tabIds(b)) === t1 + ',' + t2 && !!(await focusedTab(b)))

    await blur(b)
    await press(b, 'Slash', '?', 191, { shift: true, text: '?' })
    await until(() => sheetOpen(b), 4000, 'the shortcuts list')
    const list = await text(b, '[role=dialog]')
    check('? (with no field in use) opens the shortcuts list, naming every action and its keys', /Keyboard shortcuts/.test(list) && (await count(b, '[data-shortcut]')) === 10 && /Alt\+B/.test(list) && /Alt\+W/.test(list) && /Alt\+M/.test(list), list)
    await b.shot('panel-shortcuts-light')
    await b.size(1440, 900, true)
    await b.shot('panel-shortcuts-dark')
    await b.size(1440, 900, false)
    const sideBefore = await sidebarOpen(b)
    await altKey(b, 'B')
    check('with the list open, a shortcut does nothing', (await sidebarOpen(b)) === sideBefore)
    await press(b, 'Escape', 'Escape', 27)
    await until(async () => !(await sheetOpen(b)), 4000, 'the list closed')
    check('Escape closes the list', !(await sheetOpen(b)))
    await altKey(b, 'Slash')
    await until(() => sheetOpen(b), 4000, 'the list by Alt+/')
    check('Alt+/ opens it too', await sheetOpen(b))
    await press(b, 'Escape', 'Escape', 27)
    await until(async () => !(await sheetOpen(b)), 4000, 'closed again')
    await b.click('nav[aria-label=Activities] button[aria-label=Settings]')
    await until(() => focusedTab(b).then((t) => t === 'settings'), 6000, 'Settings')
    check('Settings has a Layout part with its choices, and a Keyboard shortcuts button', (await text(b, 'main[aria-label=Tab]')).includes('Layout') && (await b.ev('[...document.querySelectorAll("#layout-choice option")].map((o) => o.value + ":" + o.innerText).join(",")')) === 'auto:Automatic,phone:Phone,desk:PC' && /Keyboard shortcuts/.test(await text(b, 'main[aria-label=Tab]')))
    await b.ev('document.getElementById("layout-choice").scrollIntoView(); true')
    await b.shot('panel-settings-layout-light')
    await b.size(1440, 900, true)
    await b.shot('panel-settings-layout-dark')
    await b.size(1440, 900, false)
    await b.click('main[aria-label=Tab] button', 'Show')
    await until(() => sheetOpen(b), 4000, 'the list from Settings')
    check('the Show button in Settings opens the shortcuts list', await sheetOpen(b))
    await press(b, 'Escape', 'Escape', 27)
    await until(async () => !(await sheetOpen(b)), 4000, 'closed from Settings')

    {
      const realDialog = '[role=dialog]:not([data-slot=toast]), [role=alertdialog]:not([data-slot=toast]), [role=menu]'
      const notice = (text) => b.ev('window.__ws[window.__ws.length - 1].dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "accountDone", ok: true, text: ' + q(text) + ' }) })); true')
      await blur(b)
      if (!(await sidebarOpen(b))) await altKey(b, 'B')
      await notice('A test notice')
      await until(() => has(b, '[data-slot=toast]'), 4000, 'a notice (toast)').catch(() => {})
      check('a notice is showing, and it is drawn as a dialog (the fault was there)', (await has(b, '[data-slot=toast][role=dialog], [data-slot=toast][role=alertdialog]')) && !(await has(b, realDialog)))
      await altKey(b, 'B')
      check('while a notice shows, Alt+B still hides the sidebar', !(await sidebarOpen(b)))
      await altKey(b, 'B')
      check('and Alt+B shows it again, the notice still there', (await sidebarOpen(b)) && (await has(b, '[data-slot=toast]')))
      await altKey(b, 'J')
      await altKey(b, 'J')
      check('Alt+J works while a notice shows', await panelOpen(b))
      await press(b, 'Slash', '?', 191, { shift: true, text: '?' })
      await until(() => has(b, realDialog), 4000, 'the shortcuts list, with a notice showing').catch(() => {})
      check('? opens the shortcuts list while a notice shows', await has(b, realDialog))
      const sideWas = await sidebarOpen(b)
      await altKey(b, 'B')
      check('a real dialog (the shortcuts list) still switches the shortcuts off', (await sidebarOpen(b)) === sideWas)
      await press(b, 'Escape', 'Escape', 27)
      await until(async () => !(await has(b, realDialog)), 4000, 'the list closed').catch(() => {})

      await blur(b)
      await press(b, 'Slash', '_', 189, { shift: true, text: '_' })
      check('Shift and the key that types an underscore (the ? place on a US keyboard) does not open the list', !(await has(b, realDialog)))
      await press(b, 'Minus', '?', 219, { shift: true, text: '?' })
      await until(() => has(b, realDialog), 4000, 'the list from a German ?').catch(() => {})
      check('the real ? on a German keyboard (Shift and the key beside 0) opens the list', await has(b, realDialog))
      await press(b, 'Escape', 'Escape', 27)
      await until(async () => !(await has(b, realDialog)), 4000, 'closed').catch(() => {})
      await press(b, 'KeyV', 'b', 66, { alt: true })
      check('Alt and the key marked B, wherever it sits (here the V place), hides the sidebar', !(await sidebarOpen(b)))
      await press(b, 'KeyB', 'v', 86, { alt: true })
      check('and the B place, marked V here, is not the shortcut', !(await sidebarOpen(b)))
      await press(b, 'KeyV', 'b', 66, { alt: true })
      check('Alt and the key marked B shows it again', await sidebarOpen(b))

      const mac = { userAgent: await b.ev('navigator.userAgent'), platform: 'MacIntel', userAgentMetadata: { platform: 'macOS', platformVersion: '14.0.0', architecture: 'arm', model: '', mobile: false } }
      await b.send('Emulation.setUserAgentOverride', mac)
      await b.reload()
      await until(() => has(b, '[data-desk]'), 8000, 'the PC layout as a Mac').catch(() => {})
      await until(() => has(b, 'main[aria-label=Tab] textarea'), 8000, 'the message box as a Mac').catch(() => {})
      check('this browser says it is a Mac', (await b.ev('navigator.userAgentData && navigator.userAgentData.platform')) === 'macOS')
      await b.click('[data-tab="' + t1 + '"]')
      await until(() => has(b, 'main[aria-label=Tab] textarea'), 8000, 'a chat with its message box')
      await sleep(1200)
      await b.ev('document.querySelector("main[aria-label=Tab] textarea")?.focus(); true')
      check('the cursor is in the message box', (await b.ev('document.activeElement.tagName')) === 'TEXTAREA')
      const sideMac = await sidebarOpen(b)
      await press(b, 'KeyB', '∫', 66, { alt: true, text: '∫' })
      check('on a Mac, Option+B in the message box types its sign and does not hide the sidebar', (await sidebarOpen(b)) === sideMac && (await b.ev('document.activeElement.value')) === '∫', JSON.stringify([sideMac, await sidebarOpen(b), await b.ev('document.activeElement.tagName + ":" + document.activeElement.value')]))
      await b.ev('(() => { const t = document.activeElement; if (!t || t.tagName !== "TEXTAREA") return false; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(t, ""); t.dispatchEvent(new Event("input", { bubbles: true })); return true })()')
      const tabBefore = await focusedTab(b)
      await altKey(b, 'PageDown')
      check('on a Mac, Option+PageDown still works in the message box (it types nothing)', (await focusedTab(b)) !== tabBefore)
      await altKey(b, 'PageUp')
      await b.ev('document.activeElement && document.activeElement.blur(); true')
      await press(b, 'KeyB', '∫', 66, { alt: true })
      check('on a Mac, with the cursor out of the box, Option+B is the shortcut', (await sidebarOpen(b)) !== sideMac, JSON.stringify([sideMac, await sidebarOpen(b)]))
      await press(b, 'KeyB', '∫', 66, { alt: true })
      await press(b, 'Slash', '?', 191, { shift: true, text: '?' })
      await until(() => has(b, realDialog), 4000, 'the list as a Mac').catch(() => {})
      const macList = await text(b, realDialog)
      check('on a Mac the shortcuts list says Option, not Alt', /Option\+B/.test(macList) && !/Alt\+B/.test(macList) && /Option types a character/.test(macList), macList.slice(0, 200))
      await press(b, 'Escape', 'Escape', 27)
      await until(async () => !(await has(b, realDialog)), 4000, 'closed').catch(() => {})
      await b.send('Emulation.setUserAgentOverride', { userAgent: mac.userAgent, platform: 'Win32', userAgentMetadata: { platform: 'Windows', platformVersion: '10.0.0', architecture: 'x86', model: '', mobile: false } })
      await b.reload()
      await until(() => has(b, '[data-desk]'), 8000, 'the PC layout again').catch(() => {})

      await blur(b)
      const sep = (name) => 'div[role=separator][aria-label="' + name + '"]'
      const val = (name) => b.ev('Number((document.querySelector(' + q(sep(name)) + ') || document.body).getAttribute("aria-valuenow"))')
      const shadow = (name) => b.ev('(() => { const e = document.querySelector(' + q(sep(name)) + '); return e ? getComputedStyle(e).boxShadow : "missing" })()')
      for (const name of ['Sidebar width', 'Panel height']) {
        if (!(await has(b, sep(name)))) await altKey(b, name === 'Panel height' ? 'J' : 'B')
        check(name + ' is a named separator with its size, least and most', (await has(b, sep(name))) && !!(await b.ev('(() => { const e = document.querySelector(' + q(sep(name)) + '); return e.tabIndex === 0 && e.getAttribute("aria-valuemin") && e.getAttribute("aria-valuemax") && e.getAttribute("aria-valuenow") && e.getAttribute("aria-orientation") })()')))
        check(name + ' shows no ring when it does not have the cursor', (await shadow(name)) === 'none', await shadow(name))
        await press(b, 'Tab', 'Tab', 9)
        await b.ev('document.querySelector(' + q(sep(name)) + ')?.focus(); true')
        check(name + ' with the cursor on it has a visible ring (3 px)', (await b.ev('document.querySelector(' + q(sep(name)) + ').matches(":focus-visible")')) && /\b3px\b/.test(await shadow(name)), await shadow(name))
      }
      const grow = async (name, keyName, vk, o) => { const v0 = await val(name); await press(b, keyName, keyName, vk, o); return (await val(name)) - v0 }
      await b.ev('document.querySelector(' + q(sep('Sidebar width')) + ')?.focus(); true')
      const w0 = await val('Sidebar width')
      check('Sidebar width: Arrow Right widens by 16', (await grow('Sidebar width', 'ArrowRight', 39)) === 16)
      check('Sidebar width: Arrow Left narrows by 16', (await grow('Sidebar width', 'ArrowLeft', 37)) === -16)
      check('Sidebar width: Shift and Arrow Right widens by 64', (await grow('Sidebar width', 'ArrowRight', 39, { shift: true })) === 64)
      check('the sidebar really is that wide', Math.abs((await b.ev('document.querySelector("aside[aria-label=Chats]").getBoundingClientRect().width')) - (await val('Sidebar width'))) <= 1)
      await press(b, 'Home', 'Home', 36)
      const least = await val('Sidebar width')
      await press(b, 'End', 'End', 35)
      const most = await val('Sidebar width')
      check('Sidebar width: Home goes to the least and End to the most', least < w0 && most > least && least === Number(await b.ev('document.querySelector(' + q(sep('Sidebar width')) + ').getAttribute("aria-valuemin")')) && most === Number(await b.ev('document.querySelector(' + q(sep('Sidebar width')) + ').getAttribute("aria-valuemax")')), least + ' ' + most)
      await b.ev('document.querySelector(' + q(sep('Panel height')) + ')?.focus(); true')
      check('Panel height: Arrow Up makes the panel 16 px taller', (await grow('Panel height', 'ArrowUp', 38)) === 16)
      check('Panel height: Arrow Down makes it 16 px shorter', (await grow('Panel height', 'ArrowDown', 40)) === -16)
      check('the panel really is that tall', Math.abs((await b.ev('document.querySelector("section[aria-label=Panel]").getBoundingClientRect().height')) - (await val('Panel height'))) <= 1)
      await b.shot('panel-resizer-focus-light')
      await b.click('nav[aria-label=Activities] button[aria-label=Settings]')
      await until(() => focusedTab(b).then((t) => t === 'settings'), 6000, 'Settings again')
    }

    await selectValue(b, 'layout-choice', 'phone')
    await until(async () => !(await has(b, '[data-desk]')), 4000, 'the phone layout')
    check('choosing Phone switches to the phone app at once, on a wide window', !(await has(b, '[data-desk]')) && (await has(b, 'header button[aria-label=Back]')) && (await b.ev('document.getElementById("layout-choice").value')) === 'phone')
    check('the phone\'s Settings has the Layout choice too, but no shortcuts button', (await b.ev('!!document.getElementById("layout-choice")')) && !/Keyboard shortcuts/.test(await b.ev('document.body.innerText')))
    await b.reload()
    await until(() => has(b, 'header'), 8000, 'after the reload')
    check('after a reload it is still the phone app (Phone is kept on this device)', !(await has(b, '[data-desk]')) && (await b.ev('localStorage.getItem("hub.layout")')) === 'phone')
    await b.size(390, 844, false)
    await selectValue(b, 'layout-choice', 'desk')
    await until(() => has(b, '[data-desk]'), 4000, 'the PC layout on a narrow window')
    check('choosing PC switches to the PC layout at once, even on a narrow window', (await has(b, '[data-desk]')) && (await b.ev('localStorage.getItem("hub.layout")')) === 'desk')
    await b.reload()
    await until(() => has(b, '[data-desk]'), 8000, 'after the reload (PC)')
    check('after a reload it is still the PC layout', await has(b, '[data-desk]'))
    await b.size(1440, 900, false)
    await until(() => has(b, '#layout-choice'), 6000, 'Settings in the PC layout')
    await selectValue(b, 'layout-choice', 'auto')
    const desk1440 = await has(b, '[data-desk]')
    await b.size(390, 844, false)
    await until(async () => !(await has(b, '[data-desk]')), 4000, 'the phone app at 390').catch(() => {})
    check('Automatic follows the window: the PC layout at 1440, the phone app at 390', desk1440 && !(await has(b, '[data-desk]')))
    check('and the saved choice is Automatic again', (await b.ev('localStorage.getItem("hub.layout")')) === 'auto')
    await b.size(1440, 900, false)
    await until(() => has(b, '[data-desk]'), 4000, 'the PC layout again')

    await b.drag('[role=separator][aria-label="Sidebar width"]', 400, 0)
    const wide = await b.ev('JSON.parse(localStorage.getItem("hub.desk")).sidebarWidth')
    check('at 1440 the sidebar can be dragged to its widest (560)', wide === 560 && (await width(b, 'aside[aria-label=Chats]')) === 560, wide + ' ' + (await width(b, 'aside[aria-label=Chats]')))
    await b.size(1024, 768, false)
    const mid = await width(b, 'main[aria-label=Tab]')
    const side = await width(b, 'aside[aria-label=Chats]')
    check('at 1024 px the sidebar gives way and the middle keeps at least 520 px', mid >= 520 && side < 560 && side >= 200, 'middle ' + mid + ', sidebar ' + side)
    check('what was set is kept (560), only the drawn width gave way', (await b.ev('JSON.parse(localStorage.getItem("hub.desk")).sidebarWidth')) === 560)
    await b.shot('panel-1024-wide-sidebar-light')
    await b.size(1024, 768, true)
    await b.shot('panel-1024-wide-sidebar-dark')
    await b.size(1440, 900, false)
    check('widen the window again and the sidebar is back at 560', (await width(b, 'aside[aria-label=Chats]')) === 560)
    await b.drag('[role=separator][aria-label="Sidebar width"]', -260, 0)

    const rowH = await b.ev('Math.round(document.querySelector("aside[aria-label=Chats] [data-slot=item]").getBoundingClientRect().height)')
    check('chat rows in the sidebar are tight (at most 52 px)', rowH <= 52, String(rowH))

    for (const t of (await tabIds(b)).split(',')) await b.click('[data-tab-box="' + t + '"] button[aria-label^="Close"]')
    await until(() => count(b, '[data-tab]').then((n) => n === 0), 6000, 'tabs closed')
    const strip = '[role=tablist][aria-label="Open tabs"]'
    for (const title of TITLES) await openChatFromSidebar(b, title)
    await until(() => count(b, '[data-tab]').then((n) => n >= 12), 10000, 'twelve tabs')
    const inView = (id) => b.ev('(() => { const s = document.querySelector(' + q(strip) + ').getBoundingClientRect(); const t = document.querySelector("[data-tab-box=" + JSON.stringify(' + q(id) + ') + "]").getBoundingClientRect(); return t.left >= s.left - 1 && t.right <= s.right + 1 })()')
    const ids = (await tabIds(b)).split(',')
    const overflow = await b.ev('(() => { const s = document.querySelector(' + q(strip) + '); return s.scrollWidth > s.clientWidth + 20 })()')
    const narrowest = await b.ev('Math.min(...[...document.querySelectorAll("[data-tab-box]")].map((e) => e.getBoundingClientRect().width))')
    check('with twelve tabs the strip scrolls sideways, and no tab is squeezed below 112 px', ids.length === 12 && overflow && narrowest >= 112, ids.length + ' tabs, ' + narrowest + ' px')
    check('the focused tab (the last opened) is in view', (await focusedTab(b)) === ids[11] && (await inView(ids[11])))
    await b.shot('panel-tabs-scroll-light')
    await b.size(1440, 900, true)
    await b.shot('panel-tabs-scroll-dark')
    await b.size(1440, 900, false)
    await altKey(b, 'Period')
    check('Alt+. from the last wraps to the first, and the strip scrolls it into view', (await focusedTab(b)) === ids[0] && (await inView(ids[0])) && (await b.ev('document.querySelector(' + q(strip) + ').scrollLeft')) < 5)
    for (let i = 0; i < 6; i++) await altKey(b, 'PageDown')
    check('six tabs along, the focused one is in view', (await focusedTab(b)) === ids[6] && (await inView(ids[6])))
    await altKey(b, 'PageUp')
    await altKey(b, 'PageUp')
    check('and going back keeps it in view', (await focusedTab(b)) === ids[4] && (await inView(ids[4])))

    await b.ev('localStorage.removeItem("hub.layout"); true')
    await b.size(390, 844, false)
    await b.go(URL)
    await until(() => b.ev('document.body.innerText.includes("Fix the login page")'), 15000, 'the phone list')
    check('phone size: the list screen as today, with no shell', !(await has(b, '[data-desk]')) && (await b.ev('document.querySelector("h1").innerText')) === 'Awaydesk' && !(await has(b, 'footer[aria-label=Status]')) && !(await has(b, PANEL)))
    check('phone size: the screen is the window\'s height, and its chat rows are the roomy cards', (await b.ev('document.querySelector("header").parentElement.classList.contains("h-dvh")')) &&
      (await b.ev('Math.round(document.querySelector("[data-slot=item]").getBoundingClientRect().height)')) > 56)
    await b.click('button[aria-label="Open Fix the login page"]')
    await until(() => hash(b).then((h) => h.includes(A)), 6000, 'phone chat')
    await altKey(b, 'B')
    await altKey(b, 'N')
    await altKey(b, 'Slash')
    check('phone size: a chat opens as a screen with Back, and no key shortcut does anything', (await has(b, 'header button[aria-label=Back]')) && (await hash(b)).includes(A) && !(await sheetOpen(b)))
    await b.shot('panel-phone-chat-light')
    await b.click('header button[aria-label=Back]')
    await until(() => hash(b).then((h) => h === ''), 4000, 'back to the list')
    await b.go(URL + '#settings')
    await until(() => b.ev('document.body.innerText.includes("Layout")'), 8000, 'phone Settings')
    const dup = await b.ev('(document.body.innerText.match(/Remote access isn.t set up on this PC/g) || []).length')
    check('phone size, Settings: the "Remote access isn\'t set up" sentence shows twice here as well (a plain repeat, not the PC layout)', dup === 2, String(dup))
    await b.ev('document.getElementById("layout-choice").scrollIntoView(); true')
    await b.shot('panel-phone-settings-light')
    await b.size(390, 844, true)
    await b.shot('panel-phone-settings-dark')

    const csp = await b.ev('window.__csp')
    check('no CSP reports', Array.isArray(csp) && csp.length === 0, JSON.stringify(csp))
    check('no console errors or exceptions', b.problems.length === 0, b.problems.join(' | '))
  } catch (e) {
    await b.shot('panel-_failure').catch(() => {})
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
  try { fs.rmSync(WORK, { recursive: true, force: true }) } catch {  }
  process.exit(failed ? 1 : 0)
}).catch((e) => {
  try { fs.rmSync(WORK, { recursive: true, force: true }) } catch {  }
  console.log('\nFAILED: ' + (e && e.stack || e))
  console.log(passed + ' passed, ' + (failed + 1) + ' failed')
  process.exit(1)
})
