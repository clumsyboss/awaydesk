import {
  BriefcaseIcon,
  BugIcon,
  Building2Icon,
  CloudIcon,
  CloudLightningIcon,
  CodeIcon,
  FlameIcon,
  FlaskConicalIcon,
  Gamepad2Icon,
  GiftIcon,
  GlobeIcon,
  GraduationCapIcon,
  HeartIcon,
  HouseIcon,
  KeyRoundIcon,
  RocketIcon,
  ShieldIcon,
  SquirrelIcon,
  StarIcon,
  TelescopeIcon,
  UserIcon,
  WrenchIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react"

import { colorOf } from "@/core/accounts"
import { initials } from "@/core/format"
import type { AccountView } from "@/core/types"
import { cn } from "@/lib/utils"

export const COLORS: Record<string, string> = {
  red: "bg-red-500 text-white",
  orange: "bg-orange-500 text-white",
  yellow: "bg-yellow-400 text-black",
  green: "bg-green-600 text-white",
  teal: "bg-teal-600 text-white",
  blue: "bg-blue-600 text-white",
  purple: "bg-purple-600 text-white",
  pink: "bg-pink-500 text-white",
}

const ICONS: Record<string, LucideIcon> = {
  account: UserIcon,
  person: UserIcon,
  organization: Building2Icon,
  home: HouseIcon,
  briefcase: BriefcaseIcon,
  rocket: RocketIcon,
  beaker: FlaskConicalIcon,
  "star-full": StarIcon,
  heart: HeartIcon,
  zap: ZapIcon,
  flame: FlameIcon,
  globe: GlobeIcon,
  tools: WrenchIcon,
  code: CodeIcon,
  cloud: CloudIcon,
  shield: ShieldIcon,
  key: KeyRoundIcon,
  "mortar-board": GraduationCapIcon,
  gift: GiftIcon,
  bug: BugIcon,
  telescope: TelescopeIcon,
  squirrel: SquirrelIcon,
  game: Gamepad2Icon,
  "cloud+zap": CloudLightningIcon,
}

export function AccountAvatar({
  account: a,
  className,
}: {
  account: Pick<AccountView, "name" | "label" | "icon" | "color">
  className?: string
}) {
  const Icon =
    a.icon && Object.hasOwn(ICONS, a.icon) ? ICONS[a.icon] : null
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-[34px] flex-none place-items-center rounded-full text-xs font-semibold tracking-wide",
        COLORS[colorOf(a)],
        className
      )}
    >
      {Icon ? <Icon className="size-4" /> : initials(a.label)}
    </span>
  )
}

const PLANTS: Record<string, React.ReactNode> = {
  free: (
    <>
      <path d="M12 21v-4" />
      <circle cx="12" cy="14" r="2.5" />
    </>
  ),
  pro: (
    <>
      <path d="M12 21V10" />
      <circle cx="12" cy="7.5" r="2.5" />
      <path d="M12 16c-2 0-4-1-4-3M12 14c2 0 4-1 4-3" />
    </>
  ),
  max: (
    <>
      <path d="M12 21V10" />
      <circle cx="12" cy="7" r="2.5" />
      <path d="M12 17 7 14M12 17l5-3M12 13l-4-2M12 13l4-2" />
      <circle cx="6.5" cy="13.5" r="1" />
      <circle cx="17.5" cy="13.5" r="1" />
    </>
  ),
  ultra: (
    <>
      <path d="M12 21v-8" />
      <circle cx="12" cy="8" r="2" />
      <circle cx="12" cy="8" r="5" />
      <path d="M12 3v2M12 11v2M7 8h2M15 8h2M8.5 4.5l1.4 1.4M14.1 10.1l1.4 1.4M8.5 11.5l1.4-1.4M14.1 5.9l1.4-1.4" />
      <path d="M12 18c-2 0-3.5-1-3.5-2.5M12 18c2 0 3.5-1 3.5-2.5" />
    </>
  ),
  team: (
    <>
      <path d="M6 21v-6M12 21V9M18 21v-6" />
      <circle cx="6" cy="13" r="2" />
      <circle cx="12" cy="7" r="2.5" />
      <circle cx="18" cy="13" r="2" />
    </>
  ),
}

export function PlanBadge({ plan }: { plan: string | null }) {
  if (!plan) return null
  const kind = /^(Team|Enterprise)/.test(plan) ? "team" : plan.toLowerCase()
  return (
    <span
      title={plan + " plan"}
      className="inline-flex flex-none items-baseline gap-1 rounded-full bg-foreground/[0.07] py-1 pr-2 pl-1.5 text-[11.5px] leading-none whitespace-nowrap text-foreground/80"
    >
      <svg
        viewBox="0 3 24 18"
        aria-hidden
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-[0.71em] w-[0.95em] self-baseline overflow-visible"
      >
        {PLANTS[kind] ?? PLANTS.free}
      </svg>
      <span>{plan}</span>
    </span>
  )
}
