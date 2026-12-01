const KEPT = 500

export function createMissed() {
  const at = new Map()
  const key = (chatId, id) => chatId + "|" + id
  return {
    remember(chatId, id, size) {
      const k = key(chatId, id)
      at.delete(k)
      at.set(k, size)
      while (at.size > KEPT) at.delete(at.keys().next().value)
    },
    has(chatId, id, size) {
      const k = key(chatId, id)
      const was = at.get(k)
      if (was === undefined) return false
      if (size > was) {
        at.delete(k)
        return false
      }
      return true
    },
  }
}
