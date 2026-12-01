export function foldsReply({ long, index, loaded }) {
  return !!long && Number.isFinite(index) && Number.isFinite(loaded) && index < loaded
}

export function jumpsOf({ canScrollEnd, lastUser, visible }) {
  if (!canScrollEnd) return { down: false, up: false }
  return { down: true, up: !!lastUser && !visible.includes(lastUser) }
}
