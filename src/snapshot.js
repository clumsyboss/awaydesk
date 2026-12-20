const cp = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { PlainError } = require('./localapps')

const SIZES = { 412: 915, 1280: 800 }
const KEEP_MS = 60 * 60 * 1000

function macBrowsers(home) {
  const apps = [['Microsoft Edge', 'Microsoft Edge'], ['Google Chrome', 'Google Chrome'], ['Brave Browser', 'Brave Browser'], ['Chromium', 'Chromium']]
  const tries = []
  for (const base of ['/Applications', path.join(home || os.homedir(), 'Applications')]) {
    for (const [app, exe] of apps) tries.push(path.join(base, app + '.app', 'Contents', 'MacOS', exe))
  }
  return tries
}

function browserBin() {
  if (process.platform === 'darwin') return macBrowsers().find((p) => fs.existsSync(p)) || null
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)
  const tries = []
  for (const base of pf) tries.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  for (const base of pf) tries.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  return tries.find((p) => fs.existsSync(p)) || null
}

function pngSize(buf) {
  if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('ascii', 12, 16) !== 'IHDR') return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

class Snapshots {
  constructor(o) {
    const opts = o || {}
    this.dir = opts.dir
    this.bin = opts.bin === undefined ? browserBin : () => opts.bin
    this.run = opts.run || ((bin, args, ms) => new Promise((resolve, reject) => {
      cp.execFile(bin, args, { windowsHide: true, timeout: ms, killSignal: 'SIGKILL' }, (err) => (err ? reject(err) : resolve()))
    }))
    this.keepMs = opts.keepMs || KEEP_MS
    this.timeoutMs = opts.timeoutMs || 20000
    this.now = opts.now || Date.now
    this.tmp = opts.tmp || os.tmpdir()
    this.working = false
    this.log = opts.log || (() => {})
  }

  prune(current) {
    let names = []
    try { names = fs.readdirSync(this.dir) } catch { return }
    for (const n of names) {
      if (!/^[0-9a-f]{32}\.png$/.test(n)) continue
      const p = path.join(this.dir, n)
      try { if (this.now() - fs.statSync(p).mtimeMs > this.keepMs) fs.unlinkSync(p) } catch {  }
    }
    let tmp = []
    try { tmp = fs.readdirSync(this.tmp) } catch { return }
    for (const n of tmp) {
      if (!/^claude-hub-snap-[A-Za-z0-9]{6}$/.test(n)) continue
      const p = path.join(this.tmp, n)
      if (p === current) continue
      try { if (this.now() - fs.statSync(p).mtimeMs > this.keepMs) fs.rmSync(p, { recursive: true, force: true }) } catch {  }
    }
  }

  file(id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return null
    const p = path.join(this.dir, id + '.png')
    try { const st = fs.statSync(p); return this.now() - st.mtimeMs > this.keepMs ? null : { path: p, size: st.size } } catch { return null }
  }

  async take(url, width) {
    if (!SIZES[width]) throw new PlainError('That picture size isn’t offered.')
    if (this.working) throw new PlainError('A picture is being taken already. Try again in a moment.')
    const bin = this.bin()
    if (!bin) throw new PlainError('Neither Edge nor Chrome was found on this PC.')
    this.working = true
    const profile = fs.mkdtempSync(path.join(this.tmp, 'claude-hub-snap-'))
    const id = crypto.randomBytes(16).toString('hex')
    const shot = path.join(profile, 'shot.png')
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      this.prune(profile)
      const args = ['--headless=new', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--disable-sync', '--disable-background-networking', '--hide-scrollbars', '--mute-audio', '--disable-gpu',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--no-proxy-server',
        '--virtual-time-budget=4000', '--window-size=' + width + ',' + SIZES[width], '--screenshot=' + shot, url]
      try { await this.run(bin, args, this.timeoutMs) } catch (e) {
        if (!fs.existsSync(shot)) { this.log('snapshot failed: ' + (e.killed ? 'took too long' : e.message)); throw new PlainError(e.killed ? 'The page took too long to load.' : 'The picture couldn’t be taken.') }
      }
      let buf
      try { buf = fs.readFileSync(shot) } catch { throw new PlainError('The picture couldn’t be taken.') }
      const size = pngSize(buf)
      if (!size) throw new PlainError('The picture couldn’t be taken.')
      fs.writeFileSync(path.join(this.dir, id + '.png'), buf)
      return { id, width: size.width, height: size.height }
    } finally {
      this.working = false
      const gone = (n) => fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }, (err) => { if (err && n) setTimeout(() => gone(n - 1), 1000) })
      gone(5)
    }
  }
}

module.exports = { Snapshots, pngSize, browserBin, macBrowsers, SIZES }
