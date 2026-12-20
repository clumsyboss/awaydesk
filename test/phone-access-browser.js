const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const tls = require('tls')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-phoneaccess-'))
const madeUp = require('./made-up-accounts')
const { Accounts } = require('../src/accounts')
process.env.CLAUDE_HUB_HOME = path.join(tmp, 'hub-home')
process.env.CLAUDE_HUB_WEB = path.join(__dirname, '..', 'web', 'dist')
assert.ok(fs.existsSync(path.join(process.env.CLAUDE_HUB_WEB, 'pair.html')), 'build the web app first')
const SHOTS = process.env.SHOTS || path.join(__dirname, '..', 'shots', 'hub-phone-access')
fs.mkdirSync(SHOTS, { recursive: true })

const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p))
assert.ok(EDGE, 'Edge not found')
const OPENSSL = ['C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe'].find((p) => fs.existsSync(p))
assert.ok(OPENSSL, 'openssl (from Git) not found')

const { PipeService } = require('../src/pipe/service')
const END = Math.floor(Date.now() / 86400e3) * 86400e3 + 85 * 86400e3
const endText = (loc) => new Date(END).toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric' })
const BASE = {
  setUp: true, on: true, state: 'on', problem: null, host: 'vubxyz23.pcid123.example.test',
  cert: { expiresAt: END, renewAt: END - 31 * 86400e3, renewalFailed: false },
  watch: { checkedAt: Date.now() - 3 * 3600e3, ok: true, unknown: 0 }, warning: null,
}
const fake = { st: { ...BASE }, instance: null, setCalls: [], resets: 0 }
PipeService.prototype.status = function () { fake.instance = this; return JSON.parse(JSON.stringify(fake.st)) }
PipeService.prototype.setEnabled = function (on) { fake.setCalls.push(on); if (!fake.st.setUp) return false; fake.st.on = !!on; fake.st.state = on ? 'on' : 'off'; setImmediate(() => this.changed()); return true }
PipeService.prototype.resetAddress = function () { fake.resets++; if (!fake.st.setUp) return false; setImmediate(() => this.changed()); return true }
const setState = (patch) => { fake.st = { ...BASE, ...patch }; if (fake.instance) fake.instance.changed() }

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Devices } = require('../src/devices')
const { Push } = require('../src/push')

const HOST = 'hubpipe.test'
const PIPE_PORT = Number(process.env.PIPE_PORT) || 9462
const LOCAL_PORT = Number(process.env.LOCAL_PORT) || 9461
const DEBUG_PORT = Number(process.env.DEBUG_PORT) || 9374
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

const key = path.join(tmp, 'key.pem')
const crt = path.join(tmp, 'crt.pem')
cp.execFileSync(OPENSSL, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '2', '-subj', '/CN=' + HOST, '-addext', 'subjectAltName=DNS:' + HOST], { stdio: 'ignore' })
const secureContext = tls.createSecureContext({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) })
const CHAT_HOME = path.join(tmp, 'home')
madeUp.seed(CHAT_HOME)
const accounts = new Accounts({ home: CHAT_HOME, switcherRoot: path.join(CHAT_HOME, '.claude-switcher') })
madeUp.start({ tmp, accounts })
const CHAT_ID = '88888888-8888-8888-8888-888888888888'
{
  const cwd = path.join(CHAT_HOME, 'code', 'app')
  const dir = path.join(CHAT_HOME, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(dir, { recursive: true })
  const T0 = Date.now() - 3600e3
  fs.mkdirSync(path.join(CHAT_HOME, '.claude', 'sessions'), { recursive: true })
  fs.writeFileSync(path.join(CHAT_HOME, '.claude', 'sessions', 'clip.json'), JSON.stringify({ pid: process.pid, sessionId: CHAT_ID, cwd, status: 'idle', name: 'Clipboard test chat', entrypoint: 'claude-vscode', updatedAt: T0 + 1000, statusUpdatedAt: T0 + 1000 }))
  const rec = (r) => JSON.stringify(Object.assign({ sessionId: CHAT_ID, cwd }, r)) + '\n'
  fs.writeFileSync(path.join(dir, CHAT_ID + '.jsonl'),
    rec({ type: 'user', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: 'Clipboard test chat' } }) +
    rec({ type: 'assistant', timestamp: new Date(T0 + 1000).toISOString(), message: { model: 'm', content: [{ type: 'text', text: 'Here it is:\n\n```js\nconsole.log(1)\n```' }] } }))
}

async function startHub() {
  const push = new Push(path.join(tmp, 'push.json'))
  push.devices = () => []
  const { Chats } = require('../src/chats')
  const chats = new Chats({ home: CHAT_HOME, switcherRoot: path.join(CHAT_HOME, '.claude-switcher'), accounts })
  const app = createServer({ token: LINK_SECRET, hookSecret: 'f'.repeat(64), accounts, hub: new Hub({ accounts, queryFn: () => { throw new Error('no Claude here') } }), chats, scanMs: 50, tailMs: 50,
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
    let body = ''
    r.on('data', (d) => (body += d))
    r.on('end', () => { try { const l = JSON.parse(body).filter((x) => x.type === 'page'); res(l.length ? l : null) } catch { res(null) } })
  }).on('error', () => res(null))), 15000, 'Edge')
  const ws = new WebSocket(list[0].webSocketDebuggerUrl, { perMessageDeflate: false })
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j) })
  let id = 0
  const waiting = new Map()
  const seen = []
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id && waiting.has(m.id)) { const { res, rej } = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result) } else if (m.method) seen.push(m) })
  const send = (method, params) => new Promise((res, rej) => { const n = ++id; waiting.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params: params || {} })) })
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text)
    return r.result.value
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective))' })
  const b = {
    send, ev, edge, seen,
    async wide(dark) {
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
    },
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
      await sleep(300)
    },
    async key(k) {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 })
      await sleep(300)
    },
    async shot(name) {
      await madeUp.look(send, name)
      const r = await send('Page.captureScreenshot', { format: 'png' })
      if (name) fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'))
    },
    async signedOut() { await send('Network.enable'); await send('Network.clearBrowserCookies') },
    async close() { try { await send('Browser.close') } catch {  } ws.close(); await sleep(300); try { edge.kill() } catch {  } },
  }
  return b
}

const SECTION = '(() => { const h = [...document.querySelectorAll("h2")].find((e) => e.innerText.trim().toLowerCase() === "remote access"); return h ? h.closest("section") : null })()'
const sectionText = (b) => b.ev('(() => { const s = ' + SECTION + '; return s ? s.innerText : null })()')
const sheetText = (b) => b.ev('(() => { const s = document.querySelector("[data-slot=sheet-content]"); return s ? s.innerText : null })()')
const sheetOpen = (b) => b.ev('!!document.querySelector("[data-slot=sheet-content]")')
const openTech = (b) => b.ev('(() => { const t = document.querySelector("[data-testid=phone-access-details]"); if (t && t.getAttribute("aria-expanded") !== "true") t.click(); return !!t })()')
const inSection = (b, js) => b.ev('(() => { const s = ' + SECTION + '; return s ? (' + js + ') : null })()')
const dead = (sel) => '(() => { const e = document.querySelector(' + JSON.stringify(sel) + '); return !!e && (e.disabled === true || e.getAttribute("aria-disabled") === "true" || e.hasAttribute("data-disabled")) })()'
const showSection = (b) => b.ev('(() => { const s = ' + SECTION + '; s.scrollIntoView({ block: "start" }); return true })()').then(() => sleep(200))
const hasQr = (b) => b.ev('!!document.querySelector("svg[role=img]")')
const SW = '[role=switch][aria-label="Remote access"]'
const switchOn = (b) => b.ev('document.querySelector(' + JSON.stringify(SW) + ').getAttribute("aria-checked") === "true"')
const stored = (b) => b.ev('localStorage.getItem("hub.phoneAccessUnderstood")')

const PC_SECTION = '(() => { const h = [...document.querySelectorAll("h2")].find((e) => e.innerText.trim().toLowerCase() === "this pc"); return h ? h.closest("section") : null })()'
const pcText = (b) => b.ev('(() => { const s = ' + PC_SECTION + '; return s ? s.innerText : null })()')
const showPc = (b) => b.ev('(() => { const s = ' + PC_SECTION + '; s.scrollIntoView({ block: "start" }); return true })()').then(() => sleep(200))
const PCSW = (key) => '[data-slot=field]:has(label[for="pc-' + key + '"]) [role=switch]'
const pcSwitch = (b, key) => b.ev('(() => { const e = document.querySelector(' + JSON.stringify(PCSW(key)) + '); return e ? { on: e.getAttribute("aria-checked") === "true", dead: e.disabled === true || e.getAttribute("aria-disabled") === "true" || e.hasAttribute("data-disabled") } : null })()')
const ONLY_OFF = 'Through Remote access this can be turned off but not on. Turn it on at the PC or over Tailscale.'
const countOf = (text, what) => text.split(what).length - 1

async function openSettings(b, url, onPc) {
  await b.go(url || LOCAL_URL)
  await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'app')
  await b.click('[aria-label="Menu"]')
  await b.click('[role=menuitem]', 'Settings')
  await b.waitText(/Remote access/i)
  if (onPc) await until(async () => { const c = await pcSwitch(b, 'clipboard'); return c && c.on && !c.dead }, 8000, 'This PC')
  await showSection(b)
}

function approvedLines() {
  try {
    const draft = fs.readFileSync(path.join(__dirname, '..', 'docs', 'phone-access-text.md'), 'utf8')
    const body = draft.split('## What Remote access is')[1].split('\n---')[0].replace(/\*\*/g, '')
    return body.split('\n').map((l) => l.replace(/^- /, '').trim()).filter(Boolean)
  } catch { return null }
}

async function main() {
  let { app, terminator, devs } = await startHub()
  const b = await startEdge()
  const lines = approvedLines()
  try {
    await b.signedOut()
    await b.phone(false)
    await b.go(LOCAL_URL + '?t=' + LINK_SECRET)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in at the PC')

    setState({ on: false, state: 'off' })
    await openSettings(b)
    const states = [
      ['off', { on: false, state: 'off' }, /Off/, /Devices can.t reach this PC over the internet/],
      ['connecting', { state: 'connecting' }, /Connecting/, /connecting/],
      ['on', {}, /\bOn\b/, /can reach this PC from anywhere/],
      ['problem', { state: 'problem', problem: 'The relay refused this PC: it is blocked.' }, /Problem/, /The relay refused this PC: it is blocked\./],
      ['warning', { warning: 'A certificate for this PC’s address appeared in the public logs that this PC did not ask for.', cert: { ...BASE.cert, renewalFailed: true } }, /Turn Remote access off now/, /Someone with control of the domain/],
      ['not-set-up', { setUp: false, on: false, state: 'off', host: null, cert: null, watch: null }, /Not set up/, /npm run pipe:setup/],
    ]
    for (const dark of [false, true]) {
      await b.phone(dark)
      for (const [name, patch, a, c] of states) {
        setState(patch)
        const t = await until(async () => { const x = await sectionText(b); return x && a.test(x) && c.test(x) ? x : null }, 6000, 'state ' + name)
        if (!dark) {
          check('state "' + name + '" is shown in words', !!t)
          if (name === 'off') check('off: the switch is off, and Connect a device is dead with the reason', !(await switchOn(b)) && await b.ev('(() => { const e = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === "Connect a device"); return !!e && e.disabled })()') && /Turn Remote access on to connect a device/.test(t))
          const openDetails = () => b.ev('(() => { const t = document.querySelector("[data-testid=phone-access-details]"); if (t && t.getAttribute("aria-expanded") !== "true") t.click(); return !!t })()')
          if (name === 'on') {
            check('on: the verdict comes first, "Remote access is safe to use", and the technical lines are folded', /Remote access is safe to use/.test(t) && !/The certificate ends on/.test(t) && await openDetails(), t)
            await until(async () => /The certificate ends on/.test(await sectionText(b)), 5000, 'details open')
            const tOpen = await sectionText(b)
            check('on: small print says when the certificate ends and when the public logs were last checked', (tOpen.includes('The certificate ends on ' + endText('en-GB')) || tOpen.includes('The certificate ends on ' + endText('en-US'))) && /last checked 3 h ago/.test(tOpen), tOpen)
          }
          if (name === 'on') {
            check('on: the address shows with its secret part dotted out (the label sent unmasked is never shown)', /••••••\.pcid123\.example\.test/.test(t) && !/vubxyz23/.test(t), t)
            check('on: the switch is on', await switchOn(b))
          }
          if (name === 'warning') {
            await openDetails()
            const tw = await until(async () => { const x = await sectionText(b); return /still works for some days/.test(x) ? x : null }, 5000, 'warning details')
            check('a warning: "Turn Remote access off now" first, with what to do; the warning and the failed renewal under Technical details', /Turn Remote access off now/.test(t) && !!tw && /A certificate was made for your address that this PC did not ask for/.test(tw) && /The certificate could not be renewed/.test(tw), tw)
          }
          if (name === 'not-set-up') check('not set up: the switch cannot be turned on', await b.ev(dead(SW)))
        }
        await showSection(b)
        await b.shot('state-' + name + '-' + (dark ? 'dark' : 'light'))
      }
    }
    await b.phone(false)

    const hostLine = () => inSection(b, 's.querySelector("[data-testid=phone-access-host]").innerText')
    setState({ phoneAddress: '••••••.pcid123.example.test:8443' })
    const withPort = await until(async () => { const x = await hostLine(); return x && /:8443/.test(x) ? x : null }, 6000, 'the address with its port')
    check('the address is shown with its port, the secret part dotted out', withPort === '••••••.pcid123.example.test:8443', withPort)
    await showSection(b)
    await b.shot('address-with-port-light')
    setState({ host: '••••••.pcid123.example.test:8443', phoneAddress: 'vubxyz23.pcid123.example.test' })
    const noPort = await until(async () => { const x = await hostLine(); return x && !/:8443/.test(x) ? x : null }, 6000, 'the address without a port')
    check('without a port the address shows none (and the secret part is dotted out even when sent plain)', noPort === '••••••.pcid123.example.test' && !/vubxyz23/.test(await sectionText(b)), noPort)
    setState({ host: '••••••.pcid123.example.test:8443' })
    const oldPc = await until(async () => { const x = await hostLine(); return x && /:8443/.test(x) ? x : null }, 6000, 'the old field')
    check('a PC that does not send the new field still shows its address (old field)', oldPc === '••••••.pcid123.example.test:8443', oldPc)

    const SVT = {
      ceiling: 'This week’s slots for new device connections are taken. Your PC will try again by itself on Nov 27, 2026, 9:00 AM. You don’t need to do anything.',
      busy: 'The Awaydesk (beta) service is busy or can’t be reached right now. Your PC will keep trying by itself.',
      queued: 'The Awaydesk (beta) service is getting this PC’s certificate. Your PC finishes setting up by itself; you don’t need to do anything.',
      inviteNeeded: 'Remote access needs an invite code for now. Enter the code you were given.',
      inviteBad: 'That invite code didn’t work. It may have been used already or have expired. Ask for a new one.',
      closed: 'New device connections are paused for now. Nothing on your PC was changed. Please try again later.',
      blocked: 'Remote access has been switched off for this PC by the service. If you think this is a mistake, write to abuse@example.test.',
      clock: 'Your PC’s clock is off by about 7 minutes. Set the right time, then try again.',
      bug: 'Remote access could not be set up (csr-bad)',
      renewal: 'Remote access works until Dec 1, 2026. The service that renews it can’t be reached right now; your PC keeps trying.',
      pass: 'The relay did not take this PC’s pass. Your PC tries again every hour by itself.',
      mismatch: 'The Awaydesk (beta) service named another domain or relay than the one built into this Hub, so this PC kept what it had. Do not use Remote access until this is explained.',
      certRefused: 'The Awaydesk (beta) service sent a certificate this PC could not check, so this PC did not take it. Remote access keeps working until Dec 1, 2026 with the certificate it has.',
      limit: 'Today’s data allowance for Remote access is used up. It starts again at 2:00 AM.',
      notFull: 'Remote access isn’t fully set up. Run npm run pipe:setup on the PC.',
      relayDown: 'This PC isn’t connected to the relay right now. It keeps trying.',
      ended: 'Remote access stopped on Nov 21, 2026 because its certificate ran out. Your PC keeps trying to renew it.',
    }
    const svc = (o) => ({ kind: 'plain', relayOn: true, askTimeInText: false, waiting: false, nextAskAt: null, certEnd: END, passEnd: Date.now() + 3 * 86400e3, lastError: null, ...o })
    const noCert = { setUp: false, host: null, phoneAddress: null, cert: null, watch: null }
    const wait = (problem, extra, sv) => ({ ...noCert, state: 'problem', problem, service: svc({ kind: 'waiting', waiting: true, nextAskAt: Date.now() + 6 * 3600e3, certEnd: null, passEnd: null, ...sv }), ...extra })
    const stopped = (code, problem) => ({ ...noCert, state: 'problem', problem, service: svc({ kind: 'refused', certEnd: null, passEnd: null, lastError: { code, at: Date.now(), text: problem } }) })
    const svcStates = [
      ['on', { service: svc({}) }, 'On', [/Service mode/, /can reach this PC from anywhere/, /The certificate ends on/], 0],
      ['connecting', { state: 'connecting', service: svc({}) }, 'Connecting', [/Service mode/], 0],
      ['off', { on: false, state: 'off', service: svc({}) }, 'Off', [/Service mode/, /Devices can.t reach this PC over the internet/], 0],
      ['waiting-places-taken', wait(SVT.ceiling, {}, { askTimeInText: true }), 'Waiting', [SVT.ceiling], 0],
      ['waiting-busy', wait(SVT.busy), 'Waiting', [SVT.busy, /This PC asks the service again on /], 0],
      ['waiting-queued', wait(SVT.queued), 'Waiting', [SVT.queued, /This PC asks the service again on /], 0],
      ['waiting-while-off', wait(SVT.busy, { on: false, state: 'off' }), 'Waiting', [SVT.busy, /can be turned on once this PC has finished setting up/], 0],
      ['invite-needed', stopped('invite-needed', SVT.inviteNeeded), 'Problem', [SVT.inviteNeeded], 0],
      ['invite-bad', stopped('invite-bad', SVT.inviteBad), 'Problem', [SVT.inviteBad], 0],
      ['closed', stopped('closed', SVT.closed), 'Problem', [SVT.closed], 0],
      ['blocked', stopped('blocked', SVT.blocked), 'Problem', [SVT.blocked], 0],
      ['clock', stopped('clock', SVT.clock), 'Problem', [SVT.clock], 0],
      ['bug-code', stopped('csr-bad', SVT.bug), 'Problem', [SVT.bug], 0],
      ['cert-refused', stopped('cert-bad', SVT.notFull), 'Problem', [SVT.notFull], 0],
      ['pass-refused', { state: 'problem', problem: SVT.pass, service: svc({}) }, 'Problem', [SVT.pass], 0],
      ['renewal', { state: 'problem', problem: SVT.renewal, service: svc({ kind: 'renewal', lastError: { code: 'busy', at: Date.now(), text: SVT.renewal } }) }, 'On', [SVT.renewal, /Please note/, /The certificate ends on/], 1],
      ['renewal-relay-down', { state: 'problem', problem: SVT.renewal, service: svc({ kind: 'renewal', relayOn: false, lastError: { code: 'busy', at: Date.now(), text: SVT.renewal } }) }, 'Problem', [SVT.relayDown, SVT.renewal, /Please note/], 1],
      ['cert-ended', { state: 'problem', problem: SVT.ended, cert: { expiresAt: Date.now() - 5 * 86400e3, renewAt: Date.now() - 35 * 86400e3, renewalFailed: true }, service: svc({ certEnd: Date.now() - 5 * 86400e3, lastError: { code: 'busy', at: Date.now(), text: SVT.ended } }) }, 'Problem', [SVT.ended], 0],
      ['data-allowance', { notice: SVT.limit, service: svc({}) }, 'On', [SVT.limit, /Please note/], 1],
      ['another-domain', { warning: SVT.mismatch, service: svc({ kind: 'mismatch', lastError: { code: 'info-mismatch', at: Date.now(), text: null } }) }, 'On', [SVT.mismatch, /The Awaydesk \(beta\) service named another domain than this Hub expects/], 0],
      ['certificate-refused', { warning: SVT.certRefused, service: svc({ kind: 'cert-refused', lastError: { code: 'cert-bad', at: Date.now(), text: null } }) }, 'On', [SVT.certRefused, /This PC did not take a certificate the Awaydesk \(beta\) service sent/], 0],
    ]
    const norm = (t) => t.replace(/\s+/g, ' ')
    const cspSeen = () => b.ev('window.__csp ? window.__csp.length : 0')
    const noise = () => b.seen.filter((m) => m.method === 'Runtime.exceptionThrown' || (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') || (m.method === 'Log.entryAdded' && m.params.entry.level === 'error')).length
    const noise0 = noise()
    const csp0 = await cspSeen()
    const noSideways = () => b.ev('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && (() => { const s = ' + SECTION + '; return !!s && s.scrollWidth <= s.clientWidth + 1 })()')
    const wordOf = () => inSection(b, '(() => { const e = s.querySelector("[data-testid=phone-access-state]"); return e ? e.innerText.trim() : null })()')
    const noticeCount = () => inSection(b, 's.querySelectorAll("[data-testid=phone-access-notice]").length')
    setState({ service: svc({}) })
    for (const [view, dark] of [['phone', false], ['phone', true], ['wide', false], ['wide', true]]) {
      if (view === 'phone') await b.phone(dark)
      else await b.wide(dark)
      for (const [name, patch, word, wants, notices] of svcStates) {
        setState(patch)
        if (name.startsWith('waiting') && !dark) {
          const shown = await until(async () => (await wordOf()) === 'Waiting' && await inSection(b, '(() => { const r = s.querySelector("[data-testid=phone-access-retry]"); const c = s.querySelector("[data-slot=collapsible-content]"); return { retry: r ? r.innerText : null, folded: !c || c.offsetHeight === 0 || c.hidden } })()'), 6000, 'waiting, folded ' + name + ' ' + view)
          const wantRetry = name !== 'waiting-places-taken'
          check('service mode, ' + name + ' (' + view + '): with Technical details folded, ' + (wantRetry ? 'the "asks the service again" time is still in sight' : 'no separate retry line (the time is in the sentence)'), shown.folded && (wantRetry ? /This PC asks the service again on /.test(shown.retry || '') : shown.retry === null), JSON.stringify(shown))
        }
        const t = await until(async () => { await openTech(b); const x = await sectionText(b); return x && (await wordOf()) === word && norm(x).includes(norm(wants.find((w) => typeof w === 'string') || word)) ? x : null }, 6000, 'service state ' + name + ' ' + view)
        await showSection(b)
        const flat = norm(t)
        const missing = wants.filter((w) => (typeof w === 'string' ? !flat.includes(norm(w)) : !w.test(flat)))
        const own = /DNS|token|Domain:|Server:|Cloudflare/i.test(t)
        const ok = missing.length === 0 && (await noticeCount()) === notices && !own && (await noSideways())
        if (!dark) check('service mode, ' + name + ', ' + view + ': "' + word + '", the PC\'s sentences as they come, ' + notices + ' notice(s), no own-mode parts, no sideways scroll', ok, 'missing ' + JSON.stringify(missing.map(String)) + ' notices ' + await noticeCount() + ' own ' + own + ' sideways ' + !(await noSideways()))
        if (name === 'waiting-places-taken' && !dark) check('service mode, waiting, places taken (' + view + '): the time is in the sentence once, and the screen adds no second "asks the service again" line', !/This PC asks the service again/.test(t) && t.split('will try again by itself on').length === 2)
        if (name === 'waiting-queued' && !dark) check('service mode, waiting (' + view + '): not the red problem look (the word is Waiting, and the dot is not red)', (await wordOf()) === 'Waiting' && await inSection(b, '!s.querySelector("[class*=bg-destructive]") && !s.querySelector("[data-slot=alert]")'))
        if (name === 'renewal' && !dark) check('service mode, renewal (' + view + '): a notice (not the red alert), the state is not red', await inSection(b, '!!s.querySelector("[data-testid=phone-access-notice]") && !s.querySelector("[class*=bg-destructive]") && !s.querySelector("[data-slot=alert][class*=text-destructive]")'))
        if (name === 'renewal-relay-down' && !dark) check('service mode, renewal with the PC not signed in to the relay (' + view + '): not On; the red problem look saying so, and the renewal sentence as a notice', (await wordOf()) === 'Problem' && (await noticeCount()) === 1 && await inSection(b, '!!s.querySelector("[class*=bg-destructive]")'))
        if (name === 'another-domain' && !dark) check('service mode, another domain (' + view + '): under its own title only, not under the certificate title, nor with its advice', !/A certificate was made for your address/.test(t) && !/Turn Remote access off and tell whoever set it up/.test(t))
        if (name === 'certificate-refused' && !dark) check('service mode, a refused certificate (' + view + '): a warning under its own title, not under the certificate-nobody-asked-for title nor with its advice, and not a red problem', !/A certificate was made for your address/.test(t) && !/Turn Remote access off and tell whoever set it up/.test(t) && !(await inSection(b, '!!s.querySelector("[class*=bg-destructive]")')))
        await b.shot('service-' + name + '-' + view + '-' + (dark ? 'dark' : 'light'))
      }
    }
    await b.phone(false)
    check('service mode, all states, both widths, both themes: no console error and no page exception', noise() === noise0, noise() - noise0 + ' new')
    check('service mode, all states: no Content-Security-Policy report', (await cspSeen()) === csp0 && !b.seen.some((m) => m.method === 'Log.entryAdded' && /Content Security Policy|Refused to/i.test(m.params.entry.text || '')))
    setState({ state: 'problem', problem: SVT.renewal, service: svc({ lastError: { code: 'busy', at: Date.now(), text: SVT.renewal } }) })
    await until(async () => (await wordOf()) === 'Problem', 6000, 'the renewal sentence without its kind')
    check('service mode: the renewal sentence without the kind "renewal" is the red Problem, not a notice (no guessing from words)', (await noticeCount()) === 0)
    setState({ warning: SVT.mismatch, service: svc({ lastError: { code: 'info-mismatch', at: Date.now(), text: null } }) })
    await until(async () => { await openTech(b); return /A certificate was made for your address/.test((await sectionText(b)) || '') }, 6000, 'the mismatch sentence without its kind')
    check('service mode: the another-domain sentence without the kind "mismatch" is under the certificate title (no guessing from words)', !/named another domain than this Hub expects/.test(await sectionText(b)))
    setState({})

    setState({})
    await sleep(300)
    check('before the first time, nothing is remembered on this device', (await stored(b)) === null)
    await b.click('button', 'Connect a device')
    const first = await until(() => sheetText(b), 5000, 'the first-time text')
    check('the text is the approved one, every line of it, word for word', lines === null ? true : lines.every((l) => first.replace(/\s+/g, ' ').includes(l.replace(/\s+/g, ' '))), lines && lines.find((l) => !first.replace(/\s+/g, ' ').includes(l.replace(/\s+/g, ' '))))
    check('with the tick box "I understand and would like to connect a device"', /I understand and would like to connect a device/.test(first) && (await b.ev('!!document.querySelector("[data-slot=sheet-content] [role=checkbox]")')))
    check('and no QR code before it', !(await hasQr(b)))
    const button = '[data-slot=sheet-content] button'
    const goDead = () => b.ev('(() => { const e = [...document.querySelectorAll("[data-slot=sheet-content] button")].find((x) => x.innerText.trim() === "Continue"); return !!e && (e.disabled === true || e.getAttribute("aria-disabled") === "true" || e.hasAttribute("data-disabled")) })()')
    check('the button is dead until the box is ticked', await goDead())
    await b.click(button, 'Continue')
    check('pressing the dead button does nothing', (await sheetOpen(b)) && !(await hasQr(b)) && (await stored(b)) === null)
    await b.shot('first-time-text-light')
    await b.phone(true)
    await sleep(300)
    await b.shot('first-time-text-dark')
    await b.phone(false)
    await sleep(200)
    await b.click('[data-slot=sheet-content] [role=checkbox]')
    check('ticking the box makes the button work', !(await goDead()))
    await b.shot('first-time-ticked-light')
    await b.key('Escape')
    check('closing the text without going on keeps nothing and shows no QR code', !(await sheetOpen(b)) && !(await hasQr(b)) && (await stored(b)) === null)
    await b.click('button', 'Connect a device')
    await until(() => sheetText(b), 5000, 'text again')
    check('the box is not ticked again when the text comes back', await goDead())
    await b.click('[data-slot=sheet-content] [role=checkbox]')
    await b.click(button, 'Continue')
    await until(() => hasQr(b), 8000, 'the QR code after the tick')
    check('after the tick the QR code appears, the text is gone, and this device remembers it', !(await sheetOpen(b)) && (await stored(b)) === 'yes')
    const link = await b.ev('document.querySelector("[data-testid=pair-link]").innerText')
    check('it is a real pairing link, with its countdown and Copy link', /^https:\/\/hubpipe\.test\/#p=[A-Za-z0-9_-]{22}$/.test(link) && /The code works once\./.test(await sectionText(b)) && /Copy link/.test(await sectionText(b)), link)
    await inSection(b, 's.querySelector("svg[role=img]").scrollIntoView({ block: "center" })')
    await sleep(200)
    await b.shot('qr-light')
    await b.phone(true)
    await sleep(300)
    await b.shot('qr-dark')
    await b.phone(false)

    await openSettings(b)
    await b.click('button', 'Connect a device')
    await until(() => hasQr(b), 8000, 'the QR code the second time')
    check('the second time the QR code comes straight away, no text', !(await sheetOpen(b)))
    await b.click('button', 'What is this?')
    const again = await until(() => sheetText(b), 5000, 'What is this?')
    check('"What is this?" shows the same text again, without the tick box', lines === null ? /What Remote access is/.test(again) : lines.every((l) => again.replace(/\s+/g, ' ').includes(l.replace(/\s+/g, ' '))))
    check('and it has no tick box and no QR button, only Close', !/I understand and would like to connect a device/.test(again) && !(await b.ev('!!document.querySelector("[data-slot=sheet-content] [role=checkbox]")')) && /Close/.test(again))
    await b.shot('what-is-this-light')
    await b.click('[data-slot=sheet-content] button', 'Close')
    check('Close puts it away', !(await sheetOpen(b)))
    await b.ev('localStorage.removeItem("hub.phoneAccessUnderstood")')
    await b.phone(true)
    await openSettings(b)
    await b.click('button', 'Connect a device')
    await until(() => sheetText(b), 5000, 'the text again after forgetting')
    check('a device that has not ticked sees the text (dark too)', !(await hasQr(b)) && await goDead())
    await b.key('Escape')

    await b.phone(false)
    await openSettings(b)
    await b.ev('localStorage.setItem("hub.phoneAccessUnderstood", "yes")')
    await b.click('button', 'Connect a device')
    await until(() => hasQr(b), 8000, 'a code to reset')
    await b.click('button', 'Reset address')
    const sure = await b.waitText(/Reset the address\?/)
    check('Reset address asks first, and says every device is removed and has to be connected again', /Every device is removed and has to be connected again/.test(sure) && /a code that is still waiting stops working/.test(sure) && !/this device loses its connection/.test(sure))
    await b.shot('reset-confirm-light')
    await b.click('button', 'Cancel')
    check('Cancel resets nothing', fake.resets === 0 && (await hasQr(b)))
    await b.click('button', 'Reset address')
    await b.waitText(/Reset the address\?/)
    await b.phone(true)
    await sleep(300)
    await b.shot('reset-confirm-dark')
    await b.phone(false)
    await b.click('[role=alertdialog] button', 'Reset address')
    await until(() => fake.resets === 1, 4000, 'the reset reaching the PC')
    check('confirming sends the reset, once, and the code that was showing goes away', fake.resets === 1 && !(await hasQr(b)))

    await b.signedOut()
    await b.go(LOCAL_URL + '?t=' + LINK_SECRET)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in again at the PC')
    await openSettings(b)

    await showSection(b)
    await b.click(SW)
    const offAsk = await b.waitText(/Turn Remote access off?\?/)
    check('turning off at the PC asks first, and does not talk about this device losing its connection', !/this device loses/.test(offAsk))
    await b.click('button', 'Cancel')
    check('Cancel leaves it on', fake.setCalls.length === 0 && (await switchOn(b)))
    await b.click(SW)
    await b.waitText(/Turn Remote access off?\?/)
    await b.click('[role=alertdialog] button', 'Turn off')
    await until(() => fake.setCalls.length === 1 && fake.setCalls[0] === false, 4000, 'switch off')
    await until(async () => !(await switchOn(b)), 4000, 'switch shows off')
    check('confirming turns it off, and the section follows', /Off/.test(await sectionText(b)) && !(await hasQr(b)))
    await b.click(SW)
    await b.waitText(/Turn Remote access on?\?/)
    await b.click('[role=alertdialog] button', 'Turn on')
    await until(async () => (await switchOn(b)), 4000, 'switch shows on')
    check('at the PC it can be turned on again', fake.setCalls.join() === 'false,true')

    await b.signedOut()
    await b.phone(false)
    await b.go(PIPE_URL + '#p=' + devs.newTicket().ticket)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in over the pipe')
    await b.click('[aria-label="Menu"]')
    await b.click('[role=menuitem]', 'Settings')
    await b.waitText(/Remote access/i)
    await showSection(b)
    await b.click(SW)
    const pipeOff = await b.waitText(/Turn Remote access off?\?/)
    check('over the pipe, turning off first warns that this device will lose its connection', /this device loses its connection/.test(pipeOff) && /turn Remote access on again at the PC or over Tailscale/.test(pipeOff))
    await b.shot('pipe-off-warning-light')
    await b.click('button', 'Cancel')
    check('Cancel keeps it on', fake.setCalls.length === 2)
    await b.click('button', 'Reset address')
    const pipeReset = await b.waitText(/Reset the address\?/)
    check('over the pipe, Reset address also says this device loses its connection', /This device is connected through Remote access, so it loses its connection now/.test(pipeReset))
    await b.click('button', 'Cancel')
    setState({ on: false, state: 'off' })
    await until(async () => !(await switchOn(b)), 4000, 'off over the pipe')
    check('over the pipe, with it off, the switch cannot be turned on and says why', (await b.ev(dead(SW))) && /can be turned on only at the PC or over Tailscale/.test(await sectionText(b)))
    await showSection(b)
    await b.shot('pipe-cannot-turn-on-light')
    await b.phone(true)
    await sleep(300)
    await b.shot('pipe-cannot-turn-on-dark')
    await b.phone(false)
    setState({})

    app.pcAccess.set({ screen: true, clipboard: true, clipboardPipe: false, actions: false })
    await openSettings(b, PIPE_URL, true)
    await showPc(b)
    let t = await pcText(b)
    check('over the pipe: the clipboard is on, so "Also over Remote access" shows, off', /Also over Remote access/.test(t) && (await pcSwitch(b, 'clipboardPipe')).on === false)
    let sw = { screen: await pcSwitch(b, 'screen'), clipboard: await pcSwitch(b, 'clipboard'), pipe: await pcSwitch(b, 'clipboardPipe'), actions: await pcSwitch(b, 'actions') }
    check('over the pipe: a switch that is on can be turned off (screen, clipboard)', sw.screen.on && !sw.screen.dead && sw.clipboard.on && !sw.clipboard.dead)
    check('over the pipe: a switch that is off is dead (Also over Remote access, scripts)', !sw.pipe.on && sw.pipe.dead && !sw.actions.on && sw.actions.dead)
    check('over the pipe: each dead switch says where to turn it on, once each', countOf(t, ONLY_OFF) === 2, 'count ' + countOf(t, ONLY_OFF))
    await b.shot('this-pc-pipe-light')
    await b.phone(true)
    await sleep(300)
    await b.shot('this-pc-pipe-dark')
    await b.phone(false)
    await b.click(PCSW('screen'))
    const offAsk6 = await b.waitText(/Turn off Screen glance\?/)
    check('over the pipe: turning a switch off asks first', /can't look at the PC's screen/.test(offAsk6))
    await b.click('[role=alertdialog] button', 'Turn off')
    await until(async () => app.pcAccess.get().screen === false, 4000, 'screen off at the PC')
    await until(async () => (await pcSwitch(b, 'screen')).dead, 4000, 'screen shows dead')
    t = await pcText(b)
    check('over the pipe: once off, the screen switch cannot be turned on again, and says so', countOf(t, ONLY_OFF) === 3 && (await pcSwitch(b, 'screen')).on === false)
    app.pcAccess.set({ clipboardPipe: true })
    await openSettings(b, PIPE_URL, true)
    await showPc(b)
    const pipeOn = await pcSwitch(b, 'clipboardPipe')
    check('over the pipe: "Also over Remote access", when it is on, can be turned off', pipeOn.on && !pipeOn.dead)
    await b.click(PCSW('clipboardPipe'))
    const offPipe = await b.waitText(/Turn off Clipboard over Remote access\?/)
    check('over the pipe: its confirmation says what it stops', /can't read or fill the PC's clipboard any more/.test(offPipe) && /still can/.test(offPipe))
    await b.click('[role=alertdialog] button', 'Turn off')
    await until(async () => app.pcAccess.get().clipboardPipe === false, 4000, 'clipboardPipe off at the PC')
    await until(async () => (await pcSwitch(b, 'clipboardPipe')).dead, 4000, 'clipboardPipe shows dead')
    check('over the pipe: and once off it cannot be turned on from there', (await pcSwitch(b, 'clipboardPipe')).on === false)
    await b.click(PCSW('clipboard'))
    await b.waitText(/Turn off Clipboard\?/)
    check('turning the clipboard off says Also over Remote access goes off with it', /Clipboard over Remote access goes off with it/.test(await b.text()))
    await b.click('[role=alertdialog] button', 'Turn off')
    await until(async () => app.pcAccess.get().clipboard === false, 4000, 'clipboard off at the PC')
    await until(async () => !/Also over Remote access/.test((await pcText(b)) || ''), 4000, 'the second switch gone')
    check('with the clipboard off, "Also over Remote access" is not shown', !/Also over Remote access/.test(await pcText(b)))

    const chatTools = async (url, pcState, label) => {
      app.pcAccess.set(pcState)
      await b.go(url)
      await b.click("span,div,p,h2,h3,a,button", "Clipboard test chat")
      await until(async () => !!(await b.ev("!!document.querySelector(\"textarea\")")), 10000, "the composer " + label)
      await until(async () => (await b.text()).includes("console.log(1)"), 10000, "the reply " + label)
      await sleep(800)
      return {
        paste: await b.ev("!!document.querySelector('[aria-label=\"More for this message\"]')"),
        copy: await b.ev("document.querySelectorAll('[aria-label=\"Copy to PC\"]').length"),
      }
    }
    let tools = await chatTools(PIPE_URL, { clipboard: true, clipboardPipe: false }, "pipe off")
    check('over the pipe with "Clipboard over Remote access" off: no paste menu and no Copy to PC, as with the clipboard off', tools.paste === false && tools.copy === 0, JSON.stringify(tools))
    await b.shot("chat-pipe-clipboard-off")
    tools = await chatTools(PIPE_URL, { clipboard: true, clipboardPipe: true }, "pipe on")
    check("over the pipe with both switches on: the paste menu and Copy to PC are there", tools.paste === true && tools.copy >= 2, JSON.stringify(tools))
    tools = await chatTools(PIPE_URL, { clipboard: false, clipboardPipe: false }, "clipboard off")
    check("over the pipe with the clipboard off: neither", tools.paste === false && tools.copy === 0, JSON.stringify(tools))
    await b.signedOut()
    await b.go(LOCAL_URL + "?t=" + LINK_SECRET)
    await until(async () => !!(await b.ev("!!document.querySelector('[aria-label=\"Menu\"]')")), 15000, "signed in at the PC for the chat")
    tools = await chatTools(LOCAL_URL, { clipboard: true, clipboardPipe: false }, "at the PC")
    check('at the PC the clipboard switch alone counts: the paste menu and Copy to PC are there', tools.paste === true && tools.copy >= 2, JSON.stringify(tools))
    await b.signedOut()

    await b.go(LOCAL_URL + '?t=' + LINK_SECRET)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in at the PC again')
    app.pcAccess.set({ screen: true, clipboard: true, clipboardPipe: false, actions: false })
    await openSettings(b, LOCAL_URL, true)
    await showPc(b)
    t = await pcText(b)
    sw = { screen: await pcSwitch(b, 'screen'), pipe: await pcSwitch(b, 'clipboardPipe'), actions: await pcSwitch(b, 'actions') }
    check('at the PC: every switch can be used, and no sentence about Remote access shows', !sw.screen.dead && !sw.pipe.dead && !sw.actions.dead && countOf(t, ONLY_OFF) === 0 && /Also over Remote access/.test(t))
    await b.shot('this-pc-pc-light')
    await b.phone(true)
    await sleep(300)
    await b.shot('this-pc-pc-dark')
    await b.phone(false)
    await b.click(PCSW('clipboardPipe'))
    const onPipe = await b.waitText(/Turn on Clipboard over Remote access\?/)
    check('at the PC: turning "Also over Remote access" on asks, and says who can read the clipboard from where', /from anywhere on the internet/.test(onPipe) && /passwords included/.test(onPipe))
    await b.click('button', 'Cancel')
    check('Cancel leaves it off', app.pcAccess.get().clipboardPipe === false)
    await b.click(PCSW('clipboardPipe'))
    await b.waitText(/Turn on Clipboard over Remote access\?/)
    await b.click('[role=alertdialog] button', 'Turn on')
    await until(async () => app.pcAccess.get().clipboardPipe === true, 4000, 'clipboardPipe on at the PC')
    await until(async () => (await pcSwitch(b, 'clipboardPipe')).on, 4000, 'clipboardPipe shows on')
    check('at the PC: confirming turns it on (the PC keeps it), and the switch follows', app.pcAccess.get().clipboardPipe === true && app.pcAccess.on('clipboard', 'pipe') === true)
    await b.click(PCSW('clipboard'))
    await b.waitText(/Turn off Clipboard\?/)
    await b.click('[role=alertdialog] button', 'Turn off')
    await until(async () => !/Also over Remote access/.test((await pcText(b)) || ''), 4000, 'the second switch gone at the PC')
    check('at the PC: turning the clipboard off takes the second switch away, and it is off on the PC too', app.pcAccess.get().clipboardPipe === false)
    await b.click(PCSW('clipboard'))
    await b.waitText(/Turn on Clipboard\?/)
    await b.click('[role=alertdialog] button', 'Turn on')
    await until(async () => /Also over Remote access/.test((await pcText(b)) || ''), 4000, 'the second switch back')
    check('at the PC: with the clipboard on again, the second switch is back and still off', (await pcSwitch(b, 'clipboardPipe')).on === false)

    await b.signedOut()
    await b.go(LOCAL_URL + '?t=' + LINK_SECRET)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in again at the PC')
    await until(() => b.ev('navigator.serviceWorker.getRegistration().then((r) => !!(r && r.active))'), 10000, 'the service worker')
    await b.go(LOCAL_URL)
    await until(() => b.ev('!!navigator.serviceWorker.controller'), 10000, 'the service worker in charge')
    await terminator.close()
    await app.close()
    for (const dark of [false, true]) {
      await b.phone(dark)
      await b.go(LOCAL_URL)
      const down = await b.text()
      if (!dark) {
        check('with the PC stopped, a page load shows "Can\'t reach your PC. It may be off, asleep or offline." with Try again', /Can't reach your PC/.test(down) && /It may be off, asleep or offline\./.test(down) && /Try again/.test(down), down)
        check('and none of the app is shown in its place', !(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')) && !/Chats|Settings|New chat/.test(down))
      }
      await b.shot('cant-reach-' + (dark ? 'dark' : 'light'))
    }
    await b.phone(false)
    const other = await b.ev('fetch("/app-does-not-exist.js").then(() => "answered", () => "failed")')
    check('requests that are not page loads are not touched (a fetch with the PC stopped just fails)', other === 'failed')
    ;({ app, terminator, devs } = await startHub())
    await b.click('a', 'Try again')
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'the app after Try again')
    check('Try again, once the PC is back, shows the app (signed in)', true)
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
