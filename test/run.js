const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

const HUB_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-home-'))
process.env.CLAUDE_HUB_HOME = HUB_HOME

const WEB_DIST = path.join(HUB_HOME, 'web')
fs.mkdirSync(path.join(WEB_DIST, 'assets'), { recursive: true })
fs.writeFileSync(path.join(WEB_DIST, 'index.html'), '<!doctype html><title>Awaydesk</title><script type="module" src="/assets/app-test.js"></script>')
fs.writeFileSync(path.join(WEB_DIST, 'pair.html'), '<!doctype html><title>Sign in</title><p>Pairing code</p><script type="module" src="/assets/pair-test.js"></script>')
fs.writeFileSync(path.join(WEB_DIST, 'assets', 'app-test.js'), 'export {}')
fs.writeFileSync(path.join(WEB_DIST, 'assets', 'pair-test.js'), 'export {}')
for (const f of ['manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) fs.copyFileSync(path.join(__dirname, '..', 'web', 'public', f), path.join(WEB_DIST, f))
process.env.CLAUDE_HUB_WEB = WEB_DIST

const { Hub } = require('../src/sessions')
const { createServer } = require('../src/server')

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

function fakeQuery(log, keepId) {
  return ({ prompt, options }) => {
    log.options = options
    let interrupted = false
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: keepId && options.resume && !options.forkSession ? options.resume : 'claude-123', model: 'fake-model' }
      for await (const u of prompt) {
        log.prompts.push(u.message.content)
        yield { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Writ' } } }
        yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'hello.txt', content: 'hi' } }] } }
        const ac = new AbortController()
        const r = await options.canUseTool('Write', { file_path: 'hello.txt', content: 'hi' }, { signal: ac.signal, title: 'Claude wants to create hello.txt' })
        log.answers.push(r)
        yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: r.behavior === 'allow' ? 'Done.' : 'Okay, I won\'t.' }] } }
        yield { type: 'assistant', parent_tool_use_id: 'sub-1', message: { content: [{ type: 'text', text: 'subagent chatter' }] } }
        yield { type: 'result', subtype: interrupted ? 'error_during_execution' : 'success', is_error: false, duration_ms: 1200 }
      }
    }
    const it = run()
    it.interrupt = async () => { interrupted = true }
    return it
  }
}

function request(port, p, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    }).on('error', reject)
  })
}

function countChild(r, name) {
  const m = /(\d+) passed, (\d+) failed\r?\nTEST-FILE-COMPLETE (\d+)\s*$/.exec(r.stdout || '')
  const whole = !!m && Number(m[3]) === Number(m[1]) + Number(m[2])
  if (whole) { passed += Number(m[1]); failed += Number(m[2]) }
  if (!whole || r.status !== 0) check(name + ' ran to the end (summary line and TEST-FILE-COMPLETE last)', false, 'exit ' + r.status)
}

async function main() {
  console.log('sessions')
  {
    const log = { prompts: [], answers: [] }
    const hub = new Hub({ queryFn: fakeQuery(log) })
    const deltas = []
    hub.on('delta', (id, t) => deltas.push(t))
    const s = await hub.create({ cwd: os.tmpdir(), model: 'haiku', text: 'Create hello.txt' })
    const ask = await until(() => s.events.find((e) => e.kind === 'permission'))
    check('a prompt reaches Claude, and a permission question comes back', log.prompts[0] === 'Create hello.txt' && !!ask &&
      ask.title === 'Claude wants to create hello.txt' && ask.detail.includes('hello.txt') && ask.detail.includes('hi'))
    check('the session waits for the answer', s.status === 'waiting' && s.summary().asking === 1 && !('waiting' in s.summary()))
    check('the reply streams in as it is written', deltas[0] === 'Writ')
    check('it runs as the live account, whatever window started the hub', !('CLAUDE_CONFIG_DIR' in log.options.env) &&
      log.options.model === 'haiku' && log.options.includePartialMessages === true)
    check('a wrong answer id changes nothing', s.answer('nope', true) === false && s.status === 'waiting')
    s.answer(ask.reqId, true)
    await until(() => s.status === 'idle')
    check('Allow lets the tool run, with its input unchanged', log.answers[0].behavior === 'allow' && log.answers[0].updatedInput.file_path === 'hello.txt')
    check('the turn finishes, and Claude\'s session id is known', s.status === 'idle' && s.claudeId === 'claude-123' &&
      s.events.some((e) => e.kind === 'assistant' && e.text === 'Done.') && s.events.some((e) => e.kind === 'done' && e.ok))
    check('a subagent\'s own conversation isn\'t shown', !s.events.some((e) => e.text === 'subagent chatter'))
    check('the title is the first prompt', s.title === 'Create hello.txt')
    s.send('Again')
    const ask2 = await until(() => s.events.filter((e) => e.kind === 'permission')[1])
    s.answer(ask2.reqId, false)
    await until(() => s.status === 'idle')
    check('Deny turns it down, with a reason Claude sees', log.answers[1].behavior === 'deny' && /phone/.test(log.answers[1].message))
    s.send('Third')
    await until(() => s.status === 'waiting')
    s.close()
    await until(() => s.status === 'ended', 2000)
    check('closing a session cancels its open question', log.answers[2] && log.answers[2].behavior === 'deny' &&
      s.events.some((e) => e.kind === 'answer' && e.how === 'cancelled'))
    hub.closeAll()
  }

  console.log('the bridge')
  {
    const log = { prompts: [], answers: [] }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-test-'))
    const app = createServer({ token: 'a'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery(log) }), playground: dir })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const cookie = 'hub=' + 'a'.repeat(64)

    let r = await request(port, '/')
    check('without signing in, only the page to type a pairing code is there', r.status === 401 && /pairing code/i.test(r.body) &&
      !/app-test\.js/.test(r.body) && /pair-test\.js/.test(r.body))
    r = await request(port, '/?t=' + 'b'.repeat(64))
    check('a wrong link is refused', r.status === 403 && !r.headers['set-cookie'])
    r = await request(port, '/?t=' + 'a'.repeat(64))
    check('the right link sets a private cookie and leaves the address bar', r.status === 302 && r.headers.location === '/' &&
      /HttpOnly/.test(r.headers['set-cookie'][0]) && /SameSite=Lax/.test(r.headers['set-cookie'][0]) && !/Secure/.test(r.headers['set-cookie'][0]))
    r = await request(port, '/', { Cookie: cookie })
    check('with the cookie, the page loads, with a strict content policy', r.status === 200 && /Awaydesk/.test(r.body) &&
      /script-src 'self'/.test(r.headers['content-security-policy']))
    r = await request(port, '/../package.json', { Cookie: cookie })
    check('nothing outside the page\'s own files is served', r.status === 404)
    r = await request(port, '/assets/app-test.js')
    check('the app\'s code holds nothing private: served without the cookie, kept by the browser', r.status === 200 &&
      /javascript/.test(r.headers['content-type']) && /immutable/.test(r.headers['cache-control']))
    const odd = await Promise.all(['/app.js', '/assets/%2e%2e/token', '/assets/.hidden', '/index.html', '/pair.html'].map((p) => request(port, p, { Cookie: cookie })))
    check('nothing else is served, however it\'s asked for', odd.every((x) => x.status === 404))
    const pub = await Promise.all(['/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon.svg', '/icon-maskable-512.png'].map((p) => request(port, p)))
    check('the app\'s manifest and icons are served without it (the browser fetches them that way)', pub.every((x) => x.status === 200) &&
      pub[0].headers['content-type'] === 'application/manifest+json' && JSON.parse(pub[0].body).display === 'standalone' &&
      pub[1].headers['content-type'] === 'image/png' && pub[4].status === 200 && pub[4].headers['content-type'] === 'image/png' &&
      JSON.parse(pub[0].body).icons.every((i) => pub.some((x, k) => x.status === 200 && ['/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon.svg', '/icon-maskable-512.png'][k] === i.src)))

    const [{ port: px }] = await app.listen(['127.0.0.1'], 0, { proxied: true })
    r = await request(px, '/?t=' + 'a'.repeat(64))
    check('through HTTPS, the cookie is also marked secure', r.status === 302 && /; Secure/.test(r.headers['set-cookie'][0]))
    const hookThere = await new Promise((resolve) => {
      const q = http.request({ host: '127.0.0.1', port: px, path: '/claude-hub/hooks/' + 'f'.repeat(64) + '/permission', method: 'POST',
        headers: { 'Content-Type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode) })
      q.end(JSON.stringify({ session_id: 'x', tool_name: 'Bash', tool_input: { command: 'ls' } }))
    })
    check('and Claude Code\'s hooks are never answered there, even with the right secret', hookThere === 404)
    const tryPx = (headers) => new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:' + px + '/ws', { headers })
      ws.on('open', () => { ws.close(); resolve(true) })
      ws.on('error', () => resolve(false))
      ws.on('unexpected-response', () => resolve(false))
    })
    check('its live connection works from the HTTPS page', await tryPx({ Cookie: cookie, Origin: 'https://pc.tailnet.ts.net', 'X-Forwarded-Host': 'pc.tailnet.ts.net' }))
    check('but not from a plain-HTTP page or another site', !(await tryPx({ Cookie: cookie, Origin: 'http://pc.tailnet.ts.net', 'X-Forwarded-Host': 'pc.tailnet.ts.net' })) &&
      !(await tryPx({ Cookie: cookie, Origin: 'https://evil.example', 'X-Forwarded-Host': 'pc.tailnet.ts.net' })))

    const tryWs = (headers) => new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers })
      ws.inbox = []
      ws.on('message', (d) => ws.inbox.push(JSON.parse(String(d))))
      ws.on('open', () => resolve(ws))
      ws.on('error', () => resolve(null))
      ws.on('unexpected-response', () => resolve(null))
    })
    check('the live connection needs the cookie', (await tryWs({ Origin: 'http://127.0.0.1:' + port })) === null)
    check('and must come from the page itself, not another site', (await tryWs({ Cookie: cookie, Origin: 'https://evil.example' })) === null)
    const ws = await tryWs({ Cookie: cookie, Origin: 'http://127.0.0.1:' + port })
    check('from the page, with the cookie, it connects', !!ws)
    const inbox = ws.inbox
    const hello = await until(() => inbox.find((m) => m.type === 'hello'))
    check('it says hello with the sessions and the default folder', hello && Array.isArray(hello.sessions) && hello.defaults.cwd === dir)
    ws.send(JSON.stringify({ type: 'start', cwd: path.join(dir, 'missing'), text: 'x' }))
    check('a folder that doesn\'t exist is refused', !!(await until(() => inbox.find((m) => m.type === 'error' && /No such folder/.test(m.text)))))
    ws.send(JSON.stringify({ type: 'start', cwd: dir, model: 'haiku', mode: 'bypassPermissions', text: 'Create hello.txt' }))
    const started = await until(() => inbox.find((m) => m.type === 'started'))
    const ask = await until(() => inbox.find((m) => m.type === 'event' && m.event.kind === 'permission'))
    check('starting a chat from the page streams its question back', !!started && !!ask && ask.id === started.id)
    check('a request to skip permission checks is ignored (the user\'s own default applies)', log.options.permissionMode === undefined)
    const rowOf = (pred) => until(() => inbox.filter((m) => m.type === 'sessions').map((m) => m.sessions.find((x) => x.id === started.id)).find((x) => x && pred(x)))
    const askingRow = await rowOf((x) => x.status === 'waiting')
    check('a chat asking for permission goes to the page with its open questions counted apart, never as waiting for a reset', !!askingRow && !('waiting' in askingRow) && askingRow.asking === 1, JSON.stringify(askingRow))
    ws.send(JSON.stringify({ type: 'answer', id: started.id, reqId: ask.event.reqId, allow: true }))
    const done = await until(() => inbox.find((m) => m.type === 'event' && m.event.kind === 'done'))
    check('Allow from the page finishes the turn', !!done && log.answers[0].behavior === 'allow')
    const idleRow = await rowOf((x) => x.status === 'idle')
    check('... and once answered it has no waiting either (a 0 there was drawn on the page)', !!idleRow && !('waiting' in idleRow) && idleRow.asking === 0, JSON.stringify(idleRow))
    ws.send(JSON.stringify({ type: 'open', id: started.id }))
    const hist = await until(() => inbox.find((m) => m.type === 'history'))
    check('opening a session sends its history', hist && hist.events.some((e) => e.kind === 'user') && hist.events.some((e) => e.kind === 'assistant'))
    ws.close()
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  console.log('every chat on this PC')
  {
    const { Chats, Tail, toEvents } = require('../src/chats')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-chats-'))
    const sw = path.join(home, '.claude-switcher')
    const S = path.join(home, '.claude', 'sessions')
    const P = path.join(home, '.claude', 'projects')
    fs.mkdirSync(S, { recursive: true })
    fs.mkdirSync(sw, { recursive: true })
    const appDir = path.join(home, 'code', 'app')
    const pinned = path.join(home, 'code', 'pinned')
    fs.mkdirSync(appDir, { recursive: true })
    fs.mkdirSync(pinned, { recursive: true })
    const now = Date.now()
    fs.writeFileSync(path.join(sw, 'registry.json'), JSON.stringify({
      accounts: [{ name: 'Work', label: 'Work account' }, { name: 'Side' }],
      pins: { [pinned.toLowerCase()]: 'Side' },
      liveLog: [{ name: 'Side', at: now - 3600e3 }, { name: 'Work', at: now - 600e3 }],
    }))
    const session = (pid, id, cwd, status, entry) => fs.writeFileSync(path.join(S, pid + '.json'), JSON.stringify({
      pid, sessionId: id, cwd, status, name: 'chat-' + id.slice(0, 4), entrypoint: entry || 'claude-vscode', updatedAt: now, statusUpdatedAt: now }))
    const transcript = (cwd, id, recs) => {
      const d = path.join(P, cwd.replace(/[^A-Za-z0-9]/g, '-'))
      fs.mkdirSync(d, { recursive: true })
      fs.writeFileSync(path.join(d, id + '.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n')
      return path.join(d, id + '.jsonl')
    }
    const A = '11111111-1111-1111-1111-111111111111'
    const B = '22222222-2222-2222-2222-222222222222'
    const C = '33333333-3333-3333-3333-333333333333'
    session(process.pid, A, appDir, 'busy')
    session(process.ppid, B, pinned, 'idle', 'cli')
    session(2147483000, C, appDir, 'idle')
    const fileA = transcript(appDir, A, [
      { type: 'user', message: { role: 'user', content: 'Fix the login bug' } },
      { type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Looking at it.' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } },
      { type: 'ai-title', aiTitle: 'Login bug fix' },
    ])
    transcript(pinned, B, [{ type: 'user', message: { role: 'user', content: 'Write the docs' } }])

    const chats = new Chats({ home, switcherRoot: sw })
    const list = chats.list()
    const a = list.find((x) => x.sessionId === A)
    const b = list.find((x) => x.sessionId === B)
    check('open chats are listed, and one whose program has ended is not', list.length === 2 && !!a && !!b && !list.some((x) => x.sessionId === C))
    check('with its title, folder, and whether it is working', a.title === 'Login bug fix' && a.cwd === appDir && a.status === 'working' && b.status === 'idle')
    check('where it runs', a.source === 'VS Code' && b.source === 'Terminal')
    check('and its account: the live one at the time, by its own label', a.account === 'Work account')
    check('a chat in a pinned folder is on that folder\'s account', b.account === 'Side')
    check('without a title, its first message stands in', b.title === 'Write the docs')
    check('watched chats can\'t be written to from here', a.readonly === true)

    const pinsFile = path.join(sw, 'chat-pins.tsv')
    fs.writeFileSync(pinsFile, A + '\tSide\tFix the login bug\n' + B + '\tWork\t\nshort\tSide\t\n' + C + '\t../bad\t\n')
    let pl = chats.list()
    check('a chat pinned to an account shows that account', pl.find((x) => x.sessionId === A).accountName === 'Side' && pl.find((x) => x.sessionId === A).account === 'Side')
    check('even in a folder pinned to another, which the chat\'s own pin beats', pl.find((x) => x.sessionId === B).accountName === 'Work' && pl.find((x) => x.sessionId === B).account === 'Work account')
    check('a line that isn\'t a chat or an account is skipped', chats.chatPins().size === 2)
    let reads = 0
    const realRead = fs.readFileSync
    fs.readFileSync = function (f) { if (String(f) === pinsFile) reads++; return realRead.apply(this, arguments) }
    try { chats.list(); chats.list(); chats.list() } finally { fs.readFileSync = realRead }
    check('the file is read again only when it changes', reads === 0)
    fs.writeFileSync(pinsFile, B + '\tSide\t\n')
    fs.utimesSync(pinsFile, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
    pl = chats.list()
    check('and when it does, the chats follow it', pl.find((x) => x.sessionId === A).accountName === 'Work' && pl.find((x) => x.sessionId === B).accountName === 'Side')
    fs.rmSync(pinsFile)
    pl = chats.list()
    check('with no pins file the rule is as before: the folder\'s pin, else the live log', pl.find((x) => x.sessionId === A).accountName === 'Work' && pl.find((x) => x.sessionId === B).accountName === 'Side')
    const nested = path.join(pinned, 'deeper')
    fs.mkdirSync(nested, { recursive: true })
    check('the deepest pinned folder wins', chats.accountOf(nested, now, { pins: { [pinned]: 'Side', [path.dirname(pinned)]: 'Work' } }).name === 'Side')

    const tail = new Tail(fileA)
    const first = tail.initial()
    check('opening a chat reads its conversation', first.map((e) => e.kind).join(',') === 'user,assistant,tool' && first[2].text === 'npm test')
    fs.appendFileSync(fileA, JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'All tests pass.' }] } }) + '\n' +
      '{"type":"assistant","message":{"content":[{"type":"text","text":"half a li')
    const more = tail.poll()
    check('then only what is added, and never a line still being written', more.length === 1 && more[0].text === 'All tests pass.' && more[0].seq === 4)
    fs.appendFileSync(fileA, 'ne"}]}}\n')
    check('which arrives once it is complete', tail.poll().map((e) => e.text).join() === 'half a line')

    const ev = (r) => toEvents(r).map((e) => e.kind + ':' + (e.text || e.name)).join(' | ')
    check('background agents, interruptions and commands read as short notes', ev({ type: 'user', message: { content: '<task-notification>x</task-notification>' } }) === 'line:A background agent reported back' &&
      ev({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }) === 'line:Interrupted' &&
      ev({ type: 'user', message: { content: '<command-name>/compact</command-name>' } }) === 'line:Ran /compact')
    check('a usage limit shows as an error', ev({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: "You've hit your session limit" }] } }) === "error:You've hit your session limit")
    check('a subagent\'s conversation and Claude Code\'s own notes are left out', ev({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'x' }] } }) === '' &&
      ev({ type: 'user', isMeta: true, message: { content: 'x' } }) === '')
    const thought = toEvents({ type: 'assistant', message: { model: 'm', content: [{ type: 'thinking', thinking: 'Check the tests first.', signature: 's' },
      { type: 'thinking', thinking: '', signature: 's' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } })
    check('Claude\'s thinking shows (where Claude Code keeps it), and each tool call has its id', thought.length === 2 &&
      thought[0].kind === 'thinking' && thought[0].text === 'Check the tests first.' && thought[1].kind === 'tool' && thought[1].id === 't1')
    const results = toEvents({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'lots of output' },
      { type: 'tool_result', tool_use_id: 't2', is_error: true, content: [{ type: 'text', text: 'No such file' }] }] } })
    check('a tool call that finished says so, with a short look at what it returned, and the error if it failed', results.length === 2 &&
      results[0].kind === 'tool-result' && results[0].id === 't1' && results[0].ok === true && results[0].text === 'lots of output' && results[0].lines === 1 && !results[0].more &&
      results[1].ok === false && results[1].text === 'No such file')
    const { Session } = require('../src/sessions')
    const s = new Session({ cwd: home })
    s.handle({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Plan it.' }, { type: 'tool_use', id: 'u1', name: 'Read', input: { file_path: 'a.js' } }] } })
    s.handle({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'x' }] } })
    check('the hub\'s own chats say the same', s.events.map((e) => e.kind + ':' + (e.id || e.text)).join(' | ') === 'thinking:Plan it. | tool:u1 | tool-result:u1')

    const app = createServer({ token: 'c'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) }), chats, playground: home, scanMs: 50, tailMs: 50 })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'c'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const inbox = []
    ws.on('message', (d) => inbox.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    const hello = await until(() => inbox.find((m) => m.type === 'hello'))
    check('the phone gets every chat in one list, without file paths', hello && hello.sessions.length === 2 &&
      hello.sessions.every((s) => !('file' in s)))
    ws.send(JSON.stringify({ type: 'open', id: 'c:' + A }))
    const hist = await until(() => inbox.find((m) => m.type === 'history'))
    check('opening a VS Code chat sends its conversation, marked as watch-only', hist && hist.readonly === true && hist.events.length === 5)
    fs.appendFileSync(fileA, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Thanks' } }) + '\n')
    const live = await until(() => inbox.find((m) => m.type === 'event' && m.event.text === 'Thanks'))
    check('and new messages follow as they are written', !!live && live.id === 'c:' + A)
    session(process.pid, A, appDir, 'idle')
    const update = await until(() => inbox.find((m) => m.type === 'sessions' && m.sessions.some((s) => s.id === 'c:' + A && s.status === 'idle')))
    check('a chat going idle updates the list by itself', !!update)
    ws.close()
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }

  console.log('questions from VS Code chats (hooks)')
  {
    const { Chats } = require('../src/chats')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-hooks-'))
    const S = path.join(home, '.claude', 'sessions')
    const P = path.join(home, '.claude', 'projects')
    fs.mkdirSync(S, { recursive: true })
    const cwd = path.join(home, 'app')
    fs.mkdirSync(cwd, { recursive: true })
    const V = '44444444-4444-4444-4444-444444444444'
    const T = '55555555-5555-5555-5555-555555555555'
    const now = Date.now()
    fs.writeFileSync(path.join(S, '1.json'), JSON.stringify({ pid: process.pid, sessionId: V, cwd, status: 'busy', entrypoint: 'claude-vscode', statusUpdatedAt: now }))
    fs.writeFileSync(path.join(S, '2.json'), JSON.stringify({ pid: process.ppid, sessionId: T, cwd, status: 'busy', entrypoint: 'cli', statusUpdatedAt: now }))
    const pdir = path.join(P, cwd.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(pdir, { recursive: true })
    const vfile = path.join(pdir, V + '.jsonl')
    fs.writeFileSync(vfile, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Clean up' } }) + '\n')
    fs.writeFileSync(path.join(pdir, T + '.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: 'x' } }) + '\n')
    const SECRET = '9'.repeat(64)
    const app = createServer({ token: 'c'.repeat(64), hookSecret: SECRET, hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) }),
      chats: new Chats({ home, switcherRoot: path.join(home, 'sw') }), playground: home, scanMs: 50, tailMs: 50, statePath: path.join(home, 'state.json') })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)

    const post = (p, body, onReq) => new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
        let b = ''
        res.on('data', (d) => (b += d))
        res.on('end', () => resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }))
      })
      req.on('error', () => resolve({ status: 0, aborted: true }))
      req.end(JSON.stringify(body))
      if (onReq) onReq(req)
    })
    const hookUrl = (kind) => '/claude-hub/hooks/' + SECRET + '/' + kind
    const ask = (id, extra) => Object.assign({ session_id: id, hook_event_name: 'PermissionRequest', cwd, tool_name: 'Bash',
      tool_input: { command: 'rm -rf node_modules', description: 'Remove node_modules' } }, extra || {})

    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'c'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const inbox = []
    ws.on('message', (d) => inbox.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    await until(() => inbox.find((m) => m.type === 'hello'))
    ws.send(JSON.stringify({ type: 'open', id: 'c:' + V }))
    await until(() => inbox.find((m) => m.type === 'history'))

    let r = await post('/claude-hub/hooks/' + '8'.repeat(64) + '/permission', ask(V))
    check('a wrong hook secret gets nothing', r.status === 404)
    r = await request(port, hookUrl('permission'))
    check('and so does anything but a POST', r.status === 404)

    const pending = post(hookUrl('permission'), ask(V))
    const card = await until(() => inbox.find((m) => m.type === 'event' && m.id === 'c:' + V && m.event.kind === 'permission'))
    check('a VS Code chat\'s question reaches the phone, with the command', !!card && card.event.title === 'Claude wants to run a command' &&
      card.event.detail === 'rm -rf node_modules')
    const listed = await until(() => inbox.find((m) => m.type === 'sessions' && m.sessions.some((s) => s.id === 'c:' + V && s.status === 'waiting' && s.note === 'Asking for permission')))
    check('and the list shows the chat needs you', !!listed)
    ws.send(JSON.stringify({ type: 'answer', id: 'c:' + V, reqId: card.event.reqId, allow: true }))
    r = await pending
    check('Allow from the phone answers Claude Code', r.status === 200 && r.body.hookSpecificOutput.hookEventName === 'PermissionRequest' &&
      r.body.hookSpecificOutput.decision.behavior === 'allow')

    const pending2 = post(hookUrl('permission'), ask(V))
    const card2 = await until(() => inbox.filter((m) => m.type === 'event' && m.event.kind === 'permission')[1])
    ws.send(JSON.stringify({ type: 'answer', id: 'c:' + V, reqId: card2.event.reqId, allow: false }))
    r = await pending2
    check('Deny says why', r.body.hookSpecificOutput.decision.behavior === 'deny' && /phone/.test(r.body.hookSpecificOutput.decision.message))

    let req3 = null
    post(hookUrl('permission'), ask(V), (q) => { req3 = q })
    const card3 = await until(() => inbox.filter((m) => m.type === 'event' && m.event.kind === 'permission')[2])
    req3.destroy()
    const gone = await until(() => inbox.find((m) => m.type === 'event' && m.event.kind === 'answer' && m.event.reqId === card3.event.reqId))
    check('answered at the PC first, the phone\'s card says so', !!gone && gone.event.how === 'elsewhere')
    ws.send(JSON.stringify({ type: 'answer', id: 'c:' + V, reqId: card3.event.reqId, allow: true }))
    await sleep(100)
    check('and a late tap on the phone changes nothing', app.remote.questions.size === 0)

    r = await post(hookUrl('permission'), ask(T))
    check('a terminal chat is left to the PC: no decision, straight away', r.status === 200 && Object.keys(r.body).length === 0)
    r = await post(hookUrl('permission'), ask('66666666-6666-6666-6666-666666666666'))
    check('so is a chat the hub can\'t find', r.status === 200 && Object.keys(r.body).length === 0)

    r = await post(hookUrl('notification'), { session_id: V, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' })
    const needs = await until(() => inbox.find((m) => m.type === 'sessions' && m.sessions.some((s) => s.id === 'c:' + V && s.note === 'Claude is waiting for your input')))
    check('"needs you" from Claude Code shows in the list, and doesn\'t hold anything up', r.status === 200 && !!needs)
    await sleep(1100)
    fs.appendFileSync(vfile, JSON.stringify({ type: 'user', message: { role: 'user', content: 'ok' } }) + '\n')
    const cleared = await until(() => inbox.find((m) => m.type === 'sessions' && m.sessions.some((s) => s.id === 'c:' + V && !s.note)), 3000)
    check('and clears once the chat moves again', !!cleared)
    r = await post(hookUrl('notification'), { session_id: V, notification_type: 'auth_success', message: 'Signed in' })
    await sleep(150)
    check('other notifications don\'t mark it', !app.remote.needs.has('c:' + V))

    const QS = { questions: [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }] }] }
    const form = (id) => ({ session_id: id, hook_event_name: 'PreToolUse', cwd, tool_name: 'AskUserQuestion', tool_input: QS })
    check('"I\'m away" starts off', inbox.find((m) => m.type === 'hello').away === false && app.remote.away === false)
    r = await post(hookUrl('pretooluse'), form(V))
    check('not away: a question goes straight on to the PC', r.status === 200 && Object.keys(r.body).length === 0 && app.remote.questions.size === 0)
    r = await post(hookUrl('permission'), Object.assign(form(V), { hook_event_name: 'PermissionRequest' }))
    const atPc = await until(() => inbox.find((m) => m.type === 'sessions' && m.sessions.some((s) => s.id === 'c:' + V && s.note === 'Asking you a question at the PC')))
    check('and the list says it\'s waiting at the PC (nothing to answer on the phone)', r.status === 200 && Object.keys(r.body).length === 0 &&
      !!atPc && app.remote.questions.size === 0)

    ws.send(JSON.stringify({ type: 'away', on: true }))
    const told = await until(() => inbox.find((m) => m.type === 'away' && m.on === true))
    check('the switch turns on from the phone, and every phone hears it', !!told && app.remote.away === true)
    check('and it\'s kept for next time', JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).away === true)

    const held = post(hookUrl('pretooluse'), form(V))
    const fcard = await until(() => inbox.find((m) => m.type === 'event' && m.id === 'c:' + V && m.event.kind === 'questions'))
    check('away: the question is held for the phone, with when it goes back', !!fcard && fcard.event.questions[0].question === 'Which colour?' &&
      fcard.event.until > Date.now() + 9 * 60 * 1000)
    const heldList = await until(() => inbox.find((m) => m.type === 'sessions' && m.sessions.some((s) => s.id === 'c:' + V && s.note === 'Asking you a question')))
    check('and the list shows it\'s asking', !!heldList)
    ws.send(JSON.stringify({ type: 'answerForm', id: 'c:' + V, reqId: fcard.event.reqId, answers: { 'Which colour?': 'Blue' } }))
    r = await held
    const out = r.body.hookSpecificOutput
    check('the answers go back before the tool runs, so the PC never shows the form', out.hookEventName === 'PreToolUse' &&
      out.permissionDecision === 'allow' && out.updatedInput.answers['Which colour?'] === 'Blue' &&
      JSON.stringify(out.updatedInput.questions) === JSON.stringify(QS.questions))

    const held2 = post(hookUrl('pretooluse'), form(V))
    const fcard2 = await until(() => inbox.filter((m) => m.type === 'event' && m.event.kind === 'questions')[1])
    ws.send(JSON.stringify({ type: 'answer', id: 'c:' + V, reqId: fcard2.event.reqId, allow: false }))
    r = await held2
    check('Skip tells Claude the user chose not to answer', r.body.hookSpecificOutput.permissionDecision === 'deny' &&
      /chose not to answer/.test(r.body.hookSpecificOutput.permissionDecisionReason))

    r = await post(hookUrl('pretooluse'), Object.assign(form(V), { tool_name: 'Bash', tool_input: { command: 'ls' } }))
    check('other tools are never held', Object.keys(r.body).length === 0)
    r = await post(hookUrl('pretooluse'), form('66666666-6666-6666-6666-666666666666'))
    check('nor a chat the hub can\'t find', Object.keys(r.body).length === 0)
    await app.hub.create({ cwd, text: 'Write it' })
    await until(() => app.hub.list().some((x) => x.claudeId === 'claude-123'))
    r = await post(hookUrl('pretooluse'), form('claude-123'))
    check('nor the hub\'s own chats (they ask the phone already)', Object.keys(r.body).length === 0)

    let req4 = null
    post(hookUrl('pretooluse'), form(V), (q) => { req4 = q })
    const fcard4 = await until(() => inbox.filter((m) => m.type === 'event' && m.event.kind === 'questions')[2])
    req4.destroy()
    const stopped = await until(() => inbox.find((m) => m.type === 'event' && m.event.kind === 'answer' && m.event.reqId === fcard4.event.reqId))
    check('a chat stopped at the PC closes the card', !!stopped && stopped.event.how === 'stopped')

    const held5 = post(hookUrl('pretooluse'), form(V))
    const fcard5 = await until(() => inbox.filter((m) => m.type === 'event' && m.event.kind === 'questions')[3])
    ws.send(JSON.stringify({ type: 'away', on: false }))
    r = await held5
    const back = await until(() => inbox.find((m) => m.type === 'event' && m.event.kind === 'answer' && m.event.reqId === fcard5.event.reqId))
    check('back at the PC: questions still waiting go to the PC at once', Object.keys(r.body).length === 0 && !!back && back.event.how === 'released' &&
      app.remote.needs.get('c:' + V).message === 'Asking you a question at the PC')
    check('and the switch is saved as off', JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).away === false)

    ws.close()
    await app.close()

    fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ away: true }))
    const app2 = createServer({ token: 'c'.repeat(64), hookSecret: SECRET, hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) }),
      chats: new Chats({ home, switcherRoot: path.join(home, 'sw') }), playground: home, statePath: path.join(home, 'state.json') })
    check('a restart remembers you\'re away', app2.remote.away === true)
    await app2.close()
    fs.rmSync(home, { recursive: true, force: true })
  }

  console.log('a question held too long')
  {
    const { Remote } = require('../src/remote')
    const remote = new Remote({ awayWaitMs: 60 })
    remote.setAway(true)
    let replied = 'none'
    const hows = []
    remote.on('event', (id, ev) => { if (ev.kind === 'answer') hows.push(ev.how) })
    remote.ask({ session_id: 'vs-9', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Q?', options: [{ label: 'A' }] }] } },
      (obj) => { replied = obj }, () => {}, 'pretooluse')
    await until(() => hows.length === 1, 1000)
    check('goes back to the PC after the wait, with no decision', replied === null && hows[0] === 'released' &&
      remote.needs.get('c:vs-9').message === 'Asking you a question at the PC')
  }

  console.log('Claude\'s multiple-choice questions')
  {
    const forms = require('../src/questions')
    const QS = { questions: [
      { question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cool' }] },
      { question: 'Which sizes?', header: 'Sizes', multiSelect: true, options: [{ label: 'S', description: '' }, { label: 'M', description: '' }, { label: 'L', description: '' }] },
    ] }
    check('only answers to the questions asked are kept, several choices joined as Claude Code does',
      JSON.stringify(forms.cleanAnswers(QS, { 'Which colour?': 'Blue', 'Which sizes?': ['S', 'L'], 'Injected?': 'x' })) ===
      JSON.stringify({ 'Which colour?': 'Blue', 'Which sizes?': 'S, L' }))
    check('nothing usable means no answer', forms.cleanAnswers(QS, { 'Which colour?': '  ' }) === null && forms.cleanAnswers(QS, 'Blue') === null)
    check('the phone gets text, previews included as text', JSON.stringify(forms.forPhone({ questions: [{ question: 'Q?', header: 'H',
      options: [{ label: 'A', description: 'd', preview: '<div>x</div>' }, { label: 'B', description: 'e', preview: ' ' }] }] })) ===
      JSON.stringify([{ question: 'Q?', header: 'H', multiSelect: false, options: [{ label: 'A', description: 'd', preview: '<div>x</div>' }, { label: 'B', description: 'e' }] }]))

    const PV = { questions: [
      { question: 'Which layout?', header: 'Layout', multiSelect: false, options: [{ label: 'Grid', description: '', preview: '[a][b]' }, { label: 'List', description: '', preview: '[a]\n[b]' }] },
      { question: 'Which sizes?', header: 'Sizes', multiSelect: true, options: [{ label: 'S', description: '' }, { label: 'M', description: '' }] },
      { question: 'Dark mode?', header: 'Theme', multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] },
    ], metadata: { source: 'test' } }
    const got = forms.answer(PV, { 'Which layout?': 'List', 'Which sizes?': ['S', 'M'] },
      { 'Which layout?': '  bigger gaps please ', 'Dark mode?': 'not asked about', 'Injected?': 'x' })
    const u = got.decision.updatedInput
    check('a note goes back with its answer', u.annotations['Which layout?'].notes === 'bigger gaps please')
    check('with the chosen option\'s preview, as Claude sent it', u.annotations['Which layout?'].preview === '[a]\n[b]')
    check('a note on a question left unanswered, or one not asked, is dropped', !u.annotations['Dark mode?'] && !u.annotations['Injected?'] &&
      Object.keys(u.annotations).length === 1)
    check('the rest of the tool\'s input is kept', u.metadata.source === 'test' && u.questions === PV.questions && u.answers['Which sizes?'] === 'S, M')
    check('and the phone\'s conversation shows the note', got.shown.notes['Which layout?'] === 'bigger gaps please' && got.shown.answers['Which layout?'] === 'List')
    const plain = forms.answer(PV, { 'Dark mode?': 'Yes' }, {})
    check('no notes and no previews: no annotations at all', !('annotations' in plain.decision.updatedInput) && !plain.shown.notes)

    const asked = []
    const formQuery = ({ prompt, options }) => {
      async function* run() {
        yield { type: 'system', subtype: 'init', session_id: 'claude-form', model: 'fake' }
        for await (const u of prompt) {
          void u
          const r = await options.canUseTool('AskUserQuestion', QS, { signal: new AbortController().signal })
          asked.push(r)
          yield { type: 'result', subtype: 'success', is_error: false, duration_ms: 1 }
        }
      }
      return run()
    }
    const hub = new Hub({ queryFn: formQuery })
    const s = await hub.create({ cwd: os.tmpdir(), text: 'Ask me' })
    const ev = await until(() => s.events.find((e) => e.kind === 'questions'))
    check('a hub chat\'s question becomes a form on the phone', !!ev && ev.questions.length === 2 && ev.questions[1].multiSelect === true && s.status === 'waiting')
    check('Allow can\'t answer a form', s.answer(ev.reqId, true) === false)
    s.answerForm(ev.reqId, { 'Which colour?': 'Blue', 'Which sizes?': ['M', 'L'] }, { 'Which sizes?': 'L only if it fits' })
    await until(() => asked.length === 1)
    check('the answers go back the way Claude Code expects them', asked[0].behavior === 'allow' && asked[0].updatedInput.questions === QS.questions &&
      asked[0].updatedInput.answers['Which colour?'] === 'Blue' && asked[0].updatedInput.answers['Which sizes?'] === 'M, L' &&
      asked[0].updatedInput.annotations['Which sizes?'].notes === 'L only if it fits')
    check('and the conversation shows what was chosen, and the note', s.events.some((e) => e.kind === 'answer' && e.how === 'answered' &&
      e.answers['Which colour?'] === 'Blue' && e.notes['Which sizes?'] === 'L only if it fits'))
    s.send('Again')
    const ev2 = await until(() => s.events.filter((e) => e.kind === 'questions')[1])
    s.answer(ev2.reqId, false)
    await until(() => asked.length === 2)
    check('Skip tells Claude the user chose not to answer', asked[1].behavior === 'deny' && /chose not to answer/.test(asked[1].message))
    hub.closeAll()

    const { Remote } = require('../src/remote')
    const remote = new Remote()
    let replied = null
    const reqId = remote.ask({ session_id: 'vs-1', tool_name: 'AskUserQuestion', tool_input: QS }, (obj) => { replied = obj }, () => {})
    const pend = remote.pendingFor('c:vs-1')[0]
    check('a VS Code chat\'s question becomes a form too', pend.kind === 'questions' && remote.waitingKind('c:vs-1') === 'questions')
    check('answers for the wrong chat are ignored', remote.answerForm('c:other', reqId, { 'Which colour?': 'Red' }) === false && replied === null)
    const shown = []
    remote.on('event', (id, e) => { if (e.kind === 'answer') shown.push(e) })
    remote.answerForm('c:vs-1', reqId, { 'Which colour?': 'Red' }, { 'Which colour?': 'a dark red' })
    check('and the hook replies with the answers and the note', replied && replied.hookSpecificOutput.decision.behavior === 'allow' &&
      replied.hookSpecificOutput.decision.updatedInput.answers['Which colour?'] === 'Red' &&
      replied.hookSpecificOutput.decision.updatedInput.annotations['Which colour?'].notes === 'a dark red' &&
      replied.hookSpecificOutput.decision.updatedInput.questions === QS.questions)
    check('which the phone\'s card shows', shown[0] && shown[0].answers['Which colour?'] === 'Red' && shown[0].notes['Which colour?'] === 'a dark red')
  }

  console.log('accounts, and messages from the phone to other chats')
  {
    const { Accounts } = require('../src/accounts')
    const { Chats, toEvents } = require('../src/chats')
    const inbox = require('../src/inbox')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-step3-'))
    const sw = path.join(home, '.claude-switcher')
    const login = (name, left, noFile) => {
      fs.mkdirSync(path.join(sw, 'pinning'), { recursive: true })
      fs.writeFileSync(path.join(sw, 'pinning', name + '.json'), JSON.stringify({ v: 1, expiresAt: Date.now() + left }))
      if (!noFile) { fs.mkdirSync(path.join(sw, 'pinning', name), { recursive: true }); fs.writeFileSync(path.join(sw, 'pinning', name, '.credentials.json'), '{}') }
    }
    login('Work', 20 * 86400e3)
    login('Side', 30 * 60e3)
    login('Old', -86400e3)
    login('Lost', 20 * 86400e3, true)
    login('Home', 20 * 86400e3)
    fs.writeFileSync(path.join(sw, 'registry.json'), JSON.stringify({ active: 'Work', accounts: [{ name: 'Home', label: 'Home account' },
      { name: 'Work', label: 'Work account' }, { name: 'Side' }] }))
    fs.mkdirSync(path.join(sw, 'profiles'), { recursive: true })
    for (const [name, uuid] of [['Home', 'u-home'], ['Work', 'u-work'], ['Side', 'u-side'], ['Old', 'u-old'], ['Lost', 'u-lost'], ['Plain', 'u-plain']]) {
      fs.writeFileSync(path.join(sw, 'profiles', name + '.enc'), 'not read')
      fs.writeFileSync(path.join(sw, 'profiles', name + '.meta.json'), JSON.stringify({ email: name.toLowerCase() + '@example.com', accountUuid: uuid }))
    }
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-home', emailAddress: 'home@example.com' } }))
    const accounts = new Accounts({ home, switcherRoot: sw })
    const al = accounts.list()
    check('the live account and those with a usable pinning login are offered', al.live.label === 'Home account' &&
      JSON.stringify(al.others.map((x) => x.name)) === JSON.stringify(['Work']))
    check('the rest are listed with why not: none, ending within the hour, ended, or its login missing', JSON.stringify(al.needPinning.map((x) => x.name + ':' + x.why)) ===
      JSON.stringify(['Lost:missing', 'Old:ended', 'Plain:none', 'Side:ending']))
    const pl = accounts.pinningLogin('Work')
    check('a pinning login says where it is and when it ends, never what it holds', pl.usable && pl.dir === path.join(sw, 'pinning', 'Work') && pl.expiresAt > Date.now() + 19 * 86400e3 &&
      accounts.pinningLogin('Plain') === null && accounts.pinningLogin('../x') === null)
    fs.writeFileSync(path.join(sw, 'pinning', 'Held.json'), JSON.stringify({ v: 1, expiresAt: Date.now() + 20 * 86400e3, foreign: { email: 'x@example.com' } }))
    fs.writeFileSync(path.join(sw, 'pinning', 'Kept.json'), JSON.stringify({ v: 1, expiresAt: Date.now() + 20 * 86400e3, retired: true }))
    check('another account\'s login held there, or an old main kept for running chats, is never used', accounts.pinningLogin('Held') === null && accounts.pinningLogin('Kept') === null)
    const { validName } = require('../src/accounts')
    check('an account name follows the Switcher rule: not one ending in .settings (any case), nor a trailing dot on Windows', validName('Work') && validName('My-20x') && validName('a.b') &&
      !validName('Foo.settings') && !validName('foo.SETTINGS') && validName('Foo.settings.x') && !validName('My-20x.', 'win32') && validName('My-20x.', 'linux') &&
      !validName('../x') && !validName('') && !validName(null) && !validName('x'.repeat(33)))
    fs.writeFileSync(path.join(sw, 'pinning', 'Foo.settings.json'), JSON.stringify({ v: 1, expiresAt: Date.now() + 20 * 86400e3 }))
    fs.writeFileSync(path.join(sw, 'profiles', 'Foo.settings.enc'), 'not read')
    check('so a settings file is never read as a login note, and such a name is not a saved account', accounts.pinningLogin('Foo.settings') === null && accounts.settingsFileFor('Foo.settings') === null &&
      !accounts.saved().some((x) => x.name === 'Foo.settings') && !accounts.isSaved('Foo.settings') && accounts.isSaved('Work') && !accounts.isSaved('Nobody'))
    fs.rmSync(path.join(sw, 'pinning', 'Foo.settings.json'))
    fs.rmSync(path.join(sw, 'profiles', 'Foo.settings.enc'))
    check('the Switcher own rule decides when its code is loaded', !new Accounts({ home, switcherRoot: sw, loginsLib: () => ({ store: { validName: (n) => n !== 'Work' } }) }).validName('Work') &&
      new Accounts({ home, switcherRoot: sw, loginsLib: () => ({ store: { validName: (n) => n !== 'Work' } }) }).validName('Home') && new Accounts({ home, switcherRoot: sw, loginsLib: () => ({}) }).validName('Work'))
    const asked = []
    const viaLib = new Accounts({ home, switcherRoot: sw, loginsLib: () => ({ logins: {
      wrapperLogin: (root, n) => { asked.push(n); return n === 'Work' ? { expiresAt: Date.now() + 3 * 86400e3, dir: path.join(root, 'pinning', n) } : null },
      hasLogin: (root, n) => n === 'Work' } }) })
    check('when the Switcher\'s code is loaded, it decides which logins there are and whether they\'re there', viaLib.dirFor('Work') === path.join(sw, 'pinning', 'Work') &&
      viaLib.dirFor('Side') === null && asked.includes('Side') && viaLib.list().others.length === 1)
    const soon = new Date(Date.now() + 2 * 3600e3).toISOString()
    const past = new Date(Date.now() - 60e3).toISOString()
    fs.mkdirSync(path.join(sw, 'usage'), { recursive: true })
    fs.writeFileSync(path.join(sw, 'usage', 'u-work.json'), JSON.stringify({ fetchedAtMs: Date.now() - 600e3, utilization: { limits: [
      { kind: 'session', percent: 88.6, resets_at: soon }, { kind: 'weekly_all', percent: 70, resets_at: past },
      { kind: 'weekly_scoped', percent: 12, resets_at: soon, scope: { model: { display_name: 'Fable' } } }],
    extra_usage: { is_enabled: true, used_credits: 3670, monthly_limit: 12500, decimal_places: 2, currency: 'USD' } } }))
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-home', emailAddress: 'home@example.com' },
      cachedUsageUtilization: { fetchedAtMs: Date.now() - 60e3, utilization: { limits: [{ kind: 'session', percent: 5, resets_at: soon }] } } }))
    const metaWork = JSON.parse(fs.readFileSync(path.join(sw, 'profiles', 'Work.meta.json'), 'utf8'))
    fs.writeFileSync(path.join(sw, 'profiles', 'Work.meta.json'), JSON.stringify(Object.assign(metaWork, { needsLogin: true })))
    const reg = JSON.parse(fs.readFileSync(path.join(sw, 'registry.json'), 'utf8'))
    fs.writeFileSync(path.join(sw, 'registry.json'), JSON.stringify(Object.assign(reg, { pins: { 'z:\\code\\shop': 'Work' } })))
    const ov = new Accounts({ home, switcherRoot: sw }).overview()
    const work = ov.accounts.find((x) => x.name === 'Work')
    check('the Switcher\'s view: the live account first, each with its limits as they stand now', ov.liveSaved && ov.accounts[0].name === 'Home' &&
      ov.accounts[0].live && ov.accounts[0].session.percent === 5 && work.session.percent === 89 && work.session.resetsAt === soon &&
      work.weekly.percent === 0 && work.weekly.resetsAt === null && work.scoped.model === 'Fable' && work.extra.used === 36.7 && work.extra.limit === 125)
    check('and which needs signing in again, which has a pinning login to start chats on, and what\'s pinned to it', work.needsLogin && work.pinningLogin === true &&
      ov.accounts.find((x) => x.name === 'Side').pinningLogin === false && ov.accounts[0].pinningLogin === false &&
      JSON.stringify(work.pins) === JSON.stringify(['z:\\code\\shop']) && work.label === 'Work account' && work.email === 'work@example.com')
    check('an account with a 5-hour limit has it, even at 0% while idle', !work.noSession && !ov.accounts[0].noSession)
    const { limitsOf } = require('../src/accounts')
    const noFive = limitsOf({ fetchedAtMs: 1, utilization: { limits: [{ kind: 'weekly_all', percent: 98, resets_at: soon },
      { kind: 'weekly_scoped', percent: 62, resets_at: soon, scope: { model: { display_name: 'Fable' } } }] } })
    check('a plan with no 5-hour limit is said so, with its Fable and weekly limits', noFive.noSession && noFive.session === null &&
      noFive.scoped.percent === 62 && noFive.weekly.percent === 98 && limitsOf(null).noSession === false)
    const savedUntil = Date.now() + 5 * 86400e3
    fs.writeFileSync(path.join(sw, 'profiles', 'Home.meta.json'), JSON.stringify({ email: 'home@example.com', accountUuid: 'u-home', plan: 'Max 20x', loginExpiresAt: savedUntil }))
    fs.writeFileSync(path.join(sw, 'profiles', 'Work.meta.json'), JSON.stringify(Object.assign(metaWork, { plan: 'Team 5x', loginExpiresAt: savedUntil })))
    let ov2 = new Accounts({ home, switcherRoot: sw }).overview()
    const ofName = (n) => ov2.accounts.find((x) => x.name === n)
    check('its plan by today\'s names, even as an earlier Switcher recorded it', ofName('Home').plan === 'Ultra' && ofName('Work').plan === 'Team Max')
    check('when its login has to be signed in again, from the saved login', ofName('Home').loginExpiresAt === savedUntil && ofName('Work').loginExpiresAt === savedUntil)
    const liveUntil = Date.now() + 29 * 86400e3
    fs.writeFileSync(path.join(sw, 'usage', 'u-home.json'), JSON.stringify({ fetchedAtMs: Date.now(), utilization: { limits: [] }, loginExpiresAt: liveUntil }))
    ov2 = new Accounts({ home, switcherRoot: sw }).overview()
    check('and for the live account, as read with its figures', ofName('Home').loginExpiresAt === liveUntil && ofName('Work').loginExpiresAt === savedUntil)
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-other', emailAddress: 'other@example.com' } }))
    const unsaved = new Accounts({ home, switcherRoot: sw }).overview()
    check('a live login the Switcher doesn\'t keep is said so', !unsaved.liveSaved && unsaved.liveEmail === 'other@example.com' && unsaved.accounts.every((x) => !x.live))
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-home', emailAddress: 'home@example.com' } }))
    check('an account without a usable pinning login isn\'t one, and nothing outside the folders is reachable', accounts.dirFor('Side') === null && accounts.dirFor('Old') === null &&
      accounts.dirFor('Lost') === null && accounts.dirFor('Plain') === null && accounts.dirFor('../.claude-switcher/pinning/Work') === null && accounts.dirFor('Nope') === null &&
      accounts.dirFor('Work') === path.join(sw, 'pinning', 'Work'))
    check('an account\'s settings file is used only when it is a JSON object', accounts.settingsFileFor('Work') === null &&
      (fs.writeFileSync(path.join(sw, 'pinning', 'Work.settings.json'), '[1]'), accounts.settingsFileFor('Work') === null) &&
      (fs.writeFileSync(path.join(sw, 'pinning', 'Work.settings.json'), 'not json'), accounts.settingsFileFor('Work') === null) &&
      (fs.writeFileSync(path.join(sw, 'pinning', 'Work.settings.json'), '{"remoteControlAtStartup":false}'), accounts.settingsFileFor('Work') === path.join(sw, 'pinning', 'Work.settings.json')) &&
      (fs.writeFileSync(path.join(sw, 'pinning', 'Work.settings.json'), '{"a":"' + 'x'.repeat(70000) + '"}'), accounts.settingsFileFor('Work') === null))
    fs.rmSync(path.join(sw, 'pinning', 'Work.settings.json'))

    const log = { prompts: [], answers: [] }
    const EventEmitter = require('events')
    const fakeSpawn = (command, args, opts) => {
      const c = new EventEmitter()
      return Object.assign(c, { pid: process.pid, stderr: new EventEmitter(), spawned: { command, args, opts } })
    }
    const hub = new Hub({ queryFn: fakeQuery(log), accounts, spawn: fakeSpawn })
    const savedEnv = { cfg: process.env.CLAUDE_CONFIG_DIR, tok: process.env.CLAUDE_CODE_OAUTH_TOKEN, sec: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR }
    process.env.CLAUDE_CONFIG_DIR = path.join(home, 'some-window')
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'a-token-in-the-environment'
    const s1 = await hub.create({ cwd: home, account: 'Work', text: 'hi' })
    const e1 = log.options.env
    check('a chat started on an account runs on its pinning login, as the wrapper does', e1.CLAUDE_SECURESTORAGE_CONFIG_DIR === path.join(sw, 'pinning', 'Work') &&
      s1.summary().account === 'Work account' && s1.accountName === 'Work')
    check('with everything else from the shared folder, and no token from the environment', !('CLAUDE_CONFIG_DIR' in e1) && !('CLAUDE_CODE_OAUTH_TOKEN' in e1) &&
      !('CLAUDE_CODE_ENTRYPOINT' in e1) && !log.options.extraArgs)
    check('Claude Code is run by the hub itself, to know which process to note', typeof log.options.spawnClaudeCodeProcess === 'function')
    const run = () => log.options.spawnClaudeCodeProcess({ command: 'claude', args: ['--print'], cwd: home, env: e1, signal: new AbortController().signal })
    const markerFile = path.join(sw, 'pinning', '.inuse', process.pid + '.json')
    const child = run()
    const mk = JSON.parse(fs.readFileSync(markerFile, 'utf8'))
    check('the process is run in the chat\'s folder, with that environment', child.spawned.command === 'claude' && child.spawned.opts.cwd === home && child.spawned.opts.env === e1)
    check('and its in-use note says the account, the process, the folder and when, as the wrapper\'s does', mk.v === 1 && mk.name === 'Work' && mk.pid === process.pid &&
      mk.cwd === home && mk.sessionId === (s1.claudeId || null) && Math.abs(mk.startedAt - Date.now()) < 5000 && !fs.readdirSync(path.dirname(markerFile)).some((n) => n.endsWith('.tmp')))
    s1.handle({ type: 'system', subtype: 'init', session_id: 'claude-456', model: 'm' })
    check('which learns the chat\'s id once it starts', JSON.parse(fs.readFileSync(markerFile, 'utf8')).sessionId === 'claude-456')
    child.emit('exit', 0, null)
    check('and is removed when the process ends', !fs.existsSync(markerFile))
    run()
    check('(another note, to see it go when the session is done)', fs.existsSync(markerFile))
    s1.dropMarker()
    check('which also goes when the session is over', !fs.existsSync(markerFile))

    fs.writeFileSync(path.join(sw, 'pinning', 'Work.settings.json'), '{"remoteControlAtStartup":false}')
    await hub.create({ cwd: home, account: 'Work', text: 'hi' })
    check('the account\'s own settings file goes with --settings when it\'s a JSON object', log.options.extraArgs.settings === path.join(sw, 'pinning', 'Work.settings.json'))
    fs.writeFileSync(path.join(sw, 'pinning', 'Work.settings.json'), '["no"]')
    await hub.create({ cwd: home, account: 'Work', text: 'hi' })
    check('and not when it isn\'t', !log.options.extraArgs)
    fs.rmSync(path.join(sw, 'pinning', 'Work.settings.json'))

    const s2 = await hub.create({ cwd: home, account: '../../etc', text: 'hi' })
    check('anything else runs as the live account', !('CLAUDE_CONFIG_DIR' in log.options.env) && !('CLAUDE_SECURESTORAGE_CONFIG_DIR' in log.options.env) &&
      !log.options.spawnClaudeCodeProcess && s2.summary().account === 'Home account' && s2.accountName === null)
    const s2b = await hub.create({ cwd: home, account: 'Home', text: 'hi' })
    check('so does the live account asked for by name, whatever login window started the hub', !log.options.spawnClaudeCodeProcess && s2b.summary().account === 'Home account' &&
      !('CLAUDE_CONFIG_DIR' in log.options.env) && log.options.env.CLAUDE_CODE_OAUTH_TOKEN === 'a-token-in-the-environment')
    for (const n of ['Side', 'Old', 'Lost', 'Plain']) {
      let err = null
      try { await hub.create({ cwd: home, account: n, strict: true, text: 'hi' }) } catch (e) { err = e }
      check('a new chat is refused on ' + n + ', whose pinning login can\'t be used (' + al.needPinning.find((x) => x.name === n).why + ')', err && err.code === 'NOPINNING' && /pinning login/.test(err.message))
    }
    const s2c = await hub.create({ cwd: home, resume: 'vs-chat-2', account: 'Side', pinned: true, text: 'hi' })
    check('a chat picked up from the list runs on the live account then, and says so', s2c.summary().account === 'Home account' && !log.options.spawnClaudeCodeProcess &&
      s2c.events.some((e) => e.kind === 'line' && /ends within the hour, so this runs on Home account/.test(e.text)))
    const s2d = await hub.create({ cwd: home, resume: 'vs-chat-5', account: 'Home', pinned: true, text: 'hi' })
    check('a chat pinned to the live account runs on its pinning login, as the wrapper does, so it stays put when the live account changes', typeof log.options.spawnClaudeCodeProcess === 'function' &&
      log.options.env.CLAUDE_SECURESTORAGE_CONFIG_DIR === path.join(sw, 'pinning', 'Home') && !('CLAUDE_CODE_OAUTH_TOKEN' in log.options.env) &&
      s2d.accountName === 'Home' && s2d.summary().account === 'Home account')
    const s2e = await hub.create({ cwd: home, resume: 'vs-chat-6', text: 'hi' })
    check('a chat that is not pinned runs on the live login, with no pinning login', !log.options.spawnClaudeCodeProcess && !('CLAUDE_SECURESTORAGE_CONFIG_DIR' in log.options.env) &&
      s2e.accountName === null && s2e.summary().account === 'Home account' && !s2e.events.some((e) => e.kind === 'line'))
    check('and says what it would run on before the tap: the pinning login when it can be used, else the live account and why', JSON.stringify(hub.pickup(null)) === JSON.stringify({ account: 'Home account', pin: null, why: null }) &&
      JSON.stringify(hub.pickup({ name: 'Work', label: 'Work account' })) === JSON.stringify({ account: 'Work account', pin: 'Work account', why: null }) &&
      JSON.stringify(hub.pickup({ name: 'Home', label: 'Home account' })) === JSON.stringify({ account: 'Home account', pin: 'Home account', why: null }) &&
      JSON.stringify(hub.pickup({ name: 'Side', label: 'Side' })) === JSON.stringify({ account: 'Home account', pin: 'Side', why: 'ending' }) &&
      hub.pickup({ name: 'Old', label: 'Old' }).why === 'ended' && hub.pickup({ name: 'Lost', label: 'Lost' }).why === 'missing' && hub.pickup({ name: 'Plain', label: 'Plain' }).why === 'none')
    check('a pin to an account that is not saved is no pin', hub.pickup({ name: 'Nobody', label: 'Nobody' }).why === 'none' && hub.pickup({ name: 'Nobody', label: 'Nobody' }).account === 'Home account')
    const s3 = await hub.create({ cwd: home, resume: 'vs-chat-1', fork: true, pinned: true, account: 'Work', title: 'Docs',
      history: [{ kind: 'user', text: 'Write the docs' }, { kind: 'line', text: 'Continued here' }] })
    check('Continue here: a copy of the chat, carrying on from its conversation', log.options.resume === 'vs-chat-1' && log.options.forkSession === true &&
      s3.claudeId !== 'vs-chat-1' && s3.title === 'Docs' && s3.events[0].text === 'Write the docs' && s3.summary().account === 'Work account' &&
      log.options.env.CLAUDE_SECURESTORAGE_CONFIG_DIR === path.join(sw, 'pinning', 'Work'))
    hub.closeAll()
    for (const [k, v] of [['CLAUDE_CONFIG_DIR', savedEnv.cfg], ['CLAUDE_CODE_OAUTH_TOKEN', savedEnv.tok], ['CLAUDE_SECURESTORAGE_CONFIG_DIR', savedEnv.sec]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }

    {
      const inuse = require('../src/inuse')
      const dead = require('child_process').spawnSync(process.execPath, ['-e', '']).pid
      const dir = inuse.dirOf(sw)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, dead + '.json'), JSON.stringify({ v: 1, name: 'Work', pid: dead, by: 'claude-hub' }))
      fs.writeFileSync(path.join(dir, '4000000.json'), JSON.stringify({ v: 1, name: 'Work', pid: 4000000 }))
      fs.writeFileSync(path.join(dir, process.pid + '.json'), JSON.stringify({ v: 1, name: 'Work', pid: process.pid, by: 'claude-hub' }))
      new Hub({ queryFn: fakeQuery(log), accounts })
      check('a note of a gone process is swept when the hub starts', !fs.existsSync(path.join(dir, dead + '.json')))
      check('but not one of the wrapper\'s, nor one whose process is still there', fs.existsSync(path.join(dir, '4000000.json')) && fs.existsSync(path.join(dir, process.pid + '.json')))
      fs.rmSync(dir, { recursive: true, force: true })
    }

    let seen = null
    const sender = (result, extra) => (args) => {
      seen = args
      return (async function* () {
        yield { type: 'system', subtype: 'init', session_id: 'sender-1' }
        if (extra) yield extra
        yield Object.assign({ type: 'result', subtype: 'success', is_error: false, result: 'Sent.' }, result)
      })()
    }
    let r = await inbox.send({ to: 'chat-ab"cd', text: '  Also update the README  ', queryFn: sender({}), env: {} })
    const opt = seen.options
    check('a message is sent to the chat by name, your words first, then that you typed it on your phone', r.ok && seen.prompt.includes('named "chat-abcd"') &&
      seen.prompt.includes('Also update the README\n\n(' + inbox.MARK + ')'))
    check('by a run that can only message, saves nothing and runs no hooks', JSON.stringify(opt.tools) === JSON.stringify(['ListAgents', 'SendMessage']) &&
      opt.persistSession === false && opt.settings.disableAllHooks === true && opt.extraArgs.name === 'Awaydesk' && opt.model === 'haiku')
    check('and is refused anything else', (await opt.canUseTool('Bash', { command: 'dir' })).behavior === 'deny')
    check('sending always asks the hub first', JSON.stringify(opt.allowedTools) === JSON.stringify(['ListAgents']) && opt.permissionMode === 'default')
    check('which refuses any other chat', (await opt.canUseTool('SendMessage', { to: 'someone-else', message: 'x' })).behavior === 'deny')
    const allowed = await opt.canUseTool('SendMessage', { to: 'chat-abcd [3fa9c1]', message: 'Hello from the user' })
    check('and sends exactly your message, whatever the model wrote', allowed.behavior === 'allow' && allowed.updatedInput.to === 'chat-abcd [3fa9c1]' &&
      allowed.updatedInput.message === inbox.messageFor('Also update the README') && Object.keys(allowed.updatedInput).length === 2)
    check('once', (await opt.canUseTool('SendMessage', { to: 'chat-abcd', message: 'again' })).behavior === 'deny')
    r = await inbox.send({ to: 'x', text: 'hi', queryFn: sender({ result: 'I could not find a session named x.' }), env: {} })
    check('a send that didn\'t go through says why', !r.ok && /could not find/.test(r.reason))
    r = await inbox.send({ to: 'x', text: 'hi', queryFn: sender({}, { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'No such session' }] } }), env: {} })
    check('and so does a failed tool', !r.ok && /No such session/.test(r.reason))
    check('nothing to send, nothing sent', !(await inbox.send({ to: 'x', text: '  ', queryFn: sender({}), env: {} })).ok)

    const peer = (body, name) => ({ type: 'user', isMeta: true, origin: { kind: 'peer', name: name || 'Awaydesk', body }, message: { content: '' } })
    const mine = toEvents(peer(inbox.messageFor('Also update the README')))
    check('the phone\'s message shows as yours in the conversation', mine.length === 1 && mine[0].kind === 'user' && mine[0].text === 'Also update the README' && mine[0].via === 'phone')
    check('so does one sent the older way, or without the note', toEvents(peer(inbox.OLD_MARK + '\n\nHi'))[0].text === 'Hi' &&
      toEvents(peer('Where are the edited files?'))[0].kind === 'user')
    const oldMark = 'Typed by the user on their phone and sent through Claude Hub, their own app on this PC.'
    const oldScheduled = 'Scheduled earlier by the user on their phone, and sent at the time they picked by Claude Hub, their own app on this PC.'
    const midMark = oldMark.replace('Claude Hub', 'Remote CC Hub')
    const midScheduled = oldScheduled.replace('Claude Hub', 'Remote CC Hub')
    check('new messages are sent under the name Awaydesk', inbox.SENDER_NAME === 'Awaydesk' && /through Awaydesk,/.test(inbox.messageFor('x')) &&
      /by Awaydesk,/.test(inbox.messageFor('x', true)) && !/Claude Hub|Remote CC Hub/.test(inbox.messageFor('x') + inbox.messageFor('x', true)))
    check('one sent under an earlier name, Claude Hub or Remote CC Hub, still shows as yours', [['Claude Hub', oldMark], ['Claude Hub', oldScheduled], ['Remote CC Hub', oldMark], ['Remote CC Hub', midMark], ['Remote CC Hub', midScheduled], ['Awaydesk', midMark], ['worker-2', oldMark]]
      .every(([n, m]) => { const e = toEvents(peer('Hello again\n\n(' + m + ')', n)); return e.length === 1 && e[0].kind === 'user' && e[0].text === 'Hello again' && e[0].via === 'phone' }))
    check('and so does one under any of the three names without the note', toEvents(peer('No note here', 'Claude Hub'))[0].text === 'No note here' &&
      toEvents(peer('No note here', 'Remote CC Hub'))[0].via === 'phone' && inbox.isSender('Claude Hub') && inbox.isSender('Remote CC Hub') && inbox.isSender('Awaydesk') && !inbox.isSender('worker-2'))
    check('a new message under the new name shows as yours', toEvents(peer(inbox.messageFor('Hi', true), 'Awaydesk'))[0].text === 'Hi')
    check('another session\'s message still shows as a note', toEvents(peer('status: done', 'worker-2'))[0].kind === 'line')
    const queued = (prompt, origin) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin } })
    const busy = toEvents(queued('<cross-session-message>…', { kind: 'peer', name: 'Claude Hub', body: 'And the changelog\n\n(' + oldMark + ')' }))
    check('one sent from the phone while Claude was busy shows as yours too', busy.length === 1 && busy[0].kind === 'user' && busy[0].text === 'And the changelog' && busy[0].via === 'phone')
    const typed = toEvents(queued([{ type: 'text', text: 'Are you making it faster?' }], { kind: 'human', body: '' }))
    check('and so does one typed at the PC while Claude was busy', typed.length === 1 && typed[0].kind === 'user' && typed[0].text === 'Are you making it faster?' && !typed[0].via)
    check('as plain text, or with a picture', toEvents(queued('Use this one', { kind: 'human' }))[0].text === 'Use this one' &&
      toEvents(queued([{ type: 'image', source: {} }, { type: 'text', text: 'Like this' }], { kind: 'human' })).map((e) => e.kind).join() === 'user,line')
    const report = { kind: 'peer', name: 'general-purpose', handback: true, body: '[Subagent hand-back] The text below is the final report…' }
    check('an agent\'s report is a short note, busy or not', toEvents(queued('<agent-message>…', report))[0].text === 'An agent reported back' &&
      toEvents({ type: 'user', isMeta: true, origin: report, message: { content: '' } })[0].text === 'An agent reported back')
    check('background notices and other attachments don\'t show', toEvents(queued('<task-notification>…', { kind: 'task-notification' })).length === 0 &&
      toEvents({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'x' } }).length === 0 && toEvents({ type: 'attachment', attachment: { type: 'edited_text_file' } }).length === 0)

    const S = path.join(home, '.claude', 'sessions')
    fs.mkdirSync(S, { recursive: true })
    const cwd = path.join(home, 'app')
    fs.mkdirSync(cwd, { recursive: true })
    const pdir = path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(pdir, { recursive: true })
    const now = Date.now()
    const chat = (file, id, extra, recs) => {
      fs.writeFileSync(path.join(S, file), JSON.stringify(Object.assign({ pid: process.pid, sessionId: id, cwd, status: 'idle',
        entrypoint: 'claude-vscode', name: 'chat-' + id.slice(0, 4), messagingSocketPath: '\\\\.\\pipe\\x', updatedAt: now, statusUpdatedAt: now }, extra)))
      fs.writeFileSync(path.join(pdir, id + '.jsonl'), (recs || [{ type: 'user', permissionMode: 'default', message: { role: 'user', content: 'Write the docs' } }])
        .map((x) => JSON.stringify(x)).join('\n') + '\n')
    }
    const ID = { ok: 'aaaaaaaa-0000-0000-0000-000000000001', closed: 'aaaaaaaa-0000-0000-0000-000000000002', bypass: 'aaaaaaaa-0000-0000-0000-000000000003',
      sender: 'aaaaaaaa-0000-0000-0000-000000000004', sender2: 'aaaaaaaa-0000-0000-0000-000000000005', sender3: 'aaaaaaaa-0000-0000-0000-000000000006' }
    chat('a.json', ID.ok)
    chat('b.json', ID.closed, { messagingSocketPath: null })
    chat('c.json', ID.bypass, {}, [{ type: 'user', permissionMode: 'bypassPermissions', message: { role: 'user', content: 'Go' } }])
    chat('d.json', ID.sender, { name: 'Claude Hub', entrypoint: 'sdk-ts' })
    chat('e.json', ID.sender2, { name: 'Remote CC Hub', entrypoint: 'sdk-ts' })
    chat('f.json', ID.sender3, { name: 'Awaydesk', entrypoint: 'sdk-ts' })
    const regFile = path.join(sw, 'registry.json')
    fs.writeFileSync(regFile, JSON.stringify(Object.assign(JSON.parse(fs.readFileSync(regFile, 'utf8')), { liveLog: [{ at: 0, name: 'Work' }] })))
    const writePins = (a, b) => fs.writeFileSync(path.join(sw, 'chat-pins.tsv'), ID.closed + '\t' + a + '\t\n' + ID.bypass + '\t' + b + '\t\n')
    writePins('Work', 'Side')
    const chats = new Chats({ home, switcherRoot: sw, accounts })
    const listed = chats.list()
    const acctOf = (id) => listed.find((x) => x.sessionId === id)
    check('a chat pinned to an account with a usable pinning login shows that account', acctOf(ID.closed).accountName === 'Work' && acctOf(ID.closed).pin.name === 'Work')
    check('a pin whose login ends within the hour is not in force: the chat shows the account that was live, like the wrapper', acctOf(ID.bypass).accountName === 'Work' &&
      acctOf(ID.bypass).account === 'Work account' && acctOf(ID.bypass).pin.name === 'Side')
    check('an unpinned chat shows the account that was live, and has no pin', acctOf(ID.ok).accountName === 'Work' && acctOf(ID.ok).pin === null)
    writePins('Plain', 'Old')
    fs.utimesSync(path.join(sw, 'chat-pins.tsv'), new Date(Date.now() + 5000), new Date(Date.now() + 5000))
    const noLogin = chats.list()
    check('a pin to an account with no pinning login at all is skipped, as the wrapper file has no line for it', noLogin.find((x) => x.sessionId === ID.closed).pin === null &&
      noLogin.find((x) => x.sessionId === ID.closed).accountName === 'Work' && noLogin.find((x) => x.sessionId === ID.bypass).pin.name === 'Old')
    writePins('Work', 'Side')
    fs.utimesSync(path.join(sw, 'chat-pins.tsv'), new Date(Date.now() + 10000), new Date(Date.now() + 10000))
    check('the hub\'s own sender runs aren\'t listed', !listed.some((x) => x.sessionId === ID.sender || x.sessionId === ID.sender2 || x.sessionId === ID.sender3))
    check('each chat says whether it can take a message', listed.find((x) => x.sessionId === ID.ok).inbox === true &&
      listed.find((x) => x.sessionId === ID.closed).inbox === false)

    const sent = []
    const app = createServer({ token: 'c'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }), accounts }),
      accounts, chats, playground: home, scanMs: 50, tailMs: 50, statePath: path.join(home, 'state.json'),
      sendMessage: async (a) => { sent.push(a); return { ok: true } } })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'c'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((res) => ws.on('open', res))
    const hello = await until(() => got.find((m) => m.type === 'hello'))
    check('the phone is told which accounts it can start chats on', hello.accounts.live.name === 'Home' && hello.accounts.others.length === 1 && hello.accounts.needPinning.length === 4)
    const lines = (id) => got.filter((m) => m.type === 'event' && m.id === id && m.event.kind === 'line').map((m) => m.event)

    ws.send(JSON.stringify({ type: 'say', id: 'c:' + ID.ok, text: 'Also update the README' }))
    await until(() => lines('c:' + ID.ok).length === 2)
    check('a message from the phone goes to the chat by its name', sent.length === 1 && sent[0].to === 'chat-aaaa' && sent[0].text === 'Also update the README' &&
      !('CLAUDE_CONFIG_DIR' in sent[0].env))
    check('and the phone sees it sending, then sent', /Sending/.test(lines('c:' + ID.ok)[0].text) && /^Sent/.test(lines('c:' + ID.ok)[1].text))
    ws.send(JSON.stringify({ type: 'say', id: 'c:' + ID.closed, text: 'hi' }))
    ws.send(JSON.stringify({ type: 'say', id: 'c:' + ID.bypass, text: 'hi' }))
    await until(() => lines('c:' + ID.closed).length && lines('c:' + ID.bypass).length)
    check('a chat without an inbox isn\'t sent to, and the phone is told why', sent.length === 1 && lines('c:' + ID.closed)[0].bad && /Continue here/.test(lines('c:' + ID.closed)[0].text))
    check('nor is one that skips permission prompts', lines('c:' + ID.bypass)[0].bad && /skips permission prompts/.test(lines('c:' + ID.bypass)[0].text))

    const pickupOf = (id) => hello.sessions.find((x) => x.id === 'c:' + id)
    check('the phone is told, before the tap, which account a chat would run on: the live one for an unpinned chat, even when its last account has a pinning login',
      JSON.stringify(pickupOf(ID.ok).pickup) === JSON.stringify({ account: 'Home account', pin: null, why: null }))
    check('its pinning login for a pinned one', JSON.stringify(pickupOf(ID.closed).pickup) === JSON.stringify({ account: 'Work account', pin: 'Work account', why: null }))
    check('and the live account, with why, when the pin can\'t be used', JSON.stringify(pickupOf(ID.bypass).pickup) === JSON.stringify({ account: 'Home account', pin: 'Side', why: 'ending' }) &&
      !('pin' in pickupOf(ID.ok)))
    ws.send(JSON.stringify({ type: 'continue', id: 'c:' + ID.ok, text: 'Carry on from here' }))
    const started = await until(() => got.find((m) => m.type === 'started'))
    const copy = started && app.hub.get(started.id)
    check('Continue here starts a copy on the phone, with the conversation so far', !!copy && copy.fork && copy.resume === ID.ok &&
      copy.events[0].text === 'Write the docs' && copy.events.some((e) => e.kind === 'line' && /copy/.test(e.text)) &&
      copy.events.some((e) => e.kind === 'user' && e.text === 'Carry on from here') && copy.mode === 'default')
    const listNow = await until(() => got.filter((m) => m.type === 'sessions').pop())
    check('and the chat in VS Code stays in the list as it was', listNow.sessions.some((x) => x.id === 'c:' + ID.ok))
    check('an unpinned chat is copied onto the live login, though the account it last ran on has a pinning login', copy.accountName === null && copy.account === 'Home account' &&
      !('CLAUDE_SECURESTORAGE_CONFIG_DIR' in copy.env) && !copy.events.some((e) => e.kind === 'line' && /pinning login/.test(e.text)))
    ws.send(JSON.stringify({ type: 'continue', id: 'c:' + ID.closed, text: 'Go on' }))
    const pinnedCopy = await until(() => { const s = got.filter((m) => m.type === 'started')[1]; return s && app.hub.get(s.id) })
    check('a pinned chat is copied onto its pinning login', pinnedCopy.accountName === 'Work' && pinnedCopy.env.CLAUDE_SECURESTORAGE_CONFIG_DIR === path.join(sw, 'pinning', 'Work'))
    ws.send(JSON.stringify({ type: 'continue', id: 'c:' + ID.bypass, text: 'Go on' }))
    const unusable = await until(() => { const s = got.filter((m) => m.type === 'started')[2]; return s && app.hub.get(s.id) })
    check('one pinned to an account whose login can\'t be used runs on the live account, and says so first', unusable.accountName === null && unusable.account === 'Home account' &&
      unusable.events.some((e) => e.kind === 'line' && /Side\u2019s pinning login ends within the hour, so this runs on Home account/.test(e.text)))

    ws.close()
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }

  console.log('taking over a closed chat')
  {
    const { Chats } = require('../src/chats')
    const home = fs.mkdtempSync(path.join(os.homedir(), '.claude-hub-takeover-test-'))
    const S = path.join(home, '.claude', 'sessions')
    fs.mkdirSync(S, { recursive: true })
    const cwd = path.join(home, 'app')
    fs.mkdirSync(cwd, { recursive: true })
    const pdir = path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(pdir, { recursive: true })
    const ID = { closed: 'bbbbbbbb-0000-0000-0000-000000000001', open: 'bbbbbbbb-0000-0000-0000-000000000002', old: 'bbbbbbbb-0000-0000-0000-000000000003',
      tmp: 'bbbbbbbb-0000-0000-0000-000000000004' }
    const convo = (id, dir, recs) => fs.writeFileSync(path.join(dir || pdir, id + '.jsonl'), recs.map((x) => JSON.stringify(x)).join('\n') + '\n')
    convo(ID.closed, null, [
      { type: 'user', cwd, permissionMode: 'acceptEdits', message: { role: 'user', content: 'Tidy the docs' } },
      { type: 'assistant', cwd, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }] } },
      { type: 'assistant', cwd, message: { model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } },
    ])
    convo(ID.open, null, [{ type: 'user', cwd, message: { role: 'user', content: 'Still open' } }])
    convo(ID.old, null, [{ type: 'user', cwd, message: { role: 'user', content: 'Long ago' } }])
    const longAgo = new Date(Date.now() - 40 * 86400e3)
    fs.utimesSync(path.join(pdir, ID.old + '.jsonl'), longAgo, longAgo)
    const tdir = path.join(home, '.claude', 'projects', 'tmp-run')
    fs.mkdirSync(tdir, { recursive: true })
    convo(ID.tmp, tdir, [{ type: 'user', cwd: path.join(os.tmpdir(), 'x'), message: { role: 'user', content: 'hi' } }])
    const now = Date.now()
    const session = (file, id, entry) => fs.writeFileSync(path.join(S, file), JSON.stringify({ pid: process.pid, sessionId: id, cwd, status: 'idle',
      entrypoint: entry, name: 'chat-' + id.slice(-4), updatedAt: now, statusUpdatedAt: now }))
    session('open.json', ID.open, 'claude-vscode')
    const chats = new Chats({ home, switcherRoot: path.join(home, 'sw') })
    const rec = chats.recent({ open: new Set([ID.open]) })
    check('closed chats are listed, with their title and folder', rec.length === 1 && rec[0].sessionId === ID.closed && rec[0].title === 'Tidy the docs' &&
      rec[0].cwd === cwd && rec[0].closed === true && rec[0].status === 'closed')
    check('but not open ones, old ones, or throwaway runs in the temporary folder', !rec.some((x) => [ID.open, ID.old, ID.tmp].includes(x.sessionId)))
    check('the model a chat used is known (not Claude Code\'s own notes)', chats.modelOf(path.join(pdir, ID.closed + '.jsonl')) === 'claude-opus-5-5')

    const log = { prompts: [], answers: [] }
    const app = createServer({ token: 'c'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery(log, true) }), chats,
      playground: home, scanMs: 50, tailMs: 50, recentMs: 50, statePath: path.join(home, 'state.json') })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'c'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((res) => ws.on('open', res))
    const hello = await until(() => got.find((m) => m.type === 'hello'))
    check('the phone gets closed chats in the list, marked as closed', hello.sessions.some((s) => s.id === 'c:' + ID.closed && s.closed && !('file' in s)))

    session('open2.json', ID.closed, 'claude-vscode')
    app.rescan(false)
    ws.send(JSON.stringify({ type: 'resume', id: 'c:' + ID.closed }))
    const refused = await until(() => got.find((m) => m.type === 'error'))
    check('a chat open in another program isn\'t resumed', !!refused && /open in another program/.test(refused.text) && app.hub.list().length === 0)
    fs.unlinkSync(path.join(S, 'open2.json'))
    app.rescan(false)

    ws.send(JSON.stringify({ type: 'resume', id: 'c:' + ID.closed, text: 'Now the README' }))
    const started = await until(() => got.find((m) => m.type === 'started'))
    const s = started && app.hub.get(started.id)
    check('Resume here carries on with the same chat, not a copy', !!s && log.options.resume === ID.closed && !log.options.forkSession && !s.fork)
    check('with its model and permission mode, and the conversation so far', log.options.model === 'claude-opus-5-5' && log.options.permissionMode === 'acceptEdits' &&
      s.events[0].text === 'Tidy the docs' && s.events.some((e) => e.kind === 'line' && /same chat/.test(e.text)) && log.prompts[0] === 'Now the README')
    await until(() => log.prompts.length === 1)
    app.rescan(true)
    const listed = got.filter((m) => m.type === 'sessions').pop()
    check('the chat is listed once, as the hub\'s', listed.sessions.filter((x) => x.id === 'c:' + ID.closed).length === 0 && listed.sessions.some((x) => x.id === s.id))

    session('reopened.json', ID.closed, 'claude-vscode')
    session('hubs-own.json', ID.closed, 'sdk-ts')
    await until(() => s.handedBack && s.status === 'ended', 3000)
    check('opening it in VS Code again hands it back: the hub stops, and says why', s.handedBack && s.status === 'ended' &&
      s.events.some((e) => e.kind === 'line' && /carries on there/.test(e.text)))
    app.rescan(true)
    const after = await until(() => got.find((m) => m.type === 'sessions' && m.sessions.some((x) => x.id === s.id && x.status === 'ended') &&
      m.sessions.some((x) => x.sessionId === ID.closed && x.source === 'VS Code')))
    check('and the list shows it in VS Code, not resumable here meanwhile', !!after && after.sessions.find((x) => x.id === s.id).resumable === false)
    fs.unlinkSync(path.join(S, 'reopened.json'))
    fs.unlinkSync(path.join(S, 'hubs-own.json'))
    app.rescan(true)
    const again = await until(() => got.find((m) => m.type === 'sessions' && m.sessions.some((x) => x.id === s.id && x.resumable === true)))
    check('once closed there, the hub\'s entry can be resumed again', !!again)
    ws.send(JSON.stringify({ type: 'resume', id: s.id }))
    const started2 = await until(() => got.filter((m) => m.type === 'started')[1])
    check('which picks it up as a new session and takes the stopped one off the list', !!started2 && !app.hub.get(s.id) && log.options.resume === ID.closed)

    ws.close()
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }

  console.log('Claude\'s replies, formatted')
  {
    const md = await import(require('url').pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'core', 'md.js')).href)
    const flat = (nodes) => nodes.map((n) => n.t === 'text' ? n.v : n.t === 'br' ? '\n' : n.t === 'code' ? '`' + n.v + '`' : n.t + '(' + flat(n.c) + ')').join('')
    const one = (s) => flat(md.inline(s))
    check('bold, italics, strikethrough and code', one('**b** *i* _j_ ~~s~~ `c`') === 'b(b) i(i) i(j) s(s) `c`')
    check('names with underscores and sums with stars stay as they are', one('my_var_name and 2 * 3 * 4') === 'my_var_name and 2 * 3 * 4')
    check('escaped characters stay as written', one('\\*not italic\\*') === '*not italic*')
    check('links to web addresses work', JSON.stringify(md.inline('[docs](https://example.com/a)')) ===
      JSON.stringify([{ t: 'a', href: 'https://example.com/a', c: [{ t: 'text', v: 'docs' }] }]))
    check('any other kind of link is just text', md.inline('[x](javascript:alert(1))')[0].t === 'span' && md.inline('[f](src/app.js)')[0].t === 'span' &&
      md.inline('[d](data:text/html,hi)')[0].t === 'span')
    check('bare addresses become links, without the full stop after them', JSON.stringify(md.inline('see https://example.com/a_b.')) ===
      JSON.stringify([{ t: 'text', v: 'see ' }, { t: 'a', href: 'https://example.com/a_b', c: [{ t: 'text', v: 'https://example.com/a_b' }] }, { t: 'text', v: '.' }]))
    const b = md.parse('# Title\n\nText\nmore\n\n3. three\n4. four\n   - inner\n\n- [x] done\n- [ ] todo\n\n> quoted\n\n---\n\n| a | b |\n|:-:|--:|\n| 1 | 2 |\n\n```js\nlet x = "<b>"\n```')
    check('headings, paragraphs (keeping line breaks), and rules', b[0].t === 'h' && b[0].level === 1 && b[1].t === 'p' && flat(b[1].inl) === 'Text\nmore' &&
      b.some((x) => x.t === 'hr'))
    const ol = b.find((x) => x.t === 'list' && x.ordered)
    check('numbered lists keep their numbers, and lists nest', ol.start === 3 && ol.items.length === 2 && ol.items[1].blocks[1].t === 'list' &&
      flat(ol.items[1].blocks[1].items[0].blocks[0].inl) === 'inner')
    const tl = b.find((x) => x.t === 'list' && !x.ordered)
    check('task lists', tl.items[0].task === true && tl.items[1].task === false && flat(tl.items[1].blocks[0].inl) === 'todo')
    const tb = b.find((x) => x.t === 'table')
    check('quotes and tables, with alignment', b.some((x) => x.t === 'quote') && JSON.stringify(tb.align) === JSON.stringify(['c', 'r']) && flat(tb.rows[0][1]) === '2')
    const code = b.find((x) => x.t === 'code')
    check('code blocks keep their text exactly', code.lang === 'js' && code.text === 'let x = "<b>"')
    check('a code block still being written shows as code', md.parse('Here:\n```py\nprint(1)')[1].t === 'code')

    const made = []
    const el = (tag) => { made.push(tag); return { tag, attrs: {}, kids: [], setAttribute(k, v) { this.attrs[k] = v }, append(...k) { this.kids.push(...k) }, set textContent(v) { this.kids = [{ text: v }] } } }
    const doc = { createElement: el, createTextNode: (v) => ({ text: v }), createDocumentFragment: () => el('#frag') }
    const frag = md.render('<script>alert(1)</script> **<img src=x onerror=alert(1)>** [a](https://x.com)', doc)
    const p = frag.kids[0]
    check('markup in a reply stays as text', p.tag === 'p' && p.kids[0].text === '<script>alert(1)</script> ' && p.kids[1].kids[0].text === '<img src=x onerror=alert(1)>')
    check('links open separately, sending nothing about the page', p.kids[3].attrs.rel === 'noopener noreferrer' && p.kids[3].attrs.target === '_blank')
    const allowed = ['#frag', 'p', 'br', 'strong', 'em', 'del', 'code', 'span', 'a', 'h3', 'h4', 'h5', 'hr', 'pre', 'blockquote', 'ul', 'ol', 'li', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td']
    md.render('# h\n- [x] t\n> q\n\n| a |\n|---|\n| b |\n\n```\nc\n```\n---\n~~s~~', doc)
    check('and only plain elements are ever made', made.every((t) => allowed.includes(t)))
  }

  console.log('devices, pairing, and the background')
  {
    const { Devices, nameFor, CODE_MS } = require('../src/devices')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-devices-'))
    const file = path.join(dir, 'devices.json')
    let clock = Date.now()
    const devs = new Devices(file, { now: () => clock })
    const a = devs.add('Android · Chrome')
    check('each device gets its own sign-in, and only a hash of it is kept', /^[a-f0-9]{64}$/.test(a.token) && !fs.readFileSync(file, 'utf8').includes(a.token))
    check('which signs that device in', devs.check(a.token).id === a.id && devs.check('0'.repeat(64)) === null && devs.check('nope') === null)
    const c = devs.newCode()
    check('a pairing code is six digits', /^\d{6}$/.test(c.code) && c.expiresAt > Date.now() + 9 * 60e3 && !fs.readFileSync(file, 'utf8').includes('"' + c.code + '"'))
    const wrong = c.code === '000000' ? '000001' : '000000'
    check('a wrong code signs nothing in', devs.redeem(wrong, 'x') === null)
    const b = devs.redeem(c.code.slice(0, 3) + ' ' + c.code.slice(3), 'Windows · Edge')
    check('the right one does, once', !!b && devs.check(b.token).name === 'Windows · Edge' && devs.redeem(c.code, 'again') === null)
    const c2 = devs.newCode()
    for (let k = 0; k < 5; k++) devs.redeem(c2.code === '000000' ? '000001' : '000000', 'x')
    check('five wrong tries end a code', devs.redeem(c2.code, 'x') === null)
    const c3 = devs.newCode()
    clock += CODE_MS + 1
    check('and so does time', devs.redeem(c3.code, 'x') === null)
    check('a removed device is signed out', devs.remove(a.id) && devs.check(a.token) === null && devs.list().length === 1)
    check('devices are named after their browser', nameFor('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36') === 'Android · Chrome' &&
      nameFor('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0 Safari/537.36 Edg/141.0') === 'Windows · Edge')

    {
      const { kindFor, kindOfName, removeAllIn } = require('../src/devices')
      const UAS = {
        iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0 Mobile/15E148 Safari/604.1',
        androidPhone: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36',
        androidTablet: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
        ipad: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        ipadAsMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
        windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0',
        mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
        linux: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
        chromeos: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
      }
      check('kind from the browser: iPhone and Android phones are phones', kindFor(UAS.iphone) === 'phone' && kindFor(UAS.iphoneChrome) === 'phone' && kindFor(UAS.androidPhone) === 'phone')
      check('kind from the browser: an iPad and an Android tablet are tablets', kindFor(UAS.ipad) === 'tablet' && kindFor(UAS.androidTablet) === 'tablet')
      check('kind from the browser: Windows, Mac, Linux and ChromeOS are computers', ['windows', 'mac', 'linux', 'chromeos'].every((k) => kindFor(UAS[k]) === 'computer'))
      check('kind from the browser: anything unknown is a phone, and an iPad that says it is a Mac shows as a computer', kindFor('') === 'phone' && kindFor(undefined) === 'phone' && kindFor('curl/8.5') === 'phone' && kindFor(UAS.ipadAsMac) === 'computer')
      const kinds = new Devices(path.join(dir, 'kinds.json'), { now: () => clock })
      const k1 = kinds.add(nameFor(UAS.ipad), UAS.ipad)
      const k2 = kinds.add(nameFor(UAS.androidTablet), UAS.androidTablet)
      const k3 = kinds.add(nameFor(UAS.windows), UAS.windows)
      check('the kind is stored with the device and listed (an Android tablet is kept as a tablet, though its name says only Android)', kinds.list().map((x) => x.kind).join() === 'tablet,tablet,computer' &&
        JSON.parse(fs.readFileSync(path.join(dir, 'kinds.json'), 'utf8')).devices.map((x) => x.kind).join() === 'tablet,tablet,computer' && !!k1 && !!k2 && !!k3)
      const oldNames = ['iPhone · Safari', 'iPad · Safari', 'Android · Chrome', 'Windows · Edge', 'Mac · Safari', 'Linux · Firefox', 'ChromeOS · Chrome', 'A device', '']
      fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ devices: oldNames.map((n, i) => ({ id: 'old-' + i, name: n, hash: 'x'.repeat(64), createdAt: 1, lastSeen: 2 })) }))
      const oldList = new Devices(path.join(dir, 'old.json')).list()
      check('records made before kinds were kept get theirs from the stored name', oldList.map((x) => x.kind).join() === 'phone,tablet,phone,computer,computer,computer,computer,phone,phone' && oldList.every((x) => Object.keys(x).sort().join() === 'createdAt,id,kind,lastSeen,name') && kindOfName('iPad') === 'tablet')
      const viaCode = new Devices(path.join(dir, 'via-code.json'), { now: () => clock })
      const cc = viaCode.newCode()
      viaCode.redeem(cc.code, nameFor(UAS.ipad), UAS.ipad)
      const tk = viaCode.newTicket()
      viaCode.redeemTicket(tk.ticket, nameFor(UAS.windows), UAS.windows)
      check('a device added with a pairing code or a pairing link gets its kind from its browser', viaCode.list().map((x) => x.kind).join() === 'tablet,computer')

      const all = new Devices(path.join(dir, 'all.json'), { now: () => clock })
      check('removing all with none to remove gives none, and writes no file', all.removeAll().length === 0 && !fs.existsSync(path.join(dir, 'all.json')))
      const t1 = all.add('Android · Chrome')
      const t2 = all.add('Windows · Edge')
      const cd = all.newCode()
      const removedIds = all.removeAll()
      check('removing all removes every record and none can sign in again', removedIds.length === 2 && all.list().length === 0 && all.check(t1.token) === null && all.check(t2.token) === null && !fs.existsSync(path.join(dir, 'all.json.lock')))
      check('and leaves the waiting pairing code alone (cancelling is separate)', !!new Devices(path.join(dir, 'all.json'), { now: () => clock }).redeem(cd.code, 'again'))

      const cliEnv = (home) => { const e = Object.assign({}, process.env, { CLAUDE_HUB_HOME: home, HOME: dir, USERPROFILE: dir }); for (const k of ['CLAUDE_HUB_PORT', 'CLAUDE_HUB_PROXY_PORT', 'ELECTRON_RUN_AS_NODE']) delete e[k]; return e }
      const cli = (home, args) => require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'devices.js'), 'remove-all'].concat(args || ['--json']), { env: cliEnv(home), encoding: 'utf8', timeout: 60000 })
      const cliHome = path.join(dir, 'cli-hub')
      const Push = require('../src/push').Push
      const seeded = new Devices(path.join(cliHome, 'devices.json'))
      const s1 = seeded.add('Android · Chrome')
      const s2 = seeded.add('iPad · Safari', UAS.ipad)
      const pushed = new Push(path.join(cliHome, 'push.json'))
      pushed.subscribe(s1.id, { endpoint: 'https://push.example.test/1', keys: { p256dh: 'k1', auth: 'a1' } }, {})
      pushed.subscribe('someone-else', { endpoint: 'https://push.example.test/2', keys: { p256dh: 'k2', auth: 'a2' } }, {})
      let cr = cli(cliHome)
      const lines = cr.stdout.split(/\r?\n/).filter(Boolean)
      let cj = null
      try { cj = JSON.parse(lines[0]) } catch {  }
      check('remove-all from the command line prints one JSON line with the count, exit 0', cr.status === 0 && lines.length === 1 && cj && cj.ok === true && cj.removed === 2, cr.stdout + cr.stderr)
      check('and the records are gone and cannot sign in, with their notifications off (not anyone else\'s)', seeded.list().length === 0 && seeded.check(s1.token) === null && seeded.check(s2.token) === null &&
        pushed.devices().map((x) => x.id).join() === 'someone-else' && !fs.existsSync(path.join(cliHome, 'devices.json.lock')))
      cr = cli(cliHome)
      check('again with none left: success with 0', cr.status === 0 && JSON.parse(cr.stdout).removed === 0)
      cr = cli(cliHome, [])
      check('without --json it says it in a sentence', cr.status === 0 && /no devices/i.test(cr.stdout) && !/^\s*\{/.test(cr.stdout))
      const nothere = path.join(dir, 'no-such-hub-folder')
      cr = cli(nothere)
      check('with no data folder: success with 0, and nothing is created', cr.status === 0 && JSON.parse(cr.stdout).removed === 0 && !fs.existsSync(nothere))
      const stranger = path.join(dir, 'stranger.json')
      const strangerFile = JSON.stringify({ devices: [{ id: 'z', name: 'x', hash: 'y' }] })
      fs.writeFileSync(stranger, strangerFile)
      const oddHome = path.join(dir, 'odd-hub')
      fs.mkdirSync(path.join(oddHome, 'devices.json'), { recursive: true })
      cr = cli(oddHome)
      check('it refuses when devices.json is not an ordinary file', cr.status === 1 && JSON.parse(cr.stdout).ok === false)
      const linkHome = path.join(dir, 'link-hub')
      fs.mkdirSync(linkHome, { recursive: true })
      let linked = true
      try { fs.symlinkSync(stranger, path.join(linkHome, 'devices.json'), 'file') } catch { linked = false }
      if (linked) {
        cr = cli(linkHome)
        check('it refuses to follow a link out of the data folder, and the file there is untouched', cr.status === 1 && JSON.parse(cr.stdout).ok === false && fs.readFileSync(stranger, 'utf8') === strangerFile)
      } else check('(no link could be made here: a link out of the data folder is refused by its code)', true)
      const lockHome = path.join(dir, 'lock-hub')
      const locked = new Devices(path.join(lockHome, 'devices.json'))
      locked.add('Windows · Edge')
      const lockFile = path.join(lockHome, 'devices.json.lock')
      fs.writeFileSync(lockFile, '')
      const old = new Date(Date.now() - 60000)
      fs.utimesSync(lockFile, old, old)
      cr = cli(lockHome)
      check('a lock left behind long ago does not stop it', cr.status === 0 && JSON.parse(cr.stdout).removed === 1 && !fs.existsSync(lockFile))
      locked.add('Windows · Edge')
      fs.writeFileSync(lockFile, '')
      const began = Date.now()
      cr = cli(lockHome)
      check('a fresh lock is waited for (2 seconds), then the removal goes through and the lock is cleared', cr.status === 0 && JSON.parse(cr.stdout).removed === 1 && Date.now() - began >= 1500 && locked.list().length === 0 && !fs.existsSync(lockFile))
      check('removeAllIn answers for a data folder directly', removeAllIn(lockHome).removed === 0 && removeAllIn('').ok === false)
    }

    const bridgeHub = new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) })
    const bridgeLog = []
    const app = createServer({ token: 'a'.repeat(64), hookSecret: 'f'.repeat(64), hub: bridgeHub, log: (l) => bridgeLog.push(l),
      playground: dir, devicesPath: path.join(dir, 'bridge-devices.json'), statePath: path.join(dir, 'state.json') })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const cookieOf = (r) => { const m = /hub=([a-f0-9]{64})/.exec((r.headers['set-cookie'] || [''])[0]); return m ? m[1] : null }
    let r = await request(port, '/?t=' + 'a'.repeat(64))
    const fromLink = cookieOf(r)
    check('the printed link signs the browser in as a device of its own (not with the link\'s secret)', !!fromLink && fromLink !== 'a'.repeat(64))
    r = await request(port, '/', { Cookie: 'hub=' + 'a'.repeat(64) })
    const moved = cookieOf(r)
    check('a browser signed in the old way is moved to a sign-in of its own', r.status === 200 && !!moved && moved !== 'a'.repeat(64))
    const pairPost = (code, origin, cookie) => new Promise((resolve) => {
      const q = http.request({ host: '127.0.0.1', port, path: '/pair', method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json', Origin: origin || 'http://127.0.0.1:' + port }, cookie ? { Cookie: cookie } : {}) }, (res) => {
        let body = ''
        res.on('data', (d) => (body += d))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      })
      q.end(JSON.stringify({ code }))
    })
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + moved, Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((res) => ws.on('open', res))
    const hello = await until(() => got.find((m) => m.type === 'hello'))
    check('the phone sees every device, and which one it is', hello.devices.length === 2 && hello.devices.some((d) => d.id === hello.me) && !JSON.stringify(hello.devices).includes(moved))
    ws.send(JSON.stringify({ type: 'pairCode' }))
    const pc = await until(() => got.find((m) => m.type === 'pairCode'))
    check('Add a device shows a code', !!pc && /^\d{6}$/.test(pc.code))
    r = await pairPost(pc.code, 'https://evil.example')
    check('a code sent from another site is refused', r.status === 403)
    r = await pairPost(pc.code)
    const paired = cookieOf(r)
    check('typed on the new device, it signs that device in', r.status === 200 && !!paired)
    const listed = await until(() => got.filter((m) => m.type === 'devices').find((m) => m.devices.length === 3))
    check('and every phone\'s list shows it', !!listed)
    const usedNote = await until(() => got.find((m) => m.type === 'pairCodeEnded'))
    check('the devices are told the code was used (with its end time, to match the card)', !!usedNote && usedNote.why === 'used' && usedNote.expiresAt === pc.expiresAt, JSON.stringify(usedNote))
    const newId = listed.devices.find((d) => d.id !== hello.me && !hello.devices.some((x) => x.id === d.id)).id
    const ws2 = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + paired, Origin: 'http://127.0.0.1:' + port } })
    const got2 = []
    ws2.on('message', (d) => got2.push(JSON.parse(String(d))))
    let closed2 = false
    ws2.on('close', () => { closed2 = true })
    await new Promise((res) => ws2.on('open', res))
    ws.send(JSON.stringify({ type: 'removeDevice', id: newId }))
    await until(() => closed2)
    check('removing a device signs it out at once', closed2 && got2.some((m) => m.type === 'signedOut'))
    r = await request(port, '/', { Cookie: 'hub=' + paired })
    check('and its sign-in no longer works', r.status === 401 && /pairing code/i.test(r.body))
    check('every device in the phone\'s list says what kind it is', hello.devices.every((d) => ['phone', 'tablet', 'computer'].includes(d.kind)) && listed.devices.every((d) => ['phone', 'tablet', 'computer'].includes(d.kind)))
    r = await request(port, '/?t=' + 'a'.repeat(64), { 'User-Agent': 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' })
    const padList = await until(() => got.filter((m) => m.type === 'devices').find((m) => m.devices.some((d) => d.kind === 'tablet')))
    check('a device signed in with the printed link gets its kind from its browser, and every phone\'s list shows it', !!cookieOf(r) && !!padList && padList.devices.find((d) => /iPad/.test(d.name)).kind === 'tablet')

    const flags = require('../src/features')
    check('the hello says which features are on: every one', JSON.stringify(hello.features) === JSON.stringify(flags.enabled()) && flags.FEATURES.every((f) => hello.features[f] === true))
    check('the hello says the Hub answers acks', hello.acks === true)
    got.length = 0
    ws.send(JSON.stringify({ type: 'send', id: 'no-such-chat', text: 'made-up', ack: 'k1a2' }))
    ws.send(JSON.stringify({ type: 'answer', id: 'no-such-chat', reqId: 'r', allow: false, ack: 'k3' }))
    ws.send(JSON.stringify({ type: 'send', id: 'no-such-chat', text: 'made-up', ack: 'Not<plain>' }))
    ws.send(JSON.stringify({ type: 'send', id: 'no-such-chat', text: 'made-up' }))
    await until(() => got.filter((m) => m.type === 'ack').length >= 2)
    await new Promise((res) => setTimeout(res, 300))
    check('each message with an ack gets it back at once, even for a chat that is not there; a malformed ack or none gets nothing', got.filter((m) => m.type === 'ack').map((m) => m.ack).join() === 'k1a2,k3', JSON.stringify(got.filter((m) => m.type === 'ack')))
    r = await pairPost(pc.code)
    check('a code used already says it has ended', r.status === 403 && JSON.parse(r.body).reason === 'ended')
    got.length = 0
    ws.send(JSON.stringify({ type: 'pairCode' }))
    const pc3 = await until(() => got.find((m) => m.type === 'pairCode'))
    const wrongCode = pc3.code === '000000' ? '111111' : '000000'
    const tries = []
    for (let i = 0; i < 5; i++) tries.push(JSON.parse((await pairPost(wrongCode)).body).reason)
    check('a wrong code says it is wrong, and the try that uses up the last one says too many tries', tries.join() === 'wrong,wrong,wrong,wrong,tooMany', tries.join())
    const stoppedNote = await until(() => got.find((m) => m.type === 'pairCodeEnded'))
    check('... and the devices are told that code stopped, once, after its last try', !!stoppedNote && stoppedNote.why === 'tooMany' && stoppedNote.expiresAt === pc3.expiresAt && got.filter((m) => m.type === 'pairCodeEnded').length === 1, JSON.stringify(got.filter((m) => m.type === 'pairCodeEnded')))
    r = await pairPost(pc3.code)
    check('after too many wrong tries even the right code is refused, saying so', r.status === 403 && JSON.parse(r.body).reason === 'tooMany')
    const realGet = bridgeHub.get
    bridgeHub.get = () => { throw Object.assign(new Error('EPERM: operation not permitted, open C:\\made-up\\secret.txt'), { code: 'EPERM' }) }
    got.length = 0
    ws.send(JSON.stringify({ type: 'stop', id: 'any' }))
    const oops = await until(() => got.find((m) => m.type === 'error'))
    bridgeHub.get = realGet
    check('a fault nobody planned for: the device gets plain words, never the program\'s error', !!oops && oops.text === require('../src/server').UNEXPECTED && !/EPERM|made-up|secret/.test(JSON.stringify(oops)), oops && oops.text)
    check('... and the log has its kind and what was asked, not the error text', bridgeLog.some((l) => l === 'a stop request from a device failed (EPERM)') && !bridgeLog.some((l) => /made-up/.test(l)))
    ws.close()
    await app.close()

    {
      const hubHome = path.join(dir, 'running-hub')
      fs.mkdirSync(hubHome, { recursive: true })
      const live = createServer({ token: 'b'.repeat(64), hookSecret: 'c'.repeat(64), hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) }), heartbeatMs: 100,
        playground: dir, devicesPath: path.join(hubHome, 'devices.json'), pushPath: path.join(hubHome, 'push.json'), statePath: path.join(hubHome, 'state.json') })
      const [{ port: livePort }] = await live.listen(['127.0.0.1'], 0)
      const first = await request(livePort, '/?t=' + 'b'.repeat(64))
      const second = await request(livePort, '/?t=' + 'b'.repeat(64))
      const tokens = [cookieOf(first), cookieOf(second)]
      const sockets = tokens.map((t) => {
        const w = new WebSocket('ws://127.0.0.1:' + livePort + '/ws', { headers: { Cookie: 'hub=' + t, Origin: 'http://127.0.0.1:' + livePort } })
        w.gotMsgs = []
        w.on('message', (d) => w.gotMsgs.push(JSON.parse(String(d))))
        w.isClosed = false
        w.on('close', () => { w.isClosed = true })
        return w
      })
      await until(() => sockets.every((w) => w.gotMsgs.some((m) => m.type === 'hello')))
      const e = Object.assign({}, process.env, { CLAUDE_HUB_HOME: hubHome, HOME: dir, USERPROFILE: dir })
      for (const k of ['CLAUDE_HUB_PORT', 'CLAUDE_HUB_PROXY_PORT', 'ELECTRON_RUN_AS_NODE']) delete e[k]
      const out = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'devices.js'), 'remove-all', '--json'], { env: e, encoding: 'utf8', timeout: 60000 })
      check('the command line, with the Hub running, removes every device', out.status === 0 && JSON.parse(out.stdout).removed === 2 && new Devices(path.join(hubHome, 'devices.json')).list().length === 0, out.stdout + out.stderr)
      await until(() => sockets.every((w) => w.isClosed), 4000)
      check('and the Hub signs the connected ones out at its next heartbeat', sockets.every((w) => w.isClosed && w.gotMsgs.some((m) => m.type === 'signedOut')))
      r = await request(livePort, '/', { Cookie: 'hub=' + tokens[0] })
      check('and neither can sign in again', r.status === 401)
      r = await request(livePort, '/?t=' + 'b'.repeat(64))
      check('a new device can still be added afterwards, and it is the only one', !!cookieOf(r) && new Devices(path.join(hubHome, 'devices.json')).list().length === 1)
      await live.close()
    }

    const auto = require('../src/autostart')
    const startup = path.join(dir, 'Startup')
    const LNK = path.join(startup, 'Awaydesk.lnk')
    const OLD_LNK = path.join(startup, 'Remote CC Hub.lnk')
    const VBS = path.join(startup, 'Remote CC Hub.vbs')
    const OLD = path.join(startup, 'Claude Hub.vbs')
    const other = path.join(startup, 'Something else.vbs')
    const root = path.join(__dirname, '..')
    {
      const made = auto.installStartup(startup)
      const sc = auto.readShortcut(made.file)
      check('starting with Windows is a shortcut that runs the launcher with this Node, in the hub\'s folder, minimized', made.file === LNK && sc &&
        sc.target === process.execPath && sc.args === '"' + path.join(path.resolve(root), 'src', 'launch.js') + '"' && sc.cwd === path.resolve(root) && sc.show === 7)
      const spaced = path.join(dir, 'a folder with spaces', 'hub copy')
      fs.mkdirSync(path.join(spaced, 'src'), { recursive: true })
      fs.writeFileSync(path.join(spaced, 'src', 'launch.js'), '')
      const m2 = auto.installStartup(startup, { node: process.execPath, hub: spaced })
      const s2 = auto.readShortcut(m2.file)
      check('on takes the Node program and the hub\'s folder to use, spaces and all', s2 && s2.cwd === spaced && s2.args === '"' + path.join(spaced, 'src', 'launch.js') + '"')
      let refused = null
      try { auto.installStartup(startup, { hub: path.join(dir, 'no hub here') }) } catch (e) { refused = e.message }
      check('a folder without the hub is refused, and the shortcut is left as it was', /No Hub/.test(refused || '') && auto.readShortcut(LNK).cwd === spaced)
      const bytes = fs.readFileSync(LNK)
      check('the start-with-Windows shortcut is named Awaydesk.lnk, and no script host is in it', auto.STARTUP_NAME === 'Awaydesk.lnk' && typeof auto.scriptText === 'undefined' &&
        !/wscript|cscript|powershell|conhost/i.test(bytes.toString('latin1') + bytes.toString('utf16le')))
    }
    const lay = (old, vbs, lnk, oldLnk) => {
      fs.rmSync(startup, { recursive: true, force: true })
      fs.mkdirSync(startup, { recursive: true })
      fs.writeFileSync(other, 'x')
      if (old) fs.writeFileSync(OLD, 'old')
      if (vbs) fs.writeFileSync(VBS, 'vbs')
      if (lnk) fs.writeFileSync(LNK, 'lnk')
      if (oldLnk) fs.writeFileSync(OLD_LNK, 'old lnk')
    }
    const names = () => auto.startupEntries(startup).map((f) => path.basename(f)).join()
    const cases = [[true, false, false, false, 'the earliest script only'], [false, true, false, false, 'the earlier script only'], [false, false, true, false, 'the shortcut only'],
      [false, false, false, true, 'the earlier install shortcut (Remote CC Hub.lnk) only'], [true, true, true, true, 'all four'], [false, false, false, false, 'none']]
    for (const [old, vbs, lnk, oldLnk, what] of cases) {
      lay(old, vbs, lnk, oldLnk)
      const st = auto.signInStatus(startup)
      check('status with ' + what + ': ' + (old || vbs || lnk || oldLnk ? 'on' : 'off'), st.on === (old || vbs || lnk || oldLnk) && st.kind === (lnk ? 'shortcut' : old || vbs || oldLnk ? 'script' : null) &&
        names() === [lnk && 'Awaydesk.lnk', oldLnk && 'Remote CC Hub.lnk', vbs && 'Remote CC Hub.vbs', old && 'Claude Hub.vbs'].filter(Boolean).join())
      const on = auto.installStartup(startup)
      check('on, with ' + what + ': the shortcut, no earlier script, others left alone', on.file === LNK && !!auto.readShortcut(LNK) && !fs.existsSync(OLD) && !fs.existsSync(VBS) && !fs.existsSync(OLD_LNK) &&
        fs.existsSync(other) && on.replaced.length === (old ? 1 : 0) + (vbs ? 1 : 0) + (oldLnk ? 1 : 0) && names() === 'Awaydesk.lnk')
      lay(old, vbs, lnk, oldLnk)
      const off = auto.removeStartup(startup)
      check('off, with ' + what + ': the shortcut, the earlier shortcut and both scripts removed, others left alone', !fs.existsSync(OLD) && !fs.existsSync(VBS) && !fs.existsSync(LNK) && !fs.existsSync(OLD_LNK) && fs.existsSync(other) &&
        off.length === (old ? 1 : 0) + (vbs ? 1 : 0) + (lnk ? 1 : 0) + (oldLnk ? 1 : 0) && auto.startupEntries(startup).length === 0)
    }
    check('the real Startup folder is only the default', auto.startupScript(startup) === LNK && path.basename(auto.startupScript()) === 'Awaydesk.lnk')
    fs.rmSync(dir, { recursive: true, force: true })
  }

  console.log('installing the hooks')
  {
    const hooks = require('../src/hooks')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-settings-'))
    const file = path.join(dir, 'settings.json')
    const original = '{\r\n    "model": "opus",\r\n    "permissions": { "defaultMode": "auto" },\r\n    "hooks": {\r\n        "Stop": [{ "hooks": [{ "type": "command", "command": "echo done" }] }]\r\n    }\r\n}\r\n'
    fs.writeFileSync(file, original)
    const secret = '7'.repeat(64)
    let r = hooks.install({ file, port: 7311, secret })
    const after = JSON.parse(fs.readFileSync(file, 'utf8'))
    const urls = JSON.stringify(after.hooks)
    check('install adds the hub\'s hooks, pointing at this PC only', r.changed && hooks.kinds(after).size === 3 &&
      urls.includes('http://127.0.0.1:7311/claude-hub/hooks/' + secret + '/permission') && urls.includes('/notification'))
    check('the question hook is only for Claude\'s multiple-choice questions', after.hooks.PreToolUse.length === 1 &&
      after.hooks.PreToolUse[0].matcher === 'AskUserQuestion' && after.hooks.PreToolUse[0].hooks[0].url.endsWith(secret + '/pretooluse') &&
      after.hooks.PreToolUse[0].hooks[0].timeout > 10 * 60)
    check('and keeps everything else, including other hooks', after.model === 'opus' && after.permissions.defaultMode === 'auto' &&
      after.hooks.Stop[0].hooks[0].command === 'echo done')
    check('in the file\'s own style (indent and line endings)', fs.readFileSync(file, 'utf8').includes('\r\n    "model"'))
    check('after keeping a copy of it as it was', !!r.backup && fs.readFileSync(r.backup, 'utf8') === original)
    r = hooks.install({ file, port: 7311, secret })
    check('installing twice adds nothing', !r.changed && JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PermissionRequest.length === 1)
    r = hooks.uninstall({ file })
    const back = JSON.parse(fs.readFileSync(file, 'utf8'))
    check('uninstall takes out only the hub\'s hooks', r.changed && !hooks.installed(back) &&
      JSON.stringify(back) === JSON.stringify(JSON.parse(original)))
    {
      const asked = new Map()
      const real = { statSync: fs.statSync, writeFileSync: fs.writeFileSync, chmodSync: fs.chmodSync }
      fs.statSync = function (p, ...rest) {
        const st = real.statSync.call(fs, p, ...rest)
        return p === file && st ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, { mode: (st.mode & ~0o777) | 0o600 }) : st
      }
      fs.writeFileSync = function (p, data, opt) { if (typeof p === 'string' && p !== file) asked.set(p, opt && typeof opt === 'object' ? opt.mode : undefined); return real.writeFileSync.apply(fs, arguments) }
      fs.chmodSync = function (p, m) { if (typeof p === 'string') asked.set(p, m); return real.chmodSync.apply(fs, arguments) }
      let ri, ru
      try { ri = hooks.install({ file, port: 7311, secret }); ru = hooks.uninstall({ file }) } finally { Object.assign(fs, real) }
      const modes = [...asked.entries()].map(([p, m]) => path.basename(p) + ':' + (m === undefined ? 'none' : (m & 0o777).toString(8)))
      const keys = [...asked.keys()].map((p) => path.basename(p))
      check('a settings file that was 600 is written as 600, and its kept copies too (the modes asked for)', ri.changed && ru.changed &&
        keys.some((k) => k.includes('.tmp-')) && keys.some((k) => k.includes('.before-claude-hub-')) &&
        [...asked.values()].every((m) => m !== undefined && (m & 0o777) === 0o600), modes.join(' '))
      if (process.platform !== 'win32') {
        for (const want of [0o600, 0o640]) {
          fs.chmodSync(file, want)
          const a = hooks.install({ file, port: 7311, secret })
          const m1 = fs.statSync(file).mode & 0o777
          const b1 = fs.statSync(a.backup).mode & 0o777
          const u = hooks.uninstall({ file })
          const m2 = fs.statSync(file).mode & 0o777
          check('on this system a ' + want.toString(8) + ' settings file stays ' + want.toString(8) + ' after install and uninstall, and its copy is no wider',
            a.changed && u.changed && m1 === want && m2 === want && b1 === want, [m1, b1, m2].map((x) => x.toString(8)).join(' '))
        }
      }
    }
    fs.writeFileSync(file, '{ "model": "opus", }')
    r = hooks.install({ file, port: 7311, secret })
    check('a settings file that isn\'t valid JSON is left alone, and says why', !!r.error && /not valid JSON/.test(r.error) &&
      fs.readFileSync(file, 'utf8') === '{ "model": "opus", }')

    const hh = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-hooks-home-'))
    const swr = path.join(hh, '.claude-switcher')
    const mainFile = path.join(hh, '.claude', 'settings.json')
    const winFile = path.join(swr, 'windows', 'Work', 'settings.json')
    fs.mkdirSync(path.dirname(mainFile), { recursive: true })
    fs.mkdirSync(path.dirname(winFile), { recursive: true })
    fs.writeFileSync(mainFile, '{ "model": "opus" }')
    const copy = JSON.stringify(hooks.withOurs({ model: 'opus' }, 7311, secret))
    fs.writeFileSync(winFile, copy)
    const res = hooks.install({ home: hh, switcherRoot: swr, port: 7311, secret })
    check('install changes the one settings file, and leaves a 1.3 window\'s copy alone', res.length === 1 && res[0].file === mainFile && res[0].changed &&
      hooks.kinds(JSON.parse(fs.readFileSync(mainFile, 'utf8'))).size === 3 && fs.readFileSync(winFile, 'utf8') === copy)
    check('status looks at that one file, and a copy that\'s left over is its own line, never "out of date"', hooks.targets({ home: hh }).join() === mainFile &&
      hooks.leftovers({ home: hh, switcherRoot: swr }).join() === winFile)
    const un = hooks.uninstall({ home: hh, switcherRoot: swr })
    check('uninstall takes the hooks out of both', un.length === 2 && un.every((x) => x.changed) &&
      !hooks.installed(JSON.parse(fs.readFileSync(mainFile, 'utf8'))) && !hooks.installed(JSON.parse(fs.readFileSync(winFile, 'utf8'))) &&
      JSON.parse(fs.readFileSync(winFile, 'utf8')).model === 'opus')
    fs.rmSync(path.join(swr, 'windows'), { recursive: true })
    check('with no windows folder (the usual case now) there are none to look for', hooks.leftovers({ home: hh, switcherRoot: swr }).length === 0 && hooks.uninstall({ home: hh, switcherRoot: swr }).length === 1)
    fs.rmSync(hh, { recursive: true, force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  }

  console.log('every reason the Switcher gives for not taking a new login is said in words')
  {
    const { PhoneSignIn } = require('../src/signin')
    const si = new PhoneSignIn({ root: os.tmpdir(), labelOf: (n) => n.toUpperCase() })
    const reasons = ['no-login', 'no-identity', 'locked', 'conflict', 'held-in-use', 'error', 'no-main', 'no-pinning', 'ended']
    const said = []
    for (const reason of reasons) {
      const L = { profiles: { activeProfile: () => null }, logins: { adoptNewLogin: async () => ({ ok: false, reason, detail: 'x' }) } }
      said.push(await si.adopt({ name: 'work', kind: 'main', dir: os.tmpdir() }, L))
    }
    check('none is left to a bare code, and each says nothing changed', said.every((r) => !r.ok && !/unknown/.test(r.text) && / Nothing changed\.$/.test(r.text)), JSON.stringify(said.map((r) => r.text)))
    check('a login held for another account with a chat still on it says to close those chats', /Close those chats/.test(said[4].text))
  }

  console.log('agents chats have started')
  {
    const { Agents, stateOf } = require('../src/agents')
    const { Tail } = require('../src/chats')
    const home = fs.mkdtempSync(path.join(os.homedir(), '.claude-hub-agents-test-'))
    const S = '77777777-2222-4333-8444-555555555555'
    const project = path.join(home, '.claude', 'projects', 'proj')
    const sub = path.join(project, S, 'subagents')
    fs.mkdirSync(sub, { recursive: true })
    const transcript = path.join(project, S + '.jsonl')
    fs.writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id: 'toolu_run', name: 'Agent', input: { description: 'Test the web app' } }] } }) + '\n')
    const line = (r) => JSON.stringify(Object.assign({ isSidechain: true, agentId: 'x' }, r))
    const agent = (id, meta, recs, ageMs) => {
      fs.writeFileSync(path.join(sub, 'agent-' + id + '.meta.json'), JSON.stringify(meta))
      const f = path.join(sub, 'agent-' + id + '.jsonl')
      fs.writeFileSync(f, recs.map(line).join('\n') + '\n')
      if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(f, t, t) }
    }
    const task = { type: 'user', message: { role: 'user', content: 'Test the sign-in page.' } }
    agent('a1111111111111111', { agentType: 'general-purpose', description: 'Test the web app', toolUseId: 'toolu_run', requestShape: 'background', model: 'opus', effort: 'max' },
      [task, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npx playwright test' } }] } }])
    agent('a2222222222222222', { agentType: 'Explore', description: 'Map the files area', toolUseId: 'toolu_map', parentAgentId: 'a1111111111111111', requestShape: 'foreground' },
      [task, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'h1', name: 'SubagentHandback', input: { message: '# Found it\n\nThe **files area** is in `src/files`.' } }] } },
        { type: 'user', toolEndsTurn: true, message: { content: [{ type: 'tool_result', tool_use_id: 'h1', content: 'delivered' }] } }])
    agent('a3333333333333333', { agentType: 'general-purpose', description: 'An old job', toolUseId: 'toolu_old' },
      [task, { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'All done.' }] } }], 5 * 3600e3)
    agent('a4444444444444444', { agentType: 'general-purpose', description: 'A forgotten one', toolUseId: 'toolu_quiet' },
      [task, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: 'Bash', input: { command: 'sleep 1' } }] } }], 45 * 60e3)

    const agents = new Agents()
    const list = agents.list(transcript, S, true)
    const by = (id) => list.find((a) => a.id === id)
    check('a chat\'s agents are listed with their job, kind, and the agent that started them', list.length === 3 &&
      by('a1111111111111111').description === 'Test the web app' && by('a1111111111111111').background === true &&
      by('a1111111111111111').model === 'opus' && by('a2222222222222222').parentId === 'a1111111111111111')
    check('one at work says what it\'s doing', by('a1111111111111111').status === 'running' && by('a1111111111111111').activity === 'Bash npx playwright test')
    check('one that handed its report back has finished', by('a2222222222222222').status === 'done' && by('a2222222222222222').activity === null)
    check('one quiet for a long while is taken as stopped, and old ones aren\'t listed', by('a4444444444444444').status === 'stopped' && !by('a3333333333333333'))
    check('when the chat has closed, none is running', agents.list(transcript, S, false).every((a) => a.status !== 'running'))
    check('an agent ending its turn has finished too', stateOf(line({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } })).finished === true &&
      stateOf(line({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '' }] } })).activity === 'Thinking')
    const old = agents.find(transcript, S, 't:toolu_old', true)
    check('any agent can be found by the tool call that started it, however old', !!old && old.agent.id === 'a3333333333333333' && old.agent.status === 'done')
    check('and nothing outside the chat\'s agents', agents.find(transcript, S, '../../x', true) === null && agents.find(transcript, S, 't:nope', true) === null)
    const report = new Tail(old.file, { agent: true }).initial()
    const handed = new Tail(agents.find(transcript, S, 'a2222222222222222', true).file, { agent: true }).initial()
    check('an agent\'s own conversation shows: its job, then its work, and its report as its last word',
      report[0].kind === 'user' && report[0].text === 'Test the sign-in page.' && report[1].text === 'All done.' &&
      /files area/.test(handed.filter((e) => e.kind === 'assistant').at(-1).text) && new Tail(old.file).initial().length === 0)

    const chats = { list: () => [{ id: 'c:' + S, sessionId: S, title: 'Agents chat', cwd: home, status: 'working', source: 'VS Code', updatedAt: Date.now(), readonly: true, file: transcript }], recent: () => [] }
    const app = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) }), chats, playground: home, scanMs: 50, tailMs: 50 })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'd'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    const hello = await until(() => got.find((m) => m.type === 'hello'))
    check('the phone gets every chat\'s agents, each with its chat', hello.agents.length === 3 && hello.agents.every((a) => a.chatId === 'c:' + S))
    ws.send(JSON.stringify({ type: 'openAgent', chatId: 'c:' + S, ref: 't:toolu_run' }))
    const hist = await until(() => got.find((m) => m.type === 'history'))
    check('opening an agent sends its conversation, and the agent', hist && hist.id === 'a:c:' + S + '/t:toolu_run' && hist.agent.id === 'a1111111111111111' &&
      hist.events[0].text === 'Test the sign-in page.' && hist.events.some((e) => e.kind === 'tool' && e.name === 'Bash'))
    fs.appendFileSync(path.join(sub, 'agent-a1111111111111111.jsonl'), line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Two tests fail.' }] } }) + '\n')
    const more = await until(() => got.find((m) => m.type === 'event' && m.event.text === 'Two tests fail.'))
    check('and follows it as it works', !!more && more.id === hist.id)
    ws.send(JSON.stringify({ type: 'openAgent', chatId: 'c:' + S, ref: '../secrets' }))
    const missing = await until(() => got.find((m) => m.type === 'history' && m.missing))
    check('an agent that isn\'t one of the chat\'s isn\'t opened', !!missing && missing.events.length === 0)
    ws.close()
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }

  console.log('notifications')
  {
    const { Push } = require('../src/push')
    const { Remote } = require('../src/remote')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-push-'))
    const sent = []
    let gone = false
    const send = async (sub, payload, options) => {
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), options })
      if (gone) { const e = new Error('gone'); e.statusCode = 410; throw e }
    }
    const push = new Push(path.join(dir, 'push.json'), { send })
    const sub = (n) => ({ endpoint: 'https://push.example/' + n, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } })
    check('the hub makes its own key pair once, and keeps it', push.publicKey().length > 40 && push.publicKey() === new Push(path.join(dir, 'push.json')).publicKey())
    check('only a real subscription is kept', !push.subscribe('d1', { endpoint: 'http://push.example/x', keys: sub(1).keys }) &&
      !push.subscribe('d1', { endpoint: 'https://push.example/x' }) && push.subscribe('d1', sub(1), { finished: false, junk: 1 }))
    check('each device keeps its own choices', JSON.stringify(push.stateFor('d1')) === JSON.stringify({ on: true, prefs: { needsYou: true, finished: false, onlyWhenAway: true, logins: true, limits: true, scheduled: true } }) &&
      push.stateFor('nobody').on === false && (process.platform === 'win32' || (fs.statSync(path.join(dir, 'push.json')).mode & 0o077) === 0))
    await push.notify('d1', { title: 't', body: 'b' }, true)
    check('a notification goes to the device\'s push address, signed by the hub, and urgent when it needs you', sent[0].endpoint === 'https://push.example/1' &&
      sent[0].payload.title === 't' && sent[0].options.urgency === 'high' && sent[0].options.vapidDetails.publicKey === push.publicKey() &&
      !/@(?!example\.com)/.test(sent[0].options.vapidDetails.subject))
    gone = true
    await push.notify('d1', { title: 't' })
    check('a device the push service no longer knows is forgotten', push.stateFor('d1').on === false)
    gone = false
    sent.length = 0

    const S = '88888888-2222-4333-8444-555555555555'
    let status = 'working'
    const chats = { list: () => [{ id: 'c:' + S, sessionId: S, title: 'Release notes', cwd: dir, status, source: 'VS Code', updatedAt: Date.now(), readonly: true, file: null }], recent: () => [] }
    const remote = new Remote()
    const app = createServer({ token: 'e'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) }), chats, remote, push,
      playground: dir, statePath: path.join(dir, 'state.json'), devicesPath: path.join(dir, 'devices.json'), scanMs: 30, minTurnMs: 0 })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'e'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    const hello = await until(() => got.find((m) => m.type === 'hello'))
    check('the phone learns the hub\'s key, and that notifications are off here', hello.push.key === push.publicKey() && hello.push.on === false)
    ws.send(JSON.stringify({ type: 'pushOn', subscription: sub(2), prefs: { needsYou: true, finished: true, onlyWhenAway: true } }))
    const on = await until(() => got.find((m) => m.type === 'push' && m.on))
    check('turning them on keeps this device\'s subscription', !!on && push.stateFor('link').on)
    const ask = () => remote.ask({ session_id: S, tool_name: 'Bash', tool_input: { command: 'npm publish' } }, () => {}, () => {})
    ask()
    await sleep(100)
    check('at the PC (not away), a VS Code chat\'s question doesn\'t ping the phone', sent.length === 0)
    remote.setAway(true)
    remote.closeAll()
    ask()
    const ping = await until(() => sent.find((x) => x.payload.tag === 'c:' + S + ':needsYou'))
    check('away, it does: which chat, and why, and a tap opens it', !!ping && ping.payload.title === 'Release notes' &&
      ping.payload.body === 'Claude wants to run a command' && ping.payload.url === '/#s=c:' + S)
    remote.closeAll()
    sent.length = 0
    ws.send(JSON.stringify({ type: 'visible', on: true }))
    await sleep(50)
    remote.notify({ session_id: S, notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })
    await sleep(100)
    check('a device with the app on screen isn\'t pinged', sent.length === 0)
    ws.send(JSON.stringify({ type: 'visible', on: false }))
    await sleep(50)
    remote.notify({ session_id: S, notification_type: 'idle_prompt', message: 'Claude is waiting for your input' })
    await sleep(100)
    check('"waiting for your input" isn\'t a ping of its own', sent.length === 0)
    status = 'idle'
    const done = await until(() => sent.find((x) => x.payload.tag === 'c:' + S + ':finished'))
    check('a chat that finished working pings too', !!done && done.payload.body === 'Finished' && done.options.urgency === 'normal')
    ws.send(JSON.stringify({ type: 'pushPrefs', prefs: { finished: false } }))
    await until(() => got.find((m) => m.type === 'push' && m.prefs.finished === false))
    sent.length = 0
    status = 'working'
    await sleep(80)
    status = 'idle'
    await sleep(120)
    check('and not once that\'s turned off', sent.length === 0 && push.stateFor('link').prefs.needsYou === true)
    ws.send(JSON.stringify({ type: 'pushTest' }))
    const tested = await until(() => got.find((m) => m.type === 'pushTested'))
    check('the test reaches the device whatever its choices', tested && tested.ok && sent.some((x) => x.payload.tag === 'test'))
    ws.send(JSON.stringify({ type: 'pushOff' }))
    await until(() => got.find((m) => m.type === 'push' && !m.on))
    check('turning them off forgets the subscription', push.stateFor('link').on === false)
    ws.close()
    await app.close()
    remote.closeAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  console.log('acting on accounts through the Switcher')
  {
    const { SwitcherActions, findSwitcher } = require('../src/switcher')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-switcher-'))
    const ext = (folder, pkg, switchJs) => {
      const dir = path.join(home, '.vscode', 'extensions', folder)
      fs.mkdirSync(path.join(dir, 'lib'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg))
      if (switchJs) fs.writeFileSync(path.join(dir, 'lib', 'switch.js'), switchJs)
      return dir
    }
    const cmds = { contributes: { commands: [{ command: 'claudeswitcher.globalSwitch' }] } }
    ext('someone.other-1.0.0', { version: '9.0.0' }, 'module.exports = {}')
    ext('me.switcher-1.2.0', Object.assign({ version: '1.2.0' }, cmds), null)
    ext('me.switcher-1.3.0', Object.assign({ version: '1.3.0' }, cmds), 'module.exports = {}')
    const newest = ext('me.switcher-1.10.0', Object.assign({ version: '1.10.0' }, cmds), [
      'const calls = []',
      'async function switchAccount(root, name) {',
      '  calls.push([root, name])',
      '  if (name === "live") return { switched: false, to: name }',
      '  if (name === "busy") { const e = new Error("x"); e.code = "BUSY"; throw e }',
      '  if (name === "unsaved") { const e = new Error("x"); e.code = "UNSAVED"; throw e }',
      '  if (name === "capture") { const e = new Error("x"); e.code = "CAPTURE"; e.account = "old"; e.cause = new Error("Keychain locked."); throw e }',
      '  return { switched: true, from: "old", to: name }',
      '}',
      'module.exports = { switchAccount, calls }',
    ].join('\n'))
    fs.writeFileSync(path.join(newest, 'lib', 'kickoff.js'), 'module.exports = { startSession: async (root, name, o) => (name === "fails" ? { ok: false, reason: "no window" } : { ok: !!o.renew }) }')
    fs.writeFileSync(path.join(newest, 'lib', 'tracker.js'), [
      'const polled = []',
      'module.exports = { renew: () => {}, poll: async (root, name) => { polled.push(name) }, polled,',
      '  tick: async (root, o) => (o.forcePoll ? [{ name: "work" }, { name: "side", failed: "rate-limited" }] : []) }',
    ].join('\n'))
    fs.writeFileSync(path.join(newest, 'lib', 'store.js'), [
      'const saved = []',
      'module.exports = { saved,',
      '  setDisplay: (root, name, patch) => saved.push(["display", name, patch]),',
      '  setKeepAlive: (root, name, on) => saved.push(["keepAlive", name, on]),',
      '  setAutoContinue: (root, patch) => { saved.push(["autoContinue", patch]); return Object.assign({ mode: "ask", early: null }, patch) } }',
    ].join('\n'))
    fs.writeFileSync(path.join(newest, 'lib', 'preferences.js'), [
      'module.exports = {',
      '  setRemoteFor: (root, name, on) => ({ applied: name === "live", warning: null }),',
      '  setArtifactsFor: (root, name, on) => ({ applied: false, warning: name === "broken" ? "settings.json is not valid JSON" : null }) }',
    ].join('\n'))
    check('the newest installed Switcher with the shared switch is found, and nothing else', findSwitcher(home) === newest &&
      findSwitcher(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-noext-'))) === null)
    const actions = new SwitcherActions({ home, root: '/sw', labelOf: (n) => n.toUpperCase() })
    let r = await actions.switchTo('work')
    check('a switch goes through the Switcher\'s own code, and says so plainly', r.ok && /Now signed in as WORK/.test(r.text) &&
      JSON.stringify(require(path.join(newest, 'lib', 'switch.js')).calls[0]) === JSON.stringify(['/sw', 'work']))
    const outcomes = await Promise.all(['live', 'busy', 'unsaved', 'capture'].map((n) => actions.switchTo(n)))
    check('and every way it can\'t is told in words', outcomes[0].ok && /live already/.test(outcomes[0].text) &&
      !outcomes[1].ok && /renewal/.test(outcomes[1].text) && /Save it from the Switcher/.test(outcomes[2].text) &&
      /couldn't be saved to OLD first, so nothing changed\. Keychain locked\./.test(outcomes[3].text))
    r = await actions.startSession('side')
    const failed = await actions.startSession('fails')
    check('a 5-hour session starts the Switcher\'s way, then its figures are read', r.ok && /Started a 5-hour session for SIDE/.test(r.text) &&
      require(path.join(newest, 'lib', 'tracker.js')).polled[0] === 'side' && !failed.ok && /no window/.test(failed.text))
    const store = require(path.join(newest, 'lib', 'store.js'))
    const set = await Promise.all([actions.setAccount('work', 'label', '  Work laptop '), actions.setAccount('work', 'label', 'x'.repeat(41)),
      actions.setAccount('work', 'color', 'green'), actions.setAccount('work', 'color', 'chartreuse'), actions.setAccount('work', 'keepAlive', true),
      actions.setAccount('live', 'remote', false), actions.setAccount('broken', 'artifacts', false), actions.setAccount('work', 'nope', 1)])
    check('an account\'s settings are saved through the Switcher, checked first', set[0].ok && /WORK is called Work laptop now/.test(set[0].text) &&
      !set[1].ok && set[2].ok && !set[3].ok && set[4].ok && /Keep alive is on for WORK/.test(set[4].text) && !set[7].ok &&
      JSON.stringify(store.saved.slice(0, 3)) === JSON.stringify([['display', 'work', { label: 'Work laptop' }], ['display', 'work', { color: 'green' }], ['keepAlive', 'work', true]]))
    check('Remote Control and Artifacts say where they took effect, or why they couldn\'t', set[5].ok && /Remote Control is off for LIVE\. Chats already running/.test(set[5].text) &&
      !set[6].ok && /couldn't be changed: settings\.json is not valid JSON/.test(set[6].text) && actions.hasPreferences())
    const auto = await actions.setAutoContinue({ mode: 'switch', early: 80, junk: 1 })
    check('when a chat hits its limit: only its own settings are passed on, and said back', auto.ok && /switches to another account and carries on; and at 80%/.test(auto.text) &&
      JSON.stringify(store.saved.at(-1)) === JSON.stringify(['autoContinue', { mode: 'switch', early: 80 }]))
    const usage = await actions.updateUsage()
    check('usage is read again, and an account that couldn\'t be is named', !usage.ok && /except SIDE/.test(usage.text))
    const none = new SwitcherActions({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-noext-')) })
    check('without the Switcher, nothing is offered', !none.available() && !(await none.switchTo('x')).ok)
    const oldHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-oldsw-'))
    const oldDir = path.join(oldHome, '.vscode', 'extensions', 'me.switcher-2.0.0')
    fs.mkdirSync(path.join(oldDir, 'lib'), { recursive: true })
    fs.writeFileSync(path.join(oldDir, 'package.json'), JSON.stringify(Object.assign({ version: '2.0.0' }, cmds)))
    for (const f of ['switch', 'kickoff', 'tracker']) fs.copyFileSync(path.join(newest, 'lib', f + '.js'), path.join(oldDir, 'lib', f + '.js'))
    fs.writeFileSync(path.join(oldDir, 'lib', 'store.js'), 'module.exports = { setDisplay: () => {} }')
    const said = []
    const old = new SwitcherActions({ home: oldHome, log: (m) => said.push(m) })
    check('a Switcher missing what the buttons call isn\'t offered, and the log names what\'s missing, once',
      !old.available() && !old.available() && !(await old.switchTo('x')).ok &&
      said.length === 1 && /lacks store\.setKeepAlive, store\.setAutoContinue/.test(said[0]), said.join(' | '))

    const sw = path.join(home, '.claude-switcher')
    fs.mkdirSync(path.join(sw, 'profiles'), { recursive: true })
    fs.writeFileSync(path.join(sw, 'profiles', 'work.enc'), 'not read')
    const { Accounts } = require('../src/accounts')
    const app = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) }),
      accounts: new Accounts({ home, switcherRoot: sw }), switcher: actions, chats: { list: () => [], recent: () => [] },
      playground: home, statePath: path.join(home, 'state.json'), devicesPath: path.join(home, 'devices.json') })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: 'hub=' + 'd'.repeat(64), Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((res) => ws.on('open', res))
    const hello = await until(() => got.find((m) => m.type === 'hello'))
    check('the phone learns it can act on accounts', hello.overview.canAct === true)
    ws.send(JSON.stringify({ type: 'switchAccount', name: '../../evil' }))
    ws.send(JSON.stringify({ type: 'switchAccount', name: 'work' }))
    const done = await until(() => got.find((m) => m.type === 'accountDone'))
    check('only a saved account is acted on, and the phone is told how it went', done && done.name === 'work' && done.ok &&
      got.filter((m) => m.type === 'accountDone').length === 1)
    ws.close()
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }

  console.log('a question answered at the PC')
  {
    const { Push } = require('../src/push')
    const { Remote } = require('../src/remote')
    const { Chats } = require('../src/chats')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-elsewhere-'))
    const S = 'aaaaaaaa-2222-4333-8444-555555555555'
    const transcript = path.join(dir, S + '.jsonl')
    const call = { command: 'npm publish', description: 'Publish' }
    fs.writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_pub', name: 'Bash', input: call }] } }) + '\n')
    const real = new Chats({ home: dir })
    check('the tool call a permission question is about is found, not yet done', JSON.stringify(real.toolCallState(transcript, 'Bash', call)) === JSON.stringify({ id: 'toolu_pub', done: false }) &&
      real.toolCallState(transcript, 'Bash', { command: 'npm publish' }).id === 'toolu_pub' && real.toolCallState(transcript, 'Bash', { command: 'rm -rf /' }) === null)

    const sent = []
    const push = new Push(path.join(dir, 'push.json'), { send: async (sub, payload) => { sent.push(JSON.parse(payload)) } })
    push.subscribe('link', { endpoint: 'https://push.example/1', keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } })
    const remote = new Remote()
    const chats = { list: () => [{ id: 'c:' + S, sessionId: S, title: 'Release', cwd: dir, status: 'working', source: 'VS Code', updatedAt: 1, readonly: true, file: transcript }],
      recent: () => [], toolCallState: (f, n, i) => real.toolCallState(f, n, i) }
    const app = createServer({ token: 'c'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery({ prompts: [], answers: [] }) }), chats, remote, push,
      playground: dir, statePath: path.join(dir, 'state.json'), devicesPath: path.join(dir, 'devices.json'), scanMs: 30 })
    await app.listen(['127.0.0.1'], 0)
    remote.setAway(true)
    const events = []
    remote.on('event', (id, e) => events.push(e))
    remote.ask({ session_id: S, tool_name: 'Bash', tool_input: call }, () => {}, () => {})
    const ping = await until(() => sent.find((p) => p.tag === 'c:' + S + ':needsYou'))
    await sleep(100)
    check('while the PC hasn\'t answered, it stays open, and the phone was pinged', remote.pendingPermissions().length === 1 && !!ping)
    fs.appendFileSync(transcript, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_pub', content: 'published' }] } }) + '\n')
    const settled = await until(() => events.find((e) => e.kind === 'answer'))
    check('once the tool ran, the question is settled as answered at the PC (Claude Code doesn\'t always say so)', !!settled && settled.how === 'elsewhere' &&
      remote.pendingPermissions().length === 0)
    const clear = await until(() => sent.find((p) => p.type === 'clear'))
    check('and the ping on the phone is taken back', !!clear && clear.tag === 'c:' + S + ':needsYou')
    await app.close()
    remote.closeAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  console.log('photos and files from the phone')
  {
    const { Uploads, fromNote, filesNote } = require('../src/uploads')
    const { toEvents } = require('../src/chats')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-uploads-'))
    const uploadsDir = path.join(dir, 'uploads')
    const uploads = new Uploads(uploadsDir)
    const log = { prompts: [], answers: [] }
    const said = []
    const S = '99999999-2222-4333-8444-555555555555'
    const chats = { list: () => [{ id: 'c:' + S, sessionId: S, name: 'Docs', title: 'Docs', cwd: dir, status: 'idle', source: 'VS Code', updatedAt: Date.now(), readonly: true, inbox: true, file: null }], recent: () => [] }
    const app = createServer({ token: 'b'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: fakeQuery(log), extraDirs: [uploadsDir] }), chats, uploads,
      playground: dir, statePath: path.join(dir, 'state.json'), devicesPath: path.join(dir, 'devices.json'),
      sendMessage: async (o) => { said.push(o.text); return { ok: true } } })
    const [{ port }] = await app.listen(['127.0.0.1'], 0)
    const cookie = 'hub=' + 'b'.repeat(64)
    const origin = 'http://127.0.0.1:' + port
    const post = (name, type, body, headers) => new Promise((resolve) => {
      const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/upload?' + new URLSearchParams({ name, type }),
        headers: Object.assign({ Cookie: cookie, Origin: origin, 'Content-Type': 'application/octet-stream' }, headers || {}) }, (res) => {
        let b = ''
        res.on('data', (d) => (b += d))
        res.on('end', () => resolve({ status: res.statusCode, body: b }))
      })
      q.on('error', () => resolve({ status: 0 }))
      q.end(body)
    })
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
    let r = await post('../../screen shot.png', 'image/png', png)
    const shot = JSON.parse(r.body)
    check('a photo from the phone is kept on this PC, under a safe name', r.status === 200 && shot.name === 'screen shot.png' && shot.type === 'image/png' &&
      shot.size === png.length && !('path' in shot) && fs.existsSync(path.join(uploadsDir, shot.id, 'screen shot.png')))
    const page = JSON.parse((await post('page.html', 'text/html', '<script>alert(1)</script>')).body)
    const svg = JSON.parse((await post('x.svg', 'image/svg+xml', '<svg onload="alert(1)"/>')).body)
    check('only a signed-in device on the hub\'s own page can send', (await post('a.txt', 'text/plain', 'x', { Cookie: '' })).status === 403 &&
      (await post('a.txt', 'text/plain', 'x', { Origin: 'https://evil.example' })).status === 403)
    check('and nothing too big', (await post('big.bin', 'application/octet-stream', 'x', { 'Content-Length': String(26 * 1024 * 1024) })).status === 413)
    r = await request(port, '/uploads/' + shot.id, { Cookie: cookie })
    const h = await request(port, '/uploads/' + page.id, { Cookie: cookie })
    const v = await request(port, '/uploads/' + svg.id, { Cookie: cookie })
    check('a photo comes back as a picture; a page or an SVG only as a download, never as part of the app', r.status === 200 && r.headers['content-type'] === 'image/png' &&
      /^inline/.test(r.headers['content-disposition']) && h.headers['content-type'] === 'application/octet-stream' && /^attachment/.test(h.headers['content-disposition']) &&
      v.headers['content-type'] === 'application/octet-stream' && /default-src 'none'/.test(h.headers['content-security-policy']))
    check('and only to a signed-in device', (await request(port, '/uploads/' + shot.id)).status === 404 && (await request(port, '/uploads/nope', { Cookie: cookie })).status === 404)

    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie, Origin: origin } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((res) => ws.on('open', res))
    ws.send(JSON.stringify({ type: 'start', text: 'What does this screen say?', attachments: [shot.id, page.id, 'not-one'], cwd: dir }))
    const started = await until(() => got.find((m) => m.type === 'started'))
    await until(() => log.prompts.length === 1)
    const content = log.prompts[0]
    check('Claude gets the photo as an image it sees, and every file\'s path on this PC', Array.isArray(content) && content[0].type === 'image' &&
      content[0].source.media_type === 'image/png' && content[0].source.data === png.toString('base64') && content.at(-1).type === 'text' &&
      content.at(-1).text.startsWith('What does this screen say?') && content.at(-1).text.includes(path.join(uploadsDir, page.id, 'page.html')) && content.length === 2)
    check('and may open files where they\'re kept', JSON.stringify(log.options.additionalDirectories) === JSON.stringify([uploadsDir]))
    const shown = app.hub.get(started.id).events.find((e) => e.kind === 'user')
    check('the phone shows the message with its files, never where they\'re kept', shown.text === 'What does this screen say?' && shown.attachments.length === 2 &&
      shown.attachments[0].id === shot.id && !JSON.stringify(shown).includes(uploadsDir))
    ws.send(JSON.stringify({ type: 'say', id: 'c:' + S, text: '', attachments: [shot.id] }))
    await until(() => said.length === 1)
    check('a VS Code chat gets a file as where it\'s kept on this PC (an inbox carries only words)', said[0] === filesNote([uploads.get(shot.id)]))
    const back = toEvents({ type: 'user', message: { content: [{ type: 'image', source: {} }, { type: 'text', text: 'Look\n\n' + said[0] }] } })
    check('read back from the conversation, the phone shows the photo again', back.length === 1 && back[0].text === 'Look' && back[0].attachments[0].id === shot.id &&
      back[0].attachments[0].type === 'image/png' && fromNote('Attached from the phone (saved on this PC):\n- not ours').attachments.length === 0)
    const old = uploads.get(page.id)
    fs.writeFileSync(path.join(uploadsDir, page.id, 'meta.json'), JSON.stringify(Object.assign({}, old, { path: undefined, at: Date.now() - 31 * 86400e3 })))
    check('uploads older than 30 days are deleted', uploads.cleanup() === 1 && !uploads.get(page.id) && !!uploads.get(shot.id))
    ws.close()
    await app.close()
    app.hub.closeAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  for (const coreTest of [
    'core.mjs', 'phase5-core.mjs', 'history-core.mjs', 'desk-core.mjs',
    'desk-panel-core.mjs',
    'desk-fix-core.mjs',
    'motion-core.mjs',
    'sign-in-copy-core.mjs',
    'qol-core.mjs',
  ]) {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, coreTest)], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/' + coreTest)
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'desk-side-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/desk-side-core.mjs')
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'desk-scm-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/desk-scm-core.mjs')
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'phase2-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase2-core.mjs')
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'phase3-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase3-core.mjs')
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'phase4-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase4-core.mjs')
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'schedules-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/schedules-core.mjs')
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'pinning-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    const m = /(\d+) passed, (\d+) failed\s*$/.exec(r.stdout || '')
    if (m) { passed += Number(m[1]); failed += Number(m[2]) }
    if (!m || r.status !== 0) check('test/pinning-core.mjs ran to the end', false, 'exit ' + r.status)
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'pairing-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    const m = /(\d+) passed, (\d+) failed\s*$/.exec(r.stdout || '')
    if (m) { passed += Number(m[1]); failed += Number(m[2]) }
    if (!m || r.status !== 0) check('test/pairing-core.mjs ran to the end', false, 'exit ' + r.status)
  }

  {
    const r = require('child_process').spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', require('url').pathToFileURL(path.join(__dirname, 'core-loader.mjs')).href, path.join(__dirname, 'phone-access-core.mjs')], {
      encoding: 'utf8', timeout: 60000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    const m = /(\d+) passed, (\d+) failed\s*$/.exec(r.stdout || '')
    if (m) { passed += Number(m[1]); failed += Number(m[2]) }
    if (!m || r.status !== 0) check('test/phone-access-core.mjs ran to the end', false, 'exit ' + r.status)
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-logins-'))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'logins.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_LOGINS_TEST: '1' }),
      encoding: 'utf8', timeout: 180000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/logins.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-history-'))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'history.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_HISTORY_TEST: '1' }),
      encoding: 'utf8', timeout: 240000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    const m = /(\d+) passed, (\d+) failed\s*$/.exec(r.stdout || '')
    if (m) { passed += Number(m[1]); failed += Number(m[2]) }
    if (!m || r.status !== 0) check('test/history.js ran to the end', false, 'exit ' + r.status)
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-limits-'))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'limits.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_LIMITS_TEST: '1' }),
      encoding: 'utf8', timeout: 180000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/limits.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-schedules-'))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'schedules.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_SCHEDULES_TEST: '1' }),
      encoding: 'utf8', timeout: 180000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/schedules.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-pinning-'))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pinning.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_PINNING_TEST: '1' }),
      encoding: 'utf8', timeout: 180000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    const m = /(\d+) passed, (\d+) failed\s*$/.exec(r.stdout || '')
    if (m) { passed += Number(m[1]); failed += Number(m[2]) }
    if (!m || r.status !== 0) check('test/pinning.js ran to the end', false, 'exit ' + r.status)
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-pinning-real-'))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pinning-real.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_PINNING_TEST: '1' }),
      encoding: 'utf8', timeout: 180000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    const m = /(\d+) passed, (\d+) failed\s*$/.exec(r.stdout || '')
    if (m) { passed += Number(m[1]); failed += Number(m[2]) }
    if (!m || r.status !== 0) check('test/pinning-real.js ran to the end', false, 'exit ' + r.status)
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-phase1-'))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'phase1.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_PHASE1_TEST: '1' }),
      encoding: 'utf8', timeout: 180000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase1.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-phase2-')))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'phase2.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_PHASE2_TEST: '1' }),
      encoding: 'utf8', timeout: 240000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase2.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-gitrun-')))
    const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_GITRUN_TEST: '1' })
    for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete env[k]
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'gitrun.js')], { env, encoding: 'utf8', timeout: 240000 })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/gitrun.js')
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }

  {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-git-')))
    const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_GIT_TEST: '1' })
    for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete env[k]
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'git.js')], { env, encoding: 'utf8', timeout: 240000 })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/git.js')
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }

  {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-phase3-')))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'phase3.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_PHASE3_TEST: '1' }),
      encoding: 'utf8', timeout: 240000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase3.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-phase4-')))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'phase4.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_PHASE4_TEST: '1' }),
      encoding: 'utf8', timeout: 240000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase4.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-phase5-'))
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'phase5.js')], {
      env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_PHASE5_TEST: '1' }),
      encoding: 'utf8', timeout: 240000,
    })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase5.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-door-home-'))
    const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_DOOR_TEST: '1' })
    for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete env[k]
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'door.js')], { env, encoding: 'utf8', timeout: 240000 })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/door.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-stays-up-home-'))
    const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub'), CLAUDE_HUB_STAYS_UP_TEST: '1' })
    for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete env[k]
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'stays-up.js')], { env, encoding: 'utf8', timeout: 240000 })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/stays-up.js')
    fs.rmSync(home, { recursive: true, force: true })
  }

  for (const file of ['claudebin.js', 'hub-status.js', 'remove.js', 'assembled.js']) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-ext-home-'))
    const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), CLAUDE_HUB_HOME: path.join(home, '.claude-hub') })
    for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_HUB_CLAUDE']) delete env[k]
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, file)], { env, encoding: 'utf8', timeout: 300000 })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/' + file)
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }

  for (const file of ['pipe-unit.js', 'pipe-path.js', 'pipe-apps.js', 'pipe-apps-path.js', 'pipe-apps-domain.js', 'sign-in-copy.js', 'pipe-pebble.js', 'stage2-vectors.test.js', 'pipe-issue-svc.js', 'pipe-issue-pebble.js', 'pipe-svc.js', 'pipe-svc-fix2.js', 'awaydesk-name.js', 'device-markers.js', 'tap-to-search.js', 'mac.js', 'mac-files.js']) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-pipe-home-'))
    const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home, CLAUDE_HUB_HOME: path.join(home, '.claude-hub') })
    for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete env[k]
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, file)], { env, encoding: 'utf8', timeout: 300000 })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/' + file)
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }

  {
    const { inTemp, inside } = require('./in-temp')
    const here = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-intemp-'))
    const long = fs.realpathSync.native(os.tmpdir())
    const other = fs.realpathSync.native(os.homedir())
    check('the guard: a folder made in the temp folder is inside it', inTemp(here) && inTemp(fs.realpathSync.native(here)))
    check('the guard: a folder that is not made yet, under it, is inside it', inTemp(path.join(long, 'not', 'made', 'yet')))
    check('the guard: the temp folder spelled in capitals, or with a detour through another folder, is the same one', inTemp(long.toUpperCase()) && inTemp(path.join(long, 'x', '..')) && inTemp(path.join(os.tmpdir(), 'a', '..', 'b')))
    check('the guard: a folder whose name only begins like the temp folder\'s is refused', !inTemp(os.tmpdir() + '-other') && !inTemp(long + 'x'))
    check('the guard: the parent of the temp folder and the drive\'s top folder are refused', !inTemp(path.dirname(long)) && !inTemp(path.parse(long).root) && !inTemp(path.join(long, '..', '..')))
    check('the guard: the real home folder of whoever runs this is refused', !inTemp(other) && !inTemp(os.homedir()))
    check('the guard: a folder inside a home folder is inside it, and one beside it is not', inside(path.join(long, 'AppData'), long) && !inside(path.join(long, '..'), long))
    fs.rmSync(here, { recursive: true, force: true })
  }

  {
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'phase1-core.js')], { encoding: 'utf8', timeout: 120000 })
    process.stdout.write(r.stdout || '')
    if (r.stderr) process.stderr.write(r.stderr)
    countChild(r, 'test/phase1-core.js')
  }

  fs.rmSync(HUB_HOME, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  assert.strictEqual(failed, 0)
  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })
