const os = require('os')
const path = require('path')

function nodeParts(platform) {
  return (platform || process.platform) === 'win32' ? ['node', 'node.exe'] : ['node', 'bin', 'node']
}

const MAC_AGENT = 'com.awaydeskapp.hub.plist'

function places(o) {
  o = o || {}
  const env = o.env || process.env
  const home = o.home || os.homedir()
  const platform = o.platform || process.platform
  const root = platform === 'win32'
    ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Awaydesk')
    : path.join(home, 'Library', 'Application Support', 'Awaydesk')
  const nodeIn = (dir) => path.join(dir, ...nodeParts(platform))
  const port = Number(env.CLAUDE_HUB_PORT) || 7311
  const p = {
    env,
    home,
    platform,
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
    nodeOf: (v) => nodeIn(path.join(root, v)),
  }
  if (p.extensionPath) {
    p.bundle = {
      dir: p.extensionPath,
      hub: path.join(p.extensionPath, 'hub'),
      node: nodeIn(p.extensionPath),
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

module.exports = { places, inside, nodeParts, MAC_AGENT }
