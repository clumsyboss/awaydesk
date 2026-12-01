import { ArrowRightLeftIcon, PlayIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { canStartSession, canSwitchTo } from "@/core/accounts"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import type { AccountView } from "@/core/types"
import { useHub } from "@/core/use-hub"

export function SwitchButton({
  account: a,
  className,
}: {
  account: AccountView
  className?: string
}) {
  const confirm = useConfirm()
  const busy = useHub((s) => s.accountBusy)
  const connected = useHub((s) => s.connected)
  if (!canSwitchTo(a)) return null
  const working = busy === a.name

  return (
    <Button
      size="xs"
      className={className}
      disabled={!!busy || !connected}
      aria-label={`${working ? "Switching to" : "Switch to"} ${a.label}`}
      onClick={async () => {
        if (await confirm(confirmations.switchAccount(a.label)))
          hub.switchAccount(a.name)
      }}
    >
      {working ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <ArrowRightLeftIcon data-icon="inline-start" />
      )}
      {working ? "Switching…" : "Switch"}
    </Button>
  )
}

export function StartSessionButton({ account: a }: { account: AccountView }) {
  const confirm = useConfirm()
  const busy = useHub((s) => s.accountBusy)
  const connected = useHub((s) => s.connected)
  if (!canStartSession(a)) return null

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={!!busy || !connected}
      onClick={async () => {
        if (await confirm(confirmations.startSession(a.label)))
          hub.startSession(a.name)
      }}
    >
      <PlayIcon data-icon="inline-start" />
      Start 5-hour session
    </Button>
  )
}
