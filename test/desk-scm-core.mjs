import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)

const S = await core('scm')
const { createScm } = await core('scm-store')
const D = await core('desk')
const { createRequests } = await core('files')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }

const A = 'c:11111111-1111-4222-8333-444444444444'
const B = 'c:22222222-1111-4222-8333-444444444444'
const repo = (o) => ({ ok: true, git: true, repo: true, prefix: '', branch: 'main', detached: false, commit: '51da951', upstream: null, ...o })

{
  const sent = []
  const requests = createRequests((m) => { sent.push(m); return true }, 20000, 10)
  const api = S.gitApi(requests)
  const ps = [api.summary(A), api.status(A), api.fileDiff(A, 'src/a.txt', 'staged', 'old.txt'), api.log(A, 50), api.commit(A, '33e09d2'), api.commitDiff(A, '33e09d2', 'a.txt')]
  await tick()
  check('the six requests use the contract\'s names', sent.map((m) => m.type).join() === 'gitSummary,gitStatus,gitFileDiff,gitLog,gitCommit,gitCommitDiff', sent.map((m) => m.type).join())
  check('every request names the chat', sent.every((m) => m.chatId === A))
  check('a file diff carries the path, the side and, for a rename, the old name', sent[2].path === 'src/a.txt' && sent[2].side === 'staged' && sent[2].from === 'old.txt')
  check('the log asks for a page from a place', sent[3].skip === 50 && sent[3].count === S.PAGE)
  check('a commit diff carries the commit and the path', sent[5].commit === '33e09d2' && sent[5].path === 'a.txt')
  check('the app asks for nothing that changes a repository', sent.every((m) => /^git(Summary|Status|FileDiff|Log|Commit|CommitDiff)$/.test(m.type)))
  void ps
}

{
  check('a branch is named', S.branchLabel(repo({})) === 'main')
  check('a detached head says where', S.branchLabel(repo({ branch: null, detached: true })) === 'detached at 51da951')
  check('a branch with no commits says so', S.branchLabel(repo({ commit: null })) === 'main, no commits yet')
  check('upstream: name with ahead and behind', S.upstreamLabel({ name: 'origin/main', ahead: 1, behind: 2 }) === 'origin/main, 1 ahead, 2 behind')
  check('upstream: level says up to date', S.upstreamLabel({ name: 'origin/main', ahead: 0, behind: 0 }) === 'origin/main, up to date')
  check('upstream: gone says so', S.upstreamLabel({ name: 'origin/x', ahead: 0, behind: 0, gone: true }) === 'origin/x is gone')
  check('no upstream: nothing to say', S.upstreamLabel(null) === null)
  check('git not installed gives the PC\'s sentence', S.summaryProblem({ git: false }) === 'Git isn’t installed on this PC.')
  check('no repository gives a plain sentence', S.summaryProblem({ git: true, repo: false }) === 'This folder isn’t a git repository.')
  check('a repository has no problem', S.summaryProblem(repo({})) === null)
  check('marks: a word for each letter', ['M', 'A', 'D', 'R', 'C', 'T', 'U', '?'].every((l) => S.markOf(l).word && S.markOf(l).letter))
  check('marks: the letters tell the five common kinds apart', new Set(['M', 'A', 'D', 'R', '?'].map((l) => S.markOf(l).letter)).size === 5)
  check('a name and its folder', JSON.stringify(S.splitPath('src/ui/login.tsx')) === '{"name":"login.tsx","folder":"src/ui"}' && S.splitPath('a.txt').folder === '' && S.splitPath('a b/with space.txt').name === 'with space.txt')
  check('nothing left out says nothing', S.leftOut({ withheld: 0, outside: 0 }) === null)
  check('a cut list says so', /cut short/.test(S.leftOut({ cut: true })))
  check('withheld files are counted', /^4 files are hidden by the Hub’s file rules\.$/.test(S.leftOut({ withheld: 4 })))
  check('one file is singular', /^1 file is hidden/.test(S.leftOut({ withheld: 1 })))
  check('files outside the folder are counted', /2 files are outside this chat’s folder/.test(S.leftOut({ outside: 2, cut: true })))
  const now = Date.parse('2026-11-25T20:00:00Z')
  check('a commit\'s time in words', S.whenLabel('2026-11-25T19:59:50Z', now) === 'just now' && S.whenLabel('2026-11-25T19:30:00Z', now) === '30 min ago' &&
    S.whenLabel('2026-11-25T14:00:00Z', now) === '6 h ago' && S.whenLabel('2026-11-20T20:00:00Z', now) === '5 days ago' && S.whenLabel('2026-01-02T20:00:00+04:00', now) === '2026-01-02' && S.whenLabel('nonsense', now) === '')
}

{
  const c = { staged: [{ path: 'a.txt', status: 'M' }, { path: 'ren-new.txt', status: 'R', from: 'ren-old.txt' }], unstaged: [{ path: 'a.txt', status: 'M' }], untracked: [{ path: 'new.txt', status: '?' }], conflicted: [], outside: 0, withheld: 0 }
  const g = S.groupsOf(c)
  check('groups: staged, not staged, untracked, in that order, with their files', g.map((x) => x.key).join() === 'staged,unstaged,untracked' && g[0].files.length === 2 && g[0].title === 'Staged' && g[1].title === 'Not staged')
  check('a file in two groups is in both', g[0].files[0].path === 'a.txt' && g[1].files[0].path === 'a.txt')
  check('a group with nothing is left out, and conflicts come first when there are any', S.groupsOf({ ...c, staged: [], conflicted: [{ path: 'x', status: 'U' }] }).map((x) => x.key).join() === 'conflicted,unstaged,untracked')
  check('the count is the files over all groups', S.changeCount(c) === 4)
  check('nothing changed: no groups', S.groupsOf({ staged: [], unstaged: [], untracked: [], conflicted: [], outside: 0, withheld: 0 }).length === 0)
  check('a conflicted file has no side to diff, the others do', S.sideOfGroup('conflicted') === null && S.sideOfGroup('staged') === 'staged' && S.sideOfGroup('untracked') === 'untracked')
}

{
  const staged = S.layerForChange(A, 'staged', { path: 'src/login.tsx', status: 'M' })
  const unstaged = S.layerForChange(A, 'unstaged', { path: 'src/login.tsx', status: 'M' })
  const untracked = S.layerForChange(A, 'untracked', { path: 'src/login.tsx', status: '?' })
  const commit = S.layerForCommitFile(A, 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', { path: 'src/login.tsx', status: 'M' })
  check('tab titles tell the kinds apart', [staged, unstaged, untracked, commit].map(S.scmTitle).join('|') === 'login.tsx · staged|login.tsx · not staged|login.tsx · untracked|login.tsx · a1b2c3d')
  check('a longer name says which change it is', S.scmTip(staged) === 'Staged change in src/login.tsx' && /commit a1b2c3d/.test(S.scmTip(commit)))
  check('each kind has its own words for the screen', new Set([staged, unstaged, untracked, commit].map(S.scmKind)).size === 4 && new Set([staged, unstaged, untracked, commit].map(S.scmCaption)).size === 4 && S.scmKind(commit) === 'Commit a1b2c3d')
  check('a rename keeps its old name in the layer', S.layerForChange(A, 'staged', { path: 'n.txt', status: 'R', from: 'o.txt' }).from === 'o.txt')
  const ids = [staged, unstaged, untracked, commit].map(D.sideIdOf)
  check('each kind has its own side item id', new Set(ids).size === 4, ids.join())
  let s = D.SIDE_DEFAULT
  for (const l of [staged, unstaged, untracked, commit]) s = D.openSide(s, l)
  check('they open as four side tabs; the same one again focuses it', s.items.length === 4 && D.openSide(s, staged).items.length === 4 && D.openSide(s, staged).focused === ids[0])
  const back = D.parseSide(D.sideToSave(s))
  check('they are remembered over a reload', back.items.map((i) => i.id).join() === ids.join() && back.items[3].layer.commit.startsWith('a1b2c3d'))
  const damaged = JSON.stringify({ items: [{ layer: { name: 'gitdiff', chatId: A, side: 'sideways', path: 'a' } }, { layer: { name: 'gitcommit', chatId: A, commit: 'XYZ', path: 'a' } }, { layer: { name: 'gitdiff', chatId: A, path: 'a', side: 'staged' } }] })
  check('damaged saved ones are dropped, a good one is kept', D.parseSide(damaged).items.length === 1 && D.parseSide(damaged).items[0].layer.side === 'staged')
}

{
  const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }
  check('a diff with lines needs no message', S.diffMessage({ path: 'a', hunks: [hunk] }) === null)
  check('a file kept in Git LFS shows the PC\'s note', S.diffMessage({ path: 'a', hunks: [], filter: 'lfs', note: 'Kept in Git LFS: changes are not shown here.' }) === 'Kept in Git LFS: changes are not shown here.')
  check('a file kept in Git LFS says so even with no note', /Git LFS/.test(S.diffMessage({ path: 'a', hunks: [], filter: 'lfs' })))
  check('a binary file says so', /binary/.test(S.diffMessage({ path: 'a', hunks: [], binary: true })))
  check('a file too big says so', /over 2 MB/.test(S.diffMessage({ path: 'a', hunks: [], tooBig: true })))
  check('a rename with no other change says so', /Renamed from old\.txt/.test(S.diffMessage({ path: 'n', from: 'old.txt', hunks: [] })))
  check('no lines at all says so', /no line changes/.test(S.diffMessage({ path: 'a', hunks: [] })))
  check('a cut diff still draws its lines, and the cut is a separate line', S.diffMessage({ path: 'a', cut: true, hunks: [hunk] }) === null && /only the first part/.test(S.CUT_DIFF))
}

{
  const c = (n) => ({ id: 'id' + n, short: 's' + n, author: 'T', date: '2026-11-25T20:00:00Z', subject: 'c' + n })
  const p = (from, to, more) => ({ commits: Array.from({ length: to - from }, (_, i) => c(from + i)), more })
  check('more history is added after what is shown, none twice', S.appendLog(p(0, 3, true), p(2, 5, false)).commits.map((x) => x.short).join() === 's0,s1,s2,s3,s4' && S.appendLog(p(0, 3, true), p(3, 5, false)).more === false)
  check('a fresh first page keeps the older commits already loaded after it', S.mergeLog(p(0, 6, true), p(0, 3, true)).commits.length === 6 && S.mergeLog(p(0, 6, false), p(0, 3, true)).more === false)
  check('a new commit on top keeps the loaded ones', S.mergeLog(p(0, 4, true), { commits: [c(9), c(0), c(1), c(2)], more: true }).commits.map((x) => x.short).join() === 's9,s0,s1,s2,s3')
  check('a first page that does not join what was loaded replaces it', S.mergeLog(p(0, 6, true), p(20, 23, true)).commits.length === 3 && S.mergeLog(null, p(0, 2, false)).commits.length === 2)
}

{
  const w = (t) => ({ status: 'working', updatedAt: t })
  const i = (t) => ({ status: 'idle', updatedAt: t })
  check('a working chat that finished a step counts', S.stepFinished(w(1), w(2)) && S.stepFinished(w(1), i(2)) && S.stepFinished(w(1), i(1)))
  check('a working chat with nothing new does not', !S.stepFinished(w(1), w(1)))
  check('a chat that was not working does not, and nothing known does not', !S.stepFinished(i(1), i(2)) && !S.stepFinished(i(1), w(2)) && !S.stepFinished(null, w(1)) && !S.stepFinished(w(1), null))
}

function fakePc(over = {}) {
  const calls = []
  const pc = {
    calls,
    summary: repo({}),
    status: { ok: true, staged: [{ path: 'a.txt', status: 'M' }], unstaged: [], untracked: [], conflicted: [], outside: 0, withheld: 0 },
    log: { ok: true, commits: [{ id: 'i1', short: 's1', author: 'T', date: '2026-11-25T20:00:00Z', subject: 'one' }], more: true },
    page2: { ok: true, commits: [{ id: 'i2', short: 's2', author: 'T', date: '2026-11-24T20:00:00Z', subject: 'two' }], more: false },
    commit: { ok: true, commit: { id: 'i1', short: 's1', parents: [], author: 'T', date: '2026-11-25T20:00:00Z', subject: 'one', body: '' }, files: [{ path: 'a.txt', status: 'A' }], outside: 0, withheld: 0 },
    hold: null,
    ...over,
  }
  const answer = async (name, key) => { calls.push(name); if (pc.hold) await pc.hold; return typeof pc[key] === 'function' ? pc[key]() : pc[key] }
  const api = {
    summary: (id) => answer('summary:' + id, 'summary'),
    status: (id) => answer('status:' + id, 'status'),
    log: (id, skip) => answer('log:' + id + ':' + skip, skip ? 'page2' : 'log'),
    commit: (id, c) => answer('commit:' + id + ':' + c, 'commit'),
    fileDiff: () => { throw new Error('not here') },
    commitDiff: () => { throw new Error('not here') },
  }
  return { pc, api, calls }
}
function clock() {
  const k = { t: 1_000_000, timers: [] }
  return {
    k,
    now: () => k.t,
    setTimer: (fn, ms) => { const timer = { fn, at: k.t + ms, off: false }; k.timers.push(timer); return timer },
    clearTimer: (t) => { t.off = true },
    advance(ms) { k.t += ms; for (const t of k.timers.filter((x) => !x.off && x.at <= k.t)) { t.off = true; t.fn() } },
    live: () => k.timers.filter((t) => !t.off).length,
  }
}
const asked = (calls, what) => calls.filter((c) => c.startsWith(what)).length

{
  const { api, calls } = fakePc()
  const clk = clock()
  const scm = createScm(api, clk)
  check('nothing is asked before the view shows', calls.length === 0 && !scm.refresh(A) && !scm.stepDone(A))
  const off = scm.watch(A)
  await settle()
  check('opening the view asks the summary, the changes and the first page of history, once each', calls.join() === `summary:${A},status:${A},log:${A}:0`, calls.join())
  const got = scm.get().chats[A]
  check('the answers are kept', got.summary.branch === 'main' && got.changes.staged.length === 1 && got.log.commits.length === 1 && got.error === null && !got.refreshing && got.version === 1)
  check('two quick presses of Refresh do not ask twice (nor once within five seconds)', !scm.refresh(A) && !scm.refresh(A) && calls.length === 3)
  clk.advance(4999)
  check('4.999 seconds on, still not', !scm.refresh(A) && calls.length === 3)
  clk.advance(1)
  check('five seconds on, Refresh asks again', scm.refresh(A) === true)
  check('the old content stays while the new comes, with a quiet mark', scm.get().chats[A].refreshing && scm.get().chats[A].changes.staged.length === 1)
  check('a second press while it is on its way is dropped', !scm.refresh(A))
  await settle()
  check('refreshed: asked the three again, version counts up', asked(calls, 'summary') === 2 && asked(calls, 'status') === 2 && asked(calls, 'log') === 2 && scm.get().chats[A].version === 2 && !scm.get().chats[A].refreshing)
  off()
  check('after the view goes, nothing is asked', !scm.refresh(A) && !scm.stepDone(A))
  clk.advance(60000)
  check('even after a long while, nothing is asked while it is not showing', !scm.refresh(A) && !scm.stepDone(A) && calls.length === 6)
  const off2 = scm.watch(A)
  await settle()
  check('showing it again (after the five seconds) asks again, keeping the old until then', calls.length === 9 && asked(calls, 'summary') === 3)
  off2()
}

{
  const { api, calls } = fakePc()
  const clk = clock()
  const scm = createScm(api, clk)
  let off = scm.watch(A)
  await settle()
  off()
  off = scm.watch(B)
  await settle()
  check('focusing another chat asks for that chat (its own gap), and each keeps its own content', asked(calls, 'summary:' + B) === 1 && scm.get().chats[A].changes && scm.get().chats[B].changes)
  off()
  off = scm.watch(A)
  await settle()
  check('back to the first within five seconds: its content is shown, nothing new is asked', asked(calls, 'summary:' + A) === 1 && scm.get().chats[A].changes.staged.length === 1)
  off()
}

{
  const { api, calls } = fakePc()
  const clk = clock()
  const scm = createScm(api, clk)
  const off = scm.watch(A)
  await settle()
  check('a step right after opening waits for the five seconds, and sets one ask', scm.stepDone(A) === true && clk.live() === 1 && calls.length === 3)
  check('more steps meanwhile do not set more', scm.stepDone(A) === false && scm.stepDone(A) === false && clk.live() === 1)
  clk.advance(5000)
  await settle()
  check('when the five seconds are up the one ask goes out', calls.length === 6 && clk.live() === 0)
  clk.advance(6000)
  check('a step after a quiet while asks at once', scm.stepDone(A) === true)
  await settle()
  check('and it went out', calls.length === 9)
  const pc2 = fakePc()
  let release
  pc2.pc.hold = new Promise((r) => { release = r })
  const clk2 = clock()
  const s2 = createScm(pc2.api, clk2)
  const off2 = s2.watch(A)
  await settle()
  s2.stepDone(A)
  s2.stepDone(A)
  pc2.pc.hold = null
  release()
  await settle()
  check('a step while an ask is on its way is kept for after it (one, after the five seconds)', pc2.calls.length === 3 && clk2.live() === 1)
  clk2.advance(5000)
  await settle()
  check('and then asked once', pc2.calls.length === 6)
  off2()
  off()
  check('leaving the view drops an ask that was set for later', await (async () => { const c = clock(); const x = createScm(fakePc().api, c); const o = x.watch(A); await settle(); x.stepDone(A); const had = c.live(); o(); return had === 1 && c.live() === 0 })())
}

{
  const f = fakePc()
  const clk = clock()
  const scm = createScm(f.api, clk)
  const off = scm.watch(A)
  await settle()
  f.pc.status = { ok: false, error: 'Git took too long to answer.' }
  clk.advance(5000)
  scm.refresh(A)
  await settle()
  const c = scm.get().chats[A]
  check('a failed ask shows the PC\'s own sentence and keeps the old changes', c.error === 'Git took too long to answer.' && c.changes.staged.length === 1 && c.log.commits.length === 1 && !c.refreshing)
  const n = f.calls.length
  clk.advance(60000)
  check('after an error a finished step does not ask again (no loop)', !scm.stepDone(A) && f.calls.length === n && clk.live() === 0)
  check('the button asks again', scm.refresh(A) === true)
  f.pc.status = { ok: true, staged: [], unstaged: [], untracked: [], conflicted: [], outside: 0, withheld: 0 }
  await settle()
  check('and a good answer clears the error', scm.get().chats[A].error === null && scm.get().chats[A].changes.staged.length === 0)
  check('steps count again after a good answer', (clk.advance(6000), scm.stepDone(A) === true))
  await settle()
  off()
  const g = fakePc({ summary: { ok: false, error: 'This chat’s folder can’t be read from a device.' } })
  const s2 = createScm(g.api, clock())
  const o2 = s2.watch(A)
  await settle()
  check('a refused place: its sentence, and no further asks', s2.get().chats[A].error === 'This chat’s folder can’t be read from a device.' && g.calls.length === 1 && s2.get().chats[A].summary === null)
  o2()
}

{
  const f = fakePc({ summary: { ok: true, git: true, repo: false } })
  const scm = createScm(f.api, clock())
  const off = scm.watch(A)
  await settle()
  const c = scm.get().chats[A]
  check('a folder that is no repository: only the summary is asked, and it says so', f.calls.length === 1 && S.summaryProblem(c.summary) === 'This folder isn’t a git repository.' && c.changes === null && c.log === null && c.error === null)
  off()
  const g = fakePc({ summary: { ok: true, git: false } })
  const s2 = createScm(g.api, clock())
  const o2 = s2.watch(A)
  await settle()
  check('no git on the PC: only the summary is asked, and it says so', g.calls.length === 1 && S.summaryProblem(s2.get().chats[A].summary) === 'Git isn’t installed on this PC.')
  o2()
}

{
  const f = fakePc()
  const scm = createScm(f.api, clock())
  const off = scm.watch(A)
  await settle()
  await scm.more(A)
  const c = scm.get().chats[A]
  check('more history asks from where it stopped and adds after', f.calls.includes(`log:${A}:1`) && c.log.commits.map((x) => x.short).join() === 's1,s2' && c.log.more === false)
  const n = f.calls.length
  await scm.more(A)
  check('with nothing more, it asks nothing', f.calls.length === n)
  await scm.openCommit(A, 'i1')
  check('a commit opens to its changed files', scm.get().chats[A].commits.i1.state === 'done' && scm.get().chats[A].commits.i1.data.files[0].path === 'a.txt')
  await scm.openCommit(A, 'i1')
  check('opened again, it is not asked again', asked(f.calls, 'commit:') === 1)
  f.pc.commit = { ok: false, error: 'That commit isn’t in this repository.' }
  await scm.openCommit(A, 'i9')
  check('a commit that fails shows the PC\'s sentence, and can be tried again', scm.get().chats[A].commits.i9.error === 'That commit isn’t in this repository.')
  f.pc.commit = { ok: true, commit: { id: 'i9', short: 's9', parents: [], author: 'T', date: '2026-11-25T20:00:00Z', subject: 'x', body: '' }, files: [], outside: 0, withheld: 0 }
  await scm.openCommit(A, 'i9')
  check('the retry works', scm.get().chats[A].commits.i9.state === 'done')
  off()
}

{
  const { shownText, nameEnds, hasDirectionControl } = await core('shown-text')
  const RLO = '\u202E'
  check('a right-to-left override in a file name is written out, so the name reads as it is written', shownText('invoice' + RLO + 'txt.exe') === 'invoice<U+202E>txt.exe' && !shownText('invoice' + RLO + 'txt.exe').includes(RLO))
  const every = ['\u061C', '\u200E', '\u200F', '\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069']
  check('every Unicode bidirectional control is marked (12 of them)', every.every((c) => !shownText('a' + c + 'b').includes(c) && /^a<U\+[0-9A-F]{4}>b$/.test(shownText('a' + c + 'b'))) && new Set(every.map((c) => shownText(c))).size === 12)
  check('plain text, Hebrew and Arabic letters, emoji and joiners are left as they are', ['src/app.ts', 'שלום.txt', 'مرحبا', '👩\u200D💻.md', 'a\u200Cb'].every((t) => shownText(t) === t))
  check('hasDirectionControl tells which text holds one', hasDirectionControl('a' + RLO) && !hasDirectionControl('abc'))
  const branch = S.branchLabel(repo({ branch: 'feat/x' + RLO + 'gnp.exe' }))
  check('a branch name is shown with the control marked', branch === 'feat/x<U+202E>gnp.exe', branch)
  check('an upstream name is shown with the control marked', S.upstreamLabel({ name: 'origin/a' + RLO + 'b', ahead: 0, behind: 1 }) === 'origin/a<U+202E>b, 1 behind' && S.upstreamLabel({ name: 'o/\u2066x', ahead: 0, behind: 0, gone: true }) === 'o/<U+2066>x is gone')
  const layer = S.layerForChange(A, 'staged', { path: 'dir/invoice' + RLO + 'txt.exe', status: 'M' })
  check('a diff\'s tab title and longer name show the control as a mark', S.scmTitle(layer) === 'invoice<U+202E>txt.exe · staged' && S.scmTip(layer) === 'Staged change in dir/invoice<U+202E>txt.exe', S.scmTitle(layer))
  check('the layer itself keeps the real path (it is what is asked of the PC)', layer.path === 'dir/invoice' + RLO + 'txt.exe' && D.sideIdOf(layer).includes(RLO))
  check('the old name of a rename is shown with the control marked', S.diffMessage({ path: 'n', from: 'o' + RLO + 'ld', hunks: [] }) === 'Renamed from o<U+202E>ld, with no other change.')
}

{
  const { nameEnds } = await core('shown-text')
  const long = 'a'.repeat(300) + '.test.ts'
  const e = nameEnds(long)
  check('a short name is not split', nameEnds('app.ts').head === 'app.ts' && nameEnds('app.ts').tail === '')
  check('a long name is split so that the end is kept whole and the two make the name', e.head + e.tail === long && e.tail.endsWith('.test.ts') && e.tail.length < 20 && e.head.length > 280, JSON.stringify(e.tail))
  check('a long name with no extension keeps its last letters', nameEnds('b'.repeat(100)).tail.length >= 12 && nameEnds('b'.repeat(100)).head.length === 100 - nameEnds('b'.repeat(100)).tail.length)
  check('a name ending in .config.json keeps all of it', nameEnds('n'.repeat(290) + '.config.json').tail === '.config.json' && nameEnds('x'.repeat(40) + '.tar.gz').tail.endsWith('.tar.gz'))

  const emoji = 'x'.repeat(30) + '😀'.repeat(10) + 'a'
  const m = nameEnds(emoji)
  check('a character made of two units is not cut in two', m.head + m.tail === emoji && !/[\ud800-\udbff]$/.test(m.head) && !/^[\udc00-\udfff]/.test(m.tail))
}

{
  check('with a commit: the folder matches it', S.noChangesWords?.({ commit: '51da951' }) === 'No changes. The folder matches the last commit.')
  check('with no commit yet, it does not claim a last commit', S.noChangesWords?.({ commit: null }) === 'Nothing to commit yet.')
}

{
  const base = fakePc()
  let release
  const late = new Promise((r) => { release = r })
  const api = { ...base.api, commit: (id, c) => (c === 'L' ? late : base.api.commit(id, c)) }
  const scm = createScm(api, clock())
  const holds = typeof scm.hold === 'function'
  await scm.openCommit(A, 'c0')
  const free = holds ? scm.hold(A, 'c0') : () => {}
  const slow = scm.openCommit(A, 'L')
  for (let i = 1; i <= 60; i++) await scm.openCommit(A, 'c' + i)
  const kept = () => Object.keys(scm.get().chats[A].commits)
  check('an open commit\'s files are kept when more than fifty others are opened', holds && scm.get().chats[A].commits.c0?.state === 'done')
  check('a commit on its way is not dropped either', scm.get().chats[A].commits.L?.state === 'loading')
  check('the most kept is still about fifty: the oldest that nothing needs go first', kept().length <= 52 && !kept().includes('c1') && kept().includes('c60'), String(kept().length))
  release({ ok: true, commit: { id: 'L', short: 'L', parents: [], author: 'T', date: '2026-11-25T20:00:00Z', subject: 'x', body: '' }, files: [], outside: 0, withheld: 0 })
  await slow
  check('the one that was on its way lands', scm.get().chats[A].commits.L?.state === 'done')
  free()
  await scm.openCommit(A, 'c61')
  check('after it is let go, it can be dropped like the rest', !kept().includes('c0') && kept().length <= 51, String(kept().length))
  const n = base.calls.length
  await scm.openCommit(A, 'c0')
  check('and asking for it again fetches it again', base.calls.length === n + 1 && scm.get().chats[A].commits.c0?.state === 'done')
}

{
  const { api, pc } = fakePc()
  const clk = clock()
  const scm = createScm(api, clk)
  const off = scm.watch(A)
  await settle()
  await scm.more(A)
  check('two pages are loaded', scm.get().chats[A].log.commits.map((c) => c.id).join() === 'i1,i2')
  clk.advance(5000)
  scm.refresh(A)
  await settle()
  check('on the same branch a refresh keeps the older commits already loaded', scm.get().chats[A].log.commits.map((c) => c.id).join() === 'i1,i2')
  pc.summary = repo({ branch: 'other' })
  clk.advance(5000)
  scm.refresh(A)
  await settle()
  check('after a change of branch the history is the new first page alone', scm.get().chats[A].log.commits.map((c) => c.id).join() === 'i1' && scm.get().chats[A].log.more === true, scm.get().chats[A].log.commits.map((c) => c.id).join())
  off()
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
