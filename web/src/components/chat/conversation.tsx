import * as React from "react"
import { CircleAlertIcon, InfoIcon } from "lucide-react"

import { ActiveHitContext } from "./search-context"
import { ReplyActions } from "./reply-actions"
import { SentAttachments } from "@/components/attachments/sent-attachments"
import { Foldable, isLong } from "@/components/fold"
import { Markdown } from "@/components/markdown"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import { Message, MessageContent, MessageFooter } from "@/components/ui/message"
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { Button } from "@/components/ui/button"
import { activityOf, isBusy, settledQuestions, toolResults } from "@/core/chats"
import { hub } from "@/core/hub"
import { rowKey, type Paging } from "@/core/paging"
import { messageImageUrl, urlsOf } from "@/core/images"
import { foldsReply } from "@/core/reading"
import { todosOf } from "@/core/todos"
import type { Agent, Attachment, ChatEvent, Status } from "@/core/types"
import { useHub } from "@/core/use-hub"
import type { OpenChat } from "@/core/hub"
import { usePane } from "@/components/desk/pane"
import { cn } from "@/lib/utils"
import { ActivityLine } from "./activity-line"
import { JumpButtons } from "./jump-buttons"
import { Thumbnails } from "./thumbnails"
import { TodoCard } from "./todo-card"
import { PermissionCard } from "./permission-card"
import { QuestionCard } from "./question-card"
import { Steps, type Step } from "./steps"

type Row =
  | {
      type: "user"
      key: string
      text: string
      fromPhone: boolean
      attachments: Attachment[]
      images: number
      msg?: string
    }
  | { type: "assistant"; key: string; text: string }
  | { type: "steps"; key: string; steps: Step[] }
  | { type: "note"; key: string; text: string; bad: boolean }
  | { type: "done"; key: string; ok: boolean; text: string }
  | { type: "error"; key: string; text: string }
  | {
      type: "permission"
      key: string
      event: Extract<ChatEvent, { kind: "permission" }>
    }
  | {
      type: "questions"
      key: string
      event: Extract<ChatEvent, { kind: "questions" }>
    }

function rowsOf(events: ChatEvent[], paging?: Paging): Row[] {
  const rows: Row[] = []
  events.forEach((e, i) => {
    const key = rowKey(i, paging)
    if (e.kind === "thinking" || e.kind === "tool") {
      const step: Step =
        e.kind === "thinking"
          ? { type: "thinking", text: e.text }
          : { type: "tool", id: e.id, name: e.name, text: e.text, event: e }
      const last = rows.at(-1)
      if (last?.type === "steps") last.steps.push(step)
      else rows.push({ type: "steps", key, steps: [step] })
    } else if (e.kind === "user")
      rows.push({
        type: "user",
        key,
        text: e.text,
        fromPhone: e.via === "phone",
        attachments: e.attachments ?? [],
        images: e.images ?? 0,
        msg: e.msg,
      })
    else if (e.kind === "assistant")
      rows.push({ type: "assistant", key, text: e.text })
    else if (e.kind === "line")
      rows.push({ type: "note", key, text: e.text, bad: !!e.bad })
    else if (e.kind === "done")
      rows.push({
        type: "done",
        key,
        ok: e.ok,
        text: e.ok
          ? "Done" + (e.ms ? ` · ${Math.round(e.ms / 1000)}s` : "")
          : "Stopped: " + (e.text || ""),
      })
    else if (e.kind === "error") rows.push({ type: "error", key, text: e.text })
    else if (e.kind === "permission")
      rows.push({ type: "permission", key, event: e })
    else if (e.kind === "questions")
      rows.push({ type: "questions", key, event: e })
  })
  return rows
}

const NO_EVENTS: ChatEvent[] = []

function agentsOf(agents: Agent[], chatId: string) {
  return new Map(
    agents
      .filter((a) => a.chatId === chatId && a.toolUseId)
      .map((a) => [a.toolUseId as string, a])
  )
}

export function Conversation({
  chatId,
  status,
}: {
  chatId: string
  status?: Status
}) {
  const open = useHub((s) => s.chat)
  const chat =
    open && (open.id === chatId || open.id.startsWith("a:" + chatId + "/"))
      ? open
      : null
  const allAgents = useHub((s) => s.agents)
  const events = chat?.events ?? NO_EVENTS
  const live = chat?.live ?? ""
  const activeHit = React.useContext(ActiveHitContext)
  const paging = chat?.paging
  const rows = React.useMemo(() => rowsOf(events, paging), [events, paging])
  const results = React.useMemo(() => toolResults(events), [events])
  const settled = React.useMemo(() => settledQuestions(events), [events])
  const older = chat?.tasks
  const todos = React.useMemo(
    () => todosOf(events, results, older),
    [events, results, older]
  )
  const loaded = chat?.loaded ?? 0
  const lastUser = rows.findLast((r) => r.type === "user")?.key ?? null
  const [opened, setOpened] = React.useState<{
    id: string
    last: number
  } | null>(null)
  if (chat && chat.loaded !== undefined && opened?.id !== chat.id)
    setOpened({ id: chat.id, last: Number(rows.at(-1)?.key ?? -1) })
  const arrives = (key: string) => !!opened && Number(key) > opened.last
  const box = React.useRef<HTMLDivElement>(null)
  const card = React.useRef<HTMLDivElement>(null)
  useHoldPlace(box, card)
  useEarlierPages(box, chat?.id ?? null, paging?.earlier ?? 0)
  useTabPlace(box, chat)
  const agents = React.useMemo(
    () => agentsOf(allAgents, chatId),
    [allAgents, chatId]
  )
  const running = !!status && isBusy({ status })
  const activity = activityOf(status, events, live)

  return (
    <div ref={box} className="relative flex min-h-0 flex-1 flex-col">
      <div ref={card} className="flow-root shrink-0">
        <TodoCard list={todos} />
      </div>
      <div className="relative min-h-0 flex-1">
        <MessageScroller className="overflow-visible">
          <MessageScrollerViewport>
            <MessageScrollerContent className="mx-auto w-full max-w-2xl gap-4 px-3 pt-4 pb-8">
              {chat?.missing && (
                <MessageScrollerItem messageId="missing">
                  <Note text="This chat's conversation couldn't be found yet." />
                </MessageScrollerItem>
              )}
              {paging?.more && (
                <MessageScrollerItem messageId="earlier">
                  <div className="flex justify-center">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground"
                      disabled={paging.loading}
                      onClick={() => hub.loadEarlier()}
                    >
                      {paging.loading
                        ? "Loading earlier messages…"
                        : "Load earlier messages"}
                    </Button>
                  </div>
                </MessageScrollerItem>
              )}
              {rows.map((row) => (
                <MessageScrollerItem
                  key={row.key}
                  messageId={row.key}
                  data-hit={activeHit === row.key || undefined}
                  className={cn(
                    arrives(row.key) && "arrive",
                    "data-hit:rounded-2xl data-hit:bg-amber-400/15 data-hit:outline-2 data-hit:outline-offset-2 data-hit:outline-amber-500/50"
                  )}
                >
                  <RowView
                    row={row}
                    chatId={chatId}
                    running={running}
                    results={results}
                    agents={agents}
                    settled={settled}
                    loaded={loaded}
                  />
                </MessageScrollerItem>
              ))}
              {live && (
                <MessageScrollerItem messageId="live" className="arrive">
                  <ClaudeMessage text={live} live />
                </MessageScrollerItem>
              )}
              {activity && (
                <MessageScrollerItem messageId="activity" className="arrive">
                  <ActivityLine text={activity} />
                </MessageScrollerItem>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <JumpButtons lastUser={lastUser} />
        </MessageScroller>
      </div>
    </div>
  )
}

function RowView({
  row,
  chatId,
  running,
  results,
  agents,
  settled,
  loaded,
}: {
  row: Row
  chatId: string
  running: boolean
  results: ReturnType<typeof toolResults>
  agents: Map<string, Agent>
  settled: ReturnType<typeof settledQuestions>
  loaded: number
}) {
  const chatKey = useHub((s) => s.chat?.id) ?? chatId
  switch (row.type) {
    case "user":
      return (
        <Message align="end">
          <MessageContent>
            {row.attachments.length > 0 && (
              <SentAttachments items={row.attachments} />
            )}
            {row.images > 0 && row.msg && (
              <Thumbnails
                align="end"
                title="Picture you sent"
                urls={urlsOf(row.images, (n) =>
                  messageImageUrl(chatKey, row.msg as string, n)
                )}
              />
            )}
            {row.text && (
              <Bubble align="end">
                <BubbleContent className="whitespace-pre-wrap">
                  {row.text}
                </BubbleContent>
              </Bubble>
            )}
            {row.fromPhone && (
              <MessageFooter>Sent from a device</MessageFooter>
            )}
          </MessageContent>
        </Message>
      )
    case "assistant":
      return (
        <ClaudeMessage
          text={row.text}
          readId={chatKey + "/" + row.key}
          fold={foldsReply({
            long: isLong(row.text),
            index: Number(row.key),
            loaded,
          })}
        />
      )
    case "steps":
      return (
        <Steps
          steps={row.steps}
          chatId={chatId}
          results={results}
          agents={agents}
          running={running}
        />
      )
    case "note":
      return <Note text={row.text} bad={row.bad} />
    case "done":
      return (
        <Marker
          variant="separator"
          className={row.ok ? "" : "text-destructive"}
        >
          <MarkerContent>{row.text}</MarkerContent>
        </Marker>
      )
    case "error":
      return (
        <Bubble variant="destructive" className="max-w-full">
          <BubbleContent className="whitespace-pre-wrap">
            {row.text}
          </BubbleContent>
        </Bubble>
      )
    case "permission":
      return (
        <PermissionCard
          sessionId={chatId}
          event={row.event}
          settled={settled.get(row.event.reqId)}
        />
      )
    case "questions":
      return (
        <QuestionCard
          sessionId={chatId}
          event={row.event}
          settled={settled.get(row.event.reqId)}
        />
      )
  }
}

function ClaudeMessage({
  text,
  live = false,
  fold = false,
  readId,
}: {
  text: string
  readId?: string
  live?: boolean
  fold?: boolean
}) {
  return (
    <Message>
      <MessageContent>
        <Bubble variant="ghost" className="w-full">
          <BubbleContent className="w-full text-[0.9375rem]">
            <Foldable long={!live && fold}>
              <Markdown text={text} colour={!live} />
            </Foldable>
          </BubbleContent>
        </Bubble>
        <ReplyActions text={text} live={live} readId={readId} />
      </MessageContent>
    </Message>
  )
}

function Note({ text, bad = false }: { text: string; bad?: boolean }) {
  return (
    <Marker className={bad ? "text-destructive" : ""}>
      <MarkerIcon>{bad ? <CircleAlertIcon /> : <InfoIcon />}</MarkerIcon>
      <MarkerContent>{text}</MarkerContent>
    </Marker>
  )
}

function useEarlierPages(
  box: React.RefObject<HTMLDivElement | null>,
  chatId: string | null,
  earlier: number
) {
  const place = React.useRef({ height: 0, top: 0, earlier: 0 })
  const viewportOf = React.useCallback(
    () =>
      box.current?.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]'
      ) ?? null,
    [box]
  )
  React.useLayoutEffect(() => {
    const viewport = viewportOf()
    if (!viewport) return
    const p = place.current
    if (earlier !== p.earlier && earlier > p.earlier && p.height)
      viewport.scrollTop = p.top + (viewport.scrollHeight - p.height)
    place.current = {
      height: viewport.scrollHeight,
      top: viewport.scrollTop,
      earlier,
    }
  })
  React.useEffect(() => {
    const viewport = viewportOf()
    if (!viewport || !chatId) return
    let settled = false
    const timer = setTimeout(() => (settled = true), 1000)
    const onScroll = () => {
      place.current = {
        ...place.current,
        height: viewport.scrollHeight,
        top: viewport.scrollTop,
      }
      if (settled && viewport.scrollTop < 200) hub.loadEarlier()
    }
    viewport.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      clearTimeout(timer)
      viewport.removeEventListener("scroll", onScroll)
    }
  }, [viewportOf, chatId])
}

type TabPlace = {
  key: number
  sig: string
  offset: number
  total: number
}
const tabPlaces = new Map<string, TabPlace>()

const HANDS = ["wheel", "touchstart", "pointerdown", "keydown"] as const

function sigOf(e: ChatEvent | undefined) {
  if (!e) return ""
  const o = e as { id?: string; text?: string }
  return e.kind + "|" + (o.id ?? "") + "|" + (o.text ?? "").slice(0, 200)
}

function useTabPlace(
  box: React.RefObject<HTMLDivElement | null>,
  chat: OpenChat | null
) {
  const pane = usePane()
  const id = pane && chat ? chat.id : null
  const ready = !!chat && chat.loaded !== undefined
  const live = React.useRef(chat)
  React.useLayoutEffect(() => {
    live.current = chat
  })
  const [wanted, setWanted] = React.useState<{
    id: string
    place: TabPlace | null
  } | null>(null)
  if (id && wanted?.id !== id)
    setWanted({ id, place: tabPlaces.get(id) ?? null })
  const pending = wanted?.id === id && !!wanted?.place
  const viewportOf = React.useCallback(
    () =>
      box.current?.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]'
      ) ?? null,
    [box]
  )

  React.useEffect(() => {
    const viewport = viewportOf()
    if (!viewport || !id || pending) return
    const record = () => {
      const c = live.current
      if (!c || c.id !== id) return
      if (
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <
        40
      )
        return void tabPlaces.delete(id)
      const top = viewport.getBoundingClientRect().top
      for (const row of viewport.querySelectorAll<HTMLElement>(
        "[data-message-id]"
      )) {
        const key = Number(row.dataset.messageId)
        const b = row.getBoundingClientRect()
        if (!Number.isInteger(key) || b.bottom <= top) continue
        const at = key + (c.paging?.earlier ?? 0)
        return void tabPlaces.set(id, {
          key,
          sig: sigOf(c.events[at]),
          offset: b.top - top,
          total: c.events.length,
        })
      }
    }
    viewport.addEventListener("scroll", record, { passive: true })
    return () => viewport.removeEventListener("scroll", record)
  }, [viewportOf, id, pending])

  const earlier = chat?.paging?.earlier ?? 0
  React.useEffect(() => {
    const place = wanted?.id === id ? wanted?.place : null
    if (!id || !ready || !place) return
    const done = () => setWanted({ id, place: null })
    let frames = 0
    let raf = 0
    let unhook = () => {}
    const put = () => {
      const viewport = viewportOf()
      const c = live.current
      if (!viewport || !c || c.id !== id) return
      if (viewport.hasAttribute("data-pending-scroll") && frames++ < 60) {
        raf = requestAnimationFrame(put)
        return
      }
      const shift = c.paging?.earlier ?? 0
      let best = -1
      c.events.forEach((e, i) => {
        if (sigOf(e) !== place.sig) return
        const d = Math.abs(i - shift - place.key)
        if (best < 0 || d < Math.abs(best - shift - place.key)) best = i
      })
      const row =
        best >= 0
          ? viewport.querySelector<HTMLElement>(
              `[data-message-id="${rowKey(best, c.paging)}"]`
            )
          : null
      if (row) {
        const off = () =>
          row.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top -
          place.offset
        viewport.scrollTop += off()
        let hold = 0
        const user = () => (hold = Infinity)
        const keep = () => {
          if (hold < 10 && Math.abs(off()) > 1) viewport.scrollTop += off()
          if (hold++ < 10) raf = requestAnimationFrame(keep)
          else {
            unhook()
            done()
          }
        }
        for (const t of HANDS)
          viewport.addEventListener(t, user, { passive: true })
        unhook = () => {
          for (const t of HANDS) viewport.removeEventListener(t, user)
        }
        raf = requestAnimationFrame(keep)
        return
      }
      if (c.paging?.more && c.events.length < place.total + 400) {
        if (!c.paging.loading) hub.loadEarlier()
        return
      }
      done()
    }
    raf = requestAnimationFrame(put)
    return () => {
      cancelAnimationFrame(raf)
      unhook()
    }
  }, [viewportOf, id, ready, wanted, earlier])
}

function useHoldPlace(
  box: React.RefObject<HTMLDivElement | null>,
  card: React.RefObject<HTMLDivElement | null>
) {
  React.useEffect(() => {
    const viewport = box.current?.querySelector<HTMLElement>(
      '[data-slot="message-scroller-viewport"]'
    )
    const top = card.current
    if (!viewport || !top) return
    let atEnd = true
    let height = top.offsetHeight
    const onScroll = () => {
      atEnd =
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 40
    }
    onScroll()
    viewport.addEventListener("scroll", onScroll, { passive: true })
    const watch = new ResizeObserver(() => {
      const grew = top.offsetHeight - height
      height = top.offsetHeight
      if (grew !== 0 && !atEnd) viewport.scrollTop += grew
    })
    watch.observe(top)
    return () => {
      viewport.removeEventListener("scroll", onScroll)
      watch.disconnect()
    }
  }, [box, card])
}
