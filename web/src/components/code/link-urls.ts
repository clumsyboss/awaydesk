import { findLocalLinks } from "@/core/local-links.js"

export function linkLocalUrls(root: Element) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    texts.push(n as Text)
  for (const node of texts) {
    const text = node.data
    if (!/localhost|127\.0\.0\.1|\[::1\]/i.test(text)) continue
    const found = findLocalLinks(text)
    if (!found.length) continue
    const out: Node[] = []
    let at = 0
    for (const f of found) {
      if (f.start > at)
        out.push(document.createTextNode(text.slice(at, f.start)))
      const a = document.createElement("a")
      a.href = f.url
      a.className = "text-primary underline underline-offset-2"
      a.textContent = text.slice(f.start, f.end)
      out.push(a)
      at = f.end
    }
    if (at < text.length) out.push(document.createTextNode(text.slice(at)))
    node.replaceWith(...out)
  }
}
