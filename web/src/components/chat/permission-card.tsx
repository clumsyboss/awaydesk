import * as React from "react"
import { ShieldQuestionIcon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { confirmations } from "@/core/confirmations"
import { settledLabel } from "@/core/format"
import { hub } from "@/core/hub"
import type { ChatEvent } from "@/core/types"
import { cn } from "@/lib/utils"

export function PermissionCard({
  sessionId,
  event,
  settled,
}: {
  sessionId: string
  event: Extract<ChatEvent, { kind: "permission" }>
  settled?: Extract<ChatEvent, { kind: "answer" }>
}) {
  const confirm = useConfirm()
  const [sent, setSent] = React.useState(false)

  const decide = async (allow: boolean) => {
    const c = allow
      ? confirmations.allow(event.title, event.detail)
      : confirmations.deny(event.title)
    if (!(await confirm(c))) return
    if (hub.answer(sessionId, event.reqId, allow, () => setSent(false)))
      setSent(true)
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription className="flex items-center gap-1.5">
          <ShieldQuestionIcon
            className={cn("size-4", !settled && "text-amber-500")}
          />
          Claude is asking for permission
        </CardDescription>
        <CardTitle>{event.title}</CardTitle>
      </CardHeader>
      {event.detail && (
        <CardContent>
          <pre className="max-h-56 overflow-auto rounded-lg bg-muted p-2.5 font-mono text-xs break-words whitespace-pre-wrap">
            {event.detail}
          </pre>
        </CardContent>
      )}
      <CardFooter className="gap-2 border-t py-3">
        {settled ? (
          <p className="text-sm text-muted-foreground">
            {settledLabel(settled.how, false)}
          </p>
        ) : (
          <>
            <Button
              variant="outline"
              className="flex-1"
              disabled={sent}
              onClick={() => decide(false)}
            >
              Deny
            </Button>
            <Button
              className="flex-1"
              disabled={sent}
              onClick={() => decide(true)}
            >
              Allow
            </Button>
          </>
        )}
      </CardFooter>
    </Card>
  )
}
