import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)
const s = await core('schedules')
const { confirmations } = await core('confirmations')
const { groupChats } = await core('chats')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const NB = ' '
const T = (d, h, m) => new Date(2030, 4, 1 + d, h, m, 0, 0).getTime()
const NOW = T(0, 10, 30)

console.log('core: scheduled messages')
check('a time is said with its day: today, tomorrow, or the date', s.whenText(T(0, 16, 10), NOW) === `4:10${NB}pm today` && s.whenText(T(1, 9, 0), NOW) === `9:00${NB}am tomorrow` &&
  s.whenText(T(3, 9, 5), NOW) === `9:05${NB}am on Sat, May 4`, s.whenText(T(3, 9, 5), NOW))
check('and across midnight, a night time is tomorrow', s.whenText(T(1, 0, 5), T(0, 23, 50)) === `12:05${NB}am tomorrow`)
check('a day and a time box give the time, "HH:MM" and back', s.atFrom('today', '16:10', NOW) === T(0, 16, 10) && s.atFrom('tomorrow', '09:00', NOW) === T(1, 9, 0) && s.timeBox(T(0, 7, 5)) === '07:05')
check('a time box that isn\'t a time gives nothing', s.atFrom('today', '', NOW) === null && s.atFrom('today', '25:00', NOW) === null && s.atFrom('today', '10:75', NOW) === null && s.atFrom('today', 'ab', NOW) === null)
check('a new time on the same day keeps the day', s.withTime(T(3, 9, 0), '17:45', NOW) === T(3, 17, 45) && s.withTime(null, '17:45', NOW) === T(0, 17, 45) && s.withTime(T(3, 9, 0), '', NOW) === null)
check('a time that has passed, or is too close, or too far, is refused in plain words; a good one has no problem',
  /already passed/.test(s.timeProblem(NOW - 1000, NOW)) && /already passed/.test(s.timeProblem(NOW + 1000, NOW)) && /two weeks/.test(s.timeProblem(NOW + 15 * 86400e3, NOW)) &&
  /Pick a time/.test(s.timeProblem(null, NOW)) && s.timeProblem(NOW + 3600e3, NOW) === null && s.timeProblem(NOW + 14 * 86400e3, NOW) === null)
const picks = s.quickPicks(NOW)
check('quick picks: in an hour, this evening, tomorrow morning', picks.map((p) => p.label).join() === 'In 1 hour,This evening,Tomorrow morning' &&
  picks[0].at === NOW + 3600e3 && picks[1].at === T(0, 18, 0) && picks[2].at === T(1, 9, 0))
const late = s.quickPicks(T(0, 17, 0))
check('this evening is not offered when it is less than two hours away', late.map((p) => p.label).join() === 'In 1 hour,Tomorrow morning')
check('every quick pick is a time the hub takes', s.quickPicks(NOW).concat(late).every((p) => p.at > 0) && picks.every((p) => s.timeProblem(p.at, NOW) === null))
check('the time the sheet starts on is about an hour ahead, on a 5 minute mark', s.defaultTime(T(0, 10, 32)) === T(0, 11, 35) && s.timeProblem(s.defaultTime(NOW), NOW) === null)
check('a chat waiting on a reset goes a little after it', s.afterReset(T(0, 16, 10)) === T(0, 16, 10) + 30000)

const item = (o) => Object.assign({ id: 'i', chat: 'c:1', title: 'Fix login page', source: 'VS Code', at: T(1, 9, 0), text: 'go', attachments: [], kind: 'time', status: 'waiting', why: null, doneAt: null }, o)
check('waiting and sending ones are still to go; the others have ended', s.isPending(item({})) && s.isPending(item({ status: 'sending' })) &&
  ['sent', 'missed', 'failed'].every((st) => !s.isPending(item({ status: st }))))
const list = [item({ id: 'a', at: T(2, 9, 0) }), item({ id: 'b', at: T(1, 9, 0) }), item({ id: 'c', status: 'sent', doneAt: T(0, 9, 0), at: T(0, 9, 0) }),
  item({ id: 'd', status: 'missed', doneAt: T(0, 9, 30), at: T(0, 8, 0) }), item({ id: 'e', chat: 'c:2' })]
const ordered = s.inOrder(list)
check('waiting ones come soonest first, then those that ended, the latest first', ordered.pending.map((x) => x.id).join() === 'b,e,a' || ordered.pending.map((x) => x.id).join() === 'e,b,a', ordered.pending.map((x) => x.id).join())
check('(the same time keeps either order, but later ones come after)', ordered.pending.at(-1).id === 'a' && ordered.done.map((x) => x.id).join() === 'd,c')
check('a chat\'s messages, and how many still wait for it', s.forChat(list, 'c:1').length === 4 && s.pendingCount(list, 'c:1') === 2 && s.pendingCount(list) === 3 && s.pendingCount([], 'c:1') === 0)
check('the line says when it goes, or how it ended', s.scheduleLine(item({}), NOW) === `9:00${NB}am tomorrow` && s.scheduleLine(item({ kind: 'reset', at: T(0, 16, 10) }), NOW) === `When the limit resets, 4:10${NB}pm today` &&
  s.scheduleLine(item({ status: 'sent', doneAt: T(0, 9, 1) }), NOW) === `Sent 9:01${NB}am today` && /^For /.test(s.scheduleLine(item({ status: 'missed' }), NOW)))
const chat = (o) => Object.assign({ id: 'c:1', title: 'x', status: 'idle', cwd: '/x', updatedAt: 0 }, o)
check('a chat can be left a message when it is open and can take one', s.canSchedule(chat({})) && s.canSchedule(chat({ readonly: true, inbox: true })) && s.canSchedule(chat({ status: 'working' })))
check('not one that is closed, ended, resumable or without an inbox', !s.canSchedule(chat({ closed: true, status: 'closed' })) && !s.canSchedule(chat({ status: 'ended' })) &&
  !s.canSchedule(chat({ resumable: true, status: 'ended' })) && !s.canSchedule(chat({ readonly: true, inbox: false })) && !s.canSchedule(chat({ status: 'failed' })))
check('a clock badge counts only what still waits', groupChats([chat({})]).length === 1 && s.pendingCount(list, 'c:1') === 2)

console.log('core: what is asked before it is scheduled')
const real = new Date()
const TOM = (h, m) => new Date(real.getFullYear(), real.getMonth(), real.getDate() + 1, h, m, 0, 0).getTime()
const TODAY = (h, m) => new Date(real.getFullYear(), real.getMonth(), real.getDate(), h, m, 0, 0).getTime()
const c1 = confirmations.schedule({ title: 'Fix login page', at: TOM(9, 0), text: 'Run the tests', files: '2 photos', reset: false, elsewhere: 'VS Code' })
check('"Send this to <chat> at 9:00 am tomorrow?", with what will be sent and what is attached', c1.title === `Send this to “Fix login page” at 9:00${NB}am tomorrow?` && c1.quote === 'Run the tests' &&
  c1.details.some((d) => d.label === 'Attached' && d.value === '2 photos') && c1.confirm === 'Schedule' && !c1.destructive)
check('it says how the message arrives in VS Code, how a busy chat and a hub that was off are handled', /arrives in VS Code as a message from Awaydesk/.test(c1.description) && /waits up to 2 hours/.test(c1.description) && /more than 30 minutes late/.test(c1.description) && /missed/.test(c1.description))
const c2 = confirmations.schedule({ title: 'Fix login page', at: TODAY(16, 11), text: 'go', files: '', reset: true, elsewhere: null })
check('for a reset it says it goes instead of auto-continue’s "continue", once there is room, and nothing about an inbox', /instead of auto-continue/.test(c2.description) && /has room/.test(c2.description) && !/arrives in/.test(c2.description) && c2.details.some((d) => d.label === 'When'))
check('for a chat the hub runs it warns up front that a hub restart stops it', /If the hub restarts before then, this can't be sent/.test(c2.description) && !/If the hub restarts/.test(c1.description))
check('a chat in VS Code is told it was scheduled from the phone', /scheduled it from your phone/.test(c1.description))
const c3 = confirmations.schedule({ title: 'Fix login page', at: TOM(9, 0), text: 'go', files: '', reset: true, moves: true, elsewhere: null, folder: 'site', pcTime: 'Fri 9:00 AM on the PC (Asia/Dubai)' })
check('one that moves to another account says it goes after the move', /moved to the other account/.test(c3.description))
check('the day and time are shown, the PC’s too when its zone differs, and the folder when names are shared', c3.details.some((d) => d.label === 'Day and time') && c3.details.some((d) => d.label === 'On the PC' && d.value.includes('Asia/Dubai')) && c3.details.some((d) => d.label === 'Folder' && d.value === 'site') && !c1.details.some((d) => d.label === 'On the PC' || d.label === 'Folder'))
check('the PC’s time is given only when its zone is another', s.pcTimeText(TOM(9, 0), 'UTC', 'UTC') === null && s.pcTimeText(TOM(9, 0), null) === null && String(s.pcTimeText(TOM(9, 0), 'Asia/Tokyo', 'Europe/London')).includes('on the PC (Asia/Tokyo)'))
check('one that may have arrived says so; others keep their words', s.statusWords(item({ status: 'failed', maybe: true })) === 'May have been sent' && s.statusWords(item({ status: 'failed' })) === 'Not sent' && s.statusWords(item({})) === 'Waiting')
check('a name another chat has is spotted, not the chat’s own', s.nameIsShared('A', [{ title: 'A', key: '1' }, { title: 'A', key: '2' }], '1') && !s.nameIsShared('A', [{ title: 'A', key: '1' }, { title: 'B', key: '2' }], '1'))
const ch = { id: 'c:1', title: 'Fix login page', cwd: 'C:/work/site', source: 'VS Code', readonly: true, pickup: null }
check('"Continue here" says the copy doesn’t take over messages scheduled for the original', /2 scheduled messages for it still go to the chat in/.test(confirmations.continueHere(ch, '', '', 2).description) && !/scheduled/.test(confirmations.continueHere(ch, '', '').description))
check('cancelling is a destructive confirmation that names the chat and the time; clearing one that ended is not', confirmations.cancelSchedule(item({})).destructive === true && /Fix login page/.test(confirmations.cancelSchedule(item({})).description) &&
  confirmations.cancelSchedule(item({ at: TOM(9, 0) })).description.includes(s.whenText(TOM(9, 0))) && !confirmations.clearSchedule(item({ status: 'sent' })).destructive)
check('changing one says the new time and quotes the words', confirmations.editSchedule(item({}), TOM(10, 0), 'new words').title === `Change this to 10:00${NB}am tomorrow?` && confirmations.editSchedule(item({}), TOM(10, 0), 'new words').quote === 'new words')

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
