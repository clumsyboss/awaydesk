import * as React from "react"

import { HourglassIcon } from "lucide-react"

import { AgentsButton } from "@/components/agents/agents-button"
import { ScheduledButton } from "@/components/schedule/scheduled-button"
import { Screen, ScreenHeader } from "@/components/screen"
import { useLingering } from "@/components/use-lingering"
import { MessageScrollerProvider } from "@/components/ui/message-scroller"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { metaOf, shownTitle } from "@/core/chat-meta"
import { dotted, folderName, STATUS_LABEL } from "@/core/format"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { isWaitingFor, waitingLine } from "@/core/waiting"
import { useHub } from "@/core/use-hub"
import { useOverlay } from "@/core/use-hub"
import { ChatMenu } from "./chat-menu"
import { ChatSearch } from "./chat-search"
import { Composer } from "./composer"
import { PinNote } from "./pin-menu"
import { Conversation } from "./conversation"
import { FilesButton, FilesScreen } from "./files-screen"
import { PrintView } from "./print-view"
import { stopReading } from "./read-aloud"
import { ActiveHitContext } from "./search-context"

export function ChatScreen({ id }: { id: string }) {
  const session = useHub((s) => s.sessions.find((x) => x.id === id))
  const ready = useHub((s) => s.ready)
  const overlay = useOverlay()
  const filesLayer = useLingering(
    overlay?.name === "files" && overlay.chatId === id ? [overlay] : [],
    () => "files"
  )
  const meta = useHub((s) =>
    session ? metaOf(session, s.chatMeta) : undefined
  )
  const events = useHub((s) => s.chat?.events)
  const [searching, setSearching] = React.useState(false)
  const [hit, setHit] = React.useState<string | null>(null)
  const [printing, setPrinting] = React.useState<{
    markdown: string | null
  } | null>(null)
  const donePrinting = React.useCallback(() => setPrinting(null), [])

  React.useEffect(() => {
    hub.open(id)
    return () => {
      hub.close()
      stopReading()
    }
  }, [id])

  const movedTo = useHub((s) =>
    s.ready && !s.sessions.some((x) => x.id === id) ? hub.movedTo(id) : null
  )
  React.useEffect(() => {
    if (movedTo)
      navigation.go({ name: "chat", id: movedTo }, { replace: true })
  }, [movedTo])

  if (ready && !session && !movedTo) {
    return (
      <Screen>
        <ScreenHeader title="Chat" back />
        <Empty>
          <EmptyHeader>
            <EmptyTitle>This chat isn't here any more</EmptyTitle>
            <EmptyDescription>
              It may have been closed for longer than two weeks, or removed.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Screen>
    )
  }

  const subtitle = session
    ? dotted([
        session.note || STATUS_LABEL[session.status],
        session.source,
        session.account,
        session.readonly ? null : session.model || "default model",
        folderName(session.cwd),
      ])
    : undefined

  return (
    <Screen>
      <ScreenHeader
        title={session ? shownTitle(session, meta) : "Chat"}
        subtitle={subtitle}
        back
        actions={
          <>
            <ScheduledButton chatId={id} />
            <FilesButton chatId={id} />
            <AgentsButton chatId={id} />
            {session && (
              <ChatMenu
                session={session}
                onPrint={(markdown) => setPrinting({ markdown })}
                onSearch={() => setSearching(true)}
              />
            )}
          </>
        }
      />
      {session && isWaitingFor(session.waiting) && (
        <button
          type="button"
          className="flex shrink-0 items-center gap-2 border-b bg-amber-500/10 px-4 py-2 text-left text-xs text-amber-800 dark:text-amber-300"
          onClick={() => navigation.go({ name: "waiting" })}
        >
          <HourglassIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {waitingLine(session.waiting)}
          </span>
          <span className="shrink-0 underline-offset-2">Details</span>
        </button>
      )}
      <PinNote chatId={id} />
      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        {searching && (
          <ChatSearch
            chatId={id}
            events={events ?? []}
            onActive={setHit}
            onClose={() => setSearching(false)}
          />
        )}
        <ActiveHitContext.Provider value={hit}>
          <Conversation chatId={id} status={session?.status} />
        </ActiveHitContext.Provider>
        {session && <Composer session={session} />}
      </MessageScrollerProvider>
      {printing && session && (
        <PrintView
          title={shownTitle(session, meta)}
          subtitle={subtitle ?? ""}
          events={events ?? []}
          markdown={printing.markdown}
          onDone={donePrinting}
        />
      )}
      {filesLayer.map(({ item, key, leaving }) => (
        <FilesScreen key={key} chatId={id} file={item.file} leaving={leaving} />
      ))}
    </Screen>
  )
}
