import * as React from "react"
import {
  ClockIcon,
  EllipsisVerticalIcon,
  ListChecksIcon,
  MessageSquareIcon,
  PinIcon,
} from "lucide-react"

import { PinSheet } from "@/components/chat/pin-menu"
import { SendLaterSheet } from "@/components/schedule/send-later-sheet"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { titleOf } from "@/core/format"
import { navigation } from "@/core/navigation"
import { canPinChat } from "@/core/pinning"
import { canSchedule, pendingCount } from "@/core/schedules"
import type { Session } from "@/core/types"
import { useHub } from "@/core/use-hub"

export function ChatRowMenu({ session: s }: { session: Session }) {
  const [step, setStep] = React.useState<"menu" | "later" | "pin" | null>(null)
  const scheduled = useHub(
    (x) => x.schedules.filter((i) => i.chat === s.id).length
  )
  const waiting = useHub((x) => pendingCount(x.schedules, s.id))
  const may = canSchedule(s)

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="relative"
        aria-label={`More for ${titleOf(s)}`}
        onClick={() => setStep("menu")}
      >
        <EllipsisVerticalIcon />
      </Button>
      <Sheet
        open={step === "menu"}
        onOpenChange={(open) => !open && setStep(null)}
      >
        <SheetContent
          side="bottom"
          className="mx-auto max-w-2xl rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <SheetHeader className="pr-12">
            <SheetTitle className="line-clamp-2 break-words">
              {titleOf(s)}
            </SheetTitle>
            <SheetDescription>
              What do you want to do with this chat?
            </SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-1 px-2">
            <MenuItem
              icon={<MessageSquareIcon />}
              label="Open chat"
              onClick={() => {
                setStep(null)
                navigation.go({ name: "chat", id: s.id })
              }}
            />
            {canPinChat(s) && (
              <MenuItem
                icon={<PinIcon />}
                label="Pin to account…"
                hint={
                  s.pinned
                    ? `Pinned to ${s.pinned.label}`
                    : "Keep this chat on one account."
                }
                onClick={() => setStep("pin")}
              />
            )}
            {may && (
              <MenuItem
                icon={<ClockIcon />}
                label="Send a message later"
                hint="Pick a day and time. The hub sends it from the PC."
                onClick={() => setStep("later")}
              />
            )}
            {scheduled > 0 && (
              <MenuItem
                icon={<ListChecksIcon />}
                label="Scheduled for this chat"
                hint={
                  waiting
                    ? `${waiting} waiting to be sent`
                    : "Nothing waiting. See what happened."
                }
                onClick={() => {
                  setStep(null)
                  navigation.go({ name: "scheduled", chatId: s.id })
                }}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>
      {step === "pin" && (
        <PinSheet
          session={s}
          open
          onOpenChange={(open) => !open && setStep(null)}
        />
      )}
      {step === "later" && (
        <SendLaterSheet
          session={s}
          open
          onOpenChange={(open) => !open && setStep(null)}
        />
      )}
    </>
  )
}

function MenuItem({
  icon,
  label,
  hint,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  hint?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-12 items-center gap-3 rounded-lg px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium">{label}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </span>
    </button>
  )
}
