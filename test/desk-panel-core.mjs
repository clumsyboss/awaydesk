import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)
const D = await core('desk')
const P = await core('desk-panel')
const K = await core('desk-keys')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const mem = (init) => { const m = new Map(Object.entries(init || {})); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, v), m } }
const key = (code, extra) => Object.assign({ code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }, extra)
const A = '11111111-1111-4222-8333-444444444444'
const B = '22222222-1111-4222-8333-444444444444'
const C = '33333333-1111-4222-8333-444444444444'

console.log('panel core: the panel tab')
check('nothing saved: Commands', P.parsePanelTab(null) === 'commands' && P.parsePanelTab(undefined) === 'commands' && P.parsePanelTab('') === 'commands')
check('Scripts is read back', P.parsePanelTab('scripts') === 'scripts' && P.parsePanelTab('commands') === 'commands')
check('anything damaged is Commands', P.parsePanelTab('Scripts') === 'commands' && P.parsePanelTab('{"a":1}') === 'commands' && P.parsePanelTab('terminal') === 'commands')
{
  const st = mem()
  const t = P.createPanelTab(st)
  let n = 0
  t.subscribe(() => n++)
  check('a new store starts on Commands and saves nothing', t.get() === 'commands' && st.m.size === 0)
  t.set('scripts')
  check('choosing Scripts is kept, saved and announced', t.get() === 'scripts' && st.m.get(P.PANEL_TAB_KEY) === 'scripts' && n === 1)
  t.set('scripts')
  check('choosing the same again announces nothing', n === 1)
  const again = P.createPanelTab(st)
  check('a new store (a reload) comes back to Scripts', again.get() === 'scripts')
  const bad = P.createPanelTab(mem({ [P.PANEL_TAB_KEY]: '\u0000garbage' }))
  check('damaged saved state is Commands', bad.get() === 'commands')
  const throwing = { getItem() { throw new Error('off') }, setItem() { throw new Error('off') } }
  const off = P.createPanelTab(throwing)
  off.set('scripts')
  check('storage that throws still works, in memory', off.get() === 'scripts')
  const none = P.createPanelTab(null)
  none.set('scripts')
  check('no storage at all still works, in memory', none.get() === 'scripts')
}
check('the two tabs are Commands and Scripts', P.PANEL_TABS.map((x) => x.id).join() === 'commands,scripts')

console.log('panel core: the sidebar in a small window')
{
  const f = (wanted, w) => P.fitSidebar(wanted, w)
  check('wide window: the sidebar is as set', f(300, 1440).width === 300 && f(560, 1920).width === 560)
  check('1024 px with the sidebar at its widest: it gives way so the middle keeps its least', f(560, 1024).width === 1024 - P.ACTIVITY_BAR_WIDTH - P.SIDEBAR_LINE - P.MIDDLE_MIN && f(560, 1024).width < 560)
  check('the widest it may be shrinks with the window', f(560, 1100).max === 1100 - P.ACTIVITY_BAR_WIDTH - P.SIDEBAR_LINE - P.MIDDLE_MIN && f(560, 1024).max < f(560, 1100).max)
  check('a narrow set width is left alone when there is room', f(250, 1024).width === 250)
  check('never below the sidebar\'s own least, however small the window', f(300, 600).width === D.SIDEBAR.min && f(300, 600).max === D.SIDEBAR.min)
  check('never above its own most, however big the window', f(900, 4000).width === D.SIDEBAR.max && f(900, 4000).max === D.SIDEBAR.max)
  check('the middle keeps at least its least at 1024 px for any set width', [200, 300, 450, 560].every((w) => 1024 - P.ACTIVITY_BAR_WIDTH - P.SIDEBAR_LINE - f(w, 1024).width >= P.MIDDLE_MIN))
}

console.log('panel core: the shortcuts list')
check('every action has a title and keys, and one binding at least', K.SHORTCUTS.every((s) => s.title && s.keys.length && s.bindings.length))
check('every action is listed once', new Set(K.SHORTCUTS.map((s) => s.action)).size === K.SHORTCUTS.length)
{
  const seen = new Map()
  let clash = ''
  for (const s of K.SHORTCUTS) for (const b of s.bindings) { const k = b.code + b.alt + b.shift; if (seen.has(k)) clash = k; seen.set(k, s.action) }
  check('no key is bound twice', clash === '', clash)
}
check('all but the question mark need Alt (the browser owns Ctrl+W, Ctrl+T, Ctrl+N)', K.SHORTCUTS.flatMap((s) => s.bindings).filter((b) => !b.alt).length === 1)

console.log('panel core: which key does what')
const alt = (code) => K.matchShortcut(key(code, { altKey: true }))
check('Alt+B and Alt+J: the sidebar and the panel', alt('KeyB') === 'toggleSidebar' && alt('KeyJ') === 'togglePanel')
check('Alt+PageDown and Alt+. : next tab; Alt+PageUp and Alt+, : previous', alt('PageDown') === 'nextTab' && alt('Period') === 'nextTab' && alt('PageUp') === 'prevTab' && alt('Comma') === 'prevTab')
check('Alt+W, Alt+N, Alt+M: close the tab, new chat, the message box', alt('KeyW') === 'closeTab' && alt('KeyN') === 'newChat' && alt('KeyM') === 'focusMessage')
check('Alt+1 and Alt+2: the panel tabs', alt('Digit1') === 'panelCommands' && alt('Digit2') === 'panelScripts')
check('Alt+/ and a plain ? show the list', alt('Slash') === 'showShortcuts' && K.matchShortcut(key('Slash', { shiftKey: true })) === 'showShortcuts')
check('an unbound Alt key does nothing', alt('KeyZ') === null && alt('ArrowLeft') === null && alt('ArrowRight') === null)
check('the browser\'s own keys are left alone: Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+PageDown', ['KeyW', 'KeyT', 'KeyN', 'PageDown'].every((c) => K.matchShortcut(key(c, { ctrlKey: true })) === null))
check('Alt with Ctrl (AltGr on Windows) or the Windows key does nothing', K.matchShortcut(key('KeyB', { altKey: true, ctrlKey: true })) === null && K.matchShortcut(key('KeyB', { altKey: true, metaKey: true })) === null)
check('Alt with Shift is not Alt alone', K.matchShortcut(key('KeyB', { altKey: true, shiftKey: true })) === null)
check('a plain letter does nothing, typing or not', ['KeyB', 'KeyJ', 'KeyW', 'KeyN', 'KeyM', 'Digit1', 'Period'].every((c) => K.matchShortcut(key(c)) === null && K.matchShortcut(key(c), { typing: true }) === null))
check('while typing, an Alt key still works', K.matchShortcut(key('KeyM', { altKey: true }), { typing: true }) === 'focusMessage' && K.matchShortcut(key('KeyB', { altKey: true }), { typing: true }) === 'toggleSidebar')
check('while typing, the plain ? is a character, not a shortcut', K.matchShortcut(key('Slash', { shiftKey: true }), { typing: true }) === null && K.matchShortcut(key('Slash'), { typing: true }) === null)
check('with a dialog open, nothing fires', K.matchShortcut(key('KeyB', { altKey: true }), { modal: true }) === null && K.matchShortcut(key('Slash', { shiftKey: true }), { modal: true }) === null)

console.log('panel core: where the cursor is')
check('a text box, a text area, a menu to pick from and an editable part are typing', K.isTyping({ tagName: 'INPUT', type: 'text' }) && K.isTyping({ tagName: 'INPUT' }) && K.isTyping({ tagName: 'TEXTAREA' }) &&
  K.isTyping({ tagName: 'SELECT' }) && K.isTyping({ tagName: 'DIV', isContentEditable: true }) && K.isTyping({ tagName: 'INPUT', type: 'search' }) && K.isTyping({ tagName: 'INPUT', type: 'password' }))
check('a button, a checkbox, the page itself and nothing are not', !K.isTyping({ tagName: 'BUTTON' }) && !K.isTyping({ tagName: 'INPUT', type: 'checkbox' }) && !K.isTyping({ tagName: 'BODY' }) &&
  !K.isTyping(null) && !K.isTyping(undefined) && !K.isTyping({}) && !K.isTyping({ tagName: 'INPUT', type: 'radio' }))

console.log('panel core: stepping through and closing tabs')
{
  const chat = (id) => ({ name: 'chat', id })
  let s = D.DESK_DEFAULT
  check('no tabs: stepping and closing change nothing', K.stepTab(s, 1) === s && K.stepTab(s, -1) === s && K.closeFocused(s) === s)
  s = D.openView(s, chat(A))
  check('one tab: stepping changes nothing', K.stepTab(s, 1) === s && K.stepTab(s, -1) === s)
  s = D.openView(D.openView(s, chat(B)), chat(C))
  const ids = s.tabs.map((t) => t.id)
  check('three tabs, the last focused', ids.length === 3 && s.focused === ids[2])
  let n = K.stepTab(s, 1)
  check('next from the last wraps round to the first', n.focused === ids[0])
  n = K.stepTab(n, 1)
  check('next goes one along', n.focused === ids[1])
  n = K.stepTab(n, -1)
  check('previous goes one back', n.focused === ids[0])
  n = K.stepTab(n, -1)
  check('previous from the first wraps round to the last', n.focused === ids[2])
  check('stepping keeps the tabs as they are', n.tabs === s.tabs)
  const closed = K.closeFocused(s)
  check('closing takes the focused tab out and focuses its neighbour', closed.tabs.length === 2 && !closed.tabs.some((t) => t.id === ids[2]) && closed.focused === ids[1])
  const mid = K.closeFocused(K.stepTab(K.stepTab(s, 1), 1))
  check('closing a middle tab focuses the next one', mid.tabs.length === 2 && mid.focused === ids[2])
  const lost = { ...s, focused: null }
  check('with no tab focused, closing changes nothing, and stepping starts at the first', K.closeFocused(lost) === lost && K.stepTab(lost, 1).focused === ids[1])
}

console.log('panel core: other keyboards (review B, N3)')
{
  const k = (code, key, extra) => Object.assign({ code, key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }, extra)
  const m = (e, o) => K.matchShortcut(e, o)
  check('on a German keyboard the real ? (Shift and the key marked ß) shows the list', m(k('Minus', '?', { shiftKey: true })) === 'showShortcuts')
  check('on a German keyboard Shift and the key at the US slash place (an underscore) does not', m(k('Slash', '_', { shiftKey: true })) === null)
  check('on a French keyboard the ? (Shift and the comma key) shows the list', m(k('KeyM', '?', { shiftKey: true })) === 'showShortcuts' && m(k('Comma', '?', { shiftKey: true })) === 'showShortcuts')
  check('the ? is still a character while typing, and Alt+? is not it', m(k('Slash', '?', { shiftKey: true }), { typing: true }) === null && m(k('Slash', '?', { shiftKey: true, altKey: true })) === null)
  check('on a French keyboard Alt+W means the key marked W, wherever it is', m(k('KeyZ', 'w', { altKey: true })) === 'closeTab' && m(k('KeyW', 'z', { altKey: true })) === null)
  check('a capital letter (Caps Lock) is the same letter', m(k('KeyB', 'B', { altKey: true })) === 'toggleSidebar')
  check('on a Russian keyboard a letter is matched by its place', m(k('KeyB', 'и', { altKey: true })) === 'toggleSidebar')
  check('digits and signs are matched by place: Alt+1 on a French keyboard (the key types &)', m(k('Digit1', '&', { altKey: true })) === 'panelCommands' && m(k('Period', ':', { altKey: true })) === 'nextTab')
  check('on a Mac, in a field, Option+B that typed a sign is left to type it', m(k('KeyB', '∫', { altKey: true }), { typing: true, mac: true }) === null && m(k('KeyN', 'Dead', { altKey: true }), { typing: true, mac: true }) === null && m(k('Digit1', '¡', { altKey: true }), { typing: true, mac: true }) === null)
  check('on a Mac, outside a field, Option+B is the shortcut', m(k('KeyB', '∫', { altKey: true }), { typing: false, mac: true }) === 'toggleSidebar')
  check('on a Mac, Option+PageDown types nothing, so it works in a field', m(k('PageDown', 'PageDown', { altKey: true }), { typing: true, mac: true }) === 'nextTab')
  check('off a Mac, in a field, an Alt key still works', m(k('KeyB', 'b', { altKey: true }), { typing: true, mac: false }) === 'toggleSidebar' && m(k('KeyB', 'b', { altKey: true }), { typing: true }) === 'toggleSidebar')
  check('Alt with Ctrl (AltGr) still does nothing, whatever it typed', m(k('KeyB', 'b', { altKey: true, ctrlKey: true })) === null && m(k('KeyQ', '@', { altKey: true, ctrlKey: true })) === null)
  check('which platform is a Mac', K.isMacPlatform('MacIntel') && K.isMacPlatform('macOS') && K.isMacPlatform('iPad') && !K.isMacPlatform('Win32') && !K.isMacPlatform('Linux x86_64') && !K.isMacPlatform(undefined))
  const sc = (a) => K.SHORTCUTS.find((s) => s.action === a)
  check('the list on Windows: Alt, the usual names', K.keysShown(sc('toggleSidebar')).join() === 'Alt+B' && K.keysShown(sc('nextTab')).join() === 'Alt+PageDown,Alt+.' && K.keysShown(sc('panelScripts')).join() === 'Alt+2' && K.keysShown(sc('showShortcuts')).join() === 'Alt+/,?')
  check('the list on a Mac says Option', K.keysShown(sc('toggleSidebar'), { mac: true }).join() === 'Option+B' && K.keysShown(sc('prevTab'), { mac: true }).join() === 'Option+PageUp,Option+,')
  const german = { get: (c) => ({ Slash: '-', Period: '.', Comma: ',', Digit1: '1', KeyW: 'w' })[c] }
  const french = { get: (c) => ({ Slash: ':', Period: ';', Comma: ',', Digit1: '&', KeyW: 'z' })[c] }
  check('the list says what the keys type here: Alt+/ is Alt+- on a German keyboard, Alt+1 is Alt+& on a French one', K.keysShown(sc('showShortcuts'), { layout: german }).join() === 'Alt+-,?' && K.keysShown(sc('panelCommands'), { layout: french }).join() === 'Alt+&' && K.keysShown(sc('nextTab'), { layout: french }).join() === 'Alt+PageDown,Alt+;')
  check('a letter in the list is the letter, as it is matched by what it types', K.keysShown(sc('closeTab'), { layout: french }).join() === 'Alt+W')
}

console.log('panel core: the Commands panel keeps its rows (review half A, SHOULD 3)')
{
  const SC = await core('commands-stable')
  const tool = (id, command) => ({ kind: 'tool', id, name: 'Bash', input: { command }, text: command })
  const res = (id, text) => ({ kind: 'tool-result', id, ok: true, text })
  const events = []
  for (let i = 0; i < 2000; i++) events.push(tool('t' + i, 'echo ' + i), res('t' + i, 'out ' + i))
  const cache = new WeakMap()
  const first = SC.stableCommands(cache, D.commandsOf(events))
  check('2,000 steps make 2,000 commands', first.length === 2000)
  const more = [...events, tool('t2000', 'echo 2000')]
  const second = SC.stableCommands(cache, D.commandsOf(more))
  let same = 0
  for (let i = 0; i < 2000; i++) if (second[i] === first[i]) same++
  check('a new step: the 2,000 rows already there are the very same objects, so none is redrawn', second.length === 2001 && same === 2000, String(same))
  check('commandsOf on its own builds them all anew (why the cache is needed)', D.commandsOf(more)[0] !== first[0])
  const third = SC.stableCommands(cache, D.commandsOf([...more, res('t2000', 'done')]))
  check('the result of the last step arrives: that row alone changes', third[2000] !== second[2000] && third[2000].result?.text === 'done' && third.slice(0, 2000).every((c, i) => c === first[i]))
  const edited = SC.stableCommands(cache, D.commandsOf(events.map((e) => (e.id === 't5' && e.kind === 'tool' ? { ...e } : e))))
  check('a step whose event is a new object (the chat was loaded again) is a new row, the rest are kept', edited[5] !== first[5] && edited[5].command === first[5].command && edited[6] === first[6])
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
