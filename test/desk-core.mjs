import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)
const D = await core('desk')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const ids = (s) => s.tabs.map((t) => t.id).join(',')
const top = (s) => JSON.stringify(D.focusedView(s))
const A = '11111111-1111-4222-8333-444444444444'
const B = '22222222-1111-4222-8333-444444444444'
const C = '33333333-1111-4222-8333-444444444444'
const chat = (id) => ({ name: 'chat', id })

console.log('desk core: the layout a window gets')
check('auto is the PC layout from 1024 px, the phone below', D.layoutFor('auto', 1024) === 'desk' && D.layoutFor('auto', 1440) === 'desk' && D.layoutFor('auto', 1023) === 'phone' && D.layoutFor('auto', 390) === 'phone')
check('phone and desk hold whatever the width', D.layoutFor('phone', 2000) === 'phone' && D.layoutFor('desk', 390) === 'desk')

console.log('desk core: tabs')
let s = D.DESK_DEFAULT
check('with no tab, the middle is the list (empty)', top(s) === '{"name":"list"}' && !D.canBack(s) && s.focused === null)
s = D.openView(s, chat(A))
check('a chat opens a tab and focuses it', ids(s) === 'chat:' + A && s.focused === 'chat:' + A && top(s) === JSON.stringify(chat(A)))
s = D.openView(s, chat(B))
check('a second chat opens a second tab, after the focused one', ids(s) === 'chat:' + A + ',chat:' + B && s.focused === 'chat:' + B)
const again = D.openView(s, chat(B))
check('opening the focused chat again changes nothing', again === s)
s = D.openView(s, chat(A))
check('opening a chat that has a tab focuses that tab, no new one', ids(s) === 'chat:' + A + ',chat:' + B && s.focused === 'chat:' + A)
s = D.openView(s, { name: 'agent', chatId: A, ref: 'abc123' })
check('an agent\'s conversation gets its own tab, next to the focused one', ids(s) === ['chat:' + A, 'agent:' + A + '/abc123', 'chat:' + B].join(',') && s.focused === 'agent:' + A + '/abc123')
s = D.openView(s, { name: 'list' })
check('the list opens no tab', ids(s).split(',').length === 3)

console.log('desk core: other screens, and steps inside their tab')
s = D.focusTab(s, 'chat:' + B)
s = D.openView(s, { name: 'scheduled', chatId: B })
check('from a chat, another screen opens in a tab of its kind', s.focused === 'scheduled' && top(s) === JSON.stringify({ name: 'scheduled', chatId: B }) && !D.canBack(s))
s = D.openView(s, { name: 'settings' }, { fromShell: true })
check('from the icon strip, Settings opens its own tab', s.focused === 'settings' && ids(s).endsWith('scheduled,settings'))
s = D.openView(s, { name: 'accountsSettings' })
check('a screen opened from inside Settings is a step in that tab, with Back', s.focused === 'settings' && top(s) === '{"name":"accountsSettings"}' && D.canBack(s))
s = D.openView(s, { name: 'accountSettings', account: 'work' })
check('and a step further', D.focusedTab(s).stack.length === 3)
s = D.backIn(s)
check('Back goes one step back inside the tab', top(s) === '{"name":"accountsSettings"}' && s.focused === 'settings')
s = D.backIn(s)
check('back to the tab\'s first screen, which has no Back', top(s) === '{"name":"settings"}' && !D.canBack(s))
const shut = D.backIn(s)
check('Back from a tab\'s first screen closes the tab', !shut.tabs.some((t) => t.id === 'settings'))
s = D.openView(s, { name: 'accounts' }, { fromShell: true })
s = D.openView(s, { name: 'accountSettings', account: 'work' })
const drilled = s
s = D.focusTab(s, 'chat:' + A)
s = D.openView(s, { name: 'accounts' }, { fromShell: true })
check('the icon strip focuses an open tab as it is (its step kept)', s.focused === 'accounts' && top(s) === JSON.stringify({ name: 'accountSettings', account: 'work' }))
s = D.focusTab(s, 'chat:' + A)
s = D.openView(s, { name: 'accountSettings', account: 'work' })
check('an address already in a tab\'s history goes back to it there', s.focused === 'accounts' && D.focusedTab(s).stack.length === 2)
s = D.focusTab(s, 'chat:' + A)
s = D.openView(s, { name: 'accounts' })
check('from a chat, a screen of a tab that is open takes that tab back to it', s.focused === 'accounts' && D.focusedTab(s).stack.length === 1)
s = D.focusTab(drilled, 'chat:' + A)
s = D.openView(s, { name: 'apps' })
check('a screen not in the tab\'s history starts its kind\'s tab anew', s.focused === 'apps' && D.focusedTab(s).stack.length === 1)

console.log('desk core: replace (a new chat takes the place of New chat)')
let r = D.openView(D.DESK_DEFAULT, chat(A))
r = D.openView(r, { name: 'new' }, { fromShell: true })
r = D.openView(r, chat(C), { replace: true })
check('the chat started from New chat takes its tab\'s place', ids(r) === 'chat:' + A + ',chat:' + C && r.focused === 'chat:' + C)
r = D.openView(r, chat(B), { replace: true })
check('a chat that replaces a chat takes its place in the strip', ids(r) === 'chat:' + A + ',chat:' + B && r.focused === 'chat:' + B)
let r2 = D.openView(D.DESK_DEFAULT, { name: 'waiting' }, { fromShell: true })
r2 = D.openView(r2, { name: 'new' })
r2 = D.openView(r2, chat(A), { replace: true })
check('New chat opened inside a tab: the started chat replaces that step, in a tab of its own', ids(r2) === 'waiting,chat:' + A && r2.focused === 'chat:' + A &&
  JSON.stringify(r2.tabs[0].stack) === '[{"name":"waiting"}]')

console.log('desk core: closing tabs')
let c = D.DESK_DEFAULT
for (const id of [A, B, C]) c = D.openView(c, chat(id))
c = D.focusTab(c, 'chat:' + B)
c = D.closeTab(c, 'chat:' + B)
check('closing the focused tab focuses the next one', ids(c) === 'chat:' + A + ',chat:' + C && c.focused === 'chat:' + C)
c = D.closeTab(c, 'chat:' + C)
check('and the one before when it was the last', c.focused === 'chat:' + A)
const other = D.closeTab(D.openView(c, chat(B)), 'chat:' + A)
check('closing a tab that isn\'t focused leaves the focus', other.focused === 'chat:' + B && ids(other) === 'chat:' + B)
c = D.closeTab(c, 'chat:' + A)
check('closing the last tab leaves none focused: the empty middle', c.tabs.length === 0 && c.focused === null && top(c) === '{"name":"list"}')
check('closing or focusing a tab that is not there changes nothing', D.closeTab(c, 'x') === c && D.focusTab(c, 'x') === c)

console.log('desk core: sizes')
check('the sidebar width keeps within its limits', D.setSidebarWidth(s, 10).sidebarWidth === D.SIDEBAR.min && D.setSidebarWidth(s, 9999).sidebarWidth === D.SIDEBAR.max && D.setSidebarWidth(s, 333.4).sidebarWidth === 333)
check('and the panel height', D.setPanelHeight(s, 0).panelHeight === D.PANEL.min && D.setPanelHeight(s, 5000).panelHeight === D.PANEL.max)
check('collapsing and opening', D.setSidebarOpen(s, false).sidebarOpen === false && D.setPanelOpen(s, false).panelOpen === false && D.setPanelOpen(s, true) === s)

console.log('desk core: remembered on the device')
const mem = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) } }
const st = mem()
const store = D.createDesk(st)
let told = 0
const un = store.subscribe(() => told++)
store.update((x) => D.openView(x, chat(A)))
store.update((x) => D.openView(x, { name: 'settings' }, { fromShell: true }))
store.update((x) => D.openView(x, { name: 'accountsSettings' }))
store.update((x) => D.setSidebarWidth(D.setPanelOpen(x, false), 350))
store.update((x) => x)
check('each change is told once; no change, nothing told', told === 4)
un()
const back = D.createDesk(st).get()
check('a reload comes back to the same tabs, steps, focus and sizes', JSON.stringify(back) === JSON.stringify(store.get()) && back.focused === 'settings' && back.sidebarWidth === 350 && back.panelOpen === false)
check('it is saved under hub.desk', st.m.has('hub.desk'))
check('nothing saved, or no storage: the defaults', JSON.stringify(D.createDesk(mem()).get()) === JSON.stringify(D.DESK_DEFAULT) && JSON.stringify(D.createDesk(null).get()) === JSON.stringify(D.DESK_DEFAULT))
const broken = { getItem: () => { throw new Error('off') }, setItem: () => { throw new Error('off') } }
const bs = D.createDesk(broken)
bs.update((x) => D.openView(x, chat(A)))
check('storage that throws: still works, in memory', bs.get().focused === 'chat:' + A)
for (const bad of ['{', 'null', '[]', '"x"', '42', JSON.stringify({ tabs: 'no' })])
  check('damaged saved state ' + bad + ' gives the defaults', JSON.stringify(D.parseDesk(bad)) === JSON.stringify(D.DESK_DEFAULT))
const mixed = D.parseDesk(JSON.stringify({ sidebarOpen: 'yes', sidebarWidth: 'wide', panelHeight: 99999, panelOpen: false, focused: 'gone',
  tabs: [{ stack: [chat(A)] }, { stack: [{ name: 'chat' }] }, { stack: [] }, { stack: [{ name: 'evil', id: 'x' }] }, { stack: [chat(A)] },
    { stack: [{ name: 'settings' }, { name: 'list' }] }, { stack: [{ name: 'accounts' }, { name: 'accountSettings', account: 'work' }] }, null, 7,
    { stack: [{ name: 'agent', chatId: B, ref: 'r1' }] }] }))
check('damaged tabs and fields are dropped one by one, the good ones kept', ids(mixed) === 'chat:' + A + ',accounts,agent:' + B + '/r1' &&
  mixed.sidebarOpen === true && mixed.sidebarWidth === D.SIDEBAR.initial && mixed.panelHeight === D.PANEL.max && mixed.panelOpen === false)
check('a saved focus that is not a tab falls back to the first tab', mixed.focused === 'chat:' + A)
check('a tab\'s id comes from its first screen, not from what was saved', D.parseDesk(JSON.stringify({ tabs: [{ id: 'settings', stack: [chat(B)] }], focused: 'settings' })).tabs[0].id === 'chat:' + B)

console.log('desk core: the commands Claude ran')
const ev = [
  { kind: 'text', text: 'hi' },
  { kind: 'tool', id: 't1', name: 'Bash', text: 'List files', input: { command: '  ls -la  ' } },
  { kind: 'tool', id: 't2', name: 'Read', text: 'a.txt', input: { file_path: 'C:/a.txt' } },
  { kind: 'tool-result', id: 't1', ok: true, text: '\r\n\n  total 3\r\nfile' },
  { kind: 'tool', id: 't3', name: 'PowerShell', text: 'Get-Date' },
  { kind: 'tool', id: 't4', name: 'Bash', input: { command: 'npm test' } },
  { kind: 'tool-result', id: 't4', ok: false, text: 'Error: 1 failed' },
]
const cmds = D.commandsOf(ev)
check('only the shell tools, oldest first', cmds.map((c) => c.event.id).join() === 't1,t3,t4')
check('the command as given (trimmed), else the step\'s text', cmds[0].command === 'ls -la' && cmds[1].command === 'Get-Date')
check('each with how it ended, and the first line it printed', cmds[0].result.ok === true && cmds[0].preview === 'total 3' && cmds[2].result.ok === false && cmds[2].preview === 'Error: 1 failed')
check('one not finished has no result and no preview', !cmds[1].result && cmds[1].preview === '')
check('no events, no commands', D.commandsOf([]).length === 0)

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
