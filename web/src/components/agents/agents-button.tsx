import { BotIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { runningCount } from "@/core/agents"
import { navigation } from "@/core/navigation"
import { useHub } from "@/core/use-hub"

export function AgentsButton({ chatId }: { chatId?: string }) {
  const agents = useHub((s) => s.agents)
  const listed = chatId ? agents.some((a) => a.chatId === chatId) : true
  const running = runningCount(agents, chatId)
  if (!listed) return null

  return (
    <Button
      variant="ghost"
      size={running ? "default" : "icon"}
      aria-label={running ? `Agents: ${running} running` : "Agents"}
      onClick={() => navigation.go({ name: "agents", chatId })}
    >
      <BotIcon />
      {running > 0 && (
        <Badge variant="secondary" className="tabular-nums">
          {running}
        </Badge>
      )}
    </Button>
  )
}
