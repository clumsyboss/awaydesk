export type Piece = { text: string; cls?: string }
type HastNode = {
  type: string
  value?: string
  properties?: { className?: unknown }
  children?: HastNode[]
}
export function splitLines(nodes: HastNode[]): Piece[][]
export function plainLines(text: string): Piece[][]
export function appendPieces(
  into: Element,
  pieces: Piece[],
  doc?: Document
): void
