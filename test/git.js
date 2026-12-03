const assert = require('assert')
const fs = require('fs')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')
const WebSocket = require('ws')

assert.ok(process.env.CLAUDE_HUB_GIT_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete process.env[k]

const { Files } = require('../src/files')
const { GitReader, findGit, relParts } = require('../src/git')

if (process.argv[2] === '--loop-child') {
  const dir = process.argv[3]
  const r = new GitReader({ files: new Files({ home: fs.realpathSync.native(os.homedir()), chat: () => ({ cwd: dir, file: null }) }) })
  let last = Date.now()
  let gap = 0
  const tick = setInterval(() => { const t = Date.now(); gap = Math.max(gap, t - last); last = t }, 5)
  const one = async (fn) => { const t = Date.now(); try { const v = await fn(); return { ms: Date.now() - t, answered: v } } catch (e) { return { ms: Date.now() - t, status: e.status, message: e.message } } }
  ;(async () => {
    const out = {}
    out.summary = await one(() => r.summary('loop'))
    out.changes = await one(() => r.changes('loop'))
    out.log = await one(() => r.log('loop'))
    out.diff = await one(() => r.diff('loop', 'a.txt', 'unstaged'))
    const id = out.log.answered && out.log.answered.commits[0] && out.log.answered.commits[0].id
    out.commitDiff = await one(() => r.commitDiff('loop', id || 'HEAD', 'a.txt'))
    await new Promise((res) => setTimeout(res, 20))
    clearInterval(tick)
    out.gap = Math.max(gap, Date.now() - last)
    console.log('LOOP-RESULT ' + JSON.stringify(out))
  })()
  return
}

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
const write = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data) }
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test Person', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false'].concat(args), { cwd, stdio: 'pipe', encoding: 'utf8' })
async function refusal(fn) {
  try { const v = await fn(); return { answered: v } } catch (e) { return { status: e.status, message: e.message } }
}
const refused = (r, status) => r && !('answered' in r) && (status == null || r.status === status)
function snapshot(dir) {
  const out = {}
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { out[path.relative(dir, p) + '/'] = 'dir'; walk(p) } else {
        const s = fs.statSync(p)
        out[path.relative(dir, p)] = s.size + ':' + s.mtimeMs
      }
    }
  }
  walk(dir)
  return out
}
const sameSnap = (a, b) => {
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  if (ka.join('\n') !== kb.join('\n')) return 'names differ: ' + ka.filter((k) => !b[k]).concat(kb.filter((k) => !a[k])).join(',')
  const diff = ka.filter((k) => a[k] !== b[k])
  return diff.length ? 'changed: ' + diff.join(',') : ''
}

async function main() {
  const H = fs.realpathSync.native(os.homedir())
  const code = path.join(H, 'code')
  const chats = {}
  const files = new Files({ home: H, chat: (id) => chats[id] || null })
  const reader = new GitReader({ files })

  console.log('git reader: finding git')
  const found = findGit()
  check('git is found once, by its full path', typeof found === 'string' && path.isAbsolute(found) && fs.statSync(found).isFile(), String(found))
  check('the reader runs that same path', reader.git() === found)

  const main = path.join(code, 'main')
  fs.mkdirSync(main, { recursive: true })
  git(main, 'init', '-q')
  const many = Array.from({ length: 30 }, (_, i) => 'line ' + i).join('\n') + '\n'
  write(path.join(main, 'a.txt'), 'one\ntwo\nthree\n')
  write(path.join(main, 'del.txt'), 'to be deleted\n')
  write(path.join(main, 'ren-old.txt'), many)
  write(path.join(main, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0, 5]))
  write(path.join(main, 'notes.txt'), 'notes\n')
  write(path.join(main, 'still.txt'), 'never changes\n')
  write(path.join(main, '-dash.txt'), 'dash\n')
  write(path.join(main, '.env'), 'MADE_UP_SECRET=1\n')
  write(path.join(main, 'keys', 'server.pem'), 'MADE_UP_KEY\n')
  write(path.join(main, 'big.txt'), 'x\n')
  git(main, 'add', '-A')
  git(main, 'commit', '-qm', 'First commit with .env and a key')
  git(main, 'branch', 'other')
  git(main, 'checkout', '-q', 'other')
  write(path.join(main, 'theirs.txt'), 'upstream only\n')
  git(main, 'add', 'theirs.txt')
  git(main, 'commit', '-qm', 'Upstream work')
  git(main, 'update-ref', 'refs/remotes/origin/main', 'other')
  git(main, 'checkout', '-q', 'main')
  git(main, 'branch', '-D', 'other')
  git(main, 'config', 'remote.origin.url', 'https://example.invalid/made-up.git')
  git(main, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
  git(main, 'config', 'branch.main.remote', 'origin')
  git(main, 'config', 'branch.main.merge', 'refs/heads/main')
  write(path.join(main, 'notes.txt'), 'notes\nmore notes\n')
  write(path.join(main, '.env'), 'MADE_UP_SECRET=2\n')
  git(main, 'add', '-A')
  git(main, 'commit', '-qm', 'Local work')
  write(path.join(main, 'a.txt'), 'one\nTWO\nthree\n')
  git(main, 'add', 'a.txt')
  write(path.join(main, 'a.txt'), 'one\nTWO\nthree\nfour\n')
  git(main, 'rm', '-q', 'del.txt')
  git(main, 'mv', 'ren-old.txt', 'ren-new.txt')
  write(path.join(main, 'notes.txt'), 'notes\nmore notes\nunstaged\n')
  write(path.join(main, 'bin.dat'), Buffer.from([0, 9, 9, 9, 0, 5]))
  write(path.join(main, '-dash.txt'), 'dash changed\n')
  write(path.join(main, '.env'), 'MADE_UP_SECRET=3\n')
  write(path.join(main, 'keys', 'server.pem'), 'MADE_UP_KEY_2\n')
  write(path.join(main, 'new.txt'), 'brand new\nfile\n')
  write(path.join(main, '.env.local'), 'MADE_UP_LOCAL=1\n')
  write(path.join(main, 'id_rsa'), 'MADE_UP_PRIVATE\n')
  write(path.join(main, 'with space.txt'), 'spaced\n')
  write(path.join(main, 'big.txt'), Array.from({ length: 20000 }, (_, i) => 'big line ' + i).join('\n') + '\n')
  chats.main = { cwd: main, file: null }
  await sleep(20)
  write(path.join(main, 'still.txt'), 'never changes\n')
  const before = snapshot(main)

  console.log('git reader: summary')
  const sum = await reader.summary('main')
  check('summary: a repository, branch main, not detached', sum.git === true && sum.repo === true && sum.branch === 'main' && sum.detached === false && sum.prefix === '', JSON.stringify(sum))
  check('summary: the upstream origin/main, one ahead and one behind (from the refs on disk)', sum.upstream && sum.upstream.name === 'origin/main' && sum.upstream.ahead === 1 && sum.upstream.behind === 1, JSON.stringify(sum.upstream))
  check('summary: the commit as a short id', /^[0-9a-f]{7,}$/.test(sum.commit || ''))
  console.log('  example summary: ' + JSON.stringify(sum))

  console.log('git reader: changes')
  const ch = await reader.changes('main')
  const has = (list, p, st, from) => list.some((x) => x.path === p && x.status === st && (from === undefined || x.from === from))
  check('changes: a staged modification', has(ch.staged, 'a.txt', 'M'), JSON.stringify(ch.staged))
  check('changes: the same file also not staged', has(ch.unstaged, 'a.txt', 'M'), JSON.stringify(ch.unstaged))
  check('changes: a staged deletion', has(ch.staged, 'del.txt', 'D'))
  check('changes: a staged rename, with the old name', has(ch.staged, 'ren-new.txt', 'R', 'ren-old.txt'))
  check('changes: unstaged changes, a binary file, a name starting with -', has(ch.unstaged, 'notes.txt', 'M') && has(ch.unstaged, 'bin.dat', 'M') && has(ch.unstaged, '-dash.txt', 'M'))
  check('changes: untracked files, a name with a space as it is', has(ch.untracked, 'new.txt', '?') && has(ch.untracked, 'with space.txt', '?'), JSON.stringify(ch.untracked))
  const chText = JSON.stringify(ch)
  check('changes: nothing on the deny list is named (.env, .env.local, id_rsa, *.pem)', !/\.env|id_rsa|\.pem|MADE_UP/.test(chText), chText)
  check('changes: the files left out are counted (withheld 4), none outside', ch.withheld === 4 && ch.outside === 0, JSON.stringify([ch.withheld, ch.outside]))
  console.log('  example changes: ' + chText.slice(0, 600))

  console.log('git reader: one file\'s diff')
  const dStaged = await reader.diff('main', 'a.txt', 'staged')
  check('diff staged: index against the last commit', dStaged.hunks.length === 1 && dStaged.hunks[0].lines.includes('-two') && dStaged.hunks[0].lines.includes('+TWO') && !dStaged.hunks[0].lines.includes('+four'), JSON.stringify(dStaged))
  const dUn = await reader.diff('main', 'a.txt', 'unstaged')
  check('diff unstaged: the file against the index', dUn.hunks.length === 1 && dUn.hunks[0].lines.includes('+four') && !dUn.hunks[0].lines.includes('-two'), JSON.stringify(dUn))
  check('diff: the shape the diff view takes', ['oldStart', 'oldLines', 'newStart', 'newLines', 'lines'].every((k) => k in dUn.hunks[0]) && dUn.path === 'a.txt' && dUn.side === 'unstaged')
  console.log('  example diff: ' + JSON.stringify(dUn))
  const dNew = await reader.diff('main', 'new.txt', 'untracked')
  check('diff untracked: all added', dNew.hunks.length === 1 && dNew.hunks[0].oldLines === 0 && dNew.hunks[0].lines.join('|') === '+brand new|+file', JSON.stringify(dNew))
  const dBin = await reader.diff('main', 'bin.dat', 'unstaged')
  check('diff: a binary file says so', dBin.binary === true && dBin.hunks.length === 0, JSON.stringify(dBin))
  const dDel = await reader.diff('main', 'del.txt', 'staged')
  check('diff: a deleted file, all removed', dDel.hunks.length === 1 && dDel.hunks[0].lines.join('|') === '-to be deleted', JSON.stringify(dDel))
  const dRen = await reader.diff('main', 'ren-new.txt', 'staged', 'ren-old.txt')
  check('diff: a rename with its old name: one change, no lines changed', dRen.from === 'ren-old.txt' && dRen.hunks.length === 0 && !dRen.binary, JSON.stringify(dRen))
  const dDash = await reader.diff('main', '-dash.txt', 'unstaged')
  check('diff: a file named -dash.txt is taken as a name, not an option', dDash.hunks.length === 1 && dDash.hunks[0].lines.includes('+dash changed'), JSON.stringify(dDash))
  const dSpace = await reader.diff('main', 'with space.txt', 'untracked')
  check('diff: an untracked name with a space', dSpace.hunks.length === 1)
  const dNotUntracked = await refusal(() => reader.diff('main', 'a.txt', 'untracked'))
  check('diff: a tracked file asked for as untracked: refused', refused(dNotUntracked, 404), JSON.stringify(dNotUntracked))
  const big = await reader.diff('main', 'big.txt', 'unstaged')
  const bigLines = big.hunks.reduce((n, h) => n + h.lines.length, 0)
  check('limits: a huge diff is cut (5000 lines at most)', big.cut === true && bigLines === 5000, bigLines + ' ' + big.cut)
  const small = new GitReader({ files, diffCap: 2000 })
  const capped = await small.diff('main', 'big.txt', 'unstaged')
  check('limits: past the output cap git is ended and the answer says cut', capped.cut === true && capped.hunks.length >= 1 && capped.hunks[0].lines.every((l) => /^[-+ ]/.test(l)), JSON.stringify(capped).slice(0, 200))

  console.log('git reader: the deny list')
  for (const [p, side] of [['.env', 'unstaged'], ['.env.local', 'untracked'], ['id_rsa', 'untracked'], ['keys/server.pem', 'unstaged'], ['.git/config', 'unstaged'], ['.git/HEAD', 'unstaged']]) {
    const r = await refusal(() => reader.diff('main', p, side))
    check('diff of ' + p + ': refused, nothing of it shown', refused(r, 403) && !JSON.stringify(r).includes('MADE_UP'), JSON.stringify(r))
  }

  console.log('git reader: history')
  const lg = await reader.log('main')
  check('log: newest first, with id, short id, subject, author, date', lg.commits.length === 2 && lg.commits[0].subject === 'Local work' && lg.commits[1].subject === 'First commit with .env and a key' &&
    lg.commits.every((c) => /^[0-9a-f]{40}$/.test(c.id) && c.id.startsWith(c.short) && c.author === 'Test Person' && !Number.isNaN(Date.parse(c.date))) && lg.more === false, JSON.stringify(lg))
  console.log('  example log: ' + JSON.stringify(lg))
  const page = await reader.log('main', 0, 1)
  const page2 = await reader.log('main', 1, 1)
  check('log: paged (count 1: one commit and more; skip 1: the next and no more)', page.commits.length === 1 && page.more === true && page2.commits.length === 1 && page2.more === false && page2.commits[0].id === lg.commits[1].id)
  const first = lg.commits[1]
  const cm = await reader.commit('main', first.short)
  const cmText = JSON.stringify(cm)
  check('commit: its details and changed files (all added, the first commit)', cm.commit.id === first.id && cm.commit.parents.length === 0 && cm.files.some((f) => f.path === 'a.txt' && f.status === 'A') && cm.files.some((f) => f.path === 'ren-old.txt'), cmText)
  check('commit: the deny list\'s files are left out, only counted', !/"path":"[^"]*(\.env|\.pem)/.test(cmText) && cm.withheld === 2, cmText)
  console.log('  example commit: ' + cmText.slice(0, 500))
  const cm2 = await reader.commit('main', lg.commits[0].id)
  check('commit: a later one against its parent', cm2.files.length === 1 && cm2.files[0].path === 'notes.txt' && cm2.files[0].status === 'M' && cm2.withheld === 1 && cm2.commit.parents.length === 1, JSON.stringify(cm2))
  const cd = await reader.commitDiff('main', lg.commits[0].id, 'notes.txt')
  check('commit diff: one file\'s change in a commit', cd.hunks.length === 1 && cd.hunks[0].lines.includes('+more notes') && cd.commit === lg.commits[0].id, JSON.stringify(cd))
  const cdBin = await reader.commitDiff('main', first.id, 'bin.dat')
  check('commit diff: a binary file says so', cdBin.binary === true, JSON.stringify(cdBin))
  const cdEnv = await refusal(() => reader.commitDiff('main', lg.commits[0].id, '.env'))
  check('commit diff of .env: refused', refused(cdEnv, 403) && !JSON.stringify(cdEnv).includes('MADE_UP'))
  const gone = await refusal(() => reader.commit('main', 'deadbee'))
  check('commit: a well-formed id that isn\'t there: 404', refused(gone, 404), JSON.stringify(gone))

  console.log('git reader: hostile input')
  const marker = path.join(H, 'written-by-output.txt')
  const outRel = path.join(H, 'out2.txt')
  const badPaths = ['../outside.txt', '..', 'sub/../../x', '..\\x', 'C:\\Windows\\win.ini', 'C:/Windows/win.ini', '/etc/passwd', '\\\\host\\share\\x',
    '--output=' + marker, '--output=' + marker.split(path.sep).join('/'), '-o' + outRel, ':(glob)*', ':(top)a.txt', ':/a.txt', ':!a.txt', '*.txt', '*',
    'a.txt\0b', 'a.txt\n--all', '', './a.txt', 'a.txt/', '//a.txt', 123, null, { path: 'a.txt' }, ['a.txt']]
  const hostileOut = []
  for (const p of badPaths) {
    const r = await refusal(() => reader.diff('main', p, 'unstaged'))
    const r2 = await refusal(() => reader.commitDiff('main', first.id, p))
    hostileOut.push([p, r, r2])
    const harmless = (x) => refused(x) || (x.answered && x.answered.hunks.length === 0 && !x.answered.binary)
    check('hostile path ' + JSON.stringify(p) + ': refused or nothing', harmless(r) && harmless(r2), JSON.stringify([r, r2]).slice(0, 300))
  }
  check('hostile paths: no file was written by --output or -o', !fs.existsSync(marker) && !fs.existsSync(outRel) && !fs.readdirSync(H).some((n) => /written|out2/.test(n)))
  check('relParts: only plain relative names', relParts('a/b.txt') && !relParts('a//b') && !relParts('a\\b') && !relParts('../a') && !relParts('C:x') && !relParts('a\x01'))
  for (const id of ['HEAD', 'main', '--output=x', '-p', 'abc1234 --all', ' abc1234', 'abc1234^', 'abc1234~1', 'ABCDEF1', 'abc123', 'a'.repeat(65), 'abc1234\n', '', null, 1234567, ['abc1234']]) {
    const r = await refusal(() => reader.commit('main', id))
    const r2 = await refusal(() => reader.commitDiff('main', id, 'a.txt'))
    check('hostile commit id ' + JSON.stringify(id) + ': refused (400)', refused(r, 400) && refused(r2, 400), JSON.stringify([r, r2]).slice(0, 200))
  }
  for (const id of ['nope', '', null, 42, {}, 'x'.repeat(400), '../main', 'main\0']) {
    const r = await refusal(() => reader.changes(id))
    const r2 = await refusal(() => reader.summary(id))
    check('hostile chat id ' + JSON.stringify(id).slice(0, 30) + ': 404', refused(r, 404) && refused(r2, 404), JSON.stringify([r, r2]).slice(0, 200))
  }
  for (const [skip, count] of [[-1, 10], [1.5, 10], [100001, 10], ['5', 10], [NaN, 10], [Infinity, 10], [0, 0], [0, 101], [0, '10'], [0, -5], [0, 2.5], [null, {}]]) {
    const r = await refusal(() => reader.log('main', skip, count))
    check('numbers out of bounds: skip ' + JSON.stringify(skip) + ', count ' + JSON.stringify(count) + ': 400', refused(r, 400), JSON.stringify(r))
  }
  for (const side of ['both', '', null, 'STAGED', 1]) {
    const r = await refusal(() => reader.diff('main', 'a.txt', side))
    check('a side that isn\'t one (' + JSON.stringify(side) + '): 400', refused(r, 400))
  }
  const fromBad = await refusal(() => reader.diff('main', 'ren-new.txt', 'staged', '../x'))
  check('a rename\'s old name is checked the same way', refused(fromBad, 403))

  console.log('git reader: nothing written')
  const after = snapshot(main)
  const why = sameSnap(before, after)
  check('nothing written: every file of the repository (names, sizes, times, .git/index too) is the same', why === '', why)
  const idx = fs.statSync(path.join(main, '.git', 'index')).mtimeMs
  await sleep(20)
  git(main, 'status', '--porcelain')
  check('the setup is live: plain git status does rewrite that index', fs.statSync(path.join(main, '.git', 'index')).mtimeMs !== idx)

  console.log('git reader: detached head, no repository, no git')
  const det = path.join(code, 'det')
  fs.mkdirSync(det, { recursive: true })
  git(det, 'init', '-q')
  write(path.join(det, 'f.txt'), '1\n')
  git(det, 'add', '.')
  git(det, 'commit', '-qm', 'one')
  write(path.join(det, 'f.txt'), '2\n')
  git(det, 'commit', '-qam', 'two')
  git(det, 'checkout', '-q', '--detach', 'HEAD~1')
  chats.det = { cwd: det, file: null }
  const ds = await reader.summary('det')
  check('summary: a detached head (no branch, detached, its short id, no upstream)', ds.repo === true && ds.branch === null && ds.detached === true && /^[0-9a-f]{7,}$/.test(ds.commit) && ds.upstream === null, JSON.stringify(ds))
  const dl = await reader.log('det')
  check('log on a detached head: from that commit', dl.commits.length === 1 && dl.commits[0].subject === 'one')
  const empty = path.join(code, 'empty')
  fs.mkdirSync(empty, { recursive: true })
  git(empty, 'init', '-q')
  chats.empty = { cwd: empty, file: null }
  const es = await reader.summary('empty')
  const el = await reader.log('empty')
  check('a repository with no commits yet: branch, no commit, empty history', es.repo === true && es.branch === 'main' && es.commit === null && el.commits.length === 0, JSON.stringify([es, el]))
  const plain = path.join(code, 'plain')
  write(path.join(plain, 'x.txt'), 'x\n')
  chats.plain = { cwd: plain, file: null }
  const ps = await reader.summary('plain')
  check('summary: a folder that is no repository says so', ps.git === true && ps.repo === false, JSON.stringify(ps))
  for (const [name, fn] of [['changes', () => reader.changes('plain')], ['log', () => reader.log('plain')], ['diff', () => reader.diff('plain', 'x.txt', 'unstaged')]]) {
    const r = await refusal(fn)
    check('no repository: ' + name + ' answers "' + 'This folder isn’t a git repository.' + '"', refused(r, 400) && r.message === 'This folder isn’t a git repository.', JSON.stringify(r))
  }
  const noGit = new GitReader({ files, gitPath: null })
  const ng = await noGit.summary('main')
  const ngc = await refusal(() => noGit.changes('main'))
  check('no git: the summary says so, other questions answer in plain words', ng.git === false && refused(ngc, 500) && /isn’t installed/.test(ngc.message), JSON.stringify([ng, ngc]))
  const missingGit = new GitReader({ files, gitPath: path.join(H, 'no-such-git.exe') })
  check('a git path that isn\'t there: also "no git"', (await missingGit.summary('main')).git === false)
  chats.home = { cwd: H, file: null }
  const hm = await refusal(() => reader.summary('home'))
  check('a chat whose folder is the home folder (too broad to be seen): refused', refused(hm, 403), JSON.stringify(hm))

  console.log('git reader: a chat in a subfolder of the repository')
  const mono = path.join(code, 'mono')
  write(path.join(mono, 'top.txt'), 'top\n')
  write(path.join(mono, 'other', 'o.txt'), 'other\n')
  write(path.join(mono, 'app', 'a.txt'), 'app\n')
  git(mono, 'init', '-q')
  git(mono, 'add', '.')
  git(mono, 'commit', '-qm', 'mono start')
  write(path.join(mono, 'top.txt'), 'top changed\n')
  write(path.join(mono, 'other', 'o.txt'), 'other changed\n')
  write(path.join(mono, 'app', 'a.txt'), 'app changed\n')
  git(mono, 'add', '-A')
  git(mono, 'commit', '-qm', 'everything changed')
  write(path.join(mono, 'top.txt'), 'top again\n')
  write(path.join(mono, 'other', 'o.txt'), 'other again\n')
  write(path.join(mono, 'other', 'untracked.txt'), 'u\n')
  write(path.join(mono, 'app', 'a.txt'), 'app again\n')
  git(mono, 'mv', 'other/o.txt', 'app/moved-in.txt')
  git(mono, 'commit', '-qm', 'moved in from outside')
  write(path.join(mono, 'top.txt'), 'top third\n')
  chats.mono = { cwd: path.join(mono, 'app'), file: null }
  const ms = await reader.summary('mono')
  check('subfolder: the summary gives the folder\'s place in the repository', ms.prefix === 'app/', JSON.stringify(ms))
  const mc = await reader.changes('mono')
  const mText = JSON.stringify(mc)
  check('subfolder: only the folder\'s own files, relative to it', has(mc.unstaged, 'a.txt', 'M') && mc.staged.length === 0 && mc.untracked.length === 0, mText)
  const ml = await reader.log('mono')
  const mcm = await reader.commit('mono', ml.commits[0].id)
  const mcm2 = await reader.commit('mono', ml.commits[1].id)
  const all = mText + JSON.stringify(ml) + JSON.stringify(mcm) + JSON.stringify(mcm2)
  check('subfolder: files outside it are never named (changes, history, commits)', !/top\.txt|o\.txt|untracked\.txt|other\//.test(all.replace(/"subject":"[^"]*"/g, '')), all)
  check('subfolder: a file moved in from outside shows without its old name', mcm.files.some((f) => f.path === 'moved-in.txt' && !('from' in f)), JSON.stringify(mcm))
  check('subfolder: commits name only the folder\'s files', mcm2.files.length === 1 && mcm2.files[0].path === 'a.txt' && !JSON.stringify(mcm2).includes('o.txt'), JSON.stringify(mcm2))
  for (const p of ['../top.txt', '../other/o.txt']) {
    const r = await refusal(() => reader.diff('mono', p, 'unstaged'))
    const r2 = await refusal(() => reader.commitDiff('mono', ml.commits[1].id, p))
    check('subfolder: ' + p + ' is refused', refused(r, 403) && refused(r2, 403))
  }

  console.log('git reader: a hostile repository\'s settings')
  const evil = path.join(code, 'evil')
  const binDir = path.join(H, 'evil-bin')
  const mark = (n) => path.join(H, 'MARK-' + n)
  const prog = (n) => {
    const f = path.join(binDir, n + '.sh')
    write(f, '#!/bin/sh\necho ran > "' + mark(n).split(path.sep).join('/') + '"\ncat\n')
    try { fs.chmodSync(f, 0o755) } catch {  }
    return f.split(path.sep).join('/')
  }
  fs.mkdirSync(evil, { recursive: true })
  git(evil, 'init', '-q')
  write(path.join(evil, 'a.txt'), 'one\n')
  write(path.join(evil, 'b.dat'), 'two\n')
  write(path.join(evil, 'c.txt'), 'three\n')
  write(path.join(evil, '.gitattributes'), 'a.txt filter=evil\nb.dat diff=evil\nc.txt diff=cmd\n')
  git(evil, 'add', '.')
  git(evil, 'commit', '-qm', 'x')
  write(path.join(evil, 'd.txt'), 'in the signed commit\n')
  git(evil, 'add', 'd.txt')
  const tree = git(evil, 'write-tree').trim()
  const parent = git(evil, 'rev-parse', 'HEAD').trim()
  const body = 'tree ' + tree + '\nparent ' + parent + '\nauthor A <a@example.invalid> 1700000000 +0000\ncommitter A <a@example.invalid> 1700000000 +0000\n' +
    'gpgsig -----BEGIN PGP SIGNATURE-----\n \n madeup\n -----END PGP SIGNATURE-----\n\nsigned\n'
  const signed = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: evil, input: body, encoding: 'utf8' }).trim()
  git(evil, 'update-ref', 'refs/heads/main', signed)
  const settings = [['filter.evil.clean', 'clean'], ['filter.evil.smudge', 'smudge'], ['filter.evil.process', 'process'], ['filter.evil.required', null],
    ['diff.evil.textconv', 'textconv'], ['diff.cmd.command', 'diffcmd'], ['diff.external', 'external'], ['core.fsmonitor', 'fsmonitor'],
    ['core.pager', 'pager'], ['pager.log', 'pagerlog'], ['pager.diff', 'pagerdiff'], ['pager.status', 'pagerstatus'], ['pager.show', 'pagershow'],
    ['gpg.program', 'gpg'], ['gpg.ssh.program', 'gpgssh'], ['log.showSignature', null], ['core.sshCommand', 'ssh'], ['credential.helper', 'cred'],
    ['core.askPass', 'askpass'], ['core.editor', 'editor'], ['sequence.editor', 'seqeditor'], ['core.hooksPath', null], ['diff.relative', null],
    ['status.submoduleSummary', null], ['submodule.recurse', null], ['remote.origin.url', null], ['core.alternateRefsCommand', 'altrefs']]
  for (const [k, n] of settings) {
    let v
    if (k === 'filter.evil.required' || k === 'log.showSignature' || k === 'status.submoduleSummary' || k === 'submodule.recurse' || k === 'diff.relative') v = 'true'
    else if (k === 'core.hooksPath') v = path.join(evil, 'hooks').split(path.sep).join('/')
    else if (k === 'remote.origin.url') v = 'ext::' + prog('ext') + ' %S'
    else v = prog(n)
    git(evil, 'config', k, v)
  }
  for (const h of ['post-index-change', 'reference-transaction', 'post-checkout', 'pre-auto-gc']) { write(path.join(evil, 'hooks', h), '#!/bin/sh\necho ran > "' + mark('hook-' + h).split(path.sep).join('/') + '"\n'); try { fs.chmodSync(path.join(evil, 'hooks', h), 0o755) } catch {  } }
  write(path.join(evil, 'a.txt'), 'one changed\n')
  write(path.join(evil, 'b.dat'), 'two changed\n')
  write(path.join(evil, 'c.txt'), 'three changed\n')
  write(path.join(evil, 'u.txt'), 'untracked\n')
  git(evil, '-c', 'filter.evil.clean=', '-c', 'filter.evil.required=false', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=nowhere', 'add', 'c.txt')
  write(path.join(evil, 'c.txt'), 'three changed twice\n')
  chats.evil = { cwd: evil, file: null }
  const markers = () => fs.readdirSync(H).filter((n) => n.startsWith('MARK-'))
  for (const n of markers()) fs.unlinkSync(path.join(H, n))
  const saved = {}
  const inherit = { GIT_DIR: path.join(main, '.git'), GIT_EXTERNAL_DIFF: prog('envdiff'), GIT_PAGER: prog('envpager'), PAGER: prog('envpager2'), GIT_SSH_COMMAND: prog('envssh'),
    GIT_CONFIG_PARAMETERS: "'core.fsmonitor'='" + prog('envparam') + "'", GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.external', GIT_CONFIG_VALUE_0: prog('envcount'), GIT_TRACE2_EVENT: path.join(H, 'MARK-trace2') }
  for (const [k, v] of Object.entries(inherit)) { saved[k] = process.env[k]; process.env[k] = v }
  const evilAnswers = []
  try {
    const steps = [
      ['summary', () => reader.summary('evil')], ['changes', () => reader.changes('evil')],
      ['diff a.txt (filter)', () => reader.diff('evil', 'a.txt', 'unstaged')], ['diff b.dat (textconv)', () => reader.diff('evil', 'b.dat', 'unstaged')],
      ['diff c.txt staged (diff command)', () => reader.diff('evil', 'c.txt', 'staged')], ['diff c.txt unstaged', () => reader.diff('evil', 'c.txt', 'unstaged')],
      ['untracked', () => reader.diff('evil', 'u.txt', 'untracked')], ['log (signatures)', () => reader.log('evil')],
      ['commit', () => reader.commit('evil', signed)], ['commit diff', () => reader.commitDiff('evil', parent, 'b.dat')],
    ]
    for (const [name, fn] of steps) {
      const r = await refusal(fn)
      evilAnswers.push([name, r])
      const m = markers()
      check('hostile repository: ' + name + ' answered, and no program of its settings ran', !('status' in r) && m.length === 0, m.join(',') + ' ' + JSON.stringify(r).slice(0, 200))
    }
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } }
  const ec = evilAnswers.find((x) => x[0] === 'changes')[1].answered
  check('hostile repository: an inherited GIT_DIR is ignored (this repository is read)', ec && has(ec.unstaged, 'a.txt', 'M') && has(ec.untracked, 'u.txt', '?'), JSON.stringify(ec))
  const el2 = evilAnswers.find((x) => x[0] === 'log (signatures)')[1].answered
  check('hostile repository: the signed commit is listed', el2 && el2.commits[0].id === signed)
  const plainGit = (...a) => { try { execFileSync('git', a, { cwd: evil, stdio: 'pipe', env: Object.assign({}, process.env, { GIT_OPTIONAL_LOCKS: '0' }) }) } catch {  } }
  plainGit('status', '--porcelain')
  plainGit('-c', 'core.fsmonitor=false', 'diff', 'a.txt')
  const quiet = ['-c', 'filter.evil.process=', '-c', 'filter.evil.clean=', '-c', 'filter.evil.required=false', '-c', 'core.fsmonitor=false']
  plainGit(...quiet, 'diff', 'a.txt')
  plainGit(...quiet, 'diff', '--no-ext-diff', 'b.dat')
  plainGit('log', '-1')
  const live = markers()
  console.log('  (plain git in that repository started: ' + (live.join(', ') || 'nothing') + ')')
  check('the setup is live: plain git starts the fsmonitor, process filter, external diff, textconv and gpg programs there', ['fsmonitor', 'process', 'external', 'textconv', 'gpg'].every((n) => live.includes('MARK-' + n)), live.join(','))

  console.log('git reader: the fix round (findings 1 to 10 of the review)')
  {
    const fw = (p) => p.split(path.sep).join('/')
    const plain = (cwd, ...a) => require('child_process').spawnSync('git', a, { cwd, stdio: 'pipe', encoding: 'utf8', timeout: 20000 })
    const marks = () => fs.readdirSync(H).filter((n) => n.startsWith('MARK-'))
    const clear = () => { for (const n of marks()) fs.unlinkSync(path.join(H, n)) }
    const touch = (n) => '"touch ' + fw(path.join(H, 'MARK-' + n)) + '; cat"'
    const mk = (name) => { const d = path.join(code, name); fs.mkdirSync(d, { recursive: true }); git(d, 'init', '-q'); chats[name] = { cwd: d, file: null }; return d }
    const filterRepo = (name, cfg, attr) => {
      const d = mk(name)
      write(path.join(d, 'a.txt'), 'one\n')
      git(d, 'add', '-A')
      git(d, 'commit', '-qm', 'one')
      fs.appendFileSync(path.join(d, '.git', 'config'), cfg)
      write(path.join(d, '.gitattributes'), attr)
      write(path.join(d, 'a.txt'), 'two\n')
      return d
    }
    const all = (id) => [['summary', () => reader.summary(id)], ['changes', () => reader.changes(id)], ['diff unstaged', () => reader.diff(id, 'a.txt', 'unstaged')],
      ['diff staged', () => reader.diff(id, 'a.txt', 'staged')], ['log', () => reader.log(id)]]

    const dir = mk('dirpath')
    write(path.join(dir, 'sub', '.env'), 'MADE_UP_SECRET=old\n')
    write(path.join(dir, 'sub', 'id_rsa'), 'MADE_UP_KEY_old\n')
    write(path.join(dir, 'sub', 'ok.txt'), 'fine\n')
    write(path.join(dir, 'gone', '.env'), 'GONE_SECRET=1\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'one')
    const firstId = git(dir, 'rev-parse', 'HEAD').trim()
    git(dir, 'rm', '-rq', 'gone')
    git(dir, 'commit', '-qm', 'gone')
    const goneId = git(dir, 'rev-parse', 'HEAD').trim()
    write(path.join(dir, 'sub', '.env'), 'MADE_UP_SECRET=staged\n')
    write(path.join(dir, 'sub', 'id_rsa'), 'MADE_UP_KEY_staged\n')
    write(path.join(dir, 'sub', 'ok.txt'), 'fine staged\n')
    git(dir, 'add', '-A')
    write(path.join(dir, 'sub', '.env'), 'MADE_UP_SECRET=new\n')
    write(path.join(dir, 'sub', 'id_rsa'), 'MADE_UP_KEY_new\n')
    write(path.join(dir, 'sub', 'ok.txt'), 'fine new\n')
    check('1 control: plain git diff of the folder shows the hidden files', /MADE_UP_SECRET=new/.test(plain(dir, 'diff', '--', 'sub').stdout))
    const secret = (r) => /MADE_UP|GONE_SECRET|id_rsa|\.env/.test(JSON.stringify(r))
    for (const [label, fn] of [['diff sub unstaged', () => reader.diff('dirpath', 'sub', 'unstaged')], ['diff sub staged', () => reader.diff('dirpath', 'sub', 'staged')],
      ['diff sub as a rename\'s old name', () => reader.diff('dirpath', 'sub/ok.txt', 'staged', 'sub')],
      ['commitDiff sub', () => reader.commitDiff('dirpath', firstId, 'sub')], ['commitDiff of the deleted folder gone', () => reader.commitDiff('dirpath', goneId, 'gone')]]) {
      const r = await refusal(fn)
      check('1: ' + label + ': refused, nothing of the folder shown', refused(r) && !secret(r), JSON.stringify(r).slice(0, 300))
    }
    const okU = await reader.diff('dirpath', 'sub/ok.txt', 'unstaged')
    const okS = await reader.diff('dirpath', 'sub/ok.txt', 'staged')
    const okC = await reader.commitDiff('dirpath', firstId, 'sub/ok.txt')
    check('1: one file in that folder still answers on each side and in history', okU.hunks.length === 1 && okS.hunks.length === 1 && okC.hunks.length === 1 && !secret([okU, okS, okC]), JSON.stringify([okU, okS, okC]).slice(0, 300))

    clear()
    const fc = filterRepo('fcase', '[filter "foo"]\n\tclean = cat\n[filter "Foo"]\n\tclean = ' + touch('case') + '\n', '*.txt filter=Foo\n')
    const fe = filterRepo('feq', '[filter "a=b"]\n\tclean = ' + touch('eq') + '\n', '*.txt filter=a=b\n')
    for (const [id, d, mark, what] of [['fcase', fc, 'MARK-case', '2: a "Foo" filter next to "foo"'], ['feq', fe, 'MARK-eq', '3: an "a=b" filter']]) {
      for (const [label, fn] of all(id)) {
        const r = await refusal(fn)
        check(what + ': ' + label + ' answers and the filter never runs', !refused(r) && !marks().includes(mark), marks().join(',') + ' ' + JSON.stringify(r).slice(0, 200))
      }
      plain(d, 'status')
      check(what.slice(0, 1) + ' control: plain git status there runs that filter', marks().includes(mark), marks().join(','))
    }

    clear()
    const fp = filterRepo('fpad', '[filter "pad"]\n\tnote = ' + 'x'.repeat(300 * 1024) + '\n[filter "late"]\n\tclean = ' + touch('cap') + '\n', '*.txt filter=late\n')
    const pc = await refusal(() => reader.changes('fpad'))
    const pd = await refusal(() => reader.diff('fpad', 'a.txt', 'unstaged'))
    check('4: a 300 KiB setting value before the filter: answers, and the filter never runs', !refused(pc) && !refused(pd) && marks().length === 0, marks().join(',') + JSON.stringify([pc, pd]).slice(0, 200))
    plain(fp, 'status')
    check('4 control: plain git status there runs it', marks().includes('MARK-cap'))
    clear()
    let many = ''
    for (let i = 0; i < 20000; i++) many += '[filter "n' + String(i).padStart(24, '0') + '"]\n\tclean = cat\n'
    const fl = filterRepo('flots', many + '[filter "last"]\n\tclean = ' + touch('lots') + '\n', '*.txt filter=last\n')
    for (const [label, fn] of all('flots')) {
      const r = await refusal(fn)
      check('4: more filter names than can be read whole: ' + label + ' is not run, the answer says the settings could not be read safely', refused(r) && /settings couldn’t be read safely/.test(r.message) && marks().length === 0, marks().join(',') + ' ' + JSON.stringify(r).slice(0, 200))
    }
    plain(fl, 'status')
    check('4 control: plain git status there runs that last filter', marks().includes('MARK-lots'))
    clear()

    const vault = path.join(H, '.claude-switcher', 'vault')
    fs.mkdirSync(vault, { recursive: true })
    git(vault, 'init', '-q')
    write(path.join(vault, 'notes.txt'), 'SWITCHER_ONLY_TEXT\n')
    git(vault, 'add', '-A')
    git(vault, 'commit', '-qm', 'vault commit')
    const vaultId = git(vault, 'rev-parse', 'HEAD').trim()
    const vr = await refusal(() => files.check('main', path.join(vault, 'notes.txt')))
    check('5 control: the vault\'s file is refused by the file rules', refused(vr, 403))
    const leaks = (r) => /SWITCHER_ONLY|notes\.txt|vault/.test(JSON.stringify(r))
    const every = (id) => [['summary', () => reader.summary(id)], ['changes', () => reader.changes(id)], ['log', () => reader.log(id)],
      ['commit', () => reader.commit(id, vaultId)], ['commitDiff', () => reader.commitDiff(id, vaultId, 'notes.txt')], ['diff', () => reader.diff(id, 'notes.txt', 'staged')]]
    const ptr = path.join(code, 'vptr')
    fs.mkdirSync(ptr, { recursive: true })
    fs.writeFileSync(path.join(ptr, '.git'), 'gitdir: ' + fw(path.join(vault, '.git')) + '\n')
    chats.vptr = { cwd: ptr, file: null }
    const cdir = path.join(code, 'vcommon')
    write(path.join(cdir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    write(path.join(cdir, '.git', 'commondir'), fw(path.join(vault, '.git')) + '\n')
    chats.vcommon = { cwd: cdir, file: null }
    const alt = mk('valt')
    write(path.join(alt, '.git', 'objects', 'info', 'alternates'), fw(path.join(vault, '.git', 'objects')) + '\n')
    write(path.join(alt, '.git', 'refs', 'heads', 'main'), vaultId + '\n')
    const wtc = mk('vworktree')
    git(wtc, 'config', 'core.worktree', fw(vault))
    for (const [id, how, ctl] of [['vptr', 'a .git file', ['log', '--oneline']], ['vcommon', 'commondir', ['log', '--oneline']], ['valt', 'alternates', ['show', 'HEAD:notes.txt']], ['vworktree', 'core.worktree', null]]) {
      if (ctl) check('5 control (' + how + '): plain git there reads the vault', /vault commit|SWITCHER_ONLY_TEXT/.test(plain(chats[id].cwd, ...ctl).stdout))
      for (const [label, fn] of every(id)) {
        const r = await refusal(fn)
        const ok = label === 'summary' ? (!refused(r) ? r.answered.repo === false : true) && !leaks(r) : refused(r) && !leaks(r)
        check('5: ' + how + ' into the vault: ' + label + (label === 'summary' ? ' says no repository or refuses' : ' refused') + ', nothing of it shown', ok, JSON.stringify(r).slice(0, 300))
      }
    }

    const wm = mk('wtmain')
    write(path.join(wm, 'a.txt'), 'main one\n')
    write(path.join(wm, 'c.txt'), 'c\n')
    git(wm, 'add', '-A')
    git(wm, 'commit', '-qm', 'main first')
    const wt2 = path.join(code, 'wt2')
    git(wm, 'worktree', 'add', '-q', '-b', 'side', wt2)
    chats.wt2 = { cwd: wt2, file: null }
    write(path.join(wt2, 'c.txt'), 'c side\n')
    git(wt2, 'commit', '-qam', 'side work')
    write(path.join(wt2, 'a.txt'), 'side changed\n')
    write(path.join(wt2, 'b.txt'), 'side new\n')
    const ws = await refusal(() => reader.summary('wt2'))
    const wc = await refusal(() => reader.changes('wt2'))
    const wd = await refusal(() => reader.diff('wt2', 'a.txt', 'unstaged'))
    const wl = await refusal(() => reader.log('wt2'))
    const wcm = wl.answered ? await refusal(() => reader.commit('wt2', wl.answered.commits[0].id)) : wl
    const wcd = wl.answered ? await refusal(() => reader.commitDiff('wt2', wl.answered.commits[0].id, 'c.txt')) : wl
    check('worktree: summary (its own branch)', ws.answered && ws.answered.branch === 'side', JSON.stringify(ws))
    check('worktree: changes', wc.answered && has(wc.answered.unstaged, 'a.txt', 'M') && has(wc.answered.untracked, 'b.txt', '?'), JSON.stringify(wc))
    check('worktree: a diff', wd.answered && wd.answered.hunks.length === 1 && wd.answered.hunks[0].lines.includes('+side changed'), JSON.stringify(wd))
    check('worktree: history, a commit and its diff', wl.answered && wl.answered.commits.length === 2 && wcm.answered && wcm.answered.files.some((f) => f.path === 'c.txt') && wcd.answered && wcd.answered.hunks.length === 1, JSON.stringify([wl, wcm, wcd]).slice(0, 300))

    const ix = mk('index6')
    write(path.join(ix, 'a.txt'), 'same\n')
    write(path.join(ix, 'b.txt'), 'same too\n')
    git(ix, 'add', '-A')
    git(ix, 'commit', '-qm', 'one')
    write(path.join(ix, 'u.txt'), 'untracked\n')
    const ixId = git(ix, 'rev-parse', 'HEAD').trim()
    const ixFile = path.join(ix, '.git', 'index')
    const stamp = () => require('crypto').createHash('sha256').update(fs.readFileSync(ixFile)).digest('hex') + ':' + fs.statSync(ixFile).mtimeMs
    const stale = async () => { const t = new Date(Date.now() + 5000); for (const n of ['a.txt', 'b.txt']) fs.utimesSync(path.join(ix, n), t, t); await sleep(1100) }
    for (const [label, fn] of [['summary', () => reader.summary('index6')], ['changes', () => reader.changes('index6')], ['diff unstaged', () => reader.diff('index6', 'a.txt', 'unstaged')],
      ['diff staged', () => reader.diff('index6', 'a.txt', 'staged')], ['diff untracked', () => reader.diff('index6', 'u.txt', 'untracked')], ['log', () => reader.log('index6')],
      ['commit', () => reader.commit('index6', ixId)], ['commitDiff', () => reader.commitDiff('index6', ixId, 'a.txt')]]) {
      await stale()
      const s0 = stamp()
      const r = await refusal(fn)
      check('6: ' + label + ' leaves .git/index alone (files with new times, same content)', stamp() === s0 && !refused(r), JSON.stringify(r).slice(0, 200))
    }
    await stale()
    const s1 = stamp()
    plain(ix, 'diff', '--', 'a.txt')
    check('6 control: plain git diff there does rewrite it', stamp() !== s1)

    clear()
    const net = mk('net7')
    git(net, 'config', 'protocol.ext.allow', 'always')
    const url = 'ext::sh -c touch% ' + fw(path.join(H, 'MARK-net'))
    await refusal(() => reader.run(net, ['ls-remote', url], 65536))
    check('7: ls-remote to an ext:: address through the reader\'s runner: nothing runs', marks().length === 0, marks().join(','))
    plain(net, '-c', 'protocol.allow=never', 'ls-remote', url)
    check('7 control: plain git there with protocol.allow=never does run it', marks().includes('MARK-net'))
    clear()

    const slowRepo = mk('slow8')
    write(path.join(slowRepo, 'a.txt'), 'one\n')
    write(path.join(slowRepo, '.gitattributes'), '*.txt filter=slow\n')
    git(slowRepo, 'add', '-A')
    git(slowRepo, 'commit', '-qm', 'one')
    write(path.join(slowRepo, 'a.txt'), 'two\n')
    const exes = [['the git found', findGit()]]
    if (WIN) {
      for (const sub of ['cmd', 'bin']) {
        const l = path.join(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files', 'Git', sub, 'git.exe')
        if (fs.existsSync(l)) exes.push(['the launcher ' + sub + '\\git.exe', l])
      }
    }
    for (let i = 0; i < exes.length; i++) {
      clear()
      const [label, exe] = exes[i]
      const one1 = new GitReader({ files, gitPath: exe, timeoutMs: 1000, procs: 1 })
      const cfg = ['-c', 'filter.slow.clean=sh -c "sleep 4; touch ' + fw(path.join(H, 'MARK-slow' + i)) + '; cat"']
      const t0 = Date.now()
      const first = refusal(() => one1.run(slowRepo, cfg.concat(['status', '--porcelain']), 65536))
      await sleep(50)
      const second = refusal(() => one1.run(slowRepo, ['rev-parse', 'HEAD'], 65536))
      const a = await first
      const tookA = Date.now() - t0
      const b = await second
      const tookB = Date.now() - t0
      check('8/9: ' + label + ': past a 1 s limit the answer comes at once (504)', refused(a, 504) && tookA < 2500, tookA + ' ms ' + JSON.stringify(a))
      check('8/9: ' + label + ': and the turn is freed then: the next command, waiting behind it, answers', b.answered && tookB < 3000, tookB + ' ms ' + JSON.stringify(b).slice(0, 100))
      await sleep(5000)
      check('8/9: ' + label + ': what git started was ended too (it never finished)', !marks().includes('MARK-slow' + i), marks().join(','))
    }
    clear()
    plain(slowRepo, '-c', 'filter.slow.clean=sh -c "touch ' + fw(path.join(H, 'MARK-slowctl')) + '; cat"', 'status', '--porcelain')
    check('8 control: plain git there does start the filter', marks().includes('MARK-slowctl'))
    clear()
    if (WIN) {
      const pf = process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files'
      const realGit = path.join(pf, 'Git', 'mingw64', 'bin', 'git.exe')
      if (fs.existsSync(realGit) && fs.existsSync(path.join(pf, 'Git', 'bin', 'git.exe'))) {
        for (const k of Object.keys(require.cache)) if (/[\\/]src[\\/](git|gitrun)\.js$/.test(k)) delete require.cache[k]
        const fresh = require('../src/git')
        const got = fresh.findGit({ Path: path.join(pf, 'Git', 'bin'), ProgramFiles: pf })
        check('9: with only bin\\git.exe on PATH, the reader runs the real git, not the launcher', got && got.toLowerCase() === realGit.toLowerCase(), got)
      }
    }

    const sha = path.join(code, 'sha256')
    fs.mkdirSync(sha, { recursive: true })
    let shaOk = true
    try { git(sha, 'init', '-q', '--object-format=sha256') } catch { shaOk = false }
    if (shaOk) {
      chats.sha256 = { cwd: sha, file: null }
      write(path.join(sha, 'a.txt'), 'one\n')
      git(sha, 'add', '-A')
      git(sha, 'commit', '-qm', 'sha one')
      const sl2 = await reader.log('sha256')
      const id64 = sl2.commits[0] && sl2.commits[0].id
      const sc = await refusal(() => reader.commit('sha256', id64))
      const scd = await refusal(() => reader.commitDiff('sha256', id64, 'a.txt'))
      check('10: SHA-256: a 64-character id from the history opens that commit and its diff', id64 && id64.length === 64 && sc.answered && sc.answered.commit.id === id64 && scd.answered && scd.answered.hunks.length === 1, JSON.stringify([id64, sc, scd]).slice(0, 300))
    } else console.log('  (this git can\'t make a SHA-256 repository: finding 10 not tried)')
  }

  await round2({ H, code, chats, files, reader })
  if (WIN) await round3({ code })

  console.log('git reader: limits')
  const slow = new GitReader({ files, timeoutMs: 1 })
  const sl = await refusal(() => slow.changes('main'))
  check('limits: a command past its time limit is ended, in plain words', refused(sl, 504) && /too long/.test(sl.message), JSON.stringify(sl))
  check('limits: after it, nothing is left running in the reader', slow.running === 0)
  const busy = new GitReader({ files })
  const six = await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? busy.changes('main') : busy.log('main'))))
  check('limits: six questions at once are all answered, never more than two git processes at a time', six.every((x) => x && (x.commits || x.staged)) && busy.peak === 2, 'peak ' + busy.peak)
  const one = new GitReader({ files, procs: 1, maxQueued: 1 })
  const three = await Promise.all([0, 1, 2].map(() => refusal(() => one.summary('main'))))
  check('limits: past the waiting room a request is refused as busy (503); the others are answered', three.filter((x) => x.answered).length === 2 && three.filter((x) => refused(x, 503)).length === 1, JSON.stringify(three).slice(0, 300))
  const capList = new GitReader({ files, maxFiles: 2 })
  const cl = await capList.changes('main')
  check('limits: a long list is cut and says so', cl.cut === true && cl.staged.length + cl.unstaged.length + cl.untracked.length === 2, JSON.stringify(cl))

  console.log('git reader: over the socket')
  {
    const { createServer } = require('../src/server')
    const { Hub } = require('../src/sessions')
    const { Chats } = require('../src/chats')
    const S = path.join(H, '.claude', 'sessions')
    const ID = '77777777-7777-7777-7777-777777777777'
    const pdir = path.join(H, '.claude', 'projects', main.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(S, { recursive: true })
    fs.mkdirSync(pdir, { recursive: true })
    fs.writeFileSync(path.join(pdir, ID + '.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'made up' } }) + '\n')
    fs.writeFileSync(path.join(S, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: ID, cwd: main, status: 'idle', name: 'chat-7777', entrypoint: 'claude-vscode', updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
    const chatId = 'c:' + ID
    const srv = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }),
      chats: new Chats({ home: H, switcherRoot: path.join(H, '.claude-switcher') }), playground: path.join(H, '.claude-hub', 'playground'), home: H, scanMs: 50, tailMs: 50 })
    const PORT = 9484
    try {
      await srv.listen(['127.0.0.1'], PORT)
      const out = new WebSocket('ws://127.0.0.1:' + PORT + '/ws', { headers: { Origin: 'http://127.0.0.1:' + PORT } })
      const outcome = await new Promise((r) => { out.on('open', () => r('open')); out.on('error', () => r('refused')); out.on('unexpected-response', () => r('refused')) })
      check('socket: without a sign-in no git question can even be asked', outcome === 'refused')
      try { out.terminate() } catch {  }
      const cookie = 'hub=' + 'd'.repeat(64)
      const foreign = new WebSocket('ws://127.0.0.1:' + PORT + '/ws', { headers: { Cookie: cookie, Origin: 'https://example.invalid' } })
      const fo = await new Promise((r) => { foreign.on('open', () => r('open')); foreign.on('error', () => r('refused')); foreign.on('unexpected-response', () => r('refused')) })
      check('socket: signed in but from another site: refused', fo === 'refused')
      try { foreign.terminate() } catch {  }
      const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws', { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + PORT } })
      const got = []
      ws.on('message', (d) => got.push(JSON.parse(String(d))))
      await new Promise((r) => ws.on('open', r))
      await until(() => got.find((m) => m.type === 'hello' && m.sessions.some((s) => s.id === chatId)), 8000)
      let n = 0
      const ask = async (m) => {
        const reqId = 'g' + (++n)
        ws.send(JSON.stringify(Object.assign({ reqId }, m)))
        return until(() => got.find((x) => x.reqId === reqId), 20000)
      }
      const s1 = await ask({ type: 'gitSummary', chatId })
      check('socket: gitSummary answers with its reqId', s1 && s1.type === 'gitSummaryResult' && s1.ok === true && s1.branch === 'main', JSON.stringify(s1))
      const s2 = await ask({ type: 'gitStatus', chatId })
      check('socket: gitStatus', s2 && s2.ok === true && Array.isArray(s2.staged) && !JSON.stringify(s2).includes('.env'))
      const s3 = await ask({ type: 'gitFileDiff', chatId, path: 'a.txt', side: 'staged' })
      check('socket: gitFileDiff', s3 && s3.ok === true && s3.hunks.length === 1)
      const s4 = await ask({ type: 'gitLog', chatId, skip: 0, count: 1 })
      check('socket: gitLog', s4 && s4.ok === true && s4.commits.length === 1 && s4.more === true)
      const s5 = await ask({ type: 'gitCommit', chatId, commit: s4.commits[0].short })
      check('socket: gitCommit', s5 && s5.ok === true && s5.files.length >= 1)
      const s6 = await ask({ type: 'gitCommitDiff', chatId, commit: s4.commits[0].id, path: 'notes.txt' })
      check('socket: gitCommitDiff', s6 && s6.ok === true && s6.hunks.length === 1)
      const s7 = await ask({ type: 'gitFileDiff', chatId, path: '.env', side: 'unstaged' })
      check('socket: a denied file: ok false, plain words, nothing of it', s7 && s7.ok === false && typeof s7.error === 'string' && !JSON.stringify(s7).includes('MADE_UP') && !('hunks' in s7))
      const s8 = await ask({ type: 'gitCommit', chatId, commit: '--all' })
      check('socket: a bad commit id: ok false', s8 && s8.ok === false)
      const s9 = await ask({ type: 'gitSummary', chatId: 'c:nope' })
      check('socket: an unknown chat: ok false', s9 && s9.ok === false && /chat/.test(s9.error))
      ws.close()
    } finally { srv.close() }
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(0)
}

async function round3({ code }) {
  console.log('git reader: the third fix round, a loop of junctions inside .git/refs')
  for (const n of [2, 3]) {
    const d = path.join(code, 'rloop' + n)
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
      check('3 ' + n + ' junctions: the reader\'s process ends by itself within 5 seconds', got && r.status === 0, 'took ' + ms + ' ms, ' + (r.error ? r.error.code : 'status ' + r.status))
      if (!got) continue
      for (const k of ['summary', 'changes', 'log', 'diff', 'commitDiff']) check('3 ' + n + ' junctions: ' + k + ' answers within 2 seconds (the links lead inside the same .git)', got[k].ms < 2000 && 'answered' in got[k], JSON.stringify(got[k]).slice(0, 300))
      check('3 ' + n + ' junctions: the diff and the commit diff are the real ones', got.diff.answered && got.diff.answered.hunks.length === 1 && got.commitDiff.answered && got.commitDiff.answered.hunks.length === 1, JSON.stringify([got.diff, got.commitDiff]).slice(0, 300))
      check('3 ' + n + ' junctions: a timer kept firing meanwhile (longest gap under 1 second)', got.gap < 1000, got.gap + ' ms')
      console.log('       (' + n + ' junctions: ' + ['summary', 'changes', 'log', 'diff', 'commitDiff'].map((k) => k + ' ' + got[k].ms + ' ms').join(', ') + ', longest timer gap ' + got.gap + ' ms)')
    } finally {
      for (const l of links) fs.unlinkSync(l)
      fs.rmSync(d, { recursive: true, force: true })
    }
  }
}

async function round2({ H, code, chats, files, reader }) {
  console.log('git reader: the second fix round')
  const fw = (p) => p.split(path.sep).join('/')
  const plain = (cwd, ...a) => require('child_process').spawnSync('git', a, { cwd, stdio: 'pipe', encoding: 'utf8', timeout: 20000 })
  const marks = () => fs.readdirSync(H).filter((n) => n.startsWith('MARK-'))
  const leaks = (r) => /SWITCHER_ONLY|PACKED_SECRET|notes\.txt|vault/.test(JSON.stringify(r))
  const junction = (target, at) => { fs.rmSync(at, { recursive: true, force: true }); fs.symlinkSync(target, at, 'junction') }
  const chatAt = (name) => { const d = path.join(code, name); fs.mkdirSync(d, { recursive: true }); chats[name] = { cwd: d, file: null }; return d }
  const mk = (name) => { const d = chatAt(name); git(d, 'init', '-q'); return d }
  const vaultRepo = (name, text) => {
    const v = path.join(H, '.claude-switcher', name)
    fs.mkdirSync(v, { recursive: true })
    git(v, 'init', '-q')
    write(path.join(v, 'notes.txt'), text + '\n')
    git(v, 'add', '-A')
    git(v, 'commit', '-qm', 'vault commit')
    return { v, id: git(v, 'rev-parse', 'HEAD').trim() }
  }
  const every = (id, vid) => [['summary', () => reader.summary(id)], ['changes', () => reader.changes(id)], ['log', () => reader.log(id)],
    ['commit', () => reader.commit(id, vid)], ['commitDiff', () => reader.commitDiff(id, vid, 'notes.txt')], ['diff', () => reader.diff(id, 'notes.txt', 'staged')]]
  const noneShown = async (label, id, vid) => {
    for (const [rq, fn] of every(id, vid)) {
      const r = await refusal(fn)
      const ok = rq === 'summary' ? (!refused(r) ? r.answered.repo === false : true) && !leaks(r) : refused(r) && !leaks(r)
      check(label + ': ' + rq + (rq === 'summary' ? ' says no repository or refuses' : ' refused') + ', nothing of it shown', ok, JSON.stringify(r).slice(0, 300))
    }
  }

  const { v: v2, id: v2Id } = vaultRepo('vault2', 'SWITCHER_ONLY_TEXT2')
  if (WIN && /^[A-Za-z]:\\/.test(v2)) {
    const drive = v2[0].toUpperCase()
    const uncOf = (p, server, sep) => { const s = sep || '\\'; return s + s + (server || 'localhost') + s + p[0].toUpperCase() + '$' + s + p.slice(3).split('\\').join(s) }
    check('1 setup: the temp folder is reachable as \\\\localhost\\' + drive + '$ here', fs.existsSync(path.join(uncOf(v2), 'notes.txt')))
    const v4 = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address)[0]
    const sp = [['//localhost/' + drive + '$', uncOf(v2, 'localhost', '/') + '/.git'], ['\\\\127.0.0.1\\' + drive + '$', uncOf(v2, '127.0.0.1') + '\\.git'],
      ['the computer\'s own name', uncOf(v2, os.hostname(), '/') + '/.git'], ['::1 written as 0--1.ipv6-literal.net', uncOf(v2, '0--1.ipv6-literal.net', '/') + '/.git'],
      ['\\\\?\\UNC\\localhost\\' + drive + '$', '\\\\?\\UNC' + uncOf(v2).slice(1) + '\\.git'], ['\\\\?\\' + drive + ':\\', '\\\\?\\' + v2 + '\\.git']]
    if (v4) sp.push(['this PC\'s own address', uncOf(v2, v4, '/') + '/.git'])
    let n = 0
    for (const [label, name] of sp) {
      const id = 'rnet' + (n++)
      const d = chatAt(id)
      fs.writeFileSync(path.join(d, '.git'), 'gitdir: ' + name + '\n')
      console.log('  (' + label + ': plain git there ' + (/vault commit/.test(plain(d, 'log', '--oneline').stdout) ? 'reads the vault' : 'does not open it') + ')')
      await noneShown('1: a .git file naming the vault as ' + label, id, v2Id)
    }
    const alt = mk('rnetalt')
    write(path.join(alt, '.git', 'objects', 'info', 'alternates'), uncOf(v2) + '\\.git\\objects\n')
    write(path.join(alt, '.git', 'refs', 'heads', 'main'), v2Id + '\n')
    console.log('  (alternates as \\\\localhost\\' + drive + '$: plain git there ' + (/SWITCHER_ONLY/.test(plain(alt, 'show', 'HEAD:notes.txt').stdout) ? 'reads the vault' : 'does not read it') + ')')
    await noneShown('1: alternates naming the vault as \\\\localhost\\' + drive + '$', 'rnetalt', v2Id)
    const honest = mk('rnethonest')
    write(path.join(honest, 'a.txt'), 'one\n')
    git(honest, 'add', '-A')
    git(honest, 'commit', '-qm', 'honest one')
    write(path.join(honest, 'a.txt'), 'two\n')
    chats.rnetunc = { cwd: uncOf(honest), file: null }
    const hs = await refusal(() => reader.summary('rnetunc'))
    const hl = await refusal(() => reader.log('rnetunc'))
    check('1 honest: a repository opened as \\\\localhost\\' + drive + '$\\...: summary and log answer', !refused(hs) && hs.answered.repo === true && !refused(hl) && hl.answered.commits.length === 1, JSON.stringify([hs, hl]).slice(0, 300))
    const same = chatAt('rnetsame')
    fs.writeFileSync(path.join(same, '.git'), 'gitdir: ' + uncOf(v2, 'localhost', '/') + '/.git\n')
    chats.rnetsameunc = { cwd: uncOf(same), file: null }
    await noneShown('1: a chat on \\\\localhost\\' + drive + '$ whose .git names the vault on that same share', 'rnetsameunc', v2Id)
    const subst = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'subst.exe')
    const letter = 'QRSTUVWXYJKLMNOP'.split('').find((l) => !fs.existsSync(l + ':\\'))
    if (letter && fs.existsSync(subst)) {
      let made = false
      try {
        execFileSync(subst, [letter + ':', code], { stdio: 'pipe' })
        made = true
        chats.rsubst = { cwd: letter + ':\\rnethonest', file: null }
        const ss = await refusal(() => reader.summary('rsubst'))
        const sc = await refusal(() => reader.changes('rsubst'))
        const sd = await refusal(() => reader.diff('rsubst', 'a.txt', 'unstaged'))
        check('1 honest: a repository on a subst drive (' + letter + ':): summary, changes and diff answer', !refused(ss) && ss.answered.repo === true && !refused(sc) && sc.answered.unstaged.length === 1 && !refused(sd) && sd.answered.hunks.length === 1, JSON.stringify([ss, sc, sd]).slice(0, 300))
      } finally {
        if (made) { try { execFileSync(subst, [letter + ':', '/D'], { stdio: 'pipe' }) } catch {  } }
      }
      check('1 cleanup: the subst drive is gone', !fs.existsSync(letter + ':\\'))
    } else console.log('  (no free drive letter or no subst.exe: the subst case was not tried)')
  } else console.log('  (not Windows: the network-style spellings were not tried)')

  const { v: vp, id: vpId } = vaultRepo('vaultpack', 'PACKED_SECRET')
  git(vp, 'repack', '-a', '-d', '-q')
  git(vp, 'prune-packed')
  const { v: vl, id: vlId } = vaultRepo('vaultloose', 'SWITCHER_ONLY_LOOSE')
  const looseDirs = fs.readdirSync(path.join(vl, '.git', 'objects')).filter((x) => /^[0-9a-f]{2}$/.test(x))
  const cases = []
  {
    const d = mk('rlnpack')
    junction(path.join(vp, '.git', 'objects', 'pack'), path.join(d, '.git', 'objects', 'pack'))
    write(path.join(d, '.git', 'refs', 'heads', 'main'), vpId + '\n')
    cases.push(['rlnpack', d, 'objects/pack as a junction', vpId])
  }
  {
    const d = mk('rlnfan')
    for (const x of looseDirs) junction(path.join(vl, '.git', 'objects', x), path.join(d, '.git', 'objects', x))
    write(path.join(d, '.git', 'refs', 'heads', 'main'), vlId + '\n')
    cases.push(['rlnfan', d, 'fan-out folders as junctions', vlId])
  }
  {
    const d = mk('rlnrefs')
    junction(path.join(vl, '.git', 'refs'), path.join(d, '.git', 'refs'))
    cases.push(['rlnrefs', d, 'refs as a junction', vlId])
  }
  {
    const d = mk('rlnfile')
    let made = true
    try {
      for (const x of looseDirs) {
        fs.mkdirSync(path.join(d, '.git', 'objects', x), { recursive: true })
        for (const f of fs.readdirSync(path.join(vl, '.git', 'objects', x))) fs.symlinkSync(path.join(vl, '.git', 'objects', x, f), path.join(d, '.git', 'objects', x, f), 'file')
      }
    } catch { made = false }
    write(path.join(d, '.git', 'refs', 'heads', 'main'), vlId + '\n')
    if (made) cases.push(['rlnfile', d, 'loose object files as symbolic links', vlId])
    else console.log('  (file symbolic links can\'t be made here: that case was not tried)')
  }
  for (const [id, d, label, vid] of cases) {
    console.log('  (' + label + ': plain git there ' + (/SWITCHER_ONLY|PACKED_SECRET/.test(plain(d, 'show', 'HEAD:notes.txt').stdout) ? 'reads the vault' : 'does not read it') + ')')
    await noneShown('2: ' + label + ' into the vault', id, vid)
  }
  {
    const d = mk('rlnhonest')
    write(path.join(d, 'a.txt'), 'one\n')
    git(d, 'add', '-A')
    git(d, 'commit', '-qm', 'one')
    git(d, 'repack', '-a', '-d', '-q')
    git(d, 'prune-packed')
    const store = path.join(code, 'rpackstore')
    fs.mkdirSync(store, { recursive: true })
    fs.renameSync(path.join(d, '.git', 'objects', 'pack'), path.join(store, 'pack'))
    junction(path.join(store, 'pack'), path.join(d, '.git', 'objects', 'pack'))
    write(path.join(d, 'a.txt'), 'two\n')
    const hl = await refusal(() => reader.log('rlnhonest'))
    const hd = await refusal(() => reader.diff('rlnhonest', 'a.txt', 'unstaged'))
    check('2 honest: objects/pack as a junction to an allowed folder: log and diff answer', !refused(hl) && hl.answered.commits.length === 1 && !refused(hd) && hd.answered.hunks.length === 1, JSON.stringify([hl, hd]).slice(0, 300))
  }

  {
    const d = mk('rlfs')
    const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'b'.repeat(64) + '\nsize 16\n'
    write(path.join(d, 'big.bin'), pointer)
    write(path.join(d, 'a.txt'), 'one\n')
    write(path.join(d, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n')
    git(d, 'add', '-A')
    git(d, 'commit', '-qm', 'one')
    const lfsId = git(d, 'rev-parse', 'HEAD').trim()
    write(path.join(d, 'a.txt'), 'mid\n')
    git(d, 'commit', '-qam', 'only a.txt')
    const aOnlyId = git(d, 'rev-parse', 'HEAD').trim()
    fs.appendFileSync(path.join(d, '.git', 'config'), '[filter "lfs"]\n\tclean = "touch ' + fw(path.join(H, 'MARK-rlfs')) + '; cat"\n\tsmudge = cat\n\trequired = true\n')
    write(path.join(d, 'big.bin'), 'LFS CONTENT TWO\n')
    write(path.join(d, 'a.txt'), 'two\n')
    const lc = await refusal(() => reader.changes('rlfs'))
    const big = !refused(lc) && lc.answered.unstaged.find((e) => e.path === 'big.bin')
    const a = !refused(lc) && lc.answered.unstaged.find((e) => e.path === 'a.txt')
    check('3: changes marks the LFS file as kept by the lfs filter, and an ordinary file not', big && big.filter === 'lfs' && a && !('filter' in a), JSON.stringify(lc).slice(0, 400))
    const ld = await refusal(() => reader.diff('rlfs', 'big.bin', 'unstaged'))
    check('3: its diff shows no pointer and says it is kept in Git LFS', !refused(ld) && ld.answered.hunks.length === 0 && ld.answered.filter === 'lfs' && /Git LFS/.test(ld.answered.note || '') && !/git-lfs|oid sha256|LFS CONTENT/.test(JSON.stringify(ld)), JSON.stringify(ld).slice(0, 400))
    const lcd = await refusal(() => reader.commitDiff('rlfs', lfsId, 'big.bin'))
    check('3: its diff in a commit shows no pointer and says so too', !refused(lcd) && lcd.answered.hunks.length === 0 && lcd.answered.filter === 'lfs' && /Git LFS/.test(lcd.answered.note || '') && !/git-lfs|oid sha256/.test(JSON.stringify(lcd)), JSON.stringify(lcd).slice(0, 400))
    const untouched = await refusal(() => reader.commitDiff('rlfs', aOnlyId, 'big.bin'))
    check('3 (third round): a commit that never touched the LFS file says nothing of Git LFS for it, and no hunks', !refused(untouched) && untouched.answered.hunks.length === 0 && !('filter' in untouched.answered) && !('note' in untouched.answered), JSON.stringify(untouched).slice(0, 300))
    const ad = await refusal(() => reader.diff('rlfs', 'a.txt', 'unstaged'))
    check('3: an ordinary file there still diffs', !refused(ad) && ad.answered.hunks.length === 1 && !('filter' in ad.answered), JSON.stringify(ad).slice(0, 300))
    check('3: the lfs filter never ran', !marks().includes('MARK-rlfs'), marks().join(','))
  }

  {
    const odd = mk('Prøve mappe ü 中')
    write(path.join(odd, 'é file.txt'), 'one\n')
    git(odd, 'add', '-A')
    git(odd, 'commit', '-qm', 'one')
    write(path.join(odd, 'é file.txt'), 'two\n')
    const id = 'Prøve mappe ü 中'
    const os1 = await refusal(() => reader.summary(id))
    const oc = await refusal(() => reader.changes(id))
    const od = await refusal(() => reader.diff(id, 'é file.txt', 'unstaged'))
    check('honest: a folder with spaces and non-ASCII letters: summary, changes and diff answer', !refused(os1) && os1.answered.repo === true && !refused(oc) && oc.answered.unstaged.some((e) => e.path === 'é file.txt') && !refused(od) && od.answered.hunks.length === 1, JSON.stringify([os1, oc, od]).slice(0, 300))
    const inner = mk('rsubinner')
    write(path.join(inner, 'in.txt'), 'inner\n')
    git(inner, 'add', '-A')
    git(inner, 'commit', '-qm', 'inner')
    const outer = mk('rsubouter')
    write(path.join(outer, 'x.txt'), 'x\n')
    git(outer, 'add', '-A')
    git(outer, 'commit', '-qm', 'outer')
    git(outer, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', fw(inner), 'mod')
    git(outer, 'commit', '-qm', 'with a submodule')
    write(path.join(outer, 'x.txt'), 'x changed\n')
    write(path.join(outer, 'mod', 'in.txt'), 'inner changed\n')
    const sc = await refusal(() => reader.changes('rsubouter'))
    const sl = await refusal(() => reader.log('rsubouter'))
    check('honest: a repository with a submodule: changes and log answer', !refused(sc) && sc.answered.unstaged.some((e) => e.path === 'x.txt') && !refused(sl) && sl.answered.commits.length === 2, JSON.stringify([sc, sl]).slice(0, 300))
    chats.rsubmod = { cwd: path.join(outer, 'mod'), file: null }
    const mc = await refusal(() => reader.changes('rsubmod'))
    const md = await refusal(() => reader.diff('rsubmod', 'in.txt', 'unstaged'))
    check('honest: the submodule\'s own folder: changes and diff answer', !refused(mc) && mc.answered.unstaged.some((e) => e.path === 'in.txt') && !refused(md) && md.answered.hunks.length === 1, JSON.stringify([mc, md]).slice(0, 300))
  }

  {
    const ok = chats.rnethonest ? chats.rnethonest.cwd : mk('rnethonest')
    const old = new GitReader({ files })
    old.run = async (cwd, args) => {
      if (args[0] === 'rev-parse') return { out: '--path-format=absolute\ntrue\n' + fw(path.join(ok, '.git')) + '\n.git\n' + fw(ok) + '\n\n', cut: false }
      if (args[0] === 'version') return { out: 'git version 2.30.2.windows.1\n', cut: false }
      throw new Error('unexpected git command ' + args[0])
    }
    const o = await refusal(() => old.summary('rnethonest'))
    check('old git: the summary says git 2.31 or later is needed, not "no repository"', refused(o) && /2\.31/.test(o.message), JSON.stringify(o))
  }
}

main().catch((e) => { console.error(e); console.log('\n' + passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1) })
