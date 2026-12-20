import { isTime } from "./format"
import type { WaitingChat, WaitingFor } from "./types"

export const isWaitingFor = (w: unknown): w is WaitingFor =>
  !!w && typeof w === "object" && isTime((w as WaitingFor).resetAt)

export function resetClock(t: number, now = Date.now()) {
  if (!isTime(t)) return ""
  const d = new Date(t)
  const time = d
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    .replace(/\s?([AP])M$/i, (_m, x: string) => " " + x.toLowerCase() + "m")
  return d.toDateString() === new Date(now).toDateString()
    ? time
    : d.toLocaleDateString("en-US", { weekday: "short" }) + " " + time
}

export function countdown(t: number, now = Date.now()) {
  if (!isTime(t)) return ""
  let s = Math.ceil((t - now) / 1000)
  if (s <= 0) return "now"
  const days = Math.floor(s / 86400)
  s -= days * 86400
  const hours = Math.floor(s / 3600)
  s -= hours * 3600
  const mins = Math.floor(s / 60)
  s -= mins * 60
  return [days && `${days}d`, hours && `${hours}h`, mins && `${mins}m`, !days && s && `${s}s`]
    .filter(Boolean)
    .join(" ")
}

export function waitingLine(w: WaitingFor, now = Date.now()) {
  if (!isWaitingFor(w)) return ""
  const when = resetClock(w.resetAt, now)
  if (w.to) return `Waiting for ${w.to} to have room · ${when}`
  return `Waiting for ${w.account ? `${w.account}'s` : "the"} reset · ${when}`
}

export function waitsForText(w: WaitingFor) {
  if (w.to) return `${w.to} to have room`
  return w.account ? `${w.account}'s ${w.waitsFor}` : `The ${w.waitsFor}`
}

export function countdownLabel(w: WaitingFor, over: boolean) {
  const when = over ? "now" : "in"
  if (w.to) return `${w.to} has room ${when}`
  return `${waitsForText(w)} resets ${when}`
}

export function continuesText(w: WaitingChat, now = Date.now()) {
  if (!isTime(w.continueAt)) return ""
  return (
    `Continues at ${resetClock(w.continueAt, now)}` +
    (w.to ? ` on ${w.to}` : w.account ? ` on ${w.account}` : "")
  )
}

export const bySoonest = (a: WaitingChat, b: WaitingChat) =>
  a.resetAt - b.resetAt
