import * as React from "react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Checkbox } from "@/components/ui/checkbox"
import type { Confirmation } from "@/core/confirmations"
import { noAsk, setNoAsk } from "@/core/pc"

type Ask = (c: Confirmation) => Promise<boolean>

const ConfirmContext = React.createContext<Ask | null>(null)

export function useConfirm(): Ask {
  const ask = React.useContext(ConfirmContext)
  if (!ask) throw new Error("useConfirm needs a ConfirmProvider")
  return ask
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [current, setCurrent] = React.useState<Confirmation | null>(null)
  const [open, setOpen] = React.useState(false)
  const settle = React.useRef<((yes: boolean) => void) | null>(null)
  const [skip, setSkip] = React.useState(false)

  const ask = React.useCallback<Ask>((c) => {
    settle.current?.(false)
    if (c.dontAsk && noAsk(c.dontAsk)) return Promise.resolve(true)
    return new Promise((resolve) => {
      settle.current = resolve
      setSkip(false)
      setCurrent(c)
      setOpen(true)
    })
  }, [])

  const finish = (yes: boolean) => {
    if (yes && skip && current?.dontAsk) setNoAsk(current.dontAsk, true)
    settle.current?.(yes)
    settle.current = null
    setOpen(false)
  }

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <AlertDialog open={open} onOpenChange={(next) => !next && finish(false)}>
        {current && (
          <AlertDialogContent className="max-h-[85dvh] overflow-y-auto">
            <AlertDialogHeader>
              <AlertDialogTitle>{current.title}</AlertDialogTitle>
              <AlertDialogDescription>
                {current.description}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {!!current.details?.length && (
              <dl className="grid gap-2 text-sm">
                {current.details.map((d) => (
                  <div key={d.label} className="grid gap-0.5">
                    <dt className="text-xs text-muted-foreground">{d.label}</dt>
                    <dd className="break-words">{d.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {current.quote && (
              <blockquote className="max-h-40 overflow-y-auto rounded-lg bg-muted px-3 py-2 text-sm break-words whitespace-pre-wrap">
                {current.quote}
              </blockquote>
            )}
            {current.dontAsk && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={skip}
                  onCheckedChange={(v) => setSkip(v === true)}
                />
                Don't ask again on this device
              </label>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant={current.destructive ? "destructive" : "default"}
                onClick={() => finish(true)}
              >
                {current.confirm}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </ConfirmContext.Provider>
  )
}
