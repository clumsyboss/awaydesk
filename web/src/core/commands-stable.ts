import type { Command } from "./desk"

export type CommandCache = WeakMap<object, Command>

export function stableCommands(cache: CommandCache, next: Command[]): Command[] {
  return next.map((c) => {
    const before = cache.get(c.event)
    if (
      before &&
      before.command === c.command &&
      before.result === c.result &&
      before.preview === c.preview
    )
      return before
    cache.set(c.event, c)
    return c
  })
}
