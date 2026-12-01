import { Screen, ScreenHeader } from "@/components/screen"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { folderName } from "@/core/format"
import { ownRoots } from "@/core/files"
import { hub } from "@/core/hub"
import { navigation, type BrowseTab } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { ChangesTab } from "./changes-tab"
import { Note } from "./file-row"
import { FolderTab } from "./folder-tab"
import { RecentTab } from "./recent-tab"
import { useAsk } from "./use-reply"

export function BrowseScreen({
  chatId,
  tab,
  dir,
}: {
  chatId: string
  tab: BrowseTab
  dir?: string
}) {
  const cwd = useHub((s) => s.sessions.find((x) => x.id === chatId)?.cwd)
  const [got, again] = useAsk(() => hub.files.roots(chatId), chatId)
  const own = got.state === "done" ? ownRoots(got.data.roots) : null
  const noFolder = !!own && !own.length
  const shown: BrowseTab = noFolder ? "recent" : tab
  return (
    <Screen>
      <ScreenHeader
        title="Files"
        subtitle={cwd ? folderName(cwd) : undefined}
        back
      />
      <Tabs
        value={shown}
        onValueChange={(t) =>
          navigation.openOverlay({ name: "browse", chatId, tab: t as BrowseTab })
        }
        className="min-h-0 flex-1 gap-0"
      >
        <div className="mx-auto w-full max-w-2xl shrink-0 px-3 pt-3 pb-2">
          {noFolder ? (
            <p className="text-sm text-muted-foreground">
              This chat works in a folder the phone can&apos;t browse, so there
              is no Folder tab. The files Claude touched are listed here.
            </p>
          ) : (
            <TabsList>
              <TabsTrigger value="recent">Recent</TabsTrigger>
              <TabsTrigger value="folder">Folder</TabsTrigger>
              <TabsTrigger value="changes">Changes</TabsTrigger>
            </TabsList>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-2xl px-3 pt-1 pb-6">
            {got.state === "loading" && <Note>Getting the files…</Note>}
            {got.state === "failed" && <Note retry={again}>{got.error}</Note>}
            {got.state === "done" && (
              <>
                <TabsContent value="recent">
                  <RecentTab chatId={chatId} touched={got.data.touched} />
                </TabsContent>
                <TabsContent value="folder">
                  <FolderTab chatId={chatId} roots={got.data.roots} dir={dir} />
                </TabsContent>
                <TabsContent value="changes">
                  <ChangesTab chatId={chatId} roots={own ?? []} />
                </TabsContent>
              </>
            )}
          </div>
        </div>
      </Tabs>
    </Screen>
  )
}
