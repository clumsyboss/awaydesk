import * as React from "react"
import { MessageSquarePlusIcon, MessagesSquareIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { ViewScreen } from "@/components/view-screen"
import {
  canBack,
  desk,
  PANEL,
  setPanelHeight,
  setSidebarWidth,
  SIDEBAR,
} from "@/core/desk"
import { fitSidebar } from "@/core/desk-panel"
import { navigation, type View } from "@/core/navigation"
import { ActivityBar } from "./activity-bar"
import { BottomPanel } from "./bottom-panel"
import { PaneContext } from "./pane"
import { Resizer } from "./resizer"
import { ShortcutsDialog } from "./shortcuts-dialog"
import { SidePane } from "./side-pane"
import { SidebarBody, sidebarLabel } from "./side-bars"
import { StatusLine } from "./status-line"
import { TabStrip } from "./tab-strip"
import { useDesk } from "./use-desk"
import { useShortcuts } from "./use-shortcuts"
import { useWindowWidth } from "./use-window-width"

export function DeskShell({ view }: { view: View }) {
  const sidebarOpen = useDesk((s) => s.sidebarOpen)
  const sidebar = fitSidebar(
    useDesk((s) => s.sidebarWidth),
    useWindowWidth()
  )
  const panelOpen = useDesk((s) => s.panelOpen)
  const panelHeight = useDesk((s) => s.panelHeight)
  const activity = useDesk((s) => s.activity)
  const back = useDesk(canBack)
  const pane = React.useMemo(() => ({ canBack: back }), [back])
  useShortcuts()

  return (
    <div className="flex h-dvh min-h-0 flex-col" data-desk="">
      <div className="flex min-h-0 flex-1">
        <ActivityBar view={view} />
        {sidebarOpen && (
          <>
            <aside
              aria-label={sidebarLabel(activity)}
              className="flex min-h-0 shrink-0 flex-col bg-sidebar text-sidebar-foreground"
              style={{ width: sidebar.width }}
            >
              <SidebarBody activity={activity} view={view} />
            </aside>
            <Resizer
              orientation="vertical"
              label="Sidebar width"
              size={sidebar.width}
              min={SIDEBAR.min}
              max={sidebar.max}
              onSize={(px) => desk.update((s) => setSidebarWidth(s, px))}
            />
          </>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <TabStrip />
          <div className="flex min-h-0 flex-1">
            <main
              aria-label="Tab"
              className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
            >
              {view.name === "list" ? (
                <NoTab />
              ) : (
                <PaneContext.Provider value={pane}>
                  <ViewScreen view={view} />
                </PaneContext.Provider>
              )}
            </main>
            <SidePane />
          </div>
          {panelOpen && (
            <>
              <Resizer
                orientation="horizontal"
                label="Panel height"
                size={panelHeight}
                min={PANEL.min}
                max={PANEL.max}
                sign={-1}
                onSize={(px) => desk.update((s) => setPanelHeight(s, px))}
              />
              <section
                aria-label="Panel"
                className="flex min-h-0 shrink-0 flex-col bg-background"
                style={{ height: panelHeight }}
              >
                <BottomPanel view={view} />
              </section>
            </>
          )}
        </div>
      </div>
      <StatusLine />
      <ShortcutsDialog />
    </div>
  )
}

function NoTab() {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MessagesSquareIcon />
        </EmptyMedia>
        <EmptyTitle>No chat open</EmptyTitle>
        <EmptyDescription>
          Pick a chat on the left, or start a new one.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={() => navigation.go({ name: "new" })}>
          <MessageSquarePlusIcon data-icon="inline-start" />
          New chat
        </Button>
      </EmptyContent>
    </Empty>
  )
}
