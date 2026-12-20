import { signInCopy, type SignInCopy } from "./sign-in-copy"
import type { Attachment } from "./types"

const MAX_EDGE = 1568
const KEEP_BYTES = 1.5 * 1024 * 1024
const RESIZABLE = new Set(["image/jpeg", "image/png", "image/webp"])
const IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export const isImage = (a: { type?: string }) => !!a.type && IMAGES.has(a.type)

export const uploadUrl = (id: string) => `/uploads/${id}`

export function attachmentsLabel(list: { type?: string }[]) {
  const photos = list.filter(isImage).length
  const files = list.length - photos
  const part = (n: number, one: string, many: string) =>
    n === 0 ? null : n === 1 ? one : `${n} ${many}`
  return [part(photos, "a photo", "photos"), part(files, "a file", "files")]
    .filter(Boolean)
    .join(" and ")
}

export function sizeLabel(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export async function prepare(
  file: File
): Promise<{ blob: Blob; name: string; type: string }> {
  const asIs = {
    blob: file as Blob,
    name: file.name,
    type: file.type || "application/octet-stream",
  }
  if (!RESIZABLE.has(file.type)) return asIs
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return asIs
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  if (scale === 1 && file.size <= KEEP_BYTES) return asIs
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const want = file.type === "image/png" ? "image/webp" : "image/jpeg"
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, want, 0.85)
  )
  if (!blob) return asIs
  const ext =
    blob.type === "image/webp"
      ? "webp"
      : blob.type === "image/png"
        ? "png"
        : "jpg"
  return {
    blob,
    name: file.name.replace(/\.[^.]+$/, "") + "." + ext,
    type: blob.type,
  }
}

class NotSignedIn extends Error {}

export async function upload(
  p: { blob: Blob; name: string; type: string },
  onProgress: (fraction: number) => void,
  copy: Pick<SignInCopy, "ensureCookie"> = signInCopy
): Promise<Attachment> {
  try {
    return await sendOnce(p, onProgress)
  } catch (e) {
    if (!(e instanceof NotSignedIn)) throw e
    const r = await copy.ensureCookie({ again: true })
    if (r !== "ok" && r !== "restored") throw new Error("Couldn't send it", { cause: e })
    try {
      return await sendOnce(p, onProgress)
    } catch (again) {
      throw again instanceof NotSignedIn ? new Error("Couldn't send it", { cause: again }) : again
    }
  }
}

function sendOnce(
  p: { blob: Blob; name: string; type: string },
  onProgress: (fraction: number) => void
): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const query = new URLSearchParams({ name: p.name, type: p.type })
    xhr.open("POST", "/upload?" + query.toString())
    xhr.upload.onprogress = (e) =>
      e.lengthComputable && onProgress(e.loaded / e.total)
    xhr.onload = () => {
      if (xhr.status === 200) resolve(JSON.parse(xhr.responseText))
      else if (xhr.status === 401 || xhr.status === 403) reject(new NotSignedIn("Couldn't send it"))
      else
        reject(
          new Error(
            xhr.status === 413 ? "Too big (25 MB at most)" : "Couldn't send it"
          )
        )
    }
    xhr.onerror = () => reject(new Error("Couldn't reach the hub"))
    xhr.send(p.blob)
  })
}
