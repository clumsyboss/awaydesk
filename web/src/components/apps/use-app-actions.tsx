import * as React from "react"

import { useConfirm } from "@/components/confirm"
import { toast } from "@/components/ui/toast"
import {
  appName,
  stoppedSharingTitle,
  openLocalLink,
  openTab,
  reserveTab,
  snapshotUrl,
  SNAPSHOT_WORDS,
  type LocalApp,
  type OpenDeps,
  type SnapshotWidth,
} from "@/core/apps"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import { localLink } from "@/core/local-links.js"
import { navigation } from "@/core/navigation"

const say: OpenDeps["say"] = ({ title, text, error, openUrl, openFresh }) =>
  toast.add({
    title,
    description: text,
    type: error ? "error" : "info",
    actionProps: openFresh
      ? { children: "Open", onClick: () => void openFresh() }
      : openUrl
        ? { children: "Open", onClick: () => void openTab(openUrl) }
        : undefined,
  })

export function useAppActions() {
  const confirm = useConfirm()

  return React.useMemo(
    () => ({
      openOnPhone: (url: string) =>
        openLocalLink(url, {
          api: hub.apps,
          pipe: hub.getState().via === "pipe",
          confirm,
          reserve: reserveTab,
          open: openTab,
          say,
        }),

      async snapshot(url: string, width: SnapshotWidth, name = "Page") {
        const r = await hub.apps.snapshot(url, width)
        if (!r.ok)
          return say({
            title: "Couldn't take a snapshot",
            text: r.error,
            error: true,
          })
        navigation.openOverlay({
          name: "viewer",
          spec: {
            index: 0,
            title: `${name} (${SNAPSHOT_WORDS[width]})`,
            items: [
              {
                kind: "image",
                src: snapshotUrl(r.id),
                label: `${name}, ${SNAPSHOT_WORDS[width]}`,
              },
            ],
          },
        })
      },

      async openOnPc(url: string, name: string) {
        if (!(await confirm(confirmations.openUrlOnPc(name, url)))) return
        const r = await hub.apps.openUrlOnPc(url)
        if (!r.ok)
          say({
            title: "Couldn't open it on the PC",
            text: r.error,
            error: true,
          })
        else say({ title: "Opened on the PC" })
      },

      async stopSharing(app: LocalApp) {
        if (!(await confirm(confirmations.stopSharing(appName(app))))) return
        const r = await hub.apps.stopSharing(app.port)
        if (!r.ok)
          say({
            title: "Couldn't stop sharing",
            text: r.error,
            error: true,
          })
        else if (hub.getState().features.shareNotes)
          say({ title: stoppedSharingTitle(appName(app)) })
      },

      async openFileInVsCode(
        chatId: string,
        path: string,
        line?: number | null
      ) {
        const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path
        if (!(await confirm(confirmations.openFileOnPc(name, line)))) return
        const r = await hub.apps.openFileOnPc(chatId, path, line || undefined)
        if (!r.ok)
          say({
            title: "Couldn't open it in VS Code",
            text: r.error,
            error: true,
          })
        else say({ title: "Opened in VS Code on the PC", text: name })
      },
    }),
    [confirm]
  )
}

export const linkName = (url: string) => {
  const l = localLink(url)
  return l ? `the page on port ${l.port}` : url
}
