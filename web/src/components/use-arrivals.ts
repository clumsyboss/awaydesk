import * as React from "react"

export function useArrivals(keys: string[]): (key: string) => boolean {
  const [base, setBase] = React.useState<Set<string> | null>(
    keys.length ? new Set(keys) : null
  )
  if (!base && keys.length) setBase(new Set(keys))
  return (key) => !!base && !base.has(key)
}
