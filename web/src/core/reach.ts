import type { Session } from "./types"

export const REACH_GRACE_MS = 2000
export const REACH_LONG_MS = 60000

export const reachText = (long: boolean) =>
  long
    ? "Can't reach your PC, trying again. It may be asleep or off."
    : "Can't reach your PC, trying again…"

export const needsYouCount = (sessions: Session[]) =>
  sessions.filter((s) => s.status === "waiting" && !s.closed).length

export const titleWith = (n: number, base = "Awaydesk") =>
  n > 0 ? `(${n}) ${base}` : base
