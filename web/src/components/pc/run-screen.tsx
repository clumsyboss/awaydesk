import * as React from "react"
import { CircleStopIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Screen, ScreenHeader } from "@/components/screen"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { confirmations } from "@/core/confirmations"
import { folderName } from "@/core/format"
import { hub } from "@/core/hub"
import {
  canStop,
  commandOf,
  isRunning,
  pcWords,
  runWords,
  stripAnsi,
  tailOf,
} from "@/core/pc"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"

export function RunScreen({ runId }: { runId: string }) {
  const run = useHub((s) => s.runs.find((r) => r.runId === runId))
  return (
    <Screen>
      <ScreenHeader
        title={run ? commandOf(run.script) : "Run"}
        subtitle={run ? folderName(run.folder) : undefined}
        back
      />
      <RunBody runId={runId} />
    </Screen>
  )
}

export function RunBody({ runId }: { runId: string }) {
  const confirm = useConfirm()
  const run = useHub((s) => s.runs.find((r) => r.runId === runId))
  const raw = useHub((s) => s.runOutput[runId])
  const connected = useHub((s) => s.connected)
  const [missing, setMissing] = React.useState<string | null>(null)
  const [stopping, setStopping] = React.useState(false)

  React.useEffect(() => {
    if (!connected) return
    void hub.loadRun(runId).then((r) => {
      if (!r.ok) setMissing(pcWords(r.error, "actions"))
    })
    return () => {
      void hub.pc.watch(runId, false)
    }
  }, [runId, connected])

  const shown = React.useMemo(() => {
    const t = tailOf(stripAnsi(raw ?? ""))
    return t
  }, [raw])

  const box = React.useRef<HTMLDivElement>(null)
  const atEnd = React.useRef(true)
  React.useLayoutEffect(() => {
    const el = box.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [shown.text])

  const running = !!run && isRunning(run)
  const stoppable = !!run && canStop(run)
  const stop = async () => {
    if (!run || !(await confirm(confirmations.stopRun(run.script)))) return
    setStopping(true)
    const r = await hub.pc.stop(runId)
    setStopping(false)
    if (!r.ok)
      toast.add({
        title: "Couldn't stop it",
        description: pcWords(r.error),
        type: "error",
      })
  }

  const failed = run?.status === "failed"
  return (
    <>
      <div
        className={cn(
          "flex shrink-0 items-center gap-2 border-b px-3 py-2 text-sm",
          failed && "text-destructive"
        )}
      >
        {running && <Spinner />}
        <span className="min-w-0 flex-1 truncate">
          {run ? runWords(run) : (missing ?? "Loading…")}
        </span>
        {stoppable && (
          <Button
            variant="destructive"
            size="sm"
            disabled={stopping || !connected}
            onClick={stop}
          >
            <CircleStopIcon data-icon="inline-start" />
            Stop
          </Button>
        )}
      </div>
      {run?.note && (
        <p
          role="status"
          className="shrink-0 border-b bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
        >
          {run.note}
        </p>
      )}
      <div
        ref={box}
        className="min-h-0 flex-1 overflow-y-auto bg-muted/40 px-3 py-2"
        onScroll={(e) => {
          const el = e.currentTarget
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {shown.left > 0 && (
          <p className="pb-2 text-xs text-muted-foreground">
            The first {shown.left} lines are left out.
          </p>
        )}
        <pre
          aria-label="Output"
          className="font-mono text-xs leading-5 break-words whitespace-pre-wrap"
        >
          {shown.text ||
            (running ? "Waiting for output…" : run ? "It wrote nothing." : "")}
        </pre>
      </div>
    </>
  )
}
