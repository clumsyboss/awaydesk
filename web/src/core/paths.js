const DRIVE = /^[A-Za-z]:[\\/]/
const POSIX = /^(?:~\/|\/(?:Users|home|Volumes|private|tmp|var|opt|usr|etc|Applications|Library|System|mnt|media|srv|root|nix|workspaces?)\/)[^\s/\\]/
const starts = (t) => DRIVE.test(t) || POSIX.test(t)
const BEFORE_OK = /[A-Za-z0-9_/\\.:~@%+-]/
const STOP = /[\s<>"'`|*?]/
const CLOSERS = ")]}"
const OPENER = { ")": "(", "]": "[", "}": "{" }

function splitLine(raw) {
  const m = /^(.*?[^:\\/]):(\d{1,7})(?::(\d{1,7}))?$/.exec(raw)
  if (!m || m[1].length < 3) return { path: raw, line: null, col: null }
  return { path: m[1], line: Number(m[2]), col: m[3] ? Number(m[3]) : null }
}

function trimEnd(s) {
  for (;;) {
    const c = s[s.length - 1]
    if (!c || s.length <= 3) return s
    if (",;:!?.'\">".includes(c)) s = s.slice(0, -1)
    else if (CLOSERS.includes(c)) {
      const open = s.split(OPENER[c]).length - 1
      const close = s.split(c).length - 1
      if (close > open) s = s.slice(0, -1)
      else return s
    } else return s
  }
}

export function parsePath(text) {
  let t = String(text ?? "").trim().replace(/^<|>$/g, "")
  if (/^file:\/\/\//i.test(t)) {
    t = t.slice(/^file:\/\/\/[A-Za-z]:[\\/]/i.test(t) ? 8 : 7)
    try {
      t = decodeURIComponent(t)
    } catch {
    }
  }
  let hashLine = null
  const h = /#L(\d{1,7})(?:C(\d{1,7}))?(?:-L?\d+(?:C\d+)?)?$/.exec(t)
  if (h) {
    hashLine = { line: Number(h[1]), col: h[2] ? Number(h[2]) : null }
    t = t.slice(0, h.index)
  }
  if (!starts(t) || /[\0<>"|*?`\n]/.test(t) || t.length < 4) return null
  const s = hashLine ? { path: t, ...hashLine } : splitLine(t)
  if (/[\s.]$/.test(s.path)) return null
  return { path: s.path, line: s.line, col: s.col }
}

export function pathAt(text, at) {
  if (!starts(text.slice(at, at + 24))) return null
  if (at > 0 && BEFORE_OK.test(text[at - 1])) return null
  let j = at + 1
  while (j < text.length && !STOP.test(text[j])) j++
  const raw = trimEnd(text.slice(at, j))
  if (raw.length <= 3 || !starts(raw)) return null
  const p = splitLine(raw)
  return { start: at, end: at + raw.length, path: p.path, line: p.line, col: p.col }
}

export function findPaths(text) {
  const s = String(text ?? "")
  const out = []
  const re = /[A-Za-z]:[\\/]|~\/|\/[A-Za-z]/g
  let m
  while ((m = re.exec(s))) {
    const p = pathAt(s, m.index)
    if (!p) continue
    out.push(p)
    re.lastIndex = p.end
  }
  return out
}

export function folderOf(path, parts = 3) {
  const p = String(path).split(/[\\/]/).filter(Boolean)
  p.pop()
  return p.slice(-parts).join("/")
}

export const samePath = (a, b) =>
  String(a).replace(/\//g, "\\").toLowerCase() ===
  String(b).replace(/\//g, "\\").toLowerCase()
