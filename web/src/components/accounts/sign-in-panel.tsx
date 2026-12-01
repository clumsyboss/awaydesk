import * as React from "react"
import { ExternalLinkIcon, SendIcon, XIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import type { SignIn } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"

const PHASE_TEXT: Record<SignIn["phase"], string> = {
  starting: "Starting Claude Code's sign-in on the PC…",
  open: "",
  checking: "Checking the code…",
  saving: "Saving the new login…",
}

export function SignInPanel({
  signin,
  email,
}: {
  signin: SignIn
  email: string | null
}) {
  const confirm = useConfirm()
  const connected = useHub((s) => s.connected)
  const [code, setCode] = React.useState("")
  const waiting = signin.phase === "open"
  const busy = PHASE_TEXT[signin.phase]

  const send = async () => {
    const c = code.trim()
    if (!c) return
    if (await confirm(confirmations.sendSignInCode(signin.label))) {
      hub.sendSignInCode(c)
      setCode("")
    }
  }
  const cancel = async () => {
    if (await confirm(confirmations.cancelSignIn(signin.label)))
      hub.cancelSignIn()
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg bg-muted/60 p-3">
      <p className="text-xs font-medium">
        {signin.kind === "main" ? "Signing in again" : "Adding a pinning login"}
      </p>
      {busy ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          {busy}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Open the sign-in page and approve
          {email ? ` as ${email}` : ""}. It then shows a code: copy it, come
          back, and paste it below.
        </p>
      )}
      {signin.url && (
        <a
          href={signin.url}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(
            buttonVariants({
              variant: waiting ? "default" : "outline",
              size: "sm",
            }),
            "self-start"
          )}
        >
          <ExternalLinkIcon data-icon="inline-start" />
          Open the sign-in page
        </a>
      )}
      {signin.url && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <InputGroup>
            <InputGroupInput
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Paste code"
              aria-label="Code from the sign-in page"
              autoComplete="one-time-code"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              disabled={!waiting || !connected}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                type="submit"
                variant="default"
                size="xs"
                disabled={!waiting || !connected || !code.trim()}
              >
                <SendIcon data-icon="inline-start" />
                Send
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </form>
      )}
      {signin.phase !== "saving" && (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          disabled={!connected}
          onClick={cancel}
        >
          <XIcon data-icon="inline-start" />
          Cancel
        </Button>
      )}
    </div>
  )
}
