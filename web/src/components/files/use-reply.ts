import * as React from "react"

import type { Reply } from "@/core/files"

export type Asked<T> =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "done"; data: T }

export function useAsk<T>(
  ask: () => Promise<Reply<T>>,
  key: string
): [Asked<T>, () => void] {
  const [round, setRound] = React.useState(0)
  const id = key + "#" + round
  const [got, setGot] = React.useState<{ id: string; value: Asked<T> } | null>(
    null
  )
  const latest = React.useRef(ask)
  React.useEffect(() => {
    latest.current = ask
  })
  React.useEffect(() => {
    let current = true
    latest.current().then((r) => {
      if (!current) return
      setGot({
        id,
        value: r.ok
          ? { state: "done", data: r as T }
          : { state: "failed", error: r.error },
      })
    })
    return () => {
      current = false
    }
  }, [id])
  const again = React.useCallback(() => setRound((n) => n + 1), [])
  return [got?.id === id ? got.value : { state: "loading" }, again]
}
