import { isTime } from "./format"
import type { Device } from "./types"

export function deviceKind(
  d: Pick<Device, "kind" | "name">
): "phone" | "tablet" | "computer" {
  if (d.kind === "phone" || d.kind === "tablet" || d.kind === "computer")
    return d.kind
  const n = String(d.name || "")
  if (/iPad/i.test(n)) return "tablet"
  if (/^(Windows|Mac|Linux|ChromeOS)\b/i.test(n)) return "computer"
  return "phone"
}

export function addedText(createdAt: number, now = Date.now()): string {
  if (!isTime(createdAt)) return ""
  const d = new Date(createdAt)
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return (
    "Added " +
    d.toLocaleDateString([], {
      day: "numeric",
      month: "short",
      ...(sameYear ? {} : { year: "numeric" }),
    })
  )
}
