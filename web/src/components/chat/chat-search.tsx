import * as React from "react"
import {
  ChevronDownIcon,
  ChevronUpIcon,
  HistoryIcon,
  XIcon,
} from "lucide-react"

import { SearchHits } from "@/components/list/search-hits"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { useMessageScroller } from "@/components/ui/message-scroller"
import { useServerSearch } from "@/components/use-server-search"
import { rowKey } from "@/core/paging"
import { searchable, searchEvents } from "@/core/search"
import type { ChatEvent } from "@/core/types"
import { useHub } from "@/core/use-hub"

export function ChatSearch({
  chatId,
  events,
  onActive,
  onClose,
}: {
  chatId: string
  events: ChatEvent[]
  onActive: (key: string | null) => void
  onClose: () => void
}) {
  const { scrollToMessage } = useMessageScroller()
  const [query, setQuery] = React.useState("")
  const [at, setAt] = React.useState(0)
  const older = useServerSearch(chatId)
  const hits = React.useMemo(() => searchEvents(events, query), [events, query])
  const current = hits.length ? Math.min(at, hits.length - 1) : -1
  const paging = useHub((s) => s.chat?.paging)
  const key = current >= 0 ? rowKey(hits[current].index, paging) : null

  React.useEffect(() => {
    onActive(key)
    if (key) scrollToMessage(key, { align: "start" })
  }, [key, onActive, scrollToMessage])
  React.useEffect(() => () => onActive(null), [onActive])

  const step = (by: number) =>
    hits.length && setAt((current + by + hits.length) % hits.length)

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b bg-background px-3 py-2">
      <InputGroup className="mx-auto max-w-2xl">
        <InputGroupInput
          autoFocus
          type="search"
          value={query}
          placeholder="Search this chat"
          aria-label="Search this chat"
          onChange={(e) => {
            setQuery(e.target.value)
            setAt(0)
            older.clear()
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              step(e.shiftKey ? -1 : 1)
            }
          }}
        />
        <InputGroupAddon align="inline-end" className="gap-0.5">
          {searchable(query) && (
            <span className="pr-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {hits.length ? `${current + 1} of ${hits.length}` : "none here"}
            </span>
          )}
          <InputGroupButton
            size="icon-xs"
            aria-label="Previous match"
            disabled={hits.length < 2}
            onClick={() => step(-1)}
          >
            <ChevronUpIcon />
          </InputGroupButton>
          <InputGroupButton
            size="icon-xs"
            aria-label="Next match"
            disabled={hits.length < 2}
            onClick={() => step(1)}
          >
            <ChevronDownIcon />
          </InputGroupButton>
          <InputGroupButton
            size="icon-xs"
            aria-label="Close search"
            onClick={onClose}
          >
            <XIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {searchable(query) && (
        <div className="mx-auto flex max-h-[40dvh] w-full max-w-2xl flex-col gap-2 overflow-y-auto">
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={older.state === "searching"}
            onClick={() => older.run(query)}
          >
            <HistoryIcon data-icon="inline-start" />
            Search older messages
          </Button>
          <SearchHits search={older} open={false} />
        </div>
      )}
    </div>
  )
}
