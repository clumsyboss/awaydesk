import * as React from "react"
import {
  AppWindowIcon,
  BotIcon,
  ClockIcon,
  HourglassIcon,
  type LucideIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  MonitorIcon,
  PlayIcon,
  SettingsIcon,
  SquareTerminalIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"

import { closeTab, desk, focusTab, type Tab } from "@/core/desk"
import { metaOf, shownTitle } from "@/core/chat-meta"
import type { HubState } from "@/core/hub"
import type { View } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"
import { useDesk } from "./use-desk"

const KIND: Record<string, [string, LucideIcon]> = {
  new: ["New chat", MessageSquarePlusIcon],
  settings: ["Settings", SettingsIcon],
  apps: ["Apps", AppWindowIcon],
  accounts: ["Accounts", UsersIcon],
  waiting: ["Waiting", HourglassIcon],
  scheduled: ["Scheduled", ClockIcon],
  agents: ["Agents", BotIcon],
  screen: ["The PC's screen", MonitorIcon],
  scripts: ["Scripts", SquareTerminalIcon],
  run: ["Run", PlayIcon],
}

function titleOf(view: View, s: HubState): string {
  if (view.name === "chat") {
    const chat = s.sessions.find((x) => x.id === view.id)
    return chat ? shownTitle(chat, metaOf(chat, s.chatMeta)) : "Chat"
  }
  if (view.name === "agent") {
    const agent = s.agents.find(
      (a) =>
        a.chatId === view.chatId &&
        (a.id === view.ref || "t:" + a.toolUseId === view.ref)
    )
    return agent?.description || "Agent"
  }
  return KIND[view.name]?.[0] ?? "Tab"
}

export function tabKeys(
  e: React.KeyboardEvent<HTMLElement>,
  close: () => void
) {
  if (e.key === "Delete") {
    e.preventDefault()
    return close()
  }
  const row = e.currentTarget.closest("[role=tablist]")
  const all = [...(row?.querySelectorAll<HTMLElement>("[role=tab]") ?? [])]
  const at = all.indexOf(e.currentTarget)
  const to =
    e.key === "ArrowRight"
      ? (at + 1) % all.length
      : e.key === "ArrowLeft"
        ? (at - 1 + all.length) % all.length
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? all.length - 1
            : -1
  if (at < 0 || to < 0) return
  e.preventDefault()
  all[to].focus()
}

export function useRefocus<T>(
  shape: T,
  closes: (before: T, now: T) => boolean,
  target: () => HTMLElement | null
) {
  const last = React.useRef(shape)
  React.useLayoutEffect(() => {
    const before = last.current
    last.current = shape
    if (before === shape || !closes(before, shape)) return
    const now = document.activeElement
    if (now && now !== document.body && now.isConnected) return
    target()?.focus()
  })
}

export function TabStrip() {
  const tabs = useDesk((s) => s.tabs)
  const focused = useDesk((s) => s.focused)
  useRefocus(
    tabs.length,
    (before, now) => now < before,
    () =>
      document.querySelector<HTMLElement>(
        "[data-tab][aria-selected=true], main[aria-label=Tab] button"
      )
  )
  if (!tabs.length) return null

  return (
    <div
      role="tablist"
      aria-label="Open tabs"
      className="flex h-9 shrink-0 [scrollbar-width:thin] items-stretch overflow-x-auto border-b bg-muted/40"
      onWheel={(e) => {
        if (e.deltaY && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY
      }}
    >
      {tabs.map((t) => (
        <TabButton key={t.id} tab={t} focused={t.id === focused} />
      ))}
    </div>
  )
}

function TabButton({ tab, focused }: { tab: Tab; focused: boolean }) {
  const root = tab.stack[0]
  const name = useHub((s) => titleOf(root, s))
  const Icon =
    root.name === "chat"
      ? MessageSquareIcon
      : root.name === "agent"
        ? BotIcon
        : (KIND[root.name]?.[1] ?? MessageSquareIcon)
  const close = () => desk.update((s) => closeTab(s, tab.id))
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (focused)
      ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [focused])

  return (
    <div
      ref={ref}
      role="presentation"
      data-tab-box={tab.id}
      className={cn(
        "group/tab relative flex max-w-56 min-w-28 shrink-0 items-center border-r text-sm",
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
        title={name}
        data-tab={tab.id}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-1 pl-3 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
        onClick={() => desk.update((s) => focusTab(s, tab.id))}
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
