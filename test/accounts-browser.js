const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
const REAL_ENV = { ...process.env }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-accounts-'))
const madeUp = require('./made-up-accounts')
madeUp.start({ tmp, labels: ['Day Job', 'Old Login', 'Side Hustle', 'Team Seat', 'Weekend Me'] })
const HOME = path.join(tmp, 'home')
fs.mkdirSync(HOME, { recursive: true })
process.env.HOME = HOME
process.env.USERPROFILE = HOME
assert.ok(os.homedir() === HOME, 'the home folder must be the throwaway one')
process.env.CLAUDE_HUB_HOME = path.join(tmp, 'hub-home')
process.env.CLAUDE_HUB_WEB = path.join(__dirname, '..', 'web', 'dist')
assert.ok(fs.existsSync(path.join(process.env.CLAUDE_HUB_WEB, 'index.html')), 'build the web app first')
const SHOTS = process.env.SHOTS || path.join(__dirname, '..', 'shots', 'hub-accounts')
fs.mkdirSync(SHOTS, { recursive: true })

const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p))
assert.ok(EDGE, 'Edge not found')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Accounts } = require('../src/accounts')
const { Push } = require('../src/push')
const { installFakeSwitcher, FAKE_CLAUDE } = require('./fake-switcher')

const LOCAL_PORT = 9491
const DEBUG_PORT = 9384
const TOKEN = 'c'.repeat(64)
const LOCAL_URL = 'http://127.0.0.1:' + LOCAL_PORT + '/'
const HOUR = 3600e3
const DAY = 24 * HOUR
const MIN = 60e3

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

const now = Date.now()
const extDir = installFakeSwitcher(HOME)
const sw = path.join(HOME, '.claude-switcher')
const fakeClaude = path.join(HOME, 'fake-claude.js')
fs.writeFileSync(fakeClaude, FAKE_CLAUDE)
write(path.join(HOME, '.vscode', 'extensions', 'anthropic.claude-code-2.0.0-win32-x64', 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude'), '')
const iso = (t) => new Date(t).toISOString()
const ACCOUNTS = [
  ['work', 'Day Job', 'blue', 'briefcase', 'Max 20x', [['session', 37, now + 2 * HOUR + 30 * MIN], ['weekly_all', 61, now + 5 * DAY + 15 * HOUR],
    ['weekly_scoped', 42, now + 5 * DAY + 15 * HOUR, 'Fable']], { loginExpiresAt: now + 2.5 * DAY }],
  ['side', 'Side Hustle', 'purple', 'rocket', 'Max 5x', [['session', 100, now + 3 * HOUR + 20 * MIN], ['weekly_all', 48, now + 3 * DAY]], { loginExpiresAt: now + 20 * DAY }],
  ['spare', 'Weekend Me', null, 'home', 'Pro', [['session', 0, null], ['weekly_all', 23, now + 4 * DAY + 2 * HOUR]], { loginExpiresAt: now + 20 * DAY }],
  ['gone', 'Old Login', 'orange', null, 'Max 5x', [], { loginExpiresAt: now - DAY, needsLogin: true }],
  ['team', 'Team Seat', 'green', 'organization', 'Team', [['weekly_all', 12, now + 6 * DAY], ['weekly_scoped', 30, now + 6 * DAY, 'Fable']], { loginExpiresAt: now + 20 * DAY }],
]
for (const [name, , , , plan, limits, meta] of ACCOUNTS) {
  write(path.join(sw, 'profiles', name + '.enc'), 'not read')
  write(path.join(sw, 'profiles', name + '.meta.json'), Object.assign({ email: name + '@example.test', accountUuid: 'uuid-' + name, plan }, meta))
  write(path.join(sw, 'usage', 'uuid-' + name + '.json'), { fetchedAtMs: now - 5 * MIN, utilization: { limits: limits.map(([kind, percent, at, model]) =>
    Object.assign({ kind, percent, resets_at: at ? iso(at) : null }, model ? { scope: { model: { display_name: model } } } : {})) } })
}
write(path.join(sw, 'pinning', 'work.json'), { v: 1, email: 'work@example.test', accountUuid: 'uuid-work', expiresAt: now - DAY })
write(path.join(sw, 'registry.json'), {
  accounts: [],
  display: Object.fromEntries(ACCOUNTS.map(([name, label, color, icon]) => [name, { label, color, icon }])),
  pins: { [path.join(HOME, 'code', 'app')]: 'work' },
})
write(path.join(sw, 'chat-pins.tsv'), 'aaaaaaaa-1111-4222-8333-444444444444\twork\tFix the build\n')
write(path.join(HOME, '.claude.json'), { oauthAccount: { emailAddress: 'work@example.test', accountUuid: 'uuid-work' } })

let app = null
async function startHub() {
  const push = new Push(path.join(tmp, 'push.json'))
  push.devices = () => []
  const signinSpawn = (bin, args, opts) => cp.spawn(process.execPath, [fakeClaude, ...args], opts)
  app = createServer({ token: TOKEN, hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no Claude here') } }),
    accounts: new Accounts({ home: HOME, switcherRoot: sw }), chats: { list: () => [], recent: () => [] },
    playground: path.join(tmp, 'play'), devicesPath: path.join(tmp, 'devices.json'), statePath: path.join(tmp, 'state.json'),
    pushPath: path.join(tmp, 'push.json'), remindersPath: path.join(tmp, 'reminders.json'), uploadsDir: path.join(tmp, 'uploads'), push, log: () => {},
    localApps: { list: async () => [] }, signinSpawn, signinPollMs: 30 })
  await app.listen(['127.0.0.1'], LOCAL_PORT)
}

const problems = []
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
  ws.on('message', (d) => {
    const m = JSON.parse(String(d))
    if (m.id && waiting.has(m.id)) { const { res, rej } = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result) }
    else if (m.method === 'Runtime.exceptionThrown') problems.push('exception: ' + (m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text))
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push('console.error: ' + m.params.args.map((a) => a.value || a.description).join(' '))
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''))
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
    send, ev, edge,
    async phone(dark) {
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
    },
    async go(url) {
      await send('Page.navigate', { url: 'about:blank' })
      await sleep(100)
      await send('Page.navigate', { url })
      await until(async () => (await ev('document.readyState')) === 'complete', 10000, 'page load ' + url)
      await sleep(200)
    },
    text: () => ev('document.body.innerText'),
    waitText: (re, ms) => until(async () => { const t = await ev('document.body.innerText'); return re.test(t) ? t : null }, ms || 10000, String(re)),
    async clickAt(selector, text) {
      const box = await until(() => ev('(() => { const els = [...document.querySelectorAll(' + JSON.stringify(selector) + ')].filter((e) => e.getClientRects().length && ' +
        (text ? JSON.stringify(text) + ' === (e.innerText || e.getAttribute("aria-label") || "").trim()' : 'true') + '); const e = els[0]; if (!e) return null; ' +
        'e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()'),
      6000, 'click target ' + selector + ' ' + (text || ''))
      return box
    },
    async clickPoint(box) {
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
      await sleep(350)
    },
    async click(selector, text) { await b.clickPoint(await b.clickAt(selector, text)) },
    async key(name, vk, text) {
      await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: vk }, text ? { text } : {}))
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: vk })
      await sleep(120)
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

const CARD = (name) => 'article#account-' + name
const cardText = (b, name) => b.ev('(() => { const c = document.querySelector(' + JSON.stringify(CARD(name)) + '); return c ? c.innerText : null })()')
const dialogText = (b) => b.ev('(() => { const d = document.querySelector("[role=alertdialog]"); return d ? d.innerText : null })()')
const dialogOpen = async (b) => !!(await dialogText(b))
async function openAccounts(b) {
  await b.go(LOCAL_URL + '#accounts')
  await until(async () => (await b.ev('document.querySelectorAll("article[id^=account-]").length')) >= 5, 15000, 'the five cards')
  await sleep(200)
}
const shotAt = async (b, name, top) => { await b.ev('(() => { const m = document.querySelector("main"); if (m) m.scrollTop = ' + (top || 0) + ' })()'); await sleep(150); await b.shot(name) }
const MOVED = /Sign in again|Add pinning login|New pinning login|Main login|Pinning login|Start 5-hour session|Switch to it|Pins\b|End date|Pinned:/
async function tabStops(b, n) {
  await b.ev('document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0)')
  const stops = []
  for (let i = 0; i < n; i++) {
    await b.key('Tab', 9)
    stops.push(await b.ev('(() => { const e = document.activeElement; return e ? (e.getAttribute("aria-label") || e.innerText || e.tagName).trim().split(/\\n/)[0].slice(0, 40) : null })()'))
  }
  return stops
}

async function main() {
  await startHub()
  const b = await startEdge()
  try {
    await b.signedOut()
    await b.phone(false)
    await b.go(LOCAL_URL + '?t=' + TOKEN)
    await until(async () => !!(await b.ev('!!document.querySelector(\'[aria-label="Menu"]\')')), 15000, 'signed in')

    for (const dark of [false, true]) {
      const mode = dark ? 'dark' : 'light'
      console.log('\nphone size, ' + mode)
      await b.phone(dark)
      await openAccounts(b)
      await shotAt(b, 'list-' + mode)
      const all = await b.text()

      const work = await cardText(b, 'work')
      check(mode + ': a card shows who it is (name, plan, email) and its usage in the Switcher\'s words', /Day Job/.test(work) && /Ultra/.test(work) && /work@example\.test/.test(work) &&
        /5h/.test(work) && /Fable/.test(work) && /Weekly/.test(work) && /37%/.test(work) && /42%/.test(work) && /61%/.test(work) && /2h 30m/.test(work) && /5d 15h/.test(work), work)
      const side = await cardText(b, 'side')
      check(mode + ': a used-up limit says when it comes back, as a clock time', /100%/.test(side) && /Out until|\d:\d\d [ap]m/i.test(side), side)
      check(mode + ': the live account shows "Active" in place of Switch, the others have Switch', /Active/.test(work) && !(await b.ev('!!document.querySelector("article#account-work [aria-label^=\\"Switch to\\"]")')) &&
        await b.ev('!!document.querySelector("article#account-side button[aria-label=\\"Switch to Side Hustle\\"]")') &&
        await b.ev('!!document.querySelector("article#account-spare button[aria-label=\\"Switch to Weekend Me\\"]")'))
      check(mode + ': none of the moved things on any card (no sliders button, sign-in, logins, validity, pins, Start 5-hour session)', !MOVED.test(all) &&
        !(await b.ev('!!document.querySelector("article button[aria-label^=\\"Sign in\\"]")')) && !/days? left|ends in/i.test(all), all.match(MOVED) + '')
      const gone = await cardText(b, 'gone')
      check(mode + ': an account whose login ended says so on its card, with no usage and no Switch', /main login has ended/.test(gone) && !/%/.test(gone) &&
        !(await b.ev('!!document.querySelector("article#account-gone button[aria-label^=\\"Switch\\"]")')), gone)
      const team = await cardText(b, 'team')
      check(mode + ': a plan with no 5-hour limit shows its model and Weekly only', /Fable/.test(team) && /Weekly/.test(team) && !/5h/.test(team), team)
      const fit = await b.ev('(() => { const c = [...document.querySelectorAll("article[id^=account-]")].slice(0, 3); return { bottom: c[2].getBoundingClientRect().bottom, h: innerHeight } })()')
      check(mode + ': three accounts fit on a phone screen (844 px high)', fit.bottom <= fit.h, JSON.stringify(fit))
      check(mode + ': the cards have 16 px corners', (await b.ev('getComputedStyle(document.querySelector("article#account-work")).borderTopLeftRadius')) === '16px')
      check(mode + ': a card is one button (its settings) with no button inside a button, and each Switch is its own button', await b.ev(
        '(() => { const cards = [...document.querySelectorAll("article[id^=account-]")]; return cards.every((c) => !c.querySelector("button button") && c.querySelectorAll("[data-slot=account-open]").length === 1 && ' +
        '![...c.querySelectorAll("button")].some((x) => x.getAttribute("data-slot") !== "account-open" && x.contains(c.querySelector("[data-slot=account-open]")))) })()'))

      const spot = await b.clickAt(CARD('spare'), null)
      const hit = await b.ev('(() => { const e = document.elementFromPoint(' + spot.x + ', ' + spot.y + '); return e && e.getAttribute("data-slot") })()')
      check(mode + ': the middle of a card is the card\'s own button', hit === 'account-open', hit)
      await b.clickPoint(spot)
      let t = await b.waitText(/name and colour/i)
      check(mode + ': a tap on a card opens that account\'s settings', /Weekend Me/.test(t) && /name and colour/i.test(t), t.slice(0, 200))
      await b.go(LOCAL_URL + '#accounts')
      await until(async () => (await b.ev('document.querySelectorAll("article[id^=account-]").length')) >= 5, 15000, 'cards again')
      await b.click('button', 'Switch')
      const asked = await dialogText(b)
      check(mode + ': a tap on Switch asks to confirm, and does not open the settings', /Switch to Side Hustle\?/.test(asked || '') && !/name and colour/i.test(await b.text()), asked)
      await shotAt(b, 'switch-confirm-' + mode)
      await b.click('[role=alertdialog] button', 'Cancel')
      check(mode + ': cancelling it leaves the list as it was', !(await dialogOpen(b)) && /Accounts/.test(await b.text()))

      await openAccounts(b)
      const stops = await tabStops(b, 14)
      const at = (s) => stops.indexOf(s)
      check(mode + ': Tab reaches the card and its Switch as separate stops, in order', at('Settings for Day Job') >= 0 && at('Settings for Side Hustle') > at('Settings for Day Job') &&
        at('Switch to Side Hustle') === at('Settings for Side Hustle') + 1 && at('Settings for Weekend Me') > at('Switch to Side Hustle'), stops.join(' | '))
      await b.ev('document.querySelector("article#account-side [data-slot=account-open]").focus()')
      const ring = await b.ev('getComputedStyle(document.querySelector("article#account-side [data-slot=account-open]")).boxShadow')
      check(mode + ': the focused card shows a focus ring', ring && ring !== 'none', ring)
      await shotAt(b, 'card-focus-' + mode)
      await b.key('Enter', 13, '\r')
      t = await b.waitText(/name and colour/i)
      check(mode + ': Enter on the focused card opens its settings', /Side Hustle/.test(t))

      console.log(' inside the settings, ' + mode)
      await b.go(LOCAL_URL + '#account=work')
      t = await b.waitText(/name and colour/i)
      await shotAt(b, 'settings-work-' + mode)
      check(mode + ': inside: the logins and how long each is valid (amber under 5 days, red once ended)', /Main login/.test(t) && /Pinning login/.test(t) && /2 days left|2d|days/.test(t), t)
      check(mode + ': inside: sign in again, a new pinning login, and the pins', /Sign in again/.test(t) && /New pinning login/.test(t) && /Pins/.test(t))
      check(mode + ': inside: name, colour and the switches are still there', /Remote Control/.test(t) && /Artifacts/.test(t) && await b.ev('!!document.querySelector("[role=radiogroup][aria-label=Colour]")'))
      await shotAt(b, 'settings-work-lower-' + mode, 2000)
    }

    console.log('\nthe moved actions, with their confirmations (light)')
    await b.phone(false)
    await b.go(LOCAL_URL + '#account=work')
    await b.waitText(/name and colour/i)
    await b.click('button', 'New pinning login')
    let d = await dialogText(b)
    check('New pinning login asks first, in its own words', /new pinning login for Day Job\?/i.test(d || '') && /Start signing in/.test(d), d)
    await b.click('[role=alertdialog] button', 'Cancel')
    await b.click('button', 'Sign in again')
    d = await dialogText(b)
    check('Sign in again asks first, in its own words', /Sign Day Job in again\?/.test(d || '') && /Start signing in/.test(d), d)
    await b.click('[role=alertdialog] button', 'Cancel')
    check('and nothing started when it was cancelled', !/Open the sign-in page/.test(await b.text()))
    await b.click('button', 'Sign in again')
    await b.click('[role=alertdialog] button', 'Start signing in')
    let t = await b.waitText(/Open the sign-in page/)
    check('after confirming, the sign-in steps show where the buttons were', /Paste code|paste it below/i.test(t) && !/New pinning login/.test(t), t.slice(0, 300))
    await b.shot('settings-signin-light')
    await b.click('button', 'Cancel')
    d = await dialogText(b)
    check('stopping a sign-in asks first', /Stop signing in Day Job\?/.test(d || ''), d)
    await b.click('[role=alertdialog] button', 'Stop')
    await until(async () => !/Open the sign-in page/.test(await b.text()), 8000, 'the sign-in to stop')
    check('and then the buttons are back', /Sign in again/.test(await b.text()))

    await b.go(LOCAL_URL + '#account=spare')
    t = await b.waitText(/name and colour/i)
    check('Start 5-hour session is inside the settings of an account that can start one', /Start 5-hour session/.test(t))
    await shotAt(b, 'settings-spare-light')
    await b.click('button', 'Start 5-hour session')
    d = await dialogText(b)
    check('Start 5-hour session asks first, in its own words', /Start a 5-hour session for Weekend Me\?/.test(d || '') && /Haiku/.test(d), d)
    await b.click('[role=alertdialog] button', 'Start')
    await until(async () => !(await dialogOpen(b)), 5000, 'the dialog to close')
    check('after confirming, the session start is sent (the button is free again once the PC answers)', await until(() => b.ev('(() => { const x = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Start 5-hour session"); return !x || !x.disabled })()'), 8000, 'answer'))
    await b.go(LOCAL_URL + '#account=work')
    t = await b.waitText(/name and colour/i)
    check('the live account has no Start 5-hour session (it could not before either)', !/Start 5-hour session/.test(t))

    await b.go(LOCAL_URL + '#account=gone')
    t = await b.waitText(/name and colour/i)
    check('an account whose login ended: its settings say so and offer Sign in again first', /main login has ended/.test(t) && /Sign in again/.test(t) && t.indexOf('Sign in again') < t.toLowerCase().indexOf("name and colour"), t.slice(0, 300))
    await b.shot('settings-gone-light')
    await b.phone(true)
    await b.go(LOCAL_URL + '#accounts')
    await until(async () => (await b.ev('document.querySelectorAll("article[id^=account-]").length')) >= 5, 15000, 'cards')
    await shotAt(b, 'list-dark-lower', 400)

    console.log('\nthe page itself')
    const csp = await b.ev('window.__csp')
    check('no CSP reports on the pages visited last', Array.isArray(csp) && csp.length === 0, JSON.stringify(csp))
    check('no console errors or exceptions in the whole run', problems.length === 0, problems.slice(0, 5).join(' | '))
  } catch (e) {
    await b.shot('_debug-failure').catch(() => {})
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
