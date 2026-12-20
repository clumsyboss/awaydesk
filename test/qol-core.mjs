import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f)).href)
const require = createRequire(import.meta.url)

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

globalThis.document = { addEventListener() {}, visibilityState: 'visible' }
globalThis.WebSocket = { OPEN: 1 }
globalThis.location = { pathname: '/', hash: '', protocol: 'https:', host: 'pc.example.test', reload() {} }
globalThis.history = { state: null, replaceState() {}, pushState() {} }
globalThis.window = { addEventListener() {} }

const F = await core('features.ts')
const R = await core('reach.ts')
const D = await core('devices.ts')
const P = await core('pairing.ts')
const A = await core('apps.ts')
const PA = await core('phone-access.ts')
const C = await core('confirmations.ts')
const { Hub, OFFLINE_TITLE, OFFLINE_TEXT, DRAFT_KEPT } = await core('hub.ts')

console.log('feature flags')
{
  const hubFlags = require('../src/features.js')
  const extFlags = require('../extension/lib/features.js')
  check('the web app knows the same features as the Hub and the extension', JSON.stringify([...F.FEATURES]) === JSON.stringify(hubFlags.FEATURES) && JSON.stringify(hubFlags.FEATURES) === JSON.stringify(extFlags.FEATURES))
  check('every feature is on in the main edition (Awaydesk 0.3.0), in the Hub and the extension', hubFlags.FEATURES.every((f) => hubFlags.hasFeature('main', f) && extFlags.hasFeature('main', f)) && Object.values(hubFlags.enabled()).every((v) => v === true))
  check('an unknown feature is off', !hubFlags.hasFeature('main', 'nothing') && !extFlags.hasFeature('main', 'nothing'))
  check('the start log line lists the features that are on', hubFlags.logLine() === 'features on: ' + hubFlags.FEATURES.join(', '))
  check('until the PC says, and with a Hub from before the flags, every feature is on', Object.values(F.ALL_ON).every((v) => v === true) && Object.values(F.featuresFrom(undefined)).every((v) => v === true) && Object.values(F.featuresFrom('x')).every((v) => v === true))
  const some = F.featuresFrom({ reachBanner: false, needsYouBadge: 'no', extra: false })
  check('a feature the PC names as false is off; anything else stays on; unknown names are dropped', some.reachBanner === false && some.needsYouBadge === true && some.securityVerdict === true && !('extra' in some))
}

console.log('nothing lost while the PC can\'t be reached')
{
  const copy = { read: () => null, wants: () => false, confirmed() {}, takeNotice: () => false, protocols: () => undefined }
  const h = new Hub(copy)
  const notices = []
  h.onNotice((n) => notices.push(n))
  const session = { id: 's1', readonly: false }
  h.ws = { readyState: 3, send() { throw new Error('sent on a closed connection') }, close() {} }
  check('a message while the connection is down: not sent (false), and the box says so itself (no notice)', h.message(session, 'hello') === false && notices.length === 0)
  check('resume and continue here: the same (the box keeps the text)', h.resume('s1', 'x') === false && h.continueHere('s1', 'x') === false && notices.length === 0)
  const acts = [
    () => h.answer('s1', 'r1', true), () => h.answerQuestions('s1', 'r1', {}, {}), () => h.stop('s1'), () => h.removeDevice('d1'),
    () => h.newPairCode(), () => h.setAway(true), () => h.switchAccount('Work'), () => h.startSession('Work'), () => h.updateUsage(),
    () => h.setAccountSetting('Work', { keepAlive: true }), () => h.setAutoContinue({ mode: 'off' }), () => h.stopWaiting('w1'),
    () => h.signIn('Work', 'main'), () => h.sendSignInCode('c'), () => h.cancelSignIn(), () => h.pinChat('s1', 'Work'), () => h.unpinChat('s1'),
    () => h.cancelSchedule('x'), () => h.testPush(), () => h.setPushPrefs({ marker: 1 }), () => h.start({ text: 'hi', attachments: [] }),
  ]
  const answers = acts.map((f) => f())
  check('every other action while down: false, and the person is told each time ("offline")', answers.every((a) => a === false) && notices.length === acts.length && notices.every((n) => n.type === 'offline'), JSON.stringify(answers))
  check('nothing changes on this device for an action that didn\'t go: away, busy, notification choices', h.getState().away === false && h.getState().accountBusy === null && h.getState().push.prefs.marker === undefined)
  let gone = null
  await h.enablePush({}).catch(() => {})
  h.set({ push: { ...h.getState().push, key: 'k' } })
  check('the words: told plainly, and the message box\'s own line', OFFLINE_TITLE === 'Not connected to your PC' && /Try again once it.s back/.test(OFFLINE_TEXT) && DRAFT_KEPT === 'Not connected to your PC. Your message is still here.')
  await h.disablePush().catch((e) => { gone = e.message })
  check('turning notifications off while down says so (it is not done)', gone === OFFLINE_TITLE + '. ' + OFFLINE_TEXT)

  const sent = []
  h.ws = { readyState: 1, send: (s) => sent.push(JSON.parse(s)), close() {} }
  notices.length = 0
  check('connected: a message goes (true), and so does an answer', h.message(session, 'hello') === true && h.answer('s1', 'r1', true) === true && sent.map((m) => m.type).join() === 'send,answer' && notices.length === 0)
  check('connected: an account action goes and marks the account busy; away is set as it goes', h.switchAccount('Work') === true && h.getState().accountBusy === 'Work' && h.setAway(true) === true && h.getState().away === true)
  let closer = null
  const W = globalThis.WebSocket
  globalThis.WebSocket = function (url) { const ws = { readyState: 0, url, send() {}, close() {} }; closer = ws; return ws }
  globalThis.WebSocket.OPEN = 1
  globalThis.setTimeout = ((st) => (fn, ms) => (ms >= 1000 ? 0 : st(fn, ms)))(globalThis.setTimeout)
  h.connect()
  h.set({ accountBusy: 'Work' })
  closer.onclose()
  check('a dropped connection clears what an account action was waiting for', h.getState().accountBusy === null && h.getState().connected === false)
  globalThis.WebSocket = W
  h.receive({ type: 'hello', sessions: [], accounts: { live: null, others: [], needPinning: [] }, devices: [], me: 'd', defaults: { cwd: '' }, features: { shareNotes: false } })
  check('the hello\'s features land in the state', h.getState().features.shareNotes === false && h.getState().features.reachBanner === true)
  notices.length = 0
  h.receive({ type: 'sharingEnded', port: 5173, why: 'idle' })
  h.receive({ type: 'sharingEnded', port: 'x', why: 'idle' })
  check('a page whose sharing ended by itself is told once, with its port and why; a bad port is dropped', notices.length === 1 && notices[0].type === 'sharingEnded' && notices[0].port === 5173 && notices[0].why === 'idle')
  h.receive({ type: 'pairCode', code: '123456', expiresAt: 1000 })
  check('a code that has run out stays, so its card can say it has ended', h.getState().pairCode && h.getState().pairCode.code === '123456')
}

console.log('the "Can\'t reach your PC" line and the "needs you" count')
check('the line\'s words, and why it may be after a while', R.reachText(false) === 'Can\'t reach your PC, trying again…' && R.reachText(true) === 'Can\'t reach your PC, trying again. It may be asleep or off.')
check('a short drop shows nothing; the reason comes after a minute', R.REACH_GRACE_MS === 2000 && R.REACH_LONG_MS === 60000)
{
  const ss = [{ status: 'waiting' }, { status: 'waiting', closed: true }, { status: 'working' }, { status: 'waiting' }, { status: 'idle' }]
  check('the chats that need you: waiting and not closed', R.needsYouCount(ss) === 2 && R.needsYouCount([]) === 0)
  check('the tab title: "(2) Awaydesk", and the plain name with none', R.titleWith(2) === '(2) Awaydesk' && R.titleWith(0) === 'Awaydesk')
}

console.log('why a code failed, and signing in')
{
  const spy = (status, body) => async () => ({ ok: status === 200, status, json: async () => { if (body === null) throw new Error('no json'); return body } })
  const cs = { forget() {} }
  const got = []
  for (const reason of ['wrong', 'ended', 'tooMany', 'paused']) got.push(await P.redeemCode('123456', spy(403, { ok: false, reason }), cs))
  check('the PC\'s reason comes through: wrong, ended, too many tries, paused', got.join() === 'wrong,ended,tooMany,paused')
  check('no reason, an odd one, or no JSON (a PC from before): refused, as before', (await P.redeemCode('1', spy(403, { ok: false }), cs)) === 'refused' && (await P.redeemCode('1', spy(403, { reason: 'x' }), cs)) === 'refused' && (await P.redeemCode('1', spy(500, null), cs)) === 'refused')
  check('each reason in plain words', P.codeFailureText('wrong', 'local') === C.pairingWords.codeWrong && /isn.t right/.test(C.pairingWords.codeWrong) &&
    P.codeFailureText('ended', 'local') === C.pairingWords.codeEnded && /has ended/.test(C.pairingWords.codeEnded) &&
    P.codeFailureText('tooMany', 'tailnet') === C.pairingWords.codeTooMany && /too many wrong tries/.test(C.pairingWords.codeTooMany) &&
    P.codeFailureText('paused', 'local') === C.pairingWords.paused && P.codeFailureText('refused', 'local') === C.pairingWords.codeRefused)
  check('no answer: the Tailscale advice only over Tailscale', P.codeFailureText('unreachable', 'tailnet') === C.pairingWords.unreachableTailscale && P.codeFailureText('unreachable', 'local') === C.pairingWords.unreachable)
  check('the code card: the time left while it works, then ended', JSON.stringify(P.codeCardView(10 * 60000 + 1000, 1000)) === '{"ended":false,"countdown":"10:00"}' && P.codeCardView(5000, 4001).countdown === '0:01' && P.codeCardView(5000, 5000).ended === true)
  check('the code card\'s words: Add a device, that it ended with what to do, Copy code', C.pairingWords.codeCardTitle === 'Add a device' && C.pairingWords.codeCardEnded === 'This code has ended. Make a new one.' && C.pairingWords.copyCode === 'Copy code' && /works once/.test(C.pairingWords.codeCardText('https://x')))
}

console.log('your devices')
check('the kind as the PC says it', D.deviceKind({ kind: 'tablet', name: 'Android · Chrome' }) === 'tablet' && D.deviceKind({ kind: 'computer', name: 'x' }) === 'computer')
check('a PC from before kinds: from the name, as the PC does', D.deviceKind({ name: 'iPad · Safari' }) === 'tablet' && D.deviceKind({ name: 'Windows · Edge' }) === 'computer' && D.deviceKind({ name: 'Mac · Safari' }) === 'computer' && D.deviceKind({ name: 'Android · Chrome' }) === 'phone' && D.deviceKind({ name: '' }) === 'phone' && D.deviceKind({ kind: 'toaster', name: 'iPhone' }) === 'phone')
{
  const now = new Date(2026, 11, 12, 15, 0).getTime()
  const t = D.addedText(new Date(2026, 2, 3, 9, 0).getTime(), now)
  const old = D.addedText(new Date(2025, 2, 3, 9, 0).getTime(), now)
  check('the day it was added, with the year only when it is not this year', /^Added \S/.test(t) && /3/.test(t) && !/2026/.test(t) && /2025/.test(old), t + ' / ' + old)
}

console.log('sharing a page')
{
  const t0 = 1_000_000
  check('the time left in short words', A.leftLabel(t0 + 35 * 60000, t0) === '35 min' && A.leftLabel(t0 + 100 * 60000, t0) === '1 h 40 min' && A.leftLabel(t0 + 120 * 60000, t0) === '2 h' && A.leftLabel(t0, t0) === null)
  check('the line on a shared page says the rule and the time left', A.sharedMark(t0 + 100 * 60000, t0) === 'Shared. Stops by itself after 2 hours without use (1 h 40 min left).')
  check('the notes: stopped from here, and ended by itself after 2 hours', A.stoppedSharingTitle('My site') === 'Stopped sharing My site' && A.sharingEndedTitle('My site') === 'Sharing My site ended' && A.sharingEndedText('idle') === 'Not used for 2 hours.' && A.sharingEndedText('') === 'It stopped on the PC.')
  check('a page not looked at yet is named by its port', A.sharedName(4321) === 'Page on port 4321')
  A.rememberNames([{ port: 4321, title: 'Shop preview', program: 'node' }, { port: 8080, title: '', program: 'x' }])
  check('a page the list found is named by its title', A.sharedName(4321) === 'Shop preview' && A.sharedName(8080) === 'Page on port 8080')
}

console.log('the verdict of the Remote access section')
{
  const base = { setUp: true, on: true, state: 'on', canTurnOn: true, host: 'x.example.test', cert: { expiresAt: Date.now() + 30 * 86400e3, renewalFailed: false }, watch: { ok: true, checkedAt: Date.now(), caaUncheckedSince: null, caaOneService: false }, warning: null, service: null, problem: null, notice: null, addressNotChanged: null }
  const S = (patch) => ({ ...base, ...patch })
  const v = PA.verdict(S({}))
  check('on with nothing wrong: safe to use, nothing more', v.tone === 'good' && v.title === 'Remote access is safe to use' && v.text === null)
  const retry = PA.verdict(S({ watch: { ...base.watch, ok: false } }))
  check('on while the PC retries a check: still safe, with a calm line pointing to the details', retry.tone === 'good' && /Technical details/.test(retry.text))
  const bad = PA.verdict(S({ warning: 'A certificate appeared that this PC did not ask for.' }))
  check('a certificate this PC did not ask for: turn Remote access off now, with what to do', bad.tone === 'bad' && bad.title === 'Turn Remote access off now' && bad.text === PA.phoneAccessWords.warningHelp)
  const mismatch = PA.verdict(S({ warning: 'Another domain.', service: { kind: 'mismatch', waiting: false } }))
  check('a domain from the service that didn\'t match: needs a look, not "turn off"', mismatch.tone === 'warn' && mismatch.title === 'Remote access needs a look')
  check('off, not set up or connecting: no verdict', PA.verdict(S({ on: false, state: 'off' })) === null && PA.verdict(S({ setUp: false })) === null && PA.verdict(S({ state: 'connecting' })) === null)
  check('the fold is called Technical details', PA.verdictWords.details === 'Technical details')
  const words = [v.title, retry.text, bad.title, mismatch.title, mismatch.text].join(' ')
  check('no phone-only words, no "relay" or "hub" in the new lines', !/\bphone\b|relay|\bhub\b/i.test(words))
}

console.log('QD3: the review\'s findings (nothing lost, the verdict, the code card, the line, the names)')
{
  const HUB_SRC = path.join(import.meta.dirname, '..', 'web', 'src', 'core', 'hub.ts')
  const copy = { read: () => null, wants: () => false, confirmed() {}, takeNotice: () => false, protocols: () => undefined, ensureCookie: async () => 'ok' }
  const hello = (extra) => Object.assign({ type: 'hello', sessions: [], accounts: { live: null, others: [], needPinning: [] }, devices: [], me: 'd', defaults: { cwd: '' } }, extra)
  const timers = []
  const realST = globalThis.setTimeout
  const realCT = globalThis.clearTimeout
  globalThis.setTimeout = (fn, ms) => { const t = { fn, ms, on: true }; timers.push(t); return t }
  globalThis.clearTimeout = (t) => { if (t && typeof t === 'object') t.on = false }
  const runWaits = () => { for (const t of timers.splice(0)) if (t.on && t.ms >= 6000) t.fn() }
  const session = { id: 's1', readonly: false }

  const h = new Hub(copy)
  const notices = []
  h.onNotice((n) => notices.push(n))
  h.ws = { readyState: 3, send() { throw new Error('sent on a closed connection') }, close() {} }
  check('Continue here and Resume with nothing typed while down: not sent, and the person is told (no box line to say it)', h.continueHere('s1', '') === false && h.resume('s1', '  ') === false && notices.length === 2 && notices.every((n) => n.type === 'offline'), JSON.stringify(notices))
  notices.length = 0
  check('... with something typed, the box keeps it and says so itself (no notice), as before', h.continueHere('s1', 'x') === false && h.resume('s1', '', ['file-1']) === false && notices.length === 0)

  const t0 = Date.now()
  const r = await Promise.race([h.schedule(session, { at: t0 + 3600e3, text: 'made-up' }), new Promise((res) => realST(() => res('waited'), 300))])
  check('Send later while down: refused at once, the text stays, in the message box\'s words', r !== 'waited' && r.ok === false && r.text === DRAFT_KEPT, JSON.stringify(r))
  const r2 = await Promise.race([h.editSchedule('x', { text: 'made-up' }), new Promise((res) => realST(() => res('waited'), 300))])
  check('... and so is a change to a scheduled message', r2 !== 'waited' && r2.ok === false && r2.text === DRAFT_KEPT)

  const sent = []
  let closes = 0
  const live = { readyState: 1, send: (x) => sent.push(JSON.parse(x)), close() { closes++ }, onclose: () => {}, onmessage: () => {} }
  h.ws = live
  h.set({ connected: true })
  h.receive(hello({ acks: true }))
  let lost = 0
  check('a PC that answers acks: a message asks for one', h.message(session, 'Yes, go ahead', [], () => lost++) === true && typeof sent.at(-1).ack === 'string' && sent.at(-1).type === 'send')
  h.receive({ type: 'ack', ack: sent.at(-1).ack })
  runWaits()
  check('... the PC\'s word came: nothing comes back, the connection stays', lost === 0 && closes === 0 && h.getState().connected === true && notices.length === 0)
  notices.length = 0
  check('an answer and a new chat ask too', h.answer('s1', 'r1', true, () => lost++) === true && typeof sent.at(-1).ack === 'string' &&
    h.start({ text: 'made-up', attachments: [] }, () => lost++) === true && typeof sent.at(-1).ack === 'string')
  runWaits()
  check('no word from the PC in time: both come back, the person is told once, and the dead connection is given up', lost === 2 && notices.filter((n) => n.type === 'notConfirmed').length === 1 && closes === 1 && live.onclose === null && live.onmessage === null && h.getState().connected === false, JSON.stringify({ lost, notices, closes }))
  const W = globalThis.WebSocket
  let made = null
  globalThis.WebSocket = function (url) { made = { readyState: 0, url, sent: [], send(x) { this.sent.push(JSON.parse(x)) }, close() {} }; return made }
  globalThis.WebSocket.OPEN = 1
  h.connect()
  made.readyState = 1
  made.onopen()
  h.receive(hello({ acks: true }))
  lost = 0
  notices.length = 0
  h.message(session, 'made-up', [], () => lost++)
  made.readyState = 3
  made.onclose()
  check('the connection closes before the PC\'s word: it comes back at once, told once', lost === 1 && notices.filter((n) => n.type === 'notConfirmed').length === 1)
  h.connect()
  made.readyState = 1
  made.onopen()
  h.receive(hello({}))
  lost = 0
  h.message(session, 'made-up', [], () => lost++)
  runWaits()
  check('a PC from before (no acks in its hello): no ack asked, nothing comes back', !('ack' in made.sent.at(-1)) && lost === 0)
  globalThis.WebSocket = W

  const fresh = new Hub(copy)
  check('a page that has not failed to connect yet: no "Can\'t reach" line (Connecting to your PC… says it)', fresh.getState().reachLost === false && h.getState().reachLost === true)

  h.receive({ type: 'pairCode', code: '123456', expiresAt: 5_000_000 })
  h.receive({ type: 'pairCodeEnded', expiresAt: 4_000_000, why: 'used' })
  check('a word about another code leaves this one counting', h.getState().pairCode.stopped === undefined)
  h.receive({ type: 'pairCodeEnded', expiresAt: 5_000_000, why: 'used' })
  const used = P.codeCardView(5_000_000, 1_000_000, h.getState().pairCode.stopped)
  check('the code was used: the card says so, with no countdown (and so no Copy code)', used.ended === true && used.text === C.pairingWords.codeCardUsed && /was used/.test(used.text))
  const many = P.codeCardView(5_000_000, 1_000_000, 'tooMany')
  check('too many wrong tries: the card says so', many.ended === true && /too many wrong tries/.test(many.text))
  check('run out: as before', P.codeCardView(1000, 2000).text === C.pairingWords.codeCardEnded)

  const base = { setUp: true, on: true, state: 'on', canTurnOn: true, host: 'x.example.test', cert: { expiresAt: Date.now() + 30 * 86400e3, renewalFailed: false }, watch: { checkedAt: Date.now(), ok: true, unknown: 0, caaUncheckedSince: null, caaOneService: false }, warning: null, service: null, problem: null, notice: null, addressNotChanged: null }
  const S = (patch) => ({ ...base, ...patch })
  const RESET = 'The address could not be changed; the previous address is still in use. Reset it again.'
  const addr = PA.verdict(S({ addressNotChanged: RESET }))
  check('the address was not changed: not "safe", and "Reset it again" is in the verdict, in sight', addr.tone !== 'good' && addr.title !== PA.verdictWords.safe && addr.text.includes('Reset it again'))
  const offAddr = PA.verdict(S({ on: false, state: 'off', addressNotChanged: RESET }))
  check('... also while Remote access is off', !!offAddr && offAddr.text.includes('Reset it again'))
  const CERT = 'A certificate for this PC’s address appeared in the public logs that this PC did not ask for.'
  check('a certificate not asked for while on: still "Turn Remote access off now"', PA.verdict(S({ warning: CERT, watch: { ...base.watch, unknown: 1 } })).title === 'Turn Remote access off now')
  const offCert = PA.verdict(S({ on: false, state: 'off', warning: CERT, watch: { ...base.watch, unknown: 1 } }))
  check('... while off: never "turn off", it says what is still worth knowing', offCert.tone === 'bad' && !/turn remote access off/i.test(offCert.title + ' ' + offCert.text) && /did not ask for/.test(offCert.text))
  const caa = PA.verdict(S({ warning: 'The CAA records for this PC’s domain are no longer exactly the ones Remote access needs.', watch: { ...base.watch, caaWrong: true } }))
  check('changed CAA records: their own fix, not "turn off"', caa.title !== 'Turn Remote access off now' && /pipe:setup/.test(caa.text) && caa.tone === 'warn')
  const both = PA.verdict(S({ warning: CERT, watch: { ...base.watch, unknown: 2, caaWrong: true } }))
  check('an unknown certificate and changed CAA records: the certificate comes first, as the PC words it', both.title === 'Turn Remote access off now')
  check('the PC\'s caaWrong reaches the state; a PC from before says nothing', PA.parsePipe({ setUp: true, on: true, state: 'on', watch: { checkedAt: 1, ok: true, caaWrong: true } }).watch.caaWrong === true && PA.parsePipe({ setUp: true, on: true, state: 'on', watch: { checkedAt: 1, ok: true } }).watch.caaWrong === false)

  const store = new Map()
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }
  const A1 = await import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', 'apps.ts')).href + '?before-reload')
  A1.rememberNames([{ port: 5173, title: 'Shop preview', program: 'node' }])
  const A2 = await import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', 'apps.ts')).href + '?after-reload')
  check('after a reload the note still names the page by its title', A2.sharedName(5173) === 'Shop preview' && A2.sharedName(5174) === 'Page on port 5174')
  check('... for a week, then by its port again', A2.sharedName(5173, Date.now() + 8 * 86400e3) === 'Page on port 5173')
  delete globalThis.localStorage

  const src = fs.readFileSync(HUB_SRC, 'utf8').replace(/\r\n/g, '\n')
  const commented = /\/\*\*/.test(src)
  check('the comments of TOO_BIG_TO_SEND, OFFLINE_TITLE and send() sit above them (where the source has comments)', !commented || /What the person sees when a message is still larger[^\n]*\*\/\nexport const TOO_BIG_TO_SEND/.test(src) &&
    /could not go to the PC because the connection is down\. \*\/\nexport const OFFLINE_TITLE/.test(src) && /Anything still too large is not sent \(false\), and the person is told so\.\n {3}\*\/\n {2}private send\(/.test(src))

  globalThis.setTimeout = realST
  globalThis.clearTimeout = realCT
}

console.log(passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
