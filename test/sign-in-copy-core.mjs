import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f)).href)
let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

globalThis.document = { addEventListener() {}, visibilityState: 'visible' }
globalThis.WebSocket = { OPEN: 1 }
globalThis.location = { pathname: '/', hash: '', protocol: 'https:', host: 'pc.example.test', reloads: 0, reload() { this.reloads++ } }
globalThis.history = { state: null, replaceState() {}, pushState() {} }
globalThis.window = { addEventListener() {} }

const S = await core('sign-in-copy.ts')
const K1 = 'a1'.repeat(32)
const K2 = 'b2'.repeat(32)
const tick = () => new Promise((r) => setTimeout(r, 0))

function memory(broken) {
  const m = new Map()
  const guard = (f) => (...a) => { if (broken) throw new Error('SecurityError'); return f(...a) }
  return { m, getItem: guard((k) => (m.has(k) ? m.get(k) : null)), setItem: guard((k, v) => m.set(k, String(v))), removeItem: guard((k) => m.delete(k)) }
}
function hubAnswering(answers) {
  const calls = []
  const f = async (url, init) => {
    calls.push({ url, init })
    const a = answers.length > 1 ? answers.shift() : answers[0]
    if (a === 'offline') throw new TypeError('Failed to fetch')
    return { status: a.status, ok: a.status === 200, json: async () => { if (a.body === undefined) throw new Error('no body'); return a.body } }
  }
  f.calls = calls
  return f
}
function copyWith(o) {
  const clock = { t: 1000000 }
  const storage = o.storage || memory()
  let persisted = 0
  const c = S.createSignInCopy({ storage: () => storage, fetch: o.fetch || hubAnswering([{ status: 200, body: { ok: true, restored: false } }]), now: () => clock.t, persist: () => { persisted++ } })
  return { c, clock, storage, persisted: () => persisted }
}

console.log('the copy: kept, read and forgotten')
{
  const { c, storage, persisted } = copyWith({})
  check('nothing kept at first: no copy, no subprotocols, and a copy is wanted for a device', c.read() === null && c.protocols() === undefined && c.wants('dev-1') === true)
  check('a copy is never wanted for the link\'s sign-in or before hello says who this is', c.wants('link') === false && c.wants(null) === false && c.wants(undefined) === false)
  check('the device\'s secret is kept, under the page\'s own name, as the device and its secret only', c.keep('dev-1', K1) === true && JSON.stringify(c.read()) === JSON.stringify({ device: 'dev-1', key: K1 }) && storage.m.has(S.STORE_NAME))
  check('the browser is asked once to keep the page\'s storage', persisted() === 1 && c.keep('dev-1', K1) && persisted() === 1)
  check('with a copy for this device none is wanted; for another device one is', c.wants('dev-1') === false && c.wants('dev-2') === true)
  check('the live connection offers awaydesk and the copy beside it', JSON.stringify(c.protocols()) === JSON.stringify(['awaydesk', 'awaydesk-key.' + K1]))
  check('a secret that is not 64 lower-case hex, the link, or no device is not kept', !c.keep('dev-1', K1.toUpperCase()) && !c.keep('dev-1', K1.slice(1)) && !c.keep('link', K1) && !c.keep('', K1) && c.read().key === K1)
  storage.m.set(S.STORE_NAME, '{"device":"dev-1","key":"nothex"}')
  check('something else under the name is no copy', c.read() === null && c.protocols() === undefined)
  storage.m.set(S.STORE_NAME, 'not json')
  check('... nor is text that is not JSON', c.read() === null)
  c.keep('dev-1', K1)
  c.forget()
  check('forgotten: gone', c.read() === null && !storage.m.has(S.STORE_NAME))
}

console.log('the copy: a browser with no storage for the page')
{
  const { c } = copyWith({ storage: memory(true) })
  check('nothing throws: nothing is kept, no subprotocols, the cookie is the sign-in as before', c.keep('dev-1', K1) === false && c.read() === null && c.protocols() === undefined && (() => { c.forget(); return true })())
  check('... and putting the cookie back has nothing to do it with', (await c.ensureCookie()) === 'none' && c.fresh() === true)
  const none = S.createSignInCopy({ storage: () => null, fetch: async () => { throw new Error('never') }, now: () => 0 })
  check('a page with no storage at all, the same', none.keep('dev-1', K1) === false && (await none.ensureCookie()) === 'none')
}

console.log('the copy: putting the cookie back')
{
  const hub = hubAnswering([{ status: 200, body: { ok: true, restored: true } }])
  const { c, clock } = copyWith({ fetch: hub })
  c.keep('dev-1', K1)
  check('with a copy the cookie is not known to be there', c.fresh() === false)
  const [a, b] = await Promise.all([c.ensureCookie(), c.ensureCookie()])
  const call = hub.calls[0]
  check('two callers at once share one request', hub.calls.length === 1 && a === 'restored' && b === 'restored')
  check('it is POST /resume, JSON with the secret only, from this page with its cookies, never cached', call.url === '/resume' && call.init.method === 'POST' && call.init.headers['Content-Type'] === 'application/json' &&
    JSON.stringify(JSON.parse(call.init.body)) === JSON.stringify({ key: K1 }) && call.init.credentials === 'same-origin' && call.init.cache === 'no-store')
  check('afterwards the cookie counts as there', c.fresh() === true)
  clock.t += S.RESUME_EVERY_MS - 1
  check('asked again within a few seconds: the last answer, no new request', (await c.ensureCookie()) === 'restored' && hub.calls.length === 1)
  clock.t += 1
  await c.ensureCookie()
  check('... after that, a new request', hub.calls.length === 2)
  await c.ensureCookie({ again: true })
  check('a request that needs the cookie was just refused: the cookie is put back again at once (an earlier answer doesn\'t count)', hub.calls.length === 3)
  const [x, y] = await Promise.all([c.ensureCookie({ again: true }), c.ensureCookie({ again: true })])
  check('... but one still on its way is shared', hub.calls.length === 4 && x === y)
  clock.t += S.FRESH_MS
  check('a minute later it is not known any more', c.fresh() === false)
  c.confirmed()
  check('hello saying the cookie came makes it known again', c.fresh() === true)
  const before = hub.calls.length
  await c.freshCookie()
  check('before a link: nothing asked while it is known', hub.calls.length === before)
  clock.t += S.FRESH_MS
  await c.freshCookie()
  check('... and put back first once it is not', hub.calls.length === before + 1)
}

console.log('the copy: what each answer means')
{
  const cases = [
    [{ status: 200, body: { ok: true, restored: false } }, 'ok'],
    [{ status: 200, body: { ok: true, restored: true } }, 'restored'],
    [{ status: 403, body: { ok: false, reason: 'unknown' } }, 'unknown'],
    [{ status: 403 }, 'failed'],
    [{ status: 429, body: { ok: false, reason: 'tooMany' } }, 'tooMany'],
    [{ status: 429 }, 'tooMany'],
    [{ status: 200, body: { ok: false } }, 'failed'],
    [{ status: 502 }, 'failed'],
    ['offline', 'failed'],
  ]
  for (const [answer, want] of cases) {
    const { c } = copyWith({ fetch: hubAnswering([answer]) })
    c.keep('dev-1', K1)
    const got = await c.ensureCookie()
    const kept = c.read() !== null
    check((answer === 'offline' ? 'no answer' : answer.status + ' ' + JSON.stringify(answer.body || null)) + ': ' + want + (want === 'unknown' ? ', and the copy is forgotten' : ', the copy kept'), got === want && kept === (want !== 'unknown'), got)
  }
  const { c } = copyWith({ fetch: async () => { c.keep('dev-2', K2); return { status: 403, json: async () => ({ ok: false, reason: 'unknown' }) } } })
  c.keep('dev-1', K1)
  await c.ensureCookie()
  check('a copy that changed while the hub answered is not forgotten for the old one\'s answer', c.read() && c.read().key === K2)
}

console.log('the copy: the notice, once a day')
{
  const { c, clock } = copyWith({ fetch: hubAnswering([{ status: 200, body: { ok: true, restored: true } }]) })
  c.keep('dev-1', K1)
  check('nothing to say before anything was put back', c.takeNotice() === false)
  await c.ensureCookie()
  check('the cookie was missing and is back: the notice is due, once', c.takeNotice() === true && c.takeNotice() === false)
  clock.t += 60 * 60 * 1000
  await c.ensureCookie()
  check('again within the day: not said again', c.takeNotice() === false)
  clock.t += 24 * 60 * 60 * 1000
  await c.ensureCookie()
  check('a day later: said again', c.takeNotice() === true)
  check('the words are the ones approved', S.SIGN_IN_RESTORED === 'This browser had lost Awaydesk\'s sign-in, perhaps because a page you opened filled its cookies. Awaydesk put it back.')
  const { c: d } = copyWith({ fetch: hubAnswering([{ status: 200, body: { ok: true, restored: false } }]) })
  d.keep('dev-1', K1)
  await d.ensureCookie()
  check('a cookie that was there anyway says nothing', d.takeNotice() === false)
}

console.log('the addresses that need the cookie, and trying a picture again')
{
  const yes = ['/uploads/0f0e', '/snapshot/ab.png', '/screen/ab.png', '/clip/ab.png', '/export/12', '/file', '/chat-image', '/upload']
  const no = ['/', '/ws', '/via', '/assets/main.js', '/icon.svg', '/filex', '/files/a', '/chat-images', '/resume', '/pair']
  check('pictures, files, exports and uploads need it', yes.every(S.needsCookie), yes.filter((p) => !S.needsCookie(p)).join())
  check('the page, its code, the live connection and the sign-in do not', !no.some(S.needsCookie), no.filter(S.needsCookie).join())
  const base = 'https://pc.example.test/'
  check('a failed picture of the hub is asked for again with a mark the hub ignores', S.retryAddress('/uploads/0f0e', base) === '/uploads/0f0e?r=1' &&
    S.retryAddress('https://pc.example.test/chat-image?chat=c&n=0', base) === '/chat-image?chat=c&n=0&r=1')
  check('... up to three times (r=2, r=3), then no more', S.PICTURE_RETRIES === 3 && S.retryAddress('/uploads/0f0e?r=1', base) === '/uploads/0f0e?r=2' &&
    S.retryAddress('/uploads/0f0e?r=2', base) === '/uploads/0f0e?r=3' && S.retryAddress('/uploads/0f0e?r=3', base) === null)
  check('... never an address with some other mark, another site\'s picture or one that needs no cookie', S.retryAddress('/uploads/0f0e?r=x', base) === null && S.retryAddress('/uploads/0f0e?r=0', base) === null &&
    S.retryAddress('https://other.example.test/uploads/0f0e', base) === null && S.retryAddress('/icon.svg', base) === null && S.retryAddress('::', 'not a url') === null)
}

console.log('a picture that fails while a page rewrites its cookies: tried again up to three times (choice 60)')
{
  globalThis.HTMLImageElement = class { constructor() { this.dataset = {}; this.src = ''; this.currentSrc = '' } }
  const listeners = {}
  const doc = { addEventListener: (type, f) => { (listeners[type] ||= []).push(f) }, location: { href: 'https://pc.example.test/' }, visibilityState: 'visible' }
  const asked = []
  let answer = 'restored'
  const copy = { read: () => ({ device: 'dev-1', key: K1 }), ensureCookie: async (o) => { asked.push(o); return answer }, fresh: () => true, freshCookie: async () => {} }
  S.watchSignIn(copy, doc)
  const img = new HTMLImageElement()
  img.src = 'https://pc.example.test/uploads/0f0e'
  const fail = async (target) => { for (const f of listeners.error) f({ target }); await tick() }
  const srcs = []
  for (let i = 0; i < 5; i++) { await fail(img); srcs.push(img.src) }
  check('each failure puts the cookie back afresh and asks again (r=1, r=2, r=3); a 4th and 5th failure are left alone',
    JSON.stringify(srcs) === JSON.stringify(['/uploads/0f0e?r=1', '/uploads/0f0e?r=2', '/uploads/0f0e?r=3', '/uploads/0f0e?r=3', '/uploads/0f0e?r=3']) && asked.length === 3 && asked.every((o) => o && o.again === true), JSON.stringify(srcs))
  const other = new HTMLImageElement()
  other.src = 'https://pc.example.test/uploads/aaaa'
  answer = 'unknown'
  await fail(other)
  check('when the copy is no device\'s any more the picture is not asked for again', other.src === 'https://pc.example.test/uploads/aaaa')
  const notMine = new HTMLImageElement()
  notMine.src = 'https://elsewhere.example.test/uploads/aaaa'
  const before = asked.length
  await fail(notMine)
  check('a picture of another site never puts the cookie back', asked.length === before && notMine.src === 'https://elsewhere.example.test/uploads/aaaa')
}

console.log('the sign-in page with a copy: what each answer of the PC shows (review 10 L2)')
{
  const start = async (answers) => {
    const fetch = hubAnswering(answers)
    const { c, clock } = copyWith({ fetch })
    c.keep('dev-1', K1)
    const t = { list: [], cleared: 0, set: (f, ms) => { const x = { f, ms }; t.list.push(x); return x }, clear: (x) => { t.cleared++; t.list = t.list.filter((y) => y !== x) } }
    const seen = []
    const stop = S.resumeOnSignInPage(c, { signedIn: () => seen.push('signedIn'), pairing: () => seen.push('pairing') }, t)
    await tick()
    await tick()
    const next = async () => { const x = t.list.shift(); clock.t += x.ms; x.f(); await tick(); await tick() }
    return { c, t, seen, stop, next, fetch }
  }
  const tooMany = { status: 429, body: { ok: false, reason: 'tooMany' } }
  let s = await start([{ status: 200, body: { ok: true, restored: true } }])
  check('the cookie put back: the app starts, no pairing screen, nothing more to try', JSON.stringify(s.seen) === '["signedIn"]' && s.t.list.length === 0)
  s = await start([{ status: 403, body: { ok: false, reason: 'unknown' } }])
  check('a copy the PC no longer knows: forgotten, the pairing screen, nothing more to try', JSON.stringify(s.seen) === '["pairing"]' && s.c.read() === null && s.t.list.length === 0)
  check('429 means too many tries from this address', (await (async () => { const { c } = copyWith({ fetch: hubAnswering([tooMany]) }); c.keep('dev-1', K1); return c.ensureCookie() })()) === 'tooMany')
  s = await start([tooMany, tooMany, { status: 403, body: { ok: false, reason: 'unknown' } }])
  check('too many tries from this address (429): the pairing screen at once instead of "Signing you in", the copy kept, tried again in 30 s', JSON.stringify(s.seen) === '["pairing"]' && !!s.c.read() && s.t.list.length === 1 && s.t.list[0].ms === S.RESUME_BUSY_MS && S.RESUME_BUSY_MS === 30000)
  await s.next()
  check('... 429 again: the pairing screen stays (said once), tried again in 30 s', JSON.stringify(s.seen) === '["pairing"]' && !!s.c.read() && s.t.list.length === 1 && s.fetch.calls.length === 2)
  await s.next()
  check('... then the PC says the copy is no device\'s: forgotten, nothing more to try', s.c.read() === null && s.t.list.length === 0 && JSON.stringify(s.seen) === '["pairing"]')
  s = await start([{ status: 429 }, { status: 200, body: { ok: true, restored: false } }])
  check('a 429 with no JSON (the door\'s count for requests without a sign-in): the pairing screen too', JSON.stringify(s.seen) === '["pairing"]' && s.t.list.length === 1)
  await s.next()
  check('... and when the copy works again behind it, the app starts', JSON.stringify(s.seen) === '["pairing","signedIn"]' && s.t.list.length === 0)
  s = await start(['offline', { status: 200, body: { ok: true, restored: true } }])
  check('no answer: "Signing you in" stays (no pairing screen), tried again in 3 s, each time afresh', s.seen.length === 0 && s.t.list.length === 1 && s.t.list[0].ms === S.RESUME_AGAIN_MS && S.RESUME_AGAIN_MS === 3000)
  await s.next()
  check('... then the PC answers: the app starts', JSON.stringify(s.seen) === '["signedIn"]' && s.fetch.calls.length === 2)
  s = await start(['offline'])
  s.stop()
  check('leaving the page stops the tries', s.t.list.length === 0 && s.t.cleared === 1)
  const fetch = hubAnswering(['offline'])
  const { c } = copyWith({ fetch })
  c.keep('dev-1', K1)
  const t = { list: [], set: (f, ms) => { t.list.push(ms) }, clear: () => {} }
  const seen = []
  const stop = S.resumeOnSignInPage(c, { signedIn: () => seen.push('signedIn'), pairing: () => seen.push('pairing') }, t)
  stop()
  await tick()
  await tick()
  check('... also while an answer is on its way: nothing is shown and nothing more is tried', seen.length === 0 && t.list.length === 0)
}

console.log('requests that need the cookie: put back and asked once more')
{
  const ok = { status: 200, ok: true }
  const deny = { status: 401, ok: false }
  const seq = (list) => { const calls = []; const f = async (u, i) => { calls.push(u); return list.shift() }; f.calls = calls; return f }
  let f = seq([deny, ok])
  let asked = 0
  let how = null
  let r = await S.fetchSignedIn(f, '/export/1', undefined, { ensureCookie: async (o) => { asked++; how = o; return 'restored' } })
  check('401: the cookie is put back (afresh, not an earlier answer) and the request made once more', r.status === 200 && f.calls.length === 2 && asked === 1 && how && how.again === true)
  f = seq([ok])
  r = await S.fetchSignedIn(f, '/export/1', undefined, { ensureCookie: async () => { asked++; return 'ok' } })
  check('200: nothing else', r.status === 200 && f.calls.length === 1 && asked === 1)
  f = seq([{ status: 403, ok: false }, ok])
  r = await S.fetchSignedIn(f, '/file', undefined, { ensureCookie: async () => 'unknown' })
  check('a copy the hub doesn\'t know: the refusal as it came, not asked again', r.status === 403 && f.calls.length === 1)
  f = seq([deny])
  r = await S.fetchSignedIn(f, '/file', undefined, { ensureCookie: async () => 'none' })
  check('no copy: the refusal as it came', r.status === 401 && f.calls.length === 1)
}

console.log('an upload when the hub found no cookie')
{
  const statuses = []
  const sent = []
  globalThis.XMLHttpRequest = class {
    constructor() { this.upload = {} }
    open(m, u) { this.m = m; this.u = u }
    send(b) { sent.push(this.u); this.status = statuses.shift(); this.responseText = JSON.stringify({ id: 'u1', name: 'a.png', type: 'image/png', size: 1 }); setTimeout(() => this.onload(), 0) }
  }
  const U = await core('uploads.ts')
  const p = { blob: {}, name: 'a.png', type: 'image/png' }
  statuses.push(403, 200)
  let asked = 0
  let how = null
  const a = await U.upload(p, () => {}, { ensureCookie: async (o) => { asked++; how = o; return 'restored' } })
  check('403: the cookie is put back (afresh) and the file sent once more', a.id === 'u1' && sent.length === 2 && asked === 1 && how.again === true)
  statuses.push(401, 401)
  const twice = await U.upload(p, () => {}, { ensureCookie: async () => 'ok' }).then(() => 'sent', (e) => e.message)
  check('refused again: the usual words, and not a third time', twice === 'Couldn\'t send it' && sent.length === 4)
  statuses.push(403)
  const gone = await U.upload(p, () => {}, { ensureCookie: async () => 'unknown' }).then(() => 'sent', (e) => e.message)
  check('a copy the hub doesn\'t know: not sent again', gone === 'Couldn\'t send it' && sent.length === 5)
  statuses.push(413)
  const big = await U.upload(p, () => {}, { ensureCookie: async () => { throw new Error('not asked') } }).then(() => 'sent', (e) => e.message)
  check('any other refusal is as before (too big), the copy not used', big === 'Too big (25 MB at most)' && sent.length === 6)
}

console.log('the hub\'s messages: hello, signInKey, signedOut')
{
  const { Hub } = await core('hub.ts')
  const fake = () => {
    const f = { kept: null, asked: 0, confirmedN: 0, forgot: 0, notice: false, result: 'restored', device: null,
      read: () => (f.device ? { device: f.device, key: K1 } : null), wants: (me) => typeof me === 'string' && me !== 'link' && f.device !== me,
      keep: (d, k) => { f.kept = [d, k]; return true }, forget: () => { f.forgot++; f.device = null }, protocols: () => (f.device ? ['awaydesk', 'awaydesk-key.' + K1] : undefined),
      confirmed: () => { f.confirmedN++ }, ensureCookie: async () => { f.asked++; if (f.result === 'restored') f.notice = true; return f.result },
      takeNotice: () => { const n = f.notice; f.notice = false; return n }, fresh: () => true, freshCookie: async () => {} }
    return f
  }
  const hello = (me, signInCookie) => ({ type: 'hello', sessions: [], accounts: { live: null, others: [], needPinning: [] }, devices: [], me, defaults: { cwd: '' }, signInCookie })
  let f = fake()
  let h = new Hub(f)
  let sent = []
  h.ws = { readyState: 1, send: (s) => sent.push(JSON.parse(s)), close() {} }
  const notices = []
  h.onNotice((n) => notices.push(n))
  h.receive(hello('dev-1', true))
  check('hello with no copy kept: the page asks for its copy, and the cookie counts as there', sent.some((m) => m.type === 'signInKey') && f.confirmedN === 1 && f.asked === 0)
  h.receive({ type: 'signInKey', ok: true, device: 'dev-1', key: K1 })
  check('the answer is kept as the copy', JSON.stringify(f.kept) === JSON.stringify(['dev-1', K1]))
  f.kept = null
  h.receive({ type: 'signInKey', ok: true, device: 'dev-9', key: K2 })
  h.receive({ type: 'signInKey', ok: false })
  check('an answer for another device, or a refusal, is not kept', f.kept === null)
  f = fake()
  f.device = 'dev-1'
  h = new Hub(f)
  sent = []
  h.ws = { readyState: 1, send: (s) => sent.push(JSON.parse(s)), close() {} }
  h.onNotice((n) => notices.push(n))
  h.receive(hello('dev-1', false))
  await tick()
  await tick()
  check('hello signed in by the copy, its cookie missing: no copy asked for, the cookie put back, and the notice said', !sent.some((m) => m.type === 'signInKey') && f.asked === 1 && notices.some((n) => n.type === 'signInRestored'))
  f.result = 'unknown'
  const reloads = location.reloads
  h.receive(hello('dev-1', false))
  await tick()
  await tick()
  check('a copy the hub no longer knows when putting the cookie back: the page goes back to the sign-in page', location.reloads === reloads + 1)
  f.device = 'dev-1'
  h.receive({ type: 'signedOut' })
  check('signedOut forgets the copy before going back to the sign-in page', f.forgot === 1 && location.reloads === reloads + 2)
  f = fake()
  f.device = 'dev-1'
  h = new Hub(f)
  h.ws = { readyState: 1, send: () => {}, close() {} }
  h.receive(hello('dev-2', false))
  await tick()
  check('hello as another device than the copy\'s (its cookie): no cookie put back with a copy that isn\'t this device\'s', f.asked === 0)
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
