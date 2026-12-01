import { PowerOffIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { PC_TITLES, type PcKey } from "@/core/pc"
import { navigation } from "@/core/navigation"

export function TurnedOff({
  what,
  compact = false,
}: {
  what: PcKey
  compact?: boolean
}) {
  if (compact)
    return (
      <div role="status" className="flex items-center gap-3 px-3 py-3 text-sm">
        <PowerOffIcon className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{PC_TITLES[what]} is turned off</p>
          <p className="text-muted-foreground">
            You can turn it on in Settings, under This PC. It stays off until
            you do.
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => navigation.goFromShell({ name: "settings" })}
        >
          Open Settings
        </Button>
      </div>
    )
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PowerOffIcon />
        </EmptyMedia>
        <EmptyTitle>{PC_TITLES[what]} is turned off</EmptyTitle>
        <EmptyDescription>
          You can turn it on in Settings, under This PC. It stays off until you
          do.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={() => navigation.go({ name: "settings" })}>
          Open Settings
        </Button>
      </EmptyContent>
    </Empty>
  )
}
