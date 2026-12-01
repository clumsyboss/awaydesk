import * as React from "react"
import {
  HourglassIcon,
  SettingsIcon,
  UserRoundXIcon,
  UsersIcon,
} from "lucide-react"

import { Screen, ScreenBody, ScreenHeader } from "@/components/screen"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { navigation } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { AccountCard } from "./account-card"

function WaitingBanner() {
  const count = useHub((s) => s.waiting?.length ?? 0)
  if (!count) return null
  return (
    <Alert>
      <HourglassIcon />
      <AlertTitle>
        {count === 1 ? "1 chat is" : `${count} chats are`} waiting for a limit to
        reset
      </AlertTitle>
      <AlertDescription>
        <Button
          variant="outline"
          size="sm"
          className="mt-1"
          onClick={() => navigation.go({ name: "waiting" })}
        >
          See waiting chats
        </Button>
      </AlertDescription>
    </Alert>
  )
}

export function AccountsScreen({ account }: { account?: string }) {
  const overview = useHub((s) => s.overview)
  const accounts = overview?.accounts ?? []
  const live = accounts.find((a) => a.live)
  const shown = !!overview && accounts.some((a) => a.name === account)

  React.useEffect(() => {
    if (shown && account)
      document
        .getElementById("account-" + account)
        ?.scrollIntoView({ block: "start" })
  }, [shown, account])

  return (
    <Screen>
      <ScreenHeader
        title="Accounts"
        subtitle={live ? `Live: ${live.label}` : undefined}
        back
        actions={
          overview?.canAct && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Settings for every account"
              onClick={() => navigation.go({ name: "accountsSettings" })}
            >
              <SettingsIcon />
            </Button>
          )
        }
      />
      <ScreenBody className="gap-3">
        {overview && !overview.liveSaved && (
          <Alert>
            <UserRoundXIcon />
            <AlertTitle>The live login isn't saved in the Switcher</AlertTitle>
            <AlertDescription>
              Claude Code on the PC is signed in as{" "}
              {overview.liveEmail ?? "an account"} that the Switcher doesn't
              keep. Save it from the Switcher in VS Code to see it here.
            </AlertDescription>
          </Alert>
        )}
        <WaitingBanner />
        {accounts.map((a) => (
          <AccountCard
            key={a.name}
            account={a}
            canAct={!!overview?.canAct}
            canSignIn={!!overview?.canSignIn}
            highlight={a.name === account}
          />
        ))}
        {overview && accounts.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <UsersIcon />
              </EmptyMedia>
              <EmptyTitle>No saved accounts</EmptyTitle>
              <EmptyDescription>
                Accounts saved in Switcher for Claude Code, in VS Code, show
                here with their limits.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        <p className="px-1 text-xs text-muted-foreground">
          Read from the Switcher on the PC. Figures update when an account is
          used, and when the Switcher checks them, every few minutes.
          {overview &&
            !overview.canAct &&
            " Switching and starting sessions from here need the latest Switcher installed in VS Code."}
        </p>
      </ScreenBody>
    </Screen>
  )
}
