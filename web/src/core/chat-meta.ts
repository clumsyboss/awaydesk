import { cutPoints, folderName, stripBidi, titleOf } from "./format"
import { groupChats, type ChatGroup } from "./chats"
import type { ChatMeta, Session } from "./types"

export type MetaMap = Record<string, ChatMeta>

export function metaKeyOf(s: Pick<Session, "sessionId" | "claudeId">) {
  return s.sessionId || s.claudeId || null
}

export const metaOf = (s: Session, meta: MetaMap): ChatMeta | undefined => {
  const key = metaKeyOf(s)
  return key ? meta[key] : undefined
}

export const shownTitle = (s: Pick<Session, "title">, m?: ChatMeta) =>
  m?.label?.trim() || titleOf(s)

export const MAX_LABEL = 80

export const cleanLabel = (text: string) =>
  cutPoints(stripBidi(text).trim(), MAX_LABEL).trim() || null

export type Filters = { account: string | null; folder: string | null }
export const NO_FILTERS: Filters = { account: null, folder: null }

export const accountOf = (s: Session) => s.account || null

export function filterOptions(sessions: Session[]) {
  const count = (names: (string | null)[]) => {
    const n = new Map<string, number>()
    for (const x of names) if (x) n.set(x, (n.get(x) ?? 0) + 1)
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
  }
  return {
    accounts: count(sessions.map(accountOf)),
    folders: count(sessions.map((s) => folderName(s.cwd) || null)),
  }
}

const passes = (s: Session, f: Filters) =>
  (!f.account || accountOf(s) === f.account) &&
  (!f.folder || folderName(s.cwd) === f.folder)

const haystack = (s: Session, m?: ChatMeta) =>
  [shownTitle(s, m), s.title, folderName(s.cwd), s.account]
    .filter(Boolean)
    .join("\n")
    .toLowerCase()

export const matchesQuery = (
  s: Session,
  m: ChatMeta | undefined,
  q: string
) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const text = haystack(s, m)
  return words.every((w) => text.includes(w))
}

export type Organised = {
  favourites: Session[]
  groups: ChatGroup[]
  archived: Session[]
  total: number
  shown: number
}

export function organise(
  sessions: Session[],
  meta: MetaMap,
  filters: Filters = NO_FILTERS,
  query = ""
): Organised {
  const kept = sessions.filter(
    (s) => passes(s, filters) && matchesQuery(s, metaOf(s, meta), query)
  )
  const archived = kept.filter((s) => metaOf(s, meta)?.archived)
  const live = kept.filter((s) => !metaOf(s, meta)?.archived)
  const favourites = live.filter(
    (s) => metaOf(s, meta)?.favourite && s.status !== "waiting"
  )
  const rest = live.filter((s) => !favourites.includes(s))
  return {
    favourites,
    groups: groupChats(rest),
    archived,
    total: sessions.length,
    shown: kept.length,
  }
}
