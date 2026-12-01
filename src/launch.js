const cp = require('child_process')
const net = require('net')
const path = require('path')

const SERVER = path.join(__dirname, 'server.js')
const PORT = Number(process.env.CLAUDE_HUB_PORT) || 7311

let finishing = false
try { finishing = require('./uninstall-finish').atStart(path.join(__dirname, '..')) } catch {  }

if (finishing) process.exit(0)
const s = net.connect({ host: '127.0.0.1', port: PORT })
const go = (busy) => {
  s.destroy()
  if (!busy) {
    cp.spawn(process.execPath, [SERVER, '--background'], { cwd: path.join(__dirname, '..'), detached: true, stdio: 'ignore', windowsHide: true }).unref()
  }
  process.exit(0)
}
s.once('connect', () => go(true))
s.once('error', () => go(false))
s.setTimeout(1500, () => go(false))
