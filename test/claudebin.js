const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')

for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) assert.ok(!process.env[k], k + ' must be unset')
assert.ok(process.env.CLAUDE_HUB_HOME && inTemp(process.env.CLAUDE_HUB_HOME), 'CLAUDE_HUB_HOME must be a temp folder (run from test/run.js)')

const B = require('../src/claudebin')
const { Hub } = require('../src/sessions')
const inbox = require('../src/inbox')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-claudebin-'))
const touch = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'not a real program') }
const ext = (home, rel, name) => path.join(home, rel, name, 'resources', 'native-binary', 'claude.exe')

function hubRoot(name, cc, withProgram) {
  const root = path.join(tmp, name)
  const sdk = path.join(root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk')
  fs.mkdirSync(sdk, { recursive: true })
  fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-agent-sdk', version: '0.3.316', claudeCodeVersion: cc }))
  if (withProgram) touch(path.join(root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-win32-x64', 'claude.exe'))
  return root
}

async function main() {
  console.log('the Claude Code program on this PC')
  const base = { platform: 'win32', arch: 'x64', env: {} }
  const ran = []
  const run = (v) => async (file) => { ran.push(file); return v }

  {
    const home = path.join(tmp, 'h-empty')
    fs.mkdirSync(home)
    const r = await B.find(Object.assign({}, base, { home, root: hubRoot('root-bare', '2.1.316', false) }))
    check('with no program anywhere nothing is found, with one plain sentence that says what to do', !r.found && r.path === null && r.problem === 'none' && /Install Claude Code/.test(r.sentence) && !/\n/.test(r.sentence))
    check('the floor is the Claude Code version the Agent SDK was built with', r.floor === '2.1.316' && r.sdk === '0.3.316')
  }

  const home = path.join(tmp, 'h-full')
  touch(ext(home, '.vscode/extensions', 'anthropic.claude-code-2.1.330-win32-x64'))
  touch(ext(home, '.vscode/extensions', 'anthropic.claude-code-2.1.332-win32-x64'))
  touch(ext(home, '.vscode-insiders/extensions', 'anthropic.claude-code-2.1.340-win32-x64'))
  fs.mkdirSync(path.join(home, '.vscode/extensions', 'anthropic.claude-code-2.1.399-win32-x64'), { recursive: true })
  touch(ext(home, '.vscode/extensions', 'someone.claude-code-2.1.500-win32-x64'))
  touch(path.join(home, '.local', 'bin', 'claude.exe'))
  const root = hubRoot('root-dev', '2.1.316', true)
  {
    ran.length = 0
    const r = await B.find(Object.assign({}, base, { home, root, run: run('2.1.325') }))
    check('the newest VS Code extension program is used (Insiders counts, a folder without a program and another publisher do not)',
      r.found && r.version === '2.1.340' && r.source === 'vscode-extension' && r.editor === '.vscode-insiders' && r.path === ext(home, '.vscode-insiders/extensions', 'anthropic.claude-code-2.1.340-win32-x64'))
    check('its version comes from its folder name: nothing is run', ran.length === 0)
  }
  {
    const r = await B.find(Object.assign({}, base, { home, root: hubRoot('root-new', '2.1.335', true), run: run('2.1.336') }))
    check('with a higher floor the newest extension program still fits and is used', r.found && r.version === '2.1.340' && r.source === 'vscode-extension')
    const r2 = await B.find(Object.assign({}, base, { home, root: hubRoot('root-newer', '2.1.341', false), run: run('2.1.341') }))
    check('then the standalone install, its version read by running it with --version', r2.found && r2.source === 'standalone' && r2.version === '2.1.341' && r2.path === path.join(home, '.local', 'bin', 'claude.exe'))
    const r3 = await B.find(Object.assign({}, base, { home, root: hubRoot('root-newest', '2.1.350', true), run: run('2.1.325') }))
    check('then the Agent SDK\'s own program, at its own version', r3.found && r3.source === 'agent-sdk' && r3.version === '2.1.350' && /claude-agent-sdk-win32-x64/.test(r3.path))
    const r4 = await B.find(Object.assign({}, base, { home, root: hubRoot('root-future', '2.2.0', false), run: run('2.1.325') }))
    check('all of them too old: not found, and the sentence names the newest version and the floor', !r4.found && r4.problem === 'old' && /2\.1\.340/.test(r4.sentence) && /2\.2\.0/.test(r4.sentence) && /Update Claude Code/.test(r4.sentence) && r4.seen.length === 4)
    const unread = path.join(tmp, 'h-unread')
    touch(path.join(unread, '.local', 'bin', 'claude.exe'))
    const r5 = await B.find(Object.assign({}, base, { home: unread, root: hubRoot('root-x', '2.1.316', false), run: run(null) }))
    check('a standalone program whose version can not be read is not used', !r5.found && r5.problem === 'none' && r5.seen.length === 1)
  }
  {
    const h = path.join(tmp, 'h-standalone')
    touch(path.join(h, '.local', 'bin', 'claude.exe'))
    const r = await B.find(Object.assign({}, base, { home: h, root, run: run('2.1.325') }))
    check('without the extension the standalone install is used', r.found && r.source === 'standalone' && r.version === '2.1.325')
    const r2 = await B.find(Object.assign({}, base, { home: path.join(tmp, 'h-empty'), root }))
    check('without either the Agent SDK\'s own program is used when it is installed', r2.found && r2.source === 'agent-sdk' && r2.version === '2.1.316')
  }
  {
    const named = path.join(tmp, 'odd place', 'my claude.exe')
    touch(named)
    const r = await B.find(Object.assign({}, base, { home, root, env: { CLAUDE_HUB_CLAUDE: named }, run: run('2.0.1') }))
    check('CLAUDE_HUB_CLAUDE wins over everything, used as it is, its version read', r.found && r.source === 'override' && r.path === named && r.version === '2.0.1')
    const r2 = await B.find(Object.assign({}, base, { home, root, env: { CLAUDE_HUB_CLAUDE: path.join(tmp, 'gone.exe') } }))
    check('CLAUDE_HUB_CLAUDE naming nothing: not found, and the sentence says so', !r2.found && r2.problem === 'override-missing' && /CLAUDE_HUB_CLAUDE/.test(r2.sentence))
  }
  {
    const r = await B.find({ env: { CLAUDE_HUB_CLAUDE: process.execPath }, home, root })
    check('the version of a real program is read by running it with --version', r.found && r.version === process.version.slice(1), JSON.stringify(r.version))
  }
  {
    const h = path.join(tmp, 'h-mac')
    touch(path.join(h, '.vscode/extensions', 'anthropic.claude-code-2.1.333-darwin-arm64', 'resources', 'native-binary', 'claude'))
    const r = await B.find({ platform: 'darwin', arch: 'arm64', env: {}, home: h, root })
    check('on macOS the extension\'s program is "claude"', r.found && r.version === '2.1.333' && /native-binary[\\/]claude$/.test(r.path))
  }
  {
    const h = path.join(tmp, 'h-mac2')
    const prog = (rel, name) => path.join(h, rel, name, 'resources', 'native-binary', 'claude')
    touch(prog('.cursor/extensions', 'anthropic.claude-code-2.1.350-darwin-x64'))
    touch(prog('.windsurf/extensions', 'anthropic.claude-code-2.1.350-darwin-arm64'))
    touch(prog('.vscode-oss/extensions', 'anthropic.claude-code-2.1.360-win32-x64'))
    const arm = await B.find({ platform: 'darwin', arch: 'arm64', env: {}, home: h, root })
    check('Mac (Apple silicon): another system\'s folder passed over, its own build first at the same version, from Windsurf\'s folder',
      arm.found && arm.version === '2.1.350' && arm.path === prog('.windsurf/extensions', 'anthropic.claude-code-2.1.350-darwin-arm64') && arm.editor === '.windsurf', JSON.stringify(arm))
    const intel = await B.find({ platform: 'darwin', arch: 'x64', env: {}, home: h, root })
    check('Mac (Intel): never Apple silicon\'s program; Cursor\'s folder', intel.found && intel.path === prog('.cursor/extensions', 'anthropic.claude-code-2.1.350-darwin-x64') && intel.editor === '.cursor')
    const win = await B.find({ platform: 'win32', arch: 'x64', env: {}, home: h, root })
    check('Windows: a Mac\'s build is passed over', !win.found || win.source !== 'vscode-extension' || /win32-x64/.test(win.path))
  }

  console.log('chats started with the program found')
  const fakeQuery = (log) => ({ options }) => {
    log.options = options
    return (async function* () { yield { type: 'system', subtype: 'init', session_id: 'claude-1', model: 'fake' } })()
  }
  {
    const log = {}
    const found = { found: true, path: 'C:\\made up\\claude.exe', version: '2.1.340', source: 'vscode-extension' }
    const hub = new Hub({ queryFn: fakeQuery(log), claude: async () => found })
    const s = await hub.create({ cwd: tmp, text: 'hello' })
    check('a chat the Hub starts gets the program found as pathToClaudeCodeExecutable', log.options && log.options.pathToClaudeCodeExecutable === found.path && !!s)
    const st = await hub.claudeProgram()
    check('the Hub says which program it uses', st.path === found.path && st.version === '2.1.340')
    hub.closeAll()
  }
  {
    const log = {}
    const none = { found: false, path: null, problem: 'none', sentence: B.NONE_SENTENCE }
    const hub = new Hub({ queryFn: fakeQuery(log), claude: async () => none })
    let err = null
    try { await hub.create({ cwd: tmp, text: 'hello' }) } catch (e) { err = e }
    check('with no program a chat is not started, with the plain sentence, and nothing is left on the list', err && err.message === B.NONE_SENTENCE && err.code === 'NOCLAUDE' && !log.options && hub.list().length === 0)
  }
  {
    const hub = new Hub({ queryFn: fakeQuery({}) })
    const st = await hub.claudeProgram()
    check('a Hub without a stand-in looks on this PC for itself (an answer either way)', typeof st.found === 'boolean')
  }
  {
    const log = {}
    const q = ({ options }) => { log.options = options; return (async function* () { yield { type: 'result', subtype: 'success', is_error: false, result: 'Sent.' } })() }
    await inbox.send({ to: 'chat-1', text: 'hi', queryFn: q, env: {}, claude: { found: true, path: 'C:\\made up\\claude.exe' } })
    check('a message sent to a chat in VS Code runs on the program found too', log.options && log.options.pathToClaudeCodeExecutable === 'C:\\made up\\claude.exe')
    log.options = null
    const r = await inbox.send({ to: 'chat-1', text: 'hi', queryFn: q, env: {}, claude: { found: false, sentence: B.NONE_SENTENCE } })
    check('with no program it is not sent, and the reason is the plain sentence', !r.ok && r.reason === B.NONE_SENTENCE && !log.options)
  }

  console.log('signing in from a device: the program')
  {
    const { PhoneSignIn } = require('../src/signin')
    const home = path.join(tmp, 'signin-home')
    const prog = (rel, name) => path.join(home, rel, name, 'resources', 'native-binary', 'claude')
    touch(prog('.cursor/extensions', 'anthropic.claude-code-2.1.9-darwin-arm64'))
    touch(prog('.cursor/extensions', 'anthropic.claude-code-2.1.8-darwin-x64'))
    touch(prog('.vscode/extensions', 'anthropic.claude-code-2.1.20-win32-x64').replace(/claude$/, 'claude.exe'))
    const asked = []
    const L = { claude: { resolveBin: () => null, bundled: (...a) => { asked.push(a); return [] } } }
    const intel = new PhoneSignIn({ root: tmp, home, platform: 'darwin', arch: 'x64' }).binary(L)
    const arm = new PhoneSignIn({ root: tmp, home, platform: 'darwin', arch: 'arm64' }).binary(L)
    check('Mac: the program inside Claude Code in Cursor, built for this Mac (never Apple silicon\'s on an Intel Mac, never Windows\')',
      intel === prog('.cursor/extensions', 'anthropic.claude-code-2.1.8-darwin-x64') && arm === prog('.cursor/extensions', 'anthropic.claude-code-2.1.9-darwin-arm64') && asked.length === 0, intel + ' / ' + arm)
    const onPath = new PhoneSignIn({ root: tmp, home, platform: 'darwin' }).binary({ claude: { resolveBin: () => '/opt/homebrew/bin/claude' } })
    check('Mac: one found by the Switcher (its PATH, the login shell) comes first', onPath === '/opt/homebrew/bin/claude')
    check('none at all: null', new PhoneSignIn({ root: tmp, home: path.join(tmp, 'nobody'), platform: 'darwin' }).binary({ claude: { resolveBin: () => null, bundled: () => [] } }) === null)
  }

  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  console.log('\n' + passed + ' passed, ' + failed + ' failed\nTEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
