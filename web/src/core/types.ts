export type Status =
  | "starting"
  | "working"
  | "waiting"
  | "idle"
  | "ended"
  | "failed"
  | "open"
  | "closed"

export type PinWhy = "none" | "ended" | "ending" | "missing"
export type Pickup = {
  account: string | null
  pin: string | null
  why: PinWhy | null
}

export type Session = {
  id: string
  title: string | null
  status: Status
  source?: string
  account?: string | null
  cwd: string
  model?: string | null
  updatedAt: number
  note?: string
  readonly?: boolean
  closed?: boolean
  resumable?: boolean
  pickup?: Pickup
  sessionId?: string
  claudeId?: string | null
  waiting?: WaitingFor
  inbox?: boolean
  pinned?: { name: string; label: string } | null
}

export type ScheduleStatus = "waiting" | "sending" | "sent" | "missed" | "failed"
export type Schedule = {
  id: string
  chat: string
  title: string
  source: string | null
  at: number
  text: string
  attachments: Attachment[]
  kind: "time" | "reset"
  status: ScheduleStatus
  why: string | null
  maybe?: boolean
  folder?: string | null
  doneAt: number | null
}

export type WaitingFor = {
  account: string | null
  waitsFor: string
  resetAt: number
  to: string | null
}

export type WaitingChat = WaitingFor & {
  id: string
  chat: string
  title: string
  continueAt: number
  pinned: boolean
}

export type QuestionOption = {
  label: string
  description?: string
  preview?: string
}
export type Question = {
  question: string
  header?: string
  multiSelect?: boolean
  options: QuestionOption[]
}

export type Settled =
  | "allowed"
  | "denied"
  | "cancelled"
  | "elsewhere"
  | "expired"
  | "answered"
  | "released"
  | "stopped"

export type Answers = Record<string, string | string[]>

export type ChatEvent =
  | {
      kind: "user"
      text: string
      via?: "phone"
      attachments?: Attachment[]
      images?: number
      msg?: string
    }
  | { kind: "assistant"; text: string }
  | { kind: "thinking"; text: string }
  | {
      kind: "tool"
      id?: string
      name: string
      text?: string
      input?: Record<string, unknown>
      cut?: boolean
    }
  | {
      kind: "tool-result"
      id?: string
      ok: boolean
      text?: string
      lines?: number
      more?: boolean
      images?: number
      added?: number
      removed?: number
      change?: "create" | "update"
      replaceAll?: boolean
    }
  | { kind: "line"; text: string; bad?: boolean }
  | { kind: "done"; ok: boolean; text?: string | null; ms?: number | null }
  | { kind: "error"; text: string }
  | {
      kind: "permission"
      reqId: string
      tool?: string
      title: string
      detail?: string
    }
  | { kind: "questions"; reqId: string; questions: Question[]; until?: number }
  | {
      kind: "answer"
      reqId: string
      allow: boolean
      how: Settled
      answers?: Answers
      notes?: Record<string, string>
    }

export type FullInput = {
  input?: Record<string, unknown>
  cut?: boolean
  missing?: boolean
}

export type FullResult = {
  ok?: boolean
  text?: string
  lines?: number
  cut?: boolean
  chars?: number
  images?: { type: string }[]
  missing?: boolean
  kind?: "create" | "update"
  replaceAll?: boolean
  structuredPatch?: {
    oldStart: number
    oldLines: number
    newStart: number
    newLines: number
    lines: string[]
  }[]
  added?: number
  removed?: number
  patchCut?: boolean
}

export type ViewerItem =
  | { kind: "image"; src: string; label?: string }
  | {
      kind: "code"
      text: string
      lang?: string | null
      path?: string
      line?: number
      startAt?: number
    }
export type ViewerSpec = { items: ViewerItem[]; index: number; title?: string }

export type Account = { name: string; label: string }
export type NeedsPinning = Account & { why: PinWhy }
export type Accounts = {
  live: Account | null
  others: Account[]
  needPinning: NeedsPinning[]
}

export type Device = {
  id: string
  name: string
  kind?: "phone" | "tablet" | "computer"
  createdAt: number
  lastSeen: number
}

export type PairCode = {
  code: string
  expiresAt: number
  stopped?: "used" | "tooMany"
}

export type Agent = {
  id: string
  chatId: string
  description: string
  type: string | null
  model: string | null
  effort: string | null
  background: boolean
  parentId: string | null
  toolUseId: string | null
  status: "running" | "done" | "stopped"
  activity: string | null
  startedAt: number
  updatedAt: number
}

export type Attachment = {
  id: string
  name: string
  type?: string
  size?: number
}

export type Limit = { percent: number; resetsAt: string | null }

export type AccountView = {
  name: string
  label: string
  icon: string | null
  color: string | null
  email: string | null
  org: string | null
  live: boolean
  needsLogin: boolean
  pinningLogin: boolean
  pins: string[]
  remote: boolean
  artifacts: boolean
  keepAlive: boolean
  session: Limit | null
  noSession: boolean
  plan: string | null
  loginExpiresAt: number | null
  weekly: Limit | null
  scoped: (Limit & { model: string }) | null
  extra: { used: number; limit: number; currency: string } | null
  fetchedAt: number | null
  logins?: AccountLogins
  pinned?: AccountPins
}

export type AccountsOverview = {
  accounts: AccountView[]
  liveSaved: boolean
  liveEmail: string | null
  canAct: boolean
  canSetPreferences: boolean
  autoContinue: AutoContinue
  canLogins?: boolean
  canSignIn?: boolean
  canPin?: boolean
}

export type AutoContinue = {
  mode: "ask" | "wait" | "switch" | "off"
  pick: "room" | "order"
  order: string[]
  early: number | null
}

export type AccountSetting =
  | { key: "label"; value: string }
  | { key: "color"; value: string | null }
  | { key: "remote" | "artifacts" | "keepAlive"; value: boolean }

export type LoginInfo = {
  expiresAt: number | null
  daysLeft: number | null
  state: "ok" | "soon" | "last-day" | "expired"
}

export type AccountLogins = {
  main: LoginInfo | null
  pinning: LoginInfo | null
}

export type AccountPins = {
  chats: { id: string; title: string | null }[]
  folders: string[]
}

export type SignInKind = "main" | "pinning"

export type SignIn = {
  name: string
  label: string
  kind: SignInKind
  phase: "starting" | "open" | "checking" | "saving"
  url: string | null
  codeSent: boolean
}

export type ChatMeta = {
  label?: string
  archived?: boolean
  favourite?: boolean
  updatedAt?: number
}

export type SavedPrompt = {
  id: string
  title: string
  text: string
  createdAt: number
  updatedAt: number
}

export type SearchHit = {
  chatId: string
  title: string
  account: string | null
  at: number
  snippet: string
  role: "user" | "assistant"
  match: { start: number; end: number }
}

export type SearchResult = { results: SearchHit[]; cut?: boolean }

export type ExportedChat = {
  id: string
  name: string
  size: number
  cut?: boolean
}
