import * as React from "react"
import {
  ChevronDownIcon,
  CircleCheckIcon,
  CircleXIcon,
  SquareTerminalIcon,
} from "lucide-react"

import { StepDetail } from "@/components/chat/step-detail"
import { Spinner } from "@/components/ui/spinner"
import { isBusy } from "@/core/chats"
import { stableCommands, type CommandCache } from "@/core/commands-stable"
import { commandsOf, type Command } from "@/core/desk"
import type { View } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"

export function useCommands(view: View) {
  const chatId = view.name === "chat" ? view.id : null
  const events = useHub((s) =>
    chatId && s.chat?.id === chatId ? s.chat.events : null
  )
  const running = useHub(
    (s) =>
      !!chatId &&
      isBusy(s.sessions.find((x) => x.id === chatId) ?? { status: "idle" })
  )
  const [cache] = React.useState<CommandCache>(() => new WeakMap())
  const commands = React.useMemo(
    () => (events ? stableCommands(cache, commandsOf(events)) : []),
    [cache, events]
  )
  return { chatId, loaded: events !== null, running, commands }
}

export function CommandsPanel({
  commands: { chatId, loaded, running, commands },
}: {
  commands: ReturnType<typeof useCommands>
}) {
  const scroller = React.useRef<HTMLDivElement>(null)
  const atEnd = React.useRef(true)
  React.useLayoutEffect(() => {
    const el = scroller.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [commands.length, chatId])

  return (
    <>
      <div
        ref={scroller}
        role="log"
        aria-label="Commands Claude ran"
        className="min-h-0 flex-1 overflow-y-auto font-mono text-xs"
        onScroll={(e) => {
          const el = e.currentTarget
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
      >
        {!chatId ? (
          <Quiet>
            No chat is showing. Open a chat to see the commands Claude ran in
            it.
          </Quiet>
        ) : !loaded ? (
          <Quiet>Loading the chat…</Quiet>
        ) : commands.length === 0 ? (
          <Quiet>Claude hasn&apos;t run any commands in this chat yet.</Quiet>
        ) : (
          <ul className="flex flex-col py-1">
            {commands.map((c, i) => (
              <CommandRow
                key={c.event.id ?? i}
                command={c}
                running={running && !c.result}
              />
            ))}
          </ul>
        )}
      </div>
    </>
  )
}

export function Quiet({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-3 py-3 font-sans text-sm text-muted-foreground">
      {children}
    </p>
  )
}

const CommandRow = React.memo(function CommandRow({
  command: c,
  running,
}: {
  command: Command
  running: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const state = c.result
    ? c.result.ok
      ? "ok"
      : "failed"
    : running
      ? "running"
      : "unknown"
  return (
    <li
      data-command={state}
      className="border-b border-border/50 last:border-0"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-start gap-2 px-3 py-1 text-left outline-none hover:bg-muted/60 focus-visible:bg-muted"
      >
        <span className="mt-0.5 shrink-0" aria-label={STATE_WORDS[state]}>
          {state === "ok" && (
            <CircleCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          )}
          {state === "failed" && (
            <CircleXIcon className="size-3.5 text-destructive" />
          )}
          {state === "running" && <Spinner className="size-3.5" />}
          {state === "unknown" && (
            <SquareTerminalIcon className="size-3.5 text-muted-foreground" />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn("truncate", state === "failed" && "text-destructive")}
          >
            <span className="text-muted-foreground select-none">$ </span>
            {c.command}
          </span>
          {c.preview && (
            <span className="truncate text-muted-foreground">{c.preview}</span>
          )}
        </span>
        <ChevronDownIcon
          className={cn(
            "mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180"
          )}
        />
      </button>
      {open && (
        <div className="px-3 pb-2 font-sans">
          <StepDetail step={c.event} result={c.result} />
        </div>
      )}
    </li>
  )
})

const STATE_WORDS = {
  ok: "Worked",
  failed: "Failed",
  running: "Running",
  unknown: "No result",
}
