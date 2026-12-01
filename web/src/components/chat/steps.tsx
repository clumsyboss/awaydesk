import {
  BotIcon,
  BrainIcon,
  ExternalLinkIcon,
  MonitorUpIcon,
  FilePenIcon,
  FileTextIcon,
  GlobeIcon,
  ListTodoIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "lucide-react"

import { useAppActions } from "@/components/apps/use-app-actions"
import { Markdown } from "@/components/markdown"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { AGENT_TOOLS, agentTime } from "@/core/agents"
import type { ToolResult, toolResults } from "@/core/chats"
import { toolImageUrl, urlsOf } from "@/core/images"
import { openFile } from "@/core/open-file"
import { navigation } from "@/core/navigation"
import type { Agent, ChatEvent } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { StepDetail } from "./step-detail"
import { Thumbnails } from "./thumbnails"

export type Step =
  | { type: "thinking"; text: string }
  | {
      type: "tool"
      id?: string
      name: string
      text?: string
      event: Extract<ChatEvent, { kind: "tool" }>
    }

const TOOL_ICONS: Record<string, LucideIcon> = {
  Bash: SquareTerminalIcon,
  PowerShell: SquareTerminalIcon,
  Read: FileTextIcon,
  Edit: FilePenIcon,
  MultiEdit: FilePenIcon,
  Write: FilePenIcon,
  NotebookEdit: FilePenIcon,
  Grep: SearchIcon,
  Glob: SearchIcon,
  WebFetch: GlobeIcon,
  WebSearch: GlobeIcon,
  Agent: BotIcon,
  Task: BotIcon,
  TodoWrite: ListTodoIcon,
  TaskCreate: ListTodoIcon,
  TaskUpdate: ListTodoIcon,
  TaskList: ListTodoIcon,
  TaskGet: ListTodoIcon,
  AskUserQuestion: MessageCircleQuestionIcon,
}

const FILE_TOOLS = new Set([
  "Read",
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
])

function fileOf(input: unknown) {
  const i = (input ?? {}) as Record<string, unknown>
  const p = i.file_path ?? i.notebook_path
  return typeof p === "string" && /^[a-z]:[\\/]/i.test(p) ? p : ""
}

function OpenFileButton({ chatId, path }: { chatId: string; path: string }) {
  return (
    <button
      type="button"
      aria-label="Open the file"
      title="Open the file"
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      onClick={() => openFile(chatId, path)}
    >
      <ExternalLinkIcon className="size-3.5" />
    </button>
  )
}

function OpenInVsCodeButton({ chatId, path }: { chatId: string; path: string }) {
  const actions = useAppActions()
  return (
    <button
      type="button"
      aria-label="Open in VS Code on the PC"
      title="Open in VS Code on the PC"
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      onClick={() => void actions.openFileInVsCode(chatId, path)}
    >
      <MonitorUpIcon className="size-3.5" />
    </button>
  )
}

export function Steps({
  steps,
  chatId,
  results,
  agents,
  running,
}: {
  steps: Step[]
  chatId: string
  results: ReturnType<typeof toolResults>
  agents: Map<string, Agent>
  running: boolean
}) {
  return (
    <Trace>
      {steps.map((step, i) =>
        step.type === "thinking" ? (
          <Thought key={i} text={step.text} />
        ) : AGENT_TOOLS.has(step.name) && step.id ? (
          <AgentCall
            key={i}
            step={step}
            chatId={chatId}
            agent={agents.get(step.id)}
          />
        ) : (
          <ToolCall
            key={i}
            step={step}
            result={step.id ? results.get(step.id) : undefined}
            running={running}
          />
        )
      )}
    </Trace>
  )
}

function AgentCall({
  step,
  chatId,
  agent,
}: {
  step: Extract<Step, { type: "tool" }>
  chatId: string
  agent?: Agent
}) {
  const ref = agent ? agent.id : "t:" + step.id
  return (
    <button
      type="button"
      onClick={() => navigation.go({ name: "agent", chatId, ref })}
    >
      <TraceLine status={agent?.status === "running" ? "running" : undefined}>
        <TraceIcon>
          <BotIcon />
        </TraceIcon>
        <TraceTitle>
          <span className="font-medium">Agent</span>{" "}
          {agent?.description ?? step.text}
        </TraceTitle>
        {agent && <TraceDescription>{agentTime(agent)}</TraceDescription>}
      </TraceLine>
    </button>
  )
}

function Thought({ text }: { text: string }) {
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>
            <BrainIcon />
          </TraceIcon>
          <TraceTitle>Thought</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Markdown text={text} className="text-sm" />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function ToolCall({
  step,
  result,
  running,
}: {
  step: Extract<Step, { type: "tool" }>
  result?: ToolResult
  running: boolean
}) {
  const chatId = useHub((s) => s.chat?.id)
  const Icon = TOOL_ICONS[step.name] ?? WrenchIcon
  const status = result
    ? result.ok
      ? undefined
      : "error"
    : running
      ? "running"
      : undefined
  const line = (
    <TraceLine status={status}>
      <TraceIcon>
        <Icon />
      </TraceIcon>
      <TraceTitle>
        <span className="font-medium">{step.name}</span>
        {step.text ? " " + step.text : ""}
        {step.event.cut ? " (cut)" : ""}
      </TraceTitle>
    </TraceLine>
  )
  const pictures =
    chatId && step.id && result?.images
      ? urlsOf(result.images, (n) => toolImageUrl(chatId, step.id as string, n))
      : []
  const file = FILE_TOOLS.has(step.name) ? fileOf(step.event.input) : ""
  const opens = !!step.event.input || !!result
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {opens ? (
        <TraceCollapsible>
          <div className="flex min-w-0 items-center gap-1">
            <TraceCollapsibleTrigger className="min-w-0">
              {line}
            </TraceCollapsibleTrigger>
            {file && chatId && <OpenFileButton chatId={chatId} path={file} />}
            {file && chatId && (
              <OpenInVsCodeButton chatId={chatId} path={file} />
            )}
          </div>
          <TraceCollapsibleContent className="min-w-0">
            <StepDetail step={step.event} result={result} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        line
      )}
      {pictures.length > 0 && (
        <Thumbnails urls={pictures} title={step.text || step.name} />
      )}
    </div>
  )
}
