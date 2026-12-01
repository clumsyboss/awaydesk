import { plainLines, type Piece } from "./dom-tree"
import { sliceLines } from "./text"

const AUTO_CHARS = 20_000
const MAX_CHARS = 300_000
const SLICE_CHARS = 6_000
const KEPT = 40

type Engine = typeof import("./highlight-engine")
let engine: Engine | null = null
let loading: Promise<Engine | null> | null = null
const done = new Map<string, Piece[][] | null>()

function load() {
  loading ??= import("./highlight-engine").then(
    (e) => (engine = e),
    () => null
  )
  return loading
}

const keyOf = (code: string, lang: string) => lang + "\n" + code

export function highlightedNow(code: string, lang: string | null | undefined) {
  if (!lang || code.length > AUTO_CHARS) return null
  return done.get(keyOf(code, lang))
}

export async function highlight(code: string, lang: string | null | undefined) {
  if (!lang || code.length > AUTO_CHARS) return null
  const key = keyOf(code, lang)
  if (done.has(key)) return done.get(key) ?? null
  const e = engine ?? (await load())
  if (!e) return null
  const lines = (() => {
    try {
      return e.highlightLines(code, lang)
    } catch {
      return null
    }
  })()
  done.set(key, lines)
  while (done.size > KEPT) done.delete(done.keys().next().value as string)
  return lines
}

export const needsTap = (code: string, lang: string | null | undefined) =>
  !!lang && code.length > AUTO_CHARS && code.length <= MAX_CHARS

const idle = (run: () => void) =>
  "requestIdleCallback" in window
    ? window.requestIdleCallback(run, { timeout: 400 })
    : setTimeout(run, 16)

export function highlightInSlices(
  code: string,
  lang: string,
  onLines: (lines: Piece[][], finished: boolean) => void
) {
  const slices = sliceLines(code, SLICE_CHARS)
  const plain = plainLines(code)
  const coloured: Piece[][] = []
  let stopped = false
  let at = 0
  const next = async () => {
    if (stopped) return
    const e = engine ?? (await load())
    if (stopped) return
    if (!e) return onLines(plain, true)
    const part = slices[at++]
    const lines = (() => {
      try {
        return e.highlightLines(part, lang)
      } catch {
        return null
      }
    })()
    coloured.push(...(lines ?? plainLines(part)))
    const finished = at >= slices.length
    onLines(coloured.concat(plain.slice(coloured.length)), finished)
    if (!finished) idle(() => void next())
  }
  idle(() => void next())
  return () => {
    stopped = true
  }
}
