import * as React from "react"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  FileIcon,
  ListOrderedIcon,
  MonitorUpIcon,
  Share2Icon,
} from "lucide-react"

import { useAppActions } from "@/components/apps/use-app-actions"
import { CodeBlock } from "@/components/code/code-block"
import { Markdown } from "@/components/markdown"
import { Screen, ScreenHeader } from "@/components/screen"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import {
  folderOf,
  isMarkdown,
  nameOf,
  rangeFor,
  sizeLabel,
  type FileText,
} from "@/core/files"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { download, shareFile } from "@/core/share"
import { countLines, langOf } from "@/core/text"
import { fileUrl } from "@/core/files"
import { Note } from "./file-row"
import { useAsk } from "./use-reply"

const PAGE = 2000

export function FileScreen({
  chatId,
  path,
  line,
}: {
  chatId: string
  path: string
  line?: number
}) {
  const name = nameOf(path)
  const onPc = useAppActions()
  const [range, setRange] = React.useState<{ from?: number; to?: number }>(() =>
    rangeFor(line)
  )
  const [target, setTarget] = React.useState<{ n: number; k: number } | null>(
    line ? { n: line, k: 0 } : null
  )
  const [got, again] = useAsk(
    () => hub.files.read(chatId, path, range.from, range.to),
    `${path}|${range.from ?? ""}|${range.to ?? ""}`
  )
  const file = got.state === "done" ? got.data : null

  React.useEffect(() => {
    if (file?.image)
      navigation.openOverlay(
        {
          name: "viewer",
          spec: {
            index: 0,
            title: name,
            items: [{ kind: "image", src: fileUrl(chatId, path), label: name }],
          },
        },
        { replace: true }
      )
  }, [file?.image, chatId, path, name])

  const [shared, setShared] = React.useState(false)
  const share = async () => {
    setShared(true)
    const r = await shareFile(chatId, path, name)
    setShared(false)
    if (r === "downloaded")
      toast.add({ title: "Downloading", description: name, type: "success" })
    else if (r === "busy")
      toast.add({
        title: "The PC is busy",
        description: "It is busy with other file requests, try again in a moment.",
        type: "error",
      })
    else if (r === "failed")
      toast.add({
        title: "Couldn't share the file",
        description: "Try Download instead.",
        type: "error",
      })
  }

  return (
    <Screen>
      <ScreenHeader
        title={name}
        subtitle={folderOf(path)}
        back
        actions={
          file && !file.image ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Open in VS Code on the PC"
                onClick={() =>
                  void onPc.openFileInVsCode(chatId, path, target?.n ?? line)
                }
              >
                <MonitorUpIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Download"
                onClick={() => download(chatId, path)}
              >
                <DownloadIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Share"
                disabled={shared}
                onClick={share}
              >
                <Share2Icon />
              </Button>
            </>
          ) : undefined
        }
      />
      {got.state === "loading" && <Note>Opening the file…</Note>}
      {got.state === "failed" && <Note retry={again}>{got.error}</Note>}
      {file && !file.image && file.binary && (
        <BinaryCard
          file={file}
          name={name}
          onDownload={() => download(chatId, path)}
          onShare={share}
          busy={shared}
        />
      )}
      {file && !file.image && !file.binary && (
        <TextPage
          file={file}
          name={name}
          target={target}
          onGoTo={(n) => {
            const inside = n >= file.lines.from && n <= file.lines.to
            setTarget({ n, k: (target?.k ?? 0) + 1 })
            if (!inside) setRange(rangeFor(n))
          }}
          onPage={(from) => {
            setTarget(null)
            setRange({ from, to: from + PAGE - 1 })
          }}
        />
      )}
    </Screen>
  )
}

function BinaryCard({
  file,
  name,
  onDownload,
  onShare,
  busy,
}: {
  file: FileText
  name: string
  onDownload: () => void
  onShare: () => void
  busy: boolean
}) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-4 px-6 py-14 text-center">
      <span className="flex size-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
        <FileIcon className="size-7" />
      </span>
      <div className="flex flex-col gap-1">
        <p className="font-medium break-all">{name}</p>
        <p className="text-sm text-muted-foreground">
          {sizeLabel(file.size)} · This kind of file can&apos;t be shown here.
        </p>
      </div>
      <div className="flex gap-2">
        <Button onClick={onDownload}>
          <DownloadIcon /> Download
        </Button>
        <Button variant="outline" disabled={busy} onClick={onShare}>
          <Share2Icon /> Share
        </Button>
      </div>
    </div>
  )
}

function TextPage({
  file,
  name,
  target,
  onGoTo,
  onPage,
}: {
  file: FileText
  name: string
  target: { n: number; k: number } | null
  onGoTo: (n: number) => void
  onPage: (from: number) => void
}) {
  const { from, to, total } = file.lines
  const paged = from > 1 || to < total
  const md = isMarkdown(name)
  const [source, setSource] = React.useState(false)
  const rendered = md && !source && !paged
  const numbers = React.useMemo(
    () =>
      Array.from(
        { length: countLines(file.text) || 1 },
        (_, i) => Math.max(1, from) + i
      ),
    [file.text, from]
  )
  const box = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!target) return void box.current?.scrollTo({ top: 0 })
      const row = box.current?.querySelector<HTMLElement>(
        `[data-line="${target.n}"]`
      )
      if (!row || !box.current) return
      const r = row.getBoundingClientRect()
      const b = box.current.getBoundingClientRect()
      box.current.scrollTop += r.top - b.top - b.height / 2 + r.height / 2
    })
    return () => cancelAnimationFrame(frame)
  }, [target, file.text, rendered])
  const [asking, setAsking] = React.useState(false)
  const [typed, setTyped] = React.useState("")
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const n = Math.min(Math.max(1, Math.floor(Number(typed))), total || 1)
    if (!Number.isFinite(n)) return
    setAsking(false)
    setTyped("")
    onGoTo(n)
  }
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        {md && !paged ? (
          <ButtonGroup>
            <Button
              size="sm"
              variant={rendered ? "secondary" : "outline"}
              aria-pressed={rendered}
              onClick={() => setSource(false)}
            >
              Rendered
            </Button>
            <Button
              size="sm"
              variant={rendered ? "outline" : "secondary"}
              aria-pressed={!rendered}
              onClick={() => setSource(true)}
            >
              Source
            </Button>
          </ButtonGroup>
        ) : paged ? (
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Earlier lines"
              disabled={from <= 1}
              onClick={() => onPage(Math.max(1, from - PAGE))}
            >
              <ChevronLeftIcon />
            </Button>
            <span className="min-w-24 text-center text-xs text-muted-foreground tabular-nums">
              {from.toLocaleString()} to {to.toLocaleString()}
              <br />
              of {total.toLocaleString()}
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Later lines"
              disabled={to >= total}
              onClick={() => onPage(to + 1)}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">
            {total.toLocaleString()} line{total === 1 ? "" : "s"} ·{" "}
            {sizeLabel(file.size)}
          </span>
        )}
        <span className="flex-1" />
        {!rendered &&
          (asking ? (
            <form onSubmit={submit} className="flex items-center gap-1">
              <Input
                autoFocus
                inputMode="numeric"
                type="number"
                min={1}
                max={total || 1}
                value={typed}
                placeholder="Line"
                aria-label="Line number"
                className="h-8 w-20"
                onChange={(e) => setTyped(e.target.value)}
              />
              <Button size="sm" type="submit">
                Go
              </Button>
            </form>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
              <ListOrderedIcon /> Go to line
            </Button>
          ))}
      </div>
      <div
        ref={box}
        className="min-h-0 flex-1 overflow-y-auto p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        <div className="mx-auto flex max-w-2xl flex-col gap-3">
          {rendered ? (
            <Markdown text={file.text} className="text-sm" />
          ) : (
            <CodeBlock
              text={file.text}
              lang={langOf(name)}
              numbers={numbers}
              mark={target?.n}
              label={`Lines ${from.toLocaleString()} to ${to.toLocaleString()} of ${total.toLocaleString()}`}
            />
          )}
          {file.cut && !paged && (
            <p className="text-center text-xs text-muted-foreground">
              This file is long, so only the first part is shown.
            </p>
          )}
          {paged && (
            <div className="flex items-center justify-between gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={from <= 1}
                onClick={() => onPage(Math.max(1, from - PAGE))}
              >
                <ChevronLeftIcon /> Earlier
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums">
                {from.toLocaleString()} to {to.toLocaleString()} of{" "}
                {total.toLocaleString()}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={to >= total}
                onClick={() => onPage(to + 1)}
              >
                Later <ChevronRightIcon />
              </Button>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
