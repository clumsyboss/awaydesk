const crypto = require('crypto')
const EventEmitter = require('events')
const fs = require('fs')
const https = require('https')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const tls = require('tls')
const { spawn, execFileSync } = require('child_process')
const { check, finish, sleep, until, fakeTimers, makeCerts, lookupLocal, relayDir } = require('./pipe-helpers')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pipe-apps-'))
const WEB = path.join(tmp, 'web')
fs.mkdirSync(path.join(WEB, 'assets'), { recursive: true })
fs.writeFileSync(path.join(WEB, 'index.html'), '<!doctype html><title>Awaydesk</title>')
fs.writeFileSync(path.join(WEB, 'pair.html'), '<!doctype html><title>Sign in</title>')
process.env.CLAUDE_HUB_WEB = WEB

const { PipeClient, APPS_WAIT_MS, RESEND_MS } = require('../src/pipe/client')
const { newIdentity, newLabel, labelHash, LABEL_RE } = require('../src/pipe/identity')
const { PipeApps, MAX_APPS, MAX_TICKETS, MAX_DEVICE_TICKETS, MAX_COOKIES, cookieValues } = require('../src/pipe-apps')
const { PipeService, phoneHandler } = require('../src/pipe/service')
const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Devices } = require('../src/devices')
const { Sharing, makeProxy, IDLE_MS, MAX_PIPE } = require('../src/sharing')
const WebSocket = require('ws')

const H = (c) => c.repeat(64)
const tick = () => new Promise((r) => setImmediate(r))

function fakeRelay(ready, all) {
  return class extends EventEmitter {
    constructor() { super(); this.readyState = 0; this.sent = []; all.push(this); setImmediate(() => { this.readyState = 1; this.emit('open') }) }
    send(s) {
      const m = JSON.parse(s)
      this.sent.push(m)
      const reply = (o) => setImmediate(() => this.emit('message', Buffer.from(JSON.stringify(o)), false))
      if (m.t === 'hello') reply({ t: 'challenge', nonce: 'n' })
      if (m.t === 'prove') reply(Object.assign({ t: 'ready', session: '0123456789abcdef', dataToken: 'a'.repeat(64), host: 'x' }, ready))
    }
    say(o) { this.emit('message', Buffer.from(JSON.stringify(o)), false) }
    ping() {}
    close(code) { if (this.readyState === 3) return; this.readyState = 3; setImmediate(() => this.emit('close', code || 1000)) }
    terminate() { this.close(1006) }
  }
}
const appsSent = (ws) => ws.sent.filter((m) => m.t === 'apps')

async function clientMessages() {
  console.log('the client: app label hashes to the relay')
  const timers = fakeTimers()
  const all = []
  const ready = { apps: 8 }
  const c = new PipeClient({ relay: 'wss://relay.example.test', identity: newIdentity(), labelHash: H('1'), WebSocket: fakeRelay(ready, all), noData: true, timers })
  const notices = []
  c.on('notice', (code) => notices.push(code))
  check('not signed in: the relay\'s limit is unknown (null)', c.appsLimit() === null)
  check('not signed in: a set is kept, not sent, and not confirmed', (await c.setApps([H('a')])) === false && c.appHashes[0] === H('a'))
  c.start()
  await until(() => c.state === 'online', 2000)
  const ws = all[0]
  check('ready.apps is read: this relay takes 8', c.appsLimit() === 8)
  check('after ready the present set goes to the relay at once, with an id', appsSent(ws).length === 1 && appsSent(ws)[0].hashes.length === 1 && appsSent(ws)[0].hashes[0] === H('a') && Number.isInteger(appsSent(ws)[0].id))
  let p = c.setApps([H('a'), H('b')])
  const m = appsSent(ws)[1]
  check('a new set is sent whole: { t: apps, id, hashes }', !!m && m.hashes.join() === [H('a'), H('b')].join() && m.id > appsSent(ws)[0].id && Object.keys(m).sort().join() === 'hashes,id,t')
  ws.say({ t: 'apps-ok', id: m.id, n: 2 })
  check('apps-ok with that id confirms it', (await p) === true)
  p = c.setApps([H('a')])
  const id3 = appsSent(ws)[2].id
  ws.say({ t: 'apps-ok', id: id3 - 1, n: 1 })
  await tick()
  let settled = false
  p.then(() => { settled = true })
  await tick()
  check('apps-ok for an earlier set does not confirm a later one', settled === false)
  const p2 = c.setApps([H('c')])
  ws.say({ t: 'apps-ok', id: appsSent(ws)[3].id, n: 1 })
  check('apps-ok for a later set confirms the earlier waits too', (await p) === true && (await p2) === true)
  p = c.setApps([H('d')])
  timers.advance(APPS_WAIT_MS - 1)
  await tick()
  settled = false
  p.then(() => { settled = true })
  await tick()
  check('no apps-ok: still waiting just before 5 seconds', settled === false)
  timers.advance(1)
  check('no apps-ok: the wait ends after 5 seconds, not confirmed', (await p) === false)
  const before = appsSent(ws).length
  timers.advance(19 * 1000)
  check('and nothing is sent again by itself (no retry loop)', appsSent(ws).length === before)
  p = c.setApps([H('e')])
  ws.say({ t: 'notice', code: 'limit-apps' })
  check('limit-apps: the wait ends at once, not confirmed', (await p) === false)
  check('limit-apps is passed up as a notice', notices.includes('limit-apps'))
  ws.say({ t: 'apps-ok', id: 'x', n: 1 })
  ws.say({ t: 'apps-ok', id: -1, n: 1 })
  check('an apps-ok with a wrong id is ignored', c.state === 'online')
  const n0 = ws.sent.length
  check('setLabel sends the label', c.setLabel(H('2')) === true)
  const after = ws.sent.slice(n0)
  check('and the present set right after it, in that order', after.length === 2 && after[0].t === 'label' && after[1].t === 'apps' && after[1].hashes.join() === H('e'))
  ws.close(1006)
  await until(() => c.state === 'retrying', 1000)
  timers.advance(6000)
  await until(() => c.state === 'online' && all.length === 2, 2000)
  check('after a reconnect the present set goes again after ready', appsSent(all[1]).length === 1 && appsSent(all[1])[0].hashes.join() === H('e'))
  c.once('ready', () => c.setLabel(H('3')))
  all[1].close(1006)
  await until(() => c.state === 'retrying', 1000)
  timers.advance(6000)
  await until(() => c.state === 'online' && all.length === 3, 2000)
  const third = all[2].sent.filter((x) => x.t === 'label' || x.t === 'apps').map((x) => x.t)
  check('a label sent as the session starts: label then the set, the set once', third.join() === 'label,apps', third.join())
  c.setApps([], { send: false })
  all[2].close(1006)
  await until(() => c.state === 'retrying', 1000)
  timers.advance(6000)
  await until(() => c.state === 'online' && all.length === 4, 2000)
  check('an empty set is not sent after ready', appsSent(all[3]).length === 0)
  c.stop()

  const old = []
  const c2 = new PipeClient({ relay: 'wss://relay.example.test', identity: newIdentity(), labelHash: H('1'), WebSocket: fakeRelay({}, old), noData: true, timers, appHashes: [H('a')] })
  c2.start()
  await until(() => c2.state === 'online', 2000)
  check('older relay: ready without apps reads as 0 (it can\'t)', c2.appsLimit() === 0)
  check('older relay: the present set is not sent after ready', appsSent(old[0]).length === 0)
  p = c2.setApps([H('b')])
  timers.advance(APPS_WAIT_MS)
  check('older relay: a set asked for anyway is not confirmed', (await p) === false)
  timers.advance(45 * 1000)
  check('older relay: never sent (apps is unknown to it), never retried, and still online', appsSent(old[0]).length === 0 && c2.state === 'online')
  c2.setLabel(H('4'))
  check('older relay: a label sends no set behind it', appsSent(old[0]).length === 0)
  c2.stop()

  const few = []
  const c3 = new PipeClient({ relay: 'wss://relay.example.test', identity: newIdentity(), labelHash: H('1'), WebSocket: fakeRelay({ apps: 2 }, few), noData: true, timers, appHashes: [H('a'), H('b'), H('c')] })
  const over = []
  c3.on('apps-over', (n) => over.push(n))
  c3.start()
  await until(() => c3.state === 'online', 2000)
  check('a relay that now takes 2, with 3 live: nothing over its limit is sent (a violation there), apps-over says 2', appsSent(few[0]).length === 0 && over.join() === '2')
  check('... a set over the limit asked for later is not sent either', (await c3.setApps([H('a'), H('b'), H('c')])) === false && appsSent(few[0]).length === 0)
  const p3 = c3.setApps([H('a'), H('b')])
  check('... the smaller set (the surplus stopped) goes at once', appsSent(few[0]).length === 1 && appsSent(few[0])[0].hashes.length === 2)
  few[0].say({ t: 'apps-ok', id: appsSent(few[0])[0].id, n: 2 })
  await p3
  timers.advance(RESEND_MS + 100)
  check('... and once confirmed, nothing is sent again', appsSent(few[0]).length === 1)
  c3.stop()
  const lost = []
  const c4 = new PipeClient({ relay: 'wss://relay.example.test', identity: newIdentity(), labelHash: H('1'), WebSocket: fakeRelay({ apps: 8 }, lost), noData: true, timers, appHashes: [H('a')] })
  c4.start()
  await until(() => c4.state === 'online', 2000)
  lost[0].say({ t: 'notice', code: 'limit-apps' })
  timers.advance(RESEND_MS - 100)
  const before4 = appsSent(lost[0]).length
  timers.advance(200)
  check('the resend after ready refused for its rate (limit-apps): tried once more after ' + RESEND_MS / 1000 + ' s', before4 === 1 && appsSent(lost[0]).length === 2)
  timers.advance(60 * 1000)
  check('... and only once', appsSent(lost[0]).length === 2)
  c4.stop()
}

function fakeClient(limit) {
  return {
    limit, sets: [], answer: true, hold: null,
    appsLimit() { return this.limit },
    setApps(h, o) {
      const send = !(o && o.send === false)
      this.sets.push({ h: h.slice(), send })
      if (!send) return Promise.resolve(false)
      if (this.hold === true) return new Promise((r) => { this.hold = r })
      return Promise.resolve(this.answer)
    },
  }
}

async function names() {
  console.log('the app names (src/pipe-apps.js)')
  const hubLabel = newLabel()
  const HUB = hubLabel + '.pcidpcidpcidpcidpcid.example.test'
  let hub = HUB
  const removed = []
  const fc = fakeClient(8)
  const apps = new PipeApps({ hubName: () => hub, onRemove: (n) => removed.push(n) })
  apps.client = () => fc
  const writes = []
  const spied = ['writeFileSync', 'writeFile', 'appendFileSync', 'appendFile', 'renameSync', 'rename', 'mkdirSync', 'createWriteStream', 'openSync']
  const real = {}
  for (const k of spied) { real[k] = fs[k]; fs[k] = function () { writes.push(k); return real[k].apply(this, arguments) } }
  try {
    const r = await apps.add()
    const label = r.name && r.name.split('.')[0]
    check('add: a new name under the same PC id and domain', r.ok === true && r.name.endsWith('.pcidpcidpcidpcidpcid.example.test') && r.name.split('.').length === HUB.split('.').length)
    check('add: its label is a fresh label like the Hub\'s own (26 characters a-z2-7), not the Hub\'s', LABEL_RE.test(label) && label !== hubLabel)
    check('add: the relay was sent the set with its label\'s hash, and it is live once confirmed', fc.sets.length === 1 && fc.sets[0].send && fc.sets[0].h.includes(labelHash(label)) && apps.has(r.name) && apps.list().join() === r.name)
    check('has: any case of the name; nothing else', apps.has(r.name.toUpperCase()) && !apps.has(HUB) && !apps.has('x' + r.name) && !apps.has(null))
    const seq = [hubLabel, newLabel()]
    const apps2 = new PipeApps({ hubName: () => HUB, newLabel: () => seq.shift() })
    apps2.client = () => fakeClient(8)
    const r2 = await apps2.add()
    check('a label equal to the Hub\'s is never used: another is made', r2.ok && r2.name.split('.')[0] !== hubLabel)
    fc.hold = true
    const waiting = apps.add()
    await tick()
    const pendingHash = fc.sets[fc.sets.length - 1].h.find((x) => x !== labelHash(label))
    check('while the relay has not confirmed, the new name is not live', apps.list().length === 1 && !!pendingHash)
    fc.hold(true)
    fc.hold = null
    const r3 = await waiting
    check('confirmed: live', r3.ok && apps.has(r3.name) && apps.list().length === 2)
    fc.answer = false
    const r4 = await apps.add()
    const last = fc.sets[fc.sets.length - 1]
    check('not confirmed: refused with unconfirmed, not live', r4.ok === false && r4.code === 'unconfirmed' && apps.list().length === 2)
    check('not confirmed: the present set without it, kept and not sent again', last.send === false && last.h.length === 2)
    fc.answer = true
    while (apps.list().length < MAX_APPS) await apps.add()
    const full = await apps.add()
    check('the limit of 8: a ninth is refused with full', MAX_APPS === 8 && apps.list().length === 8 && full.ok === false && full.code === 'full')
    const small = new PipeApps({ hubName: () => HUB })
    const sc = fakeClient(2)
    small.client = () => sc
    await small.add(); await small.add()
    check('a relay that takes fewer: its limit holds', (await small.add()).code === 'full' && small.list().length === 2)
    sc.limit = 0
    check('an older relay (ready.apps 0): old-relay', (await new PipeApps({ hubName: () => HUB }).add()).code === 'offline' && (await (() => { const x = new PipeApps({ hubName: () => HUB }); x.client = () => sc; return x.add() })()).code === 'old-relay')
    hub = null
    check('Remote access off: off', (await apps.add()).code === 'off')
    hub = HUB
    const one = apps.list()[0]
    const n = fc.sets.length
    check('remove: true for a live name', apps.remove(one) === true)
    check('remove: refused at once, its connections told to close, the relay sent the set without it', !apps.has(one) && removed.includes(one) && fc.sets.length === n + 1 && fc.sets[n].send && fc.sets[n].h.length === 7 && !fc.sets[n].h.includes(labelHash(one.split('.')[0])))
    check('remove: false for a name that is not there', apps.remove(one) === false && apps.remove('nope') === false)
    fc.hold = true
    const late = apps.add()
    await tick()
    removed.length = 0
    const left = apps.list()
    apps.forget()
    fc.hold(true)
    fc.hold = null
    const lr = await late
    check('forget: every name gone, each one\'s connections told to close', apps.list().length === 0 && left.every((x) => removed.includes(x)) && removed.length === 7)
    check('forget: the relay sent an empty set', fc.sets[fc.sets.length - 1].h.length === 0 && fc.sets[fc.sets.length - 1].send)
    check('forget: an add still waiting is not made live', lr.ok === false && lr.code === 'gone' && apps.list().length === 0)
    const k = fc.sets.length
    apps.forget()
    check('forget with nothing there sends nothing', fc.sets.length === k)
  } finally {
    for (const k of spied) fs[k] = real[k]
  }
  check('nothing about app names was written to disk', writes.length === 0, writes.join())

  const host = newLabel() + '.pcidpcidpcidpcidpcid.example.test'
  const app = createServer({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(tmp, 'play0'),
    devicesPath: path.join(tmp, 'devices0.json'), statePath: path.join(tmp, 'state0.json'), uploadsDir: path.join(tmp, 'uploads0'), pushPath: path.join(tmp, 'push0.json'), log: () => {},
    localApps: { list: async () => [] }, pipeHost: host + ':9466', pipeDir: null,
    sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null, cleanup: async () => {} } })
  const hc = fakeClient(8)
  app.pipeApps.client = () => hc
  const a1 = await app.pipeApps.add()
  check('in the Hub: names come under the pipe\'s own name, without its port', a1.ok && a1.name.endsWith(host.slice(host.indexOf('.'))) && !a1.name.includes(':'))
  app.setPipeHost(newLabel() + '.pcidpcidpcidpcidpcid.example.test:9466')
  check('in the Hub: a new address (reset) forgets every name', app.pipeApps.list().length === 0)
  await app.pipeApps.add()
  app.setPipeHost(null)
  check('in the Hub: Remote access off forgets every name', app.pipeApps.list().length === 0)
  check('in the Hub: with Remote access off nothing is added', (await app.pipeApps.add()).code === 'off')
  await app.close()
}

async function testApp() {
  const seen = []
  const srv = http.createServer({ maxHeaderSize: 64 * 1024 }, (req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    if (req.url === '/cookies') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Clear-Site-Data': '"cookies"', 'Set-Cookie': ['a=1; Domain=localhost; Path=/', 'b=2; Path=/; Secure; HttpOnly',
        'c=3; domain=.example.test; SameSite=Strict', '__Host-awaydesk-app=' + 'a'.repeat(64) + '; Secure; Path=/', '__Host-hub=' + 'b'.repeat(64) + '; Secure; Path=/'] })
      res.end('cookies')
      return
    }
    if (req.url === '/go') { res.writeHead(302, { Location: 'http://localhost:' + srv.address().port + '/there?x=1' }).end(); return }
    if (req.url === '/policy') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Security-Policy': "default-src 'self'; frame-ancestors *" }).end('policy'); return }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ app: 'test-app', url: req.url, headers: req.headers }))
  })
  srv.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, headers: req.headers, upgrade: true })
    if (req.url === '/no101') {
      socket.on('error', () => {})
      socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nno')
      socket.on('data', (d) => seen.push({ url: 'raw-after-no101', bytes: d.length }))
      socket.on('end', () => socket.destroy())
      return
    }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSet-Cookie: w=1; Domain=localhost\r\nSet-Cookie: __Host-awaydesk-app=' + 'c'.repeat(64) +
      '\r\nClear-Site-Data: "cookies"\r\n\r\n')
    socket.on('error', () => {})
    socket.pipe(socket)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  return { srv, port: srv.address().port, seen, close: () => new Promise((r) => { srv.close(() => r()); srv.closeAllConnections() }) }
}

function fakeSharing(appPort, origin) {
  const proxies = new Map()
  return { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null, cleanup: async () => {},
    pipeProxy: (name) => {
      if (!appPort) return null
      if (!proxies.has(name)) proxies.set(name, makeProxy({ host: '127.0.0.1', port: appPort }, () => {}, () => origin(name), () => true, null, true))
      return proxies.get(name)
    } }
}

async function pipeHub(name, opts) {
  const pcid = 'pcidpcidpcidpcidpcid'
  const host = newLabel() + '.' + pcid + '.example.test'
  const certs = makeCerts([{ name: 'pc', sans: ['DNS:*.' + pcid + '.example.test'] }])
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  const devices = new Devices(path.join(dir, 'devices.json'))
  const cookie = devices.add('Phone').token
  const logged = []
  const web = await testApp()
  const app = createServer(Object.assign({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(dir, 'play'),
    devices, statePath: path.join(dir, 'state.json'), uploadsDir: path.join(dir, 'uploads'), pushPath: path.join(dir, 'push.json'), log: (s) => logged.push(s),
    localApps: { list: async () => [] }, pipeHost: host, pipeDir: null,
    sharing: fakeSharing(web.port, (n) => 'https://' + n) }, (opts && opts.server) || {}))
  const svc = new PipeService({ dir: path.join(dir, 'pipe'), app: { acceptPipe: app.acceptPipe, admitPipe: app.admitPipe, setPipeHost: () => {} }, apps: app.pipeApps })
  svc.hosts = { name: host, address: host }
  svc.ctx = tls.createSecureContext({ key: certs.leaves.pc.key, cert: certs.leaves.pc.cert })
  const fc = fakeClient(8)
  app.pipeApps.client = () => fc
  let n = 0
  const handler = phoneHandler(svc.handOff, svc.o.app)
  const srv = net.createServer((sock) => { n++; handler(sock, Buffer.alloc(0), { address: '198.51.100.' + (1 + (n % 250)), port: 40000 + n, family: 'IPv4' }) })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  const phone = (servername, raw, o) => new Promise((resolve) => {
    const x = o || {}
    const s = tls.connect({ host: '127.0.0.1', port, servername, ca: certs.ca })
    const out = { secure: false, data: '', socket: s }
    let done = false
    const end = () => { if (done) return; done = true; out.status = Number((/^HTTP\/1\.1 (\d{3})/.exec(out.data) || [])[1]) || 0; s.destroy(); resolve(out) }
    s.on('secureConnect', () => { out.secure = true; if (x.open) x.open(s, out); if (raw) s.write(raw) })
    s.on('data', (d) => { out.data += d; if (x.head && out.data.includes('\r\n\r\n')) end() })
    s.on('error', (e) => { out.error = e.code || e.message })
    s.on('close', end)
    setTimeout(end, x.ms || 4000)
  })
  const request = (method, p, hostHeader, headers, body) => method + ' ' + p + ' HTTP/1.1\r\nHost: ' + hostHeader + '\r\nConnection: close\r\n' +
    Object.entries(headers || {}).map(([k, v]) => k + ': ' + v + '\r\n').join('') + (body != null ? 'Content-Length: ' + Buffer.byteLength(body) + '\r\n' : '') + '\r\n' + (body || '')
  const close = async () => { srv.close(); svc.close(); await app.close(); await web.close(); certs.cleanup() }
  return { app, host, cookie, devices, fc, phone, request, close, logged, svc, web, port, ca: certs.ca }
}

function hubSocket(host, port, ca, cookie, hostHeader) {
  return new Promise((resolve) => {
    const h = hostHeader || host
    const ws = new WebSocket('wss://' + h + '/ws', { createConnection: () => tls.connect({ host: '127.0.0.1', port, servername: host, ca }), headers: { Cookie: '__Host-hub=' + cookie, Origin: 'https://' + h } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    ws.on('open', () => resolve({ ws, got }))
    ws.on('unexpected-response', (q, res) => { resolve({ error: res.statusCode, got }); ws.terminate() })
    ws.on('error', (e) => resolve({ error: e.code || e.message, got }))
  })
}
let reqNo = 0
const ask = (sock, m) => { const reqId = 'q' + ++reqNo; sock.ws.send(JSON.stringify(Object.assign({ reqId }, m))); return until(() => sock.got.find((x) => x.reqId === reqId), 10000) }

function testApps(ports) {
  const la = { ports, pid: 21, started: 's1' }
  const one = (p) => (la.ports.includes(p) ? { port: p, host: '127.0.0.1', pid: la.pid, started: la.started, title: 'Test app', program: 'node', folder: null, url: 'http://localhost:' + p + '/' } : null)
  la.get = async (p) => one(p)
  la.fresh = async (p) => one(p)
  la.list = async () => la.ports.map(one)
  return la
}
const realSharing = (la, extra) => Object.assign({ sharing: undefined, localApps: la, shareMode: 'proxy', tailscaleAddresses: () => ['127.0.0.1'],
  identity: async () => ({ name: null, login: null, ips: new Set(['127.0.0.1']) }), tailscale: async () => { throw new Error('Tailscale is not asked in this test') } }, extra || {})

async function routing() {
  console.log('TLS and routing: the Hub\'s name and app names')
  const h = await pipeHub('route')
  try {
    const { app, host, phone, request, cookie } = h
    let r = await phone(host, request('GET', '/via', host))
    check('the Hub\'s own name: as before (200, via pipe, HSTS)', r.status === 200 && /"via":"pipe"/.test(r.data) && /strict-transport-security/i.test(r.data))
    r = await phone(newLabel() + '.pcidpcidpcidpcidpcid.example.test', request('GET', '/', 'x'))
    check('an unknown name: the TLS handshake is refused, nothing answered', !r.secure && r.data === '')
    const a = await app.pipeApps.add()
    const name = a.name
    r = await phone(name, request('GET', '/', name))
    check('a live app name: the same certificate answers it', r.secure)
    check('... and its request reaches the apps server: without the app cookie, the gate\'s 403 page', r.status === 403 && /Open this from Awaydesk/.test(r.data), r.data.slice(0, 200))
    check('... it names neither the app nor its label, sets no cookie, and nothing of the app is in it', !r.data.includes(name.split('.')[0]) && !/set-cookie/i.test(r.data) && !/test-app/.test(r.data))
    r = await phone(name, request('GET', '/anything?x=1', name, { Cookie: '__Host-hub=' + cookie }))
    check('a signed-in Hub cookie changes nothing there: 403', r.status === 403)
    r = await phone(name, request('POST', '/pair', name, { Origin: 'https://' + name, 'Content-Type': 'application/json' }, '{}'))
    check('the Hub\'s own routes are not there: POST /pair under an app name is 403 too', r.status === 403)
    r = await phone(name, request('GET', '/ws', name, { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: 'https://' + name, Cookie: '__Host-hub=' + cookie }).replace('Connection: close\r\n', ''))
    check('an upgrade under an app name is refused the same way (403)', r.status === 403, r.data.slice(0, 80))
    r = await phone(name, request('GET', '/', host))
    check('a Host that is the Hub\'s name on an app connection: dropped, nothing answered', r.secure && r.data === '')
    r = await phone(name, request('GET', '/', 'other.' + name))
    check('any other Host on an app connection: dropped, nothing answered', r.secure && r.data === '')
    r = await phone(host, request('GET', '/via', name))
    check('an app name as Host on the Hub\'s connection: dropped (as before)', r.secure && r.data === '')
    const opened = await new Promise((resolve) => { phone(name, null, { open: (s, out) => resolve(out), ms: 8000 }) })
    await until(() => app.door.open >= 1, 2000)
    check('an app connection is counted at the door, in the waiting pool', app.door.open >= 1 && app.door.waiting.size >= 1 && app.door.signed.size === 0, JSON.stringify({ open: app.door.open, waiting: app.door.waiting.size }))
    const second = await new Promise((resolve) => { phone(name, null, { open: (s, out) => resolve(out), ms: 8000 }) })
    const hubConn = await new Promise((resolve) => { phone(host, null, { open: (s, out) => resolve(out), ms: 8000 }) })
    app.pipeApps.remove(name)
    const closed = await until(() => opened.socket.destroyed && second.socket.destroyed, 3000)
    check('removing a name closes every connection open under it', !!closed)
    check('... and leaves the Hub\'s own connections alone', !hubConn.socket.destroyed)
    hubConn.socket.destroy()
    r = await phone(name, request('GET', '/', name))
    check('a removed name: the TLS handshake is refused', !r.secure)
    const b = await app.pipeApps.add()
    const held = await new Promise((resolve) => { phone(b.name, null, { open: (s, out) => resolve(out), ms: 4000 }) })
    await sleep(300)
    app.pipeApps.live.delete(b.name)
    held.socket.write(request('GET', '/', b.name))
    await until(() => held.data.includes('\r\n\r\n'), 3000)
    check('a name no longer live: 404, "This page isn\'t shared any more."', /^HTTP\/1\.1 404/.test(held.data) && /<h1>This page isn't shared any more\.<\/h1>/.test(held.data), held.data.slice(0, 80))
    held.socket.destroy()
    check('no app label in the Hub\'s log', !h.logged.some((l) => l.includes(name.split('.')[0]) || l.includes(b.name.split('.')[0])))
    await until(() => app.door.open === 0, 3000)
    check('every connection released at the door afterwards', app.door.open === 0, String(app.door.open))
  } finally { await h.close() }
}

async function hardening() {
  console.log('hardening of the Hub\'s own page and sign-in')
  const h = await pipeHub('hard')
  try {
    const { app, host, phone, request, cookie, devices } = h
    const hubCookie = '__Host-hub=' + cookie
    const sameSite = 'https://' + newLabel() + '.pcidpcidpcidpcidpcid.example.test'
    let r = await phone(host, request('GET', '/', host, { Cookie: hubCookie }))
    check('pipe: the Hub\'s page may not be framed (frame-ancestors \'none\', X-Frame-Options DENY)', r.status === 200 && /content-security-policy: [^\r]*frame-ancestors 'none'/i.test(r.data) && /\r\nx-frame-options: DENY\r\n/i.test(r.data))
    r = await phone(host, request('GET', '/', host))
    check('pipe: the sign-in page too', r.status === 401 && /frame-ancestors 'none'/.test(r.data) && /x-frame-options: DENY/i.test(r.data))
    const t = devices.newTicket()
    r = await phone(host, request('POST', '/pair', host, { Origin: 'https://' + host, 'Content-Type': 'application/json' }, JSON.stringify({ ticket: t.ticket })))
    const sc = (/\r\nset-cookie: ([^\r]*)/i.exec(r.data) || [])[1] || ''
    check('pipe: the sign-in cookie __Host-hub carries Priority=High', r.status === 200 && /^__Host-hub=[0-9a-f]{64}; Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=31536000; Priority=High$/.test(sc), sc.replace(/[0-9a-f]{64}/, '<token>'))
    const flood = Array.from({ length: 180 }, (_, i) => 'c' + i + '=' + 'x'.repeat(3900 + (i === 7 ? 50 : 0))).join('; ')
    r = await phone(host, request('GET', '/', host, { Cookie: '__Host-x=1; ' + flood + '; ' + hubCookie }), { ms: 8000 })
    check('a 700 KB cookie header: the Hub\'s page is still served, signed in (the limit is 1 MB)', flood.length > 700000 && r.status === 200 && /Awaydesk/.test(r.data), String(r.status))
    const tidy = headersOf(r.data, 'set-cookie')
    const domains = [host.split('.').slice(2).join('.'), host.split('.').slice(1).join('.')]
    check('... and its answer tells the browser to drop 90 of the other cookies, for the whole domain and the PC\'s parent name, the biggest first',
      tidy.length === 180 && tidy[0] === 'c7=; Domain=' + domains[0] + '; Path=/; Max-Age=0; Secure' && tidy[1] === 'c7=; Domain=' + domains[1] + '; Path=/; Max-Age=0; Secure' &&
      tidy.every((l) => /^c\d+=; Domain=[^;]+; Path=\/; Max-Age=0; Secure$/.test(l)), tidy.length + ' ' + (tidy[0] || ''))
    check('... never the Hub\'s own cookie nor a __Host- one', !tidy.some((l) => /^__Host-/i.test(l)))
    r = await phone(host, request('GET', '/via', host, { Cookie: 'a=1; badé=2; ' + hubCookie }))
    check('a name a header can\'t carry back is left alone; the others are tidied on every answer through the pipe', r.status === 200 && headersOf(r.data, 'set-cookie').length === 2 && /^a=; /.test(headersOf(r.data, 'set-cookie')[0]), headersOf(r.data, 'set-cookie').join('|'))
    r = await phone(host, request('GET', '/via', host, { Cookie: hubCookie }))
    check('only the Hub\'s own cookie: nothing to tidy, no Set-Cookie', r.status === 200 && headersOf(r.data, 'set-cookie').length === 0)
    r = await phone(host, request('GET', '/', host, { Cookie: flood }), { ms: 8000 })
    check('the same cookies without a sign-in: 401, and nothing is tidied', r.status === 401 && headersOf(r.data, 'set-cookie').length === 0, String(r.status))
    r = await phone(host, request('GET', '/assets/none.js', host, { Cookie: 'big=' + 'x'.repeat(900) + '; small=1; ' + hubCookie }))
    const inFolder = headersOf(r.data, 'set-cookie')
    check('an answer in /assets tidies for Path=/, /assets and /assets/, for both parent names, the biggest first',
      inFolder.length === 12 && inFolder.slice(0, 6).every((l) => /^big=; /.test(l)) && ['/', '/assets', '/assets/'].every((p) => domains.every((d) => inFolder.includes('big=; Domain=' + d + '; Path=' + p + '; Max-Age=0; Secure'))), inFolder.join(' | '))
    {
      const { tidyFor } = require('../src/server')
      const big = Array.from({ length: 120 }, (_, i) => 'n' + i + '=' + 'x'.repeat(3000)).join('; ')
      let lines = tidyFor(big, 'l.p.example.test', '/assets/a/b/c.js', '__Host-hub')
      check('tidying never takes more than 180 lines, whatever the path (90 names for /, fewer for deeper folders)', lines.length <= 180 && lines.length === 5 * 2 * Math.floor(180 / 10) &&
        tidyFor(big, 'l.p.example.test', '/', '__Host-hub').length === 180, String(lines.length))
      check('... two folders at most: /assets, /assets/, /assets/a, /assets/a/', ['/', '/assets', '/assets/', '/assets/a', '/assets/a/'].every((p) => lines.some((l) => l.endsWith('; Path=' + p + '; Max-Age=0; Secure'))) && !lines.some((l) => l.includes('/b')))
      check('... a folder a header could misread (a ; in it) stops the folders there', tidyFor('a=1', 'l.p.example.test', '/x;Domain=evil/y.js', 'k').every((l) => / Path=\/; /.test(l)))
      check('... and so does a folder longer than 64 characters, so a long address can\'t make the lines long', tidyFor('a=1', 'l.p.example.test', '/' + 'a'.repeat(65) + '/y.js', 'k').every((l) => / Path=\/; /.test(l)) &&
        tidyFor('a=1', 'l.p.example.test', '/' + 'a'.repeat(64) + '/y.js', 'k').length === 6)
      lines = tidyFor('a=1', 'l.p.hub.example.test', '/', 'k')
      check('with the service on a deeper domain, every parent name down to two labels (review 9, 2.5)', lines.join('|') === ['example.test', 'hub.example.test', 'p.hub.example.test'].map((d) => 'a=; Domain=' + d + '; Path=/; Max-Age=0; Secure').join('|'), lines.join('|'))
      check('... and nothing for a name with fewer than four labels', tidyFor('a=1', 'l.example.test', '/', 'k').length === 0)
      const many = Array.from({ length: 500 }, (_, i) => (i < 400 ? 'a' + i + '=1' : 'z' + i + '=' + 'x'.repeat(2000))).join('; ')
      check('only the first 400 parts of the header are read, so a header of many tiny names costs no more than a full jar', tidyFor(many, 'l.p.example.test', '/', 'k').every((l) => /^a\d+=/.test(l)))
      const t0 = Date.now()
      tidyFor(Array.from({ length: 200000 }, (_, i) => 'q' + i + '=').join(';'), 'l.p.example.test', '/', 'k')
      check('... 1 MB of 200,000 tiny names is read in a moment (' + (Date.now() - t0) + ' ms)', Date.now() - t0 < 100)
    }
    const a = await app.pipeApps.add()
    r = await phone(a.name, request('GET', '/', a.name, { Cookie: flood }), { ms: 8000 })
    check('... and the apps server reads it too (403, not 431), tidying nothing there (a page\'s own cookies come to its name)', r.status === 403 && headersOf(r.data, 'set-cookie').length === 0)
    r = await phone(host, request('GET', '/', host, { Cookie: 'x=' + 'y'.repeat(1024 * 1024 + 10) }), { ms: 8000 })
    check('past 1 MB the request is refused', r.status !== 200)
    const uuid = crypto.randomUUID()
    const hex = crypto.randomBytes(16).toString('hex')
    const gets = ['/uploads/' + uuid, '/snapshot/' + hex + '.png', '/file?path=' + encodeURIComponent(path.join(tmp, 'x.txt')), '/export/' + uuid, '/chat-image?chat=x&n=0', '/screen/' + hex + '.png', '/clip/' + hex + '.png']
    for (const p of gets) {
      for (const site of ['same-site', 'cross-site']) {
        r = await phone(host, request('GET', p, host, { Cookie: hubCookie, 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': 'no-cors' }))
        check('GET ' + p.split(/[?]/)[0].replace(/[0-9a-f-]{32,36}/, '<id>') + ' with Sec-Fetch-Site: ' + site + ' is refused (403)', r.status === 403, String(r.status))
      }
      if (/^\/(screen|clip)\//.test(p)) continue
      r = await phone(host, request('GET', p, host, { Cookie: hubCookie, 'Sec-Fetch-Site': 'same-origin' }))
      check('... and the same from the Hub\'s own page is not refused for that reason', r.status !== 403, String(r.status))
    }
    for (const p of ['/pair', '/upload?name=a.txt&type=text/plain']) {
      for (const origin of [sameSite, 'https://evil.example', null]) {
        const hd = { Cookie: hubCookie, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site' }
        if (origin) hd.Origin = origin
        r = await phone(host, request('POST', p, host, hd, '{}'))
        check('POST ' + p.split('?')[0] + ' with ' + (origin === sameSite ? 'an app\'s Origin on the same site' : origin ? 'another site\'s Origin' : 'no Origin') + ' is refused (403)', r.status === 403, String(r.status))
      }
    }
    const wsReq = (origin) => request('GET', '/ws', host, Object.assign({ Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Cookie: hubCookie }, origin ? { Origin: origin } : {})).replace('Connection: close\r\n', '')
    for (const origin of [sameSite, 'https://' + host.split('.').slice(1).join('.'), 'http://' + host, null]) {
      r = await phone(host, wsReq(origin), { head: true })
      check('the WebSocket with ' + (origin ? 'Origin ' + origin.replace(/[a-z2-7]{26}\./, '<label>.') : 'no Origin') + ' is refused (403)', r.status === 403, String(r.status))
    }
    r = await phone(host, wsReq('https://' + host), { head: true })
    check('the WebSocket from the Hub\'s own page still opens (101)', r.status === 101, String(r.status))
    r = await phone(host, request('GET', '/', host, { Cookie: hubCookie, 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate' }))
    check('/ (the page shell, no data in it) still opens, with the frame ban', r.status === 200 && /x-frame-options: DENY/i.test(r.data))
  } finally { await h.close() }

  const dir = path.join(tmp, 'local')
  const app = createServer({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(dir, 'play'),
    devicesPath: path.join(dir, 'devices.json'), statePath: path.join(dir, 'state.json'), uploadsDir: path.join(dir, 'uploads'), pushPath: path.join(dir, 'push.json'), log: () => {},
    localApps: { list: async () => [] }, pipeDir: null,
    sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null, cleanup: async () => {} } })
  try {
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const [{ port: px }] = await app.listen(['127.0.0.1'], 0, { proxied: true })
    const get = (p, pth, headers) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: p, path: pth, headers }, (res) => { res.resume(); res.on('end', () => resolve(res)) }).on('error', () => resolve(null)))
    for (const [p, cls] of [[port, 'local'], [px, 'tailnet']]) {
      const link = await get(p, '/?t=' + 'e'.repeat(64))
      const c = String(link.headers['set-cookie'] || '')
      check(cls + ': the sign-in cookie is hub as before, now with Priority=High', link.statusCode === 302 && /^hub=[0-9a-f]{64}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=31536000(; Secure)?; Priority=High$/.test(c))
      const page = await get(p, '/', { Cookie: c.split(';')[0] })
      check(cls + ': the page has the frame ban too', page.statusCode === 200 && /frame-ancestors 'none'/.test(page.headers['content-security-policy']) && page.headers['x-frame-options'] === 'DENY')
    }
  } finally { await app.close() }
}

const headerOf = (data, k) => (new RegExp('\\r\\n' + k + ': ([^\\r]*)', 'i').exec(data) || [])[1]
const headersOf = (data, k) => [...String(data.split('\r\n\r\n')[0]).matchAll(new RegExp('\\r\\n' + k + ': ([^\\r]*)', 'ig'))].map((m) => m[1])
const bodyOf = (data) => data.slice(data.indexOf('\r\n\r\n') + 4)

async function tickets() {
  console.log('tickets and app cookies (src/pipe-apps.js)')
  const HUB = newLabel() + '.pcidpcidpcidpcidpcid.example.test'
  let now = 1000000
  const apps = new PipeApps({ hubName: () => HUB, now: () => now })
  apps.client = () => fakeClient(8)
  const writes = []
  const spied = ['writeFileSync', 'writeFile', 'appendFileSync', 'appendFile', 'renameSync', 'rename', 'mkdirSync', 'createWriteStream', 'openSync']
  const real = {}
  for (const k of spied) { real[k] = fs[k]; fs[k] = function () { writes.push(k); return real[k].apply(this, arguments) } }
  try {
    const a = (await apps.add()).name
    const b = (await apps.add()).name
    const t = apps.ticket('dev1', 5173, a)
    check('a ticket is 32 random bytes as hex', /^[0-9a-f]{64}$/.test(t) && t !== apps.ticket('dev1', 5173, a))
    check('no ticket for a name that is not live, or without a device', apps.ticket('dev1', 5173, 'x.' + HUB) === null && apps.ticket('', 5173, a) === null)
    const got = apps.redeem(t, a)
    check('redeemed once: the device, port and name it was made for', !!got && got.device === 'dev1' && got.port === 5173 && got.name === a)
    check('single use: the same ticket again is refused', apps.redeem(t, a) === null)
    const t2 = apps.ticket('dev1', 5173, a)
    check('bound to its app name: refused on another (and spent by that try)', apps.redeem(t2, b) === null && apps.redeem(t2, a) === null)
    const t3 = apps.ticket('dev1', 5173, a)
    now += 60 * 1000
    check('60 seconds: a ticket that old is refused', apps.redeem(t3, a) === null)
    const t4 = apps.ticket('dev1', 5173, a)
    now += 59 * 1000
    check('... and one just under that still works', !!apps.redeem(t4, a))
    check('a made-up or malformed ticket is refused', apps.redeem('0'.repeat(64), a) === null && apps.redeem('x', a) === null && apps.redeem(null, a) === null)
    const many = []
    for (let i = 0; i < 33; i++) many.push(apps.ticket('d' + (i % 5), 5173, a))
    check('at most 32 live tickets: the oldest is dropped', MAX_TICKETS === 32 && apps.tickets.size === 32 && apps.redeem(many[0], a) === null && !!apps.redeem(many[1], a) && !!apps.redeem(many[32], a))
    apps.tickets.clear()
    const others = [apps.ticket('dev2', 5173, a), apps.ticket('dev3', 5173, a)]
    const own = []
    for (let i = 0; i < 20; i++) own.push(apps.ticket('dev1', 5173, a))
    check('at most 8 live tickets per device: one device asking 20 times drops only its own oldest, never another\'s', MAX_DEVICE_TICKETS === 8 && apps.redeem(own[11], a) === null && !!apps.redeem(own[12], a) && !!apps.redeem(own[19], a) && others.every((t) => !!apps.redeem(t, a)))
    const c = apps.cookie(got)
    check('an app cookie value is 32 random bytes as hex, valid for its name only', /^[0-9a-f]{64}$/.test(c) && !!apps.cookieFor(c, a) && apps.cookieFor(c, b) === null && apps.cookieFor('f'.repeat(64), a) === null)
    const cOther = apps.cookie({ device: 'dev9', port: 5173, name: b })
    const cs = []
    for (let i = 0; i < 17; i++) cs.push(apps.cookie({ device: 'dev1', port: 5173, name: b }))
    check('one live cookie per device and page: opening it again replaces the device\'s own, another device\'s stays', cs.slice(0, 16).every((x) => apps.cookieFor(x, b) === null) && !!apps.cookieFor(cs[16], b) && !!apps.cookieFor(cOther, b) && !!apps.cookieFor(c, a))
    for (let i = 0; i < 17; i++) cs[i] = apps.cookie({ device: 'dev' + (100 + i), port: 5173, name: b })
    check('at most 16 cookies per share: the oldest of that share is dropped, other shares keep theirs', MAX_COOKIES === 16 && apps.cookieFor(cs[0], b) === null && !!apps.cookieFor(cs[1], b) && !!apps.cookieFor(cs[16], b) && !!apps.cookieFor(c, a))
    const d2 = apps.cookie({ device: 'dev2', port: 5173, name: a })
    const td2 = apps.ticket('dev2', 5173, a)
    apps.forgetDevice('dev2')
    check('a removed device: its cookies and tickets are dropped, others stay', apps.cookieFor(d2, a) === null && apps.redeem(td2, a) === null && !!apps.cookieFor(c, a))
    const ta = apps.ticket('dev1', 5173, a)
    apps.remove(a)
    check('a share stopped (its name removed): its cookies and tickets are gone', apps.cookieFor(c, a) === null && apps.redeem(ta, a) === null && [...apps.cookies.values()].every((x) => x.name !== a) && !!apps.cookieFor(cs[16], b))
    const tb = apps.ticket('dev1', 5173, b)
    apps.forget()
    check('Remote access off or a new address: every ticket and cookie is gone', apps.tickets.size === 0 && apps.cookies.size === 0 && apps.redeem(tb, b) === null)
  } finally {
    for (const k of spied) fs[k] = real[k]
  }
  check('nothing about tickets or cookies was written to disk', writes.length === 0, writes.join())
  check('cookieValues reads exactly the name asked for, every value of it', cookieValues('a=1; __Host-hub=x; x__Host-hub=y; __Host-hub =z;__Host-hub=w', '__Host-hub').join() === 'x,z,w')
  const { Door } = require('../src/door')
  const door = new Door()
  let ok = 0
  for (let i = 0; i < 12; i++) if (door.ticketFailed('198.51.100.7')) ok++
  check('failed tickets: 10 per address in 10 minutes, then refused; pairing is not paused by them', ok === 10 && door.pausedUntil === 0 && door.pairFailed('198.51.100.8') === 'ok')
  check('... and they have a count of their own: pairing from that same address still answers as usual (not "address")', door.pairFailed('198.51.100.7') === 'ok')
  const door2 = new Door()
  for (let i = 0; i < 10; i++) door2.pairFailed('198.51.100.9')
  check('... nor do failed pairings use up the tickets\' count', door2.ticketFailed('198.51.100.9') === true)
}

async function gate() {
  console.log('the gate in front of an app, and the proxy behind it')
  const h = await pipeHub('gate', { server: { heartbeatMs: 200 } })
  try {
    const { app, phone, request, devices, web, host } = h
    const dev = devices.list()[0].id
    const a = (await app.pipeApps.add()).name
    const b = (await app.pipeApps.add()).name
    const label = a.split('.')[0]
    const enter = (name, k, to) => phone(name, request('GET', '/__awaydesk/enter?k=' + k + (to === undefined ? '' : '&to=' + encodeURIComponent(to)), name))
    const failedTries = []
    const tf0 = app.door.ticketFailed.bind(app.door)
    app.door.ticketFailed = (addr) => { failedTries.push(addr); return tf0(addr) }
    const k = app.pipeApps.ticket(dev, web.port, a)
    let r = await enter(a, k, '/echo?x=1')
    const sc = headerOf(r.data, 'set-cookie') || ''
    check('a valid ticket: 303 to the page asked for, on the app\'s own address', r.status === 303 && headerOf(r.data, 'location') === 'https://' + a + '/echo?x=1', r.data.split('\r\n')[0])
    check('... with the app cookie __Host-awaydesk-app (Secure; HttpOnly; SameSite=Lax; Path=/; Priority=High, no Max-Age)', /^__Host-awaydesk-app=[0-9a-f]{64}; Secure; HttpOnly; SameSite=Lax; Path=\/; Priority=High$/.test(sc), sc.replace(/[0-9a-f]{64}/, '<value>'))
    check('... and Referrer-Policy: no-referrer, Cache-Control: no-store, HSTS', headerOf(r.data, 'referrer-policy') === 'no-referrer' && headerOf(r.data, 'cache-control') === 'no-store' && !!headerOf(r.data, 'strict-transport-security'))
    check('... the app never saw the ticket\'s request', !web.seen.some((x) => /__awaydesk|k=/.test(x.url)))
    check('... and a valid ticket is not counted as a failed try', failedTries.length === 0)
    let appCookie = sc.split(';')[0]
    r = await enter(a, k, '/')
    check('the same ticket again: 403, "This link has been used or is too old" / "Open the page again from Awaydesk."', r.status === 403 &&
      bodyOf(r.data).includes('<title>This link has been used or is too old</title>') && bodyOf(r.data).includes('<h1>This link has been used or is too old</h1><p>Open the page again from Awaydesk.</p>'))
    check('... counted as a failed try at the door', failedTries.length === 1)
    check('... the page carries no name, no label, no app content, no script, and a strict content policy', !r.data.includes(label) && !r.data.includes(host.split('.')[0]) && !/<script|test-app|https?:\/\//i.test(bodyOf(r.data)) &&
      /^default-src 'none'; style-src 'sha256-[A-Za-z0-9+/=]+'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'$/.test(headerOf(r.data, 'content-security-policy') || '') &&
      headerOf(r.data, 'x-frame-options') === 'DENY' && /<meta name="color-scheme" content="light dark">/.test(r.data))
    const style = /<style>([^<]*)<\/style>/.exec(r.data)[1]
    check('... its one style is the one the content policy allows', (headerOf(r.data, 'content-security-policy') || '').includes(crypto.createHash('sha256').update(style).digest('base64')))
    r = await enter(b, app.pipeApps.ticket(dev, web.port, a), '/')
    check('a ticket for one app used on another: 403', r.status === 403 && /used or is too old/.test(r.data))
    const old = app.pipeApps.ticket(dev, web.port, a)
    const now0 = app.pipeApps.now
    app.pipeApps.now = () => Date.now() + 61000
    r = await enter(a, old, '/')
    app.pipeApps.now = now0
    check('a ticket older than 60 s: 403', r.status === 403 && /used or is too old/.test(r.data))
    for (const [to, want] of [['//evil.example/x', '/'], ['https://evil.example/', '/'], ['/\\evil.example', '/'], ['/\t/evil.example', '/'], ['/' + 'x'.repeat(2048), '/'], ['/ok?a=1#h', '/ok?a=1#h'], [undefined, '/']]) {
      r = await enter(a, app.pipeApps.ticket(dev, web.port, a), to)
      check('the redirect after a ticket, asked for ' + JSON.stringify(to === undefined ? null : to.slice(0, 20)) + ': goes to ' + want + ' on the app\'s address', r.status === 303 && headerOf(r.data, 'location') === 'https://' + a + want, headerOf(r.data, 'location'))
    }
    r = await phone(a, request('GET', '/echo', a, { Cookie: appCookie }))
    check('the device\'s earlier cookie for this page was replaced by its newest (403)', r.status === 403)
    appCookie = (headerOf((await enter(a, app.pipeApps.ticket(dev, web.port, a), '/')).data, 'set-cookie') || '').split(';')[0]
    r = await phone(a, request('GET', '/echo', a, { Cookie: 'mine=1; ' + appCookie + '; __Host-hub=' + h.cookie, Origin: 'https://' + a, Referer: 'https://' + a + '/page', 'Sec-Fetch-Site': 'same-origin' }))
    const jb = bodyOf(r.data)
    const seen = (() => { try { return JSON.parse(jb.slice(jb.indexOf('{'), jb.lastIndexOf('}') + 1)).headers || {} } catch { return {} } })()
    check('with the app cookie: the app\'s page comes through', r.status === 200 && /"app":"test-app"/.test(r.data), r.data.slice(0, 120))
    check('... the app is asked as localhost:<its port>', seen.host === 'localhost:' + web.port)
    check('... it gets its own cookie, never the app cookie or the Hub\'s', seen.cookie === 'mine=1')
    check('... Origin and Referer of the app\'s address are given back as its localhost address', seen.origin === 'http://localhost:' + web.port && seen.referer === 'http://localhost:' + web.port + '/page')
    check('... and HSTS is on the answer', !!headerOf(r.data, 'strict-transport-security'))
    r = await phone(a, request('GET', '/echo', a))
    check('no cookie: 403, "Open this from Awaydesk" / "This page is on your PC. To see it, open it from Awaydesk on a device you have signed in."', r.status === 403 &&
      bodyOf(r.data).includes('<h1>Open this from Awaydesk</h1><p>This page is on your PC. To see it, open it from Awaydesk on a device you have signed in.</p>') && !r.data.includes(label))
    r = await phone(b, request('GET', '/echo', b, { Cookie: appCookie }))
    check('the cookie of one app on another app\'s address: 403', r.status === 403 && /Open this from Awaydesk/.test(r.data))
    r = await phone(a, request('GET', '/echo', a, { Cookie: '__Host-awaydesk-app=' + '0'.repeat(64) }))
    check('a made-up cookie: 403', r.status === 403)
    const flood = Array.from({ length: 300 }, (_, i) => 'f' + i + '=' + 'x'.repeat(90)).join('; ')
    r = await phone(a, request('GET', '/echo', a, { Cookie: '__Host-awaydesk-app=' + '1'.repeat(64) + '; ' + flood + '; ' + appCookie }))
    check('the real app cookie after 300 others and a false one of the same name: still read', r.status === 200, String(r.status))
    r = await phone(h.host, request('GET', '/', h.host, { Cookie: '__Host-hub=' + '1'.repeat(64) + '; ' + flood + '; __Host-hub=' + h.cookie }))
    check('the Hub\'s own address: its cookie after 300 others and a false one of the same name: still signed in', r.status === 200 && /Awaydesk/.test(r.data), String(r.status))
    const n0 = web.seen.length
    for (const [site, mode, want] of [['same-site', 'no-cors', 403], ['same-site', 'cors', 403], ['cross-site', 'no-cors', 403], ['cross-site', 'navigate', 200], ['same-site', 'navigate', 200], ['same-origin', 'cors', 200], [null, null, 200]]) {
      const hd = { Cookie: appCookie }
      if (site) hd['Sec-Fetch-Site'] = site
      if (mode) hd['Sec-Fetch-Mode'] = mode
      r = await phone(a, request('GET', '/echo', a, hd))
      check('with the cookie, Sec-Fetch-Site ' + site + ' and Sec-Fetch-Mode ' + mode + ': ' + want, r.status === want, String(r.status))
    }
    check('... the refused ones never reached the app', web.seen.length - n0 === 4)
    const nav = { Cookie: appCookie, 'Sec-Fetch-Mode': 'navigate' }
    for (const [method, site, dest, want] of [['POST', 'same-site', 'document', 403], ['POST', 'cross-site', 'document', 403], ['HEAD', 'same-site', 'document', 200],
      ['GET', 'same-site', 'iframe', 403], ['GET', 'cross-site', 'frame', 403], ['GET', 'same-site', 'embed', 403], ['GET', 'same-site', 'object', 403],
      ['GET', 'same-origin', 'iframe', 200], ['POST', 'same-origin', 'document', 200], ['GET', 'none', 'document', 200], ['GET', null, 'iframe', 403]]) {
      const hd = Object.assign({}, nav, { 'Sec-Fetch-Dest': dest }, site ? { 'Sec-Fetch-Site': site } : {})
      r = await phone(a, request(method, '/echo', a, hd, method === 'POST' ? 'x=1' : null), method === 'HEAD' ? { head: true } : {})
      check(method + ' with Sec-Fetch-Site ' + site + ', Sec-Fetch-Dest ' + dest + ': ' + want, r.status === want, String(r.status))
    }
    const nOld = web.seen.length
    for (const [method, origin, site, want] of [['POST', 'https://' + b, null, 403], ['POST', 'https://evil.example', null, 403], ['POST', 'null', null, 403], ['PUT', 'https://' + b, null, 403],
      ['POST', 'https://' + a, null, 200], ['POST', null, null, 200], ['GET', 'https://' + b, null, 200], ['POST', 'null', 'same-origin', 200]]) {
      const hd = Object.assign({ Cookie: appCookie }, origin ? { Origin: origin } : {}, site ? { 'Sec-Fetch-Site': site } : {})
      r = await phone(a, request(method, '/echo', a, hd, method === 'GET' ? null : 'x=1'))
      check('no Sec-Fetch-Site' + (site ? ' but ' + site : '') + ', ' + method + ' with Origin ' + String(origin).replace(/[a-z2-7]{26}\./, '<label>.') + ': ' + want, r.status === want, String(r.status))
    }
    check('... the refused ones never reached the app', web.seen.length - nOld === 4, String(web.seen.length - nOld))
    r = await phone(a, request('GET', '/echo', a, { Cookie: appCookie }))
    check('a proxied answer carries Content-Security-Policy: frame-ancestors \'self\'', r.status === 200 && /\r\ncontent-security-policy: frame-ancestors 'self'\r\n/i.test(r.data))
    r = await phone(a, request('GET', '/policy', a, { Cookie: appCookie }))
    const policies = (r.data.split('\r\n\r\n')[0].match(/\r\ncontent-security-policy: [^\r]*/gi) || []).map((l) => l.slice(l.indexOf(':') + 2))
    check('... and an app\'s own policy is kept as it is, with that one beside it', r.status === 200 && policies.length === 2 && policies[0] === "default-src 'self'; frame-ancestors *" && policies[1] === "frame-ancestors 'self'", policies.join(' | '))
    const n2 = web.seen.length
    for (const p of ['https://' + a + '/__awaydesk/enter?k=1', 'http://localhost/x', '*', '/x/../__awaydesk/enter?k=1', '/x/%2e%2e/y', '/x/.%2E/y', '/x\\..\\y', '/x/%2E%2E%2Fy']) {
      r = await phone(a, request('GET', p, a, { Cookie: appCookie }))
      check('the request line ' + JSON.stringify(p.replace(a, '<name>')) + ': 400 before anything else (or dropped by the parser itself)', r.status === 400 || (p === '*' && r.status === 0), String(r.status))
    }
    check('... none of them reached the app', web.seen.length === n2)
    r = await phone(a, request('GET', '/a..b/..c', a, { Cookie: appCookie }))
    check('dots inside a name are not a `..` part: through to the app', r.status === 200)
    const up = (origin, cookie) => request('GET', '/sock', a, Object.assign({ Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' },
      cookie === false ? {} : { Cookie: appCookie }, origin ? { Origin: origin } : {})).replace('Connection: close\r\n', '')
    const echo = (raw) => phone(a, raw, { ms: 1500, open: (s, out) => { s.on('data', () => { if (!out.sent && out.data.includes('\r\n\r\n') && /^HTTP\/1\.1 101/.test(out.data)) { out.sent = true; s.write('ping-through') } }) } })
    for (const origin of ['https://' + b, 'https://' + h.host, 'http://' + a, 'https://evil.example']) {
      r = await phone(a, up(origin), { head: true })
      check('an upgrade with Origin ' + origin.replace(/[a-z2-7]{26}\./, '<label>.') + ': 403', r.status === 403, String(r.status))
    }
    r = await phone(a, up('https://' + a, false), { head: true })
    check('an upgrade without the cookie: 403', r.status === 403)
    r = await echo(up('https://' + a))
    check('an upgrade from the app\'s own page: 101, and the connection carries data both ways', r.status === 101 && bodyOf(r.data) === 'ping-through', JSON.stringify(r.data.slice(-40)))
    check('... the 101 answer has the app\'s cookie made host-only and Secure, the app cookie\'s name and Clear-Site-Data dropped', headersOf(r.data, 'set-cookie').join('|') === 'w=1; Secure' && !/clear-site-data/i.test(r.data), headersOf(r.data, 'set-cookie').join('|'))
    r = await echo(up(null))
    check('an upgrade without Origin (not a browser page): 101', r.status === 101)
    const n3 = web.seen.length
    r = await phone(a, up('https://' + a).replace('Upgrade: websocket', 'Upgrade: h2c'), { head: true })
    check('an upgrade to anything but websocket (h2c): 400, the app never asked', r.status === 400 && web.seen.length === n3, String(r.status))
    const again = 'GET /echo HTTP/1.1\r\nHost: localhost\r\nCookie: ' + appCookie + '\r\n\r\n'
    r = await phone(a, up('https://' + a).replace('/sock', '/no101'), { ms: 2500, open: (s, out) => { s.on('data', () => { if (!out.sent && /\r\n\r\nno$/.test(out.data)) { out.sent = true; s.write(again) } }) } })
    await sleep(300)
    check('an app that answers an upgrade with 200: the device gets that answer and then the end, never a tunnel', r.status === 200 && /\r\n\r\nno$/.test(r.data) && r.socket.destroyed, JSON.stringify(r.data.slice(-20)))
    check('... a request written after it never reaches the app, the device\'s cookie never with it', !web.seen.some((q) => q.url === 'raw-after-no101'), JSON.stringify(web.seen.slice(n3).map((q) => q.url)))
    r = await phone(a, request('GET', '/cookies', a, { Cookie: appCookie }))
    const set = headersOf(r.data, 'set-cookie')
    check('the app\'s cookies: Domain taken out, Secure added when missing, the rest as the app set it', set.join('|') === 'a=1; Path=/; Secure|b=2; Path=/; Secure; HttpOnly|c=3; SameSite=Strict; Secure', set.join('|'))
    check('... the app may not set the app cookie or the Hub\'s, nor send Clear-Site-Data', !set.some((x) => /^__Host-/i.test(x)) && !/clear-site-data/i.test(r.data))
    r = await phone(a, request('GET', '/go', a, { Cookie: appCookie }))
    check('a redirect to the app\'s own localhost address goes to its address on Remote access', r.status === 302 && headerOf(r.data, 'location') === 'https://' + a + '/there?x=1', headerOf(r.data, 'location'))
    const n1 = web.seen.length
    for (const p of ['/__awaydesk/other', '/__awaydesk/enter', '//__awaydesk/enter?k=1', '/%5F%5Fawaydesk/enter', '/__AWAYDESK/x']) {
      r = await phone(a, request('GET', p, a, { Cookie: appCookie }))
      check('GET ' + p + ' with the cookie: the Hub\'s, never the app\'s', r.status === 404 || r.status === 403, String(r.status))
    }
    r = await phone(a, request('POST', '/__awaydesk/enter?k=' + app.pipeApps.ticket(dev, web.port, a), a, { Cookie: appCookie }, ''))
    check('... nor a POST to the ticket\'s address', r.status === 404)
    check('... none of them reached the app', web.seen.length === n1)
    const other = devices.add('Tablet')
    const k2 = app.pipeApps.ticket(other.id, web.port, a)
    const sc2 = (headerOf((await enter(a, k2, '/')).data, 'set-cookie') || '').split(';')[0]
    r = await phone(a, request('GET', '/echo', a, { Cookie: sc2 }))
    check('a second device\'s cookie works', r.status === 200)
    const held = await new Promise((resolve) => { phone(a, up('https://' + a).replace(appCookie, sc2), { ms: 6000, open: (s, out) => setTimeout(() => resolve(out), 500) }) })
    check('... its upgrade is open', /^HTTP\/1\.1 101/.test(held.data) && !held.socket.destroyed)
    const kOther = app.pipeApps.ticket(other.id, web.port, a)
    devices.remove(other.id)
    r = await phone(a, request('GET', '/echo', a, { Cookie: sc2 }))
    check('the device removed: its cookie no longer opens the page (403)', r.status === 403)
    check('... its open connection to the page is closed', !!(await until(() => held.socket.destroyed, 3000)))
    r = await enter(a, kOther, '/')
    check('... and a ticket it had is refused', r.status === 403)
    r = await phone(a, request('GET', '/echo', a, { Cookie: appCookie }))
    check('... the first device\'s cookie still works', r.status === 200)
    const ka = app.pipeApps.ticket(dev, web.port, b)
    const scb = (headerOf((await enter(b, ka, '/')).data, 'set-cookie') || '').split(';')[0]
    app.pipeApps.remove(b)
    check('a share stopped: its cookies are forgotten', [...app.pipeApps.cookies.values()].every((x) => x.name !== b) && !app.pipeApps.cookieFor(scb.split('=')[1], b))
    app.setPipeHost(newLabel() + '.pcidpcidpcidpcidpcid.example.test')
    check('Remote access reset: every ticket and cookie forgotten', app.pipeApps.cookies.size === 0 && app.pipeApps.tickets.size === 0)
    check('no ticket, cookie or label in the Hub\'s log', !h.logged.some((l) => l.includes(label) || l.includes(appCookie.split('=')[1]) || l.includes(k)))
  } finally { await h.close() }
}

async function pipeWay() {
  console.log('Sharing: the way through Remote access (src/sharing.js)')
  const web = await testApp()
  const extra = [41001, 41002, 41003, 41004, 41005, 41006, 41007, 41008]
  const la = testApps([web.port].concat(extra))
  let debug = false
  let now = 5000000
  const logs = []
  const statePath = path.join(tmp, 'way', 'sharing.json')
  const sh = new Sharing({ apps: la, mode: 'proxy', addresses: () => ['127.0.0.1'], identity: async () => ({ name: null, login: null, ips: new Set(['127.0.0.1']) }),
    tailscale: async () => { throw new Error('no') }, isDebugger: async () => debug, statePath, now: () => now, log: (s) => logs.push(s), sweepMs: 3600000, guardMs: 0 })
  const port = web.port
  try {
    let e = await sh.share(port, { via: 'pipe' }).catch((x) => x)
    check('without the pipe set up: refused, marked not-now', e instanceof Error && e.pipeCode === 'not-now' && sh.pipeCount() === 0)
    const removed = []
    let answer = null
    let n = 0
    let adds = 0
    sh.usePipe({ add: async () => { adds++; return answer || { ok: true, name: 'app' + ++n + 'aaaaaaaaaaaaaaaaaaaaaa.pcidpcidpcidpcidpcid.example.test' } }, remove: (x) => removed.push(x), origin: (x) => 'https://' + x })
    let changes = 0
    sh.on('change', () => changes++)
    const writes = []
    const spied = ['writeFileSync', 'writeFile', 'appendFileSync', 'appendFile', 'renameSync', 'rename', 'mkdirSync', 'createWriteStream', 'openSync']
    const real = {}
    for (const k of spied) { real[k] = fs[k]; fs[k] = function () { writes.push(k); return real[k].apply(this, arguments) } }
    let r
    try { r = await sh.share(port, { via: 'pipe' }) } finally { for (const k of spied) fs[k] = real[k] }
    const name = r.name
    check('a share through Remote access: its app name (for the Hub), no tailnet address, pipe: true', typeof name === 'string' && r.phoneUrl === null && r.pipe === true && r.until === now + IDLE_MS && r.since === now)
    check('... nothing written down (no sharing.json), no Tailscale asked', writes.length === 0 && !fs.existsSync(statePath), writes.join())
    const srv = sh.pipeProxy(name)
    check('... its proxy listens nowhere: only the gate hands it requests', !!srv && srv.listening === false && sh.pipeProxy('other') === null && sh.pipeNameOf(port) === name)
    check('... get and list never carry the name', JSON.stringify(sh.get(port)) === JSON.stringify({ phoneUrl: null, since: now, until: now + IDLE_MS, pipe: true }) &&
      sh.list().length === 1 && sh.list()[0].port === port && !JSON.stringify(sh.list()).includes(name.split('.')[0]))
    check('... a change is told, and the log says the port, never the name', changes === 1 && logs.some((l) => l === 'sharing port ' + port + ' through Remote access') && !logs.some((l) => l.includes(name.split('.')[0])))
    now += 1000
    const again = await sh.share(port, { via: 'pipe' })
    check('shared again: the same name, no new one, used now', again.name === name && adds === 1 && again.until === now + IDLE_MS)
    const both = await sh.share(port)
    check('the tailnet way too: both ways on the one port', /^http:\/\/127\.0\.0\.1:\d+\/$/.test(both.phoneUrl) && both.pipe === true && sh.get(port).phoneUrl === both.phoneUrl && sh.list().length === 1)
    await sh.stop(port, 'test', 'pipe')
    check('stopping the pipe way alone: its name removed, the tailnet way stays, in exactly its old shape', removed.join() === name && sh.pipeProxy(name) === null &&
      Object.keys(sh.get(port)).join() === 'phoneUrl,since,until' && sh.get(port).phoneUrl === both.phoneUrl)
    const r2 = await sh.share(port, { via: 'pipe' })
    check('shared through Remote access again: a new name', r2.name !== name && adds === 2)
    await sh.stop(port, 'test', 'tailnet')
    check('stopping the tailnet way alone: the pipe way stays', sh.get(port).pipe === true && sh.get(port).phoneUrl === null && removed.length === 1)
    await sh.share(port)
    await sh.stop(port, 'stopped from the phone')
    check('stop: both ways', sh.get(port) === null && sh.list().length === 0 && removed.join() === name + ',' + r2.name && logs.includes('stopped sharing port ' + port + ' through Remote access (stopped from the phone)'))
    for (const [code, want] of [['old-relay', 'old-relay'], ['full', 'full'], ['unconfirmed', 'not-now'], ['offline', 'not-now'], ['off', 'not-now'], ['gone', 'not-now']]) {
      answer = { ok: false, code }
      e = await sh.share(port, { via: 'pipe' }).catch((x) => x)
      check('the names answer ' + code + ': refused, marked ' + want + ', nothing shared', e instanceof Error && e.pipeCode === want && sh.get(port) === null)
    }
    answer = null
    e = await sh.share(41009, { via: 'pipe' }).catch((x) => x)
    check('a port with no page on it: the usual sentence, no mark', e instanceof Error && !e.pipeCode && /Nothing on this PC is showing a web page on port 41009 now\./.test(e.message))
    debug = true
    e = await sh.share(port, { via: 'pipe' }).catch((x) => x)
    check('a debugger: the usual sentence, no mark, no name asked for', e instanceof Error && !e.pipeCode && /is a debugger/.test(e.message) && sh.pipeCount() === 0)
    debug = false
    const addsBefore = adds
    await Promise.all([port].concat(extra.slice(0, 7)).map((p) => sh.share(p, { via: 'pipe' })))
    e = await sh.share(extra[7], { via: 'pipe' }).catch((x) => x)
    check('at most 8 shares through Remote access: a ninth is refused, marked full, no name asked for', MAX_PIPE === 8 && sh.pipeCount() === 8 && e.pipeCode === 'full' && adds === addsBefore + 8)
    for (const p of extra.slice(0, 7)) await sh.stop(p, 'test')
    await sh.share(port)
    const pn = sh.pipeNameOf(port)
    now += IDLE_MS + 1
    await sh.share(port)
    const rm0 = removed.length
    await sh.sweep()
    check('unused for 2 hours: the pipe way stops, the tailnet way used since stays', sh.get(port) && !sh.get(port).pipe && removed.length === rm0 + 1 && removed[rm0] === pn &&
      logs.includes('stopped sharing port ' + port + ' through Remote access (unused for 2 hours)'))
    const r3 = await sh.share(port, { via: 'pipe' })
    const rm1 = removed.length
    sh.pipeGone(r3.name)
    check('a name forgotten from outside: its share is gone, the name not removed twice', sh.pipeNameOf(port) === null && removed.length === rm1 && sh.get(port).phoneUrl !== null)
    await sh.share(port, { via: 'pipe' })
    await sh.stopAll()
    check('the Hub stopping: every way of every share stopped', sh.list().length === 0 && sh.pipeCount() === 0)
    e = await sh.share(port, { via: 'pipe' }).catch((x) => x)
    check('... and nothing more is shared', e instanceof Error && /stopping/.test(e.message))
  } finally { sh.dispose(); await web.close() }
}

async function pipeRequests() {
  console.log('sharing through Remote access: the requests, and every way a share stops')
  const extra = [41011, 41012, 41013, 41014, 41015, 41016, 41017, 41018]
  const la = testApps(extra.slice())
  let debug = false
  const h = await pipeHub('requests', { server: realSharing(la, { isDebugger: async () => debug, sharingPath: path.join(tmp, 'requests-sharing.json') }) })
  la.ports.unshift(h.web.port)
  const { app, phone, request, web, fc } = h
  const port = web.port
  const sh = app.sharing
  sh.guardMs = 0
  const labels = []
  let w
  try {
    w = await hubSocket(h.host, h.port, h.ca, h.cookie)
    check('a signed-in device opens the Hub\'s WebSocket through Remote access', !!w.ws, String(w.error))
    let a = await ask(w, { type: 'localApps' })
    check('localApps through Remote access: the list', a.ok === true && a.apps.some((x) => x.port === port && x.shared === null), JSON.stringify(a).slice(0, 200))
    const sets0 = fc.sets.length
    a = await ask(w, { type: 'shareApp', port })
    const m = /^https:\/\/([a-z2-7]{26}\.pcidpcidpcidpcidpcid\.example\.test)\/__awaydesk\/enter\?k=([0-9a-f]{64})&to=%2F$/.exec(a.openUrl || '')
    const name = m && m[1]
    if (name) labels.push(name.split('.')[0])
    check('shareApp: { openUrl } the page\'s enter address with a fresh ticket, since, until, pipe: true', a.ok === true && !!m && a.pipe === true && typeof a.since === 'number' && a.until > Date.now() && a.phoneUrl === undefined, JSON.stringify(a).replace(/[0-9a-f]{64}/, '<k>'))
    check('... the relay was sent the new set and confirmed it first', fc.sets.length === sets0 + 1 && fc.sets[sets0].send === true && app.pipeApps.has(name))
    const pushed = await until(() => w.got.find((x) => x.type === 'sharing' && x.apps.some((y) => y.port === port)))
    check('the pushed sharing: { port, phoneUrl: null, since, until, pipe: true }, no name', !!pushed && JSON.stringify(Object.keys(pushed.apps[0]).sort()) === JSON.stringify(['phoneUrl', 'pipe', 'port', 'since', 'until']) && pushed.apps[0].phoneUrl === null && !JSON.stringify(pushed).includes(labels[0]))
    let r = await phone(name, request('GET', '/__awaydesk/enter?k=' + m[2] + '&to=%2F', name))
    const cookie = (headerOf(r.data, 'set-cookie') || '').split(';')[0]
    check('the enter address: 303 and the app cookie', r.status === 303 && /^__Host-awaydesk-app=[0-9a-f]{64}$/.test(cookie))
    r = await phone(name, request('GET', '/echo', name, { Cookie: cookie }))
    check('... then the app\'s own page, through the real Sharing\'s proxy', r.status === 200 && /"app":"test-app"/.test(r.data))
    a = await ask(w, { type: 'localApps' })
    const card = a.apps && a.apps.find((x) => x.port === port)
    check('localApps now says the page is shared through Remote access (no address in it)', !!card && card.shared && card.shared.pipe === true && card.shared.phoneUrl === null)
    a = await ask(w, { type: 'shareApp', port })
    check('shareApp again: the same name, a new ticket, the relay not asked again', a.ok && a.openUrl.startsWith('https://' + name + '/__awaydesk/enter?k=') && !a.openUrl.includes(m[2]) && fc.sets.length === sets0 + 1)
    a = await ask(w, { type: 'openLink', url: 'http://localhost:' + port + '/a/b?x=1' })
    const lm = /^https:\/\/([^/]+)\/__awaydesk\/enter\?k=([0-9a-f]{64})&to=(.*)$/.exec(a.phoneUrl || '')
    check('openLink to the shared page: its enter address with a fresh ticket and the link\'s path', a.ok && !!lm && lm[1] === name && decodeURIComponent(lm[3]) === '/a/b?x=1', JSON.stringify(a).replace(/[0-9a-f]{64}/, '<k>'))
    r = await phone(name, request('GET', '/__awaydesk/enter?k=' + lm[2] + '&to=' + lm[3], name))
    check('... which lands on that path', r.status === 303 && headerOf(r.data, 'location') === 'https://' + name + '/a/b?x=1')
    a = await ask(w, { type: 'openLink', url: 'http://localhost:' + extra[0] + '/' })
    check('openLink to a page not shared: the offer to share', a.ok && a.needsShare === true && a.port === extra[0])
    fc.limit = 0
    a = await ask(w, { type: 'shareApp', port: extra[0] })
    const OLD = 'Opening pages from this PC through Remote access needs an update of the Awaydesk (beta) service.'
    check('an old relay: shareApp answers "' + OLD + '", reason old-relay', a.ok === false && a.error === OLD && a.reason === 'old-relay' && sh.get(extra[0]) === null)
    a = await ask(w, { type: 'openLink', url: 'http://localhost:' + extra[0] + '/' })
    check('... openLink to a page not shared: the same', a.ok === false && a.error === OLD && a.reason === 'old-relay')
    a = await ask(w, { type: 'localApps' })
    check('... localApps still works', a.ok === true && a.apps.length === la.ports.length)
    fc.limit = 8
    fc.answer = false
    a = await ask(w, { type: 'shareApp', port: extra[0] })
    const NOW = 'The page couldn\'t be shared just now. Try again in a minute.'
    check('the relay does not confirm: "' + NOW + '", reason not-now, nothing shared', a.ok === false && a.error === NOW && a.reason === 'not-now' && sh.get(extra[0]) === null && !app.pipeApps.list().some((x) => x !== name))
    fc.answer = true
    for (const p of extra.slice(0, 7)) {
      a = await ask(w, { type: 'shareApp', port: p })
      if (a.ok) labels.push(new URL(a.openUrl).hostname.split('.')[0])
    }
    a = await ask(w, { type: 'shareApp', port: extra[7] })
    const FULL = 'Up to 8 pages can be shared through Remote access at once. Stop sharing one first.'
    check('8 shared: a ninth answers "' + FULL + '", reason full', sh.pipeCount() === 8 && a.ok === false && a.error === FULL && a.reason === 'full')
    a = await ask(w, { type: 'shareApp', port: extra[6] })
    check('... while one of the 8 shared again still works', a.ok === true)
    for (const p of extra.slice(0, 7)) await ask(w, { type: 'stopSharing', port: p })
    check('stopSharing: each stopped', sh.pipeCount() === 1)
    for (const p of extra.slice(0, 2)) await ask(w, { type: 'shareApp', port: p })
    const live3 = sh.pipeCount()
    sh.piped.get(port).last = Date.now() + 1000
    fc.limit = 2
    const sets1 = fc.sets.length
    app.pipeApps.over(2)
    await until(() => sh.pipeCount() === 2, 3000)
    check('the relay now takes 2 with 3 shared: the least recently used one stops, the relay gets the smaller set', live3 === 3 && sh.pipeCount() === 2 && !!sh.pipeNameOf(port) &&
      fc.sets.length > sets1 && fc.sets[fc.sets.length - 1].h.length === 2, live3 + ' ' + sh.pipeCount())
    a = await ask(w, { type: 'localApps' })
    check('... and the screen tells the truth: two shared through Remote access', a.ok && a.apps.filter((x) => x.shared && x.shared.pipe).length === 2)
    fc.limit = 0
    app.pipeApps.over(0)
    await until(() => sh.pipeCount() === 0, 3000)
    a = await ask(w, { type: 'openLink', url: 'http://localhost:' + port + '/' })
    check('the relay comes back as 0.2.0 (it takes none): every share through Remote access stops, and a link to one answers "' + OLD + '"', sh.pipeCount() === 0 && a.ok === false && a.error === OLD && a.reason === 'old-relay')
    a = await ask(w, { type: 'localApps' })
    check('... and the screen shows none shared', a.ok && !a.apps.some((x) => x.shared && x.shared.pipe))
    fc.limit = 8
    const openShare = async () => {
      const s = await ask(w, { type: 'shareApp', port })
      const u = new URL(s.openUrl)
      const n = u.hostname
      if (!labels.includes(n.split('.')[0])) labels.push(n.split('.')[0])
      const rr = await phone(n, request('GET', u.pathname + u.search, n))
      const c = (headerOf(rr.data, 'set-cookie') || '').split(';')[0]
      const up = request('GET', '/sock', n, { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: 'https://' + n, Cookie: c }).replace('Connection: close\r\n', '')
      const held = await new Promise((resolve) => { phone(n, up, { ms: 8000, open: (sk, out) => setTimeout(() => resolve(out), 400) }) })
      return { name: n, cookie: c, held }
    }
    const ended = async (what, s, extraOk) => {
      const closed = await until(() => s.held.socket.destroyed, 3000)
      check(what + ': the upgrade open under the name is closed', /^HTTP\/1\.1 101/.test(s.held.data) && !!closed)
      check(what + ': its cookie is forgotten and the name is no longer live', !app.pipeApps.cookieFor(s.cookie.split('=')[1], s.name) && !app.pipeApps.has(s.name) && sh.pipeNameOf(port) === null && (extraOk === undefined || extraOk))
      const rr = await phone(s.name, request('GET', '/echo', s.name, { Cookie: s.cookie }))
      check(what + ': the name is refused at once', !rr.secure && rr.data === '')
    }
    let s = await openShare()
    const seen = w.got.length
    a = await ask(w, { type: 'stopSharing', port })
    await ended('stopSharing', s, a.ok === true && !!(await until(() => w.got.slice(seen).find((x) => x.type === 'sharing' && !x.apps.some((y) => y.port === port)))))
    s = await openShare()
    const now0 = sh.now
    sh.now = () => Date.now() + IDLE_MS + 1000
    await sh.sweep()
    sh.now = now0
    await ended('unused for 2 hours', s, h.logged.includes('stopped sharing port ' + port + ' through Remote access (unused for 2 hours)'))
    s = await openShare()
    la.pid = 22
    r = await phone(s.name, request('GET', '/echo', s.name, { Cookie: s.cookie }))
    check('the app changed: the next request answers so (502)', r.status === 502 && /Another program is using this port now/.test(r.data))
    await ended('the app changed', s)
    la.pid = 21
    s = await openShare()
    debug = true
    r = await phone(s.name, request('GET', '/echo', s.name, { Cookie: s.cookie }))
    check('the app turned out to be a debugger: the next request answers so (502)', r.status === 502 && /This port is a debugger now/.test(r.data))
    await ended('a debugger', s)
    debug = false
    s = await openShare()
    await sh.share(port)
    check('shared both ways', sh.get(port).pipe === true && !!sh.get(port).phoneUrl)
    const ws2 = w
    app.setPipeHost(newLabel() + '.pcidpcidpcidpcidpcid.example.test')
    await ended('the address reset', s, app.pipeApps.cookies.size === 0 && app.pipeApps.tickets.size === 0 && !!sh.get(port).phoneUrl && !sh.get(port).pipe)
    check('... the devices through Remote access are dropped too', !!(await until(() => ws2.ws.readyState === WebSocket.CLOSED, 3000)))
    await sh.share(port, { via: 'pipe' })
    check('a share made under the new address', !!sh.pipeNameOf(port))
    app.setPipeHost(null)
    check('Remote access off: every share through it forgotten, the tailnet way stays', sh.pipeCount() === 0 && app.pipeApps.list().length === 0 && !!sh.get(port).phoneUrl)
    await sh.stop(port, 'test')
    const logText = h.logged.join('\n')
    check('no label, ticket or cookie in the Hub\'s log', labels.length >= 6 && !labels.some((l) => logText.includes(l)) && !/[0-9a-f]{64}/.test(logText))
    check('no label in any sharing broadcast or hello', !w.got.filter((x) => x.type === 'sharing' || x.type === 'hello').some((x) => labels.some((l) => JSON.stringify(x).includes(l))))
  } catch (e) {
    check('the requests through Remote access ran to the end', false, e && e.stack)
  } finally {
    if (w && w.ws) w.ws.terminate()
    await h.close()
  }
}

async function realRelay() {
  console.log('against the real relay')
  let dir0
  try { dir0 = relayDir({ apps: true }) } catch (e) { check('a relay is there', false, e.message); return }
  const version = JSON.parse(fs.readFileSync(path.join(dir0, 'package.json'), 'utf8')).version
  const [maj, min] = version.split('.').map(Number)
  if (maj === 0 && min < 3) {
    console.log('  (the relay found is ' + version + ', which cannot take app labels: point HUB_TEST_APPS_RELAY_DIR at 0.3.0 or later for this part)')
    return
  }
  const RELAY_PORT = 9466
  const DOMAIN = 'pipe.test'
  const RELAY = 'wss://relay.' + DOMAIN + ':' + RELAY_PORT
  const { ensureIdentity } = require('../src/pipe/identity')
  const issuer = require('../src/pipe/issuer')
  const { writeConfig, writeText, writeState, files } = require('../src/pipe/service')
  const dir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe')
  const { identity } = ensureIdentity(dir)
  const pcid = identity.pcid
  const tlsKey = await issuer.newKey()
  const certs = makeCerts([{ name: 'relay', sans: ['DNS:relay.' + DOMAIN] }, { name: 'pc1', sans: ['DNS:*.' + pcid + '.' + DOMAIN], key: tlsKey }])
  const relayCfg = path.join(tmp, 'relay.json')
  let relayProc = null
  let app = null
  let w = null
  let web = null
  const cli = (args) => execFileSync(process.execPath, [path.join(dir0, 'src', 'cli.js'), ...args, '--config', relayCfg], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    fs.writeFileSync(relayCfg, JSON.stringify({
      domain: DOMAIN, stateDir: path.join(tmp, 'relay-state'), adminSocket: '\\\\.\\pipe\\hub-pipe-apps-' + crypto.randomBytes(6).toString('hex'),
      listen: { host: '127.0.0.1', port: RELAY_PORT, httpPort: 0 }, publicPort: RELAY_PORT,
      tls: { certFile: certs.leaves.relay.certFile, keyFile: certs.leaves.relay.keyFile },
    }))
    const enrol = cli(['enrol']).trim()
    relayProc = spawn(process.execPath, [path.join(dir0, 'src', 'cli.js'), 'run', '--config', relayCfg], { stdio: ['ignore', 'ignore', 'ignore'] })
    const up = await until(() => new Promise((resolve) => {
      const q = https.get({ host: '127.0.0.1', port: RELAY_PORT, path: '/v1/health', servername: 'relay.' + DOMAIN, ca: certs.ca, headers: { Host: 'relay.' + DOMAIN }, agent: false }, (res) => { res.resume(); resolve(res.statusCode === 200) })
      q.on('error', () => resolve(false))
    }), 15000)
    check('the relay (' + version + ') is up', !!up)
    const label = newLabel()
    writeText(files(dir).key, tlsKey)
    writeText(files(dir).cert, certs.leaves.pc1.cert)
    const info = issuer.certInfo(certs.leaves.pc1.cert)
    writeState(dir, { certs: [{ serial: info.serial, sha256: info.sha256, notAfter: info.notAfter }] })
    writeConfig(dir, { enabled: true, domain: DOMAIN, relay: RELAY, relayHost: 'relay.' + DOMAIN, label, acme: { directory: 'https://127.0.0.1:9459/dir' }, dns: { provider: 'cloudflare', zoneId: 'test' } })
    const first = new PipeClient({ relay: RELAY, identity, labelHash: labelHash(label), enrol, ca: certs.ca, lookup: lookupLocal, onPhone: (s) => s.destroy(), noData: true })
    first.start()
    check('enrolled with the relay', !!(await until(() => first.state === 'online', 8000)))
    first.stop({ bye: true })
    await until(() => first.state === 'off', 3000)
    const logged = []
    web = await testApp()
    const devicesPath = path.join(tmp, 'devices-r.json')
    const device = new Devices(devicesPath).add('Phone')
    app = createServer(Object.assign({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(tmp, 'play-r'),
      devicesPath, statePath: path.join(tmp, 'state-r.json'), uploadsDir: path.join(tmp, 'uploads-r'), pushPath: path.join(tmp, 'push-r.json'),
      log: (s) => logged.push(s), pipeDir: dir, pipeServices: { ca: certs.ca, lookup: lookupLocal, search: async () => [], watchFirstMs: 3600 * 1000 } },
    realSharing(testApps([web.port]), { isDebugger: async () => false, tailscaleAddresses: () => [], sharingPath: path.join(tmp, 'sharing-r.json') })))
    await app.listen(['127.0.0.1'], 0)
    check('the Hub signs in', !!(await until(() => app.pipe.status().state === 'on', 10000)))
    check('the relay says it takes app labels (ready.apps)', app.pipeApps.relayLimit() >= 8)
    let admitted = 0
    const admit0 = app.pipe.o.app.admitPipe
    app.pipe.o.app.admitPipe = (s, a) => { admitted++; return admit0(s, a) }
    const name = label + '.' + pcid + '.' + DOMAIN
    const phone = (servername, host, p) => new Promise((resolve) => {
      const q = https.request({ host: '127.0.0.1', port: RELAY_PORT, path: p || '/', method: 'GET', servername, ca: certs.ca, headers: { Host: host }, agent: false }, (res) => {
        let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, body: b }))
      })
      q.on('error', (e) => resolve({ error: e.code || e.message }))
      q.end()
    })
    const fetchVia = (servername, p, headers) => new Promise((resolve) => {
      const q = https.request({ host: '127.0.0.1', port: RELAY_PORT, path: p, method: 'GET', servername, ca: certs.ca, headers: Object.assign({ Host: servername + ':' + RELAY_PORT }, headers || {}), agent: false }, (res) => {
        let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }))
      })
      q.on('error', (e) => resolve({ error: e.code || e.message }))
      q.end()
    })
    w = await hubSocket(name, RELAY_PORT, certs.ca, device.token, name + ':' + RELAY_PORT)
    check('a signed-in device opens the Hub\'s WebSocket through the relay', !!w.ws, String(w.error))
    const shared = await ask(w, { type: 'shareApp', port: web.port })
    const u = new URL(shared && shared.openUrl ? shared.openUrl : 'https://none.invalid/')
    const a = { ok: !!(shared && shared.ok), name: u.hostname }
    check('shareApp through the relay: the enter address with a ticket, once the relay confirmed the name', a.ok && LABEL_RE.test(a.name.split('.')[0]) && u.port === String(RELAY_PORT) &&
      u.pathname === '/__awaydesk/enter' && app.pipeApps.has(a.name), JSON.stringify(shared && { ok: shared.ok, error: shared.error, reason: shared.reason }))
    let r = await fetchVia(a.name, u.pathname + u.search)
    const appCookie = String((r.headers && r.headers['set-cookie']) || '').split(';')[0]
    check('through the relay, the ticket: 303 to the page and the app cookie', r.status === 303 && r.headers.location === 'https://' + a.name + ':' + RELAY_PORT + '/' && /^__Host-awaydesk-app=[0-9a-f]{64}$/.test(appCookie), String(r.status || r.error))
    r = await fetchVia(a.name, '/echo', { Cookie: appCookie })
    check('... then with the cookie: the app\'s own page', r.status === 200 && /"app":"test-app"/.test(r.body), String(r.status || r.error))
    const echoed = await new Promise((resolve) => {
      const sk = tls.connect({ host: '127.0.0.1', port: RELAY_PORT, servername: a.name, ca: certs.ca })
      let data = ''
      let sent = false
      const done = () => { sk.destroy(); resolve(data) }
      sk.on('secureConnect', () => sk.write('GET /sock HTTP/1.1\r\nHost: ' + a.name + ':' + RELAY_PORT + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\nOrigin: https://' + a.name + ':' + RELAY_PORT + '\r\nCookie: ' + appCookie + '\r\n\r\n'))
      sk.on('data', (d) => {
        data += d
        if (!sent && /^HTTP\/1\.1 101/.test(data) && data.includes('\r\n\r\n')) { sent = true; sk.write('ping-through') }
        if (data.endsWith('ping-through')) done()
      })
      sk.on('error', () => {})
      sk.on('close', () => resolve(data))
      setTimeout(done, 5000)
    })
    check('... and a WebSocket-like upgrade through the relay echoes both ways', /^HTTP\/1\.1 101/.test(echoed) && bodyOf(echoed) === 'ping-through', JSON.stringify(echoed.slice(0, 40)))
    const stopped = await ask(w, { type: 'stopSharing', port: web.port })
    check('stopSharing through the relay', !!stopped && stopped.ok === true && !app.pipeApps.has(a.name) && app.sharing.get(web.port) === null)
    await sleep(500)
    const before0 = admitted
    r = await fetchVia(a.name, '/echo', { Cookie: appCookie })
    check('after stopping, the relay refuses the name (nothing reaches this PC)', !!r.error && admitted === before0, JSON.stringify(r).slice(0, 120))
    r = await phone(name, name + ':' + RELAY_PORT, '/via')
    check('the Hub\'s own name still works beside it', r.status === 200 && /pipe/.test(r.body))
    const before = admitted
    const stranger = newLabel() + '.' + pcid + '.' + DOMAIN
    r = await phone(stranger, stranger + ':' + RELAY_PORT)
    check('a label the Hub never added: the relay refuses it (nothing reaches this PC)', !!r.error && admitted === before, JSON.stringify(r) + ' ' + (admitted - before))
    const b = await app.pipeApps.add()
    r = await phone(b.name, b.name + ':' + RELAY_PORT)
    check('a live name with no share behind it: let through, the gate answers 404 "This page isn\'t shared any more."', b.ok && r.status === 404 && /isn't shared any more/.test(r.body || ''), JSON.stringify(r).slice(0, 200))
    app.pipe.resetAddress()
    check('a new address forgets every app name', app.pipeApps.list().length === 0)
    await sleep(500)
    const admitted2 = admitted
    r = await phone(b.name, b.name + ':' + RELAY_PORT)
    check('after the reset the old app name is refused by the relay too', !!r.error && admitted === admitted2, JSON.stringify(r))
    check('no app label in the Hub\'s log', !logged.some((l) => l.includes(a.name.split('.')[0]) || l.includes(b.name.split('.')[0])))
    app.pipe.o.app.admitPipe = admit0
  } catch (e) {
    check('the run against the real relay went to the end', false, e && e.stack)
  } finally {
    if (w && w.ws) w.ws.terminate()
    if (app) await app.close()
    if (web) await web.close()
    await new Promise((r) => { if (!relayProc || relayProc.exitCode !== null) return r(); relayProc.once('exit', r); relayProc.kill() })
    certs.cleanup()
  }
}

async function hubAlone() {
  const h = await pipeHub('alone')
  const dev = h.devices.list()[0].id
  const a = (await h.app.pipeApps.add()).name
  const sh = h.app.sharing
  const lookup = sh.pipeProxy
  let throwing = false
  sh.pipeProxy = (n) => { if (throwing) throw new Error('made to fail by the test'); return lookup(n) }
  process.on('message', (m) => {
    if (m.t === 'ticket') process.send({ t: 'ticket', k: h.app.pipeApps.ticket(dev, h.web.port, a) })
    else if (m.t === 'throw') { throwing = m.on; process.send({ t: 'throw' }) } else if (m.t === 'stop') h.close().then(() => process.exit(0), () => process.exit(0))
  })
  process.send({ t: 'up', port: h.port, ca: String(h.ca), host: h.host, name: a, cookie: h.cookie, tmp })
}

async function alone(fn) {
  const { fork } = require('child_process')
  const child = fork(__filename, ['hub-alone'], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let err = ''
  child.stderr.on('data', (d) => { err += d })
  let exitCode = null
  child.on('exit', (c) => { exitCode = c === null ? 'signal' : c })
  child.on('error', () => {})
  const msgs = []
  child.on('message', (m) => msgs.push(m))
  const up = await until(() => msgs.find((m) => m.t === 'up') || exitCode !== null, 20000)
  if (!up || exitCode !== null) { child.kill(); return { alive: false, error: 'the Hub alone did not start ' + (/ERR_[A-Z_]+/.exec(err) || [''])[0] } }
  const ask = async (m) => { const n = msgs.length; if (exitCode !== null || !child.connected) return {}; child.send(m, () => {}); const got = await until(() => msgs.slice(n).find((x) => x.t === m.t), 5000); return got }
  const phone = (servername, raw) => new Promise((resolve) => {
    const s = tls.connect({ host: '127.0.0.1', port: up.port, servername, ca: up.ca })
    const out = { data: '' }
    let done = false
    const end = () => { if (done) return; done = true; out.status = Number((/^HTTP\/1\.1 (\d{3})/.exec(out.data) || [])[1]) || 0; s.destroy(); resolve(out) }
    s.on('secureConnect', () => s.write(raw))
    s.on('data', (d) => { out.data += d })
    s.on('error', (e) => { out.error = e.code || e.message })
    s.on('close', end)
    setTimeout(end, 3000)
  })
  const request = (method, p, hostHeader, headers) => method + ' ' + p + ' HTTP/1.1\r\nHost: ' + hostHeader + '\r\nConnection: close\r\n' +
    Object.entries(headers || {}).map(([k, v]) => k + ': ' + v + '\r\n').join('') + '\r\n'
  let out
  try { out = await fn({ phone, request, ask, host: up.host, name: up.name, cookie: up.cookie }) } catch (e) { out = { failed: e && e.message } }
  await sleep(300)
  const alive = exitCode === null
  const why = alive ? '' : 'ended with ' + exitCode + ' ' + ([...new Set(err.match(/ERR_[A-Z_]+/g) || [])].join(' ') || (/^\w*Error[^\n]{0,60}/m.exec(err) || [''])[0])
  if (alive) { child.send({ t: 'stop' }, () => {}); await until(() => exitCode !== null, 5000) }
  if (exitCode === null) child.kill()
  fs.rmSync(up.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  return Object.assign({ alive, why }, out)
}

async function crash() {
  console.log('nothing a device sends can end the Hub (a Hub alone in a process of its own)')
  const enterWith = (to) => alone(async (x) => {
    const k = (await x.ask({ t: 'ticket' })).k
    const r = await x.phone(x.name, x.request('GET', '/__awaydesk/enter?k=' + k + '&to=' + to, x.name))
    return { status: r.status, location: headerOf(r.data, 'location') || '', name: x.name, after: (await x.phone(x.host, x.request('GET', '/via', x.host))).status }
  })
  for (const [to, want] of [['%2F%C4%80', '/'], ['%2Fcaf%C3%A9', '/'], ['%2F%E2%80%A8x', '/'], ['%2Fok%3Fa%3D1', '/ok?a=1']]) {
    const r = await enterWith(to)
    check('a good ticket with to=' + to + ': the Hub is still running and still answers', r.alive && r.after === 200, r.why || r.failed || String(r.after))
    check('... the redirect goes to ' + want + ' on the app\'s own address', r.status === 303 && r.location === 'https://' + r.name + want, r.status + ' ' + JSON.stringify(String(r.location).replace(r.name || '-', '<name>')))
  }
  for (const p of ['//', '//a%20b', '//[']) {
    let r = await alone(async (x) => ({ status: (await x.phone(x.host, x.request('GET', p, x.host))).status, after: (await x.phone(x.host, x.request('GET', '/via', x.host))).status }))
    check('GET ' + p + ' on the Hub\'s own name: the Hub is still running and still answers', r.alive && r.after === 200, r.why || r.failed || String(r.after))
    r = await alone(async (x) => ({ status: (await x.phone(x.host, x.request('GET', p, x.host, { Upgrade: 'websocket', Connection: 'Upgrade', Origin: 'https://' + x.host }).replace('Connection: close\r\n', ''))).status,
      after: (await x.phone(x.host, x.request('GET', '/via', x.host))).status }))
    check('an upgrade to ' + p + ' on the Hub\'s own name: the Hub is still running and still answers', r.alive && r.after === 200, r.why || r.failed || String(r.after))
  }
  const r = await alone(async (x) => {
    await x.ask({ t: 'throw', on: true })
    const one = await x.phone(x.name, x.request('GET', '/', x.name))
    const two = await x.phone(x.name, x.request('GET', '/sock', x.name, { Upgrade: 'websocket', Connection: 'Upgrade' }).replace('Connection: close\r\n', ''))
    await x.ask({ t: 'throw', on: false })
    return { one: one.status, two: two.status, after: (await x.phone(x.host, x.request('GET', '/via', x.host))).status, third: (await x.phone(x.name, x.request('GET', '/', x.name))).status }
  })
  check('a fault inside the gate, for a request and for an upgrade: each ends its own connection only, the Hub keeps running', r.alive && r.one === 0 && r.two === 0 && r.after === 200 && r.third === 403, r.why || r.failed || [r.one, r.two, r.after, r.third].join())
}

async function main() {
  try {
    await crash()
    await clientMessages()
    await names()
    await routing()
    await hardening()
    await tickets()
    await gate()
    await pipeWay()
    await pipeRequests()
    await realRelay()
  } catch (e) {
    check('the app-name tests ran to the end', false, e && e.stack)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  finish()
}
if (process.argv[2] === 'hub-alone') hubAlone().catch(() => process.exit(3))
else main()
