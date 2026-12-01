import * as React from "react"
import { CheckIcon, CopyIcon, WrapTextIcon } from "lucide-react"

import { CopyToPcButton } from "@/components/pc/copy-to-pc-button"
import { Button } from "@/components/ui/button"
import { copyText } from "@/core/clipboard"
import { setWrapCode } from "@/core/preferences"
import { cn } from "@/lib/utils"
import { useLocalLinks } from "@/components/apps/use-local-links"
import { linkLocalUrls } from "./link-urls"
import { fillCode } from "./lines"
import { useCodeLines, useWrapCode, type ColourTap } from "./use-code"

export function CodeBar({
  label,
  copy,
  wrapSwitch = true,
  tap = null,
}: {
  label?: React.ReactNode
  copy: string | null
  wrapSwitch?: boolean
  tap?: ColourTap | null
}) {
  const wrap = useWrapCode()
  const [copied, setCopied] = React.useState(false)
  React.useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <div className="flex min-h-8 items-center gap-1 py-0.5 border-b bg-muted/50 ps-3 pe-1 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {tap && (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs"
          disabled={tap.busy}
          onClick={tap.start}
        >
          {tap.busy ? "Colouring…" : "Colour it"}
        </Button>
      )}
      {wrapSwitch && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={wrap ? "Scroll long lines" : "Wrap long lines"}
          aria-pressed={wrap}
          title={wrap ? "Wrapping long lines" : "Scrolling long lines"}
          className={cn(wrap && "bg-muted text-foreground")}
          onClick={() => setWrapCode(!wrap)}
        >
          <WrapTextIcon />
        </Button>
      )}
      {copy !== null && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={copied ? "Copied" : "Copy"}
          onClick={async () => setCopied(await copyText(copy))}
        >
          {copied ? <CheckIcon className="text-emerald-600" /> : <CopyIcon />}
        </Button>
      )}
      {copy !== null && <CopyToPcButton text={copy} iconOnly />}
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </div>
  )
}

export function CodeBlock({
  text,
  lang,
  numbers,
  label,
  fold = 0,
  colour = true,
  bar = true,
  mark,
  prose = false,
  links = false,
  className,
}: {
  text: string
  lang?: string | null
  numbers?: number[] | null
  label?: React.ReactNode
  fold?: number
  colour?: boolean
  bar?: boolean
  mark?: number
  prose?: boolean
  links?: boolean
  className?: string
}) {
  const local = useLocalLinks()
  const wrapPref = useWrapCode()
  const wrap = prose || wrapPref
  const { lines, tap } = useCodeLines(text, lang, colour)
  const [open, setOpen] = React.useState(false)
  const folds = fold > 0 && lines.length > fold + 2
  const shown = folds && !open ? fold : lines.length
  const hidden = lines.length - shown
  const box = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    if (box.current)
      fillCode(box.current, lines.slice(0, shown), {
        numbers: numbers ? numbers.slice(0, shown) : null,
        wrap,
        mark,
      })
    if (links && box.current) linkLocalUrls(box.current)
  }, [lines, shown, numbers, wrap, mark, links])
  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-lg border bg-card text-card-foreground",
        className
      )}
    >
      {bar && (
        <CodeBar
          label={label ?? lang}
          copy={text}
          wrapSwitch={!prose}
          tap={tap}
        />
      )}
      <div
        ref={box}
        onClick={links ? local.onClick : undefined}
        onContextMenu={links ? local.onContextMenu : undefined}
        className={cn(
          "px-3 py-2 text-xs leading-5",
          prose ? "font-sans" : "font-mono",
          wrap ? "" : "overflow-x-auto"
        )}
      />
      {folds && (
        <Button
          variant="ghost"
          size="sm"
          className="h-8 w-full rounded-none border-t text-muted-foreground"
          onClick={() => setOpen(!open)}
        >
          {open
            ? "Show less"
            : `Show ${hidden} more line${hidden === 1 ? "" : "s"}`}
        </Button>
      )}
    </div>
  )
}
