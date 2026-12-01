let url: string | null = null
const listeners = new Set<() => void>()

export const linkMenu = {
  get: () => url,
  show(next: string) {
    url = next
    for (const l of listeners) l()
  },
  hide() {
    if (url === null) return
    url = null
    for (const l of listeners) l()
  },
  subscribe(l: () => void) {
    listeners.add(l)
    return () => void listeners.delete(l)
  },
}
