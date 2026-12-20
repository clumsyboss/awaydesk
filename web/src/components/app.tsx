import * as React from "react"

import { LinkMenu } from "@/components/apps/link-menu"
import { ConfirmProvider } from "@/components/confirm"
import { DeskShell } from "@/components/desk/desk-shell"
import { useLayout } from "@/components/desk/use-layout"
import { ScreenMotion } from "@/components/screen-motion"
import { useLingering } from "@/components/use-lingering"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ViewScreen } from "@/components/view-screen"
import { ReachBanner, useNeedsYouBadge } from "@/components/reach-banner"
import { desk, side } from "@/core/desk"
import { toast, Toaster } from "@/components/ui/toast"
import { FileLayers } from "@/components/files/layers"
import { Viewer } from "@/components/viewer/viewer"
import { pairingWords } from "@/core/confirmations"
import { sharedName, sharingEndedText, sharingEndedTitle } from "@/core/apps"
import {
  hub,
  NOT_CONFIRMED_TEXT,
  OFFLINE_TEXT,
  OFFLINE_TITLE,
  type Notice,
} from "@/core/hub"
import { pinOutcome } from "@/core/pinning"
import { navigation } from "@/core/navigation"
import { whenText } from "@/core/schedules"
import { SIGN_IN_RESTORED } from "@/core/sign-in-copy"
import { useHubNotice, useOverlay, useView } from "@/core/use-hub"

export function App() {
  const layout = useLayout()
  React.useLayoutEffect(() => {
    navigation.setDesk(layout === "desk" ? desk : null)
    navigation.setSide(layout === "desk" ? side : null)
  }, [layout])
  const view = useView()
  const overlay = useOverlay()
  const covered =
    overlay?.name === "viewer" ||
    overlay?.name === "browse" ||
    overlay?.name === "file" ||
    overlay?.name === "diff"

  const viewers = useLingering(
    overlay?.name === "viewer" ? [overlay] : [],
    () => "viewer"
  )

  const onNotice = React.useCallback((n: Notice) => {
    if (n.type === "started") navigation.started(n.id, n.from)
    else if (n.type === "accountDone")
      toast.add({
        title: n.ok ? "Done" : "Couldn't do that",
        description: n.text,
        type: n.ok ? "success" : "error",
      })
    else if (n.type === "pinResult") {
      const o = pinOutcome(n)
      toast.add({ title: o.title, description: n.text, type: o.tone })
    } else if (n.type === "signinDone")
      toast.add({
        title: n.ok
          ? "Signed in"
          : n.differentAccount
            ? "A different account signed in"
            : "Not signed in",
        description: n.text,
        type: n.ok ? "success" : "error",
      })
    else if (n.type === "scheduled")
      toast.add({
        title: "Scheduled",
        description: `It goes ${whenText(n.at)}.`,
        type: "success",
      })
    else if (n.type === "deviceAdded")
      toast.add({
        title: pairingWords.newDeviceTitle,
        description: n.name || undefined,
        type: "info",
      })
    else if (n.type === "offline")
      toast.add({
        title: OFFLINE_TITLE,
        description: OFFLINE_TEXT,
        type: "warning",
      })
    else if (n.type === "notConfirmed")
      toast.add({
        title: OFFLINE_TITLE,
        description: NOT_CONFIRMED_TEXT,
        type: "warning",
      })
    else if (n.type === "sharingEnded") {
      if (hub.getState().features.shareNotes)
        toast.add({
          title: sharingEndedTitle(sharedName(n.port)),
          description: sharingEndedText(n.why),
          type: "info",
        })
    } else if (n.type === "info")
      toast.add({ title: n.title, description: n.text, type: "warning" })
    else if (n.type === "signInRestored")
      toast.add({ description: SIGN_IN_RESTORED, type: "info" })
    else if (n.type === "pushTested")
      toast.add(
        n.ok
          ? { title: "Test notification sent", type: "success" }
          : {
              title: "The test notification didn't go out",
              description:
                "Turn notifications off and on again on this device, then try once more.",
              type: "error",
            }
      )
    else
      toast.add({
        title: "Something went wrong",
        description: n.text,
        type: "error",
      })
  }, [])
  useHubNotice(onNotice)
  useNeedsYouBadge()
  React.useEffect(() => hub.setOrigin(navigation.askedFrom), [])

  return (
    <ConfirmProvider>
      <TooltipProvider delay={400}>
        <div className="contents" inert={covered}>
          {layout === "desk" ? (
            <DeskShell view={view} />
          ) : (
            <ScreenMotion>
              <ViewScreen view={view} />
            </ScreenMotion>
          )}
        </div>
        <FileLayers />
        <LinkMenu />
        {viewers.map(({ item, key, leaving }) => (
          <Viewer key={key} spec={item.spec} leaving={leaving} />
        ))}
        <ReachBanner />
        <Toaster />
      </TooltipProvider>
    </ConfirmProvider>
  )
}
