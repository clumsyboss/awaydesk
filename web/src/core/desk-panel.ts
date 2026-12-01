import { SIDEBAR } from "./desk"

export type PanelTab = "commands" | "scripts"

export const PANEL_TABS: { id: PanelTab; label: string }[] = [
  { id: "commands", label: "Commands" },
  { id: "scripts", label: "Scripts" },
]

export const PANEL_TAB_KEY = "hub.deskPanelTab"

export const parsePanelTab = (text: string | null | undefined): PanelTab =>
  text === "scripts" ? "scripts" : "commands"

type Storage = {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
}

export type PanelTabStore = {
  get(): PanelTab
  set(tab: PanelTab): void
  subscribe(listener: () => void): () => void
}

export function createPanelTab(storage: Storage | null): PanelTabStore {
  let tab: PanelTab = "commands"
  try {
    tab = parsePanelTab(storage?.getItem(PANEL_TAB_KEY))
  } catch {
  }
  const listeners = new Set<() => void>()
  return {
    get: () => tab,
    set(next) {
      if (next === tab) return
      tab = next
      try {
        storage?.setItem(PANEL_TAB_KEY, tab)
      } catch {
      }
      for (const l of listeners) l()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

export const panelTab = createPanelTab(browserStorage())

export const ACTIVITY_BAR_WIDTH = 48
export const SIDEBAR_LINE = 1
export const MIDDLE_MIN = 520

export function fitSidebar(
  wanted: number,
  windowWidth: number
): { width: number; max: number } {
  const room = windowWidth - ACTIVITY_BAR_WIDTH - SIDEBAR_LINE - MIDDLE_MIN
  const max = Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, room))
  return { width: Math.max(SIDEBAR.min, Math.min(max, wanted)), max }
}

export type Flag = {
  get(): boolean
  set(on: boolean): void
  subscribe(listener: () => void): () => void
}

export function createFlag(): Flag {
  let on = false
  const listeners = new Set<() => void>()
  return {
    get: () => on,
    set(next) {
      if (next === on) return
      on = next
      for (const l of listeners) l()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

export const shortcutsOpen = createFlag()
