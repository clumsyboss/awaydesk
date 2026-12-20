const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const TMP = path.join(w.WORLD, 'tmp')
fs.mkdirSync(TMP, { recursive: true })
process.env.TEMP = TMP
process.env.TMP = TMP
const fake = require('./fake-vscode')
const un = require('../scripts/uninstall')
const { places } = require('../lib/places')
const { check } = w

const LOG = path.join(TMP, 'awaydesk-uninstall.log')
const LOCK = path.join(TMP, 'awaydesk-uninstall.lock')
const MARKER = path.join(w.ROOT, 'uninstall.json')
const EXT = path.join(os.homedir(), '.vscode', 'extensions')
const readLog = () => { try { return fs.readFileSync(LOG, 'utf8') } catch { return '' } }
const hooksIn = () => { try { return fs.readFileSync(w.SETTINGS, 'utf8').includes('127.0.0.1:' + w.PORT + '/') } catch { return false } }
const all = async () => !(await w.busy()) && !hooksIn() && !w.shortcut() && !fs.existsSync(w.DATA) && !fs.existsSync(w.ROOT)
const mark = (ext) => fs.writeFileSync(MARKER, JSON.stringify({ at: new Date().toISOString(), extension: path.join(EXT, ext) }))

async function setUp() {
  const win = fake.window()
  await win.ready
  const r = await fake.setUpPc()
  win.close()
  return r.result === 'done' && !!(await w.hubStatus())
}

function signIn() {
  const sc = w.shortcut()
  if (!sc || !sc.target) return { status: null, why: 'no shortcut' }
  const r = cp.spawnSync(sc.target, [sc.args.replace(/^"|"$/g, '')], { cwd: sc.cwd, encoding: 'utf8', windowsHide: true, timeout: 60000 })
  return { status: r.status, why: r.stderr }
}

async function main() {
  check('(set up)', await setUp())
  await w.stopHub()

  console.log('-- no note: the Hub starts as usual --')
  fs.rmSync(LOG, { force: true })
  signIn()
  check('it starts, and nothing is removed or written to the uninstall log', !!(await w.until(() => w.hubStatus(), 30000)) && fs.existsSync(w.ROOT) && hooksIn() && !readLog())
  await w.stopHub()

  console.log('-- the note, and Awaydesk still in another editor --')
  mark('clumsyboss.awaydesk-0.1.0-win32-x64')
  const cursor = path.join(os.homedir(), '.cursor', 'extensions', 'clumsyboss.awaydesk-0.1.0-win32-x64')
  fs.mkdirSync(cursor, { recursive: true })
  signIn()
  check('the Hub starts as usual, the note goes and the log says why', !!(await w.until(() => w.hubStatus(), 30000)) && !fs.existsSync(MARKER) && hooksIn() &&
    /Awaydesk is installed again \(.*\.cursor.*\), so nothing was removed and the note was deleted/.test(readLog()), readLog())
  await w.stopHub()
  fs.rmSync(path.join(os.homedir(), '.cursor'), { recursive: true, force: true })

  console.log('-- the note, and Awaydesk installed again in the same editor --')
  fs.rmSync(LOG, { force: true })
  mark('clumsyboss.awaydesk-0.1.0-win32-x64')
  fs.mkdirSync(path.join(EXT, 'clumsyboss.awaydesk-0.1.0-win32-x64'), { recursive: true })
  fs.mkdirSync(path.join(EXT, 'clumsyboss.awaydesk-0.2.0-win32-x64'), { recursive: true })
  fs.writeFileSync(path.join(EXT, '.obsolete'), JSON.stringify({ 'clumsyboss.awaydesk-0.1.0-win32-x64': true }))
  signIn()
  check('the Hub starts as usual and the note goes', !!(await w.until(() => w.hubStatus(), 30000)) && !fs.existsSync(MARKER) && /installed again \(.*0\.2\.0/.test(readLog()), readLog())
  await w.stopHub()
  fs.rmSync(path.join(EXT, 'clumsyboss.awaydesk-0.2.0-win32-x64'), { recursive: true, force: true })

  console.log('-- the note while another removal is still running --')
  fs.rmSync(LOG, { force: true })
  mark('clumsyboss.awaydesk-0.1.0-win32-x64')
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: Date.now(), dir: path.join(TMP, 'awaydesk-uninstall-x') }))
  signIn()
  const stopped = await w.until(() => /Another removal is already running, so this one stops; the Hub was not started\./.test(readLog()), 30000)
  await w.sleep(1500)
  check('the Hub does not start, removes nothing and leaves the note and the lock', !!stopped && !(await w.busy()) && fs.existsSync(MARKER) && hooksIn() && !!w.shortcut() &&
    JSON.parse(fs.readFileSync(LOCK, 'utf8')).pid === process.pid, readLog())
  fs.rmSync(LOCK, { force: true })

  console.log('-- the note, and Awaydesk gone from every editor (one being removed does not count) --')
  fs.rmSync(LOG, { force: true })
  signIn()
  const end = await w.until(() => /Result: \w+\./.test(readLog()), 120000)
  const t = readLog()
  check('the Hub finishes the removal instead of starting: remove.js ran with its own Node and every step is fine', !!end && /Result: done\./.test(t) &&
    /found that Awaydesk's uninstall was not finished \(asked .* from .*clumsyboss\.awaydesk-0\.1\.0/.test(t) && /Ran the Hub's remove\.js with .*node(\.exe|\/bin\/node).*: exit code 0\./.test(t) &&
    /  hooks: fine, changed/.test(t) && /  sign-in: fine, changed/.test(t), t)
  check('the copy it ran from is deleted once it has ended, and Awaydesk\'s folder with it', !!(await w.until(() => !fs.existsSync(w.ROOT), 30000)) &&
    !!(await w.until(() => (w.MAC ? /Deleted .*, and then .* if it was empty\./ : /Asked Windows to delete .* once this program has ended \(process \d+\)\./).test(readLog()), 10000)),
    (fs.existsSync(w.ROOT) ? fs.readdirSync(w.ROOT).join(', ') : 'folder gone') + ' ' + readLog())
  check('everything is gone: the Hub, hooks, start at sign-in, data folder, the note, the lock', (await all()) && !fs.existsSync(LOCK), t)
  fs.rmSync(EXT, { recursive: true, force: true })

  console.log('-- the extension, when it starts, deletes a note --')
  check('(set up)', await setUp())
  fs.writeFileSync(MARKER, '{}')
  const win = fake.window()
  await win.ready
  win.close()
  check('the note is gone', !fs.existsSync(MARKER))

  console.log('-- the essential steps with only the few Hub files the uninstall carries, the Hub running --')
  check('(the Hub is running)', !!(await w.hubStatus()) && !!w.shortcut() && hooksIn())
  const kit = path.join(TMP, 'kit only')
  fs.mkdirSync(kit, { recursive: true })
  for (const f of un.KIT) fs.copyFileSync(path.join(w.ROOT, '0.1.0', 'hub', 'src', f), path.join(kit, f))
  const steps = await un.essentials(kit, places({ env: process.env }))
  const by = Object.fromEntries(steps.map((s) => [s.step, s]))
  check('from a folder with nothing but those files: start at sign-in off, the Hub (proving it knows the secret) stopped, its hooks out', steps.every((s) => s.ok) &&
    by['sign-in'].changed && by.stop.text === 'Stopped the Hub.' && by.hooks.changed && !(await w.busy()) && !w.shortcut() && !hooksIn(), JSON.stringify(steps))
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
