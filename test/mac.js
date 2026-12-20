const fs = require('fs')
const os = require('os')
const path = require('path')
const { check, finish } = require('./pipe-helpers')
const { inTemp } = require('./in-temp')

if (!inTemp(os.homedir())) { console.log('run this from test/run.js, with a throwaway home folder'); process.exit(1) }

const procs = require('../src/procs')
const { macPath } = require('../src/actions')
const { macGit, MAC_GIT_REAL } = require('../src/gitrun')
const { macBrowsers } = require('../src/snapshot')

async function main() {
  console.log('processes from ps')
  {
    const zone = process.env.TZ
    process.env.TZ = 'Asia/Tokyo'
    const t = procs.parseLstart('Tue Dec  9 10:11:12 2026')
    const epoch = procs.parseLstart('Thu Jan  1 00:00:01 1970')
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone
    const d = new Date(t)
    check('lstart is read as UTC, to the second, in any zone', epoch === 1000 && d.getUTCFullYear() === 2026 && d.getUTCMonth() === 11 && d.getUTCDate() === 9 && d.getUTCHours() === 10 && d.getUTCMinutes() === 11 && d.getUTCSeconds() === 12)
    check('anything else is not a time', procs.parseLstart('9 Dec 2026') === null && procs.parseLstart('') === null && procs.parseLstart('Tue Foo  9 10:11:12 2026') === null)
    const snap = procs.parsePs('  12   1 Tue Dec  9 10:11:12 2026 /usr/local/bin/node /a b/c.js --x\n  13  12 Tue Dec  9 10:11:13 2026 npm\nnonsense\n')
    check('ps rows: id, parent, start, command line and program name', snap.size === 2 && snap.get(12).ppid === 1 && snap.get(12).cmd === '/usr/local/bin/node /a b/c.js --x' &&
      snap.get(12).name === 'node' && snap.get(13).name === 'npm' && snap.get(13).start - snap.get(12).start === 1000)
    const calls = []
    const run = async (file, args, o) => { calls.push({ file, args, o }); return '  77   1 Tue Dec  9 10:11:12 2026 /x/node /hub/src/server.js --background\n' }
    const info = await procs.processInfo(77, run)
    check('one process: its start time as text and its program', info && info.start === String(procs.parseLstart('Tue Dec  9 10:11:12 2026')) && info.name === 'node' &&
      calls[0].file === '/bin/ps' && calls[0].args.join(' ') === '-ww -o pid=,ppid=,lstart=,command= -p 77' && calls[0].o.env.LC_ALL === 'C' && calls[0].o.env.TZ === 'UTC0')
    const all = []
    await procs.snapshot(async (file, args, o) => { all.push({ args, o }); return '' })
    check('every process: with its group, in the C locale and in UTC', all[0].args.join(' ') === '-axww -o pid=,ppid=,pgid=,lstart=,command=' && all[0].o.env.LC_ALL === 'C' && all[0].o.env.TZ === 'UTC0')
    const g = procs.parsePs('  12   1   12 Tue Dec  9 10:11:12 2026 node npm-cli.js\n  13  12 12 Tue Dec  9 10:11:13 2026 vite\n')
    check('ps rows with a group: the group read, the start and command as before', g.get(12).pgid === 12 && g.get(13).pgid === 12 && g.get(13).ppid === 12 && g.get(13).cmd === 'vite' && snap.get(12).pgid === null)
    check('a process that isn\'t there: null', await procs.processInfo(78, run) === null && await procs.processInfo(-1, run) === null &&
      await procs.processInfo(5, async () => { throw new Error('exit 1') }) === null)
  }

  console.log('stopping a script and what it started')
  {
    const T0 = 'Tue Dec  9 10:00:00 2026'
    const ms = procs.parseLstart(T0)
    let rows = [
      '  100   1 Tue Dec  9 10:00:00 2026 node npm-cli.js run dev',
      '  101 100 Tue Dec  9 10:00:01 2026 sh -c vite',
      '  102 100 Tue Dec  9 10:00:02 2026 node esbuild',
      '  103 101 Tue Dec  9 10:00:03 2026 node vite',
      '  104 100 Tue Dec  9 09:00:00 2026 other',
      '  200   1 Tue Dec  9 10:00:00 2026 something else',
    ]
    const run = async () => rows.join('\n') + '\n'
    const killed = []
    const deps = { run, kill: (id, sig) => { killed.push(id + ':' + sig) }, sleep: async () => {} }
    const list = await procs.killTree(100, { start: String(ms), list: true }, deps)
    check('list: the run\'s own root, and only what it started after it started', list.root === true && JSON.stringify(list.left.map((x) => x.pid).sort()) === '[101,102,103]' && killed.length === 0)
    const r = await procs.killTree(100, { start: String(ms), strict: true }, deps)
    check('kill: the group, the root, then each child', r.root === true && r.killed === 3 && killed[0] === '-100:SIGKILL' && killed[1] === '100:SIGKILL' &&
      ['101', '102', '103'].every((id) => killed.includes(id + ':SIGKILL')) && !killed.some((k) => /^(104|200):/.test(k)))
    killed.length = 0
    rows = ['  100   1 Tue Dec  9 11:00:00 2026 another program took the id', '  105 100 Tue Dec  9 11:00:01 2026 its child']
    const strict = await procs.killTree(100, { start: String(ms), strict: true }, deps)
    check('strict, the id now someone else\'s: nothing touched', strict.root === false && killed.length === 0)
    const loose = await procs.killTree(100, { start: String(ms) }, deps)
    check('not strict: still never the new owner of the id or its children', loose.root === false && killed.length === 0)
    rows = ['  100   1 Tue Dec  9 10:00:00 2026 npm']
    const bySince = await procs.killTree(100, { since: ms + 400, list: true }, deps)
    check('no start time noted: the run\'s own when it started within a second of the run', bySince.root === true)
    const tooOld = await procs.killTree(100, { since: ms + 5000, list: true }, deps)
    check('and not when it started well before', tooOld.root === false)
    const failing = await procs.killTree(100, { start: String(ms) }, { run: async () => { throw new Error('no ps') }, kill: () => {}, sleep: async () => {} })
    check('ps failing: nothing killed, said so', failing.root === false && failing.killed === 0 && failing.failed === true)
    check('a bad id: nothing', (await procs.killTree(0, { list: true }, deps)).left.length === 0)
    rows = [
      '    1     0     1 Tue Dec  9 09:00:00 2026 /sbin/launchd',
      '  101     1   100 Tue Dec  9 10:00:01 2026 node vite',
      '  103   101   100 Tue Dec  9 10:00:03 2026 node esbuild',
      '  300     1   100 Tue Dec  9 09:30:00 2026 in the group but from before the run',
      '  201     1   201 Tue Dec  9 10:00:05 2026 something else',
    ]
    killed.length = 0
    const orphans = await procs.killTree(100, { since: ms - 2000, start: String(ms), list: true }, deps)
    check('npm ended, its dev server handed to launchd: still found through npm\'s group', orphans.root === false &&
      JSON.stringify(orphans.left.map((x) => x.pid).sort()) === '[101,103]' && orphans.left.find((x) => x.pid === 101).start === String(ms + 1000), JSON.stringify(orphans))
    const stopped = await procs.killTree(100, { since: ms - 2000, start: String(ms), strict: true }, deps)
    check('and Stop ends them, one by one, never the group from before the run or anything else', stopped.killed === 2 &&
      killed.includes('101:SIGKILL') && killed.includes('103:SIGKILL') && !killed.some((k) => /^(-100|100|300|201|1):/.test(k)), JSON.stringify(killed))
    rows = ['  100     1   100 Tue Dec  9 11:00:00 2026 another program took the id', '  105   100   100 Tue Dec  9 11:00:01 2026 its child']
    killed.length = 0
    const taken = await procs.killTree(100, { start: String(ms), strict: true }, deps)
    check('the id (and so the group) now someone else\'s: nothing touched', taken.root === false && killed.length === 0)
  }

  console.log('a script\'s PATH on a Mac')
  {
    const p = macPath('/usr/bin:/bin', '/Users/me/Library/Application Support/Awaydesk/node/bin')
    check('this Node\'s folder and Homebrew\'s are added after what is there, once each',
      p === '/usr/bin:/bin:/Users/me/Library/Application Support/Awaydesk/node/bin:/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/sbin')
    check('nothing there: the whole list', macPath('', '/n').split(':')[0] === '/n')
  }

  console.log('which git runs on a Mac')
  {
    check('Homebrew\'s git as it is', macGit('/opt/homebrew/bin/git', () => false) === '/opt/homebrew/bin/git')
    check('Apple\'s stand-in without the developer tools: never (it would open an install window)', macGit('/usr/bin/git', () => false) === null)
    check('with them: their own git', macGit('/usr/bin/git', (f) => f === MAC_GIT_REAL[0]) === MAC_GIT_REAL[0])
  }

  console.log('browsers for a snapshot on a Mac')
  {
    const b = macBrowsers('/Users/me')
    check('Edge, Chrome, Brave and Chromium, in /Applications and ~/Applications', b.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'.split('/').join(path.sep)) &&
      b.includes(path.join('/Users/me', 'Applications', 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge')) && b.length === 8)
  }

  console.log('opening a file in the editor that is installed')
  {
    const { editors, urlCommand } = require('../src/opener')
    const have = (list) => (f) => list.includes(f)
    const macCursor = ['/Users/me/Applications/Cursor.app/Contents/Resources/app/out/cli.js', '/Users/me/Applications/Cursor.app/Contents/MacOS/Cursor']
    const macCode = ['/Applications/Visual Studio Code.app/Contents/Resources/app/out/cli.js', '/Applications/Visual Studio Code.app/Contents/MacOS/Electron']
    let e = editors({ platform: 'darwin', home: '/Users/me', env: {}, exists: have(macCursor) })
    check('Mac: Cursor in ~/Applications, its own program name', e.length === 1 && e[0].name === 'Cursor' && e[0].exe === macCursor[1] && e[0].cli === macCursor[0])
    e = editors({ platform: 'darwin', home: '/Users/me', env: {}, exists: have(macCursor.concat(macCode)) })
    check('Mac: VS Code first when both are there, its program Electron', e.length === 2 && e[0].name === 'VS Code' && e[0].exe === macCode[1])
    check('Mac: an app with no cli.js is not an editor', editors({ platform: 'darwin', home: '/Users/me', env: {}, exists: have([macCode[1]]) }).length === 0)
    const L = 'C:\\Users\\me\\AppData\\Local'
    const winFiles = [L + '\\Programs\\Windsurf\\Windsurf.exe', L + '\\Programs\\Windsurf\\abc123\\resources\\app\\out\\cli.js',
      L + '\\Programs\\VSCodium\\VSCodium.exe', L + '\\Programs\\VSCodium\\resources\\app\\out\\cli.js']
    const read = (f) => { if (f === L + '\\Programs\\Windsurf\\bin\\windsurf.cmd') return '"%~dp0..\\Windsurf.exe" "%~dp0..\\abc123\\resources\\app\\out\\cli.js" %*'; throw new Error('none') }
    e = editors({ platform: 'win32', env: { LOCALAPPDATA: L }, exists: have(winFiles), read })
    check('Windows: Windsurf through its command script\'s cli.js, VSCodium by the usual layout',
      e.length === 2 && e[0].name === 'Windsurf' && e[0].cli === winFiles[1] && e[1].name === 'VSCodium' && e[1].cli === winFiles[3])
    check('a web address on a Mac opens with /usr/bin/open, as one argument', JSON.stringify(urlCommand('https://x.test/a?b', 'darwin')) === JSON.stringify({ file: '/usr/bin/open', args: ['https://x.test/a?b'] }))
    check('on Windows as before', /rundll32\.exe$/i.test(urlCommand('https://x.test/', 'win32').file) && urlCommand('https://x.test/', 'win32').args[0] === 'url.dll,FileProtocolHandler')
  }

  console.log('starting at login on a Mac: a LaunchAgent')
  {
    const A = require('../src/autostart')
    const H = fs.realpathSync.native(os.homedir())
    const agents = path.join(H, 'Library', 'LaunchAgents')
    const hub = path.join(H, 'Library', 'Application Support', 'Awaydesk', '0.2.1', 'hub & co')
    fs.mkdirSync(path.join(hub, 'src'), { recursive: true })
    fs.writeFileSync(path.join(hub, 'src', 'launch.js'), '')
    const ctl = []
    const mac = { platform: 'darwin', launchctl: (args) => { ctl.push(args.join(' ')); return true } }
    check('Mac: the folder is ~/Library/LaunchAgents', A.startupDir({ platform: 'darwin' }) === agents)
    check('Mac: nothing there: not on', A.signInStatus(agents, mac).on === false && A.signInStatus(agents, mac).kind === null)
    const made = A.installStartup(agents, Object.assign({ node: process.execPath, hub }, mac))
    const file = path.join(agents, A.MAC_PLIST)
    check('Mac: on writes the LaunchAgent', made.file === file && fs.existsSync(file) && made.node === process.execPath && made.hub === hub)
    const text = fs.readFileSync(file, 'utf8')
    check('Mac: it runs launch.js with the given Node at login, and lets the Hub go on after', /<key>RunAtLoad<\/key>\s*<true\/>/.test(text) &&
      /<key>AbandonProcessGroup<\/key>\s*<true\/>/.test(text) && text.includes('<string>' + A.MAC_LABEL + '</string>') && text.includes('hub &amp; co') && A.launchAgent({ node: '/n<1>', hub: '/h"2' }).includes('<string>/n&lt;1&gt;</string>'))
    const back = A.readLaunchAgent(file)
    check('Mac: read back, the Node, launch.js and the folder, & and < kept', back && back.target === process.execPath && back.cwd === hub && back.args === path.posix.join(hub, 'src', 'launch.js'))
    check('Mac: an earlier one is unloaded first; not loaded now unless asked', ctl.length === 1 && /^bootout gui\/\d+\/com\.awaydeskapp\.hub$/.test(ctl[0]) && made.loaded === false)
    const st = A.signInStatus(agents, mac)
    check('Mac: status says on, a LaunchAgent, its file', st.on && st.kind === 'launchagent' && st.files.length === 1 && st.files[0] === file)
    check('Mac: no Windows shortcut is written', !fs.existsSync(path.join(agents, A.STARTUP_NAME)))
    ctl.length = 0
    A.installStartup(agents, Object.assign({ node: process.execPath, hub, load: true }, mac))
    check('Mac: asked to load it, bootstrap in the person\'s own session', ctl[1] && /^bootstrap gui\/\d+ /.test(ctl[1]) && ctl[1].endsWith(file))
    ctl.length = 0
    const step = A.signInStep(agents, mac)
    check('Mac: off unloads it and deletes the file', step.ok && step.changed && /LaunchAgents/.test(step.text) && !fs.existsSync(file) && /^bootout /.test(ctl[0]))
    const again = A.signInStep(agents, mac)
    check('Mac: off again: fine, nothing to do', again.ok && !again.changed)
    check('Mac: on with no Hub there is refused', /No Hub in/.test((() => { try { A.installStartup(agents, Object.assign({ hub: path.join(H, 'nothing') }, mac)) } catch (e) { return e.message } })()))

    const copy = path.join(H, 'other-copy', '0.2.2')
    const carried = path.join(copy, 'node', 'bin', 'node')
    fs.mkdirSync(path.dirname(carried), { recursive: true })
    fs.writeFileSync(carried, '')
    ctl.length = 0
    const viaCopy = A.installStartup(agents, Object.assign({ node: carried, hub }, mac))
    check('Mac: on with --node <copy>/node/bin/node: the LaunchAgent runs that Node', viaCopy.node === carried && A.readLaunchAgent(file).target === carried && A.signInStatus(agents, mac).files[0] === file)
    const kit = path.join(H, 'kit', 'src')
    fs.mkdirSync(kit, { recursive: true })
    fs.copyFileSync(path.join(__dirname, '..', 'src', 'autostart.js'), path.join(kit, 'autostart.js'))
    ctl.length = 0
    const kitStep = require(path.join(kit, 'autostart.js')).signInStep(agents, mac)
    check('Mac: signInStep from autostart.js alone (the uninstall kit) unloads and deletes the LaunchAgent', kitStep.ok && kitStep.changed && !fs.existsSync(file) && ctl.length === 1 && /^bootout gui\/\d+\/com\.awaydeskapp\.hub$/.test(ctl[0]))
    check('Mac: a throwaway LaunchAgents folder never gets the real launchctl', (() => {
      let ran = false
      const real = require('child_process').execFileSync
      require('child_process').execFileSync = () => { ran = true; return '' }
      try { A.removeStartup(agents.toUpperCase(), { platform: 'darwin' }); A.removeStartup(agents, { platform: 'darwin' }) } finally { require('child_process').execFileSync = real }
      return !ran
    })())
    if (process.platform === 'darwin') {
      const cli = (args) => require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'autostart.js'), ...args],
        { encoding: 'utf8', env: Object.assign({}, process.env, { HOME: H, USERPROFILE: H, CLAUDE_HUB_HOME: path.join(H, 'cli-hub'), CLAUDE_HUB_PORT: '1' }) })
      cli(['on', '--node', carried, '--hub', hub, '--no-start'])
      let js = null
      try { js = JSON.parse(cli(['status', '--json']).trim().split('\n').pop()) } catch {  }
      check('Mac CLI: status --json lists the plist in signIn.files, with the carried Node', js && js.signIn.on && js.signIn.kind === 'launchagent' && js.signIn.files[0] === file && js.signIn.node === carried, JSON.stringify(js))
      cli(['off'])
      check('Mac CLI: off deletes it', !fs.existsSync(file))
    }

    const data = path.join(H, 'data')
    fs.mkdirSync(data, { recursive: true })
    const pidFile = path.join(data, 'hub.pid')
    const ask = (info) => A.backgroundPid(data, { platform: 'darwin', alive: () => true, info: () => info })
    fs.writeFileSync(pidFile, '4321\n1765270000000')
    check('Mac: hub.pid of a running node with the same start time: its id', ask({ start: '1765270000000', name: 'node' }) === 4321)
    check('Mac: another start time: stale, the file goes', ask({ start: '1765279999000', name: 'node' }) === null && !fs.existsSync(pidFile))
    fs.writeFileSync(pidFile, '4321\n1765270000000')
    check('Mac: another program with that id: stale', ask({ start: '1765270000000', name: 'Safari' }) === null)
    const ps = (file, args) => { if (file !== '/bin/ps' || args.join(' ') !== '-o pid=,lstart=,comm= -p 4321') throw new Error('bad call'); return ' 4321 Tue Dec  9 10:11:12 2026 /Users/me/Library/Application Support/Awaydesk/0.2.1/node/bin/node\n' }
    const info = procs.processInfoSync(4321, ps)
    check('Mac: the Hub\'s own start time and program, with spaces in its folder', info && info.name === 'node' && info.start === String(procs.parseLstart('Tue Dec  9 10:11:12 2026')))
    check('Mac: no such process: null', procs.processInfoSync(4321, () => { throw new Error('exit 1') }) === null)
  }

  console.log('a chat\'s PATH when launchd started the Hub')
  {
    const { Hub } = require('../src/sessions')
    const pathOf = (env) => env[Object.keys(env).find((x) => x.toUpperCase() === 'PATH')]
    const was = process.env.PATH
    try {
      process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
      const mac = pathOf(new Hub({ queryFn: () => { throw new Error('no Claude here') }, platform: 'darwin' }).envFor(null).env)
      check('Mac: Homebrew\'s folders (Apple silicon, then Intel) come after the system\'s', mac === '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin')
      process.env.PATH = '/Users/me/.nvm/bin:/usr/local/bin:/usr/bin:/bin'
      const own = pathOf(new Hub({ queryFn: () => { throw new Error('no Claude here') }, platform: 'darwin' }).envFor(null).env)
      check('Mac: a PATH that has them keeps its order, nothing twice', own === '/Users/me/.nvm/bin:/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/usr/sbin:/sbin')
      process.env.PATH = 'C:\\Windows\\system32;C:\\Windows'
      const win = new Hub({ queryFn: () => { throw new Error('no Claude here') }, platform: 'win32' }).envFor(null).env
      check('Windows: PATH as it was', pathOf(win) === 'C:\\Windows\\system32;C:\\Windows')
    } finally { process.env.PATH = was }
  }

  console.log('a chat\'s changes: git\'s paths and the chat\'s folder compared as the disk does')
  {
    const { samePrefix } = require('../src/git')
    check('Mac (and Windows): a folder git names with other capitals still holds its files', samePrefix('app/Sub/a.js', 'App/sub/', true) && !samePrefix('apps/a.js', 'app/', true))
    check('Linux: capitals count', !samePrefix('app/Sub/a.js', 'App/sub/', false) && samePrefix('App/sub/a.js', 'App/sub/', false))
    check('this system: folded on Windows and a Mac only', samePrefix('A/x', 'a/') === (process.platform === 'win32' || process.platform === 'darwin'))
  }

  console.log('the file browser\'s deny list has the Mac\'s own places')
  {
    const { Files } = require('../src/files')
    const H = fs.realpathSync.native(os.homedir())
    const files = new Files({ chat: () => null, home: H, env: {} })
    for (const rel of ['Library/Application Support/Awaydesk/0.2.1/hub/x.js', 'Library/Application Support/Firefox/Profiles/a/key4.db', 'Library/Safari/History.db',
      'Library/Cookies/Cookies.binarycookies', 'Library/Application Support/Microsoft Edge/Default/Login Data', 'Library/Keychains/login.keychain-db']) {
      check('never shown: ~/' + rel, files.denied(path.join(H, ...rel.split('/'))))
    }
    check('an ordinary project file is not denied', !files.denied(path.join(H, 'code', 'app', 'index.js')))
    fs.mkdirSync(path.join(H, 'Proj', 'Keys'), { recursive: true })
    fs.writeFileSync(path.join(H, 'Proj', 'Keys', 'masterkey'), '')
    check('a folder holding a Switcher masterkey is found by its own name, capitals and all', files.denied(path.join(H, 'Proj', 'Keys', 'other.txt')))
  }

  console.log('finishing an uninstall on a Mac')
  {
    const U = require('../src/uninstall-finish')
    const H = fs.realpathSync.native(os.homedir())
    const root = path.join(H, 'Library', 'Application Support', 'Awaydesk')
    check('Mac: Awaydesk\'s folder is in Application Support', U.rootOf({}, H, 'darwin') === root && U.places({}, 'darwin').root === root)
    fs.mkdirSync(path.join(root, '0.2.1', 'hub'), { recursive: true })
    check('Mac: no note: start as usual', U.pending(path.join(root, '0.2.1', 'hub'), {}, 'darwin') === null)
    fs.writeFileSync(path.join(root, U.MARKER), '{"at":"x"}')
    const p = U.pending(path.join(root, '0.2.1', 'hub'), {}, 'darwin')
    check('Mac: a note, and this copy in Awaydesk\'s folder: found', p && p.note.at === 'x')
    check('Mac: a copy elsewhere: never', U.pending(path.join(H, 'elsewhere'), {}, 'darwin') === null)
    fs.unlinkSync(path.join(root, U.MARKER))
    fs.writeFileSync(path.join(root, '0.2.1', 'hub', 'x.js'), '')
    check('Mac: the copy it runs from is deleted at once, then the folder when empty', U.deleteAfterExit(root, '0.2.1', 'darwin') === process.pid && !fs.existsSync(root))
    check('Mac: never a name that isn\'t a version', U.deleteAfterExit(root, '..', 'darwin') === null)
    check('Mac: the log says the copy is deleted, not that Windows was asked', U.deletedSentence('/A/0.2.1', '/A', 7, 'darwin') === 'Deleted /A/0.2.1, and then /A if it was empty.' &&
      /^Could not delete \/A\/0\.2\.1; it stays/.test(U.deletedSentence('/A/0.2.1', '/A', null, 'darwin')))
    check('Windows: as before, once the finisher has ended', U.deletedSentence('C:\A\0.2.1', 'C:\A', 7, 'win32') === 'Asked Windows to delete C:\A\0.2.1 and then C:\A (when empty) once this program has ended (process 7).' &&
      /^Could not ask Windows to delete /.test(U.deletedSentence('C:\A\0.2.1', 'C:\A', null, 'win32')))
  }

  console.log('the Hub\'s own folder is its owner\'s only')
  {
    const { ownDataFolder, loadHookSecret } = require('../src/server')
    const H = fs.realpathSync.native(os.homedir())
    const fresh = path.join(H, 'own-data', 'new')
    const open = path.join(H, 'own-data', 'open')
    fs.mkdirSync(open, { recursive: true, mode: 0o755 })
    try { fs.chmodSync(open, 0o755) } catch {  }
    ownDataFolder(fresh)
    const secret = loadHookSecret(open)
    check('made if need be, and the hook secret made in it', fs.statSync(fresh).isDirectory() && /^[a-f0-9]{64}$/.test(secret))
    if (process.platform !== 'win32') {
      check('Mac: a new folder is rwx for its owner only, an open one is closed, the secret 0600', (fs.statSync(fresh).mode & 0o777) === 0o700 &&
        (fs.statSync(open).mode & 0o777) === 0o700 && (fs.statSync(path.join(open, 'hook-secret')).mode & 0o777) === 0o600)
    }
  }

  finish()
}

main().catch((e) => { console.log('FAIL thrown: ' + (e && e.stack)); process.exit(1) })
