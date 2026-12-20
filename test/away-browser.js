const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-away-'))
process.env.CLAUDE_HUB_HOME = path.join(tmp, 'hub-home')
process.env.CLAUDE_HUB_WEB = process.env.AWAY_WEB || path.join(__dirname, '..', 'web', 'dist')
assert.ok(fs.existsSync(path.join(process.env.CLAUDE_HUB_WEB, 'index.html')), 'build the web app first')
const madeUp = require('./made-up-accounts')
const { Accounts } = require('../src/accounts')
const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].find((p) => fs.existsSync(p))
assert.ok(EDGE, 'Edge not found')
const LOCAL_PORT = Number(process.env.LOCAL_PORT) || 9481
const DEBUG_PORT = Number(process.env.DEBUG_PORT) || 9376
const LOCAL_URL = 'http://127.0.0.1:' + LOCAL_PORT + '/'
const LINK_SECRET = 'a'.repeat(64)

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra !== undefined ? '  <- ' + String(extra).slice(0, 400) : '')) }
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

const HOME = path.join(tmp, 'home')
madeUp.seed(HOME)
const accounts = new Accounts({ home: HOME, switcherRoot: path.join(HOME, '.claude-switcher') })
madeUp.start({ tmp, accounts })
const CHAT_ID = '77777777-7777-7777-7777-777777777777'
const CHAT_TITLE = 'Made up inbox chat'
{
  const cwd = path.join(HOME, 'code', 'app')
  const dir = path.join(HOME, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(dir, { recursive: true })
  const T0 = Date.now() - 3600e3
  fs.mkdirSync(path.join(HOME, '.claude', 'sessions'), { recursive: true })
  fs.writeFileSync(path.join(HOME, '.claude', 'sessions', 'made.json'), JSON.stringify({ pid: process.pid, sessionId: CHAT_ID, cwd, status: 'idle', name: CHAT_TITLE, entrypoint: 'claude-vscode', updatedAt: T0 + 1000, statusUpdatedAt: T0 + 1000 }))
  const rec = (r) => JSON.stringify(Object.assign({ sessionId: CHAT_ID, cwd }, r)) + '\n'
  fs.writeFileSync(path.join(dir, CHAT_ID + '.jsonl'),
    rec({ type: 'user', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: CHAT_TITLE } }) +
    rec({ type: 'assistant', timestamp: new Date(T0 + 1000).toISOString(), message: { model: 'm', content: [{ type: 'text', text: 'A made-up reply.' }] } }))
}

const sharing = Object.assign(new EventEmitter(), { list: () => [], get: () => null, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null })

const HUB_CLAUDE_ID = '88888888-8888-4888-8888-888888888888'
const HUB_TITLE = 'Make a made-up file'
function askingQuery() {
  return ({ prompt, options }) => {
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: HUB_CLAUDE_ID, model: 'made-up-model' }
      for await (const u of prompt) {
        void u
        yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'made-up.txt', content: 'hi' } }] } }
        const r = await options.canUseTool('Write', { file_path: 'made-up.txt', content: 'hi' }, { signal: new AbortController().signal, title: 'Claude wants to create made-up.txt' })
        yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: r.behavior === 'allow' ? 'Done.' : 'Okay.' }] } }
        yield { type: 'result', subtype: 'success', is_error: false, duration_ms: 10 }
      }
    }
    const it = run()
    it.interrupt = async () => {}
    return it
  }
}

async function startHub() {
  const { createServer } = require('../src/server')
  const { Hub } = require('../src/sessions')
  const { Push } = require('../src/push')
  const { Chats } = require('../src/chats')
  const push = new Push(path.join(tmp, 'push.json'))
  push.devices = () => []
  const chats = new Chats({ home: HOME, switcherRoot: path.join(HOME, '.claude-switcher'), accounts })
  const hub = new Hub({ accounts, queryFn: askingQuery(), claude: async () => ({ found: true, path: path.join(tmp, 'no-claude-here.exe') }) })
  const app = createServer({ token: LINK_SECRET, hookSecret: 'f'.repeat(64), accounts, hub, chats, scanMs: 50, tailMs: 50,
    playground: path.join(tmp, 'play'), devicesPath: path.join(tmp, 'devices.json'), statePath: path.join(tmp, 'state.json'),
    uploadsDir: path.join(tmp, 'uploads'), push, log: () => {}, localApps: { list: async () => [] },
    sendMessage: async () => ({ ok: true }),
    doorLimits: { unsigned: { max: 100000, ms: 60000 }, pairPerAddress: { max: 100000, ms: 600000 }, pairTotal: { max: 100000, ms: 3600000 } },
    sharing })
  await app.listen(['127.0.0.1'], LOCAL_PORT)
  return app
}

const PAGE_SETUP = `(() => { const W = window.WebSocket; let off = false; const live = []; window.__deaf = false; window.__hello = null; window.__acks = 0
  // A try while cut: a stand-in that fails a moment later, as a try to an unreachable PC does (a real try to a closed
  // port here can end without the browser ever saying it closed).
  const dead = () => { const f = new EventTarget(); f.readyState = 0; f.url = 'cut'; f.send = () => {}; f.close = () => {}
    setTimeout(() => { f.readyState = 3; f.onerror && f.onerror(new Event('error')); f.onclose && f.onclose(new CloseEvent('close', { code: 1006 })) }, 100); return f }
  function S(url, p) { if (off) return dead(); const ws = p ? new W(url, p) : new W(url); live.push(ws)
    ws.send = function (d) { if (window.__deaf) return; return W.prototype.send.call(this, d) }
    ws.addEventListener('message', (e) => { try { const m = JSON.parse(e.data); if (m.type === 'hello') window.__hello = m; if (m.type === 'ack') window.__acks++ } catch {} })
    return ws }
  S.prototype = W.prototype; S.CONNECTING = 0; S.OPEN = 1; S.CLOSING = 2; S.CLOSED = 3; window.WebSocket = S; window.__live = live
  window.__cut = () => { off = true; for (const ws of live) try { ws.close() } catch {} ; return true }
  window.__mend = () => { off = false; return true }
  window.__fromPc = (m) => { const ws = live.filter((w) => w.readyState === 1).pop(); ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m) })); return true }
  window.__badge = []
  Object.defineProperty(Navigator.prototype, 'setAppBadge', { configurable: true, value: (n) => { window.__badge.push(n); return Promise.resolve() } })
  Object.defineProperty(Navigator.prototype, 'clearAppBadge', { configurable: true, value: () => { window.__badge.push(0); return Promise.resolve() } }) })()`

async function startEdge() {
  const edge = cp.spawn(EDGE, ['--headless=new', '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + path.join(tmp, 'edge'), '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' })
  const list = await until(() => new Promise((res) => http.get({ host: '127.0.0.1', port: DEBUG_PORT, path: '/json/list' }, (r) => {
    let body = ''
    r.on('data', (d) => (body += d))
    r.on('end', () => { try { const l = JSON.parse(body).filter((x) => x.type === 'page'); res(l.length ? l : null) } catch { res(null) } })
  }).on('error', () => res(null))), 45000, 'Edge')
  const ws = new WebSocket(list[0].webSocketDebuggerUrl, { perMessageDeflate: false })
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j) })
  let id = 0
  const waiting = new Map()
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id && waiting.has(m.id)) { const { res, rej } = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result) } })
  const send = (method, params) => new Promise((res, rej) => { const n = ++id; waiting.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params: params || {} })) })
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text)
    return r.result.value
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_SETUP })
  await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2, mobile: true })
  const b = {
    send, ev,
    async go(url) {
      await send('Page.navigate', { url })
      await until(async () => (await ev('document.readyState')) === 'complete', 10000, 'page load ' + url)
      await sleep(300)
    },
    text: () => ev('document.body.innerText'),
    waitText: (re, ms) => until(async () => { const t = await ev('document.body.innerText'); return re.test(t) ? t : null }, ms || 10000, String(re)),
    async click(selector, text) {
      await until(() => ev('(() => { const els = [...document.querySelectorAll(' + JSON.stringify(selector) + ')].filter((e) => e.getClientRects().length && !e.disabled && ' +
        (text ? JSON.stringify(text) + ' === (e.innerText || e.getAttribute("aria-label") || "").trim()' : 'true') + '); const e = els[0]; if (!e) return null; e.click(); return true })()'),
      6000, 'click target ' + selector + ' ' + (text || ''))
      await sleep(300)
    },
    async type(selector, text) {
      await ev('document.querySelector(' + JSON.stringify(selector) + ').focus()')
      await send('Input.insertText', { text })
      await sleep(200)
    },
    async confirmDialog() {
      await until(() => ev('!!document.querySelector("[role=alertdialog]")'), 5000, 'the confirmation')
      await ev('(() => { const b = [...document.querySelectorAll("[role=alertdialog] button")].pop(); b.click(); return true })()')
      await sleep(400)
    },
    noToasts: () => until(async () => (await ev('document.querySelectorAll("[data-slot=toast]").length')) === 0, 20000, 'the earlier notes to go'),
    toasts: () => ev('[...document.querySelectorAll("[data-slot=toast]")].map((e) => e.innerText.trim()).filter(Boolean).join(" | ")'),
    async shot(name) { await madeUp.look(send, name) },
    async close() { try { await send('Browser.close') } catch {  } ws.close(); await sleep(300); try { edge.kill() } catch {  } },
  }
  return b
}

const connected = (b) => b.ev('!!window.__live.some((w) => w.readyState === 1) && !!window.__hello')
const value = (b, sel) => b.ev('(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); return e ? e.value : null })()')

async function main() {
  let app = await startHub()
  const b = await startEdge()
  try {
    await b.go(LOCAL_URL + '?t=' + LINK_SECRET)
    await until(() => connected(b), 15000, 'connected')
    await b.waitText(new RegExp(CHAT_TITLE), 15000)
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { if (sessionStorage.getItem('qd3-slow') !== '1') return; sessionStorage.removeItem('qd3-slow'); const S = window.WebSocket; let first = true
      function H(url, p) { if (!first) return new S(url, p); first = false; const fake = new EventTarget(); fake.readyState = 0; fake.send = () => {}; fake.close = () => {}
        setTimeout(() => { const real = new S(url, p); real.onopen = (e) => { fake.readyState = 1; fake.onopen && fake.onopen(e) }; real.onclose = (e) => { fake.readyState = 3; fake.onclose && fake.onclose(e) }
          real.onmessage = (e) => fake.onmessage && fake.onmessage(e); fake.send = (d) => real.send(d); fake.close = () => real.close(); Object.defineProperty(fake, 'readyState', { get: () => real.readyState }) }, 3000)
        return fake }
      H.prototype = S.prototype; H.OPEN = 1; H.CLOSED = 3; H.CONNECTING = 0; H.CLOSING = 2; window.WebSocket = H })()` })
    await b.ev('sessionStorage.setItem("qd3-slow", "1")')
    await b.go(LOCAL_URL)
    const seen = []
    const t0 = Date.now()
    while (Date.now() - t0 < 2900) { seen.push(await b.ev('!!document.querySelector("[data-testid=reach-banner]")')); await sleep(100) }
    check('a first connection that takes 3 seconds: no "Can\'t reach your PC" line before it ("Connecting to your PC…" says it)', seen.length > 10 && !seen.some(Boolean), seen.filter(Boolean).length + ' of ' + seen.length + ' looks showed it')
    await until(() => b.ev('!!window.__hello || document.body.innerText.includes(' + JSON.stringify(CHAT_TITLE) + ')'), 15000, 'connected after the slow start')

    await b.go(LOCAL_URL)
    await until(() => connected(b), 15000, 'connected')
    await b.ev('window.__cut()')
    const banner = await until(() => b.ev('(() => { const e = document.querySelector("[data-testid=reach-banner]"); return e ? e.innerText : null })()'), 6000, 'the line').catch(() => null)
    check('after a real drop the line shows as before', /Can.t reach your PC/.test(banner || ''), banner)
    await b.ev('window.__mend()')
    await until(() => connected(b), 15000, 'connected again')

    await b.go(LOCAL_URL + '#new')
    await until(() => b.ev('!!document.querySelector("#new-text")'), 8000, 'the new chat box')
    await b.type('#new-text', 'Fix the made-up login page')
    await b.ev('window.__cut()')
    await until(async () => !(await connected(b)), 5000, 'cut')
    await sleep(300)
    const start = await b.ev('(() => { const e = [...document.querySelectorAll("button[type=submit]")].find((x) => x.innerText.trim() === "Start"); return e ? e.disabled : null })()')
    const line = await b.ev('(() => { const e = document.querySelector("[data-testid=draft-kept]"); return e ? e.innerText : null })()')
    check('new chat while the PC can\'t be reached: Start is off, with the message box\'s line', start === true && line === 'Not connected to your PC. Your message is still here.', JSON.stringify({ start, line }))
    await b.noToasts()
    await b.ev('document.querySelector("#new-text").form.requestSubmit()')
    await b.confirmDialog()
    const kept = await value(b, '#new-text')
    const t1 = await b.toasts()
    check('... and a start that is tried anyway is not sent, says so, and the text stays', kept === 'Fix the made-up login page' && /Not connected to your PC/.test(t1), JSON.stringify({ kept, t1 }))
    await b.ev('window.__mend()')
    await until(() => connected(b), 15000, 'connected again')
    await b.ev('document.querySelector("#new-text").select()')
    await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
    await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })

    const sid = await b.ev('(() => { const s = (window.__hello.sessions || []).find((x) => x.title === ' + JSON.stringify(CHAT_TITLE) + ' || x.sessionId === ' + JSON.stringify(CHAT_ID) + '); return s ? s.id : null })()')
    check('(the made-up chat in VS Code is in the list)', !!sid, sid)
    await b.go(LOCAL_URL + '#s=' + encodeURIComponent(sid))
    await b.waitText(/Continue here/, 15000)
    await b.ev('window.__cut()')
    await until(async () => !(await connected(b)), 5000, 'cut')
    await b.noToasts()
    await b.click('button', 'Continue here')
    await b.confirmDialog()
    const t2 = await b.toasts()
    check('Continue here with nothing typed while the PC can\'t be reached: "Not connected to your PC" is said', /Not connected to your PC/.test(t2), t2)
    await b.ev('window.__mend()')
    await until(() => connected(b), 15000, 'connected again')
    await sleep(500)

    await b.go(LOCAL_URL + '#s=' + encodeURIComponent(sid))
    await until(() => connected(b), 15000, 'connected')
    await until(() => b.ev('!!document.querySelector("form textarea")'), 8000, 'the message box')
    await b.type('form textarea', 'Yes, go ahead')
    await b.noToasts()
    await b.ev('window.__deaf = true')
    await b.click('button[type=submit]')
    await b.confirmDialog()
    const cleared = await value(b, 'form textarea')
    const back = await until(async () => ((await value(b, 'form textarea')) === 'Yes, go ahead' ? b.toasts() : null), 15000, 'the message back').catch(() => null)
    check('a message sent into a dead connection that looks open: the box empties as it goes, then the message comes back with a note', cleared === '' && !!back && /didn.t confirm/.test(back), JSON.stringify({ cleared, back }))
    await b.ev('window.__deaf = false')
    await until(() => connected(b), 15000, 'connected again')
    const acks = await b.ev('window.__acks')
    if ((await value(b, 'form textarea')) === '') await b.type('form textarea', 'Yes, go ahead')
    await b.click('button[type=submit]')
    await b.confirmDialog()
    await sleep(7000)
    const after = { box: await value(b, 'form textarea'), acks: await b.ev('window.__acks') }
    check('on a live connection the same message goes, the PC says it got it, and nothing comes back', after.box === '' && after.acks > acks, JSON.stringify(after))

    await b.go(LOCAL_URL + '#account=work')
    await until(() => connected(b), 15000, 'connected')
    await b.ev('window.__fromPc({ type: "signin", signin: { name: "work", label: "Work", kind: "main", phase: "open", url: "https://example.invalid/sign-in", codeSent: false } })')
    await until(() => b.ev('!!document.querySelector("[aria-label=\\"Code from the sign-in page\\"]")'), 8000, 'the sign-in panel')
    await b.type('[aria-label="Code from the sign-in page"]', 'made-up-code-123')
    await b.click('button[type=submit]', 'Send')
    await until(() => b.ev('!!document.querySelector("[role=alertdialog]")'), 5000, 'the confirmation')
    await b.noToasts()
    await b.ev('window.__cut()')
    await until(async () => !(await connected(b)), 5000, 'cut')
    await sleep(300)
    await b.confirmDialog()
    const code = await value(b, '[aria-label="Code from the sign-in page"]')
    const t3 = await b.toasts()
    check('a sign-in code whose send failed (the connection dropped while asking): it stays in the box, and the person is told', code === 'made-up-code-123' && /Not connected to your PC/.test(t3), JSON.stringify({ code, t3 }))
    await b.ev('window.__mend()')
    await until(() => connected(b), 15000, 'connected again')

    await b.go(LOCAL_URL)
    await until(() => connected(b), 15000, 'connected')
    await sleep(800)
    const before = await b.ev('window.__badge.length')
    await b.ev('document.dispatchEvent(new Event("visibilitychange")); true')
    await sleep(500)
    const afterFront = await b.ev('window.__badge.length')
    await b.ev('window.__cut()')
    await until(async () => !(await connected(b)), 5000, 'cut')
    await b.ev('window.__mend()')
    await until(() => connected(b), 15000, 'connected again')
    await sleep(800)
    const afterBack = await b.ev('window.__badge.length')
    check('the app icon\'s count is set again when the app comes back to the front and when it connects again', afterFront > before && afterBack > afterFront, JSON.stringify({ before, afterFront, afterBack }))

    const hubChat = await app.hub.create({ cwd: path.join(HOME, 'code', 'app'), text: HUB_TITLE, title: HUB_TITLE })
    await until(() => hubChat.status === 'waiting', 8000, 'the Hub chat to ask')
    const rowText = () => b.ev('(() => { const e = document.querySelector(' + JSON.stringify('[aria-label="Open ' + HUB_TITLE + '"]') + '); return e ? e.parentElement.innerText : null })()')
    const lone0 = (t) => String(t || '').split('\n').some((l) => l.trim() === '0')
    const badTime = (t) => /Invalid Date|Waiting for the reset|NaN/.test(String(t || ''))
    await b.go(LOCAL_URL)
    await until(() => connected(b), 15000, 'connected')
    const askingRow = await until(rowText, 10000, 'the Hub chat in the list').catch(() => null)
    await b.go(LOCAL_URL + '#s=' + encodeURIComponent(hubChat.id))
    await b.waitText(/Claude wants to create made-up\.txt|made-up\.txt/, 10000).catch(() => null)
    await sleep(500)
    const askingScreen = await b.text()
    check('a new chat asking for permission: no waiting line, no "Invalid Date", in its row and on its screen', !!askingRow && !badTime(askingRow) && !badTime(askingScreen), JSON.stringify({ askingRow, top: askingScreen.slice(0, 300) }))
    const ask = hubChat.events.find((e) => e.kind === 'permission')
    hubChat.answer(ask.reqId, true)
    await until(() => hubChat.status === 'idle', 8000, 'the Hub chat to finish')
    await sleep(800)
    const idleScreen = await b.text()
    await b.go(LOCAL_URL)
    await until(() => connected(b), 15000, 'connected')
    const idleRow = await until(rowText, 10000, 'the Hub chat in the list').catch(() => null)
    check('no lone "0" under the chat\'s title or in its row, asking or answered', !!idleRow && !lone0(askingRow) && !lone0(askingScreen) && !lone0(idleScreen) && !lone0(idleRow) && !badTime(idleRow),
      JSON.stringify({ askingRow, idleRow, idleTop: idleScreen.slice(0, 300) }))

    {
      const cwd = path.join(path.parse(tmp).root, 'made-up-awaydesk-folder')
      const dir = path.join(HOME, '.claude', 'projects', 'made-up-awaydesk-folder')
      fs.mkdirSync(dir, { recursive: true })
      const rec = (r) => JSON.stringify(Object.assign({ sessionId: HUB_CLAUDE_ID, cwd }, r)) + '\n'
      fs.writeFileSync(path.join(dir, HUB_CLAUDE_ID + '.jsonl'),
        rec({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: HUB_TITLE } }) +
        rec({ type: 'assistant', timestamp: new Date().toISOString(), message: { model: 'm', content: [{ type: 'text', text: 'Done.' }] } }))
    }
    await b.go(LOCAL_URL + '#s=' + encodeURIComponent(hubChat.id))
    await b.waitText(new RegExp(HUB_TITLE), 10000)
    await app.close()
    app = await startHub()
    await until(() => connected(b), 30000, 'connected to the new Hub')
    const said = await until(async () => { const t = await b.text(); return /isn.t here any more|Closed/.test(t) ? t : null }, 10000, 'the screen to settle').catch(() => b.text())
    check('after the Hub restarts, the chat\'s open screen shows it as the list does (Closed), not "This chat isn\'t here any more"', !/isn.t here any more/.test(said) && /Closed/.test(said) && said.includes(HUB_TITLE), said.slice(0, 300))
    await b.shot('away-end')
  } finally {
    await b.close()
    await app.close()
  }
  madeUp.finish(check)
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {  }
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); console.log('\n' + passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1) })
