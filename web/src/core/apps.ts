import { confirmations, type Confirmation } from "./confirmations"
import type { Requests } from "./files"
import { localLink, pathOfLink, setPcNames } from "./local-links.js"

export type Shared = { phoneUrl: string; since: number; until: number }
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
export type SnapshotAnswer = { id: string; width: number; height: number }
export type SnapshotWidth = 412 | 1280

export function appsApi(requests: Requests) {
  return {
    list: () =>
      requests
        .ask<{ apps: LocalApp[]; pcName?: PcName }>("localApps", {})
        .then((r) => {
          if (r.ok && r.pcName) setPcNames(r.pcName)
          return r
        }),
    share: (port: number) =>
      requests.ask<{ phoneUrl: string; until: number }>("shareApp", { port }),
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
    if (a && typeof a.port === "number" && x && typeof x.phoneUrl === "string")
      out.push({
        port: a.port,
        phoneUrl: x.phoneUrl,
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

export function untilLabel(until: number, now = Date.now()) {
  const mins = Math.round((until - now) / 60000)
  if (mins <= 0) return "Stops any moment now"
  if (mins < 60) return `Stops in ${mins} minute${mins === 1 ? "" : "s"}`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return `Stops in ${h} hour${h === 1 ? "" : "s"}${m ? ` ${m} min` : ""}`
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
        ? { phoneUrl: s.phoneUrl, since: s.since, until: s.until }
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
  confirm: (c: Confirmation) => Promise<boolean>
  reserve: () => ReservedTab | null
  open: (url: string) => boolean
  say: (m: {
    title: string
    text?: string
    error?: boolean
    openUrl?: string
  }) => void
}

export async function openLocalLink(url: string, d: OpenDeps): Promise<void> {
  const local = localLink(url)
  if (!local) {
    if (!d.open(url)) d.say({ title: "Couldn't open the link", openUrl: url })
    return
  }
  const first = await d.api.openLink(local.url)
  if (!first.ok && first.soon) return d.say({ title: first.error })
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
      d.say({ title: "Your page is ready", openUrl: first.phoneUrl })
    return
  }
  if (!first.needsShare)
    return d.say({ title: "Couldn't open that page", error: true })
  const port = first.port ?? local.port
  const apps = await d.api.list()
  const app = apps.ok ? apps.apps.find((a) => a.port === port) : undefined
  const name = app ? appName(app) : `the page on port ${port}`
  if (!(await d.confirm(confirmations.shareApp(name, port, app?.program))))
    return
  const tab = d.reserve()
  const shared = await d.api.share(port)
  if (!shared.ok) {
    tab?.close()
    return d.say({
      title: "Couldn't share that page",
      text: shared.error,
      error: true,
    })
  }
  const again = await d.api.openLink(local.url)
  const phoneUrl = again.ok && again.phoneUrl ? again.phoneUrl : shared.phoneUrl
  if (tab) tab.go(phoneUrl)
  else if (!d.open(phoneUrl))
    d.say({ title: "Your page is ready", openUrl: phoneUrl })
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
