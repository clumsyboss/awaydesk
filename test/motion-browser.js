const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-motion-'))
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
const SHOTS = process.env.SHOTS || path.join(__dirname, '..', 'shots', 'hub-motion')
fs.mkdirSync(SHOTS, { recursive: true })

const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p))
assert.ok(EDGE, 'Edge not found')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Accounts } = require('../src/accounts')
const { Chats } = require('../src/chats')
const { Push } = require('../src/push')
const { installFakeSwitcher } = require('./fake-switcher')

const PORT = 9476
const DEBUG_PORT = 9383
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
for (let i = 0; i < 28; i++) chatFile('c' + i.toString(16).padStart(7, '0') + '-1111-4222-8333-444444444444', 'Extra chat ' + (i + 1), 'extra' + i, [['ls', 'a.txt']], 40 + i)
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
const hash = (b) => b.ev('location.hash')
const move = (b) => b.ev('(document.querySelector(".screen-motion") || { dataset: {} }).dataset.move || ""')
const screenAnims = (b) => b.ev('(document.querySelector(".screen-motion") ? document.querySelector(".screen-motion").getAnimations().map((a) => a.animationName) : []).join(",")')
const reduce = (b, on) => b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: on ? 'reduce' : 'no-preference' }] })
async function tap(b, selector, text) {
  await b.box(selector, text)
  await b.ev('(() => { const e = [...document.querySelectorAll(' + q(selector) + ')].find((x) => x.getClientRects().length); if (e) e.scrollIntoView({ block: "center" }); return true })()')
  const p = await b.box(selector, text)
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 })
}
async function key(b, k) {
  for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 })
}
async function sawAttr(b, selector, attr, trigger, wait = 700) {
  await b.ev('(() => { window.__saw = false; const look = () => { if (document.querySelector(' + q(selector + '[' + attr + ']') + ')) window.__saw = true }; window.__obs = new MutationObserver((records) => { look(); for (const m of records) if (m.type === "attributes" && m.attributeName === ' + q(attr) + ' && m.target.matches(' + q(selector) + ')) window.__saw = true }); window.__obs.observe(document, { subtree: true, childList: true, attributes: true }); look(); return true })()')
  await trigger()
  await sleep(wait)
  return b.ev('(() => { window.__obs.disconnect(); return window.__saw })()')
}
const gone = (b, sel, ms) => until(async () => !(await has(b, sel)), ms || 2000, sel + ' to go')
const noneRunning = (b) => b.ev('document.getAnimations().filter((a) => a.playState === "running" && a.effect && a.effect.getKeyframes().some((k) => k.transform && k.transform !== "none")).length === 0')
const watchMoves = (b) => b.ev('(() => { window.__played = []; if (!window.__watching) { window.__watching = true; ' +
  'new MutationObserver((ms) => { for (const m of ms) if (m.target.classList?.contains("screen-motion") && m.target.dataset.move) window.__played.push("move:" + m.target.dataset.move) })' +
  '.observe(document.body, { attributes: true, attributeFilter: ["data-move"], subtree: true }); ' +
  'document.addEventListener("animationstart", (e) => { if (e.target.classList?.contains("screen-motion")) window.__played.push("anim:" + e.animationName) }, true) } return true })()')
const played = (b) => b.ev('(window.__played || []).join(",")')
const playedMove = (b, kind) => until(async () => { const p = (await played(b)).split(','); return p.includes('move:' + kind) && p.includes('anim:screen-' + kind) }, 3000, 'the ' + kind + ' move').then(() => true, () => false)
const style = (b, sel, prop) => b.ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? getComputedStyle(e)[' + q(prop) + '] : null })()')
const ROW_A = 'button[aria-label="Open Fix the login page"]'
const ROW_B = 'button[aria-label="Open Write the launch email"]'
const BACK = 'header button[aria-label=Back]'
const MENU = 'button[aria-label="Chat menu"]'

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
    check('the app opens with no move playing and nothing left on the screen', (await move(b)) === '' && (await screenAnims(b)) === '' && (await style(b, '.screen-motion', 'transform')) === 'none')
    check('the times and curves are variables in one place, read here as set', (await b.ev('(() => { const v = getComputedStyle(document.documentElement).getPropertyValue("--motion-screen").trim(); return v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000 })()')) === 240 &&
      /cubic-bezier|ease/.test(await b.ev('getComputedStyle(document.documentElement).getPropertyValue("--ease-enter")')))

    await watchMoves(b)
    await tap(b, ROW_A)
    await until(async () => (await hash(b)).endsWith(A), 4000, 'the chat')
    check('going to a chat plays the forward move', await playedMove(b, 'forward'), await played(b))
    await b.shot('phone-forward-midmove')
    await until(async () => (await move(b)) === '', 2000, 'the forward move to end')
    const box = await b.ev('(() => { const r = document.querySelector(".screen-motion").getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join() })()')
    check('it has ended and left nothing behind: no animation, no transform, no attribute, no style, the screen in its place', (await screenAnims(b)) === '' &&
      (await style(b, '.screen-motion', 'transform')) === 'none' && (await style(b, '.screen-motion', 'opacity')) === '1' && !(await has(b, '.screen-motion[style]')) && box === '0,0,390,844', box)
    await watchMoves(b)
    await tap(b, BACK)
    await until(async () => (await hash(b)) === '', 4000, 'the list')
    check('Back plays the back move', await playedMove(b, 'back'), await played(b))
    await until(async () => (await move(b)) === '', 2000, 'the back move to end')
    check('the back move left nothing behind either', (await screenAnims(b)) === '' && (await style(b, '.screen-motion', 'transform')) === 'none')

    await tap(b, ROW_A)
    await tap(b, BACK)
    await until(async () => (await hash(b)) === '' && (await has(b, ROW_A)), 5000, 'the list after two quick taps')
    await sleep(500)
    check('two taps in a row (open, then Back in the middle of the move) end on the list with nothing left playing', (await move(b)) === '' && (await screenAnims(b)) === '' && (await style(b, '.screen-motion', 'transform')) === 'none')
    await tap(b, ROW_B)
    await until(async () => (await hash(b)).endsWith(B), 4000, 'chat B')
    await tap(b, BACK)
    await tap(b, ROW_A)
    await until(async () => (await hash(b)).endsWith(A), 5000, 'chat A after fast taps')
    await sleep(500)
    check('a different chat opened right after Back is the chat shown, with its Back button', (await has(b, BACK)) && (await screenAnims(b)) === '')
    await b.click(BACK)
    await until(async () => (await hash(b)) === '', 4000, 'list again')

    await b.ev('document.querySelector("main").scrollTop = 600; true')
    await sleep(200)
    const top0 = await b.ev('document.querySelector("main").scrollTop')
    const label = await b.ev('(() => { const m = document.querySelector("main"); const mt = m.getBoundingClientRect().top; const e = [...m.querySelectorAll("button[aria-label^=\\"Open \\"]")].find((x) => x.getBoundingClientRect().top > mt + 40); return e.getAttribute("aria-label") })()')
    await b.click('button[aria-label=' + q(label) + ']')
    await until(async () => (await hash(b)) !== '', 4000, 'a far chat')
    await sleep(500)
    await b.click(BACK)
    await until(async () => (await hash(b)) === '', 4000, 'back to the far list')
    await sleep(500)
    const top1 = await b.ev('document.querySelector("main").scrollTop')
    check('the list keeps its place when coming back (' + top0 + ' then ' + top1 + ')', top0 > 200 && Math.abs(top1 - top0) <= 2)
    await b.ev('document.querySelector("main").scrollTop = 0; true')

    await b.click(ROW_A)
    await until(async () => (await hash(b)).endsWith(A), 4000, 'chat A')
    await sleep(500)
    await b.click(MENU)
    await b.box('[role=menuitem]', 'Files')
    await tap(b, '[role=menuitem]', 'Files')
    await until(() => has(b, '.layer-motion'), 3000, 'the layer')
    check('a layer (the chat\'s Files) rises over the chat', (await b.ev('document.querySelector(".layer-motion").getAnimations().map((a) => a.animationName).join()')) === 'layer-rise')
    await b.shot('phone-layer-midrise')
    await sleep(450)
    check('and has ended: no animation, in place', (await b.ev('document.querySelector(".layer-motion").getAnimations().length')) === 0 && (await style(b, '.layer-motion', 'transform')) === 'none')
    await tap(b, 'button[aria-label=Back]')
    await until(() => has(b, '.layer-motion[data-leaving]'), 1500, 'the layer falling')
    check('Back sends it down: it stays a moment, can neither be used nor reached, and the chat under it is usable at once', (await b.ev('document.querySelector(".layer-motion[data-leaving]").inert')) === true &&
      (await b.ev('document.querySelector("[aria-label=\\"Chat menu\\"]").closest("[inert]") === null')) && (await b.ev('document.querySelector(".layer-motion[data-leaving]").getAnimations().map((a) => a.animationName).join()')) === 'layer-fall')
    await gone(b, '.layer-motion', 2000)
    check('then it is gone, and the address is the chat\'s again', (await hash(b)).endsWith(A))

    const opened = await sawAttr(b, '[data-slot=dropdown-menu-content]', 'data-starting-style', () => b.click(MENU))
    check('a menu opens from a starting state', opened)
    check('and its move is the shared 120 ms', (await style(b, '[data-slot=dropdown-menu-content]', 'transitionDuration')) .startsWith('0.12s'), await style(b, '[data-slot=dropdown-menu-content]', 'transitionDuration'))
    const shut = await sawAttr(b, '[data-slot=dropdown-menu-content]', 'data-ending-style', () => key(b, 'Escape'))
    check('a menu closes through an ending state before it goes', shut)
    await gone(b, '[data-slot=dropdown-menu-content]', 2000)

    await b.click(BACK)
    await until(async () => (await hash(b)) === '', 4000, 'the list for a sheet')
    const MORE = 'button[aria-label="More for Fix the login page"]'
    const sheetIn = await sawAttr(b, '[data-slot=sheet-content]', 'data-starting-style', () => tap(b, MORE))
    const sheetTime = await style(b, '[data-slot=sheet-content]', 'transitionDuration')
    check('a sheet slides in from its edge', sheetIn && !!sheetTime && sheetTime.startsWith('0.2s'), sheetIn + ' ' + sheetTime + ' ' + (await b.ev('[...document.querySelectorAll("[role=dialog],[data-slot]")].map((e) => e.dataset.slot || e.getAttribute("role")).slice(0, 12).join()')))
    check('the dim behind it fades', (await style(b, '[data-slot=sheet-overlay]', 'transitionDuration')).startsWith('0.2s'))
    await sleep(300)
    await b.shot('phone-sheet')
    const sheetOut = await sawAttr(b, '[data-slot=sheet-content]', 'data-ending-style', () => key(b, 'Escape'))
    check('a sheet slides out before it goes', sheetOut)
    await gone(b, '[data-slot=sheet-content]', 2000)
    await b.click(ROW_A)
    await until(async () => (await hash(b)).endsWith(A), 4000, 'chat A again')
    await sleep(500)

    await b.click(MENU)
    await b.box('[role=menuitem]', 'Archive')
    const dialogIn = await sawAttr(b, '[role=alertdialog]', 'data-starting-style', () => tap(b, '[role=menuitem]', 'Archive'))
    check('a confirmation dialog grows in', dialogIn && (await style(b, '[role=alertdialog]', 'transitionDuration')).startsWith('0.2s'), await style(b, '[role=alertdialog]', 'transitionDuration'))
    const dialogOut = await sawAttr(b, '[role=alertdialog]', 'data-ending-style', () => key(b, 'Escape'))
    check('and shrinks out before it goes', dialogOut)
    await gone(b, '[role=alertdialog]', 2000)
    check('the chat is still there and the app answers after the dialog', (await hash(b)).endsWith(A) && (await has(b, MENU)))

    const toastIn = await sawAttr(b, '[data-slot=toast]', 'data-starting-style', async () => { http.get(URL + '?t=' + TOKEN, (r) => r.resume()).on('error', () => {}) }, 2500)
    check('a toast comes up from the bottom', toastIn)
    await until(() => has(b, '[data-slot=toast]'), 4000, 'a toast')
    check('and its move is on the shared time', (await style(b, '[data-slot=toast]', 'transitionDuration')).startsWith('0.2s'), await style(b, '[data-slot=toast]', 'transitionDuration'))
    const toastOut = await sawAttr(b, '[data-slot=toast]', 'data-ending-style', () => b.click('button[aria-label="Close toast"]'))
    check('a toast goes down before it is gone', toastOut)
    await gone(b, '[data-slot=toast]', 3000)

    const trigger = '[data-slot=trace-collapsible-trigger]'
    await until(() => has(b, trigger), 6000, 'a step list in the chat')
    const before = await b.ev('(() => { const t = document.querySelector(' + q(trigger) + '); t.scrollIntoView({ block: "center" }); return Math.round(t.getBoundingClientRect().top) })()')
    const samples = []
    const sampler = (async () => { for (let i = 0; i < 12; i++) { samples.push(await b.ev('(() => { const p = document.querySelector("[data-slot=trace-collapsible-content]"); return p ? Math.round(p.getBoundingClientRect().height) : -1 })()')); await sleep(15) } })()
    await tap(b, trigger)
    await sampler
    await sleep(400)
    const finalH = await b.ev('Math.round(document.querySelector("[data-slot=trace-collapsible-content]").getBoundingClientRect().height)')
    const after = await b.ev('Math.round(document.querySelector(' + q(trigger) + ').getBoundingClientRect().top)')
    check('a collapsible opens by height (' + samples.join(',') + ' then ' + finalH + ') and what is above it does not move', finalH > 20 && samples.some((h) => h > 0 && h < finalH) && after === before, before + ' ' + after)
    check('it has ended with nothing still animating', (await b.ev('document.querySelector("[data-slot=trace-collapsible-content]").getAnimations().length')) === 0)
    await b.click(BACK)
    await until(async () => (await hash(b)) === '', 4000, 'list')

    check('a button has a move for pressing on the shared time', (await style(b, 'button[aria-label="Menu"]', 'transitionDuration')).startsWith('0.12s'), await style(b, 'button[aria-label="Menu"]', 'transitionDuration'))
    const r = await b.box(ROW_A)
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
    await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', buttons: 1, clickCount: 1 })
    await sleep(150)
    const rowT = await b.ev('getComputedStyle(document.querySelector(' + q(ROW_A) + ').parentElement).transform')
    check('a chat row shrinks under the finger', /^matrix\(0\.9/.test(rowT), rowT)
    await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', buttons: 0, clickCount: 1 })
    await until(async () => (await hash(b)).endsWith(A), 4000, 'chat from the press')
    await until(async () => (await move(b)) === '', 2000, 'the move from the press to end')
    await b.click(BACK)
    await until(async () => (await hash(b)) === '', 4000, 'list')

    await b.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' })
    await tap(b, ROW_A)
    await until(async () => (await hash(b)).endsWith(A), 4000, 'chat on an iPhone')
    await until(async () => (await move(b)) === '', 2000, 'the forward move on an iPhone')
    await b.ev('history.back(); true')
    await until(async () => (await hash(b)) === '', 4000, 'the swipe back')
    check('a step the browser took itself (its swipe back) changes the screen with no move of ours on iOS', (await move(b)) === '' && (await screenAnims(b)) === '')
    await tap(b, ROW_A)
    await until(async () => (await hash(b)).endsWith(A), 4000, 'chat again')
    await sleep(400)
    await tap(b, BACK)
    await until(async () => (await hash(b)) === '', 4000, 'back by the app\'s own button')
    check('but the app\'s own Back button still plays its move on iOS', (await move(b)) === 'back' && (await screenAnims(b)) === 'screen-back', (await move(b)) + ' ' + (await screenAnims(b)))
    await b.send('Emulation.setUserAgentOverride', { userAgent: '' })
    await sleep(500)

    await reduce(b, true)
    await sleep(200)
    await tap(b, ROW_A)
    await until(async () => (await hash(b)).endsWith(A), 4000, 'chat with reduced motion')
    await sleep(60)
    check('with reduced motion no screen move plays', (await screenAnims(b)) === '' && (await noneRunning(b)) && (await style(b, '.screen-motion', 'transform')) === 'none')
    check('the shared times are almost nothing', (await b.ev('parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--motion-screen"))')) < 1)
    await b.click(MENU)
    await b.box('[role=menuitem]', 'Files')
    await b.click('[role=menuitem]', 'Files')
    await until(() => has(b, '.layer-motion'), 3000, 'the layer with reduced motion')
    check('a layer opens in place with no move', (await b.ev('document.querySelector(".layer-motion").getAnimations().length')) === 0 && (await style(b, '.layer-motion', 'transform')) === 'none')
    await b.click('button[aria-label=Back]')
    await gone(b, '.layer-motion', 1000)
    check('and goes at once, with nothing left standing', !(await has(b, '.layer-motion[data-leaving]')))
    await b.click(MENU)
    check('a menu opens and answers', await has(b, '[role=menu]'))
    await key(b, 'Escape')
    await sleep(300)
    await b.click(BACK)
    await until(async () => (await hash(b)) === '', 4000, 'back with reduced motion')
    check('Back works and plays nothing', (await screenAnims(b)) === '' && (await has(b, ROW_A)))
    await reduce(b, false)

    await b.size(1440, 900, false)
    await until(() => has(b, '[data-desk]'), 4000, 'the PC layout')
    check('at 1440x900 there is no sliding screen at all', !(await has(b, '.screen-motion')))
    await b.click('aside[aria-label=Chats] ' + ROW_A)
    await b.click('aside[aria-label=Chats] ' + ROW_B)
    await sleep(100)
    check('opening and switching tabs plays no move', (await noneRunning(b)) && (await b.ev('document.getAnimations().filter((a) => /screen-|layer-/.test(a.animationName || "")).length')) === 0)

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
