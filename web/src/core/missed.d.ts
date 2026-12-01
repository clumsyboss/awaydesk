export function createMissed(): {
  remember(chatId: string, id: string, size: number): void
  has(chatId: string, id: string, size: number): boolean
}
