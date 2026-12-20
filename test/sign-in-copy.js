const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const tls = require('tls')
const WebSocket = require('ws')
const { check, finish, until, sleep, makeCerts } = require('./pipe-helpers')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sign-in-copy-'))
const WEB = path.join(tmp, 'web')
fs.mkdirSync(path.join(WEB, 'assets'), { recursive: true })
fs.writeFileSync(path.join(WEB, 'index.html'), '<!doctype html><title>Awaydesk</title>')
fs.writeFileSync(path.join(WEB, 'pair.html'), '<!doctype html><title>Sign in</title>')
process.env.CLAUDE_HUB_WEB = WEB

const { createServer, protocolKey, capConnections } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Devices } = require('../src/devices')
const { PipeService, phoneHandler } = require('../src/pipe/service')
const { newLabel } = require('../src/pipe/identity')
const { addressKey } = require('../src/door')

const LINK = 'e'.repeat(64)
const HEX = (n) => crypto.randomBytes(n).toString('hex')
const sharing = { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null, cleanup: async () => {} }

async function makeHub(name, withPipe, doorLimits) {
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  const devices = new Devices(path.join(dir, 'devices.json'))
  const logged = []
  const pcid = 'pcidpcidpcidpcidpcid'
  const host = newLabel() + '.' + pcid + '.example.test'
  const app = createServer({ token: LINK, hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(dir, 'play'),
    devices, statePath: path.join(dir, 'state.json'), uploadsDir: path.join(dir, 'uploads'), pushPath: path.join(dir, 'push.json'), log: (s) => logged.push(s),
    localApps: { list: async () => [] }, pipeDir: null, sharing, pipeHost: withPipe ? host : undefined, doorLimits })
  const [{ port }] = await app.listen(['127.0.0.1'], 0)
  const [{ port: px }] = await app.listen(['127.0.0.1'], 0, { proxied: true })
  const h = { app, devices, logged, dir, port, px, host, closers: [() => app.close()] }
  if (withPipe) {
    const certs = makeCerts([{ name: 'pc', sans: ['DNS:*.' + pcid + '.example.test'] }])
    const svc = new PipeService({ dir: path.join(dir, 'pipe'), app: { acceptPipe: app.acceptPipe, admitPipe: app.admitPipe, setPipeHost: () => {} }, apps: app.pipeApps })
    svc.hosts = { name: host, address: host }
    svc.ctx = tls.createSecureContext({ key: certs.leaves.pc.key, cert: certs.leaves.pc.cert })
    const handler = phoneHandler(svc.handOff, svc.o.app)
    let n = 0
    const srv = net.createServer((sock) => { n++; handler(sock, Buffer.alloc(0), { address: h.address || '198.51.100.' + (1 + (n % 250)), port: 40000 + n, family: 'IPv4' }) })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    h.pipePort = srv.address().port
    h.ca = certs.ca
    h.closers.unshift(() => { srv.close(); svc.close(); certs.cleanup() })
  }
  h.close = async () => { for (const c of h.closers) await c() }
  return h
}

const request = (port, method, p, headers, body) => new Promise((resolve) => {
  const hd = Object.assign({ Host: '127.0.0.1:' + port }, headers || {})
  for (const k of Object.keys(hd)) if (hd[k] === undefined) delete hd[k]
  if (body != null) hd['Content-Length'] = Buffer.byteLength(body)
  const q = http.request({ host: '127.0.0.1', port, path: p, method, headers: hd, agent: false }, (res) => {
    let b = ''
    res.on('data', (d) => (b += d))
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }))
    res.on('error', (e) => resolve({ error: e.code || e.message }))
  })
  q.on('error', (e) => resolve({ error: e.code || e.message }))
  q.end(body)
})

const pipeRequest = (h, method, p, headers, body) => new Promise((resolve) => {
  const hd = Object.assign({ Host: h.host }, headers || {})
  if (body != null) hd['Content-Length'] = Buffer.byteLength(body)
  const q = http.request({ path: p, method, headers: hd, createConnection: () => tls.connect({ host: '127.0.0.1', port: h.pipePort, servername: h.host, ca: h.ca }) }, (res) => {
    let b = ''
    res.on('data', (d) => (b += d))
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }))
    res.on('error', (e) => resolve({ error: e.code || e.message }))
  })
  q.on('error', (e) => resolve({ error: e.code || e.message }))
  q.end(body)
})

const live = (url, protocols, headers, createConnection) => new Promise((resolve) => {
  const ws = new WebSocket(url, protocols || [], Object.assign({ headers: headers || {} }, createConnection ? { createConnection } : {}))
  const got = []
  ws.on('message', (d) => got.push(JSON.parse(String(d))))
  ws.on('open', () => resolve({ ws, got, protocol: ws.protocol }))
  ws.on('unexpected-response', (q, res) => { resolve({ error: res.statusCode, got }); ws.terminate() })
  ws.on('error', (e) => resolve({ error: e.code || e.message, got }))
})
const localLive = (h, port, protocols, headers, origin) => live('ws://127.0.0.1:' + port + '/ws', protocols, Object.assign({ Origin: origin || 'http://127.0.0.1:' + port }, headers || {}))
const pipeLive = (h, protocols, headers) => live('wss://' + h.host + '/ws', protocols, Object.assign({ Origin: 'https://' + h.host }, headers || {}),
  () => tls.connect({ host: '127.0.0.1', port: h.pipePort, servername: h.host, ca: h.ca }))
const hello = (s) => until(() => s.got && s.got.find((m) => m.type === 'hello'), 3000)
const keyed = (key) => ['awaydesk', 'awaydesk-key.' + key]
const setCookies = (r) => [].concat((r.headers && r.headers['set-cookie']) || [])
const json = (r) => { try { return JSON.parse(r.body) } catch { return null } }
async function takeKey(s) {
  s.ws.send(JSON.stringify({ type: 'signInKey' }))
  return until(() => s.got.find((m) => m.type === 'signInKey'), 3000)
}
const quiet = (h, ids) => !h.logged.some((l) => /[0-9a-f]{64}/.test(l) || ids.some((id) => l.includes(id)))

async function parts() {
  console.log('the copy as a WebSocket subprotocol: what counts as one')
  const k = HEX(32)
  check('exactly one awaydesk-key. value of 64 lower-case hex is the copy', protocolKey('awaydesk, awaydesk-key.' + k) === k && protocolKey('awaydesk-key.' + k + ',awaydesk') === k)
  check('none, two, upper case, too short or too long: no copy', protocolKey(undefined) === null && protocolKey('awaydesk') === null && protocolKey('awaydesk, awaydesk-key.' + k + ', awaydesk-key.' + k) === null &&
    protocolKey('awaydesk, awaydesk-key.' + k.toUpperCase()) === null && protocolKey('awaydesk, awaydesk-key.' + k.slice(1)) === null && protocolKey('awaydesk, awaydesk-key.' + k + '0') === null)
}

async function thisPcAndTailscale() {
  const h = await makeHub('local')
  try {
    const A = h.devices.add('Phone A')
    const B = h.devices.add('Phone B')
    const gone = h.devices.add('Old phone')
    h.devices.remove(gone.id)
    for (const [port, way] of [[h.port, 'local'], [h.px, 'tailnet']]) {
      console.log(way + ': the sign-in cookie, every value of it, and its header limit')
      const link = await request(port, 'GET', '/?t=' + LINK)
      const c = setCookies(link)[0] || ''
      check(way + ': the sign-in cookie now carries Priority=High' + (way === 'tailnet' ? ' (and Secure)' : ''),
        link.status === 302 && new RegExp('^hub=[0-9a-f]{64}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000' + (way === 'tailnet' ? '; Secure' : '') + '; Priority=High$').test(c), c.replace(/[0-9a-f]{64}/, '<token>'))
      const shadow = 'hub=' + HEX(32)
      let r = await request(port, 'GET', '/', { Cookie: shadow + '; hub=' + A.token })
      check(way + ': a cookie named hub a page set with a longer Path comes first: the real one behind it is still read (200)', r.status === 200, String(r.status))
      const s = await localLive(h, port, [], { Cookie: shadow + '; ' + shadow.replace(/=.*/, '=' + HEX(32)) + '; hub=' + A.token }, way === 'tailnet' ? 'https://127.0.0.1:' + port : undefined)
      check(way + ': ... and the live connection opens with it (hello, as the right device)', !s.error && (await hello(s)) && s.got[0].me === A.id, JSON.stringify(s.error))
      if (s.ws) s.ws.close()
      for (const n of [8, 12, 60, 63]) {
        const shadows = Array.from({ length: n }, () => 'hub=' + HEX(32)).join('; ')
        r = await request(port, 'GET', '/', { Cookie: shadows + '; hub=' + A.token })
        const res = await request(port, 'POST', '/resume', { Origin: way === 'tailnet' ? 'https://127.0.0.1:' + port : 'http://127.0.0.1:' + port, 'Content-Type': 'application/json', Cookie: shadows + '; hub=' + A.token }, JSON.stringify({ key: A.token }))
        check(way + ': ' + n + ' cookies named hub before the real one: still signed in (200), and /resume knows the cookie came (restored false)', r.status === 200 && res.status === 200 && json(res).restored === false, r.status + ' ' + res.status + ' ' + res.body)
      }
      r = await request(port, 'GET', '/', { Cookie: Array.from({ length: 64 }, () => 'hub=' + HEX(32)).join('; ') + '; hub=' + A.token })
      check(way + ': at most 64 values are tried (a 65th is not read)', r.status === 401, String(r.status))
      r = await request(port, 'GET', '/', { Cookie: 'hub=' + LINK + '; hub=' + A.token })
      check(way + ': the first value that signs in counts: the link\'s secret before a device\'s is the link (200)', r.status === 200)
      const viaLink = await localLive(h, port, [], { Cookie: 'hub=' + HEX(32) + '; hub=' + LINK + '; hub=' + A.token }, way === 'tailnet' ? 'https://127.0.0.1:' + port : undefined)
      check(way + ': ... and the live connection says so (signed in with the link, not the device after it)', !viaLink.error && (await hello(viaLink)) && viaLink.got[0].me === 'link', JSON.stringify(viaLink.error))
      if (viaLink.ws) viaLink.ws.close()
      const flood = Array.from({ length: 180 }, (_, i) => 'c' + i + '=' + 'x'.repeat(3900)).join('; ')
      r = await request(port, 'GET', '/', { Cookie: flood + '; hub=' + A.token })
      check(way + ': a 700 KB cookie header (a full jar of big cookies on the same host): the page is still served, signed in', flood.length > 700000 && r.status === 200, String(r.status || r.error))
      r = await request(port, 'GET', '/', { Cookie: 'x=' + 'y'.repeat(1024 * 1024 + 10) + '; hub=' + A.token })
      check(way + ': past 1 MB the request is still refused', r.status !== 200, String(r.status || r.error))
      check(way + ': nothing tidied on this way (the page\'s cookies are its own here)', !setCookies(await request(port, 'GET', '/via', { Cookie: 'a=1; hub=' + A.token })).length)

      console.log(way + ': the live connection with the copy')
      const origin = way === 'tailnet' ? 'https://127.0.0.1:' + port : undefined
      let w = await localLive(h, port, keyed(A.token), {}, origin)
      check(way + ': the copy alone (no cookie) opens it, the Hub picks the subprotocol awaydesk and never echoes the copy', !w.error && w.protocol === 'awaydesk', JSON.stringify([w.error, w.protocol]))
      let hi = await hello(w)
      check(way + ': ... signed in as that device, and hello says its cookie did not come (signInCookie false)', !!hi && hi.me === A.id && hi.signInCookie === false)
      let key = await takeKey(w)
      check(way + ': signInKey gives the device its own secret, for its page to keep', !!key && key.ok === true && key.device === A.id && key.key === A.token)
      w.ws.close()
      w = await localLive(h, port, keyed(A.token), { Cookie: 'hub=' + A.token }, origin)
      hi = await hello(w)
      check(way + ': with the copy and the same device\'s cookie: signInCookie true', !!hi && hi.me === A.id && hi.signInCookie === true)
      w.ws.close()
      w = await localLive(h, port, keyed(A.token), { Cookie: 'hub=' + B.token }, origin)
      hi = await hello(w)
      check(way + ': the copy wins over another device\'s cookie (signed in as the copy\'s device, signInCookie false)', !!hi && hi.me === A.id && hi.signInCookie === false)
      w.ws.close()
      w = await localLive(h, port, [], { Cookie: 'hub=' + A.token }, origin)
      check(way + ': without subprotocols it opens as before, with none picked', !w.error && w.protocol === '' && (await hello(w)).signInCookie === true)
      w.ws.close()
      for (const [what, k] of [['an unknown copy', HEX(32)], ['a removed device\'s copy', gone.token], ['the link\'s secret as a copy', LINK]]) {
        w = await localLive(h, port, keyed(k), {}, origin)
        check(way + ': ' + what + ' and no cookie: refused (403)', w.error === 403, JSON.stringify(w.error))
        w = await localLive(h, port, keyed(k), { Cookie: 'hub=' + B.token }, origin)
        hi = !w.error && await hello(w)
        check(way + ': ' + what + ' with a good cookie: the cookie is tried as before (signed in as its device)', !!hi && hi.me === B.id && hi.signInCookie === true)
        if (w.ws) w.ws.close()
      }
      w = await localLive(h, port, keyed(A.token), {}, way === 'tailnet' ? 'https://elsewhere.example' : 'http://127.0.0.1:1')
      check(way + ': the copy from another Origin: refused (403), as the cookie is', w.error === 403, JSON.stringify(w.error))
      w = await localLive(h, port, [], { Cookie: 'hub=' + LINK }, origin)
      key = !w.error && await takeKey(w)
      check(way + ': a connection signed in with the link\'s secret gets no copy', !!key && key.ok === false && !key.key)
      if (w.ws) w.ws.close()
      w = await localLive(h, port, [], { Cookie: 'hub=' + B.token + '; hub=' + A.token }, origin)
      hi = !w.error && await hello(w)
      key = hi && await takeKey(w)
      check(way + ': two devices\' cookies in one request (one was planted): signed in by the first, as before, but no copy is given, so the planted device never sticks', !!hi && hi.me === B.id && !!key && key.ok === false && !key.key)
      if (w.ws) w.ws.close()
      w = await localLive(h, port, [], { Cookie: 'hub=' + HEX(32) + '; hub=' + HEX(32) + '; hub=' + A.token }, origin)
      hi = !w.error && await hello(w)
      key = hi && await takeKey(w)
      check(way + ': cookies named hub that are no device\'s (a flood\'s) don\'t stop the page taking its own copy', !!hi && hi.me === A.id && !!key && key.ok === true && key.key === A.token)
      if (w.ws) w.ws.close()
      w = await localLive(h, port, [], { Cookie: 'hub=' + A.token + '; hub=' + A.token }, origin)
      key = !w.error && (await hello(w)) && await takeKey(w)
      check(way + ': the same device\'s cookie twice: the copy is given', !!key && key.ok === true && key.key === A.token)
      if (w.ws) w.ws.close()

      console.log(way + ': POST /resume puts the cookie back')
      const own = way === 'tailnet' ? 'https://127.0.0.1:' + port : 'http://127.0.0.1:' + port
      const post = (body, headers) => request(port, 'POST', '/resume', Object.assign({ Origin: own, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' }, headers || {}), body)
      r = await request(port, 'GET', '/resume', { Origin: own })
      check(way + ': GET is refused (405)', r.status === 405)
      const good = JSON.stringify({ key: A.token })
      check(way + ': no Origin, another Origin, Sec-Fetch-Site same-site or cross-site, or no JSON: refused (403), no cookie',
        (await Promise.all([post(good, { Origin: '' }), post(good, { Origin: 'http://127.0.0.1:1' }), post(good, { 'Sec-Fetch-Site': 'same-site' }), post(good, { 'Sec-Fetch-Site': 'cross-site' }), post(good, { 'Content-Type': 'text/plain' })]))
          .every((x) => x.status === 403 && !setCookies(x).length))
      for (const [what, body] of [['an unknown key', JSON.stringify({ key: HEX(32) })], ['the link\'s secret', JSON.stringify({ key: LINK })], ['a removed device\'s key', JSON.stringify({ key: gone.token })],
        ['a key in capitals', JSON.stringify({ key: A.token.toUpperCase() })], ['no key', '{}'], ['not JSON', 'key=' + A.token]]) {
        r = await post(body)
        check(way + ': ' + what + ': 403 { ok: false, reason: unknown }, no cookie', r.status === 403 && json(r) && json(r).reason === 'unknown' && !setCookies(r).length, String(r.status))
      }
      r = await post(good)
      const back = setCookies(r)
      check(way + ': a good key: 200 { ok, restored }, no-store, and the same secret set again as this way\'s cookie',
        r.status === 200 && json(r).ok === true && json(r).restored === true && r.headers['cache-control'] === 'no-store' && back.length === 1 && back[0] === 'hub=' + A.token + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000' + (way === 'tailnet' ? '; Secure' : '') + '; Priority=High',
        JSON.stringify([r.status, back.map((x) => x.replace(/[0-9a-f]{64}/, '<token>'))]))
      r = await post(good, { Cookie: 'hub=' + A.token })
      check(way + ': with its cookie still there: restored false', r.status === 200 && json(r).restored === false)
      r = await post(good, { 'Sec-Fetch-Site': undefined })
      check(way + ': a browser that sends no Sec-Fetch-Site (the Origin decides): 200', r.status === 200)
      check(way + ': the log says the cookie was put back, never the key nor the device', h.logged.some((l) => l === 'a device\'s sign-in cookie was put back (' + way + ')') && quiet(h, [A.id, B.id, gone.id]))
    }
    const backs = h.logged.filter((l) => /cookie was put back \(local\)/.test(l)).length
    const copies = h.logged.filter((l) => l === 'a device took its sign-in copy (local)').length
    check('each of those lines at most once a minute (put back) or a day (copy) per device', backs === 1 && copies === 1, backs + ' ' + copies)
    console.log('a removed device: its connections end, its copy signs nothing in')
    const w = await localLive(h, h.port, keyed(B.token), {})
    await hello(w)
    let closed = false
    w.ws.on('close', () => { closed = true })
    h.devices.remove(B.id)
    const r = await request(h.port, 'POST', '/resume', { Origin: 'http://127.0.0.1:' + h.port, 'Content-Type': 'application/json' }, JSON.stringify({ key: B.token }))
    check('the removed device\'s copy no longer puts a cookie back (403 unknown)', r.status === 403 && json(r).reason === 'unknown')
    const again = await localLive(h, h.port, keyed(B.token), {})
    check('... nor opens the live connection (403)', again.error === 403)
    w.ws.close()
    await until(() => closed, 2000)
  } finally { await h.close() }
}

const FILLER = Buffer.alloc(1000 * 1024, 'a')
const slowHeaders = (port, bytes) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1', () => {
    if (!bytes) { resolve(s); return }
    s.write('GET / HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nCookie: x=')
    s.write(FILLER.subarray(0, bytes), () => resolve(s))
  })
  s.on('error', () => resolve(s))
  s.on('close', () => { s.closedAt = Date.now() })
  s.resume()
})

async function slowClients() {
  console.log('this PC and Tailscale: what a slow client can hold (review 10 M1)')
  const h = await makeHub('slow', false, { headersMs: 1000, requestMs: 1500 })
  try {
    const A = h.devices.add('Phone A')
    for (const [port, way] of [[h.port, 'local'], [h.px, 'tailnet']]) {
      let t0 = Date.now()
      const one = await slowHeaders(port, 1000 * 1024)
      await until(() => one.closedAt, 5000)
      check(way + ': a request whose 1 MB of headers never ends is closed after the door\'s time for headers (1 s here), not Node\'s 60 s', !!one.closedAt && one.closedAt - t0 >= 900 && one.closedAt - t0 < 3500, String(one.closedAt && one.closedAt - t0))
      t0 = Date.now()
      const silent = await slowHeaders(port, 0)
      await until(() => silent.closedAt, 5000)
      check(way + ': ... and a connection that sends nothing at all, the same', !!silent.closedAt && silent.closedAt - t0 < 3500, String(silent.closedAt && silent.closedAt - t0))
    }

    let t0 = Date.now()
    const many = []
    for (let i = 0; i < 300; i += 50) many.push(...(await Promise.all(Array.from({ length: 50 }, () => slowHeaders(h.port, 1000 * 1024)))))
    await sleep(200)
    const held = many.filter((s) => !s.closedAt).length
    check('local: 300 connections each sending 1 MB of headers that never end: at most 256 are held at once (' + held + ')', held <= 256 && held >= 200, String(held))
    await until(() => many.every((s) => s.closedAt), 8000)
    const last = Math.max(...many.map((s) => s.closedAt || Infinity))
    check('local: ... all of them are closed within the headers time (and the second the check takes) after they were sent', Number.isFinite(last) && last - t0 < 6000, String(last - t0))
    const after = await request(h.port, 'GET', '/', { Cookie: 'hub=' + A.token })
    check('local: ... and the Hub answers again, signed in (200)', after.status === 200, String(after.status || after.error))

    t0 = Date.now()
    const body = await new Promise((resolve) => {
      const s = net.connect(h.port, '127.0.0.1', () => s.write('POST /pair HTTP/1.1\r\nHost: 127.0.0.1:' + h.port + '\r\nOrigin: http://127.0.0.1:' + h.port + '\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"code":'))
      s.on('error', () => {})
      s.on('close', () => resolve(Date.now() - t0))
    })
    check('local: a request whose body never ends is closed after the door\'s time for a whole request (1.5 s here)', body >= 1400 && body < 4000, String(body))
    const slowUpload = await new Promise((resolve) => {
      const q = http.request({ host: '127.0.0.1', port: h.port, path: '/upload?name=a.txt&type=text/plain', method: 'POST', agent: false,
        headers: { Host: '127.0.0.1:' + h.port, Origin: 'http://127.0.0.1:' + h.port, Cookie: 'hub=' + A.token, 'Content-Type': 'text/plain', 'Content-Length': 30 } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
      q.on('error', (e) => resolve(e.code || e.message))
      let n = 0
      const tick = setInterval(() => { q.write('0123456789'); if (++n === 3) { clearInterval(tick); q.end() } }, 1000)
    })
    check('local: ... but an upload that takes longer (3 s here) goes through (200)', slowUpload === 200, String(slowUpload))
  } finally { await h.close() }

  console.log('the cap on connections from one address')
  const plain = async (max, perAddress, counted) => {
    const srv = http.createServer((q, s) => s.end('ok'))
    const open = capConnections(srv, max, perAddress, counted)
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    return { srv, open, port: srv.address().port }
  }
  const connect = (port) => new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => resolve(s))
    s.on('error', () => resolve(s))
    s.on('close', () => { s.closedAt = Date.now() })
    s.resume()
  })
  let p = await plain(100, 3, () => true)
  let socks = []
  for (let i = 0; i < 4; i++) socks.push(await connect(p.port))
  await sleep(300)
  check('a 4th connection from an address that has 3 open (the cap 3 here, 32 for real) is closed at once; the 3 stay', !!socks[3].closedAt && socks.slice(0, 3).every((s) => !s.closedAt) && p.open.get('127.0.0.1') === 3)
  socks[0].destroy()
  await until(() => p.open.get('127.0.0.1') === 2, 2000)
  socks.push(await connect(p.port))
  await sleep(300)
  check('... once one of them ends, that address may open one again', !socks[4].closedAt && p.open.get('127.0.0.1') === 3)
  for (const s of socks) s.destroy()
  p.srv.close()
  p = await plain(5, 100, () => true)
  socks = []
  for (let i = 0; i < 6; i++) socks.push(await connect(p.port))
  await sleep(300)
  check('past the cap on all connections (5 here, 256 for real) a new one is closed at once', socks.filter((s) => s.closedAt).length === 1 && !!socks[5].closedAt)
  for (const s of socks) s.destroy()
  p.srv.close()
  p = await plain(256, 32)
  socks = []
  for (let i = 0; i < 40; i++) socks.push(await connect(p.port))
  await sleep(300)
  check('this PC\'s own address (127.0.0.1) has no cap of its own: every program of the PC and Tailscale\'s HTTPS come from it (40 stay open)', socks.every((s) => !s.closedAt) && p.open.size === 0)
  for (const s of socks) s.destroy()
  p.srv.close()
}

async function throughThePipe() {
  console.log('through the pipe: the copy, /resume and the door')
  const h = await makeHub('pipe', true)
  try {
    const A = h.devices.add('Phone A')
    const B = h.devices.add('Phone B')
    h.address = '203.0.113.9'
    let w = await pipeLive(h, keyed(A.token), {})
    let hi = !w.error && await hello(w)
    check('pipe: the copy alone opens the live connection (awaydesk picked), signed in as its device, signInCookie false', !!hi && w.protocol === 'awaydesk' && hi.me === A.id && hi.signInCookie === false, JSON.stringify(w.error))
    const key = await takeKey(w)
    check('pipe: signInKey gives the device its own secret', !!key && key.ok && key.device === A.id && key.key === A.token)
    w.ws.close()
    const flood = Array.from({ length: 180 }, (_, i) => 'c' + i + '=' + 'x'.repeat(3900)).join('; ')
    w = await pipeLive(h, keyed(A.token), { Cookie: flood })
    hi = !w.error && await hello(w)
    check('pipe: the copy with a full jar of other cookies and no sign-in cookie: opens', !!hi && hi.me === A.id)
    if (w.ws) w.ws.close()
    w = await pipeLive(h, keyed(A.token), { Cookie: '__Host-hub=' + B.token })
    hi = !w.error && await hello(w)
    check('pipe: the copy wins over another device\'s cookie', !!hi && hi.me === A.id && hi.signInCookie === false)
    if (w.ws) w.ws.close()
    w = await pipeLive(h, keyed(A.token), { Cookie: '__Host-hub=' + A.token })
    hi = !w.error && await hello(w)
    check('pipe: with its own cookie too: signInCookie true', !!hi && hi.signInCookie === true)
    if (w.ws) w.ws.close()
    const failedBefore = h.app.door.upgrades.recent(addressKey(h.address)).length
    for (const k of [HEX(32), LINK]) {
      w = await pipeLive(h, keyed(k), {})
      check('pipe: ' + (k === LINK ? 'the link\'s secret' : 'an unknown key') + ' as the copy, no cookie: refused (403)', w.error === 403, JSON.stringify(w.error))
    }
    check('pipe: ... and both counted as failed upgrades at the door', h.app.door.upgrades.recent(addressKey(h.address)).length === failedBefore + 2)

    const own = 'https://' + h.host
    const post = (body, headers) => pipeRequest(h, 'POST', '/resume', Object.assign({ Origin: own, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' }, headers || {}), body)
    let r = await post(JSON.stringify({ key: A.token }), { Cookie: 'big=' + 'x'.repeat(900) + '; small=1' })
    const lines = setCookies(r)
    check('pipe: a good key: 200, the other pages\' cookies tidied first, then __Host-hub set again (the same secret, the pipe\'s attributes)',
      r.status === 200 && json(r).restored === true && lines.length > 1 && lines.slice(0, -1).every((l) => /Max-Age=0; Secure$/.test(l)) && /^big=; /.test(lines[0]) &&
      lines[lines.length - 1] === '__Host-hub=' + A.token + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000; Priority=High',
      JSON.stringify(lines.map((l) => l.replace(/[0-9a-f]{64}/, '<token>'))))
    r = await post(JSON.stringify({ key: A.token }), { Origin: 'https://' + newLabel() + '.pcidpcidpcidpcidpcid.example.test' })
    check('pipe: from a shared page\'s Origin on the same site: 403', r.status === 403)
    r = await post(JSON.stringify({ key: A.token }), { 'Sec-Fetch-Site': 'same-site' })
    check('pipe: Sec-Fetch-Site same-site: 403', r.status === 403)
    h.address = '203.0.113.50'
    const answers = []
    for (let i = 0; i < 11; i++) answers.push((await post(JSON.stringify({ key: HEX(32) }))).status)
    check('pipe: 10 unknown keys from one address are refused (403), the 11th gets 429', answers.slice(0, 10).every((s) => s === 403) && answers[10] === 429, answers.join(','))
    r = await post(JSON.stringify({ key: A.token }))
    check('pipe: ... a good key from that address still goes through (it is never counted)', r.status === 200)
    const t = h.devices.newTicket()
    r = await pipeRequest(h, 'POST', '/pair', { Origin: own, 'Content-Type': 'application/json' }, JSON.stringify({ ticket: t.ticket }))
    check('pipe: ... and pairing from that address is untouched (a ticket signs in: 200)', r.status === 200)
    check('pipe: ... nor are the tickets to shared pages counted', h.app.door.ticketAddr.recent(addressKey(h.address)).length === 0 && h.app.door.pairAddr.recent(addressKey(h.address)).length === 0)
    h.address = '203.0.113.51'
    r = await post(JSON.stringify({ key: HEX(32) }))
    check('pipe: another address has its own count (403, not 429)', r.status === 403)
    check('pipe: no key, secret or device id in the log', quiet(h, [A.id, B.id]))
  } finally { await h.close() }
}

;(async () => {
  try {
    await parts()
    await thisPcAndTailscale()
    await slowClients()
    await throughThePipe()
  } catch (e) {
    check('the sign-in copy tests ran to the end', false, e && e.stack)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  finish()
})()
