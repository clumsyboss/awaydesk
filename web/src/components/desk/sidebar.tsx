import type * as React from "react"
import { PanelLeftCloseIcon, PlusIcon } from "lucide-react"

import { ChatList, useChatList } from "@/components/list/chat-list"
import { ListMenu } from "@/components/list/list-menu"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { desk, setSidebarOpen } from "@/core/desk"
import { navigation, type View } from "@/core/navigation"

export function ChatsSidebar({ view }: { view: View }) {
  const list = useChatList()
  const current = view.name === "chat" ? view.id : undefined

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-1 border-b px-2">
        <h2 className="flex-1 truncate pl-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Chats
        </h2>
        <IconButton
          label="New chat"
          onClick={() => navigation.goFromShell({ name: "new" })}
        >
          <PlusIcon />
        </IconButton>
        <ListMenu
          archived={list.view.archived.length}
          onArchived={list.showArchived}
          open={(v) => navigation.goFromShell(v)}
        />
        <IconButton
          label="Hide the chats"
          onClick={() => desk.update((s) => setSidebarOpen(s, false))}
        >
          <PanelLeftCloseIcon />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-3 p-2">
          <ChatList list={list} compact current={current} />
        </div>
      </div>
    </>
  )
}

export function IconButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
