const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

assert.ok(process.env.CLAUDE_HUB_PHASE1_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Chats, Tail, toEvents } = require('../src/chats')
const results = require('../src/results')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const PATCH_TEST = 5000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 3000)
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(10) }
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made-up picture bytes')])
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg bytes')])
const img = (bytes, type) => ({ type: 'image', source: { type: 'base64', media_type: type || 'image/png', data: bytes.toString('base64') } })

function rawGet(port, p, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
    }).on('error', reject)
  })
}

async function main() {
  const home = os.homedir()
  const S = path.join(home, '.claude', 'sessions')
  const P = path.join(home, '.claude', 'projects')
  fs.mkdirSync(S, { recursive: true })
  const cwd = path.join(home, 'code', 'app')
  fs.mkdirSync(cwd, { recursive: true })
  const ID = '44444444-4444-4444-4444-444444444444'
  const dir = path.join(P, cwd.replace(/[^A-Za-z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, ID + '.jsonl')
  const rec = (r) => JSON.stringify(r) + '\n'
  const bigText = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n')
  const hugeText = 'x'.repeat(300 * 1024)
  const MSG = '55555555-5555-5555-5555-555555555555'
  const fileLines = [
    rec({ type: 'user', uuid: 'u0000000-0000-0000-0000-000000000000', message: { role: 'user', content: 'Show me the picture' } }),
    rec({ type: 'assistant', message: { model: 'm', content: [
      { type: 'tool_use', id: 'toolu_long', name: 'Bash', input: { command: 'ls\n' + 'a'.repeat(50000), description: 'List' } },
      { type: 'tool_use', id: 'toolu_pic', name: 'Read', input: { file_path: 'C:/x/shot.png' } },
      { type: 'tool_use', id: 'toolu_huge', name: 'Bash', input: { command: 'cat big' } },
      { type: 'tool_use', id: 'toolu_svg', name: 'Read', input: { file_path: 'x.svg' } },
      { type: 'tool_use', id: 'toolu_edit', name: 'Edit', input: { file_path: 'a.js', old_string: 'one', new_string: 'two', replace_all: false } }] } }),
    rec({ type: 'user', uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_long', content: bigText }] } }),
    rec({ type: 'user', uuid: 'r2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_pic', content: [img(PNG), img(JPG, 'image/jpeg'), { type: 'text', text: 'two pictures' }] }] } }),
    rec({ type: 'user', uuid: 'r3', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_huge', content: [{ type: 'text', text: hugeText }] }] } }),
    rec({ type: 'user', uuid: 'r4', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_svg', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: Buffer.from('<svg onload="alert(1)"/>').toString('base64') } }, img(Buffer.from('this is text, not a picture')), img(PNG)] }] } }),
    rec({ type: 'user', uuid: MSG, message: { role: 'user', content: [img(PNG), { type: 'text', text: 'Fix this' }] } }),
    rec({ type: 'user', uuid: 'r5', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_edit', is_error: true, content: 'No such file' }] } }),
  ]
  fs.writeFileSync(file, fileLines.join(''))
  fs.writeFileSync(path.join(S, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: ID, cwd, status: 'idle', name: 'chat-4444', entrypoint: 'claude-vscode', updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
  const chatId = 'c:' + ID
  const readLine = (at) => JSON.parse(fs.readFileSync(file).subarray(at.start, at.start + at.len).toString('utf8'))

  console.log('what the stream carries')
  {
    const tail = new Tail(file)
    const evs = tail.initial()
    const tool = (id) => evs.find((e) => e.kind === 'tool' && e.id === id)
    const res = (id) => evs.find((e) => e.kind === 'tool-result' && e.id === id)
    check('a result is a short look: its first three lines, how many it had, and that there is more', res('toolu_long').text === 'line 1\nline 2\nline 3' && res('toolu_long').lines === 12 && res('toolu_long').more === true && res('toolu_long').ok === true)
    check('a short result is whole, and says so', toEvents({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'a\nb' }] } })[0].more === undefined)
    check('a long first line is cut to a short look', res('toolu_huge').text.length <= results.PREVIEW_CHARS && res('toolu_huge').more === true)
    check('pictures in a result are counted, and none of their bytes are in the stream', res('toolu_pic').images === 2 && res('toolu_pic').text === 'two pictures' && !JSON.stringify(evs).includes(PNG.toString('base64')))
    check('an error keeps its message', res('toolu_edit').ok === false && res('toolu_edit').text === 'No such file')
    check('a pasted picture shows with its message, by the record\'s id', evs.some((e) => e.kind === 'user' && e.text === 'Fix this' && e.images === 1 && e.msg === MSG) && !evs.some((e) => e.text === 'An image was attached'))
    const only = toEvents({ type: 'user', uuid: MSG, message: { content: [img(PNG)] } })
    check('a message with only a picture still shows', only.length === 1 && only[0].kind === 'user' && only[0].images === 1 && only[0].text === '')
    check('a tool call carries its input, cut to a sensible size', tool('toolu_edit').input.new_string === 'two' && tool('toolu_long').cut === true && tool('toolu_long').input.command.length === 40000 && tool('toolu_long').input.description === 'List')
    const sum = (name, input) => toEvents({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name, input }] } })[0].text
    check('to-do steps say which task and what happened to it', sum('TaskCreate', { subject: 'Fix the bug' }) === 'Fix the bug' && sum('TaskUpdate', { taskId: '3', status: 'in_progress' }) === '#3 in progress' && sum('TaskUpdate', { taskId: '2', status: 'completed' }) === '#2 completed')
    check('a call with no input is fine', toEvents({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Foo' }] } })[0].input === undefined)
    const total = (v) => { let n = 0; const walk = (x) => { if (typeof x === 'string') n += x.length; else if (x && typeof x === 'object') Object.values(x).forEach(walk) }; walk(v); return n }
    const edits = results.toolInput('MultiEdit', { file_path: 'f', edits: Array.from({ length: 80 }, () => ({ old_string: 'o'.repeat(30000), new_string: 'n'.repeat(30000) })) })
    check('one call never puts more than about 100 KB of text on the stream', total(edits.input) <= 100 * 1024 && edits.cut === true)

    const ran = { prompts: [] }
    const hubQuery = ({ prompt, options }) => {
      async function* run() {
        yield { type: 'system', subtype: 'init', session_id: 'claude-p1', model: 'fake' }
        for await (const u of prompt) {
          ran.prompts.push(u.message.content)
          yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_h1', name: 'Bash', input: { command: 'echo hi', description: 'Say hi' } }] } }
          yield { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_h1', content: [{ type: 'text', text: 'one\ntwo\nthree\nfour' }, img(PNG)] }] } }
          yield { type: 'result', subtype: 'success', is_error: false, duration_ms: 5 }
        }
      }
      const it = run()
      it.interrupt = async () => {}
      return it
    }
    const own = new Hub({ queryFn: hubQuery })
    const ownChat = await own.create({ cwd: os.tmpdir(), text: 'go' })
    await until(() => ownChat.events.some((e) => e.kind === 'done'))
    const ownTool = ownChat.events.find((e) => e.kind === 'tool')
    const ownRes = ownChat.events.find((e) => e.kind === 'tool-result')
    check('a hub chat\'s steps carry their input and a short look at the result, like any other chat', ownTool.input.command === 'echo hi' && ownRes.text === 'one\ntwo\nthree' && ownRes.more === true && ownRes.lines === 4 && ownRes.images === 1)
    own.closeAll()

    console.log('where a result sits')
    const at = tail.placeOf('tool', 'toolu_pic')
    const raw = fs.readFileSync(file)
    check('Tail remembers the exact place of each result\'s line', readLine(at).message.content[0].tool_use_id === 'toolu_pic' && raw[at.start + at.len] === 10)
    check('and of a message with a pasted picture', readLine(tail.placeOf('msg', MSG)).uuid === MSG)
    check('a place in a file read from the middle (no cut line) is right too', (() => { const t = new Tail(file); t.initial(raw.length - 300); const a = t.placeOf('tool', 'toolu_edit'); return !!a && readLine(a).uuid === 'r5' })())
    check('a stale place is not trusted: the file is searched instead', (await results.findResult(file, 'toolu_long', { start: 5, len: 10 })).tool_use_id === 'toolu_long')
    fs.appendFileSync(file, rec({ type: 'user', uuid: 'r6', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_late', content: 'late' }] } }) + '{"type":"user","message":{"content":[{"type":"tool_re')
    const more = tail.poll()
    const lateAt = tail.placeOf('tool', 'toolu_late')
    check('a result that arrives later is placed too, and a line half written is not', more.length === 1 && more[0].id === 'toolu_late' && !!lateAt && readLine(lateAt).uuid === 'r6')
    fs.appendFileSync(file, 'sult","tool_use_id":"toolu_half","content":"x"}]}}\n')
    check('which gets its place once complete', tail.poll().length === 1 && !!tail.placeOf('tool', 'toolu_half'))
    const small = new Tail(file)
    small.initial()
    for (let i = 0; i < 4100; i++) small.note({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'k' + i }] } }, i, 1)
    check('the places remembered are bounded, the newest kept', small.places.size === 4000 && !!small.placeOf('tool', 'k4099') && !small.placeOf('tool', 'k0'))
  }

  console.log('finding a result outside the tail')
  {
    const big = path.join(dir, 'big.jsonl')
    const filler = rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(100000) }] } })
    fs.writeFileSync(big, rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_old', content: 'from long ago' }] } }) +
      rec({ type: 'user', message: { content: [{ type: 'text', text: 'quoting "tool_use_id":"toolu_nothing" in words' }] } }) + filler.repeat(30))
    const t = new Tail(big)
    const evs = t.initial()
    check('the result is beyond the 2 MB the chat opens with', !evs.some((e) => e.kind === 'tool-result') && !t.placeOf('tool', 'toolu_old'))
    check('yet it is found, searching backwards', results.fullResult(await results.findResult(big, 'toolu_old')).text === 'from long ago')
    check('also when lines cross the blocks it reads by', results.fullResult(await results.findResult(big, 'toolu_old', null, 64 * 1024)).text === 'from long ago' && results.fullResult(await results.findResult(big, 'toolu_old', null, 1000)).text === 'from long ago')
    check('a message that only quotes the id is not taken for the result', (await results.findResult(big, 'toolu_nothing')) === null)
    check('an id that is not an id finds nothing', (await results.findResult(big, 'a"b')) === null && (await results.findResult(big, undefined)) === null && (await results.findResult(path.join(dir, 'gone.jsonl'), 'toolu_old')) === null)
    fs.rmSync(big)
  }

  console.log('over the connection')
  {
    const chats = new Chats({ home, switcherRoot: path.join(home, '.claude-switcher') })
    const app = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }), chats, playground: home, scanMs: 50, tailMs: 50 })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const cookie = 'hub=' + 'd'.repeat(64)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push({ raw: String(d), m: JSON.parse(String(d)) }))
    await new Promise((r) => ws.on('open', r))
    await until(() => got.find((g) => g.m.type === 'hello' && g.m.sessions.some((s) => s.id === chatId)))
    ws.send(JSON.stringify({ type: 'open', id: chatId }))
    await until(() => got.find((g) => g.m.type === 'history'))
    const ask = async (id, chat) => {
      const n = got.length
      ws.send(JSON.stringify({ type: 'toolResult', chatId: chat || chatId, id }))
      const g = await until(() => got.slice(n).find((x) => x.m.type === 'toolResult' && x.m.id === id))
      return g || { m: {}, raw: '' }
    }
    let g = await ask('toolu_long')
    check('opening a step fetches its whole result', g.m.text === bigText && g.m.lines === 12 && g.m.ok === true && !g.m.cut)
    g = await ask('toolu_pic')
    check('a result with pictures says how many and of what kind, with no picture bytes in the message', g.m.images.length === 2 && g.m.images[1].type === 'image/jpeg' && g.m.text === 'two pictures' && !g.raw.includes(PNG.toString('base64').slice(0, 20)))
    g = await ask('toolu_huge')
    check('a very long result is cut at about 200 KB, and says so', g.m.cut === true && g.m.text.length === results.FULL_CHARS && g.m.chars === hugeText.length)
    g = await ask('toolu_edit')
    check('a failed call comes back as failed', g.m.ok === false && g.m.text === 'No such file')
    g = await ask('toolu_nope')
    check('an id the chat doesn\'t have says it is missing', g.m.missing === true)
    g = await ask('toolu_long', 'c:99999999-9999-9999-9999-999999999999')
    check('so does a chat the hub doesn\'t know', g.m.missing === true)
    g = await ask('toolu_late')
    check('and a result added after the chat was opened is found', g.m.text === 'late')

    const enc = encodeURIComponent
    let r = await rawGet(port, '/chat-image?chat=' + enc(chatId) + '&tool=toolu_pic&n=0')
    check('signed out, a picture is refused', r.status === 401 && r.body.length === 0)
    const get = (q) => rawGet(port, '/chat-image?' + q, { Cookie: cookie })
    r = await get('chat=' + enc(chatId) + '&tool=toolu_pic&n=0')
    check('signed in, a picture comes back decoded, with its real type, never to be run or shared', r.status === 200 && r.body.equals(PNG) && r.headers['content-type'] === 'image/png' &&
      /private/.test(r.headers['cache-control']) && r.headers['x-content-type-options'] === 'nosniff' && r.headers['content-security-policy'] === "default-src 'none'" && Number(r.headers['content-length']) === PNG.length)
    r = await get('chat=' + enc(chatId) + '&tool=toolu_pic&n=1')
    check('the next picture of the same step', r.status === 200 && r.body.equals(JPG) && r.headers['content-type'] === 'image/jpeg')
    r = await get('chat=' + enc(chatId) + '&msg=' + MSG + '&n=0')
    check('a picture pasted in a message, by the message\'s id', r.status === 200 && r.body.equals(PNG))
    r = await get('chat=' + enc(chatId) + '&tool=toolu_pic&n=2')
    check('a picture number that isn\'t there is not found', r.status === 404)
    r = await get('chat=' + enc(chatId) + '&tool=toolu_pic&n=-1')
    check('nor a negative one', r.status === 404)
    r = await get('chat=' + enc(chatId) + '&tool=toolu_none&n=0')
    check('an unknown tool call is not found', r.status === 404)
    r = await get('chat=c%3A99999999-9999-9999-9999-999999999999&tool=toolu_pic&n=0')
    check('an unknown chat is not found', r.status === 404)
    r = await get('chat=' + enc(file) + '&tool=toolu_pic&n=0')
    check('a path in place of a chat is not followed', r.status === 404)
    r = await get('chat=' + enc(chatId) + '&msg=' + enc('../../x') + '&n=0')
    check('nor an id that isn\'t an id', r.status === 404)
    r = await get('chat=' + enc(chatId) + '&tool=toolu_svg&n=0')
    check('a picture of a kind that could run as page code is refused', r.status === 415 && !r.body.includes('alert'))
    r = await get('chat=' + enc(chatId) + '&tool=toolu_svg&n=1')
    check('so are bytes that only say they are a picture', r.status === 415)
    r = await get('chat=' + enc(chatId) + '&tool=toolu_svg&n=2')
    check('while a real one beside them is served', r.status === 200 && r.body.equals(PNG))
    r = await get('chat=' + enc(chatId))
    check('no tool or message named: not found', r.status === 404)
    const sub = path.join(dir, ID, 'subagents')
    fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(sub, 'agent-a1111111111111111.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Look at it', toolUseId: 'toolu_agent' }))
    fs.writeFileSync(path.join(sub, 'agent-a1111111111111111.jsonl'), [
      { isSidechain: true, type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_ag', name: 'Read', input: { file_path: 'a.png' } }] } },
      { isSidechain: true, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_ag', content: [img(JPG, 'image/jpeg'), { type: 'text', text: 'agent saw it' }] }] } },
    ].map((r) => JSON.stringify(r) + '\n').join(''))
    const agentChat = 'a:' + chatId + '/a1111111111111111'
    g = await ask('toolu_ag', agentChat)
    check('a step in an agent\'s conversation opens too', g.m.text === 'agent saw it' && g.m.images.length === 1)
    r = await get('chat=' + enc(agentChat) + '&tool=toolu_ag&n=0')
    check('and its picture is served', r.status === 200 && r.body.equals(JPG) && r.headers['content-type'] === 'image/jpeg')
    g = await ask('toolu_long', agentChat)
    check('but not a result that belongs to the chat itself', g.m.missing === true)
    ws.close()
    await app.close()
    app.hub.closeAll()
  }

  const connect = async (app, chat) => {
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const cookie = 'hub=' + 'd'.repeat(64)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push({ raw: String(d), m: JSON.parse(String(d)) }))
    await new Promise((r) => ws.on('open', r))
    const open = async (id) => {
      const n = got.length
      ws.send(JSON.stringify({ type: 'open', id }))
      await until(() => got.slice(n).find((x) => x.m.type === 'history'))
      return got.slice(n)
    }
    const ask = async (type, chatId, id) => {
      const n = got.length
      ws.send(JSON.stringify({ type, chatId, id }))
      return (await until(() => got.slice(n).find((x) => x.m.type === type && x.m.id === id))) || { m: {}, raw: '' }
    }
    return { ws, got, open, ask, port }
  }
  const mkApp = (hub) => createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: hub || new Hub({ queryFn: () => { throw new Error('no') } }),
    chats: new Chats({ home, switcherRoot: path.join(home, '.claude-switcher') }), playground: home, scanMs: 50, tailMs: 50 })
  const asst = (...blocks) => rec({ type: 'assistant', message: { model: 'm', content: blocks } })
  const use = (id, name, input) => ({ type: 'tool_use', id, name, input })
  const reply = (id, text, tur, isErr) => rec(Object.assign({ type: 'user', uuid: 'q-' + id, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isErr || undefined }] } }, tur === undefined ? {} : { toolUseResult: tur }))

  console.log('searching a big file does not freeze the hub')
  {
    const big = path.join(dir, 'huge.jsonl')
    const filler = rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(100000) }] } })
    fs.writeFileSync(big, rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_deep', content: 'deep' }] } }) + filler.repeat(400))
    const opened = []
    const realOpen = fs.promises.open
    fs.promises.open = function (f, ...rest) { if (f === big) opened.push(f); return realOpen.call(this, f, ...rest) }
    try {
      let ticks = 0
      let worst = 0
      let last = Date.now()
      const timer = setInterval(() => { ticks++; const now = Date.now(); worst = Math.max(worst, now - last); last = now }, 1)
      const found = await results.findResult(big, 'toolu_deep', null, 512 * 1024)
      clearInterval(timer)
      check('a result 40 MB back is found', found && found.content === 'deep')
      check('while it is searched, the rest of the hub keeps running (timers fire, no long stall)', ticks >= 10 && worst < 150, 'ticks ' + ticks + ', longest stall ' + worst + ' ms')

      opened.length = 0
      const three = await Promise.all([1, 2, 3].map(() => results.findResult(big, 'toolu_never', null, 512 * 1024)))
      check('three requests for the same missing id share one search', three.every((x) => x === null) && opened.length === 1, 'files opened: ' + opened.length)
      opened.length = 0
      const shared = await Promise.all([1, 2, 3].map(() => results.findResult(big, 'toolu_deep', null, 512 * 1024)))
      check('and the same for one that is there (the pictures of one step)', shared.every((x) => x && x.content === 'deep') && opened.length === 1, 'files opened: ' + opened.length)

      opened.length = 0
      check('a miss is remembered: asking again searches nothing', (await results.findResult(big, 'toolu_never', null, 512 * 1024)) === null && opened.length === 0)
      check('also for a message looked up by its id', (await results.findMessage(big, '12345678-1234-1234-1234-123456789012')) === null && (await results.findMessage(big, '12345678-1234-1234-1234-123456789012')) === null && opened.length === 1)
      fs.appendFileSync(big, rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_never', content: 'now here' }] } }))
      opened.length = 0
      const now = await results.findResult(big, 'toolu_never', null, 512 * 1024)
      check('the miss is forgotten when the file grows, and the result is found', !!now && now.content === 'now here' && opened.length === 1)
      check('a result at a known place is read without any search', (await results.findResult(big, 'toolu_deep', { start: 0, len: Buffer.byteLength(rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_deep', content: 'deep' }] } })) - 1 })).content === 'deep')
    } finally { fs.promises.open = realOpen }
    fs.rmSync(big)
  }

  console.log('a hub chat sends a short history')
  {
    const HID = (n) => 'claude-hub-' + n
    const hubFile = path.join(dir, HID('tools') + '.jsonl')
    const LONG = 'z'.repeat(150000)
    const query = ({ prompt, options }) => {
      async function* run() {
        for await (const u of prompt) {
          const kind = JSON.stringify(u.message.content).includes('texts') ? 'texts' : 'tools'
          yield { type: 'system', subtype: 'init', session_id: HID(kind), model: 'fake' }
          if (kind === 'tools') {
            for (let i = 0; i < 700; i++) {
              yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_hb' + i, name: 'Write', input: { file_path: 'f' + i + '.txt', content: LONG } }] } }
              yield { type: 'user', parent_tool_use_id: null, tool_use_result: { type: 'update', filePath: 'f' + i + '.txt', content: LONG, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-old', '+new', '+newer'] }] },
                message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_hb' + i, content: 'The file f has been updated successfully.' }] } }
            }
          } else for (let i = 0; i < 100; i++) yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'w'.repeat(60000) }] } }
          yield { type: 'result', subtype: 'success', is_error: false, duration_ms: 5 }
        }
      }
      const it = run()
      it.interrupt = async () => {}
      return it
    }
    fs.writeFileSync(hubFile, asst(use('toolu_hb5', 'Write', { file_path: 'f5.txt', content: LONG })) + reply('toolu_hb5', 'The file f has been updated successfully.'))
    const textsFile = path.join(dir, HID('texts') + '.jsonl')
    fs.writeFileSync(textsFile, '')
    const app = mkApp(new Hub({ queryFn: query }))
    const c = await connect(app)
    const tools = await app.hub.create({ cwd, text: 'tools' })
    await until(() => tools.events.some((e) => e.kind === 'done'), 20000)
    const h = (await c.open(tools.id)).find((x) => x.m.type === 'history')
    const evs = h.m.events
    const tool5 = evs.find((e) => e.kind === 'tool' && e.id === 'toolu_hb' + (700 - 1))
    check('a hub chat keeps and sends only a short look at each step\'s input, and says it was cut', tool5 && tool5.input.content.length <= 800 && tool5.input.content.length > 100 && tool5.cut === true && tool5.input.file_path === 'f699.txt')
    check('with 700 big writes the history stays well under 2 MB', h.raw.length < 1024 * 1024, 'bytes ' + h.raw.length)
    const kept = tools.events.reduce((n, e) => n + JSON.stringify(e).length, 0)
    check('and the memory the chat holds is small too', tools.events.length <= 600 && kept < 1024 * 1024, 'bytes ' + kept)
    const tr = evs.find((e) => e.kind === 'tool-result' && e.id === 'toolu_hb699')
    check('the SDK\'s account of the edit gives the step its counts', tr.change === 'update' && tr.added === 2 && tr.removed === 1)
    const got5 = await c.ask('toolInput', tools.id, 'toolu_hb5')
    check('the whole input comes when the step is opened', got5.m.input && got5.m.input.content === LONG && !got5.m.cut && got5.m.input.file_path === 'f5.txt')
    const gone = await c.ask('toolInput', tools.id, 'toolu_nope')
    check('an input the transcript doesn\'t have says it is missing', gone.m.missing === true)
    const odd = await c.ask('toolInput', 'c:99999999-9999-9999-9999-999999999999', 'toolu_hb5')
    check('so does one asked of a chat the hub doesn\'t know', odd.m.missing === true)

    const texts = await app.hub.create({ cwd, text: 'texts' })
    await until(() => texts.events.filter((e) => e.kind === 'assistant').length === 100, 20000)
    const t = (await c.open(texts.id)).find((x) => x.m.type === 'history')
    check('a long chat of long replies is cut to its newest part, which says so', t.m.trimmed === true && t.raw.length < 1.7 * 1024 * 1024 && t.m.events.length > 5 && t.m.events.length < 100 && t.m.events[t.m.events.length - 1].seq === texts.events[texts.events.length - 1].seq, 'bytes ' + t.raw.length)
    check('a reply is held up to 40,000 characters', texts.events.every((e) => e.kind !== 'assistant' || e.text.length <= 40000))
    check('a chat that fits is sent whole, not marked cut', h.m.trimmed === undefined && h.m.events.length === tools.events.length)
    c.ws.close()
    await app.close()
    app.hub.closeAll()
    fs.rmSync(hubFile)
    fs.rmSync(textsFile)
  }

  console.log('exact edits')
  {
    const hunkLines = Array.from({ length: PATCH_TEST }, (_, i) => '+line ' + i)
    fs.writeFileSync(file, [
      asst(use('toolu_w1', 'Write', { file_path: 'new.txt', content: 'a\nb\nc\n' }), use('toolu_w2', 'Write', { file_path: 'old.txt', content: 'x' }), use('toolu_e1', 'Edit', { file_path: 'a.js', old_string: 'foo', new_string: 'bar', replace_all: true }),
        use('toolu_e2', 'Edit', { file_path: 'b.js', old_string: 'q', new_string: 'r' }), use('toolu_p1', 'Edit', { file_path: 'c.js', old_string: 'q', new_string: 'r' }), use('toolu_p2', 'Read', { file_path: 'a' }), use('toolu_p3', 'Read', { file_path: 'b' })),
      reply('toolu_w1', 'File created successfully at: new.txt', { type: 'create', filePath: 'new.txt', content: 'a\nb\nc\n', structuredPatch: [], originalFile: null }),
      reply('toolu_w2', 'The file old.txt has been updated successfully.', { type: 'update', filePath: 'old.txt', content: 'x', structuredPatch: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 1, lines: [' keep', '-gone', '-more'] }, { oldStart: 9, oldLines: 1, newStart: 8, newLines: 2, lines: ['+one', '+two', ' ctx'] }], userModified: false }),
      reply('toolu_e1', 'The file a.js has been updated. All occurrences were replaced.', { filePath: 'a.js', oldString: 'foo', newString: 'bar', replaceAll: true, userModified: true, structuredPatch: [
        { oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, lines: ['-foo', '+bar'] }, { oldStart: 40, oldLines: 1, newStart: 40, newLines: 1, lines: ['-foo', '+bar'] }] }),
      reply('toolu_e2', 'The file b.js has been updated successfully.', { filePath: 'b.js', oldString: 'q', newString: 'r', replaceAll: false, structuredPatch: [{ oldStart: 812, oldLines: 3, newStart: 812, newLines: 3, lines: [' a', '-q', '+r', ' b'] }] }),
      reply('toolu_p1', 'The file c.js has been updated successfully.', { filePath: 'c.js', replaceAll: false, structuredPatch: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: PATCH_TEST, lines: hunkLines }] }),
      rec({ type: 'user', uuid: 'two', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_p2', content: 'one' }, { type: 'tool_result', tool_use_id: 'toolu_p3', content: 'two' }] }, toolUseResult: { type: 'update', structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] } }),
    ].join(''))
    const evs = new Tail(file).initial()
    const r = (id) => evs.find((e) => e.kind === 'tool-result' && e.id === id)
    check('a new file: change create, its lines counted as added', r('toolu_w1').change === 'create' && r('toolu_w1').added === 3 && r('toolu_w1').removed === 0)
    check('a write over a file: change update, the patch\'s lines counted', r('toolu_w2').change === 'update' && r('toolu_w2').added === 2 && r('toolu_w2').removed === 2)
    check('replace all is said, and the lines counted over every place', r('toolu_e1').replaceAll === true && r('toolu_e1').added === 2 && r('toolu_e1').removed === 2 && r('toolu_e1').change === undefined)
    check('an edit that is not replace all says nothing of it', r('toolu_e2').replaceAll === undefined && r('toolu_e2').added === 1 && r('toolu_e2').removed === 1)
    check('a result that came with others carries no counts', r('toolu_p2').added === undefined && r('toolu_p3').added === undefined && r('toolu_p2').change === undefined)
    check('an error carries none either', results.toolResult('x', true, 'nope', { type: 'update', structuredPatch: [] }).added === undefined)
    check('and a call with no account of its outcome is as before', results.toolResult('x', false, 'fine').added === undefined && toEvents({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } })[0].kind === 'tool-result')

    const app = mkApp()
    const c = await connect(app)
    await until(() => c.got.find((g) => g.m.type === 'hello' && g.m.sessions.some((s) => s.id === chatId)))
    await c.open(chatId)
    const full = async (id) => (await c.ask('toolResult', chatId, id)).m
    let g = await full('toolu_w1')
    check('opened, a new file says create', g.kind === 'create' && g.added === 3 && g.structuredPatch === undefined && g.patchCut === undefined)
    g = await full('toolu_w2')
    check('a write over a file brings its patch, the hunks as Claude Code recorded them', g.kind === 'update' && g.structuredPatch.length === 2 && g.structuredPatch[0].oldStart === 3 && g.structuredPatch[1].lines.join('|') === '+one|+two| ctx' && g.added === 2 && g.removed === 2)
    g = await full('toolu_e1')
    check('replace all and a hand change are passed on, with every hunk', g.replaceAll === true && g.userModified === true && g.structuredPatch.length === 2 && g.structuredPatch[1].oldStart === 40)
    g = await full('toolu_e2')
    check('the place in the file is there for an edit: line 812', g.structuredPatch[0].oldStart === 812 && g.structuredPatch[0].newStart === 812 && g.replaceAll === undefined && g.kind === undefined)
    g = await full('toolu_p1')
    check('a huge patch is cut, and says so, while the counts stay right', g.patchCut === true && g.structuredPatch[0].lines.length === results.PATCH_LINES && g.added === PATCH_TEST && g.removed === 0 && g.structuredPatch[0].newLines === PATCH_TEST)
    g = await full('toolu_p2')
    check('a result sharing its record gets no account of an edit', g.text === 'one' && g.kind === undefined && g.structuredPatch === undefined)
    c.ws.close()
    await app.close()
    app.hub.closeAll()
  }

  console.log('inputs say when they were cut')
  {
    const many = {}
    for (let i = 0; i < 60; i++) many['k' + i] = i
    check('an object with more than 40 keys says it was cut', results.toolInput('X', many).cut === true && Object.keys(results.toolInput('X', many).input).length === 40)
    check('so does nesting deeper than 3 levels', results.toolInput('X', { a: { b: { c: { d: { e: 1 } } } } }).cut === true && results.toolInput('X', { a: { b: { c: 1 } } }).cut === false)
    check('and a list of more than 100', results.toolInput('X', { a: Array.from({ length: 101 }, (_, i) => i) }).cut === true)
    check('a string cut for the budget says so; short ones don\'t', results.toolInput('X', { command: 'x'.repeat(50000) }).cut === true && results.toolInput('X', { command: 'ls' }).cut === false)
    check('a tool call event with a cut input carries cut: true, an intact one has no flag', toEvents({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'x'.repeat(50000) } }] } })[0].cut === true && toEvents({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'ls' } }] } })[0].cut === undefined)
  }

  console.log('the to-do steps older than what a chat opens with')
  {
    const filler = rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(100000) }] } })
    fs.writeFileSync(file, [
      asst(use('toolu_tc1', 'TaskCreate', { subject: 'Write the thing', description: 'all of it' })),
      reply('toolu_tc1', 'Task #1 created successfully: Write the thing'),
      asst(use('toolu_tc2', 'TaskCreate', { subject: 'Test the thing' }), use('toolu_other', 'Bash', { command: 'ls' })),
      reply('toolu_tc2', [{ type: 'text', text: 'Task #2 created successfully: Test the thing' }]),
      reply('toolu_other', 'Task #9 created successfully: this is only output of a command'),
      asst(use('toolu_tu1', 'TaskUpdate', { taskId: '1', status: 'completed' })),
      asst(use('toolu_tw1', 'TodoWrite', { todos: [{ content: 'one', status: 'pending', activeForm: 'Doing one' }] })),
      filler.repeat(30),
      asst(use('toolu_tu2', 'TaskUpdate', { taskId: '2', status: 'in_progress' })),
    ].join(''))
    const app = mkApp()
    const c = await connect(app)
    await until(() => c.got.find((g) => g.m.type === 'hello' && g.m.sessions.some((s) => s.id === chatId)))
    const n0 = c.got.length
    await c.open(chatId)
    const t = (await until(() => c.got.slice(n0).find((x) => x.m.type === 'tasks'))) || { m: {} }
    const hist = c.got.slice(n0).find((x) => x.m.type === 'history').m
    check('the chat\'s earlier to-do steps come as one more message, oldest first, each with its input', t.m.id === chatId && Array.isArray(t.m.steps) && t.m.steps.map((s) => s.id).join() === 'toolu_tc1,toolu_tc2,toolu_tu1,toolu_tw1' && t.m.steps[0].input.subject === 'Write the thing' && t.m.steps[3].input.todos[0].content === 'one')
    check('a created task carries the number its reply gave it (whichever way the reply is written)', t.m.steps[0].created === '1' && t.m.steps[1].created === '2' && t.m.steps[2].created === undefined)
    check('a step is a tool step like the others (name, id, line of text)', t.m.steps[2].kind === 'tool' && t.m.steps[2].name === 'TaskUpdate' && t.m.steps[2].text === '#1 completed')
    check('a step the history already holds is not sent again', hist.events.some((e) => e.id === 'toolu_tu2') && !t.m.steps.some((s) => s.id === 'toolu_tu2') && !hist.events.some((e) => e.id === 'toolu_tc1'))
    check('the history itself comes first, and no other tool step is in the message', c.got.findIndex((x) => x.m.type === 'history') < c.got.findIndex((x) => x.m.type === 'tasks') && !t.m.steps.some((s) => s.id === 'toolu_other'))
    c.ws.close()
    await app.close()
    app.hub.closeAll()

    const lots = path.join(dir, 'lots.jsonl')
    fs.writeFileSync(lots, Array.from({ length: 650 }, (_, i) => asst(use('toolu_l' + i, 'TaskUpdate', { taskId: String(i), status: 'completed' }))).join('') + filler.repeat(3))
    const steps = await results.olderTasks(lots, new Set(), 256 * 1024)
    check('it is bounded: the newest 500 task steps, oldest first', steps.length === 500 && steps[0].id === 'toolu_l150' && steps[499].id === 'toolu_l649' && results.TASK_STEPS === 500)
    check('a file without any to-do steps gives none', (await results.olderTasks(file.replace('.jsonl', '-none.jsonl'), new Set())).length === 0 && (await results.olderTasks(lots, new Set(steps.map((s) => s.id)))).length === 150)
    const big = { todos: Array.from({ length: 60 }, (_, i) => ({ content: 'c'.repeat(500), status: 'pending', i })) }
    fs.writeFileSync(lots, asst(use('toolu_bigtodo', 'TodoWrite', big)))
    const cutStep = (await results.olderTasks(lots, new Set()))[0]
    check('an oversize to-do step is cut and says so', cutStep.cut === true && JSON.stringify(cutStep.input).length < 12000)
    fs.rmSync(lots)
  }

  fs.writeFileSync(file, fileLines.join(''))

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
