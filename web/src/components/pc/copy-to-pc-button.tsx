import { MonitorUpIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useClipboardOn, useCopyToPc } from "./use-clipboard"

export function CopyToPcButton({
  text,
  iconOnly = false,
}: {
  text: string
  iconOnly?: boolean
}) {
  const on = useClipboardOn()
  const copy = useCopyToPc()
  if (!on) return null
  return iconOnly ? (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Copy to PC"
      title="Copy to PC"
      onClick={() => void copy(text)}
    >
      <MonitorUpIcon />
    </Button>
  ) : (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 self-start px-2 text-xs text-muted-foreground"
      onClick={() => void copy(text)}
    >
      <MonitorUpIcon data-icon="inline-start" />
      Copy to PC
    </Button>
  )
}
