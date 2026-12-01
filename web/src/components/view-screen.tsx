import type { View } from "@/core/navigation"
import { AccountSettingsScreen } from "@/components/accounts/account-settings-screen"
import { AccountsScreen } from "@/components/accounts/accounts-screen"
import { AccountsSettingsScreen } from "@/components/accounts/accounts-settings-screen"
import { AgentScreen } from "@/components/agents/agent-screen"
import { AgentsScreen } from "@/components/agents/agents-screen"
import { AppsScreen } from "@/components/apps/apps-screen"
import { ChatScreen } from "@/components/chat/chat-screen"
import { ChatListScreen } from "@/components/list/chat-list-screen"
import { ScreenGlance } from "@/components/pc/screen-glance"
import { RunScreen } from "@/components/pc/run-screen"
import { ScriptsScreen } from "@/components/pc/scripts-screen"
import { NewChatScreen } from "@/components/new-chat-screen"
import { SettingsScreen } from "@/components/settings/settings-screen"
import { ScheduledScreen } from "@/components/schedule/scheduled-screen"
import { WaitingScreen } from "@/components/waiting/waiting-screen"

export function ViewScreen({ view }: { view: View }) {
  return (
    <>
      {view.name === "list" && <ChatListScreen />}
      {view.name === "chat" && <ChatScreen key={view.id} id={view.id} />}
      {view.name === "new" && <NewChatScreen />}
      {view.name === "settings" && <SettingsScreen />}
      {view.name === "waiting" && <WaitingScreen />}
      {view.name === "scheduled" && <ScheduledScreen chatId={view.chatId} />}
      {view.name === "apps" && <AppsScreen />}
      {view.name === "agents" && <AgentsScreen chatId={view.chatId} />}
      {view.name === "accounts" && <AccountsScreen account={view.account} />}
      {view.name === "accountsSettings" && <AccountsSettingsScreen />}
      {view.name === "accountSettings" && (
        <AccountSettingsScreen key={view.account} account={view.account} />
      )}
      {view.name === "screen" && <ScreenGlance />}
      {view.name === "scripts" && (
        <ScriptsScreen key={view.chatId} chatId={view.chatId} />
      )}
      {view.name === "run" && <RunScreen key={view.runId} runId={view.runId} />}
      {view.name === "agent" && (
        <AgentScreen
          key={view.chatId + view.ref}
          chatId={view.chatId}
          agentRef={view.ref}
        />
      )}
    </>
  )
}
