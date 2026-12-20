const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')

const WIN = process.platform === 'win32'
const OFF = 'Turned off in Settings'
const KEYS = ['screen', 'clipboard', 'actions', 'clipboardPipe']
const DEFAULTS = { screen: false, clipboard: true, actions: false, clipboardPipe: false }
const ALL_OFF = { screen: false, clipboard: false, actions: false, clipboardPipe: false }
const PIPE_ONLY_OFF = 'Over the internet connection this can only be turned off. Turn it on at the PC or over Tailscale.'
const PS_TIMEOUT_MS = 10000
const KEEP_MS = 10 * 60 * 1000
const KEEP_PICTURES = 20
const MAX_SIDE = 2560
const CLIP_MAX = 1024 * 1024
const CLIP_SET_MAX = 200 * 1024
const CLIP_IMAGE_MAX = 20 * 1024 * 1024
const SHOT_EVERY_MS = 2000
const CLIP_EVERY_MS = 1000

const SYSTEM32 = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32')
const POWERSHELL = WIN ? path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe'
const TASKKILL = WIN ? path.join(SYSTEM32, 'taskkill.exe') : 'taskkill'
const CMD = WIN ? path.join(SYSTEM32, 'cmd.exe') : 'cmd.exe'
const MAC = { screencapture: '/usr/sbin/screencapture', sips: '/usr/bin/sips', profiler: '/usr/sbin/system_profiler', pbpaste: '/usr/bin/pbpaste',
  pbcopy: '/usr/bin/pbcopy', osascript: '/usr/bin/osascript' }
const MAC_TEXT_ENV = { LANG: 'en_US.UTF-8', LC_CTYPE: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' }

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid + '.tmp'
  try {
    fs.writeFileSync(tmp, text)
    fs.renameSync(tmp, file)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch {  }
    throw e
  }
}

class PcError extends Error {}

class PcAccess {
  constructor(file, o) {
    this.file = file
    this.log = (o && o.log) || (() => {})
    this.state = Object.assign({}, DEFAULTS)
    this.note = null
    let text = null
    try { text = fs.readFileSync(file, 'utf8') } catch (e) {
      if (!e || e.code !== 'ENOENT') this.damaged('could not read ' + path.basename(file) + ': ' + ((e && e.message) || e))
    }
    if (text != null) {
      let saved = null
      try { saved = JSON.parse(text) } catch {  }
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) this.damaged(path.basename(file) + ' is damaged')
      else for (const k of KEYS) if (typeof saved[k] === 'boolean') this.state[k] = saved[k]
    }
  }
  damaged(why) {
    this.state = Object.assign({}, ALL_OFF)
    this.note = 'The settings for This PC couldn’t be read, so everything was turned off. Turn on again what you want.'
    this.log('This PC: ' + why + ', so screen, clipboard and scripts are all off')
  }
  get() { return Object.assign({}, this.state, this.note ? { note: this.note } : {}) }
  on(k, via) {
    if (via === 'pipe' && k === 'clipboard') return this.state.clipboard === true && this.state.clipboardPipe === true
    return this.state[k] === true
  }
  set(changes, via) {
    const next = Object.assign({}, this.state)
    const changed = {}
    if (via === 'pipe' && changes && KEYS.some((k) => changes[k] === true && this.state[k] !== true)) throw new PcError(PIPE_ONLY_OFF)
    for (const k of KEYS) {
      if (changes && typeof changes[k] === 'boolean' && changes[k] !== next[k]) { next[k] = changes[k]; changed[k] = changes[k] }
    }
    if (changed.clipboard === false && next.clipboardPipe === true) {
      next.clipboardPipe = false
      if (this.state.clipboardPipe === true) changed.clipboardPipe = false; else delete changed.clipboardPipe
    }
    const asked = changes && KEYS.some((k) => typeof changes[k] === 'boolean')
    if (Object.keys(changed).length || (this.note && asked)) {
      try { writeAtomic(this.file, JSON.stringify(next, null, 2)) } catch (e) {
        this.log('This PC: could not save the switches: ' + ((e && e.message) || e))
        throw new PcError('Couldn’t save the setting on the PC, so it wasn’t changed.')
      }
      this.state = next
      this.note = null
    }
    return changed
  }
}

function powershell(script, opts) {
  const o = opts || {}
  return new Promise((resolve, reject) => {
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
    const child = execFile(POWERSHELL, args, {
      env: Object.assign({}, process.env, o.env || {}), timeout: o.timeout || PS_TIMEOUT_MS, windowsHide: true,
      maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout, stderr })))
    child.stdin.on('error', () => {})
    child.stdin.end(typeof o.stdin === 'string' ? Buffer.from(o.stdin, 'utf8') : undefined)
  })
}

function runFile(file, args, opts) {
  const o = opts || {}
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      env: Object.assign({}, process.env, o.env || {}), timeout: o.timeout || PS_TIMEOUT_MS, windowsHide: true,
      maxBuffer: o.maxBuffer || 8 * 1024 * 1024, encoding: 'utf8',
    }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout, stderr })))
    child.stdin.on('error', () => {})
    child.stdin.end(typeof o.stdin === 'string' ? Buffer.from(o.stdin, 'utf8') : undefined)
  })
}

const MAC_CLIP_IMAGE = 'try\n' +
  '  set d to the clipboard as \u00ABclass PNGf\u00BB\n' +
  'on error\n' +
  '  return "none"\n' +
  'end try\n' +
  'set f to open for access (POSIX file (system attribute "HUB_PC_OUT")) with write permission\n' +
  'try\n' +
  '  set eof f to 0\n' +
  '  write d to f\n' +
  'end try\n' +
  'close access f\n' +
  'return "image"\n'

function sipsSize(out) {
  const w = /pixelWidth:\s*(\d+)/.exec(String(out || ''))
  const h = /pixelHeight:\s*(\d+)/.exec(String(out || ''))
  return { width: w ? Number(w[1]) : 0, height: h ? Number(h[1]) : 0 }
}

function macScreens(json) {
  let j
  try { j = JSON.parse(String(json || '')) } catch { return [] }
  const list = []
  for (const gpu of (j && Array.isArray(j.SPDisplaysDataType) ? j.SPDisplaysDataType : [])) {
    for (const d of (gpu && Array.isArray(gpu.spdisplays_ndrvs) ? gpu.spdisplays_ndrvs : [])) {
      const m = /(\d+)\s*x\s*(\d+)/.exec(String(d._spdisplays_pixels || d._spdisplays_resolution || d.spdisplays_resolution || ''))
      list.push({ width: m ? Number(m[1]) : 0, height: m ? Number(m[2]) : 0, primary: d.spdisplays_main === 'spdisplays_yes' })
    }
  }
  list.sort((a, b) => (b.primary ? 1 : 0) - (a.primary ? 1 : 0))
  return list.map((s, i) => Object.assign({ id: String(i + 1) }, s))
}

const DPI = "Add-Type -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); " +
  "[DllImport(\"user32.dll\")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);' -Name Dpi -Namespace HubPc | Out-Null\n" +
  '$perMonitor = $false; try { $perMonitor = [HubPc.Dpi]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { }\n' +
  'if (-not $perMonitor) { [HubPc.Dpi]::SetProcessDPIAware() | Out-Null }\n'

const SCREEN_LIST = "$ErrorActionPreference = 'Stop'\n" + DPI +
  'Add-Type -AssemblyName System.Windows.Forms\n' +
  '$i = 0\n' +
  '$list = foreach ($s in [System.Windows.Forms.Screen]::AllScreens) { $i++; [pscustomobject]@{ id = [string]$i; width = $s.Bounds.Width; height = $s.Bounds.Height; primary = [bool]$s.Primary } }\n' +
  'ConvertTo-Json -Compress -InputObject @($list)\n'

const SCREEN_SHOT = "$ErrorActionPreference = 'Stop'\n" + DPI +
  'Add-Type -AssemblyName System.Windows.Forms, System.Drawing\n' +
  "if ($env:HUB_PC_SCREEN -eq 'all') { $b = [System.Windows.Forms.SystemInformation]::VirtualScreen }\n" +
  "else { $all = [System.Windows.Forms.Screen]::AllScreens; $n = [int]$env:HUB_PC_SCREEN; if ($n -lt 1 -or $n -gt $all.Length) { throw 'no such screen' }; $b = $all[$n - 1].Bounds }\n" +
  '$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height\n' +
  '$g = [System.Drawing.Graphics]::FromImage($bmp)\n' +
  '$g.CopyFromScreen($b.X, $b.Y, 0, 0, $b.Size)\n' +
  '$g.Dispose()\n' +
  '$black = $true\n' +
  '$W = $bmp.Width; $H = $bmp.Height\n' +
  'for ($yy = 0; $yy -lt 32 -and $black; $yy++) { for ($xx = 0; $xx -lt 32; $xx++) {\n' +
  '  $p = $bmp.GetPixel([int][Math]::Floor(($xx + 0.5) * $W / 32), [int][Math]::Floor(($yy + 0.5) * $H / 32))\n' +
  '  if ($p.R -ne 0 -or $p.G -ne 0 -or $p.B -ne 0) { $black = $false; break } } }\n' +
  '$w = $b.Width; $h = $b.Height; $long = [Math]::Max($w, $h)\n' +
  'if ($long -gt ' + MAX_SIDE + ') {\n' +
  '  $w = [int][Math]::Round($w * ' + MAX_SIDE + ' / $long); $h = [int][Math]::Round($h * ' + MAX_SIDE + ' / $long)\n' +
  '  $small = New-Object System.Drawing.Bitmap $w, $h\n' +
  '  $g2 = [System.Drawing.Graphics]::FromImage($small)\n' +
  "  $g2.InterpolationMode = 'HighQualityBicubic'\n" +
  '  $g2.DrawImage($bmp, 0, 0, $w, $h)\n' +
  '  $g2.Dispose(); $bmp.Dispose(); $bmp = $small\n' +
  '}\n' +
  '$bmp.Save($env:HUB_PC_OUT, [System.Drawing.Imaging.ImageFormat]::Png)\n' +
  '$bmp.Dispose()\n' +
  'ConvertTo-Json -Compress @{ width = $w; height = $h; black = $black }\n'

const CLIP_GET = "$ErrorActionPreference = 'Stop'\n" +
  'Add-Type -AssemblyName System.Windows.Forms, System.Drawing\n' +
  '$img = Get-Clipboard -Format Image\n' +
  'if ($img) { $img.Save($env:HUB_PC_OUT, [System.Drawing.Imaging.ImageFormat]::Png); ConvertTo-Json -Compress @{ kind = \'image\'; width = $img.Width; height = $img.Height }; exit }\n' +
  '$t = Get-Clipboard -Raw\n' +
  "if ($null -eq $t -or $t.Length -eq 0) { ConvertTo-Json -Compress @{ kind = 'empty' }; exit }\n" +
  '$cut = $false\n' +
  'if ($t.Length -gt ' + CLIP_MAX + ') { $t = $t.Substring(0, ' + CLIP_MAX + '); $cut = $true }\n' +
  "ConvertTo-Json -Compress @{ kind = 'text'; b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t)); cut = $cut }\n"

const CLIP_SET_READ = "$ErrorActionPreference = 'Stop'\n" +
  '$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), (New-Object System.Text.UTF8Encoding $false))\n' +
  '$t = $in.ReadToEnd()\n'
const CLIP_SET = CLIP_SET_READ + 'Set-Clipboard -Value $t\n'

class Pictures {
  constructor(dir, o) {
    this.dir = dir
    this.keepMs = (o && o.keepMs) || KEEP_MS
    this.max = (o && o.max) || KEEP_PICTURES
    this.items = new Map()
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  }
    fs.mkdirSync(dir, { recursive: true })
    this.timer = setInterval(() => this.sweep(), Math.min(60000, this.keepMs))
    this.timer.unref()
  }
  make(kind) {
    const id = crypto.randomBytes(16).toString('hex')
    const p = { kind, file: path.join(this.dir, kind + '-' + id + '.png'), at: Date.now() }
    return { id, p }
  }
  keep(id, p) {
    this.items.set(id, p)
    while (this.items.size > this.max) {
      const [oldId, old] = this.items.entries().next().value
      this.items.delete(oldId)
      this.drop(old.file)
    }
  }
  drop(file) { try { fs.unlinkSync(file) } catch {  } }
  dropKind(kind) {
    for (const [id, p] of this.items) if (p.kind === kind) { this.items.delete(id); this.drop(p.file) }
  }
  get(kind, id) {
    const p = typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) ? this.items.get(id) : null
    if (!p || p.kind !== kind) return null
    if (Date.now() - p.at > this.keepMs) { this.items.delete(id); this.drop(p.file); return null }
    return p.file
  }
  sweep() {
    for (const [id, p] of this.items) if (Date.now() - p.at > this.keepMs) { this.items.delete(id); this.drop(p.file) }
  }
  close() { clearInterval(this.timer); for (const p of this.items.values()) this.drop(p.file); this.items.clear() }
}

const MAC_EDITORS = {
  'com.microsoft.VSCode': 'Visual Studio Code', 'com.microsoft.VSCodeInsiders': 'Visual Studio Code - Insiders',
  'com.todesktop.230313mzl4w4u92': 'Cursor', 'com.exafunction.windsurf': 'Windsurf', 'com.vscodium': 'VSCodium',
}
const MAC_LAUNCH_AGENT = 'com.awaydeskapp.hub'

function screenApp(env) {
  const e = env || {}
  if (e.XPC_SERVICE_NAME === MAC_LAUNCH_AGENT) return 'node (Awaydesk’s own, as it started when you logged in)'
  const name = MAC_EDITORS[e.__CFBundleIdentifier]
  if (name) return name + ' (Awaydesk was started from it)'
  return 'the editor Awaydesk was started from (Visual Studio Code, Cursor...) or, after you logged in again, for node'
}

class PcScreen {
  constructor(o) {
    this.access = o.access
    this.run = o.run || powershell
    this.platform = o.windows === true ? 'win32' : o.platform || (o.windows === false ? 'none' : process.platform)
    this.windows = this.platform === 'win32'
    this.mac = this.platform === 'darwin'
    this.env = o.env || process.env
    this.exec = o.exec || runFile
    this.pictures = new Pictures(o.dir, { keepMs: o.keepMs, max: o.keepPictures })
    this.everyMs = o.shotEveryMs != null ? o.shotEveryMs : SHOT_EVERY_MS
    this.clipEveryMs = o.clipEveryMs != null ? o.clipEveryMs : CLIP_EVERY_MS
    this.imageMax = o.clipImageMax || CLIP_IMAGE_MAX
    this.lastShot = new Map()
    this.lastClip = new Map()
    this.busy = { screen: false, clip: false }
  }
  need(k, via) {
    if (!this.access.on(k, via)) throw new PcError(OFF)
    if (!this.windows && !this.mac) throw new PcError('This works only on a Windows PC or a Mac.')
  }
  async once(which, fn) {
    if (this.busy[which]) throw new PcError('The PC is busy with the last one. Try again in a moment.')
    this.busy[which] = true
    try { return await fn() } finally { this.busy[which] = false }
  }
  switched(changed) {
    if (changed && changed.screen === false) this.pictures.dropKind('screen')
    if (changed && changed.clipboard === false) this.pictures.dropKind('clip')
  }

  async screenList() {
    this.need('screen')
    let list
    try {
      if (this.mac) {
        list = macScreens((await this.exec(MAC.profiler, ['SPDisplaysDataType', '-json'], { timeout: 20000 })).stdout)
        if (!list.length) list = [{ id: '1', width: 0, height: 0, primary: true }]
      } else {
      const r = await this.run(SCREEN_LIST, { timeout: PS_TIMEOUT_MS })
      list = JSON.parse(String(r.stdout).trim())
      }
    } catch { throw new PcError('Couldn’t list the PC’s screens.') }
    if (!Array.isArray(list)) list = [list]
    const screens = list.filter((s) => s && /^\d{1,2}$/.test(String(s.id))).map((s) => ({
      id: String(s.id), name: 'Screen ' + s.id + (s.primary ? ' (main)' : ''), width: Number(s.width) || 0, height: Number(s.height) || 0, primary: !!s.primary,
    }))
    return { screens }
  }

  async screenShot(device, screen) {
    this.need('screen')
    const which = screen == null || screen === '' ? 'all' : String(screen)
    if (!/^(all|\d{1,2})$/.test(which)) throw new PcError('There’s no such screen.')
    const dev = device || '?'
    const last = this.lastShot.get(dev) || 0
    if (Date.now() - last < this.everyMs) throw new PcError('Wait a moment before the next picture.')
    return this.once('screen', async () => {
      this.lastShot.set(dev, Date.now())
      const { id, p } = this.pictures.make('screen')
      let out
      try {
        if (this.mac) out = await this.macShot(which, p.file)
        else {
        const r = await this.run(SCREEN_SHOT, { env: { HUB_PC_SCREEN: which, HUB_PC_OUT: p.file }, timeout: PS_TIMEOUT_MS })
        out = JSON.parse(String(r.stdout).trim())
        }
        if (!fs.statSync(p.file).isFile()) throw new Error('no picture')
      } catch {
        this.pictures.drop(p.file)
        throw new PcError(this.mac ? 'Couldn’t take a picture of the screen. On the Mac, allow Screen Recording for ' + screenApp(this.env) + ' in System Settings, Privacy & Security.'
          : 'Couldn’t take a picture of the screen. The PC may be locked, or showing a security prompt.')
      }
      if (!this.access.on('screen')) { this.pictures.drop(p.file); throw new PcError(OFF) }
      p.at = Date.now()
      this.pictures.keep(id, p)
      const shot = { id, width: Number(out.width) || 0, height: Number(out.height) || 0, takenAt: p.at }
      if (out.black === true) {
        shot.black = true
        shot.note = 'The picture is black: the PC is probably locked, or showing a security prompt.'
      }
      return shot
    })
  }

  async clipGet(device, via) {
    this.need('clipboard', via)
    const dev = device || '?'
    const last = this.lastClip.get(dev) || 0
    if (Date.now() - last < this.clipEveryMs) throw new PcError('Wait a moment before reading the clipboard again.')
    return this.once('clip', async () => {
      this.lastClip.set(dev, Date.now())
      const { id, p } = this.pictures.make('clip')
      let out
      try {
        if (this.mac) out = await this.macClipGet(p.file)
        else {
        const r = await this.run(CLIP_GET, { env: { HUB_PC_OUT: p.file }, timeout: PS_TIMEOUT_MS })
        out = JSON.parse(String(r.stdout).trim())
        }
      } catch {
        this.pictures.drop(p.file)
        throw new PcError('Couldn’t read the PC’s clipboard. A very large picture on it may take too long.')
      }
      if (out && out.kind === 'image') {
        let size = -1
        try { const st = fs.statSync(p.file); if (st.isFile()) size = st.size } catch {  }
        if (size < 0) { this.pictures.drop(p.file); throw new PcError('Couldn’t read the picture on the PC’s clipboard.') }
        if (size > this.imageMax) { this.pictures.drop(p.file); throw new PcError('The picture on the PC’s clipboard is too big (the most is 20 MB).') }
        if (!this.access.on('clipboard', via)) { this.pictures.drop(p.file); throw new PcError(OFF) }
        p.at = Date.now()
        this.pictures.keep(id, p)
        return { kind: 'image', id, width: Number(out.width) || 0, height: Number(out.height) || 0 }
      }
      this.pictures.drop(p.file)
      if (out && out.kind === 'text' && typeof out.b64 === 'string') {
        let buf = Buffer.from(out.b64, 'base64')
        let cut = out.cut === true
        if (buf.length > CLIP_MAX) { buf = buf.subarray(0, CLIP_MAX); cut = true }
        let text = buf.toString('utf8')
        if (cut) text = text.replace(/\uFFFD$/, '')
        return cut ? { kind: 'text', text, cut: true } : { kind: 'text', text }
      }
      return { kind: 'empty' }
    })
  }

  async clipSet(text, via) {
    this.need('clipboard', via)
    if (typeof text !== 'string' || !text) throw new PcError('There’s nothing to copy.')
    if (Buffer.byteLength(text, 'utf8') > CLIP_SET_MAX) throw new PcError('That’s too long to copy to the PC (the most is 200 KB).')
    return this.once('clip', async () => {
      try {
        if (this.mac) await this.exec(MAC.pbcopy, [], { stdin: text, env: MAC_TEXT_ENV, timeout: PS_TIMEOUT_MS })
        else await this.run(CLIP_SET, { stdin: text, timeout: PS_TIMEOUT_MS })
      } catch { throw new PcError('Couldn’t copy it to the PC’s clipboard.') }
      return {}
    })
  }

  async macShot(which, file) {
    const args = ['-x', '-t', 'png']
    if (which !== 'all') args.push('-D', which)
    await this.exec(MAC.screencapture, args.concat([file]), { timeout: PS_TIMEOUT_MS })
    let size = sipsSize((await this.exec(MAC.sips, ['-g', 'pixelWidth', '-g', 'pixelHeight', file], { timeout: PS_TIMEOUT_MS })).stdout)
    if (Math.max(size.width, size.height) > MAX_SIDE) {
      await this.exec(MAC.sips, ['-Z', String(MAX_SIDE), file], { timeout: PS_TIMEOUT_MS })
      size = sipsSize((await this.exec(MAC.sips, ['-g', 'pixelWidth', '-g', 'pixelHeight', file], { timeout: PS_TIMEOUT_MS })).stdout)
    }
    return { width: size.width, height: size.height, black: false }
  }

  async macClipGet(file) {
    const img = await this.exec(MAC.osascript, ['-'], { stdin: MAC_CLIP_IMAGE, env: { HUB_PC_OUT: file }, timeout: PS_TIMEOUT_MS })
    if (String(img.stdout).trim() === 'image') {
      const size = sipsSize((await this.exec(MAC.sips, ['-g', 'pixelWidth', '-g', 'pixelHeight', file], { timeout: PS_TIMEOUT_MS })).stdout)
      return { kind: 'image', width: size.width, height: size.height }
    }
    const t = await this.exec(MAC.pbpaste, [], { env: MAC_TEXT_ENV, timeout: PS_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 })
    const buf = Buffer.from(String(t.stdout || ''), 'utf8')
    if (!buf.length) return { kind: 'empty' }
    return { kind: 'text', b64: buf.toString('base64'), cut: false }
  }

  close() { this.pictures.close() }
}

module.exports = { PcAccess, PcScreen, PcError, Pictures, powershell, runFile, macScreens, screenApp, sipsSize, MAC, MAC_CLIP_IMAGE, writeAtomic, OFF, PIPE_ONLY_OFF, DEFAULTS, CLIP_MAX, CLIP_SET_MAX, CLIP_IMAGE_MAX, KEEP_PICTURES, MAX_SIDE,
  POWERSHELL, TASKKILL, CMD, SYSTEM32, SCRIPTS: { SCREEN_LIST, SCREEN_SHOT, CLIP_GET, CLIP_SET, CLIP_SET_READ } }
