import * as React from "react"

import { useConfirm } from "@/components/confirm"
import { Section } from "@/components/screen"
import { toast } from "@/components/ui/toast"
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
import {
  COPY_TO_PC,
  isRunning,
  noAsk,
  PC_TITLES,
  pcOnWhy,
  pcWords,
  setNoAsk,
  type PcKey,
} from "@/core/pc"
import { useHub } from "@/core/use-hub"

const ROWS: { key: PcKey; description: string; label?: string }[] = [
  {
    key: "screen",
    description:
      "Take a picture of the PC's screen from here, to see what's going on. Off until you turn it on.",
  },
  {
    key: "clipboard",
    description:
      "Paste what you copied on the PC into a message, and copy text from a chat to the PC.",
  },
  {
    key: "clipboardPipe",
    label: "Also over Remote access",
    description:
      "Lets a device that comes through Remote access, from anywhere on the internet, use the PC's clipboard too. Off until you turn it on.",
  },
  {
    key: "actions",
    description:
      "Run the scripts in a chat's own project folder (like npm run test) and watch them. Off until you turn it on.",
  },
]

export function ThisPc() {
  const confirm = useConfirm()
  const pc = useHub((s) => s.pc)
  const connected = useHub((s) => s.connected)
  const via = useHub((s) => s.via)
  const [busy, setBusy] = React.useState<PcKey | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [asks, setAsks] = React.useState(!noAsk(COPY_TO_PC))

  const toggle = async (key: PcKey, on: boolean) => {
    setError(null)
    let running: string[] = []
    if (!on && key === "actions") {
      await hub.refreshRuns()
      running = hub
        .getState()
        .runs.filter(isRunning)
        .map((r) => r.runId)
    }
    if (!(await confirm(confirmations.pcAccess(key, on, running.length))))
      return
    const stopThem =
      running.length > 0 &&
      (await confirm(confirmations.stopRunsToo(running.length)))
    setBusy(key)
    const r = await hub.pc.setAccess({ [key]: on })
    if (!r.ok) setError(pcWords(r.error))
    else if (stopThem) {
      const stopped = await Promise.all(running.map((id) => hub.pc.stop(id)))
      if (stopped.some((x) => !x.ok))
        toast.add({
          title: "Some scripts didn't stop",
          description: "Open a script's run screen to stop it there.",
          type: "error",
        })
    }
    setBusy(null)
  }

  const rows = ROWS.filter((r) => r.key !== "clipboardPipe" || pc?.clipboard)

  return (
    <Section title="This PC">
      <div className="rounded-xl border bg-card p-4">
        <FieldGroup className="gap-4">
          {rows.map((row, i) => {
            const on = !!pc?.[row.key]
            const why = pc ? pcOnWhy(on, via) : null
            return (
              <React.Fragment key={row.key}>
                {i > 0 && <FieldSeparator />}
                <Field
                  orientation="horizontal"
                  className={row.key === "clipboardPipe" ? "pl-4" : undefined}
                >
                  <FieldContent>
                    <FieldLabel htmlFor={"pc-" + row.key}>
                      {row.label ?? PC_TITLES[row.key]}
                    </FieldLabel>
                    <FieldDescription>{row.description}</FieldDescription>
                    {why && (
                      <p
                        className="text-xs text-muted-foreground"
                        data-testid={"pc-why-" + row.key}
                      >
                        {why}
                      </p>
                    )}
                  </FieldContent>
                  <Switch
                    id={"pc-" + row.key}
                    checked={on}
                    disabled={!pc || busy !== null || !connected || !!why}
                    onCheckedChange={(next) => toggle(row.key, next)}
                  />
                </Field>
              </React.Fragment>
            )
          })}
          {pc?.clipboard && (
            <>
              <FieldSeparator />
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel htmlFor="pc-ask-copy">
                    Ask before copying to the PC
                  </FieldLabel>
                  <FieldDescription>
                    On this device only. Off once you tick "Don't ask again" on
                    that question.
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="pc-ask-copy"
                  checked={asks}
                  onCheckedChange={(on) => {
                    setNoAsk(COPY_TO_PC, !on)
                    setAsks(on)
                  }}
                />
              </Field>
            </>
          )}
          {error && (
            <Field data-invalid>
              <FieldError>{error}</FieldError>
            </Field>
          )}
        </FieldGroup>
      </div>
    </Section>
  )
}
