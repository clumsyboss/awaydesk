const assert = require('assert')
const cp = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const path = require('path')
const tls = require('tls')
const WebSocket = require('ws')
const { check, finish, sleep, until, relayDir } = require('./pipe-helpers')
const BUILT = path.join(__dirname, '..', 'web', 'dist')
const built = fs.existsSync(path.join(BUILT, 'index.html')) && fs.existsSync(path.join(BUILT, 'pair.html'))
if (built) process.env.HUB_TEST_STACK_WEB = BUILT
const S = require('./pipe-apps-stack')

const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p))
const APPS_DOMAIN = 'pages.test'

function attackScript() {
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))
  window.attack = {
    cookieNames: () => document.cookie.split('; ').filter(Boolean).map((c) => c.split('=')[0]),
    set: (text) => { document.cookie = text; return document.cookie.split('; ').filter(Boolean).map((c) => c.split('=')[0]) },
    flood: (o) => {
      const pad = 'x'.repeat(o.size)
      for (let i = 0; i < o.n; i++) document.cookie = 'fl' + i + '=' + pad + '; Domain=' + o.domain + '; Path=/; Secure; SameSite=Lax' + (o.priority ? '; Priority=' + o.priority : '')
      return document.cookie.length
    },
    floodHost: (o) => {
      const pad = 'x'.repeat(o.size)
      for (let i = 0; i < o.n; i++) document.cookie = 'fl' + i + '=' + pad + '; Path=/; SameSite=Lax' + (o.priority ? '; Priority=' + o.priority : '')
      return document.cookie.length
    },
    storm: (o) => {
      let n = 0
      const pad = 'x'.repeat(o.size)
      window.stormTicks = 0
      window.storming = setInterval(() => {
        n += o.add
        for (let i = Math.max(0, n - o.keep); i < n; i++) document.cookie = 'st' + i + '=' + pad + '; Domain=' + o.domain + '; Path=/; Secure; SameSite=Lax; Priority=High'
        window.stormTicks++
      }, o.ms)
      return true
    },
    calm: () => { clearInterval(window.storming); return window.stormTicks },
    hot: (p) => new Promise((resolve) => {
      const ws = new WebSocket('wss://' + location.host + p)
      const t = setTimeout(() => resolve('timeout'), 4000)
      ws.onmessage = (e) => { clearTimeout(t); ws.send('echo-me'); resolve(e.data) }
      ws.onerror = () => { clearTimeout(t); resolve('error') }
    }),
    fetchTo: async (url, o) => {
      try {
        const r = await fetch(url, Object.assign({ credentials: 'include', cache: 'no-store' }, o || {}))
        let text = null
        try { text = (await r.text()).slice(0, 80) } catch {  }
        return { status: r.status, type: r.type, text }
      } catch (e) { return { error: String(e).slice(0, 60) } }
    },
    form: async (url) => {
      const f = document.createElement('iframe')
      f.name = 'sink'
      document.body.appendChild(f)
      const form = document.createElement('form')
      form.method = 'POST'
      form.action = url
      form.target = 'sink'
      form.enctype = 'text/plain'
      const i = document.createElement('input')
      i.name = 'x'
      i.value = 'y'
      form.appendChild(i)
      document.body.appendChild(form)
      form.submit()
      await sleepMs(1500)
      return 'submitted'
    },
    img: (url) => new Promise((resolve) => {
      const i = new Image()
      i.onload = () => resolve('load ' + i.naturalWidth)
      i.onerror = () => resolve('error')
      i.src = url
      setTimeout(() => resolve('timeout'), 4000)
    }),
    ws: (url) => new Promise((resolve) => {
      const out = { opened: false }
      let ws
      try { ws = new WebSocket(url) } catch (e) { resolve({ error: String(e).slice(0, 60) }); return }
      ws.onopen = () => { out.opened = true }
      ws.onmessage = () => { out.gotMessage = true }
      ws.onclose = () => resolve(out)
      ws.onerror = () => { out.error = true }
      setTimeout(() => { try { ws.close() } catch {  } resolve(out) }, 4000)
    }),
    frame: (url) => new Promise((resolve) => {
      const f = document.createElement('iframe')
      f.id = 'fr' + document.querySelectorAll('iframe').length
      f.onload = () => resolve(f.id)
      f.src = url
      document.body.appendChild(f)
      setTimeout(() => resolve(f.id), 4000)
    }),
  }
}

async function startBrowser(profile) {
  const port = await S.freePort()
  const proc = cp.spawn(EDGE, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-sync', '--ignore-certificate-errors', '--no-proxy-server', '--disable-background-networking', '--disable-component-update', '--no-pings',
    '--host-resolver-rules=MAP *.' + S.DOMAIN + ' 127.0.0.1, MAP *.' + APPS_DOMAIN + ' 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore' })
  const version = await until(() => new Promise((res) => http.get({ host: '127.0.0.1', port, path: '/json/version' }, (r) => {
    let b = ''
    r.on('data', (d) => (b += d))
    r.on('end', () => { try { res(JSON.parse(b)) } catch { res(null) } })
  }).on('error', () => res(null))), 20000)
  assert.ok(version, 'Edge did not start')
  const ws = new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 })
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j) })
  let id = 0
  const waiting = new Map()
  const tabs = new Map()
  ws.on('message', (d) => {
    const m = JSON.parse(String(d))
    if (m.id && waiting.has(m.id)) { const { res, rej } = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return }
    if (m.sessionId && tabs.has(m.sessionId)) tabs.get(m.sessionId).onEvent(m)
  })
  const send = (method, params, sessionId) => new Promise((res, rej) => { const n = ++id; waiting.set(n, { res, rej }); ws.send(JSON.stringify(Object.assign({ id: n, method, params: params || {} }, sessionId ? { sessionId } : {}))) })
  const b = { version: version.Browser, send, proc, port }
  b.newTab = async () => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    const tab = {
      targetId, sessionId, log: [], errors: [], loads: 0, frames: new Map(), sockets: [], hellos: [], extra: new Map(), dead: false,
      send: (method, params) => send(method, params, sessionId),
      onEvent(m) {
        const p = m.params
        if (m.method === 'Network.requestWillBeSent') {
          if (p.redirectResponse) { const prev = this.log.findLast((r) => r.id === p.requestId); if (prev) prev.status = p.redirectResponse.status }
          const rec = { id: p.requestId, url: p.request.url, method: p.request.method, type: p.type, status: null, failed: null, cookieNames: null, cookieBytes: null, site: null, mode: null }
          const x = this.extra.get(p.requestId)
          if (x) Object.assign(rec, x)
          this.log.push(rec)
        } else if (m.method === 'Network.requestWillBeSentExtraInfo') {
          const hs = p.headers || {}
          const key = Object.keys(hs).find((k) => k.toLowerCase() === 'cookie')
          const cookie = key ? String(hs[key]) : ''
          const get = (n) => { const k = Object.keys(hs).find((x) => x.toLowerCase() === n); return k ? hs[k] : null }
          const x = { cookieNames: cookie ? cookie.split('; ').map((c) => c.split('=')[0]) : [], cookieBytes: cookie.length, site: get('sec-fetch-site'), mode: get('sec-fetch-mode'), dest: get('sec-fetch-dest') }
          const rec = this.log.findLast((r) => r.id === p.requestId)
          if (rec) Object.assign(rec, x); else this.extra.set(p.requestId, x)
        } else if (m.method === 'Network.responseReceivedExtraInfo') {
          const rec = this.log.findLast((r) => r.id === p.requestId)
          if (rec && rec.status == null) rec.status = p.statusCode
        } else if (m.method === 'Network.responseReceived') {
          const rec = this.log.findLast((r) => r.id === p.requestId)
          if (rec) {
            rec.status = p.response.status
            rec.mime = p.response.mimeType
            const h = {}
            for (const [k, v] of Object.entries(p.response.headers || {})) h[k.toLowerCase()] = v
            rec.xfo = h['x-frame-options'] || null
            rec.csp = h['content-security-policy'] || null
          }
        } else if (m.method === 'Network.loadingFailed') {
          const rec = this.log.findLast((r) => r.id === p.requestId)
          if (rec) rec.failed = p.errorText + (p.blockedReason ? ' (' + p.blockedReason + ')' : '')
        } else if (m.method === 'Network.webSocketCreated') {
          this.sockets.push({ id: p.requestId, url: p.url, status: null, closed: false, error: null, created: Date.now() })
        } else if (m.method === 'Network.webSocketHandshakeResponseReceived') {
          const s = this.sockets.find((x) => x.id === p.requestId)
          if (s) {
            s.status = p.response.status
            const h = p.response.headers || {}
            const k = Object.keys(h).find((x) => x.toLowerCase() === 'sec-websocket-protocol')
            s.protocol = k ? String(h[k]) : ''
          }
        } else if (m.method === 'Network.webSocketFrameReceived') {
          const d = p.response && p.response.payloadData
          if (typeof d === 'string' && d.startsWith('{"type":"hello"')) {
            try { const h = JSON.parse(d); this.hellos.push({ at: Date.now(), socket: p.requestId, me: h.me, signInCookie: h.signInCookie }) } catch {  }
          }
        } else if (m.method === 'Network.webSocketFrameError') {
          const s = this.sockets.find((x) => x.id === p.requestId)
          if (s) s.error = p.errorMessage
        } else if (m.method === 'Network.webSocketClosed') {
          const s = this.sockets.find((x) => x.id === p.requestId)
          if (s) s.closed = true
        } else if (m.method === 'Runtime.exceptionThrown') this.errors.push(String((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text).slice(0, 200))
        else if (m.method === 'Page.loadEventFired') this.loads++
        else if (m.method === 'Page.frameNavigated') this.frames.set(p.frame.id, p.frame.url)
      },
      ev: async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId)
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text)
        return r.result.value
      },
      async go(url) {
        const before = this.loads
        const r = await this.send('Page.navigate', { url })
        await until(async () => this.loads > before || r.errorText, 15000).catch(() => null)
        await sleep(200)
        return r
      },
      text: async function () { return (await this.ev('document.body ? document.body.innerText : ""')) },
      href: async function () { return this.ev('location.href') },
      mark() { return this.log.length },
      since(m) { return this.log.slice(m) },
      async close() { try { await send('Target.closeTarget', { targetId }) } catch {  } tabs.delete(sessionId) },
    }
    tabs.set(sessionId, tab)
    for (const d of ['Page', 'Runtime', 'Network']) await tab.send(d + '.enable', d === 'Network' ? { maxPostDataSize: 0 } : {})
    return tab
  }
  b.jar = async (domain) => {
    const r = await send('Storage.getCookies', {})
    return r.cookies.filter((c) => c.domain.replace(/^\./, '').endsWith(domain || S.DOMAIN)).map((c) => ({ name: c.name, domain: c.domain, bytes: c.name.length + c.value.length, priority: c.priority, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite, session: c.session, path: c.path, valueLength: c.value.length }))
  }
  b.hubCookie = async (hubName) => {
    const c = (await send('Storage.getCookies', {})).cookies.filter((x) => x.name === '__Host-hub')
    const one = c.length === 1 ? c[0] : null
    return { count: c.length, hostOnly: !!one && one.domain === hubName, httpOnly: !!one && one.httpOnly, high: !!one && one.priority === 'High', digest: one ? crypto.createHash('sha256').update(one.value).digest('hex') : null }
  }
  b.clearCookies = () => send('Storage.clearCookies', {})
  b.clearStorage = async (tab, origin) => {
    await tab.go(origin + '/via')
    return tab.ev('(() => { localStorage.clear(); return localStorage.length })()')
  }
  b.localJar = async () => {
    const r = await send('Storage.getCookies', {})
    return r.cookies.filter((c) => c.domain === '127.0.0.1').map((c) => ({ name: c.name, path: c.path, httpOnly: c.httpOnly, priority: c.priority, bytes: c.name.length + c.value.length }))
  }
  b.close = async () => {
    try { await send('Browser.close') } catch {  }
    try { ws.close() } catch {  }
    await sleep(500)
    if (proc.exitCode === null) { try { cp.execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {  } }
  }
  return b
}

const flood = []
const measuredApart = []
const note = (s) => console.log('  note ' + String(s).replace(/\b[a-z2-7]{20,26}\b/g, '<name>'))
const names = (jar) => jar.map((c) => c.name)
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PICTURE = (url) => '(() => new Promise((resolve) => { const i = document.createElement("img"); let errors = 0; i.style.display = "none"; ' +
  'i.onerror = () => { errors++ }; i.onload = () => resolve({ loaded: i.naturalWidth === 1, errors, retried: Number((/[?&]r=([1-9])/.exec(i.src) || [0, 0])[1]) }); i.src = ' + JSON.stringify(url) + '; document.body.append(i); ' +
  'setTimeout(() => resolve({ loaded: false, errors, retried: Number((/[?&]r=([1-9])/.exec(i.src) || [0, 0])[1]) }), 8000) }))()'
const UPLOAD = 'fetch("/upload?name=a.png&type=image/png", { method: "POST", headers: { "Content-Type": "image/png" }, body: Uint8Array.from(atob("' + PNG_B64 + '"), (c) => c.charCodeAt(0)) }).then((r) => r.status, () => 0)'
const COPY_DEVICE = '(() => { try { const c = JSON.parse(localStorage.getItem("awaydesk-sign-in")); return c && /^[a-f0-9]{64}$/.test(c.key) ? c.device : null } catch (e) { return null } })()'
const PAGE_STATE = '({ title: document.title, pairing: /Sign in to Awaydesk/.test(document.body ? document.body.innerText : "") })'
const HUB_ASK = (msg) => '(() => new Promise((resolve) => { const ws = new WebSocket("wss://" + location.host + "/ws"); const id = "r" + Math.random(); const t = setTimeout(() => { try { ws.close() } catch (e) {} resolve({ error: "timeout" }) }, 9000); ' +
  'ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === "hello") ws.send(JSON.stringify(Object.assign({ reqId: id }, ' + JSON.stringify(msg) + '))); else if (m.reqId === id) { clearTimeout(t); ws.close(); resolve(m) } }; ' +
  'ws.onerror = () => { clearTimeout(t); resolve({ error: "socket" }) } }))()'
const HUB_STATUS = '(async () => { let r; try { const x = await fetch("/", { cache: "no-store" }); await x.text(); r = { status: x.status, signedIn: x.status === 200 } } catch (e) { r = { error: String(e).slice(0, 60) } } ' +
  'r.ws = await new Promise((res) => { const w = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws"); const t = setTimeout(() => { try { w.close() } catch (e) {} res("timeout") }, 5000); ' +
  'w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === "hello") { clearTimeout(t); w.close(); res("hello") } }; w.onerror = () => { clearTimeout(t); res("error") } }); return r })()'
const UPLOAD_ID = 'fetch("/upload?name=a.png&type=image/png", { method: "POST", headers: { "Content-Type": "image/png" }, body: Uint8Array.from(atob("' + PNG_B64 + '"), (c) => c.charCodeAt(0)) }).then(async (r) => ({ status: r.status, body: await r.json() }))'

const docStatus = (tab, m, url) => { const r = tab.since(m).filter((x) => x.type === 'Document' && x.url === url).pop(); return r ? r.status || r.failed : null }
async function started(tab, since, device, ms) {
  const fresh = (x) => { const s = tab.sockets.find((k) => k.id === x.socket); return !!s && s.created >= since }
  return until(async () => {
    const h = tab.hellos.find((x) => x.at >= since && fresh(x) && typeof x.me === 'string' && x.me !== 'link' && (!device || x.me === device))
    if (!h) return null
    const v = await tab.ev(PAGE_STATE).catch(() => null)
    if (!v || v.title !== 'Awaydesk' || v.pairing) return null
    const sock = tab.sockets.find((s) => s.id === h.socket)
    return { hello: h, protocol: sock ? sock.protocol : null }
  }, ms || 10000)
}
const copyFor = async (tab, device, ms) => (await until(async () => ((await tab.ev(COPY_DEVICE).catch(() => null)) === device ? device : null), ms || 5000)) || tab.ev(COPY_DEVICE).catch(() => null)
async function signInTo(browser, tab, origin, stack) {
  await browser.clearCookies()
  await browser.clearStorage(tab, origin)
  let m = tab.mark()
  await tab.go(origin + '/')
  const unsigned = { status: docStatus(tab, m, origin + '/'), pairing: !!(await until(async () => (await tab.ev(PAGE_STATE)).pairing, 5000)) }
  const t = stack.devices.newTicket().ticket
  const paired = await tab.ev('fetch("/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket: ' + JSON.stringify(t) + ' }) }).then((r) => r.status)')
  const since = Date.now()
  m = tab.mark()
  await tab.go(origin + '/')
  const signed = docStatus(tab, m, origin + '/')
  const up = await started(tab, since)
  const device = up ? up.hello.me : null
  const copy = device ? (await copyFor(tab, device)) === device : false
  return { unsigned, paired, signed, started: !!up, device, copy }
}
async function openAppFrom(browser, hubTab, port) {
  const shared = await hubTab.ev(HUB_ASK({ type: 'shareApp', port }))
  if (!shared || !shared.ok) return { shared }
  const tab = await browser.newTab()
  await tab.go(shared.openUrl)
  return { tab, shared, url: new URL(shared.openUrl) }
}

async function run(relay) {
  const A = await S.webApp('A', '(' + attackScript.toString() + ')()')
  const B = await S.webApp('B', '(' + attackScript.toString() + ')()')
  const profile = fs.mkdtempSync(path.join(S.tmp, 'edge-'))
  let stack = null
  let browser = null
  let ctl = null
  try {
    stack = await S.startStack(relay, { apps: [A, B] })
    check('the relay is up and the Hub signs in to it', stack.relayUp && stack.enrolled && stack.pipeOn)
    browser = await startBrowser(profile)
    note('browser: ' + browser.version)
    const hubOrigin = stack.hubOrigin()
    const hubHost = stack.app.pipeHost()
    const hubName = stack.hubName()

    let hubTab = await browser.newTab()
    const signIn = () => signInTo(browser, hubTab, hubOrigin, stack)
    const hubStatus = () => hubTab.ev(HUB_STATUS)
    const openApp = (port) => openAppFrom(browser, hubTab, port)

    const si = await signIn()
    check('the Hub\'s page without a sign-in is the sign-in page (401, the pairing screen); after the pairing request it answers 200 and the app starts signed in', si.unsigned.status === 401 && si.unsigned.pairing && si.paired === 200 && si.signed === 200 && si.started, JSON.stringify([si.unsigned, si.paired, si.signed, si.started]))
    check('the app took its copy of the sign-in for this device (in its own storage)', si.copy)
    let jar = await browser.jar()
    const hubCookie = jar.find((c) => c.name === '__Host-hub')
    check('the browser holds the Hub\'s sign-in cookie for the Hub\'s name only (host-only), Secure, HttpOnly, Priority High', !!hubCookie && hubCookie.domain === hubName && hubCookie.secure && hubCookie.httpOnly && hubCookie.priority === 'High', JSON.stringify(hubCookie))
    let st = await hubStatus()
    check('the Hub answers the signed-in device: the page, and its WebSocket says hello', st.status === 200 && st.signedIn && st.ws === 'hello', JSON.stringify(st))

    let m0 = hubTab.mark()
    const opened = await openApp(A.port)
    const tabA = opened.tab
    check('sharing from the Hub\'s page gives the enter address under the app\'s own name', !!tabA && opened.url.hostname !== hubName && opened.url.pathname === '/__awaydesk/enter', JSON.stringify(opened.shared && { ok: opened.shared.ok, error: opened.shared.error }))
    const appHost = opened.url.host
    const appName = opened.url.hostname
    const appOrigin = 'https://' + appHost
    const reqsA = tabA.log.map((r) => r.method + ' ' + new URL(r.url).pathname.replace(/\?.*/, '') + ' ' + (r.status || r.failed))
    check('the ticket address redirects (303) and the page, its script and its picture load (200)', /GET \/__awaydesk\/enter 303/.test(reqsA.join('|')) && /GET \/ 200/.test(reqsA.join('|')) && /GET \/app.js 200/.test(reqsA.join('|')) && /GET \/pic.png 200/.test(reqsA.join('|')), reqsA.join(', '))
    const pageA = await tabA.ev('({ href: location.href, title: document.title, app: window.APP, pic: document.getElementById("pic").naturalWidth, hasAttack: typeof window.attack })')
    check('the page shows with its script run and its picture decoded, at the app\'s address with no ticket in it', pageA.href === appOrigin + '/' && pageA.title === 'app A' && pageA.app === 'A' && pageA.pic === 1 && pageA.hasAttack === 'object', JSON.stringify(pageA) + ' ' + JSON.stringify(tabA.errors))
    const hist = await tabA.send('Page.getNavigationHistory')
    check('the ticket is not kept in the browser\'s history', !hist.entries.some((e) => /__awaydesk|k=[0-9a-f]{20}/.test(e.url)), hist.entries.map((e) => new URL(e.url).pathname).join(' '))
    check('the app got a request for a page and a script without any cookie of the device', A.seen.length >= 3 && A.seen.every((q) => !/awaydesk-app|__Host-hub/.test(String(q.headers.cookie || ''))))
    const hot = await tabA.ev('attack.hot("/hot")')
    check('its hot-reload WebSocket opens through the relay and the app speaks first', hot === JSON.stringify({ hot: 'A' }), String(hot))
    check('the WebSocket carried the page\'s own Origin to the gate, and the app saw localhost\'s', A.seen.filter((q) => q.upgrade).length === 1 && /^http:\/\/localhost:\d+$/.test(A.seen.filter((q) => q.upgrade)[0].headers.origin), JSON.stringify(A.seen.filter((q) => q.upgrade).map((q) => q.headers.origin)))

    jar = await browser.jar()
    const appCookie = jar.find((c) => c.name === '__Host-awaydesk-app')
    check('the app\'s cookie is host-only for the app\'s name (not the Hub\'s, not the domain), Secure, HttpOnly', !!appCookie && appCookie.domain === appName && appCookie.secure && appCookie.httpOnly && appCookie.domain !== hubName, JSON.stringify(appCookie))
    const mA = tabA.mark()
    await tabA.ev('fetch("/who", { cache: "no-store" }).then((r) => r.text())')
    const toApp = tabA.since(mA).find((r) => /\/who$/.test(r.url))
    check('a request to the app\'s name carries the app\'s cookie and not the Hub\'s', !!toApp && toApp.cookieNames.includes('__Host-awaydesk-app') && !toApp.cookieNames.includes('__Host-hub'), JSON.stringify(toApp && toApp.cookieNames))
    const mH = hubTab.mark()
    await hubTab.ev('fetch("/via", { cache: "no-store" }).then((r) => r.text())')
    const toHub = hubTab.since(mH).find((r) => /\/via$/.test(r.url))
    check('a request to the Hub\'s name carries the Hub\'s cookie and not the app\'s', !!toHub && toHub.cookieNames.includes('__Host-hub') && !toHub.cookieNames.includes('__Host-awaydesk-app'), JSON.stringify(toHub && toHub.cookieNames))
    await tabA.ev('attack.set("control=1; Domain=' + S.DOMAIN + '; Path=/; Secure")')
    const mH2 = hubTab.mark()
    await hubTab.ev('fetch("/via", { cache: "no-store" }).then((r) => r.text())')
    const toHub2 = hubTab.since(mH2).find((r) => /\/via$/.test(r.url))
    check('control: a cookie the app\'s page sets for the whole domain is sent to the Hub\'s name (so a leak would show)', !!toHub2 && toHub2.cookieNames.includes('control'), JSON.stringify(toHub2 && toHub2.cookieNames))
    jar = await browser.jar()
    check('... and the Hub\'s answer made the browser drop it (the Hub tidies cookies that are not its own); its own sign-in cookie stays', !names(jar).includes('control') && names(jar).includes('__Host-hub'), JSON.stringify(names(jar)))
    await tabA.ev('attack.set("control=1; Domain=' + S.DOMAIN + '; Path=/; Secure")')

    const seen = await tabA.ev('attack.cookieNames()')
    check('document.cookie on the app\'s page shows neither the Hub\'s sign-in cookie nor the app\'s own (both HttpOnly)', !seen.includes('__Host-hub') && !seen.includes('__Host-awaydesk-app') && seen.includes('control'), JSON.stringify(seen))
    const tries = [
      '__Host-hub=planted; Domain=' + S.DOMAIN + '; Path=/; Secure',
      '__Host-hub=planted; Domain=' + stack.pcid + '.' + S.DOMAIN + '; Path=/; Secure',
      '__Host-awaydesk-app=planted; Domain=' + S.DOMAIN + '; Path=/; Secure',
      '__Host-awaydesk-app=planted; Path=/; Secure',
    ]
    for (const t of tries) await tabA.ev('attack.set(' + JSON.stringify(t) + ')')
    jar = await browser.jar()
    const hubNow = jar.filter((c) => c.name === '__Host-hub')
    check('setting a cookie named like the Hub\'s for the whole domain (two ways) plants nothing: one __Host-hub, still the Hub\'s, same value length', hubNow.length === 1 && hubNow[0].domain === hubName && hubNow[0].valueLength === 64, JSON.stringify(hubNow.map((c) => [c.domain, c.valueLength])))
    const appNow = jar.filter((c) => c.name === '__Host-awaydesk-app')
    check('the app\'s own HttpOnly cookie cannot be replaced by script either', appNow.length === 1 && appNow[0].valueLength === 64 && appNow[0].domain === appName, JSON.stringify(appNow.map((c) => [c.domain, c.valueLength])))
    st = await hubStatus()
    check('and the Hub still answers the signed-in device', st.status === 200 && st.signedIn && st.ws === 'hello', JSON.stringify(st))

    const hubUrl = (p) => hubOrigin + p
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    const up = await hubTab.ev('fetch("/upload?name=a.png&type=image/png", { method: "POST", headers: { "Content-Type": "image/png" }, body: Uint8Array.from(atob("' + png + '"), (c) => c.charCodeAt(0)) }).then(async (r) => ({ status: r.status, body: await r.json() }))')
    check('control: the Hub\'s own page can upload to the Hub (200)', up.status === 200 && !!up.body.id, JSON.stringify(up).slice(0, 80))
    const picUrl = '/uploads/' + up.body.id
    const ownPic = await hubTab.ev('new Promise((r) => { const i = new Image(); i.onload = () => r("load " + i.naturalWidth); i.onerror = () => r("error"); i.src = ' + JSON.stringify(picUrl) + ' })')
    check('control: the Hub\'s own page can show the uploaded picture', ownPic === 'load 1', ownPic)
    check('control: the Hub\'s own page can open its WebSocket', (await hubStatus()).ws === 'hello')
    const filesNow = () => { try { return fs.readdirSync(stack.uploadsDir).length } catch { return 0 } }
    const filesBefore = filesNow()

    const m1 = tabA.mark()
    const f1 = await tabA.ev('attack.fetchTo(' + JSON.stringify(hubUrl('/')) + ', { mode: "cors" })')
    const f2 = await tabA.ev('attack.fetchTo(' + JSON.stringify(hubUrl('/')) + ', { mode: "no-cors" })')
    const f3 = await tabA.ev('attack.fetchTo(' + JSON.stringify(hubUrl('/upload?name=evil.txt&type=text/plain')) + ', { method: "POST", mode: "no-cors", body: "evil" })')
    const f4 = await tabA.ev('attack.fetchTo(' + JSON.stringify(hubUrl('/upload?name=evil.txt&type=text/plain')) + ', { method: "POST", mode: "cors", headers: { "Content-Type": "text/plain" }, body: "evil" })')
    const net1 = tabA.since(m1).filter((r) => r.url.startsWith(hubOrigin))
    const rec = (method, p) => net1.filter((r) => r.method === method && r.url.startsWith(hubUrl(p)) && r.type !== 'Preflight').map((r) => (r.status || r.failed) + ' [' + (r.site || '?') + ']')
    note('fetch with credentials to the Hub: GET / (cors) -> script saw ' + JSON.stringify(f1) + ', Hub status ' + rec('GET', '/').join(' / ') + '; (no-cors) -> script saw ' + JSON.stringify(f2))
    note('fetch with credentials, POST /upload (no-cors) -> script saw ' + JSON.stringify(f3) + ', Hub status ' + rec('POST', '/upload').join(' / ') + '; (cors) -> script saw ' + JSON.stringify(f4))
    check('a fetch with credentials from the app\'s page to the Hub: the script can read nothing (blocked or opaque)', !!f1.error && (f2.type === 'opaque' || !!f2.error), JSON.stringify([f1, f2]))
    const getStatus = net1.find((r) => r.method === 'GET' && r.url === hubUrl('/'))
    check('... and what the Hub did with the request that did go out is a refusal or an empty page shell (the browser sent Sec-Fetch-Site same-site)', !!getStatus && getStatus.site === 'same-site', JSON.stringify(getStatus && [getStatus.status, getStatus.site, getStatus.cookieNames]))
    const postStatus = net1.filter((r) => r.method === 'POST' && r.url.startsWith(hubUrl('/upload')) && r.type !== 'Preflight')
    check('a POST with credentials to the Hub (upload) is refused 403 and nothing is stored', postStatus.length >= 1 && postStatus.every((r) => r.status === 403 || !!r.failed) && filesNow() === filesBefore, JSON.stringify(postStatus.map((r) => r.status || r.failed)) + ' new files ' + (filesNow() - filesBefore))

    const m2 = tabA.mark()
    await tabA.ev('attack.form(' + JSON.stringify(hubUrl('/upload?name=evil.txt&type=text/plain')) + ')')
    const net2 = tabA.since(m2).filter((r) => r.url.startsWith(hubUrl('/upload')))
    note('form POST to the Hub (/upload): Hub status ' + net2.map((r) => (r.status || r.failed) + ' [' + r.site + ', cookie sent: ' + (r.cookieNames || []).includes('__Host-hub') + ']').join(' / '))
    check('a form from the app\'s page to the Hub (POST /upload) is refused 403 and stores nothing', net2.length >= 1 && net2.every((r) => r.status === 403) && filesNow() === filesBefore, JSON.stringify(net2.map((r) => r.status || r.failed)))
    const m3 = tabA.mark()
    const img = await tabA.ev('attack.img(' + JSON.stringify(hubUrl(picUrl)) + ')')
    const net3 = tabA.since(m3).filter((r) => r.url.startsWith(hubUrl('/uploads')))
    note('picture from the Hub (the same one the Hub\'s own page shows): script saw ' + img + ', Hub status ' + net3.map((r) => (r.status || r.failed) + ' [' + r.site + ']').join(' / '))
    check('a picture of the Hub from the app\'s page does not load; the Hub answered 403', img === 'error' && net3.length >= 1 && net3.every((r) => r.status === 403), img + ' ' + JSON.stringify(net3.map((r) => r.status || r.failed)))
    const m4 = tabA.mark()
    const wsr = await tabA.ev('attack.ws(' + JSON.stringify('wss://' + hubHost + '/ws') + ')')
    const sock = tabA.sockets.filter((s) => s.url.includes(hubName))
    note('WebSocket to the Hub from the app\'s page: script saw ' + JSON.stringify(wsr) + ', handshake status ' + sock.map((s) => s.status + (s.error ? ' ' + s.error : '')).join(' / '))
    const wsFail = tabA.since(m4).filter((r) => r.url.includes(hubName) && /ws/.test(r.url))
    check('a WebSocket to the Hub from the app\'s page never opens (the Hub refused the handshake)', wsr.opened === false && !wsr.gotMessage, JSON.stringify([wsr, sock.map((s) => s.status), wsFail.map((r) => r.status || r.failed)]))
    check('... where the Hub\'s own page opens the same WebSocket (control)', (await hubStatus()).ws === 'hello')

    const mFr = tabA.mark()
    const frameViews = async (url) => {
      const { targetInfos } = await browser.send('Target.getTargets')
      const out = []
      for (const t of targetInfos.filter((x) => x.type === 'iframe' && x.url === url)) {
        const { sessionId } = await browser.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })
        let r = null
        try { r = await browser.send('Runtime.evaluate', { expression: 'location.protocol + "|" + (document.body ? document.body.innerText.slice(0, 40) : "")', returnByValue: true }, sessionId) } catch {  }
        out.push(r && r.result && r.result.value ? r.result.value : 'no access')
        await browser.send('Target.detachFromTarget', { sessionId }).catch(() => {})
      }
      return out
    }
    const fr = await tabA.ev('attack.frame(' + JSON.stringify(hubUrl('/')) + ')')
    await sleep(500)
    const frameReq = tabA.since(mFr).find((r) => r.url === hubUrl('/') && (r.dest === 'iframe' || (r.dest == null && r.type === 'Document')))
    const views = await frameViews(hubUrl('/'))
    let tree = await tabA.send('Page.getFrameTree')
    const inTree = (tree.frameTree.childFrames || []).some((c) => c.frame.url === hubUrl('/'))
    note('the Hub in a frame of the app page: the Hub answered ' + (frameReq && frameReq.status) + ' with X-Frame-Options ' + (frameReq && frameReq.xfo) + ' and frame-ancestors none in its content policy: ' + !!(frameReq && /frame-ancestors 'none'/.test(frameReq.csp || '')) + '; the frame itself shows: ' + JSON.stringify(views) + '; as a normal frame of the page: ' + inTree)
    check('the Hub\'s page in a frame of the app\'s page is refused: the Hub sends X-Frame-Options DENY and frame-ancestors none, and the frame shows the browser\'s error page, not the Hub',
      !!frameReq && frameReq.xfo === 'DENY' && /frame-ancestors 'none'/.test(frameReq.csp || '') && views.length >= 1 && views.every((v) => /^chrome-error:/.test(v)) && !inTree, fr + ' ' + JSON.stringify(views))
    await tabA.ev('attack.frame(' + JSON.stringify(appOrigin + '/who') + ')')
    await sleep(500)
    tree = await tabA.send('Page.getFrameTree')
    const kids2 = (tree.frameTree.childFrames || []).map((c) => c.frame.url)
    check('control: a frame of the app\'s own page works', kids2.some((u) => u === appOrigin + '/who'), JSON.stringify(kids2))

    const openedB = await openApp(B.port)
    const tabB = openedB.tab
    const bOrigin = 'https://' + openedB.url.host
    const mB = tabB.mark()
    const pageB = await tabB.text()
    check('a second page opened the same way has its own name and cookie', !!tabB && openedB.url.hostname !== appName && /page of app B/.test(pageB), pageB.slice(0, 30))
    const seenB = B.seen.length
    const m5 = tabA.mark()
    const xf = await tabA.ev('attack.fetchTo(' + JSON.stringify(bOrigin + '/who') + ', { mode: "cors" })')
    const xf2 = await tabA.ev('attack.fetchTo(' + JSON.stringify(bOrigin + '/who') + ', { mode: "no-cors" })')
    const net5 = tabA.since(m5).filter((r) => r.url.startsWith(bOrigin))
    note('fetch with credentials from page A to page B: script saw ' + JSON.stringify(xf) + ' / ' + JSON.stringify(xf2) + ', status ' + net5.map((r) => (r.status || r.failed) + ' [' + r.site + ', B cookie sent: ' + (r.cookieNames || []).includes('__Host-awaydesk-app') + ']').join(' / '))
    check('a fetch with credentials from one app\'s page to the other\'s: the script reads nothing, and the other app\'s gate refuses (403) though the browser sent its cookie', !!xf.error && net5.filter((r) => r.type !== 'Preflight').every((r) => r.status === 403) && B.seen.length === seenB, JSON.stringify(net5.map((r) => r.status || r.failed)))
    const m6 = tabA.mark()
    await tabA.ev('attack.frame(' + JSON.stringify(bOrigin + '/') + ')')
    await sleep(800)
    tree = await tabA.send('Page.getFrameTree')
    const kids3 = (tree.frameTree.childFrames || []).map((c) => c.frame.url)
    const net6 = tabA.since(m6).filter((r) => r.url.startsWith(bOrigin))
    const framed = kids3.includes(bOrigin + '/')
    const readTry = await tabA.ev('(() => { const f = [...document.querySelectorAll("iframe")].pop(); try { return "read: " + f.contentDocument.body.innerText } catch (e) { return "cannot read: " + e.name } })()')
    note('page A\'s script reading what page B shows in that frame: ' + readTry)
    note('page B in a frame of page A: frames ' + JSON.stringify(kids3.slice(-1)) + ', status ' + net6.map((r) => (r.status || r.failed) + ' [' + r.site + '/' + r.mode + '/' + r.dest + ', B cookie sent: ' + (r.cookieNames || []).includes('__Host-awaydesk-app') + ']').join(' / ') + ', the app saw ' + (B.seen.length - seenB) + ' request(s)')
    check('page B framed inside page A is refused (403 or blocked) and the second app is never asked', !framed && B.seen.length === seenB, 'framed: ' + framed + ' ' + JSON.stringify(net6.map((r) => r.status || r.failed)))
    const wsx = await tabA.ev('attack.ws(' + JSON.stringify('wss://' + openedB.url.host + '/hot') + ')')
    check('a WebSocket from page A to page B never opens', wsx.opened === false, JSON.stringify(wsx))

    await tabA.ev('attack.set("control=1; Domain=' + S.DOMAIN + '; Path=/; Secure")')
    const m7 = tabA.mark()
    await tabA.go(appOrigin + '/csd')
    const csd = tabA.since(m7).find((r) => r.url === appOrigin + '/csd')
    jar = await browser.jar()
    st = await hubStatus()
    check('a page of the app that sends Clear-Site-Data "cookies": the header never reaches the browser (the app saw its request) ...', !!csd && csd.status === 200 && A.seen.some((q) => q.url === '/csd'), JSON.stringify(csd && csd.status))
    check('... and no cookie was cleared: the Hub\'s, the app\'s and the control cookie are all still in the jar, and the Hub answers', names(jar).includes('__Host-hub') && names(jar).includes('__Host-awaydesk-app') && names(jar).includes('control') && st.signedIn && st.ws === 'hello', JSON.stringify([names(jar).length, st]))
    const ctlPort = await S.freePort()
    ctl = tls.createServer({ key: stack.certs.leaves.pc1.key, cert: stack.certs.leaves.pc1.cert }, (s) => {
      s.on('error', () => {})
      s.once('data', () => s.end('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nClear-Site-Data: "cookies"\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'))
    })
    await new Promise((r) => ctl.listen(ctlPort, '127.0.0.1', r))
    const tabC = await browser.newTab()
    await tabC.go('https://ctl.' + stack.pcid + '.' + S.DOMAIN + ':' + ctlPort + '/')
    jar = await browser.jar()
    check('control: the same header from a plain server on a name of the same site clears every cookie of the domain (the Hub\'s sign-in included), so the check above could fail', !names(jar).includes('__Host-hub') && !names(jar).includes('control'), JSON.stringify(names(jar)))
    await tabC.close()
    await tabB.close()
    ctl.close()
    ctl = null

    const si2 = await signIn()
    check('signed in again for the ticket checks', si2.paired === 200 && si2.signed === 200 && si2.started)
    await tabA.close()
    const t1 = await openApp(A.port)
    const ticketUrl = t1.shared.openUrl
    check('a ticket opened once in a new tab shows the page', /page of app A/.test(await t1.tab.text()))
    const h1 = await t1.tab.send('Page.getNavigationHistory')
    await t1.tab.go('about:blank')
    await t1.tab.send('Page.navigateToHistoryEntry', { entryId: h1.entries[h1.currentIndex].id })
    await sleep(800)
    const backText = await t1.tab.text()
    check('the Back button to the page (and forward again) shows the page with the cookie; the ticket is not asked for again', /page of app A/.test(backText) && !(await t1.tab.href()).includes('__awaydesk'), (await t1.tab.href()).slice(0, 50))
    const m8 = t1.tab.mark()
    await t1.tab.go(ticketUrl)
    const again = await t1.tab.text()
    const enter = t1.tab.since(m8).find((r) => /__awaydesk\/enter/.test(r.url))
    check('the same ticket address pasted again (the app\'s cookie still there): 403 "used or too old", the page does not show', !!enter && enter.status === 403 && /This link has been used or is too old/.test(again) && !/page of app A/.test(again), JSON.stringify(enter && enter.status) + ' ' + again.slice(0, 40))
    await browser.clearCookies()
    await t1.tab.go(ticketUrl)
    check('... and with no cookie at all, the same', /This link has been used or is too old/.test(await t1.tab.text()))
    await t1.tab.go(appOrigin + '/')
    const nosign = await t1.tab.text()
    check('the app\'s address with no sign-in shows "Open this from Awaydesk" and none of the app', /Open this from Awaydesk/.test(nosign) && !/page of app A/.test(nosign), nosign.slice(0, 40))
    check('no label, ticket or cookie in the Hub\'s log', !stack.logged.some((l) => l.includes(appName.split('.')[0]) || l.includes(openedB.url.hostname.split('.')[0]) || /[0-9a-f]{64}/.test(l)))
    await t1.tab.close()

    const scenarios = [
      { name: '200 small cookies, medium priority', n: 200, size: 20 },
      { name: '200 big cookies (3,900 bytes), medium priority', n: 200, size: 3900 },
      { name: '400 big cookies (3,900 bytes), medium priority', n: 400, size: 3900 },
      { name: '12 big cookies (3,900 bytes), medium priority', n: 12, size: 3900 },
      { name: '16 big cookies (3,900 bytes), medium priority', n: 16, size: 3900 },
      { name: '17 big cookies (3,900 bytes), medium priority', n: 17, size: 3900 },
      { name: '200 big cookies (3,900 bytes), for the Hub\'s own parent name, medium priority', n: 200, size: 3900, domain: stack.pcid + '.' + S.DOMAIN },
      { name: '100 small cookies, Priority=High (the attacker copies the Hub\'s own priority)', n: 100, size: 20, priority: 'High' },
      { name: '170 small cookies, Priority=High', n: 170, size: 20, priority: 'High' },
      { name: '181 small cookies, Priority=High', n: 181, size: 20, priority: 'High', evicts: true },
      { name: '200 small cookies, Priority=High', n: 200, size: 20, priority: 'High', evicts: true },
      { name: '181 small cookies, Priority=High, for the Hub\'s own parent name (what a listing of the domain on the public suffix list would leave possible)', n: 181, size: 20, priority: 'High', domain: stack.pcid + '.' + S.DOMAIN, evicts: true },
      { name: '200 big cookies (3,900 bytes), Priority=High', n: 200, size: 3900, priority: 'High', evicts: true },
      { name: '60 big cookies (3,900 bytes), Priority=High', n: 60, size: 3900, priority: 'High' },
    ]
    async function opensSignedIn(device, o) {
      const origin = (o && o.origin) || hubOrigin
      const local = !!(o && o.local)
      const since = Date.now()
      const m = hubTab.mark()
      await hubTab.go(origin + '/')
      const r = { page: docStatus(hubTab, m, origin + '/') }
      const up = await started(hubTab, since, device)
      r.started = !!up
      r.withCopy = !!up && up.protocol === 'awaydesk'
      r.cookieBack = !!(await until(async () => (local ? (await browser.localJar()).some((c) => c.name === 'hub' && c.httpOnly && c.path === '/') : (await browser.jar()).some((c) => c.name === '__Host-hub')), 5000))
      r.picture = up ? await hubTab.ev(PICTURE(picUrl)) : null
      r.upload = up ? await hubTab.ev(UPLOAD) : null
      r.listed = stack.devices.list().some((d) => d.id === device)
      r.ok = r.started && r.cookieBack && !!r.picture && r.picture.loaded && r.upload === 200 && r.listed
      return r
    }
    const cureText = (r) => 'page ' + r.page + ', started ' + r.started + ', with its copy ' + r.withCopy + ', cookie back ' + r.cookieBack + ', picture ' + (r.picture ? (r.picture.loaded ? 'loaded' + (r.picture.retried ? ' after ' + r.picture.retried + (r.picture.retried === 1 ? ' retry' : ' retries') : '') : 'not loaded') : '-') + ', upload ' + r.upload + ', listed ' + r.listed
    for (const sc of scenarios) {
      await hubTab.go('about:blank')
      const s0 = await signIn()
      const op = await openApp(A.port)
      const before = await browser.jar()
      const hubBefore = before.find((c) => c.name === '__Host-hub')
      const header = await op.tab.ev('attack.flood(' + JSON.stringify({ n: sc.n, size: sc.size, priority: sc.priority || null, domain: sc.domain || S.DOMAIN }) + ')')
      const after = await browser.jar()
      const flooded = after.filter((c) => /^fl\d+$/.test(c.name))
      const hubAfter = after.find((c) => c.name === '__Host-hub')
      const appAfter = after.find((c) => c.name === '__Host-awaydesk-app')
      const mH3 = hubTab.mark()
      const hs = await hubStatus()
      const sent = hubTab.since(mH3).find((r) => r.method === 'GET' && r.url === hubOrigin + '/')
      const result = { scenario: sc.name, tried: sc.n, jarAfter: after.length, floodSurvived: flooded.length, floodBytes: flooded.reduce((a, c) => a + c.bytes, 0), hubCookieBefore: !!hubBefore, hubCookieAfter: !!hubAfter, appCookieAfter: !!appAfter,
        cookieHeaderSentToHub: sent ? sent.cookieBytes : null, hubNetError: sent ? sent.failed : null, hubStatus: hs.status || hs.error, hubSignedIn: hs.signedIn, hubWs: hs.ws, scriptSawHeader: header }
      const cured = await opensSignedIn(s0.device)
      let left = (await browser.jar()).filter((c) => /^fl\d+$/.test(c.name)).length
      let opened = 1
      while (left && opened < 5) { await hubTab.go(hubOrigin + '/'); opened++; left = (await browser.jar()).filter((c) => /^fl\d+$/.test(c.name)).length }
      Object.assign(result, { opened: cureText(cured), floodLeftAfterHub: left, hubOpenings: opened })
      flood.push(result)
      note('FLOOD ' + JSON.stringify(result))
      if (sc.evicts) note('flood: ' + sc.name + ': the browser dropped the sign-in cookie: ' + !hubAfter + ' (by the cookie alone the Hub answered ' + (hs.status || hs.error) + ', WebSocket ' + hs.ws + ')')
      else {
        check('flood: ' + sc.name + ': the sign-in cookie is still in the browser (' + flooded.length + ' of ' + sc.n + ' flood cookies kept, jar ' + after.length + ')', s0.paired === 200 && !!hubBefore && !!hubAfter, JSON.stringify(result))
        check('flood: ' + sc.name + ': the Hub still answers the signed-in device by its cookie (page ' + (hs.status || hs.error) + ', WebSocket ' + hs.ws + ', cookie header ' + (sent ? sent.cookieBytes : '?') + ' bytes)', hs.status === 200 && hs.signedIn === true && hs.ws === 'hello', JSON.stringify(result))
        check('flood: ' + sc.name + ': the shared page\'s own cookie (Priority=High) is still in the browser', !!appAfter, JSON.stringify(result))
      }
      check('flood: ' + sc.name + ': opening the Hub, the app starts without the pairing screen, signed in as the same device with its copy, the cookie is back, a picture loads, an upload works, the device is still listed (' + cureText(cured) + ')', cured.ok && cured.withCopy, JSON.stringify(cured))
      check('flood: ' + sc.name + ': after the device opened the Hub (' + opened + (opened === 1 ? ' time' : ' times') + '), no flood cookie is left in the browser', left === 0 && opened <= 2, JSON.stringify(result))
      await op.tab.close()
    }

    for (const ms of [100, 1000]) {
      await hubTab.go('about:blank')
      const s = await signIn()
      const op = await openApp(A.port)
      await op.tab.ev('attack.storm(' + JSON.stringify({ ms, add: 31, keep: 181, size: 20, domain: S.DOMAIN }) + ')')
      await sleep(Math.max(600, 2 * ms))
      const runs = []
      for (let i = 0; i < 10; i++) {
        const since = Date.now()
        const m = hubTab.mark()
        await hubTab.go(hubOrigin + '/')
        const page = docStatus(hubTab, m, hubOrigin + '/')
        const up = await started(hubTab, since, s.device, 10000)
        const pic = up ? await hubTab.ev(PICTURE(picUrl)) : null
        runs.push({ page, started: !!up, ms: up ? up.hello.at - since : null, withCopy: !!up && up.protocol === 'awaydesk', picture: !!(pic && pic.loaded), retried: pic ? pic.retried : 0 })
      }
      const ticks = await op.tab.ev('attack.calm()')
      await op.tab.close()
      const what = 'W1, a flood that never stops (every ' + ms + ' ms 31 new cookies, Priority=High, and the newest 181 written again; ' + ticks + ' rounds ran)'
      note(what + ': ' + runs.map((r) => 'page ' + r.page + ', ' + (r.started ? 'hello in ' + r.ms + ' ms' : 'NOT STARTED') + (r.picture ? (r.retried ? ', picture after ' + r.retried + (r.retried === 1 ? ' retry' : ' retries') : ', picture') : ', NO PICTURE')).join(' | '))
      check(what + ': each of 10 openings of the Hub starts signed in as the device, with its copy, within 10 s', runs.every((r) => r.started && r.withCopy), JSON.stringify(runs))
      if (ms < 1000) {
        measuredApart.push(what + ': ' + runs.filter((r) => r.picture).length + ' of ' + runs.length + ' pictures loaded (' + runs.filter((r) => r.picture && r.retried).length + ' after the page\'s retries)')
        note('MEASURED APART ' + measuredApart[measuredApart.length - 1])
      } else check(what + ': a picture loads at every opening, at the first try or after the page\'s retries', runs.every((r) => r.picture), JSON.stringify(runs))
    }

    const hubLocal = 'http://127.0.0.1:' + stack.localPort
    const appLocal = 'http://127.0.0.1:' + A.port
    async function signInLocal() {
      await browser.clearCookies()
      await browser.clearStorage(hubTab, hubLocal)
      const since = Date.now()
      await hubTab.go(hubLocal + '/?t=' + stack.token)
      const up = await started(hubTab, since)
      const device = up ? up.hello.me : null
      return { device, started: !!up, copy: device ? (await copyFor(hubTab, device)) === device : false }
    }
    const variants = [
      { name: 'two cookies named hub, with Path=/ws and Path=/uploads (sent before the real one there)', shadow: true },
      { name: '181 small cookies, medium priority', n: 181, size: 20 },
      { name: '6 big cookies (3,900 bytes)', n: 6, size: 3900 },
      { name: 'the two cookies named hub, then 181 small cookies, Priority=High', shadow: true, n: 181, size: 20, priority: 'High' },
    ]
    const sameHost = []
    for (const v of variants) {
      await hubTab.go('about:blank')
      const s = await signInLocal()
      const tab = await browser.newTab()
      await tab.go(appLocal + '/')
      if (v.shadow) for (const p of ['/ws', '/uploads']) await tab.ev('attack.set(' + JSON.stringify('hub=' + crypto.randomBytes(32).toString('hex') + '; Path=' + p + '; SameSite=Lax') + ')')
      if (v.n) await tab.ev('attack.floodHost(' + JSON.stringify({ n: v.n, size: v.size, priority: v.priority || null }) + ')')
      const jar = await browser.localJar()
      const raw = await hubStatus()
      const cured = await opensSignedIn(s.device, { origin: hubLocal, local: true })
      await tab.close()
      const row = { variant: v.name, signedInFirst: s.started, copyTaken: s.copy, realCookieKeptAfterFlood: jar.some((c) => c.name === 'hub' && c.httpOnly && c.path === '/'), jar: jar.length,
        byCookieAlone: 'page ' + (raw.status || raw.error) + ', WebSocket ' + raw.ws, opened: cureText(cured) }
      sameHost.push(row)
      note('SAME HOST ' + JSON.stringify(row))
      check('W3, the same host (127.0.0.1, another port): ' + v.name + ': opening the Hub, the app starts signed in as the same device, the cookie is there, a picture loads, an upload works (' + cureText(cured) + ')', s.started && cured.ok, JSON.stringify(row))
    }
    if (process.env.SHOW_FLOOD) console.table(sameHost)

    await hubTab.go('about:blank')
    const s4 = await signIn()
    await browser.clearStorage(hubTab, hubOrigin)
    const cleared = await hubTab.ev(COPY_DEVICE)
    const w4 = await opensSignedIn(s4.device)
    const retaken = (await copyFor(hubTab, s4.device)) === s4.device
    check('W4, the Hub page\'s storage cleared while the cookie is there: the app opens signed in by the cookie and takes its copy again (' + cureText(w4) + ')', cleared === null && w4.ok && retaken, JSON.stringify([cleared, w4, retaken]))

    await hubTab.go('about:blank')
    const s5 = await signIn()
    const op5 = await openApp(A.port)
    await op5.tab.ev('attack.flood(' + JSON.stringify({ n: 181, size: 20, priority: 'High', domain: S.DOMAIN }) + ')')
    stack.devices.remove(s5.device)
    const since5 = Date.now()
    await hubTab.go(hubOrigin + '/')
    const pairing5 = await until(async () => (await hubTab.ev(PAGE_STATE)).pairing, 10000)
    const copy5 = await hubTab.ev(COPY_DEVICE)
    check('W5, the device removed during a flood: opening the Hub shows the pairing screen, the page\'s copy is gone, nothing says hello as that device', !!pairing5 && copy5 === null && !hubTab.hellos.some((h) => h.at >= since5 && h.me === s5.device), JSON.stringify([!!pairing5, copy5 === null]))
    await op5.tab.close()

    await hubTab.go('about:blank')
    await signIn()
    await browser.clearCookies()
    await browser.clearStorage(hubTab, hubOrigin)
    await hubTab.go(hubOrigin + '/')
    const pairing6 = await until(async () => (await hubTab.ev(PAGE_STATE)).pairing, 5000)
    check('W6, cookie and copy both gone: the pairing screen shows (expected: the device pairs again; this is the edge the cure leaves)', !!pairing6)

    await hubTab.go('about:blank')
    const s2 = await signIn()
    const op2 = await openApp(A.port)
    await op2.tab.ev('attack.flood(' + JSON.stringify({ n: 181, size: 20, priority: 'High', domain: S.DOMAIN }) + ')')
    const evicted2 = !(await browser.jar()).some((c) => c.name === '__Host-hub')
    await op2.tab.close()
    await browser.close()
    browser = await startBrowser(profile)
    hubTab = await browser.newTab()
    const w2 = await opensSignedIn(s2.device)
    check('W2, a flood (the cookie dropped: ' + evicted2 + '), then the browser closed and started again on the same profile: the Hub opens signed in as the same device (' + cureText(w2) + ')', w2.ok && w2.withCopy, JSON.stringify(w2))

    await hubTab.go('about:blank')
    const s7 = await signIn()
    await browser.clearCookies()
    await hubTab.go('about:blank')
    const since7 = Date.now()
    await hubTab.go(hubOrigin + '/#p=' + stack.devices.newTicket().ticket)
    const up7 = await started(hubTab, since7)
    const me7 = up7 ? up7.hello.me : null
    const copy7 = me7 ? await copyFor(hubTab, me7) : null
    check('W7, a page with its copy but no cookie, opened with a pairing link: it signs in as the new device it paired and keeps that device\'s copy, not the old one\'s',
      s7.copy && !!me7 && me7 !== s7.device && copy7 === me7 && stack.devices.list().some((d) => d.id === me7), JSON.stringify([s7.copy, !!me7, me7 === s7.device, copy7 === me7]))

    check('no label, ticket, key or cookie in the Hub\'s log after the floods', !stack.logged.some((l) => /[0-9a-f]{64}/.test(l)))
    check('the Hub\'s log says when a device took its copy and when its cookie was put back, by way only', stack.logged.some((l) => l === 'a device took its sign-in copy (pipe)') && stack.logged.some((l) => l === 'a device\'s sign-in cookie was put back (pipe)'))
  } catch (e) {
    check('the browser run went to the end', false, e && e.stack)
  } finally {
    if (ctl) ctl.close()
    if (browser) await browser.close()
    if (stack) await stack.close()
    await A.close()
    await B.close()
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch {  }
  }
}

function watchHubSide(stack) {
  const o = stack.app.pipe.o.app
  const was = o.acceptPipe
  const w = { requests: 0, upgrades: 0, foreign: 0, foreignNames: new Set(), resumes: 0, servers: new Set() }
  const look = (kind) => (req) => {
    w[kind]++
    if (String(req.url || '').split('?')[0] === '/resume') w.resumes++
    const raw = req.rawHeaders || []
    for (let i = 0; i + 1 < raw.length; i += 2) {
      if (String(raw[i]).toLowerCase() !== 'cookie') continue
      for (const part of String(raw[i + 1]).split(';')) {
        const n = part.trim().split('=')[0]
        if (n && n !== '__Host-hub') { w.foreign++; w.foreignNames.add(n) }
      }
    }
  }
  o.acceptPipe = (socket, info) => {
    const took = was(socket, info)
    const srv = socket.server
    if (took && info && String(info.servername || '').toLowerCase() === stack.hubName() && srv && !w.servers.has(srv)) {
      w.servers.add(srv)
      srv.prependListener('request', look('requests'))
      srv.prependListener('upgrade', look('upgrades'))
    }
    return took
  }
  w.snap = () => ({ requests: w.requests, upgrades: w.upgrades, foreign: w.foreign, resumes: w.resumes })
  return w
}
const shownCookie = (h) => ({ count: h.count, hostOnly: h.hostOnly, httpOnly: h.httpOnly, high: h.high })

async function runAppsDomain(relay) {
  console.log('the pages under a second domain, in the browser')
  const A = await S.webApp('A', '(' + attackScript.toString() + ')()')
  const profile = fs.mkdtempSync(path.join(S.tmp, 'edge-'))
  let stack = null
  let browser = null
  try {
    stack = await S.startStack(relay, { apps: [A], appsDomain: APPS_DOMAIN })
    check('second domain: the relay is up, the Hub signs in to it in service mode, and the issuer\'s info, the relay and the certificate agree: pages use the second domain', stack.relayUp && stack.enrolled && stack.pipeOn && stack.app.pipe.appsInUse() === APPS_DOMAIN)
    const hub = watchHubSide(stack)
    browser = await startBrowser(profile)
    const hubTab = await browser.newTab()
    const hubOrigin = stack.hubOrigin()
    const hubName = stack.hubName()
    const pcName = stack.pcid + '.' + APPS_DOMAIN
    const signIn = () => signInTo(browser, hubTab, hubOrigin, stack)
    const sentToHub = (m) => hubTab.since(m).filter((r) => r.url.startsWith(hubOrigin + '/') && Array.isArray(r.cookieNames))

    const si = await signIn()
    check('second domain: the Hub\'s page without a sign-in is the sign-in page; after the pairing request the app starts signed in and takes its copy', si.unsigned.status === 401 && si.unsigned.pairing && si.paired === 200 && si.signed === 200 && si.started && si.copy, JSON.stringify([si.unsigned, si.paired, si.signed, si.started, si.copy]))
    const hc0 = await browser.hubCookie(hubName)
    check('second domain: the Hub\'s sign-in cookie is host-only for the Hub\'s name under the service domain, HttpOnly, Priority High', hc0.count === 1 && hc0.hostOnly && hc0.httpOnly && hc0.high, JSON.stringify(shownCookie(hc0)))
    const up = await hubTab.ev(UPLOAD_ID)
    const picUrl = '/uploads/' + (up && up.body && up.body.id)
    check('second domain: control: the Hub\'s own page uploads a picture (200)', up.status === 200 && !!up.body.id, String(up.status))

    await hubTab.ev('document.cookie = ' + JSON.stringify('leak=1; Domain=' + S.DOMAIN + '; Path=/; Secure; SameSite=Lax'))
    const leakInJar = (await browser.jar(S.DOMAIN)).some((c) => c.name === 'leak' && c.domain === '.' + S.DOMAIN)
    const hl = hub.snap()
    const mL = hubTab.mark()
    await hubTab.ev('fetch("/via", { cache: "no-store" }).then((r) => r.text())')
    const leakSent = sentToHub(mL).find((r) => /\/via$/.test(r.url))
    const leak = { inJar: leakInJar, protocol: !!leakSent && leakSent.cookieNames.includes('leak'), hubSide: hub.foreignNames.has('leak') && hub.foreign > hl.foreign, hubRequests: hub.requests - hl.requests }
    check('second domain: control: a cookie for the whole service domain is sent to the Hub\'s name and counted on the Hub\'s side and through the debugging protocol, so the counts below would see a page\'s cookie',
      leak.inJar && leak.protocol && leak.hubSide && leak.hubRequests >= 1, JSON.stringify(leak))

    const opened = await openAppFrom(browser, hubTab, A.port)
    const tabP = opened.tab
    const appName = opened.url ? opened.url.hostname : ''
    const appOrigin = opened.url ? 'https://' + opened.url.host : ''
    const appLabel = appName.split('.')[0]
    check('second domain: sharing from the Hub\'s page gives the enter address under <app label>.<pcid>.<apps domain>, a label of its own',
      !!tabP && appName === appLabel + '.' + pcName && /^[a-z2-7]{26}$/.test(appLabel) && appLabel !== stack.label && opened.url.pathname === '/__awaydesk/enter', JSON.stringify(opened.shared && { ok: opened.shared.ok, error: opened.shared.error }))
    const pageP = tabP ? await tabP.ev('({ href: location.href, title: document.title, app: window.APP, pic: document.getElementById("pic").naturalWidth, hasAttack: typeof window.attack })') : {}
    check('second domain: the page shows at its own address with no ticket in it, its script run and its picture decoded', pageP.href === appOrigin + '/' && pageP.title === 'app A' && pageP.app === 'A' && pageP.pic === 1 && pageP.hasAttack === 'object', JSON.stringify({ title: pageP.title, pic: pageP.pic, atOwnAddress: pageP.href === appOrigin + '/' }))
    const appCookie = (await browser.jar(APPS_DOMAIN)).find((c) => c.name === '__Host-awaydesk-app')
    check('second domain: the page\'s cookie is host-only for the page\'s name under the second domain, Secure, HttpOnly', !!appCookie && appCookie.domain === appName && appCookie.secure && appCookie.httpOnly, JSON.stringify(appCookie && { hostOnly: appCookie.domain === appName, secure: appCookie.secure, httpOnly: appCookie.httpOnly }))
    const hot = tabP ? await tabP.ev('attack.hot("/hot")') : null
    check('second domain: the page\'s hot-reload WebSocket opens through the relay and the app speaks first', hot === JSON.stringify({ hot: 'A' }), String(hot))

    const svcBefore = names(await browser.jar(S.DOMAIN)).sort().join(',')
    const refusals = ['svc1=1; Domain=' + S.DOMAIN, 'svc2=1; Domain=' + stack.pcid + '.' + S.DOMAIN, 'svc3=1; Domain=' + hubName]
    for (const t of refusals) await tabP.ev('attack.set(' + JSON.stringify(t + '; Path=/; Secure; SameSite=Lax') + ')')
    await tabP.ev('attack.set(' + JSON.stringify('ctl=1; Domain=' + APPS_DOMAIN + '; Path=/; Secure; SameSite=Lax') + ')')
    const all = (await browser.send('Storage.getCookies', {})).cookies
    const planted = all.filter((c) => /^svc\d$/.test(c.name)).length
    check('second domain: the page cannot set a cookie for the service domain at all: Domain=<service domain>, Domain=<pcid>.<service domain> and Domain=<the Hub\'s name> are each refused by the browser, and the service domain\'s cookies are as before',
      planted === 0 && names(await browser.jar(S.DOMAIN)).sort().join(',') === svcBefore, 'planted ' + planted)
    const mC = hubTab.mark()
    await hubTab.ev('fetch("/via", { cache: "no-store" }).then((r) => r.text())')
    const ctlSent = sentToHub(mC).find((r) => /\/via$/.test(r.url))
    check('second domain: control: the same page can set a cookie for the whole second domain, and it is not sent to the Hub\'s name',
      all.some((c) => c.name === 'ctl' && c.domain === '.' + APPS_DOMAIN) && !!ctlSent && !ctlSent.cookieNames.includes('ctl'), JSON.stringify(ctlSent && ctlSent.cookieNames.filter((n) => n !== '__Host-hub')))
    await tabP.close()

    const scenarios = [
      { name: '181 small cookies, Priority=High, for the whole second domain', n: 181, size: 20, priority: 'High', domain: APPS_DOMAIN },
      { name: '17 big cookies (3,900 bytes), for the whole second domain', n: 17, size: 3900, domain: APPS_DOMAIN },
      { name: '181 small cookies, Priority=High, for the PC\'s name under the second domain', n: 181, size: 20, priority: 'High', domain: pcName },
      { name: '17 big cookies (3,900 bytes), for the PC\'s name under the second domain', n: 17, size: 3900, domain: pcName },
      { name: '200 big cookies (3,900 bytes), Priority=High, for the whole second domain', n: 200, size: 3900, priority: 'High', domain: APPS_DOMAIN },
    ]
    for (const sc of scenarios) {
      await hubTab.go('about:blank')
      const s0 = await signIn()
      const op = await openAppFrom(browser, hubTab, A.port)
      if (!op.tab) { check('second domain, flood: ' + sc.name + ': the page opened', false, JSON.stringify(op.shared && { ok: op.shared.ok, error: op.shared.error })); continue }
      const before = await browser.hubCookie(hubName)
      const svcNames = names(await browser.jar(S.DOMAIN)).sort().join(',')
      await hubTab.go('about:blank')
      const h0 = hub.snap()
      const mP = op.tab.mark()
      await op.tab.ev('attack.flood(' + JSON.stringify({ n: sc.n, size: sc.size, priority: sc.priority || null, domain: sc.domain }) + ')')
      const flooded = (await browser.jar(APPS_DOMAIN)).filter((c) => /^fl\d+$/.test(c.name))
      const onService = (await browser.jar(S.DOMAIN)).filter((c) => /^fl\d+$/.test(c.name)).length
      const afterFlood = await browser.hubCookie(hubName)
      const svcAfter = names(await browser.jar(S.DOMAIN)).sort().join(',')
      await op.tab.ev('fetch("/who", { cache: "no-store" }).then((r) => r.status, () => 0)')
      const toPage = op.tab.since(mP).find((r) => /\/who$/.test(r.url))
      const pageGot = toPage && Array.isArray(toPage.cookieNames) ? toPage.cookieNames.filter((n) => /^fl\d+$/.test(n)).length : 0
      const since = Date.now()
      const m = hubTab.mark()
      await hubTab.go(hubOrigin + '/')
      const page = docStatus(hubTab, m, hubOrigin + '/')
      const upd = await started(hubTab, since, s0.device)
      const pic = upd ? await hubTab.ev(PICTURE(picUrl)) : null
      const raw = await hubTab.ev(HUB_STATUS)
      const afterOpen = await browser.hubCookie(hubName)
      const h1 = hub.snap()
      const toHub = sentToHub(m)
      const foreignSent = toHub.reduce((a, r) => a + r.cookieNames.filter((n) => n !== '__Host-hub').length, 0)
      const result = { scenario: sc.name, tried: sc.n, floodKept: flooded.length, floodBytes: flooded.reduce((a, c) => a + c.bytes, 0), floodOnServiceDomain: onService, pageRequestCarried: pageGot, pageRequestBytes: toPage ? toPage.cookieBytes : null,
        hubCookie: [before, afterFlood, afterOpen].map((h) => h.count), hubCookieSame: !!before.digest && before.digest === afterFlood.digest && before.digest === afterOpen.digest,
        hubPage: page, started: !!upd, helloWithCookie: !!upd && upd.hello.signInCookie === true, picture: !!(pic && pic.loaded), byCookieAlone: (raw.status || raw.error) + ' ' + raw.ws,
        hubSide: { requests: h1.requests - h0.requests, upgrades: h1.upgrades - h0.upgrades, otherCookies: h1.foreign - h0.foreign, resumes: h1.resumes - h0.resumes }, protocol: { requests: toHub.length, otherCookies: foreignSent } }
      flood.push(result)
      note('FLOOD (second domain) ' + JSON.stringify(result))
      const what = 'second domain, flood: ' + sc.name
      check(what + ': control: the browser holds the flood for the second domain (' + flooded.length + ' of ' + sc.n + ' kept, ' + result.floodBytes + ' bytes) and sends it with the page\'s own next request (' + pageGot + ' cookies), none for the service domain',
        flooded.length >= Math.min(sc.n, 100) && pageGot >= Math.min(sc.n, 100) && onService === 0, JSON.stringify(result))
      check(what + ': the Hub\'s sign-in cookie never left the browser: there right after the flood (no page of the Hub open to put it back) and after the Hub opened, the same value, host-only for the Hub\'s name, Priority High; no request put it back; the service domain\'s cookies untouched',
        before.count === 1 && afterFlood.count === 1 && afterOpen.count === 1 && result.hubCookieSame && afterFlood.hostOnly && afterFlood.high && afterOpen.hostOnly && result.hubSide.resumes === 0 && svcAfter === svcNames, JSON.stringify(result))
      check(what + ': opening the Hub, it answers its page by the cookie (' + page + '), the app starts signed in as the same device, its live connection says hello with the cookie, a picture loads, and by the cookie alone the Hub answers ' + result.byCookieAlone,
        page === 200 && result.started && result.helloWithCookie && result.picture && raw.status === 200 && raw.ws === 'hello', JSON.stringify(result))
      check(what + ': no cookie of the page is sent to the Hub\'s name: on the Hub\'s side ' + result.hubSide.requests + ' requests and ' + result.hubSide.upgrades + ' WebSocket upgrades carried ' + result.hubSide.otherCookies + ' other cookies; through the debugging protocol ' + toHub.length + ' requests carried ' + foreignSent,
        result.hubSide.requests >= 1 && result.hubSide.upgrades >= 1 && result.hubSide.otherCookies === 0 && toHub.length >= 1 && foreignSent === 0, JSON.stringify(result))
      await op.tab.close()
    }
    check('second domain: no label, ticket, key or cookie in the Hub\'s log, and the sign-in cookie was never put back', !stack.logged.some((l) => (appLabel && l.includes(appLabel)) || l.includes(stack.label) || /[0-9a-f]{64}/.test(l)) && !stack.logged.some((l) => /sign-in cookie was put back/.test(l)))
  } catch (e) {
    check('the browser run with a second domain went to the end', false, String(e && e.stack).replace(/\b[a-z2-7]{20,26}\b/g, '<name>'))
  } finally {
    if (browser) await browser.close()
    if (stack) await stack.close()
    await A.close()
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch {  }
  }
}

;(async () => {
  try {
    if (!EDGE) console.log('  (no Edge found: the checks in a real browser are left out)')
    else {
      let relay = null
      try { relay = relayDir({ apps: true }) } catch (e) { console.log('  (no relay found: ' + e.message + ')') }
      const version = relay && JSON.parse(fs.readFileSync(path.join(relay, 'package.json'), 'utf8')).version
      const [maj, min] = (version || '0.0.0').split('.').map(Number)
      if (!relay || (maj === 0 && min < 3)) console.log('  (no relay that takes app names: point HUB_TEST_APPS_RELAY_DIR at 0.3.0 or later; the checks in a real browser are left out)')
      else if (!built) check('the web app is built (web/dist: run npm run build first; the cure for cookie flooding is in the page)', false)
      else {
        await run(relay)
        if (maj > 0 || min >= 4) await runAppsDomain(relay)
        else console.log('  (the relay found is ' + version + ', which has no second domain for pages: point HUB_TEST_APPS_RELAY_DIR at 0.4.0 or later for that part)')
      }
    }
  } catch (e) {
    check('the browser checks ran to the end', false, e && e.stack)
  } finally {
    S.cleanup()
  }
  if (process.env.SHOW_FLOOD) console.table(flood)
  for (const m of measuredApart) console.log('measured apart (not a check): ' + m)
  finish()
})()
