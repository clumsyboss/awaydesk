import { isTime } from "./format"
import type { Reply, Requests } from "./files"
import type { Via } from "./pairing"

export type PcAccess = {
  screen: boolean
  clipboard: boolean
  actions: boolean
  clipboardPipe: boolean
}
export type PcKey = keyof PcAccess

export const PIPE_OFF_ONLY =
  "Through Remote access this can be turned off but not on. Turn it on at the PC or over Tailscale."

export const canTurnOnHere = (via: Via | null) => via !== "pipe"

export const pcOnWhy = (on: boolean, via: Via | null) =>
  !on && !canTurnOnHere(via) ? PIPE_OFF_ONLY : null

export const clipboardUsable = (
  pc: Pick<PcAccess, "clipboard" | "clipboardPipe"> | null | undefined,
  via: Via | null
) => !!pc?.clipboard && (via !== "pipe" || !!pc.clipboardPipe)

export type PcScreen = {
  id: string
  name: string
  width: number
  height: number
  primary: boolean
}
export type ScreenShot = {
  id: string
  width: number
  height: number
  takenAt?: number
  black?: boolean
  note?: string
}

export type ClipValue =
  | { kind: "text"; text: string; cut?: boolean }
  | { kind: "image"; id: string; width?: number; height?: number }
  | { kind: "empty" }

export type ScriptAction = {
  id: string
  label: string
  kind: "script"
  script: string
  long: boolean
  pre?: string
  post?: string
}
export type RunStatus = "running" | "done" | "failed" | "stopped"
export type Run = {
  runId: string
  chatId?: string
  folder: string
  script: string
  long?: boolean
  status: RunStatus
  code: number | null
  signal: string | null
  startedAt: number
  endedAt: number | null
  ms: number | null
  left?: boolean
  note?: string
}
export type ActionsFor = {
  folder: string
  actions: ScriptAction[]
  running: Run[]
}

export function pcApi(requests: Requests) {
  return {
    access: () => requests.ask<PcAccess>("pcAccess", {}),
    setAccess: (changes: Partial<PcAccess>) =>
      requests.ask<PcAccess>("pcAccessSet", changes),
    screens: () => requests.ask<{ screens: PcScreen[] }>("screenList", {}),
    shot: (screen: string) =>
      requests.ask<ScreenShot>("screenShot", { screen }),
    clipGet: () => requests.ask<ClipValue>("clipGet", {}),
    clipSet: (text: string) => requests.ask<object>("clipSet", { text }),
    actionsFor: (chatId: string) =>
      requests.ask<ActionsFor>("actionsFor", { chatId }),
    run: (chatId: string, script: string) =>
      requests.ask<{ runId: string }>("actionRun", { chatId, script }),
    stop: (runId: string) => requests.ask<object>("actionStop", { runId }),
    runs: () => requests.ask<{ runs: Run[] }>("actionRuns", {}),
    log: (runId: string, watch = true) =>
      requests.ask<Run & { output: string }>("actionLog", { runId, watch }),
    watch: (runId: string, on: boolean) =>
      requests.ask<object>("actionWatch", { runId, on }),
  }
}

export type PcReply<T> = Reply<T>

export const PC_TITLES: Record<PcKey, string> = {
  screen: "Screen glance",
  clipboard: "Clipboard",
  clipboardPipe: "Clipboard over Remote access",
  actions: "Run project scripts",
}

export function pcWords(error: string | undefined, key?: PcKey) {
  if (!error) return "The PC couldn't do that."
  if (/turned off/i.test(error))
    return key
      ? `${PC_TITLES[key]} is turned off. Turn it on in Settings, under This PC.`
      : "That is turned off. Turn it on in Settings, under This PC."
  return error
}

export const screenUrl = (id: string) => "/screen/" + encodeURIComponent(id) + ".png"
export const clipUrl = (id: string) => "/clip/" + encodeURIComponent(id) + ".png"

export function takenAtLabel(at: number | undefined, now = Date.now()) {
  if (!at || !isTime(at)) return "Taken just now"
  const time = new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
  const secs = Math.max(0, Math.round((now - at) / 1000))
  const ago =
    secs < 5
      ? "just now"
      : secs < 60
        ? `${secs} s ago`
        : `${Math.round(secs / 60)} min ago`
  return `Taken at ${time}, ${ago}`
}

export function durationLabel(ms: number | null | undefined) {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return ""
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
}

export function runWords(r: Pick<Run, "status" | "code" | "ms">) {
  switch (r.status) {
    case "running":
      return "Running"
    case "done":
      return "Finished" + (r.ms != null ? ` in ${durationLabel(r.ms)}` : "")
    case "stopped":
      return "Stopped"
    default:
      return r.code != null
        ? `Failed (exit code ${r.code})`
        : "Failed" + (r.ms != null ? ` after ${durationLabel(r.ms)}` : "")
  }
}

export const commandOf = (script: string) => "npm run " + script

// eslint-disable-next-line no-control-regex
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g
// eslint-disable-next-line no-control-regex
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
// eslint-disable-next-line no-control-regex
const ESC_OTHER = /\u001b[@-Z\\-_]/g
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

export function stripAnsi(text: string) {
  return text
    .replace(OSC, "")
    .replace(CSI, "")
    .replace(ESC_OTHER, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const i = line.lastIndexOf("\r")
      return i < 0 ? line : line.slice(i + 1) || line.slice(0, i)
    })
    .join("\n")
    .replace(CONTROL, "")
}

export const OUTPUT_KEPT = 400_000

export function appendOutput(output: string, chunk: string, max = OUTPUT_KEPT) {
  const all = output + chunk
  return all.length > max ? all.slice(all.length - max) : all
}

export function mergeLog(log: string, pieces: string[]) {
  let out = log
  for (const p of pieces) if (p && !out.endsWith(p)) out += p
  return out.length > OUTPUT_KEPT ? out.slice(out.length - OUTPUT_KEPT) : out
}

export function tailOf(text: string, lines = 1500) {
  const all = text.split("\n")
  if (all.length <= lines) return { text, left: 0 }
  return { text: all.slice(all.length - lines).join("\n"), left: all.length - lines }
}

export function withRun(runs: Run[], run: Run, max = 20): Run[] {
  const rest = runs.filter((r) => r.runId !== run.runId)
  return [run, ...rest].sort((a, b) => b.startedAt - a.startedAt).slice(0, max)
}

export function endRun(
  runs: Run[],
  end: {
    runId: string
    code: number | null
    signal: string | null
    ms: number
    status?: RunStatus
    left?: boolean
    note?: string
  }
): Run[] {
  return runs.map((r) =>
    r.runId === end.runId
      ? {
          ...r,
          code: end.code,
          signal: end.signal,
          ms: end.ms,
          endedAt: r.startedAt + end.ms,
          status:
            end.status ??
            (end.signal ? "stopped" : end.code === 0 ? "done" : "failed"),
          left: !!end.left,
          note: end.note,
        }
      : r
  )
}

export const isRunning = (r: Pick<Run, "status">) => r.status === "running"

export const canStop = (r: Pick<Run, "status" | "left">) =>
  r.status === "running" || !!r.left

export function alsoRuns(a: Pick<ScriptAction, "id" | "pre" | "post">) {
  const parts = [
    a.pre ? `pre${a.id}: ${a.pre}` : null,
    a.post ? `post${a.id}: ${a.post}` : null,
  ].filter(Boolean)
  return parts.length ? "npm also runs " + parts.join(" and ") + "." : ""
}

export const CLIP_MAX = 200 * 1024

export const tooLongForClip = (text: string) =>
  new TextEncoder().encode(text).length > CLIP_MAX

export function insertAt(
  text: string,
  insert: string,
  start: number,
  end: number
) {
  const from = Math.min(Math.max(start, 0), text.length)
  const to = Math.min(Math.max(end, from), text.length)
  return {
    text: text.slice(0, from) + insert + text.slice(to),
    caret: from + insert.length,
  }
}

const KEY = "hub.noAsk"

export function noAsk(name: string): boolean {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]")
    return Array.isArray(list) && list.includes(name)
  } catch {
    return false
  }
}

export function setNoAsk(name: string, on: boolean) {
  try {
    const list: string[] = JSON.parse(localStorage.getItem(KEY) ?? "[]")
    const rest = (Array.isArray(list) ? list : []).filter((x) => x !== name)
    localStorage.setItem(KEY, JSON.stringify(on ? [...rest, name] : rest))
  } catch {
  }
}

export const COPY_TO_PC = "copyToPc"
