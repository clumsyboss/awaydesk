import { ClockIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { navigation } from "@/core/navigation"
import { pendingCount } from "@/core/schedules"
import { useHub } from "@/core/use-hub"

export function ScheduledButton({ chatId }: { chatId?: string }) {
  const listed = useHub((s) =>
    chatId ? s.schedules.some((x) => x.chat === chatId) : s.schedules.length > 0
  )
  const pending = useHub((s) => pendingCount(s.schedules, chatId))
  if (!listed) return null

  return (
    <Button
      variant="ghost"
      size={pending ? "default" : "icon"}
      aria-label={
        pending
          ? `Scheduled messages: ${pending} waiting`
          : "Scheduled messages"
      }
      onClick={() => navigation.go({ name: "scheduled", chatId })}
    >
      <ClockIcon />
      {pending > 0 && (
        <Badge variant="secondary" className="tabular-nums">
          {pending}
        </Badge>
      )}
    </Button>
  )
}
