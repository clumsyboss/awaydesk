import * as React from "react"
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ClockIcon,
  DownloadIcon,
  EllipsisVerticalIcon,
  FileOutputIcon,
  FolderIcon,
  ListTodoIcon,
  PencilIcon,
  PinIcon,
  PrinterIcon,
  SearchIcon,
  Share2Icon,
  StarIcon,
  TerminalIcon,
} from "lucide-react"

import { PinSheet } from "@/components/chat/pin-menu"
import { useConfirm } from "@/components/confirm"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { cleanLabel, metaKeyOf, shownTitle } from "@/core/chat-meta"
import { confirmations } from "@/core/confirmations"
import { canShareFile, SHARE_TYPE, shareName } from "@/core/export"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { canPinChat } from "@/core/pinning"
import { canSchedule } from "@/core/schedules"
import { sendLater } from "@/core/send-later"
import { fetchSignedIn } from "@/core/sign-in-copy"
import type { ExportedChat, Session } from "@/core/types"
import { useHub } from "@/core/use-hub"

type Busy = "download" | "share" | "print" | null

async function fetchExport(file: ExportedChat) {
  const res = await fetchSignedIn(fetch, "/export/" + encodeURIComponent(file.id))
  if (!res.ok) throw new Error("The PC couldn't give the file.")
  return res
}

function download(id: string, name: string) {
  const a = document.createElement("a")
  a.href = "/export/" + encodeURIComponent(id)
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
}

export function ChatMenu({
  session,
  onPrint,
  onSearch,
}: {
  session: Session
  onPrint: (markdown: string | null) => void
  onSearch: () => void
}) {
  const confirm = useConfirm()
  const key = metaKeyOf(session)
  const meta = useHub((s) => (key ? s.chatMeta[key] : undefined))
  const connected = useHub((s) => s.connected)
  const [open, setOpen] = React.useState(false)
  const [pinning, setPinning] = React.useState(false)
  const [renaming, setRenaming] = React.useState(false)
  const [label, setLabel] = React.useState("")
  const [busy, setBusy] = React.useState<Busy>(null)
  const [waiting, setWaiting] = React.useState<File | null>(null)
  const canShare = React.useMemo(
    () =>
      canShareFile(
        navigator,
        typeof File === "function"
          ? new File(["x"], "x.txt", { type: SHARE_TYPE })
          : null
      ),
    []
  )

  const fail = (e: unknown) =>
    toast.add({
      title: "Couldn't do that",
      description: e instanceof Error ? e.message : String(e),
      type: "error",
    })
  const change = (c: Parameters<typeof hub.setChatMeta>[1]) =>
    key ? hub.setChatMeta(key, c).catch(fail) : Promise.resolve()

  const close = () => {
    setOpen(false)
    setRenaming(false)
    setWaiting(null)
  }

  const shareFile = async (file: File) => {
    try {
      await navigator.share({ files: [file], title: shownTitle(session, meta) })
      close()
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return
      if (e instanceof DOMException && e.name === "NotAllowedError") {
        setWaiting(file)
        return
      }
      fail(e)
    }
  }

  const printChat = async () => {
    setBusy("print")
    let markdown: string | null
    try {
      const file = await hub.exportChat(session.id)
      markdown = await (await fetchExport(file)).text()
    } catch {
      markdown = null
    }
    setBusy(null)
    close()
    onPrint(markdown)
  }

  const saveLabel = async () => {
    await change({ label: cleanLabel(label) })
    close()
  }
  const archive = async () => {
    if (meta?.archived) return change({ archived: false })
    if (!(await confirm(confirmations.archive(shownTitle(session, meta))))) return
    await change({ archived: true })
  }

  const exportMd = async (how: "download" | "share") => {
    setBusy(how)
    try {
      const file = await hub.exportChat(session.id)
      if (file.cut)
        toast.add({
          title: "The copy was cut short",
          description:
            "This chat is very long, so the file stops at 20 MB. The most recent part may be missing.",
          type: "error",
        })
      if (how === "download") {
        download(file.id, file.name)
        close()
      } else {
        const blob = await (await fetchExport(file)).blob()
        await shareFile(
          new File([blob], shareName(file.name), { type: SHARE_TYPE })
        )
      }
    } catch (e) {
      fail(e)
    } finally {
      setBusy(null)
    }
  }

  const row = "h-12 w-full justify-start gap-3 px-3 text-base"
  const id = session.id
  const schedulable = canSchedule(session)
  const rename = () => {
    setLabel(meta?.label ?? "")
    setRenaming(true)
    setOpen(true)
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon" aria-label="Chat menu">
              <EllipsisVerticalIcon />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuItem
            onClick={() =>
              navigation.openOverlay({ name: "browse", chatId: id, tab: "recent" })
            }
          >
            <FolderIcon />
            Files
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => navigation.go({ name: "scripts", chatId: id })}
          >
            <TerminalIcon />
            Run on PC
          </DropdownMenuItem>
          {canPinChat(session) && (
            <DropdownMenuItem onClick={() => setPinning(true)}>
              <PinIcon className={session.pinned ? "fill-current" : ""} />
              Pin to account…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={onSearch}>
            <SearchIcon />
            Search in this chat
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {schedulable && (
            <DropdownMenuItem onClick={() => sendLater.ask(id)}>
              <ClockIcon />
              Send later
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onClick={() => navigation.go({ name: "scheduled", chatId: id })}
          >
            <ListTodoIcon />
            Scheduled messages
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!key || !connected} onClick={rename}>
            <PencilIcon />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!key || !connected}
            onClick={() => void change({ favourite: !meta?.favourite })}
          >
            <StarIcon
              className={meta?.favourite ? "fill-amber-400 text-amber-500" : ""}
            />
            {meta?.favourite ? "Remove from favourites" : "Add to favourites"}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!key || !connected}
            onClick={() => void archive()}
          >
            {meta?.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
            {meta?.archived ? "Bring back from archive" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              setRenaming(false)
              setOpen(true)
            }}
          >
            <FileOutputIcon />
            Export
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PinSheet session={session} open={pinning} onOpenChange={setPinning} />
      <Sheet open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))]">
          <SheetHeader>
            <SheetTitle>{renaming ? "Rename chat" : "Export this chat"}</SheetTitle>
            <SheetDescription className="truncate">
              {shownTitle(session, meta)}
            </SheetDescription>
          </SheetHeader>
          {renaming ? (
            <form
              className="flex flex-col gap-3 px-4"
              onSubmit={(e) => {
                e.preventDefault()
                void saveLabel()
              }}
            >
              <Input
                autoFocus
                value={label}
                maxLength={120}
                placeholder={session.title || "New chat"}
                aria-label="Name for this chat"
                className="h-11 text-base"
                onChange={(e) => setLabel(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Only you see this name, here on your devices. Claude's own
                title and the chat itself are not changed. Leave it empty to go
                back to Claude's title.
              </p>
              <div className="flex gap-2">
                <Button type="submit" className="h-11 flex-1">
                  Save
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => setRenaming(false)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-0.5 px-2">
              <Button
                variant="ghost"
                className={row}
                disabled={!connected || busy !== null}
                onClick={() => exportMd("download")}
              >
                {busy === "download" ? <Spinner /> : <DownloadIcon />}
                Download as Markdown
              </Button>
              {canShare &&
                (waiting ? (
                  <Button
                    className="h-12 w-full gap-3 px-3 text-base"
                    onClick={() => void shareFile(waiting)}
                  >
                    <Share2Icon /> Share now
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    className={row}
                    disabled={!connected || busy !== null}
                    onClick={() => exportMd("share")}
                  >
                    {busy === "share" ? <Spinner /> : <Share2Icon />}
                    Share
                  </Button>
                ))}
              {waiting && (
                <p className="px-3 pb-1 text-xs text-muted-foreground">
                  The copy is ready. The phone asks for one more tap before it
                  opens the share window.
                </p>
              )}
              <Button
                variant="ghost"
                className={row}
                disabled={busy !== null}
                onClick={() => void printChat()}
              >
                {busy === "print" ? <Spinner /> : <PrinterIcon />}
                Print or save as PDF
              </Button>
              <p className="px-3 pt-1 text-xs text-muted-foreground">
                The file and the printout include the folder and the account
                name.
              </p>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  )
}
