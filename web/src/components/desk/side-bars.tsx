import * as React from "react"
import { RefreshCwIcon, SearchIcon, XIcon } from "lucide-react"

import { Note } from "@/components/files/file-row"
import { FolderTab } from "@/components/files/folder-tab"
import { RecentTab } from "@/components/files/recent-tab"
import { useAsk } from "@/components/files/use-reply"
import { SearchHits } from "@/components/list/search-hits"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useServerSearch } from "@/components/use-server-search"
import {
  setBrowse,
  side,
  type Activity,
  type FilesTab,
} from "@/core/desk"
import { metaOf, shownTitle } from "@/core/chat-meta"
import { ownRoots } from "@/core/files"
import { folderName } from "@/core/format"
import { hub } from "@/core/hub"
import type { View } from "@/core/navigation"
import { searchable } from "@/core/search"
import { useHub } from "@/core/use-hub"
import { useSide } from "./side-pane"
import { ChatsSidebar, IconButton } from "./sidebar"
import { ScmSidebar } from "./scm-sidebar"
import { Head, NoChat, useFolder } from "./sidebar-parts"

const LABEL: Record<Activity, string> = {
  chats: "Chats",
  files: "Files",
  changes: "Source control",
  search: "Search",
}

export const sidebarLabel = (a: Activity) => LABEL[a]

const chatOf = (view: View) =>
  view.name === "chat" ? view.id : view.name === "agent" ? view.chatId : ""

export function SidebarBody({
  activity,
  view,
}: {
  activity: Activity
  view: View
}) {
  const chatId = chatOf(view)
  if (activity === "files") return <FilesSidebar chatId={chatId} />
  if (activity === "changes") return <ScmSidebar chatId={chatId} />
  if (activity === "search") return <SearchSidebar chatId={chatId} />
  return <ChatsSidebar view={view} />
}

function FilesSidebar({ chatId }: { chatId: string }) {
  const cwd = useFolder(chatId)
  if (!chatId)
    return (
      <>
        <Head title="Files" />
        <NoChat what="its files" />
      </>
    )
  return <ChatFiles key={chatId} chatId={chatId} cwd={cwd} />
}

function ChatFiles({ chatId, cwd }: { chatId: string; cwd?: string }) {
  const [got, again] = useAsk(() => hub.files.roots(chatId), chatId)
  const browse = useSide((s) => s.browse)
  const here = browse?.chatId === chatId ? browse : null
  const tab: FilesTab = here?.tab ?? "folder"
  const own = got.state === "done" ? ownRoots(got.data.roots) : null
  const noFolder = !!own && !own.length
  const shown: FilesTab = noFolder ? "recent" : tab
  return (
    <>
      <Head title="Files" subtitle={cwd ? folderName(cwd) : undefined}>
        <IconButton label="Refresh the files" onClick={again}>
          <RefreshCwIcon />
        </IconButton>
      </Head>
      <div className="shrink-0 px-3 pt-2 pb-1">
        {noFolder ? (
          <p className="text-xs text-muted-foreground">
            This chat works in a folder the Hub can&apos;t browse. The files
            Claude touched are listed.
          </p>
        ) : (
          <Tabs
            value={shown}
            onValueChange={(t) =>
              side.update((s) =>
                setBrowse(s, { chatId, tab: t as FilesTab, dir: here?.dir })
              )
            }
          >
            <TabsList className="w-full">
              <TabsTrigger value="folder">Folder</TabsTrigger>
              <TabsTrigger value="recent">Recent</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-3 pt-1 pb-4">
          {got.state === "loading" && <Note>Getting the files…</Note>}
          {got.state === "failed" && <Note retry={again}>{got.error}</Note>}
          {got.state === "done" &&
            (shown === "recent" ? (
              <RecentTab chatId={chatId} touched={got.data.touched} />
            ) : (
              <FolderTab
                chatId={chatId}
                roots={got.data.roots}
                dir={here?.dir}
              />
            ))}
        </div>
      </div>
    </>
  )
}

type Scope = "all" | "chat"

function SearchSidebar({ chatId }: { chatId: string }) {
  const [query, setQuery] = React.useState("")
  const [picked, setPicked] = React.useState<Scope>("all")
  const scope: Scope = chatId ? picked : "all"
  const found = useServerSearch(scope === "chat" ? chatId : undefined)
  const title = useHub((s) => {
    const chat = s.sessions.find((x) => x.id === chatId)
    return chat ? shownTitle(chat, metaOf(chat, s.chatMeta)) : ""
  })
  const run = () => {
    if (searchable(query)) found.run(query)
  }
  return (
    <>
      <Head title="Search" />
      <div className="flex shrink-0 flex-col gap-2 px-3 pt-3 pb-2">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault()
            run()
          }}
        >
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="text"
              inputMode="search"
              enterKeyHint="search"
              value={query}
              placeholder="Search inside the chats"
              aria-label="Search inside the chats"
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
        </form>
        <Tabs
          value={scope}
          onValueChange={(v) => {
            setPicked(v as Scope)
            found.clear()
          }}
        >
          <TabsList className="w-full">
            <TabsTrigger value="all">Every chat</TabsTrigger>
            <TabsTrigger value="chat" disabled={!chatId}>
              This chat
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <p className="text-xs text-muted-foreground">
          {!chatId
            ? "No chat open, so this looks through every chat."
            : scope === "chat"
              ? "Looking in " + (title || "this chat") + "."
              : "Press Enter to look through every chat. A result opens its chat."}
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <SearchHits
          search={found}
          open={scope === "all"}
          className="px-3 pb-4"
        />
        {found.state === "idle" && searchable(query) && (
          <div className="px-3">
            <Button
              variant="outline"
              className="w-full justify-start"
              onClick={run}
            >
              <SearchIcon data-icon="inline-start" />
              <span className="truncate">Search for “{query.trim()}”</span>
            </Button>
          </div>
        )}
      </div>
    </>
  )
}
