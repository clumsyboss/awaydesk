import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { pairingWords } from "@/core/confirmations"
import {
  addressHoldsTicket,
  codeFailureText,
  redeemCode,
  redeemFailureText,
  redeemTicket,
  ticketInAddress,
  viaOf,
  type Redeemed,
  type Via,
} from "@/core/pairing"
import { resumeOnSignInPage, signInCopy } from "@/core/sign-in-copy"

const redeeming: Promise<Redeemed> | null = (() => {
  if (!addressHoldsTicket(location.hash)) return null
  const ticket = ticketInAddress(location.hash)
  history.replaceState(null, "", location.pathname + location.search)
  return ticket
    ? redeemTicket(ticket, (...a) => fetch(...a))
    : Promise.resolve<Redeemed>({ ok: false, reason: "invalid" })
})()

const resuming = !redeeming && !!signInCopy.read()

export function PairScreen({ onSignedIn }: { onSignedIn?: () => void }) {
  const [code, setCode] = React.useState("")
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [via, setVia] = React.useState<Via | null>(null)
  const [signingIn, setSigningIn] = React.useState(!!redeeming || resuming)
  const [linkFailure, setLinkFailure] = React.useState("")
  const digits = code.replace(/\D/g, "")
  const box = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    let alive = true
    viaOf((...a) => fetch(...a)).then(async (v) => {
      if (!alive) return
      setVia(v)
      const r = await redeeming
      if (!alive || !r) return
      if (r.ok) location.replace("/")
      else {
        setLinkFailure(redeemFailureText(r.reason, v))
        setSigningIn(false)
      }
    })
    return () => {
      alive = false
    }
  }, [])

  React.useEffect(() => {
    if (!resuming) return
    return resumeOnSignInPage(signInCopy, {
      signedIn: () => {
        if (onSignedIn) onSignedIn()
        else location.replace("/")
      },
      pairing: () => setSigningIn(false),
    })
  }, [onSignedIn])

  const tryCode = async (typed: string) => {
    const d = typed.replace(/\D/g, "")
    if (d.length !== 6) {
      setError(pairingWords.codeSix)
      return
    }
    if (busy) return
    setBusy(true)
    setError("")
    const r = await redeemCode(d, (...a) => fetch(...a))
    if (r === "ok") {
      location.replace("/")
      return
    }
    setError(codeFailureText(r, via))
    setBusy(false)
    requestAnimationFrame(() => {
      box.current?.focus()
      box.current?.select()
    })
  }

  const signIn = (e: React.FormEvent) => {
    e.preventDefault()
    void tryCode(code)
  }

  const overPipe = via === "pipe"

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center p-4">
      <Card>
        <CardHeader>
          <CardTitle>Sign in to Awaydesk</CardTitle>
          <CardDescription>
            {signingIn ? (
              pairingWords.signingIn
            ) : linkFailure ? (
              <span role="alert">{linkFailure}</span>
            ) : overPipe ? (
              pairingWords.pipeInstructions
            ) : (
              <>
                On a device that's signed in already, open Awaydesk, go to
                Settings and tap Add a device (or run{" "}
                <code className="rounded bg-muted px-1 py-0.5 text-xs">
                  npm run pair
                </code>{" "}
                on the PC). Then type the code here.
              </>
            )}
          </CardDescription>
        </CardHeader>
        {!signingIn && via && !overPipe && (
          <CardContent>
            <form onSubmit={signIn} className="flex flex-col gap-4">
              <Field data-invalid={!!error || undefined}>
                <FieldLabel htmlFor="code">Pairing code</FieldLabel>
                <Input
                  id="code"
                  value={code}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={7}
                  placeholder="123 456"
                  className="h-12 text-center font-mono text-2xl tracking-[0.3em]"
                  aria-invalid={!!error || undefined}
                  ref={box}
                  readOnly={busy}
                  onChange={(e) => {
                    const next = e.target.value
                    setCode(next)
                    if (error) setError("")
                    const nextDigits = next.replace(/\D/g, "")
                    if (nextDigits.length === 6 && nextDigits !== digits)
                      void tryCode(next)
                  }}
                />
                {error && <FieldError>{error}</FieldError>}
              </Field>
              <Button type="submit" size="lg" disabled={busy}>
                {busy ? (
                  <>
                    <Spinner data-icon="inline-start" />
                    {pairingWords.signingIn}
                  </>
                ) : (
                  "Sign in"
                )}
              </Button>
            </form>
          </CardContent>
        )}
      </Card>
    </main>
  )
}
