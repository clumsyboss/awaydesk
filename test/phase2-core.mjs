import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f)).href)
const P = await core('paths.js')
const md = await core('md.js')
const F = await core('files.ts')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const found = (s) => JSON.stringify(P.findPaths(s).map((p) => [p.path, p.line, p.col]))

console.log('core: paths in words')
check('a Windows path with backslashes or slashes is found', found('open Z:\\demo\\app\\main.ts now') === '[["Z:\\\\demo\\\\app\\\\main.ts",null,null]]' &&
  found('open c:/demo/app/main.ts now') === '[["c:/demo/app/main.ts",null,null]]')
check(':line and :line:col are taken off the path', found('at Z:\\demo\\a.js:12') === '[["Z:\\\\demo\\\\a.js",12,null]]' && found('at Z:\\demo\\a.js:12:5') === '[["Z:\\\\demo\\\\a.js",12,5]]')
check('a full stop, comma, colon or closing bracket after a path is not part of it', found('see Z:\\d\\a.js.') === '[["Z:\\\\d\\\\a.js",null,null]]' && found('(Z:\\d\\a.js)') === '[["Z:\\\\d\\\\a.js",null,null]]' &&
  found('Z:\\d\\a.js, and Z:\\d\\b.js: both') === '[["Z:\\\\d\\\\a.js",null,null],["Z:\\\\d\\\\b.js",null,null]]' && found('see Z:\\d\\a.js:12.') === '[["Z:\\\\d\\\\a.js",12,null]]')
check('a bracket that belongs to the name stays', found('Z:\\d\\copy(1).txt') === '[["Z:\\\\d\\\\copy(1).txt",null,null]]')
check('quotes end a path', found('"Z:\\d\\a.js" and \'Z:\\d\\b.js\'') === '[["Z:\\\\d\\\\a.js",null,null],["Z:\\\\d\\\\b.js",null,null]]')
check('web addresses, file:// addresses and a bare drive are not paths', found('https://example.com/a/b.html') === '[]' && found('see http://x.y/Z:/a.txt') === '[]' && found('on drive C:\\ only') === '[]' && found('file:///C:/a/b.txt') === '[]' && found('a=b:c/d') === '[]')
check('a letter in front of the drive means it is not one', found('abcZ:\\d\\a.js') === '[]')
check('a path with spaces, exactly as given (backticks, links), keeps them and its line', JSON.stringify(P.parsePath('Z:\\My Docs\\the file.txt:7')) === '{"path":"Z:\\\\My Docs\\\\the file.txt","line":7,"col":null}')
check('a markdown link target can be file:///, with %20 and #L12', JSON.stringify(P.parsePath('file:///c:/my%20docs/a.ts#L12')) === '{"path":"c:/my docs/a.ts","line":12,"col":null}')
check('things that are not paths are refused', P.parsePath('https://a.b/c') === null && P.parsePath('C:') === null && P.parsePath('src/app.ts') === null && P.parsePath('Z:\\a\\b.txt ') !== null && P.parsePath('Z:\\a\\b|c') === null && P.parsePath('Z:\\a\\b\0c') === null)
check('same file whatever the slashes and capitals; folder in words', P.samePath('Z:/Demo/a.txt', 'z:\\demo\\A.TXT') && !P.samePath('Z:/a', 'Z:/b') && P.folderOf('Z:\\one\\two\\three\\four\\f.txt') === 'two/three/four')
check('Mac and Linux paths are found: /Users, /home, /tmp and ~/, with :line:col', found('open /Users/sam/app/main.ts:12:5 now') === '[["/Users/sam/app/main.ts",12,5]]' &&
  found('see ~/proj/a.js, and /home/sam/b.py.') === '[["~/proj/a.js",null,null],["/home/sam/b.py",null,null]]' && found('(/tmp/x/out.log)') === '[["/tmp/x/out.log",null,null]]' &&
  found('/Volumes/Work/My\ Docs') !== '[]' && found('/Users/sam/project/') === '[["/Users/sam/project/",null,null]]')
check('Mac paths: web routes, slash commands, fractions, words with slashes and web addresses are not paths', found('call /api/users then /compact') === '[]' && found('and/or 1/2 12/05/2026') === '[]' &&
  found('https://example.com/Users/a.txt and file:///Users/a.txt') === '[]' && found('abc~/x/y') === '[]' && found('~/') === '[]' && found('/Users/') === '[]' && found('x/Users/a/b') === '[]')
check('Mac paths exactly as given: backticks with spaces, file:///, #L12; a route is not one', JSON.stringify(P.parsePath('/Users/sam/My Docs/a b.md:7')) === '{"path":"/Users/sam/My Docs/a b.md","line":7,"col":null}' &&
  JSON.stringify(P.parsePath('file:///Users/sam/my%20docs/a.ts#L12')) === '{"path":"/Users/sam/my docs/a.ts","line":12,"col":null}' && JSON.stringify(P.parsePath('~/a.ts')) === '{"path":"~/a.ts","line":null,"col":null}' &&
  P.parsePath('/api/users') === null && P.parsePath('~') === null && P.parsePath('/Users/a|b') === null && P.folderOf('/Users/sam/one/two/f.txt') === 'sam/one/two')

console.log('core: paths in markdown')
const html = (src, files = true) => {
  const el = { children: [], attrs: {}, text: '' }
  const doc = {
    createDocumentFragment: () => node('#frag'),
    createElement: (t) => node(t),
    createTextNode: (v) => ({ tag: '#text', v }),
  }
  function node(tag) {
    return { tag, kids: [], attrs: {}, append(...k) { this.kids.push(...k) }, setAttribute(k, v) { this.attrs[k] = v }, set textContent(v) { this.kids.push({ tag: '#text', v }) } }
  }
  void el
  const out = []
  const walk = (n) => {
    if (n.tag === '#text') return n.v
    const inner = (n.kids || []).map(walk).join('')
    if (n.attrs && n.attrs['data-file-path']) { out.push({ path: n.attrs['data-file-path'], line: n.attrs['data-file-line'] || null, label: inner, tag: n.tag }) }
    return inner
  }
  const text = walk(md.render(src, doc, { files }))
  return { out, text }
}
let r = html('Look at `Z:\\My Docs\\notes file.md` and [the app](Z:/demo/app.ts:40) and Z:\\demo\\.hidden\\x_y.ts:3:1.')
check('a path in backticks (with spaces), in a link and plain each become one tappable thing', r.out.length === 3 &&
  r.out[0].path === 'Z:\\My Docs\\notes file.md' && r.out[1].path === 'Z:/demo/app.ts' && r.out[1].line === '40' && r.out[1].label === 'the app' && r.out[2].path === 'Z:\\demo\\.hidden\\x_y.ts' && r.out[2].line === '3', JSON.stringify(r.out))
check('a plain path keeps every backslash it was written with', r.text.includes('Z:\\demo\\.hidden\\x_y.ts:3:1.'), r.text)
r = html('See [docs](https://example.com/a) and https://example.com/b/c.txt and `npm run build` and C:\\ ok')
check('web links and ordinary code are left as they were', r.out.length === 0)
r = html('Z:\\demo\\a.ts', false)
check('with paths off the words are the same and nothing is tappable', r.out.length === 0 && r.text === 'Z:\\demo\\a.ts')
r = html('**Z:\\demo\\b.ts** and _Z:\\demo\\c.ts_')
check('a path inside bold or italic is found', r.out.length === 2 && r.out[0].path === 'Z:\\demo\\b.ts' && r.out[1].path === 'Z:\\demo\\c.ts', JSON.stringify(r.out))
r = html('Look at `/Users/sam/My Docs/notes.md` and [the app](/home/sam/app.ts:40) and ~/demo/x_y.ts:3:1 and **/tmp/b.ts**.')
check('Mac paths in backticks, a link, plain and bold each become one tappable thing', r.out.length === 4 &&
  r.out[0].path === '/Users/sam/My Docs/notes.md' && r.out[1].path === '/home/sam/app.ts' && r.out[1].line === '40' && r.out[2].path === '~/demo/x_y.ts' && r.out[2].line === '3' && r.out[3].path === '/tmp/b.ts', JSON.stringify(r.out))
r = html('Run `/compact`, call `/api/users`, see https://example.com/Users/a.txt and ~~gone~~ and a/b')
check('Mac: slash commands, routes, web addresses and strike-through are left as they were', r.out.length === 0 && r.text.includes('https://example.com/Users/a.txt'), JSON.stringify(r.out))

console.log('core: asking the PC for files')
{
  const sent = []
  let alive = true
  const requests = F.createRequests((m) => { if (alive) sent.push(m); return alive }, 40)
  const api = F.fileApi(requests)
  const a = api.roots('c:abc')
  const b = api.list('c:abc', 'Z:\\demo')
  check('each request goes out with its own reqId and the chat', sent.length === 2 && sent[0].type === 'fileRoots' && sent[1].type === 'fileList' && sent[0].reqId !== sent[1].reqId && sent[1].chatId === 'c:abc' && sent[1].dir === 'Z:\\demo')
  check('a reply with an unknown reqId, or none, settles nothing', requests.receive({ type: 'fileListResult', reqId: 'nope', ok: true }) === false && requests.receive({ type: 'x' }) === false)
  requests.receive({ type: 'fileListResult', reqId: sent[1].reqId, ok: true, dir: 'Z:\\demo', parent: null, entries: [] })
  requests.receive({ type: 'fileRootsResult', reqId: sent[0].reqId, ok: false, error: 'No such chat.' })
  const rb = await b
  const ra = await a
  check('replies reach the right asker, out of order', rb.ok === true && rb.dir === 'Z:\\demo' && ra.ok === false && ra.error === 'No such chat.')
  const c = api.read('c:abc', 'Z:\\demo\\a.txt', 10, 20)
  check('a read carries its line range', sent[2].type === 'fileRead' && sent[2].from === 10 && sent[2].to === 20)
  requests.receive({ type: 'fileReadResult', reqId: sent[2].reqId, ok: false })
  check('a failure with no words still says something', (await c).error === "The PC couldn't do that.")
  const d = await api.changes('c:abc', 'Z:\\demo')
  check('no answer in time says so, in plain words', d.ok === false && d.error === F.NO_ANSWER)
  check('a late answer after that is ignored', requests.receive({ type: 'gitChangesResult', reqId: sent[3].reqId, ok: true }) === false)
  alive = false
  const e = await api.diff('c:abc', 'Z:\\demo', 'a.txt')
  check('with no connection it fails at once, in the same words', e.ok === false && e.error === F.NO_ANSWER)
}
check('the raw file address carries the chat and the path, encoded', F.fileUrl('c:abc', 'Z:\\my docs\\a&b.png') === '/file?chat=c%3Aabc&path=Z%3A%5Cmy%20docs%5Ca%26b.png' && F.fileUrl('c', 'Z:\\a', true).endsWith('&download=1'))

console.log('core: the file screens')
check('sizes in words', F.sizeLabel(0) === '0 B' && F.sizeLabel(900) === '900 B' && F.sizeLabel(2048) === '2 KB' && F.sizeLabel(1536) === '1.5 KB' && F.sizeLabel(5 * 1024 * 1024) === '5 MB' && F.sizeLabel(-1) === '')
check('pictures and markdown are told by name', F.isImage('a.PNG') && F.isImage('b.jpeg') && F.isImage('c.webp') && !F.isImage('d.svg') && !F.isImage('e.txt') && F.isMarkdown('README.md') && F.isMarkdown('x.markdown') && !F.isMarkdown('x.mdx'))
const recent = F.recentFiles([
  { path: 'Z:\\demo\\a.ts', at: 100, how: 'read' }, { path: 'z:/demo/A.ts', at: 300, how: 'edit' }, { path: 'Z:\\demo\\b.ts', at: 200, how: 'read' }, { path: 'Z:\\demo\\c.ts', at: 50, how: 'write' },
])
check('recent files: each file once, newest first, a read-then-edited file reads as edited', recent.map((t) => t.path).join() === 'z:/demo/A.ts,Z:\\demo\\b.ts,Z:\\demo\\c.ts' && recent[0].how === 'edit' && recent[0].at === 300)
const readAfter = F.recentFiles([{ path: 'Z:\\d\\a', at: 100, how: 'edit' }, { path: 'Z:\\d\\a', at: 200, how: 'read' }])
check('a file read after it was edited keeps its newest time but says what was done to it', readAfter.length === 1 && readAfter[0].at === 200)
const roots = [{ path: 'Z:\\demo', label: 'demo' }, { path: 'Z:\\demo\\sub', label: 'sub' }]
check('breadcrumbs start at the root by its label, then each folder', JSON.stringify(F.breadcrumbs('Z:\\demo\\app\\src', roots)) === JSON.stringify([{ label: 'demo', path: 'Z:\\demo' }, { label: 'app', path: 'Z:\\demo\\app' }, { label: 'src', path: 'Z:\\demo\\app\\src' }]))
check('the deepest root wins, case and slashes aside', F.breadcrumbs('z:/DEMO/sub/x', roots)[0].label === 'sub' && F.rootOf('z:/demo/sub/x', roots).label === 'sub' && F.rootOf('Z:\\demos\\x', roots) === null)
check('a folder outside every root still gets a trail', F.breadcrumbs('Q:\\other\\deep\\er', roots).map((c) => c.label).join() === 'other,deep,er' && F.breadcrumbs('Q:\\other\\deep\\er', roots).length === 3)
check('git status words, and the branch line', F.STATUS_WORDS.M === 'Changed' && F.STATUS_WORDS['?'] === 'Not tracked yet' && F.branchLine({ branch: 'main', ahead: 2, behind: 0 }) === 'main · 2 to send' && F.branchLine({ branch: '', ahead: 0, behind: 1 }) === 'no branch · 1 to receive')
check('folders come first, then files, by name', F.sortEntries([{ name: 'b.txt', kind: 'file' }, { name: 'Z', kind: 'dir' }, { name: 'a.txt', kind: 'file' }, { name: 'a', kind: 'dir' }]).map((e) => e.name).join() === 'a,Z,a.txt,b.txt')
check('a line far down a big file asks for a page around it; an early one asks for the start', JSON.stringify(F.rangeFor(40)) === '{}' && JSON.stringify(F.rangeFor(null)) === '{}' && F.rangeFor(5000).from === 4800 && F.rangeFor(5000).to === 6799)

console.log('core: sharing a file')
const S = await core('share.ts')
const okFetch = async () => ({ ok: true, blob: async () => new Blob(['hi'], { type: 'text/plain' }) })
let sharedFile = null
const shareNav = { canShare: () => true, share: async (d) => { sharedFile = d.files[0] } }
check('a phone that can share files gets the file itself, named as the file', (await S.shareFile('c1', 'Z:\\d\\a.txt', 'a.txt', shareNav, okFetch)) === 'shared' && sharedFile.name === 'a.txt')
const abortNav = { canShare: () => true, share: async () => { const e = new Error('x'); e.name = 'AbortError'; throw e } }
check('closing the share sheet is not an error', (await S.shareFile('c1', 'Z:\\d\\a.txt', 'a.txt', abortNav, okFetch)) === 'cancelled')
check('a file the PC would not send fails in words, not a crash', (await S.shareFile('c1', 'Z:\\d\\a.txt', 'a.txt', shareNav, async () => ({ ok: false }))) === 'failed')
check('a busy PC (503) when sharing is told apart from a refusal, and the file is asked for from this page only', (await S.shareFile('c1', 'Z:\d\a.txt', 'a.txt', shareNav, async () => ({ ok: false, status: 503 }))) === 'busy' && (await S.shareFile('c1', 'Z:\d\a.txt', 'a.txt', shareNav, async () => ({ ok: false, status: 403 }))) === 'failed' && F.fileUrl('c1', 'Z:\d\a.txt').startsWith('/file?'))
let clicked = null
globalThis.document = { createElement: () => ({ click() { clicked = this.href }, remove() {} }), body: { appendChild() {} } }
check('a phone that cannot share files downloads it instead, through the download address', (await S.shareFile('c1', 'Z:\\d\\a b.txt', 'a b.txt', {}, okFetch)) === 'downloaded' && clicked === F.fileUrl('c1', 'Z:\\d\\a b.txt', true) && clicked.includes('download=1'))
check('private entries keep their mark through recent files', F.recentFiles([{ path: 'C:\\k\\config', at: 5, how: 'read', denied: true }])[0].denied === true)

console.log('core: phase 2 follow-up (busy, counts, own folders, time, Back)')
{
  const busyLive = []
  const rq = F.createRequests((m) => { busyLive.push(m); return true }, 200)
  const p1 = rq.ask('fileList', { dir: 'a' })
  rq.receive({ type: 'fileListResult', reqId: busyLive[0].reqId, ok: false, error: 'The PC is busy with other files. Try again in a moment.' })
  const a1 = await p1
  check('a busy answer reads in plain words and is marked busy', a1.ok === false && a1.busy === true && a1.error === F.BUSY && /try again in a moment/.test(F.BUSY))
  const p2 = rq.ask('fileList', { dir: 'b' })
  rq.receive({ reqId: busyLive[1].reqId, ok: false, error: 'That folder is not allowed.' })
  const a2 = await p2
  check('other failures are not marked busy', a2.ok === false && !a2.busy && a2.error === 'That folder is not allowed.')
  check('only a busy text counts as busy (an HTTP 503 is handled where the file is fetched)', F.isBusy('The PC is busy with other files. Try again in a moment.') && !F.isBusy('The PC is offline') && !F.isBusy(undefined))

  const out = []
  const q = F.createRequests((m) => { out.push(m); return true }, 500)
  const asked = [1, 2, 3, 4, 5].map((n) => q.ask('fileRead', { n }))
  check('only three requests go out at once', out.length === 3)
  q.receive({ reqId: out[0].reqId, ok: true })
  await asked[0]
  check('an answer lets the next waiting one go out', out.length === 4)
  q.receive({ reqId: out[1].reqId, ok: true })
  q.receive({ reqId: out[2].reqId, ok: true })
  q.receive({ reqId: out[3].reqId, ok: true })
  q.receive({ reqId: out[4].reqId, ok: true })
  const all = await Promise.all(asked)
  check('every queued request is answered in the end', out.length === 5 && all.every((x) => x.ok === true))
  const timed = F.createRequests(() => true, 20, 1)
  const [r1, r2] = await Promise.all([timed.ask('x', {}), timed.ask('x', {})])
  check('a request that gets no answer frees its place for the next', r1.ok === false && r2.ok === false && r1.error === F.NO_ANSWER && r2.error === F.NO_ANSWER)
}
check('a git file without a count (a big new file) shows no count, and not "+0"', !F.hasCounts({ status: '?', added: null, removed: null }) && !F.hasCounts({ added: 3, removed: null }) && F.hasCounts({ added: 0, removed: 4 }) && F.hasCounts({ added: 12, removed: 3 }))
check('binary and private files show no count either', !F.hasCounts({ added: 1, removed: 1, binary: true }) && !F.hasCounts({ added: 1, removed: 1, denied: true }))
{
  const mine = { path: 'Z:\\demo\\app', label: 'app' }
  const up = { path: 'Z:\\hub\\uploads', label: F.UPLOADS_LABEL }
  check('a chat has its own folder apart from the uploads folder', JSON.stringify(F.ownRoots([mine, up])) === JSON.stringify([mine]) && F.ownRoots([up]).length === 0 && F.ownRoots([]).length === 0)
}
{
  const T = await core('format.ts')
  check('touched times are milliseconds, as the PC sends them: five minutes ago reads as that', T.timeAgo(Date.now() - 5 * 60 * 1000) === '5 min ago')
}
{
  const entries = [{ state: { depth: 0 }, url: '/' }]
  let at = 0
  const listeners = []
  globalThis.location = { pathname: '/', get hash() { return new URL(entries[at].url, 'http://x').hash } }
  globalThis.history = {
    get state() { return entries[at].state },
    replaceState(st, _t, url) { entries[at] = { state: st, url: url ?? entries[at].url } },
    pushState(st, _t, url) { entries.length = at + 1; entries.push({ state: st, url: url ?? entries[at].url }); at++ },
    back() { if (at > 0) { at--; listeners.forEach((l) => l({ state: entries[at].state })) } },
  }
  globalThis.window = { addEventListener(_n, l) { listeners.push(l) } }
  const N = (await core('navigation.ts')).navigation
  const id = '11111111-1111-4111-8111-111111111111'
  N.go({ name: 'chat', id })
  const top = () => N.getStack().at(-1)
  N.openOverlay({ name: 'browse', chatId: id, tab: 'recent' })
  N.openOverlay({ name: 'browse', chatId: id, tab: 'folder' })
  N.openOverlay({ name: 'browse', chatId: id, tab: 'folder', dir: 'Z:\\demo' })
  N.openOverlay({ name: 'browse', chatId: id, tab: 'folder', dir: 'Z:\\demo\\src' })
  check('opening folders and switching tabs add history steps, but only the newest Files screen is drawn', top().dir === 'Z:\\demo\\src' && N.getStack().length === 1)
  N.openOverlay({ name: 'file', chatId: id, path: 'Z:\\demo\\src\\a.ts' })
  check('a file opened from a folder is drawn over the newest Files screen only', N.getStack().map((l) => l.name).join() === 'browse,file' && N.getStack()[0].dir === 'Z:\\demo\\src')
  N.back()
  check('Back from a file returns to the folder it was opened from', top().name === 'browse' && top().dir === 'Z:\\demo\\src')
  N.back()
  check('Back goes up one folder', top().dir === 'Z:\\demo' && N.getView().name === 'chat')
  N.back()
  check('Back from the first folder goes to the Folder tab, not out of Files', top().tab === 'folder' && !top().dir && N.getView().name === 'chat')
  N.back()
  check('Back goes to the tab before', top().tab === 'recent' && top().name === 'browse')
  N.back()
  check('Back from the first Files screen leaves Files, to the chat', N.getOverlay() === null && N.getView().name === 'chat' && N.getStack().length === 0)
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
