import * as React from "react"

import { ScmDiffScreen } from "@/components/desk/scm-diff-screen"
import { useLingering } from "@/components/use-lingering"
import { sideIdOf, type SideLayer } from "@/core/desk"
import type { Overlay } from "@/core/navigation"
import { useOverlayStack } from "@/core/use-hub"
import { Viewer } from "@/components/viewer/viewer"
import { FilesScreen } from "@/components/chat/files-screen"
import { BrowseScreen } from "./browse-screen"
import { DiffScreen } from "./diff-screen"
import { FileScreen } from "./file-screen"

export function FileLayers() {
  const stack = useOverlayStack()
  const items = React.useMemo(
    () =>
      stack
        .filter(
          (l) => l.name === "browse" || l.name === "file" || l.name === "diff"
        )
        .map((l, i) => ({ l, key: i + l.name, z: 40 + i })),
    [stack]
  )
  const top = stack[stack.length - 1]
  const [first] = React.useState(() => new Set(items.map((x) => x.key)))
  const shown = useLingering(items, (x) => x.key)
  React.useEffect(() => {
    for (const k of [...first])
      if (!shown.some((x) => x.key === k)) first.delete(k)
  })
  return (
    <>
      {shown.map(({ item: { l, key, z }, leaving }) => (
        <div
          key={key}
          inert={leaving || l !== top}
          data-leaving={leaving ? "" : undefined}
          data-still={first.has(key) ? "" : undefined}
          className="layer-motion fixed inset-0 bg-background"
          style={{ zIndex: z }}
        >
          {l.name === "browse" ? (
            <BrowseScreen chatId={l.chatId} tab={l.tab} dir={l.dir} />
          ) : (
            <LayerScreen layer={l} />
          )}
        </div>
      ))}
    </>
  )
}

export function LayerScreen({
  layer: l,
  inPane = false,
}: {
  layer: SideLayer | Extract<Overlay, { name: "file" | "diff" }>
  inPane?: boolean
}) {
  if (l.name === "files")
    return <FilesScreen chatId={l.chatId} file={l.file} inPane />
  if (l.name === "file")
    return (
      <FileScreen
        key={l.chatId + l.path + (inPane ? "#" + (l.line ?? "") : "")}
        chatId={l.chatId}
        path={l.path}
        line={l.line}
      />
    )
  if (l.name === "gitdiff" || l.name === "gitcommit")
    return <ScmDiffScreen key={sideIdOf(l)} layer={l} />
  if (l.name === "diff")
    return (
      <DiffScreen
        key={l.root + l.path}
        chatId={l.chatId}
        root={l.root}
        path={l.path}
      />
    )
  return <Viewer key={String(l.spec.index)} spec={l.spec} inPane={inPane} />
}
