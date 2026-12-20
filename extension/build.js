#!/usr/bin/env node
const cp = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const https = require('https')
const os = require('os')
const path = require('path')
const zlib = require('zlib')
const copy = require('./lib/copy')

const ROOT = __dirname
const HUB_SRC = path.join(ROOT, '..')
const DIST = path.join(ROOT, 'dist')
const STAGES = path.join(DIST, 'stage')
const CACHE = path.join(ROOT, '.cache')

const NODE_VERSION = 'v22.23.5'
const NODE_BASE = 'https://nodejs.org/dist/' + NODE_VERSION + '/'
const NPM = 'node/lib/node_modules/npm'
const NPM_BINS = { 'node/bin/npm': 'npm-cli.js', 'node/bin/npx': 'npx-cli.js' }

function npmLauncher(cli) {
  return '#!/bin/sh\n' +
    '# Awaydesk\'s npm, run with the Node beside this file, wherever its folder is (in Node\'s own release this is a link).\n' +
    'here=$(dirname "$0")\n' +
    'exec "$here/node" "$here/../lib/node_modules/npm/bin/' + cli + '" "$@"\n'
}
const TARGETS = {
  'win32-x64': { system: 'Windows x64', file: 'win-x64/node.exe', sha256: '247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a', node: 'node/node.exe' },
  'darwin-arm64': { system: 'macOS on Apple silicon', file: 'node-' + NODE_VERSION + '-darwin-arm64.tar.gz', sha256: 'e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d', node: 'node/bin/node',
    inside: 'node-' + NODE_VERSION + '-darwin-arm64/bin/node', npm: NPM, npmInside: 'node-' + NODE_VERSION + '-darwin-arm64/lib/node_modules/npm' },
  'darwin-x64': { system: 'macOS on Intel', file: 'node-' + NODE_VERSION + '-darwin-x64.tar.gz', sha256: 'c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422', node: 'node/bin/node',
    inside: 'node-' + NODE_VERSION + '-darwin-x64/bin/node', npm: NPM, npmInside: 'node-' + NODE_VERSION + '-darwin-x64/lib/node_modules/npm' },
}
const NODE_SHA256 = TARGETS['win32-x64'].sha256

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

function listedSha(sums, file) {
  const line = String(sums).split(/\r?\n/).find((l) => { const parts = l.trim().split(/\s+/); return parts.length === 2 && parts[1] === file })
  return line ? line.trim().split(/\s+/)[0] : null
}

function tarFiles(gz, prefix) {
  const b = zlib.gunzipSync(gz)
  const out = []
  const str = (at, len) => { const s = b.toString('utf8', at, at + len); const z = s.indexOf('\0'); return z < 0 ? s : s.slice(0, z) }
  const oct = (at, len) => parseInt(str(at, len).trim() || '0', 8)
  let at = 0
  let longName = null
  while (at + 512 <= b.length) {
    if (b[at] === 0 && b.subarray(at, at + 512).every((x) => x === 0)) break
    const size = oct(at + 124, 12)
    const type = String.fromCharCode(b[at + 156] || 48)
    const body = at + 512
    const next = body + Math.ceil(size / 512) * 512
    if (type === 'x' || type === 'L') {
      const text = b.toString('utf8', body, body + size)
      if (type === 'L') longName = text.replace(/\0+$/, '')
      else { const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text); if (m) longName = m[1] }
      at = next
      continue
    }
    if (type === 'g') { at = next; continue }
    const pre = str(at + 345, 155)
    const name = (longName || (pre ? pre + '/' : '') + str(at, 100)).replace(/^\.\//, '')
    longName = null
    if (name.startsWith(prefix + '/')) {
      const rel = name.slice(prefix.length + 1).replace(/\/$/, '')
      if (type === '5') {  } else if (type === '0' || type === '7') {
        if (!rel || rel.split('/').some((x) => x === '..' || x === '.' || x === '')) throw new Error('a strange path in the archive: ' + name)
        out.push({ rel, mode: oct(at + 100, 8) & 0o7777, data: b.subarray(body, body + size) })
      } else throw new Error(name + ' in the archive is not a plain file (type ' + type + ')')
    }
    at = next
  }
  return out
}

async function nodeProgram(target, opts, work) {
  const t = TARGETS[target]
  if (!t) throw new Error('Unknown target ' + target + '; one of ' + Object.keys(TARGETS).join(', '))
  fs.mkdirSync(CACHE, { recursive: true })
  const file = path.join(CACHE, t.inside ? t.file : 'node-' + NODE_VERSION + '-win-x64.exe')
  const sumsFile = path.join(CACHE, 'SHASUMS256-' + NODE_VERSION + '.txt')
  if (!fs.existsSync(sumsFile)) fs.writeFileSync(sumsFile, await get(NODE_BASE + 'SHASUMS256.txt'))
  const sums = fs.readFileSync(sumsFile, 'utf8')
  const listed = listedSha(sums, t.file)
  if (listed !== t.sha256) throw new Error('SHASUMS256.txt of Node ' + NODE_VERSION + ' lists ' + listed + ' for ' + t.file + ', not the pinned ' + t.sha256)
  if (!fs.existsSync(file)) {
    const buf = await get(NODE_BASE + t.file)
    if (sha256(buf) !== t.sha256) throw new Error('The ' + t.file + ' downloaded from nodejs.org does not match its SHA-256.')
    fs.writeFileSync(file, buf)
  }
  const have = sha256(fs.readFileSync(file))
  if (have !== t.sha256) { fs.rmSync(file); throw new Error('The cached ' + t.file + ' did not match its SHA-256 and was deleted; run the build again.') }
  const checks = ['SHA-256 of ' + t.file + ' matches the pinned value and the one in Node ' + NODE_VERSION + '\'s SHASUMS256.txt']
  let program = file
  if (t.inside) {
    fs.mkdirSync(work, { recursive: true })
    const x = cp.spawnSync(tarProgram(), ['-xzf', file, '-C', work, t.inside], { encoding: 'utf8', windowsHide: true })
    program = path.join(work, ...t.inside.split('/'))
    if (x.status !== 0 || !fs.existsSync(program)) throw new Error('Could not take ' + t.inside + ' out of ' + t.file + ': ' + ((x.stderr || '') + (x.error ? x.error.message : '')).trim())
    if (!isMachO(fs.readFileSync(program).subarray(0, 8), target)) throw new Error(t.inside + ' in ' + t.file + ' is not a macOS program for ' + target + '.')
    checks.push('bin/node taken out of it is a macOS program for ' + (target === 'darwin-arm64' ? 'arm64' : 'x64'))
  }
  let npm = null
  if (t.npmInside) {
    npm = tarFiles(fs.readFileSync(file), t.npmInside)
    if (!npm.some((f) => f.rel === 'bin/npm-cli.js') || !npm.some((f) => f.rel === 'package.json')) throw new Error('npm in ' + t.file + ' has no bin/npm-cli.js or package.json')
    checks.push('npm ' + JSON.parse(npm.find((f) => f.rel === 'package.json').data.toString('utf8')).version + ' taken out of it (' + npm.length + ' files)')
  }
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
  return { file: program, checks, npm }
}

function isMachO(head, target) {
  if (!head || head.length < 8 || head.readUInt32LE(0) !== 0xfeedfacf) return false
  const cpu = head.readUInt32LE(4)
  return target === 'darwin-arm64' ? cpu === 0x0100000c : target === 'darwin-x64' ? cpu === 0x01000007 : false
}

function stagedManifest(base, o) {
  const out = JSON.parse(JSON.stringify(base))
  delete out.devDependencies
  out.scripts = { 'vscode:uninstall': base.scripts['vscode:uninstall'] }
  if (o && o.icon) out.icon = ICON
  else delete out.icon
  return out
}

function zipEntries(file) {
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
  const entries = []
  for (let n = 0; n < count; n++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip entry ' + n)
    const nameLen = b.readUInt16LE(at + 28)
    const extraLen = b.readUInt16LE(at + 30)
    const commentLen = b.readUInt16LE(at + 32)
    const unix = b[at + 5] === 3
    entries.push({ name: b.toString('utf8', at + 46, at + 46 + nameLen), mode: unix ? b.readUInt32LE(at + 38) >>> 16 : 0, at })
    at += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function zipList(file) {
  return zipEntries(file).map((e) => e.name)
}

function setUnixMode(file, names, mode) {
  const want = new Set(names)
  const b = fs.readFileSync(file)
  let marked = 0
  for (const e of zipEntries(file)) {
    if (!want.has(e.name)) continue
    b[e.at + 5] = 3
    b.writeUInt32LE(((0o100000 | (mode & 0o7777)) << 16) >>> 0, e.at + 38)
    marked++
  }
  fs.writeFileSync(file, b)
  return marked
}

function checkList(names, manifest, o) {
  o = o || {}
  const target = o.target || 'win32-x64'
  const t = TARGETS[target]
  const problems = []
  const has = new Set(names)
  if (!t) return ['unknown target ' + target]
  if (o && o.icon && !has.has('extension/' + ICON)) problems.push('missing extension/' + ICON)
  for (const f of ['extension/package.json', 'extension/extension.js', 'extension/files.json', 'extension/scripts/uninstall.js', 'extension/lib/life.js',
    'extension/lib/remote.js', 'extension/lib/remote-access.js', 'extension/lib/remote-contract.js', 'extension/lib/qr.js', 'extension/lib/vendor/uqr.cjs', 'extension/media/first-time-text.json',
    'extension/' + t.node, 'extension/hub/src/server.js', 'extension/hub/src/launch.js', 'extension/hub/src/remove.js', 'extension/hub/web/dist/index.html']) {
    if (!has.has(f)) problems.push('missing ' + f)
  }
  const others = [...new Set(Object.values(TARGETS).map((x) => x.node))].filter((n) => n !== t.node && has.has('extension/' + n))
  if (others.length) problems.push('a Node program for another system is in it: ' + others.join(', '))
  const nodeOwn = (rel) => rel === t.node || (!!t.npm && (rel.startsWith(t.npm + '/') || Object.prototype.hasOwnProperty.call(NPM_BINS, rel)))
  if (Object.keys(manifest.files).some((rel) => /^node\//.test(rel) && !nodeOwn(rel))) problems.push('files.json lists a Node file other than ' + t.node + (t.npm ? ' and npm' : ''))
  if (t.npm && !has.has('extension/' + t.npm + '/bin/npm-cli.js')) problems.push('missing extension/' + t.npm + '/bin/npm-cli.js')
  if (t.npm) {
    for (const bin of Object.keys(NPM_BINS)) {
      if (!has.has('extension/' + bin)) problems.push('missing extension/' + bin)
      else if (o.modes && ((o.modes.get('extension/' + bin) || 0) & 0o111) !== 0o111) problems.push('extension/' + bin + ' is not marked as a program that may run')
    }
  }
  const stray = names.filter((n) => /^extension\/node\//.test(n) && !nodeOwn(n.slice('extension/'.length)))
  if (stray.length) problems.push('a Node file that should not be in it: ' + stray.slice(0, 3).join(', '))
  if (o.modes && target.startsWith('darwin') && ((o.modes.get('extension/' + t.node) || 0) & 0o111) !== 0o111) problems.push('extension/' + t.node + ' is not marked as a program that may run')
  const missing = Object.keys(manifest.files).filter((rel) => !has.has('extension/' + rel))
  if (missing.length) problems.push(missing.length + ' files of files.json are not in the package, such as ' + missing.slice(0, 3).join(', '))
  const bad = names.filter((n) => /^extension\/(test|dist|\.cache|node_modules|build\.js)/.test(n) || /claude-agent-sdk-/.test(n) || /^extension\/hub\/(test|web\/src|web\/node_modules|scripts)\//.test(n) ||
    /\/(jsqr|pngjs)\//.test(n))
  if (bad.length) problems.push('should not be in it: ' + bad.slice(0, 5).join(', ') + (bad.length > 5 ? ' and ' + (bad.length - 5) + ' more' : ''))
  return problems
}

function targetsOf(argv) {
  const out = []
  argv.forEach((a, i) => { if (a === '--target' && argv[i + 1]) out.push(argv[i + 1]) })
  for (const t of out) if (!TARGETS[t]) throw new Error('Unknown target ' + t + '; one of ' + Object.keys(TARGETS).join(', '))
  return out.length ? [...new Set(out)] : Object.keys(TARGETS)
}

async function main(argv) {
  const opts = { pack: !argv.includes('--no-package'), nodeKeys: null }
  const k = argv.indexOf('--node-keys')
  if (k >= 0) opts.nodeKeys = argv[k + 1]
  const targets = targetsOf(argv)
  for (const target of targets) {
    console.log('== ' + target + ' (' + TARGETS[target].system + ')')
    await buildOne(target, opts)
  }
}

async function buildOne(target, opts) {
  const t = TARGETS[target]
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const t0 = Date.now()
  const STAGE = path.join(STAGES, target)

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

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'awaydesk-node-'))
  let npmPrograms = []
  try {
    const node = await nodeProgram(target, opts, work)
    const dest = path.join(STAGE, ...t.node.split('/'))
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(node.file, dest)
    if (target.startsWith('darwin')) fs.chmodSync(dest, 0o755)
    if (node.npm) {
      for (const f of node.npm) {
        const to = path.join(STAGE, ...t.npm.split('/'), ...f.rel.split('/'))
        fs.mkdirSync(path.dirname(to), { recursive: true })
        fs.writeFileSync(to, f.data)
        if (process.platform !== 'win32') fs.chmodSync(to, f.mode & 0o111 ? 0o755 : 0o644)
      }
      npmPrograms = node.npm.filter((f) => f.mode & 0o111).map((f) => 'extension/' + t.npm + '/' + f.rel)
      for (const [bin, cli] of Object.entries(NPM_BINS)) {
        if (!node.npm.some((f) => f.rel === 'bin/' + cli)) throw new Error('npm in ' + t.file + ' has no bin/' + cli)
        const to = path.join(STAGE, ...bin.split('/'))
        fs.writeFileSync(to, npmLauncher(cli))
        if (process.platform !== 'win32') fs.chmodSync(to, 0o755)
        npmPrograms.push('extension/' + bin)
      }
    }
    console.log(t.node + ' ' + NODE_VERSION + ' for ' + t.system + ': ' + node.checks.join('; ') + '.')
  } finally { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }) }

  const hubPkg = JSON.parse(fs.readFileSync(path.join(STAGE, 'hub', 'package.json'), 'utf8'))
  const manifest = await copy.makeManifest(STAGE, { extension: base.version, hub: hubPkg.version, node: NODE_VERSION, target })
  fs.writeFileSync(path.join(STAGE, copy.MANIFEST), JSON.stringify(manifest, null, 1) + '\n')
  console.log('files.json: ' + Object.keys(manifest.files).length + ' files listed with size and SHA-256.')
  console.log('Staged in ' + path.relative(process.cwd(), STAGE) + '.')
  if (!opts.pack) return

  const out = path.join(DIST, base.name + '-' + base.version + '-' + target + '.vsix')
  fs.rmSync(out, { force: true })
  const vsce = path.join(ROOT, 'node_modules', '@vscode', 'vsce', 'vsce')
  if (!fs.existsSync(vsce)) throw new Error('vsce is not installed: run npm install in extension/ first')
  const r = cp.spawnSync(process.execPath, [vsce, 'package', '--no-dependencies', '--target', target, '--out', out], { cwd: STAGE, stdio: 'inherit', windowsHide: true })
  if (r.status !== 0) throw new Error('vsce failed (exit ' + r.status + ')')
  if (target.startsWith('darwin') && setUnixMode(out, ['extension/' + t.node].concat(npmPrograms), 0o755) !== 1 + npmPrograms.length) throw new Error('could not mark extension/' + t.node + ' and npm\'s programs in the package as programs')

  const entries = zipEntries(out)
  const names = entries.map((e) => e.name)
  const problems = checkList(names, manifest, { icon, target, modes: new Map(entries.map((e) => [e.name, e.mode])) })
  if (problems.length) throw new Error('the package is not right: ' + problems.join('; '))
  const un = fs.mkdtempSync(path.join(os.tmpdir(), 'awaydesk-vsix-'))
  try {
    const x = cp.spawnSync(tarProgram(), ['-xf', out, '-C', un], { encoding: 'utf8', windowsHide: true })
    if (x.status !== 0) throw new Error('could not unpack the package to check it: ' + (x.stderr || '').trim())
    const c = await copy.checkCopy(path.join(un, 'extension'), JSON.parse(fs.readFileSync(path.join(un, 'extension', copy.MANIFEST), 'utf8')))
    if (!c.ok) throw new Error('the unpacked package does not match files.json: ' + c.bad.slice(0, 5).join(', '))
    console.log('Unpacked, every file of the Hub and ' + t.node + ' in it matches files.json.')
  } finally { fs.rmSync(un, { recursive: true, force: true, maxRetries: 5 }) }
  const size = fs.statSync(out).size
  console.log('Package: ' + path.relative(process.cwd(), out) + ', ' + (size / 1e6).toFixed(1) + ' MB (' + size + ' bytes), ' + names.length + ' entries; ' +
    'the extension, the Hub and ' + t.node + ' are in it, and nothing from tests or the phone app\'s sources. ' + ((Date.now() - t0) / 1000).toFixed(0) + ' s.')
}

function tarProgram() {
  const windows = process.platform === 'win32' && (process.env.SystemRoot || process.env.windir)
  const own = windows && path.join(windows, 'System32', 'tar.exe')
  return own && fs.existsSync(own) ? own : 'tar'
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error('build failed: ' + e.message); process.exit(1) })
}

module.exports = { stagedManifest, zipList, zipEntries, setUnixMode, checkList, tarProgram, listedSha, isMachO, targetsOf, tarFiles, npmLauncher, NPM, NPM_BINS, NODE_VERSION, NODE_SHA256, TARGETS, PAYLOAD, ICON }
