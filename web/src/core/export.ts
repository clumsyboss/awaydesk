import { clip, cutPoints, stripBidi } from "./format"
import type { ChatEvent } from "./types"

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

export type PrintItem =
  | { kind: "user" | "assistant"; text: string; images: number }
  | { kind: "step"; text: string }

const one = (s: string, n = 140) => {
  const flat = s.replace(/\s+/g, " ").trim()
  return clip(flat, n)
}

export function stepLine(e: Extract<ChatEvent, { kind: "tool" }>) {
  const input = e.input ?? {}
  const file = String(input.file_path ?? input.path ?? input.notebook_path ?? "")
  const name = file ? baseName(file) : ""
  switch (e.name) {
    case "Bash":
      return "Ran: " + one(String(input.command ?? e.text ?? ""))
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return "Edited " + (name || one(e.text ?? "a file"))
    case "Write":
      return "Wrote " + (name || one(e.text ?? "a file"))
    case "Read":
      return "Read " + (name || one(e.text ?? "a file"))
    default:
      return e.name + (e.text ? ": " + one(e.text) : "")
  }
}

export function plainText(md: string) {
  return md
    .replace(/^\s*```.*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "[image] $1")
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, "$1 ($2)")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function printableOf(events: ChatEvent[]): PrintItem[] {
  const items: PrintItem[] = []
  for (const e of events) {
    if (e.kind === "user")
      items.push({
        kind: "user",
        text: e.text,
        images: (e.images ?? 0) + (e.attachments?.length ?? 0),
      })
    else if (e.kind === "assistant" && e.text.trim())
      items.push({ kind: "assistant", text: plainText(e.text), images: 0 })
    else if (e.kind === "tool") items.push({ kind: "step", text: stepLine(e) })
  }
  return items
}

export function canShareFile(
  nav: { canShare?: (d: never) => boolean; share?: unknown },
  file: unknown
) {
  try {
    return (
      typeof nav.share === "function" &&
      typeof nav.canShare === "function" &&
      nav.canShare({ files: [file] } as never)
    )
  } catch {
    return false
  }
}

export const safeFileName = (name: string) =>
  cutPoints(
    [...stripBidi(name)]
      .map((c) => (c < " " || '\\/:*?"<>|'.includes(c) ? " " : c))
      .join("")
      .replace(/\s+/g, " ")
      .trim(),
    100
  ).trim() || "chat.md"

export const shareName = (name: string) =>
  (cutPoints(safeFileName(name).replace(/\.md$/i, ""), 96).trim() || "chat") + ".txt"

export const SHARE_TYPE = "text/plain"
