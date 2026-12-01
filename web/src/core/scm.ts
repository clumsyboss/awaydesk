import { nameOf, type GitHunk, type Reply, type Requests } from "./files"
import { shownText } from "./shown-text"

export type ScmLetter = "M" | "A" | "D" | "R" | "C" | "T" | "U" | "?"
export type ScmFile = {
  path: string
  status: ScmLetter
  from?: string
  filter?: string
}
export type ScmUpstream = {
  name: string
  ahead: number
  behind: number
  gone?: boolean
}
export type ScmSummary =
  | { git: false }
  | { git: true; repo: false }
  | {
      git: true
      repo: true
      prefix: string
      branch: string | null
      detached: boolean
      commit: string | null
      upstream: ScmUpstream | null
    }
export type ScmChanges = {
  staged: ScmFile[]
  unstaged: ScmFile[]
  untracked: ScmFile[]
  conflicted: ScmFile[]
  outside: number
  withheld: number
  cut?: boolean
}
export type ScmSide = "staged" | "unstaged" | "untracked"
export type ScmDiff = {
  path: string
  side?: ScmSide
  from?: string
  commit?: string
  hunks: GitHunk[]
  binary?: boolean
  tooBig?: boolean
  cut?: boolean
  filter?: string
  note?: string
}
export type ScmCommitLine = {
  id: string
  short: string
  author: string
  date: string
  subject: string
}
export type ScmLogPage = { commits: ScmCommitLine[]; more: boolean }
export type ScmCommit = {
  commit: ScmCommitLine & { parents: string[]; body: string }
  files: ScmFile[]
  outside: number
  withheld: number
  cut?: boolean
}

export function gitApi(requests: Requests) {
  return {
    summary: (chatId: string) =>
      requests.ask<ScmSummary>("gitSummary", { chatId }),
    status: (chatId: string) =>
      requests.ask<ScmChanges>("gitStatus", { chatId }),
    fileDiff: (chatId: string, path: string, side: ScmSide, from?: string) =>
      requests.ask<ScmDiff>("gitFileDiff", { chatId, path, side, from }),
    log: (chatId: string, skip: number, count = PAGE) =>
      requests.ask<ScmLogPage>("gitLog", { chatId, skip, count }),
    commit: (chatId: string, commit: string) =>
      requests.ask<ScmCommit>("gitCommit", { chatId, commit }),
    commitDiff: (chatId: string, commit: string, path: string, from?: string) =>
      requests.ask<ScmDiff>("gitCommitDiff", { chatId, commit, path, from }),
  }
}
export type GitApi = ReturnType<typeof gitApi>
export type { Reply }

export const PAGE = 50

export const NO_GIT = "Git isn’t installed on this PC."
export const NOT_A_REPO = "This folder isn’t a git repository."

export function summaryProblem(s: ScmSummary): string | null {
  if (!s.git) return NO_GIT
  if (!s.repo) return NOT_A_REPO
  return null
}

export function branchLabel(s: Extract<ScmSummary, { repo: true }>): string {
  if (s.detached || (!s.branch && s.commit))
    return "detached at " + (s.commit ?? "")
  const name = s.branch === null ? "no branch" : shownText(s.branch)
  return s.commit ? name : name + ", no commits yet"
}

export function noChangesWords(s: { commit: string | null }): string {
  return s.commit
    ? "No changes. The folder matches the last commit."
    : "Nothing to commit yet."
}

export function upstreamLabel(u: ScmUpstream | null): string | null {
  if (!u) return null
  const name = shownText(u.name)
  if (u.gone) return name + " is gone"
  const bits = [name]
  if (!u.ahead && !u.behind) bits.push("up to date")
  if (u.ahead) bits.push(u.ahead + " ahead")
  if (u.behind) bits.push(u.behind + " behind")
  return bits.join(", ")
}

export const MARKS: Record<ScmLetter, { letter: string; word: string }> = {
  M: { letter: "M", word: "Modified" },
  A: { letter: "A", word: "Added" },
  D: { letter: "D", word: "Deleted" },
  R: { letter: "R", word: "Renamed" },
  C: { letter: "C", word: "Copied" },
  T: { letter: "T", word: "Type changed" },
  U: { letter: "!", word: "In conflict" },
  "?": { letter: "U", word: "Untracked" },
}

export const markOf = (status: string) =>
  MARKS[status as ScmLetter] ?? { letter: "?", word: "Changed" }

export function splitPath(path: string): { name: string; folder: string } {
  const cut = path.lastIndexOf("/")
  return { name: nameOf(path), folder: cut < 0 ? "" : path.slice(0, cut) }
}

export type GroupKey = "conflicted" | "staged" | "unstaged" | "untracked"
export type Group = { key: GroupKey; title: string; files: ScmFile[] }

export const GROUP_TITLES: Record<GroupKey, string> = {
  conflicted: "In conflict",
  staged: "Staged",
  unstaged: "Not staged",
  untracked: "Untracked",
}

export function groupsOf(c: ScmChanges): Group[] {
  const keys: GroupKey[] = ["conflicted", "staged", "unstaged", "untracked"]
  return keys
    .map((key) => ({ key, title: GROUP_TITLES[key], files: c[key] ?? [] }))
    .filter((g) => g.files.length > 0)
}

export const changeCount = (c: ScmChanges) =>
  groupsOf(c).reduce((n, g) => n + g.files.length, 0)

const plural = (n: number, one: string, many: string) =>
  n + " " + (n === 1 ? one : many)

export function leftOut(c: {
  cut?: boolean
  withheld?: number
  outside?: number
}): string | null {
  const bits: string[] = []
  if (c.cut) bits.push("The list was cut short.")
  if (c.withheld)
    bits.push(
      plural(c.withheld, "file is", "files are") +
        " hidden by the Hub’s file rules."
    )
  if (c.outside)
    bits.push(
      plural(c.outside, "file is", "files are") +
        " outside this chat’s folder."
    )
  return bits.length ? bits.join(" ") : null
}

export function whenLabel(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ""
  const s = Math.round((now - t) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return Math.round(s / 60) + " min ago"
  if (s < 172800) return Math.round(s / 3600) + " h ago"
  if (s < 30 * 86400) return Math.round(s / 86400) + " days ago"
  return new Date(t).toISOString().slice(0, 10)
}

export type ScmLayer =
  | {
      name: "gitdiff"
      chatId: string
      side: ScmSide
      path: string
      from?: string
    }
  | {
      name: "gitcommit"
      chatId: string
      commit: string
      path: string
      from?: string
    }

const SIDE_WORDS: Record<ScmSide, string> = {
  staged: "staged",
  unstaged: "not staged",
  untracked: "untracked",
}

export function scmTitle(l: ScmLayer): string {
  return (
    shownText(nameOf(l.path)) +
    " · " +
    (l.name === "gitdiff" ? SIDE_WORDS[l.side] : l.commit.slice(0, 7))
  )
}

export function scmTip(l: ScmLayer): string {
  return (
    (l.name === "gitdiff"
      ? SIDE_WORDS[l.side].replace(/^./, (c) => c.toUpperCase()) + " change in "
      : "Change in commit " + l.commit.slice(0, 7) + ": ") + shownText(l.path)
  )
}

export function scmKind(l: ScmLayer): string {
  if (l.name === "gitcommit") return "Commit " + l.commit.slice(0, 7)
  return l.side === "staged"
    ? "Staged change"
    : l.side === "unstaged"
      ? "Change not staged"
      : "Untracked file"
}

export function scmCaption(l: ScmLayer): string {
  if (l.name === "gitcommit") return "Changed in this commit"
  return l.side === "staged"
    ? "Staged for the next commit"
    : l.side === "unstaged"
      ? "Changed, not staged yet"
      : "A new file, not tracked yet"
}

export function layerForChange(
  chatId: string,
  side: ScmSide,
  f: ScmFile
): ScmLayer {
  return {
    name: "gitdiff",
    chatId,
    side,
    path: f.path,
    from: f.from,
  }
}

export function layerForCommitFile(
  chatId: string,
  commit: string,
  f: ScmFile
): ScmLayer {
  return { name: "gitcommit", chatId, commit, path: f.path, from: f.from }
}

export const sideOfGroup = (key: GroupKey): ScmSide | null =>
  key === "staged" || key === "unstaged" || key === "untracked" ? key : null

export function diffMessage(d: ScmDiff): string | null {
  if (d.filter === "lfs")
    return d.note || "Kept in Git LFS: changes are not shown here."
  if (d.binary) return "This is a binary file, so it can’t be compared line by line."
  if (d.tooBig) return "This new file is over 2 MB, so it isn’t shown."
  if (d.hunks.length) return null
  if (d.from) return "Renamed from " + shownText(d.from) + ", with no other change."
  return "There are no line changes to show for this file."
}

export const CUT_DIFF = "This change is big, so only the first part is shown."

export function mergeLog(
  old: ScmLogPage | null,
  fresh: ScmLogPage
): ScmLogPage {
  if (!old || !old.commits.length) return fresh
  const last = fresh.commits[fresh.commits.length - 1]
  const at = last ? old.commits.findIndex((c) => c.id === last.id) : -1
  if (at < 0) return fresh
  return {
    commits: [...fresh.commits, ...old.commits.slice(at + 1)],
    more: old.more,
  }
}

export function appendLog(old: ScmLogPage, next: ScmLogPage): ScmLogPage {
  const seen = new Set(old.commits.map((c) => c.id))
  return {
    commits: [...old.commits, ...next.commits.filter((c) => !seen.has(c.id))],
    more: next.more,
  }
}

export const MIN_GAP_MS = 5000

export type Pulse = { status: string; updatedAt: number }

export function stepFinished(
  prev: Pulse | null | undefined,
  next: Pulse | null | undefined
): boolean {
  if (!prev || !next) return false
  if (prev.status !== "working") return false
  return next.status !== "working" || next.updatedAt !== prev.updatedAt
}
