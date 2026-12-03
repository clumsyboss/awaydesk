const assert = require('assert')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const { inTemp, inside } = require('./in-temp')
const path = require('path')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
assert.ok(inTemp(os.homedir()) && !!process.env.APPDATA && inside(process.env.APPDATA, os.homedir()), 'run this from test/run.js, with a throwaway home folder and APPDATA')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-status-'))
const WEB = path.join(tmp, 'web')
fs.mkdirSync(path.join(WEB, 'assets'), { recursive: true })
fs.writeFileSync(path.join(WEB, 'index.html'), '<!doctype html><title>Awaydesk</title>')
fs.writeFileSync(path.join(WEB, 'pair.html'), '<!doctype html><title>Sign in</title><p>Pairing</p>')
process.env.CLAUDE_HUB_WEB = WEB

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const hooks = require('../src/hooks')
const autostart = require('../src/autostart')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const SECRET = 'f'.repeat(64)
const HOST = 'abcdefghijklmnopqrstuvwxyz.pcid.pipe.test'
const get = (port, p, o) => new Promise((resolve) => {
  const x = o || {}
  const q = http.request({ host: x.host || '127.0.0.1', port, path: p, method: x.method || 'GET', headers: x.headers || {}, agent: false, timeout: 5000 }, (res) => {
    let body = ''
    res.on('data', (d) => (body += d))
    res.on('end', () => resolve({ status: res.statusCode, body, type: res.headers['content-type'] }))
  })
  q.on('timeout', () => q.destroy())
  q.on('error', () => resolve({ dropped: true }))
  q.end()
})

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
}
const post = (port, action, extra, secret) => new Promise((resolve) => {
  const q = http.request({ host: '127.0.0.1', port, path: '/claude-hub/pipe/' + (secret || SECRET), method: 'POST', headers: { 'Content-Type': 'application/json' }, agent: false, timeout: 5000 }, (res) => {
    let body = ''
    res.on('data', (d) => (body += d))
    res.on('end', () => { let json = null; try { json = JSON.parse(body) } catch {  } resolve({ status: res.statusCode, json }) })
  })
  q.on('error', () => resolve({ dropped: true }))
  q.end(JSON.stringify(Object.assign({ action }, extra || {})))
})
const wait = async (fn, ms) => { const end = Date.now() + (ms || 4000); for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await new Promise((r) => setTimeout(r, 20)) } }

async function removeAllChecks(app, port) {
  console.log('remove every device at once')
  const { Devices } = require('../src/devices')
  const { Push } = require('../src/push')
  const WebSocket = require('ws')
  const devs = new Devices(path.join(tmp, 'devices.json'))
  const pushFile = path.join(tmp, 'push.json')
  const push = new Push(pushFile)
  const sub = (n) => ({ endpoint: 'https://push.example.test/' + n, keys: { p256dh: 'k' + n, auth: 'a' + n } })
  const connect = async (token) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + token, Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    ws.closed = false
    ws.on('close', () => { ws.closed = true })
    await new Promise((res) => ws.on('open', res))
    ws.got = got
    ws.hello = await wait(() => got.find((m) => m.type === 'hello'))
    return ws
  }
  const status = (token) => new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: '/', headers: { Cookie: 'hub=' + token }, agent: false }, (res) => { res.resume(); resolve(res.statusCode) }).on('error', () => resolve(0)))

  let r = await post(port, 'removeAllDevices')
  check('with no device to remove it is a success with 0', r.status === 200 && r.json.ok === true && r.json.removed === 0 && Array.isArray(r.json.devices) && r.json.devices.length === 0, JSON.stringify(r))

  const a = devs.add('iPhone · Safari', UA.iphone)
  const b = devs.add('iPad · Safari', UA.ipad)
  const c = devs.add('Windows · Chrome', UA.windows)
  push.subscribe(a.id, sub(1), {})
  push.subscribe(b.id, sub(2), {})
  r = await post(port, 'devices')
  check('the list the extension gets carries each device\'s kind, and nothing else changes shape', r.json.ok && r.json.devices.map((d) => d.kind).join() === 'phone,tablet,computer' &&
    r.json.devices.every((d) => Object.keys(d).sort().join() === 'createdAt,id,kind,lastSeen,name'), JSON.stringify(r.json))
  const wa = await connect(a.token)
  const wb = await connect(b.token)
  check('and so does the list a phone gets when it connects', !!wa.hello && wa.hello.devices.map((d) => d.kind).join() === 'phone,tablet,computer' && wa.hello.me === a.id)
  const statusBefore = Object.keys((await post(port, 'status')).json).sort()

  r = await post(port, 'removeAllDevices')
  check('removing all answers how many, with an empty list', r.status === 200 && r.json.ok === true && r.json.removed === 3 && r.json.devices.length === 0, JSON.stringify(r))
  await wait(() => wa.closed && wb.closed)
  check('the devices connected at that moment are told and cut off', wa.closed && wb.closed && wa.got.some((m) => m.type === 'signedOut') && wb.got.some((m) => m.type === 'signedOut'))
  check('no record is left and none can sign in again', devs.list().length === 0 && devs.check(a.token) === null && devs.check(b.token) === null && devs.check(c.token) === null &&
    JSON.parse(fs.readFileSync(path.join(tmp, 'devices.json'), 'utf8')).devices.length === 0 && (await status(a.token)) === 401 && (await status(c.token)) === 401)
  check('and their notifications are off', push.devices().length === 0)
  check('the lock file is not left behind', !fs.existsSync(path.join(tmp, 'devices.json.lock')))
  r = await post(port, 'removeAllDevices', null, 'a'.repeat(64))
  check('with another secret it is not there (404)', r.status === 404)
  const statusAfter = Object.keys((await post(port, 'status')).json).sort()
  check('the status answer has the same shape as before', statusBefore.join() === statusAfter.join())

  const pipeDir = path.join(tmp, 'pipe')
  fs.mkdirSync(pipeDir, { recursive: true })
  const cfgFile = path.join(pipeDir, 'config.json')
  const d1 = devs.add('Android · Chrome', 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')
  r = await post(port, 'reset')
  check('reset where Remote access is not set up fails and removes nothing', r.json.ok === false && devs.list().length === 1 && devs.check(d1.token) !== null, JSON.stringify(r.json).slice(0, 160))
  fs.writeFileSync(cfgFile, JSON.stringify({ label: 'oldlabel', enabled: false }))
  const d2 = devs.add('iPad · Safari', UA.ipad)
  const w1 = await connect(d1.token)
  const shapeBefore = Object.keys((await post(port, 'status')).json).filter((k) => k !== 'live').concat(['ok']).sort()
  const waitingCode = devs.newCode()
  const waitingTicket = devs.newTicket()
  r = await post(port, 'reset')
  check('reset answers as before (ok and the Remote access state)', r.status === 200 && r.json.ok === true && Object.keys(r.json).sort().join() === Array.from(new Set(shapeBefore)).sort().join(), Object.keys(r.json).join())
  check('and makes a new address', JSON.parse(fs.readFileSync(cfgFile, 'utf8')).label !== 'oldlabel')
  await wait(() => w1.closed)
  check('and leaves no device: none listed, none can sign in, a connected one is cut off', devs.list().length === 0 && devs.check(d1.token) === null && devs.check(d2.token) === null && w1.closed && w1.got.some((m) => m.type === 'signedOut'))
  const left = devs.read(true)
  check('and ends the pairing code and every pairing link still waiting: neither works afterwards', left.code === null && left.tickets.length === 0 &&
    devs.redeem(waitingCode.code, 'iPhone · Safari') === null && devs.redeemTicket(waitingTicket.ticket, 'iPhone · Safari') === null && devs.list().length === 0, JSON.stringify(left))
  r = await post(port, 'reset')
  check('a reset with no device is still a success', r.json.ok === true && devs.list().length === 0)

  const d3 = devs.add('Windows · Chrome', UA.windows)
  const w3 = await connect(d3.token)
  const code3 = devs.newCode()
  const ticket3 = devs.newTicket()
  w3.send(JSON.stringify({ type: 'pipeReset', reqId: 31 }))
  const said3 = await wait(() => w3.got.find((m) => m.type === 'pipe' && m.reqId === 31))
  await wait(() => w3.closed)
  const left3 = devs.read(true)
  check('a device\'s own reset removes every device and ends the pairing code and links still waiting', !!said3 && said3.ok === true && w3.closed && devs.list().length === 0 &&
    left3.code === null && left3.tickets.length === 0 && devs.redeem(code3.code, 'iPhone · Safari') === null && devs.redeemTicket(ticket3.ticket, 'iPhone · Safari') === null, JSON.stringify(said3) + JSON.stringify(left3))
}

async function main() {
  console.log('how the Hub is, for the extension')
  const program = { found: true, path: 'C:\\made up\\claude.exe', version: '2.1.340', source: 'vscode-extension', sdk: '0.3.316', floor: '2.1.316' }
  const app = createServer({ token: 'e'.repeat(64), hookSecret: SECRET, hub: new Hub({ queryFn: () => { throw new Error('no') }, claude: async () => program }),
    playground: path.join(tmp, 'play'), devicesPath: path.join(tmp, 'devices.json'), statePath: path.join(tmp, 'state.json'), uploadsDir: path.join(tmp, 'uploads'), pushPath: path.join(tmp, 'push.json'),
    log: () => {}, localApps: { list: async () => [] }, pipeHost: HOST, pipeDir: path.join(tmp, 'pipe'),
    sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null } })
  const [{ port }] = await app.listen(['127.0.0.1'], 0)
  const [{ port: tailPort }] = await app.listen(['127.0.0.1'], 0, { proxied: true })
  const at = '/claude-hub/status/' + SECRET

  let r = await get(port, at)
  let j = null
  try { j = JSON.parse(r.body) } catch {  }
  check('over loopback with the hooks\' secret it answers JSON', r.status === 200 && /application\/json/.test(r.type) && j && j.ok === true)
  check('with the Hub\'s version, process id, start time, folder and Node', j && j.hub.version === require('../package.json').version && j.hub.pid === process.pid &&
    Number.isFinite(j.hub.startedAt) && j.hub.startedAt <= Date.now() && j.hub.folder === path.resolve(__dirname, '..') && j.hub.node === process.execPath && j.hub.nodeVersion === process.version)
  check('and its data folder and ports', j && j.hub.data === process.env.CLAUDE_HUB_HOME && Number.isInteger(j.hub.port) && Number.isInteger(j.hub.proxyPort))
  check('the Claude Code program chats run on, its version and where it came from', j && j.claude.path === program.path && j.claude.version === '2.1.340' && j.claude.source === 'vscode-extension')
  check('hooks not in, no start at sign-in, Remote access not set up', j && j.hooks.installed === false && j.hooks.kinds.length === 0 && j.signIn.on === false && j.signIn.kind === null &&
    j.phone && j.phone.ok === true && j.phone.setUp === false && j.phone.on === false && j.phone.state === 'off')

  hooks.install({ port, secret: SECRET })
  autostart.installStartup()
  r = await get(port, at)
  j = JSON.parse(r.body)
  check('after hooks:install and autostart:on (in this throwaway home) it says both are in', j.hooks.installed === true && j.hooks.kinds.length === 3 && j.hooks.file === hooks.settingsPath() &&
    j.signIn.on === true && j.signIn.kind === 'shortcut' && j.signIn.files.length === 1)
  check('nothing secret in the answer: no hooks\' secret, no link secret', !r.body.includes(SECRET) && !r.body.includes('e'.repeat(64)))
  autostart.removeStartup()
  fs.writeFileSync(path.join(autostart.startupDir(), 'Remote CC Hub.vbs'), 'old')
  j = JSON.parse((await get(port, at)).body)
  check('an earlier install\'s script counts as on, said as a script', j.signIn.on === true && j.signIn.kind === 'script')
  autostart.removeStartup()
  hooks.uninstall({})

  r = await get(port, '/claude-hub/status/' + 'a'.repeat(64))
  check('with another secret: not there (404)', r.status === 404 && !/claude/.test(r.body))
  r = await get(port, at, { method: 'POST' })
  check('with POST: not there (404)', r.status === 404)
  r = await get(tailPort, at)
  check('through Tailscale\'s side (the second port): not there (404)', r.status === 404)
  r = await get(tailPort, '/')
  check('while that side answers for the phone\'s page (it asks to sign in)', [200, 401].includes(r.status), String(r.status))
  const other = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)
  if (other) {
    const [{ port: lanPort }] = await app.listen([other.address], 0)
    r = await get(lanPort, at, { host: other.address })
    check('from another address of this PC (as the Tailscale addresses are): not there (404)', r.status === 404)
  } else check('from another address of this PC: none here to try, so the loopback rule is checked by its code', true)

  const pipe = net.createServer((sock) => app.acceptPipe(sock, { address: 'phone-1', servername: HOST }))
  await new Promise((res) => pipe.listen(0, '127.0.0.1', res))
  r = await get(pipe.address().port, at, { headers: { Host: HOST, 'User-Agent': 'Mozilla/5.0 (iPhone)' } })
  check('through the pipe: not there (404)', r.status === 404, JSON.stringify(r).slice(0, 120))
  r = await get(pipe.address().port, '/', { headers: { Host: HOST, 'User-Agent': 'Mozilla/5.0 (iPhone)' } })
  check('while the same pipe answers for the phone\'s page (it asks to sign in)', [200, 401].includes(r.status), String(r.status))
  r = await get(pipe.address().port, '/claude-hub/hello/' + '1'.repeat(64), { headers: { Host: HOST, 'User-Agent': 'Mozilla/5.0 (iPhone)' } })
  check('the proof address through the pipe: not there (404)', r.status === 404, JSON.stringify(r).slice(0, 120))
  pipe.close()

  console.log('the proof before the secret')
  const { helloProof, provenRequest } = require('../src/hello')
  const nonce = '0123456789abcdef'.repeat(4)
  r = await get(port, '/claude-hub/hello/' + nonce)
  check('over loopback the proof address answers HMAC-SHA256 of the random under the secret, never the secret', r.status === 200 &&
    r.body === require('crypto').createHmac('sha256', SECRET).update('awaydesk-hello\n' + nonce).digest('hex') && r.body === helloProof(SECRET, nonce) && !r.body.includes(SECRET))
  check('with POST, a short random or through Tailscale\'s side: not there (404)', (await get(port, '/claude-hub/hello/' + nonce, { method: 'POST' })).status === 404 &&
    (await get(port, '/claude-hub/hello/abc')).status === 404 && (await get(tailPort, '/claude-hub/hello/' + nonce)).status === 404)
  const page = []
  for (const headers of [{ Origin: 'http://evil.example' }, { Host: 'evil.example' }, { Host: 'localhost:' + port }, { Origin: 'null' }]) {
    page.push((await get(port, at, { headers })).status, (await get(port, '/claude-hub/hello/' + nonce, { headers })).status,
      (await get(port, '/claude-hub/pipe/' + SECRET, { method: 'POST', headers: Object.assign({ 'Content-Type': 'text/plain' }, headers) })).status)
  }
  page.push((await get(port, '/claude-hub/stop/' + SECRET, { method: 'POST', headers: { Origin: 'http://evil.example' } })).status)
  check('a web page\'s request (an Origin, or another Host) to the status, proof, pipe or stop address: not there (404), even with the secret', page.every((s) => s === 404), JSON.stringify(page))
  let pr = await provenRequest(port, SECRET, 'GET', (s) => '/claude-hub/status/' + s)
  check('the real Hub proves itself and the request with the secret follows', pr.code === 200 && JSON.parse(pr.body).ok === true)
  pr = await provenRequest(port, 'a'.repeat(64), 'GET', (s) => '/claude-hub/status/' + s)
  check('with another secret the Hub\'s proof does not match, so that secret is not sent', pr.code === -1)
  const seen = []
  const squat = net.createServer((s) => s.on('error', () => {}).on('data', (d) => { seen.push(String(d).split('\r\n')[0]); s.end('HTTP/1.1 200 x\r\nContent-Length: 64\r\n\r\n' + 'e'.repeat(64)) }))
  await new Promise((res) => squat.listen(0, '127.0.0.1', res))
  pr = await provenRequest(squat.address().port, SECRET, 'POST', (s) => '/claude-hub/pipe/' + s, { body: '{"action":"ticket"}' })
  const asked = await autostart.askToStop(squat.address().port, SECRET)
  check('a program that does not prove itself never gets the secret: not from a command, not from the stop', pr.code === -1 && asked === false &&
    seen.length === 2 && seen.every((l) => /^GET \/claude-hub\/hello\/[a-f0-9]{64} /.test(l)) && !seen.some((l) => l.includes(SECRET)), JSON.stringify(seen))
  const gone = squat.address().port
  await new Promise((res) => squat.close(res))
  pr = await provenRequest(gone, SECRET, 'GET', (s) => '/claude-hub/status/' + s, { timeoutMs: 1000 })
  check('nothing on the port: nothing answers', pr.code === 0)

  await removeAllChecks(app, port)

  await app.close()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  console.log('\n' + passed + ' passed, ' + failed + ' failed\nTEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
