export type Recognizer = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start(): void
  stop(): void
  abort(): void
  onresult: ((e: RecognitionEvent) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
export type RecognitionEvent = {
  resultIndex: number
  results: ArrayLike<{
    isFinal: boolean
    0: { transcript: string }
    length: number
  }>
}
export type RecognizerClass = new () => Recognizer

export function recognizerClassOf(g: object): RecognizerClass | null {
  const w = g as {
    SpeechRecognition?: unknown
    webkitSpeechRecognition?: unknown
  }
  const c = w.SpeechRecognition ?? w.webkitSpeechRecognition
  return typeof c === "function" ? (c as RecognizerClass) : null
}

export function dictationError(code: string) {
  if (code === "not-allowed" || code === "service-not-allowed")
    return "The microphone is blocked. Allow it for this app in the browser's site settings."
  if (code === "no-speech")
    return "I didn't hear anything. Tap the microphone and try again."
  if (code === "audio-capture") return "No microphone was found on this device."
  if (code === "network")
    return "Speech to text needs the internet and couldn't reach it."
  if (code === "aborted") return ""
  return "Speech to text stopped (" + code + ")."
}

export type DictationEvents = {
  onInterim(text: string): void
  onFinal(text: string): void
  onEnd(): void
  onError(message: string): void
}

export type Dictation = {
  start(): void
  stop(): void
  abort(): void
  listening: () => boolean
}

const FINAL_ERRORS = [
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
  "network",
]

export function createDictation(
  Class: RecognizerClass,
  lang: string | (() => string),
  events: DictationEvents,
  opts: { silenceMs?: number; now?: () => number } = {}
): Dictation {
  const silenceMs = opts.silenceMs ?? 60_000
  const now = opts.now ?? Date.now
  let rec: Recognizer | null = null
  let wanted = false
  let lastHeard = 0
  let fatal = false
  const finish = () => {
    rec = null
    wanted = false
    events.onInterim("")
    events.onEnd()
  }
  const begin = (): boolean => {
    const r = new Class()
    r.lang = typeof lang === "function" ? lang() : lang
    r.interimResults = true
    r.continuous = false
    r.onresult = (e) => {
      lastHeard = now()
      let interim = ""
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const part = e.results[i]
        const text = part[0]?.transcript ?? ""
        if (part.isFinal) events.onFinal(text.trim())
        else interim += text
      }
      events.onInterim(interim.trim())
    }
    r.onerror = (e) => {
      if (FINAL_ERRORS.includes(e.error)) fatal = true
      const text = dictationError(e.error)
      if (text) events.onError(text)
    }
    r.onend = () => {
      events.onInterim("")
      if (wanted && !fatal && now() - lastHeard < silenceMs) {
        if (begin()) return
        return finish()
      }
      finish()
    }
    rec = r
    try {
      r.start()
      return true
    } catch {
      return false
    }
  }
  return {
    listening: () => rec !== null,
    start() {
      if (rec) return
      wanted = true
      fatal = false
      lastHeard = now()
      if (!begin()) {
        events.onError("Speech to text couldn't start. Try once more.")
        finish()
      }
    },
    stop() {
      wanted = false
      rec?.stop()
    },
    abort() {
      const r = rec
      if (!r) return
      rec = null
      wanted = false
      r.onresult = r.onerror = r.onend = null
      try {
        r.abort()
      } catch {
      }
    },
  }
}

export function addSpoken(text: string, said: string) {
  const add = said.trim()
  if (!add) return text
  if (!text || /\s$/.test(text)) return text + add
  return text + " " + add
}

export function addPrompt(text: string, prompt: string) {
  if (!text.trim()) return prompt
  return text.replace(/\s+$/, "") + "\n\n" + prompt
}

export function speakable(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, " (code skipped) ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*\|?[-: |]{3,}\|?\s*$/gm, "")
    .replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
    .replace(/\|/g, ", ")
    .replace(/\s+/g, " ")
    .trim()
}

export function speechChunks(text: string, max = 220) {
  const out: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const window = rest.slice(0, max)
    let cut = Math.max(
      window.lastIndexOf(". "),
      window.lastIndexOf("? "),
      window.lastIndexOf("! "),
      window.lastIndexOf("\n")
    )
    if (cut < max / 3) cut = window.lastIndexOf(" ")
    if (cut < 1) cut = max - 1
    out.push(rest.slice(0, cut + 1).trim())
    rest = rest.slice(cut + 1).trim()
  }
  if (rest) out.push(rest)
  return out
}

export type Speaker = {
  speak(u: never): void
  cancel(): void
}
type Utterance = {
  lang: string
  onend: (() => void) | null
  onerror: (() => void) | null
}
export type UtteranceClass = new (text: string) => Utterance

export class Reader {
  private id: string | null = null
  private listeners = new Set<() => void>()
  private run = 0
  private speaker: Speaker
  private Utterance: UtteranceClass
  private lang: string | (() => string)
  constructor(
    speaker: Speaker,
    Utterance: UtteranceClass,
    lang: string | (() => string)
  ) {
    this.speaker = speaker
    this.Utterance = Utterance
    this.lang = lang
  }

  getSpeaking = () => this.id
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }

  toggle(id: string, markdown: string) {
    if (this.id === id) return this.stop()
    this.speaker.cancel()
    const pieces = speechChunks(speakable(markdown))
    if (!pieces.length) return this.stop()
    const run = ++this.run
    this.set(id)
    pieces.forEach((piece, i) => {
      const u = new this.Utterance(piece)
      u.lang = typeof this.lang === "function" ? this.lang() : this.lang
      u.onend = () => {
        if (run === this.run && i === pieces.length - 1) this.set(null)
      }
      u.onerror = () => {
        if (run === this.run) this.set(null)
      }
      this.speaker.speak(u as never)
    })
  }

  stop() {
    this.run++
    this.speaker.cancel()
    this.set(null)
  }

  private set(id: string | null) {
    this.id = id
    for (const l of this.listeners) l()
  }
}
