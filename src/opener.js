const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const EDITORS = [
  { name: 'VS Code', win: ['Microsoft VS Code'], exe: 'Code.exe', cmd: 'code.cmd', mac: 'Visual Studio Code.app' },
  { name: 'VS Code Insiders', win: ['Microsoft VS Code Insiders'], exe: 'Code - Insiders.exe', cmd: 'code-insiders.cmd', mac: 'Visual Studio Code - Insiders.app' },
  { name: 'Cursor', win: ['cursor', 'Cursor'], exe: 'Cursor.exe', cmd: 'cursor.cmd', mac: 'Cursor.app' },
  { name: 'Windsurf', win: ['Windsurf'], exe: 'Windsurf.exe', cmd: 'windsurf.cmd', mac: 'Windsurf.app' },
  { name: 'VSCodium', win: ['VSCodium'], exe: 'VSCodium.exe', cmd: 'codium.cmd', mac: 'VSCodium.app' },
]
const MAC_PROGRAMS = ['Electron', 'Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium']

function editors(o) {
  const opt = o || {}
  const platform = opt.platform || process.platform
  const env = opt.env || process.env
  const home = opt.home || os.homedir()
  const exists = opt.exists || fs.existsSync
  const read = opt.read || ((f) => fs.readFileSync(f, 'utf8'))
  const P = platform === 'win32' ? path.win32 : path.posix
  const out = []
  for (const e of EDITORS) {
    if (platform === 'darwin') {
      for (const base of ['/Applications', P.join(home, 'Applications')]) {
        const contents = P.join(base, e.mac, 'Contents')
        const cli = P.join(contents, 'Resources', 'app', 'out', 'cli.js')
        if (!exists(cli)) continue
        const exe = MAC_PROGRAMS.map((n) => P.join(contents, 'MacOS', n)).find((f) => exists(f))
        if (exe) { out.push({ name: e.name, exe, cli }); break }
      }
      continue
    }
    if (platform !== 'win32') continue
    const dirs = []
    for (const w of e.win) {
      if (env.LOCALAPPDATA) dirs.push(P.join(env.LOCALAPPDATA, 'Programs', w))
      if (env.ProgramFiles) dirs.push(P.join(env.ProgramFiles, w))
    }
    for (const dir of dirs) {
      const exe = P.join(dir, e.exe)
      if (!exists(exe)) continue
      let cli = null
      try {
        const m = /"%~dp0\.\.\\([^"%]+\\cli\.js)"/i.exec(read(P.join(dir, 'bin', e.cmd)))
        if (m) cli = P.join(dir, m[1])
      } catch {  }
      if (!cli || !exists(cli)) cli = P.join(dir, 'resources', 'app', 'out', 'cli.js')
      if (exists(cli)) { out.push({ name: e.name, exe, cli }); break }
    }
  }
  return out
}

function vscode(o) { return editors(o)[0] || null }

function run(file, args, env) {
  return new Promise((resolve, reject) => {
    const child = cp.execFile(file, args, { windowsHide: true, timeout: 30000, env }, (err) => (err ? reject(err) : resolve()))
    child.on('error', reject)
  })
}

async function openFile(file, line) {
  const v = vscode()
  if (!v) throw new Error('No editor was found on this PC (VS Code, Cursor, Windsurf or VSCodium).')
  const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
  delete env.VSCODE_DEV
  return run(v.exe, [v.cli, '-g', file + ':' + line], env)
}

function urlCommand(href, platform) {
  if ((platform || process.platform) === 'darwin') return { file: '/usr/bin/open', args: [href] }
  return { file: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), args: ['url.dll,FileProtocolHandler', href] }
}

function openUrl(href) {
  const c = urlCommand(href)
  return run(c.file, c.args)
}

module.exports = { openFile, openUrl, vscode, editors, urlCommand, EDITORS }
