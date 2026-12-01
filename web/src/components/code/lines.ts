import { appendPieces, type Piece } from "@/core/dom-tree"
import type { DiffRow } from "@/core/edits"

const ROW = "flex w-max min-w-full"
const GUTTER =
  "shrink-0 select-none pe-3 text-end text-muted-foreground/60 tabular-nums"

function textCell(wrap: boolean) {
  const t = document.createElement("span")
  t.className = wrap
    ? "min-w-0 flex-1 break-words whitespace-pre-wrap"
    : "whitespace-pre"
  return t
}

function gutter(label: string, digits: number) {
  const g = document.createElement("span")
  g.className = GUTTER
  g.textContent = label
  g.style.minWidth = `calc(${digits}ch + 0.75rem)`
  return g
}

export function fillCode(
  into: Element,
  lines: Piece[][],
  o: { numbers: number[] | null; wrap: boolean; mark?: number }
) {
  const digits = o.numbers
    ? String(o.numbers.reduce((a, b) => Math.max(a, b), 1)).length
    : 0
  const rows = document.createDocumentFragment()
  lines.forEach((pieces, i) => {
    const row = document.createElement("div")
    row.dataset.line = String(o.numbers?.[i] ?? i + 1)
    row.className = o.wrap ? "flex w-full" : ROW
    if (o.mark && o.numbers?.[i] === o.mark) row.className += " bg-amber-400/25"
    if (o.numbers) row.append(gutter(String(o.numbers[i] ?? ""), digits))
    const cell = textCell(o.wrap)
    appendPieces(cell, pieces)
    if (!pieces.length) cell.textContent = " "
    row.append(cell)
    rows.append(row)
  })
  into.replaceChildren(rows)
}

const TINT = {
  add: "bg-emerald-500/15 dark:bg-emerald-400/15",
  del: "bg-red-500/15 dark:bg-red-400/15",
  same: "",
}
const SIGN = { add: "+", del: "−", same: " " }
const SIGN_COLOR = {
  add: "text-emerald-600 dark:text-emerald-400",
  del: "text-red-600 dark:text-red-400",
  same: "",
}

export function fillDiff(
  into: Element,
  rows: DiffRow[],
  pieces: (Piece[] | undefined)[],
  o: { wrap: boolean }
) {
  let top = 0
  for (const r of rows) {
    if (r.t === "add") top = Math.max(top, r.b ?? 0)
    else if (r.t === "del") top = Math.max(top, r.a ?? 0)
    else if (r.t === "same") top = Math.max(top, r.a ?? 0, r.b ?? 0)
  }
  const numbered = top > 0
  const digits = String(top).length
  const frag = document.createDocumentFragment()
  let at = 0
  for (const r of rows) {
    const row = document.createElement("div")
    if (r.t === "gap") {
      row.className =
        "flex w-full justify-center bg-muted/60 py-0.5 text-[0.7rem] text-muted-foreground select-none"
      row.textContent = `${r.n} unchanged line${r.n === 1 ? "" : "s"}`
      frag.append(row)
      continue
    }
    row.className = (o.wrap ? "flex w-full " : ROW + " ") + TINT[r.t]
    if (numbered)
      row.append(
        gutter(r.t === "add" ? "" : String(r.a ?? ""), digits),
        gutter(r.t === "del" ? "" : String(r.b ?? ""), digits)
      )
    const sign = document.createElement("span")
    sign.className = "w-4 shrink-0 text-center select-none " + SIGN_COLOR[r.t]
    sign.textContent = SIGN[r.t]
    const cell = textCell(o.wrap)
    const p = pieces[at++]
    if (p && p.length) appendPieces(cell, p)
    else cell.textContent = r.text || " "
    row.append(sign, cell)
    frag.append(row)
  }
  into.replaceChildren(frag)
}
