import * as React from "react"

import { DESK_MIN_WIDTH, layoutFor } from "@/core/desk"
import { layoutPref, subscribeLayoutPref } from "@/core/preferences"

const WIDE = `(min-width: ${DESK_MIN_WIDTH}px)`

function subscribeWidth(listener: () => void) {
  const q = window.matchMedia(WIDE)
  q.addEventListener("change", listener)
  return () => q.removeEventListener("change", listener)
}
const isWide = () => window.matchMedia(WIDE).matches

export function useLayout(): "desk" | "phone" {
  const pref = React.useSyncExternalStore(subscribeLayoutPref, layoutPref)
  const wide = React.useSyncExternalStore(subscribeWidth, isWide)
  return layoutFor(pref, wide ? DESK_MIN_WIDTH : 0)
}
