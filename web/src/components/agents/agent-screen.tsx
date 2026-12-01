import * as React from "react"

import { Conversation } from "@/components/chat/conversation"
import { Screen, ScreenHeader } from "@/components/screen"
import { MessageScrollerProvider } from "@/components/ui/message-scroller"
import { agentKind, agentTime } from "@/core/agents"
import { titleOf } from "@/core/format"
import { hub } from "@/core/hub"
import { useHub } from "@/core/use-hub"

export function AgentScreen({
  chatId,
  agentRef,
}: {
  chatId: string
  agentRef: string
}) {
  const listed = useHub((s) =>
    s.agents.find(
      (a) =>
        a.chatId === chatId &&
        (a.id === agentRef || "t:" + a.toolUseId === agentRef)
    )
  )
  const opened = useHub((s) => s.chat?.agent)
  const chat = useHub((s) => s.sessions.find((x) => x.id === chatId))
  const agent = listed ?? opened

  React.useEffect(() => {
    hub.openAgent(chatId, agentRef)
    return () => hub.close()
  }, [chatId, agentRef])

  const status =
    agent?.status === "running"
      ? "Running"
      : agent?.status === "done"
        ? "Finished"
        : "Stopped"
  const subtitle = agent
    ? [
        status,
        agentTime(agent),
        agentKind(agent),
        chat ? "in " + titleOf(chat) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined

  return (
    <Screen>
      <ScreenHeader
        title={agent?.description ?? "Agent"}
        subtitle={subtitle}
        back
      />
      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <Conversation
          chatId={chatId}
          status={agent?.status === "running" ? "working" : "idle"}
        />
      </MessageScrollerProvider>
    </Screen>
  )
}
