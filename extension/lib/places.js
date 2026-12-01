const os = require('os')
const path = require('path')

function places(o) {
  o = o || {}
  const env = o.env || process.env
  const home = o.home || os.homedir()
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  const root = path.join(local, 'Awaydesk')
  const port = Number(env.CLAUDE_HUB_PORT) || 7311
  const p = {
    env,
    home,
    version: o.version || null,
    extensionPath: o.extensionPath || null,
    root,
    current: path.join(root, 'current.json'),
    lock: path.join(root, '.lock'),
    marker: path.join(root, 'uninstall.json'),
    data: env.CLAUDE_HUB_HOME || path.join(home, '.claude-hub'),
    made: path.join(env.CLAUDE_HUB_HOME || path.join(home, '.claude-hub'), 'made-by-awaydesk'),
    port,
    proxyPort: Number(env.CLAUDE_HUB_PROXY_PORT) || port + 1,
    copy: (v) => path.join(root, v),
    hubOf: (v) => path.join(root, v, 'hub'),
    nodeOf: (v) => path.join(root, v, 'node', 'node.exe'),
  }
  if (p.extensionPath) {
    p.bundle = {
      dir: p.extensionPath,
      hub: path.join(p.extensionPath, 'hub'),
      node: path.join(p.extensionPath, 'node', 'node.exe'),
      manifest: path.join(p.extensionPath, 'files.json'),
    }
  }
  return p
}

function inside(file, dir) {
  if (!file || !dir) return false
  const norm = (s) => path.resolve(String(s)).replace(/[\\/]+$/, '').toLowerCase()
  const f = norm(file)
  const d = norm(dir)
  return f.startsWith(d + path.sep.toLowerCase()) || f.startsWith(d + '/')
}

module.exports = { places, inside }
