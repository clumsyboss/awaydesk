export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
  }
  const box = document.createElement("textarea")
  box.value = text
  box.setAttribute("readonly", "")
  box.className = "fixed top-0 left-0 size-px opacity-0"
  document.body.append(box)
  box.select()
  try {
    return document.execCommand("copy")
  } catch {
    return false
  } finally {
    box.remove()
  }
}
