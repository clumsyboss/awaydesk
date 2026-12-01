import { FolderIcon, UserIcon } from "lucide-react"
import type * as React from "react"

import { filterOptions, type Filters } from "@/core/chat-meta"
import type { Session } from "@/core/types"
import { cn } from "@/lib/utils"

function Chip({
  on,
  icon,
  children,
  onClick,
}: {
  on: boolean
  icon?: React.ReactNode
  children: React.ReactNode
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "press flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap [&_svg]:size-3.5",
        on
          ? "border-primary bg-primary text-primary-foreground"
          : "bg-card text-foreground active:bg-muted"
      )}
    >
      {icon}
      {children}
    </button>
  )
}

export function ListFilters({
  sessions,
  filters,
  onChange,
}: {
  sessions: Session[]
  filters: Filters
  onChange: (f: Filters) => void
}) {
  const { accounts, folders } = filterOptions(sessions)
  const showAccounts = accounts.length > 1 || !!filters.account
  const showFolders = folders.length > 1 || !!filters.folder
  if (!showAccounts && !showFolders) return null
  return (
    <div
      className="-mx-3 flex [scrollbar-width:none] gap-2 overflow-x-auto px-3 pb-1 [&::-webkit-scrollbar]:hidden"
      role="group"
      aria-label="Filter chats"
    >
      <Chip
        on={!filters.account && !filters.folder}
        onClick={() => onChange({ account: null, folder: null })}
      >
        All
      </Chip>
      {showAccounts &&
        accounts.map((a) => (
          <Chip
            key={"a" + a}
            icon={<UserIcon aria-hidden />}
            on={filters.account === a}
            onClick={() =>
              onChange({
                ...filters,
                account: filters.account === a ? null : a,
              })
            }
          >
            {a}
          </Chip>
        ))}
      {showFolders &&
        folders.map((f) => (
          <Chip
            key={"f" + f}
            icon={<FolderIcon aria-hidden />}
            on={filters.folder === f}
            onClick={() =>
              onChange({ ...filters, folder: filters.folder === f ? null : f })
            }
          >
            {f}
          </Chip>
        ))}
    </div>
  )
}
