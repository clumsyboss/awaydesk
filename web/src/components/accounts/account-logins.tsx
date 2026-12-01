import {
  ChevronRightIcon,
  FolderIcon,
  KeyRoundIcon,
  LogInIcon,
  MessageSquareIcon,
  PinIcon,
} from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { confirmations } from "@/core/confirmations"
import { folderName } from "@/core/format"
import { hub } from "@/core/hub"
import {
  loginText,
  loginTone,
  pinCount,
  usesPinning,
  type LoginTone,
  pinningAction,
} from "@/core/logins"
import type { AccountView, LoginInfo } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"
import { SignInPanel } from "./sign-in-panel"

const TONE: Record<LoginTone, string> = {
  ok: "text-foreground",
  warn: "text-amber-600 dark:text-amber-500",
  bad: "text-destructive",
}

function LoginRow({
  label,
  login,
  none,
}: {
  label: string
  login: LoginInfo | null
  none: string
}) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      {login ? (
        <span
          className={cn("font-medium tabular-nums", TONE[loginTone(login)])}
        >
          {loginText(login)}
        </span>
      ) : (
        <span className="text-muted-foreground">{none}</span>
      )}
    </div>
  )
}

export function AccountLogins({
  account: a,
  canSignIn,
}: {
  account: AccountView
  canSignIn: boolean
}) {
  const confirm = useConfirm()
  const signin = useHub((s) => s.signin)
  const connected = useHub((s) => s.connected)
  if (!a.logins) return null
  const mine = signin?.name === a.name ? signin : null
  const pins = pinCount(a)

  const signInAgain = async () => {
    if (await confirm(confirmations.signInAgain(a.label, usesPinning(a))))
      hub.signIn(a.name, "main")
  }
  const addPinning = async () => {
    if (
      await confirm(confirmations.addPinningLogin(a.label, !!a.logins?.pinning))
    )
      hub.signIn(a.name, "pinning")
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <LoginRow
          label="Main login"
          login={a.logins.main}
          none="End date not known yet"
        />
        <LoginRow
          label="Pinning login"
          login={a.logins.pinning}
          none="No pinning login"
        />
      </div>
      {pins > 0 && a.pinned && (
        <Collapsible>
          <CollapsibleTrigger className="group/pins flex w-full items-center gap-1.5 text-xs text-muted-foreground">
            <PinIcon className="size-3.5" />
            <span>Pins</span>
            <Badge
              variant="secondary"
              className="h-4 px-1.5 text-[0.625rem] tabular-nums"
            >
              {pins}
            </Badge>
            <ChevronRightIcon className="ml-auto size-3.5 transition-transform group-data-[panel-open]/pins:rotate-90" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-1.5 flex flex-col gap-1 text-xs">
              {a.pinned.chats.map((c) => (
                <li key={c.id} className="flex min-w-0 items-center gap-1.5">
                  <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{c.title || "Untitled chat"}</span>
                </li>
              ))}
              {a.pinned.folders.map((f) => (
                <li
                  key={f}
                  className="flex min-w-0 items-center gap-1.5"
                  title={f}
                >
                  <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{folderName(f)}</span>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
      {mine ? (
        <SignInPanel signin={mine} email={a.email} />
      ) : (
        canSignIn && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!!signin || !connected}
              onClick={signInAgain}
            >
              <LogInIcon data-icon="inline-start" />
              Sign in again
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!!signin || !connected}
              onClick={addPinning}
            >
              <KeyRoundIcon data-icon="inline-start" />
              {pinningAction(a)}
            </Button>
          </div>
        )
      )}
    </div>
  )
}
