const w = require('./world')
const fs = require('fs')
const net = require('net')
const path = require('path')
const crypto = require('crypto')
const fake = require('./fake-vscode')
const hub = require('../lib/hub')
const { places } = require('../lib/places')
const { check } = w

const SECRET = 'cd'.repeat(32)

const proofOf = (l) => crypto.createHmac('sha256', SECRET).update('awaydesk-hello\n' + /hello\/([a-f0-9]{64})/.exec(l)[1]).digest('hex')

async function squatter(answer) {
  const seen = []
  let conns = 0
  const srv = net.createServer((s) => {
    conns++
    let got = ''
    let chain = Promise.resolve()
    s.on('data', (d) => {
      got += d
      let i
      while ((i = got.indexOf('\r\n\r\n')) >= 0) {
        const line = got.split('\r\n')[0]
        got = got.slice(i + 4)
        seen.push(line)
        const a = answer(line)
        if (Array.isArray(a)) { s.write('HTTP/1.1 ' + a[0] + ' x\r\nContent-Length: ' + Buffer.byteLength(a[1]) + '\r\nConnection: keep-alive\r\n\r\n' + a[1]); continue }
        chain = chain.then(async () => {
          for (const piece of a.raw) { if (!s.destroyed) s.write(piece); await w.sleep(20) }
          if (a.close && !s.destroyed) s.end()
        })
      }
    })
    s.on('error', () => {})
  })
  await new Promise((r) => srv.listen(w.PORT, '127.0.0.1', r))
  const open = new Set()
  srv.on('connection', (s) => { open.add(s); s.on('close', () => open.delete(s)) })
  return { seen, conns: () => conns, close: () => new Promise((r) => { for (const s of open) s.destroy(); srv.close(r) }), leaked: () => seen.some((l) => l.includes(SECRET)) }
}

async function main() {
  fs.mkdirSync(w.DATA, { recursive: true })
  fs.writeFileSync(path.join(w.DATA, 'hook-secret'), SECRET)
  const p = places({ version: '0.1.0', extensionPath: w.BUNDLE })

  let q = await squatter(() => [404, ''])
  const pr = await hub.probe(p)
  const st = await hub.status(p)
  const pi = await hub.pipe(p, 'status', 3000)
  check('a program on the port that does not answer the proof: "another program", and it never gets the secret',
    pr.state === 'other' && st === null && pi.json === null && q.seen.length >= 3 && q.seen.every((l) => /^GET \/claude-hub\/hello\/[a-f0-9]{64} /.test(l)) && !q.leaked(), JSON.stringify(q.seen))
  await q.close()

  for (const [what, proof] of [['a wrong proof', () => 'e'.repeat(64)], ['the random it was sent', (l) => /hello\/([a-f0-9]{64})/.exec(l)[1]],
    ['a proof under another secret', (l) => crypto.createHmac('sha256', 'ab'.repeat(32)).update('awaydesk-hello\n' + /hello\/([a-f0-9]{64})/.exec(l)[1]).digest('hex')]]) {
    q = await squatter((l) => /hello/.test(l) ? [200, proof(l)] : [200, '{"ok":true,"hub":{"folder":"x"}}'])
    const a = await hub.probe(p)
    await hub.pipe(p, 'ticket', 3000)
    check('a program that answers the proof with ' + what + ' never gets the secret', a.state === 'other' && !q.leaked() && q.seen.length >= 2, JSON.stringify(q.seen))
    await q.close()
  }

  q = await squatter((l) => /hello/.test(l) ? [200, crypto.createHmac('sha256', SECRET).update('awaydesk-hello\n' + /hello\/([a-f0-9]{64})/.exec(l)[1]).digest('hex')] : [200, '{"ok":true,"hub":{"folder":"x"}}'])
  const ok = await hub.status(p)
  check('a program that proves it knows the secret gets the request that carries it, right after the proof', ok && ok.ok === true && q.seen.length === 2 &&
    /^GET \/claude-hub\/hello\//.test(q.seen[0]) && q.seen[1] === 'GET /claude-hub/status/' + SECRET + ' HTTP/1.1', JSON.stringify(q.seen))
  await q.close()

  const proving = (l) => /hello/.test(l) ? [200, proofOf(l)] : [200, '{"ok":true,"hub":{"folder":"x"}}']
  const http = require('http')
  const real = { request: http.request, get: http.get, connect: net.connect, createConnection: net.createConnection }
  let replaced = 0
  const vsCodes = () => { replaced++; throw new Error('replaced inside VS Code') }
  http.request = vsCodes
  http.get = vsCodes
  net.connect = vsCodes
  net.createConnection = vsCodes
  q = await squatter(proving)
  const inside = await hub.status(p)
  const insideConns = q.conns()
  const insidePipe = await hub.pipe(p, 'status', 3000)
  const insideBusy = await hub.portBusy(w.PORT)
  http.request = real.request
  http.get = real.get
  net.connect = real.connect
  net.createConnection = real.createConnection
  check('with Node\'s http and net.connect replaced, as inside VS Code, the proof and the request still go on one connection',
    inside && inside.ok === true && insideConns === 1 && insidePipe.code === 200 && insideBusy === true && replaced === 0 &&
    q.seen[1] === 'GET /claude-hub/status/' + SECRET + ' HTTP/1.1' && q.seen[3] === 'POST /claude-hub/pipe/' + SECRET + ' HTTP/1.1',
    JSON.stringify({ replaced, insideConns, seen: q.seen.length }))
  await q.close()

  const J = '{"ok":true,"hub":{"folder":"x"}}'
  q = await squatter((l) => {
    if (/hello/.test(l)) {
      const pf = proofOf(l)
      return { raw: ['HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Enc', 'oding: chunked\r\nConnection: keep-alive\r\n\r\n20\r\n' + pf.slice(0, 32) + '\r\n2',
        '0;x=y\r\n' + pf.slice(32) + '\r\n0\r\n', '\r\n'] }
    }
    return { raw: ['HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n', J.length.toString(16) + '\r\n' + J.slice(0, 5), J.slice(5) + '\r\n', '0\r\nX-After: 1\r\n\r\n'] }
  })
  const pieces = await hub.status(p)
  check('answers that come in pieces, as the real Hub\'s do, are read whole, still on one connection', pieces && pieces.ok === true && q.seen.length === 2 && q.conns() === 1, JSON.stringify(q.seen))
  await q.close()

  q = await squatter((l) => ({ raw: ['HTTP/1.1 200 OK\r\nContent-Length: 64\r\nConnection: close\r\n\r\n' + proofOf(l)], close: true }))
  const closed = await hub.status(p)
  check('a right proof on a connection that then closes: the secret is not sent, on that connection or a new one', closed === null && q.seen.length === 1 && q.conns() === 1 && !q.leaked(), JSON.stringify(q.seen))
  await q.close()

  q = await squatter((l) => ({ raw: ['HTTP/1.1 200 OK\r\nContent-Length: 64\r\n\r\n' + proofOf(l) + 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}'] }))
  const more = await hub.status(p)
  check('a right proof with more bytes after it than were asked for: the secret is not sent', more === null && q.seen.length === 1 && !q.leaked(), JSON.stringify(q.seen))
  await q.close()

  q = await squatter((l) => /hello/.test(l) ? { raw: ['HTTP/1.1 200 OK\r\n\r\n' + proofOf(l)], close: true } : [200, J])
  const untilClose = await hub.status(p)
  check('a right proof in an answer without a length (it runs until the connection closes): nothing can follow, so the secret is not sent',
    untilClose === null && q.seen.length === 1 && q.conns() === 1 && !q.leaked(), JSON.stringify(q.seen))
  await q.close()

  q = await squatter(() => ({ raw: ['HTTP/1.1 200 OK\r\nContent-Length: 64\r\n\r\nabc'] }))
  const t0 = Date.now()
  const silent = await hub.pipe(p, 'status', 700)
  check('a program that starts an answer and then says nothing is given up on after the time allowed, without the secret',
    silent.code === 0 && Date.now() - t0 < 3000 && !q.leaked(), String(Date.now() - t0))
  await q.close()

  const A = (text, ended, most) => hub.parseAnswer(Buffer.from(text, 'latin1'), !!ended, most)
  const whole = A('HTTP/1.1 200 OK\r\nContent-Length: 3\r\nX: y\r\n\r\nabcREST')
  check('an answer with its length: its code, its body and where it ends', whole && whole.code === 200 && whole.body === 'abc' && whole.last === false && whole.used === 'HTTP/1.1 200 OK\r\nContent-Length: 3\r\nX: y\r\n\r\nabc'.length)
  check('an answer not all there yet is waited for; once the other side has closed it is not an answer',
    A('HTTP/1.1 200 OK\r\nContent-Le') === null && A('HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nab') === null &&
    A('HTTP/1.1 200 OK\r\nContent-Le', true) === false && A('HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nab', true) === false)
  const ch = A('HTTP/1.1 404 Not Found\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\nA\r\n0123456789\r\n0\r\n\r\n')
  check('an answer in pieces: the pieces joined', ch && ch.code === 404 && ch.body === 'abc0123456789' && ch.last === false)
  check('an empty answer in pieces, as the Hub gives for 404', (() => { const e = A('HTTP/1.1 404 Not Found\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n'); return e && e.code === 404 && e.body === '' })())
  check('pieces not all there yet are waited for',
    A('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nab') === null && A('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n') === null &&
    A('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3') === null)
  check('what is not an answer the Hub gives is refused: no status line, an early 100, a length that is no number, two lengths, a length and pieces, a piece without its size or its end',
    A('hello\r\n\r\n') === false && A('HTTP/1.1 100 Continue\r\n\r\n') === false && A('HTTP/1.1 200 OK\r\nContent-Length: 3x\r\n\r\nabc') === false &&
    A('HTTP/1.1 200 OK\r\nContent-Length: 3\r\nContent-Length: 4\r\n\r\nabcd') === false &&
    A('HTTP/1.1 200 OK\r\nContent-Length: 3\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n') === false &&
    A('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\nabc\r\n0\r\n\r\n') === false &&
    A('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabcXX0\r\n\r\n') === false &&
    A('HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\nabc') === false && A('HTTP/1.1 200 OK\r\nno colon here\r\n\r\n') === false)
  check('answers larger than the Hub\'s ever are are refused: a head that never ends, a body of 5 MB by its length or in pieces',
    A('HTTP/1.1 200 OK\r\nX: ' + 'a'.repeat(20000)) === false && A('HTTP/1.1 200 OK\r\nContent-Length: 5000000\r\n\r\n') === false &&
    A('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4c4b40\r\n') === false)
  const open = A('HTTP/1.1 200 OK\r\n\r\nabc')
  const shut = A('HTTP/1.1 200 OK\r\n\r\nabc', true)
  check('an answer without a length is whole only once the other side has closed, and then nothing can follow it', open === null && shut && shut.body === 'abc' && shut.last === true)
  check('an answer that says the connection closes, or an HTTP/1.0 one, carries no further request',
    A('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 0\r\n\r\n').last === true && A('HTTP/1.1 200 OK\r\nConnection: Keep-Alive, Close\r\nContent-Length: 0\r\n\r\n').last === true &&
    A('HTTP/1.0 200 OK\r\nContent-Length: 0\r\n\r\n').last === true && A('HTTP/1.0 200 OK\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n').last === false &&
    A('HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n').last === false)

  let sent = 0
  q = await squatter(() => {
    const piece = '1\r\na\r\n'.repeat(4096)
    const raw = ['HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n']
    for (let i = 0; i < 160; i++) raw.push(piece)
    sent = raw.length
    return { raw }
  })
  const t1 = Date.now()
  const flood = await hub.status(p)
  const floodMs = Date.now() - t1
  check('a program that answers the proof request with megabytes in tiny pieces is dropped at once, without the secret',
    flood === null && floodMs < 1500 && sent > 100 && !q.leaked() && q.seen.length === 1, floodMs + ' ms')
  await q.close()
  check('the room for an answer can be set: a body over it is refused whether its length is said, comes in pieces, or runs until the close',
    A('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nabcde', false, 4) === false && A('HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nabcd', false, 4).body === 'abcd' &&
    A('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n', false, 4) === false &&
    A('HTTP/1.1 200 OK\r\n\r\nabcde', false, 4) === false && A('HTTP/1.1 200 OK\r\n\r\nabcde', true, 4) === false && A('HTTP/1.1 200 OK\r\n\r\nabcd', true, 4).body === 'abcd')

  const big = JSON.stringify({ ok: true, hub: { folder: 'x' }, devices: Array.from({ length: 4000 }, (_, i) => ({ id: 'device-' + i, name: 'Phone ' + i + ' ' + 'x'.repeat(60) })) })
  const asked = []
  const node = http.createServer((req, res) => {
    asked.push(req.method + ' ' + req.url + ' host=' + req.headers.host)
    const hm = /^\/claude-hub\/hello\/([a-f0-9]{64})$/.exec(req.url)
    if (hm) { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(crypto.createHmac('sha256', SECRET).update('awaydesk-hello\n' + hm[1]).digest('hex')); return }
    if (req.url === '/claude-hub/status/' + SECRET) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(J); return }
    if (req.url === '/claude-hub/pipe/' + SECRET) {
      let text = ''
      req.on('data', (d) => { text += d })
      req.on('end', () => {
        const m = JSON.parse(text)
        if (m.action === 'devices') { res.writeHead(200, { 'Content-Type': 'application/json' }); for (let i = 0; i < big.length; i += 7000) res.write(big.slice(i, i + 7000)); res.end(); return }
        res.writeHead(404).end()
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((r) => node.listen(w.PORT, '127.0.0.1', r))
  const nodeStatus = await hub.status(p)
  const nodeBig = await hub.pipe(p, 'devices', 5000)
  const nodeNone = await hub.pipe(p, 'nothing', 5000, { more: 'ü' })
  const nodeProbe = await hub.probe(p)
  await new Promise((r) => { node.closeAllConnections(); node.close(r) })
  check('Node\'s own HTTP server answering as the Hub\'s doors do is read right: the proof, the status, an empty 404',
    nodeStatus && nodeStatus.ok === true && nodeNone.code === 404 && nodeNone.json === null && nodeProbe.state === 'other-hub' &&
    asked.every((a) => a.endsWith(' host=127.0.0.1:' + w.PORT)), JSON.stringify(asked.slice(0, 4)))
  check('an answer of ' + Math.round(big.length / 1024) + ' KB that comes in many packets is read whole', nodeBig.code === 200 && JSON.stringify(nodeBig.json) === big, String(nodeBig.code))

  q = await squatter(() => [404, ''])
  fake.clear()
  const win = fake.window({})
  await win.ready
  await w.sleep(1500)
  check('before setup, the status bar sends the port only the proof request, never the secret', q.seen.length >= 1 && !q.leaked(), JSON.stringify(q.seen))
  win.close()
  await q.close()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
