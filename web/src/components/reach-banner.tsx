import * as React from "react"

import { useLingering } from "@/components/use-lingering"
import {
  needsYouCount,
  reachText,
  REACH_GRACE_MS,
  REACH_LONG_MS,
  titleWith,
} from "@/core/reach"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"

export function ReachBanner() {
  const connected = useHub((s) => s.connected)
  const lost = useHub((s) => s.reachLost)
  const on = useHub((s) => s.features.reachBanner)
  const [late, setLate] = React.useState(0)
  React.useEffect(() => {
    if (connected || !on) return
    const a = setTimeout(() => setLate(1), REACH_GRACE_MS)
    const b = setTimeout(() => setLate(2), REACH_LONG_MS)
    return () => {
      clearTimeout(a)
      clearTimeout(b)
      setLate(0)
    }
  }, [connected, on])
  const lines = useLingering(
    !connected && lost && on && late > 0 ? [late] : [],
    () => "reach",
    "--motion-base"
  )
  return lines.map(({ item, key, leaving }) => (
    <div
      key={key}
      role="status"
      aria-live="polite"
      data-testid="reach-banner"
      data-leaving={leaving || undefined}
      className={cn(
        "pointer-events-none fixed inset-x-0 top-0 z-50 flex flex-col items-center transition-[opacity,translate] duration-(--motion-base) ease-out",
        leaving
          ? "-translate-y-2 opacity-0"
          : "translate-y-0 opacity-100 starting:-translate-y-2 starting:opacity-0"
      )}
    >
      <div className="h-[max(3px,env(safe-area-inset-top))] w-full bg-amber-500" />
      <p className="mt-1 rounded-full bg-amber-500 px-3 py-0.5 text-xs font-medium text-amber-950 shadow-sm">
        {reachText(item === 2)}
      </p>
    </div>
  ))
}

export function useNeedsYouBadge() {
  const on = useHub((s) => s.features.needsYouBadge)
  const count = useHub((s) => (s.ready ? needsYouCount(s.sessions) : 0))
  const connected = useHub((s) => s.connected)
  const n = on ? count : 0
  const [front, setFront] = React.useState(0)
  React.useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible") setFront((x) => x + 1)
    }
    document.addEventListener("visibilitychange", again)
    window.addEventListener("focus", again)
    return () => {
      document.removeEventListener("visibilitychange", again)
      window.removeEventListener("focus", again)
    }
  }, [])
  React.useEffect(() => {
    document.title = titleWith(n)
    const nav = navigator as Navigator & {
      setAppBadge?: (n?: number) => Promise<void>
      clearAppBadge?: () => Promise<void>
    }
    try {
      const done = n > 0 ? nav.setAppBadge?.(n) : nav.clearAppBadge?.()
      done?.catch(() => {})
    } catch {
    }
  }, [n, connected, front])
}
