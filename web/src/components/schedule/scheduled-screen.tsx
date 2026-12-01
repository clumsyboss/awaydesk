import * as React from "react"
import { ClockIcon, PaperclipIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Screen, ScreenBody, ScreenHeader, Section } from "@/components/screen"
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
import { folderName, titleOf } from "@/core/format"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import {
  forChat,
  inOrder,
  pendingCount,
  nameIsShared,
  scheduleLine,
  statusWords,
} from "@/core/schedules"
import type { Schedule } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { attachmentsLabel } from "@/core/uploads"
import { cn } from "@/lib/utils"
import { SendLaterSheet } from "./send-later-sheet"

export function ScheduledScreen({ chatId }: { chatId?: string }) {
  const all = useHub((s) => s.schedules)
  const ready = useHub((s) => s.ready)
  const list = chatId ? forChat(all, chatId) : all
  const { pending, done } = inOrder(list)
  const n = pendingCount(list)

  return (
    <Screen>
      <ScreenHeader
        title="Scheduled messages"
        subtitle={
          n
            ? `${n} waiting to be sent`
            : list.length
              ? "Nothing waiting"
              : undefined
        }
        back
      />
      <ScreenBody className="gap-5">
        {pending.length > 0 && (
          <Section title={`Waiting · ${pending.length}`}>
            <div className="flex flex-col gap-3">
              {pending.map((s) => (
                <ScheduleCard key={s.id} item={s} />
              ))}
            </div>
          </Section>
        )}
        {done.length > 0 && (
          <Section title={`Done · ${done.length}`}>
            <div className="flex flex-col gap-3">
              {done.map((s) => (
                <ScheduleCard key={s.id} item={s} />
              ))}
            </div>
          </Section>
        )}
        {ready && list.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ClockIcon />
              </EmptyMedia>
              <EmptyTitle>No scheduled messages</EmptyTitle>
              <EmptyDescription>
                In a chat, tap the clock next to Send to leave a message for
                later. The hub on the PC sends it at the time you pick.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {list.length > 0 && (
          <p className="px-1 text-xs text-muted-foreground">
            The hub on the PC sends each message at its time, as a message from
            your phone. A busy chat is waited for, up to 2 hours. If the hub was
            off or the PC asleep at the time, a message less than 30 minutes
            late still goes; later than that it shows as missed and is never
            sent. A message for a chat the hub runs can't go if the hub
            restarts first: resume the chat before its time. A copy made with
            “Continue here” doesn't take over the original's messages.
          </p>
        )}
      </ScreenBody>
    </Screen>
  )
}

function ScheduleCard({ item: s }: { item: Schedule }) {
  const confirm = useConfirm()
  const connected = useHub((x) => x.connected)
  const session = useHub((x) => x.sessions.find((c) => c.id === s.chat) ?? null)
  const shared = useHub(
    (x) =>
      nameIsShared(
        s.title,
        [
          ...x.sessions.map((c) => ({ title: titleOf(c), key: c.id })),
          ...x.schedules.map((o) => ({ title: o.title, key: o.chat })),
        ],
        s.chat
      ) && !!s.folder
  )
  const [editing, setEditing] = React.useState(false)
  const waiting = s.status === "waiting"
  const files = attachmentsLabel(s.attachments)

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card px-3 py-3">
      <div className="flex items-start gap-2">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="line-clamp-2 text-sm font-medium break-words">
            {s.title}
          </span>
          {shared && s.folder && (
            <span className="truncate text-xs text-muted-foreground">
              in {folderName(s.folder)}
              {s.source ? ` · ${s.source}` : ""}
            </span>
          )}
        </span>
        <StatusBadge item={s} />
      </div>
      <div className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2">
        <ClockIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 text-sm tabular-nums">
          {scheduleLine(s)}
        </span>
      </div>
      <p className="line-clamp-4 text-sm break-words whitespace-pre-wrap text-foreground/90">
        {s.text || "(only what is attached)"}
      </p>
      {files && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <PaperclipIcon className="size-3" />
          {files} attached
        </p>
      )}
      {s.why && (
        <p
          className={cn(
            "rounded-lg px-3 py-2 text-xs",
            s.status === "failed" && !s.maybe
              ? "bg-destructive/10 text-destructive"
              : "bg-amber-500/10 text-amber-800 dark:text-amber-300"
          )}
        >
          {s.why}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          variant="outline"
          className="flex-1"
          onClick={() => navigation.go({ name: "chat", id: s.chat })}
        >
          Open chat
        </Button>
        {waiting ? (
          <>
            <Button
              variant="outline"
              className="flex-1"
              disabled={!connected}
              onClick={() => setEditing(true)}
            >
              Change
            </Button>
            <Button
              variant="outline"
              className="flex-1 text-destructive hover:text-destructive"
              disabled={!connected}
              onClick={async () => {
                if (await confirm(confirmations.cancelSchedule(s)))
                  hub.cancelSchedule(s.id)
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          s.status !== "sending" && (
            <Button
              variant="outline"
              className="flex-1"
              disabled={!connected}
              onClick={async () => {
                if (await confirm(confirmations.clearSchedule(s)))
                  hub.cancelSchedule(s.id)
              }}
            >
              Remove
            </Button>
          )
        )}
      </div>
      {editing && (
        <SendLaterSheet
          session={session}
          editing={s}
          open
          onOpenChange={setEditing}
        />
      )}
    </div>
  )
}

function StatusBadge({ item: s }: { item: Schedule }) {
  const words = statusWords(s)
  if (s.status === "failed" && s.maybe)
    return (
      <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300">
        {words}
      </Badge>
    )
  if (s.status === "failed") return <Badge variant="destructive">{words}</Badge>
  if (s.status === "missed")
    return (
      <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300">
        {words}
      </Badge>
    )
  if (s.status === "sent")
    return (
      <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
        {words}
      </Badge>
    )
  return <Badge variant="secondary">{words}</Badge>
}
