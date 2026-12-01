export function stripAnsi(text: string): string
export function readLines(
  text: string
): { numbers: number[]; code: string } | null
export function langOf(path: string): string | null
export function langName(name: string): string | null
export function baseName(path: string): string
export function countLines(text: string): number
export function firstLines(
  text: string,
  max: number
): { text: string; hidden: number }
export function sliceLines(text: string, max: number): string[]
