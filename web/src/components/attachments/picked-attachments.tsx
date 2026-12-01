import { CircleAlertIcon, FileIcon, XIcon } from "lucide-react"

import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment"
import { Spinner } from "@/components/ui/spinner"
import type { DraftFile } from "@/core/drafts"

export function PickedAttachments({
  items,
  onRemove,
}: {
  items: DraftFile[]
  onRemove: (key: string) => void
}) {
  if (items.length === 0) return null
  return (
    <AttachmentGroup className="w-full px-1">
      {items.map((p) => (
        <Attachment
          key={p.key}
          size="sm"
          state={p.state === "done" ? "done" : p.state}
          className="max-w-56"
        >
          <AttachmentMedia variant={p.preview ? "image" : "icon"}>
            {p.state === "uploading" && !p.preview ? (
              <Spinner />
            ) : p.state === "error" ? (
              <CircleAlertIcon />
            ) : p.preview ? (
              <img src={p.preview} alt="" />
            ) : (
              <FileIcon />
            )}
          </AttachmentMedia>
          <AttachmentContent>
            <AttachmentTitle>{p.name}</AttachmentTitle>
            <AttachmentDescription>
              {p.state === "uploading"
                ? `Sending… ${Math.round(p.progress * 100)}%`
                : p.state === "error"
                  ? p.error
                  : "Ready"}
            </AttachmentDescription>
          </AttachmentContent>
          <AttachmentActions>
            <AttachmentAction
              aria-label={`Remove ${p.name}`}
              onClick={() => onRemove(p.key)}
            >
              <XIcon />
            </AttachmentAction>
          </AttachmentActions>
        </Attachment>
      ))}
    </AttachmentGroup>
  )
}
