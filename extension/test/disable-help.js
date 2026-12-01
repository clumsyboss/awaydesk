const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const path = require('path')
const copy = require('../lib/copy')
const { places } = require('../lib/places')
const { createLife } = require('../lib/life')

const lifeOf = (version, o) => createLife(places({ version, extensionPath: w.BUNDLE }), Object.assign({ startWaitMs: 30000 }, o || {}))
const CURRENT = path.join(w.ROOT, 'current.json')
const rec = () => copy.readCurrent(CURRENT)
const settingsText = () => { try { return fs.readFileSync(w.SETTINGS, 'utf8') } catch { return null } }
const ourHooks = () => /claude-hub\/hooks/.test(settingsText() || '')
const PIPE = path.join(w.DATA, 'pipe')
const devicesFile = path.join(w.DATA, 'devices.json')
const hubSrc = (f) => path.join(w.BUNDLE, 'hub', 'src', f)

function ownSettings() {
  fs.mkdirSync(path.dirname(w.SETTINGS), { recursive: true })
  fs.writeFileSync(w.SETTINGS, JSON.stringify({ model: 'my-own', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, null, 2))
}

function addDevices() {
  const { Devices } = require(hubSrc('devices.js'))
  const d = new Devices(devicesFile)
  d.add('iPhone · Safari', 'Mozilla/5.0 (iPhone)')
  d.add('Android · Chrome', 'Mozilla/5.0 (Linux; Android 14) Mobile')
  return d
}
const devicesJson = () => { try { return JSON.parse(fs.readFileSync(devicesFile, 'utf8')) } catch { return null } }
const deviceCount = () => { const j = devicesJson(); return j ? (Array.isArray(j) ? j : j.devices || []).length : 0 }

function ownAccess() {
  require(hubSrc('pipe/identity.js')).ensureIdentity(PIPE)
  fs.writeFileSync(path.join(PIPE, 'config.json'), JSON.stringify({ mode: 'own', enabled: true, relay: 'wss://relay.localhost:1', label: 'abcdefghij', domain: 'pc.localhost' }, null, 2))
}
const accessOn = () => { try { return JSON.parse(fs.readFileSync(path.join(PIPE, 'config.json'), 'utf8')).enabled === true } catch { return null } }

async function picture() {
  const r = rec() || {}
  const d = r.disabled ? Object.assign({}, r.disabled) : null
  if (d) delete d.at
  return { access: accessOn(), devices: deviceCount(), settings: settingsText(), shortcut: !!w.shortcut(), hub: await w.busy(), disabled: d, startWithWindows: r.startWithWindows, setUp: r.setUp, version: r.version }
}

function cutOff(version, what, step, state, tick) {
  return new Promise((resolve) => {
    const c = cp.spawn(process.execPath, [path.join(__dirname, 'disable-child.js'), version, what, step, state].concat(tick ? ['tick'] : []), { env: process.env, windowsHide: true })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.stderr.on('data', (d) => { out += d })
    c.on('close', (code) => {
      const line = out.split(/\r?\n/).find((l) => l.startsWith('RESULT '))
      resolve({ code, result: line ? JSON.parse(line.slice(7)) : null, out: out.slice(0, 800) })
    })
  })
}

function windows(n, version) {
  const at = Date.now() + 1500
  return Promise.all(Array.from({ length: n }, () => new Promise((resolve) => {
    const c = cp.spawn(process.execPath, [path.join(__dirname, 'window-child.js'), version, String(at)], { env: process.env, windowsHide: true })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.stderr.on('data', (d) => { out += d })
    c.on('close', () => {
      const line = out.split(/\r?\n/).find((l) => l.startsWith('RESULT '))
      resolve(line ? JSON.parse(line.slice(7)) : { result: 'crashed', out: out.slice(0, 800) })
    })
  })))
}

module.exports = { lifeOf, rec, CURRENT, settingsText, ourHooks, PIPE, devicesFile, hubSrc, ownSettings, addDevices, devicesJson, deviceCount, ownAccess, accessOn, picture, cutOff, windows }
