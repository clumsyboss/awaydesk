import { folderOf, samePath } from "./paths.js"

export type FileRoot = { path: string; label: string }
export type Touched = {
  path: string
  at: number
  how: "read" | "edit" | "write"
  denied?: boolean
}
export type FileRoots = { roots: FileRoot[]; touched: Touched[] }
export type FileEntry = {
  name: string
  path: string
  kind: "dir" | "file"
  size: number
  mtime: number
  denied?: boolean
  heavy?: boolean
}
export type FileListing = {
  dir: string
  parent: string | null
  entries: FileEntry[]
  cut?: boolean
}
export type FileText = {
  path: string
  size: number
  mtime: number
  lang: string | null
  lines: { from: number; to: number; total: number }
  text: string
  cut?: boolean
  binary?: boolean
  image?: boolean
}
export type GitStatus = "M" | "A" | "D" | "R" | "?"
export type GitFile = {
  path: string
  status: GitStatus
  added: number | null
  removed: number | null
  abs?: string
  denied?: boolean
  binary?: boolean
}
export type GitChanges = {
  root: string
  top?: string
  branch: string
  ahead: number
  behind: number
  files: GitFile[]
  cut?: boolean
}
export type GitHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}
export type GitDiff = {
  path: string
  hunks: GitHunk[]
  cut?: boolean
  binary?: boolean
}

export type Reply<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string; busy?: boolean; reason?: string }

export const BUSY =
  "The PC is busy with other file requests, try again in a moment."
const BUSY_WORDS = /busy/i

export const isBusy = (error: string | undefined) =>
  !!error && BUSY_WORDS.test(error)

const AT_ONCE = 3

export const hasCounts = (f: Pick<GitFile, "added" | "removed" | "binary" | "denied">) =>
  !f.binary && !f.denied && typeof f.added === "number" && typeof f.removed === "number"

const WAIT_MS = 20000
export const NO_ANSWER =
  "The PC didn't answer. Check the connection and try again."

export function createRequests(
  send: (message: Record<string, unknown>) => boolean,
  waitMs = WAIT_MS,
  atOnce = AT_ONCE
) {
  let next = 0
  let out = 0
  const waiting: (() => void)[] = []
  const done = () => {
    out--
    waiting.shift()?.()
  }
  const asks = new Map<
    string,
    { resolve: (m: never) => void; timer: ReturnType<typeof setTimeout> }
  >()
  return {
    ask<T>(type: string, body: Record<string, unknown>): Promise<Reply<T>> {
      const reqId = "f" + ++next
      return new Promise((resolve) => {
        const start = () => {
          out++
          const timer = setTimeout(() => {
            asks.delete(reqId)
            resolve({ ok: false, error: NO_ANSWER })
            done()
          }, waitMs)
          asks.set(reqId, {
            timer,
            resolve: ((m: never) => {
              resolve(m)
              done()
            }) as unknown as (m: never) => void,
          })
          if (!send({ type, reqId, ...body })) {
            clearTimeout(timer)
            asks.delete(reqId)
            resolve({ ok: false, error: NO_ANSWER })
            done()
          }
        }
        if (out < atOnce) start()
        else waiting.push(start)
      })
    },
    receive(m: {
      type?: string
      reqId?: string
      ok?: boolean
      error?: string
      reason?: string
    }) {
      if (!m || typeof m.reqId !== "string") return false
      const ask = asks.get(m.reqId)
      if (!ask) return false
      asks.delete(m.reqId)
      clearTimeout(ask.timer)
      const failed = m.ok === false || (m.ok !== true && !!m.error)
      const busy = failed && isBusy(m.error)
      ask.resolve(
        (failed
          ? busy
            ? { ok: false, error: BUSY, busy: true }
            : {
                ok: false,
                error: m.error || "The PC couldn't do that.",
                ...(typeof m.reason === "string" && m.reason
                  ? { reason: m.reason }
                  : {}),
              }
          : m) as never
      )
      return true
    },
  }
}

export type Requests = ReturnType<typeof createRequests>

export function fileApi(requests: Requests) {
  return {
    roots: (chatId: string) => requests.ask<FileRoots>("fileRoots", { chatId }),
    list: (chatId: string, dir: string) =>
      requests.ask<FileListing>("fileList", { chatId, dir }),
    read: (chatId: string, path: string, from?: number, to?: number) =>
      requests.ask<FileText>("fileRead", { chatId, path, from, to }),
    changes: (chatId: string, root: string) =>
      requests.ask<GitChanges>("gitChanges", { chatId, root }),
    diff: (chatId: string, root: string, path: string) =>
      requests.ask<GitDiff>("gitDiff", { chatId, root, path }),
  }
}

export function fileUrl(chatId: string, path: string, download = false) {
  return (
    "/file?chat=" +
    encodeURIComponent(chatId) +
    "&path=" +
    encodeURIComponent(path) +
    (download ? "&download=1" : "")
  )
}

const IMAGE = /\.(png|jpe?g|gif|webp)$/i
const MARKDOWN = /\.(md|markdown)$/i

export const isImage = (name: string) => IMAGE.test(name)
export const isMarkdown = (name: string) => MARKDOWN.test(name)

const nameOf = (path: string) =>
  path.split(/[\\/]/).filter(Boolean).pop() ?? path

export function sizeLabel(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return ""
  if (bytes < 1024) return bytes + " B"
  const units = ["KB", "MB", "GB"]
  let n = bytes / 1024
  let i = 0
  while (n >= 1000 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return (
    (n >= 10 || Number.isInteger(n) ? Math.round(n) : n.toFixed(1)) +
    " " +
    units[i]
  )
}

export const HOW_LABEL = {
  read: "Read",
  edit: "Edited",
  write: "Wrote",
} as const

export function recentFiles(touched: Touched[]): Touched[] {
  const rank = { read: 0, edit: 1, write: 2 }
  const out: Touched[] = []
  for (const t of [...touched].sort((a, b) => b.at - a.at)) {
    const seen = out.find((o) => samePath(o.path, t.path))
    if (!seen) out.push({ ...t })
    else if (rank[t.how] > rank[seen.how] && seen.how === "read")
      seen.how = t.how
  }
  return out
}

export const UPLOADS_LABEL = "Sent from a device"

export const ownRoots = (roots: FileRoot[]) =>
  roots.filter((r) => r.label !== UPLOADS_LABEL)

export type Crumb = { label: string; path: string }

export function breadcrumbs(dir: string, roots: FileRoot[]): Crumb[] {
  const norm = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "")
  const d = norm(dir)
  const root = roots
    .filter((r) => {
      const rp = norm(r.path).toLowerCase()
      return d.toLowerCase() === rp || d.toLowerCase().startsWith(rp + "\\")
    })
    .sort((a, b) => b.path.length - a.path.length)[0]
  const base = root ? norm(root.path) : d.split("\\").slice(0, 2).join("\\")
  const crumbs: Crumb[] = [
    { label: root ? root.label : nameOf(base) || base, path: base },
  ]
  let at = base
  for (const part of d.slice(base.length).split("\\").filter(Boolean)) {
    at += "\\" + part
    crumbs.push({ label: part, path: at })
  }
  return crumbs
}

export function rootOf(path: string, roots: FileRoot[]): FileRoot | null {
  const p = path.replace(/\//g, "\\").toLowerCase()
  return (
    roots
      .filter((r) => {
        const rp = r.path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase()
        return p === rp || p.startsWith(rp + "\\")
      })
      .sort((a, b) => b.path.length - a.path.length)[0] ?? null
  )
}

export const STATUS_WORDS: Record<GitStatus, string> = {
  M: "Changed",
  A: "New",
  D: "Deleted",
  R: "Renamed",
  "?": "Not tracked yet",
}

export function branchLine(c: Pick<GitChanges, "branch" | "ahead" | "behind">) {
  const bits = [c.branch || "no branch"]
  if (c.ahead) bits.push(`${c.ahead} to send`)
  if (c.behind) bits.push(`${c.behind} to receive`)
  return bits.join(" · ")
}

export function sortEntries(entries: FileEntry[]) {
  return [...entries].sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === "dir" ? -1 : 1) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  )
}

export { folderOf, nameOf }

export function rangeFor(line: number | null | undefined, page = 2000) {
  if (!line || line <= page - 100) return {}
  const from = Math.max(1, line - 200)
  return { from, to: from + page - 1 }
}
