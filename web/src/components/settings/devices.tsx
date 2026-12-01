import * as React from "react"
import { KeyRoundIcon, QrCodeIcon, SmartphoneIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { useArrivals } from "@/components/use-arrivals"
import { PairLinkCard } from "@/components/pair-link-card"
import { Section } from "@/components/screen"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { confirmations, pairingWords } from "@/core/confirmations"
import { clockTime, timeAgo } from "@/core/format"
import { hub } from "@/core/hub"
import { useHub } from "@/core/use-hub"
import { cn } from "@/lib/utils"

export function Devices() {
  const confirm = useConfirm()
  const devices = useHub((s) => s.devices)
  const arrives = useArrivals(devices.map((d) => d.id))
  const me = useHub((s) => s.me)
  const via = useHub((s) => s.via)
  const pipe = useHub((s) => s.pipe)
  const [qr, setQr] = React.useState(0)
  const overPipe = via === "pipe"

  const remove = async (id: string) => {
    const device = devices.find((d) => d.id === id)
    if (
      device &&
      (await confirm(confirmations.removeDevice(device, id === me)))
    )
      hub.removeDevice(id)
  }

  const showQr = async () => {
    if (await confirm(confirmations.pairLink())) setQr((n) => n + 1)
  }

  const addDevice = async () => {
    if (overPipe) return showQr()
    if (await confirm(confirmations.pairCode())) hub.newPairCode()
  }

  return (
    <Section title="Devices">
      <ItemGroup className="gap-2">
        {devices.map((d) => (
          <Item
            key={d.id}
            variant="outline"
            className={cn("bg-card", arrives(d.id) && "arrive")}
          >
            <ItemMedia variant="icon">
              <SmartphoneIcon />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{d.name}</ItemTitle>
              <ItemDescription>
                {d.id === me
                  ? "This device"
                  : "Last used " + timeAgo(d.lastSeen)}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button variant="outline" size="sm" onClick={() => remove(d.id)}>
                Remove
              </Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      <Button variant="outline" onClick={addDevice}>
        <KeyRoundIcon data-icon="inline-start" />
        Add a device
      </Button>
      {overPipe ? null : <PairCodeCard />}
      {pipe && !overPipe && (
        <Button variant="ghost" onClick={showQr}>
          <QrCodeIcon data-icon="inline-start" />
          Show a QR code instead
        </Button>
      )}
      {pipe && !overPipe && !qr && (
        <p className="text-center text-xs text-muted-foreground">
          {pairingWords.awayFromTailscale}
        </p>
      )}
      {qr > 0 && <PairLinkCard key={qr} />}
    </Section>
  )
}

function PairCodeCard() {
  const pairCode = useHub((s) => s.pairCode)
  if (!pairCode) return null
  const { code, expiresAt } = pairCode

  return (
    <Card size="sm" className="text-center">
      <CardHeader>
        <CardTitle>Sign in a new device</CardTitle>
        <CardDescription>
          On the new device, open {location.origin} and type this code. It works
          once, until {clockTime(expiresAt)}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p className="font-mono text-3xl font-semibold tracking-[0.2em]">
          {code.slice(0, 3)} {code.slice(3)}
        </p>
      </CardContent>
    </Card>
  )
}
