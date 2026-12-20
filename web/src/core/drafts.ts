import type { Attachment } from "./types"
import { isImage, prepare, upload, uploadUrl } from "./uploads"

export type DraftFile = {
  key: string
  name: string
  type: string
  preview?: string
  state: "uploading" | "done" | "error"
  progress: number
  sent?: Attachment
  error?: string
}

export type Draft = { text: string; files: DraftFile[] }

const STORE = "hub.drafts"
const EMPTY: Draft = { text: "", files: [] }

class Drafts {
  private drafts = new Map<string, Draft>()
  private listeners = new Set<() => void>()

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? "{}")
      for (const [key, d] of Object.entries(saved as Record<string, Draft>)) {
        const files = (Array.isArray(d.files) ? d.files : []).filter(
          (f) => f.sent
        )
        this.drafts.set(key, {
          text: typeof d.text === "string" ? d.text : "",
          files: files.map((f) => ({
            ...f,
            preview: isImage(f) ? uploadUrl(f.sent!.id) : undefined,
          })),
        })
      }
    } catch {
    }
  }

  get = (key: string) => this.drafts.get(key) ?? EMPTY

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  setText(key: string, text: string) {
    this.update(key, (d) => ({ ...d, text }))
  }

  addFiles(key: string, files: Iterable<File>) {
    for (const file of files) {
      const fileKey = crypto.randomUUID()
      const preview = isImage(file) ? URL.createObjectURL(file) : undefined
      this.update(key, (d) => ({
        ...d,
        files: [
          ...d.files,
          {
            key: fileKey,
            name: file.name,
            type: file.type,
            preview,
            state: "uploading",
            progress: 0,
          },
        ],
      }))
      prepare(file)
        .then((p) =>
          upload(p, (progress) => this.changeFile(key, fileKey, { progress }))
        )
        .then((sent) =>
          this.changeFile(key, fileKey, { state: "done", progress: 1, sent })
        )
        .catch((e: Error) =>
          this.changeFile(key, fileKey, { state: "error", error: e.message })
        )
    }
  }

  removeFile(key: string, fileKey: string) {
    this.update(key, (d) => {
      forget(d.files.find((f) => f.key === fileKey))
      return { ...d, files: d.files.filter((f) => f.key !== fileKey) }
    })
  }

  restore(key: string, sent: Draft) {
    this.update(key, (d) => ({
      text: [sent.text, d.text].filter((t) => t.trim()).join("\n\n"),
      files: [
        ...sent.files
          .filter((f) => f.sent)
          .map((f) => ({
            ...f,
            preview: isImage(f) ? uploadUrl(f.sent!.id) : undefined,
          })),
        ...d.files,
      ],
    }))
  }

  clear(key: string) {
    for (const f of this.get(key).files) forget(f)
    this.drafts.delete(key)
    this.changed()
  }

  private changeFile(key: string, fileKey: string, patch: Partial<DraftFile>) {
    this.update(
      key,
      (d) => ({
        ...d,
        files: d.files.map((f) => (f.key === fileKey ? { ...f, ...patch } : f)),
      }),
      !!patch.state
    )
  }

  private update(key: string, change: (d: Draft) => Draft, keep = true) {
    this.drafts.set(key, change(this.get(key)))
    this.changed(keep)
  }

  private changed(keep = true) {
    for (const listener of this.listeners) listener()
    if (!keep) return
    const kept: Record<string, Draft> = {}
    for (const [key, d] of this.drafts) {
      const files = d.files
        .filter((f) => f.sent)
        .map((f) => ({ ...f, preview: undefined }))
      if (d.text || files.length) kept[key] = { text: d.text, files }
    }
    try {
      localStorage.setItem(STORE, JSON.stringify(kept))
    } catch {
    }
  }
}

function forget(f?: DraftFile) {
  if (f?.preview?.startsWith("blob:")) URL.revokeObjectURL(f.preview)
}

export const drafts = new Drafts()

export const draftKey = (chatId?: string) => (chatId ? "chat:" + chatId : "new")
