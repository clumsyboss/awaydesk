const KEY = "hub.open"
const MAX = 300

function load(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]")
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : []
  } catch {
    return []
  }
}

const opened = new Set(load())

export function isOpen(key: string) {
  return opened.has(key)
}

export function rememberOpen(key: string, open: boolean) {
  opened.delete(key)
  if (open) opened.add(key)
  try {
    localStorage.setItem(KEY, JSON.stringify([...opened].slice(-MAX)))
  } catch {
  }
}
