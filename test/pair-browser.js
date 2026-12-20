const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const tls = require('tls')
const WebSocket = require('ws')
const { PNG } = require('pngjs')
const jsQR = require('jsqr')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-pairshots-'))
const madeUp = require('./made-up-accounts')
const { Accounts } = require('../src/accounts')
const MADE_HOME = path.join(tmp, 'home')
madeUp.seed(MADE_HOME)
const accounts = new Accounts({ home: MADE_HOME, switcherRoot: path.join(MADE_HOME, '.claude-switcher') })
madeUp.start({ tmp, accounts })
process.env.CLAUDE_HUB_HOME = path.join(tmp, 'hub-home')
process.env.CLAUDE_HUB_WEB = path.join(__dirname, '..', 'web', 'dist')
assert.ok(fs.existsSync(path.join(process.env.CLAUDE_HUB_WEB, 'pair.html')), 'build the web app first')
const SHOTS = process.env.SHOTS || path.join(__dirname, '..', 'shots', 'hub-pair')
fs.mkdirSync(SHOTS, { recursive: true })

const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p))
assert.ok(EDGE, 'Edge not found')
const OPENSSL = ['C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe'].find((p) => fs.existsSync(p))
assert.ok(OPENSSL, 'openssl (from Git) not found')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Devices } = require('../src/devices')
const { Push } = require('../src/push')

const HOST = 'hubpipe.test'
const PIPE_PORT = Number(process.env.PIPE_PORT) || 9411
const LOCAL_PORT = Number(process.env.LOCAL_PORT) || 9412
const DEBUG_PORT = Number(process.env.DEBUG_PORT) || 9373
const PIPE_URL = 'https://' + HOST + '/'
const LOCAL_URL = 'http://127.0.0.1:' + LOCAL_PORT + '/'
const LINK_SECRET = 'a'.repeat(64)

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

async function startHub() {
  const key = path.join(tmp, 'key.pem')
  const crt = path.join(tmp, 'crt.pem')
  cp.execFileSync(OPENSSL, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '2', '-subj', '/CN=' + HOST,
    '-addext', 'subjectAltName=DNS:' + HOST], { stdio: 'ignore' })
  const secureContext = tls.createSecureContext({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) })
  const push = new Push(path.join(tmp, 'push.json'))
  push.devices = () => []
  const app = createServer({ token: LINK_SECRET, hookSecret: 'f'.repeat(64), accounts, hub: new Hub({ accounts, queryFn: () => { throw new Error('no Claude here') } }),
    playground: path.join(tmp, 'play'), devicesPath: path.join(tmp, 'devices.json'), statePath: path.join(tmp, 'state.json'),
    uploadsDir: path.join(tmp, 'uploads'), push, log: () => {}, localApps: { list: async () => [] }, pipeHost: HOST,
    doorLimits: { unsigned: { max: 100000, ms: 60000 }, pairPerAddress: { max: 100000, ms: 600000 }, pairTotal: { max: 100000, ms: 3600000 } },
    sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null } })
  await app.listen(['127.0.0.1'], LOCAL_PORT)
  let phone = 0
  const terminator = net.createServer((sock) => {
    sock.on('error', () => {})
    const t = new tls.TLSSocket(sock, { isServer: true, secureContext })
    t.on('error', () => {})
    t.once('secure', () => { if (!app.acceptPipe(t, { address: 'phone-' + (++phone) + '-' + sock.remotePort, servername: t.servername || HOST })) t.destroy() })
  })
  await new Promise((r) => terminator.listen(PIPE_PORT, '127.0.0.1', r))
  return { app, terminator, devs: new Devices(path.join(tmp, 'devices.json')) }
}

async function startEdge() {
  const edge = cp.spawn(EDGE, ['--headless=new', '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + path.join(tmp, 'edge'), '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--ignore-certificate-errors', '--hide-scrollbars',
    '--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1:' + PIPE_PORT, 'about:blank'], { stdio: 'ignore' })
  const list = await until(() => new Promise((res) => http.get({ host: '127.0.0.1', port: DEBUG_PORT, path: '/json/list' }, (r) => {
    let b = ''
    r.on('data', (d) => (b += d))
    r.on('end', () => { try { const l = JSON.parse(b).filter((x) => x.type === 'page'); res(l.length ? l : null) } catch { res(null) } })
  }).on('error', () => res(null))), 15000, 'Edge')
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
  const b = {
    send, ev, edge,
    async phone(dark) {
      await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2, mobile: true })
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
    },
    async go(url) {
      await send('Page.navigate', { url: 'about:blank' })
      await sleep(100)
      await send('Page.navigate', { url })
      await until(async () => (await ev('document.readyState')) === 'complete', 10000, 'page load ' + url)
      await sleep(150)
    },
    text: () => ev('document.body.innerText'),
    waitText: (re, ms) => until(async () => { const t = await ev('document.body.innerText'); return re.test(t) ? t : null }, ms || 10000, String(re)),
    async click(selector, text) {
      const box = await until(() => ev('(() => { const els = [...document.querySelectorAll(' + JSON.stringify(selector) + ')].filter((e) => e.getClientRects().length && ' +
        (text ? JSON.stringify(text) + ' === (e.innerText || e.getAttribute("aria-label") || "").trim()' : 'true') + '); const e = els[0]; if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()'),
      6000, 'click target ' + selector + ' ' + (text || ''))
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
      await sleep(250)
    },
    async shot(name, clip) {
      await madeUp.look(send, name)
      const r = await send('Page.captureScreenshot', Object.assign({ format: 'png' }, clip ? { clip: Object.assign({ scale: 1 }, clip) } : {}))
      const buf = Buffer.from(r.data, 'base64')
      if (name) fs.writeFileSync(path.join(SHOTS, name + '.png'), buf)
      return buf
    },
    async signedOut() { await send('Network.enable'); await send('Network.clearBrowserCookies') },
    async close() { try { await send('Browser.close') } catch {  } ws.close(); await sleep(300); try { edge.kill() } catch {  } },
  }
  return b
}

async function readQr(b) {
  const box = await b.ev('(() => { const s = document.querySelector(\'svg[role="img"]\'); s.scrollIntoView({ block: "center" }); const r = s.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()')
  await sleep(200)
  const png = PNG.sync.read(await b.shot(null, { x: box.x, y: box.y, width: box.width, height: box.height }))
  const got = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)
  return got && got.data
}

async function main() {
  const { app, terminator, devs } = await startHub()
  const b = await startEdge()
  const badTicket = 'Zz9_-AbCdEfGhIjKlMnOpQ'
  try {
    for (const dark of [false, true]) {
      await b.phone(dark)
      await b.go(PIPE_URL)
      const t = await b.waitText(/Sign in to Awaydesk/)
      const hasField = await b.ev('!!document.querySelector("#code")')
      if (!dark) check('over the pipe, the pairing page has no 6-digit field, only the sentence about a QR code', !hasField && /make a QR code on the PC, or on a device that is signed in/.test(t) && !/6 digits|Tailscale/.test(t), t)
      await b.shot('pair-pipe-no-link-' + (dark ? 'dark' : 'light'))
    }

    for (const dark of [false, true]) {
      await b.phone(dark)
      await b.go(PIPE_URL + '#p=' + badTicket)
      const t = await b.waitText(/used or has run out/)
      const href = await b.ev('location.href')
      if (!dark) {
        check('a wrong or used link says it has been used or has run out, and to make a new QR code', /Make a new QR code on the PC, or on a device that is signed in/.test(t), t)
        check('and the ticket is out of the address bar', href === PIPE_URL, href)
        check('over the pipe the 6-digit field is not shown after a failure either', !(await b.ev('!!document.querySelector("#code")')))
      }
      await b.shot('pair-pipe-link-failed-' + (dark ? 'dark' : 'light'))
    }

    for (const dark of [false, true]) {
      await b.phone(dark)
      await b.go(LOCAL_URL)
      const t = await b.waitText(/Pairing code/)
      if (!dark) check('on this PC the pairing page keeps the 6-digit code and its wording', !!(await b.ev('!!document.querySelector("#code")')) && /type the code here/.test(t) && /npm run pair/.test(t), t)
      if (!dark) {
        await b.ev('(() => { const i = document.querySelector("#code"); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "123456"); i.dispatchEvent(new Event("input", { bubbles: true })) })()')
        const why = await b.waitText(/That code (has ended|isn.t right|had too many)/)
        const picked = await until(async () => await b.ev('(() => { const i = document.querySelector("#code"); return document.activeElement === i && i.selectionStart === 0 && i.selectionEnd === i.value.length && i.value.length > 0 })()'), 3000, 'code selected')
        check('the 6th digit signs in by itself; a refused code says why and is selected, ready to be typed over', !!why && !!picked, why)
      }
      await b.shot('pair-local-code-' + (dark ? 'dark' : 'light'))
    }

    await b.signedOut()
    const t1 = devs.newTicket().ticket
    await b.phone(false)
    await b.go(PIPE_URL + '#p=' + t1).catch(() => {})
    await until(async () => (await b.ev('location.href')) === PIPE_URL && /Awaydesk|Chats|New chat/i.test(await b.text()) && !(await b.ev('!!document.querySelector("#code")')), 15000, 'landing signed in')
    await b.waitText(/Menu|New chat|No chats|chats/i, 10000).catch(() => {})
    const here = await b.ev('({ href: location.href, hash: location.hash, histLen: history.length })')
    check('opening a pairing link lands in the app, signed in', here.href === PIPE_URL && !(await b.ev('!!document.querySelector("#code")')) && await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')'))
    check('and the ticket is out of the address bar', here.hash === '' && !here.href.includes('p='), here.href)
    const devicesNow = JSON.parse(fs.readFileSync(path.join(tmp, 'devices.json'), 'utf8'))
    check('a device of its own was added, and the ticket was spent', (devicesNow.devices || []).length === 1, JSON.stringify(Object.keys(devicesNow)))

    const second = await (async () => {
      await b.signedOut()
      await b.go(PIPE_URL + '#p=' + t1)
      return b.waitText(/used or has run out/)
    })()
    check('the same link a second time fails, with the right sentence', /This code has been used or has run out\. Make a new QR code on the PC, or on a device that is signed in, and scan it\./.test(second), second)

    const t2 = devs.newTicket().ticket
    await b.go(PIPE_URL + '#p=' + t2)
    await until(async () => (await b.ev('location.pathname === "/" && !!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in again')
    await until(async () => (await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 10000, 'menu')
    for (const dark of [false, true]) {
      await b.phone(dark)
      await sleep(300)
      await b.click('[aria-label="Menu"]')
      await b.click('[role=menuitem]', 'Settings')
      await b.waitText(/devices/i)
      await b.click('button', 'Add a device')
      await b.waitText(/Make a pairing code\?/)
      if (!dark) await b.shot('add-device-confirm-light')
      await b.click('button', 'Make a code')
      const text = await b.waitText(/Scan this with your device's camera/)
      await until(async () => /The code works once\. \d+:\d\d left/.test(await b.text()), 5000, 'countdown')
      const line = (await b.text()).match(/The code works once\. (\d+:\d\d) left/)
      const shown = await b.ev('document.querySelector("[data-testid=pair-link]").innerText')
      if (!dark) {
        check('"Add a device" over the pipe shows a QR code, the line, the link and Copy link instead of 6 digits', /Copy link/.test(text) && !/type this code/.test(text) && !!(await b.ev('!!document.querySelector(\'svg[role="img"]\')')) &&
          /^https:\/\/hubpipe\.test\/#p=[A-Za-z0-9_-]{22}$/.test(shown), shown)
        check('the countdown starts at about ten minutes', line && /^(10:00|9:[3-5]\d)$/.test(line[1]), line && line[1])
      }
      await b.shot('add-device-qr-' + (dark ? 'dark' : 'light'))
      const decoded = await readQr(b)
      check('the QR picture (' + (dark ? 'dark' : 'light') + ' mode) decodes to exactly the link shown on the page', decoded === shown, String(decoded) + ' vs ' + shown)
      if (!dark) {
        const link = decoded
        const copied = await b.ev('(async () => { try { return await navigator.clipboard.readText() } catch (e) { return "no:" + e.message } })()')
        void copied
        await b.signedOut()
        await b.go(link)
        await until(async () => (await b.ev('location.href')) === PIPE_URL && !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'link from the QR picture')
        check('the link read from the QR picture signs a device in, and works once', true)
        await b.signedOut()
        await b.go(link)
        await b.waitText(/used or has run out/)
        check('and then it has been used', true)
        const t3 = devs.newTicket().ticket
        await b.go(PIPE_URL + '#p=' + t3)
        await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in for dark')
      }
    }

    await b.phone(false)
    await b.go(PIPE_URL)
    await b.click('[aria-label="Menu"]')
    await b.click('[role=menuitem]', 'Settings')
    await b.click('button', 'Add a device')
    await b.click('button', 'Make a code')
    await b.waitText(/Scan this with your device's camera/)
    const before = await b.ev('document.querySelector("[data-testid=pair-link]").innerText')
    await b.ev('window.__realNow = Date.now; Date.now = () => window.__realNow() + 11 * 60 * 1000')
    const ended = await b.waitText(/This code has ended./)
    check('when the time runs out the picture goes and "Make a new one" is offered', /Make a new one/.test(ended) && !(await b.ev('!!document.querySelector("svg[role=img]")')), ended)
    await b.shot('add-device-ended-light')
    await b.ev('Date.now = window.__realNow')
    await b.click('button', 'Make a new one')
    await b.waitText(/Scan this with your device's camera/)
    const fresh = await b.ev('document.querySelector("[data-testid=pair-link]").innerText')
    check('"Make a new one" gives a new code, a different link', fresh !== before && /#p=/.test(fresh), fresh)

    await b.go(PIPE_URL)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 10000, 'app')
    const t4 = devs.newTicket().ticket
    const status = await new Promise((resolve) => {
      const body = JSON.stringify({ ticket: t4 })
      const q = http.request({ host: '127.0.0.1', port: LOCAL_PORT, path: '/pair', method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + LOCAL_PORT, 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36' } }, (res) => { res.resume(); resolve(res.statusCode) })
      q.end(body)
    })
    const noticeText = await b.waitText(/A new device was connected/, 8000).catch(() => null)
    check('another device pairs (200) and this one shows the "A new device was connected" notice with its name', status === 200 && !!noticeText && /Android/.test(noticeText), String(status) + ' ' + noticeText)
    await b.shot('new-device-notice-light')

    await b.signedOut()
    await b.go(LOCAL_URL + '?t=' + LINK_SECRET)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in at the PC')
    for (const dark of [false, true]) {
      await b.phone(dark)
      await sleep(300)
      await b.click('[aria-label="Menu"]')
      await b.click('[role=menuitem]', 'Settings')
      await b.waitText(/devices/i)
      await b.click('button', 'Add a device')
      await b.waitText(/Make a sign-in code\?/)
      await b.click('button', 'Make a code')
      const t = await b.waitText(/type this code/)
      if (!dark) {
        check('the code card counts down and has Copy code; the list is called Your devices, each with its kind\'s icon and the day it was added', /\d{1,2}:\d\d left/.test(t) && /Copy code/.test(t) && /your devices/i.test(t) && /Added /.test(t) &&
          await b.ev('[...document.querySelectorAll("[data-kind]")].every((e) => ["phone", "tablet", "computer"].includes(e.dataset.kind)) && document.querySelectorAll("[data-kind]").length > 0'), t)
      }
      if (!dark) check('at the PC, "Add a device" is still the 6-digit code, and a QR code is offered since the internet connection is set up', /\d{3} \d{3}/.test(t) && /Show a QR code instead/.test(t) && /away from Tailscale/.test(t) && !(await b.ev('!!document.querySelector(\'svg[role="img"]\')')), t)
      await b.shot('add-device-pc-code-' + (dark ? 'dark' : 'light'))
      await b.click('button', 'Show a QR code instead')
      await b.waitText(/Make a pairing code\?/)
      await b.click('button', 'Make a code')
      await b.waitText(/Scan this with your device's camera/)
      const shown = await b.ev('document.querySelector("[data-testid=pair-link]").innerText')
      const decoded = await readQr(b)
      if (!dark) check('at the PC the QR code works too, and holds exactly the link', decoded === shown && /^https:\/\/hubpipe\.test\/#p=/.test(shown), String(decoded))
      await b.shot('add-device-pc-qr-' + (dark ? 'dark' : 'light'))
      await b.go(LOCAL_URL)
    }
  } catch (e) {
    if (process.env.DEBUG_SHOT) await b.shot('_debug-failure').catch(() => {})
    throw e
  } finally {
    await b.close()
    terminator.close()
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
