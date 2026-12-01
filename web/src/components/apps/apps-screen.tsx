import * as React from "react"
import { ChevronDownIcon, GlobeIcon, RefreshCwIcon } from "lucide-react"

import { Screen, ScreenBody, ScreenHeader } from "@/components/screen"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Spinner } from "@/components/ui/spinner"
import { groupApps, withSharing, type LocalApp } from "@/core/apps"
import { hub } from "@/core/hub"
import { useHub } from "@/core/use-hub"
import { AppCard } from "./app-card"

const REFRESH_MS = 10000

type Loaded =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "soon"; text: string }
  | { state: "done"; apps: LocalApp[] }

export function AppsScreen() {
  const connected = useHub((s) => s.connected)
  const sharing = useHub((s) => s.sharing)
  const [got, setGot] = React.useState<Loaded>({ state: "loading" })
  const [reading, setReading] = React.useState(false)

  const read = React.useCallback(async () => {
    setReading(true)
    const r = await hub.apps.list()
    setReading(false)
    setGot((old) =>
      r.ok
        ? { state: "done", apps: r.apps }
        :
          old.state === "done"
          ? old
          : r.soon
            ? { state: "soon", text: r.error }
            : { state: "failed", error: r.error }
    )
  }, [])

  const soon = got.state === "soon"
  React.useEffect(() => {
    if (!connected || soon) return
    const first = setTimeout(() => void read(), 0)
    const t = setInterval(() => void read(), REFRESH_MS)
    return () => {
      clearTimeout(first)
      clearInterval(t)
    }
  }, [connected, soon, read])

  const apps = got.state === "done" ? withSharing(got.apps, sharing) : []
  const { main, other } = groupApps(apps)
  return (
    <Screen>
      <ScreenHeader
        title="Running on this PC"
        subtitle={
          got.state === "done"
            ? `${apps.length} web page${apps.length === 1 ? "" : "s"}`
            : undefined
        }
        back
        actions={
          soon ? undefined : (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Look again"
              disabled={reading}
              onClick={() => void read()}
            >
              <RefreshCwIcon className={reading ? "animate-spin" : ""} />
            </Button>
          )
        }
      />
      <ScreenBody>
        {got.state === "loading" && (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Spinner /> Looking at what runs on the PC…
          </p>
        )}
        {got.state === "soon" && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <GlobeIcon />
              </EmptyMedia>
              <EmptyTitle>Coming soon</EmptyTitle>
              <EmptyDescription>{got.text}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {got.state === "failed" && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <GlobeIcon />
              </EmptyMedia>
              <EmptyTitle>Couldn&apos;t look</EmptyTitle>
              <EmptyDescription>{got.error}</EmptyDescription>
            </EmptyHeader>
            <Button variant="outline" onClick={() => void read()}>
              Try again
            </Button>
          </Empty>
        )}
        {got.state === "done" && apps.length > 0 && (
          <>
            <p className="px-1 text-sm text-muted-foreground">
              Web pages running on the PC, like a site being built. Open one
              here to see it on the phone.
            </p>
            <div className="flex flex-col gap-3">
              {main.map((a) => (
                <AppCard key={a.port} app={a} />
              ))}
              {main.length === 0 && (
                <p className="px-1 text-sm text-muted-foreground">
                  None of them has a page title. They are under Other programs.
                </p>
              )}
            </div>
            {other.length > 0 && (
              <Collapsible className="flex flex-col gap-3">
                <CollapsibleTrigger className="group flex items-center justify-between rounded-xl border bg-card px-3 py-3 text-start text-sm font-medium">
                  <span>
                    Other programs · {other.length}
                    <span className="block text-xs font-normal text-muted-foreground">
                      Helpers and tools with no page title
                    </span>
                  </span>
                  <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-3">
                  {other.map((a) => (
                    <AppCard key={a.port} app={a} />
                  ))}
                </CollapsibleContent>
              </Collapsible>
            )}
          </>
        )}
        {got.state === "done" && apps.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <GlobeIcon />
              </EmptyMedia>
              <EmptyTitle>No web pages running</EmptyTitle>
              <EmptyDescription>
                When a program on the PC serves a web page, like a site Claude
                is building, it shows here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </ScreenBody>
    </Screen>
  )
}
