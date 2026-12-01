import {
  backIn,
  closeFilesOfOthers,
  focusedView,
  isSideLayer,
  openSide,
  openView,
  sameView,
  setBrowse,
  showActivity,
  type DeskStore,
  type SideStore,
} from "./desk"
import {
  browserAnimates,
  isIos,
  NO_MOVE,
  popMove,
  type Move,
  type MoveKind,
} from "./motion"
import { forgetScroll, tabScrollKey } from "./scroll-memory"
import type { ViewerSpec } from "./types"

export type View =
  | { name: "list" }
  | { name: "chat"; id: string }
  | { name: "new" }
  | { name: "settings" }
  | { name: "apps" }
  | { name: "accounts"; account?: string }
  | { name: "accountsSettings" }
  | { name: "accountSettings"; account: string }
  | { name: "waiting" }
  | { name: "scheduled"; chatId?: string }
  | { name: "agents"; chatId?: string }
  | { name: "agent"; chatId: string; ref: string }
  | { name: "screen" }
  | { name: "scripts"; chatId: string }
  | { name: "run"; runId: string; chatId?: string }

export type Overlay =
  | { name: "viewer"; spec: ViewerSpec }
  | { name: "files"; chatId: string; file: string | null }
  | { name: "browse"; chatId: string; tab: BrowseTab; dir?: string }
  | { name: "file"; chatId: string; path: string; line?: number }
  | { name: "diff"; chatId: string; root: string; path: string }

export type BrowseTab = "recent" | "folder" | "changes"

const CHAT_ID = String.raw`(?:c:)?[0-9a-f-]{36}`
const AGENT_REF = String.raw`t:[\w-]{1,100}|[a-z0-9]{6,40}`
const CHAT_LINK = new RegExp(`^#s=(${CHAT_ID})$`)
const AGENTS_LINK = new RegExp(`^#agents(?:=(${CHAT_ID}))?$`)
const AGENT_LINK = new RegExp(`^#a=(${CHAT_ID})/(${AGENT_REF})$`)
const SCRIPTS_LINK = new RegExp(`^#scripts=(${CHAT_ID})$`)
const RUN_LINK = new RegExp(`^#run=([0-9a-f]{8,32})(?:/(${CHAT_ID}))?$`)
const SCHEDULED_LINK = new RegExp(`^#scheduled(?:=(${CHAT_ID}))?$`)
const ACCOUNT_LINK = /^#account=([A-Za-z0-9][A-Za-z0-9._-]{0,31})$/
const ACCOUNTS_LINK = /^#accounts=([A-Za-z0-9][A-Za-z0-9._-]{0,31})$/

const LAYER = /^(.*?)&v=(\d+)(?:&o=(\w+)((?:&[a-z]=[^&]*)*))?$/
const layerPart = (layer: Overlay, at: number) => {
  const param = (k: string, v: string | number | undefined | null) =>
    v === undefined || v === null || v === ""
      ? ""
      : `&${k}=${encodeURIComponent(v)}`
  let o = ""
  if (layer.name === "files") o = "&o=files" + param("f", layer.file)
  else if (layer.name === "browse")
    o = "&o=browse" + param("t", layer.tab) + param("d", layer.dir)
  else if (layer.name === "file")
    o = "&o=file" + param("p", layer.path) + param("l", layer.line)
  else if (layer.name === "diff")
    o = "&o=diff" + param("r", layer.root) + param("p", layer.path)
  return "&v=" + at + o
}

const chatOf = (view: View) =>
  view.name === "chat" ? view.id : view.name === "agent" ? view.chatId : ""

export function layerOf(
  hash: string,
  view: View = viewOf(hash)
): Overlay | null {
  const m = LAYER.exec(hash)
  if (!m || !m[3]) return null
  const q = new URLSearchParams((m[4] ?? "").replace(/^&/, ""))
  const get = (k: string) => q.get(k) ?? ""
  const chatId = chatOf(view)
  if (!chatId) return null
  if (m[3] === "files") return { name: "files", chatId, file: get("f") || null }
  if (m[3] === "browse") {
    const tab = get("t")
    return {
      name: "browse",
      chatId,
      tab: tab === "folder" || tab === "changes" ? tab : "recent",
      dir: get("d") || undefined,
    }
  }
  if (m[3] === "file" && get("p"))
    return {
      name: "file",
      chatId,
      path: get("p"),
      line: Number(get("l")) || undefined,
    }
  if (m[3] === "diff" && get("r") && get("p"))
    return { name: "diff", chatId, root: get("r"), path: get("p") }
  return null
}

export function viewOf(hash: string): View {
  const link = decodeURIComponent(LAYER.exec(hash)?.[1] ?? hash)
  const chat = CHAT_LINK.exec(link)
  if (chat) return { name: "chat", id: chat[1] }
  const agents = AGENTS_LINK.exec(link)
  if (agents) return { name: "agents", chatId: agents[1] }
  const agent = AGENT_LINK.exec(link)
  if (agent) return { name: "agent", chatId: agent[1], ref: agent[2] }
  if (link === "#screen") return { name: "screen" }
  const scripts = SCRIPTS_LINK.exec(link)
  if (scripts) return { name: "scripts", chatId: scripts[1] }
  const run = RUN_LINK.exec(link)
  if (run) return { name: "run", runId: run[1], chatId: run[2] }
  const scheduled = SCHEDULED_LINK.exec(link)
  if (scheduled) return { name: "scheduled", chatId: scheduled[1] }
  if (link === "#new") return { name: "new" }
  if (link === "#settings") return { name: "settings" }
  if (link === "#apps") return { name: "apps" }
  if (link === "#accounts") return { name: "accounts" }
  const accounts = ACCOUNTS_LINK.exec(link)
  if (accounts) return { name: "accounts", account: accounts[1] }
  if (link === "#waiting") return { name: "waiting" }
  if (link === "#accounts-settings") return { name: "accountsSettings" }
  const account = ACCOUNT_LINK.exec(link)
  if (account) return { name: "accountSettings", account: account[1] }
  return { name: "list" }
}

function addressOf(view: View): string {
  const base = location.pathname
  if (view.name === "chat") return base + "#s=" + view.id
  if (view.name === "scheduled")
    return base + "#scheduled" + (view.chatId ? "=" + view.chatId : "")
  if (view.name === "new") return base + "#new"
  if (view.name === "screen") return base + "#screen"
  if (view.name === "scripts") return base + "#scripts=" + view.chatId
  if (view.name === "run")
    return base + "#run=" + view.runId + (view.chatId ? "/" + view.chatId : "")
  if (view.name === "settings") return base + "#settings"
  if (view.name === "apps") return base + "#apps"
  if (view.name === "accounts")
    return base + "#accounts" + (view.account ? "=" + view.account : "")
  if (view.name === "waiting") return base + "#waiting"
  if (view.name === "accountsSettings") return base + "#accounts-settings"
  if (view.name === "accountSettings") return base + "#account=" + view.account
  if (view.name === "agents")
    return base + "#agents" + (view.chatId ? "=" + view.chatId : "")
  if (view.name === "agent") return base + "#a=" + view.chatId + "/" + view.ref
  return base
}

class Navigation {
  private view: View = viewOf(location.hash)
  private overlay: Overlay | null = null
  private overlays = new Map<number, Overlay>()
  private stack: Overlay[] = []
  private stackFor: Overlay | null = null
  private stackAt = -1
  private depth = 0
  private listeners = new Set<() => void>()
  private desk: DeskStore | null = null
  private unDesk: (() => void) | null = null
  private side: SideStore | null = null
  private move: Move = NO_MOVE
  private ownBackAt = 0
  private uaTransition = false

  constructor() {
    const layer = layerOf(location.hash, this.view)
    if (layer) {
      const depth =
        typeof history.state?.depth === "number" ? history.state.depth : 1
      this.depth = depth
      this.overlays.set(depth, layer)
      this.overlay = layer
      history.replaceState({ depth, overlay: true }, "")
    } else if (LAYER.test(location.hash)) {
      const depth =
        typeof history.state?.depth === "number" ? history.state.depth : 1
      this.depth = depth
      history.replaceState({ depth, overlay: true }, "")
    } else history.replaceState({ depth: 0 }, "", addressOf(this.view))
    const api = (globalThis as { navigation?: EventTarget }).navigation
    api?.addEventListener?.("navigate", (e) => {
      this.uaTransition = !!(e as { hasUAVisualTransition?: boolean })
        .hasUAVisualTransition
    })
    window.addEventListener("popstate", (e) => {
      const was = this.depth
      this.depth = typeof e.state?.depth === "number" ? e.state.depth : 0
      const layer = e.state?.overlay ? this.overlays.get(this.depth) : undefined
      if (layer && !(this.desk && this.toDesk(layer))) {
        this.overlay = layer
        this.tell()
      } else if (this.desk) {
        this.overlay = null
        const view = viewOf(location.hash)
        if (view.name !== "list" && !sameView(view, this.view))
          this.desk.update((s) => openView(s, view, { fromShell: true }))
        this.followDesk(true)
      } else {
        this.overlay = null
        this.show(viewOf(location.hash), this.stepKind(was, this.depth))
      }
    })
  }

  getView = () => this.view

  getMove = () => this.move

  getOverlay = () => this.overlay

  getStack = (): Overlay[] => {
    if (this.stackFor !== this.overlay || this.stackAt !== this.depth) {
      const top = this.overlay
      let stack: Overlay[] = top ? [top] : []
      if (
        top &&
        (top.name === "file" ||
          top.name === "diff" ||
          top.name === "browse" ||
          top.name === "viewer")
      ) {
        for (let d = this.depth - 1; d > 0; d--) {
          const under = this.overlays.get(d)
          if (!under || under.name === "files" || under.name === "viewer") break
          if (
            under.name === "browse" &&
            stack[0].name === "browse" &&
            stack[0].chatId === under.chatId
          )
            continue
          stack = [under, ...stack]
        }
      }
      this.stack = stack
      this.stackFor = top
      this.stackAt = this.depth
    }
    return this.stack
  }

  openOverlay(layer: Overlay, { replace = false } = {}) {
    if (this.toDesk(layer, replace)) return
    const at = replace && this.overlay ? this.depth : ++this.depth
    this.forgetFrom(replace && this.overlay ? at + 1 : at)
    const under = addressOf(this.view)
    const address =
      (under.includes("#") ? under : under + "#") + layerPart(layer, at)
    if (replace && this.overlay)
      history.replaceState({ depth: at, overlay: true }, "", address)
    else history.pushState({ depth: at, overlay: true }, "", address)
    this.overlays.set(at, layer)
    this.overlay = layer
    this.tell()
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  setDesk(desk: DeskStore | null) {
    this.unDesk?.()
    this.unDesk = null
    this.desk = desk
    if (!desk) return
    const here = this.view
    if (here.name !== "list")
      desk.update((s) => openView(s, here, { fromShell: true }))
    this.unDesk = desk.subscribe(() => this.followDesk())
    this.followDesk(true)
  }

  setSide(side: SideStore | null) {
    this.side = side
    if (side && this.overlay && this.toDesk(this.overlay)) {
      this.overlay = null
      history.replaceState({ depth: this.depth }, "", addressOf(this.view))
      this.tell()
    }
  }

  private toDesk(layer: Overlay, replace = false): boolean {
    const side = this.side
    if (!this.desk || !side) return false
    if (isSideLayer(layer)) {
      side.update((s) => openSide(s, layer, { replace }))
      return true
    }
    if (layer.name === "browse") {
      const changes = layer.tab === "changes"
      this.desk.update((s) => showActivity(s, changes ? "changes" : "files"))
      if (!changes)
        side.update((s) =>
          setBrowse(s, {
            chatId: layer.chatId,
            tab: layer.tab === "recent" ? "recent" : "folder",
            dir: layer.dir,
          })
        )
      return true
    }
    return false
  }

  private followDesk(always = false) {
    if (!this.desk) return
    const view = focusedView(this.desk.get())
    if (!always && sameView(view, this.view)) return
    this.view = view
    this.side?.update((s) =>
      closeFilesOfOthers(s, view.name === "chat" ? view.id : "")
    )
    if (!this.overlay)
      history.replaceState({ depth: this.depth }, "", addressOf(view))
    this.tell()
  }

  goFromShell(view: View) {
    if (!this.desk) return this.go(view)
    this.overlay = null
    this.desk.update((s) => openView(s, view, { fromShell: true }))
    this.followDesk(true)
  }

  go(view: View, { replace = false } = {}) {
    if (this.desk) {
      forgetScroll(tabScrollKey(view))
      this.overlay = null
      this.desk.update((s) => openView(s, view, { replace }))
      this.followDesk(true)
      return
    }
    this.overlay = null
    if (replace)
      history.replaceState({ depth: this.depth }, "", addressOf(view))
    else {
      history.pushState({ depth: ++this.depth }, "", addressOf(view))
      this.forgetFrom(this.depth)
    }
    this.show(view, replace ? "replace" : "forward")
  }

  askedFrom = (): string | null => (this.desk ? this.desk.get().focused : null)

  started(id: string, from: string | null) {
    const view: View = { name: "chat", id }
    if (!this.desk) return this.go(view, { replace: this.view.name !== "list" })
    this.overlay = null
    this.desk.update((s) => openView(s, view, { replace: !!from, from }))
    this.followDesk(true)
  }

  back() {
    if (this.desk && !this.overlay) this.desk.update(backIn)
    else if (this.depth > 0) {
      this.ownBackAt = Date.now()
      history.back()
    } else this.go({ name: "list" }, { replace: true })
  }

  private stepKind(from: number, to: number): MoveKind {
    const appStepped = Date.now() - this.ownBackAt < 1500
    this.ownBackAt = 0
    const nav = globalThis.navigator
    const uaTransition = this.uaTransition
    this.uaTransition = false
    return browserAnimates({
      ios: isIos(nav?.userAgent ?? "", nav?.maxTouchPoints ?? 0),
      appStepped,
      uaTransition,
    })
      ? "none"
      : popMove(from, to)
  }

  private forgetFrom(depth: number) {
    for (const d of [...this.overlays.keys()])
      if (d >= depth) this.overlays.delete(d)
  }

  private show(view: View, kind: MoveKind = "none") {
    if (!sameView(view, this.view)) this.move = { id: this.move.id + 1, kind }
    this.view = view
    this.tell()
  }

  private tell() {
    for (const listener of this.listeners) listener()
  }
}

export const navigation = new Navigation()
