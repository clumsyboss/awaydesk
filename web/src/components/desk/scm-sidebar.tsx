import * as React from "react"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  RefreshCwIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { openSide, side } from "@/core/desk"
import { useHub } from "@/core/use-hub"
import {
  branchLabel,
  changeCount,
  groupsOf,
  layerForChange,
  layerForCommitFile,
  leftOut,
  markOf,
  noChangesWords,
  sideOfGroup,
  splitPath,
  stepFinished,
  summaryProblem,
  upstreamLabel,
  whenLabel,
  type Group,
  type GroupKey,
  type ScmCommit,
  type ScmCommitLine,
  type ScmFile,
} from "@/core/scm"
import { scm } from "@/core/scm-hub"
import type { ChatScm } from "@/core/scm-store"
import { cn } from "@/lib/utils"
import { IconButton } from "./sidebar"
import { Head, NoChat, useFolder } from "./sidebar-parts"
import { folderName } from "@/core/format"
import { nameEnds, shownText } from "@/core/shown-text"

function useChatScm(chatId: string): ChatScm | undefined {
  return React.useSyncExternalStore(
    scm.subscribe,
    () => scm.get().chats[chatId]
  )
}

export function ScmSidebar({ chatId }: { chatId: string }) {
  if (!chatId)
    return (
      <>
        <Head title="Source control" />
        <NoChat what="its git changes and history" />
      </>
    )
  return <ChatScmView key={chatId} chatId={chatId} />
}

function ChatScmView({ chatId }: { chatId: string }) {
  const cwd = useFolder(chatId)
  const state = useChatScm(chatId)
  React.useEffect(() => scm.watch(chatId), [chatId])
  const status = useHub((s) => s.sessions.find((x) => x.id === chatId)?.status)
  const updatedAt = useHub(
    (s) => s.sessions.find((x) => x.id === chatId)?.updatedAt
  )
  const seen = React.useRef<{ status: string; updatedAt: number } | null>(null)
  React.useEffect(() => {
    const next =
      status !== undefined && updatedAt !== undefined
        ? { status, updatedAt }
        : null
    if (stepFinished(seen.current, next)) scm.stepDone(chatId)
    seen.current = next
  }, [chatId, status, updatedAt])

  const refreshing = !!state?.refreshing
  return (
    <>
      <Head
        title="Source control"
        subtitle={cwd ? folderName(cwd) : undefined}
      >
        <IconButton
          label="Refresh source control"
          onClick={() => scm.refresh(chatId)}
        >
          <RefreshCwIcon className={cn(refreshing && "animate-spin")} />
        </IconButton>
      </Head>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-scm
        data-refreshing={refreshing ? "" : undefined}
        aria-busy={refreshing}
      >
        <Body chatId={chatId} state={state} />
      </div>
    </>
  )
}

function Body({ chatId, state }: { chatId: string; state?: ChatScm }) {
  if (!state || (!state.summary && !state.error))
    return (
      <p className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
        <Spinner className="size-3.5" aria-label="Looking" /> Looking at the
        folder…
      </p>
    )
  if (!state.summary)
    return <Said>{state.error}</Said>
  const problem = summaryProblem(state.summary)
  if (problem) return <Said>{problem}</Said>
  if (!state.summary.git || !state.summary.repo) return null
  const s = state.summary
  const up = upstreamLabel(s.upstream)
  return (
    <>
      <div className="shrink-0 border-b px-3 py-2 text-sm">
        <div className="flex items-center gap-1.5">
          <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span
            className="min-w-0 truncate font-medium"
            data-scm-branch
            title={branchLabel(s)}
          >
            {branchLabel(s)}
          </span>
        </div>
        {up && (
          <p
            className="mt-0.5 truncate pl-5 text-xs text-muted-foreground"
            data-scm-upstream
            title={up}
          >
            {up}
          </p>
        )}
        {state.refreshing && (
          <p
            role="status"
            data-scm-refreshing
            className="mt-0.5 pl-5 text-xs text-muted-foreground"
          >
            Refreshing…
          </p>
        )}
        {state.error && (
          <p
            role="alert"
            data-scm-error
            className="mt-1 pl-5 text-xs text-destructive"
          >
            {state.error}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <Changes chatId={chatId} state={state} commit={s.commit} />
        <History chatId={chatId} state={state} />
      </div>
    </>
  )
}

function Said({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="status"
      data-scm-said
      className="px-4 py-8 text-center text-sm text-muted-foreground"
    >
      {children}
    </p>
  )
}

function SectionTitle({
  children,
  count,
}: {
  children: React.ReactNode
  count?: number
}) {
  return (
    <h3 className="flex items-center gap-2 px-3 pt-3 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      {children}
      {count !== undefined && (
        <span className="rounded-full bg-muted px-1.5 text-[0.625rem] font-medium tabular-nums">
          {count}
        </span>
      )}
    </h3>
  )
}

function Changes({
  chatId,
  state,
  commit,
}: {
  chatId: string
  state: ChatScm
  commit: string | null
}) {
  const c = state.changes
  if (!c) return null
  const groups = groupsOf(c)
  const left = leftOut(c)
  return (
    <section aria-label="Changes">
      <SectionTitle count={changeCount(c)}>Changes</SectionTitle>
      {!groups.length && (
        <p className="px-3 py-2 text-sm text-muted-foreground">
          {noChangesWords({ commit })}
        </p>
      )}
      {groups.map((g) => (
        <ChangeGroup key={g.key} chatId={chatId} group={g} />
      ))}
      {left && (
        <p
          data-scm-left-out
          className="px-3 pt-1 pb-2 text-xs text-muted-foreground"
        >
          {left}
        </p>
      )}
    </section>
  )
}

function ChangeGroup({ chatId, group }: { chatId: string; group: Group }) {
  const [shut, setShut] = React.useState(false)
  const Chevron = shut ? ChevronRightIcon : ChevronDownIcon
  return (
    <div data-scm-group={group.key}>
      <button
        type="button"
        aria-expanded={!shut}
        onClick={() => setShut((v) => !v)}
        className="flex w-full items-center gap-1 px-2 py-1 text-left text-xs font-medium outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <Chevron className="size-3.5 text-muted-foreground" />
        <span>{group.title}</span>
        <span
          data-scm-count
          className="rounded-full bg-muted px-1.5 text-[0.625rem] font-medium text-muted-foreground tabular-nums"
        >
          {group.files.length}
        </span>
      </button>
      {!shut && (
        <ul>
          {group.files.map((f) => (
            <li key={group.key + ":" + f.path}>
              <FileRow
                file={f}
                scmKey={group.key + ":" + f.path}
                onOpen={
                  sideOfGroup(group.key as GroupKey)
                    ? () =>
                        side.update((s) =>
                          openSide(
                            s,
                            layerForChange(
                              chatId,
                              sideOfGroup(group.key)!,
                              f
                            )
                          )
                        )
                    : undefined
                }
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const MARK_TONE: Record<string, string> = {
  M: "text-amber-600 dark:text-amber-400",
  A: "text-emerald-600 dark:text-emerald-400",
  D: "text-red-600 dark:text-red-400",
  R: "text-sky-600 dark:text-sky-400",
  C: "text-sky-600 dark:text-sky-400",
  T: "text-amber-600 dark:text-amber-400",
  U: "text-red-600 dark:text-red-400",
  "?": "text-emerald-600 dark:text-emerald-400",
}

function FileRow({
  file,
  scmKey,
  onOpen,
  indent = false,
}: {
  file: ScmFile
  scmKey: string
  onOpen?: () => void
  indent?: boolean
}) {
  const mark = markOf(file.status)
  const lfs = file.filter === "lfs"
  const split = splitPath(file.path)
  const { head, tail } = nameEnds(shownText(split.name))
  const folder = shownText(split.folder)
  const shownPath = shownText(file.path)
  const word = lfs ? "Kept in Git LFS" : mark.word
  const body = (
    <>
      <span
        data-scm-mark={file.status}
        title={word}
        aria-label={word}
        className={cn(
          "flex h-4 w-5 shrink-0 items-center justify-center rounded-sm bg-muted font-mono text-[0.625rem] font-semibold",
          lfs ? "text-muted-foreground" : MARK_TONE[file.status]
        )}
      >
        {lfs ? "LFS" : mark.letter}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span data-scm-name className="flex min-w-0 text-sm">
            <span className="truncate">{head}</span>
            {tail && <span className="shrink-0">{tail}</span>}
          </span>
          {folder && (
            <span className="min-w-0 shrink-[1000] truncate text-xs text-muted-foreground">
              {folder}
            </span>
          )}
        </span>
        {file.from && (
          <span
            data-scm-from
            className="truncate text-xs text-muted-foreground"
          >
            from {shownText(file.from)}
          </span>
        )}
        {lfs && (
          <span className="truncate text-xs text-muted-foreground">
            kept in Git LFS
          </span>
        )}
      </span>
    </>
  )
  const cls = cn(
    "flex w-full items-center gap-2 py-1 pr-3 text-left outline-none",
    indent ? "pl-8" : "pl-4"
  )
  return onOpen ? (
    <button
      type="button"
      data-scm-file={scmKey}
      title={shownPath}
      onClick={onOpen}
      className={cn(
        cls,
        "hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      )}
    >
      {body}
    </button>
  ) : (
    <div data-scm-file={scmKey} title={shownPath} className={cls}>
      {body}
    </div>
  )
}

function History({ chatId, state }: { chatId: string; state: ChatScm }) {
  const log = state.log
  if (!log) return null
  return (
    <section aria-label="History" className="pb-4">
      <SectionTitle>History</SectionTitle>
      {!log.commits.length && (
        <p className="px-3 py-2 text-sm text-muted-foreground">
          No commits yet.
        </p>
      )}
      <ul data-scm-history>
        {log.commits.map((c) => (
          <li key={c.id}>
            <CommitRow chatId={chatId} commit={c} state={state} />
          </li>
        ))}
      </ul>
      {state.moreError && (
        <p role="alert" className="px-3 py-1 text-xs text-destructive">
          {state.moreError}
        </p>
      )}
      {log.more && (
        <div className="px-3 pt-1">
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            disabled={state.moreLoading}
            onClick={() => void scm.more(chatId)}
          >
            {state.moreLoading ? "Loading…" : "Show more"}
          </Button>
        </div>
      )}
    </section>
  )
}

function CommitRow({
  chatId,
  commit,
  state,
}: {
  chatId: string
  commit: ScmCommitLine
  state: ChatScm
}) {
  const [open, setOpen] = React.useState(false)
  const files = state.commits[commit.id]
  React.useEffect(
    () => (open ? scm.hold(chatId, commit.id) : undefined),
    [open, chatId, commit.id]
  )
  const missing = !files
  React.useEffect(() => {
    if (open && missing) void scm.openCommit(chatId, commit.id)
  }, [open, missing, chatId, commit.id])
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon
  const subject = shownText(commit.subject) || "(no message)"
  return (
    <div data-scm-commit={commit.short}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-start gap-1.5 py-1.5 pr-3 pl-2 text-left outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <Chevron className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            data-scm-subject
            title={subject}
            className="line-clamp-2 text-sm [overflow-wrap:anywhere]"
          >
            {subject}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <GitCommitHorizontalIcon className="size-3 shrink-0" />
            <span className="font-mono">{commit.short}</span>
            <span className="truncate" title={shownText(commit.author)}>
              {shownText(commit.author)} · {whenLabel(commit.date)}
            </span>
          </span>
        </span>
      </button>
      {open && (
        <CommitFiles chatId={chatId} commit={commit} files={files} />
      )}
    </div>
  )
}

function CommitFiles({
  chatId,
  commit,
  files,
}: {
  chatId: string
  commit: ScmCommitLine
  files: ChatScm["commits"][string] | undefined
}) {
  if (!files || files.state === "loading")
    return (
      <p className="pb-2 pl-8 text-xs text-muted-foreground">
        Getting the files…
      </p>
    )
  if (files.state === "failed")
    return (
      <p role="alert" className="pr-3 pb-2 pl-8 text-xs text-destructive">
        {files.error}{" "}
        <button
          type="button"
          className="text-primary underline underline-offset-3"
          onClick={() => void scm.openCommit(chatId, commit.id)}
        >
          Retry
        </button>
      </p>
    )
  const d: ScmCommit = files.data
  const left = leftOut(d)
  return (
    <div data-scm-commit-files={commit.short} className="pb-2">
      {d.commit.subject.length > 60 && (
        <p className="max-h-32 overflow-y-auto pr-3 pb-1 pl-8 text-xs [overflow-wrap:anywhere]">
          {shownText(d.commit.subject)}
        </p>
      )}
      {d.commit.body && (
        <p className="pr-3 pb-1 pl-8 text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
          {shownText(d.commit.body)}
        </p>
      )}
      {!d.files.length && (
        <p className="pr-3 pb-1 pl-8 text-xs text-muted-foreground">
          This commit changed no file in this folder.
        </p>
      )}
      <ul>
        {d.files.map((f) => (
          <li key={f.path}>
            <FileRow
              file={f}
              indent
              scmKey={commit.short + ":" + f.path}
              onOpen={() =>
                side.update((s) =>
                  openSide(s, layerForCommitFile(chatId, d.commit.id, f))
                )
              }
            />
          </li>
        ))}
      </ul>
      {left && (
        <p className="pr-3 pl-8 text-xs text-muted-foreground">{left}</p>
      )}
    </div>
  )
}
