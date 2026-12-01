const cp = require('child_process')
const fs = require('fs')
const path = require('path')

function vscode() {
  const dirs = [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft VS Code')].filter(Boolean)
  for (const dir of dirs) {
    const exe = path.join(dir, 'Code.exe')
    if (!fs.existsSync(exe)) continue
    let cli = null
    try {
      const m = /"%~dp0\.\.\\([^"%]+\\cli\.js)"/i.exec(fs.readFileSync(path.join(dir, 'bin', 'code.cmd'), 'utf8'))
      if (m) cli = path.join(dir, m[1])
    } catch {  }
    if (!cli || !fs.existsSync(cli)) cli = path.join(dir, 'resources', 'app', 'out', 'cli.js')
    if (fs.existsSync(cli)) return { exe, cli }
  }
  return null
}

function run(file, args, env) {
  return new Promise((resolve, reject) => {
    const child = cp.execFile(file, args, { windowsHide: true, timeout: 30000, env }, (err) => (err ? reject(err) : resolve()))
    child.on('error', reject)
  })
}

async function openFile(file, line) {
  const v = vscode()
  if (!v) throw new Error('VS Code wasn’t found on this PC.')
  const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
  delete env.VSCODE_DEV
  return run(v.exe, [v.cli, '-g', file + ':' + line], env)
}

function openUrl(href) {
  const rundll = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe')
  return run(rundll, ['url.dll,FileProtocolHandler', href])
}

module.exports = { openFile, openUrl, vscode }
