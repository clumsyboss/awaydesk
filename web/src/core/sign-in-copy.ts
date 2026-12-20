export type Copy = { device: string; key: string }

export type Resumed = "ok" | "restored" | "unknown" | "tooMany" | "failed"

export const SIGN_IN_RESTORED =
  "This browser had lost Awaydesk's sign-in, perhaps because a page you opened filled its cookies. Awaydesk put it back."

export const STORE_NAME = "awaydesk-sign-in"
const KEY = /^[a-f0-9]{64}$/
export const RESUME_EVERY_MS = 3000
export const RESUME_AGAIN_MS = RESUME_EVERY_MS
export const RESUME_BUSY_MS = 30 * 1000
export const PICTURE_RETRIES = 3
export const FRESH_MS = 60 * 1000
const NOTICE_EVERY_MS = 24 * 60 * 60 * 1000
const COOKIE_PATHS = /^\/(uploads\/|snapshot\/|screen\/|clip\/|export\/|file$|chat-image$|upload$)/

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">
type Kept = { device: string; key: string; noticeAt?: number; noticeDue?: boolean }

export type SignInDeps = {
  storage: () => Store | null
  fetch: typeof fetch
  now: () => number
  persist?: () => void
}

export const needsCookie = (pathname: string) => COOKIE_PATHS.test(pathname)

export function retryAddress(src: string, base: string): string | null {
  try {
    const u = new URL(src, base)
    if (u.origin !== new URL(base).origin || !needsCookie(u.pathname)) return null
    const r = u.searchParams.get("r")
    const done = r === null ? 0 : /^[1-9]$/.test(r) ? Number(r) : PICTURE_RETRIES
    if (done >= PICTURE_RETRIES) return null
    u.searchParams.set("r", String(done + 1))
    return u.pathname + u.search
  } catch {
    return null
  }
}

export function createSignInCopy(deps: SignInDeps) {
  let inFlight: Promise<Resumed | "none"> | null = null
  let last: { at: number; result: Resumed } | null = null
  let confirmedAt = -Infinity
  let persisted = false

  const raw = (): Kept | null => {
    try {
      const t = deps.storage()?.getItem(STORE_NAME)
      const k = t ? (JSON.parse(t) as Kept) : null
      return k && typeof k.device === "string" && k.device && typeof k.key === "string" && KEY.test(k.key) ? k : null
    } catch {
      return null
    }
  }
  const write = (k: Kept): boolean => {
    try {
      const s = deps.storage()
      if (!s) return false
      s.setItem(STORE_NAME, JSON.stringify(k))
      return true
    } catch {
      return false
    }
  }
  const forget = () => {
    try {
      deps.storage()?.removeItem(STORE_NAME)
    } catch {
    }
  }
  const read = (): Copy | null => {
    const k = raw()
    return k ? { device: k.device, key: k.key } : null
  }

  async function resume(copy: Copy): Promise<Resumed> {
    let res: Response
    try {
      res = await deps.fetch("/resume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: copy.key }),
        credentials: "same-origin",
        cache: "no-store",
      })
    } catch {
      return "failed"
    }
    let body: { ok?: unknown; restored?: unknown; reason?: unknown } | null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    if (res.status === 200 && body?.ok === true) return body.restored === true ? "restored" : "ok"
    if (res.status === 403 && body?.reason === "unknown") return "unknown"
    if (res.status === 429) return "tooMany"
    return "failed"
  }

  function ensureCookie(o?: { again?: boolean }): Promise<Resumed | "none"> {
    const copy = read()
    if (!copy) return Promise.resolve("none")
    if (inFlight) return inFlight
    if (!o?.again && last && deps.now() - last.at < RESUME_EVERY_MS) return Promise.resolve(last.result)
    const run = (async () => {
      const result = await resume(copy)
      last = { at: deps.now(), result }
      if (result === "ok" || result === "restored") confirmedAt = deps.now()
      if (result === "unknown") {
        const now = read()
        if (now && now.key === copy.key) forget()
      }
      if (result === "restored") {
        const k = raw()
        if (k && k.key === copy.key && !(deps.now() - (k.noticeAt ?? -Infinity) < NOTICE_EVERY_MS))
          write({ ...k, noticeAt: deps.now(), noticeDue: true })
      }
      return result
    })()
    inFlight = run
    run.then(
      () => {
        if (inFlight === run) inFlight = null
      },
      () => {
        if (inFlight === run) inFlight = null
      }
    )
    return run
  }

  return {
    read,
    forget,

    keep(device: string, key: string): boolean {
      if (typeof device !== "string" || !device || device === "link" || typeof key !== "string" || !KEY.test(key)) return false
      const old = raw()
      const ok = write({ device, key, noticeAt: old?.device === device ? old.noticeAt : undefined })
      if (ok && !persisted) {
        persisted = true
        try {
          deps.persist?.()
        } catch {
        }
      }
      return ok
    },

    wants(me: unknown): boolean {
      if (typeof me !== "string" || !me || me === "link") return false
      const c = read()
      return !c || c.device !== me
    },

    protocols(): string[] | undefined {
      const c = read()
      return c ? ["awaydesk", "awaydesk-key." + c.key] : undefined
    },

    confirmed() {
      confirmedAt = deps.now()
    },

    fresh(): boolean {
      return !read() || deps.now() - confirmedAt < FRESH_MS
    },

    ensureCookie,

    async freshCookie(): Promise<void> {
      if (!read() || deps.now() - confirmedAt < FRESH_MS) return
      await ensureCookie()
    },

    takeNotice(): boolean {
      const k = raw()
      if (!k?.noticeDue) return false
      write({ ...k, noticeDue: false })
      return true
    },
  }
}

export type SignInCopy = ReturnType<typeof createSignInCopy>

export async function fetchSignedIn(
  doFetch: typeof fetch,
  url: string,
  init?: RequestInit,
  copy: Pick<SignInCopy, "ensureCookie"> = signInCopy
): Promise<Response> {
  const res = await doFetch(url, init)
  if (res.status !== 401 && res.status !== 403) return res
  const r = await copy.ensureCookie({ again: true })
  return r === "ok" || r === "restored" ? doFetch(url, init) : res
}

type Timers = { set: (f: () => void, ms: number) => unknown; clear: (t: unknown) => void }
const pageTimers: Timers = {
  set: (f, ms) => setTimeout(f, ms),
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

export function resumeOnSignInPage(
  copy: Pick<SignInCopy, "ensureCookie">,
  on: { signedIn: () => void; pairing: () => void },
  timers: Timers = pageTimers
): () => void {
  let alive = true
  let shown = false
  let timer: unknown
  const pairing = () => {
    if (shown) return
    shown = true
    on.pairing()
  }
  const attempt = async () => {
    const r = await copy.ensureCookie({ again: true })
    if (!alive) return
    if (r === "ok" || r === "restored") on.signedIn()
    else if (r === "tooMany") {
      pairing()
      timer = timers.set(attempt, RESUME_BUSY_MS)
    } else if (r === "failed") timer = timers.set(attempt, RESUME_AGAIN_MS)
    else pairing()
  }
  attempt()
  return () => {
    alive = false
    timers.clear(timer)
  }
}

const pageStorage = (): Store | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

export const signInCopy = createSignInCopy({
  storage: pageStorage,
  fetch: (...a) => fetch(...a),
  now: () => Date.now(),
  persist: () => {
    if (typeof navigator === "undefined" || /Firefox\//.test(navigator.userAgent)) return
    navigator.storage?.persist?.().catch(() => {})
  },
})

export function watchSignIn(copy: SignInCopy = signInCopy, doc: Document = document) {
  const base = () => doc.location?.href ?? "http://localhost/"
  doc.addEventListener(
    "error",
    (e) => {
      const img = e.target
      if (!(img instanceof HTMLImageElement) || !copy.read()) return
      const again = retryAddress(img.currentSrc || img.src, base())
      if (!again) return
      copy.ensureCookie({ again: true }).then((r) => {
        if (r === "ok" || r === "restored") img.src = again
      })
    },
    true
  )
  doc.addEventListener(
    "click",
    (e) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.dataset.signInChecked) return
      let url: URL
      try {
        url = new URL(a.href, base())
      } catch {
        return
      }
      if (url.origin !== new URL(base()).origin || !needsCookie(url.pathname) || copy.fresh()) return
      e.preventDefault()
      copy.freshCookie().finally(() => {
        const again = doc.createElement("a")
        again.href = a.href
        if (a.download || a.hasAttribute("download")) again.download = a.download
        if (a.target) again.target = a.target
        if (a.rel) again.rel = a.rel
        again.dataset.signInChecked = "1"
        again.style.display = "none"
        doc.body.append(again)
        again.click()
        again.remove()
      })
    },
    true
  )
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "visible" && !copy.fresh()) copy.ensureCookie().catch(() => {})
  })
}
