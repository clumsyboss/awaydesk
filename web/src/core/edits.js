import { diffLines } from "diff"

import { baseName } from "./text.js"

const MAX_DIFF_LINES = 4000

const split = (text) => {
  const s = String(text ?? "")
  if (s === "") return []
  const lines = s.split("\n")
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
  return lines
}

export function lineDiff(before, after, numbered = true) {
  const a = split(before)
  const b = split(after)
  const rows = []
  let ai = 1
  let bi = 1
  const num = (k) => (numbered ? k : undefined)
  if (a.length + b.length > MAX_DIFF_LINES) {
    for (const text of a) rows.push({ t: "del", text, a: num(ai++) })
    for (const text of b) rows.push({ t: "add", text, b: num(bi++) })
    return rows
  }
  const parts = diffLines(
    a.join("\n") + (a.length ? "\n" : ""),
    b.join("\n") + (b.length ? "\n" : "")
  )
  for (const part of parts) {
    for (const text of split(part.value)) {
      if (part.added) rows.push({ t: "add", text, b: num(bi++) })
      else if (part.removed) rows.push({ t: "del", text, a: num(ai++) })
      else rows.push({ t: "same", text, a: num(ai++), b: num(bi++) })
    }
  }
  return rows
}

export function diffStats(rows) {
  let add = 0
  let del = 0
  for (const r of rows) {
    if (r.t === "add") add++
    else if (r.t === "del") del++
  }
  return { add, del }
}

export function withGaps(rows, context = 3) {
  if (rows.every((r) => r.t === "same")) return rows
  const keep = new Array(rows.length).fill(false)
  rows.forEach((r, i) => {
    if (r.t === "same") return
    const from = Math.max(0, i - context)
    const to = Math.min(rows.length - 1, i + context)
    for (let k = from; k <= to; k++) keep[k] = true
  })
  const out = []
  let hidden = 0
  rows.forEach((r, i) => {
    if (keep[i]) {
      if (hidden) out.push({ t: "gap", n: hidden })
      hidden = 0
      out.push(r)
    } else hidden++
  })
  if (hidden) out.push({ t: "gap", n: hidden })
  return out
}

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"])

export function isEdit(name) {
  return EDIT_TOOLS.has(name)
}

export function patchRows(patch) {
  if (!Array.isArray(patch) || !patch.length) return null
  const rows = []
  let seenTo = 0
  for (const h of patch) {
    if (!h || !Array.isArray(h.lines)) return null
    let a = Number(h.oldStart) || 1
    let b = Number(h.newStart) || 1
    if (rows.length && a - seenTo > 0) rows.push({ t: "gap", n: a - seenTo })
    for (const line of h.lines) {
      const text = String(line).slice(1)
      const sign = String(line)[0]
      if (sign === "+") rows.push({ t: "add", text, b: b++ })
      else if (sign === "-") rows.push({ t: "del", text, a: a++ })
      else if (sign === " ") rows.push({ t: "same", text, a: a++, b: b++ })
    }
    seenTo = a
  }
  return rows.length ? rows : null
}

const made = new WeakMap()
const count = (v) => (Number.isFinite(v) && v >= 0 ? v : null)

export function resultInfo(res, full) {
  const f = full && typeof full === "object" ? full : {}
  const r = res && typeof res === "object" ? res : {}
  const kind = f.kind ?? r.change
  const all = f.replaceAll ?? r.replaceAll
  return {
    kind: kind === "create" || kind === "update" ? kind : null,
    replaceAll: typeof all === "boolean" ? all : null,
    patch: patchRows(f.structuredPatch),
    added: count(r.added ?? f.added),
    removed: count(r.removed ?? f.removed),
    text: String(r.text ?? f.text ?? ""),
    patchCut: f.patchCut === true,
  }
}

function requested(event) {
  if (made.has(event)) return made.get(event)
  const i = event.input
  const file = String(i.file_path ?? i.notebook_path ?? i.path ?? "")
  const out = []
  const edit = (before, after, all) => {
    const rows = lineDiff(before, after, false)
    out.push({ file, kind: "edit", rows, ...diffStats(rows), all: !!all })
  }
  if (event.name === "Write" && typeof i.content === "string") {
    const rows = lineDiff("", i.content)
    out.push({ file, kind: "write", rows, ...diffStats(rows), all: false })
  } else if (event.name === "MultiEdit" && Array.isArray(i.edits)) {
    for (const e of i.edits)
      if (e && typeof e === "object") edit(e.old_string, e.new_string, e.replace_all)
  } else if (event.name === "NotebookEdit" && typeof i.new_source === "string")
    edit("", i.new_source, false)
  else if (
    event.name === "Edit" &&
    (typeof i.old_string === "string" || typeof i.new_string === "string")
  )
    edit(i.old_string, i.new_string, i.replace_all)
  const result = out.length ? out : null
  made.set(event, result)
  return result
}

export function writeKind(resultText) {
  if (/created successfully/i.test(resultText || "")) return "new"
  if (/updated successfully|overwr/i.test(resultText || "")) return "replaced"
  return "unknown"
}

export function editsOf(event, res, full) {
  if (
    !event ||
    event.kind !== "tool" ||
    !isEdit(event.name) ||
    !event.input ||
    typeof event.input !== "object"
  )
    return null
  const base = requested(event)
  if (!base) return null
  const info = resultInfo(res, full)
  const counted = info.added !== null && info.removed !== null
  return base.map((d) => {
    if (d.kind === "write") {
      const how =
        info.kind === "create" ? "new" : info.kind === "update" ? "replaced" : writeKind(info.text)
      if (how !== "replaced") return { ...d, how, exact: true }
      if (info.patch) return { ...d, rows: info.patch, ...diffStats(info.patch), how, exact: true }
      if (counted) return { ...d, add: info.added, del: info.removed, how, exact: true }
      return { ...d, add: 0, del: 0, how, exact: false }
    }
    const all = info.replaceAll ?? d.all
    const single = event.name !== "MultiEdit"
    if (single && info.patch)
      return { ...d, rows: info.patch, ...diffStats(info.patch), all, exact: true }
    if (single && counted) return { ...d, add: info.added, del: info.removed, all, exact: true }
    return { ...d, all, exact: !all }
  })
}

const keyOf = (file) => file.replace(/\\/g, "/").toLowerCase()

export function filesChanged(events, results) {
  const files = new Map()
  for (const e of events) {
    const res = e.id ? results.get(e.id) : undefined
    const list = editsOf(e, res)
    if (!list) continue
    const failed = !!res && !res.ok
    list.forEach((d, index) => {
      const key = keyOf(d.file)
      let f = files.get(key)
      if (!f) {
        f = { file: d.file, name: baseName(d.file), edits: [], add: 0, del: 0, inexact: false }
        files.set(key, f)
      }
      f.edits.push({
        n: f.edits.length + 1,
        kind: d.kind,
        rows: d.rows,
        add: d.add,
        del: d.del,
        failed,
        cut: !!e.cut,
        all: !!d.all,
        how: d.how,
        exact: d.exact,
        id: e.id,
        index,
        event: e,
      })
      if (!failed) {
        if (d.exact) {
          f.add += d.add
          f.del += d.del
        } else f.inexact = true
      }
    })
  }
  return [...files.values()]
}
