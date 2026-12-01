import { ClockIcon, HourglassIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Screen, ScreenBody, ScreenHeader } from "@/components/screen"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import type { WaitingChat } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { useNow } from "@/core/use-now"
import {
  bySoonest,
  continuesText,
  countdown,
  resetClock,
  countdownLabel,
} from "@/core/waiting"

export function WaitingScreen() {
  const waiting = useHub((s) => s.waiting)
  const ready = useHub((s) => s.ready)
  const list = (waiting ?? []).slice().sort(bySoonest)

  return (
    <Screen>
      <ScreenHeader
        title="Waiting chats"
        subtitle={
          list.length
            ? `${list.length} will continue after a limit resets`
            : undefined
        }
        back
      />
      <ScreenBody className="gap-3">
        {list.map((w) => (
          <WaitingCard key={w.id} chat={w} />
        ))}
        {ready && waiting === null && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HourglassIcon />
              </EmptyMedia>
              <EmptyTitle>Needs the latest Switcher</EmptyTitle>
              <EmptyDescription>
                The Switcher installed in VS Code is too old to say which chats
                are waiting for a limit. Update it, and they show here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {ready && waiting !== null && list.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HourglassIcon />
              </EmptyMedia>
              <EmptyTitle>No chats are waiting</EmptyTitle>
              <EmptyDescription>
                When a chat stops at a usage limit and auto-continue waits for
                it to reset, the chat shows here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {list.length > 0 && (
          <p className="px-1 text-xs text-muted-foreground">
            Auto-continue is the Switcher's setting for what happens when a chat
            hits its limit. It sends the chat one note a minute after the reset,
            and the chat carries on by itself.
          </p>
        )}
      </ScreenBody>
    </Screen>
  )
}

function WaitingCard({ chat: w }: { chat: WaitingChat }) {
  const confirm = useConfirm()
  const connected = useHub((s) => s.connected)
  const now = useNow()
  const over = w.resetAt <= now

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card px-3 py-3">
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="line-clamp-2 text-sm font-medium break-words">
          {w.title}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {w.account && <Badge variant="secondary">{w.account}</Badge>}
          <Badge variant="outline" className="text-muted-foreground">
            {w.waitsFor}
          </Badge>
          {w.pinned && (
            <Badge variant="outline" className="text-muted-foreground">
              Pinned
            </Badge>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3 rounded-lg bg-muted/60 px-3 py-2">
        <ClockIcon className="size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-xs text-muted-foreground">
            {countdownLabel(w, over)}
          </span>
          {!over && (
            <span
              className="font-heading text-lg leading-tight font-semibold tabular-nums"
              aria-label={`${w.to ? `${w.to} has room` : "Resets"} in ${countdown(w.resetAt, now)}`}
            >
              {countdown(w.resetAt, now)}
            </span>
          )}
        </div>
        <span className="shrink-0 text-sm font-medium tabular-nums">
          {resetClock(w.resetAt, now)}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {continuesText(w, now)}.
        {w.to && ` ${w.to} is the first account with room again.`}
      </p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          className="flex-1"
          onClick={() => navigation.go({ name: "chat", id: w.chat })}
        >
          Open chat
        </Button>
        <Button
          variant="outline"
          className="flex-1 text-destructive hover:text-destructive"
          disabled={!connected}
          onClick={async () => {
            if (await confirm(confirmations.stopWaiting(w))) hub.stopWaiting(w.id)
          }}
        >
          Stop waiting
        </Button>
      </div>
    </div>
  )
}
