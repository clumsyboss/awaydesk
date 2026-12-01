import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)

const listeners = {}
const entries = [{ state: { depth: 0 }, hash: '' }]
let at = 0
globalThis.location = { hash: '', pathname: '/' }
const sync = () => { location.hash = entries[at].hash }
globalThis.history = {
  get state() { return entries[at].state },
  replaceState(state, _t, url) { entries[at] = { state, hash: url === undefined ? entries[at].hash : String(url).replace(/^[^#]*/, '') }; sync() },
  pushState(state, _t, url) { entries.splice(at + 1); entries.push({ state, hash: String(url).replace(/^[^#]*/, '') }); at++; sync() },
  back() { this.go(-1) },
  go(n) { at = Math.max(0, Math.min(entries.length - 1, at + n)); sync(); listeners.popstate?.({ state: entries[at].state }) },
}
globalThis.window = { addEventListener(type, fn) { listeners[type] = fn } }
const userAgent = (ua, touch) => Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ua, maxTouchPoints: touch }, configurable: true })
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'
userAgent(ANDROID, 5)

const M = await core('motion')
const { navigation } = await core('navigation')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const A = '11111111-1111-4222-8333-444444444444'
const B = '22222222-1111-4222-8333-444444444444'
const kind = () => navigation.getMove().kind

console.log('motion core: the direction of a step through the history')
check('a shallower entry is back, a deeper one forward, the same depth a replace', M.popMove(3, 2) === 'back' && M.popMove(1, 2) === 'forward' && M.popMove(2, 2) === 'replace')
check('several steps at once still go the way they went', M.popMove(5, 1) === 'back' && M.popMove(0, 4) === 'forward')

console.log("motion core: the browser's own swipe animation")
check('an iPhone and an iPad are told from the user agent', M.isIos(IPHONE, 5) && M.isIos('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', 5) && !M.isIos(ANDROID, 5))
check('an iPad that says it is a Mac is told by its touch screen, a real Mac is not', M.isIos(IPAD_AS_MAC, 5) && !M.isIos(IPAD_AS_MAC, 0))
check("on iOS a step the app did not take is the browser's swipe: ours stays quiet", M.browserAnimates({ ios: true, appStepped: false }))
check("on iOS the app's own Back button is not animated by the browser: ours plays", !M.browserAnimates({ ios: true, appStepped: true }))
check('elsewhere ours plays for any step', !M.browserAnimates({ ios: false, appStepped: false }) && !M.browserAnimates({ ios: false, appStepped: true }))
check('a browser that says it drew a transition of its own always wins', M.browserAnimates({ ios: false, appStepped: true, uaTransition: true }))

console.log('motion core: reading a CSS time')
check('milliseconds and seconds', M.msOf('220ms', 1) === 220 && M.msOf(' 0.2s ', 1) === 200 && M.msOf('150', 1) === 150 && M.msOf('0.01ms', 1) === 0.01)
check('anything else is the fallback', M.msOf('', 7) === 7 && M.msOf('fast', 7) === 7 && M.msOf('-5ms', 7) === 7 && M.msOf('calc(1ms)', 7) === 7)

console.log('motion core: navigation names the move')
check('nothing has moved at the start', kind() === 'none' && navigation.getMove().id === 0)
navigation.go({ name: 'chat', id: A })
check('a new screen is forward', kind() === 'forward' && navigation.getMove().id === 1)
const first = navigation.getMove()
navigation.go({ name: 'chat', id: A })
check('going to the screen already showing is no move', navigation.getMove() === first)
navigation.go({ name: 'chat', id: B }, { replace: true })
check("a screen taking another's place is a replace", kind() === 'replace' && navigation.getMove().id === 2)
navigation.go({ name: 'settings' })
navigation.back()
check("Back from the phone's own button is back", kind() === 'back' && navigation.getView().name === 'chat', kind())
history.go(1)
check("the browser's forward is forward", kind() === 'forward' && navigation.getView().name === 'settings')
history.go(-1)
check("the browser's back is back", kind() === 'back')
const idBefore = navigation.getMove().id
navigation.openOverlay({ name: 'files', file: null })
check('a layer opening is not a screen move', navigation.getMove().id === idBefore)
history.back()
check('a layer closing is not a screen move either', navigation.getMove().id === idBefore)

console.log('motion core: the browser animates the step itself')
userAgent(IPHONE, 5)
navigation.go({ name: 'settings' })
const before = navigation.getMove().id
history.go(-1)
check('on iOS a swipe back changes the screen with no move of ours', navigation.getView().name === 'chat' && kind() === 'none', kind())
check('and it is a new change that says so', navigation.getMove().id === before + 1)
navigation.go({ name: 'settings' })
navigation.back()
check("the app's own Back on iOS still plays", kind() === 'back' && navigation.getView().name === 'chat')
userAgent(ANDROID, 5)

console.log('motion core: the PC layout does not slide')
const deskStore = { get: () => ({ tabs: [], focused: null }), update() {}, subscribe: () => () => {} }
navigation.setDesk(deskStore)
const idDesk = navigation.getMove().id
navigation.go({ name: 'settings' })
check('screens open as tabs with no move', navigation.getMove().id === idDesk)
navigation.setDesk(null)

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
