import { FileIcon } from "lucide-react"

import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/components/ui/attachment"
import type { Attachment as Sent } from "@/core/types"
import { isImage, sizeLabel, uploadUrl } from "@/core/uploads"

export function SentAttachments({ items }: { items: Sent[] }) {
  const photos = items.filter(isImage)
  const files = items.filter((a) => !isImage(a))
  return (
    <div className="flex flex-col items-end gap-2">
      {photos.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {photos.map((a) => (
            <a
              key={a.id}
              href={uploadUrl(a.id)}
              target="_blank"
              rel="noopener"
              className="block overflow-hidden rounded-xl border"
            >
              <img
                src={uploadUrl(a.id)}
                alt={a.name}
                loading="lazy"
                className="max-h-56 max-w-60 object-cover"
              />
            </a>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <AttachmentGroup className="justify-end">
          {files.map((a) => (
            <Attachment key={a.id} size="sm" className="max-w-60">
              <AttachmentMedia>
                <FileIcon />
              </AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle>{a.name}</AttachmentTitle>
                {a.size !== undefined && (
                  <AttachmentDescription>
                    {sizeLabel(a.size)}
                  </AttachmentDescription>
                )}
              </AttachmentContent>
              <AttachmentTrigger
                render={
                  <a
                    href={uploadUrl(a.id)}
                    download={a.name}
                    aria-label={`Download ${a.name}`}
                  />
                }
              />
            </Attachment>
          ))}
        </AttachmentGroup>
      )}
    </div>
  )
}
