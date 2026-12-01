import { FileRow, iconFor, Note } from "./file-row"
import { timeAgo } from "@/core/format"
import {
  folderOf,
  HOW_LABEL,
  nameOf,
  recentFiles,
  type Touched,
} from "@/core/files"
import { openFile } from "@/core/open-file"
import { ItemGroup } from "@/components/ui/item"

export function RecentTab({
  chatId,
  touched,
}: {
  chatId: string
  touched: Touched[]
}) {
  const files = recentFiles(touched)
  if (!files.length)
    return (
      <Note>
        No files yet. The ones Claude reads, edits or writes in this chat will
        show up here.
      </Note>
    )
  return (
    <ItemGroup className="gap-2">
      {files.map((f) => (
        <FileRow
          key={f.path}
          name={nameOf(f.path)}
          icon={iconFor(f.path)}
          description={
            <>
              {f.denied
                ? "Kept private"
                : HOW_LABEL[f.how] + " " + timeAgo(f.at)}{" "}
              · {folderOf(f.path)}
            </>
          }
          disabled={!!f.denied}
          onOpen={() => openFile(chatId, f.path)}
        />
      ))}
    </ItemGroup>
  )
}
