import * as React from "react"

import { cn } from "@/lib/utils"

export function Resizer({
  orientation,
  size,
  min,
  max,
  sign = 1,
  label,
  onSize,
}: {
  orientation: "vertical" | "horizontal"
  size: number
  min: number
  max: number
  sign?: 1 | -1
  label: string
  onSize: (px: number) => void
}) {
  const start = React.useRef<{ at: number; size: number } | null>(null)
  const vertical = orientation === "vertical"
  const coord = (e: React.PointerEvent) => (vertical ? e.clientX : e.clientY)

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={size + " pixels"}
      title={label + ": drag, or use the arrow keys"}
      tabIndex={0}
      data-slot="resizer"
      className={cn(
        "relative z-10 shrink-0 bg-border outline-none after:absolute hover:bg-primary/40 focus-visible:bg-primary focus-visible:ring-[3px] focus-visible:ring-ring data-[dragging]:bg-primary/60",
        vertical
          ? "w-px cursor-col-resize after:inset-y-0 after:-left-1 after:w-2"
          : "h-px cursor-row-resize after:inset-x-0 after:-top-1 after:h-2"
      )}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        e.currentTarget.dataset.dragging = ""
        start.current = { at: coord(e), size }
      }}
      onPointerMove={(e) => {
        if (!start.current) return
        onSize(start.current.size + sign * (coord(e) - start.current.at))
      }}
      onPointerUp={(e) => {
        start.current = null
        delete e.currentTarget.dataset.dragging
      }}
      onPointerCancel={(e) => {
        start.current = null
        delete e.currentTarget.dataset.dragging
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16
        const grow = vertical ? "ArrowRight" : "ArrowDown"
        const shrink = vertical ? "ArrowLeft" : "ArrowUp"
        if (e.key === grow) onSize(size + sign * step)
        else if (e.key === shrink) onSize(size - sign * step)
        else if (e.key === "Home") onSize(min)
        else if (e.key === "End") onSize(max)
        else return
        e.preventDefault()
      }}
    />
  )
}
