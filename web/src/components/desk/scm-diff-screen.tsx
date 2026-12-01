import * as React from "react"
import { RefreshCwIcon } from "lucide-react"

import { DiffView } from "@/components/code/diff-view"
import { Counts } from "@/components/files/changes-tab"
import { Note } from "@/components/files/file-row"
import { Screen, ScreenHeader } from "@/components/screen"
import { Button } from "@/components/ui/button"
import { diffStats, patchRows } from "@/core/edits"
import { nameOf } from "@/core/files"
import { hub } from "@/core/hub"
import {
  CUT_DIFF,
  diffMessage,
  scmCaption,
  scmKind,
  splitPath,
  type ScmDiff,
  type ScmLayer,
} from "@/core/scm"
import { scm } from "@/core/scm-hub"
import { langOf } from "@/core/text"
import { folderName } from "@/core/format"
import { shownText } from "@/core/shown-text"
import { cn } from "@/lib/utils"
import { useFolder } from "./sidebar-parts"

type Got =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "done"; data: ScmDiff }

function useDiff(layer: ScmLayer, version: number) {
  const key =
    layer.name === "gitdiff"
      ? "d:" + layer.chatId + ":" + layer.side + ":" + layer.path
      : "c:" + layer.chatId + ":" + layer.commit + ":" + layer.path
  const [round, setRound] = React.useState(0)
  const id = key + "#" + round + "#" + (layer.name === "gitdiff" ? version : 0)
  const [got, setGot] = React.useState<{
    key: string
    id: string
    value: Got
  } | null>(null)
  const latest = React.useRef(layer)
  React.useEffect(() => {
    latest.current = layer
  })
  React.useEffect(() => {
    let current = true
    const l = latest.current
    const ask =
      l.name === "gitdiff"
        ? hub.git.fileDiff(l.chatId, l.path, l.side, l.from)
        : hub.git.commitDiff(l.chatId, l.commit, l.path, l.from)
    void ask.then((r) => {
      if (!current) return
      setGot({
        key,
        id,
        value: r.ok
          ? { state: "done", data: r as ScmDiff }
          : { state: "failed", error: r.error },
      })
    })
    return () => {
      current = false
    }
  }, [key, id])
  const value: Got = got?.key === key ? got.value : { state: "loading" }
  const busy = got?.id !== id
  const again = React.useCallback(() => setRound((n) => n + 1), [])
  return { got: value, busy, again }
}

export function ScmDiffScreen({ layer }: { layer: ScmLayer }) {
  const version = React.useSyncExternalStore(
    scm.subscribe,
    () => scm.get().chats[layer.chatId]?.version ?? 0
  )
  const { got, busy, again } = useDiff(layer, version)
  const name = nameOf(layer.path)
  const folder = shownText(splitPath(layer.path).folder)
  const cwd = useFolder(layer.chatId)
  const repoName = cwd ? shownText(folderName(cwd)) : ""
  const data = got.state === "done" ? got.data : null
  const message = data ? diffMessage(data) : null
  const rows = React.useMemo(
    () => (data && !message ? patchRows(data.hunks) : null),
    [data, message]
  )
  const stats = rows ? diffStats(rows) : null
  const copy = rows
    ? rows
        .flatMap((r) => (r.t === "add" || r.t === "same" ? [r.text] : []))
        .join("\n")
    : ""
  const kind = scmKind(layer)
  return (
    <Screen>
      <ScreenHeader
        title={shownText(name)}
        subtitle={[kind, repoName, folder].filter(Boolean).join(" · ")}
        actions={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh this change"
            title="Refresh this change"
            disabled={busy}
            onClick={again}
          >
            <RefreshCwIcon className={cn(busy && "animate-spin")} />
          </Button>
        }
      />
      {got.state === "loading" && <Note>Getting the changes…</Note>}
      {got.state === "failed" && <Note retry={again}>{got.error}</Note>}
      {data && (
        <main
          className="min-h-0 flex-1 overflow-y-auto"
          data-scm-diff={layer.name}
        >
          <div className="mx-auto flex max-w-3xl flex-col gap-3 p-3">
            {stats && (
              <div className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
                {scmCaption(layer)}
                <span className="flex-1" />
                <Counts added={stats.add} removed={stats.del} />
              </div>
            )}
            {rows ? (
              <DiffView
                rows={rows}
                lang={langOf(name)}
                label={shownText(name)}
                copyText={copy}
              />
            ) : (
              <Note>{message ?? "There are no line changes to show for this file."}</Note>
            )}
            {data.cut && (
              <p
                data-scm-cut
                className="text-center text-xs text-muted-foreground"
              >
                {CUT_DIFF}
              </p>
            )}
          </div>
        </main>
      )}
    </Screen>
  )
}
