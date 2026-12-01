import fs from "node:fs"
import path from "node:path"

const list = path.join(import.meta.dirname, "..", "node_modules", ".cache", "bundled-modules.json")
let ids
try {
  ids = JSON.parse(fs.readFileSync(list, "utf8"))
} catch {
  console.error("check-one-react: no module list at " + list + " (did vite build run?)")
  process.exit(1)
}
const seen = new Map()
for (const id of ids) {
  const clean = id.split("?")[0].replaceAll("\\", "/")
  const key = clean.toLowerCase()
  if (!seen.has(key)) seen.set(key, new Set())
  seen.get(key).add(clean)
}
const doubled = [...seen.values()].filter((s) => s.size > 1)
const reacts = new Set(
  ids.filter((id) => /\/node_modules\/react(-dom)?\/[^?]*$/i.test(id.replaceAll("\\", "/"))).map((id) => id.replaceAll("\\", "/").replace(/\/node_modules\/(react(-dom)?)\/.*/i, "/node_modules/$1").toLowerCase())
)
if (doubled.length) {
  console.error("check-one-react: the same file is in the bundle under different spellings of its path:")
  for (const s of doubled.slice(0, 5)) console.error("  " + [...s].join("  vs  "))
  process.exit(1)
}
console.log("check-one-react: " + ids.length + " modules, each once; react copies: " + [...reacts].map((r) => path.basename(r)).join(", "))
