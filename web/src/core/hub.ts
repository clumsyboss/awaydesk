import type {
  Accounts,
  AccountSetting,
  AccountsOverview,
  AutoContinue,
  Agent,
  Answers,
  ChatEvent,
  ExportedChat,
  SavedPrompt,
  SearchResult,
  Device,
  FullInput,
  FullResult,
  PairCode,
  Schedule,
  Session,
  SignIn,
  SignInKind,
  WaitingChat,
} from "./types"
import { createMissed } from "./missed"
import { pairingWords } from "./confirmations"
import type { PairTicket, Via } from "./pairing"
import { parsePipe, type PipeState } from "./phone-access"
import { appsApi, sharedFrom, type SharedApp } from "./apps"
import { setPcNames } from "./local-links.js"
import {
  appendOutput,
  endRun,
  mergeLog,
  pcApi,
  withRun,
  type PcAccess,
  type Run,
} from "./pc"
import { createRequests, fileApi } from "./files"
import { gitApi } from "./scm"
import type { MetaMap } from "./chat-meta"
import { earlierRequest, pagingOf, withEarlier, type Paging } from "./paging"
import type { PinNote, PinWait } from "./pinning"
import {
  clearShown,
  subscribe,
  unsubscribe,
  type PushPrefs,
  type PushState,
} from "./push"

export type OpenChat = {
  id: string
  events: ChatEvent[]
  live: string
  missing: boolean
  agent?: Agent
  tasks?: ChatEvent[]
  loaded?: number
  paging?: Paging
}

export type HubState = {
  connected: boolean
  ready: boolean
  pcName: string | null
  sessions: Session[]
  agents: Agent[]
  away: boolean
  accounts: Accounts
  overview: AccountsOverview | null
  accountBusy: string | null
  devices: Device[]
  me: string | null
  defaultCwd: string
  pairCode: PairCode | null
  via: Via | null
  pipe: boolean
  phoneAccess: PipeState | null
  chat: OpenChat | null
  push: PushState
  signin: SignIn | null
  sharing: SharedApp[] | null
  pc: PcAccess | null
  runs: Run[]
  runOutput: Record<string, string>
  chatMeta: MetaMap
  prompts: SavedPrompt[]
  waiting: WaitingChat[] | null
  schedules: Schedule[]
  pcTimeZone: string | null
  pinWaits: PinWait[]
  pinNotes: Record<string, PinNote>
}

export type ScheduleReply =
  { ok: true; at: number } | { ok: false; text: string }

export type Notice =
  | { type: "started"; id: string; from: string | null }
  | { type: "error"; text: string }
  | { type: "pushTested"; ok: boolean }
  | { type: "deviceAdded"; name: string }
  | { type: "info"; title: string; text: string }
  | { type: "scheduled"; at: number }
  | { type: "accountDone"; ok: boolean; text: string }
  | ({ type: "pinResult" } & Omit<PinNote, "at">)
  | {
      type: "signinDone"
      name: string | null
      ok: boolean
      text: string
      differentAccount: string | null
    }

export type NewChat = {
  text: string
  attachments: string[]
  cwd: string
  model: string
  mode: string
  account: string
}

const RECONNECT_MS = 2000
const RESULTS_KEPT = 60
const RESULT_WAIT_MS = 20000
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024
const MAX_TEXT_SENT = 200 * 1024 + 1

export const agentKey = (chatId: string, ref: string) => `a:${chatId}/${ref}`

const initialState: HubState = {
  connected: false,
  ready: false,
  pcName: null,
  sessions: [],
  agents: [],
  away: false,
  accounts: { live: null, others: [], needPinning: [] },
  overview: null,
  accountBusy: null,
  devices: [],
  me: null,
  defaultCwd: "",
  pairCode: null,
  via: null,
  pipe: false,
  phoneAccess: null,
  chat: null,
  push: {
    key: null,
    on: false,
    prefs: {
      needsYou: true,
      finished: true,
      onlyWhenAway: true,
      logins: true,
      limits: true,
      scheduled: true,
    },
  },
  signin: null,
  sharing: null,
  pc: null,
  runs: [],
  runOutput: {},
  chatMeta: {},
  prompts: [],
  waiting: null,
  schedules: [],
  pcTimeZone: null,
  pinWaits: [],
  pinNotes: {},
}

export class Hub {
  private state = initialState
  private listeners = new Set<() => void>()
  private noticeListeners = new Set<(n: Notice) => void>()
  private ws: WebSocket | null = null
  private pendingDelta = ""
  private deltaFrame = 0
  private pairCodeTimer: ReturnType<typeof setTimeout> | undefined
  private reopen: (() => void) | null = null
  private origin: () => string | null = () => null
  private starts: { from: string | null; at: number }[] = []
  private reasked: string | null = null
  private results = new Map<string, FullResult>()
  private inputs = new Map<string, Promise<FullInput>>()
  private inputAsks = new Map<string, (r: FullInput) => void>()
  private missed = createMissed()
  private resultAsks = new Map<
    string,
    { resolve: (r: FullResult) => void; timer: ReturnType<typeof setTimeout> }[]
  >()

  private requests = createRequests((m) => this.send(m))
  files = fileApi(this.requests)
  git = gitApi(this.requests)
  apps = appsApi(this.requests)
  pc = pcApi(this.requests)
  private holding = new Map<string, string[]>()
  private asks = new Map<
    string,
    {
      resolve: (m: Record<string, unknown>) => void
      reject: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private askCount = 0

  getState = () => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  onNotice(listener: (n: Notice) => void) {
    this.noticeListeners.add(listener)
    return () => void this.noticeListeners.delete(listener)
  }

  connect() {
    const scheme = location.protocol === "https:" ? "wss://" : "ws://"
    const ws = new WebSocket(scheme + location.host + "/ws")
    this.ws = ws
    ws.onopen = () => {
      this.set({ connected: true })
      this.sendVisible()
      if (this.state.chat) this.reopen?.()
    }
    ws.onclose = () => {
      this.set({ connected: false })
      setTimeout(() => this.connect(), RECONNECT_MS)
    }
    ws.onmessage = (e) => {
      try {
        this.receive(JSON.parse(e.data))
      } catch {
      }
    }
  }

  loadEarlier() {
    const chat = this.state.chat
    const ask = chat && earlierRequest(chat.id, chat.paging)
    if (!chat || !ask || !chat.paging) return
    this.setChat(chat.id, { paging: { ...chat.paging, loading: true } })
    this.send(ask)
  }

  open(id: string) {
    this.show(id, () => this.send({ type: "open", id }))
  }

  openAgent(chatId: string, ref: string) {
    this.show(agentKey(chatId, ref), () =>
      this.send({ type: "openAgent", chatId, ref })
    )
  }

  toolInput(chatId: string, id: string): Promise<FullInput> {
    const key = chatId + "|" + id
    const known = this.inputs.get(key)
    if (known) return known
    const ask = new Promise<FullInput>((resolve) => {
      const timer = setTimeout(() => {
        this.inputAsks.delete(key)
        this.inputs.delete(key)
        resolve({ missing: true })
      }, RESULT_WAIT_MS)
      this.inputAsks.set(key, (r) => {
        clearTimeout(timer)
        resolve(r)
      })
      this.send({ type: "toolInput", chatId, id })
    })
    this.inputs.set(key, ask)
    while (this.inputs.size > RESULTS_KEPT)
      this.inputs.delete(this.inputs.keys().next().value as string)
    return ask
  }

  toolResult(chatId: string, id: string): Promise<FullResult> {
    const key = chatId + "|" + id
    const known = this.results.get(key)
    if (known) return Promise.resolve(known)
    if (this.missed.has(chatId, id, this.state.chat?.events.length ?? 0))
      return Promise.resolve({ missing: true })
    return new Promise((resolve) => {
      const asks = this.resultAsks.get(key) ?? []
      const ask = {
        resolve,
        timer: setTimeout(() => {
          this.resultAsks.set(
            key,
            (this.resultAsks.get(key) ?? []).filter((a) => a !== ask)
          )
          resolve({ missing: true })
        }, RESULT_WAIT_MS),
      }
      asks.push(ask)
      this.resultAsks.set(key, asks)
      if (asks.length === 1) this.send({ type: "toolResult", chatId, id })
    })
  }

  close() {
    this.reopen = null
    this.set({ chat: null })
  }

  start(chat: NewChat) {
    if (this.send({ type: "start", ...chat })) this.startAsked()
  }

  setOrigin(origin: () => string | null) {
    this.origin = origin
  }

  private startAsked() {
    const now = Date.now()
    this.starts = this.starts.filter((a) => now - a.at < 120e3)
    this.starts.push({ from: this.origin(), at: now })
  }

  message(session: Session, text: string, attachments: string[] = []) {
    this.send({
      type: session.readonly ? "say" : "send",
      id: session.id,
      text,
      attachments,
    })
  }

  schedule(
    session: Session,
    o: { at: number; text: string; attachments?: string[]; reset?: boolean }
  ): Promise<ScheduleReply> {
    return this.ask((req) => ({
      type: "schedule",
      req,
      id: session.id,
      at: o.at,
      text: o.text,
      attachments: o.attachments ?? [],
      reset: o.reset === true,
    }))
  }

  editSchedule(
    id: string,
    patch: { at?: number; text?: string }
  ): Promise<ScheduleReply> {
    return this.ask((req) => ({ type: "scheduleEdit", req, id, ...patch }))
  }

  private ask(
    make: (req: string) => Record<string, unknown>
  ): Promise<ScheduleReply> {
    const req = Math.random().toString(36).slice(2, 12)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.asked.delete(req)
        resolve({
          ok: false,
          text: "The hub didn’t answer. Your message is still here: try again.",
        })
      }, 20000)
      this.asked.set(req, (r) => {
        clearTimeout(timer)
        resolve(r)
      })
      this.send(make(req))
    })
  }

  private asked = new Map<string, (r: ScheduleReply) => void>()

  private answered(m: { req?: unknown }, r: ScheduleReply) {
    const done = typeof m.req === "string" ? this.asked.get(m.req) : undefined
    if (!done) return false
    this.asked.delete(m.req as string)
    done(r)
    return true
  }

  cancelSchedule(id: string) {
    this.send({ type: "scheduleCancel", id })
  }

  continueHere(id: string, text: string, attachments: string[] = []) {
    if (this.send({ type: "continue", id, text, attachments }))
      this.startAsked()
  }

  resume(id: string, text: string, attachments: string[] = []) {
    if (this.send({ type: "resume", id, text, attachments })) this.startAsked()
  }

  stop(id: string) {
    this.send({ type: "stop", id })
  }

  answer(id: string, reqId: string, allow: boolean) {
    this.send({ type: "answer", id, reqId, allow })
  }

  answerQuestions(
    id: string,
    reqId: string,
    answers: Answers,
    notes: Record<string, string>
  ) {
    this.send({ type: "answerForm", id, reqId, answers, notes })
  }

  setAway(on: boolean) {
    this.set({ away: on })
    this.send({ type: "away", on })
  }

  newPairCode() {
    this.send({ type: "pairCode" })
  }

  requestPairTicket(): Promise<PairTicket> {
    return this.request<PairTicket>("pairTicket")
  }

  refreshPhoneAccess(): Promise<PipeState> {
    return this.request<PipeState>("pipe")
  }

  setPhoneAccess(on: boolean): Promise<PipeState> {
    return this.request<PipeState>("pipeSet", { on })
  }

  resetPhoneAddress(): Promise<PipeState> {
    return this.request<PipeState>("pipeReset")
  }

  async enablePush(prefs: PushPrefs) {
    const key = this.state.push.key
    if (!key) throw new Error("The hub hasn't said how to subscribe yet.")
    const subscription = await subscribe(key)
    this.send({ type: "pushOn", subscription, prefs })
  }

  async disablePush() {
    this.send({ type: "pushOff" })
    await unsubscribe().catch(() => {})
  }

  setPushPrefs(prefs: PushPrefs) {
    this.set({ push: { ...this.state.push, prefs } })
    this.send({ type: "pushPrefs", prefs })
  }

  testPush() {
    this.send({ type: "pushTest" })
  }

  switchAccount(name: string) {
    this.set({ accountBusy: name })
    this.send({ type: "switchAccount", name })
  }

  startSession(name: string) {
    this.set({ accountBusy: name })
    this.send({ type: "startSession", name })
  }

  setAccountSetting(name: string, setting: AccountSetting) {
    this.set({ accountBusy: name })
    this.send({ type: "accountSetting", name, ...setting })
  }

  setAutoContinue(
    settings: Partial<Pick<AutoContinue, "mode" | "pick" | "early">>
  ) {
    this.set({ accountBusy: "*" })
    this.send({ type: "autoContinue", settings })
  }

  stopWaiting(id: string) {
    this.send({ type: "stopWaiting", id })
  }

  updateUsage() {
    this.set({ accountBusy: "*" })
    this.send({ type: "updateUsage" })
  }

  signIn(name: string, kind: SignInKind) {
    this.send({ type: "signIn", name, kind })
  }

  sendSignInCode(code: string) {
    this.send({ type: "signInCode", code })
  }

  cancelSignIn() {
    this.send({ type: "signInCancel" })
  }

  async refreshRuns() {
    const r = await this.pc.runs()
    if (r.ok) this.set({ runs: r.runs })
    return r
  }

  async loadRun(runId: string) {
    this.holding.set(runId, [])
    const r = await this.pc.log(runId)
    const pieces = this.holding.get(runId) ?? []
    this.holding.delete(runId)
    if (!r.ok) return r
    const { output, ...run } = r
    this.set({
      runs: withRun(this.state.runs, run as unknown as Run),
      runOutput: {
        ...this.state.runOutput,
        [runId]: mergeLog(output ?? "", pieces),
      },
    })
    return r
  }

  noteRun(run: Run) {
    this.set({ runs: withRun(this.state.runs, run) })
  }

  request<T = Record<string, unknown>>(
    type: string,
    body: Record<string, unknown> = {},
    waitMs = RESULT_WAIT_MS
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.ws?.readyState !== WebSocket.OPEN)
        return reject(new Error("Not connected to the PC."))
      const reqId = "p" + ++this.askCount
      const timer = setTimeout(() => {
        this.asks.delete(reqId)
        reject(
          new Error("The PC didn't answer. Check the connection and try again.")
        )
      }, waitMs)
      this.asks.set(reqId, {
        resolve: resolve as (m: Record<string, unknown>) => void,
        reject,
        timer,
      })
      this.send({ type, reqId, ...body })
    })
  }

  async setChatMeta(
    key: string,
    change: { label?: string | null; archived?: boolean; favourite?: boolean }
  ) {
    const { meta } = await this.request<{ meta: MetaMap }>("chatMeta", {
      key,
      ...change,
    })
    if (meta && typeof meta === "object") this.set({ chatMeta: meta })
  }

  async loadPrompts() {
    const { prompts } = await this.request<{ prompts: SavedPrompt[] }>(
      "prompts"
    )
    if (Array.isArray(prompts)) this.set({ prompts })
  }

  async savePrompt(p: { id?: string; title: string; text: string }) {
    const { prompt } = await this.request<{ prompt: SavedPrompt }>(
      "promptSave",
      p
    )
    if (prompt) {
      const others = this.state.prompts.filter((x) => x.id !== prompt.id)
      this.set({ prompts: [...others, prompt] })
    }
  }

  async deletePrompt(id: string) {
    await this.request("promptDelete", { id })
    this.set({ prompts: this.state.prompts.filter((x) => x.id !== id) })
  }

  search(query: string, chatId?: string) {
    return this.request<SearchResult>(
      "search",
      { query, ...(chatId ? { chatId } : {}) },
      30000
    )
  }

  exportChat(chatId: string) {
    return this.request<ExportedChat>(
      "exportChat",
      { chatId, format: "md" },
      60000
    )
  }

  pinChat(chatId: string, account: string) {
    this.send({ type: "pinChat", chatId, account })
  }

  unpinChat(chatId: string) {
    this.send({ type: "unpinChat", chatId })
  }

  dismissPinNote(chatId: string) {
    const rest = { ...this.state.pinNotes }
    delete rest[chatId]
    this.set({ pinNotes: rest })
  }

  removeDevice(id: string) {
    this.send({ type: "removeDevice", id })
  }

  reportVisibility() {
    this.sendVisible()
  }

  private sendVisible() {
    const visible = document.visibilityState === "visible"
    this.send({ type: "visible", on: visible })
    if (visible) clearShown().catch(() => {})
  }

  private send(message: Record<string, unknown>): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    const text = message.text
    const json = JSON.stringify(
      typeof text === "string" && text.length > MAX_TEXT_SENT
        ? { ...message, text: text.slice(0, MAX_TEXT_SENT) }
        : message
    )
    if (json.length * 3 > MAX_MESSAGE_BYTES && new TextEncoder().encode(json).length > MAX_MESSAGE_BYTES)
      return false
    this.ws.send(json)
    return true
  }

  private show(id: string, ask: () => void) {
    if (this.state.chat?.id === id) return
    this.reopen = ask
    this.reasked = null
    this.set({ chat: { id, events: [], live: "", missing: false } })
    ask()
  }

  private set(patch: Partial<HubState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  private notify(notice: Notice) {
    for (const listener of this.noticeListeners) listener(notice)
  }

  private setChat(id: string, patch: Partial<OpenChat>) {
    const chat = this.state.chat
    if (chat?.id === id) this.set({ chat: { ...chat, ...patch } })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private receive(m: any) {
    if (m.type === "pipe") {
      const p = parsePipe(m)
      if (p) this.set({ phoneAccess: p })
    }
    const ask = m.reqId ? this.asks.get(m.reqId) : undefined
    if (ask && typeof m.type === "string" &&
      (m.type.endsWith("Result") || m.type === "pairTicket" || m.type === "pipe")) {
      clearTimeout(ask.timer)
      this.asks.delete(m.reqId)
      if (m.ok === false) {
        const err = new Error(
          m.error || "The PC couldn't do that."
        ) as Error & {
          replaced?: boolean
        }
        err.replaced = !!m.replaced
        ask.reject(err)
      } else ask.resolve(m)
      return
    }
    switch (m.type) {
      case "hello":
        setPcNames(m.pcName)
        this.set({
          ready: true,
          pcName: typeof m.pcName?.host === "string" ? m.pcName.host : null,
          sessions: m.sessions,
          away: !!m.away,
          accounts: m.accounts,
          overview: m.overview ?? null,
          devices: m.devices,
          me: m.me,
          via: m.via === "pipe" || m.via === "tailnet" ? m.via : "local",
          pipe: !!m.pipe,
          defaultCwd: m.defaults.cwd,
          agents: m.agents ?? [],
          push: m.push ?? this.state.push,
          signin: m.signin ?? null,
          sharing: m.sharing ? sharedFrom(m.sharing) : this.state.sharing,
          pc: m.pc ?? null,
          chatMeta:
            m.chatMeta && typeof m.chatMeta === "object" ? m.chatMeta : {},
          waiting: m.waiting ?? null,
          schedules: m.schedules ?? [],
          pcTimeZone: typeof m.timeZone === "string" ? m.timeZone : null,
          pinWaits: m.pinning ?? [],
        })
        this.loadPrompts().catch(() => {})
        break
      case "chatMeta":
        if (m.meta && typeof m.meta === "object") this.set({ chatMeta: m.meta })
        break
      case "prompts":
        if (Array.isArray(m.prompts)) this.set({ prompts: m.prompts })
        break
      case "pcAccess":
        this.set({
          pc: {
            screen: !!m.screen,
            clipboard: !!m.clipboard,
            actions: !!m.actions,
            clipboardPipe: !!m.clipboardPipe,
          },
        })
        break
      case "actionOutput": {
        const held = this.holding.get(m.runId)
        if (held) held.push(m.chunk)
        else
          this.set({
            runOutput: {
              ...this.state.runOutput,
              [m.runId]: appendOutput(
                this.state.runOutput[m.runId] ?? "",
                m.chunk
              ),
            },
          })
        break
      }
      case "actionEnd":
        this.set({ runs: endRun(this.state.runs, m) })
        break
      case "schedules":
        this.set({ schedules: m.schedules ?? [] })
        break
      case "waiting":
        this.set({ waiting: m.waiting ?? null })
        break
      case "pinning":
        this.set({ pinWaits: m.pinning ?? [] })
        break
      case "pinResult": {
        const note: PinNote = {
          chatId: m.chatId,
          kind: m.kind,
          ok: !!m.ok,
          state: m.state,
          text: m.text,
          at: Date.now(),
        }
        this.set({
          pinWaits: this.state.pinWaits.filter((w) => w.chatId !== m.chatId),
          pinNotes: m.chatId
            ? { ...this.state.pinNotes, [m.chatId]: note }
            : this.state.pinNotes,
        })
        this.notify({ ...note, type: "pinResult" })
        break
      }
      case "sessions": {
        const before = this.state.sessions
        this.set({ sessions: m.sessions })
        const chat = this.state.chat
        const listed = (list: Session[]) =>
          !!chat && list.some((x) => x.id === chat.id)
        if (chat?.missing && listed(m.sessions) && !listed(before))
          this.reopen?.()
        break
      }
      case "accounts":
        this.set({ accounts: m.accounts, overview: m.overview })
        break
      case "agents":
        this.set({ agents: m.agents })
        break
      case "history":
        if (
          m.missing &&
          this.state.chat?.id === m.id &&
          this.reasked !== m.id &&
          this.state.sessions.some((x) => x.id === m.id)
        ) {
          this.reasked = m.id
          this.reopen?.()
        }
        this.dropDelta()
        this.setChat(m.id, {
          events: m.events,
          live: m.live || "",
          missing: !!m.missing,
          agent: m.agent,
          loaded: this.state.chat?.loaded ?? m.events.length,
          paging: pagingOf(m),
        })
        break
      case "earlier": {
        const chat = this.state.chat
        if (!chat || chat.id !== m.id || !chat.paging) break
        this.setChat(m.id, withEarlier(chat.events, chat.paging, m))
        break
      }
      case "toolResult":
        this.gotResult(m)
        break
      case "tasks":
        if (Array.isArray(m.steps)) this.setChat(m.id, { tasks: m.steps })
        break
      case "toolInput":
        this.gotInput(m)
        break
      case "event":
        this.addEvent(m.id, m.event)
        break
      case "delta":
        this.addDelta(m.id, m.text)
        break
      case "away":
        this.set({ away: !!m.on })
        break
      case "devices":
        this.set({ devices: m.devices, me: m.me })
        break
      case "push":
        this.set({ push: { key: m.key, on: !!m.on, prefs: m.prefs } })
        break
      case "accountDone":
        this.set({ accountBusy: null })
        this.notify({ type: "accountDone", ok: !!m.ok, text: m.text })
        break
      case "signin":
        this.set({ signin: m.signin ?? null })
        break
      case "sharing":
        this.set({ sharing: sharedFrom(m.apps) })
        break
      case "signinDone":
        this.notify({
          type: "signinDone",
          name: m.name ?? null,
          ok: !!m.ok,
          text: m.text,
          differentAccount: m.differentAccount ?? null,
        })
        break
      case "pushTested":
        this.notify({ type: "pushTested", ok: !!m.ok })
        break
      case "scheduled":
        this.answered(m, { ok: true, at: m.at })
        this.notify({ type: "scheduled", at: m.at })
        break
      case "scheduleSaved":
        this.answered(m, { ok: true, at: m.at })
        break
      case "deviceAdded":
        if (m.device?.id !== this.state.me)
          this.notify({ type: "deviceAdded", name: String(m.device?.name ?? "") })
        break
      case "notice":
        if (typeof m.text === "string")
          this.notify({ type: "info", title: pairingWords.pausedTitle, text: m.text })
        break
      case "pairCode":
        this.showPairCode({ code: m.code, expiresAt: m.expiresAt })
        break
      case "started":
        this.notify({
          type: "started",
          id: m.id,
          from: this.starts.shift()?.from ?? null,
        })
        break
      case "signedOut":
        location.reload()
        break
      case "error":
        if (!this.answered(m, { ok: false, text: m.text })) {
          this.starts.shift()
          this.notify({ type: "error", text: m.text })
        }
        break
      default:
        this.requests.receive(m)
        break
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gotInput(m: any) {
    const key = m.chatId + "|" + m.id
    this.inputAsks.get(key)?.({
      input: m.input,
      cut: m.cut,
      missing: m.missing,
    })
    this.inputAsks.delete(key)
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private gotResult(m: any) {
    const key = m.chatId + "|" + m.id
    const result = { ...m }
    delete result.type
    delete result.chatId
    delete result.id
    if (result.missing)
      this.missed.remember(m.chatId, m.id, this.state.chat?.events.length ?? 0)
    else {
      this.results.set(key, result)
      while (this.results.size > RESULTS_KEPT)
        this.results.delete(this.results.keys().next().value as string)
    }
    for (const ask of this.resultAsks.get(key) ?? []) {
      clearTimeout(ask.timer)
      ask.resolve(result)
    }
    this.resultAsks.delete(key)
  }

  private showPairCode(pairCode: PairCode) {
    clearTimeout(this.pairCodeTimer)
    this.set({ pairCode })
    this.pairCodeTimer = setTimeout(
      () => this.set({ pairCode: null }),
      Math.max(0, pairCode.expiresAt - Date.now())
    )
  }

  private addEvent(id: string, event: ChatEvent) {
    const chat = this.state.chat
    if (chat?.id !== id) return
    const replacesLive = event.kind === "assistant" || event.kind === "done"
    if (replacesLive) this.dropDelta()
    this.setChat(id, {
      events: [...chat.events, event],
      live: replacesLive ? "" : chat.live,
    })
  }

  private addDelta(id: string, text: string) {
    if (this.state.chat?.id !== id) return
    this.pendingDelta += text
    if (this.deltaFrame) return
    this.deltaFrame = requestAnimationFrame(() => {
      this.deltaFrame = 0
      const chat = this.state.chat
      if (chat?.id === id)
        this.setChat(id, { live: chat.live + this.pendingDelta })
      this.pendingDelta = ""
    })
  }

  private dropDelta() {
    cancelAnimationFrame(this.deltaFrame)
    this.deltaFrame = 0
    this.pendingDelta = ""
  }
}

export const hub = new Hub()
document.addEventListener("visibilitychange", () => hub.reportVisibility())
