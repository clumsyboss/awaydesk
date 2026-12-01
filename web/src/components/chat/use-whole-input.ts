import * as React from "react"

import { hub } from "@/core/hub"
import type { ChatEvent } from "@/core/types"

type Tool = Extract<ChatEvent, { kind: "tool" }>

export function useWholeInput(chatId: string | undefined, step: Tool): Tool {
  const [got, setGot] = React.useState<{
    key: string
    input: Record<string, unknown>
  } | null>(null)
  const key = chatId + "|" + step.id
  const wanted = !!step.cut && !!chatId && !!step.id
  React.useEffect(() => {
    if (!wanted || !chatId || !step.id) return
    let live = true
    hub.toolInput(chatId, step.id).then((r) => {
      if (live && r.input && !r.missing) setGot({ key, input: r.input })
    })
    return () => {
      live = false
    }
  }, [wanted, chatId, step.id, key])
  return React.useMemo(
    () => (got?.key === key ? { ...step, input: got.input, cut: false } : step),
    [got, key, step]
  )
}
