import { ChevronLeftIcon, ChevronRightIcon, FileDiffIcon } from "lucide-react"

import { Screen, ScreenBody, ScreenHeader } from "@/components/screen"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item"
import type { ChangedEdit, ChangedFile } from "@/core/edits"
import { navigation } from "@/core/navigation"
import { ChangeView, noteOf } from "./change-view"
import { useFilesChanged } from "./use-files"
import { useHub } from "@/core/use-hub"
import { toolResults } from "@/core/chats"

function Counts({
  add,
  del,
  known = true,
}: {
  add: number
  del: number
  known?: boolean
}) {
  if (!known)
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
        size not known
      </span>
    )
  return (
    <span className="flex shrink-0 gap-2 text-sm tabular-nums">
      <span className="text-emerald-600 dark:text-emerald-400">+{add}</span>
      <span className="text-red-600 dark:text-red-400">&minus;{del}</span>
    </span>
  )
}

const NO_FILES: ChangedFile[] = []

const folderOf = (file: string) => {
  const parts = file.split(/[\\/]/)
  parts.pop()
  return parts.slice(-3).join("/")
}

export function FilesScreen({
  chatId,
  file,
  leaving = false,
  inPane = false,
}: {
  chatId: string
  file: string | null
  leaving?: boolean
  inPane?: boolean
}) {
  const { files: all, partial } = useFilesChanged()
  const showing = useHub((s) => s.chat?.id === chatId)
  const files = showing ? all : NO_FILES
  const one = file === null ? null : files.find((f) => f.file === file)
  const screen = (
    <Screen>
      <ScreenHeader
        title={one ? one.name : "Files changed"}
        subtitle={
          one
            ? folderOf(one.file)
            : files.length
              ? `${files.length} file${files.length === 1 ? "" : "s"}`
              : undefined
        }
        back
      />
      <ScreenBody>
        {inPane && file !== null && (
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() =>
              navigation.openOverlay({ name: "files", chatId, file: null })
            }
          >
            <ChevronLeftIcon data-icon="inline-start" />
            All files changed
          </Button>
        )}
        {!one && files.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No files changed yet</EmptyTitle>
              <EmptyDescription>
                Files Claude edits or writes in this chat are listed here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {!one && files.length > 0 && (
          <ItemGroup className="gap-2">
            {files.map((f) => (
              <Item
                key={f.file}
                variant="outline"
                className="bg-card"
                render={
                  <button
                    type="button"
                    onClick={() =>
                      navigation.openOverlay({
                        name: "files",
                        chatId,
                        file: f.file,
                      })
                    }
                  />
                }
              >
                <ItemContent className="min-w-0">
                  <ItemTitle className="w-full truncate">{f.name}</ItemTitle>
                  <ItemDescription className="truncate">
                    {folderOf(f.file)}
                  </ItemDescription>
                  <ItemDescription>
                    {f.edits.length} change{f.edits.length === 1 ? "" : "s"}
                    {f.edits.every((e) => e.failed) && " · didn’t go through"}
                    {f.inexact && " · includes a rewrite not counted"}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Counts
                    add={f.add}
                    del={f.del}
                    known={f.add + f.del > 0 || !f.inexact}
                  />
                  <ChevronRightIcon className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
        {one && (
          <FileChanges name={one.name} file={one.file} edits={one.edits} />
        )}
        {file !== null && !one && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                That file isn&apos;t in this chat any more
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
        {partial && (
          <p className="px-1 text-xs text-muted-foreground">
            Only the latest part of this chat is loaded here, so earlier changes
            may be missing.
          </p>
        )}
      </ScreenBody>
    </Screen>
  )
  if (inPane) return screen
  return (
    <div
      className="layer-motion fixed inset-0 z-40 bg-background"
      inert={leaving}
      data-leaving={leaving ? "" : undefined}
    >
      {screen}
    </div>
  )
}

function FileChanges({
  edits,
}: {
  name: string
  file: string
  edits: ChangedEdit[]
}) {
  const events = useHub((s) => s.chat?.events)
  const results = events ? toolResults(events) : null
  return (
    <div className="flex flex-col gap-4">
      {edits.map((e) => (
        <section key={e.n} className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 px-1 text-sm">
            <span className="font-medium">
              Change {e.n} of {edits.length}
              {noteOf(e) && " · " + noteOf(e).toLowerCase()}
            </span>
            <Counts add={e.add} del={e.del} known={e.exact} />
          </div>
          {e.failed && (
            <p className="px-1 text-xs text-destructive">
              This change didn&apos;t go through, so it isn&apos;t counted.
            </p>
          )}
          {e.cut && (
            <p className="px-1 text-xs text-muted-foreground">
              This change was big, so only the first part of it is shown (cut).
            </p>
          )}
          <ChangeView
            step={e.event}
            result={e.id ? results?.get(e.id) : undefined}
            index={e.index}
            label="Changes"
          />
        </section>
      ))}
    </div>
  )
}

export function FilesButton({ chatId }: { chatId: string }) {
  const { files } = useFilesChanged()
  if (!files.length) return null
  return (
    <Button
      variant="ghost"
      size="default"
      aria-label={`Files changed: ${files.length}`}
      onClick={() =>
        navigation.openOverlay({ name: "files", chatId, file: null })
      }
    >
      <FileDiffIcon />
      <span className="tabular-nums">{files.length}</span>
    </Button>
  )
}
