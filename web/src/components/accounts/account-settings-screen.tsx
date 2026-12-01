import * as React from "react"
import { CheckIcon, TriangleAlertIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Screen, ScreenBody, ScreenHeader, Section } from "@/components/screen"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { canStartSession } from "@/core/accounts"
import { confirmations } from "@/core/confirmations"
import { folderName } from "@/core/format"
import { hub } from "@/core/hub"
import type { AccountSetting, AccountView } from "@/core/types"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"
import { StartSessionButton } from "./account-actions"
import { COLORS } from "./account-avatar"
import { AccountLogins } from "./account-logins"

const COLOR_NAMES = Object.keys(COLORS)

const TOGGLES: {
  key: "remote" | "artifacts" | "keepAlive"
  label: string
  description: string
}[] = [
  {
    key: "remote",
    label: "Remote Control",
    description: "Its chats can be reached from claude.ai and the Claude app.",
  },
  {
    key: "artifacts",
    label: "Artifacts",
    description:
      "Claude can make artifacts in its chats, where Anthropic offers them.",
  },
  {
    key: "keepAlive",
    label: "Keep alive",
    description:
      "Its next 5-hour window starts as soon as one ends. Runs while VS Code is open on the PC.",
  },
]

export function AccountSettingsScreen({ account: name }: { account: string }) {
  const account = useHub((s) =>
    s.overview?.accounts.find((a) => a.name === name)
  )
  const overview = useHub((s) => s.overview)

  if (!account || !overview)
    return (
      <Screen>
        <ScreenHeader title="Account" back />
        <ScreenBody>
          <p className="text-sm text-muted-foreground">
            {overview ? "There's no saved account by that name." : "Loading…"}
          </p>
        </ScreenBody>
      </Screen>
    )

  return (
    <Screen>
      <ScreenHeader
        title={account.label}
        subtitle={account.email ?? undefined}
        back
      />
      <ScreenBody className="gap-5">
        {account.needsLogin && (
          <Alert variant="destructive">
            <TriangleAlertIcon />
            <AlertTitle>This account’s main login has ended</AlertTitle>
            <AlertDescription>
              {overview.canSignIn
                ? "Sign it in again below."
                : "Sign in again from the Switcher in VS Code."}
            </AlertDescription>
          </Alert>
        )}
        {overview.canAct && canStartSession(account) && (
          <Section title="Session">
            <div className="flex flex-col items-start gap-2 rounded-xl border bg-card p-4">
              <StartSessionButton account={account} />
              <p className="text-xs text-muted-foreground">
                Opens its 5-hour window now, so it starts counting down.
              </p>
            </div>
          </Section>
        )}
        {(account.logins || account.pins.length > 0) && (
          <Section title="Logins">
            <div className="rounded-xl border bg-card p-4">
              <AccountLogins
                account={account}
                canSignIn={!!overview.canSignIn}
              />
              {!account.pinned && account.pins.length > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Pinned: {account.pins.map(folderName).join(", ")}
                </p>
              )}
            </div>
          </Section>
        )}
        {overview.canAct ? (
          <>
            <NameAndColour account={account} />
            <Toggles
              account={account}
              canSetPreferences={overview.canSetPreferences}
            />
          </>
        ) : (
          <p className="px-1 text-xs text-muted-foreground">
            Changing its name, colour and switches from here needs the latest
            Switcher installed in VS Code.
          </p>
        )}
        <p className="px-1 text-xs text-muted-foreground">
          {overview.canSignIn ? "Pins" : "Signing in again, pins"} and forgetting
          this account are at the PC, in the Switcher.
        </p>
      </ScreenBody>
    </Screen>
  )
}

function useChange(account: AccountView) {
  const confirm = useConfirm()
  return async (setting: AccountSetting) => {
    if (await confirm(confirmations.accountSetting(account.label, setting)))
      hub.setAccountSetting(account.name, setting)
  }
}

function NameAndColour({ account: a }: { account: AccountView }) {
  const change = useChange(a)
  const busy = useHub((s) => s.accountBusy)
  const [label, setLabel] = React.useState(a.label)
  const next = label.trim()
  const canRename = !!next && next.length <= 40 && next !== a.label && !busy

  return (
    <Section title="Name and colour">
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (canRename) void change({ key: "label", value: next })
          }}
        >
          <Input
            value={label}
            maxLength={40}
            aria-label="Name"
            onChange={(e) => setLabel(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={!canRename}>
            Rename
          </Button>
        </form>
        <div
          className="flex flex-wrap gap-2"
          role="radiogroup"
          aria-label="Colour"
        >
          {[null, ...COLOR_NAMES].map((c) => (
            <button
              key={c ?? "plain"}
              type="button"
              role="radio"
              aria-checked={a.color === c}
              aria-label={c ?? "plain"}
              disabled={!!busy}
              onClick={() =>
                a.color !== c && change({ key: "color", value: c })
              }
              className={cn(
                "flex size-8 items-center justify-center rounded-full border outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
                c ? COLORS[c] : "bg-muted text-muted-foreground"
              )}
            >
              {a.color === c && <CheckIcon className="size-4" />}
            </button>
          ))}
        </div>
      </div>
    </Section>
  )
}

function Toggles({
  account: a,
  canSetPreferences,
}: {
  account: AccountView
  canSetPreferences: boolean
}) {
  const change = useChange(a)
  const busy = useHub((s) => s.accountBusy)
  const connected = useHub((s) => s.connected)

  return (
    <Section title="Settings">
      <div className="rounded-xl border bg-card p-4">
        <FieldGroup className="gap-4">
          {TOGGLES.filter(
            (t) => t.key !== "keepAlive" || !a.noSession
          ).map((t, i) => {
            const locked = t.key !== "keepAlive" && !canSetPreferences
            return (
              <React.Fragment key={t.key}>
                {i > 0 && <FieldSeparator />}
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor={"acct-" + t.key}>{t.label}</FieldLabel>
                    <FieldDescription>
                      {locked
                        ? "Needs the latest Switcher installed in VS Code to change from here."
                        : t.description}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id={"acct-" + t.key}
                    checked={a[t.key]}
                    disabled={locked || !!busy || !connected}
                    onCheckedChange={(on) => change({ key: t.key, value: on })}
                  />
                </Field>
              </React.Fragment>
            )
          })}
        </FieldGroup>
      </div>
    </Section>
  )
}
