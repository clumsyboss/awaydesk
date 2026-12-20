const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const https = require('https')
const net = require('net')
const os = require('os')
const path = require('path')
const tls = require('tls')
const { spawn, execFileSync } = require('child_process')
const WebSocket = require('ws')
const { sleep, until, makeCerts, lookupLocal } = require('./pipe-helpers')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pipe-apps-stack-'))
const WEB = process.env.HUB_TEST_STACK_WEB || path.join(tmp, 'web')
if (!process.env.HUB_TEST_STACK_WEB) {
  fs.mkdirSync(path.join(WEB, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(WEB, 'index.html'), '<!doctype html><title>Awaydesk</title><p>the Hub, signed in</p>')
  fs.writeFileSync(path.join(WEB, 'pair.html'), '<!doctype html><title>Sign in</title><p>the Hub, not signed in</p>')
  fs.writeFileSync(path.join(WEB, 'manifest.webmanifest'), '{}')
}
process.env.CLAUDE_HUB_WEB = WEB

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Devices } = require('../src/devices')
const { ensureIdentity, newLabel, labelHash } = require('../src/pipe/identity')
const { PipeClient } = require('../src/pipe/client')
const issuer = require('../src/pipe/issuer')
const { writeConfig, writeText, writeState, files } = require('../src/pipe/service')

const DOMAIN = 'pipe.test'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

async function webApp(label, extraJs) {
  const seen = []
  const sockets = new Set()
  const script = 'window.APP = ' + JSON.stringify(label) + ';\n' + Array.from({ length: 6000 }, (_, i) => '// line ' + i + ' ' + 'y'.repeat(40)).join('\n') + '\n;' + (extraJs || '')
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    const send = (type, body, extra) => res.writeHead(200, Object.assign({ 'Content-Type': type }, extra || {})).end(body)
    if (req.url === '/') return send('text/html; charset=utf-8', '<!doctype html><title>app ' + label + '</title><p id="m">page of app ' + label + '</p><img id="pic" src="/pic.png"><script src="/app.js"></script>')
    if (req.url === '/app.js') return send('text/javascript; charset=utf-8', script)
    if (req.url === '/pic.png') return send('image/png', PNG)
    if (req.url === '/who') return send('text/plain', label)
    if (req.url === '/csd') return send('text/html; charset=utf-8', '<!doctype html><title>csd ' + label + '</title><p>clear</p>', { 'Clear-Site-Data': '"cache", "cookies", "storage"' })
    if (req.url === '/stream') {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      const t = setInterval(() => res.write('tick\n'), 100)
      res.on('close', () => clearInterval(t))
      return
    }
    res.writeHead(404).end('no')
  })
  const wss = new WebSocket.WebSocketServer({ noServer: true })
  srv.on('upgrade', (req, socket, head) => {
    seen.push({ url: req.url, headers: req.headers, upgrade: true })
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      ws.on('close', () => sockets.delete(ws))
      ws.send(JSON.stringify({ hot: label }))
      ws.on('message', (m, bin) => ws.send(m, { binary: bin }))
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  return { srv, label, port: srv.address().port, seen, script, sockets, close: () => new Promise((r) => { for (const s of sockets) s.terminate(); srv.close(() => r()); srv.closeAllConnections() }) }
}

function localApps(ports) {
  const la = { ports, pid: 21, started: 's1' }
  const one = (p) => (la.ports.includes(p) ? { port: p, host: '127.0.0.1', pid: la.pid + p, started: la.started, title: 'Test app', program: 'node', folder: null, url: 'http://localhost:' + p + '/' } : null)
  la.get = async (p) => one(p)
  la.fresh = async (p) => one(p)
  la.list = async () => la.ports.map(one)
  return la
}

async function startStack(relayDir, o) {
  const opts = o || {}
  const relayPort = await freePort()
  const RELAY = 'wss://relay.' + DOMAIN + ':' + relayPort
  const home = path.join(process.env.CLAUDE_HUB_HOME, 'pipe-' + crypto.randomBytes(3).toString('hex'))
  fs.mkdirSync(home, { recursive: true })
  const { identity } = ensureIdentity(home)
  const pcid = identity.pcid
  const tlsKey = await issuer.newKey()
  const apps = opts.appsDomain || null
  const certs = makeCerts([{ name: 'relay', sans: ['DNS:relay.' + DOMAIN] }, { name: 'pc1', sans: ['DNS:*.' + pcid + '.' + DOMAIN].concat(apps ? ['DNS:*.' + pcid + '.' + apps] : []), key: tlsKey }])
  const work = fs.mkdtempSync(path.join(tmp, 'stack-'))
  const relayCfg = path.join(work, 'relay.json')
  const cli = (args) => execFileSync(process.execPath, [path.join(relayDir, 'src', 'cli.js'), ...args, '--config', relayCfg], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const stack = { relayPort, pcid, ca: certs.ca, certs, logged: [], relayDir, devices: null, app: null, relayProc: null, apps: opts.apps || [] }
  fs.writeFileSync(relayCfg, JSON.stringify({
    domain: DOMAIN, stateDir: path.join(work, 'relay-state'), adminSocket: '\\\\.\\pipe\\hub-pipe-apps-' + crypto.randomBytes(6).toString('hex'),
    listen: { host: '127.0.0.1', port: relayPort, httpPort: 0 }, publicPort: relayPort,
    tls: { certFile: certs.leaves.relay.certFile, keyFile: certs.leaves.relay.keyFile },
    ...(apps ? { appsDomain: apps } : {}),
  }))
  const enrol = cli(['enrol']).trim()
  stack.relayProc = spawn(process.execPath, [path.join(relayDir, 'src', 'cli.js'), 'run', '--config', relayCfg], { stdio: ['ignore', 'ignore', 'ignore'] })
  stack.relayUp = !!(await until(() => new Promise((resolve) => {
    const q = https.get({ host: '127.0.0.1', port: relayPort, path: '/v1/health', servername: 'relay.' + DOMAIN, ca: certs.ca, headers: { Host: 'relay.' + DOMAIN }, agent: false }, (res) => { res.resume(); resolve(res.statusCode === 200) })
    q.on('error', () => resolve(false))
  }), 15000))
  const label = newLabel()
  writeText(files(home).key, tlsKey)
  writeText(files(home).cert, certs.leaves.pc1.cert)
  const info = issuer.certInfo(certs.leaves.pc1.cert)
  const caaLines = ['0 issue "letsencrypt.org; validationmethods=dns-01; accounturi=https://ca.test/acct/1"', '0 issuewild "letsencrypt.org; validationmethods=dns-01; accounturi=https://ca.test/acct/1"']
  writeState(home, Object.assign({ certs: [{ serial: info.serial, sha256: info.sha256, notAfter: info.notAfter }] }, apps ? {
    service: { info: { v: 1, domain: DOMAIN, relay: RELAY, registration: 'open', caa: { '@': caaLines, relay: ['0 issue "letsencrypt.org; validationmethods=http-01"', '0 issuewild ";"'], apps: caaLines }, passKeys: [], appsDomain: apps }, infoAt: Date.now() },
  } : {}))
  writeConfig(home, apps
    ? { mode: 'service', enabled: true, issuer: 'https://issuer.' + DOMAIN, domain: DOMAIN, relay: RELAY, relayHost: 'relay.' + DOMAIN, label, host: label + '.' + pcid + '.' + DOMAIN, registeredAt: Date.now() }
    : { enabled: true, domain: DOMAIN, relay: RELAY, relayHost: 'relay.' + DOMAIN, label, acme: { directory: 'https://127.0.0.1:9459/dir' }, dns: { provider: 'cloudflare', zoneId: 'test' } })
  const first = new PipeClient({ relay: RELAY, identity, labelHash: labelHash(label), enrol, ca: certs.ca, lookup: lookupLocal, onPhone: (s) => s.destroy(), noData: true })
  first.start()
  stack.enrolled = !!(await until(() => first.state === 'online', 8000))
  first.stop({ bye: true })
  await until(() => first.state === 'off', 3000)

  const devices = new Devices(path.join(work, 'devices.json'))
  stack.devices = devices
  stack.device = devices.add('Phone')
  const la = localApps(stack.apps.map((a) => a.port))
  stack.localApps = la
  stack.sharingPath = path.join(work, 'sharing.json')
  stack.uploadsDir = path.join(work, 'uploads')
  const app = createServer({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(work, 'play'),
    devices, statePath: path.join(work, 'state.json'), uploadsDir: path.join(work, 'uploads'), pushPath: path.join(work, 'push.json'),
    log: (s) => { stack.logged.push(s); if (process.env.PIPE_DEBUG) console.log('[hub] ' + s) },
    doorLimits: { newConnections: { max: 100000, ms: 60000 }, newConnections48: { max: 100000, ms: 60000 }, unsigned: { max: 100000, ms: 60000 }, pairPerAddress: { max: 100000, ms: 600000 }, pairTotal: { max: 100000, ms: 3600000 } },
    pipeDir: home, pipeServices: { ca: certs.ca, lookup: lookupLocal, search: async () => [], watchFirstMs: 3600 * 1000, issuerFetch: async () => { throw new Error('no issuer in this test') } },
    localApps: la, shareMode: 'proxy', tailscaleAddresses: () => [], identity: async () => ({ name: null, login: null, ips: new Set(['127.0.0.1']) }),
    tailscale: async () => { throw new Error('Tailscale is not asked in this test') }, isDebugger: async () => false, sharingPath: stack.sharingPath })
  stack.app = app
  stack.localPort = (await app.listen(['127.0.0.1'], 0))[0].port
  stack.token = 'e'.repeat(64)
  stack.pipeOn = !!(await until(() => app.pipe.status().state === 'on', 10000))
  stack.label = label
  stack.dir = home
  stack.name = label + '.' + pcid + '.' + DOMAIN
  stack.hubName = () => app.pipeHost() ? app.pipeHost().replace(/:\d+$/, '') : null
  stack.hubOrigin = () => 'https://' + app.pipeHost()

  stack.fetchVia = (servername, p, headers, method, body) => new Promise((resolve) => {
    const h = Object.assign({ Host: servername + ':' + relayPort }, headers || {})
    if (body != null) h['Content-Length'] = Buffer.byteLength(body)
    const q = https.request({ host: '127.0.0.1', port: relayPort, path: p, method: method || 'GET', servername, ca: certs.ca, headers: h, agent: false }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => { const body = Buffer.concat(parts); resolve({ status: res.statusCode, headers: res.headers, body: body.toString('utf8'), raw: body }) })
      res.on('error', (e) => resolve({ error: e.code || e.message }))
    })
    q.on('error', (e) => resolve({ error: e.code || e.message }))
    q.end(body)
  })

  stack.upgrade = (servername, p, headers) => new Promise((resolve) => {
    const sk = tls.connect({ host: '127.0.0.1', port: relayPort, servername, ca: certs.ca })
    let data = Buffer.alloc(0)
    let done = false
    const finish = (extra) => { if (done) return; done = true; const text = data.toString('latin1'); const head = text.split('\r\n\r\n')[0]; resolve(Object.assign({ socket: sk, data, status: Number((/^HTTP\/1\.1 (\d{3})/.exec(head) || [])[1]) || 0, head }, extra || {})) }
    sk.on('secureConnect', () => sk.write('GET ' + p + ' HTTP/1.1\r\nHost: ' + servername + ':' + relayPort + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n' +
      Object.entries(headers || {}).map(([k, v]) => k + ': ' + v + '\r\n').join('') + '\r\n'))
    sk.on('data', (d) => { data = Buffer.concat([data, d]); if (data.includes('\r\n\r\n')) finish() })
    sk.on('error', (e) => { if (!done) { done = true; resolve({ error: e.code || e.message }) } })
    sk.on('close', () => finish({ closed: true }))
    setTimeout(() => finish(), 5000)
  })

  stack.hubSocket = (token) => new Promise((resolve) => {
    const host = stack.hubName() + ':' + relayPort
    const ws = new WebSocket('wss://' + host + '/ws', { createConnection: () => tls.connect({ host: '127.0.0.1', port: relayPort, servername: stack.hubName(), ca: certs.ca }), headers: { Cookie: '__Host-hub=' + token, Origin: 'https://' + host } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    ws.on('open', () => resolve({ ws, got }))
    ws.on('unexpected-response', (q, res) => { resolve({ error: res.statusCode, got }); ws.terminate() })
    ws.on('error', (e) => resolve({ error: e.code || e.message, got }))
  })
  let reqNo = 0
  stack.ask = (sock, m) => { const reqId = 'q' + ++reqNo; sock.ws.send(JSON.stringify(Object.assign({ reqId }, m))); return until(() => sock.got.find((x) => x.reqId === reqId), 10000) }
  stack.share = async (sock, port) => {
    const answer = await stack.ask(sock, { type: 'shareApp', port })
    const out = { ok: !!(answer && answer.ok), answer }
    if (out.ok && answer.openUrl) { const u = new URL(answer.openUrl); Object.assign(out, { openUrl: answer.openUrl, url: u, host: u.host, name: u.hostname, path: u.pathname + u.search }) }
    return out
  }
  stack.close = async () => {
    try { await app.close() } catch {  }
    await new Promise((r) => { if (!stack.relayProc || stack.relayProc.exitCode !== null) return r(); stack.relayProc.once('exit', r); stack.relayProc.kill() })
    certs.cleanup()
  }
  return stack
}

const cookieOf = (headers, name) => { for (const c of [].concat((headers && headers['set-cookie']) || [])) if (c.startsWith(name + '=')) return c.split(';')[0]; return '' }
const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })

module.exports = { startStack, webApp, freePort, cookieOf, cleanup, sleep, until, DOMAIN, PNG, tmp }
