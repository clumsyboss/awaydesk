import { BotIcon, CircleCheckIcon, CircleSlashIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Trace,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { agentTime, type AgentNode } from "@/core/agents"
import { navigation } from "@/core/navigation"
import { RememberedCollapsible } from "./remembered-collapsible"

export function AgentRun({ agent }: { agent: AgentNode }) {
  const running = agent.status === "running"
  const Icon = running
    ? BotIcon
    : agent.status === "done"
      ? CircleCheckIcon
      : CircleSlashIcon

  return (
    <RememberedCollapsible id={"agent:" + agent.chatId + ":" + agent.id}>
      <TraceCollapsibleTrigger>
        <TraceLine status={running ? "running" : undefined}>
          <TraceIcon>
            <Icon />
          </TraceIcon>
          <TraceTitle>{agent.description}</TraceTitle>
          <TraceDescription>{agentTime(agent)}</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent keepMounted className="flex flex-col gap-3">
        <p className="text-sm">
          {running
            ? agent.activity
              ? `Now: ${agent.activity}`
              : "At work"
            : agent.status === "done"
              ? "Finished"
              : "Stopped, or quiet for a long while"}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {agent.type && <Badge variant="secondary">{agent.type}</Badge>}
          {agent.model && (
            <Badge variant="outline">
              {[agent.model, agent.effort].filter(Boolean).join(" · ")}
            </Badge>
          )}
          <Badge variant="outline">
            {agent.background ? "In the background" : "The chat waits for it"}
          </Badge>
        </div>
        {agent.children.length > 0 && (
          <Trace>
            {agent.children.map((child) => (
              <AgentRun key={child.id} agent={child} />
            ))}
          </Trace>
        )}
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() =>
            navigation.go({
              name: "agent",
              chatId: agent.chatId,
              ref: agent.id,
            })
          }
        >
          Open its conversation
        </Button>
      </TraceCollapsibleContent>
    </RememberedCollapsible>
  )
}
