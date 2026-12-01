import { CheckIcon, PinIcon, PinOffIcon, XIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { confirmations } from "@/core/confirmations"
import { titleOf } from "@/core/format"
import { hub } from "@/core/hub"
import {
  needsSwitcher,
  pinChoices,
  pinWords,
  waitingFor,
  waitingText,
} from "@/core/pinning"
import type { Session } from "@/core/types"
import { useHub } from "@/core/use-hub"

export function PinSheet({
  session,
  open,
  onOpenChange,
}: {
  session: Session
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const confirm = useConfirm()
  const overview = useHub((s) => s.overview)
  const waiting = useHub((s) => waitingFor(s.pinWaits, session.id))
  const needs = needsSwitcher(overview)
  const choices = pinChoices(overview, session)
  const labelOf = (name: string) =>
    overview?.accounts.find((a) => a.name === name)?.label ?? name

  const pin = async (name: string, label: string) => {
    onOpenChange(false)
    if (await confirm(confirmations.pinChat(session, label)))
      hub.pinChat(session.id, name)
  }
  const unpin = async () => {
    onOpenChange(false)
    if (await confirm(confirmations.unpinChat(session)))
      hub.unpinChat(session.id)
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="gap-2 rounded-t-2xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <SheetHeader className="px-0">
          <SheetTitle>Pin to account</SheetTitle>
          <SheetDescription className="truncate">
            “{titleOf(session)}” · {pinWords(session)}
          </SheetDescription>
        </SheetHeader>
        {needs ? (
          <Alert>
            <PinOffIcon />
            <AlertTitle>Needs Switcher 1.5</AlertTitle>
            <AlertDescription>
              Pinning from a device needs Switcher for Claude Code 1.5 or later
              in VS Code on the PC. Update it there, then try again.
            </AlertDescription>
          </Alert>
        ) : waiting ? (
          <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
            <Spinner /> {waitingText(waiting, labelOf)}
          </p>
        ) : choices.length === 0 ? (
          <Alert>
            <PinOffIcon />
            <AlertTitle>No account has a pinning login yet</AlertTitle>
            <AlertDescription>
              Add one from Accounts, then pin this chat to it.
            </AlertDescription>
          </Alert>
        ) : (
          <>
            {choices.map((c) => (
              <Button
                key={c.name}
                variant="outline"
                className="h-11 justify-start"
                disabled={c.current}
                onClick={() => pin(c.name, c.label)}
              >
                {c.current ? (
                  <CheckIcon data-icon="inline-start" />
                ) : (
                  <PinIcon data-icon="inline-start" />
                )}
                {c.label}
                {c.current && (
                  <span className="ml-auto text-xs text-muted-foreground">
                    Pinned here
                  </span>
                )}
              </Button>
            ))}
            {session.pinned && (
              <Button
                variant="outline"
                className="h-11 justify-start"
                onClick={unpin}
              >
                <PinOffIcon data-icon="inline-start" /> Unpin
              </Button>
            )}
          </>
        )}
        <Button
          variant="ghost"
          className="h-11"
          onClick={() => onOpenChange(false)}
        >
          <XIcon data-icon="inline-start" /> Close
        </Button>
      </SheetContent>
    </Sheet>
  )
}

export function PinNote({ chatId }: { chatId: string }) {
  const waiting = useHub((s) => waitingFor(s.pinWaits, chatId))
  const note = useHub((s) => s.pinNotes[chatId])
  const overview = useHub((s) => s.overview)
  const labelOf = (name: string) =>
    overview?.accounts.find((a) => a.name === name)?.label ?? name
  if (!waiting && !note) return null
  return (
    <div
      role="status"
      className="flex items-start gap-2 border-b bg-muted/50 px-3 py-2 text-sm"
    >
      {waiting ? (
        <>
          <Spinner className="mt-0.5" />
          <p className="min-w-0 flex-1">{waitingText(waiting, labelOf)}</p>
        </>
      ) : (
        note && (
          <>
            <PinIcon
              className={
                note.ok
                  ? "mt-0.5 size-4 shrink-0"
                  : "mt-0.5 size-4 shrink-0 text-destructive"
              }
            />
            <p className="min-w-0 flex-1">{note.text}</p>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss"
              onClick={() => hub.dismissPinNote(chatId)}
            >
              <XIcon />
            </Button>
          </>
        )
      )}
    </div>
  )
}
