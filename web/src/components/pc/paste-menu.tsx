import * as React from "react"
import { ClipboardPasteIcon, PlusIcon } from "lucide-react"

import { InputGroupButton } from "@/components/ui/input-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { toast } from "@/components/ui/toast"
import { hub } from "@/core/hub"
import { clipboardUsable, clipUrl, pcWords } from "@/core/pc"
import { fetchSignedIn } from "@/core/sign-in-copy"

export function PasteMenu({
  onText,
  onImage,
}: {
  onText: (text: string) => void
  onImage: (file: File) => void
}) {
  const [busy, setBusy] = React.useState(false)

  const paste = async () => {
    if (!clipboardUsable(hub.getState().pc, hub.getState().via))
      return void toast.add({
        title: "Clipboard is turned off",
        description: "Turn it on in Settings, under This PC.",
        type: "error",
      })
    setBusy(true)
    const r = await hub.pc.clipGet()
    try {
      if (!r.ok)
        return void toast.add({
          title: "Couldn't paste from the PC",
          description: pcWords(r.error, "clipboard"),
          type: "error",
        })
      if (r.kind === "text") {
        onText(r.text)
        if (r.cut)
          toast.add({
            title: "Only the start was pasted",
            description: "The text on the PC is longer than 1 MB.",
            type: "info",
          })
      } else if (r.kind === "image") {
        const res = await fetchSignedIn(fetch, clipUrl(r.id), { cache: "no-store" })
        if (!res.ok) throw new Error("The picture is gone.")
        const blob = await res.blob()
        onImage(
          new File([blob], "from-the-pc.png", { type: blob.type || "image/png" })
        )
      } else
        toast.add({
          title: "Nothing on the PC's clipboard",
          description: "Copy something on the PC first.",
          type: "info",
        })
    } catch (e) {
      toast.add({
        title: "Couldn't paste from the PC",
        description: e instanceof Error ? e.message : undefined,
        type: "error",
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <InputGroupButton size="icon-sm" aria-label="More for this message" disabled={busy}>
            <PlusIcon />
          </InputGroupButton>
        }
      />
      <DropdownMenuContent align="start" side="top" className="min-w-48">
        <DropdownMenuItem onClick={() => void paste()}>
          <ClipboardPasteIcon />
          Paste from PC
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
