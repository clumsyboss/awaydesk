const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const SRC = path.join(__dirname, '..')
const TMP = path.join(w.WORLD, 'tmp')
const LOG = path.join(w.WORLD, 'uninstall.log')
const RAN = path.join(w.WORLD, 'remove-ran.txt')
const MARKER = path.join(w.ROOT, 'uninstall.json')
fs.mkdirSync(TMP, { recursive: true })
process.env.TEMP = TMP
process.env.TMP = TMP
const un = require('../scripts/uninstall')
const editors = require('../lib/editors')
const { check } = w

const HOOK_LIMIT_MS = 4000

const readLog = () => { try { return fs.readFileSync(LOG, 'utf8') } catch { return '' } }
const ranLines = () => { try { return fs.readFileSync(RAN, 'utf8').split('\n').filter(Boolean) } catch { return [] } }
const carried = () => fs.readdirSync(TMP).filter((n) => n.startsWith('awaydesk-uninstall-'))
const count = (re) => (readLog().match(re) || []).length
let n = 0

const started = []
const handed = new Set()
process.on('exit', (code) => {
  for (const c of started) { try { c.kill() } catch {  } }
  if (!code) return
  for (const pid of handed) { if (w.alive(pid)) { try { process.kill(pid) } catch {  } } }
})
setInterval(() => { for (const m of readLog().matchAll(/(?:Handed the removal to a program of its own|Removing now) \(process (\d+)\)/g)) handed.add(Number(m[1])) }, 200).unref()

function extension(withHub) {
  const dir = path.join(w.WORLD, 'extensions', 'clumsyboss.awaydesk-0.1.' + (n++) + '-win32-x64')
  for (const f of un.CARRY.concat(['package.json'])) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.copyFileSync(path.join(SRC, f), path.join(dir, f))
  }
  if (withHub) {
    fakeHub(path.join(dir, 'hub'), 4000)
    for (const f of un.KIT) fs.copyFileSync(path.join(w.BUNDLE, 'hub', 'src', f), path.join(dir, 'hub', 'src', f))
  }
  return dir
}

function fakeHub(hub, ms) {
  fs.mkdirSync(path.join(hub, 'src'), { recursive: true })
  fs.writeFileSync(path.join(hub, 'src', 'remove.js'), [
    "const fs = require('fs')",
    'fs.appendFileSync(' + JSON.stringify(RAN) + ', process.pid + " " + __dirname + "\\n")',
    'setTimeout(() => { console.log(JSON.stringify({ step: "stop", ok: true, changed: true })); console.log(JSON.stringify({ step: "done", ok: true })) }, ' + ms + ')',
  ].join('\n'))
}

function modalHub(hub, mode) {
  fs.mkdirSync(path.join(hub, 'src'), { recursive: true })
  const say = (s) => 'console.log(' + JSON.stringify(JSON.stringify(s)) + ')'
  const lines = ["const fs = require('fs')", 'fs.appendFileSync(' + JSON.stringify(RAN) + ', process.pid + " " + __dirname + "\\n")', say({ step: 'phone-access', ok: true, changed: false })]
  if (mode === 'cut') lines.push('process.exit(1)')
  else if (mode === 'hooks-fail') lines.push(say({ step: 'hooks', ok: false, changed: false, text: 'Could not change settings.json (EPERM).' }), say({ step: 'sign-in', ok: true, changed: true }), say({ step: 'done', ok: false }), 'process.exitCode = 1')
  else lines.push(say({ step: 'sign-in', ok: true, changed: true }), say({ step: 'done', ok: true }))
  fs.writeFileSync(path.join(hub, 'src', 'remove.js'), lines.join('\n') + '\n')
}

function setUp(ms, noCopy) {
  fs.rmSync(RAN, { force: true })
  fs.rmSync(LOG, { force: true })
  fs.mkdirSync(w.ROOT, { recursive: true })
  fs.writeFileSync(path.join(w.ROOT, 'current.json'), JSON.stringify({ version: '0.1.0', setUp: true }))
  if (!noCopy) fakeHub(path.join(w.ROOT, '0.1.0', 'hub'), ms)
}

function runHook(ext) {
  const code = 'const r = require(' + JSON.stringify(path.join(ext, 'scripts', 'uninstall.js')) + ').hook({ extensionPath: ' + JSON.stringify(ext) +
    ', logFile: ' + JSON.stringify(LOG) + ', tmp: ' + JSON.stringify(TMP) + ' }); process.stdout.write(JSON.stringify(r) + "\\n"); setInterval(() => {}, 100000)'
  const t0 = Date.now()
  const child = cp.spawn(process.execPath, ['-e', code], { cwd: w.WORLD, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  started.push(child)
  return new Promise((resolve) => {
    let out = ''
    child.stdout.on('data', (d) => {
      out += d
      if (out.includes('\n')) resolve({ child, answer: JSON.parse(out.split('\n')[0]), ms: Date.now() - t0 })
    })
    child.on('exit', () => resolve({ child, answer: null, ms: Date.now() - t0, out }))
  })
}

function stop(child) {
  return new Promise((resolve) => { if (child.exitCode !== null || child.signalCode) return resolve(); child.on('exit', () => resolve()); child.kill() })
}

function vscodeDeletes(ext) {
  fs.renameSync(ext, ext + '-deleted by VS Code')
  fs.rmSync(ext + '-deleted by VS Code', { recursive: true, force: true })
}

const note = () => { try { return JSON.parse(fs.readFileSync(MARKER, 'utf8')) } catch { return null } }
const finished = (k) => w.until(() => count(/Result: \w[\w-]*\./g) >= (k || 1), 60000)

async function main() {
  console.log('-- decided in the hook itself --')
  const ext0 = extension()
  const a = un.hook({ platform: 'linux', extensionPath: ext0, logFile: LOG, tmp: TMP })
  check('another system: nothing is done and nothing handed over', a.result === 'other-system' && !a.dir && carried().length === 0 && /Not Windows or macOS/.test(readLog()))
  const mac = un.hook({ platform: 'darwin', extensionPath: ext0, logFile: LOG, tmp: TMP })
  check('macOS: the hook looks in ~/Library/Application Support/Awaydesk (nothing set up there: nothing changed, nothing handed over)', mac.result === 'nothing' && !mac.dir &&
    carried().length === 0 && readLog().includes(path.join(os.homedir(), 'Library', 'Application Support', 'Awaydesk')), readLog().slice(-400))
  const b = un.hook({ extensionPath: ext0, logFile: LOG, tmp: TMP })
  check('nothing set up: nothing is changed, nothing handed over, and no note or folder is made', b.result === 'nothing' && !b.dir && carried().length === 0 &&
    /Nothing was set up/.test(readLog()) && !fs.existsSync(w.ROOT))
  setUp(10)
  const insiders = path.join(w.LOCAL, '..', '..', '.vscode-insiders', 'extensions', 'clumsyboss.awaydesk-0.1.0-win32-x64')
  fs.mkdirSync(insiders, { recursive: true })
  const c = un.hook({ extensionPath: ext0, logFile: LOG, tmp: TMP })
  check('still in another editor: nothing is removed, nothing handed over, and no note is left for the Hub', c.result === 'kept' && !c.dir &&
    fs.existsSync(path.join(w.ROOT, 'current.json')) && ranLines().length === 0 && !fs.existsSync(MARKER))
  fs.rmSync(path.dirname(insiders), { recursive: true, force: true })

  console.log('-- a slow removal, the hook ended for real, the extension\'s folder gone --')
  setUp(8000)
  const ext1 = extension()
  const h = await runHook(ext1)
  check('the hook hands over and returns within ' + HOOK_LIMIT_MS + ' ms, process start included (took ' + h.ms + ' ms)', !!h.answer && h.answer.result === 'handed' && h.ms < HOOK_LIMIT_MS,
    JSON.stringify(h.answer || h.out))
  const nt = note()
  check('the note for the Hub is there at once: when, and which extension folder', !!nt && !!Date.parse(nt.at) && nt.extension === ext1, JSON.stringify(nt))
  check('the log has its first line and the hand-over at once', /Awaydesk was uninstalled from VS Code/.test(readLog()) && /Handed the removal to a program of its own \(process \d+\)/.test(readLog()), readLog())
  await stop(h.child)
  vscodeDeletes(ext1)
  const going = await w.until(() => ranLines().length > 0, 30000)
  const mid = readLog()
  const doer = Number((/Removing now \(process (\d+)\)/.exec(mid) || [])[1])
  check('with the hook ended and the extension\'s folder deleted, the removal still runs, from the carried files', !!going && /Removing now/.test(mid), mid)
  check('the program doing it is the one handed to, not the hook\'s process, and it is running', doer === h.answer.doer && doer !== h.child.pid && w.alive(doer), doer + ' ' + h.answer.doer)
  check('the log shows how far it got while the removal is still running', !/Result:/.test(mid), mid)
  check('nothing of the earlier way of starting it is left in the log', !/WMI|PowerShell|process creation service|Windows could not start/i.test(mid), mid)
  const end1 = await w.until(() => /Result: done\./.test(readLog()), 60000)
  check('and it finishes: remove.js ran once, %LOCALAPPDATA%\\Awaydesk is gone with the note in it', !!end1 && ranLines().length === 1 && !fs.existsSync(w.ROOT), readLog())
  check('its carried folder is deleted at the end, and the lock with it', !!(await w.until(() => carried().length === 0, 10000)) && !fs.existsSync(path.join(w.WORLD, un.LOCK)), carried().join(', '))

  console.log('-- two removals side by side on one carried folder --')
  setUp(3000)
  const ext5 = extension()
  const h5 = await runHook(ext5)
  const second = cp.spawn(process.execPath, [path.join(h5.answer.dir, 'scripts', 'uninstall.js'), '--doer', h5.answer.dir], { cwd: TMP, stdio: 'ignore', windowsHide: true })
  started.push(second)
  await stop(h5.child)
  vscodeDeletes(ext5)
  await w.until(() => count(/Result: \w[\w-]*\.|Another removal is already running/g) >= 2, 60000)
  const t5 = readLog()
  check('one of them removes and finishes: remove.js ran once, nothing failed', ranLines().length === 1 && count(/Result: done\./g) === 1 && !/Failed|Cannot find module|no-hub/.test(t5) &&
    !fs.existsSync(w.ROOT), t5)
  check('the other stops and leaves the folder the first works from', /Another removal is already running \(process \d+\), so this one \(process \d+\) stops, and leaves the folder that one works from\./.test(t5), t5)
  check('the folder is deleted once, at the end, by the one that removed', !!(await w.until(() => carried().length === 0, 10000)), carried().join(', '))

  console.log('-- two hooks at once --')
  setUp(3000)
  const ext2 = extension()
  const [h1, h2] = await Promise.all([runHook(ext2), runHook(ext2)])
  await stop(h1.child)
  await stop(h2.child)
  check('both return within ' + HOOK_LIMIT_MS + ' ms (took ' + h1.ms + ' and ' + h2.ms + ' ms)', !!h1.answer && !!h2.answer && h1.ms < HOOK_LIMIT_MS && h2.ms < HOOK_LIMIT_MS)
  const both = await w.until(() => count(/Result: \w[\w-]*\.|Another removal is already running/g) >= 2, 60000)
  check('one removal: remove.js ran once, the other stopped or found nothing left', !!both && ranLines().length === 1 && count(/Result: done\./g) === 1 && !fs.existsSync(w.ROOT), readLog())
  check('both carried folders are deleted', !!(await w.until(() => carried().length === 0, 10000)), carried().join(', '))
  fs.rmSync(ext2, { recursive: true, force: true })

  console.log('-- no copy of the Hub left: the extension\'s own is moved along --')
  setUp(1000, true)
  const ext3 = extension(true)
  const h3 = await runHook(ext3)
  await stop(h3.child)
  check('the hook returns within ' + HOOK_LIMIT_MS + ' ms (took ' + h3.ms + ' ms) and says it moved the Hub along', !!h3.answer && h3.ms < HOOK_LIMIT_MS && /Moved the extension's own Hub along/.test(readLog()), readLog())
  fs.rmSync(ext3, { recursive: true, force: true })
  const end3 = await w.until(() => /Result: done\./.test(readLog()), 60000)
  const ran3 = ranLines()
  check('with the extension\'s folder deleted, remove.js runs from the carried folder', !!end3 && ran3.length === 1 && /awaydesk-uninstall-/.test(ran3[0]) && !fs.existsSync(w.ROOT), readLog() + ran3.join('|'))
  check('and the carried folder is deleted at the end', !!(await w.until(() => carried().length === 0, 10000)), carried().join(', '))

  if (!w.MAC) {
  console.log('-- no copy of the Hub left, and the extension\'s own cannot be moved --')
  setUp(1000, true)
  const ext6 = extension(true)
  fs.writeFileSync(path.join(w.STARTUP, 'Awaydesk.lnk'), 'a shortcut')
  fs.mkdirSync(path.dirname(w.SETTINGS), { recursive: true })
  const hookUrl = 'http://127.0.0.1:' + w.PORT + '/claude-hub/hooks/' + 'a'.repeat(64) + '/permission'
  fs.writeFileSync(w.SETTINGS, JSON.stringify({ theme: 'dark', hooks: { PermissionRequest: [{ matcher: '*', hooks: [{ type: 'http', url: hookUrl, timeout: 1800 }] }] } }))
  fs.mkdirSync(w.DATA, { recursive: true })
  fs.writeFileSync(path.join(w.DATA, 'made-by-awaydesk'), '')
  const holder = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 100000)'], { cwd: path.join(ext6, 'hub', 'src'), stdio: 'ignore', windowsHide: true })
  started.push(holder)
  await w.sleep(300)
  const h6 = await runHook(ext6)
  await stop(h6.child)
  const end6 = await finished()
  const t6 = readLog()
  check('the hook says truthfully that the Hub could not be moved and what will be done instead', !!h6.answer && h6.answer.result === 'handed' &&
    /Could not move the extension's own Hub along \(EPERM\), so its remove\.js cannot run: only the essential steps will be done/.test(t6), t6)
  check('the essential steps are done: start at sign-in off, the Hub (not running) stopped, its hooks out of Claude Code\'s settings', !!end6 &&
    !fs.existsSync(path.join(w.STARTUP, 'Awaydesk.lnk')) && !fs.readFileSync(w.SETTINGS, 'utf8').includes('/claude-hub/hooks/') &&
    JSON.parse(fs.readFileSync(w.SETTINGS, 'utf8')).theme === 'dark' && /  sign-in: fine, changed/.test(t6) && /  stop: fine: The Hub was not running\./.test(t6) && /  hooks: fine, changed/.test(t6), t6)
  check('the log says what was not done, and the result has its own name', /Not done without the Hub's remove\.js: .*Awaydesk \(beta\) service.*data folder/.test(t6) &&
    /Result: essentials-only\./.test(t6) && !/used where it is/.test(t6) && fs.existsSync(w.DATA), t6)
  check('not a complete removal, but no copy of the Hub is left to read the note, so the note goes too and nothing of Awaydesk\'s is left in its folder', !fs.existsSync(w.ROOT) &&
    /Deleted .*Awaydesk\./.test(t6) && !/the note for the Hub stays/.test(t6), (fs.existsSync(w.ROOT) ? fs.readdirSync(w.ROOT).join() : '') + t6)
  fs.rmSync(w.ROOT, { recursive: true, force: true })
  check('and the carried folder is deleted', !!(await w.until(() => carried().length === 0, 10000)), carried().join(', '))
  await stop(holder)
  fs.rmSync(ext6, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  fs.rmSync(w.DATA, { recursive: true, force: true })
  }

  console.log('-- the note cannot be written --')
  setUp(300)
  fs.mkdirSync(MARKER)
  const ext7 = extension()
  const h7 = un.hook({ extensionPath: ext7, logFile: LOG, tmp: TMP })
  check('the hook carries on as before and says so', h7.result === 'handed' && /Could not leave the note for the Hub in .*uninstall\.json/.test(readLog()), readLog())
  const end7 = await finished()
  check('and the removal still finishes', !!end7 && /Result: done\./.test(readLog()) && ranLines().length === 1, readLog())
  fs.rmSync(w.ROOT, { recursive: true, force: true })
  await w.until(() => carried().length === 0, 10000)
  fs.rmSync(ext7, { recursive: true, force: true })

  console.log('-- the program to do the removal cannot be started --')
  setUp(300)
  const ext8 = extension()
  const h8 = un.hook({ extensionPath: ext8, logFile: LOG, tmp: TMP, program: path.join(w.WORLD, 'no such program.exe') })
  check('the hook does not say it handed over, and says the note stays for the Hub', h8.result === 'failed' && !/Handed the removal/.test(readLog()) &&
    /Could not start the program to do the removal/.test(readLog()) && /The note for the Hub stays/.test(readLog()) && /Result: failed\./.test(readLog()), readLog())
  check('the note is there and the carried folder is deleted', !!note() && carried().length === 0 && ranLines().length === 0, carried().join(', '))
  fs.rmSync(w.ROOT, { recursive: true, force: true })
  fs.rmSync(ext8, { recursive: true, force: true })

  console.log('-- Awaydesk in a folder no script knows (a portable VS Code), recorded in the list --')
  const FLOG = path.join(TMP, un.LOG)
  const flog = () => { try { return fs.readFileSync(FLOG, 'utf8') } catch { return '' } }
  const COPY = path.join(w.ROOT, '0.1.0')
  const launch = () => cp.spawnSync(w.nodeIn(COPY), [path.join(COPY, 'hub', 'src', 'launch.js')], { cwd: path.join(COPY, 'hub'), windowsHide: true, timeout: 30000 })
  setUp(10)
  fs.mkdirSync(path.dirname(w.nodeIn(COPY)), { recursive: true })
  fs.copyFileSync(process.execPath, w.nodeIn(COPY))
  const unknown = path.join(w.WORLD, 'Portable Code', 'data', 'extensions', 'clumsyboss.awaydesk-0.1.99-win32-x64')
  fs.mkdirSync(unknown, { recursive: true })
  fs.writeFileSync(path.join(unknown, 'package.json'), '{}')
  check('(recorded, as the extension does when it starts there)', editors.record(w.ROOT, unknown) === true)
  const ext11 = extension()
  const h11 = un.hook({ extensionPath: ext11, logFile: LOG, tmp: TMP })
  check('the uninstall from another editor keeps everything: nothing removed, nothing handed over, no note', h11.result === 'kept' && !h11.dir && ranLines().length === 0 &&
    fs.existsSync(path.join(w.ROOT, 'current.json')) && fs.existsSync(COPY) && fs.existsSync(path.join(w.ROOT, 'editors.json')) && !fs.existsSync(MARKER) &&
    /still installed in another editor \(.*Portable Code/.test(readLog()), readLog())
  for (const f of ['launch.js', 'uninstall-finish.js']) fs.copyFileSync(path.join(w.BUNDLE, 'hub', 'src', f), path.join(COPY, 'hub', 'src', f))
  fs.writeFileSync(MARKER, JSON.stringify({ at: new Date().toISOString(), extension: ext11 }))
  fs.rmSync(FLOG, { force: true })
  launch()
  check('and so does the Hub at its next start: nothing removed, the note deleted', !fs.existsSync(MARKER) && fs.existsSync(COPY) && ranLines().length === 0 &&
    /installed again \(.*Portable Code.*\), so nothing was removed and the note was deleted/.test(flog()), flog())
  fs.rmSync(ext11, { recursive: true, force: true })
  fs.writeFileSync(path.join(path.dirname(unknown), '.obsolete'), JSON.stringify({ [path.basename(unknown)]: true }))

  console.log('-- a removal that ends partly, cut off before the start at sign-in went --')
  setUp(10)
  modalHub(path.join(COPY, 'hub'), 'cut')
  const ext9 = extension()
  const h9 = un.hook({ extensionPath: ext9, logFile: LOG, tmp: TMP })
  check('(handed over: the folder only recorded in the list is marked for removal by its editor)', h9.result === 'handed', readLog())
  const end9 = await finished()
  const t9 = readLog()
  check('the result is partly, and the note, the list and the copy the start at sign-in runs stay', !!end9 && /Result: partly\./.test(t9) &&
    fs.readdirSync(w.ROOT).sort().join() === '0.1.0,editors.json,uninstall.json' && /the note for the Hub stays, with the copy its start at sign-in runs/.test(t9),
    fs.readdirSync(w.ROOT).join() + ' ' + t9)
  await w.until(() => carried().length === 0, 10000)
  fs.rmSync(FLOG, { force: true })
  launch()
  const f1 = await w.until(() => /Result: \w+\./.test(flog()), 30000)
  await w.sleep(2000)
  check('the next start tries again; ended partly once more, it keeps the note and its copy and says so, once', !!f1 && /Result: partly\./.test(flog()) &&
    (flog().match(/found that Awaydesk's uninstall was not finished/g) || []).length === 1 && /the note and this copy stay: the start at sign-in still runs this copy/.test(flog()) &&
    fs.existsSync(MARKER) && fs.existsSync(COPY), flog())
  modalHub(path.join(COPY, 'hub'), 'ok')
  fs.rmSync(FLOG, { force: true })
  launch()
  const f2 = await w.until(() => /Result: \w+\./.test(flog()), 30000)
  check('the start after that finishes it: done, and everything of Awaydesk\'s is gone, the note and the list last', !!f2 && /Result: done\./.test(flog()) &&
    !!(await w.until(() => !fs.existsSync(w.ROOT), 10000)), flog() + (fs.existsSync(w.ROOT) ? fs.readdirSync(w.ROOT).join() : ''))
  fs.rmSync(ext9, { recursive: true, force: true })

  console.log('-- a removal that ends partly after the start at sign-in went --')
  setUp(10)
  modalHub(path.join(COPY, 'hub'), 'hooks-fail')
  const ext10 = extension()
  un.hook({ extensionPath: ext10, logFile: LOG, tmp: TMP })
  const end10 = await finished()
  const t10 = readLog()
  check('the copy goes (nothing would start it again), and so do the note and the list, which nothing could read', !!end10 && /Result: partly\./.test(t10) && !fs.existsSync(w.ROOT) &&
    !/the note for the Hub stays/.test(t10), (fs.existsSync(w.ROOT) ? fs.readdirSync(w.ROOT).join() : '') + ' ' + t10)
  fs.rmSync(w.ROOT, { recursive: true, force: true })
  await w.until(() => carried().length === 0, 10000)
  fs.rmSync(ext10, { recursive: true, force: true })

  const LNK = path.join(w.STARTUP, w.ENTRY)
  const hubCopy = (mode) => {
    setUp(10)
    fs.mkdirSync(path.dirname(w.nodeIn(COPY)), { recursive: true })
    fs.copyFileSync(process.execPath, w.nodeIn(COPY))
    modalHub(path.join(COPY, 'hub'), mode)
    for (const f of ['launch.js', 'uninstall-finish.js', 'autostart.js']) fs.copyFileSync(path.join(w.BUNDLE, 'hub', 'src', f), path.join(COPY, 'hub', 'src', f))
    fs.writeFileSync(LNK, 'a shortcut')
  }
  const stuck = () => { fs.rmSync(LNK, { recursive: true, force: true }); fs.mkdirSync(LNK); fs.writeFileSync(path.join(LNK, 'x'), 'x') }
  const freed = () => { fs.rmSync(LNK, { recursive: true, force: true }); fs.writeFileSync(LNK, 'a shortcut') }
  const results = () => (flog().match(/Result: \w+\./g) || []).length

  console.log('-- the note cannot be written and the removal is cut short: nothing may start at sign-in afterwards --')
  hubCopy('cut')
  fs.mkdirSync(MARKER)
  const ext12 = extension()
  const h12 = un.hook({ extensionPath: ext12, logFile: LOG, tmp: TMP })
  const end12 = await finished()
  const t12 = readLog()
  check('(handed over, with the note not written)', h12.result === 'handed' && /Could not leave the note for the Hub/.test(t12), t12)
  check('the removal ended partly, cut short', !!end12 && /Result: partly\./.test(t12) && ranLines().length === 1, t12)
  check('no copy of the Hub is kept to start as a normal Hub: the copy and Awaydesk\'s folder are gone', !!(await w.until(() => !fs.existsSync(w.ROOT), 10000)), fs.existsSync(w.ROOT) ? fs.readdirSync(w.ROOT).join() : '')
  check('and the start at sign-in was taken away directly, and the log says so', !fs.existsSync(LNK) && /no note for the Hub, so no copy of the Hub was kept; the start at sign-in was taken away directly: fine/.test(t12), t12)
  await w.until(() => carried().length === 0, 10000)
  fs.rmSync(ext12, { recursive: true, force: true })

  console.log('-- a removal that fails every time is tried three times, then the start at sign-in goes and nothing tries again --')
  hubCopy('cut')
  fs.writeFileSync(MARKER, JSON.stringify({ at: new Date().toISOString(), extension: 'an extension folder' }))
  fs.writeFileSync(path.join(w.ROOT, 'editors.json'), '{"folders":[]}')
  fs.rmSync(FLOG, { force: true })
  launch()
  check('try 1 (the note had no count: zero before it): partly, the note says 1, the copy and the shortcut stay', !!(await w.until(() => results() >= 1, 30000)) && /this was try 1\)/.test(flog()) &&
    note() && note().tries === 1 && fs.existsSync(COPY) && fs.existsSync(LNK) && !/not tried again/.test(flog()), flog())
  await w.sleep(1500)
  launch()
  check('try 2: partly, the note says 2, the copy and the shortcut stay', !!(await w.until(() => results() >= 2, 30000)) && /this was try 2\)/.test(flog()) && note() && note().tries === 2 &&
    fs.existsSync(COPY) && fs.existsSync(LNK) && !/not tried again/.test(flog()), flog())
  await w.sleep(1500)
  launch()
  check('try 3 fails too: the start at sign-in is taken away directly and the log says in one line that it is not tried again', !!(await w.until(() => results() >= 3, 30000)) &&
    !fs.existsSync(LNK) && (flog().match(/it is not tried again: the start at sign-in was taken away directly \(fine/g) || []).length === 1, flog())
  check('then nothing is left of Awaydesk\'s: the copy, the note and the list go (nothing starts it again)', !!(await w.until(() => !fs.existsSync(w.ROOT), 15000)), fs.existsSync(w.ROOT) ? fs.readdirSync(w.ROOT).join() : '')
  check('remove.js ran three times and not a fourth', ranLines().length === 3, ranLines().length)

  console.log('-- tries used up and the start at sign-in could not be taken away: the next start does not try again, and does not start the Hub --')
  hubCopy('cut')
  fs.writeFileSync(MARKER, JSON.stringify({ at: new Date().toISOString(), extension: 'an extension folder', tries: 3 }))
  fs.rmSync(RAN, { force: true })
  fs.rmSync(FLOG, { force: true })
  stuck()
  const finishMod = require(path.join(w.BUNDLE, 'hub', 'src', 'uninstall-finish.js'))
  const hubDir = path.join(COPY, 'hub')
  const answer = finishMod.atStart(hubDir)
  await w.sleep(1000)
  check('the Hub is not started and no removal runs (remove.js did not run, no finisher logged), the shortcut that cannot be deleted stays', answer === true && ranLines().length === 0 && flog() === '' && fs.existsSync(LNK) && note().tries === 3, flog())
  freed()
  check('once it can be deleted, the next start takes it away and says so', finishMod.atStart(hubDir) === true && !fs.existsSync(LNK) && flog().includes('could not be taken away earlier; now it is: Removed ' + w.ENTRY) && ranLines().length === 0, flog())

  console.log('-- a try that succeeds deletes the note and the list and nothing else --')
  hubCopy('ok')
  fs.writeFileSync(MARKER, JSON.stringify({ at: new Date().toISOString(), extension: 'an extension folder', tries: 2 }))
  fs.writeFileSync(path.join(w.ROOT, 'editors.json'), '{"folders":[]}')
  fs.writeFileSync(path.join(w.ROOT, 'not ours.txt'), 'someone else\'s')
  fs.rmSync(RAN, { force: true })
  fs.rmSync(FLOG, { force: true })
  launch()
  check('done on the third try: the note, the list and the copy go; what is not Awaydesk\'s stays', !!(await w.until(() => /Result: done\./.test(flog()), 30000)) && !!(await w.until(() => fs.readdirSync(w.ROOT).join() === 'not ours.txt', 15000)) &&
    !/not tried again/.test(flog()) && fs.readFileSync(path.join(w.ROOT, 'not ours.txt'), 'utf8') === 'someone else\'s', flog() + fs.readdirSync(w.ROOT).join())
  await w.until(() => !fs.existsSync(COPY), 15000)
  await w.until(() => { try { fs.rmSync(w.ROOT, { recursive: true, force: true }); return true } catch { return false } }, 30000)
  fs.rmSync(LNK, { force: true })

  console.log('-- the start at sign-in step tells the truth when the shortcut cannot be deleted --')
  const WHERE = w.MAC ? ' from LaunchAgents' : ' from the Startup folder'
  const SYSTEM = w.MAC ? 'your Mac' : 'Windows'
  const auto = require(path.join(w.BUNDLE, 'hub', 'src', 'autostart.js'))
  const off = () => cp.spawnSync(process.execPath, [path.join(w.BUNDLE, 'hub', 'src', 'autostart.js'), 'off'], { cwd: w.WORLD, encoding: 'utf8', windowsHide: true, timeout: 30000 })
  stuck()
  const bad = auto.signInStep(w.STARTUP)
  check('the step is not fine, names the file and says it still starts', bad.ok === false && bad.text.includes('Could not delete ' + w.ENTRY + WHERE + ', so Awaydesk still starts at sign-in') && fs.existsSync(LNK), JSON.stringify(bad))
  const offBad = off()
  check('"autostart off" exits with 1 and says so', offBad.status === 1 && offBad.stdout.includes('Could not delete ' + w.ENTRY + WHERE + ', so Awaydesk still starts with ' + SYSTEM + '.') && !offBad.stdout.includes('won\'t start with ' + SYSTEM + ' any more'), offBad.status + ' ' + offBad.stdout + offBad.stderr)
  const p12 = require('../lib/places').places({ env: process.env })
  fs.mkdirSync(ext12 + '-kit', { recursive: true })
  for (const f of un.KIT) fs.copyFileSync(path.join(w.BUNDLE, 'hub', 'src', f), path.join(ext12 + '-kit', f))
  const ess2 = await un.essentials(ext12 + '-kit', p12)
  const si = ess2.find((s) => s.step === 'sign-in')
  check('the uninstall script\'s own essential step reads it too', !!si && si.ok === false && si.text.includes('Could not delete ' + w.ENTRY), JSON.stringify(si))
  freed()
  const good = auto.signInStep(w.STARTUP)
  check('when it can be deleted the sentence is the one it always was', good.ok === true && good.changed === true && good.text === 'Removed ' + w.ENTRY + WHERE + '.' && !fs.existsSync(LNK), JSON.stringify(good))
  const none = auto.signInStep(w.STARTUP)
  const offOk = off()
  check('and with nothing there it is fine, with its old sentences, exit code 0', none.ok === true && none.text === 'It was not set to start at sign-in.' && offOk.status === 0 && offOk.stdout.includes('It wasn\'t set to start with ' + SYSTEM + '.'), offOk.stdout + offOk.stderr)
  fs.rmSync(ext12 + '-kit', { recursive: true, force: true })

  console.log('-- the lock --')
  const lock = path.join(w.WORLD, 'test.lock')
  check('taken when free, with the folder the removal works from', un.takeLock(lock, 'C:\\some folder') === true && un.readLock(lock).dir === 'C:\\some folder')
  const mine = JSON.parse(fs.readFileSync(lock, 'utf8'))
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }))
  check('not taken while a running program holds it', un.takeLock(lock) === false)
  fs.writeFileSync(lock, JSON.stringify({ pid: 999999999, at: Date.now() }))
  check('taken over from a program that has ended', un.takeLock(lock) === true && JSON.parse(fs.readFileSync(lock, 'utf8')).pid === mine.pid)
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() - 16 * 60 * 1000 }))
  check('taken over when older than 15 minutes', un.takeLock(lock) === true)
  fs.rmSync(lock, { force: true })

  console.log('-- nothing of the earlier way of starting the removal is left --')
  const code = fs.readFileSync(path.join(SRC, 'scripts', 'uninstall.js'), 'utf8')
  check('no PowerShell, WMI or hand-over file in the script', !/powershell|wmi|Invoke-CimMethod|Win32_Process|handover\.json|EncodedCommand/i.test(code))
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
