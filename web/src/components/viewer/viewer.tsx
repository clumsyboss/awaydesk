import * as React from "react"
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react"

import { CodeBlock } from "@/components/code/code-block"
import { Button } from "@/components/ui/button"
import { navigation } from "@/core/navigation"
import { baseName, countLines } from "@/core/text"
import type { ViewerItem, ViewerSpec } from "@/core/types"
import { cn } from "@/lib/utils"
import { ZoomImage } from "./zoom-image"

export function Viewer({
  spec,
  inPane = false,
  leaving = false,
}: {
  spec: ViewerSpec
  inPane?: boolean
  leaving?: boolean
}) {
  const items = spec.items
  const [index, setIndex] = React.useState(
    Math.min(Math.max(spec.index, 0), items.length - 1)
  )
  const item = items[index]
  const many = items.length > 1
  const go = React.useCallback(
    (d: 1 | -1) =>
      setIndex((i) => Math.min(items.length - 1, Math.max(0, i + d))),
    [items.length]
  )

  React.useEffect(() => {
    if (inPane || leaving) return
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1)
      else if (e.key === "ArrowLeft") go(-1)
      else if (e.key === "Escape") navigation.back()
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [go, inPane, leaving])

  if (!item) return null
  const dark = item.kind === "image"
  return (
    <div
      role={inPane ? "region" : "dialog"}
      aria-modal={inPane ? undefined : "true"}
      aria-label={spec.title ?? "Viewer"}
      data-viewer=""
      inert={leaving}
      data-leaving={leaving ? "" : undefined}
      tabIndex={inPane ? -1 : undefined}
      onKeyDown={
        inPane
          ? (e) => {
              if (e.key === "ArrowRight") go(1)
              else if (e.key === "ArrowLeft") go(-1)
            }
          : undefined
      }
      className={cn(
        "flex flex-col outline-none",
        inPane ? "h-full min-h-0" : "layer-motion fixed inset-0 z-50",
        dark ? "bg-black text-white" : "bg-background text-foreground"
      )}
    >
      <header
        className={cn(
          "flex shrink-0 items-center gap-2 px-2",
          inPane
            ? "min-h-11 py-1 pl-3"
            : "pt-[max(0.5rem,env(safe-area-inset-top))] pb-2",
          !dark && "border-b"
        )}
      >
        {!inPane && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close"
            className={cn(
              dark && "text-white hover:bg-white/15 hover:text-white"
            )}
            onClick={() => navigation.back()}
          >
            <XIcon className="size-5" />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{titleOf(item, spec)}</p>
          {many && (
            <p
              className={cn(
                "text-xs",
                dark ? "text-white/70" : "text-muted-foreground"
              )}
            >
              {index + 1} of {items.length}
            </p>
          )}
        </div>
      </header>
      {item.kind === "image" ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <ZoomImage
            key={index + item.src}
            src={item.src}
            alt={item.label ?? "Picture"}
            onSwipe={many ? go : undefined}
          />
          {many && index > 0 && <Arrow side="left" onClick={() => go(-1)} />}
          {many && index < items.length - 1 && (
            <Arrow side="right" onClick={() => go(1)} />
          )}
        </div>
      ) : (
        <CodePage key={index} item={item} />
      )}
    </div>
  )
}

const titleOf = (item: ViewerItem, spec: ViewerSpec) =>
  item.kind === "code"
    ? item.path
      ? baseName(item.path)
      : (spec.title ?? "Text")
    : (item.label ?? spec.title ?? "Picture")

function Arrow({
  side,
  onClick,
}: {
  side: "left" | "right"
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label={side === "left" ? "Previous" : "Next"}
      className={cn(
        "absolute top-1/2 -translate-y-1/2 rounded-full bg-black/50 text-white hover:bg-black/70 hover:text-white",
        side === "left" ? "left-2" : "right-2"
      )}
      onClick={onClick}
    >
      {side === "left" ? <ChevronLeftIcon /> : <ChevronRightIcon />}
    </Button>
  )
}

function CodePage({ item }: { item: Extract<ViewerItem, { kind: "code" }> }) {
  const start = item.startAt ?? 1
  const numbers = React.useMemo(
    () =>
      Array.from({ length: countLines(item.text) || 1 }, (_, i) => start + i),
    [item.text, start]
  )
  const box = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (!item.line) return
    const frame = requestAnimationFrame(() => {
      const row = box.current?.querySelector<HTMLElement>(
        `[data-line="${item.line}"]`
      )
      if (!row) return
      row.scrollIntoView({ block: "center" })
    })
    return () => cancelAnimationFrame(frame)
  }, [item.line, item.text])
  return (
    <div
      ref={box}
      className="min-h-0 flex-1 overflow-y-auto p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <CodeBlock
        text={item.text}
        lang={item.lang}
        numbers={numbers}
        mark={item.line}
        label={item.path ?? item.lang ?? "Text"}
      />
    </div>
  )
}
