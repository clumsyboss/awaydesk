const assert = require('assert')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

assert.ok(process.env.CLAUDE_HUB_DOOR_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-door-'))
const WEB = path.join(tmp, 'web')
fs.mkdirSync(path.join(WEB, 'assets'), { recursive: true })
fs.writeFileSync(path.join(WEB, 'index.html'), '<!doctype html><title>Awaydesk</title>')
fs.writeFileSync(path.join(WEB, 'pair.html'), '<!doctype html><title>Sign in</title><p>Pairing</p>')
fs.writeFileSync(path.join(WEB, 'assets', 'app-test.js'), 'export {}')
fs.writeFileSync(path.join(WEB, 'manifest.webmanifest'), '{}')
process.env.CLAUDE_HUB_WEB = WEB

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Devices, TICKET_MS } = require('../src/devices')
const { Push } = require('../src/push')
const { Door } = require('../src/door')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 3000)
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(10) }
}

const HOST = 'k7q2x9label.pcid42.example.test'
const ORIGIN = 'https://' + HOST
const UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36'
const LINK = 'd'.repeat(64)

async function main() {
  let offset = 0
  const doorNow = () => Date.now() + offset
  const pushed = []
  const push = new Push(path.join(tmp, 'push.json'))
  push.devices = () => [{ id: 'other-phone', prefs: {} }]
  push.notify = async (id, payload) => { pushed.push({ id, payload }); return true }
  const logged = []
  const pcRuns = []
  const devicesPath = path.join(tmp, 'devices.json')
  const app = createServer({ token: LINK, hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(tmp, 'play'),
    devicesPath, statePath: path.join(tmp, 'state.json'), uploadsDir: path.join(tmp, 'uploads'), push, log: (s) => logged.push(s),
    localApps: { list: async () => [] }, pipeHost: HOST, pcWindows: true, shotEveryMs: 0, clipEveryMs: 0,
    pcRun: async (script) => { pcRuns.push(script); return { stdout: /Get-Clipboard/.test(script) ? JSON.stringify({ kind: 'empty' }) : '' } }, doorNow, doorLimits: { headersMs: 1000, requestMs: 1500, waitingLifeMs: 2500 }, heartbeatMs: 100, heartbeatDeadMs: 400,
    sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null } })
  const [{ port: localPort }] = await app.listen(['127.0.0.1'], 0)
  const [{ port: tailPort }] = await app.listen(['127.0.0.1'], 0, { proxied: true })

  const next = { address: 'phone-0', servername: HOST }
  let accepted = 0
  let handed = 0
  const pipe = net.createServer((sock) => { handed++; if (app.acceptPipe(sock, { address: next.address, servername: next.servername })) accepted++ })
  await new Promise((r) => pipe.listen(0, '127.0.0.1', r))
  const pipePort = pipe.address().port
  let n = 0
  const fresh = () => 'phone-' + ++n

  const pipeReq = (p, opt) => new Promise((resolve) => {
    const x = opt || {}
    next.address = x.address || fresh()
    next.servername = x.servername || HOST
    const headers = Object.assign({ Host: HOST, 'User-Agent': UA }, x.headers || {})
    const q = http.request({ host: '127.0.0.1', port: x.port || pipePort, path: p, method: x.method || 'GET', headers, agent: x.agent || false }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    q.on('error', () => resolve({ dropped: true }))
    q.end(x.body)
  })
  const localReq = (p, opt) => pipeReq(p, Object.assign({}, opt, { port: localPort, headers: Object.assign({ Host: '127.0.0.1:' + localPort }, (opt || {}).headers) }))
  const pairBody = (obj, opt) => pipeReq('/pair', Object.assign({ method: 'POST', body: JSON.stringify(obj) }, opt, {
    headers: Object.assign({ 'Content-Type': 'application/json', Origin: ORIGIN }, (opt || {}).headers) }))
  const json = (r) => { try { return JSON.parse(r.body) } catch { return null } }
  const pipeCookie = (r) => { const m = /__Host-hub=([a-f0-9]{64})/.exec((r.headers && r.headers['set-cookie'] || [''])[0]); return m ? m[1] : null }

  const pipeWs = (opt) => new Promise((resolve) => {
    const x = opt || {}
    next.address = x.address || fresh()
    next.servername = HOST
    const ws = new WebSocket('ws://127.0.0.1:' + pipePort + '/ws', { headers: Object.assign({ Host: HOST, Origin: ORIGIN }, x.headers || {}), autoPong: x.autoPong !== false })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    ws.on('open', () => resolve({ ws, got }))
    ws.on('unexpected-response', (q, res) => { resolve({ error: res.statusCode }); ws.terminate() })
    ws.on('error', () => resolve({ error: 'dropped' }))
  })

  const devs = new Devices(devicesPath)
  const mine = devs.add('Windows · Edge')
  const localWs = new WebSocket('ws://127.0.0.1:' + localPort + '/ws', { headers: { Cookie: 'hub=' + mine.token, Origin: 'http://127.0.0.1:' + localPort } })
  const localGot = []
  localWs.on('message', (d) => localGot.push(JSON.parse(String(d))))
  await new Promise((r) => localWs.on('open', r))
  const localHello = await until(() => localGot.find((m) => m.type === 'hello'))
  check('the hello says which way the page came, and whether the pipe is set up', localHello && localHello.via === 'local' && localHello.pipe === true)

  console.log('\nThe request class')
  {
    let r = await localReq('/via')
    check('/via from this PC says local', r.status === 200 && json(r).via === 'local')
    r = await pipeReq('/via', { port: tailPort, headers: { Host: 'pc.tail1234.ts.net' } })
    check('/via through Tailscale\'s HTTPS says tailnet', r.status === 200 && json(r).via === 'tailnet')
    r = await pipeReq('/via')
    check('/via through the pipe says pipe', r.status === 200 && json(r).via === 'pipe')
    check('pipe answers carry HSTS', r.headers['strict-transport-security'] === 'max-age=63072000')
    r = await localReq('/via')
    check('answers from this PC don\'t', !r.headers['strict-transport-security'])
  }

  console.log('\nThe rules for pipe')
  {
    let r = await pipeReq('/', { headers: { Host: 'other.' + HOST } })
    check('a wrong Host: the connection is dropped without an answer', r.dropped === true)
    r = await pipeReq('/', { headers: { Host: HOST + ':443' } })
    check('the Host must be exactly the pipe host (not with a port)', r.dropped === true)
    r = await pipeReq('/', { headers: { Host: HOST.toUpperCase() } })
    check('... nor in other letters', r.dropped === true)
    const before = accepted
    r = await pipeReq('/', { servername: 'otherlabel.pcid42.example.test' })
    check('a wrong TLS server name (another label under the wildcard): refused at acceptPipe', r.dropped === true && accepted === before)
    r = await pipeReq('/')
    check('signed out, / is the sign-in page (401)', r.status === 401 && /Pairing/.test(r.body))

    r = await pipeReq('/claude-hub/hooks/' + 'f'.repeat(64) + '/notification', { method: 'POST', body: '{"session_id":"x"}' })
    check('hooks: 404 through the pipe, even with the right secret', r.status === 404)
    r = await pipeReq('/claude-hub/stop/' + 'f'.repeat(64), { method: 'POST' })
    check('stop: 404 through the pipe, even with the right secret', r.status === 404)
    r = await pipeReq('/?t=' + LINK)
    check('/?t= with the link\'s secret: 404 through the pipe, no cookie', r.status === 404 && !r.headers['set-cookie'])

    r = await pipeReq('/', { headers: { Cookie: '__Host-hub=' + LINK } })
    check('the link\'s secret as a cookie: refused (device sign-ins only)', r.status === 401 && !r.headers['set-cookie'])
    r = await pipeReq('/', { headers: { Cookie: 'hub=' + mine.token } })
    check('a device\'s sign-in under the old name "hub": not read through the pipe', r.status === 401)
    r = await pipeReq('/', { headers: { Cookie: '__Host-hub=' + mine.token } })
    check('... under "__Host-hub": signed in', r.status === 200 && /Awaydesk/.test(r.body))
    r = await localReq('/', { headers: { Cookie: '__Host-hub=' + mine.token } })
    check('from this PC, "__Host-hub" is not read (unchanged: only "hub")', r.status === 401)

    const t0 = devs.newTicket()
    r = await pairBody({ ticket: t0.ticket }, { headers: { Origin: 'https://evil.example' } })
    check('/pair from another site: 403', r.status === 403)
    r = await pairBody({ ticket: t0.ticket }, { headers: { Origin: 'http://' + HOST } })
    check('/pair with an http:// origin: 403', r.status === 403)
    r = await pairBody({ ticket: t0.ticket }, { headers: { Origin: 'https://evil.example', 'X-Forwarded-Host': 'evil.example' } })
    check('a forged X-Forwarded-Host doesn\'t make another site\'s origin count', r.status === 403)

    const c = devs.newCode()
    r = await pairBody({ code: c.code })
    check('a 6-digit code through the pipe: {ok:false, reason:"ticketOnly"}', r.status === 403 && json(r).ok === false && json(r).reason === 'ticketOnly')
    r = await localReq('/pair', { method: 'POST', body: JSON.stringify({ code: c.code }), headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + localPort } })
    check('... and that code still works from this PC (it wasn\'t used up)', r.status === 200 && json(r).ok === true && /^hub=[a-f0-9]{64}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=31536000; Priority=High$/.test(r.headers['set-cookie'][0]))
    r = await pairBody({})
    check('/pair with neither: {ok:false, reason:"invalid"}', r.status === 403 && json(r).reason === 'invalid')
    pushed.length = 0
    const seenBefore = localGot.length
    r = await pairBody({ ticket: t0.ticket })
    const cookie = pipeCookie(r)
    check('a ticket through the pipe signs the device in: {ok:true}', r.status === 200 && json(r).ok === true && !!cookie)
    check('the cookie: __Host-hub, Secure, HttpOnly, SameSite=Lax, Path=/, Priority=High', /^__Host-hub=[a-f0-9]{64}; Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=31536000; Priority=High$/.test(r.headers['set-cookie'][0]), r.headers['set-cookie'][0])
    r = await pairBody({ ticket: t0.ticket })
    check('the same ticket again: {ok:false, reason:"invalid"}', r.status === 403 && json(r).ok === false && json(r).reason === 'invalid')
    const added = await until(() => localGot.slice(seenBefore).find((m) => m.type === 'deviceAdded'))
    check('the other devices are told: deviceAdded', !!added && added.device.name === 'Android · Chrome' && added.via === 'pipe' && typeof added.device.id === 'string')
    check('... and the devices list is sent again', !!localGot.slice(seenBefore).find((m) => m.type === 'devices' && m.devices.some((d) => d.id === added.device.id)))
    check('... and get a notification "A new device was connected: Android · Chrome"', pushed.some((p) => p.id === 'other-phone' && p.payload.body === 'A new device was connected: Android · Chrome'))

    let w = await pipeWs({ headers: { Cookie: '__Host-hub=' + cookie } })
    check('a signed-in device opens the WebSocket through the pipe', !!w.ws)
    const hello = w.ws && await until(() => w.got.find((m) => m.type === 'hello'))
    check('its hello says via: "pipe"', !!hello && hello.via === 'pipe')
    let rid = 0
    const ask = async (sock, m) => { const reqId = 'q' + ++rid; sock.ws.send(JSON.stringify(Object.assign({ reqId }, m))); return until(() => sock.got.find((x) => x.reqId === reqId)) }
    for (const type of ['localApps', 'stopSharing']) {
      const a = await ask(w, { type, port: 5173 })
      check(type + ' through the pipe: answered (no "coming soon" any more)', !!a && a.type === type + 'Result' && a.ok === true && a.soon === undefined, JSON.stringify(a))
    }
    const sa = await ask(w, { type: 'shareApp', port: 5173 })
    check('shareApp through the pipe, the relay not signed in: "The page couldn\'t be shared just now. Try again in a minute.", reason not-now', !!sa && sa.ok === false && sa.soon === undefined &&
      sa.reason === 'not-now' && sa.error === 'The page couldn\'t be shared just now. Try again in a minute.', JSON.stringify(sa))
    check('shareApp through the pipe: no word of Tailscale or the internet connection', !!sa && !/Tailscale|internet connection/i.test(sa.error || ''))
    const lw = { ws: localWs, got: localGot }
    const la = await ask(lw, { type: 'localApps' })
    check('... and still answered from this PC', !!la && la.type === 'localAppsResult' && la.ok === true, JSON.stringify(la))
    const pt = await ask(w, { type: 'pairTicket' })
    check('pairTicket: a ticket, its address https://<pipe host>/#p=<ticket> and when it ends', !!pt && pt.ok === true && /^[A-Za-z0-9_-]{22}$/.test(pt.ticket) &&
      pt.url === ORIGIN + '/#p=' + pt.ticket && pt.expiresAt > Date.now() + TICKET_MS - 5000)
    r = await localReq('/pair', { method: 'POST', body: JSON.stringify({ ticket: pt.ticket }), headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + localPort } })
    check('a ticket also works from this PC (tickets: every class; codes: local and tailnet)', r.status === 200 && json(r).ok === true && /^hub=/.test(r.headers['set-cookie'][0]))
    w.ws.close()

    w = await pipeWs({ headers: { Cookie: '__Host-hub=' + cookie, Origin: 'https://evil.example' } })
    check('a cross-site WebSocket: 403', w.error === 403)
    w = await pipeWs({ headers: { Cookie: '__Host-hub=' + cookie, Origin: 'https://evil.example', 'X-Forwarded-Host': 'evil.example' } })
    check('... with a forged X-Forwarded-Host too: 403', w.error === 403)
    w = await pipeWs({ headers: { Cookie: '__Host-hub=' + cookie, Host: 'x.' + HOST } })
    check('a WebSocket to a wrong Host: dropped without an answer', w.error === 'dropped')
    w = await pipeWs({ headers: { Cookie: '__Host-hub=' + LINK } })
    check('a WebSocket with the link\'s secret as a cookie: 403', w.error === 403)
    w = await pipeWs({ headers: { Cookie: 'hub=' + cookie } })
    check('a WebSocket with the sign-in under "hub": 403', w.error === 403)

    next.address = fresh()
    const slow = net.connect(pipePort, '127.0.0.1')
    await new Promise((res) => slow.on('connect', res))
    slow.write('GET / HTTP/1.1\r\nHost: ' + HOST + '\r\n')
    const t1 = Date.now()
    await new Promise((res) => slow.on('close', res))
    check('headers that don\'t arrive in time: the connection is closed', Date.now() - t1 >= 800 && Date.now() - t1 < 3000)
    next.address = fresh()
    const slowBody = net.connect(pipePort, '127.0.0.1')
    await new Promise((res) => slowBody.on('connect', res))
    slowBody.write('POST /pair HTTP/1.1\r\nHost: ' + HOST + '\r\nOrigin: ' + ORIGIN + '\r\nContent-Type: application/json\r\nContent-Length: 40\r\n\r\n{"ticket":')
    const t2 = Date.now()
    await new Promise((res) => slowBody.on('close', res))
    check('a request whose body doesn\'t arrive in time: the connection is closed', Date.now() - t2 >= 1200 && Date.now() - t2 < 4000)
    const upAddr = fresh()
    next.address = upAddr
    const up = await new Promise((resolve) => {
      const q = http.request({ host: '127.0.0.1', port: pipePort, path: '/upload?name=a.txt&type=text%2Fplain', method: 'POST', agent: false,
        headers: { Host: HOST, Origin: ORIGIN, Cookie: '__Host-hub=' + cookie, 'Content-Type': 'text/plain', 'Content-Length': 10 } }, (res) => {
        let body = ''
        res.on('data', (d) => (body += d))
        res.on('end', () => resolve({ status: res.statusCode, body }))
      })
      q.on('error', () => resolve({ dropped: true }))
      q.write('hello')
      setTimeout(() => q.end('world'), 2200)
    })
    check('an upload slower than the request limit still arrives', up.status === 200, JSON.stringify(up))

    app.setPipeHost(null)
    r = await pipeReq('/via')
    check('setPipeHost(null): the door is closed', r.dropped === true)
    app.setPipeHost(HOST)
    r = await pipeReq('/via')
    check('setPipeHost(host): open again', r.status === 200)
  }

  console.log('\nThe pipe on another port (label.pcid.example:8443)')
  {
    const HOSTP = HOST + ':8443'
    const ORIGINP = 'https://' + HOSTP
    app.setPipeHost(HOST.toUpperCase() + ':8443')
    check('setPipeHost keeps the port, in lower case', app.pipeHost() === HOSTP)
    let r = await pipeReq('/via', { headers: { Host: HOSTP } })
    check('Host with the port, TLS name without it: taken, with HSTS', r.status === 200 && json(r).via === 'pipe' && /max-age=/.test(r.headers['strict-transport-security'] || ''))
    r = await pipeReq('/via', { headers: { Host: HOST } })
    check('Host without the port: dropped', r.dropped === true)
    r = await pipeReq('/via', { headers: { Host: HOST + ':9443' } })
    check('Host with another port: dropped', r.dropped === true)
    r = await pipeReq('/via', { headers: { Host: HOSTP }, servername: HOSTP })
    check('a TLS name that carries the port: refused by acceptPipe', r.dropped === true)
    const devs3 = new Devices(devicesPath)
    let t = devs3.newTicket()
    r = await pairBody({ ticket: t.ticket }, { headers: { Host: HOSTP, Origin: ORIGIN } })
    check('/pair with the Origin missing the port: 403', r.status === 403)
    r = await pairBody({ ticket: t.ticket }, { headers: { Host: HOSTP, Origin: ORIGINP } })
    const cookie = pipeCookie(r)
    const sc = (r.headers && r.headers['set-cookie'] || [''])[0]
    check('/pair with the Origin carrying the port: signed in, a __Host- cookie (Secure, Path=/, no Domain)', r.status === 200 && !!cookie &&
      /; Secure/.test(sc) && /Path=\//.test(sc) && !/Domain=/i.test(sc))
    r = await pipeReq('/', { headers: { Host: HOSTP, Cookie: '__Host-hub=' + cookie } })
    check('the page with that cookie', r.status === 200 && /Awaydesk/.test(r.body))
    let w = await pipeWs({ headers: { Host: HOSTP, Origin: ORIGIN, Cookie: '__Host-hub=' + cookie } })
    check('the WebSocket with the Origin missing the port: refused', !w.ws)
    w = await pipeWs({ headers: { Host: HOST, Origin: ORIGINP, Cookie: '__Host-hub=' + cookie } })
    check('the WebSocket with the Host missing the port: dropped', !w.ws)
    w = await pipeWs({ headers: { Host: HOSTP, Origin: ORIGINP, Cookie: '__Host-hub=' + cookie } })
    check('the WebSocket with Host and Origin carrying the port: open', !!w.ws)
    let rid = 0
    const ask = async (sock, m) => { const reqId = 'p' + ++rid; sock.ws.send(JSON.stringify(Object.assign({ reqId }, m))); return until(() => sock.got.find((x) => x.reqId === reqId)) }
    const lw = { ws: localWs, got: localGot }
    const pt = await ask(lw, { type: 'pairTicket' })
    check('pairTicket: the link carries the port', !!pt && pt.ok && pt.url === ORIGINP + '/#p=' + pt.ticket)
    if (w.ws) w.ws.close()
    app.setPipeHost(HOST + ':443')
    check('setPipeHost with :443: the port is dropped', app.pipeHost() === HOST)
    r = await pipeReq('/via')
    check('... and Host without a port is taken', r.status === 200)
    const pt2 = await ask(lw, { type: 'pairTicket' })
    check('... and the link has no port', !!pt2 && pt2.url === ORIGIN + '/#p=' + pt2.ticket)
    t = devs3.newTicket()
    r = await pairBody({ ticket: t.ticket }, { headers: { Origin: ORIGIN + ':443' } })
    check('... and an Origin with :443 doesn\'t count (browsers never send it)', r.status === 403)
  }

  console.log('\nThe PC over the pipe: switches only off, the clipboard for the pipe, links, other sites')
  {
    const devs4 = new Devices(devicesPath)
    const phone = devs4.add('Android · Chrome (pc test)')
    const pw = await pipeWs({ headers: { Cookie: '__Host-hub=' + phone.token } })
    const lw = { ws: localWs, got: localGot }
    let rid = 0
    const ask = async (sock, m) => { const reqId = 'c' + ++rid; sock.ws.send(JSON.stringify(Object.assign({ reqId }, m))); return until(() => sock.got.find((x) => x.reqId === reqId)) }
    const hello = await until(() => pw.got.find((m) => m.type === 'hello'))
    check('hello.pc carries clipboardPipe: false at first', !!hello && hello.pc.clipboard === true && hello.pc.clipboardPipe === false)
    let a = await ask(pw, { type: 'pcAccessSet', screen: true })
    check('pcAccessSet over the pipe: turning on is refused with a sentence', a.ok === false && /only be turned off/.test(a.error) && app.pcAccess.on('screen') === false)
    a = await ask(pw, { type: 'pcAccessSet', clipboardPipe: true })
    check('... the clipboard for the pipe too', a.ok === false && app.pcAccess.get().clipboardPipe === false)
    a = await ask(pw, { type: 'pcAccessSet', screen: false, clipboard: true })
    check('... asking for what is already on or off is fine', a.ok === true)
    a = await ask(pw, { type: 'clipGet' })
    check('the clipboard is on, but off over the pipe until switched on for it', a.ok === false && a.error === 'Turned off in Settings' && !pcRuns.length)
    a = await ask(pw, { type: 'clipSet', text: 'hi' })
    check('... clipSet too', a.ok === false && a.error === 'Turned off in Settings' && !pcRuns.length)
    a = await ask(lw, { type: 'clipGet' })
    check('... while at the PC it works', a.ok === true && a.kind === 'empty' && pcRuns.length === 1)
    const seen = localGot.length
    a = await ask(lw, { type: 'pcAccessSet', clipboardPipe: true, screen: true, actions: true })
    check('at the PC the clipboard for the pipe is switched on, and every device is told (pcAccess.clipboardPipe)', a.ok && a.clipboardPipe === true &&
      !!(await until(() => localGot.slice(seen).find((m) => m.type === 'pcAccess' && m.clipboardPipe === true))))
    check('... and logged in words', logged.some((l) => /clipboard over the internet connection turned on/.test(l)))
    a = await ask(pw, { type: 'clipGet' })
    check('now the clipboard works over the pipe', a.ok === true && a.kind === 'empty')
    a = await ask(pw, { type: 'pcAccessSet', screen: false, actions: false })
    check('over the pipe the screen and scripts can be turned off', a.ok === true && !app.pcAccess.on('screen') && !app.pcAccess.on('actions'))
    a = await ask(pw, { type: 'pcAccessSet', clipboard: false })
    check('the clipboard turned off over the pipe also ends it for the pipe', a.ok === true && a.clipboard === false && a.clipboardPipe === false)
    a = await ask(lw, { type: 'pcAccessSet', clipboard: true })
    check('turned on again at the PC: still off over the pipe until switched on for it', a.ok && a.clipboard === true && a.clipboardPipe === false &&
      !app.pcAccess.on('clipboard', 'pipe') && app.pcAccess.on('clipboard'))
    a = await ask(pw, { type: 'openLink', url: 'http://localhost:5173/x' })
    check('openLink over the pipe for an unshared page: the offer to share, as on Tailscale', a.ok === true && a.needsShare === true && a.port === 5173 && a.soon === undefined, JSON.stringify(a))
    a = await ask(lw, { type: 'openLink', url: 'http://localhost:5173/x' })
    check('... at the PC: the offer to share, as before', a.ok === true && a.needsShare === true && a.port === 5173)
    a = await ask(pw, { type: 'openLink', url: 'https://example.com/' })
    check('... an outside link over the pipe still opens as before', a.ok === true && a.external === true)
    if (pw.ws) pw.ws.close()
    const xp = '/export/' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12)
    for (const site of ['cross-site', 'same-site']) {
      let r = await pipeReq(xp, { headers: { Cookie: '__Host-hub=' + phone.token, 'Sec-Fetch-Site': site } })
      check('/export from ' + site + ': 403', r.status === 403)
      r = await pipeReq('/chat-image?chat=x&n=0', { headers: { Cookie: '__Host-hub=' + phone.token, 'Sec-Fetch-Site': site } })
      check('/chat-image from ' + site + ': 403', r.status === 403)
      r = await pipeReq('/uploads/' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12), { headers: { Cookie: '__Host-hub=' + phone.token, 'Sec-Fetch-Site': site } })
      check('/uploads from ' + site + ': 403', r.status === 403)
      r = await pipeReq('/snapshot/' + '0'.repeat(32) + '.png', { headers: { Cookie: '__Host-hub=' + phone.token, 'Sec-Fetch-Site': site } })
      check('/snapshot from ' + site + ': 403', r.status === 403)
    }
    for (const p of ['/uploads/' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12), '/snapshot/' + '0'.repeat(32) + '.png']) {
      const q = await pipeReq(p, { headers: { Cookie: '__Host-hub=' + phone.token, 'Sec-Fetch-Site': 'same-origin' } })
      check(p.split('/')[1] + ' from the page itself: on to the lookup (404)', q.status === 404)
    }
    let r = await pipeReq(xp, { headers: { Cookie: '__Host-hub=' + phone.token, 'Sec-Fetch-Site': 'same-origin' } })
    check('/export from the page itself: on to the lookup (404, no such export)', r.status === 404)
    r = await pipeReq('/chat-image?chat=x&n=0', { headers: { Cookie: '__Host-hub=' + phone.token } })
    check('/chat-image with no Sec-Fetch-Site (older browsers): on to the lookup (404)', r.status === 404)
    r = await localReq('/chat-image?chat=x&n=0', { headers: { Cookie: 'hub=' + phone.token, 'Sec-Fetch-Site': 'cross-site' } })
    check('/chat-image from another site at the PC: 403 too', r.status === 403)
  }

  console.log('\nThe limits for pipe, one by one')
  {
    const open = []
    const openRaw = async (address) => {
      next.address = address
      const before = handed
      const s = net.connect(pipePort, '127.0.0.1')
      s.on('error', () => {})
      s.closedAt = null
      s.on('close', () => { s.closedAt = Date.now() })
      open.push(s)
      await until(() => handed > before)
      return s
    }
    let taken = 0
    for (const a of ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4']) for (let i = 0; i < 16; i++) { const before = accepted; await openRaw(a); if (accepted > before) taken++ }
    await sleep(200)
    check('4 addresses x 16 connections without a sign-in: each new one taken, at most 8 a address and 16 in all held, the oldest closed', taken === 64 &&app.door.waiting.size === 16 && app.door.open === 16 && open.filter((s) => s.closedAt).length === 64 - 16, taken + ' ' + app.door.waiting.size + ' ' + open.filter((s) => s.closedAt).length)
    const ownerTok = devs.add('owner').token
    let r = await pipeReq('/via', { address: '198.51.100.7', headers: { Cookie: '__Host-hub=' + ownerTok } })
    check('... the owner\'s phone still gets in', r.status === 200)
    const ow = await pipeWs({ address: '198.51.100.7', headers: { Cookie: '__Host-hub=' + ownerTok } })
    check('... and its WebSocket opens and counts as signed in', !!ow.ws && app.door.signed.size === 1, String(app.door.signed.size))
    for (let i = 0; i < 20; i++) await openRaw('203.0.113.' + (10 + i))
    check('... more strangers close only waiting connections, never the signed-in one', !!ow.ws && ow.ws.readyState === WebSocket.OPEN && app.door.signed.size === 1 && app.door.waiting.size === 16)
    let v6 = 0
    for (let i = 1; i <= 9; i++) { const before = accepted; await openRaw('2001:db8:1:2::' + i.toString(16)); if (accepted > before) v6++ }
    const v6Key = require('../src/door').addressKey('2001:db8:1:2::1')
    check('9 connections from 9 addresses of one IPv6 /64: at most 8 held, the 9th closes that /64\'s oldest', v6 === 9 && app.door.waitingFrom(v6Key) === 8 && !!open[open.length - 9].closedAt && !open[open.length - 1].closedAt, v6 + ' ' + app.door.waitingFrom(v6Key))
    for (let i = 0; i < 8; i++) await openRaw('198.51.100.30')
    r = await pipeReq('/via', { address: '198.51.100.30', headers: { Cookie: '__Host-hub=' + ownerTok } })
    check('a neighbour on the owner\'s address holds 8 waiting connections: the owner\'s phone still gets in', r.status === 200 && app.door.waitingFrom('198.51.100.30') <= 8, String(r.status))
    for (const s of open) s.destroy()
    await until(() => app.door.open === 1)
    if (ow.ws) ow.ws.close()
    await until(() => app.door.open === 0)
    r = await pipeReq('/via')
    check('once they close, new ones are taken again', r.status === 200)

    const hold = new http.Agent({ keepAlive: true, maxSockets: 1 })
    const holdSocks = new Set()
    let holdOk = 0
    const t0 = Date.now()
    while (Date.now() - t0 < 4000) {
      r = await pipeReq('/via', { address: 'holder', agent: hold })
      if (r.status === 200) holdOk++
      for (const s of Object.values(hold.sockets).flat().concat(Object.values(hold.freeSockets).flat())) holdSocks.add(s)
      await sleep(400)
    }
    check('a connection without a sign-in kept busy with requests is closed after its own time, and a new one opened', holdOk >= 6 && holdSocks.size >= 2, holdOk + ' ' + holdSocks.size)
    hold.destroy()
    const keep = new http.Agent({ keepAlive: true, maxSockets: 1 })
    const keepSocks = new Set()
    for (let i = 0; i < 10; i++) {
      r = await pipeReq('/via', { address: 'signed-holder', agent: keep, headers: { Cookie: '__Host-hub=' + ownerTok } })
      for (const s of Object.values(keep.sockets).flat().concat(Object.values(keep.freeSockets).flat())) keepSocks.add(s)
      await sleep(400)
    }
    check('... a signed-in one keeps its connection', keepSocks.size === 1, String(keepSocks.size))
    keep.destroy()
    const many = new http.Agent({ keepAlive: true, maxSockets: 1 })
    const manySocks = new Set()
    for (let i = 0; i < 25; i++) {
      await pipeReq('/manifest.webmanifest', { address: 'chatty', agent: many })
      for (const s of Object.values(many.sockets).flat().concat(Object.values(many.freeSockets).flat())) manySocks.add(s)
    }
    check('... and one without a sign-in is closed after 20 requests', manySocks.size === 2, String(manySocks.size))
    many.destroy()
    await until(() => app.door.open === 0)

    let ok = 0
    for (let i = 0; i < 30; i++) { r = await pipeReq('/via', { address: 'busy' }); if (r.status === 200) ok++ }
    r = await pipeReq('/via', { address: 'busy' })
    check('30 new connections a minute from one address are taken, the 31st is closed', ok === 30 && r.dropped === true)
    r = await pipeReq('/via', { address: 'calm' })
    check('... another address is not affected', r.status === 200)
    offset += 61 * 1000
    r = await pipeReq('/via', { address: 'busy' })
    check('... a minute later, taken again', r.status === 200)

    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    ok = 0
    for (let i = 0; i < 60; i++) { r = await pipeReq('/manifest.webmanifest', { address: 'unsigned', agent }); if (r.status === 200) ok++ }
    r = await pipeReq('/manifest.webmanifest', { address: 'unsigned', agent })
    check('60 requests a minute without a sign-in, then 429', ok === 60 && r.status === 429, ok + ' ' + r.status)
    check('... and the 429 closes its connection (no fresh time for it)', r.headers.connection === 'close' && await until(() => Object.values(agent.sockets).flat().length + Object.values(agent.freeSockets).flat().length === 0))
    const signedIn = devs.add('test').token
    r = await pipeReq('/manifest.webmanifest', { address: 'unsigned', agent, headers: { Cookie: '__Host-hub=' + signedIn } })
    check('... a signed-in device from the same address is not limited', r.status === 200)
    agent.destroy()
    offset += 61 * 1000

    const pagent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    let refused = 0
    for (let i = 0; i < 10; i++) { r = await pairBody({ ticket: 'A'.repeat(22) }, { address: 'guesser', agent: pagent }); if (r.status === 403) refused++ }
    r = await pairBody({ ticket: 'A'.repeat(22) }, { address: 'guesser', agent: pagent })
    check('10 /pair tries in 10 minutes from one address, then 429 {reason:"tooMany"}', refused === 10 && r.status === 429 && json(r).reason === 'tooMany', refused + ' ' + r.status)
    const good = devs.newTicket()
    r = await pairBody({ ticket: good.ticket }, { address: 'guesser', agent: pagent })
    check('... a valid ticket from that address still goes through (only failed tries count)', r.status === 200 && json(r).ok === true)
    r = await pairBody({ ticket: 'A'.repeat(22) }, { address: 'honest' })
    check('... while another address is still answered', r.status === 403 && json(r).reason === 'invalid')
    pagent.destroy()
    let v6tries = 0
    for (let i = 0; i < 12; i++) { r = await pairBody({ ticket: 'D'.repeat(22) }, { address: '2001:db8:aa:bb::' + (1 + Math.floor(i / 4)) }); if (r.status === 403) v6tries++ }
    check('3 addresses of one IPv6 /64: 10 wrong tries in all, then 429', v6tries === 10 && r.status === 429 && json(r).reason === 'tooMany', v6tries + ' ' + r.status)

    const used = app.door.pairAll.recent('*').length
    for (let i = 0; i < 30 - used; i++) {
      r = await pairBody({ ticket: 'B'.repeat(22) }, { address: 'g-' + Math.floor(i / 9) })
      if (r.status !== 403) { check('the tries up to 30 are answered as wrong tickets', false, i + ' ' + r.status); break }
    }
    pushed.length = 0
    const seen = localGot.length
    r = await pairBody({ ticket: 'C'.repeat(22) }, { address: 'g4' })
    check('past 30 tries an hour in all: 429 {reason:"paused"}', r.status === 429 && json(r).reason === 'paused', r.status + ' ' + r.body)
    check('... with a log line', logged.some((s) => /pairing over the pipe paused/.test(s)))
    const notice = await until(() => localGot.slice(seen).find((m) => m.type === 'notice'))
    check('... a notice to the devices, and a notification', !!notice && /paused for 15 minutes/.test(notice.text) && pushed.some((p) => /paused/.test(p.payload.body)), JSON.stringify(notice) + JSON.stringify(pushed))
    const t3 = devs.newTicket()
    r = await pairBody({ ticket: t3.ticket }, { address: 'g5' })
    check('... a valid ticket still goes through during the pause', r.status === 200 && json(r).ok === true, r.status + ' ' + r.body)
    r = await pairBody({ ticket: 'E'.repeat(22) }, { address: 'g6' })
    check('... a wrong one waits', r.status === 429 && json(r).reason === 'paused')
    r = await localReq('/pair', { method: 'POST', body: JSON.stringify({ ticket: devs.newTicket().ticket }), headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + localPort } })
    check('... while pairing from this PC is untouched', r.status === 200)
    offset += 16 * 60 * 1000
    r = await pairBody({ ticket: 'E'.repeat(22) }, { address: 'g6' })
    check('15 minutes later, wrong tickets are answered again', r.status === 403 && json(r).reason === 'invalid')
    const pauseAgain = async (prefix) => {
      const n = app.door.pairAll.recent('*').length
      for (let i = 0; i < 30 - n; i++) await pairBody({ ticket: 'F'.repeat(22) }, { address: prefix + Math.floor(i / 9) })
      return pairBody({ ticket: 'F'.repeat(22) }, { address: prefix + 'x' })
    }
    pushed.length = 0
    const seen2 = localGot.length
    const logs2 = logged.length
    r = await pauseAgain('h-')
    await sleep(100)
    check('a second pause within the hour: logged, no notice and no notification', json(r).reason === 'paused' && logged.slice(logs2).some((s) => /paused/.test(s)) && !localGot.slice(seen2).some((m) => m.type === 'notice') && pushed.length === 0)
    offset += 61 * 60 * 1000
    r = await pauseAgain('j-')
    await sleep(100)
    check('... a pause an hour later: still not told (at most once a day)', json(r).reason === 'paused' && pushed.length === 0)
    offset += 24 * 60 * 60 * 1000
    r = await pauseAgain('k-')
    check('... a pause more than a day after the last notification: told again',json(r).reason === 'paused' && !!(await until(() => pushed.some((p) => /paused/.test(p.payload.body)))))
    offset += 16 * 60 * 1000

    const tok = devs.add('ws').token
    let f403 = 0
    for (let i = 0; i < 20; i++) { const w = await pipeWs({ address: 'wsbad', headers: { Cookie: '__Host-hub=' + tok, Origin: 'https://evil.example' } }); if (w.error === 403) f403++ }
    let w = await pipeWs({ address: 'wsbad', headers: { Cookie: '__Host-hub=' + tok } })
    check('20 failed upgrades a minute from one address, then even a good one is closed', f403 === 20 && w.error === 'dropped', f403 + ' ' + w.error)
    w = await pipeWs({ address: 'wsgood', headers: { Cookie: '__Host-hub=' + tok } })
    check('... another address opens one', !!w.ws)
    if (w.ws) w.ws.close()
    offset += 61 * 1000
    w = await pipeWs({ address: 'wsbad', headers: { Cookie: '__Host-hub=' + tok } })
    check('... and a minute later that address can again', !!w.ws)

    const alive = w
    await sleep(900)
    check('a WebSocket that answers pings stays open', alive.ws && alive.ws.readyState === WebSocket.OPEN)
    if (alive.ws) alive.ws.close()
    const mute = await pipeWs({ headers: { Cookie: '__Host-hub=' + tok }, autoPong: false })
    const closedAt = await new Promise((res) => { const t0 = Date.now(); mute.ws.on('close', () => res(Date.now() - t0)); setTimeout(() => res(-1), 3000) })
    check('one that doesn\'t is ended', closedAt > 0, String(closedAt))
    const localMute = new WebSocket('ws://127.0.0.1:' + localPort + '/ws', { headers: { Cookie: 'hub=' + mine.token, Origin: 'http://127.0.0.1:' + localPort }, autoPong: false })
    await new Promise((r2) => localMute.on('open', r2))
    const localClosed = await new Promise((res) => { localMute.on('close', () => res(true)); setTimeout(() => res(false), 3000) })
    check('... for every class (here from this PC)', localClosed)
    check('our own local WebSocket, which answers, is still open', localWs.readyState === WebSocket.OPEN)
  }

  console.log('\nTickets')
  {
    let now = 1000000
    const d = new Devices(path.join(tmp, 'tickets.json'), { now: () => now })
    const a = d.newTicket()
    check('a ticket is 128 random bits, base64url', /^[A-Za-z0-9_-]{22}$/.test(a.ticket) && Buffer.from(a.ticket, 'base64url').length === 16)
    check('only its hash is kept', !fs.readFileSync(path.join(tmp, 'tickets.json'), 'utf8').includes(a.ticket))
    check('it signs a device in once', !!d.redeemTicket(a.ticket, 'x') && d.redeemTicket(a.ticket, 'x') === null)
    const b = d.newTicket()
    now += TICKET_MS + 1
    check('it ends after 10 minutes', d.redeemTicket(b.ticket, 'x') === null)
    const t = [d.newTicket(), d.newTicket(), d.newTicket(), d.newTicket()]
    check('at most three at once: a fourth ends the oldest', d.redeemTicket(t[0].ticket, 'x') === null && !!d.redeemTicket(t[3].ticket, 'x') && !!d.redeemTicket(t[1].ticket, 'x'))
    const c = d.newCode()
    check('a new code leaves the tickets alone', !!d.redeemTicket(t[2].ticket, 'x') && !!d.redeem(c.code, 'y'))
    check('a malformed ticket is refused', d.redeemTicket('short', 'x') === null && d.redeemTicket(null, 'x') === null && d.redeemTicket('A'.repeat(22) + '=', 'x') === null)
    const before = d.list().length
    check('a code is not a ticket', d.redeemTicket(d.newCode().code, 'x') === null && d.list().length === before)
  }

  console.log('\nThe door\'s counters')
  {
    let now = 0
    const door = new Door({ now: () => now })
    let ok = 0
    for (let i = 0; i < 40; i++) if (door.pairFailed('a') === 'ok') ok++
    check('an address past its own /pair limit doesn\'t use up the total', ok === 10 && door.pairAll.recent('*').length === 10)
    const d2 = new Door({ now: () => now })
    const v6 = (i) => '2001:db8:1:2::' + i.toString(16)
    let pauses = 0
    const res = []
    for (let i = 0; i < 31; i++) res.push(d2.pairFailed(v6(1 + Math.floor(i / 10)), () => pauses++))
    check('31 wrong tries from 3 addresses of one /64: 10 counted, the rest refused for that /64 alone, no pause', res.filter((x) => x === 'ok').length === 10 && res.slice(10).every((x) => x === 'address') && pauses === 0 && !d2.pairPaused())
    let told = 0
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 31; i++) d2.pairFailed('198.51.' + round + '.' + Math.floor(i / 10), (tell) => { if (tell) told++ })
      now += 16 * 60 * 1000
    }
    check('three pauses in 48 minutes: the owner is told once', told === 1, String(told))
    now += 61 * 60 * 1000
    for (let i = 0; i < 31; i++) d2.pairFailed('192.0.2.' + Math.floor(i / 10), (tell) => { if (tell) told++ })
    check('... not again after an hour (at most once a day, review hub2 note 3)', told === 1, String(told))
    now += 24 * 60 * 60 * 1000
    for (let i = 0; i < 31; i++) d2.pairFailed('192.0.3.' + Math.floor(i / 10), (tell) => { if (tell) told++ })
    check('... and again after a day', told === 2, String(told))
    {
      const { net48, LIMITS } = require('../src/door')
      const d4 = new Door({ now: () => now })
      const take = (addr, n) => { let ok = 0; for (let i = 0; i < n; i++) { const c = { destroy() {} }; if (d4.connect(addr, c)) { ok++; d4.closed(c) } } return ok }
      check('the /48 of a /64 key, none for IPv4', net48('2001:db8:1:2::/64') === '2001:db8:1::/48' && net48('192.0.2.1') === null)
      const per64 = [1, 2, 3, 4].map((i) => take('2001:db8:1:' + i + '::5', 40))
      check('four /64s of one /48: each still gets its 30 a minute (several phones behind one provider are not refused)', per64.every((x) => x === 30), per64.join(' '))
      check('... a fifth /64 of the same /48 gets none more this minute: 120 a minute for the /48', take('2001:db8:1:5::5', 10) === 0)
      check('... another /48 and IPv4 are not affected', take('2001:db8:2:1::5', 5) === 5 && take('192.0.2.9', 5) === 5)
      now += 61 * 1000
      check('... a minute later the /48 takes new connections again', take('2001:db8:1:5::5', 5) === 5)
      check('the default allowance is 120 a minute per /48, four times the 30 of one /64', LIMITS.newConnections48.max === 120 && LIMITS.newConnections.max === 30)
    }
    {
      const d5 = new Door({ now: () => now })
      const owner = { destroy() {} }
      check('N1-b: the owner\'s phone in 2001:db8:aa:1::/64 connects and signs in', d5.connect('2001:db8:aa:1::10', owner) && d5.signedIn(owner))
      let ok = 0
      for (const n of [2, 3, 4, 5]) for (let i = 0; i < 30; i++) { const c = { destroy() {} }; if (d5.connect('2001:db8:aa:' + n + '::' + (i + 1), c)) ok++; d5.closed(c) }
      check('... strangers in four other /64s of the same /48: still held to 120 a minute for the /48 (119 with the owner\'s first)', ok === 119, String(ok))
      check('... a sixth /64 of that /48 is still refused', !d5.connect('2001:db8:aa:6::1', { destroy() {} }))
      const next = []
      for (let i = 0; i < 5; i++) { const c = { destroy() {} }; next.push(d5.connect('2001:db8:aa:1::10', c)); d5.closed(c) }
      check('... the signed-in owner\'s next connections (a page load, a reconnect) are accepted', next.every(Boolean), next.join(' '))
      check('... and not counted towards the /48', d5.newConns48.recent('2001:db8:aa::/48').length === 120)
      check('... the owner\'s /64 still has its own limit of 30 a minute', (() => { let n = 0; for (let i = 0; i < 40; i++) { const c = { destroy() {} }; if (d5.connect('2001:db8:aa:1::11', c)) n++; d5.closed(c) } return n })() === 30 - 6)
      d5.closed(owner)
      check('... once the owner\'s phone has no signed-in connection, its /64 is held to the /48 again', !d5.connect('2001:db8:aa:1::10', { destroy() {} }))
    }
    const d3 = new Door({ now: () => now })
    const conn = (n) => ({ n, destroyed: false, destroy() { this.destroyed = true } })
    const signed = []
    for (let i = 0; i < 50; i++) { const c = conn(i); d3.connect('10.0.' + Math.floor(i / 8) + '.1', c); if (d3.signedIn(c)) signed.push(c) }
    check('at most 48 connections count as signed in (64 less the 16 for waiting ones)', signed.length === 48 && d3.waiting.size === 2 && d3.open === 50)
    for (let i = 0; i < 20; i++) d3.connect('10.9.' + i + '.1', conn(100 + i))
    check('... waiting ones fill only up to 16 with them, and signed-in ones are never closed for room', d3.waiting.size === 16 && d3.open === 64 && signed.every((c) => !c.destroyed))
  }

  {
    const app2 = createServer({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(tmp, 'play2'),
      devicesPath: path.join(tmp, 'd2.json'), statePath: path.join(tmp, 's2.json'), uploadsDir: path.join(tmp, 'uploads2'), push,
      sharing: { list: () => [], get: () => null, on: () => {}, stopAll: async () => {}, tailnetName: () => null } })
    const [{ port }] = await app2.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'e'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (x) => got.push(JSON.parse(String(x))))
    await new Promise((r) => ws.on('open', r))
    ws.send(JSON.stringify({ type: 'pairTicket', reqId: 7 }))
    const a = await until(() => got.find((m) => m.type === 'pairTicket'))
    check('pairTicket before the pipe is set up: ok:false with a sentence', !!a && a.ok === false && a.reqId === 7 && typeof a.error === 'string')
    check('acceptPipe before the pipe is set up: refused', app2.acceptPipe(new net.Socket(), { address: 'x', servername: HOST }) === false)
    ws.close()
    await app2.close()
    app2.hub.closeAll()
  }

  localWs.close()
  pipe.close()
  await app.close()
  app.hub.closeAll()
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
