import * as React from "react"
import { Maximize2Icon } from "lucide-react"

import { CodeBlock } from "@/components/code/code-block"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { ToolResult } from "@/core/chats"
import { editsOf } from "@/core/edits"
import { urlsOf, toolImageUrl } from "@/core/images"
import { navigation } from "@/core/navigation"
import { baseName, langOf, readLines, stripAnsi } from "@/core/text"
import type { ChatEvent, FullResult } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { PathText } from "@/components/files/path-text"
import { ChangeView } from "./change-view"
import { Thumbnails } from "./thumbnails"
import { useToolResult } from "./use-tool-result"
import { useWholeInput } from "./use-whole-input"

type Tool = Extract<ChatEvent, { kind: "tool" }>

const str = (v: unknown) => (typeof v === "string" ? v : "")

export function StepDetail({
  step: shortStep,
  result,
}: {
  step: Tool
  result?: ToolResult
}) {
  const chatId = useHub((s) => s.chat?.id)
  const step = useWholeInput(chatId, shortStep)
  const got = useToolResult(chatId, step.id, result, true)
  const input = step.input ?? {}
  const full: FullResult | null =
    got.state === "done" && !got.result.missing ? got.result : null
  const text = full ? (full.text ?? "") : (result?.text ?? "")
  const failed = !!result && !result.ok
  const loading = got.state === "loading"
  const lost = got.state === "done" && !!got.result.missing

  return (
    <div className="flex min-w-0 flex-col gap-2 pt-2 pb-1">
      <Request step={step} input={input} chatId={chatId} />
      {failed && text && (
        <pre className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap text-destructive">
          {stripAnsi(text)}
        </pre>
      )}
      {!failed && (
        <Outcome
          step={step}
          input={input}
          text={text}
          result={result}
          chatId={chatId}
        />
      )}
      {loading && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" /> Getting the whole result…
        </p>
      )}
      {lost && (
        <p className="text-xs text-muted-foreground">
          The whole result isn&apos;t available any more.
          {result?.text ? " Showing the first lines." : ""}
        </p>
      )}
      {full?.cut && (
        <p className="text-xs text-muted-foreground">
          This is the first part: the result is {full.chars?.toLocaleString()}{" "}
          characters long.
        </p>
      )}
      {step.cut && (
        <p className="text-xs text-muted-foreground">
          This call was big, so only the first part of it is shown.
        </p>
      )}
    </div>
  )
}

function Request({
  step,
  input,
  chatId,
}: {
  step: Tool
  input: Record<string, unknown>
  chatId?: string
}) {
  const name = step.name
  if (name === "Bash" || name === "PowerShell") {
    const command = str(input.command)
    return command ? (
      <CodeBlock
        text={command}
        lang={name === "Bash" ? "bash" : "powershell"}
        label={str(input.description) || "Command"}
      />
    ) : null
  }
  if (editsOf(step)) return null
  if (name === "Read") {
    const from = Number(input.offset)
    const count = Number(input.limit)
    return (
      <p className="text-xs break-all text-muted-foreground">
        <PathText text={str(input.file_path)} chatId={chatId} />
        {from > 0 || count > 0
          ? ` · lines ${from > 0 ? from : 1}${count > 0 ? "–" + ((from > 0 ? from : 1) + count - 1) : " onward"}`
          : ""}
      </p>
    )
  }
  if (name === "Grep" || name === "Glob") {
    const where = str(input.path) || str(input.glob)
    return (
      <p className="text-xs break-all text-muted-foreground">
        {name === "Grep" ? "Looked for" : "Looked for files named"}{" "}
        <span className="font-mono text-foreground">{str(input.pattern)}</span>
        {where ? " in " : ""}
        {where && <PathText text={where} chatId={chatId} />}
      </p>
    )
  }
  if (name === "WebFetch" || name === "WebSearch") {
    return (
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p className="break-all">
          {name === "WebFetch" ? "Opened " : "Searched for "}
          <span className="text-foreground">
            {str(input.url) || str(input.query)}
          </span>
        </p>
        {str(input.prompt) && <p>Asked: {str(input.prompt)}</p>}
      </div>
    )
  }
  return <KeyValues input={input} />
}

function Outcome({
  step,
  input,
  text,
  result,
  chatId,
}: {
  step: Tool
  input: Record<string, unknown>
  text: string
  result?: ToolResult
  chatId?: string
}) {
  const name = step.name
  const edits = editsOf(step)
  if (edits) return <Changes step={step} result={result} />
  const pictures =
    chatId && step.id && result?.images
      ? urlsOf(result.images, (n) => toolImageUrl(chatId, step.id as string, n))
      : []
  const shots = pictures.length > 0 && (
    <Thumbnails
      urls={pictures}
      large
      title={str(input.file_path) ? baseName(str(input.file_path)) : name}
    />
  )
  if (name === "Read") {
    const read = readLines(text)
    const path = str(input.file_path)
    return (
      <>
        {shots}
        {read ? (
          <>
            <CodeBlock
              text={read.code}
              numbers={read.numbers}
              lang={langOf(path)}
              label={baseName(path)}
              fold={30}
            />
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() =>
                navigation.openOverlay({
                  name: "viewer",
                  spec: {
                    index: 0,
                    title: baseName(path),
                    items: [
                      {
                        kind: "code",
                        text: read.code,
                        lang: langOf(path),
                        path,
                        startAt: read.numbers[0],
                      },
                    ],
                  },
                })
              }
            >
              <Maximize2Icon data-icon="inline-start" />
              Open full screen
            </Button>
          </>
        ) : (
          text && <Plain text={text} />
        )}
      </>
    )
  }
  if (name === "WebFetch" || name === "WebSearch")
    return (
      <>
        {shots}
        {text && <Plain text={text} prose />}
      </>
    )
  return (
    <>
      {shots}
      {text ? (
        <Plain
          text={text}
          label={name === "Bash" || name === "PowerShell" ? "Output" : "Result"}
        />
      ) : (
        !pictures.length &&
        result && (
          <p className="text-xs text-muted-foreground">It gave back nothing.</p>
        )
      )}
    </>
  )
}

function Plain({
  text,
  prose = false,
  label = "Result",
}: {
  text: string
  prose?: boolean
  label?: string
}) {
  return (
    <CodeBlock
      text={stripAnsi(text)}
      colour={false}
      label={label}
      fold={12}
      prose={prose}
      links
    />
  )
}

function Changes({ step, result }: { step: Tool; result?: ToolResult }) {
  const list = editsOf(step, result) ?? []
  return (
    <div className="flex flex-col gap-2">
      {list.map((_, i) => (
        <ChangeView key={i} step={step} result={result} index={i} />
      ))}
    </div>
  )
}

function KeyValues({ input }: { input: Record<string, unknown> }) {
  const entries = Object.entries(input).filter(
    ([, v]) => v !== "" && v !== null && v !== undefined
  )
  if (!entries.length) return null
  return (
    <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
      {entries.map(([k, v]) => (
        <React.Fragment key={k}>
          <dt className="text-muted-foreground">{label(k)}</dt>
          <dd className="min-w-0 font-mono break-words whitespace-pre-wrap">
            {typeof v === "string" ? v : JSON.stringify(v, null, 2)}
          </dd>
        </React.Fragment>
      ))}
    </dl>
  )
}

const label = (key: string) => {
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}
