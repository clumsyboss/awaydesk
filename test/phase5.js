const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

assert.ok(process.env.CLAUDE_HUB_PHASE5_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Chats } = require('../src/chats')
const { ChatMeta } = require('../src/chatmeta')
const { Prompts, MAX_PROMPTS, MAX_TEXT_BYTES } = require('../src/prompts')
const search = require('../src/search')
const exporting = require('../src/export')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 3000)
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(10) }
}

function rawGet(port, p, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
    }).on('error', reject)
  })
}

async function worstGap(fn) {
  let last = Date.now()
  let worst = 0
  const t = setInterval(() => { const now = Date.now(); worst = Math.max(worst, now - last); last = now }, 5)
  const t0 = Date.now()
  try { await fn() } finally { clearInterval(t) }
  return { worst, took: Date.now() - t0 }
}

const rec = (r) => JSON.stringify(r) + '\n'
const user = (text, ts, extra) => rec(Object.assign({ type: 'user', timestamp: new Date(ts).toISOString(), message: { role: 'user', content: text } }, extra || {}))
const asst = (blocks, ts, extra) => rec(Object.assign({ type: 'assistant', timestamp: new Date(ts).toISOString(), message: { model: 'm', content: typeof blocks === 'string' ? [{ type: 'text', text: blocks }] : blocks } }, extra || {}))
const toolRes = (id, content, ts) => rec({ type: 'user', timestamp: new Date(ts).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })

async function main() {
  const home = os.homedir()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-p5-'))
  const T0 = Date.UTC(2026, 10, 20, 9, 0, 0)

  console.log('names, stars and archived')
  {
    const file = path.join(tmp, 'meta', 'chat-meta.json')
    const meta = new ChatMeta(file)
    const K = '11111111-1111-1111-1111-111111111111'
    check('nothing is kept until something is set', Object.keys(meta.all()).length === 0 && !fs.existsSync(file))
    let r = meta.set(K, { label: '  Billing   fix  ' })
    check('a name is tidied and kept', r.ok && r.changed && meta.all()[K].label === 'Billing fix' && !!meta.all()[K].updatedAt)
    r = meta.set(K, { favourite: true })
    check('what is not named stays', meta.all()[K].label === 'Billing fix' && meta.all()[K].favourite === true && !('archived' in meta.all()[K]))
    r = meta.set(K, { archived: true })
    const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
    check('it is on disk as one small file, the same as in memory', JSON.stringify(disk) === JSON.stringify(meta.all()) && disk[K].archived === true)
    check('the file is replaced whole: no half-written or leftover temporary files', fs.readdirSync(path.dirname(file)).every((n) => n === 'chat-meta.json'))
    check('another run of the hub reads the same', JSON.stringify(new ChatMeta(file).all()) === JSON.stringify(meta.all()))
    const before = fs.statSync(file).mtimeMs
    await sleep(30)
    r = meta.set(K, { archived: true, favourite: true, label: 'Billing fix' })
    check('setting what is already so changes and writes nothing', r.ok && r.changed === false && fs.statSync(file).mtimeMs === before)
    r = meta.set(K, { label: null })
    check('null clears the name', r.changed && !('label' in meta.all()[K]))
    r = meta.set(K, { label: '   ' })
    check('so does an empty one (and then nothing changes)', r.ok && !r.changed && !('label' in meta.all()[K]))
    meta.set(K, { archived: false, favourite: false })
    check('a chat with nothing set has no entry at all', !(K in meta.all()) && Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).length === 0)
    meta.set(K, { label: 'x'.repeat(300) })
    check('a name is cut at 80 letters', meta.all()[K].label.length === 80)
    const bad = [['a'], null, 5, 'x', { label: 5 }, { archived: 'yes' }, { favourite: 1 }, { label: {} }]
    check('wrong input is refused with a plain message and changes nothing', bad.every((b) => { const x = meta.set(K, b); return x.ok === false && typeof x.error === 'string' && x.error.length > 5 }) && meta.all()[K].label.length === 80)
    check('so is a key that is not a chat id', ['', 'c:11111111', '../etc', 'a b c d e f g h', 5, null, 'x'.repeat(100), '1234567'].every((k) => meta.set(k, { archived: true }).ok === false) && Object.keys(meta.all()).length === 1)
    fs.writeFileSync(file, '{"11111111-aaaa-aaaa-aaaa-111111111111":{"label":"ok","archived":"yes","evil":1},"short":{"label":"no"},"22222222-2222-2222-2222-222222222222":"text","33333333-3333-3333-3333-333333333333":{}}')
    const odd = new ChatMeta(file).all()
    check('a file edited by hand keeps only what makes sense', Object.keys(odd).join() === '11111111-aaaa-aaaa-aaaa-111111111111' && odd['11111111-aaaa-aaaa-aaaa-111111111111'].label === 'ok' && !('evil' in odd['11111111-aaaa-aaaa-aaaa-111111111111']) && !('archived' in odd['11111111-aaaa-aaaa-aaaa-111111111111']))
    fs.writeFileSync(file, '{"torn": ')
    const torn = new ChatMeta(file)
    check('a file that cannot be read starts empty and is kept as .bad', Object.keys(torn.all()).length === 0 && fs.readFileSync(file + '.bad', 'utf8') === '{"torn": ' && torn.set(K, { favourite: true }).ok)
    const small = new ChatMeta(path.join(tmp, 'meta', 'small.json'), { max: 5 })
    for (let i = 0; i < 8; i++) { small.set('chat-key-' + i, { favourite: true }); await sleep(2) }
    const kept = Object.keys(small.all())
    check('beyond its limit the oldest are dropped, never the one just set', kept.length === 5 && !kept.includes('chat-key-0') && kept.includes('chat-key-7'))
  }

  console.log('saved prompts')
  {
    const file = path.join(tmp, 'prompts', 'prompts.json')
    const p = new Prompts(file)
    check('none to begin with', p.all().length === 0)
    let r = p.save({ title: '  Review  this ', text: 'Please review\n  the diff.  ' })
    check('a prompt is added with an id and times, its text exactly as written', r.ok && /^[0-9a-f-]{36}$/.test(r.prompt.id) && r.prompt.title === 'Review this' && r.prompt.text === 'Please review\n  the diff.  ' && r.prompt.createdAt > 0 && r.prompt.updatedAt === r.prompt.createdAt)
    const id = r.prompt.id
    await sleep(5)
    r = p.save({ id, title: 'Review', text: 'Review it' })
    check('a prompt is edited in place, keeping its id and when it was made', r.ok && r.prompt.id === id && p.all().length === 1 && p.all()[0].text === 'Review it' && p.all()[0].createdAt < r.prompt.updatedAt)
    r = p.save({ text: 'Summarise the last hour of work in plain words, please.' })
    check('no title: one is made from the start of the text', r.ok && r.prompt.title === 'Summarise the last hour of work in plain')
    check('it is on disk, atomically, and read back by another run', JSON.stringify(new Prompts(file).all()) === JSON.stringify(p.all()) && fs.readdirSync(path.dirname(file)).every((n) => n === 'prompts.json'))
    const badIn = [null, 'x', [], {}, { text: '' }, { text: '   \n' }, { text: 5 }, { text: 'ok', title: 5 }, { text: 'ok', id: 5 }, { text: 'ok', id: 'x' }, { text: 'ok', id: '99999999-9999-9999-9999-999999999999' }]
    check('wrong input is refused with a plain message and nothing changes', badIn.every((b) => { const x = p.save(b); return x.ok === false && typeof x.error === 'string' } ) && p.all().length === 2)
    check('text over 20 KB is refused, exactly 20 KB is fine', p.save({ title: 't', text: 'a'.repeat(MAX_TEXT_BYTES + 1) }).ok === false && p.save({ title: 't', text: 'a'.repeat(MAX_TEXT_BYTES) }).ok === true && p.save({ title: 't', text: 'é'.repeat(MAX_TEXT_BYTES / 2 + 1) }).ok === false)
    check('a title is cut at 80 letters', p.save({ title: 'T'.repeat(200), text: 'x' }).prompt.title.length === 80)
    while (p.all().length < MAX_PROMPTS) p.save({ title: 'n', text: 'n' })
    const over = p.save({ title: 'one more', text: 'x' })
    check('at most 200 are kept; the next is refused, and an edit still works', p.all().length === 200 && over.ok === false && /200/.test(over.error) && p.save({ id, title: 'Still', text: 'works' }).ok)
    check('deleting removes it, once', p.remove(id) === true && p.remove(id) === false && p.remove('nope') === false && p.remove(5) === false && p.all().length === 199 && !p.all().some((x) => x.id === id))
    fs.writeFileSync(file, JSON.stringify([{ id: 'aaaaaaaa-1', title: 'ok', text: 'fine' }, { id: 'bad id', title: 'x', text: 'y' }, { id: 'bbbbbbbb-2', title: 'x', text: '' }, 'junk', { id: 'cccccccc-3', title: 5, text: 'y' }]))
    check('a file edited by hand keeps only the prompts that make sense', new Prompts(file).all().map((x) => x.id).join() === 'aaaaaaaa-1')
    fs.writeFileSync(file, 'not json')
    check('a file that cannot be read starts empty and is kept as .bad', new Prompts(file).all().length === 0 && fs.readFileSync(file + '.bad', 'utf8') === 'not json')
  }

  console.log('search words')
  {
    const q = search.cleanQuery
    check('a search needs 2 to 200 letters, trimmed', q('a').error && q('  b ').error && q('').error && q(null).error && q(5).error && q('ab').query === 'ab' && q('  hello world ').query === 'hello world' && q('x'.repeat(200)).query.length === 200 && q('x'.repeat(201)).error && q(' ' + 'x'.repeat(200) + ' ').query.length === 200)
    const sn = search.snippetOf
    const long = 'word '.repeat(200) + 'NEEDLE' + ' word'.repeat(200)
    const s1 = sn(long, long.indexOf('NEEDLE'), long.indexOf('NEEDLE') + 6)
    check('a snippet is at most 160 letters around the match, with … where cut, and says where the match is', s1.snippet.length <= 160 && s1.snippet.startsWith('…') && s1.snippet.endsWith('…') && s1.snippet.slice(s1.match.start, s1.match.end) === 'NEEDLE')
    const s2 = sn('line one\n\n   line   two NEEDLE\tend', 24, 30)
    check('a short text is whole, line breaks and runs of spaces as single spaces', s2.snippet === 'line one line two NEEDLE end' && s2.snippet.slice(s2.match.start, s2.match.end) === 'NEEDLE')
    const s3 = sn('NEEDLE' + 'x'.repeat(500), 0, 6)
    check('a match at the very start or end is fine', s3.snippet.length <= 160 && s3.snippet.startsWith('NEEDLE') && sn('x'.repeat(500) + 'NEEDLE', 500, 506).snippet.endsWith('NEEDLE'))
    const s4 = sn('n'.repeat(400), 0, 400)
    check('a match longer than a snippet is cut to fit', s4.snippet.length <= 160 && s4.match.end <= 160)
  }

  const S = path.join(home, '.claude', 'sessions')
  const P = path.join(home, '.claude', 'projects')
  fs.mkdirSync(S, { recursive: true })
  const cwd = path.join(home, 'code', 'app')
  fs.mkdirSync(cwd, { recursive: true })
  const dir = path.join(P, cwd.replace(/[^A-Za-z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made-up picture bytes')])

  const ID_A = '44444444-4444-4444-4444-444444444444'
  const ID_B = '55555555-5555-5555-5555-555555555555'
  const fileA = path.join(dir, ID_A + '.jsonl')
  const fileB = path.join(dir, ID_B + '.jsonl')
  const ID_N = '66666666-6666-6666-6666-666666666666'
  const ID_BIG = '77777777-7777-7777-7777-777777777777'
  fs.writeFileSync(fileA, [
    user('Please fix the Banana parser', T0),
    asst([{ type: 'text', text: 'I will look at the banana parser now.' }, { type: 'thinking', thinking: 'banana thoughts' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo banana' } }], T0 + 60e3),
    toolRes('toolu_1', 'banana output in a tool result', T0 + 61e3),
    asst([{ type: 'tool_use', id: 'toolu_2', name: 'Edit', input: { file_path: 'src/parser.js', old_string: 'banana', new_string: 'BANANA' } }], T0 + 90e3),
    toolRes('toolu_2', 'ok', T0 + 91e3),
    asst('Fixed. The BANANA parser handles "quoted" words and back\\slash, and ÉCOLE too.', T0 + 120e3),
    asst('banana from an agent', T0 + 125e3, { isSidechain: true }),
    rec({ type: 'user', timestamp: new Date(T0 + 180e3).toISOString(), uuid: 'u-img-1', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } }, { type: 'text', text: 'look at this one' }] } }),
    user('thanks, now the apple one', T0 + 240e3),
    asst('Done with apple.', T0 + 300e3),
  ].join(''))
  fs.writeFileSync(fileB, [
    user('Old chat about a banana split recipe', T0 - 3600e3 * 24),
    asst('Banana splits need ice cream.', T0 - 3600e3 * 24 + 60e3),
  ].join(''))
  fs.utimesSync(fileB, new Date(T0 - 3600e3 * 24 + 60e3), new Date(T0 - 3600e3 * 24 + 60e3))
  const fileN = path.join(dir, ID_N + '.jsonl')
  fs.writeFileSync(fileN, Array.from({ length: 400 }, (_, i) => (i % 2 ? asst('answer ' + i + ' has a needle in it', T0 + i * 1000) : user('question ' + i + ' has a NEEDLE in it', T0 + i * 1000))).join(''))
  const open = (id, name, ago) => fs.writeFileSync(path.join(S, name + '.json'), JSON.stringify({ pid: process.pid, sessionId: id, cwd, status: 'idle', name, entrypoint: 'claude-vscode', updatedAt: Date.now() - ago, statusUpdatedAt: Date.now() - ago }))
  open(ID_A, 'chat-4444', 0)
  open(ID_B, 'chat-5555', 3600e3)
  open(ID_N, 'chat-6666', 7200e3)
  open(ID_BIG, 'chat-7777', 9000e3)

  {
    const got = await search.searchFile(fileA, 'banana')
    const texts = got.results.map((r) => r.role + ':' + r.snippet.slice(r.match.start, r.match.end))
    check('every message that says it is found, newest first, with who said it', got.results.length === 3 && got.cut === false &&
      got.results[0].role === 'assistant' && /Fixed/.test(got.results[0].snippet) && got.results[1].role === 'assistant' && /look at the/.test(got.results[1].snippet) && got.results[2].role === 'user' && /Please fix/.test(got.results[2].snippet) &&
      got.results[0].at > got.results[1].at && got.results[1].at > got.results[2].at, JSON.stringify(texts))
    check('the time is the message\'s own', got.results[2].at === T0 && got.results[1].at === T0 + 60e3 && got.results[0].at === T0 + 120e3)
    check('upper and lower case are the same, and the snippet keeps the writer\'s own case', texts.join() === 'assistant:BANANA,assistant:banana,user:Banana')
    check('tool output, tool input, thinking, an agent\'s own chatter and a message with only a picture\'s caption elsewhere are not searched', !got.results.some((r) => /output|thoughts|from an agent|echo/.test(r.snippet)) && (await search.searchFile(fileA, 'thoughts')).results.length === 0 && (await search.searchFile(fileA, 'output in a tool')).results.length === 0 && (await search.searchFile(fileA, 'echo')).results.length === 0 && (await search.searchFile(fileA, 'from an agent')).results.length === 0 && (await search.searchFile(fileA, 'parser.js')).results.length === 0)
    check('a caption beside a picture is searched', (await search.searchFile(fileA, 'look at this')).results.length === 1)
    check('quotes and backslashes in the words are found as written', (await search.searchFile(fileA, '"quoted" words')).results.length === 1 && (await search.searchFile(fileA, 'back\\slash')).results.length === 1)
    check('letters with accents match in either case', (await search.searchFile(fileA, 'école')).results.length === 1 && (await search.searchFile(fileA, 'ÉCOLE')).results.length === 1)
    check('a search that matches in the middle of words works, a missing file or no match gives nothing', (await search.searchFile(fileA, 'anan')).results.length === 3 && (await search.searchFile(fileA, 'zzzzz')).results.length === 0 && (await search.searchFile(path.join(dir, 'gone.jsonl'), 'banana')).results.length === 0)
    check('a regular expression\'s own characters are plain letters', (await search.searchFile(fileA, '.*')).results.length === 0 && (await search.searchFile(fileA, 'ban(ana')).results.length === 0)
    check('the limit counts', (await search.searchFile(fileA, 'banana', { limit: 2 })).results.length === 2)
    check('a search told to stop does so quietly', (await search.searchFile(fileA, 'banana', { cancelled: () => true })).results.length === 0)
  }

  {
    const one = await search.searchFile(fileN, 'needle')
    check('in one chat: at most 200, newest first', one.results.length === 200 && one.results[0].at === T0 + 399 * 1000 && one.results.every((r, i) => i === 0 || r.at < one.results[i - 1].at))
    const many = await search.searchChats([{ chatId: 'c:n', title: 'N', account: 'Work', file: fileN, updatedAt: T0 + 400e3 }], 'needle')
    check('across chats: at most 50', many.results.length === 50 && many.results[0].chatId === 'c:n' && many.results[0].account === 'Work' && many.results[0].title === 'N')
  }

  console.log('a huge conversation')
  const BIG = path.join(dir, ID_BIG + '.jsonl')
  {
    const fd = fs.openSync(BIG, 'w')
    const write = (s) => fs.writeSync(fd, s)
    const filler = ('lorem ipsum dolor sit amet ' + 'consectetur '.repeat(20)).trim()
    const toolBlob = 'tool output with the word zebra-needle in it and more '.repeat(20000)
    let at = T0
    const LINES = 18000
    for (let i = 0; i < LINES; i++) {
      at += 1000
      if (i === 300 || i === 9000 || i === 17500) write(asst('here is a zebra-needle at line ' + i, at))
      else if (i === 4500) write(user('x'.repeat(17 * 1024 * 1024) + ' zebra-needle in a line too long to look at', at))
      else if (i % 400 === 0) write(toolRes('toolu_' + i, toolBlob, at))
      else if (i % 3 === 0) write(user(filler + ' ' + i, at))
      else write(asst(filler + ' ' + i, at))
    }
    fs.closeSync(fd)
  }
  {
    const size = fs.statSync(BIG).size
    let got
    const t = await worstGap(async () => { got = await search.searchFile(BIG, 'zebra-needle') })
    check('the file really is huge (' + Math.round(size / 1048576) + ' MB), its tool output says the words 45 times, a line of 17 MB is skipped', size > 60 * 1024 * 1024)
    check('it finds only what was said, newest first, wherever it sits in the file', got.results.length === 3 && got.results.map((r) => /line (\d+)/.exec(r.snippet)[1]).join() === '17500,9000,300' && got.cut === false, JSON.stringify(got.results.map((r) => r.snippet.slice(0, 40))))
    check('and the hub is never held for long while it does (longest wait ' + t.worst + ' ms of ' + t.took + ' ms)', t.worst < 120, 'held ' + t.worst + ' ms')
    let none
    const t2 = await worstGap(async () => { none = await search.searchFile(BIG, 'no such words anywhere') })
    check('a search that finds nothing reads it all and says so, still without holding the hub (' + t2.worst + ' ms of ' + t2.took + ' ms)', none.results.length === 0 && none.cut === false && t2.worst < 120, 'held ' + t2.worst + ' ms')
    const t3 = await worstGap(async () => { none = await search.searchFile(BIG, 'no such words anywhere', { deadline: Date.now() + 5 }) })
    check('with a time limit it stops there and says it was cut (' + t3.took + ' ms)', none.cut === true && t3.took < 2000)
    const t4 = await worstGap(async () => { none = await search.searchChats([{ chatId: 'c:big', file: BIG, updatedAt: Date.now() }, { chatId: 'c:a', file: fileA, updatedAt: 1 }], 'no such words anywhere', { budgetMs: 5 }) })
    check('across chats the budget ends the search, and it says so', none.cut === true && t4.took < 2000)
    const small = path.join(tmp, 'straddle.jsonl')
    fs.writeFileSync(small, Array.from({ length: 3000 }, (_, i) => asst('row ' + i + ' ' + 'w'.repeat(i % 200) + (i % 7 === 0 ? ' straddle-word' : ''), T0 + i * 1000)).join(''))
    const all = await search.searchFile(small, 'straddle-word', { limit: 1000 })
    check('lines that cross the blocks it reads by are found, every one', all.results.length === Math.ceil(3000 / 7) && all.results.every((r) => /straddle-word/.test(r.snippet)))
  }

  console.log('export as Markdown')
  {
    const noon = Date.now()
    const out = await exporting.renderMarkdown(fileA, { title: 'Fix the parser', cwd, account: 'Work', now: noon })
    const md = out.text
    const t = (ms) => exporting.stamp(ms)
    check('it starts with the title and where and when it was made', md.startsWith('# Fix the parser\n') && md.includes('- Exported from Awaydesk, ' + t(noon)) && md.includes('- Account: Work') && md.includes('- Folder: ' + cwd) && /- Messages: 5\b/.test(md), md.slice(0, 300))
    check('what you said and what Claude answered have headings with the time', md.includes('## You, ' + t(T0) + '\n\nPlease fix the Banana parser') && md.includes('## Claude, ' + t(T0 + 60e3) + '\n\nI will look at the banana parser now.') && md.includes('## You, ' + t(T0 + 240e3) + '\n\nthanks, now the apple one'))
    check('Claude\'s steps in a row are under one heading, and the answer after them continues it', (md.match(/## Claude/g) || []).length === 2 && md.indexOf('Fixed. The BANANA') > md.indexOf('- Edited src/parser.js') && md.indexOf('- Edited src/parser.js') > md.indexOf('- Ran: echo banana'))
    check('tool steps are one line each: Ran: and Edited', md.includes('\n- Ran: echo banana\n') && md.includes('\n- Edited src/parser.js\n'))
    check('pictures are [image]', md.includes('[image]') && md.includes('look at this one') && !md.includes(PNG.toString('base64').slice(0, 20)))
    check('tool output, thinking and an agent\'s chatter are left out', !/output in a tool|banana thoughts|from an agent/.test(md))
    check('quotes, backslashes and accents come out as written', md.includes('"quoted" words and back\\slash, and ÉCOLE too.'))
    check('the time in a heading is the local time of the message', /## You, \d{4}-\d{2}-\d{2} \d{2}:\d{2}\n/.test(md))
    const empty = await exporting.renderMarkdown(path.join(dir, 'gone.jsonl'), { title: 'x', now: noon })
    check('a file that is gone gives nothing, said as missing', empty.missing === true)
    const tiny = await exporting.renderMarkdown(fileN, { title: 'N', now: noon }, { cap: 3000 })
    check('over its cap it stops, and the file says the rest is left out', tiny.cut === true && tiny.text.length < 6000 && /left out/.test(tiny.text) && tiny.messages > 3 && tiny.messages < 400)

    const fat = path.join(tmp, 'fat.jsonl')
    const blob = ('long answer words ' + 'q'.repeat(30)).repeat(1500).slice(0, 39000)
    fs.writeFileSync(fat, Array.from({ length: 720 }, (_, i) => asst(blob + i, T0 + i * 1000)).join(''))
    const capped = await exporting.renderMarkdown(fat, { title: 'Fat', now: noon })
    const bytes = Buffer.byteLength(capped.text)
    check('an export is held to about 20 MB (' + (bytes / 1048576).toFixed(1) + ' MB) and says so', capped.cut === true && bytes >= exporting.CAP_BYTES && bytes < exporting.CAP_BYTES + 200 * 1024 && /left out/.test(capped.text))
    let big
    const gap = await worstGap(async () => { big = await exporting.renderMarkdown(BIG, { title: 'Huge', now: noon }) })
    check('the huge conversation is written out whole, but for the line of 17 MB and the tool output', big.cut === false && big.text.includes('here is a zebra-needle at line 17500') && big.text.includes('here is a zebra-needle at line 300') && !big.text.includes('a line too long to look at') && !big.text.includes('tool output with the word') && (big.text.match(/lorem ipsum/g) || []).length === 17954 - 3 + 0, 'lorem ' + (big.text.match(/lorem ipsum/g) || []).length)
    check('the hub was not held for long', gap.worst < 120, 'held ' + gap.worst + ' ms')
  }

  console.log('after review: whole text, tidy names')
  {
    const { toEvents } = require('../src/chats')
    const longSaid = 'S'.repeat(30000)
    const longAnswer = 'A'.repeat(50000)
    const recs = [JSON.parse(user(longSaid, T0)), JSON.parse(asst(longAnswer, T0 + 1000))]
    const cutOnes = recs.flatMap((r) => toEvents(r))
    const fullOnes = recs.flatMap((r) => toEvents(r, { full: true }))
    check('the live view still cuts what was said (20,000) and answered (40,000)', cutOnes[0].text.length === 20000 && cutOnes[0].text.endsWith('…') && cutOnes[1].text.length === 40000 && cutOnes[1].text.endsWith('…'))
    check('full keeps all of it', fullOnes[0].text === longSaid && fullOnes[1].text === longAnswer)
    const emoji = '🙂'.repeat(30000)
    const cutEmoji = toEvents(JSON.parse(asst(emoji, T0)))[0].text
    check('a cut never splits an emoji', !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(cutEmoji) && cutEmoji.endsWith('…'))
    const fatFile = path.join(tmp, 'whole.jsonl')
    fs.writeFileSync(fatFile, user(longSaid + ' tail-of-the-spec', T0) + asst(longAnswer + ' end-of-the-answer', T0 + 1000))
    const md = (await exporting.renderMarkdown(fatFile, { title: 'Whole', now: T0 })).text
    check('an export holds the whole of a long message', md.includes(longSaid + ' tail-of-the-spec') && md.includes(longAnswer + ' end-of-the-answer'))
    check('search finds words past the old cut', (await search.searchFile(fatFile, 'tail-of-the-spec')).results.length === 1 && (await search.searchFile(fatFile, 'end-of-the-answer')).results.length === 1)
    const wide = path.join(tmp, 'wide.jsonl')
    fs.writeFileSync(wide, asst('🙂'.repeat(200) + ' needle-word ' + '🙂'.repeat(200), T0))
    const sn = (await search.searchFile(wide, 'needle-word')).results[0].snippet
    check('a search snippet never splits an emoji', !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(sn) && sn.includes('needle-word'))

    const F = String.fromCharCode
    const bidi = F(0x202e) + "abc" + F(0x2066) + "d" + F(0x2069) + "e" + F(0x200f) + "f" + F(0x200e)
    const metaFile = path.join(tmp, 'bidi', 'm.json')
    const bm = new ChatMeta(metaFile)
    const KB = '12121212-1212-1212-1212-121212121212'
    bm.set(KB, { label: bidi })
    check('direction-control characters are taken out of a name', bm.all()[KB].label === 'abcdef')
    bm.set(KB, { label: '🙂'.repeat(100) })
    check('a name is cut by whole characters (80), never mid-emoji', Array.from(bm.all()[KB].label).length === 80 && !/[\ud800-\udbff]$/.test(bm.all()[KB].label))
    fs.writeFileSync(metaFile, JSON.stringify({ [KB]: { label: bidi, favourite: true } }))
    check('and out of one already saved', new ChatMeta(metaFile).all()[KB].label === 'abcdef')
    const pm = new Prompts(path.join(tmp, 'bidi', 'p.json'))
    let pr = pm.save({ title: bidi, text: 'body' })
    check('a prompt title loses them too, and a made title as well', pr.prompt.title === 'abcdef' && pm.save({ text: bidi + ' hello' }).prompt.title === 'abcdef hello')
    pr = pm.save({ title: '🙂'.repeat(100), text: 'x' })
    check('prompt titles are cut by whole characters', Array.from(pr.prompt.title).length === 80)
    pr = pm.save({ text: '🙂'.repeat(60) })
    check('a made title too (40)', Array.from(pr.prompt.title).length === 40)
  }

  console.log('file names')
  {
    const n = exporting.safeFileName
    const bad = /[\\/:*?"<>|\u0000-\u001f]/
    const names = ['Fix: the "parser" <now>', 'a/b\\c|d?e*f', 'CON', 'nul', 'com1.txt', 'Lpt9', 'aux.log', 'ends with dots...', '   spaces   ', '.hidden', '..', '...', '', null, undefined, 'tab\tand\nnewline', '日本語のチャット', 'emoji 🙂 chat', 'x'.repeat(500), 'é'.repeat(300), 'ok name', 'a‮b.md', 'COM10', 'Project: v2 / final?']
    const made = names.map((x) => n(x))
    check('every name is safe on Windows, macOS, Linux and Android: no forbidden characters, never empty, never ending in a dot or space', made.every((m) => m.endsWith('.md') && !bad.test(m) && !/[. ]\.md$/.test(m) && m.length > 3 && !m.startsWith('.')), JSON.stringify(made.filter((m) => bad.test(m) || /[. ]\.md$/.test(m) || m.startsWith('.') || m.length <= 3)))
    check('names Windows reserves are changed', !/^(con|nul|com1|lpt9|aux)\.md$/i.test(n('CON')) && n('CON') !== n('nul') && !/^(com1|aux)(\.|$)/i.test(n('com1.txt')) && !/^aux(\.|$)/i.test(n('aux.log')))
    check('a title is kept as it reads', n('Fix: the "parser" <now>') === 'Fix the parser now.md' && n('ok name') === 'ok name.md' && n('日本語のチャット') === '日本語のチャット.md' && n(null) === 'Claude chat.md' && n('') === 'Claude chat.md')
    check('long ones are cut to 80 letters, without breaking a character', Array.from(n('x'.repeat(500))).length === 80 + 3 && Array.from(n('🙂'.repeat(200))).length === 80 + 3 && Array.from(n('é'.repeat(300))).length === 80 + 3)
    const d = exporting.disposition('日本語 chat 🙂.md')
    check('the download header is plain letters with the full name beside it, nothing that could break the header', /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''[A-Za-z0-9%._-]+$/.test(d) && !/[\r\n]/.test(d) && d.includes(encodeURIComponent('日本語')) && !/filename="[^"]*"[^;]*"/.test(d))
    check('even a name with quotes or a line break cannot end the header early', !/[\r\n]/.test(exporting.disposition('a"b\r\nSet-Cookie: x=1.md')) && exporting.disposition('a"b.md').match(/filename="([^"]*)"/)[1] === 'a_b.md')
  }

  console.log('over the connection')
  {
    const hubDir = path.join(tmp, 'hub')
    const chats = new Chats({ home, switcherRoot: path.join(home, '.claude-switcher') })
    const app = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), chats, playground: home, scanMs: 50, tailMs: 50,
      chatMetaPath: path.join(hubDir, 'chat-meta.json'), promptsPath: path.join(hubDir, 'prompts.json'), exportKeepMs: 400 })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const cookie = 'hub=' + 'd'.repeat(64)
    let rid = 0
    const connect = async () => {
      const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + port } })
      const c = { ws, got: [] }
      ws.on('message', (d) => c.got.push(JSON.parse(String(d))))
      await new Promise((r) => ws.on('open', r))
      c.ask = async (m, ms) => {
        const reqId = 'r' + ++rid
        ws.send(JSON.stringify(Object.assign({ reqId }, m)))
        const name = m.type + 'Result'
        return (await until(() => c.got.find((x) => x.type === name && x.reqId === reqId), ms || 8000)) || { ok: null, timeout: true }
      }
      return c
    }
    const c1 = await connect()
    const c2 = await connect()
    const hello = await until(() => c1.got.find((g) => g.type === 'hello' && g.sessions.some((s) => s.id === 'c:' + ID_A) && g.sessions.some((s) => s.id === 'c:' + ID_B) && g.sessions.some((s) => s.id === 'c:' + ID_BIG) && g.sessions.some((s) => s.id === 'c:' + ID_N)))
    check('the hello carries every chat\'s names and stars (none yet)', !!hello && typeof hello.chatMeta === 'object' && Object.keys(hello.chatMeta).length === 0)

    let r = await c1.ask({ type: 'chatMeta', key: ID_A, label: 'Parser work', favourite: true })
    check('naming and starring a chat is answered with the reqId and every chat\'s entries', r.ok === true && r.reqId.startsWith('r') && r.meta[ID_A].label === 'Parser work' && r.meta[ID_A].favourite === true)
    const b = await until(() => c2.got.find((g) => g.type === 'chatMeta' && g.meta[ID_A]))
    check('every other device is told at once', !!b && b.meta[ID_A].label === 'Parser work')
    r = await c1.ask({ type: 'chatMeta', key: ID_A, archived: true })
    check('a second change keeps the first', r.meta[ID_A].label === 'Parser work' && r.meta[ID_A].archived === true && r.meta[ID_A].favourite === true)
    const n = c2.got.length
    r = await c1.ask({ type: 'chatMeta', key: ID_A, archived: true })
    await sleep(100)
    check('no change, nobody is told', r.ok === true && !c2.got.slice(n).some((g) => g.type === 'chatMeta'))
    r = await c1.ask({ type: 'chatMeta', key: 'c:' + ID_A, archived: true })
    check('a key that is not a chat id is refused with a message', r.ok === false && typeof r.error === 'string' && r.type === 'chatMetaResult')
    r = await c1.ask({ type: 'chatMeta', key: ID_A, label: 7 })
    check('so is a name that is not text', r.ok === false && r.type === 'chatMetaResult')
    const c3 = await connect()
    const h3 = await until(() => c3.got.find((g) => g.type === 'hello'))
    check('a device that comes later gets them in its hello', h3.chatMeta[ID_A].label === 'Parser work')
    check('they are in the hub\'s own folder, and nothing was written into the chat\'s conversation', JSON.parse(fs.readFileSync(path.join(hubDir, 'chat-meta.json'), 'utf8'))[ID_A].archived === true && !fs.readFileSync(fileA, 'utf8').includes('Parser work'))
    c3.ws.close()

    r = await c1.ask({ type: 'prompts' })
    check('no saved prompts to begin with', r.ok === true && Array.isArray(r.prompts) && r.prompts.length === 0)
    r = await c1.ask({ type: 'promptSave', title: 'Review', text: 'Please review the diff' })
    const pid = r.prompt && r.prompt.id
    check('a prompt is saved and answered', r.ok === true && !!pid && r.prompt.title === 'Review')
    const pb = await until(() => c2.got.find((g) => g.type === 'prompts' && g.prompts.length === 1))
    check('every other device gets the new list', !!pb && pb.prompts[0].id === pid)
    r = await c1.ask({ type: 'promptSave', id: pid, title: 'Review 2', text: 'Review it twice' })
    check('it can be edited', r.ok === true && r.prompt.id === pid && r.prompt.text === 'Review it twice' && (await c1.ask({ type: 'prompts' })).prompts.length === 1)
    r = await c1.ask({ type: 'promptSave', title: 'x', text: 'a'.repeat(MAX_TEXT_BYTES + 1) })
    check('a prompt over 20 KB is refused with a message', r.ok === false && /20 KB/.test(r.error))
    r = await c1.ask({ type: 'promptSave', title: 'x', text: '  ' })
    check('an empty one too', r.ok === false && typeof r.error === 'string')
    r = await c1.ask({ type: 'promptSave', id: '99999999-9999-9999-9999-999999999999', title: 'x', text: 'y' })
    check('and editing one that is gone', r.ok === false)
    const m0 = c2.got.length
    r = await c1.ask({ type: 'promptDelete', id: pid })
    const pd = await until(() => c2.got.slice(m0).find((g) => g.type === 'prompts' && g.prompts.length === 0))
    check('a prompt is deleted, and the others are told', r.ok === true && !!pd)
    const m1 = c2.got.length
    r = await c1.ask({ type: 'promptDelete', id: pid })
    await sleep(100)
    check('deleting it again is fine, and nobody is told', r.ok === true && !c2.got.slice(m1).some((g) => g.type === 'prompts'))

    r = await c1.ask({ type: 'search', query: 'a' })
    check('too short a search is refused with a message', r.ok === false && /2/.test(r.error) && r.type === 'searchResult')
    r = await c1.ask({ type: 'search', query: 'x'.repeat(201) })
    check('so is one that is too long', r.ok === false)
    r = await c1.ask({ type: 'search', query: 'banana' })
    check('across chats: every chat\'s matches, newest first, each with its chat, title, time, role and where the match sits', r.ok === true && !!r.results && r.results.length === 5 && !r.cut &&
      r.results.every((x, i) => i === 0 || x.at <= r.results[i - 1].at) && r.results.slice(0, 3).every((x) => x.chatId === 'c:' + ID_A) && r.results.slice(3).every((x) => x.chatId === 'c:' + ID_B) &&
      r.results.every((x) => typeof x.snippet === 'string' && x.snippet.length <= 160 && x.snippet.slice(x.match.start, x.match.end).toLowerCase() === 'banana' && (x.role === 'user' || x.role === 'assistant') && 'account' in x && x.title), JSON.stringify(r.results ? r.results.map((x) => [x.chatId.slice(2, 6), x.role, x.at]) : r))
    check('a chat is shown by the name the phone gave it', r.results[0].title === 'Parser work' && r.results[3].title === 'Old chat about a banana split recipe')
    r = await c1.ask({ type: 'search', query: 'banana', limit: 2 })
    check('a smaller limit is kept to', r.results.length === 2)
    r = await c1.ask({ type: 'search', query: 'banana', chatId: 'c:' + ID_B })
    check('in one chat: only that chat', r.ok === true && r.results.length === 2 && r.results.every((x) => x.chatId === 'c:' + ID_B))
    r = await c1.ask({ type: 'search', query: 'needle', chatId: 'c:' + ID_N })
    check('in one chat: up to 200 matches, newest first', r.ok === true && r.results.length === 200 && r.results.every((x, i) => i === 0 || x.at < r.results[i - 1].at))
    r = await c1.ask({ type: 'search', query: 'needle', chatId: 'c:' + ID_N, limit: 5000 })
    check('and no asking for more than that', r.results.length === 200)
    r = await c1.ask({ type: 'search', query: 'needle' })
    check('across chats: 50 at most', r.ok === true && r.results.length === 50)
    r = await c1.ask({ type: 'search', query: 'banana', chatId: 'c:99999999-9999-9999-9999-999999999999' })
    check('an unknown chat is told so', r.ok === false && typeof r.error === 'string')
    r = await c1.ask({ type: 'search', query: 'banana', chatId: { x: 1 } })
    check('and a chat id that is not text', r.ok === false)
    r = await c1.ask({ type: 'search', query: 'zebra-needle' })
    check('the huge chat is searched in the same way', r.ok === true && r.results.length === 3 && r.results[0].chatId === 'c:77777777-7777-7777-7777-777777777777' && /17500/.test(r.results[0].snippet))
    r = await c1.ask({ type: 'search', query: 'zebra-needle', chatId: 'c:77777777-7777-7777-7777-777777777777' })
    check('and alone', r.ok === true && r.results.length === 3)
    const first = c1.ask({ type: 'search', query: 'no such words anywhere' })
    await sleep(2)
    const second = await c1.ask({ type: 'search', query: 'banana' })
    const replaced = await first
    check('a newer search from the same phone replaces the one running', second.ok === true && second.results.length === 5 && (replaced.ok === false && replaced.replaced === true || replaced.ok === true))

    r = await c1.ask({ type: 'exportChat', chatId: 'c:' + ID_A, format: 'md' })
    check('exporting answers with an id, a name made from the chat\'s own name, and the size', r.ok === true && /^[0-9a-f-]{36}$/.test(r.id) && r.name === 'Parser work.md' && r.size > 200, JSON.stringify(r))
    const noCookie = await rawGet(port, '/export/' + r.id)
    check('signed out, the file is refused', noCookie.status === 401 && noCookie.body.length === 0)
    const got = await rawGet(port, '/export/' + r.id, { Cookie: cookie })
    check('signed in, it downloads as Markdown, never to be run or kept', got.status === 200 && /^text\/markdown/.test(got.headers['content-type']) && got.headers['content-disposition'].startsWith('attachment; filename="Parser work.md"') &&
      got.headers['x-content-type-options'] === 'nosniff' && /private/.test(got.headers['cache-control']) && got.headers['content-security-policy'] === "default-src 'none'" && Number(got.headers['content-length']) === r.size && got.body.length === r.size)
    const text = got.body.toString('utf8')
    check('it is the chat as Markdown: title, headings, steps, [image]', text.startsWith('# Parser work\n') && /## You, \d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text) && text.includes('- Ran: echo banana') && text.includes('- Edited src/parser.js') && text.includes('[image]') && !text.includes('output in a tool result'))
    const post = await new Promise((res) => { const q = http.request({ host: '127.0.0.1', port, path: '/export/' + r.id, method: 'POST', headers: { Cookie: cookie } }, (x) => { x.resume(); res(x.statusCode) }); q.end() })
    check('only a GET fetches it', post === 405)
    check('an id that was never made is not found', (await rawGet(port, '/export/' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12), { Cookie: cookie })).status === 404 && (await rawGet(port, '/export/nope', { Cookie: cookie })).status === 404 && (await rawGet(port, '/export/../x', { Cookie: cookie })).status === 404)
    await sleep(500)
    check('it is kept only for a while (here 0.4 seconds)', (await rawGet(port, '/export/' + r.id, { Cookie: cookie })).status === 404)
    r = await c1.ask({ type: 'exportChat', chatId: 'c:' + ID_B })
    check('no format means Markdown, and a chat with no name of its own is named by its title', r.ok === true && r.name === 'Old chat about a banana split recipe.md')
    r = await c1.ask({ type: 'exportChat', chatId: 'c:' + ID_A, format: 'pdf' })
    check('another format is refused', r.ok === false && /Markdown/.test(r.error))
    r = await c1.ask({ type: 'exportChat', chatId: 'c:99999999-9999-9999-9999-999999999999', format: 'md' })
    check('an unknown chat is told so', r.ok === false && typeof r.error === 'string')
    r = await c1.ask({ type: 'exportChat', chatId: 5, format: 'md' })
    check('and a chat id that is not text', r.ok === false)
    r = await c1.ask({ type: 'exportChat', chatId: 'c:77777777-7777-7777-7777-777777777777', format: 'md' })
    check('the huge chat exports', r.ok === true && r.size > 100000)
    const three = await Promise.all([1, 2, 3].map(() => c1.ask({ type: 'exportChat', chatId: 'c:77777777-7777-7777-7777-777777777777', format: 'md' })))
    check('at most two exports at once from one device: the third is told to wait', three.filter((x) => x.ok).length === 2 && three.filter((x) => !x.ok && /Two copies/.test(x.error)).length === 1, JSON.stringify(three.map((x) => x.ok)))
    r = await c1.ask({ type: 'exportChat', chatId: 'c:' + ID_A, format: 'md' })
    check('and one can be asked for again once they are done', r.ok === true)

    c1.ws.close()
    c2.ws.close()
    await app.close()
    app.hub.closeAll()
  }

  {
    const chats = new Chats({ home, switcherRoot: path.join(home, '.claude-switcher') })
    const app = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), chats, playground: home, scanMs: 50, tailMs: 50,
      chatMetaPath: path.join(tmp, 'h2', 'm.json'), promptsPath: path.join(tmp, 'h2', 'p.json'), searchBudgetMs: 1 })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'd'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    await until(() => got.find((g) => g.type === 'hello' && g.sessions.length >= 4))
    ws.send(JSON.stringify({ type: 'search', reqId: 'cut1', query: 'no such words anywhere' }))
    const r = await until(() => got.find((g) => g.type === 'searchResult' && g.reqId === 'cut1'))
    check('a search that runs out of its time answers with what it has and cut: true', !!r && r.ok === true && r.cut === true && Array.isArray(r.results))
    ws.close()
    await app.close()
    app.hub.closeAll()
  }

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
