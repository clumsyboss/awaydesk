import * as React from "react"

import { Kbd } from "@/components/ui/kbd"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  keysShown,
  onAMac,
  SHORTCUTS,
  type LayoutMap,
} from "@/core/desk-keys"
import { shortcutsOpen } from "@/core/desk-panel"

export function useShortcutsOpen() {
  return React.useSyncExternalStore(shortcutsOpen.subscribe, shortcutsOpen.get)
}

export function ShortcutsDialog() {
  const open = useShortcutsOpen()
  const mac = onAMac()
  const [layout, setLayout] = React.useState<LayoutMap | null>(null)
  React.useEffect(() => {
    if (!open) return
    const keyboard = (
      navigator as { keyboard?: { getLayoutMap?: () => Promise<LayoutMap> } }
    ).keyboard
    keyboard?.getLayoutMap?.().then(setLayout, () => undefined)
  }, [open])
  return (
    <Sheet open={open} onOpenChange={(o) => shortcutsOpen.set(o)}>
      <SheetContent side="right" className="gap-3 p-4 sm:max-w-md">
        <SheetHeader className="px-0 pt-0">
          <SheetTitle>Keyboard shortcuts</SheetTitle>
          <SheetDescription>
            For the PC layout. They use {mac ? "Option" : "Alt"}, so the browser
            keeps Ctrl+W, Ctrl+T and the rest, and they work while you type in
            the message box.
            {mac &&
              " On a Mac, Option types a character in a box, so there only Option+PageUp and Option+PageDown work; the others work when the cursor is not in a box."}
          </SheetDescription>
        </SheetHeader>
        <ul
          aria-label="Keyboard shortcuts"
          className="flex min-h-0 flex-1 flex-col divide-y overflow-y-auto"
        >
          {SHORTCUTS.map((s) => (
            <li
              key={s.action}
              data-shortcut={s.action}
              className="flex items-center justify-between gap-3 py-2"
            >
              <span>{s.title}</span>
              <span className="flex shrink-0 items-center gap-1.5">
                {keysShown(s, { mac, layout }).map((k, i) => (
                  <React.Fragment key={k}>
                    {i > 0 && (
                      <span className="text-xs text-muted-foreground">or</span>
                    )}
                    <Kbd>{k}</Kbd>
                  </React.Fragment>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </SheetContent>
    </Sheet>
  )
}
