type Listener = (chatId: string) => void

const listeners = new Set<Listener>()

export const sendLater = {
  ask(chatId: string) {
    for (const l of listeners) l(chatId)
  },
  listen(l: Listener) {
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  },
}
