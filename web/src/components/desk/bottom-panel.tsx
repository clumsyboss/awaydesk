import * as React from "react"
import { ChevronDownIcon } from "lucide-react"

import { desk, setPanelOpen } from "@/core/desk"
import { PANEL_TABS, panelTab, type PanelTab } from "@/core/desk-panel"
import type { View } from "@/core/navigation"
import { cn } from "@/lib/utils"
import { CommandsPanel, useCommands } from "./commands-panel"
import { ScriptsPanel } from "./scripts-panel"
import { IconButton } from "./sidebar"

export function usePanelTab(): PanelTab {
  return React.useSyncExternalStore(panelTab.subscribe, panelTab.get)
}

export function BottomPanel({ view }: { view: View }) {
  const tab = usePanelTab()
  const commands = useCommands(view)
  const ids = PANEL_TABS.map((t) => t.id)

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return
    e.preventDefault()
    const at = ids.indexOf(tab)
    const next =
      ids[(at + (e.key === "ArrowRight" ? 1 : -1) + ids.length) % ids.length]
    panelTab.set(next)
    document.getElementById("panel-tab-" + next)?.focus()
  }

  return (
    <>
      <div className="flex h-8 shrink-0 items-center gap-2 border-b px-2">
        <div
          role="tablist"
          aria-label="Panel tabs"
          className="flex flex-1 items-center gap-1"
          onKeyDown={onKeyDown}
        >
          {PANEL_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={"panel-tab-" + t.id}
              data-panel-tab={t.id}
              aria-selected={tab === t.id}
              aria-controls="panel-body"
              tabIndex={tab === t.id ? 0 : -1}
              className={cn(
                "border-b-2 px-1.5 py-1 text-xs font-medium tracking-wide uppercase outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                tab === t.id
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
              onClick={() => panelTab.set(t.id)}
            >
              {t.label}
              {t.id === "commands" && commands.commands.length > 0 && (
                <span className="ml-1.5 text-muted-foreground tabular-nums">
                  {commands.commands.length}
                </span>
              )}
            </button>
          ))}
        </div>
        <IconButton
          label="Hide the panel"
          onClick={() => desk.update((s) => setPanelOpen(s, false))}
        >
          <ChevronDownIcon />
        </IconButton>
      </div>
      <div
        id="panel-body"
        role="tabpanel"
        aria-labelledby={"panel-tab-" + tab}
        className="flex min-h-0 flex-1 flex-col"
      >
        {tab === "scripts" ? (
          <ScriptsPanel view={view} />
        ) : (
          <CommandsPanel commands={commands} />
        )}
      </div>
    </>
  )
}
