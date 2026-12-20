const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const path = require('path')
const editors = require('../lib/editors')
const copy = require('../lib/copy')
const { places } = require('../lib/places')
const { check } = w

const FINISH = path.join(w.BUNDLE, 'hub', 'src', 'uninstall-finish.js')
const LIST = path.join(w.ROOT, 'editors.json')
const raw = () => { try { return JSON.parse(fs.readFileSync(LIST, 'utf8')) } catch { return null } }
const same = (a, b) => JSON.stringify(a.map((f) => f.toLowerCase()).sort()) === JSON.stringify(b.map((f) => f.toLowerCase()).sort())

function ext(dir) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"awaydesk","publisher":"clumsyboss"}')
  return dir
}

async function main() {
  const portable = ext(path.join(w.WORLD, 'Portable Code', 'data', 'extensions', 'clumsyboss.awaydesk-0.1.0-win32-x64'))
  const custom = ext(path.join(w.WORLD, 'my extensions', 'clumsyboss.awaydesk-0.1.0-win32-x64'))

  console.log('-- recording --')
  check('with no Awaydesk folder yet, nothing is written and the folder is not made', editors.record(w.ROOT, portable) === false && !fs.existsSync(w.ROOT))
  fs.mkdirSync(w.ROOT, { recursive: true })
  const other = path.join(w.WORLD, 'some.other-extension')
  fs.mkdirSync(other, { recursive: true })
  fs.writeFileSync(path.join(other, 'package.json'), '{}')
  const bare = path.join(w.WORLD, 'bare', 'clumsyboss.awaydesk-0.1.0')
  fs.mkdirSync(bare, { recursive: true })
  check('a folder that is not Awaydesk\'s (another name, or no package.json) is never written', editors.record(w.ROOT, other) === false && editors.record(w.ROOT, bare) === false && !fs.existsSync(LIST))
  check('its own folder is added', editors.record(w.ROOT, portable) === true && same(raw().folders, [portable]), JSON.stringify(raw()))
  check('once: a second start adds nothing', editors.record(w.ROOT, portable) === true && raw().folders.length === 1)
  check('another editor\'s folder is added beside it', editors.record(w.ROOT, custom) === true && same(raw().folders, [portable, custom]))
  check('nothing is left of the file being written', fs.readdirSync(w.ROOT).join() === 'editors.json', fs.readdirSync(w.ROOT).join())

  console.log('-- damaged, older or newer lists --')
  fs.writeFileSync(LIST, '{"folders": [')
  check('a damaged list counts as empty', editors.listed(w.ROOT).length === 0)
  check('and is written whole again', editors.record(w.ROOT, portable) === true && same(raw().folders, [portable]))
  fs.writeFileSync(LIST, JSON.stringify({ folders: [portable, 'relative\\clumsyboss.awaydesk-0.1.0', 42, null, process.env.SystemRoot || 'C:\\Windows', other, bare,
    path.join(w.WORLD, 'gone', 'clumsyboss.awaydesk-0.0.9')], later: { kept: true } }))
  check('only Awaydesk\'s folders that are there count; anything else in it is never taken for one', same(editors.listed(w.ROOT), [portable]), JSON.stringify(editors.listed(w.ROOT)))
  editors.record(w.ROOT, custom)
  check('writing drops those and keeps what a newer version added', same(raw().folders, [portable, custom]) && raw().later && raw().later.kept === true, JSON.stringify(raw()))
  fs.writeFileSync(LIST, '[1, 2]')
  check('a list of another shape counts as empty', editors.listed(w.ROOT).length === 0)
  fs.writeFileSync(LIST, JSON.stringify({ folders: [portable, custom] }))

  console.log('-- an update renames the folder --')
  const updated = ext(path.join(path.dirname(portable), 'clumsyboss.awaydesk-0.2.0-win32-x64'))
  fs.writeFileSync(path.join(path.dirname(portable), '.obsolete'), JSON.stringify({ 'clumsyboss.awaydesk-0.1.0-win32-x64': true }))
  check('the old folder, marked for removal by its editor, does not count as installed', !editors.otherInstalls(w.WORLD, w.ROOT, null).some((f) => f.toLowerCase() === portable.toLowerCase()))
  fs.rmSync(portable, { recursive: true, force: true })
  check('once it is deleted it drops out of the list by itself', same(editors.listed(w.ROOT), [custom]))
  check('and the new one is added at its next start', editors.record(w.ROOT, updated) === true && same(raw().folders, [custom, updated]), JSON.stringify(raw()))

  console.log('-- two editors starting at the same moment --')
  const many = []
  for (let i = 0; i < 6; i++) many.push(ext(path.join(w.WORLD, 'editor ' + i, 'extensions', 'clumsyboss.awaydesk-0.1.0')))
  const go = path.join(w.WORLD, 'go')
  const code = (f) => 'const fs = require("fs"); const e = require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'editors.js')) + '); ' +
    'const t = setInterval(async () => { if (!fs.existsSync(' + JSON.stringify(go) + ')) return; clearInterval(t); let r; ' +
    'for (let i = 0; i < 300 && r !== "listed"; i++) { r = e.tryRecord(' + JSON.stringify(w.ROOT) + ', ' + JSON.stringify(f) + '); if (r !== "listed") await new Promise((x) => setTimeout(x, 5 + Math.random() * 40)) } ' +
    'process.stdout.write(String(r === "listed")) }, 5)'
  const runs = many.map((f) => new Promise((resolve) => {
    const c = cp.spawn(process.execPath, ['-e', code(f)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.on('exit', () => resolve(out))
  }))
  await w.sleep(800)
  fs.writeFileSync(go, '')
  const said = await Promise.all(runs)
  check('six windows writing at once: each says its folder is in, and all six are', said.every((s) => s === 'true') && many.every((f) => editors.listed(w.ROOT).some((g) => g.toLowerCase() === f.toLowerCase())),
    said.join() + ' ' + JSON.stringify(raw()))
  check('no file being written is left behind', fs.readdirSync(w.ROOT).join() === 'editors.json', fs.readdirSync(w.ROOT).join())
  check('a file being written is one of Awaydesk\'s names, so a removal deletes it', copy.OURS.test('editors.json.1234-a1b2c3.tmp') && copy.OURS.test('editors.json.lock') && copy.OURS.test('editors.json'))

  console.log('-- still installed somewhere --')
  const vscode = ext(path.join(w.WORLD, '.vscode', 'extensions', 'clumsyboss.awaydesk-0.1.0-win32-x64'))
  const all = editors.otherInstalls(w.WORLD, w.ROOT, null)
  check('a known editor and every folder of the list count', same(all, [vscode, custom, updated].concat(many)), JSON.stringify(all))
  check('not the folder being removed', !editors.otherInstalls(w.WORLD, w.ROOT, custom).some((f) => f.toLowerCase() === custom.toLowerCase()))
  fs.writeFileSync(path.join(path.dirname(custom), '.obsolete'), JSON.stringify({ [path.basename(custom)]: true }))
  check('not a folder of the list its editor is removing', !editors.otherInstalls(w.WORLD, w.ROOT, null).some((f) => f.toLowerCase() === custom.toLowerCase()))
  check('the list is not read when no folder is given (the known editors only)', same(editors.otherInstalls(w.WORLD, null, null), [vscode]))

  console.log('-- the Hub has the same rule --')
  const finish = require(FINISH)
  check('the same known editors', JSON.stringify(finish.EDITORS) === JSON.stringify(editors.EDITORS), JSON.stringify(finish.EDITORS))
  check('the same folder name, list name and note name', finish.NAME.source === editors.NAME.source && finish.NAME.flags === editors.NAME.flags && finish.LIST === editors.LIST &&
    finish.MARKER === path.basename(places({ env: process.env }).marker))
  check('the same names of Awaydesk\'s in its folder', finish.OURS.source === copy.OURS.source, finish.OURS.source)
  for (const self of [null, vscode, custom, updated, many[0]]) {
    const a = editors.otherInstalls(w.WORLD, w.ROOT, self)
    const b = finish.otherInstalls(w.WORLD, w.ROOT, self)
    check('the same answer' + (self ? ' without ' + path.relative(w.WORLD, self) : ''), same(a, b), JSON.stringify([a, b]))
  }
  fs.writeFileSync(LIST, '{"folders": 7}')
  check('and the same answer with a damaged list', same(editors.otherInstalls(w.WORLD, w.ROOT, null), finish.otherInstalls(w.WORLD, w.ROOT, null)))

  console.log('-- the extension records its own folder when it starts --')
  const fake = require('./fake-vscode')
  const mine = ext(path.join(w.WORLD, 'Some Editor', 'extensions', 'clumsyboss.awaydesk-0.3.0-win32-x64'))
  fs.writeFileSync(LIST, '{}')
  const win = fake.window({ bundle: mine })
  await win.ready
  win.close()
  check('its folder is in the list', editors.listed(w.ROOT).some((f) => f.toLowerCase() === mine.toLowerCase()), JSON.stringify(raw()))
  fs.rmSync(w.ROOT, { recursive: true, force: true })
  const win2 = fake.window({ bundle: mine })
  await win2.ready
  win2.close()
  check('with no Awaydesk folder (never set up, or removed) it makes none', !fs.existsSync(w.ROOT))

  console.log('-- the list cannot be written: the extension host is never kept waiting --')
  fs.rmSync(w.ROOT, { recursive: true, force: true })
  fs.mkdirSync(w.ROOT, { recursive: true })
  const blocked = ext(path.join(w.WORLD, 'Blocked', 'extensions', 'clumsyboss.awaydesk-0.4.0-win32-x64'))
  fs.mkdirSync(LIST)
  let t0 = Date.now()
  const failedTry = editors.tryRecord(w.ROOT, blocked)
  const failedMs = Date.now() - t0
  check('a try that cannot write says so and returns at once (took ' + failedMs + ' ms)', failedTry === 'failed' && failedMs < 250 && editors.record(w.ROOT, blocked) === false, failedTry)
  check('nothing it made is left behind', fs.readdirSync(w.ROOT).join() === 'editors.json', fs.readdirSync(w.ROOT).join())
  const tick = editors.recorder(w.ROOT, blocked)
  t0 = Date.now()
  const first = tick()
  const tickMs = Date.now() - t0
  check('what the extension calls returns at once too (took ' + tickMs + ' ms)', first === false && tickMs < 250)
  fs.rmSync(LIST, { recursive: true, force: true })
  check('after that failure it tries no more in this session, even when the file could be written now', tick() === false && !fs.existsSync(LIST))
  check('at the next start of the extension it tries again, and the list has the folder', editors.recorder(w.ROOT, blocked)() === true && same(editors.listed(w.ROOT), [blocked]), JSON.stringify(raw()))
  fs.rmSync(LIST, { force: true })
  fs.writeFileSync(LIST + '.lock', '4242')
  const tick2 = editors.recorder(w.ROOT, blocked)
  check('another window holding the lock is not a failure: nothing is written, and it returns at once', tick2() === false && !fs.existsSync(LIST))
  fs.rmSync(LIST + '.lock', { force: true })
  check('and once the lock is free the next call writes it', tick2() === true && same(editors.listed(w.ROOT), [blocked]))
  check('the module does not wait or loop on the editor\'s thread', !/Atomics\.wait|setTimeout|for \(let i = 0; i < 40/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'editors.js'), 'utf8')))

  console.log('-- the copy the Hub ran from, deleted after it ended, on folders with awkward names --')
  check('nothing is asked for a folder on a network share, a folder of another name or a copy not named as a version', finish.deleteAfterExit('\\\\server\\share\\Awaydesk', '1.2.3') === null &&
    finish.deleteAfterExit(path.join(w.WORLD, 'Other'), '1.2.3') === null && finish.deleteAfterExit(w.ROOT, '..') === null && finish.deleteAfterExit(w.ROOT, '1.2.3 & del x') === null)
  const names = ['plain', 'pct %i and %%i x', 'O\'Brien & (x) %PATH% ^caret', 'bang !USERNAME! semi;comma, é ü 日本', 'a=b + two  spaces']
  for (const [i, name] of names.entries()) {
    const root = path.join(w.WORLD, 'awkward', name, 'Awaydesk')
    const own = path.join(root, '1.2.' + i)
    fs.mkdirSync(path.join(own, 'node'), { recursive: true })
    fs.writeFileSync(path.join(own, 'node', 'node.exe'), 'a stand-in')
    const keepOther = i === 0
    if (keepOther) fs.writeFileSync(path.join(root, 'not ours.txt'), 'someone else\'s')
    const decoy = path.join(root, '..', '1.2.' + i)
    fs.mkdirSync(decoy, { recursive: true })
    const asker = cp.spawn(process.execPath, ['-e', 'const pid = require(' + JSON.stringify(FINISH) + ').deleteAfterExit(' + JSON.stringify(root) + ', ' + JSON.stringify('1.2.' + i) + '); ' +
      'process.stdout.write(String(pid)); setTimeout(() => {}, 1500)'], { cwd: own, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let pid = ''
    asker.stdout.on('data', (d) => { pid += d })
    await w.sleep(700)
    const waiting = fs.existsSync(own)
    await new Promise((r) => asker.on('exit', r))
    const gone = await w.until(() => !fs.existsSync(own), 15000)
    await w.sleep(300)
    check(JSON.stringify(name) + (w.MAC ? ': the copy goes' : ': the copy stays while the program runs, and goes once it has ended') + (keepOther ? '; the folder stays for what is not ours' : ', and the folder with it'),
      /^\d+$/.test(pid) && (w.MAC || waiting) && !!gone && (keepOther ? fs.existsSync(path.join(root, 'not ours.txt')) : !fs.existsSync(root)) && fs.existsSync(decoy),
      pid + ' ' + waiting + ' ' + (fs.existsSync(root) ? fs.readdirSync(root).join(', ') : 'no folder'))
    const left = await w.until(() => !w.alive(Number(pid)), 10000)
    check(JSON.stringify(name) + ': and nothing is left running', !!left)
  }
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
