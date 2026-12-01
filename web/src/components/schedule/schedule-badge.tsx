import { ClockIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { pendingCount } from "@/core/schedules"
import { useHub } from "@/core/use-hub"

export function ScheduleBadge({ chatId }: { chatId: string }) {
  const n = useHub((s) => pendingCount(s.schedules, chatId))
  if (!n) return null
  return (
    <Badge
      variant="outline"
      className="tabular-nums"
      aria-label={`${n} scheduled ${n === 1 ? "message" : "messages"}`}
    >
      <ClockIcon data-icon="inline-start" />
      {n}
    </Badge>
  )
}
