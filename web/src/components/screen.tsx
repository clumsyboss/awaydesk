import * as React from "react"
import { ChevronLeftIcon } from "lucide-react"

import { usePane } from "@/components/desk/pane"
import { useScrollMemory } from "@/components/use-scroll-memory"
import { Button } from "@/components/ui/button"
import { navigation } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"

export function Screen({ children }: { children: React.ReactNode }) {
  const pane = usePane()
  return (
    <div className={cn("flex min-h-0 flex-col", pane ? "h-full" : "h-dvh")}>
      {children}
    </div>
  )
}

export function ScreenHeader({
  title,
  subtitle,
  back = false,
  actions,
}: {
  title: string
  subtitle?: string
  back?: boolean
  actions?: React.ReactNode
}) {
  const pane = usePane()
  const showBack = pane ? pane.canBack : back
  return (
    <header
      className={cn(
        "flex shrink-0 items-center gap-2 border-b bg-background/95 backdrop-blur",
        pane
          ? "min-h-11 px-2 py-1"
          : "px-3 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5"
      )}
    >
      {showBack && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Back"
          onClick={() => navigation.back()}
        >
          <ChevronLeftIcon className="size-5" />
        </Button>
      )}
      <div className={cn("flex min-w-0 flex-1 flex-col", !showBack && "pl-1")}>
        <h1 className="truncate font-heading text-base font-semibold">
          {title}
        </h1>
        {subtitle && (
          <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
        )}
      </div>
      {actions}
      {!pane && <ConnectionDot />}
    </header>
  )
}

export function ConnectionDot() {
  const connected = useHub((s) => s.connected)
  return (
    <span
      role="status"
      aria-label={connected ? "Connected to the PC" : "Not connected to the PC"}
      title={connected ? "Connected" : "Reconnecting…"}
      className={cn(
        "mx-1 size-2 shrink-0 rounded-full transition-colors duration-(--motion-base)",
        connected ? "bg-emerald-500" : "animate-pulse bg-destructive"
      )}
    />
  )
}

export function ScreenBody({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  const box = React.useRef<HTMLElement>(null)
  const onScroll = useScrollMemory(box)
  return (
    <main
      ref={box}
      onScroll={onScroll}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div
        className={cn(
          "mx-auto flex w-full max-w-2xl flex-col gap-6 px-3 py-4",
          className
        )}
      >
        {children}
      </div>
    </main>
  )
}

export function Section({
  title,
  children,
  action,
}: {
  title: string
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  )
}
