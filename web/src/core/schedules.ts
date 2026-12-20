import { isTime } from "./format"
import type { Schedule, ScheduleStatus, Session } from "./types"

const MIN = 60 * 1000
const HOUR = 60 * MIN
export const AHEAD_MS = 14 * 24 * HOUR
export const SOON_MS = 5 * 1000
export const BUSY_HOURS = 2
export const LATE_MINUTES = 30

const clockOf = (t: number) =>
  new Date(t)
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    .replace(/\s?([AP])M$/i, (_m, x: string) => " " + x.toLowerCase() + "m")

const dayStart = (t: number) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export const daysAhead = (t: number, now = Date.now()) =>
  Math.round((dayStart(t) - dayStart(now)) / (24 * HOUR))

export function whenText(t: number, now = Date.now()) {
  if (!isTime(t)) return ""
  const days = daysAhead(t, now)
  const time = clockOf(t)
  if (days === 0) return `${time} today`
  if (days === 1) return `${time} tomorrow`
  if (days === -1) return `${time} yesterday`
  const date = new Date(t).toLocaleDateString("en-US", {
    weekday: "short",
    day: "numeric",
    month: "short",
  })
  return `${time} on ${date}`
}

export function atFrom(
  day: "today" | "tomorrow",
  time: string,
  now = Date.now()
) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  const d = new Date(now)
  if (day === "tomorrow") d.setDate(d.getDate() + 1)
  d.setHours(h, min, 0, 0)
  return d.getTime()
}

export function withTime(base: number | null, time: string, now = Date.now()) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null
  const d = new Date(base ?? now)
  d.setHours(Number(m[1]), Number(m[2]), 0, 0)
  return d.getTime()
}

export function timeBox(t: number) {
  if (!isTime(t)) return ""
  const d = new Date(t)
  const two = (n: number) => String(n).padStart(2, "0")
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

export function timeProblem(at: number | null, now = Date.now()) {
  if (at === null || !Number.isFinite(at)) return "Pick a time to send it."
  if (at < now + SOON_MS)
    return "That time has already passed. Pick a time ahead."
  if (at > now + AHEAD_MS)
    return "That is too far ahead. Pick a time within the next two weeks."
  return null
}

export type QuickPick = { label: string; at: number }

export function quickPicks(now = Date.now()): QuickPick[] {
  const picks: QuickPick[] = [
    { label: "In 1 hour", at: Math.ceil((now + HOUR) / MIN) * MIN },
  ]
  const evening = atFrom("today", "18:00", now)!
  if (evening - now >= 2 * HOUR)
    picks.push({ label: "This evening", at: evening })
  picks.push({
    label: "Tomorrow morning",
    at: atFrom("tomorrow", "09:00", now)!,
  })
  return picks
}

export function defaultTime(now = Date.now()) {
  return Math.ceil((now + HOUR) / (5 * MIN)) * 5 * MIN
}

export const RESET_MARGIN_MS = 30 * 1000
export const afterReset = (resetAt: number) => resetAt + RESET_MARGIN_MS

export const isPending = (s: Pick<Schedule, "status">) =>
  s.status === "waiting" || s.status === "sending"

export const forChat = (list: Schedule[], chatId: string) =>
  list.filter((s) => s.chat === chatId)

export const pendingCount = (list: Schedule[], chatId?: string) =>
  list.filter((s) => isPending(s) && (!chatId || s.chat === chatId)).length

export const STATUS_WORDS: Record<ScheduleStatus, string> = {
  waiting: "Waiting",
  sending: "Sending",
  sent: "Sent",
  missed: "Missed",
  failed: "Not sent",
}

export const statusWords = (s: Pick<Schedule, "status" | "maybe">) =>
  s.status === "failed" && s.maybe ? "May have been sent" : STATUS_WORDS[s.status]

export const nameIsShared = (
  title: string,
  others: { title: string; key: string }[],
  key: string
) => others.some((o) => o.title === title && o.key !== key)

export function pcTimeText(
  t: number,
  pcTimeZone: string | null,
  phoneTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
) {
  if (!pcTimeZone || pcTimeZone === phoneTimeZone || !isTime(t)) return null
  try {
    const time = new Date(t).toLocaleString("en-US", {
      timeZone: pcTimeZone,
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    })
    return `${time.replace(/\s?([AP])M$/i, (_m, x: string) => ` ${x.toLowerCase()}m`)} on the PC (${pcTimeZone})`
  } catch {
    return null
  }
}

export function scheduleLine(s: Schedule, now = Date.now()) {
  const after = (lead: string, t: number) => {
    const w = whenText(t, now)
    return w ? `${lead}${lead ? " " : ""}${w}` : lead.replace(/,$/, "")
  }
  if (s.status === "waiting" || s.status === "sending")
    return s.kind === "reset"
      ? after("When the limit resets,", s.at)
      : after("", s.at)
  const at = s.doneAt ?? s.at
  if (s.status === "sent") return after("Sent", at)
  return after("For", s.at)
}

export function inOrder(list: Schedule[]) {
  const pending = list.filter(isPending).sort((a, b) => a.at - b.at)
  const done = list
    .filter((s) => !isPending(s))
    .sort((a, b) => (b.doneAt ?? b.at) - (a.doneAt ?? a.at))
  return { pending, done }
}

export function canSchedule(s: Session) {
  if (s.closed || s.resumable) return false
  if (s.status === "ended" || s.status === "failed" || s.status === "closed")
    return false
  return s.inbox !== false
}
