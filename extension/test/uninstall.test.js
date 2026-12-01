const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const fake = require('./fake-vscode')
const un = require('../scripts/uninstall')
const { check } = w

const LOG = path.join(w.WORLD, 'uninstall.log')
const NODE = path.join(w.ROOT, '0.1.0', 'node', 'node.exe')
const hooksIn = () => { try { return fs.readFileSync(w.SETTINGS, 'utf8').includes('127.0.0.1:' + w.PORT + '/') } catch { return false } }
const all = async () => !(await w.busy()) && !hooksIn() && !w.shortcut() && !fs.existsSync(w.DATA) && !fs.existsSync(w.ROOT)

async function setUp() {
  const win = fake.window()
  await win.ready
  const r = await fake.setUpPc()
  win.close()
  return r.result === 'done' && !!(await w.hubStatus())
}

async function main() {
  console.log('-- never set up --')
  fs.mkdirSync(w.DATA, { recursive: true })
  fs.writeFileSync(path.join(w.DATA, 'hook-secret'), 'a'.repeat(64))
  fs.writeFileSync(path.join(w.STARTUP, 'Remote CC Hub.vbs'), '\' another Hub\'s script\n')
  const a = await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('changes nothing: another Hub\'s data folder and script stay', a.result.result === 'nothing' && fs.existsSync(path.join(w.DATA, 'hook-secret')) &&
    fs.existsSync(path.join(w.STARTUP, 'Remote CC Hub.vbs')) && !fs.existsSync(w.ROOT))
  check('and writes so in its log', /Nothing was set up/.test(fs.readFileSync(LOG, 'utf8')))
  fs.rmSync(w.DATA, { recursive: true, force: true })
  fs.rmSync(path.join(w.STARTUP, 'Remote CC Hub.vbs'))

  console.log('-- set up and running --')
  check('(set up)', await setUp())
  const b = await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('remove.js runs with the carried Node and every step is fine', b.result.result === 'done' && b.result.ran.node === NODE && b.result.code === 0, JSON.stringify(b.lines))
  check('everything is gone: the Hub, hooks, start with Windows, data folder, %LOCALAPPDATA%\\Awaydesk', await all())
  const text = fs.readFileSync(LOG, 'utf8')
  check('the log says what it did, step by step', /Ran the Hub's remove\.js with .*node\.exe/.test(text) && /  hooks: fine, changed/.test(text) && /  stop: fine, changed/.test(text) &&
    /Deleted .*Awaydesk\./.test(text) && /Result: done\./.test(text))

  console.log('-- set up, the Hub not running --')
  check('(set up)', await setUp())
  await w.stopHub()
  const c = await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('everything is gone', c.result.result === 'done' && (await all()), JSON.stringify(c.lines))

  console.log('-- the copy half there --')
  check('(set up)', await setUp())
  await w.stopHub()
  fs.rmSync(NODE, { recursive: true, maxRetries: 40, retryDelay: 250 })
  const d = await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('its node.exe missing: the Node inside the extension\'s folder runs remove.js', d.result.result === 'done' && d.result.ran.node === path.join(w.BUNDLE, 'node', 'node.exe') &&
    (await all()), JSON.stringify(d.lines))
  check('(set up)', await setUp())
  await w.stopHub()
  fs.rmSync(NODE, { recursive: true, maxRetries: 40, retryDelay: 250 })
  const e = await un.removeNow({ extensionPath: path.join(w.WORLD, 'extension folder already gone'), logFile: LOG })
  check('its node.exe missing and the extension\'s folder gone: the Node running the script runs remove.js', e.result.result === 'done' &&
    e.result.ran.node === process.execPath && e.result.ran.hub === path.join(w.ROOT, '0.1.0', 'hub') && (await all()), JSON.stringify(e.lines))
  check('(set up)', await setUp())
  await w.stopHub()
  fs.rmSync(path.join(w.ROOT, '0.1.0'), { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  const f = await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('the copy gone entirely: the Hub inside the extension\'s folder runs remove.js', f.result.result === 'done' && f.result.ran.hub === path.join(w.BUNDLE, 'hub') && (await all()))
  check('(set up)', await setUp())
  await w.stopHub()
  fs.rmSync(path.join(w.ROOT, '0.1.0'), { recursive: true, force: true, maxRetries: 40, retryDelay: 250 })
  const g = await un.removeNow({ extensionPath: path.join(w.WORLD, 'gone'), logFile: LOG })
  check('no Hub left anywhere: its own folder is still deleted, and the log says why the rest could not be', g.result.result === 'no-hub' && !fs.existsSync(w.ROOT) &&
    /No copy of the Hub was left/.test(g.lines.join('\n')))
  const auto = require(path.join(w.BUNDLE, 'hub', 'src', 'autostart.js'))
  auto.removeStartup(w.STARTUP)
  require(path.join(w.BUNDLE, 'hub', 'src', 'hooks.js')).uninstall({})
  fs.rmSync(w.DATA, { recursive: true, force: true })

  console.log('-- another system --')
  check('(set up)', await setUp())
  const h = await un.removeNow({ platform: 'darwin', extensionPath: w.BUNDLE, logFile: LOG })
  check('does nothing and says why', h.result === null && /Not Windows/.test(h.lines.join('\n')) && fs.existsSync(w.ROOT) && (await w.busy()))

  console.log('-- still installed in another editor --')
  const insiders = path.join(os.homedir(), '.vscode-insiders', 'extensions')
  fs.mkdirSync(path.join(insiders, 'clumsyboss.awaydesk-0.1.0-win32-x64'), { recursive: true })
  const k = await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('Awaydesk in another editor: nothing is removed (the Hub, its data, hooks, start with Windows and copies stay)', k.result.result === 'kept' && (await w.busy()) &&
    fs.existsSync(w.DATA) && fs.existsSync(w.ROOT) && hooksIn() && !!w.shortcut(), JSON.stringify(k.lines))
  check('and the log says so', /still installed in another editor .*nothing was removed/.test(k.lines.join('\n')))
  fs.writeFileSync(path.join(insiders, '.obsolete'), JSON.stringify({ 'clumsyboss.awaydesk-0.1.0-win32-x64': true }))
  check('one that editor is removing (in its .obsolete list) does not count, nor this extension\'s own folder', un.otherInstalls(os.homedir(), w.BUNDLE).length === 0 &&
    un.otherInstalls(os.homedir(), path.join(insiders, 'clumsyboss.awaydesk-0.1.0-win32-x64')).length === 0)

  console.log('-- run as VS Code runs it --')
  const tmp = path.join(w.WORLD, 'tmp')
  fs.mkdirSync(tmp)
  const env = Object.assign({}, process.env, { TEMP: tmp, TMP: tmp })
  const tmpLog = path.join(tmp, 'awaydesk-uninstall.log')
  const t0 = Date.now()
  const r = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'uninstall.js')], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8', windowsHide: true, timeout: 200000 })
  const took = Date.now() - t0
  check('ends with exit code 0 within 4 seconds (VS Code allows 5) and writes nothing on screen (took ' + took + ' ms)', r.status === 0 && !r.stdout && took < 4000, r.status + ' ' + took + ' ms ' + r.stdout + r.stderr)
  const finished = await w.until(() => { try { return /Result: done\./.test(fs.readFileSync(tmpLog, 'utf8')) } catch { return false } }, 120000)
  check('the program it handed over to removes everything, and its log is in the temp folder', !!finished && (await all()), (() => { try { return fs.readFileSync(tmpLog, 'utf8') } catch { return 'no log' } })())
  check('and that program deletes its own folder in the temp folder at the end', !!(await w.until(() => !fs.readdirSync(tmp).some((n) => n.startsWith('awaydesk-uninstall-')), 10000)),
    fs.readdirSync(tmp).join(', '))
  const again = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'uninstall.js')], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 })
  check('run again with nothing left: exit code 0, nothing changed', again.status === 0 && /Nothing was set up/.test(fs.readFileSync(path.join(tmp, 'awaydesk-uninstall.log'), 'utf8')))

  console.log('-- a data folder from before Awaydesk --')
  fs.mkdirSync(w.DATA, { recursive: true })
  fs.writeFileSync(path.join(w.DATA, 'earlier.txt'), 'an earlier Hub\'s')
  check('(set up)', await setUp())
  check('setup leaves no Awaydesk mark in a data folder it did not make', !fs.existsSync(path.join(w.DATA, 'made-by-awaydesk')))
  const m = await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('the rest goes, but that data folder stays with what was in it', m.result.result === 'done' && !(await w.busy()) && !hooksIn() && !w.shortcut() && !fs.existsSync(w.ROOT) &&
    fs.readFileSync(path.join(w.DATA, 'earlier.txt'), 'utf8') === 'an earlier Hub\'s', JSON.stringify(m.lines))
  check('and the log says where it stayed', /Kept the data folder .*there before Awaydesk was set up/.test(m.lines.join('\n')))
  fs.rmSync(w.DATA, { recursive: true, force: true })
  check('(set up)', await setUp())
  check('a data folder setup made has the mark', fs.existsSync(path.join(w.DATA, 'made-by-awaydesk')))
  await w.stopHub()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
