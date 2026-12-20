import * as React from "react"
import { CheckIcon, ClockIcon, PaperclipIcon } from "lucide-react"

import { useFilePicker } from "@/components/attachments/file-picker"
import { PickedAttachments } from "@/components/attachments/picked-attachments"
import { useDraft } from "@/components/attachments/use-draft"
import { useConfirm } from "@/components/confirm"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { confirmations } from "@/core/confirmations"
import { draftKey } from "@/core/drafts"
import { folderName, titleOf } from "@/core/format"
import { hub } from "@/core/hub"
import {
  afterReset,
  atFrom,
  daysAhead,
  defaultTime,
  nameIsShared,
  pcTimeText,
  quickPicks,
  timeBox,
  timeProblem,
  whenText,
  withTime,
} from "@/core/schedules"
import type { Schedule, Session, WaitingFor } from "@/core/types"
import { attachmentsLabel } from "@/core/uploads"
import { useHub } from "@/core/use-hub"
import { isWaitingFor, waitsForText } from "@/core/waiting"
import { cn } from "@/lib/utils"

export function SendLaterSheet({
  session,
  editing,
  open,
  onOpenChange,
}: {
  session: Session | null
  editing?: Schedule
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-2xl overflow-y-auto rounded-t-2xl"
      >
        <Body
          session={session}
          editing={editing}
          done={() => onOpenChange(false)}
        />
      </SheetContent>
    </Sheet>
  )
}

function Body({
  session,
  editing,
  done,
}: {
  session: Session | null
  editing?: Schedule
  done: () => void
}) {
  const confirm = useConfirm()
  const draft = useDraft(draftKey(session?.id ?? "none"))
  const picker = useFilePicker(draft.addFiles)
  const [now] = React.useState(() => Date.now())
  const [editText, setEditText] = React.useState(editing?.text ?? "")
  const [at, setAt] = React.useState<number | null>(
    editing && editing.at > now ? editing.at : defaultTime(now)
  )
  const [reset, setReset] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [refused, setRefused] = React.useState<string | null>(null)
  const pcTimeZone = useHub((x) => x.pcTimeZone)
  const sessions = useHub((x) => x.sessions)

  const title = editing?.title ?? (session ? titleOf(session) : "this chat")
  const waiting: WaitingFor | undefined =
    session && isWaitingFor(session.waiting) ? session.waiting : undefined
  const text = editing ? editText : draft.text
  const setText = editing ? setEditText : draft.setText
  const hasContent = !!text.trim() || draft.ids.length > 0 || !!editing
  const picks = quickPicks(now)
  const when = reset && waiting ? afterReset(waiting.resetAt) : at
  const problem = timeProblem(when, now)
  const day = at !== null && daysAhead(at, now) === 1 ? "tomorrow" : "today"
  const later = at !== null && daysAhead(at, now) > 1
  const ready =
    !busy &&
    !problem &&
    when !== null &&
    (editing ? !!text.trim() || editing.attachments.length > 0 : hasContent) &&
    !(editing ? false : draft.uploading)

  const choose = (t: number) => {
    setAt(t)
    setReset(false)
  }

  const keep = async (
    ask: () => Promise<{ ok: true } | { ok: false; text: string }>,
    after: () => void
  ) => {
    setBusy(true)
    setRefused(null)
    const r = await ask()
    setBusy(false)
    if (!r.ok) {
      setRefused(r.text)
      return
    }
    after()
    done()
  }

  const submit = async () => {
    if (!ready || when === null) return
    if (editing) {
      if (!(await confirm(confirmations.editSchedule(editing, when, text))))
        return
      await keep(
        () => hub.editSchedule(editing.id, { at: when, text: text.trim() }),
        () => {}
      )
      return
    }
    if (!session) return
    const files = attachmentsLabel(draft.sent)
    const ok = await confirm(
      confirmations.schedule({
        title,
        at: when,
        text,
        files,
        reset: reset && !!waiting,
        moves: !!waiting?.to,
        elsewhere:
          session.source !== "Hub" ? (session.source ?? "VS Code") : null,
        folder: nameIsShared(
          title,
          sessions.map((x) => ({ title: titleOf(x), key: x.id })),
          session.id
        )
          ? folderName(session.cwd)
          : null,
        pcTime: pcTimeText(when, pcTimeZone),
      })
    )
    if (!ok) return
    await keep(
      () =>
        hub.schedule(session, {
          at: when,
          text: text.trim(),
          attachments: draft.ids,
          reset: reset && !!waiting,
        }),
      () => draft.clear()
    )
  }

  return (
    <>
      <SheetHeader className="pr-12">
        <SheetTitle>
          {editing ? "Change a scheduled message" : "Send later"}
        </SheetTitle>
        <SheetDescription className="line-clamp-2 break-words">
          To “{title}”. The hub sends it from the PC at the time you pick.
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-5 px-4">
        <Field>
          <FieldLabel htmlFor="later-text">Message</FieldLabel>
          <Textarea
            id="later-text"
            value={text}
            rows={3}
            className="max-h-48 min-h-20"
            placeholder="What should Claude be told?"
            onChange={(e) => setText(e.target.value)}
          />
          {!editing && (
            <>
              <PickedAttachments
                items={draft.files}
                onRemove={draft.removeFile}
              />
              {picker.input}
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={picker.open}
              >
                <PaperclipIcon data-icon="inline-start" />
                Attach photos or files
              </Button>
            </>
          )}
          {editing && editing.attachments.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {attachmentsLabel(editing.attachments)} stay attached.
            </p>
          )}
        </Field>

        <div className="flex flex-col gap-2.5">
          <span className="text-sm font-medium">When</span>
          {waiting && (
            <button
              type="button"
              aria-pressed={reset}
              onClick={() => setReset(true)}
              className={cn(
                "flex items-center gap-3 rounded-xl border bg-card px-3 py-2.5 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                reset && "border-primary bg-primary/5 ring-1 ring-primary"
              )}
            >
              <ClockIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">
                  {waiting.to
                    ? `When ${waitsForText(waiting)}`
                    : `When ${waitsForText(waiting)} resets`}
                </span>
                <span className="text-xs text-muted-foreground">
                  The chat is waiting for it ·{" "}
                  {whenText(afterReset(waiting.resetAt), now)}
                </span>
              </span>
              {reset && <CheckIcon className="size-4 shrink-0 text-primary" />}
            </button>
          )}
          <div className="flex flex-wrap gap-2">
            {picks.map((p) => (
              <Button
                key={p.label}
                variant={!reset && at === p.at ? "default" : "outline"}
                aria-pressed={!reset && at === p.at}
                onClick={() => choose(p.at)}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant={
                !reset && !later && day === "today" ? "secondary" : "outline"
              }
              aria-pressed={!reset && !later && day === "today"}
              onClick={() => {
                setReset(false)
                setAt(atFrom("today", timeBox(at ?? defaultTime(now)), now))
              }}
            >
              Today
            </Button>
            <Button
              variant={
                !reset && !later && day === "tomorrow" ? "secondary" : "outline"
              }
              aria-pressed={!reset && !later && day === "tomorrow"}
              onClick={() => {
                setReset(false)
                setAt(atFrom("tomorrow", timeBox(at ?? defaultTime(now)), now))
              }}
            >
              Tomorrow
            </Button>
            <Input
              type="time"
              aria-label="Time"
              className="h-8 min-w-0 flex-1 tabular-nums"
              value={at === null ? "" : timeBox(at)}
              onChange={(e) => {
                setReset(false)
                setAt(withTime(at, e.target.value, now))
              }}
            />
          </div>
          <p
            className={cn(
              "text-sm",
              problem ? "text-destructive" : "text-muted-foreground"
            )}
            role={problem ? "alert" : undefined}
          >
            {problem ??
              `It goes ${when !== null ? whenText(when, now) : ""}${reset ? ", a little after the reset" : ""}.`}
          </p>
        </div>
      </div>
      <SheetFooter className="pb-[max(1rem,env(safe-area-inset-bottom))]">
        {refused && (
          <p
            role="alert"
            className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {refused} Your message is still here.
          </p>
        )}
        <Button size="lg" className="h-11" disabled={!ready} onClick={submit}>
          {busy ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <ClockIcon data-icon="inline-start" />
          )}
          {busy ? "Asking the hub…" : editing ? "Save changes" : "Schedule"}
        </Button>
      </SheetFooter>
    </>
  )
}
