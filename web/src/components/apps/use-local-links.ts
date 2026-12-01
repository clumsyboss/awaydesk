import * as React from "react"

import { linkMenu } from "@/core/link-menu"
import { localLink } from "@/core/local-links.js"
import { useAppActions } from "./use-app-actions"

function linkUnder(target: EventTarget | null) {
  const a = (target as Element | null)?.closest?.("a[href]")
  return a ? localLink(a.getAttribute("href") ?? "") : null
}

export function useLocalLinks() {
  const actions = useAppActions()
  const onClick = React.useCallback(
    (e: React.MouseEvent | React.KeyboardEvent) => {
      const link = linkUnder(e.target)
      if (!link) return false
      e.preventDefault()
      void actions.openOnPhone(link.url)
      return true
    },
    [actions]
  )
  const onContextMenu = React.useCallback((e: React.MouseEvent) => {
    const link = linkUnder(e.target)
    if (!link) return
    e.preventDefault()
    linkMenu.show(link.url)
  }, [])
  return { onClick, onContextMenu }
}
