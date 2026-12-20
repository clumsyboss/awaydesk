import { confirmations, type Confirmation } from "./confirmations"
import type { Requests } from "./files"
import { localLink, pathOfLink, setPcNames } from "./local-links.js"

export type Shared = {
  phoneUrl: string | null
  pipe?: boolean
  since: number
  until: number
}
export type LocalApp = {
  port: number
  title: string | null
  program: string
  folder: string | null
  url: string
  shared: Shared | null
  fromPhone?: { runId: string; script: string; chatId: string | null } | null
}
export type SharedApp = { port: number } & Shared
export type PcName = { host: string; tailnet: string | null }

export type OpenLinkAnswer = {
  needsShare?: boolean
  port?: number
  phoneUrl?: string
  external?: boolean
}
export type ShareAnswer = {
  phoneUrl?: string
  openUrl?: string
  pipe?: boolean
  since?: number
  until: number
}
export type SnapshotAnswer = { id: string; width: number; height: number }
export type SnapshotWidth = 412 | 1280

export function appsApi(requests: Requests) {
  return {
    list: () =>
      requests
        .ask<{ apps: LocalApp[]; pcName?: PcName }>("localApps", {})
        .then((r) => {
          if (r.ok && r.pcName) setPcNames(r.pcName)
          if (r.ok) rememberNames(r.apps)
          return r
        }),
    share: (port: number) =>
      requests.ask<ShareAnswer>("shareApp", { port }),
    stopSharing: (port: number) =>
      requests.ask<Record<string, never>>("stopSharing", { port }),
    openLink: (url: string) =>
      requests.ask<OpenLinkAnswer>("openLink", { url }),
    snapshot: (url: string, width: SnapshotWidth) =>
      requests.ask<SnapshotAnswer>("snapshot", { url, width }),
    openFileOnPc: (chatId: string, path: string, line?: number) =>
      requests.ask<Record<string, never>>("openOnPc", {
        kind: "file",
        chatId,
        path,
        line,
      }),
    openUrlOnPc: (url: string) =>
      requests.ask<Record<string, never>>("openOnPc", { kind: "url", url }),
  }
}
export type AppsApi = ReturnType<typeof appsApi>

export function sharedFrom(apps: unknown): SharedApp[] {
  if (!Array.isArray(apps)) return []
  const out: SharedApp[] = []
  for (const a of apps) {
    const x = (a?.shared ?? a) as Partial<Shared> | null
    if (
      a &&
      typeof a.port === "number" &&
      x &&
      (typeof x.phoneUrl === "string" || x.pipe === true)
    )
      out.push({
        port: a.port,
        phoneUrl: typeof x.phoneUrl === "string" ? x.phoneUrl : null,
        ...(x.pipe === true ? { pipe: true } : {}),
        since: Number(x.since) || 0,
        until: Number(x.until) || 0,
      })
  }
  return out
}

export function appName(app: Pick<LocalApp, "title" | "program" | "port">) {
  const t = app.title?.trim()
  return t ? t : `Page on port ${app.port}`
}

export function groupApps(apps: LocalApp[]) {
  const titled = (a: LocalApp) => !!a.title?.trim()
  const byPort = (a: LocalApp, b: LocalApp) => a.port - b.port
  return {
    main: apps.filter(titled).sort(byPort),
    other: apps.filter((a) => !titled(a)).sort(byPort),
  }
}

export function leftLabel(until: number, now = Date.now()): string | null {
  const mins = Math.round((until - now) / 60000)
  if (mins <= 0) return null
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return `${h} h${m ? ` ${m} min` : ""}`
}

export function untilLabel(until: number, now = Date.now()) {
  const mins = Math.round((until - now) / 60000)
  if (mins <= 0) return "Stops any moment now"
  if (mins < 60) return `Stops in ${mins} minute${mins === 1 ? "" : "s"}`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return `Stops in ${h} hour${h === 1 ? "" : "s"}${m ? ` ${m} min` : ""}`
}

const NAMES = "hub.appNames"
const NAMES_KEPT_MS = 7 * 86400e3
let knownNames: Map<number, { name: string; at: number }> | null = null
function names() {
  if (knownNames) return knownNames
  knownNames = new Map()
  try {
    const saved = JSON.parse(localStorage.getItem(NAMES) ?? "{}")
    for (const [port, v] of Object.entries(saved as Record<string, { name?: unknown; at?: unknown }>))
      if (typeof v?.name === "string" && typeof v.at === "number")
        knownNames.set(Number(port), { name: v.name, at: v.at })
  } catch {
  }
  return knownNames
}
export function rememberNames(apps: LocalApp[], now = Date.now()) {
  const m = names()
  for (const a of apps) {
    m.delete(a.port)
    m.set(a.port, { name: appName(a), at: now })
  }
  try {
    localStorage.setItem(NAMES, JSON.stringify(Object.fromEntries([...m].slice(-50))))
  } catch {
  }
}
export const sharedName = (port: number, now = Date.now()) => {
  const n = names().get(port)
  return n && now - n.at < NAMES_KEPT_MS ? n.name : `Page on port ${port}`
}

export const stoppedSharingTitle = (name: string) => `Stopped sharing ${name}`
export const sharingEndedTitle = (name: string) => `Sharing ${name} ended`
export const sharingEndedText = (why: string) =>
  why === "idle" ? "Not used for 2 hours." : "It stopped on the PC."

export const APPS_INTRO =
  "Web pages running on the PC, like a site being built. Open one here to see it on this device."

export const sharedMark = (until: number, now = Date.now()) => {
  const left = leftLabel(until, now)
  return `Shared. Stops by itself after 2 hours without use (${left ? left + " left" : "stops any moment now"}).`
}

export function withSharing(
  apps: LocalApp[],
  sharing: SharedApp[] | null
): LocalApp[] {
  if (!sharing) return apps
  return apps.map((a) => {
    const s = sharing.find((x) => x.port === a.port)
    return {
      ...a,
      shared: s
        ? {
            phoneUrl: s.phoneUrl,
            ...(s.pipe ? { pipe: true } : {}),
            since: s.since,
            until: s.until,
          }
        : null,
    }
  })
}

export const snapshotUrl = (id: string) =>
  "/snapshot/" + encodeURIComponent(id) + ".png"

export const SNAPSHOT_WORDS: Record<SnapshotWidth, string> = {
  412: "phone size",
  1280: "desktop size",
}

export type ReservedTab = { go: (url: string) => void; close: () => void }

export type OpenDeps = {
  api: Pick<AppsApi, "list" | "share" | "openLink">
  pipe?: boolean
  confirm: (c: Confirmation) => Promise<boolean>
  reserve: () => ReservedTab | null
  open: (url: string) => boolean
  say: (m: {
    title: string
    text?: string
    error?: boolean
    openUrl?: string
    openFresh?: () => Promise<void>
  }) => void
}

function freshOpen(url: string, d: OpenDeps): () => Promise<void> {
  return async () => {
    const tab = d.reserve()
    let r: Awaited<ReturnType<OpenDeps["api"]["openLink"]>>
    try {
      r = await d.api.openLink(url)
    } catch {
      tab?.close()
      return d.say({ title: "Couldn't open that page", error: true })
    }
    const next = r.ok && r.phoneUrl ? r.phoneUrl : null
    if (next && tab) return tab.go(next)
    tab?.close()
    if (next) {
      if (!d.open(next)) d.say({ title: "Your page is ready", openUrl: next, openFresh: freshOpen(url, d) })
      return
    }
    if (!r.ok && r.reason) return d.say({ title: r.error })
    d.say({ title: "Couldn't open that page", text: r.ok ? undefined : r.error, error: true })
  }
}

export async function openLocalLink(url: string, d: OpenDeps): Promise<void> {
  const local = localLink(url)
  if (!local) {
    if (!d.open(url)) d.say({ title: "Couldn't open the link", openUrl: url })
    return
  }
  const first = await d.api.openLink(local.url)
  if (!first.ok && first.reason) return d.say({ title: first.error })
  if (!first.ok)
    return d.say({
      title: "Couldn't open that page",
      text: first.error,
      error: true,
    })
  if (first.external) {
    if (!d.open(local.url))
      d.say({ title: "Couldn't open the link", openUrl: local.url })
    return
  }
  if (first.phoneUrl) {
    if (!d.open(first.phoneUrl))
      d.say({ title: "Your page is ready", openUrl: first.phoneUrl, openFresh: freshOpen(local.url, d) })
    return
  }
  if (!first.needsShare)
    return d.say({ title: "Couldn't open that page", error: true })
  const port = first.port ?? local.port
  const apps = await d.api.list()
  const app = apps.ok ? apps.apps.find((a) => a.port === port) : undefined
  const name = app ? appName(app) : `the page on port ${port}`
  if (
    !(await d.confirm(
      confirmations.shareApp(name, port, app?.program, !!d.pipe)
    ))
  )
    return
  const tab = d.reserve()
  const shared = await d.api.share(port)
  if (!shared.ok) {
    tab?.close()
    if (shared.reason) return d.say({ title: shared.error })
    return d.say({
      title: "Couldn't share that page",
      text: shared.error,
      error: true,
    })
  }
  const again = await d.api.openLink(local.url)
  const phoneUrl =
    again.ok && again.phoneUrl
      ? again.phoneUrl
      : d.pipe
        ? shared.openUrl
        : shared.phoneUrl
  if (!phoneUrl) {
    tab?.close()
    return d.say({ title: "Couldn't open that page", error: true })
  }
  if (tab) tab.go(phoneUrl)
  else if (!d.open(phoneUrl))
    d.say({ title: "Your page is ready", openUrl: phoneUrl, openFresh: freshOpen(local.url, d) })
}

export function reserveTab(win: Window = window): ReservedTab | null {
  const tab = win.open("", "_blank")
  if (!tab) return null
  try {
    tab.opener = null
  } catch {
  }
  return {
    go: (url) => void (tab.location.href = url),
    close: () => tab.close(),
  }
}

export function openTab(url: string, win: Window = window): boolean {
  const tab = reserveTab(win)
  if (!tab) return false
  tab.go(url)
  return true
}

export { pathOfLink }
