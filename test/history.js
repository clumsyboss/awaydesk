const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

assert.ok(process.env.CLAUDE_HUB_HISTORY_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')

const { createServer } = require('../src/server')
const { Hub, Session } = require('../src/sessions')
const { Chats, Tail, readBack, shrinkLine, toEvents, PAGE } = require('../src/chats')
const results = require('../src/results')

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

const home = os.homedir()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-hist-'))
let uid = 0
const uuid = () => '00000000-0000-4000-8000-' + String(++uid).padStart(12, '0')
const user = (text) => JSON.stringify({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: text }, uuid: uuid() })
const asst = (text) => JSON.stringify({ parentUuid: null, isSidechain: false, type: 'assistant', message: { model: 'claude-test', role: 'assistant', content: [{ type: 'text', text }] }, uuid: uuid() })
const use = (id, command) => JSON.stringify({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }, uuid: uuid() })
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]).toString('base64')
const shot = (id, bytes, n) => JSON.stringify({ parentUuid: null, isSidechain: false, promptId: 'p', type: 'user', message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result',
  content: [{ type: 'text', text: 'Took a screenshot "here" \\ é ☃' }].concat(Array.from({ length: n || 1 }, () => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG + 'A'.repeat(Math.max(0, bytes - PNG.length) & ~3) } }))) }] },
uuid: uuid(), timestamp: '2026-11-21T10:00:00Z', toolUseResult: { stdout: 'x'.repeat(1000) } })
const pasted = (bytes) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG + 'A'.repeat(bytes & ~3) } }, { type: 'text', text: 'what is on this one?' }] }, uuid: uuid() })
const output = (id, chars) => JSON.stringify({ type: 'user', message: { content: [{ tool_use_id: id, type: 'tool_result', content: 'first line of a huge output\nsecond\n' + 'y'.repeat(chars) }] }, uuid: uuid() })
const blob = (bytes) => JSON.stringify({ type: 'api-request-blob', hash: 'h', message: { content: [{ type: 'image', source: { type: 'base64', data: 'B'.repeat(bytes) } }] } })

const write = (name, lines, eol, tail) => { const f = path.join(tmp, name); fs.writeFileSync(f, lines.join(eol || '\n') + (eol || '\n') + (tail || '')); return f }
const everything = (f) => {
  const out = []
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) { if (!l.trim()) continue; let r; try { r = JSON.parse(l) } catch { continue } out.push(...toEvents(r)) }
  return out
}
async function allPages(f, o) {
  const first = await readBack(f, o)
  const pages = [first]
  let p = first
  let guard = 0
  while (p.more && guard++ < 10000) { p = await readBack(f, Object.assign({}, o, { before: p.before })); pages.unshift(p) }
  return { pages, events: pages.flatMap((x) => x.events), first }
}
const strip = (evs) => evs.map((e) => JSON.stringify(Object.assign({}, e, e.kind === 'tool-result' ? { lines: undefined, more: undefined } : {}, { seq: undefined })))
const msgsOf = (evs) => evs.filter((e) => e.kind === 'user' || e.kind === 'assistant').length

;(async () => {
  console.log('history: opening reads until it has enough of the conversation')
  {
    const lines = []
    for (let i = 0; i < 150; i++) { lines.push(user('question ' + i)); lines.push(asst('answer ' + i)) }
    lines.push(use('toolu_shot1', 'screenshot'), shot('toolu_shot1', 1200 * 1024, 2), blob(1000 * 1024), pasted(900 * 1024), use('toolu_shot2', 'screenshot'), shot('toolu_shot2', 2 * 1024 * 1024))
    lines.push(asst('the last answer'))
    const f = write('screens.jsonl', lines)
    const old = new Tail(f).initial()
    const t0 = Date.now()
    const tail = new Tail(f)
    const page = await tail.open()
    const ms = Date.now() - t0
    check('the old 2 MB read showed almost nothing of it (what this fixes)', msgsOf(old) < 5, String(msgsOf(old)))
    check('now about 150 messages show on open', msgsOf(page.events) >= 150 && msgsOf(page.events) <= 152, String(msgsOf(page.events)))
    check('opening it was quick', ms < 1000, ms + ' ms')
    const res = page.events.filter((e) => e.kind === 'tool-result')
    check('a screenshot result shows as a result with its pictures counted', res.length === 2 && res[0].images === 2 && res[1].images === 1 && res[0].id === 'toolu_shot1')
    check('with a short look at its text, cut, and no line count (the text was cut)', res[0].text === 'Took a screenshot "here" \\ é ☃' && res[0].more === true && res[0].lines === undefined)
    const said = page.events.find((e) => e.kind === 'user' && e.images)
    check('a picture pasted at the PC shows with its message, fetched by the message id', said && said.images === 1 && said.text === 'what is on this one?' && /^[0-9a-f-]{36}$/.test(said.msg))
    check('the request blob line shows nothing', !page.events.some((e) => e.kind === 'line' && /blob/.test(e.text)))
    check('the first message to the phone is well under 1 MB', JSON.stringify(page.events).length < PAGE.send + 4096, String(JSON.stringify(page.events).length))
    const at = tail.placeOf('tool', 'toolu_shot1')
    const block = await results.findResult(f, 'toolu_shot1', at)
    check('where the result sits is remembered, and the whole result (pictures and all) comes from there', at && block && results.imagesOf(block.content).length === 2 &&
      results.imagesOf(block.content)[0].source.data.length > 1000 * 1024 && results.pictureOf(block.content, 0).type === 'image/png')
    const pic = await results.findMessage(f, said.msg, tail.placeOf('msg', said.msg))
    check('and so does the pasted picture', tail.placeOf('msg', said.msg) && Array.isArray(pic) && results.imagesOf(pic).length === 1)
    check('the tail follows on from the end of the file', tail.offset === fs.statSync(f).size)
    fs.appendFileSync(f, asst('a new answer') + '\n')
    const more = tail.poll()
    check('and what is written next comes as it is written', more.length === 1 && more[0].text === 'a new answer')
    fs.appendFileSync(f, shot('toolu_shot3', 600 * 1024) + '\n')
    const big = tail.poll()
    check('a new screenshot while it is followed is cut down too, and its place remembered', big.length === 1 && big[0].images === 1 && big[0].more === true && !!tail.placeOf('tool', 'toolu_shot3'))
  }

  console.log('history: huge tool output')
  {
    const lines = [user('run it'), use('toolu_big', 'cat huge.log'), output('toolu_big', 5 * 1024 * 1024), asst('it printed a lot'), use('toolu_big2', 'again'), output('toolu_big2', 300 * 1024), asst('done')]
    const f = write('output.jsonl', lines)
    const page = await readBack(f)
    const r = page.events.filter((e) => e.kind === 'tool-result')
    check('a 5 MB output and a 300 KB one show as results with the start of what they printed', r.length === 2 && r[0].text.startsWith('first line of a huge output') && r[0].more && r[1].more)
    check('everything else in the chat shows too', msgsOf(page.events) === 3 && !page.more && page.before === 0)
    const block = await results.findResult(f, 'toolu_big', page.places.find(([k]) => k === 'tool:toolu_big')[1])
    check('the whole output is still read when its step is opened', block && results.fullResult(block).cut === true && results.fullResult(block).chars > 5 * 1024 * 1024)
  }

  console.log('history: paging back to the start')
  {
    const lines = []
    for (let i = 0; i < 700; i++) { lines.push(user('q' + i)); lines.push(asst('a' + i)); if (i % 50 === 0) { lines.push(use('toolu_p' + i, 'ls')); lines.push(shot('toolu_p' + i, 300 * 1024)) } }
    const f = write('long.jsonl', lines, '\r\n')
    const all = everything(f)
    const { pages, events, first } = await allPages(f)
    check('the first page has the latest 150 messages and says there is more', msgsOf(first.events) === 150 && first.more && first.before > 0)
    check('the pages, put together, are the whole chat, nothing twice and nothing missing (CRLF line ends)', JSON.stringify(strip(events)) === JSON.stringify(strip(all)), events.length + ' vs ' + all.length)
    check('the oldest page says it is the start', pages[0].before === 0 && pages[0].more === false && pages.slice(1).every((p) => p.more))
    const small = await allPages(f, { chunk: 97 })
    check('read in tiny blocks (lines cut at every block edge), the pages are the same', JSON.stringify(strip(small.events)) === JSON.stringify(strip(all)))
    const odd = await allPages(f, { chunk: 300 * 1024 + 13 })
    check('and in blocks about a screenshot long', JSON.stringify(strip(odd.events)) === JSON.stringify(strip(all)))
    const past = await readBack(f, { before: fs.statSync(f).size + 999 })
    check('a page asked for past the end ends at the end', past.end === fs.statSync(f).size && msgsOf(past.events) === 150)
    const zero = await readBack(f, { before: 0 })
    check('a page before the start is empty and says so', zero.events.length === 0 && !zero.more)
  }

  console.log('history: a chat being written while it is paged')
  {
    const lines = []
    for (let i = 0; i < 400; i++) { lines.push(user('w' + i)); lines.push(asst('r' + i)) }
    const f = write('live.jsonl', lines, '\n', '{"type":"assistant","message":{"content":[{"type":"te')
    const tail = new Tail(f)
    const page = await tail.open()
    check('a last line still being written is left for later', tail.offset === fs.statSync(f).size - '{"type":"assistant","message":{"content":[{"type":"te'.length && page.events.at(-1).text === 'r399')
    fs.appendFileSync(f, 'xt","text":"finished now"}]}}\n')
    for (let i = 0; i < 50; i++) fs.appendFileSync(f, user('n' + i) + '\n')
    const p2 = await tail.earlier(page.before)
    const p3 = await tail.earlier(p2.before)
    const polled = tail.poll()
    check('earlier pages are as they were while the chat grows', p2.events.at(-1).text === page.events[0].text.replace('w', 'r').replace(/\d+/, (n) => String(n - 1)) && p3.events.at(-1).kind === 'assistant')
    check('and the new messages come by the tail', polled.length === 51 && polled[0].text === 'finished now' && polled.at(-1).text === 'n49')
    const joined = p3.events.concat(p2.events, page.events)
    check('nothing twice across them', new Set(joined.filter((e) => e.kind === 'user').map((e) => e.text)).size === joined.filter((e) => e.kind === 'user').length)
  }

  console.log('history: the budgets')
  {
    const lines = []
    for (let i = 0; i < 40; i++) lines.push(blob(512 * 1024))
    for (let i = 0; i < 10; i++) { lines.push(user('early ' + i)); lines.push(asst('early answer ' + i)) }
    for (let i = 0; i < 40; i++) lines.push(blob(512 * 1024))
    lines.push(asst('latest'))
    const f = write('blobs.jsonl', lines)
    const byBytes = await readBack(f, { bytes: 4 * 1024 * 1024 })
    check('reading stops after as much as it may read, and says there is more', byBytes.more && byBytes.events.length === 1 && fs.statSync(f).size - byBytes.before < 6 * 1024 * 1024)
    const { events } = await allPages(f, { bytes: 4 * 1024 * 1024 })
    check('paging on from there finds the rest', msgsOf(events) === 21)
    const byTime = await readBack(f, { ms: 0 })
    check('a page that runs out of time still moves back at least one line', byTime.before < byTime.end)
    const t = await allPages(f, { ms: 0 })
    check('so paging always reaches the start', msgsOf(t.events) === 21 && t.pages[0].before === 0)
    const mid = (await readBack(f, { bytes: 4 * 1024 * 1024 })).before
    const late = await readBack(f, { ms: -1, before: mid })
    const tl = await allPages(f, { ms: -1 })
    check('an earlier page that is out of time at once still moves back, and paging reaches the start', late.before < mid && msgsOf(tl.events) === 21 && tl.pages[0].before === 0 && tl.pages.length < 10000, late.before + ' of ' + mid + ', ' + tl.pages.length + ' pages')
    const lots = write('lots.jsonl', Array.from({ length: 2000 }, (_, i) => use('toolu_l' + i, 'echo ' + i)))
    const byEvents = await readBack(lots)
    check('it stops at 600 events when they are not messages', byEvents.events.length === 600 && byEvents.more)
    const words = write('words.jsonl', Array.from({ length: 100 }, (_, i) => asst(String(i % 10).repeat(30000))))
    const bySize = await readBack(words)
    check('and at what one message to the phone should carry', bySize.more && JSON.stringify(bySize.events).length <= PAGE.send && bySize.events.length >= 15)
    const huge = write('toolong.jsonl', [user('before the huge line'), blob(3 * 1024 * 1024), asst('after it')])
    const skipped = await allPages(huge, { lineMax: 1024 * 1024, chunk: 256 * 1024 })
    check('a line longer than any it reads is skipped, and the rest still shows', skipped.events.length === 2 && skipped.events[0].text === 'before the huge line')
  }

  console.log('history: cutting a long line down')
  {
    const tricky = { a: 'x'.repeat(40) + '\\"é☃🙂\n\u0001'.repeat(40), b: 1, c: ['ok', 'y'.repeat(100)] }
    let ok = true
    for (let max = 1; max < 160; max++) {
      const src = Buffer.from(JSON.stringify(tricky))
      let r
      try { r = JSON.parse(shrinkLine(src, 0, src.length, max).toString('utf8')) } catch { ok = false; break }
      if (r.b !== 1 || r.c[0] !== 'ok'.slice(0, max) || r.c[1].length !== Math.min(100, max) || Buffer.byteLength(r.a) > max || !JSON.stringify(tricky.a).includes(JSON.stringify(r.a).slice(1, -1))) { ok = false; break }
    }
    check('strings are cut anywhere without breaking an escape or a character, and the rest of the line stays', ok)
  }

  console.log('history: over the connection')
  {
    const S = path.join(home, '.claude', 'sessions')
    const cwd = path.join(home, 'code', 'app')
    const dir = path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(S, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(dir, { recursive: true })
    const ID = '88888888-8888-4888-8888-888888888888'
    const HUB_ID = '99999999-9999-4999-8999-999999999999'
    const lines = []
    for (let i = 0; i < 400; i++) { lines.push(user('m' + i)); lines.push(asst('n' + i)) }
    lines.push(use('toolu_c', 'shot'), shot('toolu_c', 3 * 1024 * 1024))
    fs.writeFileSync(path.join(dir, ID + '.jsonl'), lines.join('\n') + '\n')
    fs.writeFileSync(path.join(S, 'chat-8888.json'), JSON.stringify({ pid: process.pid, sessionId: ID, cwd, status: 'idle', name: 'chat-8888', entrypoint: 'claude-vscode', updatedAt: Date.now() }))
    const hubLines = []
    for (let i = 0; i < 30; i++) { hubLines.push(user('h' + i)); hubLines.push(asst('k' + i)) }
    hubLines.push(user('keep 1'), use('toolu_h', 'ls'), JSON.stringify({ type: 'user', message: { content: [{ tool_use_id: 'toolu_h', type: 'tool_result', content: 'ok' }] } }), asst('keep 2'))
    fs.writeFileSync(path.join(dir, HUB_ID + '.jsonl'), hubLines.join('\n') + '\n')
    const hub = new Hub({ queryFn: () => { throw new Error('no') } })
    const s = new Session({ cwd })
    s.claudeId = HUB_ID
    s.record({ kind: 'assistant', text: 'k29' })
    s.record({ kind: 'tool', id: 'toolu_h', name: 'Bash', text: 'ls' })
    s.record({ kind: 'tool-result', id: 'toolu_h', ok: true, text: 'ok' })
    s.record({ kind: 'assistant', text: 'keep 2' })
    s.dropped = true
    s.status = 'idle'
    hub.sessions.set(s.id, s)
    const chats = new Chats({ home, switcherRoot: path.join(home, '.claude-switcher') })
    const app = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub, chats, playground: home, scanMs: 50, tailMs: 50,
      chatMetaPath: path.join(tmp, 'chat-meta.json'), promptsPath: path.join(tmp, 'prompts.json') })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'd'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    await until(() => got.find((m) => m.type === 'hello'))
    const chatId = 'c:' + ID
    await until(() => { ws.send(JSON.stringify({ type: 'open', id: chatId })); return true })
    const h = await until(() => got.find((m) => m.type === 'history' && m.id === chatId), 5000)
    check('opening a chat sends its latest 150 messages, where the earlier ones end, and that there are more', h && msgsOf(h.events) === 150 && h.more === true && Number.isSafeInteger(h.before) && h.before > 0)
    check('the screenshot at its end shows as a result with its picture', h && h.events.some((e) => e.kind === 'tool-result' && e.id === 'toolu_c' && e.images === 1))
    let before = h.before
    let seen = h.events.slice()
    let last = null
    for (let n = 0; n < 10 && before > 0; n++) {
      const reqId = 'e' + n
      ws.send(JSON.stringify({ type: 'historyBefore', chatId, before, reqId }))
      last = await until(() => got.find((m) => m.type === 'earlier' && m.reqId === reqId), 5000)
      if (!last) break
      seen = last.events.concat(seen)
      before = last.before
      if (!last.more) break
    }
    check('asking for earlier pages brings the rest, back to the start, which says so', last && last.more === false && last.before === 0 && msgsOf(seen) === 800 && seen[0].text === 'm0')
    ws.send(JSON.stringify({ type: 'historyBefore', chatId: 'c:other', before: 100, reqId: 'x1' }))
    await sleep(200)
    check('a page of a chat that is not the one open is not sent', !got.some((m) => m.reqId === 'x1'))
    const block = await until(() => { ws.send(JSON.stringify({ type: 'toolResult', chatId, id: 'toolu_c' })); return true }) && await until(() => got.find((m) => m.type === 'toolResult' && m.id === 'toolu_c'), 5000)
    check('the screenshot itself is still there when its step is opened', block && !block.missing && block.images && block.images.length === 1)

    ws.send(JSON.stringify({ type: 'open', id: s.id }))
    const hh = await until(() => got.find((m) => m.type === 'history' && m.id === s.id), 5000)
    check('a hub chat whose oldest steps dropped off says there is more, from before its oldest step', hh && hh.more === true && hh.anchor === 'toolu_h')
    ws.send(JSON.stringify({ type: 'historyBefore', chatId: s.id, anchor: 'toolu_h', reqId: 'h1' }))
    const he = await until(() => got.find((m) => m.type === 'earlier' && m.reqId === 'h1'), 5000)
    check('its earlier page comes from its transcript, up to the line of that step', he && he.anchor === 'toolu_h' && he.events.at(-1).text === 'keep 1' && he.events[0].text === 'h0' && he.more === false)
    ws.send(JSON.stringify({ type: 'historyBefore', chatId: s.id, anchor: 'toolu_nope', reqId: 'h2' }))
    const hn = await until(() => got.find((m) => m.type === 'earlier' && m.reqId === 'h2'), 5000)
    check('a step its transcript does not have: nothing more', hn && hn.events.length === 0 && hn.more === false)
    ws.close()
    await app.close()
  }

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(passed + ' passed, ' + failed + ' failed')
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); console.log(passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1) })
