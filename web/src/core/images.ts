const url = (chat: string, key: "tool" | "msg", id: string, n: number) =>
  `/chat-image?chat=${encodeURIComponent(chat)}&${key}=${encodeURIComponent(id)}&n=${n}`

export const toolImageUrl = (chat: string, toolId: string, n: number) =>
  url(chat, "tool", toolId, n)

export const messageImageUrl = (chat: string, msg: string, n: number) =>
  url(chat, "msg", msg, n)

export const urlsOf = (count: number, at: (n: number) => string) =>
  Array.from({ length: count }, (_, n) => at(n))
