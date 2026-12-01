import type { Overlay, View } from "./navigation"
import type { ScmLayer, ScmSide } from "./scm"
import type { ChatEvent } from "./types"

export type LayoutPref = "auto" | "phone" | "desk"

export const DESK_MIN_WIDTH = 1024

export function layoutFor(pref: LayoutPref, width: number): "desk" | "phone" {
  if (pref === "desk" || pref === "phone") return pref
  return width >= DESK_MIN_WIDTH ? "desk" : "phone"
}

export type Activity = "chats" | "files" | "changes" | "search"
export const ACTIVITIES: readonly Activity[] = [
  "chats",
  "files",
  "changes",
  "search",
]

export type Tab = { id: string; stack: View[]; seen?: number }

export type DeskState = {
  activity: Activity
  sidebarOpen: boolean
  sidebarWidth: number
  panelOpen: boolean
  panelHeight: number
  tabs: Tab[]
  focused: string | null
}

export const SIDEBAR = { min: 200, max: 560, initial: 300 }
export const PANEL = { min: 96, max: 700, initial: 200 }
const MAX_STACK = 20
const MAX_TABS = 30

export const DESK_DEFAULT: DeskState = {
  activity: "chats",
  sidebarOpen: true,
  sidebarWidth: SIDEBAR.initial,
  panelOpen: true,
  panelHeight: PANEL.initial,
  tabs: [],
  focused: null,
}

const clamp = (n: number, { min, max }: { min: number; max: number }) =>
  Math.round(Math.min(max, Math.max(min, n)))

export const isConversation = (v: View) =>
  v.name === "chat" || v.name === "agent"

export function kindOf(v: View): string | null {
  switch (v.name) {
    case "list":
      return null
    case "chat":
      return "chat:" + v.id
    case "agent":
      return "agent:" + v.chatId + "/" + v.ref
    case "accountsSettings":
    case "accountSettings":
      return "accounts"
    default:
      return v.name
  }
}

export const sameView = (a: View, b: View) =>
  JSON.stringify(a) === JSON.stringify(b)

export function focusedView(s: DeskState): View {
  const tab = s.tabs.find((t) => t.id === s.focused)
  return tab ? tab.stack[tab.stack.length - 1] : { name: "list" }
}

export const focusedTab = (s: DeskState) =>
  s.tabs.find((t) => t.id === s.focused) ?? null

export function canBack(s: DeskState) {
  const tab = focusedTab(s)
  return !!tab && tab.stack.length > 1
}

export function openView(
  s: DeskState,
  view: View,
  {
    replace: replaceAsked = false,
    fromShell = false,
    from,
  }: { replace?: boolean; fromShell?: boolean; from?: string | null } = {}
): DeskState {
  const kind = kindOf(view)
  if (!kind) return s
  let tabs = s.tabs
  const own = !!from && tabs.some((t) => t.id === from)
  const focus = !own || from === s.focused
  const replace = replaceAsked && (!from || own)
  let at = tabs.findIndex((t) => t.id === (own ? from : s.focused))
  const current = at >= 0 ? tabs[at] : null
  if (current && sameView(current.stack[current.stack.length - 1], view))
    return s
  if (current && replace) {
    const stack = current.stack.slice(0, -1)
    if (
      stack.length &&
      !(isConversation(view) && isConversation(current.stack[0]))
    )
      tabs = tabs.map((t, i) => (i === at ? { ...t, stack } : t))
    else {
      tabs = tabs.filter((_, i) => i !== at)
      at -= 1
    }
  } else if (
    current &&
    !fromShell &&
    !isConversation(view) &&
    !isConversation(current.stack[0])
  ) {
    const stack = [...current.stack, view].slice(-MAX_STACK)
    return { ...s, tabs: tabs.map((t, i) => (i === at ? { ...t, stack } : t)) }
  }
  const found = tabs.findIndex((t) => t.id === kind)
  if (found >= 0) {
    const tab = tabs[found]
    const i = tab.stack.findIndex((v) => sameView(v, view))
    const stack =
      i === 0 && fromShell
        ? tab.stack
        : i >= 0
          ? tab.stack.slice(0, i + 1)
          : [view]
    return {
      ...s,
      tabs: tabs.map((t, j) => (j === found ? { ...t, stack } : t)),
      focused: focus ? kind : s.focused,
    }
  }
  const next = [...tabs]
  next.splice(at + 1, 0, { id: kind, stack: [view] })
  if (next.length > MAX_TABS) {
    let drop = -1
    next.forEach((t, i) => {
      if (t.id === kind || t.id === s.focused) return
      if (drop < 0 || (t.seen ?? 0) < (next[drop].seen ?? 0)) drop = i
    })
    next.splice(drop, 1)
  }
  return { ...s, tabs: next, focused: focus ? kind : s.focused }
}

export function markSeen(s: DeskState): DeskState {
  const tab = focusedTab(s)
  if (!tab) return s
  const last = Math.max(0, ...s.tabs.map((t) => t.seen ?? 0))
  if (
    tab.seen === last &&
    s.tabs.every((t) => t === tab || (t.seen ?? 0) < last)
  )
    return s
  return {
    ...s,
    tabs: s.tabs.map((t) => (t === tab ? { ...t, seen: last + 1 } : t)),
  }
}

export function backIn(s: DeskState): DeskState {
  const tab = focusedTab(s)
  if (!tab) return s
  if (tab.stack.length > 1)
    return {
      ...s,
      tabs: s.tabs.map((t) =>
        t.id === tab.id ? { ...t, stack: t.stack.slice(0, -1) } : t
      ),
    }
  return closeTab(s, tab.id)
}

export function closeTab(s: DeskState, id: string): DeskState {
  const at = s.tabs.findIndex((t) => t.id === id)
  if (at < 0) return s
  const tabs = s.tabs.filter((t) => t.id !== id)
  const focused =
    s.focused !== id ? s.focused : ((tabs[at] ?? tabs[at - 1])?.id ?? null)
  return { ...s, tabs, focused }
}

export function focusTab(s: DeskState, id: string): DeskState {
  return s.tabs.some((t) => t.id === id) && s.focused !== id
    ? { ...s, focused: id }
    : s
}

export const setSidebarWidth = (s: DeskState, px: number): DeskState => ({
  ...s,
  sidebarWidth: clamp(px, SIDEBAR),
})

export const setPanelHeight = (s: DeskState, px: number): DeskState => ({
  ...s,
  panelHeight: clamp(px, PANEL),
})

export const setSidebarOpen = (s: DeskState, open: boolean): DeskState =>
  s.sidebarOpen === open ? s : { ...s, sidebarOpen: open }

export const setPanelOpen = (s: DeskState, open: boolean): DeskState =>
  s.panelOpen === open ? s : { ...s, panelOpen: open }

type ToolEvent = Extract<ChatEvent, { kind: "tool" }>
type ResultEvent = Extract<ChatEvent, { kind: "tool-result" }>

export type Command = {
  event: ToolEvent
  command: string
  result?: ResultEvent
  preview: string
}

const SHELL_TOOLS = new Set(["Bash", "PowerShell"])

export function commandsOf(events: ChatEvent[]): Command[] {
  const results = new Map<string, ResultEvent>()
  for (const e of events)
    if (e.kind === "tool-result" && e.id) results.set(e.id, e)
  const out: Command[] = []
  for (const e of events) {
    if (e.kind !== "tool" || !SHELL_TOOLS.has(e.name)) continue
    const asked = e.input?.command
    const result = e.id ? results.get(e.id) : undefined
    out.push({
      event: e,
      command:
        typeof asked === "string" && asked.trim()
          ? asked.trim()
          : (e.text ?? ""),
      result,
      preview:
        (result?.text ?? "")
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l) ?? "",
    })
  }
  return out
}

const STR = (v: unknown) =>
  typeof v === "string" && v.length > 0 && v.length < 300
const OPT = (v: unknown) => v === undefined || STR(v)
const PLAIN = new Set([
  "list",
  "new",
  "settings",
  "apps",
  "accountsSettings",
  "waiting",
  "screen",
])

function savedView(v: unknown): View | null {
  if (!v || typeof v !== "object") return null
  const o = v as Record<string, unknown>
  const n = o.name
  if (typeof n !== "string") return null
  if (PLAIN.has(n)) return { name: n } as View
  if (n === "chat" && STR(o.id)) return { name: n, id: o.id as string }
  if (n === "accounts" && OPT(o.account))
    return { name: n, account: o.account as string | undefined }
  if (n === "accountSettings" && STR(o.account))
    return { name: n, account: o.account as string }
  if ((n === "scheduled" || n === "agents") && OPT(o.chatId))
    return { name: n, chatId: o.chatId as string | undefined }
  if (n === "agent" && STR(o.chatId) && STR(o.ref))
    return { name: n, chatId: o.chatId as string, ref: o.ref as string }
  if (n === "scripts" && STR(o.chatId))
    return { name: n, chatId: o.chatId as string }
  if (n === "run" && STR(o.runId) && OPT(o.chatId))
    return {
      name: n,
      runId: o.runId as string,
      chatId: o.chatId as string | undefined,
    }
  return null
}

export function parseDesk(text: string | null): DeskState {
  let o: Record<string, unknown>
  try {
    const v = JSON.parse(text ?? "")
    if (!v || typeof v !== "object" || Array.isArray(v)) return DESK_DEFAULT
    o = v
  } catch {
    return DESK_DEFAULT
  }
  const num = (v: unknown, range: { min: number; max: number }, d: number) =>
    typeof v === "number" && Number.isFinite(v) ? clamp(v, range) : d
  const tabs: Tab[] = []
  for (const t of Array.isArray(o.tabs) ? o.tabs.slice(0, MAX_TABS) : []) {
    const raw =
      t && typeof t === "object" ? (t as { stack?: unknown }).stack : null
    if (!Array.isArray(raw)) continue
    const stack = raw.slice(-MAX_STACK).map(savedView)
    if (!stack.length || stack.some((v) => !v || v.name === "list")) continue
    const id = kindOf(stack[0] as View)
    if (!id || tabs.some((x) => x.id === id)) continue
    const seen = (t as { seen?: unknown }).seen
    tabs.push({
      id,
      stack: stack as View[],
      seen:
        typeof seen === "number" && Number.isSafeInteger(seen) && seen > 0
          ? seen
          : undefined,
    })
  }
  const focused = tabs.some((t) => t.id === o.focused)
    ? (o.focused as string)
    : (tabs[0]?.id ?? null)
  return {
    activity: ACTIVITIES.includes(o.activity as Activity)
      ? (o.activity as Activity)
      : "chats",
    sidebarOpen: typeof o.sidebarOpen === "boolean" ? o.sidebarOpen : true,
    sidebarWidth: num(o.sidebarWidth, SIDEBAR, SIDEBAR.initial),
    panelOpen: typeof o.panelOpen === "boolean" ? o.panelOpen : true,
    panelHeight: num(o.panelHeight, PANEL, PANEL.initial),
    tabs,
    focused,
  }
}

export const DESK_KEY = "hub.desk"

type Storage = {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
}

export type DeskStore = {
  get(): DeskState
  subscribe(listener: () => void): () => void
  update(change: (s: DeskState) => DeskState): void
}

export function createDesk(storage: Storage | null): DeskStore {
  let state = DESK_DEFAULT
  try {
    state = parseDesk(storage?.getItem(DESK_KEY) ?? null)
  } catch {
  }
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    update(change) {
      const changed = change(state)
      if (changed === state) return
      const next = markSeen(changed)
      state = next
      try {
        storage?.setItem(DESK_KEY, JSON.stringify(state))
      } catch {
      }
      for (const l of listeners) l()
    },
  }
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

export const desk = createDesk(browserStorage())

export function toggleActivity(s: DeskState, activity: Activity): DeskState {
  if (s.sidebarOpen && s.activity === activity)
    return { ...s, sidebarOpen: false }
  return { ...s, activity, sidebarOpen: true }
}

export function showActivity(s: DeskState, activity: Activity): DeskState {
  return s.sidebarOpen && s.activity === activity
    ? s
    : { ...s, activity, sidebarOpen: true }
}

export type SideOverlay = Extract<
  Overlay,
  { name: "file" | "diff" | "viewer" | "files" }
>
export type SideLayer = SideOverlay | ScmLayer
export type SideItem = { id: string; layer: SideLayer }

export type FilesTab = "folder" | "recent"
export type Browse = { chatId: string; tab: FilesTab; dir?: string }

export type SideState = {
  items: SideItem[]
  focused: string | null
  open: boolean
  width: number
  browse: Browse | null
}

export const SIDE = { min: 240, max: 1400, initial: 520 }
const MAX_SIDE = 20

export const SIDE_DEFAULT: SideState = {
  items: [],
  focused: null,
  open: true,
  width: SIDE.initial,
  browse: null,
}

export const isSideLayer = (o: Overlay): o is SideOverlay =>
  o.name === "file" ||
  o.name === "diff" ||
  o.name === "viewer" ||
  o.name === "files"

function hashOf(text: string) {
  let h = 5381
  for (let i = 0; i < text.length; i++)
    h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

export function sideIdOf(l: SideLayer): string {
  if (l.name === "files") return "files:" + l.chatId
  if (l.name === "file") return "file:" + l.chatId + ":" + l.path
  if (l.name === "diff") return "diff:" + l.chatId + ":" + l.root + ":" + l.path
  if (l.name === "gitdiff")
    return "gitdiff:" + l.chatId + ":" + l.side + ":" + l.path
  if (l.name === "gitcommit")
    return "gitcommit:" + l.chatId + ":" + l.commit + ":" + l.path
  return (
    "viewer:" +
    hashOf(
      JSON.stringify([
        l.spec.title ?? "",
        l.spec.items.map((i) =>
          i.kind === "image"
            ? i.src
            : [
                i.path ?? "",
                i.startAt ?? 0,
                i.text.length,
                i.text.slice(0, 200),
              ]
        ),
      ])
    )
  )
}

export const focusedSide = (s: SideState) =>
  s.items.find((i) => i.id === s.focused) ?? null

export function openSide(
  s: SideState,
  layer: SideLayer,
  { replace = false } = {}
): SideState {
  const id = sideIdOf(layer)
  const item = { id, layer }
  let items = s.items
  let at = items.findIndex((i) => i.id === s.focused)
  if (replace && at >= 0) {
    items = items.filter((_, i) => i !== at)
    at -= 1
  }
  const found = items.findIndex((i) => i.id === id)
  if (found >= 0) items = items.map((x, i) => (i === found ? item : x))
  else {
    items = [...items]
    items.splice(at + 1, 0, item)
    if (items.length > MAX_SIDE) items.splice(items[0].id === id ? 1 : 0, 1)
  }
  return { ...s, items, focused: id, open: true }
}

export function closeSide(s: SideState, id: string): SideState {
  const at = s.items.findIndex((i) => i.id === id)
  if (at < 0) return s
  const items = s.items.filter((i) => i.id !== id)
  const focused =
    s.focused !== id ? s.focused : ((items[at] ?? items[at - 1])?.id ?? null)
  return { ...s, items, focused }
}

export function closeFilesOfOthers(s: SideState, chatId: string): SideState {
  const items = s.items.filter(
    (i) => i.layer.name !== "files" || i.layer.chatId === chatId
  )
  if (items.length === s.items.length) return s
  const focused = items.some((i) => i.id === s.focused)
    ? s.focused
    : (items[items.length - 1]?.id ?? null)
  return { ...s, items, focused }
}

export const focusSide = (s: SideState, id: string): SideState =>
  s.items.some((i) => i.id === id) && s.focused !== id
    ? { ...s, focused: id }
    : s

export const setSideOpen = (s: SideState, open: boolean): SideState =>
  s.open === open ? s : { ...s, open }

export const setSideWidth = (s: SideState, px: number): SideState => ({
  ...s,
  width: clamp(px, SIDE),
})

export const setBrowse = (s: SideState, browse: Browse): SideState => ({
  ...s,
  browse,
})

export function browseFor(s: SideState, chatId: string): Browse {
  return s.browse?.chatId === chatId ? s.browse : { chatId, tab: "folder" }
}

function savedSide(v: unknown): SideItem | null {
  if (!v || typeof v !== "object") return null
  const l = (v as { layer?: unknown }).layer
  if (!l || typeof l !== "object") return null
  const o = l as Record<string, unknown>
  let layer: SideLayer | null = null
  if (o.name === "file" && STR(o.chatId) && STR(o.path))
    layer = {
      name: "file",
      chatId: o.chatId as string,
      path: o.path as string,
      line:
        typeof o.line === "number" && Number.isInteger(o.line) && o.line > 0
          ? o.line
          : undefined,
    }
  else if (o.name === "diff" && STR(o.chatId) && STR(o.root) && STR(o.path))
    layer = {
      name: "diff",
      chatId: o.chatId as string,
      root: o.root as string,
      path: o.path as string,
    }
  else if (
    o.name === "gitdiff" &&
    STR(o.chatId) &&
    STR(o.path) &&
    (o.side === "staged" || o.side === "unstaged" || o.side === "untracked") &&
    OPT(o.from)
  )
    layer = {
      name: "gitdiff",
      chatId: o.chatId as string,
      side: o.side as ScmSide,
      path: o.path as string,
      from: o.from as string | undefined,
    }
  else if (
    o.name === "gitcommit" &&
    STR(o.chatId) &&
    STR(o.path) &&
    typeof o.commit === "string" &&
    /^[0-9a-f]{7,64}$/.test(o.commit) &&
    OPT(o.from)
  )
    layer = {
      name: "gitcommit",
      chatId: o.chatId as string,
      commit: o.commit,
      path: o.path as string,
      from: o.from as string | undefined,
    }
  return layer ? { id: sideIdOf(layer), layer } : null
}

export function parseSide(text: string | null): SideState {
  let o: Record<string, unknown>
  try {
    const v = JSON.parse(text ?? "")
    if (!v || typeof v !== "object" || Array.isArray(v)) return SIDE_DEFAULT
    o = v
  } catch {
    return SIDE_DEFAULT
  }
  const items: SideItem[] = []
  for (const raw of Array.isArray(o.items) ? o.items.slice(0, MAX_SIDE) : []) {
    const item = savedSide(raw)
    if (item && !items.some((i) => i.id === item.id)) items.push(item)
  }
  const focused = items.some((i) => i.id === o.focused)
    ? (o.focused as string)
    : (items[items.length - 1]?.id ?? null)
  const b = o.browse as Record<string, unknown> | null | undefined
  const browse =
    b &&
    typeof b === "object" &&
    STR(b.chatId) &&
    (b.tab === "folder" || b.tab === "recent") &&
    OPT(b.dir)
      ? {
          chatId: b.chatId as string,
          tab: b.tab as FilesTab,
          dir: b.dir as string | undefined,
        }
      : null
  return {
    items,
    focused,
    open: typeof o.open === "boolean" ? o.open : true,
    width:
      typeof o.width === "number" && Number.isFinite(o.width)
        ? clamp(o.width, SIDE)
        : SIDE.initial,
    browse,
  }
}

export function sideToSave(s: SideState): string {
  const items = s.items.filter(
    (i) => i.layer.name !== "viewer" && i.layer.name !== "files"
  )
  return JSON.stringify({
    ...s,
    items,
    focused: items.some((i) => i.id === s.focused) ? s.focused : null,
  })
}

export const SIDE_KEY = "hub.desk.side"

export type SideStore = {
  get(): SideState
  subscribe(listener: () => void): () => void
  update(change: (s: SideState) => SideState): void
}

export function createSide(storage: Storage | null): SideStore {
  let state = SIDE_DEFAULT
  try {
    state = parseSide(storage?.getItem(SIDE_KEY) ?? null)
  } catch {
  }
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    update(change) {
      const next = change(state)
      if (next === state) return
      state = next
      try {
        storage?.setItem(SIDE_KEY, sideToSave(state))
      } catch {
      }
      for (const l of listeners) l()
    },
  }
}

export const side = createSide(browserStorage())
