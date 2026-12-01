export function render(
  src: string,
  doc?: Document,
  opts?: { files?: boolean }
): DocumentFragment
export function parse(src: string): unknown[]
export function inline(src: string): unknown[]
export function safeHref(raw: string): string | null
