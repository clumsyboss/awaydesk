import * as React from "react"

import { plainLines, type Piece } from "@/core/dom-tree"
import {
  highlight,
  highlightedNow,
  highlightInSlices,
  needsTap,
} from "@/core/highlight"
import { subscribeWrapCode, wrapCode } from "@/core/preferences"

export function useWrapCode() {
  return React.useSyncExternalStore(subscribeWrapCode, wrapCode)
}

export type ColourTap = { start: () => void; busy: boolean }

export function useCodeLines(
  text: string,
  lang: string | null | undefined,
  colour = true
): { lines: Piece[][]; tap: ColourTap | null } {
  const plain = React.useMemo(() => plainLines(text), [text])
  const [lit, setLit] = React.useState<{
    key: string
    lines: Piece[][]
  } | null>(null)
  const [sliced, setSliced] = React.useState<{
    key: string
    lines: Piece[][]
    finished: boolean
  } | null>(null)
  const stop = React.useRef<(() => void) | null>(null)
  const key = (lang ?? "") + "\n" + text
  const now = colour ? highlightedNow(text, lang) : null
  React.useEffect(() => {
    if (!colour || !lang || now) return
    let live = true
    highlight(text, lang).then((lines) => {
      if (live && lines) setLit({ key, lines })
    })
    return () => {
      live = false
    }
  }, [colour, lang, text, key, now])
  React.useEffect(() => () => stop.current?.(), [key])
  const mine = sliced?.key === key ? sliced : null
  const tap: ColourTap | null =
    colour && lang && needsTap(text, lang) && !mine?.finished
      ? {
          busy: !!mine,
          start: () => {
            if (mine) return
            stop.current?.()
            setSliced({ key, lines: plain, finished: false })
            stop.current = highlightInSlices(text, lang, (lines, finished) =>
              setSliced({ key, lines, finished })
            )
          },
        }
      : null
  if (mine) return { lines: mine.lines, tap }
  if (now) return { lines: now, tap }
  return { lines: lit?.key === key ? lit.lines : plain, tap }
}
