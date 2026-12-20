const w = require('./world')
const fs = require('fs')
const os = require('os')
const path = require('path')
const fake = require('./fake-vscode')
const pkg = require('../package.json')
const { places, nodeParts } = require('../lib/places')
const copy = require('../lib/copy')
const summary = require('../lib/summary')
const { check } = w

async function main() {
  for (const system of ['linux', 'freebsd']) {
    console.log('-- ' + system + ' --')
    fake.shared.clear()
    fake.clear()
    const w1 = fake.window({ platform: system })
    await w1.ready
    check('says once that Awaydesk is for Windows and macOS only for now', fake.said(/^Awaydesk is for Windows and macOS only for now\. On this computer it does nothing\.$/).length === 1 &&
      fake.messages.length === 1)
    check('no status bar item, no setup offered', fake.bars.length === 0 && fake.said(/Set it up/).length === 0)
    w1.close()
    fake.clear()
    const w2 = fake.window({ platform: system })
    await w2.ready
    check('a second window says nothing', fake.messages.length === 0)
    const own = pkg.contributes.commands.filter((c) => !/^awaydesk\.remote/.test(c.command))
    for (const c of own) await fake.commands[c.command]()
    check('every command answers with the same sentence and does nothing', fake.said(/^Awaydesk is for Windows and macOS only for now/).length === own.length)
    const hello = await fake.vscode.commands.executeCommand('awaydesk.remoteAccess', { v: 1, op: 'hello' })
    check('the hidden command still answers hello, with platform "other"', hello && hello.v === 1 && hello.platform === 'other' && hello.version === '0.1.0', JSON.stringify(hello))
    check('nothing on the PC: no copy, no hooks, no Startup entry, no Hub, no data folder', !fs.existsSync(w.ROOT) && !fs.existsSync(w.SETTINGS) &&
      fs.readdirSync(w.STARTUP).length === 0 && !(await w.busy()) && !fs.existsSync(w.DATA))
    w2.close()
  }

  console.log('-- macOS: the places --')
  const home = os.homedir()
  const mac = places({ env: {}, home, platform: 'darwin', version: '0.2.1', extensionPath: path.join(home, 'ext') })
  const macRoot = path.join(home, 'Library', 'Application Support', 'Awaydesk')
  check('the copies live in ~/Library/Application Support/Awaydesk, never in LOCALAPPDATA', mac.root === macRoot &&
    places({ env: { LOCALAPPDATA: path.join(home, 'x') }, home, platform: 'darwin' }).root === macRoot, mac.root)
  check('the carried Node is node/bin/node, in a copy and in the extension', mac.nodeOf('0.2.1') === path.join(macRoot, '0.2.1', 'node', 'bin', 'node') &&
    mac.bundle.node === path.join(home, 'ext', 'node', 'bin', 'node') && nodeParts('darwin').join('/') === 'node/bin/node', mac.nodeOf('0.2.1'))
  check('the record, the lock and the note for the Hub are in that folder too', mac.current === path.join(macRoot, 'current.json') && mac.lock === path.join(macRoot, '.lock') &&
    mac.marker === path.join(macRoot, 'uninstall.json'))
  check('the Hub\'s data folder is ~/.claude-hub, as on Windows', mac.data === path.join(home, '.claude-hub'))
  const win = places({ env: { LOCALAPPDATA: 'C:\\L' }, home: 'C:\\Users\\x', platform: 'win32' })
  check('Windows is unchanged: %LOCALAPPDATA%\\Awaydesk and node\\node.exe', win.root === path.join('C:\\L', 'Awaydesk') && win.nodeOf('1.0.0') === path.join('C:\\L', 'Awaydesk', '1.0.0', 'node', 'node.exe') &&
    nodeParts('win32').join('/') === 'node/node.exe')
  const { startupFolder } = require('../lib/remove')
  check('the start at login is looked for in ~/Library/LaunchAgents on a Mac, in the Startup folder on Windows',
    startupFolder(mac) === path.join(home, 'Library', 'LaunchAgents') && /Microsoft[\\/]Windows[\\/]Start Menu[\\/]Programs[\\/]Startup$/.test(startupFolder(places({ platform: 'win32' }))))

  console.log('-- macOS: the carried Node can run after it is copied --')
  const from = fs.mkdtempSync(path.join(w.WORLD, 'macbundle-'))
  fs.mkdirSync(path.join(from, 'node', 'bin'), { recursive: true })
  fs.mkdirSync(path.join(from, 'hub', 'src'), { recursive: true })
  fs.writeFileSync(path.join(from, 'node', 'bin', 'node'), '#!/bin/sh\necho node\n', { mode: 0o644 })
  fs.writeFileSync(path.join(from, 'hub', 'src', 'server.js'), '// the Hub\n')
  const manifest = await copy.makeManifest(from)
  check('the list names node/bin/node as the copy\'s program', copy.programs(manifest).join() === 'node/bin/node', JSON.stringify(Object.keys(manifest.files)))
  const to = path.join(w.WORLD, 'maccopy', '0.2.1')
  const r = await copy.install({ from, to, manifest })
  if (process.platform === 'win32') check('(on Windows there is no mark to set: the copy is made and checks out)', r.copied && (await copy.checkCopy(to, manifest)).ok)
  else {
    check('the copy\'s node/bin/node may run (mode 755) though the bundle\'s may not', r.copied && (fs.statSync(path.join(to, 'node', 'bin', 'node')).mode & 0o777) === 0o755,
      (fs.statSync(path.join(to, 'node', 'bin', 'node')).mode & 0o777).toString(8))
    fs.chmodSync(path.join(to, 'node', 'bin', 'node'), 0o644)
    const again = await copy.install({ from, to, manifest })
    check('a whole copy whose Node lost the mark gets it back, without copying again', !again.copied && (fs.statSync(path.join(to, 'node', 'bin', 'node')).mode & 0o111) === 0o111)
  }
  check('runnable() never throws: a missing file is not runnable', copy.runnable(path.join(w.WORLD, 'nope'), 'darwin') === false && copy.runnable('whatever', 'win32') === true)

  console.log('-- macOS: what the person reads --')
  const lines = (platform) => summary.lines({ setUp: true, record: { version: '0.2.1', hub: 'h', startWithWindows: true }, probe: { state: 'none' }, data: 'd', platform }).join('\n')
  check('Show status says "Starts when you log in to this Mac" on a Mac, "Starts with Windows" on Windows', /Starts when you log in to this Mac: yes/.test(lines('darwin')) &&
    !/Windows/.test(lines('darwin')) && /Starts with Windows: yes/.test(lines('win32')))

  console.log('-- macOS: a window --')
  fake.shared.clear()
  fake.clear()
  const m = fake.window({ platform: 'darwin' })
  await m.ready
  check('no "Windows only" message on a Mac', fake.said(/only for now/).length === 0, JSON.stringify(fake.messages))
  const p = m.ext._test.places()
  check('the extension uses the Mac\'s folders', p && p.root === macRoot && p.nodeOf('0.1.0') === path.join(macRoot, '0.1.0', 'node', 'bin', 'node'), p && p.root)
  const helloMac = await fake.vscode.commands.executeCommand('awaydesk.remoteAccess', { v: 1, op: 'hello' })
  check('the hidden command answers hello with platform "mac"', helloMac && helloMac.platform === 'mac', JSON.stringify(helloMac))
  const st = await fake.vscode.commands.executeCommand('awaydesk.remoteAccess', { v: 1, op: 'state' })
  check('its state says platform "mac" and stage new (nothing set up)', st && st.state && st.state.platform === 'mac' && st.state.stage === 'new', JSON.stringify(st).slice(0, 200))
  check('nothing is set up by opening a window: no copy, no hooks, no Hub', !fs.existsSync(macRoot) && !fs.existsSync(w.SETTINGS) && !(await w.busy()))

  console.log('-- macOS: a Switcher too old to know the Mac --')
  const SWITCHER = 'clumsyboss.account-switcher-claude-code'
  const opens = []
  const sw = fake.vscode.commands.registerCommand('claudeswitcher.remoteAccess', async (req) => { if (req && req.op === 'open') opens.push(req); return { v: 1, opened: true } })
  fake.install({ id: SWITCHER, packageJSON: { version: '1.6.1' }, activate: async () => {} })
  const installs = []
  const inst = fake.vscode.commands.registerCommand('workbench.extensions.installExtension', async (id) => { installs.push(id) })
  fake.clear()
  fake.answer(/too old/, 'Update the Switcher')
  const r1 = await fake.commands['awaydesk.pair']()
  await m.ext._test.prompt()
  check('Remote access with Switcher 1.6.1 on a Mac: "too old" and the update, not its pop-up', r1.result === 'too-old' && opens.length === 0 &&
    fake.said(/too old/).length === 1 && installs.join() === SWITCHER, JSON.stringify({ r1, opens, installs, messages: fake.messages }))
  fake.uninstall(SWITCHER)
  fake.install({ id: SWITCHER, packageJSON: { version: '1.7.0' }, activate: async () => {} })
  fake.clear()
  const r2 = await fake.commands['awaydesk.pair']()
  check('a Switcher that knows the Mac: its pop-up opens', r2.result === 'opened' && opens.length === 1 && fake.said(/too old/).length === 0, JSON.stringify({ r2, opens }))
  fake.uninstall(SWITCHER)
  m.ext._test.setPlatform('win32')
  fake.install({ id: SWITCHER, packageJSON: { version: '1.6.1' }, activate: async () => {} })
  const r3 = await fake.commands['awaydesk.pair']()
  check('on Windows Switcher 1.6.1 is not old: its pop-up opens', r3.result === 'opened' && opens.length === 2, JSON.stringify({ r3, opens }))
  m.ext._test.setPlatform('darwin')
  fake.uninstall(SWITCHER)
  sw.dispose()
  inst.dispose()
  m.close()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
