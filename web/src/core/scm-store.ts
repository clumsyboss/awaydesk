import {
  appendLog,
  MIN_GAP_MS,
  mergeLog,
  summaryProblem,
  type GitApi,
  type ScmChanges,
  type ScmCommit,
  type ScmLogPage,
  type ScmSummary,
} from "./scm"

export type CommitState =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "done"; data: ScmCommit }

export type ChatScm = {
  summary: ScmSummary | null
  changes: ScmChanges | null
  log: ScmLogPage | null
  error: string | null
  refreshing: boolean
  version: number
  moreLoading: boolean
  moreError: string | null
  commits: Record<string, CommitState>
}

export type ScmState = { chats: Record<string, ChatScm>; watching: string | null }

export type Why = "open" | "manual" | "step"

const EMPTY: ChatScm = {
  summary: null,
  changes: null,
  log: null,
  error: null,
  refreshing: false,
  version: 0,
  moreLoading: false,
  moreError: null,
  commits: {},
}

const MAX_COMMITS = 50

export type Clock = {
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (t: unknown) => void
}

const REAL_CLOCK: Clock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

export function createScm(api: GitApi, clock: Clock = REAL_CLOCK) {
  let state: ScmState = { chats: {}, watching: null }
  const listeners = new Set<() => void>()
  const lastStart = new Map<string, number>()
  const inflight = new Set<string>()
  const failed = new Set<string>()
  const trailing = new Map<string, unknown>()
  const dirty = new Set<string>()
  const held = new Set<string>()
  const holdKey = (chatId: string, id: string) => chatId + "|" + id

  const change = (chatId: string, f: (c: ChatScm) => ChatScm) => {
    const old = state.chats[chatId] ?? EMPTY
    state = { ...state, chats: { ...state.chats, [chatId]: f(old) } }
    for (const l of listeners) l()
  }

  async function run(chatId: string) {
    lastStart.set(chatId, clock.now())
    inflight.add(chatId)
    change(chatId, (c) => ({ ...c, refreshing: true }))
    let error: string | null = null
    const summary = await api.summary(chatId)
    if (!summary.ok) {
      error = summary.error
      change(chatId, (c) => ({ ...c, refreshing: false, error }))
    } else if (summaryProblem(summary)) {
      change(chatId, (c) => ({
        ...c,
        refreshing: false,
        error: null,
        summary,
        changes: null,
        log: null,
        version: c.version + 1,
      }))
    } else {
      const [status, log] = await Promise.all([
        api.status(chatId),
        api.log(chatId, 0),
      ])
      if (!status.ok) error = status.error
      else if (!log.ok) error = log.error
      change(chatId, (c) => ({
        ...c,
        refreshing: false,
        error,
        summary,
        changes: status.ok ? status : c.changes,
        log: log.ok
          ? sameBranch(c.summary, summary)
            ? mergeLog(c.log, log)
            : log
          : c.log,
        version: c.version + 1,
      }))
    }
    inflight.delete(chatId)
    if (error) failed.add(chatId)
    else failed.delete(chatId)
    if (dirty.delete(chatId) && !error) request(chatId, "step")
  }

  function request(chatId: string, why: Why): boolean {
    if (state.watching !== chatId) return false
    if (why === "step" && failed.has(chatId)) return false
    if (inflight.has(chatId)) {
      if (why === "step") dirty.add(chatId)
      return false
    }
    const wait = (lastStart.get(chatId) ?? -Infinity) + MIN_GAP_MS - clock.now()
    if (wait > 0) {
      if (why !== "step" || trailing.has(chatId)) return false
      trailing.set(
        chatId,
        clock.setTimer(() => {
          trailing.delete(chatId)
          request(chatId, "step")
        }, wait)
      )
      return true
    }
    const t = trailing.get(chatId)
    if (t !== undefined) {
      clock.clearTimer(t)
      trailing.delete(chatId)
    }
    void run(chatId)
    return true
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    watch(chatId: string): () => void {
      state = { ...state, watching: chatId }
      request(chatId, "open")
      return () => {
        if (state.watching === chatId) state = { ...state, watching: null }
        const t = trailing.get(chatId)
        if (t !== undefined) clock.clearTimer(t)
        trailing.delete(chatId)
        dirty.delete(chatId)
      }
    },
    refresh: (chatId: string) => request(chatId, "manual"),
    stepDone: (chatId: string) => request(chatId, "step"),
    async more(chatId: string) {
      const c = state.chats[chatId]
      if (!c?.log?.more || c.moreLoading) return
      change(chatId, (x) => ({ ...x, moreLoading: true, moreError: null }))
      const r = await api.log(chatId, c.log.commits.length)
      change(chatId, (x) => ({
        ...x,
        moreLoading: false,
        moreError: r.ok ? null : r.error,
        log: r.ok && x.log ? appendLog(x.log, r) : x.log,
      }))
    },
    hold(chatId: string, id: string): () => void {
      const key = holdKey(chatId, id)
      held.add(key)
      return () => void held.delete(key)
    },
    async openCommit(chatId: string, id: string) {
      const have = state.chats[chatId]?.commits[id]
      if (have && have.state !== "failed") return
      const set = (s: CommitState) =>
        change(chatId, (c) => {
          const commits = { ...c.commits, [id]: s }
          const keys = Object.keys(commits)
          if (keys.length > MAX_COMMITS) {
            const gone = keys.find(
              (k) =>
                k !== id &&
                commits[k].state !== "loading" &&
                !held.has(holdKey(chatId, k))
            )
            if (gone !== undefined) delete commits[gone]
          }
          return { ...c, commits }
        })
      set({ state: "loading" })
      const r = await api.commit(chatId, id)
      set(r.ok ? { state: "done", data: r } : { state: "failed", error: r.error })
    },
  }
}

export type Scm = ReturnType<typeof createScm>

function sameBranch(old: ScmSummary | null, next: ScmSummary): boolean {
  if (!old || !old.git || !old.repo || !next.git || !next.repo) return true
  return old.branch === next.branch && old.detached === next.detached
}
