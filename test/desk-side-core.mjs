import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)

const pushed = []
globalThis.location = { hash: '', pathname: '/' }
globalThis.history = {
  state: null,
  replaceState(state, _t, url) { this.state = state; if (url !== undefined) location.hash = String(url).replace(/^[^#]*/, '') },
  pushState(state, _t, url) { this.state = state; pushed.push(url); location.hash = String(url).replace(/^[^#]*/, '') },
  back() {},
}
globalThis.window = { addEventListener() {} }

const D = await core('desk')
const { navigation } = await core('navigation')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const A = '11111111-1111-4222-8333-444444444444'
const B = '22222222-1111-4222-8333-444444444444'
const file = (p, line) => ({ name: 'file', chatId: A, path: p, line })
const diff = (p) => ({ name: 'diff', chatId: A, root: 'C:\\code\\shop', path: p })
const viewer = (src, title) => ({ name: 'viewer', spec: { index: 0, title, items: [{ kind: 'image', src, label: title }] } })
const ids = (s) => s.items.map((i) => i.id).join(',')
const memory = () => {
  const m = new Map()
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }
}

console.log('desk side core: the sidebars')
let d = D.DESK_DEFAULT
check('the sidebar starts on the chats', d.activity === 'chats' && d.sidebarOpen)
d = D.toggleActivity(d, 'files')
check('an icon shows its sidebar', d.activity === 'files' && d.sidebarOpen)
d = D.toggleActivity(d, 'files')
check('the same icon again hides the sidebar, keeping what it showed', !d.sidebarOpen && d.activity === 'files')
d = D.toggleActivity(d, 'search')
check('another icon opens the sidebar on its own', d.sidebarOpen && d.activity === 'search')
check('showActivity opens it and leaves it open when it already shows', D.showActivity(D.setSidebarOpen(d, false), 'changes').activity === 'changes' &&
  D.showActivity(d, 'search') === d)
check('the sidebar showing is remembered; an unknown one is the chats', D.parseDesk(JSON.stringify({ activity: 'changes' })).activity === 'changes' &&
  D.parseDesk(JSON.stringify({ activity: 'terminal' })).activity === 'chats' && D.parseDesk(JSON.stringify({ activity: 5 })).activity === 'chats')

console.log('desk side core: the side pane')
let s = D.SIDE_DEFAULT
check('the pane starts empty, shown, at its first width', s.items.length === 0 && s.focused === null && s.open && s.width === D.SIDE.initial)
s = D.openSide(s, file('C:\\code\\shop\\a.ts'))
check('a file opens as a side tab and is focused', s.items.length === 1 && s.focused === D.sideIdOf(file('C:\\code\\shop\\a.ts')) && D.focusedSide(s).layer.path.endsWith('a.ts'))
s = D.openSide(s, file('C:\\code\\shop\\b.ts'))
check('a second file is a second side tab, after the focused one', s.items.length === 2 && D.focusedSide(s).layer.path.endsWith('b.ts'))
const idA = D.sideIdOf(file('C:\\code\\shop\\a.ts'))
s = D.openSide(s, file('C:\\code\\shop\\a.ts', 40))
check('opening the same file again focuses it and takes the line asked for', s.items.length === 2 && s.focused === idA && D.focusedSide(s).layer.line === 40)
s = D.openSide(s, diff('src/login.tsx'))
check('a diff has a tab of its own, apart from the file', s.items.length === 3 && D.focusedSide(s).layer.name === 'diff' && ids(s).split(',')[1].startsWith('diff:'))
check('a file of another chat is another tab', D.openSide(s, { ...file('C:\\code\\shop\\a.ts'), chatId: B }).items.length === 4)
const pic = viewer('/file?chat=x&path=p.png', 'p.png')
s = D.openSide(s, pic)
check('the viewer opens beside too; the same pictures again are the same tab', s.items.length === 4 && D.openSide(s, viewer('/file?chat=x&path=p.png', 'p.png')).items.length === 4 &&
  D.openSide(s, viewer('/file?chat=x&path=q.png', 'q.png')).items.length === 5)
const before = s.items.length
s = D.openSide(D.focusSide(s, D.sideIdOf(file('C:\\code\\shop\\b.ts'))), viewer('/file?chat=x&path=b.png', 'b'), { replace: true })
check('replace takes the focused one\'s place (a file that is a picture becomes the viewer)', s.items.length === before && !s.items.some((i) => i.id === D.sideIdOf(file('C:\\code\\shop\\b.ts'))) && D.focusedSide(s).layer.name === 'viewer')
let t = D.closeSide(s, s.focused)
check('closing the focused one focuses its neighbour', t.items.length === before - 1 && !!t.focused && t.items.some((i) => i.id === t.focused))
check('closing one that is not focused keeps the focus', D.closeSide(s, idA).focused === s.focused)
check('closing one that is not there changes nothing', D.closeSide(s, 'nope') === s)
t = s
for (const i of [...s.items]) t = D.closeSide(t, i.id)
check('closing them all leaves the pane empty', t.items.length === 0 && t.focused === null)
t = D.setSideOpen(s, false)
check('folding keeps the items; opening something shows the pane again', !t.open && t.items.length === s.items.length && D.openSide(t, file('C:\\x.ts')).open && D.setSideOpen(t, false) === t)
check('the width stays between its limits', D.setSideWidth(s, 10).width === D.SIDE.min && D.setSideWidth(s, 99999).width === D.SIDE.max && D.setSideWidth(s, 600.4).width === 600)
t = D.SIDE_DEFAULT
for (let i = 0; i < 25; i++) t = D.openSide(t, file('C:\\f' + i + '.ts'))
check('at most 20 open; the oldest goes', t.items.length === 20 && !t.items.some((i) => i.layer.path === 'C:\\f0.ts') && D.focusedSide(t).layer.path === 'C:\\f24.ts')

console.log('desk side core: the Files sidebar\'s place')
t = D.setBrowse(D.SIDE_DEFAULT, { chatId: A, tab: 'recent' })
check('it starts on the folder; where it was left is kept per chat', D.browseFor(D.SIDE_DEFAULT, A).tab === 'folder' && D.browseFor(t, A).tab === 'recent' && D.browseFor(t, B).tab === 'folder')

console.log('desk side core: remembered')
const saved = JSON.parse(D.sideToSave(s))
check('the viewer is not written down, files and diffs are', saved.items.every((i) => i.layer.name !== 'viewer') && saved.items.length === s.items.filter((i) => i.layer.name !== 'viewer').length && saved.focused === null)
let back = D.parseSide(D.sideToSave(D.focusSide(s, idA)))
check('files and diffs come back after a reload, the focused one too', back.items.length === saved.items.length && back.focused === idA && back.width === s.width && back.open === s.open)
check('nothing saved, or nonsense: the default', D.parseSide(null) === D.SIDE_DEFAULT && D.parseSide('{') === D.SIDE_DEFAULT && D.parseSide('[1]') === D.SIDE_DEFAULT && D.parseSide('"x"') === D.SIDE_DEFAULT)
back = D.parseSide(JSON.stringify({ items: [{ layer: { name: 'file', chatId: A, path: 'C:\\a.ts', line: -3 } }, { layer: { name: 'file', chatId: A } }, { layer: { name: 'diff', chatId: A, root: 'r', path: 'p' } },
  { layer: { name: 'viewer', spec: {} } }, { layer: { name: 'file', chatId: A, path: 'C:\\a.ts' } }, 'x', null, { layer: { name: 'file', chatId: A, path: 'x'.repeat(400) } }], focused: 'gone', open: 'no', width: 'wide',
  browse: { chatId: A, tab: 'changes' } }))
check('damaged items are dropped, doubles too, ids worked out again, a bad line ignored', back.items.length === 2 && back.items[0].id === D.sideIdOf(file('C:\\a.ts')) && back.items[0].layer.line === undefined)
check('a focus that is not there is the last item; bad open, width and place take their defaults', back.focused === back.items[1].id && back.open === true && back.width === D.SIDE.initial && back.browse === null)
check('a width outside the limits is brought inside', D.parseSide(JSON.stringify({ width: 5 })).width === D.SIDE.min)
const mem = memory()
const store = D.createSide(mem)
store.update((x) => D.openSide(x, file('C:\\a.ts')))
check('the store writes it down under its own key and reads it back', mem.m.has(D.SIDE_KEY) && D.createSide(mem).get().items.length === 1)
check('a store with storage that throws still works', (() => { const bad = { getItem() { throw new Error('off') }, setItem() { throw new Error('off') } }; const x = D.createSide(bad); x.update((y) => D.openSide(y, file('C:\\a.ts'))); return x.get().items.length === 1 })())

console.log('desk side core: navigation')
navigation.go({ name: 'chat', id: A })
const p0 = pushed.length
navigation.openOverlay(file('C:\\a.ts'))
check('on the phone a file is a layer in the history, as before', navigation.getOverlay()?.name === 'file' && pushed.length === p0 + 1)
const deskStore = D.createDesk(null)
const sideStore = D.createSide(null)
navigation.setDesk(deskStore)
navigation.setSide(sideStore)
check('a layer open when the PC layout comes on moves into the pane', navigation.getOverlay() === null && sideStore.get().items.length === 1 && !location.hash.includes('&v='))
const n = pushed.length
navigation.openOverlay(file('C:\\b.ts', 12))
check('in the PC layout a file opens in the pane, adds no history and leaves the chat showing', navigation.getOverlay() === null && pushed.length === n &&
  D.focusedSide(sideStore.get()).layer.line === 12 && navigation.getView().name === 'chat')
navigation.openOverlay(diff('src/x.ts'))
navigation.openOverlay(viewer('/p.png', 'p'))
check('a diff and the viewer too', sideStore.get().items.length === 4 && D.focusedSide(sideStore.get()).layer.name === 'viewer' && navigation.getOverlay() === null)
navigation.openOverlay(viewer('/q.png', 'q'), { replace: true })
check('replace in the pane takes the focused one\'s place', sideStore.get().items.length === 4 && D.focusedSide(sideStore.get()).layer.spec.title === 'q')
navigation.openOverlay({ name: 'browse', chatId: A, tab: 'folder', dir: 'C:\\code\\shop\\src' })
check('a chat\'s Files open in the Files sidebar, at the folder asked for', deskStore.get().activity === 'files' && deskStore.get().sidebarOpen &&
  sideStore.get().browse?.dir === 'C:\\code\\shop\\src' && navigation.getOverlay() === null && pushed.length === n)
navigation.openOverlay({ name: 'browse', chatId: A, tab: 'changes' })
check('and its Changes in the Changes sidebar', deskStore.get().activity === 'changes' && sideStore.get().browse?.dir === 'C:\\code\\shop\\src')
navigation.openOverlay({ name: 'files', chatId: A, file: null })
check('the changed-files list of a chat opens beside it too, with nothing added to the history', navigation.getOverlay() === null && pushed.length === n &&
  D.focusedSide(sideStore.get())?.layer.name === 'files')
navigation.setSide(null)
navigation.setDesk(null)
navigation.openOverlay(file('C:\\c.ts'))
check('back on the phone layout, a file is a layer again', navigation.getOverlay()?.name === 'file' && sideStore.get().items.length === 5)

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
