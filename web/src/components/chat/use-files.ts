import * as React from "react"

import { toolResults } from "@/core/chats"
import { filesChanged, type ChangedFile } from "@/core/edits"
import { useHub } from "@/core/use-hub"

const NONE: ChangedFile[] = []

export function useFilesChanged(): { files: ChangedFile[]; partial: boolean } {
  const events = useHub((s) => s.chat?.events)
  const files = React.useMemo(
    () => (events ? filesChanged(events, toolResults(events)) : NONE),
    [events]
  )
  return { files, partial: !!events && events.length >= 400 }
}
