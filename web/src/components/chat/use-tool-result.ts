import * as React from "react"

import type { ToolResult } from "@/core/chats"
import { hub } from "@/core/hub"
import type { FullResult } from "@/core/types"

export type Fetched =
  | { state: "none" }
  | { state: "loading" }
  | { state: "done"; result: FullResult; whole: boolean }

export function useToolResult(
  chatId: string | undefined,
  id: string | undefined,
  look: ToolResult | undefined,
  wanted: boolean,
  always = false
): Fetched {
  const complete = !always && !!look && !look.more && !look.images
  const [fetched, setFetched] = React.useState<{
    key: string
    result: FullResult
  } | null>(null)
  const key = chatId + "|" + id
  const finished = !!look
  React.useEffect(() => {
    if (!wanted || !chatId || !id || !finished || complete) return
    let live = true
    hub.toolResult(chatId, id).then((result) => {
      if (live) setFetched({ key, result })
    })
    return () => {
      live = false
    }
  }, [wanted, chatId, id, finished, complete, key])
  if (!look) return { state: "none" }
  if (complete)
    return {
      state: "done",
      whole: true,
      result: { ok: look.ok, text: look.text, lines: look.lines },
    }
  if (fetched?.key === key)
    return {
      state: "done",
      result: fetched.result,
      whole: !fetched.result.missing,
    }
  return { state: "loading" }
}
