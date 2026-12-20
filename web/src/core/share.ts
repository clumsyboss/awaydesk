import { fileUrl } from "./files"
import { fetchSignedIn } from "./sign-in-copy"

export type ShareResult = "shared" | "downloaded" | "cancelled" | "failed" | "busy"

type ShareNav = {
  canShare?: (data: { files: File[] }) => boolean
  share?: (data: { files: File[]; title?: string }) => Promise<void>
}

export async function shareFile(
  chatId: string,
  path: string,
  name: string,
  nav: ShareNav = navigator as unknown as ShareNav,
  fetcher: typeof fetch = fetch
): Promise<ShareResult> {
  try {
    if (nav.share && nav.canShare) {
      const res = await fetchSignedIn(fetcher, fileUrl(chatId, path, true), {
        credentials: "same-origin",
      })
      if (res.status === 503) return "busy"
      if (!res.ok) return "failed"
      const blob = await res.blob()
      const file = new File([blob], name, {
        type: blob.type || "application/octet-stream",
      })
      if (nav.canShare({ files: [file] })) {
        try {
          await nav.share({ files: [file], title: name })
          return "shared"
        } catch (e) {
          if ((e as Error)?.name === "AbortError") return "cancelled"
          return "failed"
        }
      }
    }
    download(chatId, path)
    return "downloaded"
  } catch {
    return "failed"
  }
}

export function download(chatId: string, path: string) {
  const a = document.createElement("a")
  a.href = fileUrl(chatId, path, true)
  a.rel = "noopener"
  a.download = ""
  document.body.appendChild(a)
  a.click()
  a.remove()
}
