import { useEffect, useSyncExternalStore } from "react"

import { hub, type HubState, type Notice } from "./hub"
import type { Move } from "./motion"
import { navigation,type Overlay, type View } from "./navigation"

export function useHub<T>(pick: (state: HubState) => T): T {
  return useSyncExternalStore(hub.subscribe, () => pick(hub.getState()))
}

export function useHubNotice(listener: (notice: Notice) => void) {
  useEffect(() => hub.onNotice(listener), [listener])
}

export function useView(): View {
  return useSyncExternalStore(navigation.subscribe, navigation.getView)
}

export function useMove(): Move {
  return useSyncExternalStore(navigation.subscribe, navigation.getMove)
}

export function useOverlay(): Overlay | null {
  return useSyncExternalStore(navigation.subscribe, navigation.getOverlay)
}

export function useOverlayStack(): Overlay[] {
  return useSyncExternalStore(navigation.subscribe, navigation.getStack)
}
