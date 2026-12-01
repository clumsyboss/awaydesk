import * as React from "react"
import { MonitorIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react"

import { Screen, ScreenHeader } from "@/components/screen"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { NativeSelect } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { ZoomImage } from "@/components/viewer/zoom-image"
import { hub } from "@/core/hub"
import {
  pcWords,
  screenUrl,
  takenAtLabel,
  type PcReply,
  type PcScreen,
  type ScreenShot,
} from "@/core/pc"
import { useHub } from "@/core/use-hub"
import { TurnedOff } from "./turned-off"

export function ScreenGlance() {
  const on = useHub((s) => s.pc?.screen)
  const ready = useHub((s) => s.ready)
  return (
    <Screen>
      <ScreenHeader title="Screen glance" back />
      {ready && !on ? <TurnedOff what="screen" /> : on ? <Glance /> : null}
    </Screen>
  )
}

function Glance() {
  const connected = useHub((s) => s.connected)
  const [screens, setScreens] = React.useState<PcScreen[]>([])
  const [which, setWhich] = React.useState("all")
  const [shot, setShot] = React.useState<ScreenShot | null>(null)
  const [busy, setBusy] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [now, setNow] = React.useState(() => Date.now())

  const taken = React.useCallback((r: PcReply<ScreenShot>) => {
    setNow(Date.now())
    if (r.ok) setShot(r)
    else setError(pcWords(r.error, "screen"))
    setBusy(false)
  }, [])
  const take = (screen: string) => {
    setBusy(true)
    setError(null)
    void hub.pc.shot(screen).then(taken)
  }

  React.useEffect(() => {
    void hub.pc.shot("all").then(taken)
    void hub.pc.screens().then((r) => r.ok && setScreens(r.screens))
  }, [taken])

  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(t)
  }, [])

  const choose = (v: string) => {
    setWhich(v)
    take(v)
  }

  return (
    <>
      <div className="flex shrink-0 flex-col gap-2 border-b px-3 py-2">
        <div className="mx-auto flex w-full max-w-2xl items-center gap-2">
          {screens.length > 1 && (
            <NativeSelect
              size="sm"
              aria-label="Which screen"
              value={which}
              disabled={busy}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="all">All screens</option>
              {screens.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          )}
          <span className="flex-1" />
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !connected}
            onClick={() => take(which)}
          >
            {busy ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RefreshCwIcon data-icon="inline-start" />
            )}
            Refresh
          </Button>
        </div>
        <p className="mx-auto w-full max-w-2xl px-0.5 text-xs text-muted-foreground">
          {busy && !shot
            ? "Taking a picture…"
            : shot
              ? takenAtLabel(shot.takenAt, now)
              : " "}
        </p>
        {error && (
          <Alert variant="destructive" className="mx-auto w-full max-w-2xl">
            <TriangleAlertIcon />
            <AlertTitle>No picture</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {shot?.black && !error && (
          <Alert className="mx-auto w-full max-w-2xl">
            <TriangleAlertIcon />
            <AlertTitle>The picture is black</AlertTitle>
            <AlertDescription>
              The PC is probably locked, or showing a security prompt. Unlock
              it, then tap Refresh.
            </AlertDescription>
          </Alert>
        )}
      </div>
      {shot ? (
        <div className="relative flex min-h-0 flex-1 flex-col bg-black">
          <ZoomImage
            key={shot.id}
            src={screenUrl(shot.id)}
            alt="The PC's screen"
          />
        </div>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              {busy ? <Spinner /> : <MonitorIcon />}
            </EmptyMedia>
            <EmptyTitle>{busy ? "Taking a picture…" : "No picture yet"}</EmptyTitle>
            <EmptyDescription>
              {busy
                ? "The PC is capturing its screen."
                : "Tap Refresh to take one."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </>
  )
}
