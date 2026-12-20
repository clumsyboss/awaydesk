import * as React from "react"
import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  LaptopIcon,
  QrCodeIcon,
  SmartphoneIcon,
  TabletIcon,
} from "lucide-react"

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
import { copyText } from "@/core/clipboard"
import { dotted, timeAgo } from "@/core/format"
import { addedText, deviceKind } from "@/core/devices"
import { hub } from "@/core/hub"
import { codeCardView } from "@/core/pairing"
import { useNow } from "@/core/use-now"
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
    <Section title="Your devices">
      <ItemGroup className="gap-2">
        {devices.map((d) => (
          <Item
            key={d.id}
            variant="outline"
            className={cn("bg-card", arrives(d.id) && "arrive")}
          >
            <ItemMedia variant="icon" data-kind={deviceKind(d)}>
              <KindIcon kind={deviceKind(d)} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{d.name}</ItemTitle>
              <ItemDescription>
                {dotted([
                  d.id === me
                    ? "This device"
                    : timeAgo(d.lastSeen) && "Last used " + timeAgo(d.lastSeen),
                  addedText(d.createdAt),
                ])}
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

function KindIcon({ kind }: { kind: "phone" | "tablet" | "computer" }) {
  if (kind === "tablet") return <TabletIcon />
  if (kind === "computer") return <LaptopIcon />
  return <SmartphoneIcon />
}

function PairCodeCard() {
  const confirm = useConfirm()
  const pairCode = useHub((s) => s.pairCode)
  const now = useNow(1000)
  const [copied, setCopied] = React.useState<{
    code: string
    ok: boolean
  } | null>(null)
  if (!pairCode) return null
  const { code, expiresAt, stopped } = pairCode
  const view = codeCardView(expiresAt, now, stopped)
  const copiedNow = copied?.code === code ? copied : null

  const copy = async () => setCopied({ code, ok: await copyText(code) })
  const again = async () => {
    if (await confirm(confirmations.pairCode())) hub.newPairCode()
  }

  return (
    <Card size="sm" className="text-center" data-testid="pair-code-card">
      <CardHeader>
        <CardTitle>{pairingWords.codeCardTitle}</CardTitle>
        <CardDescription>
          {view.ended ? view.text : pairingWords.codeCardText(location.origin)}
        </CardDescription>
      </CardHeader>
      {!view.ended ? (
        <CardContent className="flex flex-col items-center gap-2">
          <p className="font-mono text-3xl font-semibold tracking-[0.2em]">
            {code.slice(0, 3)} {code.slice(3)}
          </p>
          <p className="text-sm text-muted-foreground">
            <span
              className="font-medium text-foreground tabular-nums"
              data-testid="pair-code-left"
            >
              {pairingWords.left(view.countdown)}
            </span>
          </p>
          <Button variant="outline" size="sm" onClick={copy}>
            {copiedNow?.ok ? (
              <CheckIcon data-icon="inline-start" />
            ) : (
              <CopyIcon data-icon="inline-start" />
            )}
            {copiedNow?.ok ? pairingWords.codeCopied : pairingWords.copyCode}
          </Button>
          {copiedNow && !copiedNow.ok && (
            <p role="status" className="text-xs text-muted-foreground">
              {pairingWords.codeCopyFailed}
            </p>
          )}
        </CardContent>
      ) : (
        <CardContent>
          <Button variant="outline" size="sm" onClick={again}>
            <KeyRoundIcon data-icon="inline-start" />
            {pairingWords.makeNew}
          </Button>
        </CardContent>
      )}
    </Card>
  )
}
