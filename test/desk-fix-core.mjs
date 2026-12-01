import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)

const pushed = []
const listeners = {}
globalThis.location = { hash: '', pathname: '/' }
globalThis.history = {
  state: null,
  replaceState(state, _t, url) { this.state = state; if (url !== undefined) location.hash = String(url).replace(/^[^#]*/, '') },
  pushState(state, _t, url) { this.state = state; pushed.push(url); location.hash = String(url).replace(/^[^#]*/, '') },
  back() {},
}
globalThis.window = { addEventListener(type, f) { (listeners[type] ??= []).push(f) } }
const pop = (state, hash) => { history.state = state; location.hash = hash; for (const f of listeners.popstate ?? []) f({ state }) }

const D = await core('desk')
const { navigation, layerOf } = await core('navigation')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const A = 'c:11111111-1111-4222-8333-444444444444'
const B = 'c:22222222-1111-4222-8333-444444444444'
const chat = (id) => ({ name: 'chat', id })
const ids = (s) => s.tabs.map((t) => t.id).join(',')
const files = (chatId, file = null) => ({ name: 'files', chatId, file })

let deskStore = D.createDesk(null)
let sideStore = D.createSide(null)
console.log('desk fix core: a chat\'s changed files')
try {
  check('an address names the changed files of its own chat', JSON.stringify(layerOf('#s=' + A + '&v=1&o=files&f=a.ts')) === JSON.stringify(files(A, 'a.ts')))
  check('an address with the changed files over a screen that is no chat is none', layerOf('#settings&v=1&o=files') === null)
  check('they are a side layer, one item per chat whichever file is open in it', D.isSideLayer(files(A)) && D.sideIdOf(files(A)) === D.sideIdOf(files(A, 'x.ts')) && D.sideIdOf(files(A)) !== D.sideIdOf(files(B)))
  let s = D.openSide(D.SIDE_DEFAULT, files(A))
  s = D.openSide(s, files(A, 'x.ts'))
  check('opening a file of them changes the same item', s.items.length === 1 && s.items[0].layer.file === 'x.ts')
  s = D.openSide(s, { name: 'file', chatId: A, path: 'C:\\a.ts' })
  check('they are not saved (read from the chat showing, like the viewer)', !D.sideToSave(s).includes('"files"') && D.parseSide(D.sideToSave(s)).items.length === 1)
  const kept = D.closeFilesOfOthers(s, A)
  const gone = D.closeFilesOfOthers(s, B)
  check('another chat focused: they close, the rest stays', kept === s && gone.items.length === 1 && gone.items[0].layer.name === 'file' && gone.focused === gone.items[0].id)
  check('no chat focused: they close too', D.closeFilesOfOthers(s, '').items.every((i) => i.layer.name !== 'files'))
} catch (e) {
  check('this part ran to its end', false, e.message)
}

console.log('desk fix core: no layer over the PC layout')
try {
  navigation.go(chat(A))
  navigation.openOverlay(files(A))
  navigation.openOverlay(files(A, 'a.ts'))
  check('on the phone the changed files are layers in the history, as before', navigation.getOverlay()?.name === 'files' && pushed.length === 3)
  deskStore = D.createDesk(null)
  sideStore = D.createSide(null)
  navigation.setDesk(deskStore)
  navigation.setSide(sideStore)
  check('the PC layout on: the open one moves beside the chat', navigation.getOverlay() === null && D.focusedSide(sideStore.get())?.layer.file === 'a.ts')
  pop({ depth: 2, overlay: true }, '#s=' + A + '&v=2&o=files')
  check('Back to the phone\'s layer under it: beside the chat too, never over the window', navigation.getOverlay() === null && D.focusedSide(sideStore.get())?.layer.file === null &&
    navigation.getView().name === 'chat')
  const n = pushed.length
  navigation.openOverlay(files(A))
  check('opened in the PC layout: beside the chat, nothing added to the history', navigation.getOverlay() === null && pushed.length === n && sideStore.get().items.length === 1)
  navigation.openOverlay({ name: 'browse', chatId: A, tab: 'folder' })
  navigation.openOverlay({ name: 'viewer', spec: { index: 0, items: [{ kind: 'image', src: '/p.png', label: 'p' }] } })
  check('Files and the viewer neither', navigation.getOverlay() === null && pushed.length === n)
  navigation.go(chat(B))
  check('another chat\'s tab focused: the first chat\'s changed files close', !sideStore.get().items.some((i) => i.layer.name === 'files'))
  navigation.openOverlay(files(B))
  deskStore.update((st) => D.focusTab(st, 'chat:' + A))
  check('and the same when the focus moves by the tab strip or the keyboard', !sideStore.get().items.some((i) => i.layer.name === 'files'))
} catch (e) {
  check('this part ran to its end', false, e.message)
}

console.log('desk fix core: a started chat lands where it was asked')
try {
  navigation.go({ name: 'new' })
  const asked = navigation.askedFrom()
  check('a start is asked from the focused tab', asked === 'new')
  deskStore.update((st) => D.focusTab(st, 'chat:' + A))
  const before = ids(deskStore.get())
  navigation.started('c:33333333-1111-4222-8333-444444444444', asked)
  let after = ids(deskStore.get())
  check('started after another tab was clicked: it takes the New chat tab\'s place, the tab clicked stays focused',
    after === before.replace('new', 'chat:c:33333333-1111-4222-8333-444444444444') && deskStore.get().focused === 'chat:' + A, before + ' -> ' + after)
  navigation.started('c:44444444-1111-4222-8333-444444444444', 'chat:c:99999999-1111-4222-8333-444444444444')
  after = ids(deskStore.get())
  check('the tab it was asked from closed meanwhile: a tab of its own, nothing replaced', after.split(',').length === before.split(',').length + 1 && after.includes('chat:' + A) &&
    deskStore.get().focused === 'chat:c:44444444-1111-4222-8333-444444444444')
  deskStore.update((st) => D.focusTab(st, 'chat:' + A))
  navigation.started('c:55555555-1111-4222-8333-444444444444', 'chat:' + A)
  check('still on the tab it was asked from: in its place, focused (as before)', !ids(deskStore.get()).includes('chat:' + A) && deskStore.get().focused === 'chat:c:55555555-1111-4222-8333-444444444444')
  let d = D.openView(D.DESK_DEFAULT, chat(A))
  d = D.openView(d, chat(B))
  check('openView with no asking tab is as before', JSON.stringify(D.openView(d, chat('c:x'), { replace: true })) === JSON.stringify(D.openView(d, chat('c:x'), { replace: true, from: null })))
} catch (e) {
  check('this part ran to its end', false, e.message)
}

console.log('desk fix core: too many tabs')
try {
  const store = D.createDesk(null)
  const id = (i) => 'c:' + String(i).padStart(8, '0') + '-1111-4222-8333-444444444444'
  for (let i = 0; i < 30; i++) store.update((st) => D.openView(st, chat(id(i))))
  store.update((st) => D.focusTab(st, 'chat:' + id(0)))
  store.update((st) => D.focusTab(st, 'chat:' + id(29)))
  store.update((st) => D.openView(st, chat(id(30))))
  const left = ids(store.get())
  check('the 31st tab closes the one least recently focused, not the leftmost', left.split(',').length === 30 && left.includes('chat:' + id(0)) && !left.includes('chat:' + id(1)) && left.includes('chat:' + id(30)), left.slice(0, 120))
  check('the focused tab is never the one closed', D.openView({ ...D.DESK_DEFAULT, tabs: Array.from({ length: 30 }, (_, i) => ({ id: 'chat:' + id(i), stack: [chat(id(i))] })), focused: 'chat:' + id(0) }, chat(id(40))).tabs.some((t) => t.id === 'chat:' + id(0)))
  check('when each tab was last focused is kept on the device', D.parseDesk(JSON.stringify(store.get())).tabs.find((t) => t.id === 'chat:' + id(0))?.seen > 0 &&
    D.parseDesk(JSON.stringify({ tabs: [{ stack: [chat(A)], seen: 'x' }] })).tabs[0].seen === undefined)
} catch (e) {
  check('this part ran to its end', false, e.message)
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
