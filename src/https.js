const cp = require('child_process')
const fs = require('fs')

const CANDIDATES = ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/bin/tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']

let bin
function tailscaleBin() {
  if (bin !== undefined) return bin
  bin = null
  for (const c of CANDIDATES) {
    if (c !== 'tailscale' && !fs.existsSync(c)) continue
    try { cp.execFileSync(c, ['version'], { stdio: 'ignore', timeout: 5000, windowsHide: true }); bin = c; break } catch {  }
  }
  return bin
}

function run(args) {
  const b = tailscaleBin()
  if (!b) throw new Error('Tailscale isn\'t installed (or its command-line tool wasn\'t found)')
  return cp.execFileSync(b, args, { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
}

function status(port) {
  const out = { name: null, url: null, on: false }
  try {
    const s = JSON.parse(run(['status', '--json']))
    out.name = s.Self && typeof s.Self.DNSName === 'string' ? s.Self.DNSName.replace(/\.$/, '') : null
    if (out.name) out.url = 'https://' + out.name
  } catch { return out }
  try {
    const serve = run(['serve', 'status', '--json']).trim()
    out.on = !!serve && JSON.stringify(JSON.parse(serve)).includes('"http://127.0.0.1:' + port + '"')
  } catch {  }
  return out
}

function turnOn(port) { return run(['serve', '--bg', '--https=443', 'http://127.0.0.1:' + port]) }
function turnOff() { return run(['serve', '--https=443', 'off']) }

if (require.main === module) {
  const { PROXY_PORT, loadToken, DATA } = require('./server')
  const cmd = process.argv[2]
  try {
    if (cmd === 'on') {
      turnOn(PROXY_PORT)
      const s = status(PROXY_PORT)
      if (!s.on) throw new Error('Tailscale didn\'t take the setting')
      console.log('HTTPS is on. With the hub running, open this on your device (keep the link private):')
      console.log('  ' + s.url + '/?t=' + loadToken(DATA))
      console.log('Then use your browser\'s "Add to Home screen" (or "Install app") to keep it as an app.')
    } else if (cmd === 'off') {
      turnOff()
      console.log('HTTPS through Tailscale is off. The hub is still reachable at its Tailscale address, without HTTPS.')
    } else if (cmd === 'status') {
      const s = status(PROXY_PORT)
      console.log(s.on ? 'on: ' + s.url : 'off' + (s.name ? ' (it would be ' + s.url + ')' : ''))
    } else {
      console.log('Usage: node src/https.js on | off | status')
      process.exitCode = 1
    }
  } catch (e) {
    const why = String((e.stderr && e.stderr.toString().trim()) || e.message).split(/\r?\n/).slice(-3).join(' ')
    console.error('Couldn\'t ' + (cmd === 'on' ? 'turn HTTPS on' : cmd === 'off' ? 'turn HTTPS off' : 'check HTTPS') + ': ' + why)
    process.exitCode = 1
  }
}

module.exports = { status, turnOn, turnOff, tailscaleBin }
