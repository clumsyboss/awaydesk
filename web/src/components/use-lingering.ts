import * as React from "react"

import { msOf } from "@/core/motion"

export function motionMs(name: string, fallback = 240): number {
  return msOf(
    getComputedStyle(document.documentElement).getPropertyValue(name),
    fallback
  )
}

export function useLingering<T>(
  items: T[],
  keyOf: (item: T) => string,
  cssTime = "--motion-screen"
): { item: T; key: string; leaving: boolean }[] {
  const [state, setState] = React.useState({ items, gone: [] as T[] })
  let gone = state.gone
  if (
    state.items.length !== items.length ||
    state.items.some((x, i) => x !== items[i])
  ) {
    const keys = new Set(items.map(keyOf))
    const now = state.items.filter((x) => !keys.has(keyOf(x)))
    gone = [...state.gone.filter((x) => !keys.has(keyOf(x))), ...now]
    if (now.length && motionMs(cssTime) <= 1) gone = []
    setState({ items, gone })
  }
  React.useEffect(() => {
    if (!state.gone.length) return
    const t = setTimeout(
      () => setState((s) => ({ ...s, gone: [] })),
      motionMs(cssTime) + 60
    )
    return () => clearTimeout(t)
  }, [state.gone, cssTime])
  return [
    ...items.map((item) => ({ item, key: keyOf(item), leaving: false })),
    ...gone.map((item) => ({ item, key: keyOf(item), leaving: true })),
  ]
}
