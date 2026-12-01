import { ChevronRightIcon, UsersIcon } from "lucide-react"

import { Screen, ScreenBody, ScreenHeader, Section } from "@/components/screen"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { navigation } from "@/core/navigation"
import { useHub } from "@/core/use-hub"
import { Devices } from "./devices"
import { Layout } from "./layout"
import { Notifications } from "./notifications"
import { PhoneAccess } from "./phone-access"
import { ThisPc } from "./this-pc"
import { Voice } from "./voice"

export function SettingsScreen() {
  return (
    <Screen>
      <ScreenHeader title="Settings" back />
      <ScreenBody>
        <Devices />
        <PhoneAccess />
        <Notifications />
        <ThisPc />
        <Voice />
        <Layout />
        <AccountsLink />
      </ScreenBody>
    </Screen>
  )
}

function AccountsLink() {
  const canAct = useHub((s) => !!s.overview?.canAct)
  return (
    <Section title="Accounts">
      <Item
        variant="outline"
        className="bg-card"
        render={
          <button
            type="button"
            onClick={() =>
              navigation.go({ name: canAct ? "accountsSettings" : "accounts" })
            }
          />
        }
      >
        <ItemMedia variant="icon">
          <UsersIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Accounts settings</ItemTitle>
          <ItemDescription>
            {canAct
              ? "What happens when a chat hits its limit, usage, and the other settings for every account."
              : "Your Claude accounts. Their settings show once the Switcher on the PC answers."}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <ChevronRightIcon className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
    </Section>
  )
}
