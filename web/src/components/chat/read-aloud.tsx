import * as React from "react"
import { SquareIcon, Volume2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { voiceLanguage } from "@/core/voice-language"
import { Reader, type Speaker, type UtteranceClass } from "@/core/voice"

let reader: Reader | null | undefined

function readerOf() {
  if (reader === undefined) {
    const synth = (globalThis as { speechSynthesis?: Speaker }).speechSynthesis
    const Utterance = (
      globalThis as { SpeechSynthesisUtterance?: UtteranceClass }
    ).SpeechSynthesisUtterance
    reader =
      synth && Utterance
        ? new Reader(synth, Utterance, () => voiceLanguage().get().tag)
        : null
    const hush = () => {
      if (document.hidden) reader?.stop()
    }
    document.addEventListener("visibilitychange", hush)
    window.addEventListener("pagehide", () => reader?.stop())
  }
  return reader
}

export const stopReading = () => reader?.stop()

const NEVER = () => () => {}
const NOBODY = () => null

export function ReadAloud({ id, text }: { id: string; text: string }) {
  const r = readerOf()
  const speaking = React.useSyncExternalStore(
    r ? r.subscribe : NEVER,
    r ? r.getSpeaking : NOBODY
  )
  const on = speaking === id
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={on ? "Stop reading aloud" : "Read aloud"}
      title={on ? "Stop reading aloud" : "Read aloud"}
      onClick={() => {
        if (!r)
          toast.add({
            title: "Reading aloud isn't available here",
            description:
              "This device or browser has no built-in voice. On Android, Chrome has one.",
            type: "error",
          })
        else r.toggle(id, text)
      }}
    >
      {on ? <SquareIcon /> : <Volume2Icon />}
    </Button>
  )
}
