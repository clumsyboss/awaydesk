import * as React from "react"
import {
  FileDiffIcon,
  FileTextIcon,
  GitCommitHorizontalIcon,
  ImageIcon,
  type LucideIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  XIcon,
} from "lucide-react"

import { LayerScreen } from "@/components/files/layers"
import {
  closeSide,
  focusSide,
  focusedSide,
  setSideOpen,
  setSideWidth,
  side,
  SIDE,
  type SideItem,
  type SideState,
} from "@/core/desk"
import { nameOf } from "@/core/files"
import { scmTip, scmTitle } from "@/core/scm"
import { cn } from "@/lib/utils"
import { PaneContext } from "./pane"
import { Resizer } from "./resizer"
import { IconButton } from "./sidebar"
import { tabKeys, useRefocus } from "./tab-strip"

export function useSide<T>(pick: (s: SideState) => T): T {
  return React.useSyncExternalStore(side.subscribe, () => pick(side.get()))
}

const MIDDLE_MIN = 360
const IN_PANE = { canBack: false }

function labelOf(item: SideItem): [string, string, LucideIcon] {
  const l = item.layer
  if (l.name === "files")
    return [
      "Files changed",
      "The files Claude changed in this chat",
      FileDiffIcon,
    ]
  if (l.name === "gitdiff") return [scmTitle(l), scmTip(l), FileDiffIcon]
  if (l.name === "gitcommit")
    return [scmTitle(l), scmTip(l), GitCommitHorizontalIcon]
  if (l.name === "file") return [nameOf(l.path), l.path, FileTextIcon]
  if (l.name === "diff")
    return [nameOf(l.path) + " · changes", "Changes in " + l.path, FileDiffIcon]
  const first = l.spec.items[l.spec.index] ?? l.spec.items[0]
  const name =
    l.spec.title ??
    (first?.kind === "image" ? first.label : first?.path) ??
    "Viewer"
  return [name, name, first?.kind === "image" ? ImageIcon : FileTextIcon]
}

export function SidePane() {
  const items = useSide((s) => s.items)
  const open = useSide((s) => s.open)
  const width = useSide((s) => s.width)
  const current = useSide(focusedSide)
  const any = items.length > 0
  const box = React.useRef<HTMLElement>(null)
  const [shown, setShown] = React.useState(width)
  React.useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const seen = () => setShown(Math.round(el.getBoundingClientRect().width))
    seen()
    const watch = new ResizeObserver(seen)
    watch.observe(el)
    return () => watch.disconnect()
  }, [open, any])
  const strip = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(
      "[data-side][aria-selected=true]"
    )
    const row = strip.current
    if (!el || !row) return
    const at = (el.parentElement ?? el).getBoundingClientRect()
    const edge = row.getBoundingClientRect()
    if (at.left < edge.left) row.scrollLeft -= edge.left - at.left
    else if (at.right > edge.right) row.scrollLeft += at.right - edge.right
  }, [shown, current?.id])

  const filesId = current?.layer.name === "files" && open ? current.id : null
  React.useEffect(() => {
    if (!filesId) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return
      const t = e.target as HTMLElement | null
      const inPane = !!t?.closest?.("section[aria-label='Side pane']")
      if (!inPane && t?.closest?.("input, textarea, [contenteditable=true]"))
        return
      e.preventDefault()
      side.update((s) => closeSide(s, filesId))
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [filesId])

  useRefocus(
    (open ? "open:" : "folded:") + items.length,
    (before, now) =>
      before.split(":")[0] !== now.split(":")[0] ||
      Number(now.split(":")[1]) < Number(before.split(":")[1]),
    () =>
      document.querySelector<HTMLElement>(
        "[data-side][aria-selected=true], button[aria-label^='Show the side pane']"
      ) ?? document.querySelector<HTMLElement>("[data-tab][aria-selected=true]")
  )

  if (!items.length) return null
  if (!open)
    return (
      <div className="flex w-9 shrink-0 flex-col items-center gap-1 border-l bg-muted/40 py-1">
        <IconButton
          label={`Show the side pane (${items.length} open)`}
          onClick={() => side.update((s) => setSideOpen(s, true))}
        >
          <PanelRightOpenIcon />
        </IconButton>
        <span
          aria-hidden
          className="text-[0.625rem] font-semibold text-muted-foreground tabular-nums"
        >
          {items.length}
        </span>
      </div>
    )
  return (
    <>
      <Resizer
        orientation="vertical"
        label="Side pane width"
        size={shown}
        min={SIDE.min}
        max={SIDE.max}
        sign={-1}
        onSize={(px) => side.update((s) => setSideWidth(s, px))}
      />
      <section
        ref={box}
        aria-label="Side pane"
        className="flex min-h-0 min-w-0 shrink-0 flex-col bg-background"
        style={{
          width,
          maxWidth: `calc(100% - ${MIDDLE_MIN}px)`,
          minWidth: SIDE.min,
        }}
      >
        <div className="flex h-9 shrink-0 items-stretch border-b bg-muted/40">
          <div
            ref={strip}
            role="tablist"
            aria-label="Open beside"
            className="flex min-w-0 flex-1 [scrollbar-width:thin] items-stretch overflow-x-auto"
          >
            {items.map((i) => (
              <SideTab key={i.id} item={i} focused={i.id === current?.id} />
            ))}
          </div>
          <div className="flex shrink-0 items-center border-l px-1">
            <IconButton
              label="Hide the side pane"
              onClick={() => side.update((s) => setSideOpen(s, false))}
            >
              <PanelRightCloseIcon />
            </IconButton>
          </div>
        </div>
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {current && (
            <PaneContext.Provider value={IN_PANE}>
              <LayerScreen key={current.id} layer={current.layer} inPane />
            </PaneContext.Provider>
          )}
        </div>
      </section>
    </>
  )
}

function SideTab({ item, focused }: { item: SideItem; focused: boolean }) {
  const [name, tip, Icon] = labelOf(item)
  const close = () => side.update((s) => closeSide(s, item.id))
  return (
    <div
      role="presentation"
      className={cn(
        "group/tab relative flex max-w-48 min-w-24 shrink-0 items-center border-r text-sm",
        focused
          ? "bg-background text-foreground before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary"
          : "text-muted-foreground hover:bg-background/60"
      )}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          close()
        }
      }}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
    >
      <button
        type="button"
        role="tab"
        aria-selected={focused}
        aria-keyshortcuts="Delete"
        tabIndex={focused ? 0 : -1}
        title={tip}
        data-side={item.id}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-1 pl-2.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
        onClick={() => side.update((s) => focusSide(s, item.id))}
        onKeyDown={(e) => tabKeys(e, close)}
      >
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate">{name}</span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        aria-label={`Close ${name}`}
        title="Close (middle click)"
        className={cn(
          "mr-1 flex size-5 shrink-0 items-center justify-center rounded-sm outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50",
          !focused &&
            "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100"
        )}
        onClick={close}
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  )
}
