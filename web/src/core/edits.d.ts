import type { ChatEvent } from "./types"

export type DiffRow =
  | { t: "add"; text: string; b?: number }
  | { t: "del"; text: string; a?: number }
  | { t: "same"; text: string; a?: number; b?: number }
  | { t: "gap"; n: number }
export function lineDiff(
  before: string,
  after: string,
  numbered?: boolean
): DiffRow[]
export function diffStats(rows: DiffRow[]): { add: number; del: number }
export function withGaps(rows: DiffRow[], context?: number): DiffRow[]
export function isEdit(name: string): boolean

export type PatchHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}
export function patchRows(patch: unknown): DiffRow[] | null

export type EditResultInfo = {
  kind: "create" | "update" | null
  replaceAll: boolean | null
  patch: DiffRow[] | null
  added: number | null
  removed: number | null
  text: string
  patchCut: boolean
}
export function resultInfo(
  res?: object | null,
  full?: object | null
): EditResultInfo

export type FileEdit = {
  file: string
  kind: "edit" | "write"
  rows: DiffRow[]
  add: number
  del: number
  all: boolean
  how?: "new" | "replaced" | "unknown"
  exact: boolean
}
export function editsOf(
  event: ChatEvent,
  res?: object | null,
  full?: object | null
): FileEdit[] | null
export function writeKind(resultText?: string): "new" | "replaced" | "unknown"

export type ChangedEdit = {
  n: number
  kind: "edit" | "write"
  rows: DiffRow[]
  add: number
  del: number
  failed: boolean
  cut: boolean
  all: boolean
  how?: "new" | "replaced" | "unknown"
  exact: boolean
  id?: string
  index: number
  event: Extract<ChatEvent, { kind: "tool" }>
}
export type ChangedFile = {
  file: string
  name: string
  edits: ChangedEdit[]
  add: number
  del: number
  inexact: boolean
}
export function filesChanged(
  events: ChatEvent[],
  results: Map<string, object & { ok: boolean }>
): ChangedFile[]
