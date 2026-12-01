import * as React from "react"

import { useMove } from "@/core/use-hub"

export function ScreenMotion({ children }: { children: React.ReactNode }) {
  const move = useMove()
  const box = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const el = box.current
    if (!el || move.kind === "none") return
    delete el.dataset.move
    void el.offsetWidth
    el.dataset.move = move.kind
    const done = () => delete el.dataset.move
    if (el.getAnimations().length === 0) {
      done()
      return
    }
    el.addEventListener("animationend", done, { once: true })
    el.addEventListener("animationcancel", done, { once: true })
    return () => {
      el.removeEventListener("animationend", done)
      el.removeEventListener("animationcancel", done)
      done()
    }
  }, [move])
  return (
    <div ref={box} className="screen-motion">
      {children}
    </div>
  )
}
