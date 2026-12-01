import * as React from "react"

import { hub } from "@/core/hub"
import { cleanQuery, searchable } from "@/core/search"
import type { SearchHit } from "@/core/types"

export type ServerSearch = {
  state: "idle" | "searching" | "done" | "failed"
  asked: string
  results: SearchHit[]
  cut: boolean
  error: string
  run: (query: string) => void
  clear: () => void
}

export function useServerSearch(chatId?: string): ServerSearch {
  const [state, setState] = React.useState<ServerSearch["state"]>("idle")
  const [asked, setAsked] = React.useState("")
  const [results, setResults] = React.useState<SearchHit[]>([])
  const [cut, setCut] = React.useState(false)
  const [error, setError] = React.useState("")
  const latest = React.useRef(0)

  const run = React.useCallback(
    (query: string) => {
      const q = cleanQuery(query)
      if (!searchable(q)) return
      const mine = ++latest.current
      setAsked(q)
      setState("searching")
      hub
        .search(q, chatId)
        .then((r) => {
          if (mine !== latest.current) return
          setResults(r.results ?? [])
          setCut(!!r.cut)
          setState("done")
        })
        .catch((e: Error & { replaced?: boolean }) => {
          if (mine !== latest.current || e.replaced) return
          setError(e.message)
          setState("failed")
        })
    },
    [chatId]
  )
  const clear = React.useCallback(() => {
    latest.current++
    setState("idle")
    setResults([])
  }, [])
  return { state, asked, results, cut, error, run, clear }
}
