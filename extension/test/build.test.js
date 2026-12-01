const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const path = require('path')
const build = require('../build')
const fake = require('./fake-vscode')
const { check } = w

async function main() {
  console.log('-- the package\'s manifest and file list --')
  const pkg = require('../package.json')
  const m = build.stagedManifest(pkg)
  check('the packed package.json keeps the uninstall script and drops the rest of the scripts and the dev packages', !m.devDependencies &&
    JSON.stringify(m.scripts) === JSON.stringify({ 'vscode:uninstall': 'node ./scripts/uninstall.js' }) && m.name === 'awaydesk' && pkg.scripts.test)
  check('the packed files leave tests and the build behind', !build.PAYLOAD.some((f) => /test|build|dist|cache/.test(f)) && build.PAYLOAD.includes('scripts/uninstall.js'))
  check('Node is pinned to a 22 release, with its SHA-256', /^v22\.\d+\.\d+$/.test(build.NODE_VERSION) && /^[a-f0-9]{64}$/.test(build.NODE_SHA256))
  const need = ['extension/package.json', 'extension/extension.js', 'extension/files.json', 'extension/scripts/uninstall.js', 'extension/lib/life.js', 'extension/lib/remote.js', 'extension/lib/remote-access.js', 'extension/lib/remote-contract.js', 'extension/lib/qr.js', 'extension/lib/vendor/uqr.cjs', 'extension/media/first-time-text.json', 'extension/media/remote-access-details.md', 'extension/node/node.exe',
    'extension/hub/src/server.js', 'extension/hub/src/launch.js', 'extension/hub/src/remove.js', 'extension/hub/web/dist/index.html']
  const man = { files: { 'node/node.exe': {}, 'hub/src/server.js': {} } }
  check('a full list passes', build.checkList(need, man).length === 0)
  check('a missing node.exe is found', build.checkList(need.filter((n) => !n.endsWith('node.exe')), man).some((p) => /node\.exe/.test(p)))
  const extra = ['extension/test/setup.test.js', 'extension/hub/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe', 'extension/hub/web/src/App.tsx', 'extension/build.js']
  const probs = build.checkList(need.concat(extra), man).join(' ')
  check('tests, the Agent SDK\'s own program, the phone app\'s sources and the build are refused', extra.every((e) => probs.includes(e)), probs)
  check('the icon: named in the packed manifest only when the file is there, and then required in the package', build.ICON === 'media/icon.png' &&
    build.stagedManifest(pkg, { icon: true }).icon === 'media/icon.png' && !('icon' in build.stagedManifest(Object.assign({}, pkg, { icon: 'media/icon.png' }))) &&
    build.checkList(need, man, { icon: true }).some((p) => p === 'missing extension/media/icon.png') && build.checkList(need.concat(['extension/media/icon.png']), man, { icon: true }).length === 0)
  check('the changelog is packed with the extension', build.PAYLOAD.includes('CHANGELOG.md'))

  const repoUrl = pkg.repository.url.replace(/\.git$/, '')
  const page = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8')
  const pictures = [...page.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)].map((x) => ({ alt: x[1], url: x[2] }))
  const base = repoUrl + '/raw/HEAD/extension/'
  check('the store page has five pictures, each with a description', pictures.length === 5 && pictures.every((p) => p.alt.trim().length > 20), JSON.stringify(pictures.map((p) => p.url)))
  check('each picture address is the repository\'s own address, in full (so it is right in the package\'s copy of the page)', pictures.every((p) => p.url.startsWith(base) && /^[\w./-]+\.png$/.test(p.url.slice(base.length))), JSON.stringify(pictures.map((p) => p.url)))
  const files = pictures.map((p) => path.join(__dirname, '..', ...p.url.slice(base.length).split('/')))
  check('each address names a PNG file that is in extension/ of this repository, so it is in the public copy', files.every((f) => fs.existsSync(f) && fs.readFileSync(f).subarray(1, 4).toString() === 'PNG'), files.map((f) => path.basename(f)).join())
  check('the pictures are not packed: no packed item holds their folder', files.every((f) => !build.PAYLOAD.some((item) => {
    const rel = path.relative(path.join(__dirname, '..', item), f)
    return !rel.startsWith('..') && !path.isAbsolute(rel)
  })))

  const z = path.join(w.WORLD, 'z')
  fs.mkdirSync(path.join(z, 'extension', 'lib'), { recursive: true })
  fs.writeFileSync(path.join(z, 'extension', 'a.js'), 'a')
  fs.writeFileSync(path.join(z, 'extension', 'lib', 'b.js'), 'b')
  const zip = path.join(w.WORLD, 't.zip')
  const t = cp.spawnSync(build.tarProgram(), ['-a', '-cf', zip, '-C', z, 'extension/a.js', 'extension/lib/b.js'], { encoding: 'utf8', windowsHide: true })
  check('the zip reader lists a zip\'s files', t.status === 0 && build.zipList(zip).sort().join() === 'extension/a.js,extension/lib/b.js', t.stderr)
  check('on Windows the build calls Windows\' own tar by its full path, whatever tar the shell puts first',
    process.platform !== 'win32' || (path.isAbsolute(build.tarProgram()) && /[\\/]System32[\\/]tar\.exe$/i.test(build.tarProgram())), build.tarProgram())

  console.log('-- what the build staged, with the carried node.exe --')
  const stage = path.join(__dirname, '..', 'dist', 'stage')
  if (!fs.existsSync(path.join(stage, 'files.json'))) {
    console.log('  (skipped: run node build.js first)')
    w.done()
    return
  }
  const win = fake.window({ bundle: stage, version: require(path.join(stage, 'package.json')).version })
  await win.ready
  const r = await fake.setUpPc()
  const st = await w.hubStatus()
  check('setup from the staged build: the Hub runs with the pinned Node it carries', r.result === 'done' && st && st.hub.nodeVersion === build.NODE_VERSION &&
    st.hub.node === path.join(w.ROOT, pkg.version, 'node', 'node.exe'), JSON.stringify(st && st.hub))
  fake.answer(/^Remove Awaydesk from this PC\?$/, 'Remove everything')
  const rm = await fake.commands['awaydesk.removeEverything']()
  check('and Remove everything removes it all', rm.result === 'done' && !(await w.busy()) && !fs.existsSync(w.ROOT) && !fs.existsSync(w.DATA))
  win.close()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
