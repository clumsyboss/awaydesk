const crypto = require('crypto')
const fs = require('fs')
const https = require('https')
const os = require('os')
const path = require('path')
const { spawn, execFileSync } = require('child_process')
const WebSocket = require('ws')
const { check, counts, finish, until, sleep, makeCerts, lookupLocal, relayDir } = require('./pipe-helpers')

const RELAY_DIR = relayDir()
const RELAY_PORT = 9441
const HUB_PORT = 9442
const DOMAIN = 'pipe.test'
const RELAY = 'wss://relay.' + DOMAIN + ':' + RELAY_PORT
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pipe-path-'))
const WEB = path.join(tmp, 'web')
fs.mkdirSync(path.join(WEB, 'assets'), { recursive: true })
fs.writeFileSync(path.join(WEB, 'index.html'), '<!doctype html><title>Awaydesk</title>')
fs.writeFileSync(path.join(WEB, 'pair.html'), '<!doctype html><title>Sign in</title>')
fs.writeFileSync(path.join(WEB, 'manifest.webmanifest'), '{}')
process.env.CLAUDE_HUB_WEB = WEB

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { ensureIdentity, newLabel, labelHash } = require('../src/pipe/identity')
const net = require('net')
const tls = require('tls')
const { PipeClient, decodeStart, START_LEN } = require('../src/pipe/client')
const { Push } = require('../src/push')
const issuer = require('../src/pipe/issuer')
const { writeConfig, writeText, writeState, files, readConfig } = require('../src/pipe/service')

let relayProc = null
const relayCfg = path.join(tmp, 'relay.json')
function relayCli(args) {
  return execFileSync(process.execPath, [path.join(RELAY_DIR, 'src', 'cli.js'), ...args, '--config', relayCfg], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}
async function startRelay(ca) {
  relayProc = spawn(process.execPath, [path.join(RELAY_DIR, 'src', 'cli.js'), 'run', '--config', relayCfg], { stdio: ['ignore', process.env.PIPE_DEBUG ? 'inherit' : 'ignore', 'pipe'] })
  relayProc.stderr.on('data', (d) => { if (process.env.PIPE_DEBUG) process.stderr.write('[relay] ' + d) })
  relayProc.on('exit', (c) => { if (process.env.PIPE_DEBUG) console.log('[relay exit] ' + c) })
  return until(() => new Promise((resolve) => {
    const q = https.get({ host: '127.0.0.1', port: RELAY_PORT, path: '/v1/health', servername: 'relay.' + DOMAIN, ca, headers: { Host: 'relay.' + DOMAIN }, agent: false }, (res) => { res.resume(); resolve(res.statusCode === 200) })
    q.on('error', () => resolve(false))
  }), 15000)
}
const stopRelay = () => new Promise((r) => { if (!relayProc || relayProc.exitCode !== null) return r(); relayProc.once('exit', r); relayProc.kill() })

;(async () => {
  const dir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe')
  const { identity } = ensureIdentity(dir)
  const pcid = identity.pcid
  const tlsKey = await issuer.newKey()
  const certs = makeCerts([{ name: 'relay', sans: ['DNS:relay.' + DOMAIN] }, { name: 'pc1', sans: ['DNS:*.' + pcid + '.' + DOMAIN], key: tlsKey }])
  let app = null
  try {
    fs.writeFileSync(relayCfg, JSON.stringify({
      domain: DOMAIN, stateDir: path.join(tmp, 'relay-state'), adminSocket: '\\\\.\\pipe\\hub-pipe-path-' + crypto.randomBytes(6).toString('hex'),
      listen: { host: '127.0.0.1', port: RELAY_PORT, httpPort: 0 }, publicPort: RELAY_PORT,
      tls: { certFile: certs.leaves.relay.certFile, keyFile: certs.leaves.relay.keyFile },
    }))
    const enrol = relayCli(['enrol']).trim()
    check('the relay made an enrolment code', /^\S{20}$/.test(enrol), enrol.length + ' characters')
    check('the relay is up', await startRelay(certs.ca))

    let label = newLabel()
    writeText(files(dir).key, tlsKey)
    writeText(files(dir).cert, certs.leaves.pc1.cert)
    const info1 = issuer.certInfo(certs.leaves.pc1.cert)
    writeState(dir, { certs: [{ serial: info1.serial, sha256: info1.sha256, notAfter: info1.notAfter }] })
    writeConfig(dir, { enabled: true, domain: DOMAIN, relay: RELAY, relayHost: 'relay.' + DOMAIN, label, acme: { directory: 'https://127.0.0.1:9459/dir' }, dns: { provider: 'cloudflare', zoneId: 'test' } })

    const first = new PipeClient({ relay: RELAY, identity, labelHash: labelHash(label), enrol, ca: certs.ca, lookup: lookupLocal, onPhone: (s) => s.destroy() })
    first.start()
    check('the first sign-in with the enrolment code works', !!(await until(() => first.state === 'online', 8000)), first.state + ' ' + JSON.stringify(first.detail))
    await until(() => first.idle.size === 4, 5000)
    first.stop({ bye: true })
    await until(() => first.state === 'off', 3000)

    const logged = []
    const renewWith = { cert: null }
    const searchWith = { list: [] }
    const pushes = []
    const push = new Push(path.join(tmp, 'push.json'))
    push.devices = () => [{ id: 'dev1' }]
    push.notify = async (id, payload) => { pushes.push([id, payload]) }
    app = createServer({ push, token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(tmp, 'play'),
      devicesPath: path.join(tmp, 'devices.json'), statePath: path.join(tmp, 'state.json'), uploadsDir: path.join(tmp, 'uploads'), pushPath: path.join(tmp, 'push.json'),
      log: (s) => { logged.push(s); if (process.env.PIPE_DEBUG) console.log('[hub] ' + s) }, localApps: { list: async () => [] },
      sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null, cleanup: async () => {} },
      pipeDir: dir,
      pipeServices: { ca: certs.ca, lookup: lookupLocal, search: async () => searchWith.list, watchFirstMs: 3600 * 1000,
        issue: async (o) => {
          if (!renewWith.cert) throw new Error('no renewal planned')
          return Object.assign({ cert: renewWith.cert, accountUrl: 'x', cleanupFailed: false }, issuer.certInfo(renewWith.cert))
        } },
    })
    await app.listen(['127.0.0.1'], HUB_PORT)
    check('the Hub signs in to the relay by itself', !!(await until(() => app.pipe.status().state === 'on', 10000)), JSON.stringify(app.pipe.status()))
    const addr = () => label + '.' + pcid + '.' + DOMAIN + ':' + RELAY_PORT
    const name = () => label + '.' + pcid + '.' + DOMAIN
    check('the pipe host has the port in it', app.pipeHost() === addr())
    check('status shows the host with the label masked', app.pipe.status().host === '••••••.' + pcid + '.' + DOMAIN + ':' + RELAY_PORT)

    const phone = (method, p, o) => new Promise((resolve) => {
      const x = o || {}
      const headers = Object.assign({ Host: x.host || addr(), 'User-Agent': UA }, x.headers || {})
      if (x.body != null) headers['Content-Length'] = Buffer.byteLength(x.body)
      const q = https.request({ host: '127.0.0.1', port: RELAY_PORT, path: p, method, servername: x.servername || name(), ca: certs.ca, headers, agent: false, localAddress: x.from }, (res) => {
        const parts = []
        const h = crypto.createHash('sha256')
        let size = 0
        res.on('data', (d) => { size += d.length; h.update(d); if (!x.hashOnly) parts.push(d) })
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString('utf8'), sha: h.digest('hex'), size, serial: x.peer }))
      })
      q.on('socket', (s) => s.once('secureConnect', () => { x.peer = s.getPeerCertificate().serialNumber }))
      q.on('error', (e) => resolve({ error: e.code || e.message }))
      if (x.stream) x.stream(q); else q.end(x.body)
    })
    const ticket = () => new Promise((resolve) => {
      const q = require('http').request({ host: '127.0.0.1', port: HUB_PORT, path: '/claude-hub/pipe/' + 'f'.repeat(64), method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
        let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve(JSON.parse(b)))
      })
      q.end(JSON.stringify({ action: 'ticket' }))
    })

    const t = await ticket()
    check('the loopback address gives a pairing link with the port', t.ok && t.url.startsWith('https://' + addr() + '/#p='), JSON.stringify(t))
    const pair = await phone('POST', '/pair', { body: JSON.stringify({ ticket: t.url.split('#p=')[1] }), headers: { 'Content-Type': 'application/json', Origin: 'https://' + addr() } })
    const setCookie = String((pair.headers && pair.headers['set-cookie']) || '')
    check('pairing over the pipe with the ticket works (Origin with the port)', pair.status === 200 && /^__Host-hub=[0-9a-f]{64}; Secure; HttpOnly/.test(setCookie), pair.status + ' ' + pair.error)
    const cookie = setCookie.split(';')[0]
    const page = await phone('GET', '/', { headers: { Cookie: cookie } })
    check('the page loads signed in, with HSTS', page.status === 200 && /Awaydesk/.test(page.body) && !!page.headers['strict-transport-security'])
    check('the phone saw this PC’s certificate', page.serial === new crypto.X509Certificate(certs.leaves.pc1.cert).serialNumber)
    const via = await phone('GET', '/via')
    check('/via says pipe', via.status === 200 && JSON.parse(via.body).via === 'pipe')

    const openWs = () => new Promise((resolve) => {
      const ws = new WebSocket('wss://' + addr() + '/ws', { ca: certs.ca, servername: name(), lookup: lookupLocal, headers: { Cookie: cookie, Origin: 'https://' + addr(), 'User-Agent': UA } })
      const got = []
      ws.on('message', (d) => got.push(JSON.parse(String(d))))
      ws.got = got
      ws.once('open', () => resolve(ws))
      ws.once('error', () => resolve(null))
    })
    const ws = await openWs()
    const hello = ws && await until(() => ws.got.find((m) => m.type === 'hello'), 5000)
    check('the WebSocket opens through the pipe and says via pipe', !!hello && hello.via === 'pipe' && hello.pipe === true)
    ws.send(JSON.stringify({ type: 'pipe', reqId: 7 }))
    const st = await until(() => ws.got.find((m) => m.type === 'pipe' && m.reqId === 7), 3000)
    check('the pipe message answers with the state; no turning on from the pipe', st && st.state === 'on' && st.canTurnOn === false && st.setUp === true && st.cert && st.cert.expiresAt === info1.notAfter, JSON.stringify(st))
    ws.send(JSON.stringify({ type: 'pipeSet', on: true, reqId: 8 }))
    const refused = await until(() => ws.got.find((m) => m.type === 'pipe' && m.reqId === 8), 3000)
    check('pipeSet on over the pipe is refused with a sentence', refused && refused.ok === false && /only at the PC or over Tailscale/.test(refused.error))

    const big = crypto.randomBytes(25 * 1024 * 1024)
    const bigSha = crypto.createHash('sha256').update(big).digest('hex')
    const up = await phone('POST', '/upload?name=big.bin&type=application/octet-stream', { headers: { Cookie: cookie, Origin: 'https://' + addr(), 'Content-Type': 'application/octet-stream', 'Content-Length': big.length },
      stream: (q) => { let i = 0; const step = () => { while (i < big.length) { const ok = q.write(big.subarray(i, i + 65536)); i += 65536; if (!ok) { q.once('drain', step); return } } q.end() }; step() } })
    const u = up.status === 200 ? JSON.parse(up.body) : null
    check('25 MB up through the pipe', !!u && u.size === big.length, up.status + ' ' + up.error)
    const down = u && await phone('GET', '/uploads/' + u.id, { headers: { Cookie: cookie }, hashOnly: true })
    check('25 MB down through the pipe, intact', !!down && down.status === 200 && down.size === big.length && down.sha === bigSha)

    {
      const c = app.pipe.client
      const pool = c.session.pool
      let most = c.idle.size
      const watch = setInterval(() => { most = Math.max(most, c.idle.size + c.opening) }, 2)
      await sleep(1500)
      const t0 = Date.now()
      const many = await Promise.all(Array.from({ length: 50 }, (_, i) => phone('GET', '/via', { from: '127.0.0.' + (10 + i) })))
      const ms = Date.now() - t0
      const okCount = many.filter((r) => r.status === 200 && JSON.parse(r.body).via === 'pipe').length
      check('50 phones at once through the whole path: all answered (' + ms + ' ms)', okCount === 50,
        JSON.stringify(many.filter((r) => r.status !== 200).slice(0, 3).map((r) => r.status || r.error)))
      check('every phone saw this PC’s certificate', many.every((r) => r.serial === new crypto.X509Certificate(certs.leaves.pc1.cert).serialNumber))
      const settled = await until(() => c.idle.size === pool && c.opening === 0, 15000)
      clearInterval(watch)
      check('the pool never past pool + 4, idle and being opened together (most: ' + most + ', pool ' + pool + ')', most <= pool + 4)
      check('afterwards the pool is back to ' + pool + ' idle', !!settled, c.idle.size + ' idle, ' + c.opening + ' opening')
      const one = await phone('GET', '/', { headers: { Cookie: cookie } })
      check('a phone after the crowd still works', one.status === 200)
    }

    const wrong = await phone('GET', '/via', { servername: newLabel() + '.' + pcid + '.' + DOMAIN, host: 'x' })
    check('a wrong label gets nothing', !!wrong.error)

    renewWith.cert = certs.add({ name: 'pc2', sans: ['DNS:*.' + pcid + '.' + DOMAIN], key: tlsKey }).cert
    await app.pipe.renewal.run()
    check('the certificate is renewed and kept', fs.readFileSync(files(dir).cert, 'utf8') === renewWith.cert)
    ws.send(JSON.stringify({ type: 'pipe', reqId: 9 }))
    const after = await until(() => ws.got.find((m) => m.type === 'pipe' && m.reqId === 9), 3000)
    check('the phone connected before the renewal keeps working', !!after && after.cert.expiresAt === issuer.certInfo(renewWith.cert).notAfter)
    const page2 = await phone('GET', '/', { headers: { Cookie: cookie } })
    check('a new connection gets the new certificate', page2.status === 200 && page2.serial === new crypto.X509Certificate(renewWith.cert).serialNumber)
    const stj = JSON.parse(fs.readFileSync(files(dir).state, 'utf8'))
    check('state.json keeps both serial numbers', stj.certs.length === 2 && stj.certs[1].serial === issuer.certInfo(renewWith.cert).serial)

    searchWith.list = [{ serial: 'DEADBEEF0001', notBefore: '2026-11-01T00:00:00' }]
    await app.pipe.watch.check()
    const certPushes = () => pushes.filter((p) => p[1].tag === 'pipe-cert')
    check('watch: one push notification to the paired device, tag pipe-cert', certPushes().length === 1 && certPushes()[0][0] === 'dev1' && /did not ask for/.test(certPushes()[0][1].body), JSON.stringify(pushes))
    ws.send(JSON.stringify({ type: 'pipe', reqId: 10 }))
    const warned = await until(() => ws.got.find((m) => m.type === 'pipe' && m.reqId === 10), 3000)
    check('watch: the phone’s pipe status carries the warning', !!warned && !!warned.warning && !!warned.watch && warned.watch.unknown === 1, JSON.stringify(warned && warned.watch))
    await app.pipe.watch.check()
    check('watch: the same certificate again is not notified twice', certPushes().length === 1)
    searchWith.list = []
    await app.pipe.watch.check()

    {
      const forged = Buffer.alloc(START_LEN)
      forged.write('HPS1', 0, 'ascii')
      forged.writeUInt16BE(4444, 6)
      forged[18] = 0xff; forged[19] = 0xff
      Buffer.from([203, 0, 113, 9]).copy(forged, 20)
      forged.writeUInt32BE(1, 24)
      check('forged START: a well-formed frame naming 203.0.113.9', (decodeStart(forged) || {}).address === '203.0.113.9')
      const peers = []
      const accept0 = app.pipe.o.app.acceptPipe
      app.pipe.o.app.acceptPipe = (t, peer) => { peers.push(peer.address); return accept0(t, peer) }
      const before = app.pipe.client.stats()
      const raw = await new Promise((resolve) => {
        const s = net.connect(RELAY_PORT, '127.0.0.1', () => s.write(forged))
        let got = 0
        s.on('data', (d) => (got += d.length))
        s.on('error', () => {})
        s.on('close', () => resolve({ closed: true, got }))
        setTimeout(() => { s.destroy(); resolve({ closed: false, got }) }, 4000)
      })
      check('forged START before the TLS hello: the relay answers nothing and closes', raw.closed && raw.got === 0, JSON.stringify(raw))
      const inside = await new Promise((resolve) => {
        const s = tls.connect({ host: '127.0.0.1', port: RELAY_PORT, servername: name(), ca: certs.ca }, () => {
          s.write(Buffer.concat([forged, Buffer.from('GET /via HTTP/1.1\r\nHost: ' + addr() + '\r\n\r\n')]))
        })
        let text = ''
        s.on('data', (d) => (text += d))
        s.on('error', () => {})
        s.on('close', () => resolve(text))
        setTimeout(() => { s.destroy(); resolve(text) }, 4000)
      })
      check('forged START inside TLS: the Hub’s web server takes it as bytes of a request and refuses it', !/^HTTP\/1\.1 200/.test(inside) && (inside === '' || /^HTTP\/1\.1 400/.test(inside)), inside.slice(0, 60))
      check('the Hub never took the forged address (it saw the real one)', peers.length >= 1 && !peers.includes('203.0.113.9') && peers.every((a) => /^127\./.test(a) || a === '::1'), JSON.stringify(peers))
      check('the client counted no bad START and stays online', app.pipe.client.state === 'online' && app.pipe.client.stats().refused === before.refused)
      app.pipe.o.app.acceptPipe = accept0
      const ok = await phone('GET', '/via')
      check('a real phone right after still works', ok.status === 200)
    }

    {
      const hubClient = app.pipe.client
      const IDLE = 5 * 60 * 1000
      const idleTimers = []
      const timers = {
        setTimeout: (fn, ms) => { if (ms === IDLE) { const t = { fn, fake: true, cleared: false }; idleTimers.push(t); return t } return setTimeout(fn, ms) },
        clearTimeout: (t) => { if (t && t.fake) t.cleared = true; else clearTimeout(t) },
        setInterval, clearInterval, now: () => Date.now(),
      }
      const second = new PipeClient({ relay: RELAY, identity, labelHash: labelHash(label), ca: certs.ca, lookup: lookupLocal, onPhone: (s) => s.destroy(), timers })
      const tPush = Date.now()
      second.start()
      check('two Hubs: the second signs in', !!(await until(() => second.state === 'online', 8000)), second.state + ' ' + JSON.stringify(second.detail))
      const out = await until(() => hubClient.state === 'retrying' && hubClient.detail && hubClient.detail.code === 'replaced', 5000)
      check('two Hubs: the first is pushed out (replaced)', !!out, hubClient.state + ' ' + JSON.stringify(hubClient.detail))
      check('two Hubs: the first plans its next try at least 60 seconds on', !!out && hubClient.retryAt - tPush >= 60 * 1000, String(hubClient.retryAt - tPush))
      await sleep(3000)
      check('two Hubs: 3 seconds later the first has not tried again', hubClient.state === 'retrying' && second.state === 'online')

      await until(() => second.idle.size === second.session.pool, 5000)
      const firstIdle = [...second.idle]
      check('idle: a 5-minute timer for each idle data connection (fake clock)', firstIdle.length === second.session.pool && firstIdle.every((c) => idleTimers.some((t) => t === c.timer)))
      await sleep(1000)
      check('idle: before the 5 minutes nothing is replaced', firstIdle.every((c) => second.idle.has(c)))
      const due = idleTimers.filter((t) => !t.cleared && firstIdle.some((c) => c.timer === t))
      for (const t of due) t.fn()
      const replaced = await until(() => second.idle.size === second.session.pool && firstIdle.every((c) => !second.idle.has(c)), 5000)
      check('idle: after 5 minutes every idle connection is closed and a fresh one takes its place', !!replaced && second.state === 'online', second.idle.size + ' idle')

      second.stop({ bye: true })
      await until(() => second.state === 'off', 3000)
      app.pipe.setEnabled(false)
      app.pipe.setEnabled(true)
      check('two Hubs: with the second gone, the first comes back when turned on again', !!(await until(() => app.pipe.status().state === 'on', 10000)))
      const back = await until(async () => { const r = await phone('GET', '/via'); return r.status === 200 }, 5000)
      check('phones work again through the first', !!back)
    }

    await stopRelay()
    await until(() => app.pipe.status().state !== 'on', 5000)
    check('the Hub notices the relay is gone', app.pipe.status().state === 'connecting')
    check('the relay is back', await startRelay(certs.ca))
    check('the Hub signs in again by itself', !!(await until(() => app.pipe.status().state === 'on', 20000)))
    const again = await until(async () => { const r = await phone('GET', '/', { headers: { Cookie: cookie } }); return r.status === 200 }, 5000)
    check('phones work again after the relay restart', !!again)

    check('off', app.pipe.setEnabled(false) && app.pipe.status().state === 'off' && app.pipeHost() === null && readConfig(dir).enabled === false)
    await sleep(300)
    const offReq = await phone('GET', '/via')
    check('with Remote access off a phone gets nothing', !!offReq.error)
    app.pipe.setEnabled(true)
    check('on again', !!(await until(() => app.pipe.status().state === 'on', 10000)))
    const onReq = await until(async () => { const r = await phone('GET', '/via'); return r.status === 200 }, 5000)
    check('phones work again after on', !!onReq)

    const oldName = name()
    const oldAddr = addr()
    app.pipe.resetAddress()
    label = readConfig(dir).label
    check('reset address makes a new label', name() !== oldName && app.pipeHost() === addr())
    await sleep(300)
    const oldReq = await phone('GET', '/via', { servername: oldName, host: oldAddr })
    check('the old name stops working', !!oldReq.error)
    const newReq = await until(async () => { const r = await phone('GET', '/via'); return r.status === 200 }, 5000)
    check('the new name works', !!newReq)
    check('nothing in the Hub’s log names the label', !logged.some((l) => l.includes(label) || l.includes(oldName.split('.')[0])))
    ws.terminate()
  } catch (e) {
    check('the whole path ran to the end', false, e && e.stack)
  } finally {
    if (app) await app.close()
    await stopRelay()
    certs.cleanup()
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  finish()
})()
