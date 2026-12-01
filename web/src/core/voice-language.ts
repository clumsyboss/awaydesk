export type VoiceLanguage = {
  choice: string
  tag: string
  label: string
  short: string
}

export const PHONE = "phone"
export const DEFAULT_LANGUAGE = "en-US"

const LANGUAGES: { tag: string; label: string; short: string }[] = [
  { tag: "en-US", label: "English (United States)", short: "English (US)" },
  { tag: "en-GB", label: "English (UK)", short: "English (UK)" },
  { tag: "en-IN", label: "English (India)", short: "English (India)" },
  { tag: "ar-SA", label: "Arabic", short: "Arabic" },
  { tag: "ur-PK", label: "Urdu", short: "Urdu" },
  { tag: "hi-IN", label: "Hindi", short: "Hindi" },
  { tag: "es-ES", label: "Spanish", short: "Spanish" },
  { tag: "fr-FR", label: "French", short: "French" },
  { tag: "de-DE", label: "German", short: "German" },
]

export function languageChoices(phoneTag: string): VoiceLanguage[] {
  return [
    ...LANGUAGES.map((l) => ({ choice: l.tag, ...l })),
    {
      choice: PHONE,
      tag: phoneTag,
      label: "This device's language (" + phoneTag + ")",
      short: phoneTag,
    },
  ]
}

export function resolveLanguage(
  choice: string | null | undefined,
  phoneTag: string
): VoiceLanguage {
  const all = languageChoices(phoneTag || DEFAULT_LANGUAGE)
  return (
    all.find((l) => l.choice === choice) ??
    all.find((l) => l.choice === DEFAULT_LANGUAGE)!
  )
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">
const KEY = "hub.voiceLanguage"

export function createLanguageStore(
  storage: Storage | null,
  phoneTag: () => string
) {
  const listeners = new Set<() => void>()
  let choice: string | null = null
  try {
    choice = storage?.getItem(KEY) ?? null
  } catch {
  }
  let current = resolveLanguage(choice, phoneTag())
  return {
    get: () => current,
    set(next: string) {
      current = resolveLanguage(next, phoneTag())
      try {
        storage?.setItem(KEY, current.choice)
      } catch {
      }
      for (const l of listeners) l()
    },
    subscribe(l: () => void) {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
  }
}

let shared: ReturnType<typeof createLanguageStore> | undefined
export function voiceLanguage() {
  if (!shared) {
    let storage: Storage | null = null
    try {
      storage = localStorage
    } catch {
    }
    shared = createLanguageStore(storage, () => navigator.language)
  }
  return shared
}
