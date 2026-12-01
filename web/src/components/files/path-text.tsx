import * as React from "react"

import { findPaths } from "@/core/paths.js"
import { navigation } from "@/core/navigation"
import { openFile } from "@/core/open-file"

const isFolder = (path: string) => !/\.[^\\/.]+$/.test(path)

export function PathText({ text, chatId }: { text: string; chatId?: string }) {
  if (!chatId) return <>{text}</>
  const found = findPaths(text)
  if (!found.length) return <>{text}</>
  const out: React.ReactNode[] = []
  let at = 0
  found.forEach((f, i) => {
    if (f.start > at) out.push(text.slice(at, f.start))
    out.push(
      <button
        key={i}
        type="button"
        className="text-start text-primary underline decoration-dotted underline-offset-3"
        onClick={() =>
          isFolder(f.path)
            ? navigation.openOverlay({
                name: "browse",
                chatId,
                tab: "folder",
                dir: f.path,
              })
            : openFile(chatId, f.path, f.line)
        }
      >
        {text.slice(f.start, f.end)}
      </button>
    )
    at = f.end
  })
  if (at < text.length) out.push(text.slice(at))
  return <>{out}</>
}
