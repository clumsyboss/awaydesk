import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)
const { folderPinnedAccount, newChatAccount, pickableAccount, startAccountLabel, liveAccountLabel, PIN_WHY_TEXT, pinFixText } = await core('accounts')
const { confirmations } = await core('confirmations')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const accounts = {
  live: { name: 'Home', label: 'Home account' },
  others: [{ name: 'Work', label: 'Work account' }],
  needPinning: [{ name: 'Side', label: 'Side', why: 'ending' }, { name: 'Old', label: 'Old', why: 'ended' }, { name: 'Plain', label: 'Plain', why: 'none' }],
}
const view = (name, pins) => ({ name, pins })
const views = [view('Home', ['c:\\code\\home']), view('Work', ['C:\\Code\\Shop', 'C:\\Code\\Shop\\deep']), view('Side', ['d:\\side']), view('Plain', ['/home/me/proj'])]

console.log('core: which account a new chat starts on')
check('a folder is pinned to the account whose pinned folder holds it, case and slashes aside', folderPinnedAccount('c:/code/shop/', views) === 'Work' &&
  folderPinnedAccount('C:\\code\\SHOP\\src', views) === 'Work' && folderPinnedAccount('c:\\code\\shopping', views) === null && folderPinnedAccount('e:\\none', views) === null)
check('on a path with no drive letter, case counts', folderPinnedAccount('/home/me/proj/x', views) === 'Plain' && folderPinnedAccount('/home/ME/proj', views) === null)
const deepViews = [view('Home', ['c:\\code']), view('Work', ['c:\\code\\shop'])]
check('the deepest pinned folder wins', folderPinnedAccount('c:\\code\\shop\\a', deepViews) === 'Work' && folderPinnedAccount('c:\\code\\other', deepViews) === 'Home')
check('only an account chats can start on is pickable', pickableAccount(accounts, 'Work') === 'Work' && pickableAccount(accounts, 'Side') === '' &&
  pickableAccount(accounts, 'Gone') === '' && pickableAccount(accounts, 'Home') === '' && pickableAccount(accounts, '') === '')
const pick = (o) => newChatAccount(Object.assign({ picked: null, remembered: '', folder: 'e:\\none', accounts, views }, o))
check('last time\'s account is kept while it can still take a chat', pick({ remembered: 'Work' }) === 'Work')
check('a remembered account that is now greyed is dropped, so the live account shows and is sent', pick({ remembered: 'Side' }) === '' &&
  startAccountLabel(accounts, pick({ remembered: 'Side' })) === 'Home account (live)')
check('and so is one that is gone, or when there are no others to pick from', pick({ remembered: 'Gone' }) === '' &&
  pick({ remembered: 'Work', accounts: { live: accounts.live, others: [], needPinning: [] } }) === '')
check('what is picked beats what was remembered, unless it is no longer pickable', pick({ picked: '', remembered: 'Work' }) === '' && pick({ picked: 'Work', remembered: '' }) === 'Work' &&
  pick({ picked: 'Old', remembered: 'Work' }) === '')
check('a pinned folder preselects its account, over what was remembered', pick({ folder: 'C:\\Code\\Shop\\src', remembered: '' }) === 'Work')
check('but the live account, or one that can\'t take a chat now, preselects nothing', pick({ folder: 'c:\\code\\home', remembered: 'Work' }) === '' &&
  pick({ folder: 'd:\\side\\x', remembered: 'Work' }) === '')
check('the picker says which account is live', liveAccountLabel(accounts) === 'Home account (live)' && liveAccountLabel({ live: null, others: [], needPinning: [] }) === 'The live account')
check('a greyed account says why in plain words, and what to do', ['none', 'ended', 'ending', 'missing'].every((w) => PIN_WHY_TEXT[w] && !/[{}]/.test(PIN_WHY_TEXT[w])) &&
  /within the hour/.test(PIN_WHY_TEXT.ending) && /ended/.test(PIN_WHY_TEXT.ended) && /No pinning login/.test(PIN_WHY_TEXT.none) && /isn't on this PC/.test(PIN_WHY_TEXT.missing) &&
  pinFixText('none') === 'Add one' && pinFixText('ending') === 'Renew')

console.log('core: what picking a chat up says')
const chat = (pickup) => ({ id: 'c:1', title: 'Docs', status: 'idle', cwd: 'c:\\code\\shop', updatedAt: 1, source: 'VS Code', pickup })
const pinnedOk = chat({ account: 'Work account', pin: 'Work account', why: null })
const pinnedBad = chat({ account: 'Home account', pin: 'Side', why: 'ending' })
const unpinned = chat({ account: 'Home account', pin: null, why: null })
const c1 = confirmations.continueHere(pinnedOk, 'go', '')
check('a pinned chat says it runs on its account\'s pinning login, and which', c1.details.some((d) => d.label === 'Account' && d.value === 'Work account') && /pinned to Work account.*pinning login/.test(c1.description))
const c2 = confirmations.resume(pinnedBad, 'go', '')
check('one whose login ends within the hour says plainly that it runs on the live account instead', c2.details.some((d) => d.label === 'Account' && d.value === 'Home account') &&
  c2.description.includes('Side\'s pinning login ends within the hour, so this runs on Home account.'))
const why = (w) => confirmations.resume(chat({ account: 'Home account', pin: 'Side', why: w }), '', '').description
check('whatever the reason: ended, missing, or none at all', /Side's pinning login has ended, so this runs on Home account/.test(why('ended')) &&
  /isn't on this PC any more, so this runs on Home account/.test(why('missing')) && /Side has no pinning login, so this runs on Home account/.test(why('none')))
const c3 = confirmations.resume(unpinned, 'go', '')
check('an unpinned chat says it runs on the live account, never on the account it last used', c3.details.some((d) => d.value === 'Home account') && /isn't pinned.*runs on Home account/.test(c3.description) &&
  !/pinning login/.test(c3.description))
check('with no word from the hub there is no account line, and no claim', confirmations.resume(chat(undefined), '', '').details.length === 0 && !/runs on/.test(confirmations.resume(chat(undefined), '', '').description))
check('what is attached still shows, after the account', confirmations.resume(unpinned, '', '2 photos').details.map((d) => d.label).join() === 'Account,Attached')

console.log('core: addresses, header words, models, pinning action')
globalThis.location = { hash: '', pathname: '/' }
globalThis.history = { state: null, replaceState() {}, pushState() {} }
globalThis.window = { addEventListener() {} }
const { viewOf, layerOf } = await core('navigation')
const { dotted, MODELS } = await core('format')
const { pinningAction } = await core('logins')
const CID = '0123abcd-0123-4abc-8def-0123456789ab'
check('a reload on the files screen address lands on the chat, with the files layer', viewOf('#s=' + CID + '&v=1&o=files').name === 'chat' && viewOf('#s=' + CID + '&v=1&o=files').id === CID &&
  layerOf('#s=' + CID + '&v=1&o=files')?.name === 'files' && layerOf('#s=' + CID + '&v=12&o=files&f=a%2Fb.txt')?.file === 'a/b.txt')
check('a reload on the viewer address lands on the chat, with no files layer', viewOf('#s=' + CID + '&v=2').id === CID && layerOf('#s=' + CID + '&v=2') === null)
check('an address with nothing known still lands on the list', viewOf('#nothing').name === 'list')
check('a word is said once in a header line, empties dropped', dotted(['Closed', 'Closed', null, 'Rav', 'app']) === 'Closed · Rav · app' && dotted(['A', 'B', 'A']) === 'A · B · A')
check('the first model choice is the Claude Code own default, sent as no model', MODELS[0].value === '' && MODELS[0].label === 'Default')
check('an account with a pinning login offers a new one; with none, add', pinningAction({ logins: { pinning: { state: 'ok' } } }) === 'New pinning login' && pinningAction({ logins: { pinning: null } }) === 'Add pinning login')

console.log('core: waiting chats')
const { resetClock, countdown, waitingLine, waitsForText, countdownLabel, continuesText, bySoonest } = await core('waiting')
const D = new Date(2026, 10, 20, 12, 0, 0).getTime()
const T = (h, m, days = 0) => new Date(2026, 10, 20 + days, h, m, 0).getTime()
check('a reset today reads as a clock time, another day with its weekday', resetClock(T(16, 10), D) === '4:10 pm' && resetClock(T(0, 5), D) === '12:05 am' && resetClock(T(12, 0), D) === '12:00 pm' &&
  resetClock(T(16, 10, 2), D) === 'Sun 4:10 pm')
check('the countdown counts to the second under a day, to the minute over one, and says now when over', countdown(D + 9000, D) === '9s' && countdown(D + 47 * 60e3 + 20e3, D) === '47m 20s' &&
  countdown(D + 2 * 3600e3 + 10 * 60e3 + 30e3, D) === '2h 10m 30s' && countdown(D + 3 * 3600e3, D) === '3h' && countdown(D + 3600e3 + 5e3, D) === '1h 5s' &&
  countdown(D + 50 * 3600e3 + 14 * 60e3 + 40e3, D) === '2d 2h 14m' && countdown(D + 48 * 3600e3, D) === '2d' && countdown(D, D) === 'now' && countdown(D - 5000, D) === 'now')
const w = { id: 's1', chat: 'c:abc', title: 'Fix login page', account: 'Work', waitsFor: '5-hour limit', resetAt: T(16, 10), continueAt: T(16, 11), to: null, pinned: false }
check('the line in the chat list and header says whose reset and when', waitingLine(w, D) === "Waiting for Work's reset · 4:10 pm" && waitingLine({ ...w, account: null }, D) === 'Waiting for the reset · 4:10 pm')
check('what it waits for, and when and where it carries on', waitsForText(w) === "Work's 5-hour limit" && continuesText(w, D) === 'Continues at 4:11 pm on Work' &&
  continuesText({ ...w, to: 'Personal' }, D) === 'Continues at 4:11 pm on Personal')
check('soonest reset first', [{ ...w, resetAt: 5 }, { ...w, resetAt: 2 }, { ...w, resetAt: 9 }].sort(bySoonest).map((x) => x.resetAt).join() === '2,5,9')
const stopC = confirmations.stopWaiting(w)
check('stopping the wait asks first, says nothing is sent, and what stays as it is', /stops holding .Fix login page. for the reset/.test(stopC.description) && /nothing is sent/.test(stopC.description) &&
  stopC.confirm === 'Stop waiting' && stopC.destructive === true && stopC.details.map((d) => d.label).join() === 'Account,Limit,Resets')
const toW = { ...w, kind: 'weekly', waitsFor: 'weekly limit', to: 'Personal' }
check('M2: a chat that continues on another account says that account has to have room, not whose limit resets', waitingLine(toW, D) === 'Waiting for Personal to have room · 4:10 pm' &&
  waitsForText(toW) === 'Personal to have room' && countdownLabel(toW, false) === 'Personal has room in' && countdownLabel(toW, true) === 'Personal has room now' &&
  !/Work/.test(waitingLine(toW, D)))
check('and one that waits for its own reset still says whose', countdownLabel(w, false) === "Work's 5-hour limit resets in" && countdownLabel(w, true) === "Work's 5-hour limit resets now")
const stopTo = confirmations.stopWaiting(toW)
check('its confirmation says when Personal has room, not when Work resets', stopTo.details.map((d) => d.label).join() === 'Account,Limit,Personal has room' && !stopTo.details.some((d) => d.label === 'Resets'))
check('an address opens the waiting chats screen', viewOf('#waiting').name === 'waiting')

console.log('core: the account card\'s words')
{
  const { colorOf, modelName, limitWhen, limitWhenShort, limitTone, isOut } = await core('accounts')
  const t0 = Date.parse('2026-03-02T09:00:00')
  const at = (ms) => new Date(t0 + ms).toISOString()
  const H = 3600e3
  check('an account with no colour gets one from its name, always the same; a chosen colour wins', colorOf({ name: 'work', color: null }) === colorOf({ name: 'work', color: null }) &&
    ['blue', 'purple', 'green', 'orange', 'yellow', 'red'].includes(colorOf({ name: 'work', color: null })) && colorOf({ name: 'work', color: 'pink' }) === 'pink')
  check('a model limit is named as the Switcher names it, Fable when it only says scoped', modelName({ model: 'Sonnet' }) === 'Sonnet' && modelName({ model: 'scoped' }) === 'Fable' && modelName(null) === 'Fable')
  check('the line under a bar: resets in, any moment, unknown, no figures', limitWhen({ percent: 10, resetsAt: at(2.5 * H) }, t0) === 'Resets in 2h 30m' &&
    limitWhen({ percent: 10, resetsAt: at(5 * 24 * H + 3 * H) }, t0) === 'Resets in 5d 3h' && limitWhen({ percent: 10, resetsAt: at(-H) }, t0) === 'Resets any moment' &&
    limitWhen({ percent: 10, resetsAt: null }, t0) === 'Reset time unknown' && limitWhen(null, t0) === 'No figures yet')
  check('the short form drops Resets in', limitWhenShort({ percent: 10, resetsAt: at(2.5 * H) }, t0) === '2h 30m')
  check('a used-up limit says when it is back, as a clock time, and is out', isOut({ percent: 100, resetsAt: at(2 * H) }, t0) && /^Out until \d{1,2}:\d\d [ap]m$/.test(limitWhen({ percent: 100, resetsAt: at(2 * H) }, t0)) &&
    !isOut({ percent: 100, resetsAt: at(-H) }, t0) && !isOut({ percent: 99, resetsAt: at(H) }, t0))
  check('bars are amber from 90% and red once used up', limitTone({ percent: 89 }) === 'ok' && limitTone({ percent: 90 }) === 'near' && limitTone({ percent: 99 }) === 'near' && limitTone({ percent: 100 }) === 'out' && limitTone(null) === 'ok')
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
