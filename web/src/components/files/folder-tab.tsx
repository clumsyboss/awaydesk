import * as React from "react"
import { ChevronRightIcon, FolderIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { ItemGroup } from "@/components/ui/item"
import {
  breadcrumbs,
  isImage,
  sizeLabel,
  sortEntries,
  type FileRoot,
} from "@/core/files"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { openFile } from "@/core/open-file"
import { FileRow, iconFor, Note } from "./file-row"
import { useAsk } from "./use-reply"

const go = (chatId: string, dir?: string) =>
  navigation.openOverlay({ name: "browse", chatId, tab: "folder", dir })

export function FolderTab({
  chatId,
  roots,
  dir,
}: {
  chatId: string
  roots: FileRoot[]
  dir?: string
}) {
  const at = dir ?? (roots.length === 1 ? roots[0].path : undefined)
  if (!at) {
    if (!roots.length)
      return <Note>There are no folders to show for this chat.</Note>
    return (
      <ItemGroup className="gap-2">
        {roots.map((r) => (
          <FileRow
            key={r.path}
            name={r.label}
            icon={FolderIcon}
            description={r.path}
            onOpen={() => go(chatId, r.path)}
          />
        ))}
      </ItemGroup>
    )
  }
  return <Listing chatId={chatId} roots={roots} dir={at} />
}

function Listing({
  chatId,
  roots,
  dir,
}: {
  chatId: string
  roots: FileRoot[]
  dir: string
}) {
  const [got, again] = useAsk(() => hub.files.list(chatId, dir), dir)
  const crumbs = breadcrumbs(dir, roots)
  const row = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    row.current?.scrollTo({ left: row.current.scrollWidth })
  }, [dir])
  const entries = got.state === "done" ? sortEntries(got.data.entries) : []
  const pictures = entries
    .filter((e) => e.kind === "file" && !e.denied && isImage(e.name))
    .map((e) => ({ path: e.path, name: e.name }))
  return (
    <div className="flex flex-col gap-3">
      <div
        ref={row}
        aria-label="Where you are"
        className="-mx-3 flex items-center gap-1 overflow-x-auto px-3 pb-1 text-sm whitespace-nowrap"
      >
        {roots.length > 1 && (
          <>
            <button
              type="button"
              className="rounded-md px-1.5 py-1 text-primary"
              onClick={() => go(chatId)}
            >
              Folders
            </button>
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </>
        )}
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1
          return (
            <React.Fragment key={c.path}>
              {last ? (
                <span className="rounded-md px-1.5 py-1 font-medium">
                  {c.label}
                </span>
              ) : (
                <button
                  type="button"
                  className="rounded-md px-1.5 py-1 text-primary"
                  onClick={() => go(chatId, c.path)}
                >
                  {c.label}
                </button>
              )}
              {!last && (
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
            </React.Fragment>
          )
        })}
      </div>
      {got.state === "loading" && <Note>Opening the folder…</Note>}
      {got.state === "failed" && <Note retry={again}>{got.error}</Note>}
      {got.state === "done" && !entries.length && (
        <Note>This folder is empty.</Note>
      )}
      {entries.length > 0 && (
        <ItemGroup className="gap-2">
          {entries.map((e) => (
            <FileRow
              key={e.path}
              name={e.name}
              icon={iconFor(e.name, e.kind === "dir")}
              disabled={!!e.denied}
              description={
                e.denied
                  ? "Kept private"
                  : e.kind === "file"
                    ? sizeLabel(e.size)
                    : undefined
              }
              trailing={
                e.heavy && !e.denied ? (
                  <Badge variant="secondary" className="font-normal">
                    Big folder
                  </Badge>
                ) : undefined
              }
              onOpen={() =>
                e.kind === "dir"
                  ? go(chatId, e.path)
                  : openFile(chatId, e.path, null, pictures)
              }
            />
          ))}
        </ItemGroup>
      )}
      {got.state === "done" && got.data.cut && (
        <p className="px-1 text-center text-xs text-muted-foreground">
          This folder has more than {entries.length.toLocaleString()} items.
          Only the first ones are shown.
        </p>
      )}
    </div>
  )
}
