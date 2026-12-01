import * as React from "react"

import {
  addSpoken,
  createDictation,
  recognizerClassOf,
  type Dictation,
} from "@/core/voice"
import { voiceLanguage } from "@/core/voice-language"

export function useDictation(text: string, setText: (t: string) => void) {
  const Class = React.useMemo(() => recognizerClassOf(globalThis), [])
  const store = voiceLanguage()
  const language = React.useSyncExternalStore(store.subscribe, store.get).short
  const [listening, setListening] = React.useState(false)
  const [interim, setInterim] = React.useState("")
  const [note, setNote] = React.useState("")
  const latest = React.useRef({ text, setText })
  React.useEffect(() => {
    latest.current = { text, setText }
  })
  const one = React.useRef<Dictation | null>(null)

  const toggle = React.useCallback(() => {
    setNote("")
    if (!Class) {
      setNote(
        "Speech to text isn't available in this browser. On Android, use Chrome, or tap the microphone on your keyboard."
      )
      return
    }
    if (!one.current)
      one.current = createDictation(Class, () => voiceLanguage().get().tag, {
        onInterim: setInterim,
        onFinal: (said) => {
          const next = addSpoken(latest.current.text, said)
          latest.current.text = next
          latest.current.setText(next)
        },
        onEnd: () => setListening(false),
        onError: setNote,
      })
    if (one.current.listening()) one.current.stop()
    else {
      setListening(true)
      one.current.start()
    }
  }, [Class])

  React.useEffect(() => () => one.current?.abort(), [])

  return { supported: !!Class, listening, interim, note, language, toggle }
}
