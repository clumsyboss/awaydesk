import { DiffView } from "@/components/code/diff-view"
import type { ToolResult } from "@/core/chats"
import { editsOf, type FileEdit } from "@/core/edits"
import { baseName, langOf } from "@/core/text"
import type { ChatEvent } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { useToolResult } from "./use-tool-result"

type Tool = Extract<ChatEvent, { kind: "tool" }>

export function noteOf(d: Pick<FileEdit, "kind" | "how" | "all" | "exact">) {
  if (d.kind === "write") {
    if (d.how === "new") return "New file"
    if (d.how === "replaced")
      return d.exact ? "Replaced the file" : "Rewrote the file"
    return "Wrote the whole file"
  }
  return d.all ? "Replaced every match" : ""
}

export function ChangeView({
  step,
  result,
  index = 0,
  label,
}: {
  step: Tool
  result?: ToolResult
  index?: number
  label?: string
}) {
  const chatId = useHub((s) => s.chat?.id)
  const exactable =
    (step.name === "Edit" || step.name === "Write") && !!result?.ok
  const got = useToolResult(chatId, step.id, result, exactable, true)
  const full = got.state === "done" && !got.result.missing ? got.result : null
  const d = editsOf(step, result, full)?.[index]
  if (!d) return null
  const note = noteOf(d)
  return (
    <DiffView
      rows={d.rows}
      lang={langOf(d.file)}
      copyText={
        d.kind === "write"
          ? String((step.input ?? {}).content ?? "")
          : d.rows
              .filter((r) => r.t === "add" || r.t === "same")
              .map((r) => (r as { text: string }).text)
              .join("\n")
      }
      label={
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 whitespace-normal">
          <span className="max-w-full truncate whitespace-nowrap">
            {label ?? baseName(d.file)}
          </span>
          {d.exact && (
            <>
              <span className="shrink-0 whitespace-nowrap text-emerald-600 tabular-nums dark:text-emerald-400">
                +{d.add}
              </span>
              <span className="shrink-0 whitespace-nowrap text-red-600 tabular-nums dark:text-red-400">
                −{d.del}
              </span>
            </>
          )}
          {note && <span className="whitespace-nowrap">{note}</span>}
        </span>
      }
    />
  )
}
