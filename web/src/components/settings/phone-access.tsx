import * as React from "react"
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  InfoIcon,
  QrCodeIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react"
import { cn } from "cn"

import { useConfirm } from "@/components/confirm"
import { PairLinkCard } from "@/components/pair-link-card"
import { Section } from "@/components/screen"
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import {
  addressShown,
  canConnectPhone,
  canSwitchOn,
  connectNote,
  connectStep,
  cutsThisPhoneOff,
  modeLine,
  notices,
  phoneAccessWords as words,
  rememberUnderstood,
  smallPrint,
  retryLine,
  verdict,
  verdictWords,
  type PipeState,
  stateView,
  switchOnWhy,
  warnings,
  whatItIs,
  type PipeTone,
} from "@/core/phone-access"
import { useHub } from "@/core/use-hub"

const DOT: Record<PipeTone, string> = {
  off: "bg-muted-foreground/50",
  working: "bg-amber-500",
  good: "bg-emerald-500",
  bad: "bg-destructive",
}

export function PhoneAccess() {
  const confirm = useConfirm()
  const p = useHub((s) => s.phoneAccess)
  const via = useHub((s) => s.via)
  const connected = useHub((s) => s.connected)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [text, setText] = React.useState<"first" | "again" | null>(null)
  const [qr, setQr] = React.useState(0)

  React.useEffect(() => {
    if (!connected) return
    hub.refreshPhoneAccess().catch((e: Error) => setError(e.message))
  }, [connected])

  const run = async (go: () => Promise<unknown>) => {
    setError(null)
    setBusy(true)
    try {
      await go()
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }

  const toggle = async (on: boolean) => {
    if (!(await confirm(confirmations.phoneAccess(on, cutsThisPhoneOff(via)))))
      return
    await run(() => hub.setPhoneAccess(on))
    if (!on) setQr(0)
  }

  const reset = async () => {
    if (!(await confirm(confirmations.resetPhoneAddress(cutsThisPhoneOff(via)))))
      return
    setQr(0)
    await run(() => hub.resetPhoneAddress())
  }

  const connect = () => {
    if (connectStep() === "explain") setText("first")
    else setQr((n) => n + 1)
  }

  const understood = () => {
    rememberUnderstood()
    setText(null)
    setQr((n) => n + 1)
  }

  const view = p ? stateView(p) : null
  const why = switchOnWhy(p, via)
  const mayConnect = canConnectPhone(p)
  const host = addressShown(p)
  const judged = useHub((s) => s.features.securityVerdict)

  return (
    <Section title={words.title}>
      <div className="rounded-xl border bg-card p-4">
        {!p || !view ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            {error ? (
              error
            ) : (
              <>
                <Spinner />
                {words.asking}
              </>
            )}
          </p>
        ) : (
          <FieldGroup className="gap-4">
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="phone-access-switch">
                  <span
                    aria-hidden
                    className={cn("size-2 shrink-0 rounded-full", DOT[view.tone])}
                  />
                  <span data-testid="phone-access-state">{view.word}</span>
                </FieldLabel>
                <FieldDescription data-testid="phone-access-text">
                  {view.text}
                </FieldDescription>
              </FieldContent>
              <Switch
                id="phone-access-switch"
                aria-label={words.switchLabel}
                checked={p.on}
                disabled={
                  busy || !connected || (!p.on && !canSwitchOn(p, via))
                }
                onCheckedChange={toggle}
              />
            </Field>
            {modeLine(p) && (
              <p className="text-xs text-muted-foreground" data-testid="phone-access-mode">
                {modeLine(p)}
              </p>
            )}
            {!p.on && why && (
              <p className="text-xs text-muted-foreground" data-testid="phone-access-why">
                {why}
              </p>
            )}

            {host && (
              <>
                <FieldSeparator />
                <Field>
                  <FieldLabel>{words.addressLabel}</FieldLabel>
                  <p
                    className="font-mono text-sm break-all"
                    data-testid="phone-access-host"
                  >
                    {host}
                  </p>
                  <FieldDescription>{words.addressNote}</FieldDescription>
                </Field>
              </>
            )}

            {notices(p).map((n) => (
              <Alert key={n} data-testid="phone-access-notice">
                <InfoIcon />
                <AlertTitle>{words.noticeTitle}</AlertTitle>
                <AlertDescription>{n}</AlertDescription>
              </Alert>
            ))}

            {judged ? (
              <SecurityPart p={p} />
            ) : (
              warnings(p).map((w) => (
                <Alert key={w.title} variant="destructive">
                  <AlertTriangleIcon />
                  <AlertTitle>{w.title}</AlertTitle>
                  <AlertDescription>{w.text}</AlertDescription>
                </Alert>
              ))
            )}

            <FieldSeparator />
            <div className="flex flex-col gap-2">
              <Button onClick={connect} disabled={!mayConnect || !connected}>
                <QrCodeIcon data-icon="inline-start" />
                {words.connect}
              </Button>
              {!mayConnect && (
                <p className="text-xs text-muted-foreground">
                  {connectNote(p)}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button variant="ghost" size="sm" onClick={() => setText("again")}>
                  {words.whatIsThis}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  disabled={busy || !connected || !p.setUp}
                  onClick={reset}
                >
                  <RotateCcwIcon data-icon="inline-start" />
                  {words.reset}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {words.resetDescription}
              </p>
            </div>

            {qr > 0 && mayConnect && (
              <>
                <PairLinkCard key={qr} />
                <p className="text-center text-xs text-muted-foreground">
                  {words.pairedNote}
                </p>
              </>
            )}

            {!judged && smallPrint(p).length > 0 && (
              <div
                className="flex flex-col gap-0.5 text-xs text-muted-foreground"
                data-testid="phone-access-small"
              >
                {smallPrint(p).map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            )}
          </FieldGroup>
        )}
        {error && p && (
          <Field data-invalid className="mt-3">
            <FieldError>{error}</FieldError>
          </Field>
        )}
      </div>
      <WhatItIsSheet
        mode={text}
        onClose={() => setText(null)}
        onUnderstood={understood}
      />
    </Section>
  )
}

function SecurityPart({ p }: { p: PipeState }) {
  const v = verdict(p)
  const warned = warnings(p)
  const retry = retryLine(p)
  const small = smallPrint(p, undefined, false)
  const Icon = v?.tone === "good" ? ShieldCheckIcon : ShieldAlertIcon
  return (
    <>
      {v && (
        <Alert
          variant={v.tone === "bad" ? "destructive" : "default"}
          data-testid="phone-access-verdict"
          data-tone={v.tone}
        >
          <Icon
            className={cn(
              v.tone === "good" && "text-emerald-600 dark:text-emerald-400",
              v.tone === "warn" && "text-amber-600 dark:text-amber-400"
            )}
          />
          <AlertTitle>{v.title}</AlertTitle>
          {v.text && <AlertDescription>{v.text}</AlertDescription>}
        </Alert>
      )}
      {retry && (
        <p className="text-xs text-muted-foreground" data-testid="phone-access-retry">
          {retry}
        </p>
      )}
      {(warned.length > 0 || small.length > 0) && (
        <Collapsible className="flex flex-col gap-2">
          <CollapsibleTrigger
            className="group/tech flex w-full items-center gap-1.5 text-left text-xs font-medium text-muted-foreground"
            data-testid="phone-access-details"
          >
            <ChevronDownIcon className="size-3.5 transition-transform group-data-panel-open/tech:rotate-180" />
            {verdictWords.details}
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-2">
            {warned.map((w) => (
              <Alert key={w.title} variant="destructive">
                <AlertTriangleIcon />
                <AlertTitle>{w.title}</AlertTitle>
                <AlertDescription>{w.text}</AlertDescription>
              </Alert>
            ))}
            {small.length > 0 && (
              <div
                className="flex flex-col gap-0.5 text-xs text-muted-foreground"
                data-testid="phone-access-small"
              >
                {small.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  )
}

function WhatItIsSheet({
  mode,
  onClose,
  onUnderstood,
}: {
  mode: "first" | "again" | null
  onClose: () => void
  onUnderstood: () => void
}) {
  const [ticked, setTicked] = React.useState(false)
  const first = mode === "first"

  return (
    <Sheet
      open={mode !== null}
      onOpenChange={(open) => {
        if (!open) {
          setTicked(false)
          onClose()
        }
      }}
    >
      <SheetContent
        side="bottom"
        className="max-h-[92dvh] overflow-y-auto rounded-t-2xl"
      >
        <SheetHeader>
          <SheetTitle>{whatItIs.title}</SheetTitle>
          <SheetDescription className="font-semibold text-foreground">
            {whatItIs.lead}
          </SheetDescription>
        </SheetHeader>
        <div
          className="flex flex-col gap-3 px-4 text-sm"
          data-testid="phone-access-text-body"
        >
          <ul className="flex list-disc flex-col gap-2 pl-5">
            {whatItIs.points.map((point) => (
              <li key={point.bold}>
                <strong>{point.bold}</strong>
                {point.text}
              </li>
            ))}
          </ul>
          <p>
            <strong>{whatItIs.notAnthropic.bold}</strong>
            {whatItIs.notAnthropic.text}
          </p>
        </div>
        <SheetFooter>
          {first ? (
            <>
              <Field orientation="horizontal">
                <Checkbox
                  id="phone-access-understood"
                  checked={ticked}
                  onCheckedChange={(v) => setTicked(v === true)}
                />
                <FieldLabel htmlFor="phone-access-understood">
                  {words.firstTick}
                </FieldLabel>
              </Field>
              <Button
                disabled={!ticked}
                onClick={() => {
                  setTicked(false)
                  onUnderstood()
                }}
              >
                {words.firstButton}
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={onClose}>
              {words.close}
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
