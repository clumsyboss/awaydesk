import { BotIcon, HourglassIcon, StarIcon } from "lucide-react"

import { ScheduleBadge } from "@/components/schedule/schedule-badge"

import { Badge } from "@/components/ui/badge"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { dotted, folderName, STATUS_LABEL, timeAgo } from "@/core/format"
import { runningCount } from "@/core/agents"
import { isBusy } from "@/core/chats"
import { metaOf, shownTitle } from "@/core/chat-meta"
import { navigation } from "@/core/navigation"
import type { Session } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { isWaitingFor, waitingLine } from "@/core/waiting"
import { cn } from "@/lib/utils"
import { ChatRowMenu } from "./chat-row-menu"

export function ChatRow({
  session: s,
  compact = false,
  current = false,
  arrive = false,
}: {
  session: Session
  compact?: boolean
  current?: boolean
  arrive?: boolean
}) {
  const agents = useHub((state) => runningCount(state.agents, s.id))
  const meta = useHub((state) => metaOf(s, state.chatMeta))
  const where = dotted([
    s.closed ? null : s.source,
    s.pinned ? `${s.pinned.label} (pinned)` : s.account,
    folderName(s.cwd),
    timeAgo(s.updatedAt),
  ])

  return (
    <Item
      variant="outline"
      size={compact ? "xs" : "default"}
      className={cn(
        "relative bg-card",
        arrive && "arrive",
        compact && "gap-1.5 px-2 py-1",
        current && "border-primary/50 bg-muted"
      )}
      data-current={current || undefined}
      render={<div />}
    >
      <button
        type="button"
        aria-label={`Open ${shownTitle(s, meta)}`}
        aria-current={current || undefined}
        className="absolute inset-0 rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => navigation.go({ name: "chat", id: s.id })}
      />
      <ItemContent className="pointer-events-none min-w-0">
        <ItemTitle className="w-full">
          {meta?.favourite && (
            <StarIcon
              aria-label="Favourite"
              className="size-3.5 shrink-0 fill-amber-400 text-amber-500"
            />
          )}
          <span className="min-w-0 truncate">{shownTitle(s, meta)}</span>
        </ItemTitle>
        <ItemDescription className="truncate">{where}</ItemDescription>
        {isWaitingFor(s.waiting) && (
          <ItemDescription className="flex items-start gap-1 text-amber-700 dark:text-amber-400">
            <HourglassIcon className="mt-[3px] size-3 shrink-0" />
            <span className="line-clamp-2 min-w-0">
              {waitingLine(s.waiting).replace(/ ([ap]m)$/, " $1")}
            </span>
          </ItemDescription>
        )}
        {s.note && (
          <ItemDescription className="truncate text-amber-700 dark:text-amber-400">
            {s.note}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions className="pointer-events-none">
        <ScheduleBadge chatId={s.id} />
        {agents > 0 && (
          <Badge
            variant="outline"
            className="tabular-nums"
            aria-label={`${agents} agents at work`}
          >
            <BotIcon data-icon="inline-start" />
            {agents}
          </Badge>
        )}
        <StatusBadge session={s} />
        <span className="pointer-events-auto relative -mr-1.5">
          <ChatRowMenu session={s} />
        </span>
      </ItemActions>
    </Item>
  )
}

function StatusBadge({ session: s }: { session: Session }) {
  if (s.status === "waiting")
    return (
      <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300">
        {STATUS_LABEL.waiting}
      </Badge>
    )
  if (isBusy(s))
    return (
      <Badge variant="secondary">
        <Spinner data-icon="inline-start" />
        {STATUS_LABEL[s.status]}
      </Badge>
    )
  if (s.status === "failed")
    return <Badge variant="destructive">{STATUS_LABEL.failed}</Badge>
  return (
    <Badge variant="outline" className="text-muted-foreground">
      {STATUS_LABEL[s.status] ?? s.status}
    </Badge>
  )
}
