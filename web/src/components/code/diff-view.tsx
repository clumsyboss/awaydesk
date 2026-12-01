import * as React from "react"

import { withGaps, type DiffRow } from "@/core/edits"
import { cn } from "@/lib/utils"
import { CodeBar } from "./code-block"
import { fillDiff } from "./lines"
import { useCodeLines, useWrapCode } from "./use-code"

export function DiffView({
  rows,
  lang,
  label,
  className,
  copyText,
}: {
  rows: DiffRow[]
  lang?: string | null
  label?: React.ReactNode
  className?: string
  copyText: string
}) {
  const wrap = useWrapCode()
  const folded = React.useMemo(() => withGaps(rows), [rows])
  const text = React.useMemo(
    () => folded.flatMap((r) => (r.t === "gap" ? [] : [r.text])).join("\n"),
    [folded]
  )
  const { lines: pieces, tap } = useCodeLines(text, lang)
  const box = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    if (box.current) fillDiff(box.current, folded, pieces, { wrap })
  }, [folded, pieces, wrap])
  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-lg border bg-card",
        className
      )}
    >
      <CodeBar label={label} copy={copyText} tap={tap} />
      <div
        ref={box}
        className={cn(
          "py-1 font-mono text-xs leading-5",
          wrap ? "" : "overflow-x-auto"
        )}
      />
    </div>
  )
}
