import * as React from "react"

import { TraceCollapsible } from "@/components/ui/trace"
import { isOpen, rememberOpen } from "@/core/remembered"

export function RememberedCollapsible({
  id,
  children,
}: {
  id: string
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(() => isOpen(id))
  return (
    <TraceCollapsible
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        rememberOpen(id, next)
      }}
    >
      {children}
    </TraceCollapsible>
  )
}
