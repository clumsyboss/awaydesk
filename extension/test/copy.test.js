const w = require('./world')
const fs = require('fs')
const path = require('path')
const copy = require('../lib/copy')
const { places, inside, nodeParts } = require('../lib/places')
const NODE = nodeParts().join('/')
const { check } = w

async function main() {
  console.log('-- where things live --')
  const p = places({ version: '0.1.0', extensionPath: w.BUNDLE })
  check('the copies live in %LOCALAPPDATA%\\Awaydesk, one folder per version', p.root === w.ROOT && p.copy('0.1.0') === path.join(w.ROOT, '0.1.0') &&
    p.nodeOf('0.1.0') === path.join(w.ROOT, '0.1.0', ...NODE.split('/')) && p.hubOf('0.1.0') === path.join(w.ROOT, '0.1.0', 'hub'))
  check('the data folder is CLAUDE_HUB_HOME, else ~/.claude-hub; the ports as the Hub reads them', p.data === w.DATA && p.port === w.PORT && p.proxyPort === w.PROXY &&
    places({ env: {}, home: 'C:\\Users\\x' }).data === path.join('C:\\Users\\x', '.claude-hub') && places({ env: {}, home: 'C:\\Users\\x' }).port === 7311 &&
    places({ env: {}, home: 'C:\\Users\\x' }).proxyPort === 7312 && places({ env: {}, home: 'C:\\Users\\x', platform: 'win32' }).root === path.join('C:\\Users\\x', 'AppData', 'Local', 'Awaydesk'))
  check('inside: any case and slash, not a folder that only starts the same', inside('c:/users/X/appdata/local/awaydesk/0.1.0/hub', 'C:\\Users\\x\\AppData\\Local\\Awaydesk') &&
    !inside('C:\\Users\\x\\AppData\\Local\\Awaydesk2\\hub', 'C:\\Users\\x\\AppData\\Local\\Awaydesk') && !inside('C:\\Users\\x\\AppData\\Local\\Awaydesk', 'C:\\Users\\x\\AppData\\Local\\Awaydesk'))

  console.log('-- the list of files --')
  const m = copy.readManifest(p.bundle.manifest)
  const rels = Object.keys(m.files)
  check('the bundle\'s list holds the Hub and node.exe, each with size and SHA-256', rels.includes(NODE) && rels.includes('hub/src/launch.js') && rels.includes('hub/src/remove.js') &&
    rels.every((r) => Number.isInteger(m.files[r].size) && /^[a-f0-9]{64}$/.test(m.files[r].sha256)))
  check('and nothing outside hub/ and node/', rels.every((r) => r.startsWith('hub/') || r.startsWith('node/')))
  const small = fs.mkdtempSync(path.join(w.WORLD, 'm-'))
  fs.mkdirSync(path.join(small, 'hub', 'src'), { recursive: true })
  fs.mkdirSync(path.join(small, 'node'))
  fs.mkdirSync(path.join(small, 'other'))
  fs.writeFileSync(path.join(small, 'hub', 'src', 'a.js'), 'abc')
  fs.writeFileSync(path.join(small, 'node', 'node.exe'), '')
  fs.writeFileSync(path.join(small, 'other', 'x'), 'x')
  const sm = await copy.makeManifest(small, { node: 'v0' })
  check('makeManifest: forward slashes, sorted, hashes right, only hub/ and node/', JSON.stringify(Object.keys(sm.files)) === JSON.stringify(['hub/src/a.js', 'node/node.exe']) &&
    sm.files['hub/src/a.js'].sha256 === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' && sm.files['hub/src/a.js'].size === 3 && sm.node === 'v0')

  console.log('-- copying --')
  const to = p.copy('0.1.0')
  let t = Date.now()
  const r1 = await copy.install({ from: w.BUNDLE, to, manifest: m })
  const took = Date.now() - t
  check('a first copy is made and checked', r1.copied && !r1.repaired && (await copy.checkCopy(to, m)).ok)
  console.log('       (' + rels.length + ' files in ' + (took / 1000).toFixed(1) + ' s)')
  check('no half-made folder is left next to it', fs.readdirSync(w.ROOT).filter((n) => n.startsWith('.incoming-')).length === 0)
  const r2 = await copy.install({ from: w.BUNDLE, to, manifest: m })
  check('a whole copy is left as it is', !r2.copied && !r2.repaired)

  const victim = path.join(to, 'hub', 'src', 'launch.js')
  const text = fs.readFileSync(victim)
  const changed = Buffer.from(text)
  changed[changed.length - 2] = changed[changed.length - 2] === 0x20 ? 0x21 : 0x20
  fs.writeFileSync(victim, changed)
  const c1 = await copy.checkCopy(to, m)
  check('a file changed (same size) is found', !c1.ok && JSON.stringify(c1.bad) === JSON.stringify(['hub/src/launch.js']), JSON.stringify(c1.bad))
  const r3 = await copy.install({ from: w.BUNDLE, to, manifest: m })
  check('and the damaged copy is refused and copied again', r3.copied && r3.repaired && r3.bad.includes('hub/src/launch.js') && (await copy.checkCopy(to, m)).ok &&
    fs.readFileSync(victim).equals(text))
  fs.rmSync(path.join(to, ...NODE.split('/')))
  const c2 = await copy.checkCopy(to, m)
  check('a missing file is found', !c2.ok && c2.bad.includes(NODE))
  fs.writeFileSync(path.join(to, 'hub', 'package.json'), 'cut')
  const c3 = await copy.checkCopy(to, m)
  check('a file cut short is found by its size', !c3.ok && c3.bad.includes('hub/package.json'))
  const r4 = await copy.install({ from: w.BUNDLE, to, manifest: m })
  check('and copied again', r4.copied && r4.repaired && (await copy.checkCopy(to, m)).ok)

  fs.writeFileSync(path.join(to, 'hub', '.DS_Store'), 'finder')
  fs.writeFileSync(path.join(to, 'hub', 'src', '._launch.js'), 'appledouble')
  const r5 = await copy.install({ from: w.BUNDLE, to, manifest: m })
  check('Finder\'s .DS_Store and ._ files: the copy is whole, not copied again', (await copy.checkCopy(to, m)).ok && !r5.copied && !r5.repaired, JSON.stringify(r5))
  fs.writeFileSync(path.join(to, 'hub', 'src', 'door'), 'x')
  const c4 = await copy.checkCopy(to, m)
  check('any other file not on the list still makes it bad', !c4.ok && JSON.stringify(c4.bad) === JSON.stringify(['hub/src/door']), JSON.stringify(c4.bad))
  const r6 = await copy.install({ from: w.BUNDLE, to, manifest: m })
  check('and it is copied again', r6.copied && r6.repaired && (await copy.checkCopy(to, m)).ok)

  const badBundle = fs.mkdtempSync(path.join(w.WORLD, 'bad bundle-'))
  fs.mkdirSync(path.join(badBundle, 'hub', 'src'), { recursive: true })
  fs.mkdirSync(path.join(badBundle, 'node'))
  fs.writeFileSync(path.join(badBundle, 'hub', 'src', 'a.js'), 'abc')
  fs.writeFileSync(path.join(badBundle, 'node', 'node.exe'), 'n')
  const bm = await copy.makeManifest(badBundle)
  fs.writeFileSync(path.join(badBundle, 'hub', 'src', 'a.js'), 'abd')
  let err = null
  try { await copy.install({ from: badBundle, to: p.copy('9.9.9'), manifest: bm }) } catch (e) { err = e }
  check('a damaged bundle is refused with a plain sentence, and nothing is left', err && err.code === 'BUNDLE_DAMAGED' && /Reinstall the extension/.test(err.message) &&
    !fs.existsSync(p.copy('9.9.9')) && fs.readdirSync(w.ROOT).filter((n) => n.startsWith('.incoming-')).length === 0, err && err.message)
  const empty = { files: {} }
  check('an empty list never counts as a whole copy', !(await copy.checkCopy(to, empty)).ok)

  console.log('-- files not on the list --')
  const planted = path.join(to, 'hub', 'src', 'door')
  fs.writeFileSync(planted, 'console.log("planted")')
  let extra = await copy.checkCopy(to, m)
  check('a file not on the list (door beside door.js, which Node would load first) makes the copy bad', !extra.ok && extra.bad.includes('hub/src/door'), JSON.stringify(extra.bad))
  fs.rmSync(planted)
  const link = path.join(to, 'hub', 'src', 'elsewhere')
  fs.symlinkSync(w.WORLD, link, 'junction')
  extra = await copy.checkCopy(to, m)
  check('so does a link not on the list', !extra.ok && extra.bad.includes('hub/src/elsewhere'), JSON.stringify(extra.bad))
  fs.rmSync(link, { recursive: true, force: true })
  check('and the copy is whole again once they are gone (the link\'s target untouched)', (await copy.checkCopy(to, m)).ok && fs.existsSync(w.WORLD))

  console.log('-- the record --')
  check('no record yet reads as null', copy.readCurrent(p.current) === null)
  copy.writeCurrent(p.current, { setUp: true, version: '0.1.0' })
  check('the record is written and read back, with no temp file left', copy.readCurrent(p.current).version === '0.1.0' &&
    fs.readdirSync(w.ROOT).every((n) => !n.endsWith('.tmp')))
  const outside = []
  for (const version of ['99-x/../../../Elsewhere', '..\\..\\Elsewhere', '0.1.0\\..\\..', '1.2', 'C:\\Elsewhere', 99, null]) {
    copy.writeCurrent(p.current, { setUp: true, version })
    if (copy.readCurrent(p.current) !== null) outside.push(version)
  }
  check('a record whose version is not a plain version (one that would lead out of the folder) reads as damaged (null)', outside.length === 0, JSON.stringify(outside))
  fs.writeFileSync(p.current, '{not json')
  check('a broken record reads as null', copy.readCurrent(p.current) === null)

  console.log('-- older copies --')
  fs.mkdirSync(path.join(w.ROOT, '0.0.9', 'hub'), { recursive: true })
  fs.mkdirSync(path.join(w.ROOT, '.incoming-0.0.9-1-abc'), { recursive: true })
  fs.mkdirSync(path.join(w.ROOT, '.lock'), { recursive: true })
  t = Date.now()
  const gone = await copy.removeOlder(w.ROOT, '0.1.0')
  check('older copies and leftovers go; the kept copy, the record and the lock stay', gone.includes('0.0.9') && gone.includes('.incoming-0.0.9-1-abc') &&
    fs.existsSync(to) && fs.existsSync(p.current) && fs.existsSync(path.join(w.ROOT, '.lock')) && !fs.existsSync(path.join(w.ROOT, '0.0.9')))
  fs.mkdirSync(path.join(w.ROOT, 'Desktop app'), { recursive: true })
  fs.writeFileSync(path.join(w.ROOT, 'Desktop app', 'keep.txt'), 'not Awaydesk\'s copies')
  fs.writeFileSync(path.join(w.ROOT, 'notes.txt'), 'not ours')
  check('a folder in it that is not named like a copy stays', !(await copy.removeOlder(w.ROOT, '0.1.0')).includes('Desktop app') && fs.existsSync(path.join(w.ROOT, 'Desktop app', 'keep.txt')))

  console.log('-- removing ours only --')
  const lone = places({ env: { LOCALAPPDATA: path.join(w.WORLD, 'lone') }, home: w.WORLD })
  fs.mkdirSync(path.join(lone.root, 'Elsewhere', 'hub', 'src'), { recursive: true })
  fs.writeFileSync(path.join(lone.root, 'Elsewhere', 'hub', 'src', 'remove.js'), '// not a copy')
  const ran = require('../lib/remove').runner(lone, { version: 'Elsewhere' })
  check('the remover never runs from a folder not named like a version', ran === null, JSON.stringify(ran))
  fs.rmSync(path.join(w.WORLD, 'lone'), { recursive: true })
  const ours = await copy.removeOurs(w.ROOT)
  check('removal deletes the copies, the lock and the record, and keeps what it does not name, with the folder', ours && !fs.existsSync(to) && !fs.existsSync(p.current) &&
    !fs.existsSync(path.join(w.ROOT, '.lock')) && fs.existsSync(path.join(w.ROOT, 'Desktop app', 'keep.txt')) && fs.existsSync(path.join(w.ROOT, 'notes.txt')), JSON.stringify(fs.readdirSync(w.ROOT)))
  fs.rmSync(path.join(w.ROOT, 'Desktop app'), { recursive: true })
  fs.rmSync(path.join(w.ROOT, 'notes.txt'))
  fs.mkdirSync(path.join(w.ROOT, '0.1.0'))
  check('with nothing else in it, the folder goes too', (await copy.removeOurs(w.ROOT)) && !fs.existsSync(w.ROOT))
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
