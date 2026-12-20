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

  console.log('-- the three packages: Windows, and macOS on Apple silicon and on Intel --')
  check('three targets, each with its Node file and a pinned SHA-256', Object.keys(build.TARGETS).join() === 'win32-x64,darwin-arm64,darwin-x64' &&
    Object.values(build.TARGETS).every((t) => /^[a-f0-9]{64}$/.test(t.sha256)) && build.TARGETS['win32-x64'].sha256 === build.NODE_SHA256 &&
    build.TARGETS['darwin-arm64'].file === 'node-' + build.NODE_VERSION + '-darwin-arm64.tar.gz' && build.TARGETS['darwin-x64'].file === 'node-' + build.NODE_VERSION + '-darwin-x64.tar.gz' &&
    build.TARGETS['darwin-arm64'].node === 'node/bin/node' && build.TARGETS['win32-x64'].node === 'node/node.exe')
  check('every target by default; --target picks; an unknown one is refused', build.targetsOf([]).length === 3 && build.targetsOf(['--target', 'darwin-x64']).join() === 'darwin-x64' &&
    (() => { try { build.targetsOf(['--target', 'linux-x64']); return false } catch (e) { return /Unknown target/.test(e.message) } })())
  const sums = 'aa  node-v1-darwin-arm64.tar.gz.sig\nbb  node-v1-darwin-arm64.tar.gz\ncc  win-x64/node.exe\n'
  check('SHASUMS256.txt is read by the whole file name only', build.listedSha(sums, 'node-v1-darwin-arm64.tar.gz') === 'bb' && build.listedSha(sums, 'win-x64/node.exe') === 'cc' &&
    build.listedSha(sums, 'node.exe') === null)
  const macho = (cpu) => { const b = Buffer.alloc(8); b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(cpu, 4); return b }
  check('a Mac\'s Node must be a 64-bit macOS program for its own CPU', build.isMachO(macho(0x0100000c), 'darwin-arm64') && build.isMachO(macho(0x01000007), 'darwin-x64') &&
    !build.isMachO(macho(0x01000007), 'darwin-arm64') && !build.isMachO(Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1'), 'darwin-x64'))
  const needMac = need.filter((n) => n !== 'extension/node/node.exe').concat(['extension/node/bin/node', 'extension/node/bin/npm', 'extension/node/bin/npx', 'extension/' + build.NPM + '/bin/npm-cli.js'])
  const manMac = { files: { 'node/bin/node': {}, 'node/bin/npm': {}, 'node/bin/npx': {}, [build.NPM + '/bin/npm-cli.js']: {}, 'hub/src/server.js': {} } }
  const runs = new Map([['extension/node/bin/node', 0o100755], ['extension/node/bin/npm', 0o100755], ['extension/node/bin/npx', 0o100755]])
  check('a Mac package: node/bin/node, marked runnable, passes', build.checkList(needMac, manMac, { target: 'darwin-arm64', modes: runs }).length === 0,
    build.checkList(needMac, manMac, { target: 'darwin-arm64', modes: runs }).join('; '))
  check('a Mac package without node/bin/node, or with node.exe, or with its Node not runnable, is refused',
    build.checkList(needMac.filter((n) => !n.endsWith('bin/node')), manMac, { target: 'darwin-x64', modes: runs }).some((p) => /missing extension\/node\/bin\/node/.test(p)) &&
    build.checkList(needMac.concat(['extension/node/node.exe']), manMac, { target: 'darwin-x64', modes: runs }).some((p) => /another system/.test(p)) &&
    build.checkList(needMac, manMac, { target: 'darwin-x64', modes: new Map([['extension/node/bin/node', 0o100644]]) }).some((p) => /not marked as a program/.test(p)))
  check('a Windows package with a Mac\'s Node in it, or listing it, is refused', build.checkList(need.concat(['extension/node/bin/node']), man).some((p) => /another system/.test(p)) &&
    build.checkList(need, { files: { 'node/node.exe': {}, 'node/bin/node': {} } }).some((p) => /lists a Node file other/.test(p)))

  const cli = 'extension/' + build.NPM + '/bin/npm-cli.js'
  check('a Mac package carries npm at node/lib/node_modules/npm, the Hub\'s place for it next to node/bin/node',
    build.NPM === 'node/lib/node_modules/npm' && ['darwin-arm64', 'darwin-x64'].every((t) => build.TARGETS[t].npm === build.NPM && build.TARGETS[t].npmInside === build.TARGETS[t].inside.replace(/bin\/node$/, 'lib/node_modules/npm')) &&
    !build.TARGETS['win32-x64'].npm)
  const manNpm = manMac
  check('a Mac package with npm passes; without npm-cli.js it is refused',
    build.checkList(needMac, manNpm, { target: 'darwin-arm64', modes: runs }).length === 0 &&
    build.checkList(needMac.filter((n) => n !== cli), { files: { 'node/bin/node': {} } }, { target: 'darwin-arm64', modes: runs }).some((p) => /missing extension\/node\/lib\/node_modules\/npm\/bin\/npm-cli\.js/.test(p)))

  check('a Mac package carries node/bin/npm and node/bin/npx, for npm-cli.js and npx-cli.js', JSON.stringify(build.NPM_BINS) === JSON.stringify({ 'node/bin/npm': 'npm-cli.js', 'node/bin/npx': 'npx-cli.js' }))
  check('a Mac package without node/bin/npx, or with npm not marked runnable, is refused',
    build.checkList(needMac.filter((n) => n !== 'extension/node/bin/npx'), manMac, { target: 'darwin-x64', modes: runs }).some((p) => /missing extension\/node\/bin\/npx/.test(p)) &&
    build.checkList(needMac, manMac, { target: 'darwin-x64', modes: new Map([...runs, ['extension/node/bin/npm', 0o100644]]) }).some((p) => /node\/bin\/npm is not marked as a program/.test(p)))
  check('a Windows package with node/bin/npm in it, or listing it, is refused', build.checkList(need.concat(['extension/node/bin/npm']), man).some((p) => /should not be in it/.test(p)) &&
    build.checkList(need, { files: { 'node/node.exe': {}, 'node/bin/npm': {} } }).some((p) => /lists a Node file other/.test(p)))
  {
    const shOk = cp.spawnSync('sh', ['-c', 'exit 0'], { encoding: 'utf8' }).status === 0
    if (!shOk) console.log('  (no sh on this system: node/bin/npm itself is not run here)')
    else {
      const base = path.join(w.WORLD, 'Application Support', 'Awaydesk', '0.3.0', 'node')
      fs.mkdirSync(path.join(base, 'bin'), { recursive: true })
      fs.writeFileSync(path.join(base, 'bin', 'node'), '#!/bin/sh\nfor a in "$@"; do printf "[%s]" "$a"; done\n')
      fs.chmodSync(path.join(base, 'bin', 'node'), 0o755)
      for (const [bin, c] of Object.entries(build.NPM_BINS)) { fs.writeFileSync(path.join(base, '..', bin), build.npmLauncher(c)); fs.chmodSync(path.join(base, '..', bin), 0o755) }
      const run = (bin, args) => cp.spawnSync('sh', ['-c', bin + ' "$@"', 'sh'].concat(args), { cwd: w.WORLD, encoding: 'utf8',
        env: Object.assign({}, process.env, { PATH: path.join(base, 'bin') + path.delimiter + process.env.PATH }) })
      const npm = run('npm', ['run', 'a b', '--x=1'])
      const npx = run('npx', ['vite'])
      const want = (c) => /Application Support\/Awaydesk\/0\.3\.0\/node\/bin\/\.\.\/lib\/node_modules\/npm\/bin\//.source + c.replace('.', '\\.') + '\\]'
      check('npm from the PATH, in a folder with spaces: the Node beside it runs npm-cli.js with every argument as it was',
        npm.status === 0 && new RegExp('^\\[[^\\]]*' + want('npm-cli.js') + '\\[run\\]\\[a b\\]\\[--x=1\\]$').test(npm.stdout), JSON.stringify([npm.stdout, npm.stderr]))
      check('npx: npx-cli.js', npx.status === 0 && new RegExp('^\\[[^\\]]*' + want('npx-cli.js') + '\\[vite\\]$').test(npx.stdout), JSON.stringify([npx.stdout, npx.stderr]))
    }
  }
  check('a Windows package with npm, or any other Node file, in it or listed is refused',
    build.checkList(need.concat([cli]), man).some((p) => /should not be in it/.test(p)) &&
    build.checkList(need, { files: { 'node/node.exe': {}, [build.NPM + '/bin/npm-cli.js']: {}, 'hub/src/server.js': {} } }).some((p) => /lists a Node file other/.test(p)) &&
    build.checkList(needMac.concat(['extension/node/include/node.h']), manNpm, { target: 'darwin-x64', modes: runs }).some((p) => /should not be in it/.test(p)))

  const tarEntry = (name, mode, type, data) => {
    const h = Buffer.alloc(512)
    h.write(name.slice(0, 99), 0)
    h.write(mode.toString(8).padStart(7, '0') + '\0', 100)
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
    h.write('00000000000\0', 136)
    h.write(type, 156)
    h.write('ustar\0', 257)
    h.write('00', 263)
    h.fill(32, 148, 156)
    let sum = 0
    for (const x of h) sum += x
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    const body = Buffer.alloc(Math.ceil(data.length / 512) * 512)
    data.copy(body)
    return Buffer.concat([h, body])
  }
  const longRel = 'node_modules/' + 'a'.repeat(120) + '/index.js'
  const pax = Buffer.alloc(0)
  const paxRec = (k, v) => { const r = ' ' + k + '=' + v + '\n'; let n = r.length; n += String(n + String(n).length).length; return String(n) + r }
  const tgz = (extra) => require('zlib').gzipSync(Buffer.concat([
    tarEntry('p/lib/node_modules/npm/', 0o755, '5', pax),
    tarEntry('p/lib/node_modules/npm/bin/npm-cli.js', 0o755, '0', Buffer.from('cli')),
    tarEntry('p/lib/node_modules/npm/package.json', 0o644, '0', Buffer.from('{}')),
    tarEntry('PaxHeader', 0o644, 'x', Buffer.from(paxRec('path', 'p/lib/node_modules/npm/' + longRel))),
    tarEntry('p/lib/node_modules/npm/short', 0o644, '0', Buffer.from('long')),
    tarEntry('p/bin/node', 0o755, '0', Buffer.from('node')),
  ].concat(extra || [], [Buffer.alloc(1024)])))
  const got = build.tarFiles(tgz(), 'p/lib/node_modules/npm')
  check('the tar reader takes only the files under npm, with their modes and contents, long names too',
    got.map((f) => f.rel + ':' + f.mode.toString(8) + ':' + f.data.toString()).join() === 'bin/npm-cli.js:755:cli,package.json:644:{},' + longRel + ':644:long',
    JSON.stringify(got.map((f) => f.rel)))
  let refused = ''
  try { build.tarFiles(tgz([tarEntry('p/lib/node_modules/npm/link', 0o777, '2', pax)]), 'p/lib/node_modules/npm') } catch (e) { refused = e.message }
  check('and refuses a link under npm', /not a plain file/.test(refused), refused)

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
  const before = fs.readFileSync(zip)
  const marked = build.setUnixMode(zip, ['extension/lib/b.js'], 0o755)
  const modes = new Map(build.zipEntries(zip).map((e) => [e.name, e.mode]))
  check('a file in a zip is marked as a Unix program (mode 755), and only that one', marked === 1 && modes.get('extension/lib/b.js') === 0o100755 &&
    (modes.get('extension/a.js') & 0o111) === 0 && fs.readFileSync(zip).length === before.length, JSON.stringify([...modes]))
  const un = path.join(w.WORLD, 'unz')
  fs.mkdirSync(un)
  const back = cp.spawnSync(build.tarProgram(), ['-xf', zip, '-C', un], { encoding: 'utf8', windowsHide: true })
  check('and the zip still unpacks with the same contents', back.status === 0 && fs.readFileSync(path.join(un, 'extension', 'lib', 'b.js'), 'utf8') === 'b', back.stderr)
  check('on Windows the build calls Windows\' own tar by its full path, whatever tar the shell puts first',
    process.platform !== 'win32' || (path.isAbsolute(build.tarProgram()) && /[\\/]System32[\\/]tar\.exe$/i.test(build.tarProgram())), build.tarProgram())

  const host = process.platform === 'win32' ? 'win32-x64' : process.platform === 'darwin' ? 'darwin-' + (process.arch === 'arm64' ? 'arm64' : 'x64') : null
  console.log('-- what the build staged for this computer (' + host + '), with the Node it carries --')
  const stage = path.join(__dirname, '..', 'dist', 'stage', String(host))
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
    st.hub.node === path.join(w.ROOT, pkg.version, ...build.TARGETS[host].node.split('/')), JSON.stringify(st && st.hub))
  fake.answer(/^Remove Awaydesk from this PC\?$/, 'Remove everything')
  const rm = await fake.commands['awaydesk.removeEverything']()
  check('and Remove everything removes it all', rm.result === 'done' && !(await w.busy()) && !fs.existsSync(w.ROOT) && !fs.existsSync(w.DATA))
  win.close()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
