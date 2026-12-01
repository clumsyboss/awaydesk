const fs = require('fs')
const path = require('path')
const { FileError, Jobs, key, parseDiff, onlyFiles, looksBinary } = require('./files')
const { GitFail, SAFE, findGit, gitEnv, runGit, openRepo, filteredPaths, filterNote, NO_GIT, NOT_REPO } = require('./gitrun')

const WIN = process.platform === 'win32'
const TIMEOUT_MS = 10000
const LIST_CAP = 4 * 1024 * 1024
const DIFF_CAP = 4 * 1024 * 1024
const MAX_FILES = 1000
const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024
const MAX_DIFF_LINES = 5000
const LOG_MAX = 100
const LOG_DEFAULT = 50
const SKIP_MAX = 100000
const COMMIT_RE = /^[0-9a-f]{7,64}$/
const SIDES = ['staged', 'unstaged', 'untracked']

const NOT_ALLOWED = 'That can’t be shown from a device.'
const BAD = 'That request isn’t right.'

function gitSaidNo(e) { return e instanceof GitFail && e.status === 400 }

function inside(p, dir) {
  if (p === dir) return true
  return p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)
}

function relParts(p) {
  if (typeof p !== 'string' || !p || p.length > 4096) return null
  if (/[\x00-\x1f\\]/.test(p)) return null
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return null
  const parts = p.split('/')
  if (parts.some((s) => !s || s === '.' || s === '..')) return null
  return parts
}

class GitReader {
  constructor(o) {
    this.files = o.files
    this.gitPath = o.gitPath !== undefined ? o.gitPath : undefined
    this.env = o.env || process.env
    this.timeoutMs = o.timeoutMs || TIMEOUT_MS
    this.listCap = o.listCap || LIST_CAP
    this.diffCap = o.diffCap || DIFF_CAP
    this.maxFiles = o.maxFiles || MAX_FILES
    this.gate = new Jobs({ total: o.procs || 2, perDevice: o.procs || 2, waitMs: o.waitMs || 15000, maxQueued: o.maxQueued || 16 })
    this.running = 0
    this.peak = 0
    this.ran = []
  }

  git() { return this.gitPath !== undefined ? this.gitPath : findGit(this.env) }

  async run(cwd, args, cap, config) {
    const exe = this.git()
    if (!exe) throw new GitFail(NO_GIT, 500)
    const release = await this.gate.acquire('-')
    this.running++
    this.peak = Math.max(this.peak, this.running)
    this.ran.push(args)
    if (this.ran.length > 200) this.ran.shift()
    try {
      return await runGit({ exe, cwd, args, cap, timeoutMs: this.timeoutMs, env: this.env, config })
    } finally {
      this.running--
      release()
    }
  }

  async open(chatId) {
    if (typeof chatId !== 'string' || !chatId || chatId.length > 300) throw new FileError('That chat isn’t known.', 404)
    const roots = this.files.roots(chatId)
    if (!roots) throw new FileError('That chat isn’t known.', 404)
    const folder = this.files.ownFolder(chatId)
    if (!folder) throw new FileError('This chat’s folder can’t be read from a device.', 403)
    const repo = await openRepo((args, cap, config) => this.run(folder, args, cap, config), folder, this.files)
    const prefix = repo.prefix
    if (prefix && !prefix.endsWith('/')) throw new GitFail(NOT_REPO, 400)
    return { chatId, folder, prefix, extra: repo.config, filters: repo.filters, folderKey: key(folder) }
  }

  filtered(ctx, paths) {
    return filteredPaths((args) => this.run(ctx.folder, args, this.listCap, ctx.extra), paths, ctx.filters)
  }

  async keptBy(ctx, rel, old) {
    const kept = await this.filtered(ctx, old && old !== rel ? [old, rel] : [rel])
    return kept.get(rel) || (old ? kept.get(old) : null) || null
  }

  async shown(ctx, top) {
    if (typeof top !== 'string' || !top) return null
    let rel = top
    if (ctx.prefix) {
      const head = top.slice(0, ctx.prefix.length)
      if (WIN ? head.toLowerCase() !== ctx.prefix.toLowerCase() : head !== ctx.prefix) return null
      rel = top.slice(ctx.prefix.length)
    }
    return (await this.allowed(ctx, rel)) ? rel : null
  }

  async allowed(ctx, rel) {
    const parts = relParts(rel)
    if (!parts) return false
    const abs = path.join(ctx.folder, ...parts)
    if (!inside(key(abs), ctx.folderKey)) return false
    try {
      const c = await this.files.check(ctx.chatId, abs, { missingOk: true })
      return inside(key(c.real), ctx.folderKey) && inside(key(c.asked), ctx.folderKey)
    } catch { return false }
  }

  async askedPath(ctx, p) {
    if (!relParts(p)) throw new FileError(NOT_ALLOWED, 403)
    if (!(await this.allowed(ctx, p))) throw new FileError(NOT_ALLOWED, 403)
    return p
  }

  async commitId(ctx, id) {
    if (typeof id !== 'string' || !COMMIT_RE.test(id)) throw new FileError(BAD, 400)
    let r
    try { r = await this.run(ctx.folder, ['rev-parse', '-q', '--verify', '--end-of-options', id + '^{commit}'], 4096, ctx.extra) } catch (e) {
      if (!gitSaidNo(e)) throw e
      throw new FileError('That commit isn’t in this repository.', 404)
    }
    const full = r.out.trim()
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(full)) throw new FileError('That commit isn’t in this repository.', 404)
    return full
  }

  async summary(chatId) {
    let ctx
    try { ctx = await this.open(chatId) } catch (e) {
      if (e.message === NO_GIT) return { git: false }
      if (e.message === NOT_REPO) return { git: true, repo: false }
      throw e
    }
    const run = (args) => this.run(ctx.folder, args, 64 * 1024, ctx.extra).then((r) => r.out, (e) => { if (!gitSaidNo(e)) throw e; return null })
    const sym = await run(['symbolic-ref', '-q', 'HEAD'])
    const ref = sym ? sym.trim() : null
    const oid = await run(['rev-parse', '-q', '--verify', 'HEAD^{commit}'])
    const full = oid && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(oid.trim()) ? oid.trim() : null
    const shortOut = full ? await run(['rev-parse', '--short', full]) : null
    const short = shortOut && /^[0-9a-f]{4,64}$/.test(shortOut.trim()) ? shortOut.trim() : (full ? full.slice(0, 7) : null)
    const out = { git: true, repo: true, prefix: ctx.prefix, branch: null, detached: false, commit: short, upstream: null }
    if (ref && ref.startsWith('refs/heads/') && !/[\0\n]/.test(ref)) {
      out.branch = ref.slice('refs/heads/'.length)
      const up = await run(['for-each-ref', '--format=%(upstream)%00%(upstream:short)%00%(upstream:track,nobracket)', '--end-of-options', ref])
      const f = up ? up.replace(/\r?\n$/, '').split('\0') : []
      if (f.length === 3 && f[0].startsWith('refs/')) {
        const u = { name: f[1], ahead: 0, behind: 0 }
        if (f[2] === 'gone') u.gone = true
        else if (full) {
          const c = await run(['rev-list', '--left-right', '--count', '--end-of-options', full + '...' + f[0]])
          const m = c && /^(\d+)\s+(\d+)\s*$/.exec(c)
          if (m) { u.ahead = Number(m[1]); u.behind = Number(m[2]) }
        }
        out.upstream = u
      }
    } else if (full) out.detached = true
    return out
  }

  async changes(chatId) {
    const ctx = await this.open(chatId)
    const r = await this.run(ctx.folder, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=all', '--renames', '--', '.'], this.listCap, ctx.extra)
    const recs = r.out.split('\0')
    if (r.cut) recs.pop()
    const out = { staged: [], unstaged: [], untracked: [], conflicted: [], outside: 0, withheld: 0 }
    let cut = r.cut
    let named = 0
    const add = async (list, top, status, fromTop) => {
      if (named >= this.maxFiles) { cut = true; return }
      if (ctx.prefix && !samePrefix(top, ctx.prefix)) { out.outside++; return }
      const p = await this.shown(ctx, top)
      if (p == null) { out.withheld++; return }
      const e = { path: p, status }
      if (fromTop != null) {
        const f = await this.shown(ctx, fromTop)
        if (f != null) e.from = f
      }
      list.push(e)
      named++
    }
    for (let i = 0; i < recs.length; i++) {
      const rec = recs[i]
      if (!rec) continue
      const t = rec[0]
      if (t === '1') {
        const m = fields(rec, 8)
        if (!m) continue
        const [, xy] = m.f
        if (xy[0] !== '.') await add(out.staged, m.rest, xy[0])
        if (xy[1] !== '.') await add(out.unstaged, m.rest, xy[1])
      } else if (t === '2') {
        const m = fields(rec, 9)
        const from = recs[++i]
        if (!m) continue
        const [, xy] = m.f
        if (xy[0] !== '.') await add(out.staged, m.rest, xy[0], xy[0] === 'R' || xy[0] === 'C' ? from : null)
        if (xy[1] !== '.') await add(out.unstaged, m.rest, xy[1], xy[1] === 'R' || xy[1] === 'C' ? from : null)
      } else if (t === 'u') {
        const m = fields(rec, 10)
        if (m) await add(out.conflicted, m.rest, 'U')
      } else if (t === '?') {
        await add(out.untracked, rec.slice(2), '?')
      }
    }
    const lists = [out.staged, out.unstaged, out.conflicted]
    const kept = await this.filtered(ctx, [...new Set(lists.flat().map((e) => e.path))])
    for (const e of lists.flat()) if (kept.has(e.path)) e.filter = kept.get(e.path)
    if (cut) out.cut = true
    return out
  }

  async diff(chatId, p, side, from) {
    if (!SIDES.includes(side)) throw new FileError(BAD, 400)
    const ctx = await this.open(chatId)
    const rel = await this.askedPath(ctx, p)
    const old = from == null ? null : await this.askedPath(ctx, from)
    if (side === 'untracked') {
      const ls = await this.run(ctx.folder, ['ls-files', '-z', '--others', '--exclude-standard', '--', rel], 64 * 1024, ctx.extra)
      if (!ls.out.split('\0').some((x) => x === rel)) throw new FileError('That file isn’t untracked.', 404)
      const abs = path.join(ctx.folder, ...rel.split('/'))
      const h = await this.files.open(chatId, abs)
      let buf
      try {
        if (!h.isFile || !inside(key(h.real), ctx.folderKey)) throw new FileError(NOT_ALLOWED, 403)
        if (h.size > MAX_UNTRACKED_BYTES) return { path: rel, side, hunks: [], tooBig: true }
        buf = Buffer.alloc(h.size)
        let at = 0
        while (at < h.size) {
          const n = fs.readSync(h.fd, buf, at, h.size - at, at)
          if (n <= 0) break
          at += n
        }
        buf = buf.subarray(0, at)
      } finally { try { fs.closeSync(h.fd) } catch {  } }
      if (looksBinary(buf.subarray(0, 8000))) return { path: rel, side, hunks: [], binary: true }
      const lines = buf.toString('utf8').split('\n')
      if (lines[lines.length - 1] === '') lines.pop()
      const shown = lines.slice(0, MAX_DIFF_LINES).map((l) => '+' + l.replace(/\r$/, ''))
      return Object.assign({ path: rel, side, hunks: shown.length ? [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: shown }] : [] },
        lines.length > MAX_DIFF_LINES ? { cut: true } : {})
    }
    for (const x of old && old !== rel ? [old, rel] : [rel]) if (isFolder(ctx, x)) throw new FileError(NOT_ALLOWED, 403)
    const by = await this.keptBy(ctx, rel, old)
    if (by) return Object.assign({ path: rel, side }, old && old !== rel ? { from: old } : {}, { hunks: [], filter: by, note: filterNote(by) })
    const args = ['diff'].concat(side === 'staged' ? ['--cached'] : [], ['--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '-M', '-U3', '--'],
      old && old !== rel ? [old, rel] : [rel])
    const r = await this.run(ctx.folder, args, this.diffCap, ctx.extra)
    oneFile(ctx, r, rel, old)
    return Object.assign({ path: rel, side }, old && old !== rel ? { from: old } : {}, hunksOf(r))
  }

  async log(chatId, skip, count) {
    const s = skip == null ? 0 : skip
    const n = count == null ? LOG_DEFAULT : count
    if (!Number.isInteger(s) || s < 0 || s > SKIP_MAX) throw new FileError(BAD, 400)
    if (!Number.isInteger(n) || n < 1 || n > LOG_MAX) throw new FileError(BAD, 400)
    const ctx = await this.open(chatId)
    let r
    try {
      r = await this.run(ctx.folder, ['log', '-z', '--no-color', '--no-notes', '--no-show-signature', '--format=%H%x00%h%x00%an%x00%aI%x00%s',
        '--skip=' + s, '--max-count=' + (n + 1), 'HEAD', '--'].concat(ctx.prefix ? ['.'] : []), this.listCap, ctx.extra)
    } catch (e) {
      if (!gitSaidNo(e)) throw e
      return { commits: [], more: false }
    }
    const f = r.out.split('\0')
    const commits = []
    for (let i = 0; i + 4 < f.length; i += 5) {
      const id = f[i].replace(/^\n/, '')
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(id)) break
      commits.push({ id, short: f[i + 1], author: f[i + 2], date: f[i + 3], subject: f[i + 4] })
    }
    const more = commits.length > n || (r.cut && commits.length > 0)
    return { commits: commits.slice(0, n), more }
  }

  async commit(chatId, id) {
    const ctx = await this.open(chatId)
    const full = await this.commitId(ctx, id)
    const info = await this.run(ctx.folder, ['log', '-1', '-z', '--no-color', '--no-notes', '--no-show-signature', '--format=%H%x00%h%x00%P%x00%an%x00%aI%x00%s%x00%b', '--end-of-options', full], 256 * 1024, ctx.extra)
    const f = info.out.split('\0')
    const commit = { id: f[0], short: f[1], parents: (f[2] || '').split(' ').filter(Boolean), author: f[3], date: f[4], subject: f[5], body: (f[6] || '').replace(/\n+$/, '') }
    const r = await this.run(ctx.folder, ['diff-tree', '-r', '-z', '--no-commit-id', '--name-status', '-M', '--root', '--diff-merges=first-parent',
      '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', full, '--', '.'], this.listCap, ctx.extra)
    const recs = r.out.split('\0')
    if (r.cut) recs.pop()
    const out = { commit, files: [], outside: 0, withheld: 0 }
    let cut = r.cut
    for (let i = 0; i < recs.length; i++) {
      const st = recs[i]
      if (!st) continue
      const letter = st[0]
      let fromTop = null
      if (letter === 'R' || letter === 'C') fromTop = recs[++i]
      const top = recs[++i]
      if (top == null) break
      if (out.files.length >= this.maxFiles) { cut = true; break }
      if (ctx.prefix && !samePrefix(top, ctx.prefix)) { out.outside++; continue }
      const p = await this.shown(ctx, top)
      if (p == null) { out.withheld++; continue }
      const e = { path: p, status: letter }
      if (fromTop != null) { const fp = await this.shown(ctx, fromTop); if (fp != null) e.from = fp }
      out.files.push(e)
    }
    if (cut) out.cut = true
    return out
  }

  async commitDiff(chatId, id, p, from) {
    const ctx = await this.open(chatId)
    const full = await this.commitId(ctx, id)
    const rel = await this.askedPath(ctx, p)
    const old = from == null ? null : await this.askedPath(ctx, from)
    const by = await this.keptBy(ctx, rel, old)
    const r = await this.run(ctx.folder, ['diff-tree', '-p', '-M', '--root', '--diff-merges=first-parent', '--no-commit-id', '--no-color', '--no-ext-diff',
      '--no-textconv', '--ignore-submodules=all', '-U3', full, '--'].concat(old && old !== rel ? [old, rel] : [rel]), this.diffCap, ctx.extra)
    oneFile(ctx, r, rel, old)
    if (by && r.out) return Object.assign({ commit: full, path: rel }, old && old !== rel ? { from: old } : {}, { hunks: [], filter: by, note: filterNote(by) })
    return Object.assign({ commit: full, path: rel }, old && old !== rel ? { from: old } : {}, hunksOf(r))
  }
}

function isFolder(ctx, rel) {
  try { return fs.statSync(path.join(ctx.folder, ...rel.split('/'))).isDirectory() } catch { return false }
}

function oneFile(ctx, r, rel, old) {
  let text = r.out
  if (r.cut) text = text.slice(0, text.lastIndexOf('\n') + 1)
  const names = (old && old !== rel ? [old, rel] : [rel]).map((x) => ctx.prefix + x)
  if (!onlyFiles(text, names)) throw new FileError(NOT_ALLOWED, 403)
}

function hunksOf(r) {
  let text = r.out
  if (r.cut) text = text.slice(0, text.lastIndexOf('\n') + 1)
  const d = parseDiff(text)
  if (r.cut) d.cut = true
  return d
}

function samePrefix(top, prefix) {
  const head = top.slice(0, prefix.length)
  return WIN ? head.toLowerCase() === prefix.toLowerCase() : head === prefix
}

function fields(rec, n) {
  const f = []
  let at = 0
  for (let i = 0; i < n; i++) {
    const sp = rec.indexOf(' ', at)
    if (sp === -1) return null
    f.push(rec.slice(at, sp))
    at = sp + 1
  }
  if (!f[1] || f[1].length !== 2) return null
  return { f, rest: rec.slice(at) }
}

function answer(reader, m) {
  switch (m.type) {
    case 'gitSummary': return reader.summary(m.chatId)
    case 'gitStatus': return reader.changes(m.chatId)
    case 'gitFileDiff': return reader.diff(m.chatId, m.path, m.side, m.from)
    case 'gitLog': return reader.log(m.chatId, m.skip, m.count)
    case 'gitCommit': return reader.commit(m.chatId, m.commit)
    case 'gitCommitDiff': return reader.commitDiff(m.chatId, m.commit, m.path, m.from)
  }
  return null
}
const GIT_REQUESTS = ['gitSummary', 'gitStatus', 'gitFileDiff', 'gitLog', 'gitCommit', 'gitCommitDiff']

module.exports = { GitReader, GitFail, GIT_REQUESTS, answer, findGit, gitEnv, relParts, SAFE, COMMIT_RE, LOG_MAX, SKIP_MAX, MAX_FILES }
