import * as React from "react"
import {
  ChevronRightIcon,
  LockIcon,
  FileIcon,
  FileImageIcon,
  FileTextIcon,
  FolderIcon,
} from "lucide-react"

import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { isImage } from "@/core/files"
import { cn } from "@/lib/utils"

export function iconFor(name: string, dir = false) {
  if (dir) return FolderIcon
  if (isImage(name)) return FileImageIcon
  if (
    /\.(md|markdown|txt|json|js|ts|tsx|jsx|css|html|py|yml|yaml|toml|log)$/i.test(
      name
    )
  )
    return FileTextIcon
  return FileIcon
}

export function FileRow({
  name,
  icon,
  description,
  trailing,
  onOpen,
  disabled = false,
  chevron = true,
}: {
  name: string
  icon: React.ElementType
  description?: React.ReactNode
  trailing?: React.ReactNode
  onOpen?: () => void
  disabled?: boolean
  chevron?: boolean
}) {
  const Icon = icon
  return (
    <Item
      variant="outline"
      size="sm"
      className={cn("bg-card", disabled && "opacity-55")}
      render={
        <button
          type="button"
          disabled={disabled}
          onClick={onOpen}
          className="text-start"
        />
      }
    >
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="w-full truncate">{name}</ItemTitle>
        {description && (
          <ItemDescription className="truncate text-xs">
            {description}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        {trailing}
        {disabled && <LockIcon className="size-4 text-muted-foreground" />}
        {chevron && !disabled && (
          <ChevronRightIcon className="size-4 text-muted-foreground" />
        )}
      </ItemActions>
    </Item>
  )
}

export function Note({
  children,
  retry,
}: {
  children: React.ReactNode
  retry?: () => void
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-muted-foreground">
      <p>{children}</p>
      {retry && (
        <button
          type="button"
          onClick={retry}
          className="text-primary underline underline-offset-3"
        >
          Retry
        </button>
      )}
    </div>
  )
}
