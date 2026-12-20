const crypto = require('crypto')
const https = require('https')
const tls = require('tls')
const WebSocket = require('ws')
const { check, finish, sleep, until, relayDir } = require('./pipe-helpers')
const S = require('./pipe-apps-stack')

const OLD_SENTENCE = 'Opening pages from this PC through Remote access needs an update of the Awaydesk (beta) service.'
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')

function wsVia(stack, host, p, cookie, origin) {
  return new Promise((resolve) => {
    const full = host + ':' + stack.relayPort
    const ws = new WebSocket('wss://' + full + p, { createConnection: () => tls.connect({ host: '127.0.0.1', port: stack.relayPort, servername: host, ca: stack.ca }),
      headers: Object.assign({ Origin: origin || 'https://' + full }, cookie ? { Cookie: cookie } : {}) })
    const got = []
    const out = { ws, got, closed: false }
    ws.on('message', (d, bin) => got.push(bin ? Buffer.from(d) : String(d)))
    ws.on('close', () => { out.closed = true })
    ws.on('open', () => resolve(out))
    ws.on('unexpected-response', (q, res) => { resolve({ error: res.statusCode, got }); ws.terminate() })
    ws.on('error', (e) => { out.err = e.code || e.message; resolve({ error: e.code || e.message, got }) })
  })
}

function streamVia(stack, name, cookie) {
  const out = { ticks: 0, ended: false }
  const q = https.request({ host: '127.0.0.1', port: stack.relayPort, path: '/stream', servername: name, ca: stack.ca, headers: { Host: name + ':' + stack.relayPort, Cookie: cookie }, agent: false }, (res) => {
    out.status = res.statusCode
    res.on('data', (d) => { out.ticks += (String(d).match(/tick/g) || []).length })
    res.on('end', () => { out.ended = true })
    res.on('close', () => { out.ended = true })
    res.on('error', () => { out.ended = true })
  })
  q.on('error', () => { out.ended = true })
  q.end()
  out.q = q
  return out
}

function watchAdmits(stack) {
  const o = stack.app.pipe.o.app
  const was = o.admitPipe
  const w = { n: 0 }
  o.admitPipe = (s, a) => { w.n++; return was(s, a) }
  return w
}

async function newRelayPart(dir) {
  console.log('the pages, through the real relay')
  const A = await S.webApp('A')
  const B = await S.webApp('B')
  const C = await S.webApp('C')
  let stack = null
  let w = null
  try {
    stack = await S.startStack(dir, { apps: [A, B, C] })
    check('the relay is up and the Hub signs in to it', stack.relayUp && stack.enrolled && stack.pipeOn)
    const admits = watchAdmits(stack)
    const token = stack.device.token
    w = await stack.hubSocket(token)
    check('a signed-in device opens the Hub\'s WebSocket through the relay', !!w.ws, String(w.error))

    const a = await stack.share(w, A.port)
    check('shareApp: the enter address on the relay\'s port, with the ticket', a.ok && a.url.pathname === '/__awaydesk/enter' && a.url.port === String(stack.relayPort) && /^[0-9a-f]{64}$/.test(a.url.searchParams.get('k')),
      JSON.stringify(a.answer && { ok: a.answer.ok, error: a.answer.error, reason: a.answer.reason }))
    let r = await stack.fetchVia(a.name, a.path)
    const cookieA = S.cookieOf(r.headers, '__Host-awaydesk-app')
    check('the ticket: 303 to the page itself, with the app cookie, no store, no referrer', r.status === 303 && r.headers.location === 'https://' + a.host + '/' && !!cookieA &&
      r.headers['cache-control'] === 'no-store' && r.headers['referrer-policy'] === 'no-referrer', String(r.status || r.error))
    check('the cookie is for this address only: Secure, HttpOnly, Lax, Path=/, no Domain, Priority=High', /; Secure; HttpOnly; SameSite=Lax; Path=\/; Priority=High$/.test(String(r.headers['set-cookie'])), String(r.headers['set-cookie']).replace(/=[0-9a-f]{64}/, '=<value>'))
    r = await stack.fetchVia(a.name, '/', { Cookie: cookieA })
    check('the page, with the cookie', r.status === 200 && /page of app A/.test(r.body) && /text\/html/.test(r.headers['content-type']), String(r.status || r.error))
    r = await stack.fetchVia(a.name, '/app.js', { Cookie: cookieA })
    check('the script comes whole (' + (r.raw ? r.raw.length : 0) + ' bytes, same digest)', r.status === 200 && r.raw.length > 300 * 1024 && sha(r.raw) === sha(Buffer.from(A.script)) && /javascript/.test(r.headers['content-type']), String(r.status || r.error))
    r = await stack.fetchVia(a.name, '/pic.png', { Cookie: cookieA })
    check('the picture comes whole, as a picture', r.status === 200 && Buffer.compare(r.raw, S.PNG) === 0 && r.headers['content-type'] === 'image/png', String(r.status || r.error))
    const last = A.seen[A.seen.length - 1]
    check('the app saw itself at localhost, with none of the device\'s cookies', A.seen.length >= 3 && A.seen.every((q) => /^localhost:\d+$/.test(q.headers.host) && !/awaydesk-app|__Host-hub/.test(String(q.headers.cookie || ''))) && !!last)
    const hot1 = await wsVia(stack, a.name, '/hot', cookieA)
    check('the hot-reload WebSocket opens through the relay and the app speaks first', !!hot1.ws && !!(await until(() => hot1.got[0] === JSON.stringify({ hot: 'A' }), 3000)), String(hot1.error))
    hot1.ws.send('reload-1')
    const big = crypto.randomBytes(70 * 1024)
    hot1.ws.send(big)
    check('... and echoes text and 70 KB of binary, intact', !!(await until(() => hot1.got.length >= 3, 5000)) && hot1.got[1] === 'reload-1' && Buffer.isBuffer(hot1.got[2]) && Buffer.compare(hot1.got[2], big) === 0)
    const hot2 = await wsVia(stack, a.name, '/hot2', cookieA)
    check('a second connection to the same page at once', !!hot2.ws && !!(await until(() => hot2.got.length === 1, 3000)))
    check('the app saw the WebSocket from localhost, with its own Origin', A.seen.filter((q) => q.upgrade).every((q) => /^http:\/\/localhost:\d+$/.test(q.headers.origin || 'http://localhost:0')) && A.seen.filter((q) => q.upgrade).length === 2)

    const b = await stack.share(w, B.port)
    check('a second page shared at once has its own name', b.ok && b.name !== a.name && b.name.split('.').slice(1).join('.') === a.name.split('.').slice(1).join('.'))
    r = await stack.fetchVia(b.name, b.path)
    const cookieB = S.cookieOf(r.headers, '__Host-awaydesk-app')
    check('its ticket works and gives its own cookie', r.status === 303 && !!cookieB && cookieB !== cookieA)
    const pageB = await stack.fetchVia(b.name, '/', { Cookie: cookieB })
    const pageA = await stack.fetchVia(a.name, '/', { Cookie: cookieA })
    check('each address shows its own page', /page of app B/.test(pageB.body) && /page of app A/.test(pageA.body) && !/app B/.test(pageA.body) && !/app A/.test(pageB.body))
    const seenB = B.seen.length
    const crossAB = await stack.fetchVia(b.name, '/', { Cookie: cookieA })
    const crossBA = await stack.fetchVia(a.name, '/', { Cookie: cookieB })
    check('the first page\'s cookie does not open the second, and the second\'s does not open the first (the gate page, 403)', crossAB.status === 403 && crossBA.status === 403 && /Open this from Awaydesk/.test(crossAB.body + crossBA.body) && !/app [AB]/.test(crossAB.body + crossBA.body))
    check('... and the second app was never asked', B.seen.length === seenB)
    const crossWs = await stack.upgrade(b.name, '/hot', { Cookie: cookieA, Origin: 'https://' + b.host })
    check('the first page\'s cookie on the second page\'s WebSocket: 403, no upgrade', crossWs.status === 403 && B.seen.length === seenB)
    if (crossWs.socket) crossWs.socket.destroy()
    const hotB = await wsVia(stack, b.name, '/hot', cookieB)
    check('each page has its own WebSocket', !!hotB.ws && !!(await until(() => hotB.got[0] === JSON.stringify({ hot: 'B' }), 3000)))

    const sA = streamVia(stack, a.name, cookieA)
    const sB = streamVia(stack, b.name, cookieB)
    await until(() => sA.ticks >= 2 && sB.ticks >= 2, 4000)
    check('before stopping: two WebSockets and a response that never ends are open on the first page, one of each on the second', sA.ticks >= 2 && sB.ticks >= 2 && !hot1.closed && !hot2.closed && !hotB.closed)
    const stopA = await stack.ask(w, { type: 'stopSharing', port: A.port })
    check('stopSharing answers and the first page is no longer shared', !!stopA && stopA.ok === true && !stack.app.pipeApps.has(a.name) && stack.app.sharing.get(A.port) === null)
    check('every connection open on the first page is cut (both WebSockets, the response)', !!(await until(() => hot1.closed && hot2.closed && sA.ended, 5000)), JSON.stringify([hot1.closed, hot2.closed, sA.ended]))
    const ticksB = sB.ticks
    await sleep(400)
    check('the second page is untouched: its WebSocket open, its response going on, its page served', !hotB.closed && !sB.ended && sB.ticks > ticksB && (await stack.fetchVia(b.name, '/', { Cookie: cookieB })).status === 200)
    const before = admits.n
    r = await stack.fetchVia(a.name, '/', { Cookie: cookieA })
    check('the relay refuses the first page\'s name now (nothing reaches this PC)', !!r.error && admits.n === before, JSON.stringify(r).slice(0, 80))
    const again = await stack.share(w, A.port)
    check('sharing it again gives a new name, and the old cookie does nothing there', again.ok && again.name !== a.name)
    r = await stack.fetchVia(again.name, '/', { Cookie: cookieA })
    check('... the old cookie at the new name: the gate page', r.status === 403 && /Open this from Awaydesk/.test(r.body))
    sB.q.destroy()
    hotB.ws.terminate()

    await sleep(3000)
    r = await stack.fetchVia(again.name, again.path)
    const cookieA2 = S.cookieOf(r.headers, '__Host-awaydesk-app')
    const c = await stack.share(w, C.port)
    r = await stack.fetchVia(c.name, c.path)
    const cookieC = S.cookieOf(r.headers, '__Host-awaydesk-app')
    const openA = await wsVia(stack, again.name, '/hot', cookieA2)
    const openC = await wsVia(stack, c.name, '/hot', cookieC)
    const streamC = streamVia(stack, c.name, cookieC)
    await until(() => streamC.ticks >= 2, 4000)
    check('before turning off: three pages shared (A, B, C) and connections open', stack.app.sharing.pipeCount() === 3 && !!openA.ws && !!openC.ws && streamC.ticks >= 2, String(stack.app.sharing.pipeCount()))
    const names3 = [again.name, b.name, c.name]
    stack.app.pipe.setEnabled(false)
    check('Remote access off: every shared page stopped, every name forgotten, every connection cut',
      !!(await until(() => openA.closed && openC.closed && streamC.ended, 5000)) && stack.app.sharing.pipeCount() === 0 && stack.app.pipeApps.list().length === 0 &&
      [A, B, C].every((x) => stack.app.sharing.get(x.port) === null), JSON.stringify([openA.closed, openC.closed, streamC.ended, stack.app.sharing.pipeCount()]))
    await sleep(300)
    check('with Remote access off a device gets nothing from the Hub\'s name or any page\'s name', !!(await stack.fetchVia(stack.hubName(), '/via')).error && (await Promise.all(names3.map((n) => stack.fetchVia(n, '/')))).every((x) => !!x.error))
    stack.app.pipe.setEnabled(true)
    check('on again: the Hub signs in again by itself', !!(await until(() => stack.app.pipe.status().state === 'on', 10000)))
    await until(async () => (await stack.fetchVia(stack.hubName(), '/via')).status === 200, 6000)
    const afterOn = await Promise.all(names3.map((n) => stack.fetchVia(n, '/')))
    check('... and no page came back by itself: the three names stay refused, nothing shared', afterOn.every((x) => !!x.error) && stack.app.sharing.pipeCount() === 0)
    w.ws.terminate()
    w = await stack.hubSocket(token)
    const c2 = await stack.share(w, C.port)
    check('sharing works again after turning on, with a new name', c2.ok && !names3.includes(c2.name), JSON.stringify(c2.answer && c2.answer.reason))
    r = await stack.fetchVia(c2.name, c2.path)
    const cookieC2 = S.cookieOf(r.headers, '__Host-awaydesk-app')
    check('... and the page opens with its new ticket', r.status === 303 && (await stack.fetchVia(c2.name, '/', { Cookie: cookieC2 })).status === 200)
    r = await stack.fetchVia(c2.name, '/', { Cookie: cookieC })
    check('... where the cookie of the old name is no use', r.status === 403)

    await sleep(3000)
    const a3 = await stack.share(w, A.port)
    r = await stack.fetchVia(a3.name, a3.path)
    const cookieA3 = S.cookieOf(r.headers, '__Host-awaydesk-app')
    const openA3 = await wsVia(stack, a3.name, '/hot', cookieA3)
    const openC2 = await wsVia(stack, c2.name, '/hot', cookieC2)
    const oldHub = stack.hubName()
    check('before the reset: two pages shared and open', a3.ok && !!openA3.ws && !!openC2.ws && stack.app.sharing.pipeCount() === 2,
      JSON.stringify([a3.ok, a3.answer && a3.answer.reason, openA3.error, openC2.error, r.status, stack.app.sharing.pipeCount()]))
    stack.app.pipe.resetAddress()
    check('address reset: both pages stopped, their connections cut, the Hub has a new name', !!(await until(() => openA3.closed && openC2.closed, 5000)) && stack.app.sharing.pipeCount() === 0 && stack.app.pipeApps.list().length === 0 &&
      stack.hubName() !== oldHub, JSON.stringify([openA3.closed, openC2.closed, stack.app.sharing.pipeCount()]))
    check('the Hub signs in again with the new address', !!(await until(() => stack.app.pipe.status().state === 'on', 10000)))
    await until(async () => (await stack.fetchVia(stack.hubName(), '/via')).status === 200, 6000)
    const afterReset = await Promise.all([a3.name, c2.name, oldHub].map((n) => stack.fetchVia(n, '/')))
    check('after the reset the old Hub name and both page names are refused by the relay', afterReset.every((x) => !!x.error), JSON.stringify(afterReset.map((x) => x.status || x.error)))
    w.ws.terminate()
    w = await stack.hubSocket(token)
    const c3 = await stack.share(w, C.port)
    r = c3.ok ? await stack.fetchVia(c3.name, c3.path) : {}
    const cookieC3 = S.cookieOf(r.headers, '__Host-awaydesk-app')
    check('sharing under the new address works, on a name under the new Hub name', c3.ok && c3.name.split('.').slice(1).join('.') === stack.hubName().split('.').slice(1).join('.') &&
      (await stack.fetchVia(c3.name, '/', { Cookie: cookieC3 })).status === 200)
    const labels = [a, b, again, c, c2, a3, c3].map((x) => x.name.split('.')[0])
    check('no page name, label, ticket or cookie in the Hub\'s log', !stack.logged.some((l) => labels.some((x) => l.includes(x)) || /awaydesk-app|[0-9a-f]{64}/.test(l)))
    check('nothing about the pages was written to the Hub\'s sharing file', !require('fs').existsSync(stack.sharingPath))
    for (const x of [hot1, hot2, hotB, openA3]) if (x.ws) x.ws.terminate()
    sA.q.destroy()
    streamC.q.destroy()
  } catch (e) {
    check('the run with the new relay went to the end', false, e && e.stack)
  } finally {
    if (w && w.ws) w.ws.terminate()
    if (stack) await stack.close()
    await A.close()
    await B.close()
    await C.close()
  }
}

async function oldRelayPart(dir) {
  console.log('the relay as it runs today')
  const A = await S.webApp('A')
  let stack = null
  let w = null
  try {
    stack = await S.startStack(dir, { apps: [A] })
    check('the relay is up and the Hub signs in to it', stack.relayUp && stack.enrolled && stack.pipeOn)
    const admits = watchAdmits(stack)
    const token = stack.device.token
    w = await stack.hubSocket(token)
    check('the device opens the Hub\'s WebSocket and the Hub says it came through the pipe', !!w.ws && !!(await until(() => w.got.find((m) => m.type === 'hello' && m.via === 'pipe'), 4000)), String(w.error))
    check('the Hub knows this relay cannot take app names', stack.app.pipeApps.relayLimit() === 0 || stack.app.pipeApps.relayLimit() === null, String(stack.app.pipeApps.relayLimit()))
    const list = await stack.ask(w, { type: 'localApps' })
    check('the list of pages on this PC still answers', !!list && list.ok !== false && Array.isArray(list.apps) && list.apps.length === 1 && list.apps[0].port === A.port && list.apps[0].shared === null, JSON.stringify(list).slice(0, 120))
    const sh = await stack.ask(w, { type: 'shareApp', port: A.port })
    check('sharing answers the update sentence, with its reason', !!sh && sh.ok === false && sh.reason === 'old-relay' && sh.error === OLD_SENTENCE, JSON.stringify(sh && { ok: sh.ok, error: sh.error, reason: sh.reason }))
    const link = await stack.ask(w, { type: 'openLink', url: 'http://localhost:' + A.port + '/x' })
    check('a link to a page on this PC answers the same sentence', !!link && link.ok === false && link.reason === 'old-relay' && link.error === OLD_SENTENCE, JSON.stringify(link && { ok: link.ok, error: link.error, reason: link.reason }))
    const outside = await stack.ask(w, { type: 'openLink', url: 'https://example.com/' })
    check('an outside link is as before', !!outside && outside.ok !== false && outside.external === true)
    const stop = await stack.ask(w, { type: 'stopSharing', port: A.port })
    check('stopping answers as before', !!stop && stop.ok === true)
    const list2 = await stack.ask(w, { type: 'localApps' })
    check('nothing was shared by any of that, and the list is unchanged', !!list2 && list2.apps.length === 1 && list2.apps[0].shared === null && stack.app.pipeApps.list().length === 0 && stack.app.sharing.pipeCount() === 0 && A.seen.length === 0)
    let r = await stack.fetchVia(stack.hubName(), '/via')
    check('the Hub\'s own name answers as before', r.status === 200 && JSON.parse(r.body).via === 'pipe')
    r = await stack.fetchVia(stack.hubName(), '/', { Cookie: '__Host-hub=' + token })
    check('the signed-in page loads, with HSTS and the cookie\'s new protections in place', r.status === 200 && /the Hub, signed in/.test(r.body) && !!r.headers['strict-transport-security'] && /frame-ancestors 'none'/.test(r.headers['content-security-policy']) && r.headers['x-frame-options'] === 'DENY')
    const t = stack.devices.newTicket().ticket
    r = await stack.fetchVia(stack.hubName(), '/pair', { Origin: stack.hubOrigin(), 'Content-Type': 'application/json' }, 'POST', JSON.stringify({ ticket: t }))
    check('a new device can still pair with a ticket (the cookie carries Priority=High)', r.status === 200 && /^__Host-hub=[0-9a-f]{64}; Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=31536000; Priority=High$/.test(String(r.headers['set-cookie'])))
    const stranger = require('../src/pipe/identity').newLabel() + '.' + stack.pcid + '.' + S.DOMAIN
    const before = admits.n
    r = await stack.fetchVia(stranger, '/')
    check('a name the Hub never had: refused by the relay, nothing reaches this PC', !!r.error && admits.n === before)
    check('no name or label in the Hub\'s log', !stack.logged.some((l) => l.includes(stack.label)))
  } catch (e) {
    check('the run with the relay as it runs today went to the end', false, e && e.stack)
  } finally {
    if (w && w.ws) w.ws.terminate()
    if (stack) await stack.close()
    await A.close()
  }
}

async function appsDomainPart(dir) {
  console.log('the pages under a second domain, through the real relay')
  const APPS = 'pages.test'
  const A = await S.webApp('A')
  let stack = null
  let w = null
  try {
    stack = await S.startStack(dir, { apps: [A], appsDomain: APPS })
    check('second domain: the relay is up and the Hub signs in to it in service mode', stack.relayUp && stack.enrolled && stack.pipeOn)
    check('second domain: the issuer\'s info, the relay and the certificate agree: in use, and Settings is told', stack.app.pipe.appsInUse() === APPS && stack.app.pipe.status().pagesSeparate === true)
    const admits = watchAdmits(stack)
    w = await stack.hubSocket(stack.device.token)
    check('second domain: the Hub\'s own name still opens the Hub\'s WebSocket through the relay', !!w.ws, String(w.error))
    const a = await stack.share(w, A.port)
    check('second domain: the page is shared under <app label>.<pcid>.<apps domain>, on the relay\'s port', a.ok && a.name.endsWith('.' + stack.pcid + '.' + APPS) && /^[a-z2-7]{26}$/.test(a.name.split('.')[0]) && a.url.port === String(stack.relayPort) && a.url.pathname === '/__awaydesk/enter',
      JSON.stringify(a.answer && { ok: a.answer.ok, error: a.answer.error }))
    let r = await stack.fetchVia(a.name, a.path)
    const cookieA = S.cookieOf(r.headers, '__Host-awaydesk-app')
    check('second domain: the ticket gives the app cookie on the page\'s own address, 303 to it', r.status === 303 && r.headers.location === 'https://' + a.host + '/' && !!cookieA, String(r.status || r.error))
    r = await stack.fetchVia(a.name, '/', { Cookie: cookieA })
    check('second domain: the page, with the cookie', r.status === 200 && /page of app A/.test(r.body), String(r.status || r.error))
    const hot = await wsVia(stack, a.name, '/hot', cookieA)
    check('second domain: the page\'s WebSocket opens through the relay', !!hot.ws && !!(await until(() => hot.got[0] === JSON.stringify({ hot: 'A' }), 3000)), String(hot.error))
    if (hot.ws) hot.ws.terminate()
    const before = admits.n
    r = await stack.fetchVia(stack.label + '.' + stack.pcid + '.' + APPS, '/')
    check('second domain: the PC\'s own label under it is refused by the relay; the PC never sees the connection', !!r.error && admits.n === before, String(r.status || r.error))
    r = await stack.fetchVia(a.name.split('.')[0] + '.' + stack.pcid + '.' + S.DOMAIN, '/', { Cookie: cookieA })
    check('second domain: the page\'s label under the service domain reaches nothing', !!r.error || r.status !== 200, String(r.status || r.error))
    r = await stack.fetchVia(stack.name, '/')
    check('second domain: the Hub\'s own name still answers (the sign-in page without a cookie)', r.status === 401 || r.status === 200, String(r.status || r.error))
  } catch (e) {
    check('the run with a second domain went to the end', false, e && e.stack)
  } finally {
    if (w && w.ws) w.ws.terminate()
    if (stack) await stack.close()
    await A.close()
  }
}

;(async () => {
  try {
    let newDir = null
    try { newDir = relayDir({ apps: true }) } catch (e) { console.log('  (no relay found: ' + e.message + ')') }
    const versionOf = (d) => JSON.parse(require('fs').readFileSync(require('path').join(d, 'package.json'), 'utf8')).version
    const takes = (d) => { const [maj, min] = versionOf(d).split('.').map(Number); return maj > 0 || min >= 3 }
    const second = (d) => { const [maj, min] = versionOf(d).split('.').map(Number); return maj > 0 || min >= 4 }
    if (newDir && takes(newDir)) {
      await newRelayPart(newDir)
      if (second(newDir)) await appsDomainPart(newDir)
      else console.log('  (the relay found is ' + versionOf(newDir) + ', which has no second domain for pages: point HUB_TEST_APPS_RELAY_DIR at 0.4.0 or later for that part)')
    } else if (newDir) console.log('  (the relay found is ' + versionOf(newDir) + ', which cannot take app names: point HUB_TEST_APPS_RELAY_DIR at 0.3.0 or later for the part about pages)')
    let oldDir = null
    try { oldDir = relayDir() } catch {  }
    if (oldDir && !takes(oldDir)) await oldRelayPart(oldDir)
    else console.log('  (' + (oldDir ? 'the relay beside already takes app names' : 'no older relay found') + ': the part about the relay as it runs today is left out)')
  } catch (e) {
    check('the whole path ran to the end', false, e && e.stack)
  } finally {
    S.cleanup()
  }
  finish()
})()
