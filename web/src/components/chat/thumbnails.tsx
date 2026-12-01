import * as React from "react"
import { ImageOffIcon } from "lucide-react"

import { navigation } from "@/core/navigation"
import { cn } from "@/lib/utils"

const SHOWN = 3

export function Thumbnails({
  urls,
  title,
  align = "start",
  large = false,
}: {
  urls: string[]
  title?: string
  align?: "start" | "end"
  large?: boolean
}) {
  if (!urls.length) return null
  const open = (index: number) =>
    navigation.openOverlay({
      name: "viewer",
      spec: {
        items: urls.map((src, i) => ({
          kind: "image" as const,
          src,
          label:
            urls.length > 1 ? `Picture ${i + 1} of ${urls.length}` : undefined,
        })),
        index,
        title,
      },
    })
  const extra = urls.length - SHOWN
  const shown = extra > 0 ? urls.slice(0, SHOWN) : urls
  const tile = large ? "size-28" : "size-20"
  return (
    <div
      className={cn("flex flex-wrap gap-2", align === "end" && "justify-end")}
    >
      {shown.map((src, i) => (
        <Thumbnail
          key={src}
          src={src}
          className={tile}
          onOpen={() => open(i)}
        />
      ))}
      {extra > 0 && (
        <button
          type="button"
          aria-label={`${extra} more picture${extra === 1 ? "" : "s"}`}
          onClick={() => open(SHOWN)}
          className={cn(
            "flex items-center justify-center rounded-lg border bg-muted text-lg font-medium text-muted-foreground",
            tile
          )}
        >
          +{extra}
        </button>
      )}
    </div>
  )
}

function Thumbnail({
  src,
  className,
  onOpen,
}: {
  src: string
  className: string
  onOpen: () => void
}) {
  const [failed, setFailed] = React.useState(false)
  return (
    <button
      type="button"
      aria-label="Open picture"
      onClick={onOpen}
      className={cn(
        "relative overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        className
      )}
    >
      {failed ? (
        <ImageOffIcon className="m-auto size-5 text-muted-foreground" />
      ) : (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      )}
    </button>
  )
}
