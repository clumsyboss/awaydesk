import * as React from "react"

import { usePane } from "@/components/desk/pane"
import { navigation } from "@/core/navigation"
import {
  forgetScroll,
  recallScroll,
  rememberScroll,
  tabScrollKey,
} from "@/core/scroll-memory"
import { useView } from "@/core/use-hub"

export function useScrollMemory(box: React.RefObject<HTMLElement | null>) {
  const pane = usePane()
  const view = useView()
  const key = pane ? tabScrollKey(view) : JSON.stringify(view)
  const mine = (el: HTMLElement) =>
    !el.closest(".layer-motion") && !el.closest(SIDE_PANE)
  React.useLayoutEffect(() => {
    const el = box.current
    if (!el || !mine(el)) return
    const kind = pane ? "back" : navigation.getMove().kind
    if (kind === "forward" || kind === "replace") forgetScroll(key)
    else el.scrollTo(0, recallScroll(key))
  }, [box, key, pane])
  return React.useCallback(
    (e: React.UIEvent<HTMLElement>) => {
      if (mine(e.currentTarget)) rememberScroll(key, e.currentTarget.scrollTop)
    },
    [key]
  )
}

const SIDE_PANE = "section[aria-label='Side pane']"
