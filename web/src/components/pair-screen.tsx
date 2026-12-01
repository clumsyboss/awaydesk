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
import { pairingWords } from "@/core/confirmations"
import {
  addressHoldsTicket,
  redeemFailureText,
  redeemTicket,
  ticketInAddress,
  viaOf,
  type Redeemed,
  type Via,
} from "@/core/pairing"

const redeeming: Promise<Redeemed> | null = (() => {
  if (!addressHoldsTicket(location.hash)) return null
  const ticket = ticketInAddress(location.hash)
  history.replaceState(null, "", location.pathname + location.search)
  return ticket
    ? redeemTicket(ticket, (...a) => fetch(...a))
    : Promise.resolve<Redeemed>({ ok: false, reason: "invalid" })
})()

export function PairScreen() {
  const [code, setCode] = React.useState("")
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [via, setVia] = React.useState<Via | null>(null)
  const [signingIn, setSigningIn] = React.useState(!!redeeming)
  const [linkFailure, setLinkFailure] = React.useState("")
  const digits = code.replace(/\D/g, "")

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

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault()
    if (digits.length !== 6) {
      setError("The code has 6 digits.")
      return
    }
    setBusy(true)
    setError("")
    try {
      const res = await fetch("/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: digits }),
      })
      if (res.ok) {
        location.replace("/")
        return
      }
      setError(
        "That code didn't work. Codes work once, for 10 minutes: make a new one and try again."
      )
    } catch {
      setError(
        "Couldn't reach the hub. Check this device is on Tailscale, then try again."
      )
    }
    setBusy(false)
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
                  onChange={(e) => setCode(e.target.value)}
                />
                {error && <FieldError>{error}</FieldError>}
              </Field>
              <Button type="submit" size="lg" disabled={busy}>
                Sign in
              </Button>
            </form>
          </CardContent>
        )}
      </Card>
    </main>
  )
}
