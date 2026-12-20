const assert = require('assert')
const fs = require('fs')
const net = require('net')
const os = require('os')
const path = require('path')
const { inTemp } = require('./in-temp')

assert.ok(process.env.CLAUDE_HUB_STAYS_UP_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')

const HOST = 'k7q2x9label.pcid42.example.test'
const LINK = 'd'.repeat(64)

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

async function hubAlone() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-stays-up-'))
  const WEB = path.join(tmp, 'web')
  fs.mkdirSync(path.join(WEB, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(WEB, 'index.html'), '<!doctype html><title>Awaydesk</title>')
  fs.writeFileSync(path.join(WEB, 'pair.html'), '<!doctype html><title>Sign in</title>')
  process.env.CLAUDE_HUB_WEB = WEB
  const http = require('http')
  const servers = []
  const made = http.createServer
  http.createServer = (...a) => { const s = made(...a); servers.push(s); return s }
  const { createServer } = require('../src/server')
  const { Hub } = require('../src/sessions')
  const { Devices } = require('../src/devices')
  const devicesPath = path.join(tmp, 'devices.json')
  const devices = new Devices(devicesPath)
  const check = devices.check.bind(devices)
  let throwing = false
  devices.check = (t) => { if (throwing) throw new Error('made to fail by the test'); return check(t) }
  const dev = devices.add('Test phone', 'Mozilla/5.0')
  const logged = []
  let listed = []
  let rounds = 0
  const chats = { list: () => { rounds++; return listed }, recent: () => [] }
  const transcript = path.join(tmp, 'chat.jsonl')
  const app = createServer({ token: LINK, hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(tmp, 'play'),
    devices, statePath: path.join(tmp, 'state.json'), uploadsDir: path.join(tmp, 'uploads'), log: (s) => logged.push(s), pipeDir: null, chats, tailMs: 50,
    localApps: { list: async () => [] }, pipeHost: HOST, pcWindows: true, shotEveryMs: 0, clipEveryMs: 0, pcRun: async () => ({ stdout: '' }),
    sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null } })
  const [{ port: local }] = await app.listen(['127.0.0.1'], 0)
  const [{ port: tailnet }] = await app.listen(['127.0.0.1'], 0, { proxied: true })
  const { keepRunning } = require('../src/server')
  if (typeof keepRunning === 'function') keepRunning((s) => logged.push(s))
  let n = 0
  const fds = []
  const pipe = net.createServer((sock) => app.acceptPipe(sock, { address: 'phone-' + ++n, servername: HOST }))
  await new Promise((r) => pipe.listen(0, '127.0.0.1', r))
  process.on('message', async (m) => {
    if (m.t === 'throw') { throwing = m.on; process.send({ t: 'throw' }) } else if (m.t === 'log') process.send({ t: 'log', lines: logged })
    else if (m.t === 'code') { devices.newCode(); process.send({ t: 'code' }) }
    else if (m.t === 'reject') { Promise.reject(new TypeError('carried ' + LINK)); setTimeout(() => process.send({ t: 'reject' }), 100) }
    else if (m.t === 'chat') {
      fs.writeFileSync(transcript, JSON.stringify({ type: 'user', sessionId: 's1', uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Hello' } }) + '\n')
      listed = [{ id: 'c:s1', sessionId: 's1', name: 's1', title: 'A chat', cwd: tmp, status: 'idle', source: 'VS Code', updatedAt: Date.now(), readonly: true, file: transcript }]
      app.rescan(true)
      process.send({ t: 'chat' })
    } else if (m.t === 'breakChat') {
      fs.appendFileSync(transcript, JSON.stringify({ type: 'user', sessionId: 's1', uuid: 'u2', timestamp: new Date().toISOString(), message: { role: 'user', content: 'More' } }) + '\n')
      const open = fs.openSync
      fs.openSync = (f, ...rest) => { if (f === transcript) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); return open(f, ...rest) }
      process.send({ t: 'breakChat' })
    } else if (m.t === 'uploadFault') {
      const { Uploads } = require('../src/uploads')
      const dir = path.join(tmp, 'uploads-fault')
      const source = new (require('stream').PassThrough)()
      const saving = new Uploads(dir).save(source, 'a.txt', 'text/plain')
      fs.mkdirSync(path.join(dir, fs.readdirSync(dir)[0], 'meta.json'))
      source.end('hello')
      let said
      try { said = (await saving) ? 'kept' : 'refused' } catch (e) { said = 'failed (' + (e && e.code) + ')' }
      process.send({ t: 'uploadFault', said })
    } else if (m.t === 'scanThrow') {
      if (!app.hub.listAsBuilt) app.hub.listAsBuilt = app.hub.list
      app.hub.list = m.on ? () => { throw new Error('made to fail by the test') } : app.hub.listAsBuilt
      process.send({ t: 'scanThrow', rounds })
    } else if (m.t === 'portFault') {
      setImmediate(() => { for (const s of servers) if (s.listening) for (let i = 0; i < 2; i++) s.emit('error', Object.assign(new Error('made by the test'), { code: 'EMFILE' })) })
      setTimeout(() => process.send({ t: 'portFault', servers: servers.filter((s) => s.listening).length }), 100)
    } else if (m.t === 'download') {
      const file = path.join(tmp, 'download.txt')
      fs.writeFileSync(file, 'hello')
      app.files.forDownload = async () => { const fd = fs.openSync(file, 'r'); fds.push(fd); return { fd, size: 5, type: 'text/plain; charset=utf-8', inline: false, name: m.bad ? 'a\ud800' : 'download.txt' } }
      process.send({ t: 'download' })
    } else if (m.t === 'fds') {
      process.send({ t: 'fds', open: fds.filter((fd) => { try { fs.fstatSync(fd); return true } catch { return false } }).length, opened: fds.length })
    }
    else if (m.t === 'stop') {
      pipe.close()
      app.close().then(() => { app.hub.closeAll(); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); process.exit(0) }, () => process.exit(0))
    }
  })
  process.send({ t: 'up', ports: { local, tailnet, pipe: pipe.address().port }, token: dev.token, tmp })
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
  const up = await until(() => msgs.find((m) => m.t === 'up') || exitCode !== null, 30000)
  if (!up || exitCode !== null) { child.kill(); return { alive: false, why: 'the Hub alone did not start ' + (/ERR_[A-Z_]+/.exec(err) || [''])[0] } }
  const ask = async (m) => { const k = msgs.length; if (exitCode !== null || !child.connected) return {}; child.send(m, () => {}); return (await until(() => msgs.slice(k).find((x) => x.t === m.t), 5000)) || {} }
  const send = (way, raw) => new Promise((resolve) => {
    const s = net.connect(up.ports[way], '127.0.0.1')
    const out = { data: '' }
    let done = false
    const end = () => { if (done) return; done = true; out.status = Number((/^HTTP\/1\.1 (\d{3})/.exec(out.data) || [])[1]) || 0; s.destroy(); resolve(out) }
    s.on('connect', () => s.write(raw))
    s.on('data', (d) => { out.data += d })
    s.on('error', () => {})
    s.on('close', end)
    setTimeout(end, 3000)
  })
  const hostOf = (way) => (way === 'pipe' ? HOST : way === 'tailnet' ? 'pc.tail1234.ts.net' : '127.0.0.1:' + up.ports.local)
  const request = (way, method, p, headers, body) => send(way, method + ' ' + p + ' HTTP/1.1\r\nHost: ' + hostOf(way) + '\r\n' +
    Object.entries(Object.assign({ Connection: 'close' }, headers || {})).filter(([, v]) => v !== null).map(([k, v]) => k + ': ' + v + '\r\n').join('') +
    (body ? 'Content-Length: ' + Buffer.byteLength(body) + '\r\n' : '') + '\r\n' + (body || ''))
  let out
  try { out = await fn({ send, request, ask, ports: up.ports, token: up.token, origin: (way) => (way === 'local' ? 'http://' : 'https://') + hostOf(way) }) } catch (e) { out = { failed: e && e.message } }
  await sleep(300)
  const alive = exitCode === null
  const why = alive ? '' : 'ended with exit code ' + exitCode + ', ' + [(/^(\w*Error)\b/m.exec(err) || [])[1], ...new Set(err.match(/ERR_[A-Z_]+/g) || [])].filter(Boolean).join(' ')
  if (alive) { child.send({ t: 'stop' }, () => {}); await until(() => exitCode !== null, 5000) }
  if (exitCode === null) child.kill()
  fs.rmSync(up.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  return Object.assign({ alive, why }, out)
}

const COOKIE = (way, token) => (way === 'pipe' ? '__Host-hub=' : 'hub=') + token
const WAYS = ['local', 'tailnet', 'pipe']
const UPGRADE = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' }

async function main() {
  console.log('An address new URL can\'t read (the Hub alone in a process of its own)')
  for (const way of WAYS) {
    for (const p of ['//', '//a%20b', '//[']) {
      let r = await alone(async (x) => ({ status: (await x.request(way, 'GET', p)).status, after: (await x.request(way, 'GET', '/via')).status }))
      const expected = way === 'pipe' ? 0 : 400
      check(way + ': GET ' + p + ' is ' + (expected ? 'answered 400' : 'dropped without an answer') + ', and the Hub is still running and answering', r.alive && r.status === expected && r.after === 200, r.why || r.failed || r.status + ' ' + r.after)
      r = await alone(async (x) => ({ status: (await x.request(way, 'GET', p, Object.assign({ Origin: x.origin(way), Cookie: COOKIE(way, x.token) }, UPGRADE))).status,
        after: (await x.request(way, 'GET', '/via')).status }))
      check(way + ': an upgrade to ' + p + ' is dropped, and the Hub is still running and answering', r.alive && r.status === 0 && r.after === 200, r.why || r.failed || r.status + ' ' + r.after)
    }
  }

  console.log('\nA fault inside a handler ends that one connection only')
  for (const way of WAYS) {
    const r = await alone(async (x) => {
      await x.ask({ t: 'throw', on: true })
      const one = await x.request(way, 'GET', '/', { Cookie: COOKIE(way, x.token) })
      const two = await x.request(way, 'GET', '/ws', Object.assign({ Origin: x.origin(way), Cookie: COOKIE(way, x.token) }, UPGRADE))
      await x.ask({ t: 'throw', on: false })
      const after = await x.request(way, 'GET', '/', { Cookie: COOKIE(way, x.token) })
      return { one: one.status, two: two.status, after: after.status, lines: (await x.ask({ t: 'log' })).lines || [], token: x.token }
    })
    check(way + ': a request and an upgrade that throw inside end their own connections, and the Hub keeps running and signs the device in after',
      r.alive && r.one === 0 && r.two === 0 && r.after === 200, r.why || r.failed || [r.one, r.two, r.after].join())
    const said = (r.lines || []).filter((l) => /could not be handled/.test(l))
    check(way + ': each is logged by the error\'s kind only, with nothing the request carried',
      said.length === 2 && said.every((l) => /\(Error\)$/.test(l) && !l.includes(r.token) && !l.includes('made to fail')), JSON.stringify(said))
  }

  console.log('\nA file sent from a device whose name is cut in the middle of a character')
  {
    const name = '\u{1F600}'.repeat(50) + 'a'
    const r = await alone(async (x) => {
      const sent = await x.request('local', 'POST', '/upload?name=' + encodeURIComponent(name) + '&type=text%2Fplain', { Cookie: COOKIE('local', x.token), Origin: x.origin('local') }, 'hello')
      const id = (/"id":"([0-9a-f-]{36})"/.exec(sent.data) || [])[1]
      const got = id ? await x.request('local', 'GET', '/uploads/' + id, { Cookie: COOKIE('local', x.token) }) : { status: -1, data: '' }
      return { sent: sent.status, got: got.status, disposition: (/^content-disposition: (.*)$/im.exec(got.data) || [])[1] || '', after: (await x.request('local', 'GET', '/via')).status }
    })
    check('it is kept, and fetching it back answers 200 with a name the header can carry, and the Hub keeps running',
      r.alive && r.sent === 200 && r.got === 200 && r.after === 200 && /filename\*=UTF-8''/.test(r.disposition), r.why || r.failed || [r.sent, r.got, r.after].join())
  }

  console.log('\nA chat\'s name with half a character, as a device can send it, exported')
  {
    const chatExport = require('../src/export')
    for (const title of ['\ud800abc', 'abc\udfff', 'x\ud83d']) {
      let d = null
      try { d = chatExport.disposition(chatExport.safeFileName(title)) } catch (e) { d = e.name }
      check('the download\'s name for ' + JSON.stringify(title) + ' is one the header can carry', typeof d === 'string' && /^attachment; filename="[\x20-\x7e]*"; filename\*=UTF-8''[\x21-\x7e]+$/.test(d), d)
    }
  }

  const caughtLate = (lines) => (lines || []).filter((l) => /background task failed/.test(l))

  console.log('\nThe live connection: what a signed-in device sends over it ends that connection at most')
  {
    const WebSocket = require('ws')
    const live = (x, data, opts, want) => new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:' + x.ports.local + '/ws', { headers: { Cookie: COOKIE('local', x.token), Origin: x.origin('local') } })
      const r = { closed: null, got: null }
      ws.on('open', () => ws.send(data, opts || {}))
      ws.on('message', (d) => { let m = null; try { m = JSON.parse(String(d)) } catch {  } if (m && want && m.type === want) { r.got = m; ws.close() } })
      ws.on('close', (code) => { r.closed = code; resolve(r) })
      ws.on('error', () => {})
      setTimeout(() => { try { ws.terminate() } catch {  } resolve(r) }, 4000)
    })
    const after = async (x) => ({ after: (await x.request('local', 'GET', '/via')).status, lines: (await x.ask({ t: 'log' })).lines || [] })
    let r = await alone(async (x) => Object.assign(await live(x, 'x'.repeat(3 * 1024 * 1024)), await after(x)))
    check('a message of 3 MB (over the connection\'s limit) closes that connection with 1009, and the Hub keeps running and answering',
      r.alive && r.closed === 1009 && r.after === 200, r.why || r.failed || [r.closed, r.after].join())
    check('and it is logged by the kind of fault only, never left to the net', (r.lines || []).some((l) => /^a live connection was closed after a fault \(\w+\)$/.test(l)) && !caughtLate(r.lines).length, JSON.stringify(r.lines))
    r = await alone(async (x) => Object.assign(await live(x, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), { binary: false }), await after(x)))
    check('a broken frame (text that is not UTF-8) closes that connection, and the Hub keeps running and answering', r.alive && r.closed === 1007 && r.after === 200, r.why || r.failed || [r.closed, r.after].join())
    r = await alone(async (x) => Object.assign(await live(x, JSON.stringify({ type: 'prompts', reqId: 'r1', text: '中'.repeat(100000) }), null, 'promptsResult'), await after(x)))
    check('a message of 100,000 characters of 3 bytes each gets through and is answered, and the Hub keeps running',
      r.alive && r.got && r.got.reqId === 'r1' && r.got.ok === true && r.after === 200, r.why || r.failed || [r.closed, !!r.got, r.after].join())
    r = await alone(async (x) => Object.assign(await live(x, JSON.stringify({ type: 'clipSet', reqId: 'r2', text: '\u0001'.repeat(200 * 1024) }), null, 'clipSetResult'), await after(x)))
    check('a clipboard text of 200 KB written as JSON at six bytes a character gets through and is answered', r.alive && r.got && r.got.reqId === 'r2' && r.after === 200, r.why || r.failed || [r.closed, !!r.got, r.after].join())
    r = await alone(async (x) => {
      const opened = []
      for (let i = 0; i < 19; i++) {
        const ws = new WebSocket('ws://127.0.0.1:' + x.ports.local + '/ws', { headers: { Cookie: COOKIE('local', x.token), Origin: x.origin('local') } })
        const one = { ws, hello: false, closed: false }
        ws.on('message', (d) => { if (/"type":"hello"/.test(String(d))) one.hello = true })
        ws.on('close', () => { one.closed = true })
        ws.on('error', () => {})
        opened.push(one)
        await until(() => one.hello || one.closed, 3000)
      }
      await sleep(300)
      const out = { open: opened.filter((o) => !o.closed).length, ended: opened.map((o, i) => (o.closed ? i : -1)).filter((i) => i >= 0), hellos: opened.filter((o) => o.hello).length }
      for (const o of opened) { try { o.ws.terminate() } catch {  } }
      return Object.assign(out, await after(x))
    })
    check('19 live connections of one device: every one opens, the 3 oldest are ended, 16 stay, and the Hub keeps answering',
      r.alive && r.hellos === 19 && r.open === 16 && (r.ended || []).join() === '0,1,2' && r.after === 200, r.why || r.failed || JSON.stringify([r.open, r.ended, r.hellos, r.after]))
  }

  console.log('\nA pairing request with a code or ticket that is not text, while a pairing code is showing')
  {
    const bodies = ['{"code":{"toString":1}}', '{"code":{}}', '{"code":[1,2,3,4,5,6]}', '{"code":true}', '{"ticket":{"toString":1},"code":{"toString":1}}', '{"ticket":["a"]}', '5', '"123456"', 'null']
    for (const way of ['local', 'tailnet']) {
      const r = await alone(async (x) => {
        await x.ask({ t: 'code' })
        const said = []
        for (const b of bodies) said.push((await x.request(way, 'POST', '/pair', { Origin: x.origin(way), 'Content-Type': 'application/json' }, b)).status)
        return Object.assign({ said }, await (async () => ({ after: (await x.request(way, 'GET', '/via')).status, lines: (await x.ask({ t: 'log' })).lines || [] }))())
      })
      check(way + ': each gets the ordinary refusal (403), and the Hub keeps running and answering', r.alive && r.said.every((s) => s === 403) && r.after === 200, r.why || r.failed || [JSON.stringify(r.said), r.after].join())
      check(way + ': and none of them is left to the net', r.alive && !caughtLate(r.lines).length, JSON.stringify(r.lines))
    }
    const r = await alone(async (x) => {
      await x.ask({ t: 'code' })
      const said = (await x.request('pipe', 'POST', '/pair', { Origin: x.origin('pipe'), 'Content-Type': 'application/json' }, '{"ticket":{"toString":1},"code":{"toString":1}}')).status
      return { said, after: (await x.request('pipe', 'GET', '/via')).status }
    })
    check('pipe: the same is refused (403), and the Hub keeps running', r.alive && r.said === 403 && r.after === 200, r.why || r.failed || [r.said, r.after].join())
  }

  console.log('\nThe net under every rejected promise, from the moment the Hub is listening')
  {
    const r = await alone(async (x) => { await x.ask({ t: 'reject' }); return { after: (await x.request('local', 'GET', '/via')).status, lines: (await x.ask({ t: 'log' })).lines || [] } })
    check('a promise rejected with nobody listening no longer ends the Hub', r.alive && r.after === 200, r.why || r.failed || r.after)
    check('it is logged by the kind of error only, with nothing it carried', caughtLate(r.lines).length === 1 && caughtLate(r.lines)[0] === 'a background task failed (TypeError)', JSON.stringify(r.lines))
  }

  console.log('\nClaude Code\'s hooks, with fields that are not text')
  {
    const r = await alone(async (x) => {
      const said = []
      for (const [kind, body] of [['notification', '{"session_id":"s","notification_type":{"toString":1}}'], ['permission', '{"session_id":"s","tool_name":{"toString":1}}'], ['pretooluse', '{"session_id":"s","tool_name":{"toString":1}}']]) {
        said.push((await x.request('local', 'POST', '/claude-hub/hooks/' + 'f'.repeat(64) + '/' + kind, { 'Content-Type': 'application/json' }, body)).status)
      }
      return { said, after: (await x.request('local', 'GET', '/via')).status, lines: (await x.ask({ t: 'log' })).lines || [] }
    })
    check('each is answered, and the Hub keeps running and answering', r.alive && r.said.every((s) => s === 200) && r.after === 200, r.why || r.failed || [JSON.stringify(r.said), r.after].join())
    check('and none of them is left to the net', r.alive && !caughtLate(r.lines).length, JSON.stringify(r.lines))
  }

  console.log('\nWork that ends a moment later: an upload\'s last write, a followed chat')
  {
    let r = await alone(async (x) => ({ said: (await x.ask({ t: 'uploadFault' })).said, after: (await x.request('local', 'GET', '/via')).status }))
    check('an upload whose last write fails is refused, and the Hub keeps running', r.alive && /^failed/.test(r.said || '') && r.after === 200, r.why || r.failed || [r.said, r.after].join())
    r = await alone(async (x) => {
      await x.ask({ t: 'chat' })
      const WebSocket = require('ws')
      const ws = new WebSocket('ws://127.0.0.1:' + x.ports.local + '/ws', { headers: { Cookie: COOKIE('local', x.token), Origin: x.origin('local') } })
      ws.on('error', () => {})
      let history = false
      ws.on('message', (d) => { if (/"type":"history"/.test(String(d))) history = true })
      await new Promise((res) => { ws.on('open', res); setTimeout(res, 3000) })
      ws.send(JSON.stringify({ type: 'open', id: 'c:s1' }))
      await until(() => history, 3000)
      await x.ask({ t: 'breakChat' })
      await sleep(500)
      const open = ws.readyState === 1
      ws.close()
      return { history, open, after: (await x.request('local', 'GET', '/via')).status }
    })
    check('a followed chat whose file can\'t be opened for a moment (another program holds it) is looked at again later, and the Hub keeps running', r.alive && r.history && r.after === 200, r.why || r.failed || [r.history, r.after].join())
  }

  console.log('\nNames Windows keeps for devices')
  {
    const r = await alone(async (x) => {
      const said = []
      for (const p of ['/assets/CON', '/assets/NUL.js', '/assets/COM1', '/assets/AUX', '/assets/PRN', '/assets/LPT1', '/assets/con.css']) said.push((await x.request('local', 'GET', p)).status)
      return { said, after: (await x.request('local', 'GET', '/via')).status }
    })
    check('the app\'s public files are served only by names really in its folder: each of these is 404', r.alive && r.said.every((s) => s === 404) && r.after === 200, r.why || r.failed || JSON.stringify(r.said))
    const { safeName } = require('../src/uploads')
    const names = ['CON', 'nul.txt', 'COM1', 'aux.tar.gz', 'Prn', 'LPT9.log', 'CONIN$', 'conout$.txt', 'COM¹', 'con.' + '\u{1F600}'.repeat(48), 'nul .txt', 'CON  .png']
    const made = names.map((n) => safeName(n))
    check('an upload is never kept under one of them, with or without spaces before the dot', made.every((n) => !/^\s*(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)\s*(\..*)?$/i.test(n)) && made.every((n) => safeName(n) === n) &&
      made.every((n) => { try { return !!encodeURIComponent(n) } catch { return false } }), JSON.stringify(made))
    check('and ordinary names stay as they were', ['console.log', 'CONTRACT.pdf', 'com10.txt', 'a.txt', 'con txt', 'nul x.txt'].every((n) => safeName(n) === n))
    const long = 'a' + ' .'.repeat(15000) + 'b.txt'
    const began = Date.now()
    const cut = safeName(long)
    check('a name with a long run of dots and spaces inside costs next to nothing (it is shortened first)', Date.now() - began < 50 && cut.length <= 100 && cut.endsWith('b.txt'), (Date.now() - began) + ' ms')
  }

  console.log('\nThe scan that runs every 2 seconds')
  {
    const r = await alone(async (x) => {
      const before = (await x.ask({ t: 'scanThrow', on: true })).rounds
      await sleep(4500)
      const during = (await x.ask({ t: 'scanThrow', on: false })).rounds
      await sleep(2500)
      return { rounds: during - before, after: (await x.request('local', 'GET', '/via')).status, lines: (await x.ask({ t: 'log' })).lines || [], token: x.token }
    })
    check('a round of it that goes wrong does not end the Hub, and the next round runs', r.alive && r.rounds >= 2 && r.after === 200, r.why || r.failed || [r.rounds, r.after].join())
    const said = (r.lines || []).filter((l) => /scan/.test(l))
    check('it is logged by the kind of error only, once for rounds that go wrong one after another', said.length === 1 && said[0] === 'the scan of the chats failed (Error)' && !caughtLate(r.lines).length, JSON.stringify(r.lines))
  }

  console.log('\nA download that goes wrong after its file is open')
  {
    const r = await alone(async (x) => {
      const get = () => x.request('local', 'GET', '/file?chat=c&path=p', { Cookie: COOKIE('local', x.token) })
      await x.ask({ t: 'download', bad: true })
      const said = []
      for (let i = 0; i < 3; i++) said.push((await get()).status)
      await x.ask({ t: 'download', bad: false })
      const good = await get()
      await sleep(200)
      return { said, good: good.status, body: good.data.split('\r\n\r\n').slice(1).join(''), fds: await x.ask({ t: 'fds' }) }
    })
    check('each answers 500 and gives its turn back: a device\'s two turns are not used up, and its next download is served', r.alive && r.said.every((s) => s === 500) && r.good === 200 && r.body === 'hello', r.why || r.failed || [JSON.stringify(r.said), r.good].join())
    check('and every file it opened is closed', r.fds && r.fds.opened >= 4 && r.fds.open === 0, JSON.stringify(r.fds))
  }

  console.log('\nA listening port\'s own fault, later')
  {
    const r = await alone(async (x) => {
      const n = (await x.ask({ t: 'portFault' })).servers
      return { n, after: (await x.request('local', 'GET', '/via')).status, also: (await x.request('tailnet', 'GET', '/via')).status, lines: (await x.ask({ t: 'log' })).lines || [] }
    })
    check('this PC\'s port and Tailscale\'s each report two faults, and the Hub keeps running and answering on both', r.alive && r.n === 2 && r.after === 200 && r.also === 200, r.why || r.failed || [r.n, r.after, r.also].join())
    const said = (r.lines || []).filter((l) => /port/.test(l))
    check('each is logged by its kind only', said.length === 4 && said.every((l) => l === 'a port of the Hub had a fault (EMFILE)'), JSON.stringify(r.lines))

    const http = require('http')
    const { Sharing } = require('../src/sharing')
    const appSrv = http.createServer((req, res) => res.end('app'))
    await new Promise((res) => appSrv.listen(0, '127.0.0.1', res))
    const APP = appSrv.address().port
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-stays-up-share-'))
    const logged = []
    const sh = new Sharing({ apps: { get: async (p) => (p === APP ? { port: p, host: '127.0.0.1' } : null) }, hubPorts: [1], mode: 'proxy', identity: async () => ({ name: 'pc.example.test', login: 'me', ips: new Set(['127.0.0.1']) }),
      isDebugger: async () => false, addresses: () => ['127.0.0.1'], statePath: path.join(dir, 'sharing.json'), log: (s) => logged.push(s) })
    let ended = null
    let answered = 0
    try {
      const shared = await sh.share(APP)
      const srv = sh.shared.get(APP).servers[0]
      try { for (let i = 0; i < 2; i++) srv.emit('error', Object.assign(new Error('made by the test'), { code: 'EMFILE' })) } catch (e) { ended = e.code || e.name }
      answered = await new Promise((res) => http.get(shared.phoneUrl, (g) => { g.resume(); res(g.statusCode) }).on('error', () => res(0)))
    } catch (e) { ended = 'share: ' + (e && e.message) }
    await sh.stopAll()
    appSrv.close()
    fs.rmSync(dir, { recursive: true, force: true })
    check('a shared app\'s proxy port reporting two faults does not end the Hub, and is logged by its kind only', ended === null && answered === 200 &&
      logged.filter((l) => /fault/.test(l)).length === 2 && logged.filter((l) => /fault/.test(l)).every((l) => l === 'a shared app\'s port had a fault (EMFILE)'), [ended, answered, JSON.stringify(logged)].join(' '))
  }

  console.log('\nThe Hub\'s real start (src/server.js, in a throwaway home, on ports of its own)')
  {
    const cp = require('child_process')
    const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) })
    const start = async (port, preload, wantRunning) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-stays-up-start-'))
      const env = { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PATH: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), TEMP: os.tmpdir(), TMP: os.tmpdir(),
        HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
        CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_PORT: String(port), CLAUDE_HUB_PROXY_PORT: String(await freePort()) }
      if (process.platform !== 'win32') { delete env.SystemRoot; env.PATH = '/usr/bin:/bin' }
      const child = cp.spawn(process.execPath, (preload ? ['-r', preload] : []).concat([path.join(__dirname, '..', 'src', 'server.js')]), { env, windowsHide: true })
      let said = ''
      let exit = null
      child.stdout.on('data', (d) => { said += d })
      child.stderr.on('data', (d) => { said += d })
      child.on('exit', (c) => { exit = c === null ? 'signal' : c })
      await until(() => exit !== null || wantRunning.test(said), 30000)
      await sleep(500)
      const via = exit === null ? await new Promise((res) => require('http').get({ host: '127.0.0.1', port, path: '/via', agent: false, timeout: 3000 }, (g) => { g.resume(); res(g.statusCode) })
        .on('timeout', function () { this.destroy(); res(0) }).on('error', () => res(0))) : 0
      const out = { exit, said, via }
      if (exit === null) { child.kill(); await until(() => exit !== null, 5000) }
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      return out
    }
    const port = await freePort()
    let r = await start(port, path.join(__dirname, 'stays-up-start.js'), /background task failed/)
    check('once it is running, a promise rejected with nobody listening is caught by its own net: logged by the kind only, and it keeps running and answering',
      r.exit === null && r.via === 200 && /a background task failed \(TypeError\)/.test(r.said) && !r.said.includes('made by the test'), 'exit ' + r.exit + ', ' + r.via + ', ' + r.said.slice(0, 300))
    const taken = net.createServer()
    await new Promise((res) => taken.listen(0, '127.0.0.1', res))
    r = await start(taken.address().port, null, /(?!)/)
    taken.close()
    check('a port that is taken still fails the start, with its sentence and exit code 1', r.exit === 1 && /Awaydesk is already running/.test(r.said), 'exit ' + r.exit + ', ' + r.said.slice(0, 300))
  }

  console.log('\nThe most one message may be, written in the Hub and in the page')
  {
    const limit = (file) => {
      const m = /^const MAX_MESSAGE_BYTES = ([\d *]+)$/m.exec(fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n'))
      return m ? m[1].split('*').reduce((a, b) => a * Number(b), 1) : null
    }
    const hub = limit('src/server.js')
    const page = limit('web/src/core/hub.ts')
    check('the two numbers are the same', hub > 0 && hub === page, hub + ' ' + page)
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

if (process.argv[2] === 'hub-alone') hubAlone().catch(() => process.exit(3))
else main().catch((e) => { console.error(e); process.exit(1) })
