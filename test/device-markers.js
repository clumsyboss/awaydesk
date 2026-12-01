const fs = require('fs')
const os = require('os')
const path = require('path')
const { check, finish } = require('./pipe-helpers')
const inbox = require('../src/inbox')
const uploads = require('../src/uploads')

const PHONE_SENDERS = ['Awaydesk', 'Remote CC Hub', 'Claude Hub']
const typedMark = (name) => 'Typed by the user on their phone and sent through ' + name + ', their own app on this PC.'
const scheduledMark = (name) => 'Scheduled earlier by the user on their phone, and sent at the time they picked by ' + name + ', their own app on this PC.'
const PHONE_MARKS = PHONE_SENDERS.flatMap((n) => [typedMark(n), scheduledMark(n)])
const PHONE_OLD_MARK = 'Typed by the user on their phone, sent through Claude Hub (their own app on this PC):'
const FILES_HEAD = 'Attached from the phone (saved on this PC):'
const FILES_LINE = /^- .*[\\/]uploads[\\/][0-9a-f-]{36}[\\/]([^\\/]+)$/
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|heic|heif|bmp)$/i
function withoutFiles(words) {
  const at = words.lastIndexOf(FILES_HEAD)
  if (at < 0) return words
  const lines = words.slice(at + FILES_HEAD.length).split('\n').map((l) => l.trim()).filter(Boolean)
  const names = lines.map((l) => (FILES_LINE.exec(l) || [])[1])
  if (!names.length || names.some((n) => !n)) return words
  const said = words.slice(0, at).trim()
  if (said) return said
  return names.every((n) => IMAGE_EXT.test(n)) ? 'a photo from another device' : 'a file from another device'
}
function phoneText(body, sender) {
  const b = String(body || '').trim()
  for (const m of PHONE_MARKS) {
    const end = '(' + m + ')'
    if (b.endsWith(end)) return withoutFiles(b.slice(0, -end.length).trim())
  }
  const i = b.indexOf(PHONE_OLD_MARK)
  if (i !== -1) return withoutFiles(b.slice(i + PHONE_OLD_MARK.length).trim())
  return PHONE_SENDERS.includes(sender) ? withoutFiles(b) : null
}

console.log('-- the markers the Hub writes, as the Switcher reads them --')
check('the sender is Awaydesk, and the earlier names are the Switcher\'s list in its order', inbox.SENDER_NAME === 'Awaydesk' && JSON.stringify(inbox.SENDER_NAMES) === JSON.stringify(PHONE_SENDERS), JSON.stringify(inbox.SENDER_NAMES))
check('a typed message\'s marker is word for word the Switcher\'s', inbox.MARK === typedMark('Awaydesk') && inbox.markFor('Awaydesk') === typedMark('Awaydesk'), inbox.MARK)
check('a scheduled message\'s marker is word for word the Switcher\'s', inbox.SCHEDULED_MARK === scheduledMark('Awaydesk') && inbox.scheduledMarkFor('Awaydesk') === scheduledMark('Awaydesk'), inbox.SCHEDULED_MARK)
check('every marker the Hub knows (also under the earlier names) is the Switcher\'s list, in order', JSON.stringify(inbox.MARKS) === JSON.stringify(PHONE_MARKS))
check('the earliest marker is the Switcher\'s too', inbox.OLD_MARK === PHONE_OLD_MARK)

const typed = inbox.messageFor('  Run the tests please  ')
const scheduled = inbox.messageFor('Good morning', true)
check('a typed message, as the chat gets it: the Switcher reads the words back', typed.endsWith('(' + typedMark('Awaydesk') + ')') && phoneText(typed) === 'Run the tests please', JSON.stringify(typed))
check('a scheduled message, as the chat gets it: the Switcher reads the words back', scheduled.endsWith('(' + scheduledMark('Awaydesk') + ')') && phoneText(scheduled) === 'Good morning', JSON.stringify(scheduled))
check('a message from another session that is not a device\'s: not taken for one', phoneText('Run the tests please', 'another session') === null)

console.log('-- a photo or a file sent from a device --')
const dir = path.join(os.tmpdir(), 'hub', 'uploads')
const up = (id, name) => ({ id, name, type: 'application/octet-stream', size: 1, path: path.join(dir, id, name) })
const one = up('0f8fad5b-d9cb-469f-a165-70867728950e', 'photo.jpg')
const two = up('7c9e6679-7425-40de-944b-e07fc1f90ae7', 'notes.pdf')
const note = uploads.filesNote([one, two])
check('the note of the files starts with the Switcher\'s heading, and each line is one the Switcher reads', note.startsWith(FILES_HEAD + '\n') &&
  note.split('\n').slice(1).every((l) => FILES_LINE.test(l)) && note.split('\n').length === 3, JSON.stringify(note))
const withWords = inbox.messageFor(uploads.messageContent('Look at these', [two]))
check('words with a file: the Switcher shows the words, never the path', phoneText(withWords) === 'Look at these', JSON.stringify(withWords))
check('only a photo: "a photo from another device"', phoneText(inbox.messageFor(uploads.filesNote([one]))) === 'a photo from another device')
check('only a file: "a file from another device"', phoneText(inbox.messageFor(uploads.filesNote([two]))) === 'a file from another device')

const sw = process.env.SWITCHER_SRC && path.join(process.env.SWITCHER_SRC, 'lib', 'activity.js')
if (sw && fs.existsSync(sw)) {
  console.log('-- the Switcher\'s own activity.js --')
  const act = require(sw)
  check('its senders and markers are the copies above', JSON.stringify(act.PHONE_SENDERS) === JSON.stringify(PHONE_SENDERS) && JSON.stringify(act.PHONE_MARKS) === JSON.stringify(PHONE_MARKS) &&
    act.PHONE_OLD_MARK === PHONE_OLD_MARK && act.FILES_HEAD === FILES_HEAD)
  check('it reads the Hub\'s typed and scheduled messages and a message with a file the same way', act.phoneText(typed) === 'Run the tests please' && act.phoneText(scheduled) === 'Good morning' &&
    act.phoneText(withWords) === 'Look at these' && act.phoneText(inbox.messageFor(uploads.filesNote([one]))) === 'a photo from another device')
}
finish()
