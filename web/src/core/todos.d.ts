import type { ChatEvent } from "./types"

export type TodoItem = {
  id: string
  text: string
  activeForm?: string
  status: "pending" | "in_progress" | "completed"
}
export type TodoList = {
  items: TodoItem[]
  done: number
  total: number
  current: TodoItem | null
}
export function createdId(resultText?: string): string | null
export function todosOf(
  events: ChatEvent[],
  results?: Map<string, { ok: boolean; text?: string }>,
  older?: ChatEvent[]
): TodoList | null
