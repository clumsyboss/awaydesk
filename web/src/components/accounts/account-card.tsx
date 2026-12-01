import { CircleCheckIcon, TriangleAlertIcon, ZapIcon } from "lucide-react"

import { colorOf, modelName } from "@/core/accounts"
import { money } from "@/core/format"
import { navigation } from "@/core/navigation"
import { orgText } from "@/core/accounts"
import type { AccountView } from "@/core/types"
import { cn } from "@/lib/utils"
import { SwitchButton } from "./account-actions"
import { AccountAvatar, PlanBadge } from "./account-avatar"
import { LimitCell } from "./limit-cell"

const TINTS: Record<string, string> = {
  red: "bg-red-500/[0.06]",
  orange: "bg-orange-500/[0.06]",
  yellow: "bg-yellow-400/[0.07]",
  green: "bg-green-600/[0.06]",
  teal: "bg-teal-600/[0.06]",
  blue: "bg-blue-600/[0.06]",
  purple: "bg-purple-600/[0.06]",
  pink: "bg-pink-500/[0.06]",
}

export function AccountCard({
  account: a,
  canAct,
  canSignIn = false,
  highlight = false,
}: {
  account: AccountView
  canAct: boolean
  canSignIn?: boolean
  highlight?: boolean
}) {
  const who = [a.email, orgText(a.org)].filter(Boolean).join(" · ")
  const extra = a.extra
  const extraUsed = !!extra && extra.used >= extra.limit
  const threeMeters = !a.noSession && !!(a.scoped || a.noSession)

  return (
    <article
      id={"account-" + a.name}
      aria-label={a.label + (a.live ? " (active account)" : "")}
      className={cn(
        "@container/card relative isolate flex scroll-mt-20 flex-col rounded-[16px] border bg-card text-[12.5px] shadow-xs transition-colors",
        a.live && "border-green-600/60 dark:border-green-500/60",
        highlight && "border-primary"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 -z-10 rounded-[16px]",
          TINTS[colorOf(a)]
        )}
      />
      <button
        type="button"
        data-slot="account-open"
        aria-label={`Settings for ${a.label}`}
        onClick={() =>
          navigation.go({ name: "accountSettings", account: a.name })
        }
        className="absolute inset-0 z-0 rounded-[16px] outline-none hover:bg-foreground/[0.03] focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-foreground/[0.05]"
      />
      <div className="pointer-events-none relative z-10 flex flex-col gap-2.5 p-3.5 @max-[357px]/card:text-[11.5px]">
        <div className="flex items-center gap-3">
          <AccountAvatar account={a} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate text-[1.2em] leading-[1.3] font-medium">
                {a.label}
              </span>
              <PlanBadge plan={a.plan} />
            </div>
            <div className="truncate text-foreground/80">{who || a.name}</div>
          </div>
        </div>
        {a.needsLogin ? (
          <div
            role="status"
            className="flex items-center gap-2.5 rounded-xl bg-destructive/10 px-3 py-2"
          >
            <TriangleAlertIcon className="size-4 flex-none text-destructive" />
            <div className="min-w-0 flex-1">
              <div>This account’s main login has ended.</div>
              <div className="text-muted-foreground">
                {canSignIn
                  ? "Open it to sign in again."
                  : "Sign in again from the Switcher in VS Code."}
              </div>
            </div>
          </div>
        ) : (
          <div
            className={cn(
              "grid gap-x-4 gap-y-1.5",
              threeMeters ? "grid-cols-3" : "grid-cols-2"
            )}
          >
            {!a.noSession && (
              <LimitCell label="5h Session" short="5h" limit={a.session} />
            )}
            {(a.scoped || a.noSession) && (
              <LimitCell label={modelName(a.scoped)} limit={a.scoped} />
            )}
            <LimitCell
              label="Weekly"
              limit={a.weekly}
              fetchedAt={a.fetchedAt}
              roomForAge={!threeMeters}
            />
          </div>
        )}
        {!a.needsLogin && extra && (
          <div
            className={cn(
              "flex items-center gap-1.5 text-muted-foreground",
              extraUsed && "text-destructive"
            )}
          >
            <ZapIcon className="size-3.5 flex-none" />
            <span className="truncate">
              {`Extra usage: ${money(extra.used, extra.currency)}/${money(extra.limit, extra.currency)}`}
              {extraUsed && " · used up"}
            </span>
          </div>
        )}
        {(a.live || (canAct && !a.needsLogin)) && (
          <div className="flex min-h-6 items-center">
            {a.live ? (
              <span
                aria-label="Active account"
                className="ml-auto inline-flex h-6 items-center gap-1 rounded-lg border border-green-600/30 bg-green-600/15 px-2.5 text-xs text-muted-foreground dark:border-green-500/30 dark:bg-green-500/15"
              >
                <CircleCheckIcon className="size-3.5 text-green-700 dark:text-green-400" />
                Active
              </span>
            ) : (
              <SwitchButton
                account={a}
                className="pointer-events-auto ml-auto"
              />
            )}
          </div>
        )}
      </div>
    </article>
  )
}
