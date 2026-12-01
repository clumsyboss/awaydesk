import fs from "node:fs"
import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

const HERE = fs.realpathSync.native(import.meta.dirname)
process.chdir(HERE)

const listModules = (): Plugin => ({
  name: "list-bundled-modules",
  generateBundle(_options, bundle) {
    const ids = new Set<string>()
    for (const file of Object.values(bundle))
      if (file.type === "chunk") for (const id of file.moduleIds) ids.add(id)
    const out = path.join(HERE, "node_modules", ".cache", "bundled-modules.json")
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, JSON.stringify([...ids]))
  },
})

export default defineConfig({
  root: HERE,
  plugins: [react(), tailwindcss(), listModules()],
  resolve: {
    alias: {
      "@": path.resolve(HERE, "./src"),
    },
  },
  build: {
    rollupOptions: {
      input: {
        app: path.resolve(HERE, "index.html"),
        pair: path.resolve(HERE, "pair.html"),
      },
    },
  },
})
