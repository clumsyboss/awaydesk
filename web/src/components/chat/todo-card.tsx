import {
  CheckIcon,
  ChevronDownIcon,
  CircleIcon,
  ListTodoIcon,
} from "lucide-react"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Progress } from "@/components/ui/progress"
import type { TodoList } from "@/core/todos"
import { cn } from "@/lib/utils"

export function TodoCard({ list }: { list: TodoList | null }) {
  if (!list) return null
  const now = list.current
    ? (list.current.activeForm ?? list.current.text)
    : list.done === list.total
      ? "All done"
      : ""
  return (
    <Collapsible className="mx-3 mt-2 shrink-0 rounded-xl border bg-card text-card-foreground">
      <CollapsibleTrigger className="group/todo flex w-full min-w-0 items-center gap-2 rounded-xl px-3 py-2 text-start text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <ListTodoIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium tabular-nums">
          {list.done} of {list.total} done
        </span>
        {now && (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {now}
          </span>
        )}
        <ChevronDownIcon className="ms-auto size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]/todo:rotate-180" />
      </CollapsibleTrigger>
      <Progress
        value={(list.done / list.total) * 100}
        aria-label="To-do list progress"
        className="px-3 pb-2"
      />
      <CollapsibleContent>
        <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto border-t px-1.5 py-1.5">
          {list.items.map((t) => (
            <li
              key={t.id}
              className={cn(
                "flex items-start gap-2 rounded-md px-1.5 py-1 text-sm",
                t.status === "in_progress" && "bg-accent font-medium",
                t.status === "completed" && "text-muted-foreground"
              )}
            >
              <span className="mt-0.5 shrink-0">
                {t.status === "completed" ? (
                  <CheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
                ) : t.status === "in_progress" ? (
                  <CircleIcon className="size-4 animate-pulse fill-current" />
                ) : (
                  <CircleIcon className="size-4 text-muted-foreground" />
                )}
              </span>
              <span className={cn(t.status === "completed" && "line-through")}>
                {t.status === "in_progress" ? (t.activeForm ?? t.text) : t.text}
              </span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}
