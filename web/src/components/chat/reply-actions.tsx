import * as React from "react"
import { CheckIcon, CopyIcon } from "lucide-react"

import { CopyToPcButton } from "@/components/pc/copy-to-pc-button"
import { Button } from "@/components/ui/button"
import { copyText } from "@/core/clipboard"
import { ReadAloud } from "./read-aloud"

export function ReplyActions({
  text,
  readId,
  live = false,
}: {
  text: string
  readId?: string
  live?: boolean
}) {
  const [copied, setCopied] = React.useState(false)
  React.useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(t)
  }, [copied])
  if (live && !readId) return null
  return (
    <div className="-ml-1.5 flex items-center gap-0.5 text-muted-foreground">
      {!live && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={copied ? "Copied" : "Copy"}
          title={copied ? "Copied" : "Copy"}
          onClick={async () => setCopied(await copyText(text))}
        >
          {copied ? <CheckIcon className="text-emerald-600" /> : <CopyIcon />}
        </Button>
      )}
      {!live && <CopyToPcButton text={text} iconOnly />}
      {readId && <ReadAloud id={readId} text={text} />}
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </div>
  )
}
