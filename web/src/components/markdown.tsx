import * as React from "react"
import { createPortal } from "react-dom"

import { useLocalLinks } from "@/components/apps/use-local-links"
import { CodeBlock } from "@/components/code/code-block"
import { render } from "@/core/md"
import { openFile } from "@/core/open-file"
import { useView } from "@/core/use-hub"
import { langName } from "@/core/text"
import { cn } from "@/lib/utils"

type Block = {
  at: HTMLElement
  text: string
  lang: string | null
  name: string
}

export function Markdown({
  text,
  className,
  colour = true,
}: {
  text: string
  className?: string
  colour?: boolean
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  const local = useLocalLinks()
  const view = useView()
  const chatId =
    view.name === "chat" ? view.id : view.name === "agent" ? view.chatId : ""
  const open = (el: EventTarget | null) => {
    const a = (el as Element | null)?.closest?.<HTMLElement>("[data-file-path]")
    const path = a?.dataset.filePath
    if (!a || !chatId || !path) return false
    openFile(chatId, path, Number(a.dataset.fileLine) || null)
    return true
  }
  const [blocks, setBlocks] = React.useState<Block[]>([])
  const spots = React.useRef<HTMLElement[]>([])
  React.useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    root.replaceChildren(render(text, document, { files: !!chatId }))
    const found: Block[] = []
    for (const pre of root.querySelectorAll("pre")) {
      const at = spots.current[found.length] ?? document.createElement("div")
      spots.current[found.length] = at
      at.className = "my-3"
      const name = pre.getAttribute("data-lang") ?? ""
      found.push({
        at,
        text: (pre.textContent ?? "").replace(/\n$/, ""),
        lang: langName(name),
        name,
      })
      pre.replaceWith(at)
    }
    spots.current.length = found.length
    setBlocks(found)
  }, [text, chatId])
  return (
    <div
      ref={ref}
      className={cn("markdown", className)}
      onClick={(e) => {
        if (local.onClick(e)) return
        if (open(e.target)) e.preventDefault()
      }}
      onContextMenu={local.onContextMenu}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && open(e.target))
          e.preventDefault()
      }}
    >
      {blocks.map((b, i) =>
        createPortal(
          <CodeBlock
            text={b.text}
            lang={b.lang}
            label={b.name || "Code"}
            colour={colour}
            fold={40}
          />,
          b.at,
          String(i)
        )
      )}
    </div>
  )
}
