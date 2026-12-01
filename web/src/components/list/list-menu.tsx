import {
  ArchiveIcon,
  EllipsisVerticalIcon,
  GlobeIcon,
  HourglassIcon,
  ListTodoIcon,
  MonitorIcon,
  SettingsIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { navigation, type View } from "@/core/navigation"
import { pendingCount } from "@/core/schedules"
import { useHub } from "@/core/use-hub"

function Count({ n }: { n: number }) {
  if (!n) return null
  return (
    <span className="ml-auto text-xs text-muted-foreground tabular-nums">
      {n}
    </span>
  )
}

export function ListMenu({
  archived,
  onArchived,
  open = (view) => navigation.go(view),
}: {
  archived: number
  onArchived: () => void
  open?: (view: View) => void
}) {
  const waiting = useHub((s) => s.waiting?.length ?? 0)
  const scheduled = useHub((s) => pendingCount(s.schedules))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon" aria-label="Menu">
            <EllipsisVerticalIcon />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuItem onClick={() => open({ name: "apps" })}>
          <GlobeIcon />
          Running on this PC
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => open({ name: "screen" })}>
          <MonitorIcon />
          Screen glance
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => open({ name: "waiting" })}>
          <HourglassIcon />
          Waiting chats
          <Count n={waiting} />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => open({ name: "scheduled" })}>
          <ListTodoIcon />
          Scheduled messages
          <Count n={scheduled} />
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!archived} onClick={onArchived}>
          <ArchiveIcon />
          {archived ? "Archived chats" : "Archived chats (none)"}
          <Count n={archived} />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => open({ name: "settings" })}>
          <SettingsIcon />
          Settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
