const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const LEFT_OUT = /^@anthropic-ai\/claude-agent-sdk-/

function fail(why) { console.error(why); process.exit(1) }

function locate(name, from) {
  const top = path.resolve(ROOT)
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (path.basename(dir) !== 'node_modules') {
      const p = path.join(dir, 'node_modules', ...name.split('/'))
      if (fs.existsSync(path.join(p, 'package.json'))) return p
    }
    if (dir === top || path.dirname(dir) === dir) return null
  }
}

function productionPackages() {
  const found = new Map()
  const walk = (dir, pkg, required) => {
    const deps = Object.assign({}, pkg.dependencies || {})
    const maybe = Object.assign({}, pkg.optionalDependencies || {}, pkg.peerDependencies || {})
    for (const [name, isRequired] of [...Object.keys(deps).map((n) => [n, true]), ...Object.keys(maybe).filter((n) => !deps[n]).map((n) => [n, false])]) {
      if (LEFT_OUT.test(name)) continue
      const at = locate(name, dir)
      if (!at) { if (isRequired && required) fail('A production package is not installed: ' + name + ' (needed by ' + (pkg.name || dir) + '). Run npm install first.'); continue }
      if (found.has(at)) continue
      found.set(at, name)
      walk(at, JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8')), true)
    }
  }
  walk(ROOT, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')), true)
  return found
}

function copyTree(from, to, skipNodeModules) {
  fs.mkdirSync(to, { recursive: true })
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (skipNodeModules && e.name === 'node_modules') continue
    const a = path.join(from, e.name)
    const b = path.join(to, e.name)
    if (e.isDirectory()) copyTree(a, b, false)
    else if (e.isFile()) fs.copyFileSync(a, b)
  }
}

function measure(dir) {
  let bytes = 0
  let files = 0
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { const m = measure(p); bytes += m.bytes; files += m.files } else if (e.isFile()) { bytes += fs.statSync(p).size; files++ }
  }
  return { bytes, files }
}

function newest(p) {
  let st
  try { st = fs.statSync(p) } catch { return 0 }
  if (!st.isDirectory()) return st.mtimeMs
  let t = 0
  for (const name of fs.readdirSync(p)) if (name !== 'node_modules') t = Math.max(t, newest(path.join(p, name)))
  return t
}

function staleWebApp(root) {
  const web = path.join(root, 'web')
  const built = path.join(web, 'dist', 'index.html')
  if (!fs.existsSync(built)) return 'The web app is not built (web/dist/index.html is missing). Run npm run build first.'
  if (!fs.existsSync(path.join(web, 'src'))) return null
  const sources = ['src', 'public', 'index.html', 'pair.html', 'package.json', 'vite.config.ts', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json']
  const latest = Math.max(...sources.map((s) => newest(path.join(web, s))))
  if (latest > fs.statSync(built).mtimeMs) return 'The web app is older than its sources (web/dist was built before the last change in web/). Run npm run build first.'
  return null
}

function assemble(dest) {
  const dist = path.join(ROOT, 'web', 'dist')
  const stale = staleWebApp(ROOT)
  if (stale) fail(stale)
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) fail('The folder is not empty: ' + dest)
  const packages = productionPackages()
  fs.mkdirSync(dest, { recursive: true })
  copyTree(path.join(ROOT, 'src'), path.join(dest, 'src'), true)
  copyTree(dist, path.join(dest, 'web', 'dist'), true)
  for (const [at] of packages) copyTree(at, path.join(dest, path.relative(ROOT, at)), true)
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  delete pkg.devDependencies
  if (pkg.scripts) { delete pkg.scripts.postinstall; delete pkg.scripts.build; delete pkg.scripts.test; delete pkg.scripts.assemble }
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
  for (const f of ['LICENSE', 'README.md']) if (fs.existsSync(path.join(ROOT, f))) fs.copyFileSync(path.join(ROOT, f), path.join(dest, f))
  return Object.assign({ dir: path.resolve(dest), packages: packages.size }, measure(dest))
}

module.exports = { assemble, productionPackages, staleWebApp }

if (require.main === module) {
  const args = process.argv.slice(2)
  const dest = args.find((a) => !a.startsWith('--'))
  if (!dest) fail('Usage: node scripts/assemble.js <empty folder> [--json]')
  const r = assemble(path.resolve(dest))
  if (args.includes('--json')) console.log(JSON.stringify(r))
  else console.log('Assembled the Hub in ' + r.dir + ': ' + (r.bytes / 1e6).toFixed(1) + ' MB in ' + r.files + ' files (' + r.packages + ' packages).')
}
