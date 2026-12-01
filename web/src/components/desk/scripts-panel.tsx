import * as React from "react"
import { ArrowLeftIcon, TerminalIcon } from "lucide-react"

import { TurnedOff } from "@/components/pc/turned-off"
import { RunBody } from "@/components/pc/run-screen"
import {
  RecentRuns,
  runningOf,
  ScriptRow,
  useScripts,
} from "@/components/pc/scripts-screen"
import { Spinner } from "@/components/ui/spinner"
import { folderName } from "@/core/format"
import type { View } from "@/core/navigation"
import { commandOf } from "@/core/pc"
import { useHub } from "@/core/use-hub"
import { Quiet } from "./commands-panel"
import { IconButton } from "./sidebar"

export function ScriptsPanel({ view }: { view: View }) {
  if (view.name !== "chat")
    return (
      <Quiet>
        No chat is showing. Open a chat to see the scripts in its folder.
      </Quiet>
    )
  return <ChatScripts key={view.id} chatId={view.id} />
}

function ChatScripts({ chatId }: { chatId: string }) {
  const [runId, setRunId] = React.useState<string | null>(null)
  const { on, ready, runs, mine, found, error } = useScripts(chatId)
  const run = useHub((s) => s.runs.find((r) => r.runId === runId))

  if (runId)
    return (
      <>
        <div className="flex h-8 shrink-0 items-center gap-1 border-b px-2 text-xs">
          <IconButton
            label="Back to the scripts"
            onClick={() => setRunId(null)}
          >
            <ArrowLeftIcon />
          </IconButton>
          <span className="min-w-0 truncate font-mono">
            {run ? commandOf(run.script) : "Run"}
          </span>
          {run && (
            <span className="min-w-0 truncate text-muted-foreground">
              {folderName(run.folder)}
            </span>
          )}
        </div>
        <RunBody runId={runId} />
      </>
    )

  if (ready && !on)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TurnedOff what="actions" compact />
        {mine.length > 0 && (
          <div className="px-3 pb-3">
            <RecentRuns
              runs={mine}
              chatId={chatId}
              compact
              onOpenRun={setRunId}
            />
          </div>
        )}
      </div>
    )

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2"
      aria-label="Scripts"
      role="region"
    >
      {error ? (
        <Quiet>{error}</Quiet>
      ) : !found ? (
        <div className="flex justify-center py-4">
          <Spinner />
        </div>
      ) : found.actions.length === 0 ? (
        <Quiet>
          <TerminalIcon className="mr-1 inline size-4 align-text-bottom" />
          No scripts in this folder. Its package.json has no scripts to run.
        </Quiet>
      ) : (
        <section
          className="flex flex-col gap-1.5"
          aria-label="Scripts in this folder"
        >
          <h2 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {folderName(found.folder)} · {found.actions.length}
          </h2>
          {found.actions.map((a) => (
            <ScriptRow
              key={a.id}
              action={a}
              chatId={chatId}
              folder={found.folder}
              running={runningOf(a.id, chatId, runs, found)}
              compact
              onOpenRun={setRunId}
            />
          ))}
        </section>
      )}
      {mine.length > 0 && (
        <RecentRuns runs={mine} chatId={chatId} compact onOpenRun={setRunId} />
      )}
    </div>
  )
}
