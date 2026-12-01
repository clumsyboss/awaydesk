export function foldsReply(o: {
  long: boolean
  index: number
  loaded: number
}): boolean
export function jumpsOf(o: {
  canScrollEnd: boolean
  lastUser: string | null
  visible: string[]
}): { down: boolean; up: boolean }
