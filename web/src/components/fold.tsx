import * as React from "react"

import { motionMs } from "@/components/use-lingering"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export const FOLD_LINES = 40
const FOLD_CHARS = 4000

export const isLong = (text: string) =>
  text.length > FOLD_CHARS || text.split("\n").length > FOLD_LINES

export function Foldable({
  long,
  children,
}: {
  long: boolean
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(false)
  const top = React.useRef<HTMLDivElement>(null)
  const body = React.useRef<HTMLDivElement>(null)
  const was = React.useRef<number | null>(null)
  React.useLayoutEffect(() => {
    const el = body.current
    const from = was.current
    was.current = null
    const ms = motionMs("--motion-base", 200)
    if (!el || from === null || ms <= 1) return
    const to = open ? el.scrollHeight : el.clientHeight
    if (from === to) return
    el.style.overflow = "hidden"
    const move = el.animate(
      [{ maxHeight: from + "px" }, { maxHeight: to + "px" }],
      { duration: ms, easing: "cubic-bezier(0.4, 0, 0.2, 1)" }
    )
    const done = () => el.style.removeProperty("overflow")
    move.addEventListener("finish", done)
    move.addEventListener("cancel", done)
  }, [open])
  if (!long) return <>{children}</>
  return (
    <div ref={top} className="min-w-0">
      <div
        ref={body}
        className={cn("relative", !open && "max-h-[32rem] overflow-hidden")}
      >
        {children}
        {!open && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-linear-to-t from-background to-transparent" />
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="mt-1 text-muted-foreground"
        aria-expanded={open}
        onClick={() => {
          was.current = body.current?.clientHeight ?? null
          setOpen(!open)
          if (open) top.current?.scrollIntoView({ block: "nearest" })
        }}
      >
        {open ? "Show less" : "Show more"}
      </Button>
    </div>
  )
}
