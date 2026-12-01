import * as React from "react"
import {
  ExternalLinkIcon,
  ImageIcon,
  MonitorUpIcon,
  SmartphoneIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import type { SnapshotWidth } from "@/core/apps"
import { linkMenu } from "@/core/link-menu"
import { localLink, pathOfLink } from "@/core/local-links.js"
import { useAppActions, linkName } from "./use-app-actions"

export function LinkMenu() {
  const url = React.useSyncExternalStore(linkMenu.subscribe, linkMenu.get)
  const actions = useAppActions()
  const [busy, setBusy] = React.useState<SnapshotWidth | null>(null)
  const link = url ? localLink(url) : null
  const name = url ? linkName(url) : ""

  const snap = async (width: SnapshotWidth) => {
    if (!url) return
    setBusy(width)
    await actions.snapshot(url, width, name)
    setBusy(null)
    linkMenu.hide()
  }

  return (
    <Sheet open={!!link} onOpenChange={(open) => !open && linkMenu.hide()}>
      <SheetContent
        side="bottom"
        className="gap-2 rounded-t-2xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <SheetHeader className="px-0">
          <SheetTitle>A page on the PC</SheetTitle>
          <SheetDescription className="break-all">
            localhost:{link?.port}
            {url ? pathOfLink(url) : ""}
          </SheetDescription>
        </SheetHeader>
        <Button
          variant="outline"
          className="h-11 justify-start"
          onClick={() => {
            linkMenu.hide()
            if (url) void actions.openOnPhone(url)
          }}
        >
          <ExternalLinkIcon data-icon="inline-start" /> Open on this device
        </Button>
        <Button
          variant="outline"
          className="h-11 justify-start"
          disabled={busy !== null}
          onClick={() => snap(412)}
        >
          {busy === 412 ? (
            <Spinner />
          ) : (
            <SmartphoneIcon data-icon="inline-start" />
          )}
          Snapshot, phone size
        </Button>
        <Button
          variant="outline"
          className="h-11 justify-start"
          disabled={busy !== null}
          onClick={() => snap(1280)}
        >
          {busy === 1280 ? <Spinner /> : <ImageIcon data-icon="inline-start" />}
          Snapshot, desktop size
        </Button>
        <Button
          variant="outline"
          className="h-11 justify-start"
          onClick={() => {
            linkMenu.hide()
            if (url) void actions.openOnPc(url, name)
          }}
        >
          <MonitorUpIcon data-icon="inline-start" /> Open on the PC
        </Button>
      </SheetContent>
    </Sheet>
  )
}
