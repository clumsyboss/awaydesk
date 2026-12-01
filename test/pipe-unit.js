const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const { check, counts, finish, fakeTimers, relayDir } = require('./pipe-helpers')
const V = require(path.join(relayDir(), 'test', 'vectors.json'))
const I = require('../src/pipe/identity')
const { PipeClient, decodeStart, parseRelay } = require('../src/pipe/client')

const sections = []
const section = (name, fn) => sections.push([name, fn])

section('identity against the shared vectors', () => {
  const id = I.fromPrivateKey(V.key.privateKeyPkcs8Pem)
  check('the public key matches', id.pub === V.key.pub)
  check('the pcid matches', id.pcid === V.key.pcid && I.PCID_RE.test(id.pcid))
  check('the label hash matches', I.labelHash(V.label.label) === V.label.labelHash)
  check('the signed string matches', I.signedString(V.relayHost, id.pcid, V.signIn.nonce) === V.signIn.signedString)
  check('the signature matches', id.sign(V.relayHost, V.signIn.nonce) === V.signIn.sig)
  check('base32 follows RFC 4648 (lower case, no padding)', ['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar'].map((s) => I.base32(Buffer.from(s))).join(',') === ',my,mzxq,mzxw6,mzxw6yq,mzxw6ytb,mzxw6ytboi')
  const l = I.newLabel()
  check('a new label is 26 base32 characters', I.LABEL_RE.test(l) && l !== I.newLabel())
  const dir = path.join(process.env.CLAUDE_HUB_HOME, 'pipe-id')
  const a = I.ensureIdentity(dir)
  const b = I.ensureIdentity(dir)
  check('the identity is made once and kept', a.made && !b.made && a.identity.pcid === b.identity.pcid)
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'identity.json'), 'utf8'))
  check('identity.json holds pcid, public key and a PKCS#8 private key', j.pcid === a.identity.pcid && j.pub === a.identity.pub && /BEGIN PRIVATE KEY/.test(j.privateKey))
})

section('START frames', () => {
  const v4 = decodeStart(Buffer.from(V.start.ipv4.hex, 'hex'))
  check('IPv4 START from the vectors', v4 && v4.address === V.start.ipv4.address && v4.port === V.start.ipv4.port && v4.stream === V.start.ipv4.stream && v4.family === 'IPv4')
  const v6 = decodeStart(Buffer.from(V.start.ipv6.hex, 'hex'))
  check('IPv6 START from the vectors', v6 && v6.address === V.start.ipv6.address && v6.port === V.start.ipv6.port && v6.stream === V.start.ipv6.stream && v6.family === 'IPv6')
  const bad = (mut) => { const b = Buffer.from(V.start.ipv4.hex, 'hex'); mut(b); return decodeStart(b) === null }
  check('a wrong magic, a non-zero byte 5, unknown flags or an unmapped IPv4 address are refused',
    bad((b) => { b[0] = 0x58 }) && bad((b) => { b[5] = 1 }) && bad((b) => { b[4] = 2 }) && bad((b) => { b[18] = 0 }) && decodeStart(Buffer.alloc(10)) === null)
})

section('relay addresses', () => {
  const a = parseRelay('wss://relay.pipe.test')
  const b = parseRelay('wss://Relay.Pipe.Test:8443')
  check('a relay address without a port is port 443', a.host === 'relay.pipe.test' && a.port === 443 && a.hostHeader === 'relay.pipe.test' && a.url === 'wss://relay.pipe.test')
  check('a relay address with a port keeps it (Host header too)', b.host === 'relay.pipe.test' && b.port === 8443 && b.hostHeader === 'relay.pipe.test:8443' && b.url === 'wss://relay.pipe.test:8443')
  const throws = (s) => { try { parseRelay(s); return false } catch { return true } }
  check('http, a path, a user or a number are refused', throws('https://relay.pipe.test') && throws('wss://relay.pipe.test/x') && throws('wss://u:p@relay.pipe.test') && throws('wss://127.0.0.1'))
})

class FakeWs extends EventEmitter {
  constructor(url, opts) { super(); this.url = url; this.opts = opts; this.sent = []; this.readyState = 0; FakeWs.last = this; FakeWs.made++ }
  send(s) { this.sent.push(JSON.parse(s)) }
  ping() {}
  close(code) { this.end(code || 1000) }
  terminate() { this.end(1006) }
  open() { this.readyState = 1; this.emit('open') }
  recv(obj) { this.emit('message', Buffer.from(JSON.stringify(obj)), false) }
  end(code) { if (this.readyState === 3) return; this.readyState = 3; this.emit('close', code) }
}
FakeWs.made = 0

section('reconnect timing on a fake clock', () => {
  const T = fakeTimers()
  const id = I.fromPrivateKey(V.key.privateKeyPkcs8Pem)
  const states = []
  const c = new PipeClient({ relay: 'wss://relay.pipe.test:8443', identity: id, labelHash: V.label.labelHash, enrol: 'CODE', WebSocket: FakeWs, timers: T, random: () => 0, onPhone() {} })
  c.on('state', (s, d) => states.push([s, d]))
  c.openData = () => {}
  c.start()
  const ws1 = FakeWs.last
  check('the control channel goes to /v1/control on the relay with the port', ws1.url === 'wss://relay.pipe.test:8443/v1/control' && ws1.opts.servername === 'relay.pipe.test')
  ws1.open()
  const hello = ws1.sent[0]
  check('hello carries v, pcid, pub, labelHash, enrol and client', hello.t === 'hello' && hello.v === 1 && hello.pcid === V.key.pcid && hello.pub === V.key.pub && hello.labelHash === V.label.labelHash && hello.enrol === 'CODE' && typeof hello.client === 'string')
  ws1.recv({ t: 'challenge', nonce: V.signIn.nonce })
  check('the proof signs relay host (no port), pcid and nonce', ws1.sent[1].t === 'prove' && ws1.sent[1].sig === V.signIn.sig)
  ws1.recv({ t: 'ready', session: 'abcdef0123456789', dataToken: 'a'.repeat(64), host: V.key.pcid + '.pipe.test', pool: 4, maxStreams: 64, pingEvery: 25 })
  check('ready: online', c.state === 'online')
  c.setLabel('b'.repeat(64))
  check('a new label is sent at once while online', ws1.sent[2].t === 'label' && ws1.sent[2].labelHash === 'b'.repeat(64))
  T.advance(30 * 1000)
  ws1.end(1006)
  const waits = []
  for (let i = 0; i < 9; i++) {
    const d = c.retryAt - T.now()
    waits.push(d / 1000)
    T.advance(d)
    FakeWs.last.end(1006)
  }
  check('waits 1, 2, 4, 8, 15, 30, then 60 seconds', waits.join(',') === '1,2,4,8,15,30,60,60,60', waits.join(','))
  T.advance(c.retryAt - T.now())
  const ws2 = FakeWs.last
  ws2.open()
  check('the enrolment code is not sent again after a sign-in', ws2.sent[0].t === 'hello' && !('enrol' in ws2.sent[0]))
  ws2.recv({ t: 'challenge', nonce: 'x' }); ws2.recv({ t: 'ready', session: '1', dataToken: 'a'.repeat(64), pool: 4 })
  T.advance(61 * 1000)
  ws2.end(1006)
  check('after a session of a minute the wait is 1 second again', c.retryAt - T.now() === 1000)
  c.random = () => 0.999
  T.advance(c.retryAt - T.now()); FakeWs.last.end(1006)
  const extra = c.retryAt - T.now()
  check('each wait has up to 20% random extra', extra > 2000 && extra <= 2400, String(extra))
  c.random = () => 0
  T.advance(c.retryAt - T.now())
  const ws3 = FakeWs.last
  ws3.open(); ws3.recv({ t: 'challenge', nonce: 'x' }); ws3.recv({ t: 'ready', session: '1', dataToken: 'a'.repeat(64), pool: 4 })
  ws3.recv({ t: 'replaced' }); ws3.end(4001)
  check('after replaced it waits at least 60 seconds', c.retryAt - T.now() >= 60000)
  T.advance(c.retryAt - T.now())
  FakeWs.last.open(); FakeWs.last.recv({ t: 'denied', code: 'busy', retry: 120 }); FakeWs.last.end(4003)
  check('denied busy waits the relay’s retry time', c.retryAt - T.now() >= 120000 && c.state === 'retrying')
  T.advance(c.retryAt - T.now())
  const before = FakeWs.made
  FakeWs.last.open(); FakeWs.last.recv({ t: 'denied', code: 'unknown-pc' }); FakeWs.last.end(4003)
  T.advance(10 * 60 * 1000)
  check('denied (not busy) stops, with the reason', c.state === 'denied' && c.detail.code === 'unknown-pc' && FakeWs.made === before)
  c.start()
  const ws4 = FakeWs.last
  ws4.open()
  T.advance(10001)
  check('a sign-in that takes over 10 seconds is ended', ws4.readyState === 3)
  T.advance(c.retryAt - T.now())
  const ws5 = FakeWs.last
  ws5.open(); ws5.recv({ t: 'challenge', nonce: 'x' }); ws5.recv({ t: 'ready', session: '1', dataToken: 'a'.repeat(64), pool: 4, pingEvery: 25 })
  T.advance(50 * 1000)
  check('still on at 50 seconds without a frame', ws5.readyState === 1)
  T.advance(30 * 1000)
  check('ended after 60 seconds without a frame', ws5.readyState === 3)
  c.stop({ bye: true })
  check('off', c.state === 'off')
})

module.exports = { section }

;(async () => {
  for (const extra of [require('./pipe-unit2'), require('./pipe-fix')]) for (const s of extra.sections || []) sections.push(s)
  for (const [name, fn] of sections) {
    console.log('pipe: ' + name)
    try { await fn() } catch (e) { check(name + ' ran to the end', false, e && e.stack) }
  }
  finish()
})()
