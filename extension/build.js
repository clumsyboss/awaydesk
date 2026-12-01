#!/usr/bin/env node
const cp = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const https = require('https')
const os = require('os')
const path = require('path')
const copy = require('./lib/copy')

const ROOT = __dirname
const HUB_SRC = path.join(ROOT, '..')
const DIST = path.join(ROOT, 'dist')
const STAGE = path.join(DIST, 'stage')
const CACHE = path.join(ROOT, '.cache')
const TARGET = 'win32-x64'

const NODE_VERSION = 'v22.23.5'
const NODE_SHA256 = '247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a'
const NODE_BASE = 'https://nodejs.org/dist/' + NODE_VERSION + '/'

const PAYLOAD = ['extension.js', 'lib', 'media', 'scripts/uninstall.js', 'README.md', 'CHANGELOG.md', 'LICENSE']
const ICON = 'media/icon.png'

function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'user-agent': 'awaydesk-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); resolve(get(new URL(res.headers.location, url).toString())); return }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(url + ' answered ' + res.statusCode)); return }
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => resolve(Buffer.concat(parts)))
      res.on('error', reject)
    }).on('error', reject)
  })
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

function findGpg() {
  for (const c of ['gpg', 'C:\\Program Files\\Git\\usr\\bin\\gpg.exe', 'C:\\Program Files (x86)\\GnuPG\\bin\\gpg.exe', 'C:\\Program Files\\GnuPG\\bin\\gpg.exe']) {
    const r = cp.spawnSync(c, ['--version'], { encoding: 'utf8', windowsHide: true })
    if (r.status === 0) return c
  }
  return null
}

async function nodeExe(opts) {
  fs.mkdirSync(CACHE, { recursive: true })
  const file = path.join(CACHE, 'node-' + NODE_VERSION + '-win-x64.exe')
  const sumsFile = path.join(CACHE, 'SHASUMS256-' + NODE_VERSION + '.txt')
  if (!fs.existsSync(sumsFile)) fs.writeFileSync(sumsFile, await get(NODE_BASE + 'SHASUMS256.txt'))
  const sums = fs.readFileSync(sumsFile, 'utf8')
  const line = sums.split(/\r?\n/).find((l) => /\s+win-x64\/node\.exe$/.test(l))
  const listed = line ? line.split(/\s+/)[0] : null
  if (listed !== NODE_SHA256) throw new Error('SHASUMS256.txt of Node ' + NODE_VERSION + ' lists ' + listed + ' for win-x64/node.exe, not the pinned ' + NODE_SHA256)
  if (!fs.existsSync(file)) {
    const buf = await get(NODE_BASE + 'win-x64/node.exe')
    if (sha256(buf) !== NODE_SHA256) throw new Error('The node.exe downloaded from nodejs.org does not match its SHA-256.')
    fs.writeFileSync(file, buf)
  }
  const have = sha256(fs.readFileSync(file))
  if (have !== NODE_SHA256) { fs.rmSync(file); throw new Error('The cached node.exe did not match its SHA-256 and was deleted; run the build again.') }
  const checks = ['SHA-256 of node.exe matches the pinned value and the one in Node ' + NODE_VERSION + '\'s SHASUMS256.txt']
  const gpg = findGpg()
  if (!gpg) checks.push('signature of SHASUMS256.txt not checked: gpg was not found')
  else if (!opts.nodeKeys) checks.push('signature of SHASUMS256.txt not checked: gpg was found, but no Node release keys were given (--node-keys <file>)')
  else {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'awaydesk-gpg-'))
    try {
      const sig = path.join(CACHE, 'SHASUMS256-' + NODE_VERSION + '.txt.sig')
      if (!fs.existsSync(sig)) fs.writeFileSync(sig, await get(NODE_BASE + 'SHASUMS256.txt.sig'))
      const env = Object.assign({}, process.env, { GNUPGHOME: home })
      const toGpg = (f) => f.replace(/\\/g, '/')
      cp.spawnSync(gpg, ['--batch', '--import', toGpg(path.resolve(opts.nodeKeys))], { env, encoding: 'utf8', windowsHide: true })
      const v = cp.spawnSync(gpg, ['--batch', '--verify', toGpg(sig), toGpg(sumsFile)], { env, encoding: 'utf8', windowsHide: true })
      if (v.status !== 0) throw new Error('The signature of SHASUMS256.txt did not check out with the keys given: ' + (v.stderr || '').trim())
      checks.push('signature of SHASUMS256.txt checked with gpg against the keys in ' + opts.nodeKeys)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  }
  return { file, checks }
}

function stagedManifest(base, o) {
  const out = JSON.parse(JSON.stringify(base))
  delete out.devDependencies
  out.scripts = { 'vscode:uninstall': base.scripts['vscode:uninstall'] }
  if (o && o.icon) out.icon = ICON
  else delete out.icon
  return out
}

function zipList(file) {
  const b = fs.readFileSync(file)
  let end = -1
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { end = i; break }
  if (end < 0) throw new Error('not a zip: ' + file)
  let count = b.readUInt16LE(end + 10)
  let at = b.readUInt32LE(end + 16)
  if (count === 0xffff || at === 0xffffffff) {
    const loc = b.readUInt32LE(end - 20) === 0x07064b50 ? Number(b.readBigUInt64LE(end - 12)) : -1
    if (loc < 0) throw new Error('zip64 without its locator')
    count = Number(b.readBigUInt64LE(loc + 32))
    at = Number(b.readBigUInt64LE(loc + 48))
  }
  const names = []
  for (let n = 0; n < count; n++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip entry ' + n)
    const nameLen = b.readUInt16LE(at + 28)
    const extraLen = b.readUInt16LE(at + 30)
    const commentLen = b.readUInt16LE(at + 32)
    names.push(b.toString('utf8', at + 46, at + 46 + nameLen))
    at += 46 + nameLen + extraLen + commentLen
  }
  return names
}

function checkList(names, manifest, o) {
  const problems = []
  const has = new Set(names)
  if (o && o.icon && !has.has('extension/' + ICON)) problems.push('missing extension/' + ICON)
  for (const f of ['extension/package.json', 'extension/extension.js', 'extension/files.json', 'extension/scripts/uninstall.js', 'extension/lib/life.js',
    'extension/lib/remote.js', 'extension/lib/remote-access.js', 'extension/lib/remote-contract.js', 'extension/lib/qr.js', 'extension/lib/vendor/uqr.cjs', 'extension/media/first-time-text.json',
    'extension/node/node.exe', 'extension/hub/src/server.js', 'extension/hub/src/launch.js', 'extension/hub/src/remove.js', 'extension/hub/web/dist/index.html']) {
    if (!has.has(f)) problems.push('missing ' + f)
  }
  const missing = Object.keys(manifest.files).filter((rel) => !has.has('extension/' + rel))
  if (missing.length) problems.push(missing.length + ' files of files.json are not in the package, such as ' + missing.slice(0, 3).join(', '))
  const bad = names.filter((n) => /^extension\/(test|dist|\.cache|node_modules|build\.js)/.test(n) || /claude-agent-sdk-/.test(n) || /^extension\/hub\/(test|web\/src|web\/node_modules|scripts)\//.test(n) ||
    /\/(jsqr|pngjs)\//.test(n))
  if (bad.length) problems.push('should not be in it: ' + bad.slice(0, 5).join(', ') + (bad.length > 5 ? ' and ' + (bad.length - 5) + ' more' : ''))
  return problems
}

async function main(argv) {
  const opts = { pack: !argv.includes('--no-package'), nodeKeys: null }
  const k = argv.indexOf('--node-keys')
  if (k >= 0) opts.nodeKeys = argv[k + 1]
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const t0 = Date.now()

  fs.rmSync(STAGE, { recursive: true, force: true, maxRetries: 5 })
  fs.mkdirSync(STAGE, { recursive: true })
  for (const item of PAYLOAD) {
    const src = item === 'LICENSE' && !fs.existsSync(path.join(ROOT, item)) ? path.join(HUB_SRC, 'LICENSE') : path.join(ROOT, item)
    if (!fs.existsSync(src)) throw new Error('missing ' + item)
    fs.cpSync(src, path.join(STAGE, item), { recursive: true })
  }
  const icon = fs.existsSync(path.join(ROOT, ICON))
  console.log(icon ? 'Icon: ' + ICON + ' is put into the package.' : 'No icon: there is no ' + ICON + ', so the package is built without one.')
  fs.writeFileSync(path.join(STAGE, 'package.json'), JSON.stringify(stagedManifest(base, { icon }), null, 2) + '\n')
  fs.writeFileSync(path.join(STAGE, '.vscodeignore'), '.vscodeignore\n')

  const a = cp.spawnSync(process.execPath, [path.join(HUB_SRC, 'scripts', 'assemble.js'), path.join(STAGE, 'hub'), '--json'], { encoding: 'utf8', windowsHide: true })
  if (a.status !== 0) throw new Error('assembling the Hub failed: ' + (a.stderr || a.stdout).trim())
  const made = JSON.parse(a.stdout.trim().split(/\r?\n/).pop())
  console.log('Hub assembled: ' + (made.bytes / 1e6).toFixed(1) + ' MB in ' + made.files + ' files (' + made.packages + ' packages).')

  const node = await nodeExe(opts)
  fs.mkdirSync(path.join(STAGE, 'node'))
  fs.copyFileSync(node.file, path.join(STAGE, 'node', 'node.exe'))
  console.log('node.exe ' + NODE_VERSION + ' for Windows x64: ' + node.checks.join('; ') + '.')

  const hubPkg = JSON.parse(fs.readFileSync(path.join(STAGE, 'hub', 'package.json'), 'utf8'))
  const manifest = await copy.makeManifest(STAGE, { extension: base.version, hub: hubPkg.version, node: NODE_VERSION })
  fs.writeFileSync(path.join(STAGE, copy.MANIFEST), JSON.stringify(manifest, null, 1) + '\n')
  console.log('files.json: ' + Object.keys(manifest.files).length + ' files listed with size and SHA-256.')
  console.log('Staged in ' + path.relative(process.cwd(), STAGE) + '.')
  if (!opts.pack) return

  const out = path.join(DIST, base.name + '-' + base.version + '-' + TARGET + '.vsix')
  fs.rmSync(out, { force: true })
  const vsce = path.join(ROOT, 'node_modules', '@vscode', 'vsce', 'vsce')
  if (!fs.existsSync(vsce)) throw new Error('vsce is not installed: run npm install in extension/ first')
  const r = cp.spawnSync(process.execPath, [vsce, 'package', '--no-dependencies', '--target', TARGET, '--out', out], { cwd: STAGE, stdio: 'inherit', windowsHide: true })
  if (r.status !== 0) throw new Error('vsce failed (exit ' + r.status + ')')

  const names = zipList(out)
  const problems = checkList(names, manifest, { icon })
  if (problems.length) throw new Error('the package is not right: ' + problems.join('; '))
  const un = fs.mkdtempSync(path.join(os.tmpdir(), 'awaydesk-vsix-'))
  try {
    const x = cp.spawnSync(tarProgram(), ['-xf', out, '-C', un], { encoding: 'utf8', windowsHide: true })
    if (x.status !== 0) throw new Error('could not unpack the package to check it: ' + (x.stderr || '').trim())
    const c = await copy.checkCopy(path.join(un, 'extension'), JSON.parse(fs.readFileSync(path.join(un, 'extension', copy.MANIFEST), 'utf8')))
    if (!c.ok) throw new Error('the unpacked package does not match files.json: ' + c.bad.slice(0, 5).join(', '))
    console.log('Unpacked, every file of the Hub and node.exe in it matches files.json.')
  } finally { fs.rmSync(un, { recursive: true, force: true, maxRetries: 5 }) }
  const size = fs.statSync(out).size
  console.log('Package: ' + path.relative(process.cwd(), out) + ', ' + (size / 1e6).toFixed(1) + ' MB (' + size + ' bytes), ' + names.length + ' entries; ' +
    'the extension, the Hub and node.exe are in it, and nothing from tests or the phone app\'s sources. ' + ((Date.now() - t0) / 1000).toFixed(0) + ' s.')
}

function tarProgram() {
  const windows = process.platform === 'win32' && (process.env.SystemRoot || process.env.windir)
  const own = windows && path.join(windows, 'System32', 'tar.exe')
  return own && fs.existsSync(own) ? own : 'tar'
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error('build failed: ' + e.message); process.exit(1) })
}

module.exports = { stagedManifest, zipList, checkList, tarProgram, NODE_VERSION, NODE_SHA256, PAYLOAD, ICON }
