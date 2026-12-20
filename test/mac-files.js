const fs = require('fs')
const os = require('os')
const path = require('path')
const { check, finish } = require('./pipe-helpers')
const { inTemp } = require('./in-temp')

if (!inTemp(os.homedir())) { console.log('run this from test/run.js, with a throwaway home folder'); process.exit(1) }
if (process.platform !== 'darwin') Object.defineProperty(process, 'platform', { value: 'darwin' })
const { Files } = require('../src/files')

const H = fs.realpathSync.native(os.homedir())
const at = (rel) => path.join(H, ...rel.split('/'))
const made = (rel) => { fs.mkdirSync(at(rel), { recursive: true }); return at(rel) }

console.log('chats in cloud folders under ~/Library')
{
  const chats = {
    drop: { cwd: made('Library/CloudStorage/Dropbox/myapp') },
    one: { cwd: made('Library/CloudStorage/OneDrive-Personal/work/site') },
    icloud: { cwd: made('Library/Mobile Documents/com~apple~CloudDocs/myapp') },
    plain: { cwd: made('code/myapp') },
    cloudAll: { cwd: made('Library/CloudStorage') },
    lib: { cwd: made('Library/Application Support/SomeApp/proj') },
  }
  const f = new Files({ chat: (id) => chats[id] || null, home: H, env: {} })
  const rootsOf = (id) => (f.roots(id) || []).map((r) => r.path)
  check('Dropbox (Library/CloudStorage): the chat\'s folder is a root', JSON.stringify(rootsOf('drop')) === JSON.stringify([chats.drop.cwd]) && f.ownFolder('drop'), JSON.stringify(rootsOf('drop')))
  check('OneDrive (Library/CloudStorage): a root', rootsOf('one').length === 1)
  check('iCloud Drive (Library/Mobile Documents): a root', JSON.stringify(rootsOf('icloud')) === JSON.stringify([chats.icloud.cwd]) && f.ownFolder('icloud'))
  check('an ordinary folder: a root, as before', rootsOf('plain').length === 1)
  check('Library/CloudStorage itself is too broad', rootsOf('cloudAll').length === 0)
  check('the rest of ~/Library is still never a root', rootsOf('lib').length === 0 && f.tooBroad(at('Library')) && f.tooBroad(at('Library/Mobile Documents')))
  check('a git place in a cloud folder is allowed, in the rest of ~/Library it is not', f.gitPlaceOk(chats.drop.cwd, chats.drop.cwd) && !f.gitPlaceOk(chats.lib.cwd, chats.lib.cwd))
  fs.writeFileSync(path.join(chats.drop.cwd, '.env'), 'x')
  check('the deny list still applies inside a cloud folder', f.denied(path.join(chats.drop.cwd, '.env')) && f.denied(path.join(chats.drop.cwd, '.git', 'config')))
}

console.log('Chromium browsers\' folders on a Mac')
{
  const f = new Files({ chat: () => null, home: H, env: {} })
  for (const rel of ['Library/Application Support/Arc/User Data/Default/Login Data', 'Library/Application Support/Google/Chrome Beta/Default/Cookies',
    'Library/Application Support/Google/Chrome Canary/Default/History', 'Library/Application Support/Microsoft Edge Beta/Default/Login Data',
    'Library/Application Support/SomeBrowser/User Data/Default/Login Data']) {
    check('never shown: ~/' + rel, f.denied(at(rel)))
  }
  made('Library/Application Support/Thorium/Default')
  fs.writeFileSync(at('Library/Application Support/Thorium/Local State'), '{}')
  check('any Chromium browser\'s folder (it has a Local State file): never shown', f.denied(at('Library/Application Support/Thorium/Default/Login Data')) &&
    f.denied(at('Library/Application Support/Thorium')))
  made('Library/Application Support/SomeEditor/notes')
  check('another app\'s files there are not denied by these rules', !f.denied(at('Library/Application Support/SomeEditor/notes/a.md')))
}

console.log('a folder holding Switcher logins, on a case-sensitive Mac disk')
{
  const realReaddir = fs.readdirSync
  fs.readdirSync = function (p, ...rest) {
    const r = path.resolve(String(p))
    let exact
    try { exact = fs.realpathSync.native(r) } catch { exact = null }
    if (exact && exact !== r) { const e = new Error('ENOENT: no such file or directory, scandir ' + r); e.code = 'ENOENT'; throw e }
    return realReaddir.call(this, p, ...rest)
  }
  try {
    const dir = made('Projects/Keys')
    fs.writeFileSync(path.join(dir, 'masterkey'), '')
    const f0 = new Files({ chat: () => null, home: H, env: {} })
    f0.denied(path.join(dir.toLowerCase(), 'notes.txt'))
    check('asked for by another spelling first, its files are still never shown', f0.denied(path.join(dir, 'notes.txt')))
    const f = new Files({ chat: () => null, home: H, env: {} })
    check('it is never a git place', !f.gitPlaceOk(dir, dir))
    check('nor a root', f.tooBroad(dir))
  } finally { fs.readdirSync = realReaddir }
}

finish()
