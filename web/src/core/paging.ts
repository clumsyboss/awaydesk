import type { ChatEvent } from "./types"

export type Paging = {
  before: number | null
  anchor?: string
  more: boolean
  loading: boolean
  earlier: number
}

export function pagingOf(m: {
  before?: unknown
  more?: unknown
  anchor?: unknown
}): Paging {
  const before =
    typeof m.before === "number" &&
    Number.isSafeInteger(m.before) &&
    m.before >= 0
      ? m.before
      : null
  const anchor = typeof m.anchor === "string" && m.anchor ? m.anchor : undefined
  return {
    before,
    anchor,
    more: !!m.more && (before !== null ? before > 0 : !!anchor),
    loading: false,
    earlier: 0,
  }
}

export function earlierRequest(chatId: string, p: Paging | undefined) {
  if (!p || !p.more || p.loading) return null
  if (p.before !== null)
    return { type: "historyBefore", chatId, before: p.before }
  if (p.anchor) return { type: "historyBefore", chatId, anchor: p.anchor }
  return null
}

export function withEarlier(
  events: ChatEvent[],
  p: Paging,
  page: { events?: unknown; before?: unknown; more?: unknown; anchor?: unknown }
): { events: ChatEvent[]; paging: Paging } {
  const got = Array.isArray(page.events) ? (page.events as ChatEvent[]) : []
  let have = events
  if (typeof page.anchor === "string") {
    const at = events.findIndex(
      (e) => e.kind === "tool" && (e as { id?: string }).id === page.anchor
    )
    if (at > 0) have = events.slice(at)
  }
  const dropped = events.length - have.length
  const before =
    typeof page.before === "number" &&
    Number.isSafeInteger(page.before) &&
    page.before >= 0
      ? page.before
      : 0
  return {
    events: got.length ? got.concat(have) : have,
    paging: {
      before,
      more: !!page.more && before > 0,
      loading: false,
      earlier: p.earlier + got.length - dropped,
    },
  }
}

export function rowKey(index: number, p: Paging | undefined) {
  return String(index - (p?.earlier ?? 0))
}
