const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g

export function shownText(text: string): string {
  return text.replace(
    BIDI_CONTROLS,
    (c) =>
      "<U+" + (c.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0") + ">"
  )
}

export const hasDirectionControl = (text: string): boolean =>
  new RegExp(BIDI_CONTROLS.source).test(text)

export function nameEnds(name: string): { head: string; tail: string } {
  if (name.length <= 20) return { head: name, tail: "" }
  const dot = name.lastIndexOf(".")
  const ext = dot > 0 ? name.length - dot : 0
  let keep = ext > 0 && ext <= 16 ? Math.max(12, ext + 3) : 12
  const low = name.charCodeAt(name.length - keep)
  if (low >= 0xdc00 && low <= 0xdfff) keep++
  return { head: name.slice(0, name.length - keep), tail: name.slice(name.length - keep) }
}
