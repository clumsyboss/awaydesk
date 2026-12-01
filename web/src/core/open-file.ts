import { fileUrl, isImage, nameOf } from "./files"
import { navigation } from "./navigation"

export type PictureOf = { path: string; name?: string }

export function openFile(
  chatId: string,
  path: string,
  line?: number | null,
  pictures?: PictureOf[]
) {
  if (isImage(path)) {
    const list = pictures?.some((p) => p.path === path) ? pictures : [{ path }]
    navigation.openOverlay({
      name: "viewer",
      spec: {
        index: Math.max(
          0,
          list.findIndex((p) => p.path === path)
        ),
        title: nameOf(path),
        items: list.map((p) => ({
          kind: "image" as const,
          src: fileUrl(chatId, p.path),
          label: p.name ?? nameOf(p.path),
        })),
      },
    })
  } else
    navigation.openOverlay({
      name: "file",
      chatId,
      path,
      line: line || undefined,
    })
}
