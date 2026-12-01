import type { Agent, Session } from "./types"

export type AgentNode = Agent & { children: AgentNode[] }

export type ChatAgents = {
  chatId: string
  session?: Session
  running: AgentNode[]
  finished: AgentNode[]
  runningCount: number
}

export function agentTree(agents: Agent[]): AgentNode[] {
  const nodes = new Map(
    agents.map((a) => [a.id, { ...a, children: [] as AgentNode[] }])
  )
  const roots: AgentNode[] = []
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

export function agentsByChat(
  agents: Agent[],
  sessions: Session[]
): ChatAgents[] {
  const chats = new Map<string, Agent[]>()
  for (const a of agents)
    chats.set(a.chatId, [...(chats.get(a.chatId) ?? []), a])
  return [...chats.entries()]
    .map(([chatId, list]) => {
      const tree = agentTree(list)
      const running = tree.filter((a) => a.status === "running")
      return {
        chatId,
        session: sessions.find((s) => s.id === chatId),
        running,
        finished: tree.filter((a) => a.status !== "running"),
        runningCount: list.filter((a) => a.status === "running").length,
      }
    })
    .sort((x, y) => y.runningCount - x.runningCount)
}

export function runningCount(agents: Agent[], chatId?: string) {
  return agents.filter(
    (a) => a.status === "running" && (!chatId || a.chatId === chatId)
  ).length
}

export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return s + "s"
  const m = Math.round(s / 60)
  if (m < 60) return m + " min"
  return Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : "")
}

export function agentTime(a: Agent, now = Date.now()) {
  return duration((a.status === "running" ? now : a.updatedAt) - a.startedAt)
}

export function agentKind(a: Agent) {
  return [a.type, a.model, a.effort].filter(Boolean).join(" · ")
}

export const AGENT_TOOLS = new Set(["Agent", "Task"])
