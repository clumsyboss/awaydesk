const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const { execFileSync } = require('child_process')
const WebSocket = require('ws')

assert.ok(process.env.CLAUDE_HUB_PHASE2_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')

const { Files, Jobs, shapeOk, deniedName, parseDiff } = require('../src/files')
const WIN = process.platform === 'win32'

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 3000)
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(10) }
}
async function refusal(fn) {
  try { await fn(); return null } catch (e) { return e && e.message ? { message: e.message, status: e.status } : { message: String(e) } }
}
function rawGet(port, p, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
    }).on('error', reject)
  })
}
const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main'].concat(args), { cwd, stdio: 'pipe', encoding: 'utf8' })
function shortName(p) {
  try {
    const out = execFileSync('cmd', ['/d /c for %I in ("' + p + '") do @echo %~sI'], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true }).trim()
    return out && out.toLowerCase() !== p.toLowerCase() && fs.existsSync(out) ? out : null
  } catch { return null }
}

async function main() {
  const H = fs.realpathSync.native(os.homedir())
  const app = path.join(H, 'code', 'app')
  const repo = path.join(H, 'code', 'repo')
  const elsewhere = path.join(H, 'elsewhere')
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made-up picture')])

  write(path.join(app, 'sub', 'a.js'), 'const a = 1\nconsole.log(a)\n')
  write(path.join(app, 'readme.md'), '# Made-up app\n')
  write(path.join(app, '.env'), 'MADE_UP=1\n')
  write(path.join(app, '.env.local'), 'MADE_UP=1\n')
  write(path.join(app, '.env.example'), 'MADE_UP=\n')
  write(path.join(app, '.env.sample'), 'MADE_UP=\n')
  for (const n of ['server.pem', 'server.key', 'cert.p12', 'cert.pfx', 'id_rsa', 'id_rsa.pub', 'id_ed25519', 'vault.kdbx', '.npmrc', '.pypirc', '.netrc', '.git-credentials', '.credentials.json', 'credentials-prod.json']) write(path.join(app, n), 'made-up')
  write(path.join(app, 'node_modules', 'x', 'index.js'), 'module.exports = 1\n')
  write(path.join(app, '.git', 'config'), '[core]\n')
  write(path.join(app, 'pic.png'), PNG)
  write(path.join(app, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  write(path.join(app, 'data.bin'), Buffer.from([1, 2, 0, 3, 4, 0, 5]))
  write(path.join(app, 'empty.txt'), '')
  const bigLines = 60000
  write(path.join(app, 'big.log'), Array.from({ length: bigLines }, (_, i) => 'made-up log line number ' + (i + 1) + ' ' + 'x'.repeat(20)).join('\n') + '\n')
  const many = path.join(app, 'many')
  fs.mkdirSync(many, { recursive: true })
  for (let i = 0; i < 2005; i++) fs.writeFileSync(path.join(many, 'f' + String(i).padStart(4, '0') + '.txt'), '')
  fs.mkdirSync(path.join(many, 'zdir'))
  write(path.join(elsewhere, 'notes.txt'), 'touched by the chat\n')
  write(path.join(elsewhere, 'other.txt'), 'never touched\n')
  write(path.join(H, '.ssh', 'id_madeup'), 'made-up key')
  write(path.join(H, '.ssh', 'config'), 'Host made-up')
  write(path.join(H, '.aws', 'config'), 'made-up')
  write(path.join(H, '.azure', 'x.json'), '{}')
  write(path.join(H, '.config', 'gh', 'hosts.yml'), 'made-up')
  write(path.join(H, '.docker', 'config.json'), '{}')
  write(path.join(H, '.claude-switcher', 'secret.txt'), 'made-up')
  write(path.join(H, '.claude-hub', 'secret.txt'), 'made-up')
  write(path.join(H, '.claude', 'settings.json'), '{}')
  write(path.join(H, '.claude', '.credentials.json'), '{}')
  write(path.join(H, '.claude', 'projects', 'p1', 'chat.jsonl'), '{}\n')
  write(path.join(H, '.claude', 'projects', 'p1', 'memory', 'MEMORY.md'), '# made-up memory\n')
  write(path.join(H, '.claude', 'plans', 'plan.md'), '# made-up plan\n')
  write(path.join(H, '.claude.json'), '{}')
  write(path.join(H, 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Cookies'), 'made-up')
  write(path.join(H, 'AppData', 'Local', 'Other', 'ok.txt'), 'fine')
  const uploadsDir = path.join(H, '.claude-hub', 'uploads')
  write(path.join(uploadsDir, '11111111-1111-1111-1111-111111111111', 'photo.png'), PNG)

  const transcript = path.join(H, 'transcripts', 'chat.jsonl')
  const ask = (name, input, at, type) => JSON.stringify({ type: type || 'assistant', timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_use', id: 't' + at, name, input }] } }) + '\n'
  const result = (at, isError) => JSON.stringify({ type: 'user', timestamp: new Date(at + 1).toISOString(), message: { role: 'user', content: [Object.assign({ type: 'tool_result', tool_use_id: 't' + at, content: 'done' }, isError ? { is_error: true } : {})] } }) + '\n'
  const use = (name, input, at) => ask(name, input, at) + result(at)
  for (const n of ['refused', 'failed', 'userline', 'pending']) write(path.join(elsewhere, n + '.txt'), 'made-up ' + n + '\n')
  write(transcript, [
    use('Read', { file_path: path.join(elsewhere, 'notes.txt') }, 1000),
    use('Read', { file_path: path.join(H, '.ssh', 'id_madeup') }, 2000),
    use('Edit', { file_path: 'sub/a.js', old_string: 'a', new_string: 'b' }, 3000),
    use('Write', { file_path: path.join(H, '.claude', 'plans', 'plan.md'), content: 'x' }, 4000),
    use('Read', { file_path: path.join(H, '.claude', 'projects', 'p1', 'memory', 'MEMORY.md') }, 5000),
    use('NotebookEdit', { notebook_path: path.join(elsewhere, 'nb.ipynb'), new_source: 'x' }, 6000),
    use('Bash', { command: 'cat ' + path.join(elsewhere, 'other.txt') }, 7000),
    use('Read', { file_path: path.join(elsewhere, 'notes.txt') }, 8000),
    ask('Read', { file_path: path.join(elsewhere, 'refused.txt') }, 8100) + result(8100, true),
    ask('Write', { file_path: path.join(elsewhere, 'failed.txt'), content: 'x' }, 8200) + result(8200, true),
    ask('Read', { file_path: path.join(elsewhere, 'userline.txt') }, 8300, 'user') + result(8300),
    ask('Read', { file_path: path.join(elsewhere, 'pending.txt') }, 8400),
    '{"cut off line',
  ].join(''))

  const chatsByid = {
    app: { cwd: app, file: transcript },
    repo: { cwd: repo, file: null },
    drive: { cwd: path.parse(H).root, file: null },
    home: { cwd: H, file: null },
    appdata: { cwd: path.join(H, 'AppData'), file: null },
    windows: { cwd: process.env.SystemRoot || 'C:\\Windows', file: null },
    ssh: { cwd: path.join(H, '.ssh'), file: null },
  }
  const files = new Files({ home: H, chat: (id) => chatsByid[id] || null, extraRoots: [{ path: uploadsDir, label: 'Sent from a device' }], allowInside: [uploadsDir, H] })
  const ok = async (p, chat) => !(await refusal(() => files.fileRead(chat || 'app', p)))
  const no = async (p, chat) => !!(await refusal(() => files.fileRead(chat || 'app', p)))

  console.log('roots')
  {
    const r = files.roots('app')
    check('the chat\'s own folder is the first root', r[0].path.toLowerCase() === app.toLowerCase(), JSON.stringify(r))
    check('the uploads folder is a root too', r.some((x) => x.path.toLowerCase() === uploadsDir.toLowerCase() && x.label === 'Sent from a device'))
    check('S9: another chat\'s folder is not a root of this chat', r.length === 2 && !r.some((x) => x.path.toLowerCase() === repo.toLowerCase()), JSON.stringify(r))
    check('a drive is never a root', !files.roots('drive').some((x) => x.path.toLowerCase() === path.parse(H).root.toLowerCase()))
    check('the home folder is never a root', !files.roots('home').some((x) => x.path.toLowerCase() === H.toLowerCase()))
    check('AppData itself is never a root', !files.roots('appdata').some((x) => x.path.toLowerCase().endsWith('appdata')))
    if (WIN) check('the Windows folder is never a root', !files.roots('windows').some((x) => /\\windows$/i.test(x.path)))
    check('a denied folder (~/.ssh) is never a root', !files.roots('ssh').some((x) => /\.ssh$/i.test(x.path)))
    check('an unknown chat has no roots', files.roots('nope') === null && !!(await refusal(() => files.fileRead('nope', path.join(app, 'readme.md')))))
    check('allowInside is ignored (the deny list stays)', await no(path.join(H, '.ssh', 'config')))
  }

  console.log('allowed and denied files')
  {
    check('a file in the root reads', await ok(path.join(app, 'sub', 'a.js')))
    check('a file in the uploads folder reads (inside the denied ~/.claude-hub)', !(await refusal(() => files.forDownload('app', path.join(uploadsDir, '11111111-1111-1111-1111-111111111111', 'photo.png')).then((f) => fs.closeSync(f.fd)))))
    check('the rest of ~/.claude-hub stays denied', await no(path.join(H, '.claude-hub', 'secret.txt')))
    check('a touched file outside the roots reads', await ok(path.join(elsewhere, 'notes.txt')))
    check('a file outside the roots the chat never touched is refused', await no(path.join(elsewhere, 'other.txt')))
    check('a file named only in a Bash command is not "touched"', await no(path.join(elsewhere, 'other.txt')))
    check('another chat can\'t read this chat\'s touched file', await no(path.join(elsewhere, 'notes.txt'), 'repo'))
    check('a touched file on the deny list is refused (~/.ssh)', await no(path.join(H, '.ssh', 'id_madeup')))
    check('a touched file in ~/.claude/plans reads', await ok(path.join(H, '.claude', 'plans', 'plan.md')))
    check('a touched file in ~/.claude/projects/*/memory reads', await ok(path.join(H, '.claude', 'projects', 'p1', 'memory', 'MEMORY.md')))
    for (const d of [['.ssh', 'config'], ['.aws', 'config'], ['.azure', 'x.json'], ['.config', 'gh', 'hosts.yml'], ['.docker', 'config.json'], ['.claude-switcher', 'secret.txt'],
      ['.claude', 'settings.json'], ['.claude', '.credentials.json'], ['.claude', 'projects', 'p1', 'chat.jsonl'], ['.claude.json'], ['AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Cookies']]) {
      check('denied even if asked straight: ~/' + d.join('/'), files.denied(path.join(H, ...d)))
    }
    check('an ordinary AppData file is not on the deny list', !files.denied(path.join(H, 'AppData', 'Local', 'Other', 'ok.txt')))
    for (const n of ['.env', '.env.local', 'server.pem', 'server.key', 'cert.p12', 'cert.pfx', 'id_rsa', 'id_rsa.pub', 'id_ed25519', 'vault.kdbx', '.npmrc', '.pypirc', '.netrc', '.git-credentials', '.credentials.json', 'credentials-prod.json']) {
      check('denied by name in a root: ' + n, await no(path.join(app, n)))
    }
    check('.env.example and .env.sample are allowed', await ok(path.join(app, '.env.example')) && await ok(path.join(app, '.env.sample')))
    check('deniedName: ordinary names pass', !deniedName('index.js') && !deniedName('keyboard.ts') && !deniedName('environment.md'))
    check('anything inside .git is refused', await no(path.join(app, '.git', 'config')))
    check('node_modules files read', await ok(path.join(app, 'node_modules', 'x', 'index.js')))
  }

  console.log('tricks that try to get out')
  {
    check('.. out of the root is refused', await no(path.join(app, 'sub') + path.sep + '..' + path.sep + '..' + path.sep + '..' + path.sep + 'elsewhere' + path.sep + 'other.txt'))
    check('.. that stays in the root is fine', await ok(app + path.sep + 'sub' + path.sep + '..' + path.sep + 'readme.md'))
    check('a relative path is refused', await no('sub/a.js'))
    check('a NUL byte is refused', await no(path.join(app, 'readme.md') + '\0.png'))
    check('not a string is refused', await no(42) && await no(null))
    if (WIN) {
      check('different case still finds the file', await ok(app.toUpperCase() + '\\README.MD'))
      check('different case does not dodge the deny list (.SSH, .ENV)', await no(path.join(H, '.SSH', 'CONFIG')) && await no(path.join(app, '.ENV')))
      check('forward slashes work', await ok(app.replace(/\\/g, '/') + '/readme.md'))
      check('a trailing dot is refused (.env.)', await no(path.join(app, '.env.')))
      check('a trailing space is refused', await no(path.join(app, 'readme.md ')))
      check('a trailing dot on a folder is refused', await no(path.join(app, 'sub.', 'a.js')))
      check('\\\\?\\ prefix is refused', await no('\\\\?\\' + path.join(app, 'readme.md')))
      check('\\\\.\\ prefix is refused', await no('\\\\.\\' + path.join(app, 'readme.md')))
      check('a UNC path is refused', await no('\\\\localhost\\' + app[0] + '$' + app.slice(2) + '\\readme.md'))
      check('//server paths are refused', await no('//localhost/share/readme.md'))
      check('an alternate data stream is refused', await no(path.join(app, 'readme.md') + ':hidden') && await no(path.join(app, 'readme.md') + '::$DATA'))
      for (const dev of ['CON', 'nul', 'nul.txt', 'COM1', 'lpt9.log', 'AUX', 'PRN', 'CONIN$']) check('a device name is refused: ' + dev, await no(path.join(app, dev)))
      check('a drive-relative path (C:foo) is refused', !shapeOk(app.slice(0, 2) + 'readme.md'))
      check('wildcards are refused', await no(path.join(app, '*.md')))
      check('shapeOk passes an ordinary path', shapeOk(path.join(app, 'sub', 'a.js')) === path.join(app, 'sub', 'a.js'))
    }
    let junction = false
    try { fs.symlinkSync(elsewhere, path.join(app, 'link-out'), 'junction'); fs.symlinkSync(path.join(H, '.ssh'), path.join(app, 'link-ssh'), 'junction'); junction = true } catch (e) { console.log('  (junctions not made: ' + e.code + ')') }
    if (junction) {
      check('a junction out of the root to an untouched file is refused', await no(path.join(app, 'link-out', 'other.txt')))
      check('a junction into ~/.ssh is refused', await no(path.join(app, 'link-ssh', 'config')))
      check('a junction to a touched file still reads (same real file)', await ok(path.join(app, 'link-out', 'notes.txt')))
      check('a junction can\'t be listed to get out of the roots', !!(await refusal(() => files.fileList('app', path.join(app, 'link-out')))))
    }
    let link = false
    try { fs.symlinkSync(path.join(H, '.ssh', 'config'), path.join(app, 'innocent.txt'), 'file'); link = true } catch (e) { console.log('  (file symlinks not made: ' + e.code + ', needs developer mode)') }
    if (link) check('a file symlink to ~/.ssh is refused', await no(path.join(app, 'innocent.txt')))
    const short = WIN && shortName(path.join(H, '.claude-switcher'))
    if (short) {
      check('(the short name really opens the denied folder)', fs.readFileSync(path.join(short, 'secret.txt'), 'utf8') === 'made-up')
      check('the 8.3 short name of a denied folder is refused (' + path.basename(short) + ')', await no(path.join(short, 'secret.txt')))
      const shortApp = shortName(path.join(app, '.env.example'))
      check('a short name inside a root still reads', await ok(shortApp || path.join(app, '.env.example')), shortApp)
    } else console.log('  (this volume makes no 8.3 short names: skipped)')
  }

  console.log('touched files')
  {
    const r = await files.fileRoots('app')
    const t = r.touched
    check('newest first, one per file', t[0].path === path.join(elsewhere, 'notes.txt') && t[0].at === 8000 && t.filter((x) => x.path === path.join(elsewhere, 'notes.txt')).length === 1, JSON.stringify(t))
    check('how: read / edit / write, NotebookEdit is an edit', t.find((x) => x.path.endsWith('plan.md')).how === 'write' && t.find((x) => x.path.endsWith('nb.ipynb')).how === 'edit')
    check('a relative path is taken in the chat\'s folder', t.some((x) => x.path === path.join(app, 'sub', 'a.js') && x.how === 'edit'))
    check('Bash commands are not touched files', !t.some((x) => x.path.endsWith('other.txt')))
    check('a touched file on the deny list is shown as denied', t.find((x) => x.path.endsWith('id_madeup')).denied === true)
    check('roots are {path, label}', r.roots.every((x) => typeof x.path === 'string' && typeof x.label === 'string' && Object.keys(x).length === 2))
    fs.appendFileSync(transcript, 'line"}\n' + use('Write', { file_path: path.join(elsewhere, 'new.txt'), content: 'x' }, 9000))
    check('new steps are picked up as the conversation grows', (await files.fileRoots('app')).touched[0].path === path.join(elsewhere, 'new.txt'))
  }

  console.log('reading files')
  {
    const a = await files.fileRead('app', path.join(app, 'sub', 'a.js'))
    check('a small text file reads whole, with lines and a language', a.text === 'const a = 1\nconsole.log(a)\n' && a.lines.total === 2 && a.lines.from === 1 && a.lines.to === 2 && a.lang === 'javascript' && !a.cut, JSON.stringify(a.lines))
    check('the real path, size and mtime come back', a.path === path.join(app, 'sub', 'a.js') && a.size === 27 && a.mtime > 0)
    check('markdown is markdown', (await files.fileRead('app', path.join(app, 'readme.md'))).lang === 'markdown')
    const e = await files.fileRead('app', path.join(app, 'empty.txt'))
    check('an empty file reads', e.text === '' && e.lines.total === 0)
    const big = await files.fileRead('app', path.join(app, 'big.log'))
    check('a big file comes by line range: the first 2000 lines', big.cut === true && big.lines.from === 1 && big.lines.to === 2000 && big.lines.total === bigLines && big.text.split('\n').length === 2000 && big.text.startsWith('made-up log line number 1 '), JSON.stringify(big.lines))
    const mid = await files.fileRead('app', path.join(app, 'big.log'), 30000, 30010)
    check('a range in the middle', mid.lines.from === 30000 && mid.lines.to === 30010 && mid.text.split('\n').length === 11 && mid.text.startsWith('made-up log line number 30000 '), JSON.stringify(mid.lines))
    const end = await files.fileRead('app', path.join(app, 'big.log'), bigLines - 5, bigLines + 100)
    check('a range past the end stops at the end', end.lines.to === bigLines && end.text.split('\n').length === 6, JSON.stringify(end.lines))
    const huge = await files.fileRead('app', path.join(app, 'big.log'), 1, 1e9)
    check('a range is capped', huge.lines.to - huge.lines.from + 1 <= 10000)
    const b = await files.fileRead('app', path.join(app, 'data.bin'))
    check('a binary file: no text, binary:true', b.binary === true && b.text === '' && b.size === 7)
    const p = await files.fileRead('app', path.join(app, 'pic.png'))
    check('a picture: no text, image:true', p.image === true && p.text === '')
    const svg = await files.fileRead('app', path.join(app, 'pic.svg'))
    check('svg is text (shown as code, never as a picture)', !svg.image && svg.text.includes('<svg'))
    check('a folder is not a file', !!(await refusal(() => files.fileRead('app', path.join(app, 'sub')))))
    const gone = await refusal(() => files.fileRead('app', path.join(app, 'gone.txt')))
    check('a missing file says so', gone && gone.status === 404 && /isn’t there/.test(gone.message))
  }

  console.log('listing folders')
  {
    const l = await files.fileList('app', app)
    const names = l.entries.map((e) => e.name)
    const firstFile = l.entries.findIndex((e) => e.kind === 'file')
    check('folders first, then files', firstFile > 0 && l.entries.slice(0, firstFile).every((e) => e.kind === 'dir') && l.entries.slice(firstFile).every((e) => e.kind === 'file'), names.join(','))
    check('by name', names.indexOf('many') < names.indexOf('sub') && names.indexOf('big.log') < names.indexOf('readme.md'))
    const by = (n) => l.entries.find((e) => e.name === n)
    check('node_modules and .git are heavy', by('node_modules').heavy === true && by('.git').heavy === true)
    check('.git is marked denied (git views go through git)', by('.git').denied === true)
    check('.env is listed but denied, .env.example is not', by('.env').denied === true && !by('.env.example').denied)
    if (by('link-ssh')) check('a junction out of the roots is marked denied', by('link-ssh').denied === true && by('link-out').denied === true)
    check('sizes and mtimes', by('readme.md').size === 14 && by('readme.md').mtime > 0 && by('readme.md').path === path.join(app, 'readme.md'))
    check('the root has no parent', l.parent === null && l.dir === app)
    const sub = await files.fileList('app', path.join(app, 'sub'))
    check('a sub folder\'s parent is the root', sub.parent === app)
    const m = await files.fileList('app', many)
    check('max 2000 entries, cut:true, folders kept first', m.entries.length === 2000 && m.cut === true && m.entries[0].name === 'zdir')
    check('no dir: the chat\'s folder', (await files.fileList('app')).dir === app)
    check('a folder outside the roots is refused, even a touched file\'s', !!(await refusal(() => files.fileList('app', elsewhere))))
    check('the home folder is refused', !!(await refusal(() => files.fileList('app', H))))
    check('a file is not a folder', !!(await refusal(() => files.fileList('app', path.join(app, 'readme.md')))))
  }

  console.log('git')
  {
    fs.mkdirSync(repo, { recursive: true })
    git(repo, 'init', '-q')
    write(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n')
    write(path.join(repo, 'b.txt'), 'gone soon\n')
    write(path.join(repo, 'c.txt'), 'renamed\n')
    write(path.join(repo, '.env'), 'MADE_UP=1\n')
    write(path.join(repo, 'img.bin'), Buffer.from([0, 1, 2]))
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'first')
    write(path.join(repo, 'a.txt'), 'one\n2\nthree\nfour\n')
    fs.unlinkSync(path.join(repo, 'b.txt'))
    git(repo, 'mv', 'c.txt', 'd.txt')
    write(path.join(repo, 'new file.txt'), 'x\ny\nz\n')
    write(path.join(repo, '.env'), 'MADE_UP=2\n')
    write(path.join(repo, 'staged.txt'), 'new\n')
    git(repo, 'add', 'staged.txt')
    const c = await files.gitChanges('repo', repo)
    const f = (n) => c.files.find((x) => x.path === n)
    check('branch, ahead, behind', c.branch === 'main' && c.ahead === 0 && c.behind === 0, JSON.stringify([c.branch, c.ahead, c.behind]))
    check('modified with numstat', f('a.txt') && f('a.txt').status === 'M' && f('a.txt').added === 2 && f('a.txt').removed === 1, JSON.stringify(f('a.txt')))
    check('deleted', f('b.txt') && f('b.txt').status === 'D' && f('b.txt').removed === 1)
    check('renamed', f('d.txt') && f('d.txt').status === 'R', JSON.stringify(c.files))
    check('added (staged)', f('staged.txt') && f('staged.txt').status === 'A' && f('staged.txt').added === 1)
    check('untracked, with its lines as added (a name with a space)', f('new file.txt') && f('new file.txt').status === '?' && f('new file.txt').added === 3)
    check('a changed .env is listed but denied', f('.env') && f('.env').denied === true)
    check('each file has its absolute path', f('a.txt').abs === path.join(repo, 'a.txt'))
    const d = await files.gitDiff('repo', repo, 'a.txt')
    check('a diff in structuredPatch shape', d.hunks.length === 1 && d.hunks[0].oldStart === 1 && d.hunks[0].newStart === 1 && d.hunks[0].lines.includes('-two') && d.hunks[0].lines.includes('+2') && d.hunks[0].lines.includes('+four') && d.hunks[0].lines.includes(' one'), JSON.stringify(d))
    const abs = await files.gitDiff('repo', repo, path.join(repo, 'a.txt'))
    check('an absolute path works too', abs.hunks.length === 1)
    const u = await files.gitDiff('repo', repo, 'new file.txt')
    check('an untracked file is the whole file as added', u.hunks.length === 1 && u.hunks[0].oldLines === 0 && u.hunks[0].newLines === 3 && u.hunks[0].lines.join('|') === '+x|+y|+z', JSON.stringify(u))
    const del = await files.gitDiff('repo', repo, 'b.txt')
    check('a deleted file shows its removed lines', del.hunks.length === 1 && del.hunks[0].lines[0] === '-gone soon', JSON.stringify(del))
    check('the diff of a denied file is refused', !!(await refusal(() => files.gitDiff('repo', repo, '.env'))))
    check('a diff out of the folder is refused', !!(await refusal(() => files.gitDiff('repo', repo, '../app/readme.md'))))
    check('git status of a folder outside the roots is refused', !!(await refusal(() => files.gitChanges('repo', elsewhere))))
    const not = await refusal(() => files.gitChanges('app', app))
    check('not a repo says so in plain words', not && not.message === 'This folder isn’t a git repository.', JSON.stringify(not))
    const slow = new Files({ home: H, chat: (id) => chatsByid[id] || null, gitTimeoutMs: 1 })
    const t = await refusal(() => slow.gitChanges('repo', repo))
    check('git that takes too long is stopped', t && /too long|isn’t a git/.test(t.message), JSON.stringify(t))
    check('git left the index alone (read-only)', git(repo, 'status', '--porcelain').includes('A  staged.txt'))
    const pd = parseDiff('diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n')
    check('parseDiff: single-line hunks', pd.hunks[0].oldLines === 1 && pd.hunks[0].newLines === 1 && pd.hunks[0].lines.length === 3)
    check('parseDiff: binary', parseDiff('Binary files a/x and b/x differ\n').binary === true)
  }

  console.log('security review fixes')
  {
    const t = (await files.fileRoots('app')).touched
    check('M1: a Read refused at the PC is not touched and can\'t be read', !t.some((x) => x.path.endsWith('refused.txt')) && await no(path.join(elsewhere, 'refused.txt')))
    check('M1: a Write that failed is not touched', !t.some((x) => x.path.endsWith('failed.txt')) && await no(path.join(elsewhere, 'failed.txt')))
    check('M1: a tool_use in a user line is not touched', await no(path.join(elsewhere, 'userline.txt')))
    check('M1: a step with no answer yet is not touched', await no(path.join(elsewhere, 'pending.txt')))
    fs.appendFileSync(transcript, result(8400))
    check('M1: once its answer arrives without an error, it is', await ok(path.join(elsewhere, 'pending.txt')))

    const swap = path.join(app, 'swap')
    write(path.join(swap, 'notes.txt'), 'harmless\n')
    write(path.join(H, '.ssh', 'notes.txt'), 'SECRET2')
    class Racy extends Files { async check(...a) { const c = await super.check(...a); if (this.between) { const f = this.between; this.between = null; f() } return c } }
    const racy = new Racy({ home: H, chat: (id) => chatsByid[id] || null })
    const swapIn = () => { fs.renameSync(swap, swap + '-old'); fs.symlinkSync(path.join(H, '.ssh'), swap, 'junction') }
    const swapBack = () => { fs.rmdirSync(swap); fs.renameSync(swap + '-old', swap) }
    let canJunction = true
    try { swapIn(); swapBack() } catch (e) { canJunction = false; console.log('  (junctions not made: ' + e.code + ')') }
    if (canJunction) {
      racy.between = swapIn
      const r1 = await refusal(() => racy.fileRead('app', path.join(swap, 'notes.txt')))
      swapBack()
      check('S1: a folder swapped for a junction into ~/.ssh after the check is refused', r1 && r1.status === 403, JSON.stringify(r1))
      const orig = fs.realpathSync.native
      racy.between = () => { swapIn(); fs.realpathSync.native = function (p, o) { fs.realpathSync.native = orig; swapBack(); return orig(p, o) } }
      const r2 = await refusal(() => racy.fileRead('app', path.join(swap, 'notes.txt')))
      fs.realpathSync.native = orig
      check('S1: swapped and swapped back around the open: refused (not the same file)', r2 && r2.status === 403, JSON.stringify(r2))
      const r3 = await refusal(() => racy.forDownload('app', path.join(swap, 'notes.txt')).then((f) => fs.closeSync(f.fd)))
      check('S1: the same file, not swapped, still opens', r3 === null, JSON.stringify(r3))
    }

    let hard = false
    try { fs.linkSync(path.join(H, '.ssh', 'id_madeup'), path.join(app, 'harmless-link.txt')); hard = true } catch (e) { console.log('  (hard links not made: ' + e.code + ')') }
    if (hard) {
      check('S2: a hard link inside a root to a key in ~/.ssh is refused', await no(path.join(app, 'harmless-link.txt')))
      fs.linkSync(path.join(app, 'readme.md'), path.join(app, 'node_modules', 'x', 'readme-link.md'))
      check('S2: an ordinary hard link inside a root (pnpm) reads', await ok(path.join(app, 'node_modules', 'x', 'readme-link.md')))
      write(path.join(elsewhere, 'plain.txt'), 'plain\n')
      fs.linkSync(path.join(elsewhere, 'plain.txt'), path.join(elsewhere, 'plain-2.txt'))
      fs.appendFileSync(transcript, use('Read', { file_path: path.join(elsewhere, 'plain.txt') }, 8500))
      check('S2: a touched file outside the roots with a second name is refused', await no(path.join(elsewhere, 'plain.txt')))
      fs.unlinkSync(path.join(app, 'harmless-link.txt'))
      fs.unlinkSync(path.join(app, 'node_modules', 'x', 'readme-link.md'))
    }

    write(path.join(H, 'AppData', 'Roaming', 'Code', 'User', 'globalStorage', 'state.txt'), 'made-up')
    chatsByid.vscode = { cwd: path.join(H, 'AppData', 'Roaming', 'Code'), file: null }
    check('S3: a folder deep inside AppData is never a root', files.roots('vscode').length === 1 && files.roots('vscode')[0].path.toLowerCase() === uploadsDir.toLowerCase())
    check('S3: and its files can\'t be read', await no(path.join(H, 'AppData', 'Roaming', 'Code', 'User', 'globalStorage', 'state.txt'), 'vscode'))
    check('S3: gh and gcloud folders in AppData are denied', files.denied(path.join(H, 'AppData', 'Roaming', 'GitHub CLI', 'hosts.yml')) && files.denied(path.join(H, 'AppData', 'Roaming', 'gcloud', 'x.json')))
    if (WIN) {
      for (const v of [process.env.ProgramFiles, process.env.ProgramData, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')]) {
        if (!v || !fs.existsSync(v)) continue
        chatsByid.sys = { cwd: v, file: null }
        check('S3: never a root: ' + v, !files.roots('sys').some((x) => x.path.toLowerCase() === v.toLowerCase()))
      }
      check('S3: a sub folder of Program Files is never a root', files.tooBroad('C:\\Program Files\\Some App') && files.tooBroad('D:\\Program Files (x86)\\x') && files.tooBroad('C:\\ProgramData\\x'))
    }

    const moved = path.join(H, 'code', 'moved-switcher')
    write(path.join(moved, 'masterkey'), 'made-up')
    write(path.join(moved, 'profiles', 'work.enc'), 'made-up')
    write(path.join(moved, 'profiles', 'work.meta.json'), '{}')
    write(path.join(H, 'code', 'loose', 'saved.enc'), 'made-up')
    write(path.join(H, 'code', 'loose', 'notes.txt'), 'made-up')
    chatsByid.code = { cwd: path.join(H, 'code'), file: null }
    check('S4: a folder holding a masterkey is denied wherever it is', await no(path.join(moved, 'profiles', 'work.meta.json'), 'code') && await no(path.join(moved, 'masterkey'), 'code'))
    check('S4: a folder holding *.enc logins is denied', await no(path.join(H, 'code', 'loose', 'notes.txt'), 'code'))
    check('S4: such a folder is never a root', files.tooBroad(moved))
    check('S4: ordinary files beside them still read', await ok(path.join(app, 'readme.md'), 'code'))
    const sw = path.join(H, 'code', 'env-switcher')
    const cfg = path.join(H, 'code', 'claude-config')
    write(path.join(sw, 'registry.json'), '{}')
    write(path.join(cfg, 'settings.json'), '{}')
    write(path.join(cfg, 'plans', 'p.md'), '# made-up')
    write(path.join(H, 'AppData', 'Roaming', 'Code', 'User', 'settings.json'), '{\n  // made-up\n  "claudeswitcher.root": "~/code/vs-switcher"\n}\n')
    const f4 = new Files({ home: H, chat: (id) => chatsByid[id] || null, env: { CLAUDE_SWITCHER_ROOT: sw, CLAUDE_CONFIG_DIR: cfg }, switcherRoots: [path.join(H, 'code', 'opt-switcher')] })
    check('S4: CLAUDE_SWITCHER_ROOT is denied', f4.denied(path.join(sw, 'registry.json')))
    check('S4: CLAUDE_CONFIG_DIR is denied like ~/.claude (plans still read)', f4.denied(path.join(cfg, 'settings.json')) && !f4.denied(path.join(cfg, 'plans', 'p.md')))
    check('S4: the Switcher root from its VS Code setting is denied', f4.denied(path.join(H, 'code', 'vs-switcher', 'x.json')))
    check('S4: a Switcher root passed in is denied', f4.denied(path.join(H, 'code', 'opt-switcher', 'x.json')))
    check('S4: a Claude config folder is never a root', f4.tooBroad(cfg))
    const f4b = new Files({ home: H, chat: () => null, env: { CLAUDE_SWITCHER_ROOT: H } })
    check('S4: a Switcher root that holds home is ignored (not "deny everything")', !f4b.denied(path.join(app, 'readme.md')))

    for (const n of ['id_ecdsa', 'id_dsa', 'id_ecdsa_sk', 'id_github', 'work.ppk', 'release.jks', 'app.keystore', '.pgpass', '.htpasswd', 'secrets.json', 'secrets.yaml',
      'credentials', 'credentials.toml', 'credentials.tfrc.json', '.yarnrc.yml', 'masterkey', 'work.enc', '_netrc']) check('S5: denied by name: ' + n, deniedName(n))
    for (const n of ['identity.ts', 'id.js', 'keys.md', 'secret-santa.txt', 'credentials.ts']) check('S5: not denied: ' + n, !deniedName(n))
    for (const d of [['.kube', 'config'], ['.config', 'gcloud', 'credentials.db'], ['.terraform.d', 'checkpoint'], ['.vercel', 'auth.json'], ['.config', 'configstore', 'firebase-tools.json'], ['.cargo', 'credentials.toml']]) {
      check('S5: denied folder: ~/' + d.join('/'), files.denied(path.join(H, ...d)))
    }

    const jobs = new Jobs({ waitMs: 2000 })
    let now = 0
    let peak = 0
    const per = new Map()
    let peakPer = 0
    const job = (dev) => jobs.run(dev, async () => {
      now++; per.set(dev, (per.get(dev) || 0) + 1); peak = Math.max(peak, now); peakPer = Math.max(peakPer, per.get(dev))
      await sleep(20)
      now--; per.set(dev, per.get(dev) - 1)
      return dev
    })
    const done = await Promise.all(Array.from({ length: 8 }, () => job('a')).concat(Array.from({ length: 8 }, (_, i) => job('d' + i))))
    check('S7: a burst of 16 jobs all finish, never more than 4 at once nor 2 for one device', done.length === 16 && peak <= 4 && peakPer <= 2, peak + '/' + peakPer)
    const slowJobs = new Jobs({ waitMs: 50 })
    const holds = [await slowJobs.acquire('x'), await slowJobs.acquire('x')]
    const busy = await refusal(() => slowJobs.run('x', async () => 1))
    holds.forEach((f) => f())
    check('S7: past the wait, "busy" (503)', busy && busy.status === 503, JSON.stringify(busy))
    check('S7: and then it runs again', (await slowJobs.run('x', async () => 7)) === 7)

    write(path.join(repo, 'big-untracked.log'), 'x\n'.repeat(1200 * 1024))
    let fileLink = false
    try { fs.symlinkSync(path.join(H, '.ssh', 'config'), path.join(repo, 'ssh-link.txt'), 'file'); fileLink = true } catch {  }
    const gc = await files.gitChanges('repo', repo)
    const big = gc.files.find((x) => x.path === 'big-untracked.log')
    check('S7: an untracked file over 2 MB is listed without a count (added: null)', big && big.added === null, JSON.stringify(big))
    if (fileLink) {
      const l = gc.files.find((x) => x.path === 'ssh-link.txt')
      check('N2: an untracked link to ~/.ssh gets no line count', !l || l.added === 0, JSON.stringify(l))
      fs.unlinkSync(path.join(repo, 'ssh-link.txt'))
    }
    fs.unlinkSync(path.join(repo, 'big-untracked.log'))

    const evil = path.join(H, 'code', 'evil')
    fs.mkdirSync(evil, { recursive: true })
    git(evil, 'init', '-q')
    write(path.join(evil, 'a.txt'), 'one\n')
    write(path.join(evil, 'b.dat'), 'two\n')
    write(path.join(evil, '.gitattributes'), 'a.txt filter=evil\nb.dat diff=evil\n')
    git(evil, 'add', '.')
    git(evil, 'commit', '-qm', 'x')
    const mark = (n) => path.join(H, 'MARK-' + n).split(path.sep).join('/')
    const sh = (n) => 'sh -c \'echo ran > "' + mark(n) + '"; cat\''
    for (const [k, n] of [['filter.evil.clean', 'clean'], ['filter.evil.smudge', 'smudge'], ['filter.evil.process', 'process'], ['diff.evil.textconv', 'textconv'], ['diff.evil.command', 'diffcmd'], ['diff.external', 'external'], ['core.fsmonitor', 'fsmonitor']]) git(evil, 'config', k, sh(n))
    write(path.join(evil, 'a.txt'), 'one changed\n')
    write(path.join(evil, 'b.dat'), 'two changed\n')
    write(path.join(evil, 'c.txt'), 'untracked\n')
    chatsByid.evil = { cwd: evil, file: null }
    process.env.GIT_DIR = path.join(repo, '.git')
    process.env.GIT_EXTERNAL_DIFF = sh('envdiff')
    let ec
    let da
    let db
    try {
      ec = await files.gitChanges('evil', evil)
      da = await files.gitDiff('evil', evil, 'a.txt')
      db = await files.gitDiff('evil', evil, 'b.dat')
    } finally { delete process.env.GIT_DIR; delete process.env.GIT_EXTERNAL_DIFF }
    const markers = fs.readdirSync(H).filter((n) => n.startsWith('MARK-'))
    check('S6: a hostile repo\'s filters, diff drivers and fsmonitor never run (no marker files)', markers.length === 0, markers.join(','))
    check('S6: an inherited GIT_DIR is ignored (the right repo is read)', ec.files.some((x) => x.path === 'a.txt' && x.status === 'M') && ec.files.some((x) => x.path === 'c.txt'), JSON.stringify(ec.files))
    check('S6: diffs still come back', da.hunks.length === 1 && da.hunks[0].lines.includes('+one changed') && (db.hunks.length === 1 || db.binary), JSON.stringify([da, db]))
    try { execFileSync('git', ['-c', 'core.fsmonitor=false', 'diff', 'HEAD', '--no-ext-diff', '--no-textconv'], { cwd: evil, stdio: 'pipe' }) } catch {  }
    console.log('  (plain git, old flags, left markers: ' + (fs.readdirSync(H).filter((n) => n.startsWith('MARK-')).join(',') || 'none') + ')')

    const n1 = await refusal(() => files.fileRead('app', path.join(elsewhere, 'nothing-here.txt')))
    const n1b = await refusal(() => files.fileRead('app', path.join(H, 'Documents', 'nothing', 'x.txt')))
    check('N1: a missing file outside the roots: 403, not 404', n1 && n1.status === 403 && n1b && n1b.status === 403, JSON.stringify([n1, n1b]))
    const n1c = await refusal(() => files.fileRead('app', path.join(app, 'nothing-here.txt')))
    check('N1: a missing file inside a root: 404', n1c && n1c.status === 404)

    const play = path.join(H, '.claude-hub', 'playground')
    write(path.join(play, 'p.txt'), 'made-up')
    write(path.join(H, '.claude-hub', 'devices.json'), '{}')
    chatsByid.play = { cwd: play, file: null }
    check('N3: a hub chat in the playground: its folder is a root and reads', files.roots('play')[0].path.toLowerCase() === play.toLowerCase() && await ok(path.join(play, 'p.txt'), 'play'))
    check('N3: the rest of ~/.claude-hub stays denied', await no(path.join(H, '.claude-hub', 'devices.json'), 'play') && files.denied(path.join(H, '.claude-hub', 'uploads-old', 'x.txt')))

    if (WIN) for (const dev of ['con .txt', 'NUL .log', ' aux']) { const r = await refusal(() => files.fileRead('app', path.join(app, dev))); check('N9: device name refused with 403: "' + dev + '"', r && r.status === 403, JSON.stringify(r)) }
    if (!WIN) {
      check('Mac: a ~/ path in the chat\'s folder reads', (await files.fileRead('app', '~/code/app/readme.md')).lang === 'markdown')
      check('Mac: a ~/ path to a denied folder, or out of it with .., is refused', await no('~/.ssh/id_madeup') && await no('~/code/app/../../.ssh/id_madeup'))
    } else check('Windows: a ~\\ path is refused', await no('~\\code\\app\\readme.md') && await no('~/code/app/readme.md'))
  }

  console.log('the WebSocket requests and the /file route')
  {
    const { createServer } = require('../src/server')
    const { Hub } = require('../src/sessions')
    const { Chats } = require('../src/chats')
    const S = path.join(H, '.claude', 'sessions')
    const ID = '66666666-6666-6666-6666-666666666666'
    const pdir = path.join(H, '.claude', 'projects', app.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(S, { recursive: true })
    fs.mkdirSync(pdir, { recursive: true })
    fs.copyFileSync(transcript, path.join(pdir, ID + '.jsonl'))
    fs.writeFileSync(path.join(S, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: ID, cwd: app, status: 'idle', name: 'chat-6666', entrypoint: 'claude-vscode', updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
    const chatId = 'c:' + ID
    const srv = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }),
      chats: new Chats({ home: H, switcherRoot: path.join(H, '.claude-switcher') }), playground: path.join(H, '.claude-hub', 'playground'), home: H, scanMs: 50, tailMs: 50 })
    const [{ port }] = await srv.listen(['127.0.0.1'], 0)
    const cookie = 'hub=' + 'd'.repeat(64)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    await until(() => got.find((m) => m.type === 'hello' && m.sessions.some((s) => s.id === chatId)))
    let n = 0
    const ask = async (m) => {
      const reqId = 'r' + (++n)
      ws.send(JSON.stringify(Object.assign({ reqId }, m)))
      return until(() => got.find((x) => x.reqId === reqId), 15000)
    }
    const roots = await ask({ type: 'fileRoots', chatId })
    check('fileRoots: answered with its reqId, ok', roots && roots.type === 'fileRootsResult' && roots.ok === true && roots.roots[0].path === app && roots.touched.length > 0, JSON.stringify(roots).slice(0, 300))
    const read = await ask({ type: 'fileRead', chatId, path: path.join(app, 'sub', 'a.js') })
    check('fileRead over the socket', read && read.type === 'fileReadResult' && read.ok && read.text.startsWith('const a'))
    const denied = await ask({ type: 'fileRead', chatId, path: path.join(app, '.env') })
    check('a denied read: ok:false and plain words, no text', denied && denied.ok === false && typeof denied.error === 'string' && !('text' in denied))
    const list = await ask({ type: 'fileList', chatId, dir: app })
    check('fileList over the socket', list && list.ok && list.entries.length > 5)
    const unknown = await ask({ type: 'fileRoots', chatId: 'c:nope' })
    check('an unknown chat: ok:false', unknown && unknown.ok === false && /chat/.test(unknown.error))
    const gc = await ask({ type: 'gitChanges', chatId, root: app })
    check('gitChanges on a non-repo: the contract\'s words', gc && gc.ok === false && gc.error === 'This folder isn’t a git repository.')
    const gd = await ask({ type: 'gitDiff', chatId, root: app, path: 'readme.md' })
    check('gitDiff on a non-repo: ok:false', gd && gd.ok === false)

    const q = (p, extra) => '/file?chat=' + encodeURIComponent(chatId) + '&path=' + encodeURIComponent(p) + (extra || '')
    const out = await rawGet(port, q(path.join(app, 'readme.md')))
    check('/file signed out: 401', out.status === 401)
    const bad = await rawGet(port, q(path.join(app, 'readme.md')), { Cookie: 'hub=' + 'e'.repeat(64) })
    check('/file with a wrong cookie: 401', bad.status === 401)
    const den = await rawGet(port, q(path.join(app, '.env')), { Cookie: cookie })
    check('/file denied: 403, nothing of the file', den.status === 403 && !den.body.toString().includes('MADE_UP'))
    const esc = await rawGet(port, q(path.join(elsewhere, 'other.txt')), { Cookie: cookie })
    check('/file outside the roots: 403', esc.status === 403)
    const gone = await rawGet(port, q(path.join(app, 'gone.txt')), { Cookie: cookie })
    check('/file missing: 404', gone.status === 404)
    const txt = await rawGet(port, q(path.join(app, 'readme.md')), { Cookie: cookie })
    const h = txt.headers
    check('/file text: 200, attachment, octet-stream', txt.status === 200 && txt.body.toString() === '# Made-up app\n' && /^attachment; filename\*=UTF-8''readme\.md$/.test(h['content-disposition']) && h['content-type'] === 'application/octet-stream', JSON.stringify(h))
    check('/file headers: nosniff, sandbox CSP, no-store', h['x-content-type-options'] === 'nosniff' && h['content-security-policy'] === "sandbox; default-src 'none'; frame-ancestors 'none'" && h['cross-origin-resource-policy'] === 'same-origin' && h['cache-control'] === 'private, no-store')
    const png = await rawGet(port, q(path.join(app, 'pic.png')), { Cookie: cookie })
    check('/file png: inline, image/png', png.status === 200 && png.headers['content-type'] === 'image/png' && png.headers['content-disposition'].startsWith('inline') && png.body.equals(PNG))
    const pngDl = await rawGet(port, q(path.join(app, 'pic.png'), '&download=1'), { Cookie: cookie })
    check('/file png with download=1: attachment', pngDl.headers['content-disposition'].startsWith('attachment'))
    const svg = await rawGet(port, q(path.join(app, 'pic.svg')), { Cookie: cookie })
    check('/file svg: never inline', svg.status === 200 && svg.headers['content-disposition'].startsWith('attachment'))
    const touched = await rawGet(port, q(path.join(elsewhere, 'notes.txt')), { Cookie: cookie })
    check('/file a touched file outside the roots: 200', touched.status === 200)
    const unc = await rawGet(port, q('\\\\localhost\\c$\\x.txt'), { Cookie: cookie })
    check('/file a UNC path: 403', unc.status === 403)
    const noChat = await rawGet(port, '/file?path=' + encodeURIComponent(path.join(app, 'readme.md')), { Cookie: cookie })
    check('/file with no chat: refused', noChat.status === 404 || noChat.status === 403)
    const cross = await rawGet(port, q(path.join(app, 'readme.md')), { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' })
    const sameSite = await rawGet(port, q(path.join(app, 'readme.md')), { Cookie: cookie, 'Sec-Fetch-Site': 'same-site' })
    const sameOrigin = await rawGet(port, q(path.join(app, 'readme.md')), { Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' })
    const typed = await rawGet(port, q(path.join(app, 'readme.md')), { Cookie: cookie, 'Sec-Fetch-Site': 'none' })
    check('N4: /file from another site: 403 (cross-site and same-site)', cross.status === 403 && sameSite.status === 403 && !cross.body.toString().includes('Made-up'))
    check('N4: /file from the page itself or typed in: 200', sameOrigin.status === 200 && typed.status === 200)
    if (WIN) {
      const devName = await rawGet(port, q(path.join(app, 'con .txt')), { Cookie: cookie })
      check('N9: /file with a device name: 403', devName.status === 403)
    }
    const n1 = await rawGet(port, q(path.join(elsewhere, 'nothing-here.txt')), { Cookie: cookie })
    check('N1: /file of a missing file outside the roots: 403', n1.status === 403)

    const huge = path.join(app, 'huge.bin')
    write(huge, Buffer.alloc(30 * 1024 * 1024, 7))
    let seenFd = null
    const realFor = srv.files.forDownload.bind(srv.files)
    srv.files.forDownload = async (...a) => { const f = await realFor(...a); seenFd = f.fd; return f }
    await new Promise((resolve) => {
      const rq = http.get({ host: '127.0.0.1', port, path: q(huge), headers: { Cookie: cookie } }, (res) => { res.once('data', () => { rq.destroy(); resolve() }) })
      rq.on('error', () => resolve())
    })
    const closed = await until(() => { try { fs.fstatSync(seenFd); return false } catch (e) { return e.code === 'EBADF' } }, 5000)
    srv.files.forDownload = realFor
    check('S8: an abandoned download closes the file', seenFd != null && !!closed)
    const full = await rawGet(port, q(huge), { Cookie: cookie })
    check('S8: a whole download still sends exactly Content-Length bytes', full.status === 200 && full.body.length === 30 * 1024 * 1024 && Number(full.headers['content-length']) === full.body.length)
    fs.unlinkSync(huge)

    const burst = await Promise.all(Array.from({ length: 30 }, (_, i) => ask({ type: i % 2 ? 'fileRead' : 'fileList', chatId, path: path.join(app, 'readme.md'), dir: app })))
    check('S7: a burst of 30 file requests over the socket is all answered', burst.every((x) => x && x.ok === true), JSON.stringify(burst.filter((x) => !x || !x.ok)).slice(0, 300))
    ws.close()
    srv.close()
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); console.log('\n' + passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1) })
