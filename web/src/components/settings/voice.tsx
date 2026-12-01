import * as React from "react"

import { Section } from "@/components/screen"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { NativeSelect } from "@/components/ui/native-select"
import { languageChoices, voiceLanguage } from "@/core/voice-language"

export function Voice() {
  const store = voiceLanguage()
  const language = React.useSyncExternalStore(store.subscribe, store.get)
  return (
    <Section title="Voice">
      <div className="rounded-xl border bg-card p-4">
        <FieldGroup className="gap-4">
          <Field>
            <FieldContent>
              <FieldLabel htmlFor="voice-language">
                Dictation language
              </FieldLabel>
              <FieldDescription>
                The language you speak into the microphone, and the one replies
                are read aloud in. Kept on this device.
              </FieldDescription>
            </FieldContent>
            <NativeSelect
              id="voice-language"
              size="sm"
              className="w-full"
              value={language.choice}
              onChange={(e) => store.set(e.target.value)}
            >
              {languageChoices(navigator.language).map((l) => (
                <option key={l.choice} value={l.choice}>
                  {l.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </FieldGroup>
      </div>
    </Section>
  )
}
