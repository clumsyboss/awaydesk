import { RefreshCwIcon } from "lucide-react"

import { Progress } from "@/components/ui/progress"
import { isOut, limitTone, limitWhen, limitWhenShort } from "@/core/accounts"
import { timeAgo } from "@/core/format"
import type { Limit } from "@/core/types"
import { cn } from "@/lib/utils"

export function LimitCell({
  label,
  short,
  limit,
  fetchedAt,
  roomForAge = false,
}: {
  label: string
  short?: string
  limit: Limit | null
  fetchedAt?: number | null
  roomForAge?: boolean
}) {
  const tone = limitTone(limit)
  const full = limitWhen(limit)
  return (
    <div className="flex min-w-0 flex-col" data-tone={tone}>
      <div className="flex items-baseline justify-between gap-2 text-foreground/80 @max-[357px]/card:gap-1">
        <span className="min-w-0 truncate" title={label}>
          {short ? (
            <>
              <span className="@max-[357px]/card:hidden">{label}</span>
              <span className="hidden @max-[357px]/card:inline">{short}</span>
            </>
          ) : (
            label
          )}
        </span>
        <span
          className={cn(
            "tabular-nums",
            tone === "near" && "text-amber-600 dark:text-amber-400",
            tone === "out" && "text-destructive"
          )}
        >
          {limit ? `${limit.percent}%` : ""}
        </span>
      </div>
      <Progress
        value={limit?.percent ?? 0}
        aria-label={label}
        className={cn(
          "mt-[3px] mb-[1.5px] gap-0 [&_[data-slot=progress-track]]:bg-foreground/10",
          tone === "ok" &&
            "[&_[data-slot=progress-indicator]]:bg-green-600 dark:[&_[data-slot=progress-indicator]]:bg-green-500",
          tone === "near" &&
            "[&_[data-slot=progress-indicator]]:bg-amber-500 dark:[&_[data-slot=progress-indicator]]:bg-amber-400",
          tone === "out" && "[&_[data-slot=progress-indicator]]:bg-destructive"
        )}
      />
      <div
        title={full}
        className={cn(
          "flex min-w-0 items-center gap-1.5 text-[0.86em] text-muted-foreground tabular-nums",
          isOut(limit) && "text-destructive"
        )}
      >
        <span className="size-[5px] flex-none rounded-full bg-current opacity-75" />
        <span className="min-w-0 truncate @max-[357px]/card:hidden">{full}</span>
        <span className="hidden min-w-0 truncate @max-[357px]/card:inline">
          {limitWhenShort(limit)}
        </span>
        {typeof fetchedAt === "number" && (
          <span
            className={cn(
              "flex flex-none items-center gap-0.5 whitespace-nowrap",
              !roomForAge && "hidden @min-[480px]/card:flex"
            )}
          >
            <span aria-hidden>·</span>
            <RefreshCwIcon className="size-2.5" aria-hidden />
            {timeAgo(fetchedAt)}
          </span>
        )}
      </div>
    </div>
  )
}
