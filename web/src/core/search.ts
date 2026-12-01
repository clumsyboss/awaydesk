import type { ChatEvent } from "./types"

export const MIN_QUERY = 2
export const MAX_QUERY = 200
const SNIPPET = 160

export const searchable = (q: string) => q.trim().length >= MIN_QUERY
export const cleanQuery = (q: string) => q.trim().slice(0, MAX_QUERY)

export function snippetOf(
  text: string,
  start: number,
  end: number,
  max = SNIPPET
) {
  const flat = text.replace(/\s+/g, " ")
  const lead = text.slice(0, start).replace(/\s+/g, " ").length
  const len = Math.min(max, Math.max(end - start, 1))
  const room = Math.max(0, max - len)
  const from = Math.max(0, lead - Math.floor(room / 3))
  const to = Math.min(flat.length, from + max)
  const dots = from > 0 ? 1 : 0
  return {
    text: (dots ? "…" : "") + flat.slice(from, to) + (to < flat.length ? "…" : ""),
    start: lead - from + dots,
    end: lead - from + dots + len,
  }
}

export type InChatHit = {
  index: number
  role: "user" | "assistant"
  snippet: string
  start: number
  end: number
}

export function searchEvents(events: ChatEvent[], query: string): InChatHit[] {
  const q = cleanQuery(query).toLowerCase()
  if (q.length < MIN_QUERY) return []
  const hits: InChatHit[] = []
  events.forEach((e, index) => {
    if (e.kind !== "user" && e.kind !== "assistant") return
    const at = e.text.toLowerCase().indexOf(q)
    if (at < 0) return
    const s = snippetOf(e.text, at, at + q.length)
    hits.push({
      index,
      role: e.kind,
      snippet: s.text,
      start: s.start,
      end: s.end,
    })
  })
  return hits
}

export function splitSnippet(text: string, start: number, end: number) {
  const a = Math.max(0, Math.min(start, text.length))
  const b = Math.max(a, Math.min(end, text.length))
  return {
    before: text.slice(0, a),
    match: text.slice(a, b),
    after: text.slice(b),
  }
}
