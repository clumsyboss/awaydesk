import { clip, cutPoints, stripBidi } from "./format"

export const MAX_PROMPTS = 200
export const MAX_PROMPT_BYTES = 20 * 1024

const bytes = (s: string) => new TextEncoder().encode(s).length

export const titleFrom = (text: string) =>
  clip(stripBidi(text).trim().split(/\r?\n/)[0] ?? "", 60)

export function checkPrompt(
  title: string,
  text: string,
  count: number,
  editing: boolean
): { ok: true; title: string; text: string } | { ok: false; why: string } {
  const body = text.trim()
  if (!body) return { ok: false, why: "There is nothing to save yet. Type the prompt first." }
  if (bytes(body) > MAX_PROMPT_BYTES)
    return { ok: false, why: "That prompt is too long to save (the limit is about 20 KB)." }
  if (!editing && count >= MAX_PROMPTS)
    return { ok: false, why: "You have saved 200 prompts, the most there is room for. Delete one first." }
  return { ok: true, title: cutPoints(stripBidi(title).trim(), 80).trim() || titleFrom(body), text: body }
}
