import * as React from "react"

function subscribe(listener: () => void) {
  window.addEventListener("resize", listener)
  return () => window.removeEventListener("resize", listener)
}

export function useWindowWidth(): number {
  return React.useSyncExternalStore(subscribe, () => window.innerWidth)
}
