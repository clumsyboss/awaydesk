import * as React from "react"
import {
  ExternalLinkIcon,
  ImageIcon,
  MonitorUpIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  SquareIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Spinner } from "@/components/ui/spinner"
import {
  appName,
  untilLabel,
  type LocalApp,
  type SnapshotWidth,
} from "@/core/apps"
import { useAppActions } from "./use-app-actions"

const folderWords = (folder: string) =>
  folder.split(/[\\/]/).filter(Boolean).slice(-2).join("/")

export function AppCard({ app }: { app: LocalApp }) {
  const actions = useAppActions()
  const name = appName(app)
  const [busy, setBusy] = React.useState<SnapshotWidth | null>(null)
  const snap = async (width: SnapshotWidth) => {
    setBusy(width)
    await actions.snapshot(app.url, width, name)
    setBusy(null)
  }
  const shared = app.shared

  return (
    <article
      aria-label={name}
      className="flex flex-col gap-3 rounded-xl border bg-card px-3 py-3"
    >
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="font-heading text-sm leading-snug font-semibold break-words">
            {name}
          </h3>
          <p className="truncate text-xs text-muted-foreground">
            {app.program}
            {app.folder && (
              <>
                {" · "}
                <span title={app.folder}>{folderWords(app.folder)}</span>
              </>
            )}
          </p>
          {app.fromPhone && (
            <p className="truncate text-xs text-sky-700 dark:text-sky-400">
              Started from your phone · npm run {app.fromPhone.script}
            </p>
          )}
        </div>
        <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground tabular-nums">
          :{app.port}
        </span>
      </div>

      {shared && (
        <p className="flex items-center gap-1.5 rounded-lg bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-700 dark:text-emerald-400">
          <ShieldCheckIcon className="size-3.5 shrink-0" />
          <span>
            Shared with your phone. {untilLabel(shared.until)} if not used.
          </span>
        </p>
      )}

      <div className="flex gap-2">
        <Button
          className="h-10 flex-1"
          onClick={() => void actions.openOnPhone(app.url)}
        >
          <ExternalLinkIcon data-icon="inline-start" /> Open on this device
        </Button>
        {shared && (
          <Button
            variant="outline"
            className="h-10"
            onClick={() => void actions.stopSharing(app)}
          >
            <SquareIcon data-icon="inline-start" /> Stop sharing
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Snapshot</span>
        <ButtonGroup aria-label="Snapshot">
          <Button
            variant="outline"
            className="h-9"
            aria-label="Snapshot, phone size"
            disabled={busy !== null}
            onClick={() => snap(412)}
          >
            {busy === 412 ? (
              <Spinner />
            ) : (
              <SmartphoneIcon data-icon="inline-start" />
            )}
            Phone
          </Button>
          <Button
            variant="outline"
            className="h-9"
            aria-label="Snapshot, desktop size"
            disabled={busy !== null}
            onClick={() => snap(1280)}
          >
            {busy === 1280 ? (
              <Spinner />
            ) : (
              <ImageIcon data-icon="inline-start" />
            )}
            Desktop
          </Button>
        </ButtonGroup>
        <Button
          variant="outline"
          className="ms-auto h-9"
          onClick={() => void actions.openOnPc(app.url, name)}
        >
          <MonitorUpIcon data-icon="inline-start" /> Open on PC
        </Button>
      </div>
    </article>
  )
}
