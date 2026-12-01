const EventEmitter = require('events')
const https = require('https')
const path = require('path')
const { check, makeCerts, sleep, until, lookupLocal, fakeTimers } = require('./pipe-helpers')
const { PipeClient, START_LEN } = require('../src/pipe/client')
const { newIdentity } = require('../src/pipe/identity')

const sections = []
const section = (name, fn) => sections.push([name, fn])

function startFrame(n, bad) {
  const b = Buffer.alloc(START_LEN)
  b.write(bad ? 'XXXX' : 'HPS1', 0, 'ascii')
  b.writeUInt16BE(40000 + (n % 20000), 6)
  b[18] = 0xff; b[19] = 0xff; b[20] = 203; b[21] = 0; b[22] = 113; b[23] = n % 250
  b.writeUInt32BE(n, 24)
  return b
}

function hostileWs(ready, all) {
  return class extends EventEmitter {
    constructor() { super(); this.readyState = 0; all.push(this); setImmediate(() => { this.readyState = 1; this.emit('open') }) }
    send(s) {
      const m = JSON.parse(s)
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

async function hostileRelay(certs, mode) {
  const seen = { upgrades: 0, acked: 0, held: new Set() }
  const srv = https.createServer({ key: certs.leaves.relay.key, cert: certs.leaves.relay.cert })
  srv.on('upgrade', (req, sock) => {
    seen.upgrades++
    sock.on('error', () => {})
    sock.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: hubpipe-data\r\n\r\n')
    seen.held.add(sock)
    sock.once('close', () => {
      seen.held.delete(sock)
      if (mode.needOnClose) setImmediate(() => mode.ctl[0] && mode.ctl[0].say({ t: 'need', n: 64 }))
    })
    if (mode.closeAtOnce) { setImmediate(() => sock.destroy()); return }
    if (mode.limit && seen.upgrades > mode.limit) return
    sock.write(startFrame(seen.upgrades, mode.bad))
    sock.once('data', (d) => {
      if (d[0] === 0x06) { seen.acked++; seen.ackedAt = Date.now() }
      if ((d[0] === 0x06 && mode.closeOnAck) || mode.closeAfterStart) sock.destroy()
    })
  })
  await new Promise((r) => srv.listen(9446, '127.0.0.1', r))
  seen.close = () => new Promise((r) => { for (const s of seen.held) s.destroy(); srv.closeAllConnections && srv.closeAllConnections(); srv.close(() => r()) })
  return seen
}

section('S1: a relay that floods START cannot make the PC open and hold connections without end', async () => {
  const certs = makeCerts([{ name: 'relay', sans: ['DNS:relay.example.test'] }])
  const identity = newIdentity()
  const run = async (ready, mode, fn) => {
    const relay = await hostileRelay(certs, mode)
    const ctl = []
    const phones = []
    const logs = []
    const c = new PipeClient({ relay: 'wss://relay.example.test:9446', identity, labelHash: 'h'.repeat(64), ca: certs.ca, lookup: lookupLocal,
      WebSocket: hostileWs(ready, ctl), onPhone: (sock) => { phones.push(sock); sock.on('error', () => {}) } })
    c.on('log', (s) => logs.push(s))
    c.start()
    try { await fn({ c, relay, ctl, phones, logs }) } finally {
      c.stop()
      for (const s of phones) s.destroy()
      await relay.close()
    }
  }

  await run({ pool: 4, maxStreams: 10 }, {}, async ({ c, relay, phones, ctl, logs }) => {
    await until(() => c.busy >= 10, 5000)
    await sleep(1500)
    const first = { upgrades: relay.upgrades, mem: process.memoryUsage().heapUsed }
    check('every START answered up to the cap (min of maxStreams 10 and 64), not one more', c.busy === 10 && relay.acked === 10 && phones.length === 10, c.busy + ' ' + relay.acked + ' ' + phones.length)
    check('... no replacement is opened at the cap: the relay saw a bounded number of connections', relay.upgrades <= 10 + 4 + 4, String(relay.upgrades))
    for (let i = 0; i < 200; i++) ctl[0].say({ t: 'need', n: 64 })
    await sleep(1000)
    check('... a flood of need opens nothing at the cap', relay.upgrades === first.upgrades && c.busy === 10 && c.opening === 0, relay.upgrades + ' ' + first.upgrades + ' ' + c.opening)
    check('... said once in the log, in plain words', logs.filter((l) => /the most this PC takes/.test(l)).length === 1, logs.join(' | '))
    phones[0].destroy(); phones[1].destroy()
    await until(() => relay.acked >= 12, 5000)
    await sleep(1500)
    check('two phone connections end: two more are answered, the cap holds', relay.acked === 12 && c.busy === 10, relay.acked + ' ' + c.busy)
  })

  await run({ pool: 8, maxStreams: 5000 }, {}, async ({ c, relay }) => {
    await until(() => c.busy >= 64, 10000)
    await sleep(1500)
    const mem1 = process.memoryUsage().heapUsed
    const up1 = relay.upgrades
    await sleep(2000)
    check('with maxStreams 5000 the cap is 64', c.busy === 64 && relay.acked === 64, c.busy + ' ' + relay.acked)
    check('... and it stays flat: no new connections in 2 more seconds', relay.upgrades === up1 && c.opening === 0 && c.idle.size === 0, relay.upgrades + ' ' + up1)
    check('... memory flat too (under 20 MB more)', process.memoryUsage().heapUsed - mem1 < 20 * 1024 * 1024)
  })

  await run({ pool: 4, maxStreams: 64 }, { bad: true }, async ({ c, relay }) => {
    await sleep(2500)
    check('a relay sending only bad STARTs: nothing answered, at most a pool a second replaced', relay.acked === 0 && c.busy === 0 && relay.upgrades <= 4 * 4, String(relay.upgrades))
  })
  certs.cleanup()
})

section('R3: a relay that answers and closes at once cannot set the PC\'s pace; an honest burst is not slowed', async () => {
  const { START_RATE, START_BURST } = require('../src/pipe/client')
  const certs = makeCerts([{ name: 'relay', sans: ['DNS:relay.example.test'] }])
  const identity = newIdentity()
  const run = async (ready, mode, fn) => {
    const ctl = []
    mode.ctl = ctl
    const relay = await hostileRelay(certs, mode)
    const phones = []
    const logs = []
    const c = new PipeClient({ relay: 'wss://relay.example.test:9446', identity, labelHash: 'h'.repeat(64), ca: certs.ca, lookup: lookupLocal,
      WebSocket: hostileWs(ready, ctl), onPhone: (sock) => { phones.push(sock); sock.on('error', () => {}) } })
    c.on('log', (s) => logs.push(s))
    c.start()
    try { await fn({ c, relay, phones, logs, ctl }) } finally {
      c.stop()
      for (const s of phones) s.destroy()
      await relay.close()
    }
  }
  check('the limit is 20 a second with 60 at once', START_RATE === 20 && START_BURST === 60)
  const t0 = Date.now()
  await run({ pool: 32, maxStreams: 64 }, { closeOnAck: true }, async ({ c, relay, logs }) => {
    const most = () => START_BURST + START_RATE * (Date.now() - t0) / 1000 + 2
    await sleep(1000)
    const a1 = relay.acked
    const m1 = most()
    await sleep(3000)
    const a2 = relay.acked
    const m2 = most()
    check('answered at most the burst and 20 a second after the first second', a1 <= m1, a1 + ' of ' + m1.toFixed(1))
    check('... and no more than 20 a second after that', a2 <= m2, a2 + ' of ' + m2.toFixed(1))
    check('... said once in the log, in plain words', logs.filter((l) => /faster than 20 a second/.test(l)).length === 1, logs.join(' | '))
    check('... and counted', c.stats().slowed > 0 && c.busy === 0, JSON.stringify(c.stats()))
  })
  await run({ pool: 8, maxStreams: 64 }, { limit: 50 }, async ({ c, relay }) => {
    const t0 = Date.now()
    await until(() => relay.acked >= 50, 5000)
    const ms = relay.ackedAt - t0
    await sleep(300)
    check('an honest burst of 50 phone connections: all answered, none slowed', relay.acked === 50 && c.busy === 50 && !c.stats().slowed, relay.acked + ' ' + c.busy + ' ' + JSON.stringify(c.stats()))
    check('... and quickly (under 2 seconds, sign-in included)', ms < 2000, ms + ' ms')
  })
  const needCase = async (name, mode) => {
    await run({ pool: 32, maxStreams: 64 }, mode, async ({ c, relay, ctl }) => {
      await until(() => ctl[0] && c.session, 3000)
      const t0 = Date.now()
      check(name + ': the pool is filled at once on sign-in', !!(await until(() => relay.upgrades >= 32, 1500)), String(relay.upgrades))
      ctl[0].say({ t: 'need', n: 64 })
      await sleep(Math.max(0, 1000 - (Date.now() - t0)))
      const u0 = relay.upgrades
      const cpu0 = process.cpuUsage()
      const s0 = Date.now()
      await sleep(3000)
      const secs = (Date.now() - s0) / 1000
      const cpu = process.cpuUsage(cpu0)
      const rate = (relay.upgrades - u0) / secs
      const cpuRate = (cpu.user + cpu.system) / 1e6 / secs
      check(name + ': after the first second, new data connections stay near pool + 20 a second', rate <= 32 + START_RATE + 6, rate.toFixed(1) + ' a second')
      check(name + ': ... and the CPU use drops with it (under 0.5 s a second, fake relay included; about 1.1 before)', cpuRate < 0.5, cpuRate.toFixed(2))
    })
  }
  await needCase('(N1) upgraded then closed at once, then need', { closeAtOnce: true, needOnClose: true })
  await needCase('(N2) START at once, closed, then need', { closeAfterStart: true, needOnClose: true })
  certs.cleanup()
})

section('hub4 S1-b: the control line has an allowance, and nothing the relay sends writes to the log without a limit', async () => {
  const { CONTROL_RATE, CONTROL_BURST } = require('../src/pipe/client')
  check('the allowance is 50 a second with 200 at once', CONTROL_RATE === 50 && CONTROL_BURST === 200)
  const identity = newIdentity()
  const client = (ctl, ready, extra) => {
    const c = new PipeClient(Object.assign({ relay: 'wss://relay.example.test:9448', identity, labelHash: 'h'.repeat(64), ca: null, lookup: lookupLocal,
      WebSocket: hostileWs(ready || { pool: 4 }, ctl), onPhone: (sock) => sock.destroy() }, extra || {}))
    c.logs = []
    c.on('log', (s) => c.logs.push(s))
    return c
  }
  {
    const ctl = []
    const c = client(ctl, null, { noData: true })
    const closed = []
    c.on('closed', () => closed.push(Date.now()))
    c.start()
    await until(() => c.session, 3000)
    const t0 = Date.now()
    let sent = 0
    while (Date.now() - t0 < 1200 && !closed.length) { for (let i = 0; i < 1000; i++) { ctl[0].say({ t: 'x' }); sent++ } await new Promise((r) => setImmediate(r)) }
    await until(() => closed.length, 1000)
    check('(X) a flood of tiny control messages: the control connection is closed within about a second', closed.length === 1 && closed[0] - t0 < 1000, (closed[0] - t0) + ' ms, ' + sent + ' sent')
    check('... it waits the usual delay before signing in again, and says so once in the log', c.state === 'retrying' && c.detail.code === 'too-many-messages' && c.retryAt - Date.now() >= 500 && c.logs.filter((l) => /more than 50 messages a second/.test(l)).length === 1, c.state + ' ' + JSON.stringify(c.detail) + ' ' + c.logs.join(' | '))
    let handled = 0
    c.on('notice', () => handled++)
    ctl[0].say({ t: 'notice', code: 'limit-rate' })
    check('... a message still arriving on the closed connection reaches nothing', handled === 0)
    c.stop()
  }
  {
    const ctl = []
    const c = client(ctl, null, { noData: true })
    const closed = []
    c.on('closed', () => closed.push(Date.now()))
    c.start()
    await until(() => c.session, 3000)
    for (let i = 0; i < 60; i++) ctl[0].say({ t: 'need', n: 1 })
    for (const code of ['limit-streams', 'limit-rate', 'limit-bytes', 'limit-label']) ctl[0].say({ t: 'notice', code })
    for (let s = 0; s < 30; s++) { await sleep(100); ctl[0].emit('ping'); ctl[0].say({ t: 'need', n: 1 }); ctl[0].say({ t: 'need', n: 1 }) }
    check('an honest relay at its busiest (60 need at once, then 20 a second, notices, pings) is never cut', closed.length === 0 && c.state === 'online' && !c.stats().flooded, JSON.stringify(c.stats()))
    c.stop()
  }
  {
    const S = require('../src/pipe/service')
    const U = require('./pipe-unit2')
    const pc = await setUpPc('pipe-flood', 'example.test')
    const relay = { ws: [] }
    class Ws extends U.fakeRelayWs([]) { constructor() { super(); relay.ws.push(this) } }
    const logs = []
    const svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, log: (s) => logs.push(s),
      services: { makeClient: U.fakeCa().makeClient, search: async () => [], watchFirstMs: 3600000, WebSocket: Ws,
        lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) } })
    svc.reload()
    await until(() => svc.client && svc.client.session, 3000)
    const before = logs.length
    const msgs = [{ t: 'notice', code: 'limit-label' }, { t: 'notice', code: 'limit-rate' }].map((o) => Buffer.from(JSON.stringify(o)))
    const t0 = Date.now()
    let sent = 0
    while (Date.now() - t0 < 2000) {
      const ws = relay.ws[relay.ws.length - 1]
      if (ws.readyState === 1) for (let i = 0; i < 500; i++) { ws.emit('message', msgs[sent % 2], false); sent++ }
      await new Promise((r) => setImmediate(r))
    }
    const lines = logs.slice(before)
    const noticeLines = lines.filter((l) => /limit was hit|changed too often/.test(l))
    check('(L) a notice flood for 2 seconds writes a handful of log lines, not thousands', sent >= 1000 && lines.length <= 12 && noticeLines.length <= 2, sent + ' sent, ' + lines.length + ' lines: ' + lines.join(' | '))
    svc.close()
    const logs2 = []
    const relay2 = { ws: [] }
    class Ws2 extends U.fakeRelayWs([]) { constructor() { super(); relay2.ws.push(this) } }
    const svc2 = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, log: (s) => logs2.push(s),
      services: { makeClient: U.fakeCa().makeClient, search: async () => [], watchFirstMs: 3600000, WebSocket: Ws2,
        lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) } })
    svc2.reload()
    await until(() => svc2.client && svc2.client.session, 3000)
    for (let i = 0; i < 40; i++) { relay2.ws[0].emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: i % 2 ? 'limit-rate' : 'limit-streams' })), false); await sleep(50) }
    const said = logs2.filter((l) => /limit was hit/.test(l))
    check('... 40 notices in 2 seconds, under the allowance: handled once, the rest counted, the line said once', said.length === 1 && svc2.client.stats().noticesDropped === 39 && logs2.filter((l) => /more often than once every 10 seconds/.test(l)).length === 1 && relay2.ws.length === 1, logs2.join(' | '))
    svc2.client.noticeAt.other = -Infinity
    relay2.ws[0].emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: 'limit-x\n2026 pipe: FAKE LINE ' + 'y'.repeat(60) })), false)
    const last = logs2.filter((l) => /limit was hit/.test(l)).pop()
    check('... a notice code is kept to a-z and -, at most 40 characters, before it is logged', !/\n/.test(last) && /\(limit-xpipe(y+)\)$/.test(last) && /\((.*)\)$/.exec(last)[1].length === 40, JSON.stringify(last))
    svc2.close()
  }
  {
    const certs = makeCerts([{ name: 'relay', sans: ['DNS:relay.example.test'] }])
    const srv = https.createServer({ key: certs.leaves.relay.key, cert: certs.leaves.relay.cert })
    let refusedAt = 0
    srv.on('upgrade', (req, sock) => { refusedAt++; sock.on('error', () => {}); sock.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n') })
    await new Promise((r) => srv.listen(9448, '127.0.0.1', r))
    const ctl = []
    const c = client(ctl, { pool: 32, maxStreams: 64 }, { ca: certs.ca })
    c.takeOpen = () => true
    c.start()
    await until(() => c.session, 3000)
    const t0 = Date.now()
    while (c.stats().dataRefused < 2000 && Date.now() - t0 < 15000) {
      const left = 2000 - c.stats().dataRefused
      if (ctl[0].readyState === 1 && (left > 64 || c.opening === 0)) ctl[0].say({ t: 'need', n: Math.min(64, left) })
      await sleep(left > 64 ? 25 : 5)
    }
    await until(() => c.opening === 0, 3000)
    const n = c.stats().dataRefused
    const said = c.logs.filter((l) => /refused a data connection/.test(l))
    check('(N) 2000 refused data connections write two lines', n === 2000 && said.length === 2 && /\(403, 1 so far\)/.test(said[0]) && /\(403, 1001 so far\)/.test(said[1]), n + ' refused, ' + said.length + ' lines: ' + said.join(' | '))
    check('... and the control line was never cut meanwhile', !c.stats().flooded && ctl.length === 1, JSON.stringify(c.stats()))
    c.stop()
    await new Promise((r) => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(() => r()) })
    certs.cleanup()
  }
  {
    const fs = require('fs')
    const { fileLog } = require('../src/server')
    const file = path.join(process.env.CLAUDE_HUB_HOME, 'flood-hub.log')
    const out = fileLog(file, 64 * 1024)
    for (let i = 0; i < 3000; i++) out('pipe: a line of about a hundred characters, written again and again by something outside ' + i)
    const size = fs.statSync(file).size
    const old = fs.statSync(file + '.1').size
    check('the background log is moved aside past its size while the Hub runs: never much past the limit', size <= 64 * 1024 + 200 && old <= 64 * 1024 + 200 && old > 60 * 1024, size + ' ' + old)
  }
})

section('hub5 N3: a limit-label spaced 10 s by the relay but a little less on arrival is still handled', () => {
  let t = 1000000
  const timers = { setTimeout, clearTimeout, setInterval, clearInterval, now: () => t, mono: () => t }
  const c = new PipeClient({ relay: 'wss://relay.example.test:9449', identity: newIdentity(), labelHash: 'h'.repeat(64), ca: null, lookup: lookupLocal, timers, onPhone: (sock) => sock.destroy() })
  const first = c.takeNotice('limit-label')
  t += 9500
  const close = c.takeNotice('limit-label')
  t += 5000
  const tooSoon = c.takeNotice('limit-label')
  check('a limit-label 9.5 s after the one before is handled, one 5 s after is not', first && close && !tooSoon, [first, close, tooSoon].join(' '))
  const o1 = c.takeNotice('limit-pool')
  t += 9500
  const o2 = c.takeNotice('limit-pool')
  t += 600
  const o3 = c.takeNotice('limit-pool')
  check('other codes keep the full 10 s', o1 && !o2 && o3, [o1, o2, o3].join(' '))
})

section('hub5 N1: the background log keeps its ceiling while another program holds it open', async () => {
  const fs = require('fs')
  const { spawn } = require('child_process')
  const { fileLog } = require('../src/server')
  const max = 64 * 1024
  fs.mkdirSync(process.env.CLAUDE_HUB_HOME, { recursive: true })
  const st = fs.statSync, rn = fs.renameSync
  let stats = 0, renames = 0
  fs.statSync = (...a) => { stats++; return st(...a) }
  fs.renameSync = (...a) => { renames++; return rn(...a) }
  try {
    const hold = (f) => {
      const ps = spawn('powershell.exe', ['-NoProfile', '-Command',
        `$f=[System.IO.File]::Open('${f}','OpenOrCreate','Read','ReadWrite'); Write-Output held; [Console]::In.ReadLine() | Out-Null; $f.Close()`],
        { stdio: ['pipe', 'pipe', 'ignore'] })
      return new Promise((res) => ps.stdout.once('data', () => res(ps)))
    }
    for (const which of process.platform === 'win32' ? ['log', 'one'] : []) {
      const file = path.join(process.env.CLAUDE_HUB_HOME, 'held-' + which + '.log')
      const held = which === 'log' ? file : file + '.1'
      fs.writeFileSync(held, '')
      const ps = await hold(held)
      stats = 0; renames = 0
      let threw = 0
      const out = fileLog(file, max)
      const line = 'line of about a hundred characters ' + 'x'.repeat(60)
      for (let i = 0; i < 5000; i++) { try { out(line + ' ' + i) } catch { threw++ } }
      const size = st(file).size
      ps.stdin.end('\n'); await new Promise((r) => ps.once('exit', r))
      check('(' + which + ' held) 5000 lines leave the log under twice its limit plus one line, with few stats and renames, nothing thrown', size <= 2 * max + 200 && stats <= 2 && renames <= 2 && threw === 0, size + ' B, ' + stats + ' stats, ' + renames + ' renames, ' + threw + ' thrown')
      check('(' + which + ' held) the log says it was emptied in place', /log emptied here/.test(fs.readFileSync(file, 'utf8')))
    }
    const gone = path.join(process.env.CLAUDE_HUB_HOME, 'log-gone')
    fs.mkdirSync(gone)
    const out = fileLog(path.join(gone, 'hub.log'), 1024)
    out('first')
    fs.rmSync(gone, { recursive: true, force: true })
    let threw = 0
    for (let i = 0; i < 200; i++) { try { out('line ' + i + ' ' + 'y'.repeat(50)) } catch { threw++ } }
    check('a log folder that has gone away throws nothing', threw === 0 && !fs.existsSync(gone), threw + ' thrown')
  } finally { fs.statSync = st; fs.renameSync = rn }
})

function startFrom(ip, n) {
  const b = Buffer.alloc(START_LEN)
  b.write('HPS1', 0, 'ascii')
  b.writeUInt16BE(40000 + (n % 20000), 6)
  b[18] = 0xff; b[19] = 0xff; ip.split('.').forEach((x, i) => { b[20 + i] = +x })
  b.writeUInt32BE(n, 24)
  return b
}

function clientHello(host) {
  const tls = require('tls')
  const { Duplex } = require('stream')
  return new Promise((resolve) => {
    const d = new Duplex({ read() {}, write(chunk, enc, cb) { resolve(Buffer.from(chunk)); cb() } })
    tls.connect({ socket: d, servername: host, rejectUnauthorized: false }).on('error', () => {})
  })
}

async function drivenRelay(certs, port, host) {
  const tls = require('tls')
  const r = { idle: [], upgrades: 0, all: new Set(), stalled: new Set(), acked: 0, n: 0 }
  const hello = await clientHello(host)
  const srv = https.createServer({ key: certs.leaves.relay.key, cert: certs.leaves.relay.cert })
  srv.on('upgrade', (req, sock) => {
    r.upgrades++
    r.all.add(sock)
    sock.on('close', () => { r.all.delete(sock); const i = r.idle.indexOf(sock); if (i >= 0) r.idle.splice(i, 1) })
    sock.on('error', () => {})
    sock.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: hubpipe-data\r\n\r\n')
    r.idle.push(sock)
  })
  await new Promise((res) => srv.listen(port, '127.0.0.1', res))
  const take = async () => { await until(() => r.idle.length, 3000); return r.idle.shift() || null }
  const answered = (sock) => new Promise((res) => {
    const t = setTimeout(() => res(false), 3000)
    sock.once('data', (d) => { clearTimeout(t); if (d[0] === 0x06) r.acked++; res(d[0] === 0x06) })
    sock.once('close', () => { clearTimeout(t); res(false) })
  })
  r.stall = async (ip) => {
    const sock = await take()
    if (!sock) return false
    r.stalled.add(sock)
    sock.once('close', () => r.stalled.delete(sock))
    sock.write(Buffer.concat([startFrom(ip, ++r.n), hello]))
    return answered(sock)
  }
  r.phone = async (ip, cookie) => {
    const sock = await take()
    if (!sock) return { error: 'no idle connection' }
    sock.write(startFrom(ip, ++r.n))
    if (!(await answered(sock))) return { error: 'START not answered' }
    return new Promise((res) => {
      const t = tls.connect({ socket: sock, servername: host, rejectUnauthorized: false })
      let got = ''
      const timer = setTimeout(() => { t.destroy(); res({ error: 'timeout', got }) }, 4000)
      t.on('error', (e) => { clearTimeout(timer); res({ error: e.code || e.message }) })
      t.once('secureConnect', () => t.write('GET /via HTTP/1.1\r\nHost: ' + host + '\r\nUser-Agent: test\r\nCookie: __Host-hub=' + cookie + '\r\n\r\n'))
      t.on('data', (d) => {
        got += d
        if (/\r\n\r\n[\s\S]*\}/.test(got)) { clearTimeout(timer); res({ status: Number(got.slice(9, 12)), body: got.split('\r\n\r\n')[1], tls: t }) }
      })
    })
  }
  r.close = () => new Promise((res) => { for (const s of r.all) s.destroy(); srv.closeAllConnections && srv.closeAllConnections(); srv.close(() => res()) })
  return r
}

function hubForPipe(host, name) {
  const fs = require('fs')
  const { createServer } = require('../src/server')
  const { Hub } = require('../src/sessions')
  const { Devices } = require('../src/devices')
  const dir = path.join(process.env.CLAUDE_HUB_HOME, name)
  fs.mkdirSync(dir, { recursive: true })
  const devicesPath = path.join(dir, 'devices.json')
  const cookie = new Devices(devicesPath).add('Phone').token
  const app = createServer({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), playground: path.join(dir, 'play'),
    devicesPath, statePath: path.join(dir, 'state.json'), uploadsDir: path.join(dir, 'uploads'), pushPath: path.join(dir, 'push.json'), log: () => {},
    localApps: { list: async () => [] }, pipeHost: host, pipeDir: null,
    sharing: { list: () => [], get: () => null, on: () => {}, share: () => ({ ok: true }), stop: async () => {}, stopAll: async () => {}, tailnetName: () => null, cleanup: async () => {} } })
  return { app, cookie }
}

section('R1: handshakes that stall are counted at the door from START, so a paired phone still gets in', async () => {
  const tls = require('tls')
  const { innerTls } = require('../src/pipe/client')
  const { phoneHandler } = require('../src/pipe/service')
  const HOST = 'r1label.pcid.example.test'
  const certs = makeCerts([{ name: 'relay', sans: ['DNS:relay.example.test'] }, { name: 'phone', sans: ['DNS:' + HOST] }])
  const ctx = tls.createSecureContext({ key: certs.leaves.phone.key, cert: certs.leaves.phone.cert })
  const relay = await drivenRelay(certs, 9447, HOST)
  const { app, cookie } = hubForPipe(HOST, 'pipe-r1')
  const door = app.door
  const handOff = innerTls({ context: () => ctx, hostname: () => HOST, accept: (t, peer) => app.acceptPipe(t, { address: peer.address, servername: t.servername }) })
  const ctl = []
  const c = new PipeClient({ relay: 'wss://relay.example.test:9447', identity: newIdentity(), labelHash: 'h'.repeat(64), ca: certs.ca, lookup: lookupLocal,
    WebSocket: hostileWs({ pool: 4, maxStreams: 64 }, ctl), onPhone: phoneHandler(handOff, app) })
  c.start()
  let flooding = true
  let stalls = 0
  try {
    await until(() => relay.idle.length >= 4, 5000)
    const flood = async (n, gap) => {
      for (let i = 0; i < n && flooding; i++) {
        relay.stall('203.0.113.' + (1 + (stalls % 4))).catch(() => {})
        stalls++
        await sleep(gap)
      }
    }
    await flood(64, 66)
    await sleep(300)
    const most = { busy: c.busy, open: door.open, waiting: door.waiting.size }
    check('64 stalled handshakes from 4 addresses hold at most the waiting pool (16), not 64 places', most.busy <= 16 && most.waiting <= 16, JSON.stringify(most))
    check('... each counted once: the door and the client count the same connections', door.open === c.busy, door.open + ' ' + c.busy)
    const more = flood(8, 250)
    await sleep(300)
    const r = await relay.phone('198.51.100.7', cookie)
    check('a paired phone arriving during the flood gets in and gets an answer', r.status === 200 && /"via":"pipe"/.test(r.body || ''), JSON.stringify({ status: r.status, error: r.error }))
    check('... and is signed in at the door (not in the waiting pool)', door.signed.size === 1, String(door.signed.size))
    await more
    await sleep(5600)
    check('stalled handshakes are closed after about 5 seconds and released everywhere', door.waiting.size === 0 && door.open === c.busy && c.busy <= 1, JSON.stringify({ waiting: door.waiting.size, open: door.open, busy: c.busy }))
    await relay.stall('203.0.113.9')
    await sleep(200)
    const held = door.waiting.size
    for (const s of relay.stalled) s.destroy()
    await until(() => door.waiting.size === 0, 2000)
    check('a stalled one closed from the relay\'s side is released at once', held === 1 && door.waiting.size === 0 && door.open === c.busy, held + ' ' + door.waiting.size + ' ' + c.busy)
    r.tls.destroy()
    await until(() => c.busy === 0 && door.open === 0, 2000)
    check('the phone leaves: nothing counted anywhere', c.busy === 0 && door.open === 0, c.busy + ' ' + door.open)
  } finally {
    flooding = false
    c.stop()
    await relay.close()
    await app.close()
    certs.cleanup()
  }
})

section('parseCaa and the exact check with answers shaped like the real resolvers', () => {
  const { parseCaa, caaExact, caaWanted } = require('../src/pipe/caa')
  const acct = 'https://acme-v02.api.letsencrypt.org/acme/acct/123456789'
  const want = caaWanted('example.test', acct)['example.test']
  const v = 'letsencrypt.org; validationmethods=dns-01; accounturi=' + acct
  const rfc3597 = (flags, tag, value) => { const b = Buffer.concat([Buffer.from([flags, tag.length]), Buffer.from(tag, 'latin1'), Buffer.from(value, 'utf8')]); return '\\# ' + b.length + ' ' + b.toString('hex').replace(/(..)/g, '$1 ').trim() }
  const cf = [rfc3597(0, 'issue', v), rfc3597(0, 'issuewild', v)].map(parseCaa)
  check('Cloudflare form: both records read, the value whole', cf[0].tag === 'issue' && cf[0].value === v && cf[1].tag === 'issuewild' && caaExact(cf, want))
  const g = ['0 issue "' + v + '"', '0 issuewild "' + v + '"'].map(parseCaa)
  check('Google form: text with quoted values', g[0].flags === 0 && g[0].value === v && caaExact(g, want))
  const reordered = ['0 issue "letsencrypt.org; accounturi=' + acct + '; validationmethods=dns-01"', '0 issuewild "letsencrypt.org;accounturi=' + acct + ' ;validationmethods=dns-01"'].map(parseCaa)
  check('parameters in another order and other spacing: still exact', caaExact(reordered, want))
  const upper = ['0 ISSUE "LetsEncrypt.org; ValidationMethods=dns-01; AccountURI=' + acct + '"', rfc3597(0, 'IssueWild', v)].map(parseCaa)
  check('upper case tag, authority and parameter names: still exact', caaExact(upper, want))
  const withIodef = g.concat([parseCaa('0 iodef "mailto:security@example.test"'), parseCaa(rfc3597(0, 'contactemail', 'a@example.test'))])
  check('an unrelated CAA record (iodef, contactemail) does not matter: it cannot allow a certificate', caaExact(withIodef, want))
  check('one more issue record: not exact', !caaExact(g.concat([parseCaa('0 issue "pki.goog"')]), want))
  check('an issue record for another account: not exact', !caaExact(['0 issue "' + v.replace('123456789', '987') + '"', '0 issuewild "' + v + '"'].map(parseCaa), want))
  check('another validation method: not exact', !caaExact(['0 issue "' + v.replace('dns-01', 'http-01') + '"', '0 issuewild "' + v + '"'].map(parseCaa), want))
  check('one missing: not exact', !caaExact(g.slice(0, 1), want))
  check('an answer that can\'t be read: not exact (fails closed)', !caaExact(g.concat([parseCaa('what is this')]), want) && !caaExact(g.concat([parseCaa('\\# 40 00 05 69')]), want))
  check('a quoted value with an escaped quote', parseCaa('0 issue "a\\"b"').value === 'a"b')
  const relay = caaWanted('example.test', acct)['relay.example.test']
  check('the relay\'s set, with issuewild ";", both forms', caaExact(['0 issue "letsencrypt.org; validationmethods=http-01"', '0 issuewild ";"'].map(parseCaa), relay) && caaExact([rfc3597(0, 'issue', 'letsencrypt.org; validationmethods=http-01'), rfc3597(0, 'issuewild', ';')].map(parseCaa), relay))
})

async function setUpPc(name, domain, zoneOpts) {
  const U = require('./pipe-unit2')
  const { runCommand } = require('../src/pipe/setup')
  const dir = path.join(process.env.CLAUDE_HUB_HOME, name)
  require('fs').rmSync(dir, { recursive: true, force: true })
  const z = U.fakeZone(zoneOpts)
  const out = []
  const answers = [domain, '', 'CODE', U.TOKEN, '192.0.2.10']
  const hubCalls = []
  const services = { makeClient: U.fakeCa().makeClient, dns: () => z.dns, publicDns: z.publicDns, txtWait: Object.assign({ resolvers: z.resolvers }, U.quickWait), caaWait: { everyMs: 1, timeoutMs: 20 }, directoryUrl: 'https://ca.test/dir', WebSocket: U.fakeRelayWs([]) }
  const ctx = { dir, io: { out: (s) => out.push(s), ask: async () => answers.shift(), askHidden: async () => answers.shift() }, services, hub: async (a) => { hubCalls.push(a); return null } }
  const code = await runCommand('setup', [], ctx)
  return { dir, z, ctx, out, hubCalls, code, answers, services }
}

section('S4: the CAA check runs with the 6-hourly watch', async () => {
  const S = require('../src/pipe/service')
  const { Watch } = require('../src/pipe/watch')
  const U = require('./pipe-unit2')
  const results = []
  const T0 = fakeTimers(Date.now())
  const w = new Watch({ name: 'p.example.test', search: async () => [], known: () => ({}), timers: T0, onResult: (r) => results.push(r),
    caa: async () => ({ ok: false, wrong: true, show: 'example.test: x', digest: 'd1' }) })
  await w.check()
  const w2 = new Watch({ name: 'p.example.test', search: async () => [], known: () => ({}), timers: T0, onResult: (r) => results.push(r), caa: async () => { throw new Error('offline') } })
  await w2.check()
  check('the watch reports CAA: wrong, and a failed lookup as failed', results[0].caa.state === 'wrong' && results[1].caa.state === 'failed' && results[1].ok === true)

  const pc = await setUpPc('pipe-caa', 'example.test')
  check('set up', pc.code === 0, pc.out.slice(-2).join(' | '))
  const T = fakeTimers(Date.now())
  const pushes = []
  const logs = []
  const svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (p) => pushes.push(p), log: (s) => logs.push(s),
    services: { timers: T, makeClient: U.fakeCa().makeClient, search: async () => [], publicDns: pc.z.publicDns, watchFirstMs: 1000, WebSocket: U.fakeRelayWs([]) } })
  svc.reload()
  const turn = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)) }
  T.advance(1000); await turn()
  check('the first watch: CAA ok, no warning', svc.status().watch.caa === 'ok' && svc.status().warning === null, JSON.stringify(svc.status().watch))
  const key = 'example.test|CAA'
  pc.z.recs.set(key, pc.z.recs.get(key).concat([{ flags: 0, tag: 'issue', value: 'pki.goog' }]))
  T.advance(6 * 3600 * 1000); await turn()
  const st = svc.status()
  check('6 hours later the change is seen: watch.caa "wrong" and a warning in the state the screen shows', st.watch.caa === 'wrong' && /CAA records/.test(st.warning || ''), JSON.stringify(st.watch) + ' ' + st.warning)
  check('... a notification, and a log line naming what was seen', pushes.filter((p) => p.tag === 'pipe-caa').length === 1 && logs.some((l) => /CAA records are not exactly/.test(l) && /pki\.goog/.test(l)))
  T.advance(6 * 3600 * 1000); await turn()
  check('... the same set 6 hours later: no second notification', pushes.filter((p) => p.tag === 'pipe-caa').length === 1 && svc.status().watch.caa === 'wrong')
  pc.z.recs.set(key, pc.z.recs.get(key).slice(0, 2))
  T.advance(6 * 3600 * 1000); await turn()
  check('... put right: CAA ok and the warning gone', svc.status().watch.caa === 'ok' && svc.status().warning === null)
  svc.close()

  const z2 = U.fakeZone({ extraCaa: [{ flags: 0, tag: 'issue', value: 'pki.goog' }] })
  pc.answers.push('', '', '', '', '192.0.2.10')
  pc.out.length = 0
  const before = S.readConfig(pc.dir).enabled
  const c2 = await require('../src/pipe/setup').runCommand('setup', [], Object.assign({}, pc.ctx, { services: Object.assign({}, pc.services, { dns: () => z2.dns, publicDns: z2.publicDns }) }))
  check('setup again with a wrong CAA set: stops, and Remote access is off', before === true && c2 === 1 && S.readConfig(pc.dir).enabled === false && pc.hubCalls[pc.hubCalls.length - 1] === 'reload' && pc.out.some((l) => /Remote access is off/.test(l)), pc.out.join(' | '))
})

section('R2: the CAA check asks each public resolver on its own, keeps a warning until a clean check, and says when it can\'t check', async () => {
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const { publicDoh } = require('../src/pipe/caa')
  const pc = await setUpPc('pipe-caa2', 'example.test')
  check('set up', pc.code === 0, pc.out.slice(-2).join(' | '))
  const net = { blocked: new Set(), rotate: false, calls: 0, names: [] }
  const answer = (name) => pc.z.recs.get(name + '|CAA') || pc.z.recs.get('*.' + name.split('.').slice(1).join('.') + '|CAA') || []
  const fetch = async (url) => {
    const u = new URL(url)
    if (net.blocked.has(u.hostname)) throw new Error('blocked')
    net.names.push(u.searchParams.get('name'))
    let l = answer(u.searchParams.get('name')).map((r) => ({ type: 257, data: r.flags + ' ' + r.tag + ' "' + r.value + '"' }))
    if (net.rotate && ++net.calls % 2) l = l.slice().reverse()
    return { ok: true, status: 200, json: async () => ({ Status: 0, Answer: l }) }
  }
  const T = fakeTimers(Date.now())
  const pushes = []
  const svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (p) => pushes.push(p), log: () => {},
    services: { timers: T, makeClient: U.fakeCa().makeClient, search: async () => [], publicDns: publicDoh({ fetch }), watchFirstMs: 1000, WebSocket: U.fakeRelayWs([]) } })
  svc.reload()
  const pcid = svc.identity.pcid
  const turn = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)) }
  const next = async () => { T.advance(6 * 3600 * 1000); await turn() }
  const caaPushes = (tag) => pushes.filter((p) => p.tag === tag).length
  T.advance(1000); await turn()
  check('the first check: ok, no warning', svc.status().watch.caa === 'ok' && svc.status().warning === null, JSON.stringify(svc.status().watch))
  check('... CAA asked also at <pcid>.<domain> and at a random name under it', net.names.includes(pcid + '.example.test') && net.names.some((n) => new RegExp('^x[0-9a-f]{12}\\.' + pcid + '\\.example\\.test$').test(n)), net.names.join(' '))
  const key = 'example.test|CAA'
  const right = pc.z.recs.get(key)
  pc.z.recs.set(key, right.concat([{ flags: 0, tag: 'issue', value: 'pki.goog' }]))
  net.blocked.add('dns.google')
  await next()
  check('one resolver blocked, the other shows a wrong set: "wrong", a warning and one notification', svc.status().watch.caa === 'wrong' && /CAA records/.test(svc.status().warning || '') && caaPushes('pipe-caa') === 1, JSON.stringify(svc.status().watch))
  net.blocked.add('cloudflare-dns.com')
  await next()
  check('... then both blocked: "failed", but the warning stays (no clean check yet) and nothing new is sent', svc.status().watch.caa === 'failed' && /CAA records/.test(svc.status().warning || '') && caaPushes('pipe-caa') === 1)
  net.blocked.clear()
  net.rotate = true
  await next(); await next()
  check('... the same wrong set with the answers in another order: no second notification', svc.status().watch.caa === 'wrong' && caaPushes('pipe-caa') === 1, String(caaPushes('pipe-caa')))
  net.rotate = false
  pc.z.recs.set(key, right)
  await next()
  check('... put right: ok and the warning gone', svc.status().watch.caa === 'ok' && svc.status().warning === null)
  net.blocked.add('dns.google'); net.blocked.add('cloudflare-dns.com')
  await next(); await next(); await next(); await next()
  check('18 hours of failed lookups: not yet said', caaPushes('pipe-caa-unchecked') === 0 && svc.status().watch.caaUncheckedSince === null)
  await next()
  const st = svc.status()
  check('a day of failed lookups: one notification and the date for the screen\'s line', caaPushes('pipe-caa-unchecked') === 1 && Number.isFinite(st.watch.caaUncheckedSince) && st.warning === null, JSON.stringify(st.watch))
  await next()
  check('... not said again', caaPushes('pipe-caa-unchecked') === 1)
  net.blocked.clear()
  await next()
  check('... a check that gets through clears it', svc.status().watch.caa === 'ok' && svc.status().watch.caaUncheckedSince === null)
  pc.z.recs.set('*.' + pcid + '.example.test|CAA', [{ flags: 0, tag: 'iodef', value: 'mailto:x@example.test' }])
  await next()
  check('a wildcard CAA record at *.<pcid>.<domain>: "wrong"', svc.status().watch.caa === 'wrong' && caaPushes('pipe-caa') === 2, JSON.stringify(svc.status().watch))
  pc.z.recs.delete('*.' + pcid + '.example.test|CAA')
  pc.z.recs.set(pcid + '.example.test|CAA', [{ flags: 0, tag: 'issue', value: 'pki.goog' }])
  await next()
  check('a CAA record at <pcid>.<domain>: "wrong"', svc.status().watch.caa === 'wrong' && caaPushes('pipe-caa') === 3)
  pc.z.recs.delete(pcid + '.example.test|CAA')
  await next()
  check('... gone again: ok', svc.status().watch.caa === 'ok' && svc.status().warning === null)
  svc.close()
})

section('hub3 S2: one DNS service blocked: a right set is checked through the other, a warning can be cleared', async () => {
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const { publicDoh } = require('../src/pipe/caa')
  const pc = await setUpPc('pipe-caa3', 'example.test')
  check('set up', pc.code === 0, pc.out.slice(-2).join(' | '))
  const net = { blocked: new Set(), status: {}, stale: {} }
  const answer = (name) => pc.z.recs.get(name + '|CAA') || pc.z.recs.get('*.' + name.split('.').slice(1).join('.') + '|CAA') || []
  const fetch = async (url) => {
    const u = new URL(url)
    if (net.blocked.has(u.hostname)) throw new Error('blocked')
    const name = u.searchParams.get('name')
    if (net.status[u.hostname] != null) return { ok: true, status: 200, json: async () => ({ Status: net.status[u.hostname] }) }
    const recs = net.stale[u.hostname] && name === 'example.test' ? net.stale[u.hostname] : answer(name)
    return { ok: true, status: 200, json: async () => ({ Status: recs.length ? 0 : 3, Answer: recs.map((r) => ({ type: 257, data: r.flags + ' ' + r.tag + ' "' + r.value + '"' })) }) }
  }
  const T = fakeTimers(Date.now())
  const pushes = []
  const svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (p) => pushes.push(p), log: () => {},
    services: { timers: T, makeClient: U.fakeCa().makeClient, search: async () => [], publicDns: publicDoh({ fetch }), watchFirstMs: 1000, WebSocket: class extends EventEmitter { send() {} close() {} terminate() {} } } })
  const turn = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)) }
  const next = async () => { T.advance(6 * 3600 * 1000); await turn() }
  const pushed = (tag) => pushes.filter((p) => p.tag === tag).length
  const key = 'example.test|CAA'
  const right = pc.z.recs.get(key)
  net.blocked.add('dns.google')
  svc.reload()
  T.advance(1000); await turn()
  let st = svc.status()
  check('a right set, dns.google blocked: ok, checked through one DNS service, no warning', st.watch.caa === 'ok' && st.watch.caaOneService === true && st.warning === null, JSON.stringify(st.watch))
  net.blocked.clear(); net.blocked.add('cloudflare-dns.com')
  await next()
  check('... Cloudflare blocked instead: the same', svc.status().watch.caa === 'ok' && svc.status().watch.caaOneService === true)
  net.blocked.clear()
  await next()
  check('... both reachable again: ok, through both', svc.status().watch.caa === 'ok' && svc.status().watch.caaOneService === false)
  net.blocked.add('dns.google')
  pc.z.recs.set(key, right.concat([{ flags: 0, tag: 'issue', value: 'pki.goog' }]))
  await next()
  check('a wrong set seen through Cloudflare alone: wrong, a warning, one notification', svc.status().watch.caa === 'wrong' && /CAA records/.test(svc.status().warning || '') && pushed('pipe-caa') === 1)
  pc.z.recs.set(key, right)
  await next()
  st = svc.status()
  check('... put right, dns.google still blocked: the warning is cleared', st.watch.caa === 'ok' && st.warning === null && st.watch.caaOneService === true && S.readState(pc.dir).caaWrong === false, JSON.stringify(st))
  net.blocked.add('cloudflare-dns.com')
  await next(); await next(); await next()
  check('18 hours of failed lookups are counted', Number.isFinite(S.readState(pc.dir).caaFailedSince))
  net.blocked.delete('cloudflare-dns.com')
  await next()
  check('... a check through one service clears the "unchecked for a day" count', S.readState(pc.dir).caaFailedSince === null && svc.status().watch.caaUncheckedSince === null && pushed('pipe-caa-unchecked') === 0)
  net.blocked.clear()
  net.status['dns.google'] = 2
  await next()
  check('note 3: SERVFAIL from one resolver: not "wrong" at <domain>, checked through the other', svc.status().watch.caa === 'ok' && svc.status().watch.caaOneService === true && pushed('pipe-caa') === 1, JSON.stringify(svc.status().watch))
  net.status['cloudflare-dns.com'] = 5
  await next()
  check('... REFUSED from the other too: failed, not ok and not wrong', svc.status().watch.caa === 'failed' && svc.status().warning === null)
  const s5 = S.readState(pc.dir)
  s5.caaFailedSince = T.now() + 30 * 24 * 3600 * 1000
  S.writeState(pc.dir, s5)
  await next()
  check('note 5: caaFailedSince ahead of the clock is moved to now', S.readState(pc.dir).caaFailedSince === T.now(), String(S.readState(pc.dir).caaFailedSince - T.now()))
  await next(); await next(); await next(); await next()
  check('... and a day later the owner is told', pushed('pipe-caa-unchecked') === 1)
  net.status = {}
  await next()
  pc.z.recs.set(key, right.concat([{ flags: 0, tag: 'issue', value: 'pki.goog' }]))
  net.stale['dns.google'] = right.concat([{ flags: 0, tag: 'issue', value: 'sectigo.com' }])
  const before = pushed('pipe-caa')
  for (let i = 0; i < 6; i++) { if (i % 2) net.blocked.add('dns.google'); else net.blocked.delete('dns.google'); await next() }
  check('note 4: one resolver alternating between unreachable and a stale wrong set: told once, not every 6 hours', svc.status().watch.caa === 'wrong' && pushed('pipe-caa') - before === 1, String(pushed('pipe-caa') - before))
  net.stale = {}
  net.blocked.clear()
  svc.close()

  pc.z.recs.set(key, right)
  check('a warning stands before setup runs again', S.readState(pc.dir).caaWrong === true)
  net.blocked.add('dns.google')
  pc.answers.push('', '', '', '', '192.0.2.10')
  pc.out.length = 0
  const code = await require('../src/pipe/setup').runCommand('setup', [], Object.assign({}, pc.ctx, { services: Object.assign({}, pc.services, { publicDns: publicDoh({ fetch }) }) }))
  const s6 = S.readState(pc.dir)
  check('setup with dns.google blocked and the records right: it goes through and says it read them through one resolver', code === 0 && pc.out.some((l) => /exactly right on the public resolver that could be reached/.test(l)), pc.out.join(' | '))
  check('... and clears the standing warning', s6.caaWrong === false && s6.caaWarned === null && s6.watch.caa === 'ok', JSON.stringify(s6))
})

section('hub4 S2-b: pipe:setup checks everything the watch checks, and removes a CAA record at <pcid>.<domain>', async () => {
  const fs = require('fs')
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const { runCommand } = require('../src/pipe/setup')
  const run = async (name, failRemove) => {
    const dir = path.join(process.env.CLAUDE_HUB_HOME, name)
    fs.rmSync(dir, { recursive: true, force: true })
    const z = U.fakeZone()
    const out = []
    const answers = ['example.test', '', 'CODE', U.TOKEN, '192.0.2.10']
    const dns = () => (failRemove ? Object.assign({}, z.dns, { async remove(n, t) { if (t === 'CAA') throw new Error('the DNS provider is down'); return z.dns.remove(n, t) } }) : z.dns)
    const services = { makeClient: U.fakeCa().makeClient, dns, publicDns: z.publicDns, txtWait: Object.assign({ resolvers: z.resolvers }, U.quickWait), caaWait: { everyMs: 1, timeoutMs: 20 }, directoryUrl: 'https://ca.test/dir', WebSocket: U.fakeRelayWs([]) }
    const ctx = { dir, io: { out: (s) => out.push(s), ask: async () => answers.shift(), askHidden: async () => answers.shift() }, services, hub: async () => null }
    check(name + ': the first setup runs to the end', (await runCommand('setup', [], ctx)) === 0, out.slice(-3).join(' | '))
    const pcid = JSON.parse(fs.readFileSync(path.join(dir, 'identity.json'), 'utf8')).pcid
    z.recs.set(pcid + '.example.test|CAA', [{ flags: 0, tag: 'issue', value: 'pki.goog' }])
    z.recs.set('*.' + pcid + '.example.test|CAA', [{ flags: 0, tag: 'issue', value: 'pki.goog' }])
    z.recs.set('other.example.test|CAA', [{ flags: 0, tag: 'issue', value: 'digicert.com' }])
    const T = fakeTimers(Date.now())
    const pushes = []
    const silent = class extends EventEmitter { send() {} close() {} terminate() {} }
    const svc = new S.PipeService({ dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, notify: (p) => pushes.push(p), log: () => {},
      services: { timers: T, makeClient: U.fakeCa().makeClient, search: async () => [], publicDns: z.publicDns, watchFirstMs: 1000, WebSocket: silent } })
    const turn = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)) }
    svc.reload()
    T.advance(1000); await turn()
    check(name + ': the watch sees the record and warns', svc.status().watch.caa === 'wrong' && !!svc.status().warning)
    const others = JSON.stringify([...z.recs].filter(([k]) => !k.endsWith(pcid + '.example.test|CAA') && !/^(example\.test|relay\.example\.test)\|CAA$/.test(k)))
    answers.push('', '', '', '', '192.0.2.10')
    out.length = 0
    const code = await runCommand('setup', [], ctx)
    return { z, pcid, out, code, svc, T, turn, others, dir }
  }
  {
    const { z, pcid, out, code, svc, T, turn, others, dir } = await run('hub4-s2b')
    check('setup again: it removes the records at <pcid>.<domain> and *.<pcid>.<domain> and says so', code === 0 && !z.recs.get(pcid + '.example.test|CAA') && !z.recs.get('*.' + pcid + '.example.test|CAA') &&
      out.some((l) => l.startsWith('Removed 1 CAA record at ' + pcid + '.example.test')) && out.some((l) => l.startsWith('Removed 1 CAA record at *.' + pcid + '.example.test')), out.join(' | '))
    check('... it touches no other record', JSON.stringify([...z.recs].filter(([k]) => !k.endsWith(pcid + '.example.test|CAA') && !/^(example\.test|relay\.example\.test)\|CAA$/.test(k))) === others && z.recs.get('other.example.test|CAA').length === 1)
    check('... the warning is cleared', S.readState(dir).caaWrong === false && !svc.status().warning)
    T.advance(6 * 3600 * 1000); await turn()
    check('... and stays clear at the next 6-hourly check', svc.status().watch.caa === 'ok' && !svc.status().warning, JSON.stringify(svc.status().watch))
    svc.close()
  }
  {
    const { z, pcid, out, code, svc, dir } = await run('hub4-s2b-fail', true)
    check('the removal fails: setup stops and says so', code === 1 && out.some((l) => /could not be checked or removed/.test(l) && /setup stops here/.test(l)) && !out.some((l) => /exactly right/.test(l)), out.join(' | '))
    check('... the record is still there and the warning stands', !!z.recs.get(pcid + '.example.test|CAA') && S.readState(dir).caaWrong === true && !!svc.status().warning)
    svc.close()
  }
})

section('hub5 N4: the CAA write fails in pipe:setup: setup stops, Remote access is off, and it says so', async () => {
  const S = require('../src/pipe/service')
  const { runCommand } = require('../src/pipe/setup')
  const pc = await setUpPc('hub5-n4-caa', 'example.test')
  check('the first setup runs to the end with Remote access on', pc.code === 0 && S.readConfig(pc.dir).enabled === true, pc.out.slice(-3).join(' | '))
  const replace = pc.z.dns.replace
  pc.z.dns.replace = async (n, t, v) => { if (t === 'CAA') throw new Error('the DNS provider is down'); return replace.call(pc.z.dns, n, t, v) }
  pc.answers.push('', '', '', '', '192.0.2.10')
  pc.out.length = 0; pc.hubCalls.length = 0
  const code = await runCommand('setup', [], pc.ctx)
  pc.z.dns.replace = replace
  check('setup stops and says plainly that Remote access is off', code === 1 && pc.out.some((l) => /could not be written/.test(l) && /setup stops here and Remote access is off/.test(l)), pc.out.join(' | '))
  check('... and Remote access is off', S.readConfig(pc.dir).enabled === false && pc.hubCalls.includes('reload'), JSON.stringify(pc.hubCalls))
})

section('5c: the relay refuses a label change (limit-label): the old address stays', async () => {
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const pc = await setUpPc('pipe-limit', 'example.test')
  const sent = []
  let refuse = true
  class Ws extends U.fakeRelayWs(sent) {
    send(s) {
      super.send(s)
      const m = JSON.parse(s)
      if (m.t === 'label' && refuse) setImmediate(() => this.emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: 'limit-label' })), false))
    }
  }
  const logs = []
  const notices = []
  const hosts = []
  const svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: (h) => hosts.push(h) }, log: (s) => logs.push(s),
    services: { makeClient: U.fakeCa().makeClient, search: async () => [], watchFirstMs: 3600000, WebSocket: Ws,
      lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) } })
  svc.on('notice', (t) => notices.push(t))
  svc.reload()
  await until(() => svc.client && svc.client.session, 3000)
  const before = S.readConfig(pc.dir).label
  svc.resetAddress()
  await until(() => notices.length, 3000)
  await sleep(100)
  check('the relay answers limit-label: the old label is kept in the settings and in use', S.readConfig(pc.dir).label === before && svc.hosts.name.startsWith(before + '.') && hosts[hosts.length - 1].startsWith(before + '.'))
  check('... the relay was sent the new label once, and the old one is not sent again', sent.filter((m) => m.t === 'label').length === 1)
  check('... the user is told in one plain sentence, and it is logged', notices.length === 1 && /changed too often/.test(notices[0]) && /in a minute/.test(notices[0]) && logs.some((l) => /refused the new address/.test(l)))
  refuse = false
  svc.resetAddress()
  await sleep(200)
  check('a change the relay takes: the new label stays', S.readConfig(pc.dir).label !== before && notices.length === 1)
  svc.close()
})

section('note 6 (changed by review hub4 note 2): after a restart the label the hello carried is the relay\'s; a limit-label then changes nothing', async () => {
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const { labelHash, newLabel } = require('../src/pipe/identity')
  const pc = await setUpPc('pipe-limit2', 'example.test')
  const relayHas = { hash: null }
  class Ws extends U.fakeRelayWs([]) {
    send(s) {
      super.send(s)
      const m = JSON.parse(s)
      if (m.t !== 'hello') return
      if (!relayHas.hash) relayHas.hash = m.labelHash
      else if (m.labelHash !== relayHas.hash) setTimeout(() => this.emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: 'limit-label' })), false), 50)
    }
  }
  const services = { makeClient: U.fakeCa().makeClient, search: async () => [], watchFirstMs: 3600000, WebSocket: Ws, labelConfirmMs: 300,
    lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) }
  const first = S.readConfig(pc.dir).label
  const svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, log: () => {}, services })
  svc.reload()
  await until(() => svc.client && svc.client.session, 3000)
  await until(() => S.readState(pc.dir).labelConfirmed, 3000)
  check('the label the relay took is kept in state.json once nothing refused it', S.readState(pc.dir).labelConfirmed === first && relayHas.hash === labelHash(first))
  svc.close()
  const c = S.readConfig(pc.dir)
  c.label = newLabel()
  S.writeConfig(pc.dir, c)
  const hosts = []
  const notices = []
  const logs = []
  const svc2 = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: (h) => hosts.push(h) }, log: (s) => logs.push(s), services })
  svc2.on('notice', (t) => notices.push(t))
  svc2.reload()
  await until(() => svc2.client && svc2.client.session, 3000)
  await sleep(300)
  check('after a restart the hello\'s new label is confirmed at once', S.readState(pc.dir).labelConfirmed === c.label)
  check('... a limit-label after that sign-in changes nothing: the config and the address in use keep the new label', S.readConfig(pc.dir).label === c.label && svc2.hosts.name.startsWith(c.label + '.') && hosts[hosts.length - 1].startsWith(c.label + '.') && svc2.client.labelHash === labelHash(c.label), S.readConfig(pc.dir).label + ' ' + first)
  check('... no notice, one log line', notices.length === 0 && logs.filter((l) => /none was sent in the last 30 seconds; ignored/.test(l)).length === 1, logs.join(' | '))
  svc2.close()
})

section('hub3 S3: a stray limit-label cannot quietly undo a reset', async () => {
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const pc = await setUpPc('pipe-limit3', 'example.test')
  const SURE = 'The address could not be changed; the previous address is still in use. Reset it again.'
  const relay = { ws: [], refuse: null }
  const limit = (ws) => setImmediate(() => ws.emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: 'limit-label' })), false))
  class Ws extends U.fakeRelayWs([]) {
    constructor() { super(); relay.ws.push(this) }
    send(s) { super.send(s); const m = JSON.parse(s); if (relay.refuse && m.t === relay.refuse) limit(this) }
  }
  const clock = { off: 0 }
  const timers = { setTimeout, clearTimeout, setInterval, clearInterval, now: () => Date.now() + clock.off, mono: () => performance.now() + clock.off }
  const services = { timers, makeClient: U.fakeCa().makeClient, search: async () => [], watchFirstMs: 3600000, WebSocket: Ws, labelConfirmMs: 300,
    lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) }
  const make = () => {
    const box = { logs: [], notices: [], hosts: [] }
    box.svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: (h) => box.hosts.push(h) }, log: (s) => box.logs.push(s), services })
    box.svc.on('notice', (t) => box.notices.push(t))
    return box
  }
  const label = () => S.readConfig(pc.dir).label
  const confirmed = () => S.readState(pc.dir).labelConfirmed
  let b = make()
  b.svc.reload()
  await until(() => b.svc.client && b.svc.client.session, 3000)
  await until(() => confirmed() === label(), 3000)
  b.svc.resetAddress()
  const B = label()
  await until(() => confirmed() === B, 3000)
  check('a reset the relay takes is confirmed, and the label from before it is forgotten', confirmed() === B && !b.svc.labelBefore)
  clock.off += 3600 * 1000
  limit(relay.ws[relay.ws.length - 1])
  await sleep(150)
  check('a limit-label an hour after a confirmed reset changes nothing', label() === B && b.svc.hosts.name.startsWith(B + '.') && b.notices.length === 0 && b.svc.status().addressNotChanged === null, label() + ' ' + B)
  const ignored = b.logs.filter((l) => /none was sent in the last 30 seconds; ignored/.test(l))
  check('... one log line, with no label in it', ignored.length === 1 && !ignored[0].includes(B), b.logs.join(' | '))
  clock.off += 11 * 1000
  relay.refuse = 'label'
  b.svc.resetAddress()
  await until(() => b.notices.length, 3000)
  await sleep(500)
  check('a limit-label right after a reset goes back to the address before it', label() === B && b.svc.hosts.name.startsWith(B + '.') && b.hosts[b.hosts.length - 1].startsWith(B + '.'))
  check('... the passing notice as before, and a lasting line in the pipe status', b.notices.length === 1 && b.svc.status().addressNotChanged === SURE, JSON.stringify(b.svc.status().addressNotChanged))
  b.svc.close()
  relay.refuse = null
  b = make()
  b.svc.reload()
  await until(() => b.svc.client && b.svc.client.session, 3000)
  await sleep(500)
  check('... the line still stands after a restart that signs in on that address', b.svc.status().addressNotChanged === SURE && label() === B)
  b.svc.resetAddress()
  const D = label()
  await until(() => confirmed() === D, 3000)
  check('the line clears on the next reset that is taken', D !== B && b.svc.status().addressNotChanged === null)
  clock.off += 11 * 1000
  const ignoredBefore = b.logs.filter((l) => /ignored/.test(l)).length
  b.svc.resetAddress()
  const E = label()
  relay.ws[relay.ws.length - 1].terminate()
  relay.refuse = 'prove'
  const n0 = relay.ws.length
  await until(() => relay.ws.length > n0 && b.svc.client.session, 4000)
  await sleep(300)
  relay.refuse = null
  check('walk-back: a limit-label after the sign-in that carried the new label changes nothing', label() === E && E !== D && b.svc.hosts.name.startsWith(E + '.') && confirmed() === E && b.notices.length === 0 && b.svc.status().addressNotChanged === null, [D, E, label()].map((x) => x.slice(0, 3)).join(' '))
  check('... one log line, with no label in it', b.logs.filter((l) => /ignored/.test(l)).length === ignoredBefore + 1 && !b.logs.some((l) => l.includes(E)), b.logs.join(' | '))
  clock.off += 11 * 1000
  b.svc.resetAddress()
  const F = label()
  relay.refuse = 'label'
  b.svc.resetAddress()
  const G = label()
  await until(() => b.notices.length, 3000)
  await sleep(100)
  relay.refuse = null
  const note = b.svc.status().addressNotChanged || ''
  check('two resets close together, the second refused: back to the first, never to the older confirmed address', label() === F && F !== E && F !== G && b.svc.hosts.name.startsWith(F + '.'), [E, F, G, label()].map((x) => x.slice(0, 3)).join(' '))
  check('... and the person is told plainly that this PC cannot tell which address the relay kept', /can’t tell which earlier address the relay kept/.test(note) && /Reset it again\.$/.test(note), note)
  const n1 = relay.ws.length
  relay.ws[relay.ws.length - 1].terminate()
  await until(() => relay.ws.length > n1 && b.svc.client.session, 4000)
  await sleep(100)
  check('... once a sign-in carries that label, it is confirmed and the line is the plain one', confirmed() === F && b.svc.status().addressNotChanged === SURE, JSON.stringify(b.svc.status().addressNotChanged))
  b.svc.close()
})

section('hub5 N4: a reset during the sign-in that the relay refuses: the PC keeps the new address and does not say it stays as it was', async () => {
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const pc = await setUpPc('hub5-n4-signin', 'example.test')
  let svc = null
  let resetAtProve = false
  class Ws extends U.fakeRelayWs([]) {
    send(s) {
      super.send(s)
      const m = JSON.parse(s)
      if (m.t === 'prove' && resetAtProve) { resetAtProve = false; svc.resetAddress() }
      if (m.t === 'label') setImmediate(() => this.emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: 'limit-label' })), false))
    }
  }
  const services = { makeClient: U.fakeCa().makeClient, search: async () => [], watchFirstMs: 3600000, WebSocket: Ws, labelConfirmMs: 300,
    lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) }
  const notices = [], logs = []
  svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, log: (s) => logs.push(s), services })
  svc.on('notice', (t) => notices.push(t))
  const before = S.readConfig(pc.dir).label
  resetAtProve = true
  svc.reload()
  await until(() => notices.length, 3000)
  await sleep(100)
  const label = S.readConfig(pc.dir).label
  check('the PC keeps the new address', label !== before && svc.hosts.name.startsWith(label + '.'), [before, label].map((x) => x.slice(0, 3)).join(' '))
  check('... and the notice says the new address may not work, not that it stays as it was', notices.length === 1 && !/stays as it was/.test(notices[0]) && /new address may not work/.test(notices[0]), notices.join(' | '))
  check('... the log line says so too, with no label in it', logs.some((l) => /this PC keeps it/.test(l)) && !logs.some((l) => /stays as it was/.test(l) || l.includes(label)), logs.join(' | '))
  svc.close()
})

section('hub4 note 4: Remote access turned off, a late message on the closing control connection reaches nothing', async () => {
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const pc = await setUpPc('pipe-off-late', 'example.test')
  const relay = { ws: [] }
  class Ws extends U.fakeRelayWs([]) { constructor() { super(); relay.ws.push(this) } }
  const notices = []
  const svc = new S.PipeService({ dir: pc.dir, app: { acceptPipe: () => false, setPipeHost: () => {} }, log: () => {},
    services: { makeClient: U.fakeCa().makeClient, search: async () => [], watchFirstMs: 3600000, WebSocket: Ws, labelConfirmMs: 5000,
      lookup: (h, o, cb) => (typeof o === 'function' ? o : cb)(Object.assign(new Error('not in this test'), { code: 'ENOTFOUND' })) } })
  svc.on('notice', (t) => notices.push(t))
  svc.reload()
  await until(() => svc.client && svc.client.session, 3000)
  const old = svc.client
  svc.resetAddress()
  const B = S.readConfig(pc.dir).label
  svc.setEnabled(false)
  relay.ws[0].emit('message', Buffer.from(JSON.stringify({ t: 'notice', code: 'limit-label' })), false)
  await sleep(100)
  check('a limit-label arriving on the old client after Remote access is off changes nothing', S.readConfig(pc.dir).label === B && notices.length === 0 && !svc.client, S.readConfig(pc.dir).label + ' ' + B)
  check('... the old client has no listeners left', old.eventNames().length === 0, old.eventNames().join(','))
  svc.close()
})

function fakeCloudflare(zones) {
  const records = []
  const seen = []
  let n = 0
  const fetch = async (url, init) => {
    const u = new URL(url)
    seen.push({ method: init.method, path: u.pathname, query: u.search, body: init.body ? JSON.parse(init.body) : null })
    const ok = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, result }) })
    if (u.pathname === '/client/v4/zones') return ok(zones.filter((z) => z.name === u.searchParams.get('name')))
    const m = /^\/client\/v4\/zones\/([^/]+)\/dns_records(?:\/([^/]+))?$/.exec(u.pathname)
    if (!m || !zones.some((z) => z.id === m[1])) return { ok: false, status: 404, json: async () => ({ success: false, errors: [{ code: 7003 }] }) }
    if (init.method === 'GET') return ok(records.filter((r) => r.zone === m[1] && r.name === u.searchParams.get('name') && (!u.searchParams.get('type') || r.type === u.searchParams.get('type'))))
    if (init.method === 'POST') { const b = JSON.parse(init.body); records.push(Object.assign({ id: 'r' + ++n, zone: m[1] }, b, { name: b.name.toLowerCase(), content: b.type === 'TXT' ? '"' + b.content + '"' : b.content })); return ok({}) }
    if (init.method === 'DELETE') { const at = records.findIndex((r) => r.id === m[2]); if (at >= 0) records.splice(at, 1); return ok({}) }
    return ok({})
  }
  const of = (name, type) => records.filter((r) => r.name === name && r.type === type)
  return {
    records, seen, fetch,
    publicDns: {
      async caa(name) { const l = of(name, 'CAA').map((r) => ({ flags: r.data.flags, tag: r.data.tag, value: r.data.value })); return [l, l] },
      async addresses(name) { return { A: of(name, 'A').map((r) => r.content), AAAA: of(name, 'AAAA').map((r) => r.content) } },
    },
    resolvers: [0, 1].map(() => async (name) => of(name, 'TXT').map((r) => r.content.slice(1, -1))),
  }
}

section('the pipe\'s domain may be a sub-address of the DNS zone (hub.example.test in the zone example.test)', async () => {
  const { cloudflare } = require('../src/pipe/dns-cloudflare')
  const { runCommand } = require('../src/pipe/setup')
  const S = require('../src/pipe/service')
  const U = require('./pipe-unit2')
  const both = fakeCloudflare([{ id: 'zone-hub', name: 'hub.example.test' }, { id: 'zone-ex', name: 'example.test' }])
  check('a zone of its own for hub.example.test is preferred to example.test', (await cloudflare({ domain: 'hub.example.test', token: 't', fetch: both.fetch }).zoneId()) === 'zone-hub')
  const none = fakeCloudflare([{ id: 'zone-o', name: 'other.test' }])
  let err = null
  try { await cloudflare({ domain: 'hub.example.test', token: 't', fetch: none.fetch }).zoneId() } catch (e) { err = e }
  check('no zone above it: a plain sentence', !!err && /no zone for hub\.example\.test/.test(err.message), err && err.message)

  const cf = fakeCloudflare([{ id: 'zone-ex', name: 'example.test' }])
  const dir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe-sub')
  require('fs').rmSync(dir, { recursive: true, force: true })
  const out = []
  const answers = ['hub.example.test', '', 'CODE', U.TOKEN, '192.0.2.10']
  const services = { makeClient: U.fakeCa().makeClient, dns: (config) => cloudflare({ zoneId: config.dns && config.dns.zoneId, domain: config.domain, token: U.TOKEN, fetch: cf.fetch }),
    publicDns: cf.publicDns, txtWait: Object.assign({ resolvers: cf.resolvers }, U.quickWait), caaWait: { everyMs: 1, timeoutMs: 20 }, directoryUrl: 'https://ca.test/dir', WebSocket: U.fakeRelayWs([]) }
  const ctx = { dir, io: { out: (s) => out.push(s), ask: async () => answers.shift(), askHidden: async () => answers.shift() }, services, hub: async () => null }
  const code = await runCommand('setup', [], ctx)
  check('pipe:setup with the domain hub.example.test runs to the end', code === 0, out.slice(-3).join(' | '))
  const config = S.readConfig(dir)
  const pcid = JSON.parse(require('fs').readFileSync(path.join(dir, 'identity.json'), 'utf8')).pcid
  check('the zone was found by walking up: hub.example.test first, then example.test', cf.seen[0].query === '?name=hub.example.test' && cf.seen[1].query === '?name=example.test' && config.dns.zoneId === 'zone-ex')
  const posted = cf.seen.filter((s) => s.method === 'POST')
  check('every record written into that zone', posted.length > 0 && posted.every((s) => s.path === '/client/v4/zones/zone-ex/dns_records'))
  const names = (type) => [...new Set(posted.filter((s) => s.body.type === type).map((s) => s.body.name))].sort()
  check('the per-PC wildcard at *.<pcid>.hub.example.test', names('A').includes('*.' + pcid + '.hub.example.test'))
  check('the challenge record at _acme-challenge.<pcid>.hub.example.test, and removed again', names('TXT').join() === '_acme-challenge.' + pcid + '.hub.example.test' && !cf.records.some((r) => r.type === 'TXT'))
  check('the CAA records at hub.example.test and relay.hub.example.test', names('CAA').join() === 'hub.example.test,relay.hub.example.test')
  check('the address is <label>.<pcid>.hub.example.test', config.host === config.label + '.' + pcid + '.hub.example.test')
  cf.records.push({ id: 'own1', zone: 'zone-ex', type: 'CAA', name: 'example.test', data: { flags: 0, tag: 'issue', value: 'digicert.com' } })
  cf.records.push({ id: 'own2', zone: 'zone-ex', type: 'CAA', name: 'hub.example.test', data: { flags: 0, tag: 'iodef', value: 'mailto:owner@example.test' } })
  out.length = 0
  await runCommand('forget', [], ctx)
  const left = cf.records.filter((r) => r.type === 'CAA').map((r) => r.name + ' ' + r.data.tag + ' ' + r.data.value).sort()
  check('pipe:forget removes this PC\'s CAA records and its wildcard, and leaves the owner\'s own records',
    !cf.records.some((r) => r.name === '*.' + pcid + '.hub.example.test') && left.includes('example.test issue digicert.com') && left.includes('hub.example.test iodef mailto:owner@example.test') &&
    !left.some((l) => l.startsWith('hub.example.test issue')), left.join(' | '))
})

module.exports = { sections }

if (require.main === module) {
  ;(async () => {
    const only = process.argv[2]
    for (const [name, fn] of sections) {
      if (only && !name.startsWith(only)) continue
      console.log('pipe: ' + name)
      try { await fn() } catch (e) { check(name + ' ran to the end', false, e && e.stack) }
    }
    require('./pipe-helpers').finish()
  })()
}
