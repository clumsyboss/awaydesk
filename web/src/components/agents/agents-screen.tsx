import { BotIcon } from "lucide-react"

import { Screen, ScreenBody, ScreenHeader, Section } from "@/components/screen"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Trace,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { agentsByChat, type ChatAgents } from "@/core/agents"
import { titleOf } from "@/core/format"
import { navigation } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { AgentRun } from "./agent-run"
import { RememberedCollapsible } from "./remembered-collapsible"

export function AgentsScreen({ chatId }: { chatId?: string }) {
  const agents = useHub((s) => s.agents)
  const sessions = useHub((s) => s.sessions)
  const chats = agentsByChat(
    chatId ? agents.filter((a) => a.chatId === chatId) : agents,
    sessions
  )
  const running = chats.reduce((n, c) => n + c.runningCount, 0)
  const only = chatId ? chats[0]?.session : undefined

  return (
    <Screen>
      <ScreenHeader
        title="Agents"
        subtitle={
          (running ? `${running} at work` : "None at work") +
          (only ? " · " + titleOf(only) : "")
        }
        back
      />
      <ScreenBody>
        {chats.map((c) => (
          <ChatAgentsSection key={c.chatId} chat={c} showChat={!chatId} />
        ))}
        {chats.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BotIcon />
              </EmptyMedia>
              <EmptyTitle>No agents lately</EmptyTitle>
              <EmptyDescription>
                Agents your chats start show here while they work, and for an
                hour after they finish.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </ScreenBody>
    </Screen>
  )
}

function ChatAgentsSection({
  chat,
  showChat,
}: {
  chat: ChatAgents
  showChat: boolean
}) {
  const title = showChat
    ? chat.session
      ? titleOf(chat.session)
      : "A chat"
    : "Agents"
  return (
    <Section
      title={`${title} · ${chat.runningCount} at work`}
      action={
        showChat && (
          <Button
            variant="link"
            size="sm"
            onClick={() => navigation.go({ name: "chat", id: chat.chatId })}
          >
            Open chat
          </Button>
        )
      }
    >
      <div className="rounded-xl border bg-card px-3 py-3">
        <Trace>
          {chat.running.map((a) => (
            <AgentRun key={a.id} agent={a} />
          ))}
          {chat.finished.length > 0 && (
            <RememberedCollapsible id={"finished:" + chat.chatId}>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceTitle>
                    Finished in the last hour · {chat.finished.length}
                  </TraceTitle>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent
                keepMounted
                className="flex flex-col gap-2"
              >
                <Trace>
                  {chat.finished.map((a) => (
                    <AgentRun key={a.id} agent={a} />
                  ))}
                </Trace>
              </TraceCollapsibleContent>
            </RememberedCollapsible>
          )}
        </Trace>
      </div>
    </Section>
  )
}
