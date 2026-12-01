import type * as React from "react"
import {
  AppWindowIcon,
  BotIcon,
  FilesIcon,
  GitBranchIcon,
  HourglassIcon,
  MessagesSquareIcon,
  SearchIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  desk,
  kindOf,
  toggleActivity,
  type Activity as Showing,
} from "@/core/desk"
import { navigation, type View } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"
import { useDesk } from "./use-desk"

export function ActivityBar({ view }: { view: View }) {
  const sidebarOpen = useDesk((s) => s.sidebarOpen)
  const activity = useDesk((s) => s.activity)
  const showing = (a: Showing) => sidebarOpen && activity === a
  const toggle = (a: Showing) => () => desk.update((s) => toggleActivity(s, a))
  const tab = kindOf(view)
  const needYou = useHub(
    (s) => s.sessions.filter((x) => x.status === "waiting" && !x.closed).length
  )
  const held = useHub((s) => s.waiting?.length ?? 0)
  const open = (v: View) => () => navigation.goFromShell(v)

  return (
    <nav
      aria-label="Activities"
      className="flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-sidebar py-2"
    >
      <Activity
        label={showing("chats") ? "Hide the chats" : "Chats"}
        tip={needYou ? `Chats · ${needYou} need you` : "Chats"}
        active={showing("chats")}
        count={needYou}
        onClick={toggle("chats")}
      >
        <MessagesSquareIcon />
      </Activity>
      <Activity
        label={showing("files") ? "Hide the files" : "Files"}
        tip="Files of the chat showing"
        active={showing("files")}
        onClick={toggle("files")}
      >
        <FilesIcon />
      </Activity>
      <Activity
        label={showing("changes") ? "Hide source control" : "Source control"}
        tip="Source control: the git changes and history of the chat's folder"
        active={showing("changes")}
        onClick={toggle("changes")}
      >
        <GitBranchIcon />
      </Activity>
      <Activity
        label={showing("search") ? "Hide the search" : "Search"}
        tip="Search inside the chats"
        active={showing("search")}
        onClick={toggle("search")}
      >
        <SearchIcon />
      </Activity>
      {held > 0 && (
        <Activity
          label={`Waiting chats: ${held}`}
          tip={`Waiting for a limit to reset · ${held}`}
          active={tab === "waiting"}
          count={held}
          onClick={open({ name: "waiting" })}
        >
          <HourglassIcon />
        </Activity>
      )}
      <Activity
        label="Agents"
        tip="Agents"
        active={tab === "agents"}
        onClick={open({ name: "agents" })}
      >
        <BotIcon />
      </Activity>
      <Activity
        label="Apps"
        tip="Apps on the PC"
        active={tab === "apps"}
        onClick={open({ name: "apps" })}
      >
        <AppWindowIcon />
      </Activity>
      <div className="flex-1" />
      <Activity
        label="Accounts"
        tip="Accounts"
        active={tab === "accounts"}
        onClick={open({ name: "accounts" })}
      >
        <UsersIcon />
      </Activity>
      <Activity
        label="Settings"
        tip="Settings"
        active={tab === "settings"}
        onClick={open({ name: "settings" })}
      >
        <SettingsIcon />
      </Activity>
    </nav>
  )
}

function Activity({
  label,
  tip,
  active,
  count = 0,
  onClick,
  children,
}: {
  label: string
  tip: string
  active: boolean
  count?: number
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-pressed={active}
            data-activity={tip}
            onClick={onClick}
            className={cn(
              "relative flex size-10 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-5",
              active &&
                "text-foreground before:absolute before:inset-y-2 before:-left-1 before:w-0.5 before:rounded-full before:bg-primary"
            )}
          />
        }
      >
        {children}
        {count > 0 && (
          <span
            key={count}
            aria-hidden
            className="appear absolute top-0.5 right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[0.625rem] leading-none font-semibold text-white tabular-nums"
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent side="right">{tip}</TooltipContent>
    </Tooltip>
  )
}
