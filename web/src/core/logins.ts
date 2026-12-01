import type { AccountView, LoginInfo } from "./types"

export type LoginTone = "ok" | "warn" | "bad"

export function loginTone(l: LoginInfo | null): LoginTone {
  if (!l) return "ok"
  if (l.state === "expired") return "bad"
  if (l.state === "soon" || l.state === "last-day") return "warn"
  return "ok"
}

export function loginText(l: LoginInfo): string {
  if (l.state === "expired") return "Ended"
  if (l.state === "last-day") return "Ends today"
  if (l.daysLeft === null) return "End date not known yet"
  return l.daysLeft === 1 ? "1 day left" : `${l.daysLeft} days left`
}

export const pinCount = (a: AccountView) =>
  (a.pinned?.chats.length ?? 0) + (a.pinned?.folders.length ?? 0)

export const usesPinning = (a: AccountView) =>
  !!a.logins?.pinning || pinCount(a) > 0

export const pinningAction = (a: AccountView) =>
  a.logins?.pinning ? "New pinning login" : "Add pinning login"
