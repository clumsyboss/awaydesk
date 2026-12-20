const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { check } = w

const WORKFLOWS = path.join(__dirname, '..', '..', '.github', 'workflows')
const read = (name) => fs.readFileSync(path.join(WORKFLOWS, name), 'utf8').replace(/\r\n/g, '\n')

function stepScript(text, step) {
  const lines = text.split('\n')
  const at = lines.findIndex((l) => l.trim() === '- name: ' + step)
  if (at < 0) return null
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|$/.test(l))
  if (run < 0) return null
  const out = []
  let indent = null
  for (let i = run + 1; i < lines.length; i++) {
    const l = lines[i]
    if (l.trim() === '') { out.push(''); continue }
    const n = l.length - l.trimStart().length
    if (indent === null) indent = n
    if (n < indent) break
    out.push(l.slice(indent))
  }
  return out.join('\n')
}

function zip(files) {
  const parts = []
  const central = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8')
    const n = Buffer.from(name, 'utf8')
    const crc = zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16)
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42)
    parts.push(local, n, data)
    central.push(c, n)
    offset += 30 + n.length + data.length
  }
  const dir = Buffer.concat(central)
  const end = Buffer.alloc(22)
  const count = Object.keys(files).length
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10)
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, dir, end])
}

const manifest = (version, target) => '<?xml version="1.0" encoding="utf-8"?>\n<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">\n' +
  '  <Metadata>\n    <Identity Language="en-US" Id="awaydesk" Version="' + version + '" Publisher="clumsyboss"' + (target ? ' TargetPlatform="' + target + '"' : '') + '/>\n  </Metadata>\n</PackageManifest>\n'

const have = (prog, arg) => cp.spawnSync(prog, [arg], { encoding: 'utf8' }).status === 0

function runChecks(script, packages, tag) {
  const dir = fs.mkdtempSync(path.join(w.WORLD, 'wf-'))
  fs.mkdirSync(path.join(dir, 'dist'))
  for (const [file, [version, target]] of Object.entries(packages)) fs.writeFileSync(path.join(dir, 'dist', file), zip({ 'extension.vsixmanifest': manifest(version, target) }))
  const body = script.split('\n').filter((l) => !/^gh release download /.test(l)).join('\n')
  const r = cp.spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', body], { cwd: dir, env: Object.assign({}, process.env, { TAG: tag }), encoding: 'utf8' })
  return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') }
}

const GOOD = { 'awaydesk-0.3.0-win32-x64.vsix': ['0.3.0', 'win32-x64'], 'awaydesk-0.3.0-darwin-arm64.vsix': ['0.3.0', 'darwin-arm64'], 'awaydesk-0.3.0-darwin-x64.vsix': ['0.3.0', 'darwin-x64'] }

async function main() {
  const pub = read('publish.yml')
  const ovsx = read('publish-openvsx.yml')

  console.log('-- a run again after a publish that stopped half way --')
  check('the Marketplace: vsce publish skips a package it already has', /vsce@[\d.]+ publish --oidc --skip-duplicate --packagePath /.test(pub))
  check('Open VSX: ovsx publish skips a package it already has', /ovsx@[\d.]+ publish --skip-duplicate --packagePath "\$f"/.test(ovsx))
  check('both send every package the release carries (one, or three once Awaydesk runs on Macs)',
    /publish --oidc --skip-duplicate --packagePath dist\/\*\.vsix\s*$/m.test(pub) && /for f in dist\/\*\.vsix; do/.test(ovsx))

  console.log('-- each package checked by what is written inside it --')
  const a = stepScript(pub, 'Download the release\'s .vsix')
  const b = stepScript(ovsx, 'Download the release\'s .vsix')
  check('both workflows check the release the same way', a && b && a === b)
  if (!have('bash', '--version') || !have('unzip', '-v')) {
    console.log('  (bash or unzip is not on this system: the checks themselves are not run here; GitHub\'s runners have both)')
    return w.done()
  }
  const good = runChecks(a, GOOD, 'v0.3.0')
  check('three packages, each for the system its name says, of the release\'s version: fine', good.ok, good.out)
  const twice = runChecks(a, Object.assign({}, GOOD, { 'awaydesk-0.3.0-darwin-x64.vsix': ['0.3.0', 'darwin-arm64'] }), 'v0.3.0')
  check('the Apple silicon package under the Intel name: stopped, saying so', !twice.ok && /darwin-x64\.vsix is named for darwin-x64 but is built for darwin-arm64/.test(twice.out), twice.out)
  const none = runChecks(a, Object.assign({}, GOOD, { 'awaydesk-0.3.0-win32-x64.vsix': ['0.3.0', null] }), 'v0.3.0')
  check('a package for no system in particular: stopped', !none.ok && /built for no system/.test(none.out), none.out)
  const old = runChecks(a, Object.assign({}, GOOD, { 'awaydesk-0.3.0-darwin-arm64.vsix': ['0.2.1', 'darwin-arm64'] }), 'v0.3.0')
  check('a package of another version than the release: stopped', !old.ok && /is version 0\.2\.1, but the release is v0\.3\.0/.test(old.out), old.out)
  const WIN = { 'awaydesk-0.3.0-win32-x64.vsix': ['0.3.0', 'win32-x64'] }
  const winOnly = runChecks(a, WIN, 'v0.3.0')
  check('the Windows package alone: fine', winOnly.ok, winOnly.out)
  const winOld = runChecks(a, { 'awaydesk-0.3.0-win32-x64.vsix': ['0.2.1', 'win32-x64'] }, 'v0.3.0')
  check('the Windows package alone, of another version: stopped', !winOld.ok && /is version 0\.2\.1, but the release is v0\.3\.0/.test(winOld.out), winOld.out)
  const two = runChecks(a, Object.assign({}, WIN, { 'awaydesk-0.3.0-darwin-arm64.vsix': ['0.3.0', 'darwin-arm64'] }), 'v0.3.0')
  check('one macOS package without the other: stopped', !two.ok && /both macOS packages \(darwin-arm64 and darwin-x64\) or neither/.test(two.out), two.out)
  const noWin = runChecks(a, { 'awaydesk-0.3.0-darwin-arm64.vsix': ['0.3.0', 'darwin-arm64'], 'awaydesk-0.3.0-darwin-x64.vsix': ['0.3.0', 'darwin-x64'] }, 'v0.3.0')
  check('no Windows package: stopped', !noWin.ok && /exactly one \.vsix for win32-x64/.test(noWin.out), noWin.out)
  const nothing = runChecks(a, {}, 'v0.3.0')
  check('no package at all: stopped', !nothing.ok && /exactly one \.vsix for win32-x64/.test(nothing.out), nothing.out)
  const linux = runChecks(a, Object.assign({}, WIN, { 'awaydesk-0.3.0-linux-x64.vsix': ['0.3.0', 'linux-x64'] }), 'v0.3.0')
  check('a package for another system: stopped', !linux.ok && /another system than win32-x64, darwin-arm64 or darwin-x64/.test(linux.out), linux.out)
  const winTwice = runChecks(a, Object.assign({}, WIN, { 'awaydesk-0.3.0-b-win32-x64.vsix': ['0.3.0', 'win32-x64'] }), 'v0.3.0')
  check('two Windows packages: stopped', !winTwice.ok && /exactly one \.vsix for win32-x64/.test(winTwice.out), winTwice.out)
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
