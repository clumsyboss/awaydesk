import { closeTab, focusTab, type DeskState } from "./desk"

export type ShortcutAction =
  | "toggleSidebar"
  | "togglePanel"
  | "nextTab"
  | "prevTab"
  | "closeTab"
  | "newChat"
  | "focusMessage"
  | "panelCommands"
  | "panelScripts"
  | "showShortcuts"

type Binding = {
  code: string
  alt: boolean
  shift: boolean
  letter?: string
  text?: string
}

export type Shortcut = {
  action: ShortcutAction
  title: string
  keys: string[]
  bindings: Binding[]
}

const alt = (code: string): Binding => ({
  code,
  alt: true,
  shift: false,
  ...(/^Key[A-Z]$/.test(code) ? { letter: code.slice(3).toLowerCase() } : {}),
})

export const SHORTCUTS: Shortcut[] = [
  {
    action: "toggleSidebar",
    title: "Show or hide the sidebar",
    keys: ["Alt+B"],
    bindings: [alt("KeyB")],
  },
  {
    action: "togglePanel",
    title: "Show or hide the bottom panel",
    keys: ["Alt+J"],
    bindings: [alt("KeyJ")],
  },
  {
    action: "nextTab",
    title: "Next tab",
    keys: ["Alt+PageDown", "Alt+."],
    bindings: [alt("PageDown"), alt("Period")],
  },
  {
    action: "prevTab",
    title: "Previous tab",
    keys: ["Alt+PageUp", "Alt+,"],
    bindings: [alt("PageUp"), alt("Comma")],
  },
  {
    action: "closeTab",
    title: "Close the focused tab",
    keys: ["Alt+W"],
    bindings: [alt("KeyW")],
  },
  {
    action: "newChat",
    title: "New chat",
    keys: ["Alt+N"],
    bindings: [alt("KeyN")],
  },
  {
    action: "focusMessage",
    title: "Put the cursor in the message box",
    keys: ["Alt+M"],
    bindings: [alt("KeyM")],
  },
  {
    action: "panelCommands",
    title: "Panel: Commands",
    keys: ["Alt+1"],
    bindings: [alt("Digit1")],
  },
  {
    action: "panelScripts",
    title: "Panel: Scripts",
    keys: ["Alt+2"],
    bindings: [alt("Digit2")],
  },
  {
    action: "showShortcuts",
    title: "Show this list",
    keys: ["Alt+/", "?"],
    bindings: [
      alt("Slash"),
      { code: "Slash", alt: false, shift: true, text: "?" },
    ],
  },
]

export type KeyInfo = {
  code: string
  key?: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

export type Target = {
  tagName?: string
  isContentEditable?: boolean
  type?: string
}

const NOT_TEXT = new Set([
  "button",
  "checkbox",
  "radio",
  "range",
  "submit",
  "reset",
  "file",
  "color",
  "image",
])

export function isTyping(t: Target | null | undefined): boolean {
  if (!t) return false
  if (t.isContentEditable) return true
  const tag = (t.tagName ?? "").toLowerCase()
  if (tag === "textarea" || tag === "select") return true
  if (tag === "input") return !NOT_TEXT.has((t.type ?? "text").toLowerCase())
  return false
}

const typesCharacter = (key: string | undefined) =>
  key !== undefined && (key === "Dead" || [...key].length === 1)

function sameKey(b: Binding, e: KeyInfo): boolean {
  if (b.letter && e.key && /^[a-z]$/i.test(e.key))
    return e.key.toLowerCase() === b.letter
  return b.code === e.code
}

export function matchShortcut(
  e: KeyInfo,
  opts: { typing?: boolean; modal?: boolean; mac?: boolean } = {}
): ShortcutAction | null {
  if (opts.modal || e.ctrlKey || e.metaKey) return null
  for (const s of SHORTCUTS)
    for (const b of s.bindings) {
      if (b.text !== undefined) {
        const is =
          e.key !== undefined
            ? e.key === b.text
            : b.code === e.code && b.shift === e.shiftKey
        if (is && !e.altKey && !opts.typing) return s.action
        continue
      }
      if (b.alt !== e.altKey || b.shift !== e.shiftKey || !sameKey(b, e))
        continue
      if (opts.typing && opts.mac && typesCharacter(e.key)) continue
      return s.action
    }
  return null
}

export const isMacPlatform = (platform: string | null | undefined): boolean =>
  /mac|iphone|ipad|ipod/i.test(platform ?? "")

export function onAMac(): boolean {
  if (typeof navigator === "undefined") return false
  const n = navigator as { platform?: string; userAgentData?: { platform?: string } }
  return isMacPlatform(n.userAgentData?.platform ?? n.platform)
}

export type LayoutMap = { get(code: string): string | undefined }

const POSITION_NAMES: Record<string, string> = {
  Period: ".",
  Comma: ",",
  Slash: "/",
}

export function keysShown(
  s: Shortcut,
  opts: { mac?: boolean; layout?: LayoutMap | null } = {}
): string[] {
  const out = s.bindings.map((b) => {
    if (b.text !== undefined) return b.text
    const typed = opts.layout?.get(b.code)
    const key = /^Key[A-Z]$/.test(b.code)
      ? b.code.slice(3)
      : typed && /^(Period|Comma|Slash|Digit[0-9])$/.test(b.code)
        ? typed.toUpperCase()
        : b.code.startsWith("Digit")
          ? b.code.slice(5)
          : (POSITION_NAMES[b.code] ?? b.code)
    return (opts.mac ? "Option" : "Alt") + "+" + key
  })
  return [...new Set(out)]
}

export function stepTab(s: DeskState, step: 1 | -1): DeskState {
  if (s.tabs.length < 2) return s
  const at = Math.max(
    0,
    s.tabs.findIndex((t) => t.id === s.focused)
  )
  const next = s.tabs[(at + step + s.tabs.length) % s.tabs.length]
  return focusTab(s, next.id)
}

export const closeFocused = (s: DeskState): DeskState =>
  s.focused ? closeTab(s, s.focused) : s
