import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f)).href)
const L = await core('local-links.js')
const md = await core('md.js')
const F = await core('files.ts')
const A = await core('apps.ts')
const C = await core('confirmations.ts')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const found = (s) => JSON.stringify(L.findLocalLinks(s).map((l) => [s.slice(l.start, l.end), l.port]))

console.log('core: links to pages on the PC')
check('localhost, 127.0.0.1 and [::1] with a port are local, with the address tidied', JSON.stringify(L.localLink('http://localhost:5173')) === '{"port":5173,"url":"http://localhost:5173/"}' &&
  L.localLink('https://127.0.0.1:8443/a?b=1#c').port === 8443 && L.localLink('http://[::1]:3000/x').port === 3000 && L.localLink('HTTP://LOCALHOST:80/').url === 'http://localhost/')
check('without http:// it needs a port, so the word localhost alone is not a link', L.localLink('localhost:3000/app').url === 'http://localhost:3000/app' && L.localLink('127.0.0.1:8080').port === 8080 &&
  L.localLink('localhost') === null && L.localLink('127.0.0.1') === null)
check('a scheme with no port means the usual one', L.localLink('http://localhost/').port === 80 && L.localLink('https://localhost/').port === 443)
check('other hosts, other schemes, credentials and look-alikes are not local', L.localLink('http://example.com:3000') === null && L.localLink('file:///C:/a.html') === null && L.localLink('javascript:alert(1)') === null &&
  L.localLink('ftp://localhost:21') === null && L.localLink('http://user:pw@localhost:3000/') === null && L.localLink('http://user@localhost:3000/') === null &&
  L.localLink('http://localhost.evil.com:3000/') === null && L.localLink('http://evil.com/localhost:3000') === null && L.localLink('http://0.0.0.0:3000/') === null &&
  L.localLink('http://2130706433:3000/') === null && L.localLink('http://0x7f.0.0.1:3000/') === null && L.localLink('http://[::ffff:127.0.0.1]:3000/') === null && L.localLink('http://localhost:99999/') === null && L.localLink('') === null && L.localLink(null) === null)
check('links in sentences are found, without the full stop, comma or bracket after them', found('Open http://localhost:5173/ now.') === '[["http://localhost:5173/",5173]]' &&
  found('It runs at localhost:3000, try it') === '[["localhost:3000",3000]]' && found('(see http://127.0.0.1:8080/a/b)') === '[["http://127.0.0.1:8080/a/b",8080]]' &&
  found('Local: http://localhost:5173/app?x=1&y=2.') === '[["http://localhost:5173/app?x=1&y=2",5173]]')
check('several links in one text are all found, in order', found('a http://localhost:1/ b localhost:2 c') === '[["http://localhost:1/",1],["localhost:2",2]]')
check('part of another address or word is not a link', found('http://example.com/localhost:3000') === '[]' && found('mylocalhost:3000') === '[]' && found('a.localhost:3000') === '[]' && found('user@localhost:3000') === '[]' && found('runs on localhost') === '[]' && found('C:\\localhost:3000') === '[]')
check('the path of a link, for showing', L.pathOfLink('http://localhost:3000/') === '' && L.pathOfLink('http://localhost:3000/a/b?c=1#d') === '/a/b?c=1#d' && L.pathOfLink('nonsense') === '')

console.log('core: local links in markdown')
const anchors = (src) => {
  const out = []
  const node = (tag) => ({ tag, children: [], attrs: {}, append(...k) { this.children.push(...k) }, setAttribute(k, v) { this.attrs[k] = v }, set className(v) { this.attrs.class = v }, set textContent(v) { this.children = [{ tag: '#text', v }] } })
  const doc = { createDocumentFragment: () => node('#frag'), createElement: (t) => { const n = node(t); if (t === 'a') out.push(n); return n }, createTextNode: (v) => ({ tag: '#text', v }) }
  md.render(src, doc)
  return out.map((a) => a.attrs.href)
}
check('a localhost address in the text becomes a link', JSON.stringify(anchors('Open http://localhost:5173/ please')) === '["http://localhost:5173/"]')
check('so does one without http://', JSON.stringify(anchors('Try localhost:3000/admin now')) === '["http://localhost:3000/admin"]')
check('and one in backticks, which stays shown as code', JSON.stringify(anchors('Run it and open `http://localhost:8080`')) === '["http://localhost:8080/"]' && JSON.stringify(anchors('open `localhost:8080`')) === '["http://localhost:8080/"]')
check('a markdown link to localhost works too', JSON.stringify(anchors('[the app](http://localhost:4000/x)')) === '["http://localhost:4000/x"]')
check('the word localhost alone, other addresses and code are left as they were', anchors('it runs on localhost').length === 0 && anchors('`localhost`').length === 0 && anchors('`npm run dev -- --port 3000`').length === 0 && JSON.stringify(anchors('https://example.com/x')) === '["https://example.com/x"]')

console.log('core: asking the hub about local pages')
{
  const sent = []
  const requests = F.createRequests((m) => { sent.push(m); return true }, 40, 10)
  const api = A.appsApi(requests)
  const apps = api.list()
  const share = api.share(5173)
  const stop = api.stopSharing(5173)
  const link = api.openLink('http://localhost:5173/a')
  check('each request goes out with its type and its own reqId', sent.map((m) => m.type).join() === 'localApps,shareApp,stopSharing,openLink' && new Set(sent.map((m) => m.reqId)).size === 4 && sent[1].port === 5173 && sent[3].url === 'http://localhost:5173/a')
  requests.receive({ type: 'localAppsResult', reqId: sent[0].reqId, ok: true, apps: [{ port: 5173, title: 'Shop', program: 'node', folder: 'Z:\\demo\\shop', url: 'http://localhost:5173/', shared: null }] })
  requests.receive({ type: 'shareAppResult', reqId: sent[1].reqId, ok: true, phoneUrl: 'https://pc.tail.ts.net:5173/', until: 1 })
  requests.receive({ type: 'stopSharingResult', reqId: sent[2].reqId, ok: true })
  requests.receive({ type: 'openLinkResult', reqId: sent[3].reqId, ok: false, error: 'That page is not running.' })
  const [ra, rs, rst, rl] = [await apps, await share, await stop, await link]
  check('answers reach the right asker', ra.ok && ra.apps[0].title === 'Shop' && rs.ok && rs.phoneUrl.startsWith('https://') && rst.ok && !rl.ok && rl.error === 'That page is not running.')
  const shot = api.snapshot('http://localhost:5173/', 412)
  const onPc = api.openUrlOnPc('http://localhost:5173/')
  const file = api.openFileOnPc('c:abc', 'Z:\\demo\\a.ts', 12)
  check('snapshot and open-on-the-PC carry their words', sent[4].type === 'snapshot' && sent[4].width === 412 && sent[5].type === 'openOnPc' && sent[5].kind === 'url' && sent[6].kind === 'file' && sent[6].chatId === 'c:abc' && sent[6].line === 12)
  requests.receive({ type: 'snapshotResult', reqId: sent[4].reqId, ok: true, id: 'abc', width: 412, height: 915 })
  const rsn = await shot
  check('a snapshot answer gives its id and size, and the picture address', rsn.ok && rsn.height === 915 && A.snapshotUrl(rsn.id) === '/snapshot/abc.png' && A.snapshotUrl('a/b') === '/snapshot/a%2Fb.png')
  void onPc
  void file
  const OLD_RELAY = 'Opening pages from this PC through Remote access needs an update of the Awaydesk (beta) service.'
  const FULL = 'Up to 8 pages can be shared through Remote access at once. Stop sharing one first.'
  const NOT_NOW = "The page couldn't be shared just now. Try again in a minute."
  const refList = api.list()
  const refShare = api.share(5173)
  const refLink = api.openLink('http://localhost:5173/a')
  const plain = api.openLink('http://localhost:5173/a')
  const n0 = sent.length - 4
  requests.receive({ type: 'localAppsResult', reqId: sent[n0].reqId, ok: false, reason: 'old-relay', error: OLD_RELAY })
  requests.receive({ type: 'shareAppResult', reqId: sent[n0 + 1].reqId, ok: false, reason: 'full', error: FULL })
  requests.receive({ type: 'openLinkResult', reqId: sent[n0 + 2].reqId, ok: false, reason: 'not-now', error: NOT_NOW })
  requests.receive({ type: 'openLinkResult', reqId: sent[n0 + 3].reqId, ok: false, error: 'That page is not running.' })
  const [rl1, rs1, rk1, sp] = [await refList, await refShare, await refLink, await plain]
  check('the hub\'s reason reaches the asker with its sentence; a plain failure carries none', !rl1.ok && rl1.reason === 'old-relay' && rl1.error === OLD_RELAY && !rs1.ok && rs1.reason === 'full' && rs1.error === FULL &&
    !rk1.ok && rk1.reason === 'not-now' && rk1.error === NOT_NOW && !sp.ok && sp.reason === undefined && sp.error === 'That page is not running.')
  const stale = api.share(5173)
  requests.receive({ type: 'shareAppResult', reqId: sent[sent.length - 1].reqId, ok: false, soon: true, error: 'x' })
  const st = await stale
  check('the old "coming soon" mark is not passed on any more, and a reason that is not text is dropped', !st.ok && st.soon === undefined && st.reason === undefined)
}

console.log('core: sharing state')
{
  const shared = A.sharedFrom([{ port: 5173, shared: { phoneUrl: 'https://x:5173/', since: 1, until: 9 } }, { port: 3000, phoneUrl: 'https://x:3000/', since: 2, until: 8 }, { port: 1 }, null, 'x'])
  check('what the hub pushes is read in either shape, and nonsense is dropped', shared.length === 2 && shared[0].port === 5173 && shared[0].until === 9 && shared[1].phoneUrl === 'https://x:3000/' && A.sharedFrom(undefined).length === 0)
  const apps = [{ port: 5173, shared: null }, { port: 3000, shared: { phoneUrl: 'old', since: 0, until: 0 } }]
  const now = A.withSharing(apps, shared)
  check('the pushed sharing wins over what the list said', now[0].shared.phoneUrl === 'https://x:5173/' && now[1].shared.phoneUrl === 'https://x:3000/' && A.withSharing(apps, [])[1].shared === null && A.withSharing(apps, null) === apps)
  const pushed = A.sharedFrom([{ port: 5173, phoneUrl: null, pipe: true, since: 1, until: 9 }, { port: 3000, phoneUrl: 'https://x:3000/', pipe: true, since: 2, until: 8 }, { port: 4000, phoneUrl: null, since: 3, until: 7 }, { port: 4100, phoneUrl: null, pipe: false }])
  check('a page shared only through Remote access (no Tailscale address, "pipe" set) is kept; one with neither is dropped', pushed.length === 2 && pushed[0].port === 5173 && pushed[0].phoneUrl === null && pushed[0].pipe === true && pushed[0].until === 9 &&
    pushed[1].phoneUrl === 'https://x:3000/' && pushed[1].pipe === true)
  const merged = A.withSharing([{ port: 5173, shared: null }, { port: 3000, shared: null }], pushed)
  check('the card of such a page is shared, and keeps the "pipe" mark and the missing address', merged[0].shared.phoneUrl === null && merged[0].shared.pipe === true && merged[0].shared.until === 9 && merged[1].shared.pipe === true &&
    A.withSharing([{ port: 5173, shared: null }], shared)[0].shared.pipe === undefined)
  check('an app is named by its title, else by its port', A.appName({ title: ' Shop ', port: 1 }) === 'Shop' && A.appName({ title: null, port: 8770 }) === 'Page on port 8770' && A.appName({ title: '  ', port: 2 }) === 'Page on port 2')
  const g = A.groupApps([{ port: 9, title: null }, { port: 5, title: 'B' }, { port: 3, title: '  ' }, { port: 2, title: 'A' }])
  check('apps with a page title come first, the untitled ones apart, each by port', g.main.map((a) => a.port).join() === '2,5' && g.other.map((a) => a.port).join() === '3,9')
  const t0 = 1_000_000
  check('when sharing stops, in words', A.untilLabel(t0 + 35 * 60000, t0) === 'Stops in 35 minutes' && A.untilLabel(t0 + 60000, t0) === 'Stops in 1 minute' && A.untilLabel(t0 + 100 * 60000, t0) === 'Stops in 1 hour 40 min' && A.untilLabel(t0 + 120 * 60000, t0) === 'Stops in 2 hours' && A.untilLabel(t0 - 5, t0) === 'Stops any moment now')
}

console.log('core: confirmations')
{
  const share = C.confirmations.shareApp('Shop', 5173, 'node')
  check('sharing says who can reach it and when it stops', share.title === 'Share Shop with your device?' && /Only your devices on Tailscale can reach it; it stops after 2 hours unused\./.test(share.description) && share.confirm === 'Share' && share.details[0].value === 'Port 5173 · node')
  const sharePipe = C.confirmations.shareApp('Shop', 5173, 'node', true)
  check('through Remote access sharing says who can open it, in the owner\'s words', sharePipe.description === 'Only devices you have signed in can open it, through Remote access. It stops after 2 hours unused.' && sharePipe.title === share.title && sharePipe.confirm === 'Share' && sharePipe.details[0].value === share.details[0].value)
  check('the Tailscale sentence is the one without the flag', C.confirmations.shareApp('Shop', 5173, 'node', false).description === share.description)
  const STOP_TOO = 'Pages shared through Remote access stop too.'
  const off = C.confirmations.phoneAccess(false)
  const offHere = C.confirmations.phoneAccess(false, true)
  const reset = C.confirmations.resetPhoneAddress()
  const resetHere = C.confirmations.resetPhoneAddress(true)
  check('turning Remote access off and resetting the address each say shared pages stop too, here and on the device itself', [off, offHere, reset, resetHere].every((c) => c.description.includes(STOP_TOO) && c.description.split(STOP_TOO).length === 2))
  check('the other sentences of those two questions are as they were, and turning it on says nothing of it', off.description.startsWith("Devices can't reach this PC over the internet any more. Tailscale and the PC itself are not affected. ") &&
    reset.description.startsWith('Remote access gets a new secret address, and the old one stops working at once. Every device is removed and has to be connected again with a new QR code, and a code that is still waiting stops working. ') &&
    !C.confirmations.phoneAccess(true).description.includes(STOP_TOO) && /this device loses its connection/.test(offHere.description) && /it loses its connection now/.test(resetHere.description))
  check('the card says a page is shared with the devices, for every way, and the screen ends on this device', A.sharedMark(1_000_000 + 35 * 60000, 1_000_000) === 'Shared. Stops by itself after 2 hours without use (35 min left).' && A.sharedMark(1_000_000 + 100 * 60000, 1_000_000) === 'Shared. Stops by itself after 2 hours without use (1 h 40 min left).' && A.sharedMark(5, 10) === 'Shared. Stops by itself after 2 hours without use (stops any moment now).' &&
    A.APPS_INTRO === 'Web pages running on the PC, like a site being built. Open one here to see it on this device.' && !/phone/i.test(A.sharedMark(5, 1) + A.APPS_INTRO))
  check('stopping is marked as stopping', C.confirmations.stopSharing('Shop').destructive === true)
  check('opening a file on the PC names the file and the line', C.confirmations.openFileOnPc('cart.ts', 12).title === 'Open cart.ts at line 12 in VS Code on the PC?' && C.confirmations.openFileOnPc('cart.ts').title === 'Open cart.ts in VS Code on the PC?')
  check('opening a page on the PC shows the address', C.confirmations.openUrlOnPc('Shop', 'http://localhost:5173/').details[0].value === 'http://localhost:5173/')
}

console.log('core: opening a link')
{
  const make = (answers, o = {}) => {
    const calls = { confirm: [], reserve: 0, opened: [], said: [], tabGo: [], tabClosed: 0, asked: [] }
    const deps = {
      api: {
        list: async () => ({ ok: true, apps: [{ port: 5173, title: 'Shop', program: 'node', folder: null, url: 'http://localhost:5173/', shared: null }] }),
        share: async (port) => { calls.asked.push('share ' + port); return answers.share ?? { ok: true, phoneUrl: 'https://pc.tail.ts.net:5173/', until: 1 } },
        openLink: async (url) => { calls.asked.push('openLink ' + url); const a = answers.openLink; return typeof a === 'function' ? a(calls) : a },
      },
      confirm: async (c) => { calls.confirm.push(c); return o.yes ?? true },
      reserve: () => { calls.reserve++; return o.noTab ? null : { go: (u) => calls.tabGo.push(u), close: () => calls.tabClosed++ } },
      open: (u) => { calls.opened.push(u); return o.blocked ? false : true },
      say: (m) => calls.said.push(m),
    }
    return { calls, deps }
  }
  let m = make({ openLink: { ok: true, phoneUrl: 'https://pc.tail.ts.net:5173/a?b=1' } })
  await A.openLocalLink('http://localhost:5173/a?b=1', m.deps)
  check('a page already shared opens straight away, on the shared address, with no question', m.calls.opened.join() === 'https://pc.tail.ts.net:5173/a?b=1' && m.calls.confirm.length === 0 && m.calls.reserve === 0)

  let k = 0
  m = make({ openLink: () => ({ ok: true, phoneUrl: 'https://app.example.test/__awaydesk/enter?k=' + ++k + '&to=%2F' }) }, { blocked: true })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  const ready = m.calls.said[0]
  check('a page the browser would not open: "Your page is ready" with a button that asks again', ready.title === 'Your page is ready' && typeof ready.openFresh === 'function' && m.calls.said.length === 1)
  await ready.openFresh()
  check('... tapped: a tab made at the tap, a fresh address from the hub in it (never the old ticket)', m.calls.asked.filter((a) => a.startsWith('openLink')).length === 2 && m.calls.reserve === 1 && m.calls.tabGo.join() === 'https://app.example.test/__awaydesk/enter?k=2&to=%2F')
  m = make({ openLink: (c) => (c.asked.length === 1 ? { ok: true, phoneUrl: 'https://app.example.test/x' } : { ok: false, error: 'Gone.' }) }, { blocked: true })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  await m.calls.said[0].openFresh()
  check('... and if the hub refuses by then: the empty tab closed, its words said', m.calls.tabClosed === 1 && m.calls.said[1].title === "Couldn't open that page" && m.calls.said[1].text === 'Gone.')
  m = make({ openLink: (c) => { if (c.asked.length === 1) return { ok: true, phoneUrl: 'https://app.example.test/x' }; throw new Error('the connection dropped') } }, { blocked: true })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  let threw = false
  try { await m.calls.said[0].openFresh() } catch { threw = true }
  check('... and if the connection dropped by then: no error left over, the empty tab closed, "Couldn\'t open that page" said', !threw && m.calls.tabClosed === 1 && m.calls.said.length === 2 && m.calls.said[1].title === "Couldn't open that page" && m.calls.said[1].error === true)

  m = make({ openLink: { ok: true, external: true } })
  await A.openLocalLink('localhost:3000/x', m.deps)
  check('a link the hub calls external is opened by the phone itself', m.calls.opened.join() === 'http://localhost:3000/x')

  let n = 0
  m = make({ openLink: (c) => (++n === 1 ? { ok: true, needsShare: true, port: 5173 } : { ok: true, phoneUrl: 'https://pc.tail.ts.net:5173/docs?x=2' }) })
  await A.openLocalLink('http://localhost:5173/docs?x=2', m.deps)
  check('a page not shared yet asks first, naming the page, then shares it', m.calls.confirm.length === 1 && m.calls.confirm[0].title === 'Share Shop with your device?' && m.calls.asked[1] === 'share 5173')
  check('and then opens it in the tab made at the tap, on the same path and query', m.calls.reserve === 1 && m.calls.tabGo.join() === 'https://pc.tail.ts.net:5173/docs?x=2' && m.calls.opened.length === 0 && m.calls.said.length === 0)

  n = 0
  m = make({ openLink: () => ({ ok: true, needsShare: true, port: 5173 }) }, { yes: false })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('saying no shares nothing and opens nothing', !m.calls.asked.some((a) => a.startsWith('share')) && m.calls.reserve === 0 && m.calls.opened.length === 0 && m.calls.said.length === 0)

  m = make({ openLink: () => ({ ok: true, needsShare: true, port: 5173 }), share: { ok: false, error: 'Tailscale is not running.' } })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('a share that fails closes the empty tab and says why', m.calls.tabClosed === 1 && m.calls.tabGo.length === 0 && m.calls.said[0].error === true && m.calls.said[0].text === 'Tailscale is not running.')

  m = make({ openLink: { ok: false, error: 'That page is not running.' } })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('an error from the hub is told in its words and nothing opens', m.calls.said[0].text === 'That page is not running.' && m.calls.opened.length === 0)

  const OLD_RELAY = 'Opening pages from this PC through Remote access needs an update of the Awaydesk (beta) service.'
  const FULL = 'Up to 8 pages can be shared through Remote access at once. Stop sharing one first.'
  const NOT_NOW = "The page couldn't be shared just now. Try again in a minute."
  for (const [reason, sentence] of [['old-relay', OLD_RELAY], ['full', FULL], ['not-now', NOT_NOW]]) {
    m = make({ openLink: { ok: false, reason, error: sentence } })
    m.deps.pipe = true
    await A.openLocalLink('http://localhost:5173/', m.deps)
    check('a link refused with "' + reason + '" shows the hub\'s sentence alone: no title added, not an error, no offer, nothing opens', m.calls.said.length === 1 && m.calls.said[0].title === sentence &&
      m.calls.said[0].text === undefined && !m.calls.said[0].error && !m.calls.said[0].openUrl && m.calls.opened.length === 0 && m.calls.confirm.length === 0 && m.calls.asked.join() === 'openLink http://localhost:5173/')
    m = make({ openLink: () => ({ ok: true, needsShare: true, port: 5173 }), share: { ok: false, reason, error: sentence } })
    m.deps.pipe = true
    await A.openLocalLink('http://localhost:5173/', m.deps)
    check('a share refused with "' + reason + '" closes the empty tab and shows the hub\'s sentence alone', m.calls.tabClosed === 1 && m.calls.tabGo.length === 0 && m.calls.opened.length === 0 && m.calls.said.length === 1 &&
      m.calls.said[0].title === sentence && m.calls.said[0].text === undefined && !m.calls.said[0].error && !/failed|couldn't share that page/i.test(JSON.stringify(m.calls.said[0]).replace(sentence, '')))
  }
  m = make({ openLink: () => ({ ok: true, needsShare: true, port: 5173 }), share: { ok: false, error: 'Port 5173 is a debugger, not a web page: it can\'t be shared.' } })
  m.deps.pipe = true
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('a share refused with no reason keeps its title, its text and the error look, also through Remote access', m.calls.said[0].title === "Couldn't share that page" && m.calls.said[0].error === true && /debugger/.test(m.calls.said[0].text))
  m = make({ openLink: { ok: false, error: 'x' } })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('nothing marked "coming soon" is special any more: a plain failure is the error look', m.calls.said[0].error === true)

  const ENTER = (k, to) => 'https://app-7f3a.pc.example.test/__awaydesk/enter?k=' + k + '&to=' + encodeURIComponent(to)
  let nn = 0
  m = make({ openLink: () => (++nn === 1 ? { ok: true, needsShare: true, port: 5173 } : { ok: true, phoneUrl: ENTER('b'.repeat(64), '/docs?x=2') }),
    share: { ok: true, openUrl: ENTER('a'.repeat(64), '/'), pipe: true, since: 1, until: 2 } })
  m.deps.pipe = true
  await A.openLocalLink('http://localhost:5173/docs?x=2', m.deps)
  check('through Remote access the question says who can open it and when it stops', m.calls.confirm.length === 1 && m.calls.confirm[0].description === 'Only devices you have signed in can open it, through Remote access. It stops after 2 hours unused.' &&
    !/Tailscale/.test(m.calls.confirm[0].description))
  check('then the page opens in the tab made at the tap, at the hub\'s address with the link\'s path', m.calls.asked.join() === 'openLink http://localhost:5173/docs?x=2,share 5173,openLink http://localhost:5173/docs?x=2' &&
    m.calls.tabGo.join() === ENTER('b'.repeat(64), '/docs?x=2') && m.calls.opened.length === 0)
  nn = 0
  m = make({ openLink: () => (++nn === 1 ? { ok: true, needsShare: true, port: 5173 } : { ok: false, error: 'That page is not running.' }),
    share: { ok: true, openUrl: ENTER('c'.repeat(64), '/'), pipe: true, since: 1, until: 2 } })
  m.deps.pipe = true
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('if the second look fails, the address the share gave opens', m.calls.tabGo.join() === ENTER('c'.repeat(64), '/'))
  nn = 0
  m = make({ openLink: () => (++nn === 1 ? { ok: true, needsShare: true, port: 5173 } : { ok: false, error: 'x' }), share: { ok: true, phoneUrl: 'https://pc.tail.ts.net:5173/', until: 2 } })
  m.deps.pipe = true
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('an answer through Remote access that carries only a Tailscale address opens nothing: the tab is closed and the owner told', m.calls.tabGo.length === 0 && m.calls.opened.length === 0 && m.calls.tabClosed === 1 && m.calls.said.length === 1 && m.calls.said[0].error === true)
  let tick = 0
  m = make({ openLink: () => ({ ok: true, phoneUrl: ENTER(String(++tick).repeat(64).slice(0, 64), '/') }) })
  m.deps.pipe = true
  await A.openLocalLink('http://localhost:5173/', m.deps)
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('a page already shared is asked for again every time: two asks, a new address each time, no question', m.calls.asked.length === 2 && m.calls.opened.length === 2 && m.calls.opened[0] !== m.calls.opened[1] && m.calls.confirm.length === 0)
  nn = 0
  m = make({ openLink: () => (++nn === 1 ? { ok: true, needsShare: true, port: 5173 } : { ok: true, phoneUrl: 'https://pc.tail.ts.net:5173/' }) })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('over Tailscale the question and the address are unchanged', m.calls.confirm[0].description === 'Only your devices on Tailscale can reach it; it stops after 2 hours unused.' && m.calls.tabGo.join() === 'https://pc.tail.ts.net:5173/')

  m = make({ openLink: { ok: true, phoneUrl: 'https://pc.tail.ts.net:5173/' } }, { blocked: true })
  await A.openLocalLink('http://localhost:5173/', m.deps)
  check('a browser that refuses to open a tab gets a button to tap instead', m.calls.said.length === 1 && m.calls.said[0].openUrl === 'https://pc.tail.ts.net:5173/')

  m = make({ openLink: () => ({ ok: true, needsShare: true, port: 5173 }) }, { noTab: true })
  await A.openLocalLink('http://localhost:5173/x', m.deps)
  check('with no tab to fill in it opens the shared address by itself', m.calls.opened.join() === 'https://pc.tail.ts.net:5173/')

  m = make({ openLink: { ok: true } })
  await A.openLocalLink('https://example.com/', m.deps)
  check('a link that is not to this PC never goes to the hub', m.calls.asked.length === 0 && m.calls.opened.join() === 'https://example.com/')
}
{
  const made = []
  const win = (blocked) => ({ open: (u, t) => { if (blocked) return null; const tab = { u, t, opener: 'app', location: { href: '' }, closed: false, close() { this.closed = true } }; made.push(tab); return tab } })
  const t = A.reserveTab(win(false))
  t.go('https://pc.tail.ts.net:5173/')
  check('a tab opened at the tap is blank, has no hold on the app, and is sent to the page later', made[0].u === '' && made[0].t === '_blank' && made[0].opener === null && made[0].location.href === 'https://pc.tail.ts.net:5173/')
  check('a blocked tab is told as null, and openTab says false', A.reserveTab(win(true)) === null && A.openTab('https://x/', win(true)) === false && A.openTab('https://x/', win(false)) === true)
}

console.log('core: the address of the screen')
{
  globalThis.location = { pathname: '/', hash: '' }
  globalThis.history = { state: null, replaceState() {}, pushState() {} }
  globalThis.window = { addEventListener() {} }
  const N = await core('navigation.ts')
  check('the pages screen has its own address', N.viewOf('#apps').name === 'apps' && N.viewOf('#settings').name === 'settings')
}

console.log('phone: links to the PC by its name (pcName)')
{
  L.setPcNames({ host: 'Desk-PC', tailnet: 'desk-pc.tail1234.ts.net' })
  check('the PC\'s own name with a port is local', L.localLink('http://desk-pc:5173/x')?.port === 5173 && L.localLink('http://DESK-PC:5173/')?.port === 5173)
  check('its tailnet name and that name\'s first part are local', L.localLink('https://desk-pc.tail1234.ts.net:8443/a')?.port === 8443)
  check('a name is local only with its scheme, never bare', L.localLink('desk-pc:5173') === null)
  check('other names, and names that only start like it, are not local', L.localLink('http://other:5173/') === null && L.localLink('http://desk-pc.evil.com/') === null && L.localLink('http://user@desk-pc:5173/') === null)
  const found = L.findLocalLinks('see http://desk-pc:5173/a, then http://desk-pc.evil.com/ and http://desk-pc.tail1234.ts.net:9000/ and localhost:3000')
  check('links by name are found in text, in order, beside localhost ones; a look-alike is not', found.map((l) => l.port).join() === '5173,9000,3000', JSON.stringify(found))
  L.setPcNames(null)
  check('until the hub says its names, they are not local', L.localLink('http://desk-pc:5173/x') === null && L.localLink('http://localhost:5173/')?.port === 5173)
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
