const CLASS = /^hljs-[a-z0-9_-]+$/

export function splitLines(nodes) {
  const lines = [[]]
  const walk = (list, cls) => {
    for (const n of list) {
      if (!n) continue
      if (n.type === "text") {
        const parts = String(n.value).split("\n")
        parts.forEach((part, i) => {
          if (i > 0) lines.push([])
          if (part) lines[lines.length - 1].push(cls ? { text: part, cls } : { text: part })
        })
      } else if (n.type === "element") {
        const names = n.properties && Array.isArray(n.properties.className) ? n.properties.className : []
        const mine = names.find((c) => typeof c === "string" && CLASS.test(c))
        walk(n.children || [], mine || cls)
      }
    }
  }
  walk(nodes, null)
  return lines
}

export function plainLines(text) {
  return String(text ?? "").split("\n").map((t) => (t ? [{ text: t }] : []))
}

export function appendPieces(into, pieces, doc = document) {
  for (const p of pieces) {
    if (p.cls && CLASS.test(p.cls)) {
      const s = doc.createElement("span")
      s.className = p.cls
      s.textContent = p.text
      into.append(s)
    } else into.append(doc.createTextNode(p.text))
  }
}
