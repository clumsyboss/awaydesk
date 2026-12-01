import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)
const { metaKeyOf, metaOf, shownTitle, cleanLabel, organise, filterOptions, matchesQuery } = await core('chat-meta')
const { searchEvents, snippetOf, searchable, cleanQuery, splitSnippet } = await core('search')
const voice = await core('voice')
const vlang = await core('voice-language')
const { checkPrompt, titleFrom, MAX_PROMPTS } = await core('prompts')
const { printableOf, plainText, stepLine, canShareFile, safeFileName, shareName, SHARE_TYPE } = await core('export')
const { cutPoints, stripBidi, clip } = await core('format')
const F = String.fromCharCode
const BIDI_MIX = F(0x202e) + 'abc' + F(0x2066) + 'd' + F(0x2069) + 'e' + F(0x200f) + 'f' + F(0x200e)
const lone = (s) => [...s].some((c) => c.length === 1 && c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) <= 0xdfff)
const { confirmations } = await core('confirmations')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const S = (id, over) => Object.assign({ id, title: 'Chat ' + id, status: 'idle', source: 'VS Code', account: 'Work', cwd: 'C:\\code\\shop', updatedAt: 1000 }, over)
const ID = (n) => '0123abcd-0123-4abc-8def-0123456789a' + n

console.log('core: labels, stars and archive')
check('a chat is kept by Claude\'s session id: the one the list carries, a hub chat\'s own once known, a plain id otherwise',
  metaKeyOf(S('c:x', { sessionId: 'sid1' })) === 'sid1' && metaKeyOf(S('c:y', { claudeId: 'cid2' })) === 'cid2' && metaKeyOf(S(ID(1))) === null &&
  metaKeyOf(S('c:hub-chat-not-started', { claudeId: null })) === null)
check('a chat the hub started has no key until Claude has begun it, even though its own id looks like a session id (so nothing is kept under an id that would be lost)',
  metaKeyOf({ id: crypto.randomUUID(), sessionId: null, claudeId: null }) === null && metaKeyOf({ id: crypto.randomUUID(), sessionId: null, claudeId: ID(2) }) === ID(2) &&
  metaOf(S(crypto.randomUUID()), { [ID(1)]: { favourite: true } }) === undefined)
const meta = { sid1: { label: ' My shop ', favourite: true }, sid2: { archived: true } }
check('the owner\'s label wins over Claude\'s title, and a blank label falls back to it', shownTitle({ title: 'Claude title' }, { label: 'Mine' }) === 'Mine' &&
  shownTitle({ title: 'Claude title' }, { label: '  ' }) === 'Claude title' && shownTitle({ title: null }, undefined) === 'New chat')
check('a label is trimmed and kept short, and a blank one means "remove"', cleanLabel('  hi  ') === 'hi' && cleanLabel('   ') === null && cleanLabel('x'.repeat(500)).length === 80)
check('a label loses direction marks and is cut by whole characters (80), never mid-emoji', cleanLabel(BIDI_MIX) === 'abcdef' && cleanLabel(F(0x202e)) === null &&
  [...cleanLabel('🙂'.repeat(100))].length === 80 && !lone(cleanLabel('🙂'.repeat(100))) && stripBidi(BIDI_MIX) === 'abcdef')
check('clip and cutPoints never split an emoji', !lone(clip('a' + '🙂'.repeat(10), 4)) && clip('a' + '🙂'.repeat(10), 4).endsWith('…') && cutPoints('🙂🙂🙂', 2) === '🙂🙂' && clip('short', 10) === 'short')
const list = [S('a', { sessionId: 'sid1' }), S('b', { sessionId: 'sid2' }), S('c', { sessionId: 'sid3', status: 'waiting' }), S('d', { sessionId: 'sid4', account: 'Home', cwd: '/home/me/blog', closed: true, status: 'closed' })]
const o = organise(list, meta)
check('starred chats come first, archived ones are held back, the rest are grouped as before', o.favourites.map((s) => s.id).join() === 'a' && o.archived.map((s) => s.id).join() === 'b' &&
  o.groups.map((g) => g.key + ':' + g.sessions.map((s) => s.id).join()).join('|') === 'waiting:c|closed:d')
const star = organise([S('w', { sessionId: 'sw', status: 'waiting' })], { sw: { favourite: true } })
check('a starred chat that needs you stays under "Needs you"', star.favourites.length === 0 && star.groups[0].key === 'waiting')
check('an archived chat that is also starred is archived, not a favourite', organise([S('z', { sessionId: 'sz' })], { sz: { archived: true, favourite: true } }).favourites.length === 0)
const opts = filterOptions(list)
check('filters offer each account and folder once, the most used first', opts.accounts.join() === 'Work,Home' && opts.folders.join() === 'shop,blog')
check('an account filter and a folder filter narrow the list, archived included', organise(list, meta, { account: 'Work', folder: null }).shown === 3 && organise(list, meta, { account: null, folder: 'blog' }).shown === 1 &&
  organise(list, meta, { account: 'Home', folder: 'shop' }).shown === 0 && organise(list, meta, { account: 'Work', folder: null }).archived.length === 1)
check('the title search looks at the title, label, folder and account, every word, any case', matchesQuery(list[0], meta.sid1, 'MY shop') && matchesQuery(list[0], meta.sid1, 'work shop') &&
  !matchesQuery(list[0], meta.sid1, 'blog') && matchesQuery(list[3], undefined, 'HOME') && matchesQuery(list[0], undefined, '   '))
check('searching narrows by label even when Claude\'s title differs', organise(list, meta, undefined, 'my shop').shown === 1)
check('metaOf finds a chat\'s settings through its key', metaOf(list[0], meta)?.favourite === true && metaOf(list[2], meta) === undefined)

console.log('core: search')
const events = [
  { kind: 'user', text: 'Please fix the Cart total' },
  { kind: 'thinking', text: 'the cart is wrong' },
  { kind: 'tool', name: 'Grep', text: 'cart' },
  { kind: 'tool-result', ok: true, text: 'cart.ts: cart cart cart' },
  { kind: 'assistant', text: 'I fixed the cart.\n\nThe  total was added   before the quantity.' },
  { kind: 'assistant', text: 'Nothing about it here.' },
]
const hits = searchEvents(events, 'CART')
check('a search finds user and assistant text only (not thinking, tool steps or results), case aside, top to bottom', hits.map((h) => h.index).join() === '0,4' && hits[0].role === 'user' && hits[1].role === 'assistant')
check('its snippet shows the match where start and end say', hits[0].snippet.slice(hits[0].start, hits[0].end).toLowerCase() === 'cart')
check('one character, or only spaces, finds nothing; the words are cut to 200', searchEvents(events, 'c').length === 0 && searchEvents(events, '   ').length === 0 && !searchable(' a ') && searchable('ab') && cleanQuery('x'.repeat(300)).length === 200)
const long = 'word '.repeat(200) + 'NEEDLE ' + 'tail '.repeat(200)
const sn = snippetOf(long, long.indexOf('NEEDLE'), long.indexOf('NEEDLE') + 6)
check('a long message gives a snippet of at most 160 characters around the match, with dots where cut', sn.text.length <= 164 && sn.text.startsWith('…') && sn.text.endsWith('…') && sn.text.slice(sn.start, sn.end) === 'NEEDLE')
const sp = snippetOf('a\n\n\n  b NEEDLE', 8, 14)
check('line breaks and runs of spaces are flattened without losing the match', sp.text === 'a b NEEDLE' && sp.text.slice(sp.start, sp.end) === 'NEEDLE')
check('a snippet splits into before, match and after (and survives bad numbers)', JSON.stringify(splitSnippet('abcdef', 2, 4)) === '{"before":"ab","match":"cd","after":"ef"}' && splitSnippet('abc', 9, 2).match === '')

console.log('core: speech to text')
class FakeRecognizer {
  static last = null
  constructor() { FakeRecognizer.last = this; this.started = 0; this.stopped = 0 }
  start() { this.started++ }
  stop() { this.stopped++; setTimeout(() => this.onend?.(), 0) }
  abort() {}
}
const part = (transcript, isFinal) => Object.assign([{ transcript }], { isFinal, length: 1 })
check('the browser\'s recognizer is found under either name, and null where there is none', voice.recognizerClassOf({ webkitSpeechRecognition: FakeRecognizer }) === FakeRecognizer &&
  voice.recognizerClassOf({ SpeechRecognition: FakeRecognizer }) === FakeRecognizer && voice.recognizerClassOf({}) === null)
const log = { interim: [], final: [], ended: 0, errors: [] }
const d = voice.createDictation(FakeRecognizer, 'sv-SE', { onInterim: (t) => log.interim.push(t), onFinal: (t) => log.final.push(t), onEnd: () => log.ended++, onError: (t) => log.errors.push(t) })
d.start(); d.start()
const r = FakeRecognizer.last
check('it starts once, in the given language, with interim text, one phrase at a time', r.started === 1 && r.lang === 'sv-SE' && r.interimResults && r.continuous === false && d.listening())
r.onresult({ resultIndex: 0, results: [part('hello wor', false)] })
check('words still being worked out come as interim text', log.interim.at(-1) === 'hello wor' && log.final.length === 0)
r.onresult({ resultIndex: 0, results: [part(' hello world ', true), part('how are', false)] })
check('settled words come as final, with the rest still interim', log.final.join('|') === 'hello world' && log.interim.at(-1) === 'how are')
r.onresult({ resultIndex: 1, results: [part('hello world', true), part('how are you', true)] })
check('only the new results (from resultIndex) are taken, so nothing is said twice', log.final.join('|') === 'hello world|how are you')
d.stop()
await new Promise((res) => setTimeout(res, 5))
check('a tap to stop ends it, clears the interim text and lets it start again', r.stopped === 1 && log.ended === 1 && log.interim.at(-1) === '' && !d.listening())
d.start()
check('a new start makes a new recognizer', FakeRecognizer.last !== r && FakeRecognizer.last.started === 1)
FakeRecognizer.last.onerror({ error: 'not-allowed' })
FakeRecognizer.last.onerror({ error: 'aborted' })
check('a blocked microphone says so in plain words, and a deliberate stop says nothing', log.errors.length === 1 && /blocked/.test(log.errors[0]) && /internet/.test(voice.dictationError('network')) && /hear/.test(voice.dictationError('no-speech')))
{
  const got = { final: [], interim: [], ended: 0, errors: [] }
  class Abortable extends FakeRecognizer { abort() { this.aborted = (this.aborted || 0) + 1 } }
  const a = voice.createDictation(Abortable, 'en-US', { onInterim: (t) => got.interim.push(t), onFinal: (t) => got.final.push(t), onEnd: () => got.ended++, onError: (t) => got.errors.push(t) })
  a.start()
  const ar = Abortable.last
  ar.onresult({ resultIndex: 0, results: [part('before leaving', true)] })
  a.abort()
  ar.onresult?.({ resultIndex: 0, results: [part('after leaving', true)] })
  ar.onend?.()
  check('leaving the chat aborts listening: words that arrive afterwards go nowhere, and nothing is told afterwards', ar.aborted === 1 && got.final.join('|') === 'before leaving' && got.ended === 0 && !a.listening() && got.errors.length === 0 && ar.onresult === null)
  a.abort()
  check('aborting twice, or when not listening, is harmless', ar.aborted === 1)
}
{
  console.log('core: dictation language and the restart loop')
  const phone = 'sv-SE'
  const mem = new Map()
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) }
  const store = vlang.createLanguageStore(storage, () => phone)
  check('the default is English (United States), whatever the phone is set to', store.get().tag === 'en-US' && store.get().short === 'English (US)')
  const names = vlang.languageChoices(phone).map((l) => l.label)
  check('the choices are English (US, UK, India), Arabic, Urdu, Hindi, Spanish, French, German and the device\'s own', names.join('|') === 'English (United States)|English (UK)|English (India)|Arabic|Urdu|Hindi|Spanish|French|German|This device\'s language (sv-SE)')
  let told = 0
  store.subscribe(() => told++)
  store.set('ur-PK')
  const again = vlang.createLanguageStore(storage, () => phone)
  check('a choice is remembered on this device, and told to whoever watches', store.get().tag === 'ur-PK' && again.get().tag === 'ur-PK' && told === 1)
  store.set('phone')
  check('"phone" follows the phone\'s language', store.get().tag === 'sv-SE' && vlang.createLanguageStore(storage, () => 'fr-CA').get().tag === 'fr-CA')
  mem.set('hub.voiceLanguage', 'klingon')
  check('an unknown stored value is the default again; so is no storage at all', vlang.createLanguageStore(storage, () => phone).get().tag === 'en-US' && vlang.createLanguageStore(null, () => phone).get().tag === 'en-US')

  let clock = 0
  const made = []
  class Looping extends FakeRecognizer { constructor() { super(); made.push(this) } stop() { this.stopped++; this.onend?.() } }
  const got = { final: [], interim: [], ended: 0, errors: [] }
  let tag = 'en-US'
  const dd = voice.createDictation(Looping, () => tag, { onInterim: (t) => got.interim.push(t), onFinal: (t) => got.final.push(t), onEnd: () => got.ended++, onError: (t) => got.errors.push(t) }, { now: () => clock, silenceMs: 60000 })
  dd.start()
  made[0].onresult({ resultIndex: 0, results: [part('first phrase', true)] })
  clock = 5000
  made[0].onend()
  check('when a phrase ends and the person is still listening, a new recognizer starts at once, still listening', made.length === 2 && made[1].started === 1 && dd.listening() && got.ended === 0 && made[1].continuous === false)
  made[1].onresult({ resultIndex: 0, results: [part('second phrase', true)] })
  check('only settled results are added, and each only once, across restarts', got.final.join('|') === 'first phrase|second phrase')
  tag = 'hi-IN'
  clock = 20000
  made[1].onend()
  check('a changed language applies on the next restart', made.length === 3 && made[2].lang === 'hi-IN' && made[0].lang === 'en-US')
  clock = 64000
  made[2].onend()
  check('59 seconds of nothing is still listening (60 s from the last words ends it)', made.length === 4)
  clock = 66000
  made[3].onend()
  check('after 60 seconds of silence it stops by itself, once', made.length === 4 && !dd.listening() && got.ended === 1)
  dd.start()
  const m = made.at(-1)
  dd.stop()
  check('a tap on stop ends it for good, with no restart', !dd.listening() && got.ended === 2 && made.at(-1) === m)
  dd.start()
  made.at(-1).onerror({ error: 'not-allowed' })
  made.at(-1).onend()
  check('a blocked microphone is not retried in a loop', !dd.listening() && got.errors.length === 1)
  const before = made.length
  dd.start()
  made.at(-1).onerror({ error: 'no-speech' })
  made.at(-1).onend()
  check('"no speech" just listens again (until the 60 seconds are up)', made.length === before + 2 && dd.listening() && got.errors.length === 2)
  dd.abort()
  check('the language can also be a plain tag', (() => { const p = []; class P extends FakeRecognizer { constructor() { super(); p.push(this) } } voice.createDictation(P, 'de-DE', { onInterim() {}, onFinal() {}, onEnd() {}, onError() {} }).start(); return p[0].lang === 'de-DE' })())
  const spoken = []
  class U { constructor(t) { this.text = t } }
  const reader = new voice.Reader({ speak: (u) => spoken.push(u), cancel() {} }, U, () => tag)
  reader.toggle('a', 'Hello there.')
  check('reading aloud uses the chosen language at the moment it starts', spoken[0].lang === 'hi-IN')
}
class Throwing extends FakeRecognizer { start() { throw new Error('already started') } }
const log2 = { errors: [], ended: 0 }
voice.createDictation(Throwing, 'en-US', { onInterim() {}, onFinal() {}, onEnd: () => log2.ended++, onError: (t) => log2.errors.push(t) }).start()
check('a recognizer that refuses to start gives a plain message and ends cleanly', log2.errors.length === 1 && log2.ended === 1)
check('dictated words join what is typed with one space', voice.addSpoken('', 'hi') === 'hi' && voice.addSpoken('hi', 'there') === 'hi there' && voice.addSpoken('hi ', ' there ') === 'hi there' && voice.addSpoken('hi', '  ') === 'hi')
check('a saved prompt goes on a new paragraph after what is typed', voice.addPrompt('', 'Do X') === 'Do X' && voice.addPrompt('Hello  \n', 'Do X') === 'Hello\n\nDo X')

console.log('core: reading aloud')
const md = '# Title\n\nSome **bold** and `code` and [a link](https://x.y/z).\n\n```js\nconst a = 1\n```\n\n- one\n- two\n\n> quote'
const say = voice.speakable(md)
check('Markdown symbols are left out of what is read, and code blocks are skipped', say === 'Title Some bold and code and a link. (code skipped) one two quote', say)
check('a long text is read in pieces cut at sentence ends, none over the limit', (() => {
  const text = 'This is a sentence about carts. '.repeat(60)
  const chunks = voice.speechChunks(text, 220)
  return chunks.length > 5 && chunks.every((c) => c.length <= 220) && chunks.every((c) => c.endsWith('.')) && chunks.join(' ') === text.trim()
})())
check('a text with no spaces is still cut', voice.speechChunks('x'.repeat(500), 220).every((c) => c.length <= 220))
const spoken = []
let cancels = 0
class Utter { constructor(t) { this.text = t } }
const speaker = { speak: (u) => spoken.push(u), cancel: () => { cancels++ } }
const reader = new voice.Reader(speaker, Utter, 'en-GB')
let changes = 0
reader.subscribe(() => changes++)
reader.toggle('m1', 'Hello there. '.repeat(40))
check('reading starts at once, in the phone\'s language, with the reply marked as speaking', reader.getSpeaking() === 'm1' && spoken.length > 1 && spoken.every((u) => u.lang === 'en-GB'))
spoken.slice(0, -1).forEach((u) => u.onend())
check('it is still reading until its last piece ends', reader.getSpeaking() === 'm1')
spoken.at(-1).onend()
check('and stops being marked once the last piece ends', reader.getSpeaking() === null)
reader.toggle('m1', 'One piece.')
reader.toggle('m2', 'Another.')
check('starting another reply stops the first (its pieces ending later change nothing)', reader.getSpeaking() === 'm2' && cancels >= 2)
const first = spoken.at(-2)
first.onend()
check('a stopped reading\'s late end does not clear the new one', reader.getSpeaking() === 'm2')
reader.toggle('m2', 'Another.')
check('a second tap on the same reply stops it', reader.getSpeaking() === null && changes > 3)
reader.toggle('m3', '```\nonly code\n```')
check('a reply with nothing to say aloud but code reads the note, not nothing', reader.getSpeaking() === 'm3')
reader.stop()

console.log('core: saved prompts')
check('a prompt needs text, and gets its first line as the title when none is typed', checkPrompt('', '  ', 0, false).ok === false && checkPrompt('', 'Summarise the diff\nin three lines', 0, false).title === 'Summarise the diff' &&
  checkPrompt('  Mine ', 'x', 0, false).title === 'Mine' && titleFrom('y'.repeat(100)).length === 60)
check('too long a prompt is refused in plain words (20 KB), by bytes not letters', checkPrompt('t', 'é'.repeat(11000), 0, false).ok === false && checkPrompt('t', 'a'.repeat(20000), 0, false).ok === true)
check('the 200th is kept, the 201st is refused, but editing one of 200 is fine', checkPrompt('t', 'x', MAX_PROMPTS - 1, false).ok && !checkPrompt('t', 'x', MAX_PROMPTS, false).ok && checkPrompt('t', 'x', MAX_PROMPTS, true).ok)

console.log('core: export and print')
const items = printableOf([
  { kind: 'user', text: 'Run the tests', images: 1, attachments: [{ name: 'a.png' }] },
  { kind: 'thinking', text: 'hm' },
  { kind: 'tool', name: 'Bash', input: { command: 'npm test\n--silent' } },
  { kind: 'tool-result', ok: true, text: 'lots of output' },
  { kind: 'tool', name: 'Edit', input: { file_path: 'C:\\code\\shop\\src\\cart.ts' } },
  { kind: 'assistant', text: 'All green.' },
  { kind: 'assistant', text: '  ' },
])
check('a printed chat has what was said and one line per tool step; thinking and tool output are left out', items.map((i) => i.kind).join() === 'user,step,step,assistant' &&
  items[1].text === 'Ran: npm test --silent' && items[2].text === 'Edited cart.ts' && items[0].images === 2)
check('other tools get their name and a short look', stepLine({ kind: 'tool', name: 'Grep', text: 'total' }) === 'Grep: total' && stepLine({ kind: 'tool', name: 'Write', input: { file_path: '/a/b.md' } }) === 'Wrote b.md')
check('sharing is offered only where the browser can share a file', canShareFile({ share() {}, canShare: () => true }, {}) && !canShareFile({ share() {} }, {}) && !canShareFile({}, {}) &&
  !canShareFile({ share() {}, canShare: () => false }, {}) && !canShareFile({ share() {}, canShare() { throw new Error('x') } }, {}))
check('a shared file\'s name is safe on any phone or PC', safeFileName('a/b:c*?.md') === 'a b c .md' && safeFileName('///') === 'chat.md' && safeFileName(BIDI_MIX + '.md') === 'abcdef.md' && !lone(safeFileName('🙂'.repeat(150))))
check('what is shared is plain text named .txt (Chrome on Android refuses .md and text/markdown)', SHARE_TYPE === 'text/plain' && shareName('Fix the parser.md') === 'Fix the parser.txt' && shareName('') === 'chat.txt' && shareName('a/b.md') === 'a b.txt' && shareName('x'.repeat(300)).length === 100)

const mdText = '# Hi\n\n**bold** and `code` and [a link](https://x.y)\n\n```js\nlet a = 1\n```'
check('printed text has no Markdown marks, keeps code lines, writes links out', plainText(mdText) === 'Hi\n\nbold and code and a link (https://x.y)\n\nlet a = 1', plainText(mdText))

console.log('core: confirmations')
check('archiving asks first and says nothing is deleted; deleting a saved prompt warns it can\'t be undone', /Nothing is deleted/.test(confirmations.archive('x').description) && confirmations.archive('My chat').quote === 'My chat' &&
  confirmations.deletePrompt('P').destructive === true && /can't be undone/.test(confirmations.deletePrompt('P').description))

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
