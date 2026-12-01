export type LocalLink = { port: number; url: string }
export function setPcNames(
  pcName: { host?: string | null; tailnet?: string | null } | null | undefined
): void
export type FoundLocalLink = LocalLink & { start: number; end: number }
export function localLink(raw: string): LocalLink | null
export function localLinkAt(text: string, at: number): FoundLocalLink | null
export function findLocalLinks(text: string): FoundLocalLink[]
export function pathOfLink(url: string): string
