export type FoundPath = {
  start: number
  end: number
  path: string
  line: number | null
  col: number | null
}
export function parsePath(
  text: string
): { path: string; line: number | null; col: number | null } | null
export function pathAt(text: string, at: number): FoundPath | null
export function findPaths(text: string): FoundPath[]
export function folderOf(path: string, parts?: number): string
export function samePath(a: string, b: string): boolean
