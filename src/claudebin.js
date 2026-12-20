const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const OVERRIDE = 'CLAUDE_HUB_CLAUDE'
const EDITOR_DIRS = require('./switcher').EXTENSION_DIRS
const SOURCES = { override: 'override', vscode: 'vscode-extension', standalone: 'standalone', sdk: 'agent-sdk' }

const parse = (v) => { const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || '')); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null }
function compare(a, b) {
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}

const exe = (platform) => (platform === 'win32' ? 'claude.exe' : 'claude')
const isFile = (f) => { try { return fs.statSync(f).isFile() } catch { return false } }

function sdkInfo(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), 'utf8'))
    return { version: pkg.version || null, claudeCodeVersion: parse(pkg.claudeCodeVersion) ? pkg.claudeCodeVersion : null }
  } catch { return null }
}

const versionCache = new Map()

function runVersion(file) {
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env)
    for (const k of ['CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'ELECTRON_RUN_AS_NODE']) delete env[k]
    let child
    try {
      child = cp.execFile(file, ['--version'], { timeout: 10000, windowsHide: true, shell: false, env, maxBuffer: 64 * 1024 }, (err, stdout) => {
        const m = /(\d+\.\d+\.\d+)/.exec(String(stdout || ''))
        resolve(m ? m[1] : null)
      })
    } catch { resolve(null); return }
    if (child && child.stdin) child.stdin.end()
  })
}

async function versionByRunning(file, run) {
  let key = file
  try { const s = fs.statSync(file); key = file + '|' + s.size + '|' + s.mtimeMs } catch {  }
  if (!run && versionCache.has(key)) return versionCache.get(key)
  const v = await (run || runVersion)(file)
  if (!run) versionCache.set(key, v)
  return v
}

function vscodePrograms(home, platform, arch) {
  const found = []
  const a = arch || process.arch
  for (const rel of EDITOR_DIRS) {
    const dir = path.join(home, rel)
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const n of names) {
      const m = /^anthropic\.claude-code-(\d+\.\d+\.\d+)(?:-(.+))?$/.exec(n)
      if (!m) continue
      if (m[2] && !m[2].startsWith(platform + '-')) continue
      if (m[2] && platform === 'darwin' && a === 'x64' && m[2] === 'darwin-arm64') continue
      const file = path.join(dir, n, 'resources', 'native-binary', exe(platform))
      if (isFile(file)) found.push({ path: file, version: m[1], source: SOURCES.vscode, editor: rel.split('/')[0], own: !m[2] || m[2] === platform + '-' + a })
    }
  }
  return found.sort((x, y) => compare(y.version, x.version) || (y.own ? 1 : 0) - (x.own ? 1 : 0)).map((c) => { delete c.own; return c })
}

function sdkProgram(root, platform, arch, sdk) {
  if (!sdk) return null
  const names = ['claude-agent-sdk-' + platform + '-' + arch]
  if (platform === 'linux') names.push('claude-agent-sdk-' + platform + '-' + arch + '-musl')
  for (const n of names) {
    const file = path.join(root, 'node_modules', '@anthropic-ai', n, exe(platform))
    if (isFile(file)) return { path: file, version: sdk.claudeCodeVersion, source: SOURCES.sdk }
  }
  return null
}

const NONE_SENTENCE = 'Claude Code isn’t installed on this PC where the Hub can find it. Install Claude Code in VS Code (or the standalone Claude Code), then start the chat again.'
const oldSentence = (v, floor) => 'The Claude Code on this PC is version ' + v + ', older than the ' + floor + ' the Hub needs. Update Claude Code (in VS Code: Extensions, Claude Code, Update), then start the chat again.'
const MISSING_SENTENCE = (name) => 'The Claude Code program named in ' + OVERRIDE + ' isn’t there: ' + name + '. Fix or remove that setting, then start the chat again.'

async function find(o) {
  const opt = o || {}
  const env = opt.env || process.env
  const home = opt.home || os.homedir()
  const platform = opt.platform || process.platform
  const arch = opt.arch || process.arch
  const root = opt.root || ROOT
  const sdk = sdkInfo(root)
  const floor = sdk && sdk.claudeCodeVersion
  const base = { sdk: sdk ? sdk.version : null, floor: floor || null }
  const no = (problem, sentence, seen) => Object.assign({ found: false, path: null, version: null, source: null }, base, { problem, sentence, seen: seen || [] })

  const named = env[OVERRIDE]
  if (named) {
    const file = path.resolve(named)
    if (!isFile(file)) return no('override-missing', MISSING_SENTENCE(file))
    return Object.assign({ found: true, path: file, version: await versionByRunning(file, opt.run), source: SOURCES.override }, base)
  }

  const seen = []
  const fits = (c) => !!c.version && (!floor || compare(c.version, floor) >= 0)
  const candidates = vscodePrograms(home, platform, arch)
  const standalone = [path.join(home, '.local', 'bin', exe(platform))].concat(platform === 'darwin' ? ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'] : [])
  for (const s of standalone) if (isFile(s)) candidates.push({ path: s, version: null, source: SOURCES.standalone })
  const own = sdkProgram(root, platform, arch, sdk)
  if (own) candidates.push(own)
  for (const c of candidates) {
    if (c.source === SOURCES.standalone) c.version = await versionByRunning(c.path, opt.run)
    if (fits(c)) {
      const r = { found: true, path: c.path, version: c.version, source: c.source }
      if (c.editor) r.editor = c.editor
      return Object.assign(r, base)
    }
    seen.push({ path: c.path, version: c.version, source: c.source })
  }
  const known = seen.filter((c) => c.version)
  if (known.length) {
    const best = known.slice().sort((a, b) => compare(b.version, a.version))[0]
    return no('old', oldSentence(best.version, floor), seen)
  }
  return no('none', NONE_SENTENCE, seen)
}

module.exports = { find, compare, sdkInfo, vscodePrograms, OVERRIDE, SOURCES, NONE_SENTENCE }

if (require.main === module) {
  find().then((r) => console.log(JSON.stringify(r, null, 2)))
}
