import { useConfirm } from "@/components/confirm"
import { toast } from "@/components/ui/toast"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import { clipboardUsable, pcWords, tooLongForClip } from "@/core/pc"
import { useHub } from "@/core/use-hub"

export const useClipboardOn = () => useHub((s) => clipboardUsable(s.pc, s.via))

export function useCopyToPc() {
  const confirm = useConfirm()
  return async (text: string) => {
    if (tooLongForClip(text)) {
      toast.add({
        title: "Too long to copy",
        description: "The PC's clipboard takes 200 KB of text at most.",
        type: "error",
      })
      return false
    }
    if (!(await confirm(confirmations.copyToPc(text)))) return false
    const r = await hub.pc.clipSet(text)
    toast.add(
      r.ok
        ? { title: "Copied to the PC", type: "success" }
        : {
            title: "Couldn't copy to the PC",
            description: pcWords(r.error, "clipboard"),
            type: "error",
          }
    )
    return r.ok
  }
}
