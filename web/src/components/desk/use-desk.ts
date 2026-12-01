import * as React from "react"

import { desk, type DeskState } from "@/core/desk"

export function useDesk<T>(pick: (s: DeskState) => T): T {
  return React.useSyncExternalStore(desk.subscribe, () => pick(desk.get()))
}
