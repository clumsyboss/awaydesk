import type { AccountsOverview, Session } from "./types"

export type PinWait = {
  chatId: string
  kind: "pinChat" | "unpinChat"
  account: string | null
  since: number
}

export type PinNote = {
  chatId: string
  kind: "pinChat" | "unpinChat"
  ok: boolean
  state: string
  text: string
  at: number
}

export const canPinChat = (s: Session) => s.source === "VS Code" && !s.closed

export const needsSwitcher = (o: AccountsOverview | null) => !o?.canPin

export type PinChoice = {
  name: string
  label: string
  current: boolean
}

export function pinChoices(
  overview: AccountsOverview | null,
  s: Session
): PinChoice[] {
  return (overview?.accounts ?? [])
    .filter((a) => a.pinningLogin)
    .map((a) => ({
      name: a.name,
      label: a.label,
      current: s.pinned?.name === a.name,
    }))
}

export const pinWords = (s: Session) =>
  s.pinned ? `Pinned to ${s.pinned.label}` : "Not pinned"

export function pinOutcome(n: Pick<PinNote, "ok" | "state" | "kind">): {
  title: string
  tone: "success" | "info" | "error"
} {
  if (!n.ok) return { title: "Couldn't change the pin", tone: "error" }
  const did = n.kind === "unpinChat" ? "Unpinned" : "Pinned"
  switch (n.state) {
    case "waiting":
      return { title: did + ", moves after this reply", tone: "info" }
    case "needs-reopen":
      return { title: did + ", reopen it by hand to move it", tone: "info" }
    case "reopened":
      return { title: did + " and reopened", tone: "success" }
    default:
      return { title: did, tone: "success" }
  }
}

export const waitingFor = (waits: PinWait[], chatId: string) =>
  waits.find((w) => w.chatId === chatId) ?? null

export const waitingText = (w: PinWait, accountLabel: (n: string) => string) =>
  w.kind === "unpinChat"
    ? "Asked VS Code to unpin this chat…"
    : `Asked VS Code to pin this chat to ${w.account ? accountLabel(w.account) : "an account"}…`
