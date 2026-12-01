import { FileDiffIcon } from "lucide-react"

import { Section } from "@/components/screen"
import { ItemGroup } from "@/components/ui/item"
import {
  branchLine,
  folderOf,
  hasCounts,
  nameOf,
  STATUS_WORDS,
  type FileRoot,
  type GitChanges,
  type Reply,
} from "@/core/files"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { FileRow, Note } from "./file-row"
import { useAsk } from "./use-reply"

const NOT_A_REPO = /git repository/i

type Found = { root: FileRoot; reply: Reply<GitChanges> }

export function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="flex shrink-0 gap-2 text-sm tabular-nums">
      <span className="text-emerald-600 dark:text-emerald-400">+{added}</span>
      <span className="text-red-600 dark:text-red-400">&minus;{removed}</span>
    </span>
  )
}

export function ChangesTab({
  chatId,
  roots,
}: {
  chatId: string
  roots: FileRoot[]
}) {
  const [got, again] = useAsk<{ found: Found[] }>(
    async () => ({
      ok: true as const,
      found: await Promise.all(
        roots.map(async (root) => ({
          root,
          reply: await hub.files.changes(chatId, root.path),
        }))
      ),
    }),
    roots.map((r) => r.path).join("|")
  )
  if (!roots.length)
    return <Note>There are no folders to look at for this chat.</Note>
  if (got.state === "loading") return <Note>Looking for changes…</Note>
  if (got.state === "failed") return <Note retry={again}>{got.error}</Note>
  const { found } = got.data
  const notRepo = (f: Found) => !f.reply.ok && NOT_A_REPO.test(f.reply.error)
  if (found.every(notRepo))
    return (
      <Note>
        {found.length === 1 ? "This folder isn't" : "None of these folders is"}{" "}
        a git folder, so there is nothing to compare.
      </Note>
    )
  const shown = found.filter((f) => !notRepo(f))
  return (
    <div className="flex flex-col gap-5">
      {shown.map(({ root, reply }) => (
        <Section key={root.path} title={root.label}>
          {!reply.ok ? (
            <Note retry={again}>{reply.error}</Note>
          ) : (
            <>
              <p className="px-1 text-xs text-muted-foreground">
                {branchLine(reply)}
              </p>
              {!reply.files.length && (
                <Note>Nothing has changed since the last save.</Note>
              )}
              <ItemGroup className="gap-2">
                {reply.files.map((f) => (
                  <FileRow
                    key={f.path}
                    name={nameOf(f.path)}
                    icon={FileDiffIcon}
                    disabled={!!f.denied}
                    description={
                      <>
                        {f.denied ? "Kept private" : STATUS_WORDS[f.status]}
                        {folderOf(f.path) ? " · " + folderOf(f.path) : ""}
                      </>
                    }
                    trailing={
                      hasCounts(f) ? (
                        <Counts added={f.added!} removed={f.removed!} />
                      ) : undefined
                    }
                    onOpen={() =>
                      navigation.openOverlay({
                        name: "diff",
                        chatId,
                        root: root.path,
                        path: f.abs ?? f.path,
                      })
                    }
                  />
                ))}
              </ItemGroup>
              {reply.cut && (
                <p className="px-1 text-center text-xs text-muted-foreground">
                  Only the first changes are shown.
                </p>
              )}
            </>
          )}
        </Section>
      ))}
    </div>
  )
}
