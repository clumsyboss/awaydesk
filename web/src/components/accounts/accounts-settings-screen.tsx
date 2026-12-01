import { RefreshCwIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Screen, ScreenBody, ScreenHeader, Section } from "@/components/screen"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import {
  AUTO_MODES,
  AUTO_PICKS,
  EARLY_MODES,
  EARLY_SHARES,
  autoContinuePatch,
  autoContinueText,
} from "@/core/accounts"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import type { AutoContinue } from "@/core/types"
import { useHub } from "@/core/use-hub"

export function AccountsSettingsScreen() {
  const overview = useHub((s) => s.overview)
  return (
    <Screen>
      <ScreenHeader
        title="Account settings"
        subtitle="For every account"
        back
      />
      <ScreenBody className="gap-5">
        {overview ? (
          <>
            <AtALimit
              current={overview.autoContinue}
              labels={overview.accounts}
            />
            <Usage />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Loading…</p>
        )}
      </ScreenBody>
    </Screen>
  )
}

function AtALimit({
  current: a,
  labels,
}: {
  current: AutoContinue
  labels: { name: string; label: string }[]
}) {
  const confirm = useConfirm()
  const busy = useHub((s) => s.accountBusy)
  const connected = useHub((s) => s.connected)
  const disabled = !!busy || !connected
  const modes = a.early ? EARLY_MODES : AUTO_MODES
  const labelOf = (n: string) => labels.find((x) => x.name === n)?.label ?? n

  const change = async (
    c: Partial<Pick<AutoContinue, "mode" | "pick" | "early">>
  ) => {
    const { patch, next } = autoContinuePatch(a, c)
    if (await confirm(confirmations.autoContinue(autoContinueText(next))))
      hub.setAutoContinue(patch)
  }

  return (
    <Section title="When a chat hits its limit">
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-4">
        <p className="text-sm">{autoContinueText(a)}</p>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="ac-when">When a chat</FieldLabel>
            <NativeSelect
              id="ac-when"
              className="w-full"
              value={a.early ? String(a.early) : ""}
              disabled={disabled}
              onChange={(e) =>
                change({
                  early: e.target.value ? Number(e.target.value) : null,
                })
              }
            >
              <NativeSelectOption value="">Hits its limit</NativeSelectOption>
              {[...new Set([...EARLY_SHARES, ...(a.early ? [a.early] : [])])]
                .sort((x, y) => x - y)
                .map((s) => (
                  <NativeSelectOption key={s} value={String(s)}>
                    Reaches {s}% of its limit (switch early)
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="ac-mode">Do this</FieldLabel>
            <NativeSelect
              id="ac-mode"
              className="w-full"
              value={a.mode}
              disabled={disabled}
              onChange={(e) =>
                change({ mode: e.target.value as AutoContinue["mode"] })
              }
            >
              {modes.map((m) => (
                <NativeSelectOption key={m.value} value={m.value}>
                  {m.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>
              {modes.find((m) => m.value === a.mode)?.hint}
            </FieldDescription>
          </Field>
          {a.mode === "switch" && (
            <Field>
              <FieldLabel htmlFor="ac-pick">Using</FieldLabel>
              <NativeSelect
                id="ac-pick"
                className="w-full"
                value={a.pick}
                disabled={disabled}
                onChange={(e) =>
                  change({ pick: e.target.value as AutoContinue["pick"] })
                }
              >
                {AUTO_PICKS.map((p) => (
                  <NativeSelectOption
                    key={p.value}
                    value={p.value}
                    disabled={p.value === "order" && a.order.length === 0}
                  >
                    {p.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>
                {a.order.length
                  ? `Your order: ${a.order.map(labelOf).join(", ")}. Change it on the Switcher's page in VS Code.`
                  : "To use your own order, set it on the Switcher's page in VS Code first."}
              </FieldDescription>
            </Field>
          )}
        </FieldGroup>
      </div>
    </Section>
  )
}

function Usage() {
  const confirm = useConfirm()
  const busy = useHub((s) => s.accountBusy)
  const connected = useHub((s) => s.connected)

  const update = async () => {
    if (await confirm(confirmations.updateUsage())) hub.updateUsage()
  }

  return (
    <Section title="Usage">
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <p className="text-sm text-muted-foreground">
          The Switcher reads every account's figures every few minutes. Read
          them all again now:
        </p>
        <Button
          variant="outline"
          className="self-start"
          disabled={!!busy || !connected}
          onClick={update}
        >
          {busy === "*" ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <RefreshCwIcon data-icon="inline-start" />
          )}
          Update usage
        </Button>
      </div>
    </Section>
  )
}
