import type * as React from "react"
import {
  ClockIcon,
  HourglassIcon,
  MonitorIcon,
  PanelBottomIcon,
  UserIcon,
} from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Switch } from "@/components/ui/switch"
import { confirmations } from "@/core/confirmations"
import { desk, setPanelOpen } from "@/core/desk"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { pendingCount } from "@/core/schedules"
import type { Limit } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"
import { useDesk } from "./use-desk"

export function StatusLine() {
  const connected = useHub((s) => s.connected)
  const pcName = useHub((s) => s.pcName)
  const live = useHub((s) => s.overview?.accounts.find((a) => a.live) ?? null)
  const held = useHub((s) => s.waiting?.length ?? 0)
  const scheduled = useHub((s) => pendingCount(s.schedules))
  const panelOpen = useDesk((s) => s.panelOpen)

  return (
    <footer
      aria-label="Status"
      className="flex h-7 shrink-0 items-center gap-1 overflow-hidden border-t bg-sidebar px-1.5 text-xs text-muted-foreground"
    >
      <span
        role="status"
        className="flex items-center gap-1.5 px-1.5"
        title={
          connected ? "Connected to the PC" : "Not connected: reconnecting"
        }
      >
        <span
          className={cn(
            "size-2 shrink-0 rounded-full transition-colors duration-(--motion-base)",
            connected ? "bg-emerald-500" : "animate-pulse bg-destructive"
          )}
        />
        {connected ? "Connected" : "Reconnecting…"}
      </span>
      {pcName && (
        <Item title="This PC">
          <MonitorIcon />
          <span className="max-w-40 truncate">{pcName}</span>
        </Item>
      )}
      {live && (
        <Bit
          label={`Accounts. Live: ${live.label}`}
          onClick={() => navigation.goFromShell({ name: "accounts" })}
        >
          <UserIcon />
          <span className="max-w-40 truncate text-foreground">
            {live.label}
          </span>
          {!live.noSession && <Use name="5h" limit={live.session} />}
          <Use name="week" limit={live.weekly} />
        </Bit>
      )}
      <span className="flex-1" />
      {held > 0 && (
        <Bit
          label={`Waiting chats: ${held}`}
          onClick={() => navigation.goFromShell({ name: "waiting" })}
        >
          <HourglassIcon />
          <span className="tabular-nums">{held} waiting</span>
        </Bit>
      )}
      {scheduled > 0 && (
        <Bit
          label={`Scheduled messages: ${scheduled} waiting`}
          onClick={() => navigation.goFromShell({ name: "scheduled" })}
        >
          <ClockIcon />
          <span className="tabular-nums">{scheduled} scheduled</span>
        </Bit>
      )}
      <Away />
      <Bit
        label={panelOpen ? "Hide the panel" : "Show the panel"}
        pressed={panelOpen}
        onClick={() => desk.update((s) => setPanelOpen(s, !s.panelOpen))}
      >
        <PanelBottomIcon />
      </Bit>
    </footer>
  )
}

function Item({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <span
      title={title}
      className="flex min-w-0 items-center gap-1 px-1.5 [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {children}
    </span>
  )
}

function Bit({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string
  pressed?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
      className="flex h-6 min-w-0 items-center gap-1 rounded-sm px-1.5 outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {children}
    </button>
  )
}

function Use({ name, limit }: { name: string; limit: Limit | null }) {
  if (!limit) return null
  const p = limit.percent
  return (
    <span
      data-use={name}
      className={cn(
        "tabular-nums",
        p >= 95
          ? "text-destructive"
          : p >= 80
            ? "text-amber-600 dark:text-amber-400"
            : undefined
      )}
    >
      {name} {p}%
    </span>
  )
}

function Away() {
  const away = useHub((s) => s.away)
  const connected = useHub((s) => s.connected)
  const confirm = useConfirm()
  const toggle = async (on: boolean) => {
    if (await confirm(confirmations.away(on))) hub.setAway(on)
  }
  return (
    <label
      className="flex h-6 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 hover:bg-sidebar-accent"
      title={
        away
          ? "Claude's questions come here instead of VS Code."
          : "Claude's questions show in VS Code. Turn on to answer them here."
      }
    >
      <span className={cn(away && "font-medium text-foreground")}>Away</span>
      <Switch
        size="sm"
        checked={away}
        disabled={!connected}
        aria-label="I'm away"
        onCheckedChange={toggle}
      />
    </label>
  )
}
