import { ArrowDownIcon, ArrowUpIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "@/components/ui/message-scroller"
import { jumpsOf } from "@/core/reading"

export function JumpButtons({
  lastUser,
}: {
  lastUser: string | null
}) {
  const { scrollToMessage, scrollToEnd } = useMessageScroller()
  const { visibleMessageIds } = useMessageScrollerVisibility()
  const { end } = useMessageScrollerScrollable()
  const show = jumpsOf({
    canScrollEnd: end,
    lastUser,
    visible: visibleMessageIds,
  })
  if (!show.down && !show.up) return null
  return (
    <div className="pointer-events-none absolute right-3 -bottom-5 z-10 flex gap-2">
      {show.up && (
        <Button
          variant="outline"
          size="icon-sm"
          className="appear pointer-events-auto rounded-full border bg-background shadow-lg hover:bg-muted"
          aria-label="Up to my last message"
          title="My last message"
          onClick={() =>
            lastUser && scrollToMessage(lastUser, { align: "start" })
          }
        >
          <ArrowUpIcon />
        </Button>
      )}
      {show.down && (
        <Button
          variant="outline"
          size="icon-sm"
          className="appear pointer-events-auto rounded-full border bg-background shadow-lg hover:bg-muted"
          aria-label="Down to the latest"
          title="Latest"
          onClick={() => scrollToEnd()}
        >
          <ArrowDownIcon />
        </Button>
      )}
    </div>
  )
}
