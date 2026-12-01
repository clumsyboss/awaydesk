import * as React from "react"
import { CheckIcon, CopyIcon, RefreshCwIcon } from "lucide-react"

import { QrCode } from "@/components/qr-code"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { copyText } from "@/core/clipboard"
import { pairingWords as words } from "@/core/confirmations"
import { hub } from "@/core/hub"
import { ticketView, type PairTicket } from "@/core/pairing"
import { useNow } from "@/core/use-now"

export function PairLinkCard({ className }: { className?: string }) {
  const [asked, setAsked] = React.useState<{
    ticket: PairTicket
    at: number
  } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState<"yes" | "no" | null>(null)
  const latest = React.useRef(0)

  const ask = React.useCallback(() => {
    const mine = ++latest.current
    hub
      .requestPairTicket()
      .then((t) => {
        if (latest.current === mine) setAsked({ ticket: t, at: Date.now() })
      })
      .catch((e: Error) => {
        if (latest.current === mine) setError(e.message)
      })
  }, [])

  const make = () => {
    setAsked(null)
    setError(null)
    setCopied(null)
    ask()
  }

  React.useEffect(() => {
    const counter = latest
    ask()
    return () => {
      counter.current++
    }
  }, [ask])

  const now = useNow(1000)
  const view = ticketView(
    asked?.ticket ?? null,
    error,
    Math.max(now, asked?.at ?? 0)
  )

  const copy = async () =>
    setCopied((await copyText(asked!.ticket.url)) ? "yes" : "no")

  return (
    <div
      className={
        "flex flex-col items-center gap-3 rounded-xl border bg-card p-4 text-center " +
        (className ?? "")
      }
    >
      {view.state === "asking" && (
        <p className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Spinner /> {words.asking}
        </p>
      )}
      {view.state === "failed" && (
        <>
          <p role="alert" className="text-sm text-destructive">
            {view.text}
          </p>
          <Button variant="outline" onClick={make}>
            <RefreshCwIcon data-icon="inline-start" />
            {words.makeNew}
          </Button>
        </>
      )}
      {view.state === "live" && asked && (
        <>
          <QrCode
            text={view.url}
            label={words.qrLabel}
            className="aspect-square w-full max-w-56 rounded-lg"
          />
          <p className="text-sm font-medium">{words.scan}</p>
          <p className="text-sm text-muted-foreground">
            {words.worksOnce}{" "}
            <span className="font-medium text-foreground tabular-nums">
              {words.left(view.countdown)}
            </span>
          </p>
          <p
            data-testid="pair-link"
            className="w-full rounded-lg bg-muted px-3 py-2 text-left font-mono text-xs break-all select-all"
          >
            {view.url}
          </p>
          <Button variant="outline" onClick={copy}>
            {copied === "yes" ? (
              <CheckIcon data-icon="inline-start" />
            ) : (
              <CopyIcon data-icon="inline-start" />
            )}
            {copied === "yes" ? words.copied : words.copyLink}
          </Button>
          {copied === "no" && (
            <p role="status" className="text-xs text-muted-foreground">
              {words.copyFailed}
            </p>
          )}
        </>
      )}
      {view.state === "ended" && (
        <>
          <p className="text-sm text-muted-foreground">{words.ended}</p>
          <Button onClick={make}>
            <RefreshCwIcon data-icon="inline-start" />
            {words.makeNew}
          </Button>
        </>
      )}
    </div>
  )
}
