import * as React from "react"
import { BellRingIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Section } from "@/components/screen"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import { pushUnavailable, type PushPrefs } from "@/core/push"
import { useHub } from "@/core/use-hub"

const CHOICES: { key: keyof PushPrefs; label: string; description: string }[] =
  [
    {
      key: "needsYou",
      label: "When a chat needs you",
      description: "A permission to give, or one of Claude's questions.",
    },
    {
      key: "finished",
      label: "When a chat finishes",
      description: "Claude is done and waiting for you.",
    },
    {
      key: "logins",
      label: "When a login is ending",
      description:
        "An account's main or pinning login: 3 days before, on its last day, and once it has ended.",
    },
    {
      key: "limits",
      label: "Limits and waiting chats",
      description:
        "An account at 90% of a limit or out of it, auto-continue switching account, and a chat that waits for a reset.",
    },
    {
      key: "scheduled",
      label: "Scheduled messages",
      description:
        "A message you left for later was sent, or couldn't be (never the message itself).",
    },
    {
      key: "onlyWhenAway",
      label: "VS Code chats only while I'm away",
      description:
        "At the PC you'd see them anyway. Chats started from a device always count.",
    },
  ]

export function Notifications() {
  const confirm = useConfirm()
  const push = useHub((s) => s.push)
  const connected = useHub((s) => s.connected)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const unavailable = pushUnavailable()

  const toggle = async (on: boolean) => {
    if (!(await confirm(confirmations.notifications(on)))) return
    setBusy(true)
    setError(null)
    try {
      if (on) await hub.enablePush(push.prefs)
      else await hub.disablePush()
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Couldn't change notifications."
      )
    }
    setBusy(false)
  }

  return (
    <Section title="Notifications">
      <div className="rounded-xl border bg-card p-4">
        <FieldGroup className="gap-4">
          <Field orientation="horizontal" data-invalid={!!error || undefined}>
            <FieldContent>
              <FieldLabel htmlFor="push-on">On this device</FieldLabel>
              <FieldDescription>
                {unavailable ??
                  "Pings this device when a chat needs you or finishes, even with the app closed."}
              </FieldDescription>
              {error && <FieldError>{error}</FieldError>}
            </FieldContent>
            <Switch
              id="push-on"
              checked={push.on}
              disabled={busy || !connected || (!!unavailable && !push.on)}
              onCheckedChange={toggle}
            />
          </Field>
          {push.on && (
            <>
              <FieldSeparator />
              {CHOICES.map((c) => (
                <Field key={c.key} orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor={"push-" + c.key}>{c.label}</FieldLabel>
                    <FieldDescription>{c.description}</FieldDescription>
                  </FieldContent>
                  <Switch
                    id={"push-" + c.key}
                    checked={push.prefs[c.key]}
                    disabled={!connected}
                    onCheckedChange={(on) =>
                      hub.setPushPrefs({ ...push.prefs, [c.key]: on })
                    }
                  />
                </Field>
              ))}
              <Button
                variant="outline"
                className="self-start"
                disabled={!connected}
                onClick={() => hub.testPush()}
              >
                <BellRingIcon data-icon="inline-start" />
                Send a test notification
              </Button>
            </>
          )}
        </FieldGroup>
      </div>
    </Section>
  )
}
