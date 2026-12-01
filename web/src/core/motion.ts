export type MoveKind = "forward" | "back" | "replace" | "none"

export type Move = { id: number; kind: MoveKind }

export const NO_MOVE: Move = { id: 0, kind: "none" }

export function popMove(fromDepth: number, toDepth: number): MoveKind {
  if (toDepth < fromDepth) return "back"
  if (toDepth > fromDepth) return "forward"
  return "replace"
}

export function isIos(userAgent: string, touchPoints: number): boolean {
  return (
    /\b(iPhone|iPad|iPod)\b/.test(userAgent) ||
    (/\bMacintosh\b/.test(userAgent) && touchPoints > 1)
  )
}

export function browserAnimates({
  ios,
  appStepped,
  uaTransition,
}: {
  ios: boolean
  appStepped: boolean
  uaTransition?: boolean
}): boolean {
  if (uaTransition) return true
  return ios && !appStepped
}

export function msOf(text: string, fallback: number): number {
  const m = /^\s*(-?[\d.]+)\s*(ms|s)?\s*$/.exec(text)
  if (!m) return fallback
  const n = Number(m[1]) * (m[2] === "s" ? 1000 : 1)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}
