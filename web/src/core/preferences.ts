import type { LayoutPref } from "./desk"

const KEYS = {
  cwd: "hub.cwd",
  account: "hub.account",
  model: "hub.chatModel",
  mode: "hub.mode",
  folders: "hub.folders",
}
const MAX_FOLDERS = 6

function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
  }
}

export type NewChatChoices = {
  cwd: string
  account: string
  model: string
  mode: string
}

export function lastChoices(): Partial<NewChatChoices> {
  return {
    cwd: read(KEYS.cwd) ?? undefined,
    account: read(KEYS.account) ?? undefined,
    model: read(KEYS.model) ?? undefined,
    mode: read(KEYS.mode) ?? undefined,
  }
}

export function rememberChoices(c: NewChatChoices) {
  write(KEYS.cwd, c.cwd)
  write(KEYS.account, c.account)
  write(KEYS.model, c.model)
  write(KEYS.mode, c.mode)
  if (c.cwd)
    write(
      KEYS.folders,
      JSON.stringify(
        [c.cwd, ...recentFolders().filter((f) => f !== c.cwd)].slice(
          0,
          MAX_FOLDERS
        )
      )
    )
}

export function recentFolders(): string[] {
  try {
    const list = JSON.parse(read(KEYS.folders) ?? "[]")
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : []
  } catch {
    return []
  }
}

const WRAP_KEY = "hub.wrapCode"
const wrapListeners = new Set<() => void>()
let wrapNow = read(WRAP_KEY) === "1"

export const wrapCode = () => wrapNow

export function setWrapCode(on: boolean) {
  wrapNow = on
  write(WRAP_KEY, on ? "1" : "0")
  for (const listener of wrapListeners) listener()
}

export function subscribeWrapCode(listener: () => void) {
  wrapListeners.add(listener)
  return () => void wrapListeners.delete(listener)
}

const LAYOUT_KEY = "hub.layout"
const layoutListeners = new Set<() => void>()
const savedLayout = (): LayoutPref => {
  const v = read(LAYOUT_KEY)
  return v === "phone" || v === "desk" ? v : "auto"
}
let layoutNow = savedLayout()

export const layoutPref = () => layoutNow

export function setLayoutPref(pref: LayoutPref) {
  layoutNow = pref
  write(LAYOUT_KEY, pref)
  for (const listener of layoutListeners) listener()
}

export function subscribeLayoutPref(listener: () => void) {
  layoutListeners.add(listener)
  return () => void layoutListeners.delete(listener)
}
