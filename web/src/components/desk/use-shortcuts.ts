import * as React from "react"

import { desk, setPanelOpen, setSidebarOpen } from "@/core/desk"
import {
  closeFocused,
  isTyping,
  onAMac,
  matchShortcut,
  stepTab,
  type ShortcutAction,
} from "@/core/desk-keys"
import { panelTab, shortcutsOpen } from "@/core/desk-panel"
import { navigation } from "@/core/navigation"

const MAC = onAMac()

const MODAL = "[role=dialog], [role=alertdialog], [role=menu]"
const NOTICE = "[data-slot=toast]"

const keyboardHeld = () =>
  [...document.querySelectorAll(MODAL)].some((el) => !el.closest(NOTICE))

function focusMessage() {
  const box = document.querySelector<HTMLTextAreaElement>(
    "main[aria-label=Tab] textarea"
  )
  box?.focus()
}

function run(action: ShortcutAction) {
  switch (action) {
    case "toggleSidebar":
      return desk.update((s) => setSidebarOpen(s, !s.sidebarOpen))
    case "togglePanel":
      return desk.update((s) => setPanelOpen(s, !s.panelOpen))
    case "nextTab":
      return desk.update((s) => stepTab(s, 1))
    case "prevTab":
      return desk.update((s) => stepTab(s, -1))
    case "closeTab":
      return desk.update(closeFocused)
    case "newChat":
      return navigation.goFromShell({ name: "new" })
    case "focusMessage":
      return focusMessage()
    case "panelCommands":
    case "panelScripts":
      desk.update((s) => setPanelOpen(s, true))
      return panelTab.set(action === "panelScripts" ? "scripts" : "commands")
    case "showShortcuts":
      return shortcutsOpen.set(true)
  }
}

export function useShortcuts() {
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      const action = matchShortcut(e, {
        typing: isTyping(e.target as Element | null),
        modal: keyboardHeld(),
        mac: MAC,
      })
      if (!action) return
      e.preventDefault()
      run(action)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
}
