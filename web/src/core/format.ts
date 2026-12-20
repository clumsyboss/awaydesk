import type { Session, Settled, Status } from "./types"

export const STATUS_LABEL: Record<Status, string> = {
  starting: "Starting",
  working: "Working",
  waiting: "Needs you",
  idle: "Idle",
  ended: "Ended",
  failed: "Failed",
  open: "Open",
  closed: "Closed",
}

export function settledLabel(how: Settled, questions: boolean) {
  const labels: Record<Settled, string> = {
    allowed: "Allowed",
    denied: questions ? "Not answered" : "Denied",
    cancelled: "Cancelled",
    elsewhere: "Answered at the PC",
    expired: "No longer waiting",
    answered: "Answered",
    released: "Sent back to the PC",
    stopped: "Stopped at the PC",
  }
  return labels[how] ?? "Answered"
}

export const MODELS = [
  { value: "", label: "Default" },
  { value: "haiku", label: "Haiku" },
  { value: "sonnet", label: "Sonnet" },
  { value: "opus", label: "Opus" },
]

export function dotted(parts: (string | null | undefined | false)[]) {
  const out: string[] = []
  for (const p of parts) if (p && p !== out[out.length - 1]) out.push(p)
  return out.join(" · ")
}

export const PERMISSION_MODES = [
  { value: "", label: "My default" },
  { value: "default", label: "Ask before acting" },
  { value: "acceptEdits", label: "Edit files without asking" },
  { value: "auto", label: "Auto (Claude's safety check decides)" },
  { value: "plan", label: "Plan first, change nothing" },
]

export const labelOf = (
  list: { value: string; label: string }[],
  value: string
) => list.find((x) => x.value === value)?.label ?? value

export const titleOf = (s: Pick<Session, "title">) => s.title || "New chat"

export function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

export const isTime = (t: unknown): t is number =>
  typeof t === "number" &&
  Number.isFinite(t) &&
  !Number.isNaN(new Date(t).getTime())

export function timeAgo(t: number, now = Date.now()) {
  if (!isTime(t)) return ""
  const s = Math.round((now - t) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return Math.round(s / 60) + " min ago"
  if (s < 172800) return Math.round(s / 3600) + " h ago"
  return Math.round(s / 86400) + " days ago"
}

export function clockTime(t: number) {
  if (!isTime(t)) return ""
  return new Date(t).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  })
}

export function clip(text: string, n: number) {
  if (text.length <= n) return text
  let end = n - 1
  const c = text.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end--
  return text.slice(0, end) + "…"
}

const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
export const stripBidi = (text: string) => text.replace(BIDI, "")

export const cutPoints = (text: string, n: number) =>
  Array.from(text).slice(0, n).join("")

export function untilText(iso: string, now = Date.now()) {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  let mins = Math.round((t - now) / 60000)
  if (mins <= 0) return "now"
  const days = Math.floor(mins / 1440)
  mins -= days * 1440
  const hours = Math.floor(mins / 60)
  mins -= hours * 60
  return (
    [days && `${days}d`, hours && `${hours}h`, !days && mins && `${mins}m`]
      .filter(Boolean)
      .join(" ") || "now"
  )
}

export function money(amount: number, currency = "USD") {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
    }).format(amount)
  } catch {
    return amount.toFixed(2) + " " + currency
  }
}

export function initials(label: string) {
  const parts = label.split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase()
}
