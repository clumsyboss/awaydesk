import * as React from "react"
import { KeyboardIcon } from "lucide-react"

import { Section } from "@/components/screen"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { NativeSelect } from "@/components/ui/native-select"
import { useLayout } from "@/components/desk/use-layout"
import { DESK_MIN_WIDTH, type LayoutPref } from "@/core/desk"
import { shortcutsOpen } from "@/core/desk-panel"
import {
  layoutPref,
  setLayoutPref,
  subscribeLayoutPref,
} from "@/core/preferences"

const CHOICES: { value: LayoutPref; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "phone", label: "Phone" },
  { value: "desk", label: "PC" },
]

export function Layout() {
  const pref = React.useSyncExternalStore(subscribeLayoutPref, layoutPref)
  const showing = useLayout()
  return (
    <Section title="Layout">
      <div className="rounded-xl border bg-card p-4">
        <FieldGroup className="gap-4">
          <Field>
            <FieldContent>
              <FieldLabel htmlFor="layout-choice">Layout</FieldLabel>
              <FieldDescription>
                Automatic shows the PC layout (chats beside tabs, with a panel
                and a status line) in a window {DESK_MIN_WIDTH} pixels wide or
                more, and the phone layout below that. Kept on this device.
              </FieldDescription>
            </FieldContent>
            <NativeSelect
              id="layout-choice"
              size="sm"
              className="w-full"
              value={pref}
              onChange={(e) => setLayoutPref(e.target.value as LayoutPref)}
            >
              {CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {showing === "desk" && (
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel>Keyboard shortcuts</FieldLabel>
                <FieldDescription>
                  Keys for the sidebar, the panel, tabs, new chat and the
                  message box.
                </FieldDescription>
              </FieldContent>
              <Button
                variant="outline"
                size="sm"
                onClick={() => shortcutsOpen.set(true)}
              >
                <KeyboardIcon data-icon="inline-start" />
                Show
              </Button>
            </Field>
          )}
        </FieldGroup>
      </div>
    </Section>
  )
}
