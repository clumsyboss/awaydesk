import { pairingWords } from "./confirmations"

export type Via = "local" | "tailnet" | "pipe"

export type Redeemed =
  | { ok: true }
  | { ok: false; reason: "invalid" | "tooMany" | "paused" | "unreachable" }

const TICKET = /^[A-Za-z0-9_-]{16,64}$/

export function ticketInAddress(hash: string): string | null {
  const m = /^#?p=([^&]*)$/.exec(hash)
  if (!m) return null
  return TICKET.test(m[1]) ? m[1] : null
}

export function addressHoldsTicket(hash: string): boolean {
  return /^#?p=/.test(hash)
}

export async function viaOf(doFetch: typeof fetch): Promise<Via> {
  try {
    const res = await doFetch("/via", { cache: "no-store" })
    const body = (await res.json()) as { via?: unknown }
    return body.via === "pipe" || body.via === "tailnet" ? body.via : "local"
  } catch {
    return "local"
  }
}

export async function redeemTicket(
  ticket: string,
  doFetch: typeof fetch
): Promise<Redeemed> {
  let res: Response
  try {
    res = await doFetch("/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket }),
    })
  } catch {
    return { ok: false, reason: "unreachable" }
  }
  if (res.ok) return { ok: true }
  let reason: unknown
  try {
    reason = ((await res.json()) as { reason?: unknown }).reason
  } catch {
    reason = undefined
  }
  return {
    ok: false,
    reason: reason === "tooMany" || reason === "paused" ? reason : "invalid",
  }
}

export function redeemFailureText(
  reason: "invalid" | "tooMany" | "paused" | "unreachable",
  via: Via
): string {
  if (reason === "tooMany") return pairingWords.tooMany
  if (reason === "paused") return pairingWords.paused
  if (reason === "unreachable")
    return via === "tailnet"
      ? pairingWords.unreachableTailscale
      : pairingWords.unreachable
  return pairingWords.ticketUsed
}

export function msLeft(expiresAt: number, now: number): number {
  return Math.max(0, expiresAt - now)
}

export function countdownText(left: number): string {
  const total = Math.ceil(Math.max(0, left) / 1000)
  const s = total % 60
  return Math.floor(total / 60) + ":" + (s < 10 ? "0" : "") + s
}

export type PairTicket = { ticket: string; url: string; expiresAt: number }

export type TicketView =
  | { state: "asking" }
  | { state: "failed"; text: string }
  | { state: "live"; url: string; left: number; countdown: string }
  | { state: "ended" }

export function ticketView(
  asked: PairTicket | null,
  error: string | null,
  now: number
): TicketView {
  if (error) return { state: "failed", text: error }
  if (!asked) return { state: "asking" }
  const left = msLeft(asked.expiresAt, now)
  if (left <= 0) return { state: "ended" }
  return { state: "live", url: asked.url, left, countdown: countdownText(left) }
}
