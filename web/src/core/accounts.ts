import { isTime, untilText } from "./format"
import type { AccountView, Accounts, AutoContinue, Limit, PinWhy } from "./types"

export function sessionRunning(a: AccountView, now = Date.now()) {
  return !!a.session?.resetsAt && Date.parse(a.session.resetsAt) > now
}

export const canSwitchTo = (a: AccountView) => !a.live && !a.needsLogin

export const orgText = (org: string | null) =>
  org && !/'s Organization$/.test(org) ? org : null

export const canStartSession = (a: AccountView) =>
  !a.noSession && canSwitchTo(a) && !sessionRunning(a)

export const AUTO_MODES: {
  value: AutoContinue["mode"]
  label: string
  hint: string
}[] = [
  {
    value: "ask",
    label: "Ask me what to do",
    hint: "Choose an action from the VS Code notification",
  },
  {
    value: "wait",
    label: "Auto-continue on the same account",
    hint: "Wait for the limit to reset and continue",
  },
  {
    value: "switch",
    label: "Auto-continue on a different account",
    hint: "Switch to another account and continue",
  },
  { value: "off", label: "Do nothing", hint: "Leave the chat stopped" },
]

export const EARLY_MODES: {
  value: AutoContinue["mode"]
  label: string
  hint: string
}[] = [
  {
    value: "switch",
    label: "Switch to a different account",
    hint: "Work carries on, on another account",
  },
  {
    value: "ask",
    label: "Ask me what to do",
    hint: "Choose an action from the VS Code notification",
  },
]

export const AUTO_PICKS: {
  value: AutoContinue["pick"]
  label: string
  hint: string
}[] = [
  {
    value: "room",
    label: "The account with the most limit",
    hint: "Recommended",
  },
  {
    value: "order",
    label: "The first account in my order",
    hint: "Uses accounts you chose",
  },
]

export const EARLY_SHARES = [50, 55, 60, 65, 70, 75, 80, 85, 90]

export function autoContinueText(a: AutoContinue) {
  const modes = a.early ? EARLY_MODES : AUTO_MODES
  const mode = (
    modes.find((m) => m.value === a.mode) ?? modes[0]
  ).label.toLowerCase()
  const pick = (
    AUTO_PICKS.find((p) => p.value === a.pick) ?? AUTO_PICKS[0]
  ).label.toLowerCase()
  return (
    "When a chat " +
    (a.early ? `reaches ${a.early}% of its limit` : "hits its limit") +
    ", " +
    mode +
    (a.mode === "switch" ? ", using " + pick : "") +
    "."
  )
}

export function autoContinuePatch(
  current: AutoContinue,
  change: Partial<Pick<AutoContinue, "mode" | "pick" | "early">>
) {
  const next = { ...current, ...change }
  if (next.early && next.mode !== "switch" && next.mode !== "ask")
    next.mode = "switch"
  return {
    patch: { mode: next.mode, pick: next.pick, early: next.early },
    next,
  }
}

export const PIN_WHY_TEXT: Record<PinWhy, string> = {
  none: "No pinning login yet",
  ended: "Its pinning login has ended",
  ending: "Its pinning login ends within the hour",
  missing: "Its pinning login isn't on this PC any more",
}

export const pinFixText = (why: PinWhy) =>
  why === "none" || why === "missing" ? "Add one" : "Renew"

export const pickableAccount = (accounts: Accounts, name: string) =>
  name && accounts.others.some((a) => a.name === name && a.name !== accounts.live?.name)
    ? name
    : ""

export const liveAccountLabel = (accounts: Accounts) =>
  accounts.live ? `${accounts.live.label} (live)` : "The live account"

export const startAccountLabel = (accounts: Accounts, name: string) =>
  accounts.others.find((a) => a.name === name)?.label ??
  liveAccountLabel(accounts)

const WINDOWS_PATH = /^[a-z]:|\\/i
const folderKey = (p: string) => {
  const k = p.replace(/\\/g, "/").replace(/\/+$/, "")
  return WINDOWS_PATH.test(p) ? k.toLowerCase() : k
}

export function folderPinnedAccount(folder: string, views: AccountView[]) {
  const k = folderKey(folder)
  let best: { name: string; length: number } | null = null
  for (const a of views)
    for (const pin of a.pins) {
      const f = folderKey(pin)
      if (
        f &&
        (k === f || k.startsWith(f + "/")) &&
        (!best || f.length > best.length)
      )
        best = { name: a.name, length: f.length }
    }
  return best ? best.name : null
}

export function newChatAccount(o: {
  picked: string | null
  remembered: string
  folder: string
  accounts: Accounts
  views: AccountView[]
}) {
  const pinned = folderPinnedAccount(o.folder, o.views)
  if (pinned) return pickableAccount(o.accounts, pinned)
  return pickableAccount(o.accounts, o.picked ?? o.remembered)
}

const AUTO_COLORS = ["blue", "purple", "green", "orange", "yellow", "red"]

export function colorOf(a: Pick<AccountView, "name" | "color">) {
  if (a.color) return a.color
  let x = 0
  for (const c of a.name) x = (x * 31 + c.charCodeAt(0)) >>> 0
  return AUTO_COLORS[x % AUTO_COLORS.length]
}

export const modelName = (limit: { model?: string } | null) =>
  limit?.model && limit.model !== "scoped" ? limit.model : "Fable"

export function isOut(limit: Limit | null, now = Date.now()) {
  if (!limit || limit.percent < 100 || !limit.resetsAt) return false
  const t = Date.parse(limit.resetsAt)
  return !Number.isNaN(t) && t > now
}

function clockText(t: number, now: number) {
  if (!isTime(t)) return ""
  const d = new Date(t)
  const time = d
    .toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    .replace(/\s?([AP])M$/i, (_m, x: string) => " " + x.toLowerCase() + "m")
  return d.toDateString() === new Date(now).toDateString()
    ? time
    : d.toLocaleDateString([], { weekday: "short" }) + " " + time
}

export function limitWhen(limit: Limit | null, now = Date.now()) {
  if (!limit) return "No figures yet"
  if (isOut(limit, now)) return "Out until " + clockText(Date.parse(limit.resetsAt!), now)
  const t = limit.resetsAt ? Date.parse(limit.resetsAt) : NaN
  if (Number.isNaN(t)) return "Reset time unknown"
  const u = untilText(limit.resetsAt!, now)
  return u && u !== "now" ? "Resets in " + u : "Resets any moment"
}

export function limitWhenShort(limit: Limit | null, now = Date.now()) {
  if (limit && isOut(limit, now))
    return clockText(Date.parse(limit.resetsAt!), now)
  return limitWhen(limit, now).replace(/^Resets in /, "")
}

export const limitTone = (limit: Limit | null): "ok" | "near" | "out" =>
  !limit ? "ok" : limit.percent >= 100 ? "out" : limit.percent >= 90 ? "near" : "ok"
