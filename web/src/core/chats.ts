import type { ChatEvent, Session, Status } from "./types"

export type ChatGroup = { key: string; title: string; sessions: Session[] }

export function listedNow(
  sessions: Pick<Session, "id" | "sessionId" | "claudeId">[],
  id: string,
  claudeId: string | null | undefined
): string | null {
  if (!claudeId || sessions.some((x) => x.id === id)) return null
  const s = sessions.find(
    (x) => x.id !== id && (x.sessionId === claudeId || x.claudeId === claudeId)
  )
  return s ? s.id : null
}

export const isBusy = (s: Pick<Session, "status">) =>
  s.status === "working" || s.status === "starting"

export function groupChats(sessions: Session[]): ChatGroup[] {
  const ended = (s: Session) =>
    s.closed || s.status === "ended" || s.status === "failed"
  const groups: ChatGroup[] = [
    {
      key: "waiting",
      title: "Needs you",
      sessions: sessions.filter((s) => !ended(s) && s.status === "waiting"),
    },
    {
      key: "working",
      title: "Working",
      sessions: sessions.filter((s) => !ended(s) && isBusy(s)),
    },
    {
      key: "open",
      title: "Open",
      sessions: sessions.filter(
        (s) => !ended(s) && s.status !== "waiting" && !isBusy(s)
      ),
    },
    {
      key: "closed",
      title: "Recently closed",
      sessions: sessions.filter(ended),
    },
  ]
  return groups.filter((g) => g.sessions.length > 0)
}

export function composerModeOf(s: Session): "chat" | "inbox" | "resume" {
  if (s.closed || s.resumable) return "resume"
  return s.readonly ? "inbox" : "chat"
}

export type ToolResult = Extract<ChatEvent, { kind: "tool-result" }>

export function toolResults(events: ChatEvent[]) {
  const results = new Map<string, ToolResult>()
  for (const e of events)
    if (e.kind === "tool-result" && e.id) results.set(e.id, e)
  return results
}

export function settledQuestions(events: ChatEvent[]) {
  const settled = new Map<string, Extract<ChatEvent, { kind: "answer" }>>()
  for (const e of events) if (e.kind === "answer") settled.set(e.reqId, e)
  return settled
}

export function activityOf(
  status: Status | undefined,
  events: ChatEvent[],
  live: string
) {
  if (!status || !isBusy({ status }) || live) return null
  if (status === "starting") return "Starting"
  const last = events.findLast((e) => e.kind !== "line")
  if (last?.kind === "tool" && last.id && !toolResults(events).has(last.id))
    return null
  return "Thinking"
}
