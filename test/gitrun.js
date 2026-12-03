const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const crypto = require('crypto')
const { execFileSync, spawnSync } = require('child_process')

assert.ok(process.env.CLAUDE_HUB_GITRUN_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete process.env[k]

const { Files } = require('../src/files')

if (process.argv[2] === '--loop-child') {
  const dir = process.argv[3]
  const f = new Files({ home: fs.realpathSync.native(os.homedir()), chat: () => ({ cwd: dir, file: null }) })
  let last = Date.now()
  let gap = 0
  const tick = setInterval(() => { const t = Date.now(); gap = Math.max(gap, t - last); last = t }, 5)
  const one = async (fn) => { const t = Date.now(); try { const v = await fn(); return { ms: Date.now() - t, answered: v } } catch (e) { return { ms: Date.now() - t, status: e.status, message: e.message } } }
  ;(async () => {
    const changes = await one(() => f.gitChanges('loop', dir))
    const diff = await one(() => f.gitDiff('loop', dir, 'a.txt'))
    await new Promise((r) => setTimeout(r, 20))
    clearInterval(tick)
    console.log('LOOP-RESULT ' + JSON.stringify({ changes, diff, gap: Math.max(gap, Date.now() - last) }))
  })()
  return
}

const WIN = process.platform === 'win32'
let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + String(extra).slice(0, 400) : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const write = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data) }
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test Person', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false'].concat(args), { cwd, stdio: 'pipe', encoding: 'utf8' })
const plain = (cwd, ...args) => spawnSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8', timeout: 20000 })
async function refusal(fn) {
  try { const v = await fn(); return { answered: v } } catch (e) { return { status: e.status, message: e.message } }
}
const refused = (r) => r && !('answered' in r)
const hash = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')

async function main() {
  const H = fs.realpathSync.native(os.homedir())
  const fw = (p) => p.split(path.sep).join('/')
  const code = path.join(H, 'code')
  const chats = {}
  const files = new Files({ home: H, chat: (id) => chats[id] || null })
  const markers = () => fs.readdirSync(H).filter((n) => n.startsWith('MARK-'))
  const clearMarks = () => { for (const m of markers()) fs.unlinkSync(path.join(H, m)) }
  const repo = (name) => {
    const d = path.join(code, name)
    fs.mkdirSync(d, { recursive: true })
    git(d, 'init', '-q')
    chats[name] = { cwd: d, file: null }
    return d
  }
  const filterRepo = (name, cfg, attr) => {
    const d = repo(name)
    write(path.join(d, 'a.txt'), 'one\n')
    git(d, 'add', '-A')
    git(d, 'commit', '-qm', 'one')
    fs.appendFileSync(path.join(d, '.git', 'config'), cfg)
    write(path.join(d, '.gitattributes'), attr)
    write(path.join(d, 'a.txt'), 'two\n')
    return d
  }
  const touch = (n) => '"touch ' + fw(path.join(H, 'MARK-' + n)) + '; cat"'

  console.log('gitChanges / gitDiff: an honest repository')
  const ok = repo('ok')
  write(path.join(ok, 'a.txt'), 'one\ntwo\n')
  write(path.join(ok, 'sub', 'b.txt'), 'b\n')
  git(ok, 'add', '-A')
  git(ok, 'commit', '-qm', 'first')
  write(path.join(ok, 'a.txt'), 'one\nTWO\n')
  write(path.join(ok, 'sub', 'b.txt'), 'b changed\n')
  write(path.join(ok, 'new.txt'), 'new\n')
  const oc = await files.gitChanges('ok', ok)
  check('honest: gitChanges lists the changes', oc.branch === 'main' && oc.files.some((f) => f.path === 'a.txt' && f.status === 'M' && f.added === 1) && oc.files.some((f) => f.path === 'sub/b.txt') && oc.files.some((f) => f.path === 'new.txt' && f.status === '?'), JSON.stringify(oc))
  const od = await files.gitDiff('ok', ok, 'sub/b.txt')
  check('honest: gitDiff of a file in a folder', od.path === 'sub/b.txt' && od.hunks.length === 1 && od.hunks[0].lines.includes('+b changed'), JSON.stringify(od))
  const odAbs = await files.gitDiff('ok', ok, path.join(ok, 'a.txt'))
  check('honest: gitDiff of an absolute path', odAbs.hunks.length === 1 && odAbs.hunks[0].lines.includes('+TWO'), JSON.stringify(odAbs))

  console.log('finding 1: a folder named as the file')
  const dir = repo('dir')
  write(path.join(dir, 'sub', '.env'), 'MADE_UP_SECRET=old\n')
  write(path.join(dir, 'sub', 'id_rsa'), 'MADE_UP_KEY_old\n')
  write(path.join(dir, 'sub', 'ok.txt'), 'fine\n')
  write(path.join(dir, 'gone', '.env'), 'GONE_SECRET=1\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'one')
  write(path.join(dir, 'sub', '.env'), 'MADE_UP_SECRET=new\n')
  write(path.join(dir, 'sub', 'id_rsa'), 'MADE_UP_KEY_new\n')
  write(path.join(dir, 'sub', 'ok.txt'), 'fine changed\n')
  fs.rmSync(path.join(dir, 'gone'), { recursive: true })
  const ctl = plain(dir, 'diff', 'HEAD', '--', 'sub')
  check('1 control: plain git diff of the folder shows the hidden files', /MADE_UP_SECRET=new/.test(ctl.stdout) && /MADE_UP_KEY_new/.test(ctl.stdout))
  for (const p of ['sub', 'sub/', path.join(dir, 'sub'), 'gone']) {
    const r = await refusal(() => files.gitDiff('dir', dir, p))
    check('1: gitDiff of the folder ' + JSON.stringify(p.startsWith(dir) ? '<abs>/sub' : p) + ' is refused and shows nothing of it', refused(r) && !/MADE_UP|GONE_SECRET|id_rsa|\.env/.test(JSON.stringify(r)), JSON.stringify(r))
  }
  const one = await files.gitDiff('dir', dir, 'sub/ok.txt')
  check('1: one file in that folder still answers', one.hunks.length === 1 && one.hunks[0].lines.includes('+fine changed') && !/MADE_UP/.test(JSON.stringify(one)), JSON.stringify(one))

  console.log('findings 2 and 3: filter names that differ only in case, or hold "="')
  clearMarks()
  const cs = filterRepo('case', '[filter "foo"]\n\tclean = cat\n[filter "Foo"]\n\tclean = ' + touch('case') + '\n', '*.txt filter=Foo\n')
  const eq = filterRepo('eq', '[filter "a=b"]\n\tclean = ' + touch('eq') + '\n', '*.txt filter=a=b\n')
  const ca = await refusal(() => files.gitChanges('case', cs))
  const cd = await refusal(() => files.gitDiff('case', cs, 'a.txt'))
  const ea = await refusal(() => files.gitChanges('eq', eq))
  const ed = await refusal(() => files.gitDiff('eq', eq, 'a.txt'))
  check('2: gitChanges and gitDiff answer with a "Foo" filter next to "foo"', !refused(ca) && !refused(cd), JSON.stringify([ca, cd]))
  check('3: gitChanges and gitDiff answer with an "a=b" filter', !refused(ea) && !refused(ed), JSON.stringify([ea, ed]))
  check('2: the "Foo" filter never ran', !markers().includes('MARK-case'), markers().join(','))
  check('3: the "a=b" filter never ran', !markers().includes('MARK-eq'), markers().join(','))
  plain(cs, 'status')
  check('2 control: plain git status there runs the "Foo" filter', markers().includes('MARK-case'), markers().join(','))
  plain(eq, 'status')
  check('3 control: plain git status there runs the "a=b" filter', markers().includes('MARK-eq'), markers().join(','))

  console.log('finding 4: a filter list too long to read whole')
  clearMarks()
  const cap = filterRepo('cap', '[filter "pad"]\n\tnote = ' + 'x'.repeat(9 * 1024 * 1024) + '\n[filter "late"]\n\tclean = ' + touch('cap') + '\n', '*.txt filter=late\n')
  const ka = await refusal(() => files.gitChanges('cap', cap))
  const kd = await refusal(() => files.gitDiff('cap', cap, 'a.txt'))
  check('4: a 9 MiB setting value before the filter: the filter never runs', markers().length === 0, markers().join(',') + ' ' + JSON.stringify([ka, kd]).slice(0, 200))
  check('4: and both requests still answer (values never count against the cap)', !refused(ka) && !refused(kd), JSON.stringify([ka, kd]).slice(0, 300))
  plain(cap, 'status')
  check('4 control: plain git status there runs it', markers().includes('MARK-cap'), markers().join(','))
  clearMarks()
  let many = ''
  for (let i = 0; i < 20000; i++) many += '[filter "n' + String(i).padStart(24, '0') + '"]\n\tclean = cat\n'
  const lots = filterRepo('lots', many + '[filter "last"]\n\tclean = ' + touch('lots') + '\n', '*.txt filter=last\n')
  const la = await refusal(() => files.gitChanges('lots', lots))
  const ld = await refusal(() => files.gitDiff('lots', lots, 'a.txt'))
  const safeWords = (r) => refused(r) && /settings couldn’t be read safely/.test(r.message)
  check('4: more filter names than can be read whole: git is not run, and both say the settings could not be read safely', safeWords(la) && safeWords(ld), JSON.stringify([la, ld]).slice(0, 300))
  check('4: and that last filter never ran', markers().length === 0, markers().join(','))
  plain(lots, 'status')
  check('4 control: plain git status there runs it', markers().includes('MARK-lots'), markers().join(','))
  clearMarks()

  console.log('finding 5: the repository\'s data really lives in a hidden folder')
  const vault = path.join(H, '.claude-switcher', 'vault')
  fs.mkdirSync(vault, { recursive: true })
  git(vault, 'init', '-q')
  write(path.join(vault, 'notes.txt'), 'SWITCHER_ONLY_TEXT\n')
  git(vault, 'add', '-A')
  git(vault, 'commit', '-qm', 'vault commit')
  const vaultId = git(vault, 'rev-parse', 'HEAD').trim()
  let vr = await refusal(() => files.check('ok', path.join(vault, 'notes.txt')))
  check('5 control: the vault\'s file is refused by the file rules', refused(vr), JSON.stringify(vr))
  const leaks = (r) => /SWITCHER_ONLY|notes\.txt|vault/.test(JSON.stringify(r))
  const ptr = repo('pointer')
  fs.rmSync(path.join(ptr, '.git'), { recursive: true, force: true })
  fs.writeFileSync(path.join(ptr, '.git'), 'gitdir: ' + fw(path.join(vault, '.git')) + '\n')
  check('5a control: plain git there reads the vault', /vault commit/.test(plain(ptr, 'log', '--oneline').stdout))
  for (const [n, fn] of [['gitChanges', () => files.gitChanges('pointer', ptr)], ['gitDiff', () => files.gitDiff('pointer', ptr, 'notes.txt')]]) {
    vr = await refusal(fn)
    check('5a: a .git file into the vault: ' + n + ' refused, nothing of it shown', refused(vr) && !leaks(vr), JSON.stringify(vr))
  }
  const cdir = path.join(code, 'commondir')
  write(path.join(cdir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  write(path.join(cdir, '.git', 'commondir'), fw(path.join(vault, '.git')) + '\n')
  chats.commondir = { cwd: cdir, file: null }
  check('5b control: plain git there reads the vault', /vault commit/.test(plain(cdir, 'log', '--oneline').stdout), plain(cdir, 'log', '--oneline').stderr)
  for (const [n, fn] of [['gitChanges', () => files.gitChanges('commondir', cdir)], ['gitDiff', () => files.gitDiff('commondir', cdir, 'notes.txt')]]) {
    vr = await refusal(fn)
    check('5b: commondir into the vault: ' + n + ' refused, nothing of it shown', refused(vr) && !leaks(vr), JSON.stringify(vr))
  }
  const alt = repo('alternates')
  write(path.join(alt, '.git', 'objects', 'info', 'alternates'), fw(path.join(vault, '.git', 'objects')) + '\n')
  write(path.join(alt, '.git', 'refs', 'heads', 'main'), vaultId + '\n')
  check('5c control: plain git there reads the vault', /SWITCHER_ONLY_TEXT/.test(plain(alt, 'show', 'HEAD:notes.txt').stdout))
  for (const [n, fn] of [['gitChanges', () => files.gitChanges('alternates', alt)], ['gitDiff', () => files.gitDiff('alternates', alt, 'notes.txt')]]) {
    vr = await refusal(fn)
    check('5c: alternates into the vault: ' + n + ' refused, nothing of it shown', refused(vr) && !leaks(vr), JSON.stringify(vr))
  }
  const wtc = repo('worktreecfg')
  git(wtc, 'config', 'core.worktree', fw(vault))
  vr = await refusal(() => files.gitChanges('worktreecfg', wtc))
  check('5d: core.worktree into the vault: gitChanges refused, nothing of it shown', refused(vr) && !leaks(vr), JSON.stringify(vr))

  console.log('working trees made by git worktree still work')
  const wmain = repo('wtmain')
  write(path.join(wmain, 'a.txt'), 'main one\n')
  git(wmain, 'add', '-A')
  git(wmain, 'commit', '-qm', 'main first')
  const wt2 = path.join(code, 'wt2')
  git(wmain, 'worktree', 'add', '-q', '-b', 'side', wt2)
  chats.wt2 = { cwd: wt2, file: null }
  write(path.join(wt2, 'a.txt'), 'side changed\n')
  write(path.join(wt2, 'b.txt'), 'side new\n')
  const wc = await refusal(() => files.gitChanges('wt2', wt2))
  check('worktree: gitChanges answers there, on its own branch', !refused(wc) && wc.answered.branch === 'side' && wc.answered.files.some((f) => f.path === 'a.txt' && f.status === 'M') && wc.answered.files.some((f) => f.path === 'b.txt'), JSON.stringify(wc))
  const wd = await refusal(() => files.gitDiff('wt2', wt2, 'a.txt'))
  check('worktree: gitDiff answers there', !refused(wd) && wd.answered.hunks.length === 1 && wd.answered.hunks[0].lines.includes('+side changed'), JSON.stringify(wd))

  console.log('finding 6: the index is never rewritten')
  const ix = repo('index')
  write(path.join(ix, 'a.txt'), 'same\n')
  write(path.join(ix, 'b.txt'), 'same too\n')
  git(ix, 'add', '-A')
  git(ix, 'commit', '-qm', 'one')
  const ixFile = path.join(ix, '.git', 'index')
  const stamp = () => hash(ixFile) + ':' + fs.statSync(ixFile).mtimeMs
  const stale = async () => {
    const t = new Date(Date.now() + 5000)
    for (const n of ['a.txt', 'b.txt']) fs.utimesSync(path.join(ix, n), t, t)
    await sleep(1100)
  }
  await stale()
  let s0 = stamp()
  await files.gitChanges('index', ix)
  check('6: gitChanges leaves .git/index alone (files with new times, same content)', stamp() === s0)
  await stale()
  s0 = stamp()
  await files.gitDiff('index', ix, 'a.txt')
  check('6: gitDiff leaves .git/index alone', stamp() === s0)
  await stale()
  s0 = stamp()
  plain(ix, 'diff', 'HEAD', '--', 'a.txt')
  check('6 control: plain git diff there does rewrite it', stamp() !== s0)

  console.log('findings 7 to 9: the shared runner')
  let gr = null
  try { gr = require('../src/gitrun') } catch (e) { check('the shared runner src/gitrun.js is there', false, e.message) }
  if (gr) {
    clearMarks()
    const net = repo('net')
    git(net, 'config', 'protocol.ext.allow', 'always')
    const url = 'ext::sh -c touch% ' + fw(path.join(H, 'MARK-net'))
    const exe = gr.findGit()
    const nr = await refusal(() => gr.runGit({ exe, cwd: net, args: ['ls-remote', url], cap: 65536, timeoutMs: 10000 }))
    check('7: ls-remote to an ext:: address through the runner: nothing runs', markers().length === 0, JSON.stringify(nr))
    plain(net, '-c', 'protocol.allow=never', 'ls-remote', url)
    check('7 control: plain git there with protocol.allow=never does run it', markers().includes('MARK-net'), markers().join(','))
    clearMarks()

    const slow = repo('slow')
    write(path.join(slow, 'a.txt'), 'one\n')
    write(path.join(slow, '.gitattributes'), '*.txt filter=slow\n')
    git(slow, 'add', '-A')
    git(slow, 'commit', '-qm', 'one')
    write(path.join(slow, 'a.txt'), 'two\n')
    const exes = [['the git found', exe]]
    if (WIN) {
      for (const base of [process.env.ProgramW6432, process.env.ProgramFiles]) {
        if (!base) continue
        for (const sub of ['cmd', 'bin']) {
          const l = path.join(base, 'Git', sub, 'git.exe')
          if (fs.existsSync(l) && !exes.some((x) => x[1].toLowerCase() === l.toLowerCase())) exes.push(['the launcher ' + sub + '\\git.exe', l])
        }
      }
    }
    for (const [label, x] of exes) {
      clearMarks()
      const n = 'slow-' + exes.findIndex((e) => e[1] === x)
      const filter = 'filter.slow.clean=sh -c "sleep 4; touch ' + fw(path.join(H, 'MARK-' + n)) + '; cat"'
      const t0 = Date.now()
      const r = await refusal(() => gr.runGit({ exe: x, cwd: slow, args: ['-c', filter, 'status', '--porcelain'], cap: 65536, timeoutMs: 1000 }))
      const took = Date.now() - t0
      check('8/9: ' + label + ': past a 1 s limit the answer comes at once, in plain words', refused(r) && r.status === 504 && took < 2500, took + ' ms ' + JSON.stringify(r))
      await sleep(5000)
      check('8/9: ' + label + ': and what git started was ended too (it never finished)', !markers().includes('MARK-' + n), markers().join(','))
    }
    clearMarks()
    const ctl8 = plain(slow, '-c', 'filter.slow.clean=sh -c "touch ' + fw(path.join(H, 'MARK-slowctl')) + '; cat"', 'status', '--porcelain')
    check('8 control: plain git there does start the filter', markers().includes('MARK-slowctl'), ctl8.stderr)
    clearMarks()
    if (WIN) {
      const pf = process.env.ProgramW6432 || process.env.ProgramFiles
      const real = path.join(pf, 'Git', 'mingw64', 'bin', 'git.exe')
      if (fs.existsSync(real)) {
        for (const sub of ['cmd', 'bin']) {
          const got = gr.locateGit({ Path: path.join(pf, 'Git', sub), ProgramFiles: pf })
          check('9: with only ' + sub + '\\git.exe on PATH, the real git is run, not the launcher', got && got.toLowerCase() === real.toLowerCase(), got)
        }
      }
    }
  }

  if (gr) await round2({ H, code, chats, files, repo, fw, gr, markers, clearMarks, touch })
  if (WIN) await round3({ code })

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(0)
}

async function round2({ H, code, chats, files, repo, fw, gr, markers, clearMarks, touch }) {
  const leaks = (r) => /SWITCHER_ONLY|PACKED_SECRET|notes\.txt|vault/.test(JSON.stringify(r))
  const both = (id, d) => [['gitChanges', () => files.gitChanges(id, d)], ['gitDiff', () => files.gitDiff(id, d, 'notes.txt')]]
  const junction = (target, at) => { fs.rmSync(at, { recursive: true, force: true }); fs.symlinkSync(target, at, 'junction') }
  const chatAt = (name) => { const d = path.join(code, name); fs.mkdirSync(d, { recursive: true }); chats[name] = { cwd: d, file: null }; return d }
  const vaultRepo = (name, text) => {
    const v = path.join(H, '.claude-switcher', name)
    fs.mkdirSync(v, { recursive: true })
    git(v, 'init', '-q')
    write(path.join(v, 'notes.txt'), text + '\n')
    git(v, 'add', '-A')
    git(v, 'commit', '-qm', 'vault commit')
    return { v, id: git(v, 'rev-parse', 'HEAD').trim() }
  }
  const opener = (cwd) => (args, cap, config) => gr.runGit({ exe: gr.findGit(), cwd, args, cap: cap || 1024 * 1024, timeoutMs: 20000, config })

  console.log('round 2, MUST 1: a hidden repository named the network way, or another spelling of a local path')
  const { v: v2, id: v2Id } = vaultRepo('vault2', 'SWITCHER_ONLY_TEXT2')
  check('1 control: the vault\'s file is refused by the file rules', refused(await refusal(() => files.check('ok', path.join(v2, 'notes.txt')))))
  if (WIN && /^[A-Za-z]:\\/.test(v2)) {
    const drive = v2[0].toUpperCase()
    const uncOf = (p, server, sep) => { const s = sep || '\\'; return s + s + (server || 'localhost') + s + p[0].toUpperCase() + '$' + s + p.slice(3).split('\\').join(s) }
    const reach = fs.existsSync(path.join(uncOf(v2), 'notes.txt'))
    check('1 setup: the temp folder is reachable as \\\\localhost\\' + drive + '$ here', reach)
    const v4 = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address)[0]
    const sp = []
    sp.push(['//localhost/' + drive + '$', uncOf(v2, 'localhost', '/') + '/.git'])
    sp.push(['\\\\localhost\\' + drive + '$', uncOf(v2) + '\\.git'])
    sp.push(['//127.0.0.1/' + drive + '$', uncOf(v2, '127.0.0.1', '/') + '/.git'])
    sp.push(['\\\\127.0.0.1\\' + drive + '$', uncOf(v2, '127.0.0.1') + '\\.git'])
    sp.push(['the computer\'s own name', uncOf(v2, os.hostname(), '/') + '/.git'])
    sp.push(['::1 written as 0--1.ipv6-literal.net', uncOf(v2, '0--1.ipv6-literal.net', '/') + '/.git'])
    sp.push(['//[::1]/' + drive + '$', uncOf(v2, '[::1]', '/') + '/.git'])
    if (v4) sp.push(['this PC\'s own address', uncOf(v2, v4, '/') + '/.git'])
    sp.push(['\\\\?\\UNC\\localhost\\' + drive + '$', '\\\\?\\UNC' + uncOf(v2).slice(1) + '\\.git'])
    sp.push(['//?/UNC/localhost/' + drive + '$', '//?/UNC' + uncOf(v2, 'localhost', '/').slice(1) + '/.git'])
    sp.push(['\\\\?\\' + drive + ':\\', '\\\\?\\' + v2 + '\\.git'])
    sp.push(['\\\\.\\' + drive + ':\\', '\\\\.\\' + v2 + '\\.git'])
    sp.push(['//./' + drive + ':/', '//./' + fw(v2) + '/.git'])
    let n = 0
    for (const [label, name] of sp) {
      const id = 'net' + (n++)
      const d = chatAt(id)
      fs.writeFileSync(path.join(d, '.git'), 'gitdir: ' + name + '\n')
      const ctl = plain(d, 'log', '--oneline')
      console.log('  (' + label + ': plain git there ' + (/vault commit/.test(ctl.stdout) ? 'reads the vault' : 'does not open it') + ')')
      for (const [rq, fn] of both(id, d)) {
        const r = await refusal(fn)
        check('1: a .git file naming the vault as ' + label + ': ' + rq + ' refused, nothing of it shown', refused(r) && !leaks(r), JSON.stringify(r).slice(0, 300))
      }
    }
    const local = path.join(code, 'ok')
    for (const [label, p, want, base] of [
      ['the vault as \\\\?\\UNC\\localhost\\' + drive + '$', '\\\\?\\UNC' + uncOf(v2).slice(1), false],
      ['the vault as \\\\?\\' + drive + ':\\', '\\\\?\\' + v2, false],
      ['the vault as \\\\.\\' + drive + ':\\', '\\\\.\\' + v2, false],
      ['the vault as //?/' + drive + ':/', '//?/' + fw(v2), false],
      ['a \\\\?\\GLOBALROOT device path', '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\x', false],
      ['the vault as \\\\localhost\\' + drive + '$, the chat\'s folder local', uncOf(v2), false],
      ['the vault as \\\\localhost\\' + drive + '$, the chat\'s folder on that share', uncOf(v2), false, uncOf(local)],
      ['the home folder\'s .ssh as \\\\localhost\\' + drive + '$, the chat\'s folder on that share', uncOf(path.join(H, '.ssh')), false, uncOf(local)],
      ['an honest folder as \\\\?\\' + drive + ':\\', '\\\\?\\' + local, true],
      ['an honest folder as \\\\localhost\\' + drive + '$, the chat\'s folder on that share', uncOf(local), true, uncOf(local)],
      ['an honest folder as \\\\localhost\\' + drive + '$, the chat\'s folder local', uncOf(local), false],
    ]) {
      if (label.includes('.ssh')) fs.mkdirSync(path.join(H, '.ssh'), { recursive: true })
      check('1: the place rule on ' + label + ': ' + (want ? 'allowed' : 'refused'), files.gitPlaceOk(p, base || local) === want)
    }
    const others = []
    for (const [label, name] of [['\\\\localhost\\' + drive + '$', uncOf(v2) + '\\.git\\objects'], ['//127.0.0.1/' + drive + '$', uncOf(v2, '127.0.0.1', '/') + '/.git/objects']]) {
      const id = 'netalt' + others.length
      const d = repo(id)
      write(path.join(d, '.git', 'objects', 'info', 'alternates'), name + '\n')
      write(path.join(d, '.git', 'refs', 'heads', 'main'), v2Id + '\n')
      others.push([id, d, 'alternates as ' + label, ['show', 'HEAD:notes.txt']])
    }
    {
      const d = chatAt('netcommon')
      write(path.join(d, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      write(path.join(d, '.git', 'commondir'), uncOf(v2, 'localhost', '/') + '/.git\n')
      others.push(['netcommon', d, 'commondir as //localhost/' + drive + '$', ['log', '--oneline']])
      const w = repo('networktree')
      git(w, 'config', 'core.worktree', uncOf(v2, 'localhost', '/'))
      others.push(['networktree', w, 'core.worktree as //localhost/' + drive + '$', null])
    }
    for (const [id, d, label, ctl] of others) {
      if (ctl) console.log('  (' + label + ': plain git there ' + (/vault commit|SWITCHER_ONLY/.test(plain(d, ...ctl).stdout) ? 'reads the vault' : 'does not read it') + ')')
      for (const [rq, fn] of both(id, d)) {
        const r = await refusal(fn)
        check('1: ' + label + ': ' + rq + ' refused, nothing of it shown', refused(r) && !leaks(r), JSON.stringify(r).slice(0, 300))
      }
    }
    const honest = repo('nethonest')
    write(path.join(honest, 'a.txt'), 'one\n')
    git(honest, 'add', '-A')
    git(honest, 'commit', '-qm', 'one')
    const hu = uncOf(honest)
    const ho = await refusal(() => gr.openRepo(opener(hu), hu, files))
    check('1 honest: a repository opened as \\\\localhost\\' + drive + '$\\... opens (the place rules pass)', !refused(ho) && ho.answered.prefix === '', JSON.stringify(ho).slice(0, 300))
    const same = chatAt('netsame')
    fs.writeFileSync(path.join(same, '.git'), 'gitdir: ' + uncOf(v2, 'localhost', '/') + '/.git\n')
    const su = uncOf(same)
    const so = await refusal(() => gr.openRepo(opener(su), su, files))
    check('1: a chat on \\\\localhost\\' + drive + '$ whose .git names the vault on that same share: refused', refused(so) && so.status === 403, JSON.stringify(so).slice(0, 300))
    const subst = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'subst.exe')
    const letter = 'QRSTUVWXYJKLMNOP'.split('').find((l) => !fs.existsSync(l + ':\\'))
    if (letter && fs.existsSync(subst)) {
      let made = false
      try {
        execFileSync(subst, [letter + ':', code], { stdio: 'pipe' })
        made = true
        const sd = letter + ':\\nethonest'
        chats.substok = { cwd: sd, file: null }
        const sc = await refusal(() => files.gitChanges('substok', sd))
        check('1 honest: a repository on a subst drive (' + letter + ':) answers gitChanges', !refused(sc), JSON.stringify(sc).slice(0, 300))
        const vs = chatAt('netsubst')
        execFileSync(subst, [letter + ':', '/D'], { stdio: 'pipe' })
        execFileSync(subst, [letter + ':', H], { stdio: 'pipe' })
        fs.writeFileSync(path.join(vs, '.git'), 'gitdir: ' + letter + ':/.claude-switcher/vault2/.git\n')
        for (const [rq, fn] of both('netsubst', vs)) {
          const r = await refusal(fn)
          check('1: a .git file naming the vault through a subst drive: ' + rq + ' refused, nothing of it shown', refused(r) && !leaks(r), JSON.stringify(r).slice(0, 300))
        }
      } finally {
        if (made) { try { execFileSync(subst, [letter + ':', '/D'], { stdio: 'pipe' }) } catch {  } }
      }
      check('1 cleanup: the subst drive is gone', !fs.existsSync(letter + ':\\'))
    } else console.log('  (no free drive letter or no subst.exe: the subst cases were not tried)')
  } else console.log('  (not Windows: the network-style spellings were not tried)')

  console.log('round 2, MUST 2: links inside .git into another repository\'s data')
  const { v: vp, id: vpId } = vaultRepo('vaultpack', 'PACKED_SECRET')
  git(vp, 'repack', '-a', '-d', '-q')
  git(vp, 'prune-packed')
  const { v: vl, id: vlId } = vaultRepo('vaultloose', 'SWITCHER_ONLY_LOOSE')
  const looseDirs = fs.readdirSync(path.join(vl, '.git', 'objects')).filter((x) => /^[0-9a-f]{2}$/.test(x))
  const linkCases = []
  {
    const d = repo('lnpack')
    junction(path.join(vp, '.git', 'objects', 'pack'), path.join(d, '.git', 'objects', 'pack'))
    write(path.join(d, '.git', 'refs', 'heads', 'main'), vpId + '\n')
    linkCases.push(['lnpack', d, 'objects/pack as a junction'])
  }
  {
    const d = repo('lnfan')
    for (const x of looseDirs) junction(path.join(vl, '.git', 'objects', x), path.join(d, '.git', 'objects', x))
    write(path.join(d, '.git', 'refs', 'heads', 'main'), vlId + '\n')
    linkCases.push(['lnfan', d, 'fan-out folders as junctions'])
  }
  {
    const d = repo('lnobjects')
    junction(path.join(vl, '.git', 'objects'), path.join(d, '.git', 'objects'))
    write(path.join(d, '.git', 'refs', 'heads', 'main'), vlId + '\n')
    linkCases.push(['lnobjects', d, 'objects itself as a junction'])
  }
  {
    const d = repo('lnrefs')
    junction(path.join(vl, '.git', 'refs'), path.join(d, '.git', 'refs'))
    linkCases.push(['lnrefs', d, 'refs as a junction'])
  }
  {
    const d = repo('lnfile')
    let ok = true
    try {
      for (const x of looseDirs) {
        fs.mkdirSync(path.join(d, '.git', 'objects', x), { recursive: true })
        for (const f of fs.readdirSync(path.join(vl, '.git', 'objects', x))) fs.symlinkSync(path.join(vl, '.git', 'objects', x, f), path.join(d, '.git', 'objects', x, f), 'file')
      }
    } catch { ok = false }
    write(path.join(d, '.git', 'refs', 'heads', 'main'), vlId + '\n')
    if (ok) linkCases.push(['lnfile', d, 'loose object files as symbolic links'])
    else console.log('  (file symbolic links can\'t be made here: that case was not tried)')
  }
  for (const [id, d, label] of linkCases) {
    const ctl = plain(d, 'show', 'HEAD:notes.txt')
    console.log('  (' + label + ': plain git there ' + (/SWITCHER_ONLY|PACKED_SECRET/.test(ctl.stdout) ? 'reads the vault' : 'does not read it') + ')')
    for (const [rq, fn] of both(id, d)) {
      const r = await refusal(fn)
      check('2: ' + label + ' into the vault: ' + rq + ' refused, nothing of it shown', refused(r) && !leaks(r), JSON.stringify(r).slice(0, 300))
    }
  }
  {
    const d = repo('lnhonest')
    write(path.join(d, 'a.txt'), 'one\n')
    git(d, 'add', '-A')
    git(d, 'commit', '-qm', 'one')
    git(d, 'repack', '-a', '-d', '-q')
    git(d, 'prune-packed')
    const store = path.join(code, 'packstore')
    fs.mkdirSync(store, { recursive: true })
    fs.renameSync(path.join(d, '.git', 'objects', 'pack'), path.join(store, 'pack'))
    junction(path.join(store, 'pack'), path.join(d, '.git', 'objects', 'pack'))
    write(path.join(d, 'a.txt'), 'two\n')
    const hc = await refusal(() => files.gitChanges('lnhonest', d))
    const hd = await refusal(() => files.gitDiff('lnhonest', d, 'a.txt'))
    check('2 honest: objects/pack as a junction to an allowed folder: gitChanges and gitDiff answer', !refused(hc) && !refused(hd) && hd.answered.hunks.length === 1 && hd.answered.hunks[0].lines.includes('+two'), JSON.stringify([hc, hd]).slice(0, 300))
  }

  console.log('round 2, SHOULD 2: Git LFS files are said to be kept there, not shown as a wrong diff')
  clearMarks()
  {
    const d = repo('lfs')
    const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 16\n'
    write(path.join(d, 'big.bin'), pointer)
    write(path.join(d, 'a.txt'), 'one\n')
    write(path.join(d, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n')
    git(d, 'add', '-A')
    git(d, 'commit', '-qm', 'one')
    fs.appendFileSync(path.join(d, '.git', 'config'), '[filter "lfs"]\n\tclean = ' + touch('lfs') + '\n\tsmudge = cat\n\trequired = true\n')
    write(path.join(d, 'big.bin'), 'LFS CONTENT TWO\n')
    write(path.join(d, 'a.txt'), 'two\n')
    const lc = await refusal(() => files.gitChanges('lfs', d))
    const big = !refused(lc) && lc.answered.files.find((f) => f.path === 'big.bin')
    check('3: gitChanges marks the LFS file as kept by the lfs filter', big && big.filter === 'lfs', JSON.stringify(lc).slice(0, 400))
    const plainA = !refused(lc) && lc.answered.files.find((f) => f.path === 'a.txt')
    check('3: and an ordinary file there carries no such mark', plainA && !('filter' in plainA), JSON.stringify(plainA))
    const ld = await refusal(() => files.gitDiff('lfs', d, 'big.bin'))
    check('3: gitDiff of the LFS file shows no pointer and says it is kept in Git LFS', !refused(ld) && ld.answered.hunks.length === 0 && ld.answered.filter === 'lfs' && /Git LFS/.test(ld.answered.note || '') && !/git-lfs|oid sha256|LFS CONTENT/.test(JSON.stringify(ld)), JSON.stringify(ld).slice(0, 400))
    const ad = await refusal(() => files.gitDiff('lfs', d, 'a.txt'))
    check('3: an ordinary file there still diffs', !refused(ad) && ad.answered.hunks.length === 1 && !('filter' in ad.answered), JSON.stringify(ad).slice(0, 300))
    check('3: the lfs filter never ran', !markers().includes('MARK-lfs'), markers().join(','))
  }

  console.log('round 2: honest repositories still answer')
  {
    const odd = path.join(code, 'Prøve mappe ü 中')
    fs.mkdirSync(odd, { recursive: true })
    git(odd, 'init', '-q')
    chats.odd = { cwd: odd, file: null }
    write(path.join(odd, 'é file.txt'), 'one\n')
    git(odd, 'add', '-A')
    git(odd, 'commit', '-qm', 'one')
    write(path.join(odd, 'é file.txt'), 'two\n')
    const oc = await refusal(() => files.gitChanges('odd', odd))
    const od = await refusal(() => files.gitDiff('odd', odd, 'é file.txt'))
    check('honest: a folder with spaces and non-ASCII letters: gitChanges and gitDiff answer', !refused(oc) && oc.answered.files.some((f) => f.path === 'é file.txt' && f.status === 'M') && !refused(od) && od.answered.hunks.length === 1 && od.answered.hunks[0].lines.includes('+two'), JSON.stringify([oc, od]).slice(0, 300))
    const inner = repo('subinner')
    write(path.join(inner, 'in.txt'), 'inner\n')
    git(inner, 'add', '-A')
    git(inner, 'commit', '-qm', 'inner')
    const outer = repo('subouter')
    write(path.join(outer, 'x.txt'), 'x\n')
    git(outer, 'add', '-A')
    git(outer, 'commit', '-qm', 'outer')
    git(outer, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', fw(inner), 'mod')
    git(outer, 'commit', '-qm', 'with a submodule')
    write(path.join(outer, 'x.txt'), 'x changed\n')
    write(path.join(outer, 'mod', 'in.txt'), 'inner changed\n')
    const sc = await refusal(() => files.gitChanges('subouter', outer))
    const sd = await refusal(() => files.gitDiff('subouter', outer, 'x.txt'))
    check('honest: a repository with a submodule: gitChanges and gitDiff answer', !refused(sc) && sc.answered.files.some((f) => f.path === 'x.txt') && !refused(sd) && sd.answered.hunks.length === 1, JSON.stringify([sc, sd]).slice(0, 300))
    const mod = path.join(outer, 'mod')
    chats.submod = { cwd: mod, file: null }
    const mc = await refusal(() => files.gitChanges('submod', mod))
    const md = await refusal(() => files.gitDiff('submod', mod, 'in.txt'))
    check('honest: the submodule\'s own folder (its .git a file into the outer .git/modules): gitChanges and gitDiff answer', !refused(mc) && mc.answered.files.some((f) => f.path === 'in.txt') && !refused(md) && md.answered.hunks.length === 1, JSON.stringify([mc, md]).slice(0, 300))
  }

  console.log('round 2: a git older than 2.31 says so')
  {
    const ok = path.join(code, 'ok')
    const fake = (version) => async (args) => {
      if (args[0] === 'rev-parse') return { out: '--path-format=absolute\ntrue\n' + fw(path.join(ok, '.git')) + '\n.git\n' + fw(ok) + '\n\n', cut: false }
      if (args[0] === 'version') return { out: 'git version ' + version + '\n', cut: false }
      throw new gr.GitFail('unexpected', 400, '', 1)
    }
    const o = await refusal(() => gr.openRepo(fake('2.30.2.windows.1'), ok, files))
    check('old git: git 2.30 is answered as too old, naming 2.31, not "not a git repository"', refused(o) && /2\.31/.test(o.message) && !/isn’t a git repository/.test(o.message), JSON.stringify(o))
    const n2 = await refusal(() => gr.openRepo(fake('2.49.0.windows.1'), ok, files))
    check('old git control: a new git with an odd answer is still "not a git repository"', refused(n2) && /isn’t a git repository/.test(n2.message), JSON.stringify(n2))
  }
}

async function round3({ code }) {
  console.log('round 3, MUST 1: a loop of junctions inside .git/refs ends the walk at once')
  for (const n of [2, 3]) {
    const d = path.join(code, 'loop' + n)
    fs.mkdirSync(d, { recursive: true })
    git(d, 'init', '-q')
    write(path.join(d, 'a.txt'), 'one\n')
    git(d, 'add', '-A')
    git(d, 'commit', '-qm', 'one')
    write(path.join(d, 'a.txt'), 'two\n')
    const refs = path.join(d, '.git', 'refs')
    const links = []
    try {
      for (let i = 0; i < n; i++) { const l = path.join(refs, 'l' + i); fs.symlinkSync(refs, l, 'junction'); links.push(l) }
      const t = Date.now()
      const r = spawnSync(process.execPath, [__filename, '--loop-child', d], { env: process.env, encoding: 'utf8', timeout: 5000 })
      const ms = Date.now() - t
      const line = (r.stdout || '').split('\n').find((x) => x.startsWith('LOOP-RESULT '))
      const got = line ? JSON.parse(line.slice(12)) : null
      check('3 ' + n + ' junctions: the request process ends by itself within 5 seconds', got && r.status === 0, 'took ' + ms + ' ms, ' + (r.error ? r.error.code : 'status ' + r.status))
      if (!got) continue
      const fine = (x) => x.ms < 2000 && 'answered' in x
      check('3 ' + n + ' junctions: gitChanges answers within 2 seconds (the links lead inside the same .git)', fine(got.changes) && got.changes.answered.files.some((f) => f.path === 'a.txt'), JSON.stringify(got.changes).slice(0, 300))
      check('3 ' + n + ' junctions: gitDiff answers within 2 seconds', fine(got.diff) && got.diff.answered.hunks.length === 1, JSON.stringify(got.diff).slice(0, 300))
      check('3 ' + n + ' junctions: a timer kept firing meanwhile (longest gap under 1 second)', got.gap < 1000, got.gap + ' ms')
      console.log('       (' + n + ' junctions: gitChanges ' + got.changes.ms + ' ms, gitDiff ' + got.diff.ms + ' ms, longest timer gap ' + got.gap + ' ms)')
    } finally {
      for (const l of links) fs.unlinkSync(l)
      fs.rmSync(d, { recursive: true, force: true })
    }
  }
  for (const kind of ['folders', 'links']) {
    const d = path.join(code, 'ceiling-' + kind)
    fs.mkdirSync(d, { recursive: true })
    git(d, 'init', '-q')
    write(path.join(d, 'a.txt'), 'one\n')
    git(d, 'add', '-A')
    git(d, 'commit', '-qm', 'one')
    const many = path.join(d, '.git', 'refs', 'many')
    fs.mkdirSync(many)
    const links = []
    try {
      for (let i = 0; i < (kind === 'folders' ? 6000 : 1100); i++) {
        const at = path.join(many, 'x' + i)
        if (kind === 'folders') fs.mkdirSync(at); else { fs.symlinkSync(many, at, 'junction'); links.push(at) }
      }
      const t = Date.now()
      const r = spawnSync(process.execPath, [__filename, '--loop-child', d], { env: process.env, encoding: 'utf8', timeout: 5000 })
      const line = (r.stdout || '').split('\n').find((x) => x.startsWith('LOOP-RESULT '))
      const got = line ? JSON.parse(line.slice(12)) : null
      check('3 ceiling: more ' + kind + ' in refs than an honest repository has: gitChanges refused as unsafe within 1 second', got && got.changes.status === 500 && got.changes.ms < 1000, got ? JSON.stringify(got.changes) : 'took ' + (Date.now() - t) + ' ms')
      if (got) console.log('       (' + kind + ': refused after ' + got.changes.ms + ' ms, longest timer gap ' + got.gap + ' ms)')
    } finally {
      for (const l of links) fs.unlinkSync(l)
      fs.rmSync(d, { recursive: true, force: true })
    }
  }
}

main().catch((e) => { console.error(e); console.log('\n' + passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1) })
