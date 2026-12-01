import * as React from "react"
import { FileTextIcon } from "lucide-react"

import { DiffView } from "@/components/code/diff-view"
import { Screen, ScreenHeader } from "@/components/screen"
import { Button } from "@/components/ui/button"
import { diffStats, patchRows } from "@/core/edits"
import { folderOf, nameOf } from "@/core/files"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { langOf } from "@/core/text"
import { Counts } from "./changes-tab"
import { Note } from "./file-row"
import { useAsk } from "./use-reply"

export function DiffScreen({
  chatId,
  root,
  path,
}: {
  chatId: string
  root: string
  path: string
}) {
  const name = nameOf(path)
  const [got, again] = useAsk(
    () => hub.files.diff(chatId, root, path),
    root + "|" + path
  )
  const rows = React.useMemo(
    () => (got.state === "done" ? patchRows(got.data.hunks) : null),
    [got]
  )
  const stats = rows ? diffStats(rows) : null
  const copy = rows
    ? rows
        .flatMap((r) => (r.t === "add" || r.t === "same" ? [r.text] : []))
        .join("\n")
    : ""
  const absolute = /^[a-z]:[\\/]/i.test(path)
  return (
    <Screen>
      <ScreenHeader
        title={name}
        subtitle={folderOf(path)}
        back
        actions={
          absolute ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Open the file"
              onClick={() =>
                navigation.openOverlay({ name: "file", chatId, path })
              }
            >
              <FileTextIcon />
            </Button>
          ) : undefined
        }
      />
      {got.state === "loading" && <Note>Getting the changes…</Note>}
      {got.state === "failed" && <Note retry={again}>{got.error}</Note>}
      {got.state === "done" && (
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-2xl flex-col gap-3 p-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
            {stats && (
              <div className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
                Changes since the last save
                <span className="flex-1" />
                <Counts added={stats.add} removed={stats.del} />
              </div>
            )}
            {rows ? (
              <DiffView
                rows={rows}
                lang={langOf(name)}
                label={name}
                copyText={copy}
              />
            ) : (
              <Note>
                {got.data.binary
                  ? "This kind of file can't be compared line by line."
                  : "There are no changes to show in this file."}
              </Note>
            )}
            {got.data.cut && (
              <p className="text-center text-xs text-muted-foreground">
                This change is big, so only the first part is shown.
              </p>
            )}
          </div>
        </main>
      )}
    </Screen>
  )
}
