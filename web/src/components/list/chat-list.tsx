import * as React from "react"
import { useArrivals } from "@/components/use-arrivals"
import {
  ArchiveIcon,
  ChevronDownIcon,
  MessagesSquareIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"

import { Section } from "@/components/screen"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { ItemGroup } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { useServerSearch } from "@/components/use-server-search"
import { NO_FILTERS, organise, type Filters } from "@/core/chat-meta"
import { searchable } from "@/core/search"
import { useHub } from "@/core/use-hub"
import { ChatRow } from "./chat-row"
import { ListFilters } from "./list-filters"
import { SearchHits } from "./search-hits"

export function useChatList() {
  const sessions = useHub((s) => s.sessions)
  const ready = useHub((s) => s.ready)
  const meta = useHub((s) => s.chatMeta)
  const [query, setQuery] = React.useState("")
  const [filters, setFilters] = React.useState<Filters>(NO_FILTERS)
  const found = useServerSearch()
  const view = organise(sessions, meta, filters, query)
  const [archivedOpen, setArchivedOpen] = React.useState(false)
  const archivedRef = React.useRef<HTMLDivElement>(null)
  const showArchived = () => {
    setArchivedOpen(true)
    requestAnimationFrame(() =>
      archivedRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      })
    )
  }
  return {
    sessions,
    ready,
    query,
    setQuery,
    filters,
    setFilters,
    found,
    view,
    archivedOpen,
    setArchivedOpen,
    archivedRef,
    showArchived,
  }
}

export function ChatList({
  list,
  compact = false,
  current,
}: {
  list: ReturnType<typeof useChatList>
  compact?: boolean
  current?: string
}) {
  const {
    sessions,
    ready,
    query,
    setQuery,
    filters,
    setFilters,
    found,
    view,
    archivedOpen,
    setArchivedOpen,
    archivedRef,
  } = list
  const { groups, favourites, archived } = view
  const arrives = useArrivals(sessions.map((s) => s.id))
  const narrowed = !!query.trim() || !!filters.account || !!filters.folder
  return (
    <>
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          value={query}
          placeholder="Search your chats"
          aria-label="Search your chats"
          onChange={(e) => {
            setQuery(e.target.value)
            found.clear()
          }}
        />
        {query && (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              aria-label="Clear search"
              onClick={() => {
                setQuery("")
                found.clear()
              }}
            >
              <XIcon />
            </InputGroupButton>
          </InputGroupAddon>
        )}
      </InputGroup>
      <ListFilters
        sessions={sessions}
        filters={filters}
        onChange={setFilters}
      />
      {searchable(query) && (
        <div className="flex flex-col gap-2">
          <Button
            variant="outline"
            className="h-10 justify-start"
            onClick={() => found.run(query)}
          >
            <SearchIcon data-icon="inline-start" />
            <span className="truncate">
              Search inside all chats for “{query.trim()}”
            </span>
          </Button>
          <SearchHits search={found} />
        </div>
      )}
      {favourites.length > 0 && (
        <Section title={`Favourites · ${favourites.length}`}>
          <ItemGroup className={compact ? "gap-1" : "gap-2"}>
            {favourites.map((s) => (
              <ChatRow
                key={s.id}
                session={s}
                compact={compact}
                current={s.id === current}
                arrive={arrives(s.id)}
              />
            ))}
          </ItemGroup>
        </Section>
      )}
      {groups.map((g) => (
        <Section key={g.key} title={`${g.title} · ${g.sessions.length}`}>
          <ItemGroup className={compact ? "gap-1" : "gap-2"}>
            {g.sessions.map((s) => (
              <ChatRow
                key={s.id}
                session={s}
                compact={compact}
                current={s.id === current}
                arrive={arrives(s.id)}
              />
            ))}
          </ItemGroup>
        </Section>
      ))}
      {!ready && (
        <p
          role="status"
          data-testid="list-connecting"
          className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"
        >
          <Spinner />
          Connecting to your PC…
        </p>
      )}
      {ready && view.total === 0 && (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessagesSquareIcon />
            </EmptyMedia>
            <EmptyTitle>No chats yet</EmptyTitle>
            <EmptyDescription>
              Chats open in VS Code or a terminal on the PC show here, and so do
              ones you start from here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {ready && view.total > 0 && view.shown === 0 && narrowed && (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchIcon />
            </EmptyMedia>
            <EmptyTitle>No chat matches</EmptyTitle>
            <EmptyDescription>
              Nothing has that in its name. Try fewer words, or search inside
              all chats.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {archived.length > 0 && (
        <Collapsible
          ref={archivedRef}
          open={archivedOpen}
          onOpenChange={setArchivedOpen}
          className="flex scroll-mt-4 flex-col gap-2"
        >
          <CollapsibleTrigger className="group/arch flex w-full items-center gap-2 rounded-xl border bg-card px-4 py-3 text-left text-sm font-medium">
            <ArchiveIcon className="size-4 text-muted-foreground" />
            <span className="flex-1">Archived ({archived.length})</span>
            <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-data-panel-open/arch:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ItemGroup className={compact ? "gap-1" : "gap-2"}>
              {archived.map((s) => (
                <ChatRow
                  key={s.id}
                  session={s}
                  compact={compact}
                  current={s.id === current}
                  arrive={arrives(s.id)}
                />
              ))}
            </ItemGroup>
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  )
}
