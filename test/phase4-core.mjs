import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f)).href)
let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const store = new Map()
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) }
globalThis.document = { addEventListener() {}, visibilityState: 'visible' }
globalThis.WebSocket = { OPEN: 1 }
const entries = [{ state: { depth: 0 }, url: '/' }]
globalThis.location = { pathname: '/', get hash() { return new URL(entries.at(-1).url, 'http://x').hash } }
globalThis.history = { get state() { return entries.at(-1).state }, replaceState(s, _t, u) { entries[entries.length - 1] = { state: s, url: u ?? entries.at(-1).url } }, pushState(s, _t, u) { entries.push({ state: s, url: u }) } }
globalThis.window = { addEventListener() {} }

const P = await core('pc.ts')
const C = (await core('confirmations.ts')).confirmations
const F = await core('files.ts')
const NAV = await core('navigation.ts')

console.log('phone: the output of a script')
check('colour codes are stripped', P.stripAnsi('\u001b[32mgreen\u001b[0m \u001b[1;31mred\u001b[39m ok') === 'green red ok')
check('cursor moves and title sequences are stripped', P.stripAnsi('a\u001b[2K\u001b[1Gb\u001b]0;title\u0007c') === 'abc')
check('a line redrawn with a carriage return shows its last drawing', P.stripAnsi('10%\r50%\r100%\nnext') === '100%\nnext')
check('Windows line ends stay line ends', P.stripAnsi('a\r\nb\r\n') === 'a\nb\n')
check('other control characters are dropped, tabs stay', P.stripAnsi('a\u0007b\tc\u0000') === 'ab\tc')
check('plain text with brackets is left alone', P.stripAnsi('[ok] a[0] = 1') === '[ok] a[0] = 1')
check('output is kept to the newest part', P.appendOutput('abcdef', 'gh', 5) === 'defgh' && P.appendOutput('a', 'b') === 'ab')
check('a piece already at the end of the log is not added twice', P.mergeLog('one\ntwo\n', ['two\n', 'three\n']) === 'one\ntwo\nthree\n')
check('the tail of long output says how much was left out', (() => { const t = P.tailOf('1\n2\n3\n4\n5', 2); return t.text === '4\n5' && t.left === 3 })() && P.tailOf('1\n2').left === 0)

console.log('phone: runs')
const run = (o) => ({ runId: 'r1', chatId: 'c', folder: 'Z:\demo\drive-ui', script: 'test', status: 'running', code: null, signal: null, startedAt: 1000, endedAt: null, ms: null, ...o })
check('a run is added newest first and kept to 20', (() => { let r = []; for (let i = 0; i < 25; i++) r = P.withRun(r, run({ runId: 'x' + i, startedAt: i })); return r.length === 20 && r[0].runId === 'x24' })())
check('a run that is already known is replaced, not doubled', P.withRun([run()], run({ status: 'done' })).length === 1 && P.withRun([run()], run({ status: 'done' }))[0].status === 'done')
check('its end is applied: done, failed with the code, stopped by a signal', (() => {
  const a = P.endRun([run()], { runId: 'r1', code: 0, signal: null, ms: 2500 })[0]
  const b = P.endRun([run()], { runId: 'r1', code: 2, signal: null, ms: 900 })[0]
  const c = P.endRun([run()], { runId: 'r1', code: null, signal: 'SIGTERM', ms: 900 })[0]
  const d = P.endRun([run()], { runId: 'r1', code: 1, signal: null, ms: 900, status: 'stopped' })[0]
  return a.status === 'done' && b.status === 'failed' && b.code === 2 && c.status === 'stopped' && d.status === 'stopped'
})())
check('the end of another run changes nothing', P.endRun([run()], { runId: 'zz', code: 0, signal: null, ms: 1 })[0].status === 'running')
check('how a run stands, in words', P.runWords(run()) === 'Running' && P.runWords(run({ status: 'done', ms: 83000 })) === 'Finished in 1 min 23 s' &&
  P.runWords(run({ status: 'failed', code: 3 })) === 'Failed (exit code 3)' && P.runWords(run({ status: 'stopped' })) === 'Stopped')
check('durations read plainly', P.durationLabel(4000) === '4 s' && P.durationLabel(120000) === '2 min' && P.durationLabel(7500000) === '2 h 5 min' && P.durationLabel(null) === '')
check('the command is named as npm run <script>', P.commandOf('test') === 'npm run test')

console.log('phone: words')
check('a refusal because it is switched off points to Settings', /turned off.*Settings.*This PC/i.test(P.pcWords('Turned off in Settings', 'screen')) && P.pcWords('Turned off in Settings', 'screen').startsWith('Screen glance'))
check('other refusals are shown as the PC worded them', P.pcWords('Wait a moment before the next picture.') === 'Wait a moment before the next picture.')
check('"taken at" gives a time and how long ago', /^Taken at .+, 2 min ago$/.test(P.takenAtLabel(1_000_000, 1_000_000 + 120000)) && /just now$/.test(P.takenAtLabel(1_000_000, 1_000_000 + 1000)))
check('picture addresses are the hub\'s own routes', P.screenUrl('ab12') === '/screen/ab12.png' && P.clipUrl('cd34') === '/clip/cd34.png' && P.screenUrl('../x') === '/screen/..%2Fx.png')

console.log('phone: the clipboard')
check('text from the PC goes where the cursor is, and the caret lands after it', (() => { const r = P.insertAt('hello world', 'big ', 6, 6); return r.text === 'hello big world' && r.caret === 10 })())
check('selected text is replaced, and a cursor past the end goes to the end', P.insertAt('abcdef', 'X', 1, 4).text === 'aXef' && P.insertAt('ab', 'X', 9, 9).text === 'abX')
check('text with quotes, $(), backticks and newlines goes in unchanged', (() => { const t = '"q" $(x) `y` & | ; %VAR%\nline2'; return P.insertAt('', t, 0, 0).text === t })())
check('more than 200 KB of text is too long for the PC\'s clipboard (as the hub says); just under is fine', P.tooLongForClip('a'.repeat(200 * 1024 + 1)) && !P.tooLongForClip('a'.repeat(200 * 1024)) && P.tooLongForClip('é'.repeat(110000)))
check('"Don\'t ask again" is remembered on this device, and can be undone', (() => { const a = P.noAsk(P.COPY_TO_PC); P.setNoAsk(P.COPY_TO_PC, true); const b = P.noAsk(P.COPY_TO_PC); P.setNoAsk(P.COPY_TO_PC, false); return !a && b && !P.noAsk(P.COPY_TO_PC) })())

console.log('phone: confirmations')
for (const k of ['screen', 'clipboard', 'actions']) {
  const on = C.pcAccess(k, true)
  check('turning ' + k + ' on says plainly what it allows', on.confirm === 'Turn on' && on.description.length > 80 && /signed-in|signed in/i.test(on.description), on.description)
  check('turning ' + k + ' off asks too', C.pcAccess(k, false).confirm === 'Turn off')
}
check('turning the screen on warns that anything on screen can be seen', /everything showing/.test(C.pcAccess('screen', true).description))
check('turning scripts off while some run says so, and a second question offers to stop them', /2 scripts are running/.test(C.pcAccess('actions', false, 2).description) && C.stopRunsToo(2).title === 'Also stop the 2 running scripts?' && C.stopRunsToo(1).title === 'Also stop the running script?' && C.stopRunsToo(2).destructive === true)
check('running a script is worded as the owner asked', C.runScript('test', 'Z:\\demo\\drive-ui', false).title === 'Run npm run test in drive-ui on the PC?' && /keeps going until you stop it/.test(C.runScript('dev', 'Z:\\demo\\drive-ui', true).description))
{
  const c = C.runScript('test', 'Z:\\demo\\drive-ui', false, { pre: 'node lint.js', post: 'node report.js' })
  check('the run question names the pre and post scripts npm also runs', /npm also runs pretest: node lint\.js and posttest: node report\.js\./.test(c.description) && c.details.some((d) => d.label === 'pretest' && d.value === 'node lint.js') && c.details.some((d) => d.label === 'posttest'))
  check('no pre or post: nothing extra said', !/also runs/.test(C.runScript('test', 'Z:\\demo\\drive-ui', false, {}).description) && P.alsoRuns({ id: 'x' }) === '')
  check('a finished run that left something running still offers Stop', P.canStop({ status: 'done', left: true }) && !P.canStop({ status: 'done' }) && P.canStop({ status: 'running' }))
}
check('stopping a run is a destructive confirmation', C.stopRun('dev').destructive === true && /Stop npm run dev/.test(C.stopRun('dev').title))
check('Copy to PC shows what is copied and can stop asking', C.copyToPc('hello').quote === 'hello' && C.copyToPc('x').dontAsk === P.COPY_TO_PC && /replaces/.test(C.copyToPc('x').description))

console.log('phone: the requests')
{
  const sent = []
  const requests = F.createRequests((m) => { sent.push(m); return true })
  const api = P.pcApi(requests)
  const answer = (type, extra) => { const m = sent.at(-1); requests.receive({ type: type + 'Result', reqId: m.reqId, ...extra }); return m }
  let p = api.setAccess({ screen: true })
  let m = answer('pcAccessSet', { ok: true, screen: true, clipboard: true, actions: false })
  const r = await p
  check('a switch is asked for by name, and the answer comes back', m.type === 'pcAccessSet' && m.screen === true && r.ok && r.screen === true)
  p = api.clipSet('a "b" $(c)\n`d`')
  m = answer('clipSet', { ok: true })
  await p
  check('clipboard text goes as one field, unchanged', m.type === 'clipSet' && m.text === 'a "b" $(c)\n`d`')
  p = api.run('chat1', 'test')
  m = answer('actionRun', { ok: true, runId: 'abc' })
  check('a script is run by chat and script name only', m.type === 'actionRun' && Object.keys(m).sort().join() === 'chatId,reqId,script,type' && (await p).runId === 'abc')
  p = api.shot('all')
  m = answer('screenShot', { ok: false, error: 'Turned off in Settings' })
  const off = await p
  check('a turned-off answer is a failure with the PC\'s words', m.screen === 'all' && off.ok === false && off.error === 'Turned off in Settings')
  p = api.log('abc')
  m = answer('actionLog', { ok: true, output: 'x', runId: 'abc' })
  check('a run\'s log is asked by id', m.type === 'actionLog' && m.runId === 'abc' && m.watch === true && (await p).output === 'x')
  p = api.watch('abc', false)
  m = answer('actionWatch', { ok: true })
  check('leaving the run screen stops watching it', m.type === 'actionWatch' && m.runId === 'abc' && m.on === false && (await p).ok === true)
}

console.log('phone: what the hub does with the PC\'s messages')
{
  const { Hub } = await core('hub.ts')
  const h = new Hub()
  h.receive({ type: 'hello', sessions: [], accounts: { live: null, others: [], needPinning: [] }, devices: [], me: 'd', defaults: { cwd: '' }, pc: { screen: false, clipboard: true, actions: false } })
  check('hello brings the switches', JSON.stringify(h.getState().pc) === '{"screen":false,"clipboard":true,"actions":false}')
  h.receive({ type: 'pcAccess', screen: true, clipboard: true, actions: true })
  check('a change of a switch on another device arrives', h.getState().pc.screen === true && h.getState().pc.actions === true)
  h.noteRun(run())
  h.receive({ type: 'actionOutput', runId: 'r1', chunk: 'one\n' })
  h.receive({ type: 'actionOutput', runId: 'r1', chunk: 'two\n' })
  check('output streams in order', h.getState().runOutput.r1 === 'one\ntwo\n')
  h.receive({ type: 'actionEnd', runId: 'r1', code: 0, signal: null, ms: 3000, status: 'done' })
  check('the end of a run updates its status', h.getState().runs[0].status === 'done' && h.getState().runs[0].ms === 3000)
  h.receive({ type: 'actionEnd', runId: 'r1', code: 0, signal: null, ms: 3100, status: 'done', left: true, note: 'Something the script started is still running. Stop ends it.' })
  check('a finished run that left something running keeps the PC\'s note', h.getState().runs[0].left === true && /Stop ends it/.test(h.getState().runs[0].note))
  let ask
  h.requests.ask = (type, body) => new Promise((resolve) => { ask = { type, body, resolve } })
  h.pc = P.pcApi(h.requests)
  const loading = h.loadRun('r2')
  h.receive({ type: 'actionOutput', runId: 'r2', chunk: 'late\n' })
  h.receive({ type: 'actionOutput', runId: 'r2', chunk: 'later\n' })
  ask.resolve({ ok: true, ...run({ runId: 'r2' }), output: 'early\nlate\n' })
  await loading
  check('opening a run mid-run: the log, then only the pieces it did not have', h.getState().runOutput.r2 === 'early\nlate\nlater\n' && h.getState().runs.some((x) => x.runId === 'r2'), h.getState().runOutput.r2)
}

console.log('phone: addresses')
for (const v of [{ name: 'screen' }, { name: 'scripts', chatId: '11111111-1111-4111-8111-111111111111' }, { name: 'run', runId: 'deadbeefdeadbeef', chatId: 'c:11111111-1111-4111-8111-111111111111' }, { name: 'run', runId: 'deadbeefdeadbeef' }]) {
  NAV.navigation.go(v)
  const back = NAV.viewOf(location.hash)
  check('the ' + v.name + ' screen can be opened again from its address (' + location.hash + ')', JSON.stringify(back) === JSON.stringify(v), JSON.stringify(back))
}
check('an address that is not a run is the list', NAV.viewOf('#run=../x').name === 'list' && NAV.viewOf('#scripts=zzz').name === 'list')

console.log('phone: a message larger than the live connection takes')
{
  const { Hub, TOO_BIG_TO_SEND } = await core('hub.ts')
  const h = new Hub()
  const sent = []
  const notices = []
  h.ws = { readyState: 1, send: (s) => sent.push(s), close() {} }
  h.onNotice((n) => notices.push(n))
  h.stop('s1')
  check('an ordinary message goes, and nothing is said', sent.length === 1 && notices.length === 0)
  h.message({ id: 's1', readonly: false }, 'x'.repeat(300 * 1024))
  check('a long text is cut past the hub\'s limits and goes, and nothing is said', sent.length === 2 && JSON.parse(sent[1]).text.length === 200 * 1024 + 1 && notices.length === 0)
  const big = h.send({ type: 'formAnswer', id: 's1', answers: { a: 'é'.repeat(1100 * 1024) } })
  check('one still larger than the connection takes is not sent, and the person is told so in plain words', big === false && sent.length === 2 && notices.length === 1 && notices[0].type === 'error' && notices[0].text === TOO_BIG_TO_SEND && /too big to send/.test(TOO_BIG_TO_SEND))
  h.ws = { readyState: 3, send: (s) => sent.push(s), close() {} }
  check('while the connection is down nothing is sent and nothing is said (the page shows it is reconnecting)', h.send({ type: 'stop', id: 's1' }) === false && notices.length === 1)
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
