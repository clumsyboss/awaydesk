import { Spinner } from "@/components/ui/spinner"
import { dotted, timeAgo } from "@/core/format"
import { navigation } from "@/core/navigation"
import { splitSnippet } from "@/core/search"
import type { SearchHit } from "@/core/types"
import type { ServerSearch } from "@/components/use-server-search"
import { cn } from "@/lib/utils"

export function Snippet({ hit }: { hit: SearchHit }) {
  const s = splitSnippet(hit.snippet, hit.match.start, hit.match.end)
  return (
    <span className="text-sm break-words">
      {s.before}
      <mark className="rounded-sm bg-amber-300/60 px-0.5 text-foreground dark:bg-amber-400/40">
        {s.match}
      </mark>
      {s.after}
    </span>
  )
}

export function SearchHits({
  search,
  open = true,
  className,
}: {
  search: ServerSearch
  open?: boolean
  className?: string
}) {
  if (search.state === "idle") return null
  if (search.state === "searching")
    return (
      <p className={cn("flex items-center gap-2 px-1 text-sm text-muted-foreground", className)}>
        <Spinner /> Looking through the conversations…
      </p>
    )
  if (search.state === "failed")
    return (
      <p className={cn("px-1 text-sm text-destructive", className)}>
        {search.error}
      </p>
    )
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {search.results.length === 0 && (
        <p className="px-1 text-sm text-muted-foreground">
          Nothing found for “{search.asked}”.
        </p>
      )}
      {search.results.map((hit, i) => {
        const body = (
          <>
            <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate font-medium text-foreground">
                {open ? hit.title || "New chat" : hit.role === "user" ? "You" : "Claude"}
              </span>
              <span className="shrink-0">
                {dotted([
                  open ? (hit.role === "user" ? "You" : "Claude") : null,
                  open ? hit.account : null,
                  timeAgo(hit.at),
                ])}
              </span>
            </span>
            <Snippet hit={hit} />
          </>
        )
        const cls =
          "flex w-full flex-col gap-1 rounded-xl border bg-card px-3 py-2.5 text-left"
        return open ? (
          <button
            key={hit.chatId + i}
            type="button"
            className={cn(cls, "active:bg-muted")}
            onClick={() => navigation.go({ name: "chat", id: hit.chatId })}
          >
            {body}
          </button>
        ) : (
          <div key={hit.chatId + i} className={cls}>
            {body}
          </div>
        )
      })}
      {search.cut && (
        <p className="px-1 text-xs text-muted-foreground">
          The PC stopped looking after a few seconds, so older matches may be
          missing. Try more specific words.
        </p>
      )}
      {search.results.length >= 50 && open && (
        <p className="px-1 text-xs text-muted-foreground">
          Showing the 50 newest matches.
        </p>
      )}
    </div>
  )
}
