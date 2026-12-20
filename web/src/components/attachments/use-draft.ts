import { useSyncExternalStore } from "react"

import { drafts } from "@/core/drafts"

export function useDraft(key: string) {
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(key))
  const sent = draft.files.flatMap((f) => (f.sent ? [f.sent] : []))
  return {
    text: draft.text,
    setText: (text: string) => drafts.setText(key, text),
    files: draft.files,
    addFiles: (files: Iterable<File>) => drafts.addFiles(key, files),
    removeFile: (fileKey: string) => drafts.removeFile(key, fileKey),
    clear: () => drafts.clear(key),
    snapshot: () => {
      const kept = drafts.get(key)
      return () => drafts.restore(key, kept)
    },
    sent,
    ids: sent.map((a) => a.id),
    uploading: draft.files.some((f) => f.state === "uploading"),
  }
}
