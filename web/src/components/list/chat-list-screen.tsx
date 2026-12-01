import { PlusIcon, UsersIcon } from "lucide-react"

import { AgentsButton } from "@/components/agents/agents-button"
import { ScheduledButton } from "@/components/schedule/scheduled-button"
import { WaitingButton } from "@/components/waiting/waiting-button"
import { useConfirm } from "@/components/confirm"
import { Screen, ScreenBody, ScreenHeader } from "@/components/screen"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { ChatList, useChatList } from "./chat-list"
import { ListMenu } from "./list-menu"

export function ChatListScreen() {
  const list = useChatList()
  const { archived } = list.view

  return (
    <Screen>
      <ScreenHeader
        title="Awaydesk"
        actions={
          <>
            <ScheduledButton />
            <WaitingButton />
            <AgentsButton />
            <Button
              variant="ghost"
              size="icon"
              aria-label="Accounts"
              onClick={() => navigation.go({ name: "accounts" })}
            >
              <UsersIcon />
            </Button>
            <ListMenu
              archived={archived.length}
              onArchived={list.showArchived}
            />
          </>
        }
      />
      <ScreenBody className="pb-24">
        <AwaySwitch />
        <ChatList list={list} />
      </ScreenBody>
      <Button
        size="lg"
        className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] h-12 rounded-full px-5 shadow-lg"
        onClick={() => navigation.go({ name: "new" })}
      >
        <PlusIcon data-icon="inline-start" />
        New chat
      </Button>
    </Screen>
  )
}

export function AwaySwitch() {
  const away = useHub((s) => s.away)
  const connected = useHub((s) => s.connected)
  const confirm = useConfirm()

  const toggle = async (on: boolean) => {
    if (await confirm(confirmations.away(on))) hub.setAway(on)
  }

  return (
    <label className="flex cursor-pointer items-center gap-3 rounded-xl border bg-card px-4 py-3 has-data-checked:border-primary/40 has-data-checked:bg-muted/60">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">I'm away</span>
        <span className="text-xs text-muted-foreground">
          {away
            ? "Claude's questions come here instead of VS Code."
            : "Claude's questions show in VS Code. Turn on to answer them here."}
        </span>
      </span>
      <Switch checked={away} disabled={!connected} onCheckedChange={toggle} />
    </label>
  )
}
