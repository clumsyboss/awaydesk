import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { createRequire } from 'node:module'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f)).href)
const P = await core('pairing.ts')
const Q = await core('qr.ts')
const C = await core('confirmations.ts')
const jsQR = createRequire(import.meta.url)('jsqr')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const T = 'AbCdEfGh1234_-xyzQ0987'

console.log('core: a pairing link in the address')
check('#p=<ticket> gives the ticket', P.ticketInAddress('#p=' + T) === T)
check('without the #', P.ticketInAddress('p=' + T) === T)
check('no address part, or another one: none', P.ticketInAddress('') === null && P.ticketInAddress('#') === null && P.ticketInAddress('#chat=' + T) === null)
check('something that is not a ticket is not taken (too short, odd letters, extra parts)', P.ticketInAddress('#p=abc') === null &&
  P.ticketInAddress('#p=' + T + '&x=1') === null && P.ticketInAddress('#p=' + T.slice(0, 10) + '<b>' + T.slice(13)) === null && P.ticketInAddress('#p=' + 'a'.repeat(65)) === null)
check('an address with a #p= part is taken out of the address bar, a good ticket or not', P.addressHoldsTicket('#p=' + T) && P.addressHoldsTicket('#p=zzz') && !P.addressHoldsTicket('#top') && !P.addressHoldsTicket(''))

console.log('core: which way the page came, and using the ticket')
const answer = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new Error('no body'); return body } })
check('/via says pipe, tailnet or local', await P.viaOf(answer(200, { via: 'pipe' })) === 'pipe' && await P.viaOf(answer(200, { via: 'tailnet' })) === 'tailnet' && await P.viaOf(answer(200, { via: 'local' })) === 'local')
check('an older hub, or nothing sensible, counts as local (the 6-digit code stays)', await P.viaOf(answer(404)) === 'local' && await P.viaOf(answer(200, { via: 'x' })) === 'local' &&
  await P.viaOf(async () => { throw new Error('offline') }) === 'local')
let sent
const spy = (status, body) => async (url, init) => { sent = { url, init }; return answer(status, body)() }
let r = await P.redeemTicket(T, spy(200, { ok: true }))
check('a good ticket signs in; it goes to /pair as JSON, the ticket alone', r.ok === true && sent.url === '/pair' && sent.init.method === 'POST' &&
  JSON.stringify(JSON.parse(sent.init.body)) === JSON.stringify({ ticket: T }) && sent.init.headers['Content-Type'] === 'application/json')
r = await P.redeemTicket(T, spy(403, { ok: false, reason: 'invalid' }))
check('used, unknown or run out: invalid', r.ok === false && r.reason === 'invalid')
r = await P.redeemTicket(T, spy(403, { ok: false }))
check('no reason given is the same as invalid', r.ok === false && r.reason === 'invalid')
r = await P.redeemTicket(T, spy(403, undefined))
check('an answer that is not JSON is invalid too', r.ok === false && r.reason === 'invalid')
check('too many tries and paused are told apart', (await P.redeemTicket(T, spy(429, { ok: false, reason: 'tooMany' }))).reason === 'tooMany' &&
  (await P.redeemTicket(T, spy(429, { ok: false, reason: 'paused' }))).reason === 'paused')
r = await P.redeemTicket(T, async () => { throw new TypeError('Failed to fetch') })
check('no connection is its own case', r.ok === false && r.reason === 'unreachable')

const copySpy = () => { const c = { forgot: 0, forget: () => { c.forgot++ } }; return c }
let cs = copySpy()
r = await P.redeemTicket(T, spy(200, { ok: true }), cs)
check('a ticket that signs in forgets the copy the page kept', r.ok === true && cs.forgot === 1)
cs = copySpy()
await P.redeemTicket(T, spy(403, { ok: false, reason: 'invalid' }), cs)
await P.redeemTicket(T, spy(429, { ok: false, reason: 'tooMany' }), cs)
await P.redeemTicket(T, async () => { throw new TypeError('Failed to fetch') }, cs)
check('... a ticket that doesn\'t (used, too many, no answer) keeps it', cs.forgot === 0)
cs = copySpy()
let rc = await P.redeemCode('123456', spy(200, { ok: true }), cs)
check('a 6-digit code that signs in: ok, sent to /pair as JSON, and the copy forgotten', rc === 'ok' && sent.url === '/pair' && sent.init.method === 'POST' &&
  JSON.stringify(JSON.parse(sent.init.body)) === JSON.stringify({ code: '123456' }) && sent.init.headers['Content-Type'] === 'application/json' && cs.forgot === 1)
cs = copySpy()
rc = await P.redeemCode('123456', spy(403, { ok: false }), cs)
const rc2 = await P.redeemCode('123456', async () => { throw new TypeError('Failed to fetch') }, cs)
check('... a code refused, or no answer: told apart, and the copy kept', rc === 'refused' && rc2 === 'unreachable' && cs.forgot === 0)

console.log('core: what the pair screen says')
const W = C.pairingWords
check('a used or run-out code: says so, and to make a new QR code on the PC or on a signed-in device', /used or has run out/.test(P.redeemFailureText('invalid', 'pipe')) &&
  /new QR code on the PC, or on a device that is signed in/.test(P.redeemFailureText('invalid', 'pipe')) && P.redeemFailureText('invalid', 'local') === W.ticketUsed)
check('too many tries and paused say to wait', /Wait a few minutes/.test(P.redeemFailureText('tooMany', 'pipe')) && /15 minutes/.test(P.redeemFailureText('paused', 'pipe')))
check('over Tailscale the old wording about Tailscale stays; elsewhere it is not mentioned', /on Tailscale/.test(P.redeemFailureText('unreachable', 'tailnet')) &&
  !/Tailscale/.test(P.redeemFailureText('unreachable', 'pipe')))
check('no sentence uses an em dash', Object.values(W).filter((v) => typeof v === 'string').concat(P.countdownText(1000)).every((s) => !s.includes('—')))
const conf = C.confirmations.pairLink()
check('making a pairing code asks first, saying who gets in and for how long', /10 minutes/.test(conf.description) && /works once/.test(conf.description) && conf.confirm === 'Make a code')

console.log('core: the countdown and the states of the piece that shows a code')
check('minutes and seconds, a part of a second counts as the whole one', P.countdownText(10 * 60 * 1000) === '10:00' && P.countdownText(9 * 60 * 1000 + 41 * 1000) === '9:41' &&
  P.countdownText(60 * 1000) === '1:00' && P.countdownText(59001) === '1:00' && P.countdownText(5000) === '0:05' && P.countdownText(1) === '0:01' && P.countdownText(0) === '0:00' && P.countdownText(-50) === '0:00')
check('the time left never goes below nothing', P.msLeft(1000, 5000) === 0 && P.msLeft(5000, 1000) === 4000)
const t = { ticket: T, url: 'https://abc.example/#p=' + T, expiresAt: 10_000_000 }
check('asking: nothing yet', P.ticketView(null, null, 0).state === 'asking')
check('the hub said no: its own sentence', JSON.stringify(P.ticketView(null, 'No pipe.', 0)) === JSON.stringify({ state: 'failed', text: 'No pipe.' }))
const v = P.ticketView(t, null, t.expiresAt - (9 * 60 + 41) * 1000)
check('with a ticket: the link and "9:41"', v.state === 'live' && v.url === t.url && v.countdown === '9:41' && W.left(v.countdown) === '9:41 left')
check('the line reads "The code works once. 9:41 left"', (W.worksOnce + ' ' + W.left(v.countdown)) === 'The code works once. 9:41 left')
check('at the end it has ended, and stays ended', P.ticketView(t, null, t.expiresAt).state === 'ended' && P.ticketView(t, null, t.expiresAt + 99999).state === 'ended')
check('a new ticket after "Make a new one" is live again', P.ticketView({ ...t, expiresAt: t.expiresAt + 600000 }, null, t.expiresAt).state === 'live')

console.log('core: the QR picture holds exactly the link')
const decode = (text, scale = 6) => {
  const qr = Q.makeQr(text)
  const side = Q.qrViewSize(qr)
  const px = new Uint8ClampedArray(side * side * scale * scale * 4).fill(255)
  const d = Q.qrPath(qr)
  const re = /M(\d+) (\d+)h(\d+)v1h-(\d+)z/g
  let m
  let bars = 0
  let rest = d
  while ((m = re.exec(d))) {
    bars++
    rest = rest.replace(m[0], '')
    for (let y = +m[2] * scale; y < (+m[2] + 1) * scale; y++) for (let x = +m[1] * scale; x < (+m[1] + +m[3]) * scale; x++) {
      const i = (y * side * scale + x) * 4
      px[i] = px[i + 1] = px[i + 2] = 0
    }
  }
  const got = jsQR(px, side * scale, side * scale)
  return { got: got && got.data, bars, rest, qr, d }
}
const link = 'https://hub1.0123456789abcdef.example.net/#p=' + T
const dec = decode(link)
check('the link is read back from the picture, exactly', dec.got === link, String(dec.got))
check('the path is nothing but bars (no stray text in it)', dec.bars > 50 && dec.rest === '')
check('a quiet margin of 4 modules on every side', Q.QR_MARGIN === 4 && Q.qrViewSize(dec.qr) === dec.qr.size + 8 &&
  [...dec.d.matchAll(/M(\d+) (\d+)h(\d+)/g)].every((x) => +x[1] >= 4 && +x[2] >= 4 && +x[1] + +x[3] <= dec.qr.size + 4 && +x[2] < dec.qr.size + 4))
const odd = ['https://a.b/#p=' + 'x'.repeat(22), 'https://very-long-label-0123456789abcdef0123456789abcdef.deeper.sub.domain.example.org/#p=' + T, 'http://127.0.0.1:9412/#p=' + T]
check('other links too, long and short', odd.every((u) => decode(u).got === u))
check('different links give different pictures', Q.qrPath(Q.makeQr(link)) !== Q.qrPath(Q.makeQr(link + 'x')))

console.log('\n' + passed + ' passed, ' + failed + ' failed')
process.exit(failed ? 1 : 0)
