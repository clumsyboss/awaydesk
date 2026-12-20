import * as React from "react"
import { useArrivals } from "@/components/use-arrivals"
import { ChevronRightIcon, PlayIcon, TerminalIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Screen, ScreenBody, ScreenHeader, Section } from "@/components/screen"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { confirmations } from "@/core/confirmations"
import { folderName, isTime } from "@/core/format"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import {
  alsoRuns,
  commandOf,
  isRunning,
  pcWords,
  runWords,
  type ActionsFor,
  type Run,
  type ScriptAction,
} from "@/core/pc"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"
import { TurnedOff } from "./turned-off"

export function useScripts(chatId: string) {
  const on = useHub((s) => s.pc?.actions)
  const ready = useHub((s) => s.ready)
  const runs = useHub((s) => s.runs)
  const mine = React.useMemo(
    () => runs.filter((r) => r.chatId === chatId),
    [runs, chatId]
  )
  const [found, setFound] = React.useState<ActionsFor | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!on) return
    void hub.refreshRuns()
    void hub.pc.actionsFor(chatId).then((r) => {
      if (r.ok) setFound(r)
      else setError(pcWords(r.error, "actions"))
    })
  }, [chatId, on])

  return { on, ready, runs, mine, found, error }
}

export function runningOf(
  script: string,
  chatId: string,
  runs: Run[],
  found: ActionsFor
) {
  return (
    runs.find(
      (r) => isRunning(r) && r.script === script && r.chatId === chatId
    ) ?? found.running.find((r) => r.script === script)
  )
}

export function ScriptsScreen({ chatId }: { chatId: string }) {
  const { on, ready, runs, mine, found, error } = useScripts(chatId)

  const folder = found?.folder
  return (
    <Screen>
      <ScreenHeader
        title="Run on PC"
        subtitle={folder ? folderName(folder) : undefined}
        back
      />
      {ready && !on ? (
        <>
          <TurnedOff what="actions" />
          {mine.length > 0 && (
            <ScreenBody className="pt-0">
              <RecentRuns runs={mine} chatId={chatId} />
            </ScreenBody>
          )}
        </>
      ) : (
        <ScreenBody>
          {error ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <TerminalIcon />
                </EmptyMedia>
                <EmptyTitle>Nothing to run here</EmptyTitle>
                <EmptyDescription>{error}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : !found ? (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          ) : found.actions.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <TerminalIcon />
                </EmptyMedia>
                <EmptyTitle>No scripts in this folder</EmptyTitle>
                <EmptyDescription>
                  Its package.json has no scripts to run.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Section title={`Scripts · ${found.actions.length}`}>
              <div className="flex flex-col gap-2">
                {found.actions.map((a) => (
                  <ScriptRow
                    key={a.id}
                    action={a}
                    chatId={chatId}
                    folder={found.folder}
                    running={runningOf(a.id, chatId, runs, found)}
                  />
                ))}
              </div>
            </Section>
          )}
          {mine.length > 0 && <RecentRuns runs={mine} chatId={chatId} />}
        </ScreenBody>
      )}
    </Screen>
  )
}

export function ScriptRow({
  action,
  chatId,
  folder,
  running,
  onOpenRun,
  compact = false,
}: {
  action: ScriptAction
  chatId: string
  folder: string
  running?: Run
  onOpenRun?: (runId: string) => void
  compact?: boolean
}) {
  const openRun = (runId: string) =>
    onOpenRun ? onOpenRun(runId) : navigation.go({ name: "run", runId, chatId })
  const confirm = useConfirm()
  const [busy, setBusy] = React.useState(false)
  const connected = useHub((s) => s.connected)

  const run = async () => {
    if (
      !(await confirm(
        confirmations.runScript(action.id, folder, action.long, {
          pre: action.pre,
          post: action.post,
        })
      ))
    )
      return
    setBusy(true)
    const r = await hub.pc.run(chatId, action.id)
    setBusy(false)
    if (!r.ok)
      return void toast.add({
        title: "Couldn't run it",
        description: pcWords(r.error, "actions"),
        type: "error",
      })
    hub.noteRun({
      runId: r.runId,
      chatId,
      folder,
      script: action.id,
      long: action.long,
      status: "running",
      code: null,
      signal: null,
      startedAt: Date.now(),
      endedAt: null,
      ms: null,
    })
    openRun(r.runId)
  }

  return (
    <div
      className={cn(
        "flex items-center gap-3 border bg-card px-3",
        compact ? "rounded-lg py-1.5" : "rounded-xl py-3"
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-1",
          compact ? "items-baseline gap-3" : "flex-col gap-0.5"
        )}
      >
        <div className="flex shrink-0 items-center gap-2">
          <span className="truncate font-mono text-sm font-medium">
            {action.id}
          </span>
          {action.long && (
            <Badge variant="secondary" className="shrink-0">
              Keeps running
            </Badge>
          )}
        </div>
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
          {action.script}
        </span>
        {(action.pre || action.post) && !compact && (
          <span className="truncate text-xs text-muted-foreground">
            {alsoRuns(action)}
          </span>
        )}
      </div>
      {running ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => openRun(running.runId)}
        >
          <Spinner data-icon="inline-start" />
          Running
        </Button>
      ) : (
        <Button
          size="sm"
          disabled={busy || !connected}
          aria-label={"Run " + commandOf(action.id)}
          onClick={run}
        >
          {busy ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <PlayIcon data-icon="inline-start" />
          )}
          Run
        </Button>
      )}
    </div>
  )
}

const timeOf = (at: number) =>
  isTime(at)
    ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : ""

export function RecentRuns({
  runs,
  chatId,
  onOpenRun,
  compact = false,
}: {
  runs: Run[]
  chatId: string
  onOpenRun?: (runId: string) => void
  compact?: boolean
}) {
  const open = (runId: string) =>
    onOpenRun ? onOpenRun(runId) : navigation.go({ name: "run", runId, chatId })
  const arrives = useArrivals(runs.map((r) => r.runId))
  return (
    <Section title="Recent runs">
      <div className="flex flex-col gap-2">
        {runs.map((r) => (
          <button
            key={r.runId}
            type="button"
            className={cn(
              "flex items-center gap-3 border bg-card px-3 text-left active:bg-muted",
              arrives(r.runId) && "arrive",
              compact ? "rounded-lg py-1.5" : "rounded-xl py-3"
            )}
            onClick={() => open(r.runId)}
          >
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                r.status === "running"
                  ? "animate-pulse bg-emerald-500"
                  : r.status === "done"
                    ? "bg-emerald-500"
                    : r.status === "failed"
                      ? "bg-destructive"
                      : "bg-muted-foreground"
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-mono text-sm">
                {commandOf(r.script)}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {runWords(r)} · {timeOf(r.startedAt)}
              </span>
              {r.left && (
                <span className="truncate text-xs text-amber-700 dark:text-amber-400">
                  Left something running
                </span>
              )}
            </span>
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
      </div>
    </Section>
  )
}
