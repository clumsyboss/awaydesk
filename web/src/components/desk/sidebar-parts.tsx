import * as React from "react"
import { FolderIcon, PanelLeftCloseIcon } from "lucide-react"

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { desk, setSidebarOpen } from "@/core/desk"
import { useHub } from "@/core/use-hub"
import { IconButton } from "./sidebar"

export function Head({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle?: string
  children?: React.ReactNode
}) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b px-2">
      <div className="flex min-w-0 flex-1 items-baseline gap-2 pl-1">
        <h2 className="shrink-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </h2>
        {subtitle && (
          <span className="truncate text-xs text-muted-foreground">
            {subtitle}
          </span>
        )}
      </div>
      {children}
      <IconButton
        label={"Hide the " + title.toLowerCase()}
        onClick={() => desk.update((s) => setSidebarOpen(s, false))}
      >
        <PanelLeftCloseIcon />
      </IconButton>
    </div>
  )
}

export function NoChat({ what }: { what: string }) {
  return (
    <Empty className="flex-1 p-4">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FolderIcon />
        </EmptyMedia>
        <EmptyTitle>No chat open</EmptyTitle>
        <EmptyDescription>Open a chat to see {what} here.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

export function useFolder(chatId: string) {
  return useHub((s) => s.sessions.find((x) => x.id === chatId)?.cwd)
}
