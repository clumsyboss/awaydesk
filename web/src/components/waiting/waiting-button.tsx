import { HourglassIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { navigation } from "@/core/navigation"
import { useHub } from "@/core/use-hub"

export function WaitingButton() {
  const count = useHub((s) => s.waiting?.length ?? 0)
  if (!count) return null

  return (
    <Button
      variant="ghost"
      size="default"
      aria-label={`Waiting chats: ${count}`}
      onClick={() => navigation.go({ name: "waiting" })}
    >
      <HourglassIcon />
      <Badge variant="secondary" className="tabular-nums">
        {count}
      </Badge>
    </Button>
  )
}
